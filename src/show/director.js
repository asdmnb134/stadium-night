import { state, emit, BEAT, BAR, BEAT_OFFSET } from '../core/state.js';
import { SONGS } from './songs.js';

// ---------------------------------------------------------------------------------------------
// Show director: cues lights, the globe's LED content, lasers, pyro, fireworks, crowd and the
// performer on the beat grid. With the built-in mix it runs a 64-bar set (Intro → Verse → Hook →
// Bridge → Drop → Outro, then loops); with your own song it follows the sections detected in
// that song (audio.plan) on the song's own tempo and downbeats. Every control-panel action also
// goes through here; a manual action pauses auto-cues of the same kind for a while so the user
// always wins.
// ---------------------------------------------------------------------------------------------

const SET = [
  { name: 'Intro', bars: 8 },
  { name: 'Verse', bars: 16 },
  { name: 'Hook', bars: 8 },
  { name: 'Bridge', bars: 8 },
  { name: 'Drop', bars: 16 },
  { name: 'Outro', bars: 8 },
];
const TOTAL = SET.reduce((a, s) => a + s.bars, 0);
const HOLD = 24;  // seconds a manual action overrides the director for that category

export class Director {
  constructor(sys) {
    Object.assign(this, sys);   // audio, lights, stadium, effects, crowd, performer
    this.lastBeat = -1;
    this.manual = { light: -1e9, fx: -1e9, crowd: -1e9, move: -1e9, led: -1e9 };
    this.clock = 0;
    // song hooks: live kicks give the globe and the crowd an extra hit; at the end of a song the
    // next one in the playlist starts
    this.audio.onKick = (k) => this.onKick(k);
    this.audio.onEnded = () => {
      if (!state.playing) return;
      // Spotify setlist: on to the next song of the setlist
      if (this.audio.spSong) {
        const i = SONGS.indexOf(this.audio.spSong.song);
        this.playSpotify(SONGS[(i + 1) % SONGS.length], true);
        return;
      }
      const n = this.audio.tracks.length;
      if (!n) return;
      this.playTrack((this.audio.current + 1) % n, true);
    };
    this.audio.onSpotifyError = () => { state.playing = false; state.paused = false; emit('changed'); };
    this.effects.onBurst = (p, hue, big) => {
      this.lights.burst?.(hue, big ? 1 : 0.6);
      this.audio.boom?.(p, big);
      this.crowd.doCheer(0.35);
    };
  }

  // switch song (or -1 = built-in mix). Keeps the show running if it was.
  async playTrack(i, keepPlaying = state.playing && !state.paused) {
    const ok = await this.audio.select(i);
    this.lastBeat = -1;
    state.showTime = 0; state.beat = 0;
    if (keepPlaying && ok && !this.audio.running) {
      state.playing = true; state.paused = false;
      this.audio.start();
    }
    if (ok && keepPlaying) { this.crowd.doCheer(1); this.audio.crowdCheer(1); }
    emit('changed');
    return ok;
  }

  // play a setlist song through Spotify (call from a click: Spotify's player needs a gesture)
  async playSpotify(song, keepPlaying = state.playing && !state.paused) {
    try { await this.audio.selectSpotify(song); }
    catch (e) { this.audio.setStatus('Spotify: ' + e.message); emit('changed'); return false; }
    this.lastBeat = -1;
    state.showTime = this.audio.time; state.beat = 0;
    if (keepPlaying) {
      state.playing = true; state.paused = false;
      this.audio.start();
      this.crowd.doCheer(1); this.audio.crowdCheer(1);
    }
    emit('changed');
    return true;
  }

  // Tap Beat from the panel
  tap() {
    const r = this.audio.tap();
    if (r?.bpm) this.lastBeat = Math.floor((this.audio.time - BEAT_OFFSET) / BEAT) - 1;
    emit('changed');
    return r;
  }

  sectionAt(bar) {
    const plan = this.audio.plan;
    let b = plan ? bar : bar % TOTAL;
    for (const s of plan || SET) { if (b < s.bars) return { name: s.name, bar: b, bars: s.bars }; b -= s.bars; }
    return { name: 'Outro', bar: b, bars: 8 };
  }

