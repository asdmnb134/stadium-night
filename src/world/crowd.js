import * as THREE from 'three';
import { state, rng, clamp, damp, BEAT } from '../core/state.js';

// ---------------------------------------------------------------------------------------------
// Crowd: ~57k spectators placed by Blender (crowd_spots.bin). Four body variants × three mesh
// LODs (Blender decimated) + a procedural impostor for the far field. All motion runs in the
// vertex shader: arms rotate about shoulder/elbow pivots using per-vertex weights baked into
// COLOR_0 (R = upper-arm weight, G = forearm weight, B = clothing region / 8).
// The CPU only buckets visible people into LOD groups (frustum + distance) a few times a second.
// ---------------------------------------------------------------------------------------------

export const MAX_HITS = 12;

const COMMON = /* glsl */ `
uniform float uTime, uBeat, uEnergy, uJump, uCheer, uWaveA, uWaveOn, uPhones, uHolderFrac, uPaused;
uniform vec3 uShL[4], uShR[4], uElL[4], uElR[4], uHand[4];

float h11(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c,s,0., -s,c,0., 0.,0.,1.); }

// a = abduction (raise sideways), f = forward flexion, b = elbow flexion (radians)
struct Pose { float aL, fL, bL, aR, fR, bR, lift, lean, holder, flash; };

float waveAmount(vec3 p) {
  float ang = atan(p.x, p.z);
  float d = abs(mod(ang - uWaveA + 3.14159, 6.28318) - 3.14159);
  return uWaveOn * (1.0 - smoothstep(0.05, 0.32, d));
}

Pose makePose(vec4 ip, vec4 id) {
  Pose P;
  float s0 = id.x, s1 = id.y;
  float zone = id.w;
  float t = uTime;
  float near = zone < 0.5 ? smoothstep(10.0, -30.0, ip.z) * 0.25 : 0.0;   // floor fans by the barricade go harder
  float e = clamp(uEnergy * (0.45 + 0.9 * s1) + near + uCheer * 0.6, 0.0, 1.5);
  float b = uBeat + (s1 - 0.5) * 0.3 + (s0 > 0.93 ? 0.5 : 0.0);         // personal timing, some on the off-beat
  float bf = fract(b);
  float pump = pow(1.0 - bf, 2.5);                                       // sharp hit on each beat
  float slow = sin(t * (0.7 + s1 * 0.5) + s0 * 40.0);

  P.lift = e * 0.05 * pump * step(0.18, s1);
  P.lean = slow * 0.035 * (0.4 + e) + sin(uBeat * 1.5708 + s0 * 30.0) * 0.02 * e;
  P.aL = 0.0; P.fL = 0.12 * slow; P.bL = 0.25 + 0.15 * slow;
  P.aR = 0.0; P.fR = -0.1 * slow; P.bR = 0.25;
  P.holder = 0.0; P.flash = 0.0;

  float holderFrac = uHolderFrac;
  if (s0 < holderFrac) {
    // phone up, recording or flashlight-swaying
    P.holder = 1.0;
    P.flash = uPhones;
    float sway = sin(t * 1.3 + s1 * 20.0) * 0.32 * uPhones;
    P.aR = 0.35 + sway; P.fR = 2.05 + 0.25 * s1; P.bR = 0.75 - 0.2 * uPhones;
    P.aL = 0.0; P.fL = 0.2 * e; P.bL = 0.4 + 0.5 * e * pump;
  } else if (s0 < 0.52) {
    // fist pumper
    float k = clamp(e * 1.2 - 0.15, 0.0, 1.0);
    P.aR = 0.35 * k; P.fR = mix(0.1, 2.3 + 0.5 * pump, k); P.bR = mix(0.3, 0.9 - 0.7 * pump, k);
    if (s1 > 0.6) { P.aL = P.aR; P.fL = P.fR; P.bL = P.bR; }
  } else if (s0 < 0.68) {
    // hands up, waving side to side
    float k = clamp((e - 0.3) * 1.6, 0.0, 1.0);
    float w = sin(uBeat * 1.5708 + s1 * 6.0) * 0.35;
    P.aL = k * (2.1 + w); P.aR = k * (2.1 - w); P.fL = P.fR = k * 0.35; P.bL = P.bR = 0.2;
  } else if (s0 < 0.8) {
    // clapping on the beat
    float k = clamp(e * 1.5, 0.0, 1.0);
    float c = smoothstep(0.0, 0.18, bf) * (1.0 - smoothstep(0.18, 0.5, bf));
    P.aL = P.aR = k * (-0.25 + 0.3 * (1.0 - c)); P.fL = P.fR = k * 1.25; P.bL = P.bR = k * 1.45;
  }

  // crowd cheer: arms up for most, staggered
  float cheer = clamp(uCheer * (0.6 + s0 * 0.9) - s1 * 0.2, 0.0, 1.0) * (1.0 - P.holder * 0.7);
  float cw = sin(t * 6.0 + s0 * 50.0) * 0.25;
  P.aL = mix(P.aL, 2.45 + cw, cheer); P.aR = mix(P.aR, 2.45 - cw, cheer);
  P.fL = mix(P.fL, 0.25, cheer); P.fR = mix(P.fR, 0.25, cheer);
  P.bL = mix(P.bL, 0.25, cheer); P.bR = mix(P.bR, 0.25, cheer);

  // jumping (pulses on each beat while uJump > 0)
  float jf = fract(uBeat + (s1 - 0.5) * 0.12);
  float jump = uJump * clamp(0.5 + s0, 0.0, 1.0) * max(0.0, sin(3.14159 * clamp(jf / 0.6, 0.0, 1.0)));
  P.lift += jump * 0.34;
  float ja = clamp(uJump * 1.5, 0.0, 1.0) * step(0.35, s1);
  P.aL = mix(P.aL, 2.6, ja * (1.0 - P.holder)); P.aR = mix(P.aR, 2.6, ja * (1.0 - P.holder));

  // Mexican wave
  float wv = waveAmount(ip.xyz) * (0.7 + 0.3 * s1);
  P.lift += wv * 0.3;
  P.aL = mix(P.aL, 2.75, wv); P.aR = mix(P.aR, 2.75, wv);
  P.fL = mix(P.fL, 0.15, wv); P.fR = mix(P.fR, 0.15, wv);
  P.bL = mix(P.bL, 0.05, wv); P.bR = mix(P.bR, 0.05, wv);
  return P;
}

vec3 armMove(vec3 p, float wU, float wF, vec3 sh, vec3 el, float a, float f, float b, float side) {
  vec3 q = el + rotX(-b) * (p - el);
  p = mix(p, q, wF);
  vec3 r = sh + (rotX(-f) * rotZ(side * a)) * (p - sh);
  return mix(p, r, wU);
}
vec3 armNormal(vec3 n, float wU, float wF, float a, float f, float b, float side) {
  n = normalize(mix(n, rotX(-b) * n, wF));
  return normalize(mix(n, (rotX(-f) * rotZ(side * a)) * n, wU));
}
`;

