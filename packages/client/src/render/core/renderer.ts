import {
  BackSide,
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  Mesh,
  PCFSoftShadowMap,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  WebGLRenderer,
} from "three";
import type { Scene } from "three";
import type { QualityPreset } from "./quality";

/**
 * Renderer, lighting and sky. Ported from the predecessor, with sizes driven by
 * the map's extent in metres rather than its pixel dimensions.
 */

const SKY_TOP = new Color(0x9ec9f0);
const SKY_BOTTOM = new Color(0xe8f3fb);
const FOG_COLOR = new Color(0xdce9f2);

/** Fog densities are tuned against this span and rescaled to the actual map. */
const FOG_REFERENCE_SPAN = 2000;

/** Sky dome radius as a multiple of the map extent. The camera far plane must exceed it. */
export const SKY_RADIUS_FACTOR = 1.7;

export function createRenderer(host: HTMLElement, preset: QualityPreset): WebGLRenderer {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatio));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = preset.shadows;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.setSize(host.clientWidth || 800, host.clientHeight || 600);
  return renderer;
}

/** Shadow-casting sun plus hemisphere ambient, fitted to the map extent. */
export function createLights(scene: Scene, extent: number, preset: QualityPreset): void {
  const sun = new DirectionalLight(0xfff4e2, 2.3);
  sun.position.set(extent * 0.6 + extent * 0.15, extent * 0.65, extent * 0.2 - extent * 0.2);
  sun.target.position.set(extent / 2, 0, extent / 2);
  sun.castShadow = preset.shadows;
  if (preset.shadows) {
    sun.shadow.mapSize.set(preset.shadowMap, preset.shadowMap);
    const d = extent * 0.65;
    const cam = sun.shadow.camera;
    cam.left = -d;
    cam.right = d;
    cam.top = d;
    cam.bottom = -d;
    cam.near = 1;
    cam.far = extent * 2.25;
    cam.updateProjectionMatrix();
    sun.shadow.bias = -0.0004;
  }
  scene.add(sun, sun.target);

  const hemi = new HemisphereLight(0xbfe3ff, 0x55623f, 0.85);
  hemi.position.set(extent / 2, extent * 0.5, extent / 2);
  scene.add(hemi);
}

/** Gradient sky dome plus light exponential distance fog. Returns the dome. */
export function createSky(scene: Scene, preset: QualityPreset, extent: number): Mesh {
  const mat = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: SKY_TOP },
      bottom: { value: SKY_BOTTOM },
      exponent: { value: 0.7 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 top; uniform vec3 bottom; uniform float exponent;
      varying vec3 vDir;
      void main() {
        float t = pow(clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0), exponent);
        gl_FragColor = vec4(mix(bottom, top, t), 1.0);
      }
    `,
  });
  const dome = new Mesh(new SphereGeometry(extent * SKY_RADIUS_FACTOR, 24, 16), mat);
  dome.position.set(extent / 2, 0, extent / 2);
  dome.frustumCulled = false;
  scene.add(dome);

  // Keep the same apparent fog depth on every map size.
  scene.fog = new FogExp2(FOG_COLOR.getHex(), preset.fog * (FOG_REFERENCE_SPAN / extent));
  return dome;
}
