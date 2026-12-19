// ---------------------------------------------------------------------------------------------
// A 118,000-person stadium crowd, synthesised live (no recordings):
//   • roar bed     stereo pink noise through moving vowel formants + a low stadium rumble;
//                  it swells and brightens with excitement (screaming crowds are brighter)
//   • babble       syllable-rate flutter so it reads as voices, not wind
//   • applause     a texture of thousands of random hand claps, generated once
//   • screams      clusters of pitched "woo / ahh / ee" voices that glide up, panned wide
//   • whistles     finger and wolf whistles over the top
//   • claps        the whole stadium clapping on 2 and 4 in hype sections, smeared by distance
//   • "HEY!"       shouted on downbeats in the drops
// Everything goes to `out` (the crowd fader) plus a send into the stadium reverb.
// ---------------------------------------------------------------------------------------------

const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
// vowel formants (F1, F2) for the voices
const VOWELS = { woo: [320, 800], ahh: [780, 1250], ee: [330, 2300], eh: [580, 1800], oh: [480, 900] };

export class CrowdSound {
  constructor(ctx, out, verbSend) {
    this.ctx = ctx; this.out = out; this.verbSend = verbSend;
    this.excite = 0.3;      // 0..1.5 smoothed excitement (what you hear)
    this.boost = 0;         // short-lived cheer swell
    this.applause = 0;      // applause level
    this.nextWhistle = 0; this.nextScream = 0; this.lastClapBeat = -1; this.lastHeyBar = -1;

    // dry/wet: crowd sounds far-ish, so a good part goes to the stadium reverb
    this.bus = ctx.createGain(); this.bus.gain.value = 1;
    this.bus.connect(out);
    const send = ctx.createGain(); send.gain.value = 0.35;
    this.bus.connect(send).connect(verbSend);

    const pink = this.noise(6, true), white = this.noise(3, false);

    // --- roar bed: vowel formant bank on stereo pink noise
    this.bed = ctx.createGain(); this.bed.gain.value = 0;
    this.bedTone = ctx.createBiquadFilter(); this.bedTone.type = 'lowpass'; this.bedTone.frequency.value = 2500; this.bedTone.Q.value = 0.3;
    this.bed.connect(this.bedTone).connect(this.bus);
    const src = this.loop(pink);
    this.formants = [];
    for (const [f, q, g] of [[260, 0.8, 0.9], [520, 1.2, 1.0], [900, 1.4, 0.9], [1500, 1.6, 0.7], [2600, 1.8, 0.45], [3600, 2.0, 0.25]]) {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
      const gn = ctx.createGain(); gn.gain.value = g;
      src.connect(bp).connect(gn).connect(this.bed);
      // each band drifts on its own slow random-ish LFO (the vowel mix of 118k voices shifts)
      const lfo = ctx.createOscillator(); lfo.frequency.value = rnd(0.05, 0.23);
      const lg = ctx.createGain(); lg.gain.value = f * 0.12;
      lfo.connect(lg).connect(bp.frequency); lfo.start();
      this.formants.push({ bp, gn, base: g, f });
    }
    // babble flutter: a few syllable-rate oscillators shaking the bed level a little
    this.flutter = ctx.createGain(); this.flutter.gain.value = 0.12;
    for (const hz of [3.1, 4.7, 6.3, 7.9]) { const o = ctx.createOscillator(); o.frequency.value = hz * rnd(0.95, 1.05); o.connect(this.flutter); o.start(); }
    this.flutter.connect(this.bed.gain);

    // --- low rumble: the size of the place (feet, bodies, 118k people breathing)
    this.rumble = ctx.createGain(); this.rumble.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220; lp.Q.value = 0.4;
    this.loop(pink, 1.7).connect(lp).connect(this.rumble).connect(this.bus);

    // --- applause texture
    this.app = ctx.createGain(); this.app.gain.value = 0;
    const appHp = ctx.createBiquadFilter(); appHp.type = 'highpass'; appHp.frequency.value = 500;
    this.loop(this.applauseBuffer(4)).connect(appHp).connect(this.app).connect(this.bus);

    this.white = white;
  }

