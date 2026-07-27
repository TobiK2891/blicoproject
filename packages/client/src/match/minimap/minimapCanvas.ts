/**
 * The minimap widget: four layers, two update rates.
 *
 * Layers 1–3 (terrain, fog, dots) go into an offscreen canvas at **10 Hz**, gated on the fog revision
 * and a unit fingerprint so a static scene costs nothing. Layer 4 — the view frustum outline — is drawn
 * **every frame** over a `drawImage` of that canvas, because a frame that lags 100 ms behind a camera
 * pan feels broken while 10 Hz dots are entirely fine.
 *
 * ## It cannot leak what the fog hides
 *
 * The fog layer is `FogMask.minimapPixels`, filled in the SAME loop that fills the shader's mask
 * texture. One pass, two write targets — so there is no code path by which the minimap could show
 * ground the 3-D view conceals. Unit dots come from the same pre-filtered `visibleUnits` array the 3-D
 * layer draws, for the same reason.
 */

import { extentOf } from "@blico/shared";
import type { FogMask } from "../../render/fog/fogMask";
import { hexForSlot } from "../palette";
import { minimapToWorld, worldToMinimap, clampToMap, type MinimapBox } from "./minimapCoords";
import { paintTerrainBitmap, strokeRivers, type BitmapSource } from "./terrainBitmap";

/** Redraws of layers 1–3 per second. */
const COMPOSITE_HZ = 10;

export interface MinimapDot {
  x: number;
  z: number;
  owner: number;
  /** Settlements read larger than units, so a base is findable at a glance. */
  big: boolean;
}

export interface MinimapFrame {
  dots: readonly MinimapDot[];
  /** The four screen corners projected to the ground, for the view outline. */
  frustum: readonly { x: number; z: number }[];
  fogRevision: number;
}

export class Minimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  /** Layers 1–3, at cell resolution. Scaled on draw, so panel size is free. */
  private readonly composite: HTMLCanvasElement;
  private readonly compositeContext: CanvasRenderingContext2D;
  /** The static base, kept so the composite can be rebuilt without re-shading the terrain. */
  private readonly base: HTMLCanvasElement;
  private readonly cellSize: number;
  private readonly rasterSize: number;
  private readonly extent: number;
  private lastComposite = 0;
  private lastFogRevision = -1;
  private lastDotKey = "";

  constructor(
    canvas: HTMLCanvasElement,
    source: BitmapSource,
    rivers: readonly { points: readonly { x: number; z: number }[] }[],
  ) {
    this.canvas = canvas;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("minimap: no 2d context");
    this.context = context;
    this.cellSize = source.field.cellSize;
    this.rasterSize = source.field.size;
    this.extent = extentOf(source.field);

    this.base = document.createElement("canvas");
    this.base.width = this.rasterSize;
    this.base.height = this.rasterSize;
    const baseContext = this.base.getContext("2d");
    if (!baseContext) throw new Error("minimap: no 2d context for the base");
    baseContext.putImageData(paintTerrainBitmap(source), 0, 0);
    strokeRivers(baseContext, rivers, this.cellSize);

    this.composite = document.createElement("canvas");
    this.composite.width = this.rasterSize;
    this.composite.height = this.rasterSize;
    const compositeContext = this.composite.getContext("2d");
    if (!compositeContext) throw new Error("minimap: no 2d context for the composite");
    this.compositeContext = compositeContext;
  }

  private get box(): MinimapBox {
    return { size: this.canvas.width, extent: this.extent };
  }

  /** Re-stamp a rectangle of the base image, after a settlement levelled the ground under it. */
  repaintBase(source: BitmapSource): void {
    const context = this.base.getContext("2d");
    if (!context) return;
    context.putImageData(paintTerrainBitmap(source), 0, 0);
    // Force the next composite: the fog revision has not changed, so nothing else would.
    this.lastFogRevision = -1;
  }

  /**
   * Draw one frame.
   *
   * `now` comes from the caller's `performance.now()` rather than being read here, so the whole frame
   * shares one timestamp and the 10 Hz gate cannot drift against the render loop.
   */
  draw(now: number, fog: FogMask, frame: MinimapFrame): void {
    const dotKey = frame.dots.map((dot) => `${dot.owner}:${dot.x | 0}:${dot.z | 0}`).join("|");
    const due = now - this.lastComposite >= 1000 / COMPOSITE_HZ;
    if (due && (frame.fogRevision !== this.lastFogRevision || dotKey !== this.lastDotKey)) {
      this.lastComposite = now;
      this.lastFogRevision = frame.fogRevision;
      this.lastDotKey = dotKey;
      this.rebuild(fog, frame);
    }

    const side = this.canvas.width;
    this.context.clearRect(0, 0, side, side);
    // The browser resamples, which gives the soft fog edge for free — the same reason the mask texture
    // uses a linear filter rather than nearest.
    this.context.imageSmoothingEnabled = true;
    this.context.drawImage(this.composite, 0, 0, side, side);
    this.strokeFrustum(frame.frustum);
  }

  private rebuild(fog: FogMask, frame: MinimapFrame): void {
    const context = this.compositeContext;
    context.clearRect(0, 0, this.rasterSize, this.rasterSize);
    context.drawImage(this.base, 0, 0);

    // The fog overlay, straight from the pass that filled the shader's mask.
    const overlay = new ImageData(
      new Uint8ClampedArray(fog.minimapPixels),
      this.rasterSize,
      this.rasterSize,
    );
    const scratch = document.createElement("canvas");
    scratch.width = this.rasterSize;
    scratch.height = this.rasterSize;
    scratch.getContext("2d")?.putImageData(overlay, 0, 0);
    context.drawImage(scratch, 0, 0);

    for (const dot of frame.dots) {
      const px = dot.x / this.cellSize;
      const py = dot.z / this.cellSize;
      const radius = dot.big ? 3 : 1.6;
      context.fillStyle = `#${hexForSlot(dot.owner).toString(16).padStart(6, "0")}`;
      context.beginPath();
      context.arc(px, py, radius, 0, Math.PI * 2);
      context.fill();
    }
  }

  private strokeFrustum(corners: readonly { x: number; z: number }[]): void {
    if (corners.length < 3) return;
    const context = this.context;
    context.save();
    context.strokeStyle = "rgba(255, 255, 255, 0.85)";
    context.lineWidth = 1.5;
    context.beginPath();
    corners.forEach((corner, index) => {
      const clamped = clampToMap(this.extent, corner.x, corner.z);
      const { px, py } = worldToMinimap(this.box, clamped.x, clamped.z);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.closePath();
    context.stroke();
    context.restore();
  }

  /** Where a click landed, in world metres, clamped to the map. */
  pick(offsetX: number, offsetY: number): { x: number; z: number } {
    const scale = this.canvas.width / this.canvas.clientWidth;
    const world = minimapToWorld(this.box, offsetX * scale, offsetY * scale);
    return clampToMap(this.extent, world.x, world.z);
  }
}
