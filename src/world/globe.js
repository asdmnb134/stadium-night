import * as THREE from 'three';
import { state, damp } from '../core/state.js';

// ---------------------------------------------------------------------------------------------
// The centre-field LED globe (Ye Live 2026 tour design): a ~16 m sphere wrapped in LED panels
// that shows a spinning Earth, the Moon, and show looks tinted by the lighting colour.
// Everything is procedural (3D noise on the sphere direction, so there is no texture seam).
// Modes: 0 Earth, 1 Moon, 2 wire globe, 3 latitude rings, 4 sun, 5 strobe panels.
// ---------------------------------------------------------------------------------------------

export const GLOBE_MODES = ['Earth', 'Moon', 'Grid', 'Rings', 'Sun', 'Panels'];

const VS = /* glsl */ `
uniform vec3 uCenter;
varying vec3 vObj;
varying vec2 vUv;
varying float vDepth;
varying vec3 vWorld;
void main() {
  vObj = position - uCenter;
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const FS = /* glsl */ `
uniform float uTime, uBeat, uMode, uPrev, uPatMix, uSpin, uMoonSpin, uFlash, uBlack, uBright, uDay, uRainbow, uFogDen;
uniform vec3 uColA, uColB, uFogCol, uSunDir;
uniform vec2 uRes;
varying vec3 vObj;
varying vec2 vUv;
varying float vDepth;
varying vec3 vWorld;

float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
vec3 h33(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 6; i++) { if (i >= oct) break; s += a * vnoise(p); p = p * 2.07 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
vec3 rotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }

vec3 tintA(vec3 d) { return uRainbow > 0.5 ? hue(fract(atan(d.z, d.x) / 6.2832 + uTime * 0.05)) : uColA; }

// ---------------------------------------------------------------- Earth
vec3 earth(vec3 n) {
  // the dome only shows the upper part of the sphere, so the planet is laid on its side to show
  // continents and oceans turning across the top (like the real show) instead of the polar cap
  vec3 d = rotY(rotZ(n, 1.5708), uSpin);   // poles at the horizon, hidden under the dome rim
  float lat = d.y;
  float c = fbm(d * 1.55 + vec3(4.1, 0.0, 2.3), 6);
  c += 0.12 * (fbm(d * 5.0, 3) - 0.5);
  float land = smoothstep(0.505, 0.525, c);
  float shelf = smoothstep(0.44, 0.505, c) * (1.0 - land);
  // ocean: deep blue, lighter on the continental shelves
  vec3 ocean = mix(vec3(0.004, 0.02, 0.09), vec3(0.01, 0.09, 0.2), shelf);
  // land: forest / grass / desert banded by latitude and noise, mountains lighter
  float dry = smoothstep(0.15, 0.45, 1.0 - abs(abs(lat) - 0.3) * 3.0) * smoothstep(0.35, 0.7, fbm(d * 3.1 + 7.0, 3));
  vec3 green = mix(vec3(0.03, 0.08, 0.02), vec3(0.07, 0.12, 0.035), fbm(d * 9.0, 2));
  vec3 desert = vec3(0.32, 0.22, 0.11);
  vec3 ground = mix(green, desert, dry);
  ground = mix(ground, vec3(0.2, 0.18, 0.16), smoothstep(0.62, 0.72, c));
  float ice = smoothstep(0.975, 0.99, abs(lat) + 0.05 * fbm(d * 6.0, 2));
  vec3 col = mix(ocean, ground, land);
  col = mix(col, vec3(0.45, 0.48, 0.52), ice);
  // clouds drift a little faster than the ground
  vec3 dc = rotY(d, uTime * 0.012);
  float cl = fbm(dc * 2.6 + vec3(0.0, uTime * 0.01, 0.0), 5);
  cl = smoothstep(0.5, 0.78, cl) * (0.55 + 0.45 * smoothstep(0.2, 0.0, abs(abs(lat) - 0.55) - 0.15));
  col = mix(col, vec3(0.6, 0.62, 0.66), cl * 0.8);
  // terminator: one side in night with city lights (sun fixed in space, the planet turns under it)
  float sun = dot(n, uSunDir);
  float dayk = smoothstep(-0.25, 0.25, sun);
  float cities = land * (1.0 - ice) * step(0.72, vnoise(d * 80.0)) * smoothstep(0.45, 0.75, fbm(d * 14.0, 2));
  vec3 night = col * 0.12 + vec3(1.0, 0.7, 0.35) * cities * 0.9 * (1.0 - cl);
  col = mix(night, col, dayk);
  // atmosphere rim
  return col * 1.15;
}