  noise(sec, pink) {
    const c = this.ctx, n = Math.floor(c.sampleRate * sec), b = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch); let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (pink) { b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048; d[i] = (b0 + b1 + b2 + w * 0.02) * 2.2; }
        else d[i] = w;
      }
    }
    return b;
  }
  loop(buf, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    s.loopStart = 0; s.loopEnd = buf.duration; s.start(0, Math.random() * buf.duration);
    return s;
  }
  // thousands of individual claps: short decaying noise bursts, random timing / level / tone
  applauseBuffer(sec) {
    const c = this.ctx, sr = c.sampleRate, n = Math.floor(sr * sec), b = c.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      const claps = Math.floor(sec * 900);
      for (let k = 0; k < claps; k++) {
        const at = Math.floor(Math.random() * n), len = Math.floor(sr * rnd(0.006, 0.02));
        const amp = Math.pow(Math.random(), 2.2) * 0.9, tone = rnd(0.2, 0.75);   // tone: 1-pole smoothing (hand size)
        let y = 0;
        for (let i = 0; i < len; i++) {
          y += (Math.random() * 2 - 1 - y) * tone;
          d[(at + i) % n] += y * amp * Math.exp(-i / (len * 0.28));
        }
      }
      let mx = 0; for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(d[i]));
      for (let i = 0; i < n; i++) d[i] /= mx || 1;
    }
    return b;
  }

  // --------------------------------------------------------------------------- events
  cheer(amount = 1) {
    this.boost = Math.min(1.6, this.boost + amount);
    this.applause = Math.min(1.2, this.applause + amount * 0.6);
    this.screams(Math.round(8 + amount * 22), amount);
    if (amount > 0.6) for (let i = 0; i < 3; i++) this.whistle(this.ctx.currentTime + rnd(0.1, 1.5));
  }

  // a cluster of individual screaming voices around you
  screams(count, amount = 1, t0 = this.ctx.currentTime) {
    for (let i = 0; i < count; i++) this.voice(t0 + Math.pow(Math.random(), 1.5) * 1.6, amount);
  }
  voice(t, amount) {
    const c = this.ctx;
    const female = Math.random() < 0.55;
    const f0 = female ? rnd(330, 720) : rnd(170, 380);
    const v = VOWELS[pick(['woo', 'woo', 'ahh', 'ee', 'oh'])];
    const dur = rnd(0.5, 1.8);
    const o = c.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0 * rnd(0.8, 0.95), t);
    o.frequency.exponentialRampToValueAtTime(f0 * rnd(1.15, 1.45), t + dur * rnd(0.3, 0.7));
    o.frequency.exponentialRampToValueAtTime(f0 * rnd(0.85, 1.05), t + dur);
    const vib = c.createOscillator(); vib.frequency.value = rnd(4.5, 7); const vg = c.createGain(); vg.gain.value = f0 * 0.025;
    vib.connect(vg).connect(o.frequency);
    const f1 = c.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = v[0] * (female ? 1.15 : 1); f1.Q.value = 6;
    const f2 = c.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = v[1] * (female ? 1.15 : 1); f2.Q.value = 8;
    const g = c.createGain();
    const peak = rnd(0.008, 0.028) * Math.min(1.3, 0.5 + amount * 0.6);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + rnd(0.05, 0.2));
    g.gain.setValueAtTime(peak, t + dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const pan = c.createStereoPanner(); pan.pan.value = rnd(-0.95, 0.95);
    o.connect(f1).connect(g); o.connect(f2).connect(g);
    g.connect(pan).connect(this.bus);
    o.start(t); vib.start(t); o.stop(t + dur + 0.05); vib.stop(t + dur + 0.05);
  }

  whistle(t = this.ctx.currentTime) {
    const c = this.ctx, wolf = Math.random() < 0.35;
    const o = c.createOscillator(); o.type = 'sine';
    const g = c.createGain(), pan = c.createStereoPanner(); pan.pan.value = rnd(-0.9, 0.9);
    const lvl = rnd(0.01, 0.03);
    if (wolf) {   // two-part rising then falling whistle
      const f = rnd(1400, 1900);
      o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.8, t + 0.22);
      o.frequency.setValueAtTime(f * 1.15, t + 0.4); o.frequency.exponentialRampToValueAtTime(f * 1.75, t + 0.55); o.frequency.exponentialRampToValueAtTime(f * 0.9, t + 0.95);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(lvl, t + 0.04); g.gain.setValueAtTime(lvl, t + 0.22); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      g.gain.exponentialRampToValueAtTime(lvl, t + 0.45); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
      o.start(t); o.stop(t + 1.05);
    } else {      // long finger whistle with a wobble
      const f = rnd(2300, 3400), dur = rnd(0.5, 1.3);
      o.frequency.setValueAtTime(f * 0.92, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.08);
      const vib = c.createOscillator(); vib.frequency.value = rnd(5, 9); const vg = c.createGain(); vg.gain.value = f * 0.012;
      vib.connect(vg).connect(o.frequency); vib.start(t); vib.stop(t + dur + 0.05);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(lvl, t + 0.05); g.gain.setValueAtTime(lvl, t + dur - 0.1); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.start(t); o.stop(t + dur + 0.05);
    }
    o.connect(g).connect(pan).connect(this.bus);
  }

  // the whole stadium clapping together: a tight front layer + a smeared far layer (distance)
  clap(t, lvl = 1) {
    const c = this.ctx;
    for (const [att, dec, amp, delay] of [[0.004, 0.09, 0.5, 0], [0.02, 0.2, 0.35, 0.03], [0.05, 0.35, 0.2, 0.09]]) {
      const n = c.createBufferSource(); n.buffer = this.white;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rnd(1100, 1500); bp.Q.value = 0.9;
      const g = c.createGain(); const s = t + delay;
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(amp * lvl, s + att); g.gain.exponentialRampToValueAtTime(0.0001, s + att + dec);
      n.connect(bp).connect(g).connect(this.bus);
      n.start(s, Math.random() * 2); n.stop(s + att + dec + 0.05);
    }
  }

  // a stadium-wide shout on the downbeat
  hey(t, lvl = 1) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.09 * lvl, t + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    const f1 = c.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = VOWELS.eh[0]; f1.Q.value = 2.5;
    const f2 = c.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = VOWELS.eh[1]; f2.Q.value = 3;
    f1.connect(g); f2.connect(g); g.connect(this.bus);
    for (let i = 0; i < 10; i++) {   // many voices, slightly out of time and tune
      const o = c.createOscillator(); o.type = 'sawtooth';
      const f = rnd(130, 330), s = t + rnd(0, 0.05);
      o.frequency.setValueAtTime(f, s); o.frequency.exponentialRampToValueAtTime(f * 0.82, s + 0.4);
      o.connect(f1); o.connect(f2); o.start(s); o.stop(s + 0.45);
    }
    const n = c.createBufferSource(); n.buffer = this.white; n.connect(f2); n.start(t, Math.random()); n.stop(t + 0.3);
  }

  // --------------------------------------------------------------------------- per tick (~40 Hz)
  // s: { energy, section, playing, beat (show beat number, float), beatToCtx(beatNumber) -> ctx time }
  update(s) {
    const c = this.ctx, now = c.currentTime;
    const hype = s.section === 'Hook' || s.section === 'Drop';
    const target = (s.playing ? 0.35 + s.energy * 0.6 + (hype ? 0.25 : 0) : 0.22 + s.energy * 0.25) + this.boost * 0.55;
    this.excite += (target - this.excite) * (target > this.excite ? 0.12 : 0.03);
    this.boost = Math.max(0, this.boost - 0.012);
    this.applause = Math.max(s.playing ? 0 : 0.06, this.applause - 0.006);
    const e = this.excite;

    // bed level + brightness (excited crowds scream higher), rumble with size
    this.bed.gain.setTargetAtTime(0.15 * e, now, 0.15);
    this.bedTone.frequency.setTargetAtTime(1800 + e * 3200, now, 0.3);
    this.formants[4].gn.gain.setTargetAtTime(this.formants[4].base * (0.6 + e), now, 0.3);
    this.formants[5].gn.gain.setTargetAtTime(this.formants[5].base * (0.4 + e * 1.4), now, 0.3);
    this.rumble.gain.setTargetAtTime(0.28 * (0.4 + e * 0.6), now, 0.3);
    this.app.gain.setTargetAtTime(0.5 * this.applause, now, 0.2);

    // random screams / whistles, more of them when it's loud
    if (now > this.nextScream) { this.screams(1 + Math.floor(e * 3), e); this.nextScream = now + rnd(0.15, 1.2) / Math.max(0.3, e); }
    if (now > this.nextWhistle) { if (e > 0.5) this.whistle(now + 0.05); this.nextWhistle = now + rnd(1.5, 6) / Math.max(0.4, e); }

    // in time with the music: claps on 2 & 4 when hyped, "HEY!" on drop downbeats
    if (s.playing && s.beatToCtx && s.beat >= 0) {
      const next = Math.floor(s.beat) + 1;
      const tNext = s.beatToCtx(next);
      if (tNext - now < 0.12 && tNext > now - 0.01 && next !== this.lastClapBeat) {
        this.lastClapBeat = next;
        const inBar = ((next % 4) + 4) % 4;
        if (hype && s.energy > 0.35 && (inBar === 1 || inBar === 3)) this.clap(tNext, 0.6 + s.energy * 0.5);
        const bar = Math.floor(next / 4);
        if (s.section === 'Drop' && inBar === 0 && bar % 2 === 0 && bar !== this.lastHeyBar && s.energy > 0.5) { this.lastHeyBar = bar; this.hey(tNext, 0.7 + s.energy * 0.4); }
      }
    }
  }
}