const LIGHTING = /* glsl */ `
uniform vec3 uAmb, uStageCol, uStagePos, uSunDir, uSunCol, uFlashCol, uFogCol;
uniform float uFogDen;
uniform vec4 uHitP[${MAX_HITS}];
uniform vec3 uHitC[${MAX_HITS}];

vec3 crowdLight(vec3 wp, vec3 n) {
  vec3 L = uAmb * (0.6 + 0.4 * n.y);
  vec3 ts = uStagePos - wp;
  float ds = length(ts);
  L += uStageCol * max(0.15, dot(n, ts / ds) * 0.5 + 0.5) * (60.0 / (60.0 + ds * ds * 0.012));
  L += uSunCol * max(0.0, dot(n, uSunDir));
  L += uFlashCol * max(0.2, n.y * 0.5 + 0.5);
  for (int i = 0; i < ${MAX_HITS}; i++) {
    vec4 h = uHitP[i];
    vec3 d = wp - h.xyz;
    float r2 = h.w * h.w;
    float k = max(0.0, 1.0 - dot(d.xz, d.xz) / r2);
    L += uHitC[i] * k * k * max(0.35, n.y);
  }
  return L;
}
vec3 applyFog(vec3 c, float depth) {
  float f = 1.0 - exp(-uFogDen * uFogDen * depth * depth);
  return mix(c, uFogCol, clamp(f, 0.0, 1.0));
}
`;

