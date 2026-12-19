import * as THREE from 'three';
import { state, damp } from '../core/state.js';
import { Globe } from './globe.js';

// ---------------------------------------------------------------------------------------------
// Venue: the Blender-built stadium GLB, the centre-field LED globe, material tuning, ribbon/plinth
// LED content and the sky dome.
// ---------------------------------------------------------------------------------------------

const LED_VS = /* glsl */ `
varying vec2 vUv;
varying float vDepth;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

// One shader for every LED surface; KIND selects the content.
//  0 main wall (show visuals), 1 side IMAG screens (live camera), 2 ribbon fascia, 3 stage-lip floor strip
const LED_FS = /* glsl */ `
uniform float uTime, uBeat, uFlash, uBright, uPattern, uPatMix, uPrev, uRainbow, uBlack, uDay;
uniform vec3 uColA, uColB, uFogCol;
uniform float uFogDen;
uniform vec2 uRes;
uniform sampler2D uImag;
varying vec2 vUv;
varying float vDepth;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0); }

vec3 tint(float k, vec2 uv) {
  vec3 a = uColA;
  if (uRainbow > 0.5) a = hue(fract(uv.x * 0.6 + uTime * 0.08));
  return a * k;
}

vec3 pattern(float id, vec2 uv) {
  float bf = fract(uBeat);
  float pulse = pow(1.0 - bf, 3.0);
  vec2 c = (uv - 0.5) * vec2(${(44 / 18).toFixed(3)}, 1.0);
  if (id < 0.5) {               // concentric rings that fire on the beat
    float r = length(c);
    float ring = smoothstep(0.035, 0.0, abs(fract(r * 2.2 - uBeat * 0.5) - 0.5) - 0.18);
    return tint(ring * (0.25 + pulse * 0.9), uv) + uColB * pulse * 0.2 * smoothstep(0.7, 0.0, r);
  } else if (id < 1.5) {        // horizon: a stark lit sky over a black ground line
    float h = smoothstep(0.32, 0.36, uv.y);
    float glow = exp(-abs(uv.y - 0.34) * 9.0);
    vec3 sky = mix(uColA, uColB, uv.y) * (0.35 + 0.65 * fbm(vec2(uv.x * 3.0 + uTime * 0.05, uv.y * 4.0)));
    return sky * h * (0.6 + pulse * 0.35) + uColA * glow * 0.9;
  } else if (id < 2.5) {        // vertical bars sweeping
    float x = uv.x * 22.0;
    float bar = step(0.55, fract(x)) * step(noise(vec2(floor(x), floor(uBeat * 2.0))) * 0.9 + 0.1, uv.y * (1.0 + pulse * 0.4));
    bar = 1.0 - bar;
    float lvl = noise(vec2(floor(x) * 0.7, uBeat * 1.3));
    float b2 = step(uv.y, lvl * (0.5 + pulse * 0.5)) * step(0.15, fract(x));
    return tint(b2 * 0.9, uv) + uColB * 0.05;
  } else if (id < 3.5) {        // smoke clouds
    float n = fbm(c * 2.0 + vec2(uTime * 0.07, -uTime * 0.11));
    n = smoothstep(0.35, 0.95, n + pulse * 0.12);
    return mix(uColB * 0.25, uColA, n) * n;
  } else if (id < 4.5) {        // rotating light rays from centre
    float a = atan(c.y, c.x);
    float rays = smoothstep(0.75, 1.0, sin(a * 12.0 + uTime * 0.6));
    return tint(rays * (0.3 + 0.7 * pulse) * smoothstep(1.6, 0.1, length(c)), uv);
  } else {                      // checker strobe grid
    vec2 g = floor(uv * vec2(16.0, 7.0));
    float on = step(0.6, hash(g + floor(uBeat * 2.0)));
    return tint(on * pulse, uv);
  }
}

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec2 uv = vUv;
  vec2 cell = floor(uv * uRes);
  vec2 q = (cell + 0.5) / uRes;                 // sample content at LED pixel centres
  vec3 col;
