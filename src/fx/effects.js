import * as THREE from 'three';
import { ParticlePool } from './particles.js';
import { state, BEAT } from '../core/state.js';

// ---------------------------------------------------------------------------------------------
// Stage effects round the globe: spark fountains (gerbs, a ring on the pit floor and one on the
// platform rim), spark rain from the lighting towers, flame ring, CO2 jets, smoke bursts, ground
// fog rolling off the plinth, haze, and aerial fireworks over the stadium. Emitter positions
// come from Blender (rig.json).
// ---------------------------------------------------------------------------------------------

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);

export class Effects {
  constructor(assets, scene, lights) {
    const rig = assets.rig;
    this.lights = lights;
    this.sparkPos = rig.sparks.map((s) => V(s.p).add(new THREE.Vector3(0, 0.42, 0)));
    this.flamePos = rig.flames.map((s) => V(s.p).add(new THREE.Vector3(0, 0.72, 0)));
    this.co2Pos = rig.co2.map((s) => V(s.p).add(new THREE.Vector3(0, 0.72, 0)));
    this.fogPos = rig.fog.map((s) => V(s.p));
    this.fallPos = rig.waterfall.map((s) => V(s.p));
    this.topSparkPos = rig.sparksTop.map((s) => V(s.p).add(new THREE.Vector3(0, 0.3, 0)));
    this.fwPos = rig.fireworks.map((s) => V(s.p));
    this.fwAcc = 0;

    this.sparks = new ParticlePool(scene, {
      cap: 14000, grav: 9.8, drag: 0.55, streak: 0.035,
      c0: [6, 4.6, 2.2], c1: [3.2, 1.5, 0.35], c2: [0.9, 0.18, 0.02], order: 22,
    });
    this.flames = new ParticlePool(scene, {
      cap: 1800, grav: -3.5, drag: 1.4, growth: 1.8, soft: true,
      c0: [2.6, 1.9, 0.85], c1: [1.7, 0.5, 0.07], c2: [0.18, 0.02, 0.0], order: 21,
    });
    this.co2 = new ParticlePool(scene, {
      cap: 3000, grav: -0.6, drag: 2.4, growth: 5.0, blend: 'alpha', alpha: 0.55,
      c0: [0.95, 0.96, 1.0], c1: [0.85, 0.86, 0.9], c2: [0.7, 0.72, 0.78], order: 19,
    });
    this.smoke = new ParticlePool(scene, {
      cap: 900, grav: -0.12, drag: 0.6, growth: 1.6, blend: 'alpha', alpha: 0.35,
      c0: [0.8, 0.8, 0.82], c1: [0.7, 0.7, 0.72], c2: [0.6, 0.6, 0.62], order: 18, wind: 0.05,
    });
    this.fog = new ParticlePool(scene, {
      cap: 700, grav: 0.0, drag: 0.25, growth: 0.9, blend: 'alpha', alpha: 0.3,
      c0: [0.75, 0.75, 0.78], c1: [0.7, 0.7, 0.72], c2: [0.65, 0.65, 0.68], order: 17,
    });
    this.haze = new ParticlePool(scene, {
      cap: 160, grav: 0.0, drag: 0.2, growth: 0.6, blend: 'alpha', alpha: 0.05,
      c0: [0.8, 0.8, 0.82], c1: [0.8, 0.8, 0.82], c2: [0.8, 0.8, 0.82], order: 16,
    });
    this.stars = new ParticlePool(scene, {
      cap: 9000, grav: 6.5, drag: 1.25, streak: 0.05, hue: true,
      c0: [1, 1, 1], c1: [1, 1, 1], c2: [1, 1, 1], order: 23,
    });
    this.pools = [this.sparks, this.flames, this.co2, this.smoke, this.fog, this.haze, this.stars];
    this.onBurst = null;     // (position, hue) → crowd flash / audio boom

    this.active = [];        // scheduled emitters {t0, t1, fn}
    this.fogAcc = 0; this.hazeAcc = 0;
    this.tint = new THREE.Color();
  }

  // ------------------------------------------------------------------ triggers
  schedule(delay, dur, fn) { this.active.push({ t0: this.now + delay, t1: this.now + delay + dur, fn, acc: 0 }); }