// region palettes (sRGB 0..255), converted to linear in JS
const TOPS = [[14, 14, 15], [12, 12, 12], [20, 20, 22], [225, 225, 220], [70, 70, 74], [120, 20, 18], [24, 34, 64],
  [58, 62, 40], [170, 150, 120], [36, 36, 38], [200, 70, 30], [90, 30, 80], [16, 16, 16], [240, 240, 236], [110, 110, 112]];
const PANTS = [[36, 52, 84], [22, 30, 50], [14, 14, 15], [18, 18, 19], [120, 104, 80], [70, 70, 72], [46, 64, 98]];
const SKIN = [[58, 36, 26], [84, 54, 39], [120, 80, 56], [160, 112, 82], [198, 150, 118], [224, 182, 150], [104, 68, 48]];
const HAIR = [[12, 10, 9], [22, 16, 12], [46, 30, 20], [90, 62, 36], [170, 140, 90], [14, 12, 10], [120, 40, 30]];
const SHOES = [[230, 230, 228], [14, 14, 14], [60, 60, 62], [200, 196, 186]];

function lin(c) { return c.map((v) => Math.pow(v / 255, 2.2)); }
function pal(name, arr) {
  return `vec3 ${name}(float h){ int i = int(h * ${arr.length}.0) % ${arr.length};\n` +
    arr.map((c, i) => `  if (i == ${i}) return vec3(${lin(c).map((v) => v.toFixed(4)).join(',')});`).join('\n') +
    '\n  return vec3(0.1); }\n';
}
const PALETTES = pal('palTop', TOPS) + pal('palPants', PANTS) + pal('palSkin', SKIN) + pal('palHair', HAIR) + pal('palShoe', SHOES);

