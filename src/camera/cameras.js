import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { state, damp, smooth } from '../core/state.js';

// ---------------------------------------------------------------------------------------------
// Camera views with smooth arcing transitions. "closeup" tracks the performer; "free" hands the
// camera to OrbitControls. The show is in the round: every static view looks at the centre globe.
// ---------------------------------------------------------------------------------------------

export const VIEWS = [
  { id: 'audience', label: 'Audience', key: '1' },
  { id: 'front', label: 'Front Row', key: '2' },
  { id: 'elevated', label: 'Upper Tier', key: '3' },
  { id: 'aerial', label: 'Aerial', key: '4' },
  { id: 'stage', label: 'On the Globe', key: '5' },
  { id: 'closeup', label: 'Close-up', key: '6' },
  { id: 'free', label: 'Free Cam', key: '7' },
];

const STATIC = {
  audience: { p: [17, 1.78, 29.5], t: [0, 8.5, 0] },
  front: { p: [-5.2, 1.72, 23.9], t: [0, 11.5, 0] },
  elevated: { p: [48, 33.5, 74], t: [0, 7, 0] },
  aerial: { p: [0, 135, 80], t: [0, 2, 0] },
};

const angDiff = (a, b) => { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

export class Cameras {
  constructor(camera, dom, performer, crowd) {
    this.camera = camera;
    this.performer = performer;
    this.crowd = crowd;
    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 420;
    this.controls.enabled = false;
    this.controls.listenToKeyEvents(window);

    this.view = 'audience';
    this.pos = new THREE.Vector3(...STATIC.audience.p);
    this.tgt = new THREE.Vector3(...STATIC.audience.t);
    this.fromP = this.pos.clone(); this.fromT = this.tgt.clone();
    this.k = 1;           // transition progress
    this.dur = 2.2;
    this.t = 0;
    this.closeYaw = 0;
    this.stageYaw = 0;
    this.v = new THREE.Vector3(); this.v2 = new THREE.Vector3();
    camera.position.copy(this.pos);
    camera.lookAt(this.tgt);

  }

  set(view, instant = false) {
    if (view === this.view && !instant) return;
    this.fromP.copy(this.camera.position);
    this.fromT.copy(this.tgt);
    this.view = view;
    state.camera = view;
    this.k = instant ? 1 : 0;
    const far = this.fromP.distanceTo(this.goal(this.v, this.v2).pos);
    this.dur = THREE.MathUtils.clamp(1.2 + far / 90, 1.2, 3.2);
    this.controls.enabled = view === 'free';
    if (view === 'free') this.controls.target.copy(this.tgt);
  }

  // desired camera pose for the active view
  goal(outP, outT) {
    const v = this.view;
    if (STATIC[v]) {
      outP.set(...STATIC[v].p); outT.set(...STATIC[v].t);
      if (v === 'aerial') {   // slow drift round the bowl
        const a = this.t * 0.03;
        outP.set(Math.sin(a) * 94, 135, Math.cos(a) * 94);
      }
    } else if (v === 'closeup') {
      // a drone hovering in front of him, level with the top of the globe
      const P = this.performer;
      const yaw = this.closeYaw;
      const d = 3.6 + (state.fov - 52) * 0.05;
      outT.copy(P.headWorld); outT.y -= 0.12;
      outP.set(P.worldPos.x + Math.sin(yaw + 0.35) * d, P.worldPos.y + 1.62, P.worldPos.z + Math.cos(yaw + 0.35) * d);
    } else if (v === 'stage') {
      // over his shoulder on the platform, looking out at the side of the stadium he is facing
      const P = this.performer;
      const yaw = this.stageYaw;
      const sx = Math.sin(yaw), cz = Math.cos(yaw);
      outP.set(P.worldPos.x - sx * 2.6 + cz * 1.1, P.worldPos.y + 2.05, P.worldPos.z - cz * 2.6 - sx * 1.1);
      outT.set(P.worldPos.x + sx * 48, 3, P.worldPos.z + cz * 48);
    } else {
      outP.copy(this.camera.position); outT.copy(this.controls.target);
    }
    return { pos: outP, tgt: outT };
  }

  update(dt, t) {
    this.t = t;
    const cam = this.camera;
    // close-up orbits gently to stay in front of the performer
    const wy = this.performer.worldYaw;
    this.closeYaw += angDiff(wy, this.closeYaw) * (1 - Math.exp(-1.2 * dt));
    this.stageYaw += angDiff(wy, this.stageYaw) * (1 - Math.exp(-2.5 * dt));

    if (this.view === 'free' && this.k >= 1) {
      this.controls.update();
      this.tgt.copy(this.controls.target);
    } else {
      const g = this.goal(this.v, this.v2);
      if (this.k < 1) {
        this.k = Math.min(1, this.k + dt / this.dur);
        const s = smooth(smooth(this.k));
        this.pos.lerpVectors(this.fromP, g.pos, s);
        this.pos.y += Math.sin(Math.PI * s) * Math.min(25, this.fromP.distanceTo(g.pos) * 0.15);
        this.tgt.lerpVectors(this.fromT, g.tgt, s);
        if (this.k >= 1 && this.view === 'free') this.controls.target.copy(this.tgt);
      } else {
        const rate = this.view === 'closeup' ? 4 : 6;
        this.pos.set(damp(this.pos.x, g.pos.x, rate, dt), damp(this.pos.y, g.pos.y, rate, dt), damp(this.pos.z, g.pos.z, rate, dt));
        this.tgt.set(damp(this.tgt.x, g.tgt.x, rate, dt), damp(this.tgt.y, g.tgt.y, rate, dt), damp(this.tgt.z, g.tgt.z, rate, dt));
      }
      cam.position.copy(this.pos);
      // handheld feel for the in-crowd views
      if (this.view === 'audience' || this.view === 'front') {
        cam.position.x += Math.sin(t * 0.7) * 0.025 + Math.sin(t * 1.9) * 0.01;
        cam.position.y += Math.sin(t * 1.1) * 0.02 + Math.max(0, Math.sin(state.beat * Math.PI)) * 0.012 * state.energy;
      }
      cam.lookAt(this.tgt);
    }
    if (cam.fov !== state.fov) { cam.fov = state.fov; cam.updateProjectionMatrix(); }

    // don't render a spectator inside the camera
    const inCrowd = (this.view === 'audience' || this.view === 'front') && this.k > 0.5;
    if (inCrowd) this.crowd.exclude.copy(cam.position); else this.crowd.exclude.set(1e9, 0, 0);

  }
}