  sparkFountain(pattern = 'all', dur = 3.2) {
    const k = state.effects;
    if (k <= 0) return;
    // 'runway' (legacy cue name) / 'top' = the gerbs round the performer on the globe's platform
    const top = pattern === 'runway' || pattern === 'top';
    const list = top ? this.topSparkPos : this.sparkPos;
    list.forEach((p, i) => {
      let delay = 0;
      const ang = (Math.atan2(p.x, p.z) + Math.PI) / (Math.PI * 2);
      if (pattern === 'chase') delay = ang * 1.2;
      if (pattern === 'alternate' && i % 2) delay = BEAT;
      if (pattern === 'center') delay = Math.abs(ang - 0.5) * 1.6;
      const height = top ? 0.55 : 1;
      this.schedule(delay, dur, (dt, t, e) => {
        e.acc += dt * (top ? 200 : 260) * k;
        while (e.acc >= 1) {
          e.acc -= 1;
          const a = Math.random() * Math.PI * 2, s = Math.random() * 1.1;
          const up = (10 + Math.random() * 3.5) * height * (0.85 + 0.25 * k);
          this.sparks.emit(t, p.x, p.y, p.z, Math.cos(a) * s, up, Math.sin(a) * s, 1.4 + Math.random() * 0.9, 0.03 + Math.random() * 0.02);
        }
      });
    });
    this.lights.pyroFlash?.(0.25);
  }

  // aerial shells launched from the tower tops and the roof ring, bursting high over the bowl
  fireworks(count = 6, spread = 2.4) {
    const k = Math.max(0.35, state.effects);
    for (let n = 0; n < count; n++) {
      const p = this.fwPos[(Math.random() * this.fwPos.length) | 0];
      const delay = (n / count) * spread + Math.random() * 0.25;
      const vy = 26 + Math.random() * 7, tb = 1.35 + Math.random() * 0.35;
      const vx = -p.x * 0.012 + (Math.random() - 0.5) * 2, vz = -p.z * 0.012 + (Math.random() - 0.5) * 2;
      const hue = Math.random();
      const big = Math.random() < 0.35;
      this.schedule(delay, tb + 0.05, (dt, t, e) => {
        const age = t - e.t0;
        // rising comet tail
        e.acc += dt * 90;
        const x = p.x + vx * age, y = p.y + vy * age - 4.9 * age * age, z = p.z + vz * age;
        while (e.acc >= 1) {
          e.acc -= 1;
          this.sparks.emit(t, x, y, z, (Math.random() - 0.5) * 0.8, -1 - Math.random(), (Math.random() - 0.5) * 0.8, 0.5 + Math.random() * 0.4, 0.03);
        }
        if (age >= tb && !e.done) {
          e.done = true;
          const N = Math.round((big ? 420 : 240) * k);
          const sp = big ? 24 : 17;
          for (let i = 0; i < N; i++) {
            // even-ish sphere of stars
            const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
            const v = sp * (0.85 + Math.random() * 0.25);
            this.stars.emit(t, x, y, z, r * Math.cos(th) * v, u * v, r * Math.sin(th) * v,
              1.9 + Math.random() * 1.1, big ? 0.16 : 0.12, 0, (hue + (Math.random() < 0.15 ? 0.5 : 0)) % 1);
          }
          this.onBurst?.(new THREE.Vector3(x, y, z), hue, big);
        }
      });
    }
  }

  waterfall(dur = 6) {
    const k = state.effects;
    if (k <= 0) return;
    for (const p of this.fallPos) {
      this.schedule(0, dur, (dt, t, e) => {
        e.acc += dt * 120 * k;
        while (e.acc >= 1) {
          e.acc -= 1;
          this.sparks.emit(t, p.x + (Math.random() - 0.5) * 0.6, p.y, p.z + (Math.random() - 0.5) * 0.6,
            (Math.random() - 0.5) * 0.4, -0.5 - Math.random(), (Math.random() - 0.5) * 0.4, 2.3 + Math.random() * 0.5, 0.025);
        }
      });
    }
  }

  flameBurst(pattern = 'all') {
    const k = state.effects;
    if (k <= 0) return;
    this.flamePos.forEach((p, i) => {
      let delay = 0;
      if (pattern === 'chase') delay = i * 0.09;
      if (pattern === 'outside' && i % 2) return;
      this.schedule(delay, 0.9, (dt, t, e) => {
        e.acc += dt * 170 * k;
        this.lights.pyroFlash(1);
        while (e.acc >= 1) {
          e.acc -= 1;
          const s = 0.8;
          this.flames.emit(t, p.x + (Math.random() - 0.5) * 0.3, p.y, p.z + (Math.random() - 0.5) * 0.3,
            (Math.random() - 0.5) * s, 9 + Math.random() * 4, (Math.random() - 0.5) * s, 0.65 + Math.random() * 0.4, 0.7 + Math.random() * 0.55, (Math.random() - 0.5) * 3);
        }
      });
    });
  }

