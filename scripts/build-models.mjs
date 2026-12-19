// Rebuilds every GLB in public/models from the Blender scripts in ./blender.
// Usage: npm run models            (all)
//        npm run models stadium    (one or more of: performer, crowd, stadium)
// Set BLENDER to override the Blender executable path.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'blender');
const candidates = [
  process.env.BLENDER,
  'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe',
  '/Applications/Blender.app/Contents/MacOS/Blender',
  'blender',
].filter(Boolean);
const blender = candidates.find((p) => p === 'blender' || existsSync(p));

// each step: [name, blend file to open (or null), script]
const STEPS = {
  performer: [
    [null, 'build_performer.py'],           // MPFB human + outfit -> performer_base.blend
    ['performer_base.blend', 'animate_performer.py'], // clips + export performer.glb
  ],
  crowd: [[null, 'build_crowd.py']],         // crowd.glb + crowd_meta.json
  stadium: [[null, 'build_stadium.py']],     // stadium.glb, props.glb, rig.json, crowd_spots.bin
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(STEPS);
for (const name of wanted) {
  if (!STEPS[name]) { console.error(`unknown target "${name}" (use: ${Object.keys(STEPS).join(', ')})`); process.exit(1); }
  for (const [blend, script] of STEPS[name]) {
    const args = ['-b'];
    if (blend) args.push(join(dir, blend));
    args.push('--python-exit-code', '1', '-P', join(dir, script));
    console.log(`\n> ${name}: ${script}`);
    const r = spawnSync(blender, args, { cwd: dir, stdio: 'inherit' });
    // Blender sometimes crashes on exit after a successful run; trust the script's own exit code 1 only
    if (r.status === 1) { console.error(`${script} failed`); process.exit(1); }
  }
}
console.log('\nmodels rebuilt -> public/models');