// ---------------------------------------------------------------- Moon
float craters(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float s = 0.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(x, y, z);
    vec3 o = h33(i + g);
    float r = 0.18 + 0.3 * o.x;
    float dist = length(g + o - f) / r;
    s += smoothstep(1.0, 0.75, dist) * -0.5 + smoothstep(0.7, 1.0, dist) * smoothstep(1.25, 1.0, dist) * 0.45;
  }
  return s;
}
vec3 moon(vec3 n) {
  vec3 d = rotY(n, uMoonSpin);
  float maria = smoothstep(0.45, 0.62, fbm(d * 1.3 + vec3(2.0), 4));
  float k = 0.55 - 0.3 * maria + 0.12 * (fbm(d * 8.0, 4) - 0.5);
  k += 0.12 * craters(d * 4.0) + 0.07 * craters(d * 11.0 + 3.0);
  float sun = dot(n, uSunDir);
  k *= mix(0.06, 1.0, smoothstep(-0.15, 0.3, sun));
  return vec3(0.62, 0.6, 0.57) * max(k, 0.0) * 1.1;
}

// ---------------------------------------------------------------- show looks
vec3 look(float id, vec3 n) {
  float pulse = pow(1.0 - fract(uBeat), 3.0);
  if (id < 0.5) return earth(n);
  if (id < 1.5) return moon(n);
  vec3 d = rotY(n, uSpin * 0.6);
  float lat = asin(clamp(d.y, -1.0, 1.0)), lon = atan(d.z, d.x);
  if (id < 2.5) {               // wire globe: glowing graticule, a pulse runs pole to pole each beat
    float gl = abs(fract(lat / 0.2618 + 0.5) - 0.5) * 0.2618, gm = abs(fract(lon / 0.2618 + 0.5) - 0.5) * 0.2618 * cos(lat);
    float line = smoothstep(0.012, 0.0, min(gl, gm));
    float run = exp(-abs(d.y - (1.0 - 2.0 * fract(uBeat * 0.5))) * 6.0);
    return tintA(d) * line * (0.35 + 1.2 * run) + uColB * 0.03;
  }
  if (id < 3.5) {               // latitude rings that fire from the top down on the beat
    float r = fract((1.0 - d.y) * 3.0 - uBeat * 0.5);
    float ring = smoothstep(0.16, 0.0, abs(r - 0.5) - 0.12);
    return tintA(d) * ring * (0.25 + pulse * 1.1) + uColB * 0.04;
  }
  if (id < 4.5) {               // sun / fireball
    float t = fbm(d * 3.0 + vec3(0.0, -uTime * 0.25, uTime * 0.1), 5);
    float g = smoothstep(0.25, 0.85, t + pulse * 0.1);
    vec3 hot = uRainbow > 0.5 ? tintA(d) : mix(uColA, vec3(1.0, 0.55, 0.12), 0.6);
    return mix(hot * 0.15, mix(hot, vec3(1.0, 0.9, 0.6), g * g), g) * (0.6 + g);
  }
  // panels: random LED tiles strobing on the beat
  vec2 g = floor(vec2(lon / 6.2832 * 32.0, lat / 3.1416 * 16.0));
  float on = step(0.62, h31(vec3(g, floor(uBeat * 2.0))));
  return tintA(d) * on * (0.2 + pulse);
}

