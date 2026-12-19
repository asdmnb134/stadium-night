import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

// All heavy content is authored in Blender (see /blender) and exported as Draco GLBs.
const BASE = import.meta.env.BASE_URL + 'models/';

export async function loadAssets(onProgress) {
  const draco = new DRACOLoader();
  draco.setDecoderPath(import.meta.env.BASE_URL + 'draco/');
  draco.preload();
  const gltf = new GLTFLoader();
  gltf.setDRACOLoader(draco);

  const jobs = {
    stadium: () => gltf.loadAsync(BASE + 'stadium.glb'),
    props: () => gltf.loadAsync(BASE + 'props.glb'),
    performer: () => gltf.loadAsync(BASE + 'performer.glb'),
    crowd: () => gltf.loadAsync(BASE + 'crowd.glb'),
    rig: () => fetch(BASE + 'rig.json').then((r) => r.json()),
    crowdMeta: () => fetch(BASE + 'crowd_meta.json').then((r) => r.json()),
    spots: () => fetch(BASE + 'crowd_spots.bin').then((r) => r.arrayBuffer()),
  };
  const names = Object.keys(jobs);
  let done = 0;
  const out = {};
  await Promise.all(names.map(async (k) => {
    out[k] = await jobs[k]();
    done++;
    onProgress?.(done / names.length, k);
  }));
  draco.dispose();

  // crowd_spots.bin: uint32 count + count * (x, y, z, yaw, zone) float32
  const n = new Uint32Array(out.spots, 0, 1)[0];
  out.spots = { count: n, data: new Float32Array(out.spots, 4, n * 5) };
  return out;
}