  co2Blast(dur = 1.6) {
    const k = Math.max(0.3, state.effects);
    for (const p of this.co2Pos) {
      this.schedule(0, dur, (dt, t, e) => {
        e.acc += dt * 160 * k;
        while (e.acc >= 1) {
          e.acc -= 1;
          const o = 1.0 / Math.max(1, Math.hypot(p.x, p.z));
          this.co2.emit(t, p.x, p.y, p.z, (Math.random() - 0.5) * 1.6 + p.x * o, 17 + Math.random() * 5, (Math.random() - 0.5) * 1.6 + p.z * o,
            1.5 + Math.random() * 0.8, 0.6 + Math.random() * 0.5, (Math.random() - 0.5));
        }
      });
    }
  }

  smokeBurst() {
    const k = 0.35 + state.smoke;
    const src = [...this.co2Pos, ...this.fogPos];
    for (const p of src) {
      this.schedule(0, 1.4, (dt, t, e) => {
        e.acc += dt * 26 * k;
        while (e.acc >= 1) {
          e.acc -= 1;
          const a = Math.random() * Math.PI * 2;
          const o = 3.0 / Math.max(1, Math.hypot(p.x, p.z));
          this.smoke.emit(t, p.x, p.y + 0.5, p.z, Math.cos(a) * 3.5 + p.x * o, 3 + Math.random() * 4.5, Math.sin(a) * 3.5 + p.z * o,
            8 + Math.random() * 5, 3.5 + Math.random() * 3, (Math.random() - 0.5) * 0.15);
        }
      });
    }
  }

  clear() { this.active.length = 0; for (const p of this.pools) p.clear(); }

  // ------------------------------------------------------------------ per frame
  update(dt, t, fog, stageCol, day) {
    this.now = t;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const e = this.active[i];
      if (t >= e.t0) e.fn(dt, t, e);
      if (t > e.t1) this.active.splice(i, 1);
    }
    // continuous low fog from the foggers round the plinth, rolling out across the pit
    if (state.fog) {
      this.fogAcc += dt * 9 * (0.3 + state.smoke);
      while (this.fogAcc >= 1) {
        this.fogAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const ox = Math.sin(a), oz = Math.cos(a);
        const r = (this.baseR || 17) + 0.4 + Math.random() * 1.5;
        this.fog.emit(t, ox * r, 0.35 + Math.random() * 0.2, oz * r,
          ox * (1.6 + Math.random()), 0.02, oz * (1.6 + Math.random()), 11 + Math.random() * 5, 3.5 + Math.random() * 2.5, (Math.random() - 0.5) * 0.05);
      }
    }
    // haze: big faint sheets over the globe and floor so beams have something to cut
    if (state.haze) {
      this.hazeAcc += dt * 1.6 * (0.4 + state.smoke);
      while (this.hazeAcc >= 1) {
        this.hazeAcc -= 1;
        const a = Math.random() * Math.PI * 2, r = 12 + Math.sqrt(Math.random()) * 36;
        this.haze.emit(t, Math.sin(a) * r, 7 + Math.random() * 20, Math.cos(a) * r,
          (Math.random() - 0.5) * 0.4, 0.05, 0.4, 14 + Math.random() * 6, 10 + Math.random() * 8, (Math.random() - 0.5) * 0.04, 1);
      }
    }
    // smoke picks up the stage colour (lit from inside) at night
    const lit = this.tint.copy(stageCol).multiplyScalar(0.9).addScalar(0.03 + day * 0.85);
    this.smoke.uniforms.uTint.value.copy(lit);
    this.fog.uniforms.uTint.value.copy(lit).multiplyScalar(1.15);
    this.co2.uniforms.uTint.value.copy(lit).addScalar(0.4);
    this.haze.uniforms.uTint.value.copy(lit).multiplyScalar(0.8);
    this.haze.uniforms.uAlpha.value = state.haze ? 0.02 + state.smoke * 0.05 : 0;
    this.smoke.uniforms.uAlpha.value = 0.12 + state.smoke * 0.32;
    this.fog.uniforms.uAlpha.value = 0.14 + state.smoke * 0.3;
    for (const p of this.pools) p.update(t, fog);
  }
}
