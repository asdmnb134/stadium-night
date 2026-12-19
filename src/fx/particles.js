import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// GPU particle pools. The CPU only writes a particle's birth record (position, velocity, time,
// life, size, seed) into a ring buffer; motion, colour ramps and fading are evaluated in the
// vertex shader. Each pool is one instanced draw call of camera-facing quads; sparks are
// stretched along their screen-space velocity to read as streaks.
// ---------------------------------------------------------------------------------------------

const VS = /* glsl */ `
attribute vec4 aP0;     // pos.xyz, birth time
attribute vec4 aV0;     // vel.xyz, life
attribute vec4 aMisc;   // size, seed, spin, kind-specific
uniform float uTime, uDrag, uGrav, uGrowth, uStreak, uUp, uWind;
uniform float uPx;
varying vec2 vUv;
varying float vAge, vSeed;
varying float vDepth;
varying float vExtra;
void main() {
  vExtra = aMisc.w;
  float age = uTime - aP0.w;
  float life = aV0.w;
  float k = age / life;
  vAge = k; vSeed = aMisc.y;
  if (k < 0.0 || k > 1.0 || life <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float e = exp(-uDrag * age);
  vec3 drift = uDrag > 0.0 ? aV0.xyz * (1.0 - e) / uDrag : aV0.xyz * age;
  vec3 wp = aP0.xyz + drift + vec3(0.0, -0.5 * uGrav * age * age + uUp * age * age, 0.0);
  wp.x += uWind * age * age * 0.5;
  vec3 vel = aV0.xyz * e + vec3(0.0, -uGrav * age + 2.0 * uUp * age, 0.0);
  float size = aMisc.x * (1.0 + uGrowth * k);
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vDepth = -mv.z;
  if (vDepth < 0.8) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 c = position.xy;
  vUv = c + 0.5;
  if (uStreak > 0.0) {
    // stretch along the projected velocity
    vec4 mv2 = viewMatrix * vec4(wp - vel * uStreak, 1.0);
    vec2 d = mv.xy - mv2.xy;
    float L = length(d);
    vec2 dir = L > 1e-5 ? d / L : vec2(0.0, 1.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    mv.xy += nrm * c.x * size + dir * (c.y * (L + size));
  } else {
    float a = aMisc.z * age + aMisc.y * 6.28;
    float cs = cos(a), sn = sin(a);
    mv.xy += mat2(cs, sn, -sn, cs) * c * size;
  }
  gl_Position = projectionMatrix * mv;
}
`;

const FS_COMMON = /* glsl */ `
uniform vec3 uC0, uC1, uC2;
uniform float uAlpha, uTime, uFogDen;
uniform vec3 uTint, uFogCol;
varying vec2 vUv;
varying float vAge, vSeed, vDepth;
varying float vExtra;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
vec3 ramp(float k) { return k < 0.5 ? mix(uC0, uC1, k * 2.0) : mix(uC1, uC2, k * 2.0 - 1.0); }
`;

const FS_ADD = /* glsl */ `
${FS_COMMON}
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float a = smoothstep(1.0, 0.0, r);
#ifdef SOFT
  float n = noise(vUv * 3.0 + vSeed * 17.0 + uTime * 0.6);
  a *= smoothstep(0.15, 0.75, n + 0.35 * (1.0 - r));
#endif
  a *= pow(max(1.0 - vAge, 0.0), 1.3) * smoothstep(0.0, 0.05, vAge);
#ifdef HUE
  // firework stars: white-hot, then the shell's colour (hue in aMisc.w), crackling as they die
  vec3 hc = clamp(abs(mod(vExtra * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  vec3 base = mix(vec3(2.2, 2.0, 1.8), hc * 3.2 + 0.25, smoothstep(0.02, 0.22, vAge));
  float crackle = vAge > 0.65 ? step(0.45, hash(vec2(vSeed * 91.0, floor(uTime * 24.0)))) : 1.0;
  vec3 c = base * a * crackle * uAlpha * smoothstep(1.0, 6.0, vDepth);
#else
  vec3 c = ramp(vAge) * a * uAlpha * smoothstep(1.0, 6.0, vDepth);
#endif
  gl_FragColor = vec4(c, 1.0);
}
`;

