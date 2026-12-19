import { state, emit, BEAT, BPM, BEAT_OFFSET, setTempo } from '../core/state.js';
import { analyseTrack } from './analyse.js';
import { matchSong, songById } from '../show/songs.js';
import { sp, SpotifyPlayer } from './spotify.js';
import { CrowdSound } from './crowd.js';
import choirUrl from './choir.worklet.js?url';

// how hard the crowd sings along in each part of the song
const SING = { Intro: 0.3, Verse: 0.5, Hook: 1, Bridge: 0.55, Drop: 1, Outro: 0.7 };

const dB = (x) => Math.pow(10, x / 20);
// gentle soft clip: clean up to 0.6, then rounds off towards 1 (loud without harsh distortion)
function softClipCurve() {
  const n = 4096, c = new Float32Array(n), k = 0.6;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 4 - 2, a = Math.abs(x);
    c[i] = Math.sign(x) * (a <= k ? a : k + (1 - k) * Math.tanh((a - k) / (1 - k)));
  }
  return c;
}
export const MIX_DEFAULTS = { master: 1, music: 1, crowd: 0.8, sing: 1, echo: 0.5, bass: 6, loud: 5 };

// ---------------------------------------------------------------------------------------------
// Two music sources:
//  • your own songs: audio files you load (file picker / drag-and-drop) or drop into the project's
//    music/ folder. Each track is decoded, its tempo, beat grid and song sections are detected
//    (analyse.js), and the whole show (lights, globe, pyro, crowd, the performer's loops) locks to
//    it. A live analyser picks out kicks for extra hits.
//  • the built-in show mix: an original 90 BPM beat synthesised live with WebAudio (808 kick, clap,
//    hats, distorted sub, church-organ chords, formant "choir"), used when no song is loaded.
// Crowd ambience is filtered noise that swells with energy and cheers. The AudioContext clock is
// the master clock for the show while music plays.
// ---------------------------------------------------------------------------------------------

// songs dropped into <project>/music are listed automatically (they stay on this machine)
const FOLDER = import.meta.glob('../../music/*.{mp3,MP3,m4a,M4A,aac,wav,WAV,ogg,flac,FLAC,opus,webm}', { query: '?url', import: 'default', eager: true });
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus|webm)$/i;
const prettyName = (n) => decodeURIComponent(n.split('/').pop()).replace(AUDIO_EXT, '').replace(/[_]+/g, ' ').trim();

