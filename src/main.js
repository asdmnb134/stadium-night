import { sp } from './audio/spotify.js';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

import { state, on, emit, schemeColor, damp, clamp } from './core/state.js';
import { loadAssets } from './core/assets.js';
import { Stadium } from './world/stadium.js';
import { Crowd } from './world/crowd.js';
import { LightRig } from './world/lights.js';
import { Performer } from './world/performer.js';
import { Effects } from './fx/effects.js';
import { Audio } from './audio/audio.js';
import { Director } from './show/director.js';
import { Cameras } from './camera/cameras.js';
import { Panel } from './ui/panel.js';

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x030306, 0.004);
const camera = new THREE.PerspectiveCamera(state.fov, innerWidth / innerHeight, 0.1, 2000);
camera.layers.enable(1);

const QUALITY = {
  low: { scale: 0.6, crowd: 'low', bloom: 0.35, shadows: false },
  medium: { scale: 0.8, crowd: 'medium', bloom: 0.5, shadows: true },
  high: { scale: Math.min(devicePixelRatio, 1.5), crowd: 'high', bloom: 0.5, shadows: true },
};
let scale = Math.min(devicePixelRatio, 1.25);

const loaderFill = document.getElementById('ld-fill');
const loaderMsg = document.getElementById('ld-msg');
const LABEL = { stadium: 'stadium', props: 'lighting rig', performer: 'performer', crowd: 'crowd', rig: 'cue sheet', crowdMeta: 'crowd rig', spots: 'seat map' };