void main() {
  vec3 n = normalize(vObj);
  vec3 col = look(uMode, n);
  if (uPatMix < 0.999) col = mix(look(uPrev, n), col, uPatMix);
  col = col * (1.0 - uBlack) + vec3(uFlash);
  // LED pixel structure (faded when the panels are sub-pixel, to avoid moire)
  // panel rows keep a constant pixel pitch: each row has as many columns as fit round it, so the
  // grid doesn't squeeze into rings at the crown of the dome
  float row = floor(vUv.y * uRes.y);
  float th = (1.0 - (row + 0.5) / uRes.y) * 3.14159265;
  float cols = max(6.0, floor(uRes.x * sin(th) / 6.0 + 0.5) * 6.0);
  vec2 px = vec2(vUv.x * cols, vUv.y * uRes.y);
  vec2 f = fract(px) - 0.5;
  float dotm = smoothstep(0.5, 0.22, max(abs(f.x), abs(f.y)));
  vec2 w = fwidth(vUv) * vec2(cols, uRes.y);
  float k = clamp(1.0 - (max(w.x, w.y) - 0.22) * 2.6, 0.0, 1.0);   // fade before it can moire
  col *= mix(1.0, 0.3 + 0.85 * dotm, k);
  col *= uBright * mix(1.0, 0.5, uDay);
  // panel surface: faint sheen and daylight greying
  vec3 v = normalize(cameraPosition - vWorld);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  col += vec3(0.015 + 0.06 * uDay) * fres + vec3(0.02) * uDay;
  float fogf = 1.0 - exp(-uFogDen * uFogDen * vDepth * vDepth);
  gl_FragColor = vec4(mix(col, uFogCol, clamp(fogf * 0.6, 0.0, 1.0)), 1.0);
}
`;

// rough average emitted colour per mode (lights the pit, the crowd and the performer from below)
const AVG = [
  new THREE.Color(0.06, 0.12, 0.22), new THREE.Color(0.2, 0.19, 0.18), null, null, new THREE.Color(0.9, 0.5, 0.15), null,
];

export class Globe {
  constructor(info) {
    this.info = info;
    this.uniforms = {
      uCenter: { value: new THREE.Vector3(...info.center) },
      uTime: { value: 0 }, uBeat: { value: 0 }, uMode: { value: 0 }, uPrev: { value: 0 }, uPatMix: { value: 1 },
      uSpin: { value: 0 }, uMoonSpin: { value: 0 }, uFlash: { value: 0 }, uBlack: { value: 0 }, uBright: { value: 1.5 },
      uDay: { value: 0 }, uRainbow: { value: 0 }, uFogDen: { value: 0.004 },
      uColA: { value: new THREE.Color(1, 1, 1) }, uColB: { value: new THREE.Color(0.2, 0.2, 0.25) },
      uFogCol: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0.6, 0.35, 0.72).normalize() },
      uRes: { value: new THREE.Vector2(1100, 550) },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VS, fragmentShader: FS });
    this.material.name = 'Globe_LED';
    this.mode = 0; this.patMix = 1; this.flash = 0;
    this.spinSpeed = 0.06;    // rad/s of the planet on the panels
    this.glow = new THREE.Color();
  }

  setMode(m) {
    m = ((m % GLOBE_MODES.length) + GLOBE_MODES.length) % GLOBE_MODES.length;
    if (m === this.mode) return;
    this.uniforms.uPrev.value = this.mode;
    this.mode = m; this.uniforms.uMode.value = m; this.patMix = 0;
  }

  flashPanels(a = 1) { this.flash = Math.max(this.flash, a); }

  update(dt, t, colA, colB, day, fog) {
    const U = this.uniforms;
    const run = state.paused ? 0 : 1;
    U.uTime.value = t;
    U.uBeat.value = state.beat;
    // the planet spins faster when the show is pumping
    U.uSpin.value += dt * run * this.spinSpeed * (0.6 + state.energy * 0.8);
    U.uMoonSpin.value += dt * run * 0.05;
    this.patMix = Math.min(1, this.patMix + dt * 0.9);
    U.uPatMix.value = this.patMix;
    this.flash = Math.max(0, this.flash - dt * 2.2);
    let strobe = 0;
    if (state.strobe && !state.blackout) strobe = (Math.floor(t * 12) % 2) * 0.5;
    U.uFlash.value = this.flash * 2.2 + strobe;
    U.uRainbow.value = state.color === 'rainbow' ? 1 : 0;
    U.uBlack.value = damp(U.uBlack.value, state.blackout ? 0.97 : 0, 8, dt);
    U.uBright.value = 1.35 * state.brightness;
    U.uDay.value = day;
    U.uColA.value.copy(colA);
    U.uColB.value.copy(colB);
    U.uFogCol.value.copy(fog.color);
    U.uFogDen.value = fog.density;

    // average light the globe throws, for the spill light and crowd shading
    const mix = (m, out) => {
      if (AVG[m]) return out.copy(AVG[m]);
      const k = m === 2 ? 0.12 : m === 3 ? 0.3 : 0.25;
      return out.copy(colA).multiplyScalar(k);
    };
    const a = mix(this.mode, new THREE.Color());
    if (this.patMix < 1) a.lerp(mix(U.uPrev.value, new THREE.Color()), 1 - this.patMix);
    a.multiplyScalar((1 - U.uBlack.value) * state.brightness).addScalar(U.uFlash.value * 0.6);
    this.glow.copy(a);
  }
}
