import { createSignal } from "solid-js";

/**
 * Background music: a shuffled playlist of royalty-free tracks from
 * `public/audio/`, cycling forever. If no file can be loaded, a synthesized
 * D-Dorian loop takes over so the game is never silent by accident.
 *
 * Browsers gate audio behind a user gesture, so playback only begins after
 * `armMusic()` — called from the first pointer/keydown and from the toggle.
 *
 * Four defects in the predecessor's version are fixed here:
 *  - `BASE_GAIN` was applied only to the synth path, so real tracks played at
 *    double the volume of the fallback at the same slider position;
 *  - muting set `volume = 0` and left the mp3 streaming and decoding;
 *  - the track list was a hardcoded array that had to be edited in lockstep with
 *    the directory — it is now a manifest that lives next to the files;
 *  - a local `advance(step)` shadowed the module-level synth `step` counter.
 */

const ENABLED_KEY = "blico-music-on";
const VOLUME_KEY = "blico-music-volume";

const MANIFEST_URL = "/audio/manifest.json";
const AUDIO_DIR = "/audio/";

/** Ceiling so "100 % volume" still sits behind the game. Applies to BOTH paths. */
const BASE_GAIN = 0.5;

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
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.4;
  } catch {
    return 0.4;
  }
}

const [musicEnabled, setEnabledSignal] = createSignal(initialEnabled());
const [musicVolume, setVolumeSignal] = createSignal(initialVolume());
export { musicEnabled, musicVolume };

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let started = false;

// Synth scheduler state.
let schedulerId: number | null = null;
let nextNoteTime = 0;
let synthStep = 0;
const droneOscs: OscillatorNode[] = [];
let delayBus: DelayNode | null = null;

// Playlist playback state.
let fileEl: HTMLAudioElement | null = null;
let usingFile = false;
let playlist: string[] = [];
let order: number[] = [];
let orderPos = 0;

function ctxAvailable(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  return ctx;
}

function targetGain(): number {
  return musicEnabled() ? musicVolume() * BASE_GAIN : 0;
}

function applyGain(): void {
  if (master && ctx) {
    const g = targetGain();
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(g, ctx.currentTime, 0.08);
  }
  // The same ceiling as the synth path, so the fallback and a real track sit at
  // the same loudness for a given slider position.
  if (fileEl) fileEl.volume = musicVolume() * BASE_GAIN;
}

export function setMusicEnabled(next: boolean): void {
  setEnabledSignal(next);
  try {
    localStorage.setItem(ENABLED_KEY, next ? "1" : "0");
  } catch {
    /* ignore */
  }
  if (next) {
    armMusic();
    if (fileEl && usingFile) void fileEl.play().catch(() => {});
  } else if (fileEl) {
    // Actually stop, rather than turning the volume to zero and leaving a
    // multi-megabyte stream decoding in the background.
    fileEl.pause();
  }
  applyGain();
}

export function setMusicVolume(next: number): void {
  const v = Math.min(1, Math.max(0, next));
  setVolumeSignal(v);
  try {
    localStorage.setItem(VOLUME_KEY, String(v));
  } catch {
    /* ignore */
  }
  applyGain();
}

/* -------------------------------------------------------------- synth fallback */

// D-Dorian, two octaves. A calm 16-step phrase, entirely license-free.
const D = 293.66;
const E = 329.63;
const F = 349.23;
const G = 392.0;
const A = 440.0;
const B = 493.88;
const C5 = 523.25;
const D5 = 587.33;
const MELODY: (number | null)[] = [D, null, A, F, G, A, B, C5, D5, null, C5, A, G, F, E, D];
const STEP_DUR = 0.36; // seconds per step (~83 bpm eighth notes)

function pluck(c: AudioContext, freq: number, t0: number): void {
  const osc = c.createOscillator();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(freq, t0);
  const detuned = c.createOscillator();
  detuned.type = "triangle";
  detuned.frequency.setValueAtTime(freq * 1.005, t0);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + STEP_DUR * 2.2);
  osc.connect(g);
  detuned.connect(g);
  if (master) g.connect(master);
  if (delayBus) g.connect(delayBus);
  osc.start(t0);
  detuned.start(t0);
  osc.stop(t0 + STEP_DUR * 2.3);
  detuned.stop(t0 + STEP_DUR * 2.3);
}