  auto(cat) {
    if (!(state.autoDirector && state.playing && !state.paused && this.clock - this.manual[cat] > HOLD)) return false;
    // a song's profile thins out the stock pyro cues (Runaway barely uses any)
    if (cat === 'fx' && this.song && !this.inLook && Math.random() > this.song.pyro) return false;
    return true;
  }
  get song() { return this.audio.song; }

  // ------------------------------------------------------------------ setlist song looks
  applyLook(name) {
    const L = this.song?.look[name];
    if (!L) return;
    this.inLook = true;
    if (this.auto('light')) {
      state.color = L.color; state.blackout = false; state.strobe = false;
      state.lasers = !!L.lasers; state.fullStage = !!L.full;
      if (L.pattern) this.lights.setPattern(L.pattern);
    }
    if (this.auto('led') && L.globe !== undefined) this.stadium.setPattern(L.globe);
    if (this.auto('fx') && L.fog !== undefined) state.fog = L.fog;
    if (this.auto('crowd') && L.phones !== undefined) state.phones = L.phones;
    if (this.auto('move') && L.move) {
      if (L.move === 'raise') this.cueMove('raiseArms'); else this.performer.setLoop(L.move);
    }
    // big moments the song calls for
    const big = name === 'Hook' || name === 'Drop';
    if (big && this.auto('fx')) {
      if (this.song.fireworks === 'drops') this.effects.fireworks(name === 'Drop' ? 10 : 5, 1.4);
      if (this.song.id === 'runaway') { state.fog = true; this.effects.smokeBurst(); }
      if (this.song.id === 'bloodontheleaves') { this.effects.flameBurst('all'); this.audio.whoosh('pyro'); }
    }
    if (name === 'Outro' && this.song.fireworks !== 'none' && this.auto('fx')) this.effects.fireworks(this.song.fireworks === 'outro' ? 16 : 8, BAR * 1.5);
    if (this.song.blackoutHits && big) { this.lights.blind(1); this.stadium.flashScreens(1); this.react(1); }
    this.inLook = false;
  }

  // per-beat cues for the current song (bar cycles, chaos, blackout-before-the-hit)
  songBeat(S, inBar, bar) {
    const sg = this.song;
    const next = this.sectionAt(bar + 1).name;
    if (sg.blackoutHits && S.bar === S.bars - 1 && (next === 'Hook' || next === 'Drop') && next !== S.name && this.auto('light')) {
      if (inBar === 3) state.blackout = true;
    }
    const C = sg.cycle;
    if (C && (S.name === 'Hook' || S.name === 'Drop') && inBar === 0 && S.bar % C.every === 0) {
      const k = Math.floor(S.bar / C.every);
      if (C.colors && this.auto('light')) state.color = C.colors[k % C.colors.length];
      if (C.patterns && this.auto('light')) this.lights.setPattern(C.patterns[k % C.patterns.length]);
      if (C.globes && this.auto('led')) this.stadium.setPattern(C.globes[k % C.globes.length]);
    }
    if (sg.chaos && (S.name === 'Drop' || S.name === 'Hook' || S.name === 'Verse') && this.auto('light')) {
      if (Math.random() < 0.3) this.lights.setPattern(['ballyhoo', 'crowd', 'sweep', 'fan', 'static'][Math.floor(Math.random() * 5)]);
      if (Math.random() < 0.2) this.stadium.setPattern(Math.floor(Math.random() * 6));
    }
    if (sg.wave && S.name === 'Hook' && S.bar === 0 && inBar === 0 && this.auto('crowd')) this.crowd.doWave();
    // every downbeat in the big parts gets a hit on the globe
    if ((S.name === 'Drop' || S.name === 'Hook') && inBar === 0 && this.auto('led')) this.stadium.flashScreens(sg.kick === 'none' ? 0.15 : 0.4);
  }