const stepLen = () => BEAT / 4;
// F minor: Fm – Db – Ab – Eb, one chord per bar
const CHORDS = [[53, 56, 60, 65], [49, 53, 56, 61], [56, 60, 63, 68], [51, 55, 58, 63]];
const ROOTS = [29, 25, 32, 27];
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class Audio {
  constructor() {
    this.ctx = null;
    this.section = 'Intro';
    this.step = 0;
    this.startAt = 0;
    this.pausedAt = 0;
    this.running = false;
    // playlist: { name, url | file, buffer, info }
    this.tracks = Object.entries(FOLDER).sort(([a], [b]) => a.localeCompare(b)).map(([path, url]) => ({ name: prettyName(path), url, song: matchSong(path) }));
    this.clip = null;            // { start, end } when playing a song's 30-second highlight
    this.song = null;            // setlist profile for the current track
    this.current = -1;           // -1 = built-in show mix
    this.source = null;
    this.status = '';
    this.plan = null;            // detected sections for the current song
    this.onKick = null;
    this.onEnded = null;
    this.kickAvg = 0; this.lastKick = 0;
    this.spotify = new SpotifyPlayer();
    this.spotify.onStatus = (m) => this.setStatus(m);
    this.spSong = null;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('yestadium.mix') || '{}'); } catch { /* ignore */ }
    this.mix = { ...MIX_DEFAULTS, ...saved };
    state.volume = this.mix.master;
    this.spotify.volume = this.spotifyVol();
  }

  get usingTrack() { return this.current >= 0 && !!this.tracks[this.current]?.buffer; }
  get usingSpotify() { return !!this.spSong; }

  init() {
    if (this.ctx) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    this.ctx = ctx;
    const M = this.mix;

    // ---- master: mix bus → loudness drive → soft clipper → limiter → master fader → speakers
    this.master = ctx.createGain();                       // the mix bus (unity); fx and returns land here
    this.drive = ctx.createGain(); this.drive.gain.value = dB(M.loud);
    this.clipper = ctx.createWaveShaper(); this.clipper.curve = softClipCurve(); this.clipper.oversample = '4x';
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001; this.limiter.release.value = 0.12;
    this.out = ctx.createGain(); this.out.gain.value = state.muted ? 0 : M.master;
    this.master.connect(this.drive).connect(this.clipper).connect(this.limiter).connect(this.out).connect(ctx.destination);

    // ---- stadium: a big hall reverb + the echo coming back off the far stands
    this.verb = ctx.createConvolver();
    this.verb.buffer = this.impulse(3.8, 2.3);
    this.verbRet = ctx.createGain(); this.verbRet.gain.value = 0.55 * M.echo;
    this.verb.connect(this.verbRet).connect(this.master);
    this.delay = ctx.createDelay(1); this.delay.delayTime.value = 0.23;
    const fb = ctx.createGain(); fb.gain.value = 0.3;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2400;
    this.delay.connect(dlp).connect(fb).connect(this.delay);
    this.delayRet = ctx.createGain(); this.delayRet.gain.value = 0.32 * M.echo;
    dlp.connect(this.delayRet).connect(this.master);

    // ---- music channel ("Ye"): bass boost → presence → glue compressor → make-up → fader
    this.musicBus = ctx.createGain();
    this.bassEq = ctx.createBiquadFilter(); this.bassEq.type = 'lowshelf'; this.bassEq.frequency.value = 95; this.bassEq.gain.value = M.bass;
    const pres = ctx.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 2800; pres.Q.value = 0.8; pres.gain.value = 2;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18; glue.knee.value = 8; glue.ratio.value = 3; glue.attack.value = 0.01; glue.release.value = 0.25;
    const makeup = ctx.createGain(); makeup.gain.value = dB(3);
    this.musicFader = ctx.createGain(); this.musicFader.gain.value = M.music;
    this.musicBus.connect(this.bassEq).connect(pres).connect(glue).connect(makeup).connect(this.musicFader).connect(this.master);
    const mVerb = ctx.createGain(); mVerb.gain.value = 0.2; this.musicFader.connect(mVerb).connect(this.verb);
    const mDly = ctx.createGain(); mDly.gain.value = 0.16; this.musicFader.connect(mDly).connect(this.delay);

    this.music = ctx.createGain(); this.music.gain.value = 0.85;   // built-in show mix instruments
    this.music.connect(this.musicBus);
    this.noise = this.noiseBuffer(2);
    // waveshaper for the 808
    this.shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 3.2); }
    this.shaper.curve = curve;
    this.bassBus = ctx.createGain(); this.bassBus.gain.value = 0.5;
    this.shaper.connect(this.bassBus).connect(this.music);
    // your own songs: an analyser listens for kicks
    this.trackGain = ctx.createGain(); this.trackGain.gain.value = 0.92;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 1024; this.analyser.smoothingTimeConstant = 0.2;
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this.trackGain.connect(this.analyser);
    this.trackGain.connect(this.musicBus);

    // ---- crowd channel: 118,000 people
    this.crowdFader = ctx.createGain(); this.crowdFader.gain.value = M.crowd;
    this.crowdFader.connect(this.master);
    this.crowdSnd = new CrowdSound(ctx, this.crowdFader, this.verb);
    // the crowd singing along with the vocal of the song you loaded (see choir.worklet.js)
    this.singLevel = ctx.createGain(); this.singLevel.gain.value = 0;
    this.singFader = ctx.createGain(); this.singFader.gain.value = M.sing * 6;
    this.singLevel.connect(this.singFader).connect(this.crowdFader);
    const singVerb = ctx.createGain(); singVerb.gain.value = 0.6; this.singFader.connect(singVerb).connect(this.verb);
    ctx.audioWorklet?.addModule(choirUrl).then(() => {
      this.choir = new AudioWorkletNode(ctx, 'crowd-choir', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      this.trackGain.connect(this.choir);
      this.choir.connect(this.singLevel);
    }).catch((e) => console.warn('crowd sing-along unavailable', e));

    // ---- meters
    this.meters = {};
    for (const [k, node] of [['music', this.musicFader], ['crowd', this.crowdFader], ['sing', this.singFader], ['master', this.out]]) {
      const an = ctx.createAnalyser(); an.fftSize = 1024; node.connect(an);
      this.meters[k] = { an, buf: new Float32Array(an.fftSize), peak: 0 };
    }

    this.timer = setInterval(() => this.pump(), 25);
  }

  // ---------------------------------------------------------------- mixer
  // master, music ("Ye"), crowd: 0..1.5 · echo: 0..1 · bass, loud: dB
  setMix(key, v) {
    this.mix[key] = v;
    try { localStorage.setItem('yestadium.mix', JSON.stringify(this.mix)); } catch { /* private mode */ }
    if (key === 'master') state.volume = v;
    if (!this.ctx) { if (key === 'master' || key === 'music') this.spotify.setVolume(this.spotifyVol()); return; }
    const t = this.ctx.currentTime, M = this.mix;
    if (key === 'master') this.out.gain.setTargetAtTime(state.muted ? 0 : v, t, 0.03);
    if (key === 'music') this.musicFader.gain.setTargetAtTime(v, t, 0.03);
    if (key === 'crowd') this.crowdFader.gain.setTargetAtTime(v, t, 0.03);
    if (key === 'sing') this.singFader.gain.setTargetAtTime(v * 6, t, 0.03);
    if (key === 'echo') { this.verbRet.gain.setTargetAtTime(0.55 * v, t, 0.05); this.delayRet.gain.setTargetAtTime(0.32 * v, t, 0.05); }
    if (key === 'bass') this.bassEq.gain.setTargetAtTime(v, t, 0.05);
    if (key === 'loud') this.drive.gain.setTargetAtTime(dB(v), t, 0.05);
    if (key === 'master' || key === 'music') this.spotify.setVolume(this.spotifyVol());
    void M;
  }
  // Spotify's audio never enters this page's mixer (it's protected), so its fader sets Spotify's own volume
  spotifyVol() { return Math.max(0, Math.min(1, this.mix.music * Math.min(1, this.mix.master))); }

  // 0..1 meter levels (peak-hold, ~ -48..0 dBFS)
  levels() {
    const out = {};
    for (const [k, m] of Object.entries(this.meters || {})) {
      m.an.getFloatTimeDomainData(m.buf);
      let pk = 0; for (let i = 0; i < m.buf.length; i++) pk = Math.max(pk, Math.abs(m.buf[i]));
      const v = pk > 0 ? Math.max(0, 1 + (20 * Math.log10(pk)) / 48) : 0;
      m.peak = Math.max(v, m.peak - 0.02);
      out[k] = { level: v, peak: m.peak, clip: pk >= 0.999 };
    }
    return out;
  }

  noiseBuffer(sec, pink = false) {
    const ctx = this.ctx, n = Math.floor(ctx.sampleRate * sec);
    const b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (pink) { b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048; d[i] = (b0 + b1 + b2 + w * 0.02) * 2.2; }
        else d[i] = w;
      }
    }
    return b;
  }

  impulse(sec, decay) {
    const ctx = this.ctx, n = Math.floor(ctx.sampleRate * sec);
    const b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        // early slap-back from the stands, then a long diffuse tail
        const slap = (Math.abs(i / ctx.sampleRate - 0.11 - c * 0.013) < 0.004) ? 0.6 : 0;
        d[i] = ((Math.random() * 2 - 1) * Math.pow(1 - t, decay) + slap * (Math.random() * 2 - 1)) * 0.6;
      }
    }
    return b;
  }

  // --------------------------------------------------------------- transport
  get time() {
    if (this.spSong) return this.running ? this.spotify.position : this.pausedAt;
    if (!this.ctx || !this.running) return this.pausedAt;
    return this.ctx.currentTime - this.startAt;
  }

  start() {
    this.init();
    this.ctx.resume();
    this.startAt = this.ctx.currentTime - this.pausedAt + 0.05;
    this.step = Math.ceil(this.pausedAt / stepLen());
    this.running = true;
    if (this.usingTrack) this.playSource(this.startAt, this.pausedAt);
    if (this.spSong) {
      const p = this.spotify;
      const from = this.pausedAt;
      const go = p.uri === this.spSong.hit.uri && Math.abs(p.position - from) < 0.5 ? p.resume() : p.play(this.spSong.hit.uri, from);
      Promise.resolve(go).catch((e) => { this.running = false; this.setStatus('Spotify: ' + e.message); this.onSpotifyError?.(e); });
    }
  }

  pause() {
    if (!this.ctx || !this.running) return;
    this.pausedAt = this.time;
    this.running = false;
    this.stopSource();
    if (this.spSong) this.spotify.pause();
  }

  reset() {
    this.stopSource();
    if (this.spSong && this.spotify.playing) this.spotify.pause();
    this.pausedAt = this.clip ? this.clip.start : 0; this.running = false; this.step = 0;
  }

  setMuted(m) {
    if (this.out) this.out.gain.setTargetAtTime(m ? 0 : this.mix.master, this.ctx.currentTime, 0.05);
    this.spotify.setVolume(m ? 0 : this.spotifyVol());
  }
  setVolume(v) { this.setMix('master', v); }

  // --------------------------------------------------------------- Spotify songs
  // play a setlist song through the user's Spotify account. Tempo comes from the song profile (or
  // from Tap Beat, remembered per song); the highlight is 30 s from the marked start.
  async selectSpotify(song) {
    this.init();
    this.stopSource();
    if (this.running) this.pause();
    this.running = false;
    this.current = -1;
    this.setStatus(`Finding "${song.title}" on Spotify…`);
    const hit = await sp.find(song);
    if (!hit) throw new Error(`couldn't find "${song.title}" on Spotify`);
    this.spSong = { song, hit };
    this.song = song;
    state.track = hit.name; state.song = song.title;
    this.applySpotifySync();
    this.setStatus(`Spotify · ${Math.round(this.spBpm)} BPM${this.spSynced ? ' (tapped)' : ' (approx — tap to lock)'}${this.clip ? ' · 30 s from ' + fmtTime(this.clip.start) : ''}`);
    return true;
  }

  applySpotifySync() {
    const { song, hit } = this.spSong;
    const saved = sp.getSync(song.id) || {};
    this.spSynced = !!saved.bpm;
    this.spBpm = saved.bpm || song.bpm || 90;
    const offset = saved.offset ?? 0;
    setTempo(this.spBpm, offset);
    const bar = 240 / this.spBpm;
    if (state.highlights && hit.duration > 40) {
      let start = saved.clip ?? song.clip ?? hit.duration * 0.33;
      const b0 = Math.max(0, Math.round((start - offset) / bar));
      start = Math.max(0, offset + b0 * bar);
      const n = Math.max(6, Math.round(30 / bar));
      this.clip = { start, end: Math.min(hit.duration, start + n * bar), spotify: true };
      const head = n >= 8 ? 2 : 1;
      this.plan = [{ name: 'Intro', bars: b0 }, { name: 'Hook', bars: head }, { name: 'Drop', bars: n - head * 2 }, { name: 'Outro', bars: head + 64 }];
    } else {
      this.clip = null;
      // no audio to analyse: a generic song shape on the song's tempo
      const total = Math.floor((hit.duration - offset) / bar);
      const shape = [['Intro', 8], ['Verse', 16], ['Hook', 8], ['Verse', 16], ['Hook', 8], ['Bridge', 8], ['Drop', 16], ['Outro', 64]];
      this.plan = []; let used = 0;
      for (const [name, bars] of shape) { if (used >= total) break; this.plan.push({ name, bars }); used += bars; }
    }
    if (!this.running) this.pausedAt = this.clip ? this.clip.start : 0;
  }

  leaveSpotify() {
    if (!this.spSong) return;
    this.spotify.stop();
    this.spSong = null; this.song = null; this.clip = null;
  }

  // Tap Beat: taps on the beat → tempo + phase for the current song (remembered for Spotify songs)
  tap() {
    const now = this.time;
    if (!this.running) return null;
    const taps = (this.taps || []).filter((t) => now - t < 4 && now > t);
    taps.push(now);
    this.taps = taps.slice(-12);
    if (this.taps.length < 4) return { count: this.taps.length };
    const iv = [];
    for (let i = 1; i < this.taps.length; i++) iv.push(this.taps[i] - this.taps[i - 1]);
    iv.sort((a, b) => a - b);
    let beat = iv[Math.floor(iv.length / 2)];
    let bpm = 60 / beat;
    while (bpm < 65) bpm *= 2;
    while (bpm > 185) bpm /= 2;
    bpm = Math.round(bpm * 10) / 10;
    beat = 60 / bpm;
    // phase: circular mean of the taps on the beat grid
    let sx = 0, sy = 0;
    for (const t of this.taps) { const a = (t / beat) * Math.PI * 2; sx += Math.cos(a); sy += Math.sin(a); }
    let offset = (Math.atan2(sy, sx) / (Math.PI * 2)) * beat;
    // the last tap is taken as a downbeat (tap "1, 2, 3, 4" starting on a 1)
    const bar = beat * 4;
    const lastBeatIdx = Math.round((this.taps[this.taps.length - 1] - offset) / beat);
    offset += (lastBeatIdx % 4) * beat;
    offset = ((offset % bar) + bar) % bar;
    setTempo(bpm, offset);
    if (this.spSong) {
      sp.setSync(this.spSong.song.id, { bpm, offset });
      this.spSynced = true; this.spBpm = bpm;
      const keepClip = this.clip;
      this.applySpotifySync();
      if (keepClip) this.clip = { ...this.clip };
      this.setStatus(`Spotify · ${bpm} BPM (tapped)`);
    }
    return { count: this.taps.length, bpm, offset };
  }

  nudge(sec) {
    setTempo(BPM_now(), BEAT_OFFSET_now() + sec);
    if (this.spSong) sp.setSync(this.spSong.song.id, { bpm: BPM_now(), offset: BEAT_OFFSET_now() });
  }

  markHighlight() {
    if (!this.spSong) return false;
    sp.setSync(this.spSong.song.id, { clip: this.time });
    const was = this.running;
    this.applySpotifySync();
    if (was) this.running = true;
    this.setStatus(`Highlight now starts at ${fmtTime(this.clip ? this.clip.start : this.time)}`);
    return true;
  }

  get duration() { return this.usingTrack ? this.tracks[this.current].buffer.duration : 0; }

  // --------------------------------------------------------------- songs
  // songId: load into a setlist slot (that song's show) whatever the file is called
  addFiles(files, songId = null) {
    const added = [];
    for (const file of files) {
      if (!(file.type.startsWith('audio/') || AUDIO_EXT.test(file.name))) continue;
      const t = { name: prettyName(file.name), file, song: songById(songId) || matchSong(file.name) };
      this.tracks.push(t);
      added.push(this.tracks.length - 1);
    }
    emit('tracks');
    return added;
  }

  setStatus(s) { this.status = s; emit('tracks'); }

  // decode + analyse a track (cached), then make it the current source. Keeps playing if it was.
  async select(i) {
    this.init();
    this.leaveSpotify();
    const wasRunning = this.running;
    this.stopSource();
    this.running = false;
    this.pausedAt = 0; this.step = 0;
    this.clip = null; this.song = null;
    if (i < 0 || !this.tracks[i]) {
      this.current = -1; this.plan = null;
      setTempo(90, 0);
      state.track = 'Built-in show mix';
      this.setStatus('');
      if (wasRunning) this.start();
      return true;
    }
    const t = this.tracks[i];
    this.current = i;
    state.track = t.name;
    try {
      if (!t.buffer) {
        this.setStatus('Loading…');
        const data = t.file ? await t.file.arrayBuffer() : await (await fetch(t.url)).arrayBuffer();
        this.setStatus('Decoding…');
        t.buffer = await this.ctx.decodeAudioData(data);
      }
      if (!t.info) {
        this.setStatus('Finding the beat…');
        await new Promise((r) => setTimeout(r, 20));
        t.info = analyseTrack(t.buffer);
      }
    } catch (err) {
      console.warn('could not load track', t.name, err);
      this.setStatus(`Can't play "${t.name}" in this browser`);
      this.current = -1; setTempo(90, 0); state.track = 'Built-in show mix';
      return false;
    }
    if (this.current !== i) return false;          // another track was picked meanwhile
    setTempo(t.info.bpm, t.info.offset);
    this.song = t.song || null;
    const H = t.info.highlight;
    if (state.highlights && H && H.end - H.start > 8 && t.buffer.duration > 40) {
      // play just the best ~30 s; the show builds into it, peaks, and lands on its last bar
      this.clip = { start: H.start, end: H.end };
      this.pausedAt = H.start;
      const n = H.bars, head = n >= 8 ? 2 : 1, tail = n >= 8 ? 2 : 1;
      this.plan = [{ name: 'Intro', bars: H.bar }, { name: 'Hook', bars: head }, { name: 'Drop', bars: n - head - tail }, { name: 'Outro', bars: tail + 64 }];
      this.setStatus(`${Math.round(t.info.bpm)} BPM · best 30 s from ${fmtTime(H.start)}`);
    } else {
      this.plan = t.info.sections;
      this.setStatus(`${Math.round(t.info.bpm)} BPM · ${fmtTime(t.buffer.duration)}`);
    }
    state.song = this.song?.title || '';
    if (wasRunning) this.start();
    return true;
  }

  playSource(when, offset) {
    this.stopSource();
    const t = this.tracks[this.current];
    if (!t?.buffer || offset >= t.buffer.duration) return;
    const src = this.ctx.createBufferSource();
    src.buffer = t.buffer;
    // per-play gain: a short fade in, and for a highlight clip a fade out on its last bar
    const g = this.ctx.createGain();
    src.connect(g).connect(this.trackGain);
    const t0 = Math.max(when, this.ctx.currentTime);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(1, t0 + (this.clip && offset - this.clip.start < 0.1 ? 0.35 : 0.08));
    let dur;
    if (this.clip) {
      dur = Math.max(0.1, this.clip.end - offset);
      const fade = Math.min(2.2, dur * 0.5);
      g.gain.setValueAtTime(1, t0 + dur - fade);
      g.gain.linearRampToValueAtTime(0, t0 + dur);
    }
    src.onended = () => {
      if (this.source !== src) return;          // stopped on purpose
      this.source = null;
      this.running = false;
      this.pausedAt = this.clip ? this.clip.start : 0;
      this.crowdCheer(1.1);
      this.onEnded?.();
    };
    if (dur) src.start(t0, offset, dur); else src.start(t0, offset);
    this.source = src;
    this.sourceGain = g;
  }

  stopSource() {
    const s = this.source;
    this.source = null;
    if (s) { try { s.stop(); } catch { /* already stopped */ } s.disconnect(); }
  }

  // --------------------------------------------------------------- scheduler
  pump() {
    const ctx = this.ctx;
    // the crowd reacts all the time, and claps / shouts in time with the music while it plays
    const showT = this.time;
    this.crowdSnd.update({
      energy: state.energy, section: state.section, playing: this.running,
      beat: (showT - BEAT_OFFSET) / BEAT,
      beatToCtx: (n) => ctx.currentTime + (BEAT_OFFSET + n * BEAT - showT),
    });
    // sing-along: only your own songs (Spotify audio can't be heard by the page), loudest on hooks
    const own = this.running && !this.spSong && !!this.tracks[this.current]?.buffer;
    const sing = own ? (SING[state.section] ?? 0.5) * (0.6 + 0.4 * state.energy) : 0;
    this.singLevel.gain.setTargetAtTime(sing, ctx.currentTime, sing > this.singLevel.gain.value ? 0.8 : 0.4);
    if (!this.running) return;
    if (this.spSong) { this.spotifyTick(); return; }
    if (this.usingTrack) { this.listen(); return; }
    const ahead = ctx.currentTime + 0.12;
    const STEP = stepLen();
    while (this.startAt + this.step * STEP < ahead) {
      this.playStep(this.step, this.startAt + this.step * STEP);
      this.step++;
    }
  }

  // Spotify: end the 30-second clip (with a quick volume fade in this page's player), or the song
  spotifyTick() {
    const p = this.spotify, t = p.position;
    const end = this.clip ? this.clip.end : (this.spSong.hit.duration - 0.3);
    if (this.clip && p.via === 'web') {
      const left = end - t;
      p.player?.setVolume((state.muted ? 0 : this.spotifyVol()) * Math.max(0, Math.min(1, left / 2, (t - this.clip.start) / 0.4 + 0.05)));
    }
    if (t >= end && p.playing) {
      p.pause();
      this.running = false;
      this.pausedAt = this.clip ? this.clip.start : 0;
      this.crowdCheer(1.1);
      this.onEnded?.();
    }
  }

  // live kick detector on the song: low-band energy jumping well above its running average
  listen() {
    this.analyser.getByteFrequencyData(this.freq);
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    let e = 0, n = 0;
    for (let i = Math.max(1, Math.floor(35 / hz)); i <= Math.ceil(140 / hz); i++) { e += this.freq[i]; n++; }
    e /= n * 255;
    const now = this.ctx.currentTime;
    if (e > this.kickAvg * 1.25 + 0.04 && e > 0.35 && now - this.lastKick > 0.22) {
      this.lastKick = now;
      this.onKick?.(Math.min(1, (e - this.kickAvg) * 3));
    }
    this.kickAvg += (e - this.kickAvg) * 0.08;
  }

  playStep(s, t) {
    const sec = this.section;
    const bar = Math.floor(s / 16), st = s % 16;
    const chord = bar % 4;
    const drums = sec !== 'Intro' && sec !== 'Bridge';
    const full = sec === 'Hook' || sec === 'Drop';
    if (t < this.ctx.currentTime - 0.01) return;

    if (drums) {
      if (st === 0 || st === 10 || (full && st === 7)) this.kick(t, 1);
      if (st === 4 || st === 12) this.clap(t);
      if (st % 2 === 0 || (full && st % 4 === 3)) this.hat(t, st % 4 === 2 ? 0.16 : 0.09);
      if (st === 0) this.bass(t, ROOTS[chord], BEAT * 1.6);
      if (st === 10) this.bass(t, ROOTS[chord] + (chord === 3 ? 2 : 0), BEAT * 1.4);
    } else if (sec === 'Bridge' && st === 0) {
      this.kick(t, 0.8);
    }
    if (st === 0) this.organ(t, CHORDS[chord], BAR_LEN(), sec === 'Intro' ? 0.6 : 0.85);
    if (full && (st === 0 || st === 8)) this.choir(t, CHORDS[chord], BEAT * 2);
    if (sec === 'Drop' && st === 0 && bar % 2 === 0) this.riser(t);
  }

  // --------------------------------------------------------------- instruments
  env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  kick(t, v) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    this.env(g, t, 0.002, 1.1 * v, 0.45);
    o.connect(g).connect(this.music);
    o.start(t); o.stop(t + 0.5);
  }

  clap(t) {
    const c = this.ctx;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.8;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    for (let k = 0; k < 3; k++) { g.gain.setValueAtTime(0.5, t + k * 0.011); g.gain.exponentialRampToValueAtTime(0.05, t + k * 0.011 + 0.009); }
    g.gain.setValueAtTime(0.45, t + 0.035);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    const n = c.createBufferSource(); n.buffer = this.noise;
    n.connect(bp).connect(g).connect(this.music);
    n.start(t, Math.random()); n.stop(t + 0.32);
  }

  hat(t, v) {
    const c = this.ctx;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7500;
    const g = c.createGain(); this.env(g, t, 0.001, v, 0.05);
    const n = c.createBufferSource(); n.buffer = this.noise;
    n.connect(hp).connect(g).connect(this.music);
    n.start(t, Math.random()); n.stop(t + 0.08);
  }

  bass(t, note, dur) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(mtof(note + 12), t);
    o.frequency.exponentialRampToValueAtTime(mtof(note), t + 0.06);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9, t + 0.01);
    g.gain.setTargetAtTime(0.0001, t + dur * 0.7, dur * 0.2);
    o.connect(g).connect(this.shaper);
    o.start(t); o.stop(t + dur + 0.5);
  }

  organ(t, notes, dur, v) {
    const c = this.ctx;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.06 * v, t + 0.08);
    g.gain.setValueAtTime(0.06 * v, t + dur - 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
    lp.connect(g).connect(this.music);
    for (const n of notes) {
      for (const [mul, amp] of [[1, 1], [2, 0.5], [3, 0.3], [4, 0.18]]) {
        const o = c.createOscillator(); o.type = 'sine';
        o.frequency.value = mtof(n) * mul;
        o.detune.value = (Math.random() - 0.5) * 8;
        const og = c.createGain(); og.gain.value = amp;
        o.connect(og).connect(lp);
        o.start(t); o.stop(t + dur + 0.5);
      }
    }
  }

  choir(t, notes, dur) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.3);
    const f1 = c.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 750; f1.Q.value = 6;
    const f2 = c.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1150; f2.Q.value = 7;
    f1.connect(g); f2.connect(g); g.connect(this.music);
    for (const n of notes) for (const det of [-9, 0, 9]) {
      const o = c.createOscillator(); o.type = 'sawtooth';
      o.frequency.value = mtof(n + 12); o.detune.value = det;
      o.connect(f1); o.connect(f2);
      o.start(t); o.stop(t + dur + 0.4);
    }
  }

  riser(t) {
    const c = this.ctx;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(5000, t + BEAT * 4);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + BEAT * 3.8); g.gain.exponentialRampToValueAtTime(0.0001, t + BEAT * 4);
    const n = c.createBufferSource(); n.buffer = this.noise; n.loop = true;
    n.connect(bp).connect(g).connect(this.music);
    n.start(t); n.stop(t + BEAT * 4);
  }

  // --------------------------------------------------------------- fx sounds
  whoosh(kind = 'pyro') {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime;
    const f = c.createBiquadFilter();
    const g = c.createGain();
    const n = c.createBufferSource(); n.buffer = this.noise;
    if (kind === 'pyro') { f.type = 'lowpass'; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(1800, t + 0.15); this.env(g, t, 0.03, 0.6, 0.8); }
    else if (kind === 'co2') { f.type = 'highpass'; f.frequency.value = 2500; this.env(g, t, 0.02, 0.35, 1.4); }
    else { f.type = 'highpass'; f.frequency.value = 4000; this.env(g, t, 0.01, 0.18, 2.5); }   // sparks crackle
    n.connect(f).connect(g).connect(this.master);
    n.start(t, Math.random()); n.stop(t + 3);
  }

  // firework report: a low thump, delayed by the distance the sound travels to the listener
  boom(pos, big = false) {
    if (!this.ctx) return;
    const c = this.ctx;
    const d = pos ? Math.hypot(pos.x, pos.y, pos.z) : 60;
    const t = c.currentTime + d / 343;
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(32, t + 0.5);
    this.env(g, t, 0.004, big ? 0.9 : 0.6, 1.1);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    const n = c.createBufferSource(); n.buffer = this.noise;
    const ng = c.createGain(); this.env(ng, t, 0.002, big ? 0.5 : 0.3, 0.6);
    o.connect(g).connect(this.master); g.connect(this.verb);
    n.connect(lp).connect(ng).connect(this.master); ng.connect(this.verb);
    o.start(t); o.stop(t + 1.3); n.start(t, Math.random()); n.stop(t + 0.8);
  }

  crowdCheer(amount = 1) { this.crowdSnd?.cheer(amount); }
}

function BPM_now() { return BPM; }
function BEAT_OFFSET_now() { return BEAT_OFFSET; }
function BAR_LEN() { return BEAT * 4; }
function fmtTime(s) { return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }
