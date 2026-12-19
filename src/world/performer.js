import * as THREE from 'three';
import { state, BEAT, clamp, damp } from '../core/state.js';

// ---------------------------------------------------------------------------------------------
// Performer: MPFB-based character rigged + animated in Blender (12 clips, 90 BPM, whole beats).
// This module blends clips with cross-fades, keeps loops on the beat grid, and moves the
// character around the platform on top of the globe (walk speed matches the in-place walk cycle:
// 0.66 m per stance phase of 0.83 s ≈ 0.8 m/s, so feet don't skate).
// The platform is a slow turntable (like the tour's spinning globe stage) so he plays to every
// side of the stadium; he is clipped to a safety harness tethered to the platform.
// ---------------------------------------------------------------------------------------------

const WALK_SPEED = 0.8;        // m/s at timeScale 1
const TURN_RATE = 2.4;         // rad/s while stepping round
const WALK_R = 1.3;             // walkable radius on the 1.8 m platform

// spots in platform space (the turntable rotates them); +Z is the way he faces at rest
export const SPOTS = {
  center: new THREE.Vector3(0, 0, 0),
  left: new THREE.Vector3(-1.0, 0, 0.2),
  right: new THREE.Vector3(1.0, 0, 0.2),
  edge: new THREE.Vector3(0, 0, 1.15),             // right at the lip of the globe
  back: new THREE.Vector3(0, 0, -0.9),
};

const LOOPS = new Set(['idle', 'walk', 'turn_step', 'dance', 'dramatic', 'hype']);

export class Performer {
  constructor(assets, scene) {
    const gltf = assets.performer;
    this.root = gltf.scene;
    this.root.name = 'Performer';
    this.deckY = assets.rig.globe.deckY;
    this.pivot = new THREE.Group();                 // the turntable on top of the globe
    this.pivot.name = 'GlobeTop';
    this.pivot.position.set(0, this.deckY, 0);
    this.pivot.add(this.root);
    this.root.position.copy(SPOTS.center);
    scene.add(this.pivot);
    this.spin = 0;
    this.spinRate = (Math.PI * 2) / 150;           // one turn every 2.5 minutes
    this.worldPos = new THREE.Vector3(0, this.deckY, 0);
    this.worldYaw = 0;

    // safety harness: anchor eye at the back of the platform, cable to the waist
    const anchorMat = new THREE.MeshStandardMaterial({ color: 0x8a8d92, metalness: 1, roughness: 0.35 });
    const anchor = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.018, 8, 16), anchorMat);
    anchor.position.set(0, 0.08, -1.62);
    this.pivot.add(anchor);
    this.anchor = anchor;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.08, 10), anchorMat);
    post.position.set(0, 0.04, -1.62);
    this.pivot.add(post);
    this.cablePts = new Float32Array(13 * 3);
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(this.cablePts, 3));
    this.cable = new THREE.Line(cg, new THREE.LineBasicMaterial({ color: 0x050505 }));
    this.cable.frustumCulled = false;
    this.pivot.add(this.cable);
    this.waist = new THREE.Vector3();

    this.root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
        const m = o.material;
        if (m.name === 'skin') { m.roughness = 0.52; m.vertexColors = true; }
        if (m.name.startsWith('fabric')) { m.roughness = 0.9; m.sheen = 0.4; }
        if (m.name === 'boot_leather') m.roughness = 0.45;
        if (m.name === 'eyes') { m.roughness = 0.08; m.vertexColors = true; }
        if (m.name === 'mic_grille') { m.metalness = 0.95; m.roughness = 0.35; }
        if (m.name === 'mic_body') { m.metalness = 0.6; m.roughness = 0.3; }
        m.envMapIntensity = 0.6;
      }
    });
    this.bones = {};
    this.root.traverse((o) => { if (o.isBone) this.bones[o.name] = o; });

    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = {};
    for (const clip of gltf.animations) {
      const a = this.mixer.clipAction(clip);
      if (!LOOPS.has(clip.name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      this.actions[clip.name] = a;
    }
    this.current = null;
    this.play('idle', 0);

    this.yaw = 0;                       // 0 = facing the audience (+Z)
    this.targetYaw = 0;
    this.path = [];                     // waypoints
    this.mode = 'idle';                 // idle | turning | walking | gesture | loop
    this.afterMove = 'idle';
    this.loopClip = 'idle';
    this.gestureEnd = 0;
    this.faceBack = false;
    this.headWorld = new THREE.Vector3();
    this.mixer.addEventListener('finished', (e) => {
      if (e.action === this.current && this.mode === 'gesture') this.resume();
    });
  }

  get position() { return this.root.position; }

  // --------------------------------------------------------------- animation helpers
  play(name, fade = 0.35, sync = true) {
    const next = this.actions[name];
    if (!next || next === this.current) return;
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.timeScale = 1;
    if (sync && LOOPS.has(name)) {
      // phase-lock loops to the music: clips are whole beats long
      const d = next.getClip().duration;
      next.time = ((state.beat * BEAT) % d + d) % d;
    }
    next.play();
    if (this.current) this.current.crossFadeTo(next, fade, true);
    this.current = next;
  }

  resume() {
    this.mode = 'loop';
    this.play(this.loopClip, 0.45);
  }

  // --------------------------------------------------------------- commands
  setLoop(name) {
    this.loopClip = name;
    if (this.mode === 'loop' || this.mode === 'idle' || this.mode === 'gesture') { this.mode = 'loop'; this.play(name, 0.5); }
  }

  gesture(name) {
    if (!this.actions[name]) return;
    if (this.mode === 'walking' || this.mode === 'turning') { this.afterMove = name; return; }
    this.mode = 'gesture';
    this.play(name, 0.3, false);
  }

  turnAround() {
    this.faceBack = !this.faceBack;
    this.path = [];
    this.targetYaw = this.faceBack ? Math.PI : 0;
    this.mode = 'turning';
    this.afterMove = this.loopClip === 'walk' ? 'idle' : this.loopClip;
    this.play('turn_step', 0.25);
  }

  standStill() {
    this.path = [];
    this.loopClip = 'idle';
    this.targetYaw = this.faceBack ? Math.PI : 0;
    if (Math.abs(this.angleDiff(this.targetYaw, this.yaw)) > 0.2) { this.mode = 'turning'; this.afterMove = 'idle'; this.play('turn_step', 0.3); }
    else { this.mode = 'loop'; this.play('idle', 0.5); }
  }

  walkTo(name, after = null) {
    const dest = SPOTS[name];
    if (!dest) return;
    const p = this.root.position;
    const pts = [dest.clone()];
    this.path = pts.filter((q) => q.distanceTo(p) > 0.25);
    if (!this.path.length) { this.faceAudience(after); return; }
    this.afterMove = after || (this.loopClip === 'walk' ? 'idle' : this.loopClip);
    this.faceBack = false;
    this.mode = 'turning';
    this.targetYaw = this.headingTo(this.path[0]);
    this.play(Math.abs(this.angleDiff(this.targetYaw, this.yaw)) > 0.5 ? 'turn_step' : 'walk', 0.3);
  }

  faceAudience(after) {
    this.targetYaw = 0;
    this.afterMove = after || this.loopClip;
    this.mode = 'turning';
    this.play('turn_step', 0.3);
  }

  headingTo(v) { const p = this.root.position; return Math.atan2(v.x - p.x, v.z - p.z); }
  angleDiff(a, b) { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }

  reset() {
    this.root.position.copy(SPOTS.center);
    this.yaw = this.targetYaw = 0;
    this.spin = 0;
    this.path = [];
    this.faceBack = false;
    this.loopClip = 'idle';
    this.mode = 'loop';
    this.mixer.stopAllAction();
    this.current = null;
    this.play('idle', 0);
  }

  // --------------------------------------------------------------- per frame
  update(dt) {
    const p = this.root.position;
    const speedScale = state.paused ? 0 : 1;

    if (this.mode === 'turning') {
      const d = this.angleDiff(this.targetYaw, this.yaw);
      const step = Math.sign(d) * Math.min(Math.abs(d), TURN_RATE * dt * speedScale);
      this.yaw += step;
      if (Math.abs(d) < 0.03) {
        this.yaw = this.targetYaw;
        if (this.path.length) { this.mode = 'walking'; this.play('walk', 0.3); }
        else this.finishMove();
      }
    } else if (this.mode === 'walking') {
      const tgt = this.path[0];
      const dx = tgt.x - p.x, dz = tgt.z - p.z;
      const dist = Math.hypot(dx, dz);
      const want = Math.atan2(dx, dz);
      const d = this.angleDiff(want, this.yaw);
      this.yaw += d * (1 - Math.exp(-8 * dt));
      const v = WALK_SPEED * speedScale * clamp(dist / 0.6, 0.35, 1);
      if (this.current) this.current.timeScale = clamp(v / WALK_SPEED, 0.35, 1) * speedScale;
      const s = Math.min(dist, v * dt);
      if (dist > 1e-4) { p.x += (dx / dist) * s; p.z += (dz / dist) * s; }
      if (dist < 0.05) {
        this.path.shift();
        if (this.path.length) {
          const nd = Math.abs(this.angleDiff(this.headingTo(this.path[0]), this.yaw));
          if (nd > 0.6) { this.mode = 'turning'; this.targetYaw = this.headingTo(this.path[0]); this.play('turn_step', 0.25); }
        } else {
          this.targetYaw = this.faceBack ? Math.PI : 0;
          this.mode = 'turning';
          this.play('turn_step', 0.3);
        }
      }
    }
    // keep on the platform
    const r = Math.hypot(p.x, p.z);
    if (r > WALK_R) { p.x *= WALK_R / r; p.z *= WALK_R / r; }
    p.y = 0;
    this.root.rotation.y = this.yaw;
    if (state.globeSpin) this.spin += dt * speedScale * this.spinRate;
    this.pivot.rotation.y = this.spin;
    this.pivot.updateMatrixWorld(true);
    this.worldYaw = this.yaw + this.spin;
    this.root.getWorldPosition(this.worldPos);

    if (this.mode !== 'walking' && this.current && this.current !== this.actions.walk) this.current.timeScale = speedScale;
    this.mixer.update(dt);
    const head = this.bones.head;
    if (head) head.getWorldPosition(this.headWorld); else this.headWorld.copy(this.worldPos).y += 1.7;
    this.updateCable();
  }

  // harness cable: a slightly sagging line from the anchor eye to the back of the waist
  updateCable() {
    const pel = this.bones.pelvis;
    if (pel) pel.getWorldPosition(this.waist); else this.waist.copy(this.worldPos).y += 1.0;
    this.pivot.worldToLocal(this.waist);
    const bx = -Math.sin(this.yaw) * 0.14, bz = -Math.cos(this.yaw) * 0.14;   // clip at the back
    const a = this.anchor.position;
    const w = this.waist;
    const len = Math.hypot(w.x + bx - a.x, w.y - a.y, w.z + bz - a.z);
    for (let i = 0; i <= 12; i++) {
      const k = i / 12;
      const sag = Math.sin(Math.PI * k) * Math.max(0, 1.9 - len) * 0.35;
      this.cablePts[i * 3] = a.x + (w.x + bx - a.x) * k;
      this.cablePts[i * 3 + 1] = a.y + 0.05 + (w.y - a.y - 0.05) * k - sag;
      this.cablePts[i * 3 + 2] = a.z + (w.z + bz - a.z) * k;
    }
    this.cable.geometry.attributes.position.needsUpdate = true;
  }

  finishMove() {
    const next = this.afterMove || 'idle';
    this.afterMove = null;
    if (LOOPS.has(next)) { this.loopClip = next; this.mode = 'loop'; this.play(next, 0.4); }
    else { this.mode = 'gesture'; this.play(next, 0.3, false); }
  }
}