  // a kick detected live in the song
  onKick(k) {
    if (!state.playing || state.paused) return;
    const big = state.section === 'Drop' || state.section === 'Hook';
    const mode = this.song ? this.song.kick : (big ? 'flash' : 'none');
    if (!this.auto('led')) return;
    switch (mode) {
      case 'pulse': this.lights.kick?.(k * (big ? 1 : 0.5)); this.stadium.flashScreens(0.08 + 0.12 * k); break;
      case 'flash': this.stadium.flashScreens((big ? 0.2 : 0.1) + 0.2 * k); this.lights.kick?.(k); break;
      case 'strobe':
        this.stadium.flashScreens(0.25 + 0.3 * k); this.lights.kick?.(k);
        if (big || k > 0.6) this.lights.blind(0.35 + 0.5 * k);
        break;
      case 'bass': this.lights.kick?.(1.5 * k); this.stadium.flashScreens(0.3 * k); if (k > 0.5) this.crowd.doJump(2); break;
      default: break;
    }
  }
  mark(cat) { this.manual[cat] = this.clock; }

  // ------------------------------------------------------------------ transport
  startShow() {
    if (state.paused) { state.paused = false; this.audio.start(); emit('changed'); return; }
    if (state.playing) return;
    state.playing = true; state.paused = false;
    this.audio.start();
    this.lastBeat = -1;
    state.haze = true;
    state.section = 'Intro';
    this.crowd.doCheer(1);
    this.audio.crowdCheer(1);
    emit('changed');
  }
  pauseShow() {
    if (!state.playing) return;
    state.paused = !state.paused;
    if (state.paused) this.audio.pause(); else this.audio.start();
    emit('changed');
  }
  resetShow() {
    state.playing = false; state.paused = false;
    this.audio.reset();
    state.showTime = 0; state.beat = 0; this.lastBeat = -1;
    Object.assign(state, { color: 'white', blackout: false, strobe: false, movingSpots: true, fullStage: false, fog: false, haze: true, phones: true, lasers: false, globeSpin: true, section: 'Pre-show' });
    for (const k in this.manual) this.manual[k] = -1e9;
    this.effects.clear();
    this.performer.reset();
    this.lights.setPattern('sweep');
    this.stadium.setPattern(0);
    emit('changed');
  }

