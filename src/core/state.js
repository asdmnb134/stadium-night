// Shared, mutable show state + a tiny event bus. Every system reads from `state`
// each frame; UI buttons write to it and/or emit one-shot events.

// Tempo is live: the built-in track runs at 90 BPM, a loaded song sets its own detected tempo.
// (ES module bindings are live, so importers always see the current values.)
export let BPM = 90;
export let BEAT = 60 / BPM;            // seconds per beat
export let BAR = BEAT * 4;
export let BEAT_OFFSET = 0;            // seconds from track start to the first downbeat
export function setTempo(bpm, offset = 0) {
  BPM = bpm; BEAT = 60 / bpm; BAR = BEAT * 4; BEAT_OFFSET = offset;
}

export const state = {
  // transport
  playing: false,
  paused: false,
  showTime: 0,          // seconds since Start Show (music clock)
  beat: 0,              // continuous beat counter
  section: 'Pre-show',
  autoDirector: true,

  // lighting
  color: 'white',       // white | red | blue | purple | gold | rainbow
  blackout: false,
  strobe: false,
  movingSpots: true,
  fullStage: false,
  brightness: 1.0,
  lasers: false,

  // globe stage
  globeSpin: true,      // the platform on top of the globe turns slowly
  globeMode: 0,         // Earth | Moon | Grid | Rings | Sun | Panels

  // effects
  smoke: 0.5,           // smoke slider (density of bursts/fog/haze)
  fog: false,           // continuous ground fog
  haze: true,           // stage haze (beam visibility)
  effects: 0.8,         // effect intensity slider

  // crowd
  phones: true,
  energy: 0.55,

  // world
  night: true,
  fov: 52,
  camera: 'audience',
  quality: 'auto',      // auto | low | medium | high
  muted: false,
  volume: 0.9,
  track: 'Built-in show mix',
  song: '',            // setlist profile the current track matched
  highlights: true,    // play each song's best 30 seconds instead of the whole track
};

const bus = new EventTarget();
export function emit(name, detail) { bus.dispatchEvent(new CustomEvent(name, { detail })); }
export function on(name, fn) { bus.addEventListener(name, (e) => fn(e.detail)); }

// Named palette (linear-ish RGB, 0..1) used by lights, beams, LED screens and crowd lighting.
export const PALETTE = {
  white:  [1.0, 0.96, 0.9],
  red:    [1.0, 0.06, 0.04],
  blue:   [0.1, 0.25, 1.0],
  purple: [0.55, 0.12, 1.0],
  gold:   [1.0, 0.62, 0.16],
};

// Colour for fixture `i` of `n` at time `t` given the current mode.
export function schemeColor(out, i, n, t) {
  if (state.color === 'rainbow') {
    const h = (i / Math.max(1, n) + t * 0.12) % 1;
    hsv(out, h, 0.9, 1);
    return out;
  }
  const c = PALETTE[state.color] || PALETTE.white;
  out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
  return out;
}

export function hsv(out, h, s, v) {
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const m = i % 6;
  out[0] = [v, q, p, p, t, v][m];
  out[1] = [t, v, v, q, p, p][m];
  out[2] = [p, p, t, v, v, q][m];
  return out;
}

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);
// frame-rate independent exponential approach
export const damp = (a, b, rate, dt) => b + (a - b) * Math.exp(-rate * dt);

// Seeded PRNG so the crowd and rigs look the same every load.
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