const FS_ALPHA = /* glsl */ `
${FS_COMMON}
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float n = noise(vUv * 2.5 + vSeed * 13.0 + vec2(uTime * 0.05, -uTime * 0.04)) * 0.6
          + noise(vUv * 5.0 - vSeed * 7.0 + uTime * 0.08) * 0.4;
  float a = smoothstep(1.0, 0.2, r) * smoothstep(0.2, 0.75, n);
  a *= smoothstep(0.0, 0.18, vAge) * (1.0 - smoothstep(0.55, 1.0, vAge));
  a *= uAlpha * smoothstep(0.5, 4.0, vDepth);
  vec3 c = ramp(vAge) * uTint;
  float f = 1.0 - exp(-uFogDen * uFogDen * vDepth * vDepth);
  c = mix(c, uFogCol, clamp(f, 0.0, 1.0));
  gl_FragColor = vec4(c, a);
}
`;

export class ParticlePool {
  constructor(scene, opt) {
    this.cap = opt.cap;
    this.head = 0;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.p0 = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4);
    this.v0 = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4);
    this.misc = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4);
    for (const a of [this.p0, this.v0, this.misc]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aP0', this.p0); g.setAttribute('aV0', this.v0); g.setAttribute('aMisc', this.misc);
    g.instanceCount = this.cap;
    this.uniforms = {
      uTime: { value: 0 }, uDrag: { value: opt.drag ?? 0 }, uGrav: { value: opt.grav ?? 0 }, uGrowth: { value: opt.growth ?? 0 },
      uStreak: { value: opt.streak ?? 0 }, uUp: { value: opt.up ?? 0 }, uWind: { value: opt.wind ?? 0 }, uPx: { value: 1 },
      uC0: { value: new THREE.Color(...opt.c0) }, uC1: { value: new THREE.Color(...opt.c1) }, uC2: { value: new THREE.Color(...opt.c2) },
      uAlpha: { value: opt.alpha ?? 1 }, uTint: { value: new THREE.Color(1, 1, 1) },
      uFogCol: { value: new THREE.Color() }, uFogDen: { value: 0 },
    };
    const additive = opt.blend !== 'alpha';
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VS, fragmentShader: additive ? FS_ADD : FS_ALPHA,
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      defines: { ...(opt.soft ? { SOFT: 1 } : {}), ...(opt.hue ? { HUE: 1 } : {}) },
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opt.order ?? 20;
    scene.add(this.mesh);
    this.dirty = false;
    this.lo = Infinity; this.hi = -1;
  }

  emit(t, x, y, z, vx, vy, vz, life, size, spin = 0, extra = 0) {
    const i = this.head;
    this.head = (this.head + 1) % this.cap;
    this.p0.array.set([x, y, z, t], i * 4);
    this.v0.array.set([vx, vy, vz, life], i * 4);
    this.misc.array.set([size, Math.random(), spin, extra], i * 4);
    this.lo = Math.min(this.lo, i); this.hi = Math.max(this.hi, i);
    this.dirty = true;
  }

  clear() {
    this.p0.array.fill(0); this.v0.array.fill(0);
    this.lo = 0; this.hi = this.cap - 1; this.dirty = true;
  }

  update(t, fog) {
    this.uniforms.uTime.value = t;
    if (fog) { this.uniforms.uFogCol.value.copy(fog.color); this.uniforms.uFogDen.value = fog.density; }
    if (this.dirty) {
      for (const a of [this.p0, this.v0, this.misc]) {
        a.clearUpdateRanges();
        a.addUpdateRange(this.lo * 4, (this.hi - this.lo + 1) * 4);
        a.needsUpdate = true;
      }
      this.dirty = false; this.lo = Infinity; this.hi = -1;
    }
  }
}