  // ------------------------------------------------------------------ control panel actions
  action(name, arg) {
    const L = (fn) => { this.mark('light'); fn(); };
    switch (name) {
      // lighting
      case 'white': case 'red': case 'blue': case 'purple': case 'gold': case 'rainbow':
        L(() => { state.color = name; state.blackout = false; }); break;
      case 'blackout': L(() => { state.blackout = !state.blackout; }); break;
      case 'strobe': L(() => { state.strobe = !state.strobe; }); break;
      case 'spots': L(() => { state.movingSpots = !state.movingSpots; if (state.movingSpots) this.lights.setPattern(['sweep', 'ballyhoo', 'crowd', 'fan'][Math.floor(Math.random() * 4)]); }); break;
      case 'full': L(() => { state.fullStage = !state.fullStage; state.blackout = false; }); break;
      case 'lasers': L(() => { state.lasers = !state.lasers; }); break;
      // the globe
      case 'globeNext': this.mark('led'); this.stadium.setPattern(this.stadium.pattern + 1); break;
      case 'globe0': case 'globe1': case 'globe2': case 'globe3': case 'globe4': case 'globe5':
        this.mark('led'); this.stadium.setPattern(+name.slice(5)); break;
      case 'globeSpin': state.globeSpin = !state.globeSpin; break;
      case 'fireworks': this.mark('fx'); this.effects.fireworks(7, 2.6); this.react(0.6); break;
      case 'topSparks': this.mark('fx'); this.effects.sparkFountain('top', 2.6); this.audio.whoosh('sparks'); this.react(0.7); break;
      // stage effects
      case 'smoke': this.mark('fx'); this.effects.smokeBurst(); this.audio.whoosh('co2'); break;
      case 'fog': this.mark('fx'); state.fog = !state.fog; break;
      case 'sparks': this.mark('fx'); this.effects.sparkFountain('chase'); this.effects.waterfall(4); this.audio.whoosh('sparks'); this.react(0.8); break;
      case 'haze': this.mark('fx'); state.haze = !state.haze; break;
      case 'flash': this.mark('led'); this.stadium.flashScreens(1); this.lights.blind(1); this.react(0.5); break;
      case 'flames': this.mark('fx'); this.effects.flameBurst('chase'); this.audio.whoosh('pyro'); this.react(0.9); break;
      case 'co2': this.mark('fx'); this.effects.co2Blast(); this.audio.whoosh('co2'); this.react(0.6); break;
      // crowd
      case 'phones': this.mark('crowd'); state.phones = !state.phones; break;
      case 'cheer': this.mark('crowd'); this.crowd.doCheer(1); this.audio.crowdCheer(1); break;
      case 'jump': this.mark('crowd'); this.crowd.doJump(8); this.audio.crowdCheer(0.6); break;
      case 'wave': this.mark('crowd'); this.crowd.doWave(); this.audio.crowdCheer(0.4); break;
      // performer
      case 'walkLeft': this.mark('move'); this.performer.walkTo('left'); break;
      case 'walkRight': this.mark('move'); this.performer.walkTo('right'); break;
      case 'walkCenter': this.mark('move'); this.performer.walkTo('center'); break;
      case 'walkEdge': this.mark('move'); this.performer.walkTo('edge', 'interact'); break;
      case 'raiseArms': this.mark('move'); this.performer.gesture('raise_arms'); this.react(0.7); break;
      case 'raiseOne': this.mark('move'); this.performer.gesture('raise_one'); this.react(0.4); break;
      case 'point': this.mark('move'); this.performer.gesture('point'); this.react(0.6); break;
      case 'gesture': this.mark('move'); this.performer.gesture('gesture'); break;
      case 'interact': this.mark('move'); this.performer.gesture('interact'); this.react(0.5); break;
      case 'crouch': this.mark('move'); this.performer.gesture('crouch'); break;
      case 'dance': this.mark('move'); this.performer.setLoop('dance'); this.react(0.4); break;
      case 'hype': this.mark('move'); this.performer.setLoop('hype'); this.react(0.6); break;
      case 'dramatic': this.mark('move'); this.performer.setLoop('dramatic'); break;
      case 'turn': this.mark('move'); this.performer.turnAround(); break;
      case 'still': this.mark('move'); this.performer.standStill(); break;
      default: break;
    }
    emit('changed');
  }

  // crowd reacts to what happens on stage
  react(k) { this.crowd.doCheer(Math.min(1, k * (0.6 + state.energy * 0.6))); this.audio.crowdCheer(k * 0.7); }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    this.clock += dt;
    if (state.playing) {
      state.showTime = this.audio.time;
      state.beat = (state.showTime - BEAT_OFFSET) / BEAT;
    } else {
      // idle groove before the show so the venue never looks frozen
      state.beat += dt / BEAT * 0.5;
    }
    if (!state.playing || state.paused) return;