#if KIND == 0
  col = mix(pattern(uPrev, q), pattern(uPattern, q), uPatMix);
#elif KIND == 1
  vec3 img = texture2D(uImag, vec2(q.x, 1.0 - q.y)).rgb;
  img = aces(img * 1.25);
  img = pow(img, vec3(0.9)) * vec3(1.02, 1.0, 0.97);
  float border = step(0.012, uv.x) * step(uv.x, 0.988) * step(0.008, uv.y) * step(uv.y, 0.992);
  col = img * border * 1.15;
#elif KIND == 2
  float u = uv.x;
  float chase = smoothstep(0.5, 1.0, sin(u * 2.4 - uBeat * 3.14159));
  col = tint(0.25 + chase * 0.75, vec2(fract(u * 0.025), 0.5));
#else
  float u = uv.x;
  float chase = smoothstep(0.3, 1.0, sin(u * 6.0 + uBeat * 3.14159 * 0.5));
  col = tint(0.2 + chase * 0.8, vec2(u / 16.0, 0.5));
#endif
  col = col * (1.0 - uBlack) + vec3(uFlash);
  // LED pixel structure, faded out when sub-pixel to avoid moire
  vec2 f = fract(uv * uRes) - 0.5;
  float dotm = smoothstep(0.5, 0.25, max(abs(f.x), abs(f.y)));
  vec2 w = fwidth(uv * uRes);
  float k = clamp(1.6 - max(w.x, w.y) * 2.0, 0.0, 1.0);
  col *= mix(1.0, 0.25 + 0.85 * dotm, k);
  col *= uBright * mix(1.0, 0.45, uDay);
  col += vec3(0.012) * uDay;               // panels read grey-black in daylight
  float fogf = 1.0 - exp(-uFogDen * uFogDen * vDepth * vDepth);
  gl_FragColor = vec4(mix(col, uFogCol, clamp(fogf * 0.6, 0.0, 1.0)), 1.0);
}
`;

const SKY_VS = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;
const SKY_FS = /* glsl */ `
uniform float uDay, uTime;
uniform vec3 uSunDir, uGlow;
varying vec3 vDir;
float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 45.164))) * 43758.5453); }
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);
  // night: deep navy with warm city glow on the horizon + faint stars
  vec3 night = mix(vec3(0.010, 0.012, 0.022), vec3(0.0015, 0.002, 0.006), smoothstep(0.0, 0.55, h));
  night += vec3(0.06, 0.035, 0.03) * exp(-max(h, 0.0) * 14.0);
  night += uGlow * 0.02 * exp(-max(h, 0.0) * 6.0);
  vec3 sd = floor(d * 400.0);
  float st = step(0.9975, hash(sd)) * smoothstep(0.05, 0.3, h);
  night += vec3(st) * (0.4 + 0.6 * sin(uTime * 2.0 + hash(sd + 1.0) * 40.0)) * 0.5;
  // day: blue gradient + sun
  vec3 day = mix(vec3(0.55, 0.7, 0.9), vec3(0.12, 0.3, 0.65), smoothstep(0.0, 0.6, h));
  float sun = max(dot(d, uSunDir), 0.0);
  day += vec3(1.0, 0.9, 0.7) * (pow(sun, 900.0) * 30.0 + pow(sun, 8.0) * 0.25);
  gl_FragColor = vec4(mix(night, day, uDay), 1.0);
}
`;

export class Stadium {
  constructor(assets, scene) {
    this.scene = scene;
    this.root = assets.stadium.scene;
    this.root.name = 'Stadium';
    scene.add(this.root);

    this.led = {};
    this.ledUniforms = {
      uTime: { value: 0 }, uBeat: { value: 0 }, uFlash: { value: 0 }, uBright: { value: 2.4 },
      uPattern: { value: 0 }, uPrev: { value: 0 }, uPatMix: { value: 1 }, uRainbow: { value: 0 }, uBlack: { value: 0 },
      uDay: { value: 0 }, uColA: { value: new THREE.Color(1, 1, 1) }, uColB: { value: new THREE.Color(0.2, 0.2, 0.25) },
      uFogCol: { value: new THREE.Color() }, uFogDen: { value: 0.004 },
      uRes: { value: new THREE.Vector2(176, 72) }, uImag: { value: null },
    };
    const ledMat = (kind, res) => {
      const m = new THREE.ShaderMaterial({
        uniforms: { ...this.ledUniforms, uRes: { value: res } },
        vertexShader: LED_VS, fragmentShader: LED_FS, defines: { KIND: kind },
      });
      return m;
    };
    this.globe = new Globe(assets.rig.globe);
    this.matRibbon = ledMat(2, new THREE.Vector2(3600, 4));
    this.matFloor = ledMat(3, new THREE.Vector2(960, 6));

    this.emissive = [];   // materials whose emission follows day/night
    this.receivers = [];
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.matrixAutoUpdate = false;
      o.updateMatrix();
      const m = o.material;
      switch (m.name) {
        case 'Globe_LED': o.material = this.globe.material; o.frustumCulled = false; break;
        case 'LED_Ribbon': o.material = this.matRibbon; break;
        case 'LED_Floor': o.material = this.matFloor; break;
        case 'stage_deck':
          m.roughness = 0.22; m.metalness = 0.2; o.receiveShadow = true; this.receivers.push(o); break;
        case 'stage_black': case 'floor_cover':
          o.receiveShadow = true; break;
        case 'flood_lens': case 'exit_sign': case 'facade_band': case 'aisle_light':
          this.emissive.push({ m, base: m.emissiveIntensity }); break;
        case 'truss':
          m.roughness = 0.35; m.metalness = 0.9; break;
        case 'seat':
          m.roughness = 0.6; break;
        default: break;
      }
    });
    // keep the shadow map cheap: only the stage-related meshes receive shadows

    // sky dome
    this.skyU = { uDay: { value: 0 }, uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0.4, 0.55, -0.5).normalize() }, uGlow: { value: new THREE.Color() } };
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16),
      new THREE.ShaderMaterial({ uniforms: this.skyU, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false }));
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    scene.add(sky);
    this.sky = sky;

    this.pattern = 0; this.patMix = 1; this.flash = 0;
  }

  // show looks live on the globe; the ribbon boards and plinth strip follow the beat on their own
  setPattern(p) {
    p = ((p % 6) + 6) % 6;
    this.globe.setMode(p);
    if (p === this.pattern) return;
    this.ledUniforms.uPrev.value = this.pattern;
    this.pattern = p; this.ledUniforms.uPattern.value = p; this.patMix = 0;
  }

  flashScreens(amount = 1) { this.flash = Math.max(this.flash, amount); this.globe.flashPanels(amount); }

  update(dt, t, colA, colB, day, fog) {
    const U = this.ledUniforms;
    U.uTime.value = t;
    U.uBeat.value = state.beat;
    this.patMix = Math.min(1, this.patMix + dt * 1.2);
    U.uPatMix.value = this.patMix;
    this.flash = Math.max(0, this.flash - dt * 2.2);
    let strobe = 0;
    if (state.strobe && !state.blackout) strobe = (Math.floor(t * 12) % 2) * 0.6;
    U.uFlash.value = this.flash * 3 + strobe;
    U.uRainbow.value = state.color === 'rainbow' ? 1 : 0;
    U.uBlack.value = damp(U.uBlack.value, state.blackout ? 0.97 : 0, 8, dt);
    U.uBright.value = 1.5 * state.brightness;
    U.uDay.value = day;
    U.uColA.value.copy(colA);
    U.uColB.value.copy(colB);
    U.uFogCol.value.copy(fog.color);
    U.uFogDen.value = fog.density;
    this.globe.update(dt, t, colA, colB, day, fog);
    this.skyU.uDay.value = day;
    this.skyU.uTime.value = t;
    this.skyU.uGlow.value.copy(colA);
    const nightGlow = 1 - day;
    for (const e of this.emissive) e.m.emissiveIntensity = e.base * (e.m.name === 'flood_lens' ? 0.25 + day * 3 : 0.4 + nightGlow * 0.8);
  }
}