function startDrone(c: AudioContext): void {
  const droneGain = c.createGain();
  droneGain.gain.value = 0.18;
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 500;
  droneGain.connect(lp);
  if (master) lp.connect(master);
  for (const f of [73.42, 110.0]) {
    // D2 + A2
    const o = c.createOscillator();
    o.type = "sawtooth";
    o.frequency.value = f;
    o.connect(droneGain);
    o.start();
    droneOscs.push(o);
  }
}

function scheduler(): void {
  const c = ctx;
  if (!c) return;
  while (nextNoteTime < c.currentTime + 0.15) {
    const note = MELODY[synthStep % MELODY.length]!;
    if (note !== null) pluck(c, note, nextNoteTime);
    nextNoteTime += STEP_DUR;
    synthStep += 1;
  }
}

function startSynth(c: AudioContext): void {
  if (schedulerId !== null) return;
  // Soft hall: one feedback delay shared by all the plucks.
  delayBus = c.createDelay(1.0);
  delayBus.delayTime.value = STEP_DUR * 1.5;
  const feedback = c.createGain();
  feedback.gain.value = 0.35;
  const wet = c.createGain();
  wet.gain.value = 0.25;
  delayBus.connect(feedback);
  feedback.connect(delayBus);
  if (master) {
    delayBus.connect(wet);
    wet.connect(master);
  }
  startDrone(c);
  nextNoteTime = c.currentTime + 0.1;
  synthStep = 0;
  schedulerId = window.setInterval(scheduler, 40);
}

/* ------------------------------------------------------------------- playlist */

interface Manifest {
  tracks?: unknown;
}

/**
 * Read the track list from `public/audio/manifest.json`, so adding a track means
 * dropping the file in and naming it in the manifest beside it — no code change.
 * Returns an empty list on any failure; the synth fallback covers that case.
 */
async function loadPlaylist(): Promise<string[]> {
  try {
    const res = await fetch(MANIFEST_URL);
    if (!res.ok) return [];
    const data = (await res.json()) as Manifest;
    if (!Array.isArray(data.tracks)) return [];
    return data.tracks.filter((t): t is string => typeof t === "string" && t.length > 0);
  } catch {
    return [];
  }
}

/** Fisher–Yates. Client-only randomness — deliberately not the simulation RNG. */
function shuffleOrder(count: number): number[] {
  const out = Array.from({ length: count }, (_, i) => i);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/**
 * Resume the context after a user gesture and begin playback once. Idempotent —
 * safe to call from every gesture and from the toggle.
 */
export function armMusic(): void {
  const c = ctxAvailable();
  if (!c) return;
  if (c.state === "suspended") void c.resume();
  if (musicEnabled() && !started) void start();
}

async function start(): Promise<void> {
  const c = ctxAvailable();
  if (!c || started) return;
  started = true;
  master = c.createGain();
  master.gain.value = 0;
  master.connect(c.destination);
  applyGain();

  playlist = await loadPlaylist();
  if (playlist.length === 0) {
    startSynth(c);
    return;
  }

  order = shuffleOrder(playlist.length);
  orderPos = 0;

  const el = new Audio();
  el.loop = false; // advanced manually so the WHOLE playlist cycles
  el.preload = "auto";
  el.volume = musicVolume() * BASE_GAIN;
  fileEl = el;

  const srcFor = (pos: number): string => AUDIO_DIR + playlist[order[pos]!]!;
  const advance = (): void => {
    orderPos = (orderPos + 1) % order.length;
    el.src = srcFor(orderPos);
    if (musicEnabled()) void el.play().catch(() => {});
  };

  let consecutiveErrors = 0; // stop retrying after one full failed pass
  el.addEventListener("canplaythrough", () => {
    usingFile = true;
    consecutiveErrors = 0;
  });
  el.addEventListener("ended", () => {
    consecutiveErrors = 0;
    advance();
  });
  el.addEventListener("error", () => {
    consecutiveErrors += 1;
    if (!usingFile) startSynth(c);
    else if (consecutiveErrors < order.length) advance();
    else startSynth(c);
  });

  el.src = srcFor(orderPos);
  if (musicEnabled()) void el.play().catch(() => {});

  // Belt and braces: if nothing resolves shortly, run the synth.
  window.setTimeout(() => {
    if (!usingFile) startSynth(c);
  }, 1500);
}