const MESH_VS = /* glsl */ `
${COMMON}
attribute vec4 iPos;    // x y z yaw
attribute vec4 iData;   // seed0 seed1 variant zone
uniform int uVar;
varying vec3 vWorld, vN, vAlb;
varying float vEmis, vDepth;
${PALETTES}
void main() {
  Pose P = makePose(iPos, iData);
  vec3 p = position;
  vec3 n = normal;
  float wU = color.r, wF = color.g;
  int reg = int(color.b * 8.0 + 0.5);
  float side = p.x > 0.0 ? 1.0 : -1.0;
  vec3 sh = side > 0.0 ? uShL[uVar] : uShR[uVar];
  vec3 el = side > 0.0 ? uElL[uVar] : uElR[uVar];
  float a = side > 0.0 ? P.aL : P.aR;
  float f = side > 0.0 ? P.fL : P.fR;
  float b = side > 0.0 ? P.bL : P.bR;
  if (wU > 0.001) {
    p = armMove(p, wU, wF, sh, el, a, f, b, side);
    n = armNormal(n, wU, wF, a, f, b, side);
  }
  // phone: collapse unless this person is holding one up
  vEmis = 0.0;
  if (reg == 5) {
    if (P.holder < 0.5) p = uHand[uVar];
    vEmis = 1.0;
  }
  float s = 0.94 + 0.12 * iData.y;
  mat3 R = rotY(iPos.w) * rotZ(P.lean);
  vec3 wp = iPos.xyz + R * (p * s) + vec3(0.0, P.lift, 0.0);
  vN = normalize(R * n);
  vWorld = wp;
  float h0 = iData.x * 7.31 + iData.y * 3.17;
  if (reg == 0) vAlb = palSkin(fract(h0 * 1.7));
  else if (reg == 1) vAlb = palTop(fract(h0 * 2.3));
  else if (reg == 2) vAlb = palPants(fract(h0 * 3.1));
  else if (reg == 3) vAlb = palShoe(fract(h0 * 5.7));
  else if (reg == 4) vAlb = palHair(fract(h0 * 4.3));
  else vAlb = vec3(0.02);
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const MESH_FS = /* glsl */ `
${LIGHTING}
uniform float uPhones;
varying vec3 vWorld, vN, vAlb;
varying float vEmis, vDepth;
void main() {
  vec3 n = normalize(vN);
  vec3 c = vAlb * crowdLight(vWorld, n);
  if (vEmis > 0.5) c = vec3(0.5, 0.6, 0.8) * 0.9 + vec3(0.4) * uPhones;
  gl_FragColor = vec4(applyFog(c, vDepth), 1.0);
}
`;

// Far-field impostor: camera-facing (cylindrical) quad with a procedural silhouette.
const BB_VS = /* glsl */ `
${COMMON}
attribute vec4 iPos;
attribute vec4 iData;
varying vec2 vUv;
varying vec3 vWorld;
varying float vDepth, vArmL, vArmR;
varying vec3 vTop, vPants, vSkin;
${PALETTES}
void main() {
  Pose P = makePose(iPos, iData);
  float s = 0.94 + 0.12 * iData.y;
  vec3 base = iPos.xyz + vec3(0.0, P.lift, 0.0);
  vec3 toCam = cameraPosition - base; toCam.y = 0.0;
  vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x));
  vec2 q = position.xy;                         // x in [-0.5,0.5], y in [0,1]
  vec3 wp = base + right * q.x * 0.95 * s + vec3(0.0, q.y * 2.3 * s, 0.0);
  vUv = vec2(q.x + 0.5, q.y);
  vArmL = clamp(P.aL / 2.6 + (P.holder > 0.5 ? 0.0 : 0.0), 0.0, 1.0);
  vArmR = clamp(max(P.aR / 2.6, P.holder * 0.8), 0.0, 1.0);
  float h0 = iData.x * 7.31 + iData.y * 3.17;
  vTop = palTop(fract(h0 * 2.3)); vPants = palPants(fract(h0 * 3.1)); vSkin = palSkin(fract(h0 * 1.7));
  vWorld = wp;
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const BB_FS = /* glsl */ `
${LIGHTING}
varying vec2 vUv;
varying vec3 vWorld;
varying float vDepth, vArmL, vArmR;
varying vec3 vTop, vPants, vSkin;
float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
void main() {
  vec2 p = vec2((vUv.x - 0.5) * 0.95, vUv.y * 2.3);   // metres
  vec3 alb = vec3(-1.0);
  if (length((p - vec2(0.0, 1.62)) * vec2(1.0, 0.85)) < 0.11) alb = vSkin;
  else if (abs(p.x) < 0.2 - 0.03 * smoothstep(1.2, 1.45, p.y) && p.y > 0.86 && p.y < 1.48) alb = vTop;
  else if (abs(p.x) < 0.16 && p.y < 0.9 && (abs(p.x) > 0.018 || p.y > 0.72)) alb = vPants;
  else {
    float al = vArmL * 2.6, ar = vArmR * 2.6;
    vec2 sl = vec2(0.19, 1.42), sr = vec2(-0.19, 1.42);
    vec2 hl = sl + vec2(sin(al + 0.3), -cos(al + 0.3)) * 0.62;
    vec2 hr = sr + vec2(-sin(ar + 0.3), -cos(ar + 0.3)) * 0.62;
    if (seg(p, sl, hl) < 0.05 || seg(p, sr, hr) < 0.05) alb = vTop * 0.8 + vSkin * 0.2;
  }
  if (alb.x < 0.0) discard;
  vec3 c = alb * crowdLight(vWorld, vec3(0.0, 0.6, 0.0));
  gl_FragColor = vec4(applyFog(c, vDepth), 1.0);
}
`;

