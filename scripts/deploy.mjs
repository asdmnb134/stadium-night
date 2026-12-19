// Build the site and publish dist/ to the gh-pages branch (GitHub Pages).
// Refuses to publish if any audio file ended up in the build: no song files are ever published.
import { execSync } from 'node:child_process';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const run = (cmd, cwd = '.') => execSync(cmd, { cwd, stdio: 'inherit' });
run('npx vite build');
const audio = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(mp3|m4a|wav|ogg|flac|aac|opus)$/i.test(f)) audio.push(p); } })('dist');
if (audio.length) { console.error('Refusing to publish audio files:', audio); process.exit(1); }
writeFileSync('dist/.nojekyll', '');
const remote = execSync('git remote get-url origin').toString().trim();
run('git init -q -b gh-pages', 'dist');
run('git add -A', 'dist');
run('git commit -q -m "Deploy site"', 'dist');
run(`git push -f -q ${remote} gh-pages`, 'dist');
console.log('Published. Live in about a minute.');