    const beat = Math.floor(state.beat);
    if (beat === this.lastBeat || beat < 0) return;
    // starting mid-song (a highlight clip): jump straight to the current beat instead of replaying
    // every cue that came before it
    if (beat - this.lastBeat > 8) {
      this.lastBeat = beat - 1;
      const bar = Math.floor(beat / 4), S = this.sectionAt(bar);
      state.section = S.name;
      if (!(S.bar === 0 && beat % 4 === 0)) this.enterSection(S.name);   // onBeat enters it otherwise
    }
    for (let b = this.lastBeat + 1; b <= beat; b++) this.onBeat(b);
    this.lastBeat = beat;
  }

  onBeat(b) {
    const bar = Math.floor(b / 4), inBar = b % 4;
    const S = this.sectionAt(bar);
    if (S.name !== state.section) { state.section = S.name; this.audio.section = S.name; emit('changed'); }
    const first = S.bar === 0 && inBar === 0;
    const P = this.performer;

    if (first) this.enterSection(S.name);
    if (this.song) this.songBeat(S, inBar, bar);
    // Spotify gives no audio to listen to: the beat grid stands in for the kick drum
    if (this.audio.spSong) this.onKick(inBar === 0 ? 0.9 : inBar === 2 ? 0.7 : 0.45);

    // per-section beat cues
    switch (S.name) {
      case 'Intro':
        if (S.bar === 6 && inBar === 0 && this.auto('move')) P.walkTo('center', 'raise_one');
        break;
      case 'Verse':
        if (inBar === 0 && S.bar % 4 === 0 && !this.song && this.auto('light')) this.lights.setPattern(['sweep', 'ballyhoo', 'crowd', 'fan'][(S.bar / 4) % 4]);
        if (inBar === 0 && this.auto('move')) {
          const m = [null, 'gesture', null, 'walkLeft', null, 'point', null, 'walkCenter', null, 'gesture', 'walkRight', null, 'raiseOne', null, 'walkCenter', null][S.bar];
          this.cueMove(m);
        }
        if (S.bar === 8 && inBar === 0 && !this.song && this.auto('light')) state.color = 'purple';
        break;
      case 'Hook':
        if (inBar === 0 && S.bar % 2 === 0 && this.auto('fx')) { this.effects.flameBurst(S.bar % 4 === 0 ? 'chase' : 'outside'); this.audio.whoosh('pyro'); }
        if (inBar === 0 && this.auto('led')) this.stadium.flashScreens(0.35);
        if (S.bar === 4 && inBar === 0 && this.auto('crowd')) this.crowd.doJump(12);
        if (S.bar === 0 && inBar === 0 && this.auto('fx')) this.effects.fireworks(4, 1.5);
        if (inBar === 0 && S.bar % 2 === 1 && !this.song && this.auto('led')) this.stadium.setPattern(S.bar % 4 === 1 ? 2 : 3);
        if (S.bar === 6 && inBar === 0 && this.auto('move')) this.cueMove('raiseArms');
        break;
      case 'Bridge':
        if (S.bar === 3 && inBar === 0 && this.auto('move')) this.cueMove('raiseOne');
        if (S.bar === 5 && inBar === 0 && this.auto('move')) this.cueMove('turn');
        if (S.bar === 7 && inBar === 0 && this.auto('move')) this.cueMove('turn');
        if (S.bar === 7 && inBar === 2 && this.auto('led')) this.stadium.flashScreens(0.6);
        if (S.bar === 6 && inBar === 0 && this.auto('fx')) { this.effects.sparkFountain('top', 2.4); this.audio.whoosh('sparks'); }
        break;
      case 'Drop':
        if (inBar === 0 && S.bar % 4 === 0 && this.auto('fx')) { this.effects.co2Blast(); this.audio.whoosh('co2'); }
        if (inBar === 0 && S.bar % 4 === 2 && this.auto('fx')) { this.effects.sparkFountain(S.bar % 8 === 2 ? 'center' : 'alternate'); this.audio.whoosh('sparks'); }
        if (S.bar === 8 && inBar === 0 && this.auto('fx')) { this.effects.waterfall(BAR * 2); this.effects.fireworks(8, BAR * 2); }
        if (S.bar % 8 === 4 && inBar === 0 && this.auto('fx')) { this.effects.sparkFountain('top', 2); }
        if (S.bar % 8 === 7 && this.auto('light')) state.strobe = inBar >= 2;
        if (S.bar % 8 === 0 && inBar === 0 && this.auto('light')) state.strobe = false;
        if (inBar === 0 && this.auto('move')) {
          const m = [null, null, 'walkEdge', null, null, 'crouch', null, 'hype', 'point', null, 'walkCenter', null, 'raiseArms', null, 'dance', null][S.bar];
          this.cueMove(m);
        }
        if (inBar === 0 && S.bar % 4 === 0 && this.auto('crowd')) { this.crowd.doJump(8); this.audio.crowdCheer(0.4); }
        if (inBar === 0 && S.bar % 4 === 0 && !this.song && this.auto('led')) this.stadium.setPattern([4, 5, 3, 2][Math.floor(S.bar / 4) % 4]);
        break;
      case 'Outro':
        if (S.bar === 2 && inBar === 0 && this.auto('move')) this.cueMove('raiseArms');
        if (S.bar === 4 && inBar === 0 && this.auto('crowd')) this.crowd.doWave();
        if (S.bar === 7 && inBar === 0 && this.auto('fx')) { this.effects.sparkFountain('all'); this.effects.flameBurst('all'); this.effects.fireworks(14, BAR * 1.5); this.audio.whoosh('pyro'); }
        break;
      default: break;
    }
  }

  cueMove(m) {
    if (!m) return;
    const P = this.performer;
    const map = {
      walkLeft: () => P.walkTo('left'), walkRight: () => P.walkTo('right'), walkCenter: () => P.walkTo('center'),
      walkEdge: () => P.walkTo('edge', 'interact'), raiseArms: () => P.gesture('raise_arms'), raiseOne: () => P.gesture('raise_one'),
      point: () => P.gesture('point'), gesture: () => P.gesture('gesture'), crouch: () => P.gesture('crouch'),
      hype: () => P.setLoop('hype'), dance: () => P.setLoop('dance'), turn: () => P.turnAround(),
    };
    map[m]?.();
    if (['raiseArms', 'point', 'raiseOne'].includes(m)) this.react(0.5);
  }

  enterSection(name) {
    const a = (c) => this.auto(c);
    switch (name) {
      case 'Intro':
        if (a('light')) { state.color = 'red'; state.blackout = false; state.strobe = false; state.fullStage = false; state.lasers = false; this.lights.setPattern('sky'); }
        if (a('led')) this.stadium.setPattern(0);          // the Earth turning
        if (a('fx')) this.effects.sparkFountain('top', 2.5);
        if (a('fx')) { state.fog = true; state.haze = true; }
        if (a('move')) { this.performer.setLoop('dramatic'); }
        if (a('crowd')) state.phones = true;
        break;
      case 'Verse':
        if (a('light')) { state.color = 'white'; state.lasers = false; this.lights.setPattern('sweep'); }
        if (a('led')) this.stadium.setPattern(0);
        if (a('move')) this.performer.setLoop('idle');
        if (a('crowd')) state.phones = false;
        if (a('fx')) state.fog = false;
        break;
      case 'Hook':
        if (a('light')) { state.color = 'gold'; state.lasers = true; this.lights.setPattern('fan'); }
        if (a('led')) { this.stadium.setPattern(4); this.stadium.flashScreens(1); }
        if (a('fx')) { this.effects.sparkFountain('all'); this.audio.whoosh('sparks'); }
        if (a('move')) this.performer.setLoop('dance');
        this.react(1);
        break;
      case 'Bridge':
        if (a('light')) { state.color = 'blue'; state.lasers = false; this.lights.setPattern('performer'); }
        if (a('led')) this.stadium.setPattern(1);          // the Moon
        if (a('fx')) { state.fog = true; this.effects.smokeBurst(); }
        if (a('crowd')) state.phones = true;
        if (a('move')) this.performer.setLoop('dramatic');
        break;
      case 'Drop':
        if (a('light')) { state.color = 'rainbow'; state.lasers = true; this.lights.setPattern('ballyhoo'); }
        if (a('led')) this.stadium.setPattern(4);
        if (a('fx')) { state.fog = false; this.effects.flameBurst('all'); this.effects.co2Blast(); this.effects.fireworks(6, 1.2); this.audio.whoosh('pyro'); }
        if (a('led')) this.stadium.flashScreens(1);
        if (a('crowd')) { state.phones = false; this.crowd.doJump(16); }
        this.lights.blind(1);
        this.react(1);
        break;
      case 'Outro':
        if (a('light')) { state.color = 'white'; state.strobe = false; state.lasers = false; this.lights.setPattern('crowd'); }
        if (a('led')) this.stadium.setPattern(0);
        if (a('move')) this.performer.walkTo('center', 'idle');
        if (a('crowd')) state.phones = true;
        break;
      default: break;
    }
    if (this.song) this.applyLook(name);
    emit('changed');
  }
}