const PHONE_VS = /* glsl */ `
${COMMON}
attribute vec4 iPos;
attribute vec4 iData;
uniform float uPxScale;
uniform vec3 uStagePos;
varying float vI, vFlash;
void main() {
  Pose P = makePose(iPos, iData);
  int v = int(iData.z + 0.5);
  vec3 hp = armMove(uHand[v] + vec3(0.0, 0.05, 0.02), 1.0, 1.0, uShR[v], uElR[v], P.aR, P.fR, P.bR, -1.0);
  float s = 0.94 + 0.12 * iData.y;
  vec3 wp = iPos.xyz + rotY(iPos.w) * rotZ(P.lean) * (hp * s) + vec3(0.0, P.lift, 0.0);
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  float dist = -mv.z;
  gl_Position = projectionMatrix * mv;
  // flashlight points toward the stage; from behind you mostly see the screen glow
  vec3 fwd = normalize(uStagePos - wp + vec3(0.0, 8.0, 0.0));
  vec3 toCam = normalize(cameraPosition - wp);
  float facing = max(0.0, dot(fwd, toCam));
  float tw = 0.75 + 0.25 * sin(uTime * (2.0 + iData.y * 3.0) + iData.x * 60.0);
  vFlash = P.flash;
  vI = P.holder * mix(0.35, 1.0 + 2.5 * pow(facing, 3.0), P.flash) * tw;
  float sz = uPxScale * (0.16 + 0.22 * P.flash) / max(dist, 1.0);
  gl_PointSize = P.holder > 0.5 ? clamp(sz, 1.6, 22.0) : 0.0;
  if (P.holder < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const PHONE_FS = /* glsl */ `
