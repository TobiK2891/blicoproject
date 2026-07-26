import { createSignal } from "solid-js";

/**
 * Procedural sound effects — no asset files, synthesized on the fly from two
 * primitives. Trivially replaceable by real samples later; the recipes are the
 * only thing that would change.
 *
 * The predecessor connected every voice straight to `destination`, so effects
 * ignored the volume slider entirely and there was no effects volume to set.
 * Everything here routes through one master bus.
 *
 * Browsers gate audio behind a user gesture, so `armAudio()` must have run
 * before anything is audible. Every play function is fire-and-forget and its
 * nodes disconnect themselves when they finish.
 */

const ENABLED_KEY = "blico-sfx-on";
const VOLUME_KEY = "blico-sfx-volume";

/** Ceiling so effects sit under the music at equal slider positions. */
const BASE_GAIN = 0.6;

function initialEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== "0"; // default ON
  } catch {
    return true;
  }
}

function initialVolume(): number {
  try {
    const v = Number.parseFloat(localStorage.getItem(VOLUME_KEY) ?? "");
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.6;
  } catch {
    return 0.6;
  }
}

const [sfxEnabled, setEnabledSignal] = createSignal(initialEnabled());
const [sfxVolume, setVolumeSignal] = createSignal(initialVolume());
export { sfxEnabled, sfxVolume };

let ctx: AudioContext | null = null;
let bus: GainNode | null = null;

function audioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  if (!bus && ctx) {
    bus = ctx.createGain();
    bus.connect(ctx.destination);
    applyGain();
  }
  return ctx;
}

function applyGain(): void {
  if (bus) bus.gain.value = sfxEnabled() ? sfxVolume() * BASE_GAIN : 0;
}

export function setSfxEnabled(next: boolean): void {
  setEnabledSignal(next);
  try {
    localStorage.setItem(ENABLED_KEY, next ? "1" : "0");
  } catch {
    /* ignore */
  }
  applyGain();
}

export function setSfxVolume(next: number): void {
  const v = Math.min(1, Math.max(0, next));
  setVolumeSignal(v);
  try {
    localStorage.setItem(VOLUME_KEY, String(v));
  } catch {
    /* ignore */
  }
  applyGain();
}

/** Resume the context after a user gesture (safe to call repeatedly). */
export function armAudio(): void {
  const c = audioCtx();
  if (c && c.state === "suspended") void c.resume();
}

/** The context, but only when it is actually able to make a sound right now. */
function readyCtx(): AudioContext | null {
  if (!sfxEnabled()) return null;
  const c = audioCtx();
  if (!c || c.state !== "running" || !bus) return null;
  return c;
}

/* ----------------------------------------------------------------- primitives */

function envGain(c: AudioContext, t0: number, peak: number, decay: number): GainNode {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
  if (bus) g.connect(bus);
  return g;
}

/** Band-passed white noise: clicks, ticks, scrapes. */
function noiseBurst(
  c: AudioContext,
  t0: number,
  peak: number,
  decay: number,
  filterHz: number,
): void {
  const len = Math.ceil(c.sampleRate * decay);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = filterHz;
  const g = envGain(c, t0, peak, decay);
  src.connect(filter);
  filter.connect(g);
  src.start(t0);
  src.stop(t0 + decay);
}

/** An oscillator gliding between two frequencies: chirps, thuds, chimes. */
function tone(
  c: AudioContext,
  t0: number,
  type: OscillatorType,
  fromHz: number,
  toHz: number,
  peak: number,
  decay: number,
): void {
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(fromHz, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, toHz), t0 + decay);
  const g = envGain(c, t0, peak, decay);
  osc.connect(g);
  osc.start(t0);
  osc.stop(t0 + decay);
}

/* -------------------------------------------------------------------- recipes */

/** A short dry tick — tool selection, toggles. */
export function playClick(): void {
  const c = readyCtx();
  if (!c) return;
  noiseBurst(c, c.currentTime, 0.18, 0.03, 2600);
}

/** A soft two-note rise — generation finished, map saved. */
export function playDone(): void {
  const c = readyCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, t, "sine", 520, 660, 0.22, 0.12);
  tone(c, t + 0.1, "sine", 780, 880, 0.2, 0.18);
}

/** A low double thud — rejected action, invalid placement. */
export function playError(): void {
  const c = readyCtx();
  if (!c) return;
  const t = c.currentTime;
  tone(c, t, "triangle", 220, 120, 0.25, 0.1);
  tone(c, t + 0.11, "triangle", 190, 90, 0.22, 0.14);
}

/** A muted scrape — a sculpting stroke landing. Quiet: it fires often. */
export function playBrush(): void {
  const c = readyCtx();
  if (!c) return;
  noiseBurst(c, c.currentTime, 0.07, 0.06, 900);
}
