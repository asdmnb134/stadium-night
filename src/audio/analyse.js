// ---------------------------------------------------------------------------------------------
// Offline song analysis, run once per track on the decoded AudioBuffer (~100–300 ms for a song):
//   1. onset envelope: half-wave-rectified log-energy rise in a low (kick) band and the full band,
//      at ~86 frames/s
//   2. tempo: comb autocorrelation of the envelope over 70–180 BPM with a mild preference for
//      the 85–150 range hip-hop and pop usually sit in
//   3. beat phase: the offset whose beat grid lands on the most onset energy; the downbeat is the
//      one of four phases with the most kick energy
//   5. highlight: the best ~30 s — the bar-aligned window with the most loudness and beat
//      density (where the hook / drop usually is), starting on a 4-bar phrase
//   4. sections: energy per 8-bar phrase → Intro / Verse / Hook / Bridge / Drop / Outro, so the
//      director can cue the show to the song's actual build-ups and drops
// ---------------------------------------------------------------------------------------------

const HOP = 512;

export function analyseTrack(buffer) {
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const chs = Math.min(2, buffer.numberOfChannels);
  const data = [];
  for (let c = 0; c < chs; c++) data.push(buffer.getChannelData(c));

  // ---- 1. band energies per frame
  const frames = Math.floor(len / HOP);
  const eLow = new Float32Array(frames), eAll = new Float32Array(frames);
  const aLow = 1 - Math.exp(-2 * Math.PI * 150 / sr);       // one-pole low-pass ≈ 150 Hz
  let lp = 0;
  for (let f = 0; f < frames; f++) {
    let sl = 0, sa = 0;
    const i0 = f * HOP;
    for (let i = i0; i < i0 + HOP; i++) {
      let x = data[0][i];
      if (chs > 1) x = (x + data[1][i]) * 0.5;
      lp += aLow * (x - lp);
      sl += lp * lp; sa += x * x;
    }
    eLow[f] = sl / HOP; eAll[f] = sa / HOP;
  }
  const fps = sr / HOP;

  // ---- onset envelope
  const env = new Float32Array(frames);
  const kick = new Float32Array(frames);
  for (let f = 1; f < frames; f++) {
    const dl = Math.log(1e-6 + eLow[f]) - Math.log(1e-6 + eLow[f - 1]);
    const da = Math.log(1e-6 + eAll[f]) - Math.log(1e-6 + eAll[f - 1]);
    kick[f] = Math.max(0, dl);
    env[f] = Math.max(0, dl) * 1.4 + Math.max(0, da);
  }
  // remove the slow trend (local mean over ~0.5 s) so loud passages don't dominate
  const W = Math.round(fps * 0.25);
  const cs = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) cs[f + 1] = cs[f] + env[f];
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f - W), b = Math.min(frames, f + W + 1);
    env[f] = Math.max(0, env[f] - (cs[b] - cs[a]) / (b - a));
  }

  const at = (arr, x) => {           // linear interpolation
    const i = Math.floor(x), t = x - i;
    if (i < 0 || i + 1 >= arr.length) return 0;
    return arr[i] * (1 - t) + arr[i + 1] * t;
  };

  // ---- 2. tempo by comb autocorrelation (skip the first/last 5 % where intros fade)
  const f0 = Math.floor(frames * 0.05), f1 = Math.floor(frames * 0.95);
  let best = 0, bestBpm = 120;
  const score = new Map();
  for (let bpm = 70; bpm <= 180; bpm += 0.25) {
    const lag = fps * 60 / bpm;
    let s = 0;
    for (let f = f0; f < f1 - 4 * lag; f += 2) {
      const e = env[f];
      if (e === 0) continue;
      s += e * (at(env, f + lag) + 0.5 * at(env, f + 2 * lag) + 0.5 * at(env, f + 4 * lag));
    }
    // mild log-normal preference centred on ~110 BPM
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 110) / 0.9, 2));
    s *= w;
    score.set(bpm, s);
    if (s > best) { best = s; bestBpm = bpm; }
  }
  // a half/double-time reading that scores nearly as well inside 85–150 wins
  for (const k of [2, 0.5]) {
    const alt = Math.round(bestBpm * k * 4) / 4;
    if (alt >= 85 && alt <= 150 && (bestBpm < 85 || bestBpm > 150) && (score.get(alt) || 0) > best * 0.6) bestBpm = alt;
  }
  // refine to 0.05 BPM around the winner
  let fine = bestBpm, fineS = -1;
  for (let bpm = bestBpm - 0.5; bpm <= bestBpm + 0.5; bpm += 0.05) {
    const lag = fps * 60 / bpm;
    let s = 0;
    for (let f = f0; f < f1 - 8 * lag; f += 1) {
      const e = env[f];
      if (e === 0) continue;
      s += e * (at(env, f + lag) + at(env, f + 2 * lag) + at(env, f + 4 * lag) + at(env, f + 8 * lag));
    }
    if (s > fineS) { fineS = s; fine = bpm; }
  }
  const bpm = Math.round(fine * 100) / 100;
  const lag = fps * 60 / bpm;

  // ---- 3. beat phase and downbeat
  const steps = 48;
  let bestPh = 0, bestPhS = -1;
  for (let k = 0; k < steps; k++) {
    const ph = (k / steps) * lag;
    let s = 0;
    for (let x = ph; x < frames; x += lag) s += at(env, x) + 0.5 * at(env, x - 1) + 0.5 * at(env, x + 1);
    if (s > bestPhS) { bestPhS = s; bestPh = ph; }
  }
  let down = 0, downS = -1;
  for (let k = 0; k < 4; k++) {
    let s = 0;
    for (let x = bestPh + k * lag; x < frames; x += 4 * lag) s += at(kick, x) + at(kick, x + 1);
    if (s > downS) { downS = s; down = k; }
  }
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  // first downbeat (may be slightly before 0, which just means a pickup)
  let offset = (bestPh + down * lag) / fps;
  offset %= barSec;

  // ---- 4. sections from loudness per 8-bar phrase
  const bars = Math.max(1, Math.floor((buffer.duration - offset) / barSec));
  const barE = new Float32Array(bars);
  for (let b = 0; b < bars; b++) {
    const a = Math.floor((offset + b * barSec) * fps), z = Math.min(frames, Math.floor((offset + (b + 1) * barSec) * fps));
    let s = 0;
    for (let f = Math.max(0, a); f < z; f++) s += eAll[f] + eLow[f] * 0.5;
    barE[b] = Math.sqrt(s / Math.max(1, z - a));
  }
  const PH = 8;
  const phrases = [];
  for (let b = 0; b < bars; b += PH) {
    const n = Math.min(PH, bars - b);
    let s = 0;
    for (let k = 0; k < n; k++) s += barE[b + k];
    phrases.push({ bar: b, bars: n, e: s / n });
  }
  const sorted = phrases.map((p) => p.e).sort((x, y) => x - y);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const hi = q(0.75), mid = q(0.45), lo = q(0.2);
  const label = phrases.map((p, i) => {
    if (i === 0 && p.e < hi) return 'Intro';
    if (i === phrases.length - 1 && phrases.length > 2) return p.e >= hi ? 'Drop' : 'Outro';
    if (p.e >= hi) return 'Drop';
    if (p.e >= mid) return i > 0 && phrases[i - 1].e < mid ? 'Hook' : 'Verse';
    return p.e <= lo ? 'Bridge' : 'Verse';
  });
  // "Hook" = the phrase where the energy jumps up; a long high stretch becomes Hook → Drop
  for (let i = 1; i < label.length; i++) {
    if (label[i] === 'Drop' && label[i - 1] !== 'Drop' && label[i - 1] !== 'Hook' && phrases[i].bars === PH && i + 1 < label.length && label[i + 1] === 'Drop') label[i] = 'Hook';
  }
  const sections = [];
  for (let i = 0; i < phrases.length; i++) {
    const last = sections[sections.length - 1];
    if (last && last.name === label[i]) last.bars += phrases[i].bars;
    else sections.push({ name: label[i], bars: phrases[i].bars });
  }
  // ---- 5. the best ~30 seconds
  const winBars = Math.max(4, Math.round(30 / barSec));
  let highlight = { bar: 0, bars: Math.min(bars, winBars) };
  if (bars > winBars + 2) {
    const barOn = new Float32Array(bars);          // onset strength per bar (how busy the beat is)
    for (let b = 0; b < bars; b++) {
      const a = Math.max(0, Math.floor((offset + b * barSec) * fps)), z = Math.min(frames, Math.floor((offset + (b + 1) * barSec) * fps));
      let s = 0; for (let f = a; f < z; f++) s += env[f];
      barOn[b] = s / Math.max(1, z - a);
    }
    const nE = Math.max(...barE) || 1, nO = Math.max(...barOn) || 1;
    let bestS = -1;
    for (let b = 0; b + winBars <= bars; b++) {
      let s = 0;
      for (let k = 0; k < winBars; k++) s += barE[b + k] / nE + 0.6 * barOn[b + k] / nO;
      s /= winBars;
      if (b % 4 === 0) s *= 1.04;                   // prefer starting on a phrase
      // prefer a window that starts right as the energy jumps (into a hook / drop)
      if (b > 0) s += 0.15 * Math.max(0, (barE[b] - barE[b - 1]) / nE);
      if (b < bars * 0.08) s *= 0.9;                // skip slow intros
      if (s > bestS) { bestS = s; highlight = { bar: b, bars: winBars }; }
    }
  }
  highlight.start = Math.max(0, offset + highlight.bar * barSec);
  highlight.end = Math.min(buffer.duration, offset + (highlight.bar + highlight.bars) * barSec);
  return { bpm, offset, sections, bars, duration: buffer.duration, highlight };
}