varying float vI, vFlash;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d) * 2.0;
  float core = smoothstep(0.55, 0.0, r);
  float halo = smoothstep(1.0, 0.0, r) * 0.35;
  vec3 col = mix(vec3(0.55, 0.7, 1.0), vec3(1.0, 0.98, 0.94), vFlash);
  float a = (core + halo) * vI;
  if (a < 0.01) discard;
  gl_FragColor = vec4(col * a * 2.2, 1.0);
}
`;

export class Crowd {
  constructor(assets, scene) {
    this.scene = scene;
    const meta = assets.crowdMeta.variants;
    const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);

    this.uniforms = {
      uTime: { value: 0 }, uBeat: { value: 0 }, uEnergy: { value: 0.5 }, uJump: { value: 0 }, uCheer: { value: 0 },
      uWaveA: { value: 0 }, uWaveOn: { value: 0 }, uPhones: { value: 1 }, uHolderFrac: { value: 0.2 }, uPaused: { value: 0 },
      uShL: { value: meta.map((m) => V(m.shoulderL)) }, uShR: { value: meta.map((m) => V(m.shoulderR)) },
      uElL: { value: meta.map((m) => V(m.elbowL)) }, uElR: { value: meta.map((m) => V(m.elbowR)) },
      uHand: { value: meta.map((m) => V(m.hand)) },
      uAmb: { value: new THREE.Color(0.05, 0.05, 0.06) }, uStageCol: { value: new THREE.Color(0.3, 0.3, 0.3) },
      uStagePos: { value: new THREE.Vector3(0, 8, 0) }, uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.4).normalize() },
      uSunCol: { value: new THREE.Color(0, 0, 0) }, uFlashCol: { value: new THREE.Color(0, 0, 0) },
      uFogCol: { value: new THREE.Color(0, 0, 0) }, uFogDen: { value: 0.004 },
      uHitP: { value: Array.from({ length: MAX_HITS }, () => new THREE.Vector4(0, -999, 0, 1)) },
      uHitC: { value: Array.from({ length: MAX_HITS }, () => new THREE.Color(0, 0, 0)) },
      uPxScale: { value: 600 },
    };

    // ---- spots + per-person seeds
    const { count, data } = assets.spots;
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.rec = new Float32Array(count * 8);
    this.variant = new Uint8Array(count);
    const r = rng(1234);
    const perVar = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      const x = data[i * 5], y = data[i * 5 + 1], z = data[i * 5 + 2], yaw = data[i * 5 + 3], zone = data[i * 5 + 4];
      const s0 = r(), s1 = r();
      const v = Math.min(3, Math.floor(r() * 4));
      this.pos.set([x, y, z], i * 3);
      // small personal yaw jitter so rows don't look combed
      this.rec.set([x, y, z, yaw + (r() - 0.5) * 0.5, s0, s1, v, zone], i * 8);
      this.variant[i] = v;
      perVar[v]++;
    }

    // ---- meshes: one InstancedBufferGeometry per (lod, variant)
    this.buckets = [];   // [lod][variant] -> { geo, buf, n }
    const byName = {};
    assets.crowd.scene.traverse((o) => { if (o.isMesh) byName[o.name] = o; });
    const baseMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: MESH_VS, fragmentShader: MESH_FS, vertexColors: true,
    });
    this.group = new THREE.Group();
    this.group.name = 'Crowd';
    for (let l = 0; l < 3; l++) {
      this.buckets[l] = [];
      for (let v = 0; v < 4; v++) {
        const src = byName[`crowd_v${v}_lod${l}`];
        if (!src) throw new Error(`crowd mesh crowd_v${v}_lod${l} missing`);
        const g = new THREE.InstancedBufferGeometry();
        g.index = src.geometry.index;
        for (const k of ['position', 'normal', 'color']) g.setAttribute(k, src.geometry.getAttribute(k));
        const b = this.makeBucket(g, perVar[v]);
        const mat = baseMat.clone();
        mat.uniforms = { ...this.uniforms, uVar: { value: v } };
        const mesh = new THREE.Mesh(g, mat);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        this.buckets[l][v] = b;
      }
    }
    // impostors
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    quad.setIndex([0, 1, 2, 0, 2, 3]);
    this.bb = this.makeBucket(quad, count);
    const bbMesh = new THREE.Mesh(quad, new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: BB_VS, fragmentShader: BB_FS }));
    bbMesh.frustumCulled = false;
    this.group.add(bbMesh);

    // phone lights: static list of everyone who might ever hold a phone up (seed0 < 0.7)
    const ph = [];
    for (let i = 0; i < count; i++) if (this.rec[i * 8 + 4] < 0.7) ph.push(i);
    const pp = new Float32Array(ph.length * 4), pd = new Float32Array(ph.length * 4), pos3 = new Float32Array(ph.length * 3);
    ph.forEach((i, k) => {
      pp.set(this.rec.subarray(i * 8, i * 8 + 4), k * 4);
      pd.set(this.rec.subarray(i * 8 + 4, i * 8 + 8), k * 4);
      pos3.set(this.pos.subarray(i * 3, i * 3 + 3), k * 3);
    });
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos3, 3));
    pg.setAttribute('iPos', new THREE.BufferAttribute(pp, 4));
    pg.setAttribute('iData', new THREE.BufferAttribute(pd, 4));
    this.phones = new THREE.Points(pg, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: PHONE_VS, fragmentShader: PHONE_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.phones.frustumCulled = false;
    this.phones.renderOrder = 5;
    this.group.add(this.phones);
    scene.add(this.group);

    // LOD distances (metres) per quality level
    this.lod = { high: [16, 45, 95], medium: [11, 32, 70], low: [7, 22, 48] };
    this.level = 'high';
    this.frustum = new THREE.Frustum();
    this.pv = new THREE.Matrix4();
    this.lastCam = new THREE.Vector3(1e9, 0, 0);
    this.lastQuat = new THREE.Quaternion();
    this.lastFov = 0;
    this.timer = 0;
    this.exclude = new THREE.Vector3(1e9, 0, 0);   // spot hidden under an audience camera
    this.stats = { lod: [0, 0, 0, 0] };

    // dynamics
    this.cheer = 0; this.jump = 0; this.jumpTimer = 0; this.waveOn = 0; this.waveA = 0; this.waveTimer = 0;
    this.phoneLevel = 1;
  }

  makeBucket(geo, cap) {
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.max(1, cap) * 8), 8, 1);
    buf.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', new THREE.InterleavedBufferAttribute(buf, 4, 0));
    geo.setAttribute('iData', new THREE.InterleavedBufferAttribute(buf, 4, 4));
    geo.instanceCount = 0;
    return { geo, buf, n: 0 };
  }

  // --- reactions (called by UI / show director)
  doCheer(amount = 1) { this.cheer = Math.max(this.cheer, amount); }
  doJump(beats = 4) { this.jumpTimer = Math.max(this.jumpTimer, beats * BEAT); }
  doWave() { this.waveTimer = 14; this.waveA = Math.atan2(30, -60); }

  setQuality(level) { this.level = level; this.lastCam.set(1e9, 0, 0); }

  rebucket(camera) {
    const [L0, L1, L2] = this.lod[this.level];
    const fovK = camera.fov / 52;
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const pl = this.frustum.planes;
    const P = new Float32Array(24);
    for (let k = 0; k < 6; k++) { P[k * 4] = pl[k].normal.x; P[k * 4 + 1] = pl[k].normal.y; P[k * 4 + 2] = pl[k].normal.z; P[k * 4 + 3] = pl[k].constant; }
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    const ex = this.exclude.x, ez = this.exclude.z;
    const b0 = this.buckets[0], b1 = this.buckets[1], b2 = this.buckets[2], bb = this.bb;
    for (const row of this.buckets) for (const b of row) b.n = 0;
    bb.n = 0;
    const pos = this.pos, rec = this.rec, vari = this.variant;
    const l0 = (L0 / fovK) ** 2, l1 = (L1 / fovK) ** 2, l2 = (L2 / fovK) ** 2;
    for (let i = 0, n = this.count; i < n; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1] + 0.9, z = pos[i * 3 + 2];
      let vis = true;
      for (let k = 0; k < 24; k += 4) {
        if (P[k] * x + P[k + 1] * y + P[k + 2] * z + P[k + 3] < -1.3) { vis = false; break; }
      }
      if (!vis) continue;
      const dx = x - cx, dy = y - cy, dz = z - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if ((x - ex) * (x - ex) + (z - ez) * (z - ez) < 3.3) continue;
      let b;
      if (d2 < l0) b = b0[vari[i]];
      else if (d2 < l1) b = b1[vari[i]];
      else if (d2 < l2) b = b2[vari[i]];
      else b = bb;
      b.buf.array.set(rec.subarray(i * 8, i * 8 + 8), b.n * 8);
      b.n++;
    }
    const st = this.stats.lod;
    st[0] = st[1] = st[2] = 0;
    for (let l = 0; l < 3; l++) for (const b of this.buckets[l]) { this.flush(b); st[l] += b.n; }
    this.flush(bb); st[3] = bb.n;
  }

  flush(b) {
    b.geo.instanceCount = b.n;
    b.buf.clearUpdateRanges();
    b.buf.addUpdateRange(0, Math.max(1, b.n) * 8);
    b.buf.needsUpdate = true;
  }

  update(dt, t, camera) {
    const U = this.uniforms;
    // re-bucket when the camera has moved/rotated/zoomed noticeably, or every 0.5 s
    this.timer += dt;
    const moved = camera.position.distanceToSquared(this.lastCam) > 0.04 ||
      1 - Math.abs(camera.quaternion.dot(this.lastQuat)) > 1e-5 || camera.fov !== this.lastFov;
    if (moved || this.timer > 0.5) {
      this.rebucket(camera);
      this.lastCam.copy(camera.position); this.lastQuat.copy(camera.quaternion); this.lastFov = camera.fov;
      this.timer = 0;
    }

    this.cheer = Math.max(0, this.cheer - dt * 0.28);
    if (this.jumpTimer > 0) { this.jumpTimer -= dt; this.jump = Math.min(1, this.jump + dt * 4); }
    else this.jump = Math.max(0, this.jump - dt * 2.5);
    if (this.waveTimer > 0) {
      this.waveTimer -= dt;
      this.waveA += dt * 0.95;
      this.waveOn = Math.min(1, this.waveOn + dt * 2);
      if (this.waveTimer <= 0) this.waveTimer = 0;
    } else this.waveOn = Math.max(0, this.waveOn - dt * 1.5);
    this.phoneLevel = damp(this.phoneLevel, state.phones ? 1 : 0, 2.5, dt);

    U.uTime.value = t;
    U.uBeat.value = state.beat;
    U.uEnergy.value = state.energy * (state.playing && !state.paused ? 1 : 0.45);
    U.uCheer.value = clamp(this.cheer, 0, 1);
    U.uJump.value = this.jump;
    U.uWaveA.value = this.waveA;
    U.uWaveOn.value = this.waveOn;
    U.uPhones.value = this.phoneLevel;
    U.uHolderFrac.value = 0.06 + 0.1 * state.energy + this.phoneLevel * 0.5;
    U.uPxScale.value = window.innerHeight * 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 0.12;
  }
}