async function boot() {
  const assets = await loadAssets((p, k) => {
    loaderFill.style.width = `${Math.round(p * 90)}%`;
    loaderMsg.textContent = `Loaded ${LABEL[k] || k}…`;
  });
  loaderMsg.textContent = 'Building scene…';
  await new Promise((r) => setTimeout(r, 30));

  // reflections for metal/truss: a dim studio environment, stronger in daylight
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.12;

  const stadium = new Stadium(assets, scene);
  const crowd = new Crowd(assets, scene);
  crowd.group.traverse((o) => o.layers.set(1));
  const performer = new Performer(assets, scene);
  const lights = new LightRig(assets, scene, renderer);
  const effects = new Effects(assets, scene, lights);
  const audio = new Audio();
  const cameras = new Cameras(camera, canvas, performer, crowd);
  const director = new Director({ audio, lights, stadium, effects, crowd, performer });

  // post: HDR scene → bloom → tone map + sRGB
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 1.0);
  // Safety net: clamp what bloom blurs. A single NaN/Inf pixel from any shader would otherwise be
  // smeared by the blur into a flickering black block (clamp() maps NaN to 0 on D3D/ANGLE).
  bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace(
    'vec4 texel = texture2D( tDiffuse, vUv );',
    'vec4 texel = clamp( texture2D( tDiffuse, vUv ), 0.0, 1000.0 );');
  if (!bloom.materialHighPassFilter.fragmentShader.includes('clamp( texture2D')) console.warn('bloom NaN guard not applied');
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setPixelRatio(scale);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(scale);
    composer.setSize(w, h);
    const q = QUALITY[state.quality] || QUALITY.high;
    bloom.resolution.set(w * scale * q.bloom, h * scale * q.bloom);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);

  function applyQuality(q) {
    if (q === 'auto') { crowd.setQuality('high'); renderer.shadowMap.enabled = true; scale = Math.min(devicePixelRatio, 1.25); }
    else {
      const Q = QUALITY[q];
      scale = Q.scale; crowd.setQuality(Q.crowd);
      renderer.shadowMap.enabled = Q.shadows;
      lights.followLight.castShadow = Q.shadows;
    }
    resize();
  }
  applyQuality(state.quality);

  let gestured = false;
  const firstGesture = () => { if (gestured) return; gestured = true; audio.init(); };
  addEventListener('pointerdown', firstGesture, { once: true });

  // Spotify login: finish it when Spotify sends us back (?code=), or continue one started on "localhost"
  {
    const q = new URLSearchParams(location.search);
    if (q.get('sp') === 'connect' && /^[0-9a-f]{32}$/i.test(q.get('cid') || '')) {
      history.replaceState(null, '', location.pathname);
      sp.login(q.get('cid'));
    } else {
      sp.finishLogin().then((msg) => { if (msg) { audio.setStatus(msg); emit('tracks'); } });
    }
  }
  const panel = new Panel(director, cameras, {
    onQuality: applyQuality,
    onFirstGesture: firstGesture,
    onMute: (m) => audio.setMuted(m),
  });
  on('changed', () => {});

  // ---------------------------------------------------------------- frame loop
  let elapsed = 0;
  const colA = new THREE.Color(), colB = new THREE.Color(), tmp = [0, 0, 0];
  let day = state.night ? 0 : 1;
  let frames = 0, acc = 0, fps = 60, statT = 0, frameNo = 0;
  let slowFor = 0, fastFor = 0;

  let lastNow = performance.now();
  function tick(rawDt) {
    const dt = Math.min(rawDt, 1 / 20);
    elapsed += dt;
    const t = elapsed;
    frameNo++;
    renderer.info.reset();

    director.update(dt);
    performer.update(dt);
    cameras.update(dt, t);
    crowd.update(dt, t, camera);

    // scene-wide colour for the current look
    schemeColor(tmp, 0, 1, t);
    colA.setRGB(tmp[0], tmp[1], tmp[2]);
    if (state.color === 'rainbow') { schemeColor(tmp, 0.5, 1, t); colB.setRGB(tmp[0], tmp[1], tmp[2]).multiplyScalar(0.6); }
    else colB.copy(colA).multiplyScalar(0.25).lerp(new THREE.Color(0.05, 0.05, 0.08), 0.4);
    day = damp(day, state.night ? 0 : 1, 1.5, dt);
    lights.dayLevel = day;

    // haze / fog: denser with smoke, tinted faintly by the show colour at night
    const fogDen = 0.0026 + (state.haze ? 0.0016 : 0) + state.smoke * 0.0018 - day * 0.0012;
    scene.fog.density = damp(scene.fog.density, Math.max(0.0012, fogDen), 1.5, dt);
    const night = 1 - day;
    scene.fog.color.setRGB(0.012, 0.012, 0.02).lerp(colA, 0.035 * night * (state.blackout ? 0 : 1)).multiplyScalar(night).add(new THREE.Color(0.52, 0.6, 0.72).multiplyScalar(day));
    crowd.uniforms.uFogCol.value.copy(scene.fog.color);
    crowd.uniforms.uFogDen.value = scene.fog.density;
    scene.environmentIntensity = 0.12 + day * 0.9;
    renderer.toneMappingExposure = 1.0 - day * 0.25;

    lights.facingYaw = performer.worldYaw;
    lights.update(dt, t, camera, crowd.uniforms, performer.worldPos, colA, stadium.globe.glow);
    stadium.update(dt, t, colA, colB, day, scene.fog);
    effects.update(dt, t, scene.fog, crowd.uniforms.uStageCol.value, day);

    if (renderer.shadowMap.enabled) renderer.shadowMap.needsUpdate = true;
    composer.render(dt);

    // fps + adaptive resolution (real time; a throttled/background tab never downgrades quality)
    const throttled = document.hidden || rawDt > 0.25;
    if (throttled) { frames = 0; acc = 0; }
    else { frames++; acc += rawDt; }
    statT += dt;
    if (acc >= 1) {
      fps = Math.round(frames / acc); frames = 0; acc = 0;
      if (state.quality === 'auto') {
        if (fps < 48) { slowFor++; fastFor = 0; } else if (fps > 58) { fastFor++; slowFor = 0; } else { slowFor = fastFor = 0; }
        if (slowFor >= 2) {
          slowFor = 0;
          if (scale > 0.6) { scale = Math.max(0.6, scale - 0.1); resize(); }
          else if (crowd.level === 'high') crowd.setQuality('medium');
          else if (crowd.level === 'medium') crowd.setQuality('low');
        }
        if (fastFor >= 4) {
          fastFor = 0;
          const max = Math.min(devicePixelRatio, 1.5);
          if (crowd.level !== 'high' && scale >= 0.8) crowd.setQuality(crowd.level === 'low' ? 'medium' : 'high');
          else if (scale < max) { scale = Math.min(max, scale + 0.05); resize(); }
        }
      }
    }
    if (statT > 0.25) {
      statT = 0;
      panel.status({ fps, scale, lod: crowd.stats.lod, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, crowd: crowd.count });
    }
  }
  function frame(now) {
    const raw = Math.max(0, (now - lastNow) / 1000);
    lastNow = now;
    tick(raw);
    requestAnimationFrame(frame);
  }

  loaderFill.style.width = '100%';
  loaderMsg.textContent = 'Doors open';
  // warm up shaders before revealing
  renderer.compile(scene, camera);
  requestAnimationFrame(frame);
  setTimeout(() => document.getElementById('loader').classList.add('done'), 250);

  // debug handle
  window.__show = { state, director, performer, crowd, lights, stadium, effects, cameras, renderer, scene, camera, composer, bloom, audio, tick };
}

boot().catch((e) => {
  console.error(e);
  loaderMsg.textContent = 'Failed to load: ' + e.message;
});
