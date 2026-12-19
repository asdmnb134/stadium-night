import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { state, schemeColor, damp, clamp, rng, hsv, BEAT } from '../core/state.js';
import { MAX_HITS } from './crowd.js';

// ---------------------------------------------------------------------------------------------
// Production lighting rig. Fixtures come from props.glb (Blender), positions from rig.json.
// Beams are additive "volumetric" cones whose length is found by ray-marching a height model
// of the venue; where they land in the audience they light the crowd shader (uHitP/uHitC).
// Only a few real three.js lights exist (wash, key, follow spot with shadow, flame flicker).
// ---------------------------------------------------------------------------------------------

const BEAM_VS = /* glsl */ `
attribute vec3 iStart, iDir, iCol;
attribute vec3 iPar;          // length, tan(half angle), intensity
varying float vT, vEdge, vDepth;
varying vec3 vCol, vWorld;
void main() {
  // guard every normalize: an unused beam has a zero direction, and normalize(0) is NaN on
  // NVIDIA/D3D. One NaN pixel is enough for bloom to smear a flickering black block over the screen.
  float dl = length(iDir);
  vec3 d = dl > 1e-5 ? iDir / dl : vec3(0.0, -1.0, 0.0);
  vec3 up = abs(d.y) < 0.95 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  vec3 cx = cross(up, d);
  vec3 x = cx / max(length(cx), 1e-5), y = cross(d, x);
  float t = position.z;                         // 0..1 along the beam
  float r = (iPar.y < 0.004 ? 0.03 : 0.16) + iPar.x * t * iPar.y;   // lasers are pencil-thin
  vec3 wp = iStart + d * (t * iPar.x) + (x * position.x + y * position.y) * r;
  vec3 rad = x * position.x + y * position.y;
  vec3 n = rad / max(length(rad), 1e-5);
  vec3 cv = cameraPosition - wp;
  vec3 v = cv / max(length(cv), 1e-5);
  vEdge = abs(dot(n, v));
  vT = t;
  vCol = dl > 1e-5 ? max(iCol * iPar.z, vec3(0.0)) : vec3(0.0);
  vWorld = wp;
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;
const BEAM_FS = /* glsl */ `
uniform float uTime, uHaze;
varying float vT, vEdge, vDepth;
varying vec3 vCol, vWorld;
float hash(vec3 p) { return fract(sin(dot(p, vec3(17.1, 31.7, 11.3))) * 43758.5453); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  // pow() never gets a base of exactly 0: NVIDIA's D3D compiler fuses the two pow() calls into
  // exp2(a*log2(x) + b*log2(y)) and turns 0 * inf into NaN pixels
  float t = clamp(vT, 0.0, 1.0);
  float core = pow(clamp(vEdge, 1e-4, 1.0), 2.2);
  float along = pow(max(1.0 - t, 1e-4), 1.4) * smoothstep(0.0, 0.02, t) + 0.25 * exp(-t * 30.0);
  float swirl = 0.55 + 0.45 * noise(vWorld * 0.35 + vec3(0.0, uTime * 0.25, uTime * 0.12));
  float near = smoothstep(1.0, 6.0, vDepth);    // don't fill the screen when the camera is inside a beam
  float a = core * along * swirl * uHaze * near;
  // last line of defence: clamp() maps NaN to 0 on D3D and keeps values inside half-float range
  gl_FragColor = vec4(clamp(vCol * a, 0.0, 1000.0), 1.0);
}
`;

const GLOW_VS = /* glsl */ `
attribute vec3 gCol;
attribute float gSize;
uniform float uPx;
varying vec3 vCol;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPx * gSize / max(-mv.z, 0.5), 0.0, 160.0);
  vCol = gCol;
}
`;
const GLOW_FS = /* glsl */ `
varying vec3 vCol;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-r * r * 5.0) + 0.6 * exp(-r * 18.0);
  if (a < 0.004) discard;
  gl_FragColor = vec4(vCol * a, 1.0);
}
`;

// height of whatever a beam would hit at (x, z): the globe, the pit, floor crowd, stands, roof
// the dome (a sphere cap sitting on the floor); set from rig.json in the LightRig constructor
let G_CY = -3.32, G_R = 17.32, BASE_R = 17.0, PIT_R = 23.0;
function surface(x, z) {
  const r2 = x * x + z * z;
  if (r2 < BASE_R * BASE_R) return G_CY + Math.sqrt(G_R * G_R - r2);
  if (r2 < PIT_R * PIT_R) return 0.06;
  // signed distance outside the rounded-rect bowl edge (A=44, B=64, R=28)
  const qx = Math.abs(x) - 16, qz = Math.abs(z) - 36;
  const d = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - 28;
  if (d < 0) return d < -3 ? 1.7 : 0.0;
  let h;
  if (d < 26) h = 1.6 + Math.max(0, d - 2) * 0.465;
  else if (d < 30) h = 13;
  else if (d < 44) h = 17.5 + (d - 30) * 0.634;
  else if (d < 47.5) h = 26.4;
  else if (d < 71.5) h = 30 + (d - 47.5) * 0.7;
  else return 60;
  return h + 1.6;
}

export class LightRig {
  constructor(assets, scene, renderer) {
    this.scene = scene;
    const rig = assets.rig;
    this.rig = rig;
    const R = rng(77);

    // ---------------- fixtures (moving heads + floor beams) ----------------
    this.fx = [];
    for (const m of rig.movingHeads) this.fx.push({ p: new THREE.Vector3(...m.p), hang: m.hang, row: m.row });
    for (const m of rig.floorBeams) this.fx.push({ p: new THREE.Vector3(...m.p), hang: false, row: 4 });
    const N = this.fx.length;
    this.N = N;
    for (let i = 0; i < N; i++) {
      const f = this.fx[i];
      f.dir = new THREE.Vector3(0, -0.4, 1).normalize();
      f.target = f.dir.clone();
      f.rand = R();
      f.len = 40;
      f.inten = 0;
      f.col = new THREE.Color(1, 1, 1);
      f.flip = f.hang ? 1 : -1;     // upright fixtures are mounted rotated 180° about Z
      f.idx = i;
      // in-the-round bookkeeping: bearing from the globe, outward + tangent unit vectors
      f.ang = Math.atan2(f.p.x, f.p.z);
      f.out = new THREE.Vector3(f.p.x, 0, f.p.z).normalize();
      f.tan = new THREE.Vector3(f.out.z, 0, -f.out.x);
      f.slot = (i % 5) / 2 - 1;      // -1..1 spread within a group
    }

    const parts = {};
    assets.props.scene.traverse((o) => {
      if (!o.isMesh) return;
      let top = o; while (top.parent && top.parent !== assets.props.scene) top = top.parent;
      (parts[top.name] ||= []).push(o);
    });
    const merged = (name) => {
      const list = parts[name];
      const geos = list.map((m) => { const g = m.geometry.clone(); m.updateWorldMatrix(true, false); g.applyMatrix4(m.matrixWorld); return g; });
      const g = mergeGeometries(geos.map((x) => { for (const k of Object.keys(x.attributes)) if (!['position', 'normal'].includes(k)) x.deleteAttribute(k); return x; }), true);
      const mats = list.map((m) => {
        const mm = m.material.clone();
        if (mm.name === 'lens') { mm.emissive = new THREE.Color(1, 1, 1); mm.emissiveIntensity = 2; }
        return mm;
      });
      return { g, mats };
    };
    const mk = (name, count) => {
      const { g, mats } = merged(name);
      const im = new THREE.InstancedMesh(g, mats, count);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      scene.add(im);
      return im;
    };
    this.mBase = mk('MH_Base', N);
    this.mYoke = mk('MH_Yoke', N);
    this.mHead = mk('MH_Head', N);
    const tmp = new THREE.Matrix4();
    for (let i = 0; i < N; i++) {
      const f = this.fx[i];
      f.root = new THREE.Matrix4().makeTranslation(f.p.x, f.p.y, f.p.z);
      if (!f.hang) f.root.multiply(tmp.makeRotationZ(Math.PI));
      this.mBase.setMatrixAt(i, f.root);
    }
    this.mBase.instanceMatrix.needsUpdate = true;

    // static effect hardware (spark machines, flame units, CO2 jets, blinders)
    const statics = [['SparkMachine', rig.sparks], ['FlameUnit', rig.flames], ['CO2Jet', rig.co2], ['Blinder', rig.blinders]];
    for (const [name, list] of statics) {
      const im = mk(name, list.length);
      list.forEach((s, i) => {
        const m = new THREE.Matrix4().makeTranslation(s.p[0], s.p[1], s.p[2]);
        if (name === 'Blinder') m.multiply(tmp.makeRotationY(s.yaw || 0)).multiply(tmp.makeRotationX(0.3));
        im.setMatrixAt(i, m);
      });
      im.instanceMatrix.needsUpdate = true;
    }

    // ---------------- beams ----------------
    const SEG = 18;
    const pos = [], idx = [];
    for (let j = 0; j <= 1; j++) for (let k = 0; k < SEG; k++) {
      const a = (k / SEG) * Math.PI * 2;
      pos.push(Math.cos(a), Math.sin(a), j);
    }
    for (let k = 0; k < SEG; k++) {
      const a = k, b = (k + 1) % SEG, c = SEG + k, d = SEG + ((k + 1) % SEG);
      idx.push(a, c, b, b, c, d);
    }
    this.laserSrc = (rig.lasers || []).map((l) => new THREE.Vector3(...l.p));
    this.laserDir = this.laserSrc.map(() => new THREE.Vector3(0, 1, 0));
    this.laserLevel = 0;
    const NB = N + rig.followSpots.length + this.laserSrc.length;   // + follow spots + lasers
    this.NB = NB;
    const bg = new THREE.InstancedBufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    bg.setIndex(idx);
    this.bStart = new THREE.InstancedBufferAttribute(new Float32Array(NB * 3), 3);
    this.bDir = new THREE.InstancedBufferAttribute(new Float32Array(NB * 3), 3);
    this.bCol = new THREE.InstancedBufferAttribute(new Float32Array(NB * 3), 3);
    this.bPar = new THREE.InstancedBufferAttribute(new Float32Array(NB * 3), 3);
    for (const a of [this.bStart, this.bDir, this.bCol, this.bPar]) a.setUsage(THREE.DynamicDrawUsage);
    bg.setAttribute('iStart', this.bStart); bg.setAttribute('iDir', this.bDir);
    bg.setAttribute('iCol', this.bCol); bg.setAttribute('iPar', this.bPar);
    bg.instanceCount = NB;
    this.beamU = { uTime: { value: 0 }, uHaze: { value: 1 } };
    this.beams = new THREE.Mesh(bg, new THREE.ShaderMaterial({
      uniforms: this.beamU, vertexShader: BEAM_VS, fragmentShader: BEAM_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }));
    this.beams.frustumCulled = false;
    this.beams.renderOrder = 10;
    scene.add(this.beams);

    // lens glows (fixtures + blinders + follow spots)
    // blinder lamp positions (4 per unit, along its face)
    this.blinders = rig.blinders.map((b) => {
      const c = new THREE.Vector3(...b.p), yaw = b.yaw || 0;
      const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      return [-0.4, -0.13, 0.13, 0.4].map((k) => c.clone().addScaledVector(side, k).addScaledVector(fwd, 0.2));
    });
    this.follow = rig.followSpots.map((b) => new THREE.Vector3(...b.p));
    const NG = N + this.blinders.length * 4 + this.follow.length;
    const gg = new THREE.BufferGeometry();
    this.gPos = new THREE.BufferAttribute(new Float32Array(NG * 3), 3);
    this.gCol = new THREE.BufferAttribute(new Float32Array(NG * 3), 3);
    this.gSize = new THREE.BufferAttribute(new Float32Array(NG), 1);
    for (const a of [this.gPos, this.gCol, this.gSize]) a.setUsage(THREE.DynamicDrawUsage);
    gg.setAttribute('position', this.gPos); gg.setAttribute('gCol', this.gCol); gg.setAttribute('gSize', this.gSize);
    this.glowU = { uPx: { value: 800 } };
    this.glows = new THREE.Points(gg, new THREE.ShaderMaterial({
      uniforms: this.glowU, vertexShader: GLOW_VS, fragmentShader: GLOW_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.glows.frustumCulled = false;
    this.glows.renderOrder = 11;
    scene.add(this.glows);

    // ---------------- real lights ----------------
    this.hemi = new THREE.HemisphereLight(0x223047, 0x080606, 0.25);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1dd, 0);
    this.sun.position.set(120, 160, -140);
    scene.add(this.sun);

    const G = rig.globe;

    G_CY = G.center[1]; G_R = G.radius; BASE_R = G.baseR || BASE_R; PIT_R = G.pitR;
    this.deckY = G.deckY;
    // colour wash from four of the towers onto the globe top
    this.wash = [];
    for (let k = 0; k < 4; k++) {
      const tw = rig.towers[k * 2];
      const s = new THREE.SpotLight(0xffffff, 0, 90, 0.2, 0.6, 2);
      s.position.set(tw[0] * 0.97, 25.2, tw[2] * 0.97);
      s.target.position.set(0, G.deckY - 1.5, 0);
      scene.add(s, s.target);
      this.wash.push(s);
    }
    // key light that stays in front of him as the platform turns
    this.key = new THREE.SpotLight(0xfff4e8, 0, 0, 0.12, 0.7, 2);
    this.key.position.set(0, G.deckY + 14, 28);
    scene.add(this.key, this.key.target);
    // follow spot from the roof catwalk with the only real-time shadow (performer onto the platform)
    this.followLight = new THREE.SpotLight(0xffffff, 0, 0, 0.05, 0.45, 2);
    this.followLight.position.set(...rig.followSpots[0].p);
    this.followLight.castShadow = true;
    this.followLight.shadow.mapSize.set(1024, 1024);
    this.followLight.shadow.camera.near = 60;
    this.followLight.shadow.camera.far = 110;
    this.followLight.shadow.bias = -0.0004;
    this.followLight.shadow.normalBias = 0.02;
    scene.add(this.followLight, this.followLight.target);
    // the globe's own glow onto the pit floor, barricade and the performer's underside
    this.globeLight = new THREE.PointLight(0xffffff, 0, 95, 2);
    this.globeLight.position.set(0, (G.height || 14) * 0.55, 0);
    scene.add(this.globeLight);
    // pyro flicker (flame ring round the globe)
    this.fire = new THREE.PointLight(0xff7a2a, 0, 70, 2);
    this.fire.position.set(0, 3.5, 0);
    scene.add(this.fire);

    // state
    this.pattern = 'sweep';
    this.dayLevel = 0;
    this.fireLevel = 0;
    this.patternTime = 0;
    this.chase = 0;
    this.blinderLevel = 0;
    this.strobeOn = 0;
    this.master = 0;
    this.fullStage = 0;
    this.hits = [];
    this.burstCol = new THREE.Color(0, 0, 0);
    this.kickLevel = 0;
    this.tmpC = [0, 0, 0];
    this.m4 = new THREE.Matrix4(); this.m4b = new THREE.Matrix4(); this.q = new THREE.Quaternion();
    this.v = new THREE.Vector3(); this.v2 = new THREE.Vector3();
    this.performer = new THREE.Vector3(0, this.deckY, 0);
  }

  setPattern(p) { if (p !== this.pattern) { this.pattern = p; this.patternTime = 0; } }
  blind(amount = 1) { this.blinderLevel = Math.max(this.blinderLevel, amount); }
  pyroFlash(amount = 1) { this.fireLevel = Math.max(this.fireLevel || 0, amount); }
  kick(k = 1) { this.kickLevel = Math.max(this.kickLevel || 0, k); }
  // a firework lights the whole bowl in its colour for a moment
  burst(hue, k = 1) {
    const c = [0, 0, 0]; hsv(c, hue, 0.7, 1);
    this.burstCol.r += c[0] * 0.5 * k; this.burstCol.g += c[1] * 0.5 * k; this.burstCol.b += c[2] * 0.5 * k;
  }

  // where fixture i wants to point (unit vector) for the active pattern
  // where fixture i wants to point (unit vector) for the active pattern. Rows: 0 roof ring (hung),
  // 1 tower cross-arms (hung), 2 tower caps (upright), 3 tower faces (upright), 4 pit floor beams.
  aim(f, i, t, out) {
    const b = state.beat;
    const N = this.N;
    const u = i / (N - 1) * 2 - 1;      // -1..1 across the rig
    const perf = this.performer;
    const top = this.deckY;
    let pat = state.movingSpots ? this.pattern : 'static';
    if (this.fullStage > 0.5) pat = 'wash';
    const floor = f.row === 4, hung = f.hang;
    switch (pat) {
      case 'sweep': {
        if (floor) {
          out.copy(f.out).multiplyScalar(0.45 * Math.sin(t * 0.7 + f.ang * 2)).addScaledVector(f.tan, 0.3 * Math.cos(t * 0.5 + f.ang)).y = 1;
          break;
        }
        const ang = f.ang + Math.sin(t * 0.45 + f.rand * 2.0) * 0.9;
        const r = 24 + Math.sin(t * 0.4 + u * 3.0) * 16;
        out.set(Math.sin(ang) * r, 2, Math.cos(ang) * r).sub(f.p);
        break;
      }
      case 'fan': {
        if (floor) { out.copy(f.out).multiplyScalar(0.42).y = 1; break; }          // a crown round the globe
        if (hung) {
          out.set(0, top + 2.5, 0).addScaledVector(f.tan, f.slot * 16 + Math.sin(t * 0.8 + f.ang) * 3).sub(f.p);
          break;
        }
        out.copy(f.out).multiplyScalar(0.35 + 0.25 * Math.sin(t * 0.8)).addScaledVector(f.tan, (i % 2 ? 0.35 : -0.35)).y = 1;
        break;
      }
      case 'ballyhoo': {
        const a = t * 1.3 + f.rand * 6.28;
        if (hung) out.set(0, 6, 0).sub(f.p).normalize().addScaledVector(f.tan, Math.cos(a) * 0.5).add(this.v2.set(0, Math.sin(a * 0.7) * 0.35, 0));
        else out.copy(f.out).multiplyScalar(Math.cos(a) * 0.6).addScaledVector(f.tan, Math.sin(a * 0.8) * 0.6).y = 1;
        break;
      }
      case 'performer': {
        out.copy(perf).add(this.v2.set(Math.sin(i * 2.1) * 0.4, 1.2, Math.cos(i * 1.3) * 0.4)).sub(f.p);
        break;
      }
      case 'sky': {
        const w = Math.sin(t * 0.5 + u * 3.0) * 0.15;
        if (hung) out.set(0, 48, 0).addScaledVector(f.tan, Math.sin(t * 0.4 + f.ang * 3) * 10).sub(f.p);   // canopy over the globe
        else if (floor) out.copy(f.out).multiplyScalar(0.06 + w * 0.3).y = 1;                                // pillar of light
        else out.copy(f.out).multiplyScalar(0.2 + w).addScaledVector(f.tan, w).y = 1;
        break;
      }
      case 'crowd': {
        const k = Math.floor(b / 2 + f.rand * 3);
        const h1 = Math.sin(k * 12.9 + i * 78.2) * 43758.5; const h2 = Math.sin(k * 39.3 + i * 11.7) * 24634.6;
        const ra = (h1 - Math.floor(h1)) * Math.PI * 2, rr = 15 + (h2 - Math.floor(h2)) * 75;
        out.set(Math.sin(ra) * rr, 3 + Math.max(0, rr - 45) * 0.6, Math.cos(ra) * rr).sub(f.p);
        break;
      }
      case 'wash': {
        if (floor) { out.copy(f.out).multiplyScalar(0.12).y = 1; break; }
        out.set(Math.sin(f.ang) * 1.5, top - 2.5 + f.slot, Math.cos(f.ang) * 1.5).sub(f.p);
        break;
      }
      default: { // static
        if (hung) out.set(0, 8, 0).sub(f.p);
        else out.copy(f.out).multiplyScalar(floor ? 0.2 : 0.3).y = 1;
      }
    }
    return out.normalize();
  }

  // lasers: from the platform rim (fanning out over the crowd) and from the towers (crossing the globe)
  aimLasers(t, colA) {
    const L = this.laserSrc.length;
    const b = state.beat;
    for (let j = 0; j < L; j++) {
      const p = this.laserSrc[j], d = this.laserDir[j];
      const ang = Math.atan2(p.x, p.z);
      if (p.y > 20) {        // tower lasers: scan across the top of the globe
        const s = Math.sin(t * 0.9 + j * 1.3);
        d.set(-p.x, this.deckY + 4 + s * 5 - p.y, -p.z).normalize().add(this.v2.set(Math.cos(ang) * s * 0.25, 0, -Math.sin(ang) * s * 0.25)).normalize();
      } else {               // platform lasers: a spinning fan just above the crowd's heads
        const a = ang + t * 0.6 + Math.sin(b * Math.PI * 0.25) * 0.4;
        const tilt = -0.18 + 0.12 * Math.sin(t * 1.3 + j);
        d.set(Math.sin(a), tilt, Math.cos(a)).normalize();
      }
    }
  }

  march(start, dir) {
    if (dir.y > 0.15) return { len: 110, hit: false };
    const p = this.v2;
    let prev = 0;
    for (let s = 2; s < 200; s += 1.5) {
      p.copy(start).addScaledVector(dir, s);
      if (p.y < surface(p.x, p.z)) {
        let lo = prev, hi = s;
        for (let k = 0; k < 5; k++) {
          const m = (lo + hi) / 2;
          p.copy(start).addScaledVector(dir, m);
          if (p.y < surface(p.x, p.z)) hi = m; else lo = m;
        }
        return { len: hi, hit: true };
      }
      prev = s;
    }
    return { len: 200, hit: false };
  }

  update(dt, t, camera, crowdU, performerPos, colA, globeGlow) {
    this.performer.copy(performerPos);
    this.patternTime += dt;
    this.beamU.uTime.value = t;
    const blackout = state.blackout;
    this.master = damp(this.master, blackout ? 0 : state.brightness, 10, dt);
    this.fullStage = damp(this.fullStage, state.fullStage ? 1 : 0, 4, dt);
    this.blinderLevel = Math.max(0, this.blinderLevel - dt * 2.6);
    this.fireLevel = Math.max(0, (this.fireLevel || 0) - dt * 3);
    const strobe = state.strobe && !blackout ? (Math.floor(t * 13) % 2) : -1;
    this.beamU.uHaze.value = damp(this.beamU.uHaze.value, (state.haze ? 0.38 + state.smoke * 0.55 : 0.14) * (1 - this.dayLevel * 0.85), 2, dt);

    const bf = state.beat % 1;
    const pulse = Math.pow(1 - bf, 2);
    const hits = [];
    const N = this.N;
    for (let i = 0; i < N; i++) {
      const f = this.fx[i];
      this.aim(f, i, t, f.target);
      const rate = this.pattern === 'crowd' ? 3.5 : 6;
      f.dir.lerp(f.target, 1 - Math.exp(-rate * dt)).normalize();

      // pan / tilt for the instanced yoke + head
      const lx = f.dir.x * f.flip, ly = f.dir.y * f.flip, lz = f.dir.z;
      const pan = Math.atan2(lx, lz);
      const tilt = -Math.asin(clamp(ly, -1, 1));
      this.m4.copy(f.root).multiply(this.m4b.makeRotationY(pan));
      this.mYoke.setMatrixAt(i, this.m4);
      this.m4.multiply(this.m4b.makeTranslation(0, -0.30, 0)).multiply(this.m4b.makeRotationX(tilt));
      this.mHead.setMatrixAt(i, this.m4);
      const head = this.v.setFromMatrixPosition(this.m4);
      f.head = f.head || new THREE.Vector3();
      f.head.copy(head);

      // colour + intensity
      schemeColor(this.tmpC, i, N, t);
      f.col.setRGB(this.tmpC[0], this.tmpC[1], this.tmpC[2]);
      let inten = 1;
      if (this.pattern === 'chase' || (state.playing && state.section === 'Hook')) inten = 0.35 + 0.65 * (Math.floor(state.beat * 2 + i * 0.25) % 4 === 0 ? 1 : 0.35);
      if (f.row === 4) inten *= 0.85 + pulse * 0.4;
      if (strobe >= 0) { inten = strobe; f.col.setRGB(1, 1, 1); }
      if (this.fullStage > 0.01) f.col.lerp(new THREE.Color(1, 0.97, 0.92), this.fullStage * 0.6);
      f.inten = inten * this.master;

      const m = this.march(head, f.dir);
      f.len = m.len;
      const k3 = i * 3;
      this.bStart.array[k3] = head.x + f.dir.x * 0.2; this.bStart.array[k3 + 1] = head.y + f.dir.y * 0.2; this.bStart.array[k3 + 2] = head.z + f.dir.z * 0.2;
      this.bDir.array[k3] = f.dir.x; this.bDir.array[k3 + 1] = f.dir.y; this.bDir.array[k3 + 2] = f.dir.z;
      this.bCol.array[k3] = f.col.r; this.bCol.array[k3 + 1] = f.col.g; this.bCol.array[k3 + 2] = f.col.b;
      const tanA = f.row === 4 ? 0.035 : 0.05;
      this.bPar.array[k3] = m.len; this.bPar.array[k3 + 1] = tanA; this.bPar.array[k3 + 2] = f.inten * 0.3;
      if (m.hit && f.inten > 0.02) {
        const hp = new THREE.Vector3().copy(head).addScaledVector(f.dir, m.len);
        if (hp.x * hp.x + hp.z * hp.z > PIT_R * PIT_R) hits.push({ p: hp, r: 0.8 + m.len * tanA * 1.2, c: f.col.clone().multiplyScalar(f.inten * 1.6) });
      }
      // lens glow
      this.gPos.setXYZ(i, head.x + f.dir.x * 0.22, head.y + f.dir.y * 0.22, head.z + f.dir.z * 0.22);
      const facing = Math.max(0, -this.v2.copy(head).sub(camera.position).normalize().dot(f.dir));
      const gi = f.inten * (f.row === 4 ? 0.15 + 0.9 * Math.pow(facing, 8) : 0.25 + 2.5 * Math.pow(facing, 6));
      this.gCol.setXYZ(i, f.col.r * gi, f.col.g * gi, f.col.b * gi);
      this.gSize.setX(i, f.row === 4 ? 0.45 : 0.9);   // floor units are small
    }

    // follow spots → performer
    const target = this.v.copy(performerPos).add(this.v2.set(0, 1.0, 0));
    const fsI = (state.playing ? 1 : 0.6) * this.master * (state.blackout ? 0 : 1);
    for (let j = 0; j < this.follow.length; j++) {
      const i = N + j, k3 = i * 3;
      const s = this.follow[j];
      const d = new THREE.Vector3().copy(target).sub(s);
      const len = d.length(); d.normalize();
      this.bStart.array.set([s.x, s.y, s.z], k3);
      this.bDir.array.set([d.x, d.y, d.z], k3);
      this.bCol.array.set([1, 0.96, 0.9], k3);
      this.bPar.array.set([len + 1.5, 0.014, fsI * 0.12], k3);
    }
    // lasers
    const want = state.lasers && !state.blackout ? 1 : 0;
    this.laserLevel = damp(this.laserLevel, want, 12, dt);
    this.aimLasers(t, colA);
    let lr = colA.r, lg = colA.g, lb = colA.b;
    if (state.color === 'white') { lr = 0.15; lg = 1.0; lb = 0.25; }     // classic green
    const lOn = this.laserLevel * this.master * (strobe >= 0 ? strobe : 1) * (0.75 + 0.25 * pulse);
    for (let j = 0; j < this.laserSrc.length; j++) {
      const i = N + this.follow.length + j, k3 = i * 3;
      const s = this.laserSrc[j], d = this.laserDir[j];
      if (state.color === 'rainbow') { schemeColor(this.tmpC, j, this.laserSrc.length, t); lr = this.tmpC[0]; lg = this.tmpC[1]; lb = this.tmpC[2]; }
      const m = lOn > 0.01 ? this.march(s, d) : { len: 1 };
      this.bStart.array.set([s.x, s.y, s.z], k3);
      this.bDir.array.set([d.x, d.y, d.z], k3);
      this.bCol.array.set([lr * 1.6, lg * 1.6, lb * 1.6], k3);
      this.bPar.array.set([Math.min(m.len, 140), 0.0012, lOn * 1.4], k3);
    }
    for (const a of [this.bStart, this.bDir, this.bCol, this.bPar]) a.needsUpdate = true;
    this.mYoke.instanceMatrix.needsUpdate = true;
    this.mHead.instanceMatrix.needsUpdate = true;

    // blinders + follow-spot lenses
    let gi = N;
    const bl = this.blinderLevel * (state.blackout ? 0 : 1);
    for (const lamps of this.blinders) {
      for (let k = 0; k < 4; k++) {
        const b = lamps[k];
        this.gPos.setXYZ(gi, b.x, b.y, b.z);
        this.gCol.setXYZ(gi, 3.5 * bl, 2.6 * bl, 1.6 * bl);
        this.gSize.setX(gi, 1.3);
        gi++;
      }
    }
    for (const s of this.follow) {
      this.gPos.setXYZ(gi, s.x, s.y, s.z);
      this.gCol.setXYZ(gi, 2.5 * fsI, 2.4 * fsI, 2.2 * fsI);
      this.gSize.setX(gi, 1.6);
      gi++;
    }
    this.gPos.needsUpdate = this.gCol.needsUpdate = this.gSize.needsUpdate = true;
    this.glowU.uPx.value = window.innerHeight * 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);

    // crowd light hits: keep the brightest MAX_HITS
    hits.sort((a, b) => (b.c.r + b.c.g + b.c.b) / b.r - (a.c.r + a.c.g + a.c.b) / a.r);
    for (let h = 0; h < MAX_HITS; h++) {
      const P = crowdU.uHitP.value[h], C = crowdU.uHitC.value[h];
      if (h < hits.length) { P.set(hits[h].p.x, hits[h].p.y, hits[h].p.z, hits[h].r); C.copy(hits[h].c); }
      else { P.set(0, -999, 0, 1); C.setRGB(0, 0, 0); }
    }

    // real lights
    const day = this.dayLevel || 0;
    const m = this.master;
    for (let w = 0; w < this.wash.length; w++) {
      const s = this.wash[w];
      schemeColor(this.tmpC, w * 3, 12, t);
      s.color.setRGB(this.tmpC[0], this.tmpC[1], this.tmpC[2]).lerp(new THREE.Color(1, 1, 1), this.fullStage * 0.5);
      s.intensity = (strobe >= 0 ? strobe * 7600 : 3800 * (0.75 + 0.35 * pulse + 0.5 * this.kickLevel)) * m * (1 + this.fullStage * 1.5);
    }
    const fy = this.facingYaw || 0;
    this.key.position.set(performerPos.x + Math.sin(fy) * 26, this.deckY + 13, performerPos.z + Math.cos(fy) * 26);
    this.key.target.position.copy(target);
    this.key.intensity = (2000 + this.fullStage * 3600) * m * (state.blackout ? 0 : 1);
    this.followLight.target.position.copy(target);
    this.followLight.intensity = 31000 * fsI;
    if (globeGlow) {
      this.globeLight.color.copy(globeGlow);
      const lum = Math.max(globeGlow.r, globeGlow.g, globeGlow.b, 1e-3);
      this.globeLight.color.multiplyScalar(1 / lum);
      this.globeLight.intensity = 5200 * lum;
    }
    this.fire.intensity = this.fireLevel * 320 * (0.7 + 0.3 * Math.random());

    // crowd-wide lighting terms
    const stageCol = crowdU.uStageCol.value;
    stageCol.copy(colA).multiplyScalar((0.25 + 0.2 * pulse) * m + this.fullStage * 0.4);
    if (globeGlow) { stageCol.r += globeGlow.r * 0.9; stageCol.g += globeGlow.g * 0.9; stageCol.b += globeGlow.b * 0.9; }
    stageCol.r += this.fireLevel * 0.6; stageCol.g += this.fireLevel * 0.25;
    const fl = bl * 0.9 + (strobe > 0 ? 0.45 : 0);
    this.burstCol.multiplyScalar(Math.exp(-dt * 3.2));
    this.kickLevel = Math.max(0, this.kickLevel - dt * 5);
    crowdU.uFlashCol.value.setRGB(fl, fl * 0.95, fl * 0.85).add(this.burstCol);
    crowdU.uAmb.value.setRGB(0.045 + day * 0.5, 0.048 + day * 0.55, 0.065 + day * 0.6);
    crowdU.uSunCol.value.setRGB(day * 1.6, day * 1.5, day * 1.35);
    this.hemi.intensity = 0.25 + day * 1.6;
    this.hemi.color.setRGB(0.13 + day * 0.4, 0.19 + day * 0.45, 0.28 + day * 0.5);
    this.sun.intensity = day * 3.2;
    this.beams.visible = this.master > 0.01;
  }
}
