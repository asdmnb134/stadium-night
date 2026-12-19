import { state, on, emit, BPM } from '../core/state.js';
import { VIEWS } from '../camera/cameras.js';
import { SONGS } from '../show/songs.js';
import { sp } from '../audio/spotify.js';
import { MIX_DEFAULTS } from '../audio/audio.js';

// mixing desk channels: key, label, min, max, step, format, has a level meter
const CHANNELS = [
  ['music', 'Ye', 0, 1.5, 0.01, 'pct', true],
  ['crowd', 'Crowd', 0, 1.5, 0.01, 'pct', true],
  ['sing', 'Sing', 0, 1.5, 0.01, 'pct', true],
  ['echo', 'Echo', 0, 1, 0.01, 'pct', false],
  ['bass', 'Bass', 0, 12, 0.5, 'db', false],
  ['loud', 'Loud', 0, 10, 0.5, 'db', false],
  ['master', 'Master', 0, 1, 0.01, 'pct', true],
];
const MIX_PRESETS = {
  Stadium: MIX_DEFAULTS,
  'Front Row': { master: 1, music: 1.25, crowd: 0.55, sing: 0.7, echo: 0.25, bass: 8, loud: 6 },
  'In the Crowd': { master: 1, music: 0.8, crowd: 1.35, sing: 1.4, echo: 0.8, bass: 6, loud: 5 },
  Soundboard: { master: 1, music: 1.1, crowd: 0, sing: 0, echo: 0.08, bass: 5, loud: 4 },
};
const mixFmt = (f, v) => (f === 'db' ? '+' + (+v).toFixed(v % 1 ? 1 : 0) + ' dB' : Math.round(v * 100) + '%');

// ---------------------------------------------------------------------------------------------
// Right-hand control panel. Every control maps to a Director action or a state value; toggles
// reflect live state (the auto director changes things too), sections collapse, H hides it.
// ---------------------------------------------------------------------------------------------

const I = {
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  pause: '<path d="M5 3.5v9M11 3.5v9"/>',
  reset: '<path d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3M3.5 2.8v2.6h2.6"/>',
  sun: '<circle cx="8" cy="8" r="2.6"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>',
  auto: '<path d="M2.5 8h2l1.5-3.5 2.5 7 1.8-4.2 1 .7h2.2"/>',
  bulb: '<path d="M6 12.5h4M6.5 14h3M5 9.5a4 4 0 1 1 6 0c-.6.6-1 1.2-1 2H6c0-.8-.4-1.4-1-2z"/>',
  off: '<circle cx="8" cy="8" r="5.5"/><path d="M4.2 11.8l7.6-7.6"/>',
  bolt: '<path d="M9 1.8L4 9h3.5L7 14.2 12 7H8.5z"/>',
  spot: '<path d="M3 3l3.5 3.5M6.5 6.5l6.5 7.5H5z"/>',
  stage: '<path d="M2 12.5h12M3.5 12.5V5M12.5 12.5V5M2.5 5h11M6 8.5h4"/>',
  cloud: '<path d="M4.5 12h7a2.5 2.5 0 0 0 .3-5A3.5 3.5 0 0 0 5 6.2 2.9 2.9 0 0 0 4.5 12z"/>',
  fog: '<path d="M2 6h9M4 8.5h10M2 11h8M5 13.5h7"/>',
  spark: '<path d="M8 2v3M8 11v3M2 8h3M11 8h3M3.8 3.8l2 2M10.2 10.2l2 2M3.8 12.2l2-2M10.2 5.8l2-2"/>',
  haze: '<path d="M2 5c2-1.2 4 1.2 6 0s4 1.2 6 0M2 8.5c2-1.2 4 1.2 6 0s4 1.2 6 0M2 12c2-1.2 4 1.2 6 0s4 1.2 6 0"/>',
  screen: '<rect x="2" y="3" width="12" height="8" rx="1"/><path d="M6 13.5h4"/>',
  flame: '<path d="M8 14c-2.6 0-4-1.7-4-3.8 0-2.4 2.2-3.4 2.4-6.2 1.6 1 2.2 2.4 2.2 3.4.8-.4 1.2-1.2 1.3-2 1.2 1.2 2.1 2.8 2.1 4.8C12 12.3 10.6 14 8 14z"/>',
  jet: '<path d="M8 14V8M5.5 8h5M6 8c-1.5-1.5-1.5-4 0-6M10 8c1.5-1.5 1.5-4 0-6M8 8V2"/>',
  phone: '<rect x="5" y="1.8" width="6" height="12.4" rx="1.2"/><path d="M7.2 12h1.6"/>',
  cheer: '<path d="M4 14V9L2.5 4.5M12 14V9l1.5-4.5M6 14V8.5h4V14M8 6.5a1.5 1.5 0 1 0 0-.01"/>',
  jump: '<path d="M8 2.5a1.3 1.3 0 1 0 0 .01M8 5v4.5M5 6.5l3 1.5 3-1.5M6 13.5l2-4 2 4"/>',
  wave: '<path d="M1.5 11c1.6 0 1.6-5 3.2-5s1.6 5 3.3 5 1.6-5 3.3-5 1.6 5 3.2 5"/>',
  left: '<path d="M13 8H3.5M7 4.5L3.5 8 7 11.5"/>',
  right: '<path d="M3 8h9.5M9 4.5L12.5 8 9 11.5"/>',
  center: '<path d="M8 2.5v11M4.5 6L8 2.5 11.5 6"/><circle cx="8" cy="11" r="1.2"/>',
  edge: '<path d="M8 13.5V3M4.5 6.5L8 3l3.5 3.5M3 13.5h10"/>',
  arms: '<path d="M8 5.5a1.2 1.2 0 1 0 0-.01M8 7v4M5.5 13.5L8 11l2.5 2.5M4 2.5l4 5 4-5"/>',
  arm: '<path d="M8 5.5a1.2 1.2 0 1 0 0-.01M8 7v4M5.5 13.5L8 11l2.5 2.5M5 9.5L8 8l4-5.5"/>',
  point: '<path d="M2.5 8.5h7M7 6l3 2.5L7 11M12 5v7"/>',
  hand: '<path d="M6 13.5c-1.5-1-3-2.7-3-4.3V6.8c0-.6 1-.6 1 0V8.5V3.5c0-.7 1.1-.7 1.1 0V8V2.6c0-.7 1.1-.7 1.1 0V8V3.3c0-.7 1.1-.7 1.1 0V8.6l1-1.4c.4-.6 1.3-.2 1 .5L10.5 11c-.6 1.4-1.3 2.5-2.5 2.5z"/>',
  dance: '<path d="M8.5 2.5a1.2 1.2 0 1 0 0-.01M8.5 4.5L7 9l2.5 4.5M7 9l-2.5 4M4 6l4.5-1.5L12 7"/>',
  turn: '<path d="M12.5 8A4.5 4.5 0 1 1 8 3.5h3M9.5 1.8L11.2 3.5 9.5 5.2"/>',
  still: '<path d="M8 2.5a1.3 1.3 0 1 0 0 .01M8 5v5M5.5 6.5v3M10.5 6.5v3M6.5 14l1.5-4 1.5 4"/>',
  mic: '<rect x="6" y="2" width="4" height="7" rx="2"/><path d="M4 7.5a4 4 0 0 0 8 0M8 11.5v2.5"/>',
  crouch: '<path d="M8 3a1.2 1.2 0 1 0 0 .01M8 5l-1 4 3 1.5-1 3.5M7 9l-3 1.5 1 3"/>',
  sound: '<path d="M2.5 6h2.5l3.5-3v10L5 10H2.5zM11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"/>',
  hide: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  sliders: '<path d="M3 4h10M3 8h10M3 12h10"/><circle cx="6" cy="4" r="1.3"/><circle cx="10" cy="8" r="1.3"/><circle cx="5" cy="12" r="1.3"/>',
};
const icon = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${I[k] || ''}</svg>`;

const SWATCH = { white: '#f4efe6', red: '#ff2a1f', blue: '#2e5bff', purple: '#9a3bff', gold: '#ffad33', rainbow: 'conic-gradient(#ff3b3b,#ffd23b,#3bff6e,#3bc8ff,#8a3bff,#ff3b3b)' };

export class Panel {
  constructor(director, cameras, opts) {
    this.d = director; this.cams = cameras; this.opts = opts;
    this.el = document.getElementById('panel');
    this.hud = document.getElementById('hud');
    this.build();
    on('changed', () => this.refresh());
    on('tracks', () => this.renderTracks());
    addEventListener('dragover', (e) => { e.preventDefault(); });
    addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) this.addSongs(e.dataTransfer.files); });
    window.addEventListener('keydown', (e) => this.key(e));
    this.refresh();
  }

  btn(label, ic, act, opt = {}) {
    return `<button class="b${opt.wide ? ' wide' : ''}${opt.primary ? ' primary' : ''}" data-act="${act}" ${opt.toggle ? `data-toggle="${opt.toggle}"` : ''} title="${opt.tip || label}">${icon(ic)}<span>${label}</span></button>`;
  }
  slider(label, key, min, max, step, fmt = (v) => Math.round(v * 100) + '%') {
    return `<label class="sl"><span class="sl-l">${label}</span><input type="range" min="${min}" max="${max}" step="${step}" data-key="${key}" value="${state[key]}"><output data-out="${key}">${fmt(state[key])}</output></label>`;
  }
  section(id, title, body, open = true) {
    return `<section class="sec${open ? ' open' : ''}" data-sec="${id}"><header><span>${title}</span><i class="chev"></i></header><div class="sec-b">${body}</div></section>`;
  }

  build() {
    const colors = ['white', 'red', 'blue', 'purple', 'gold', 'rainbow'].map((c) =>
      `<button class="sw" data-act="${c}" data-color="${c}" title="${c[0].toUpperCase() + c.slice(1)}${c === 'rainbow' ? ' mode' : ''}"><i style="background:${SWATCH[c]}"></i><span>${c === 'rainbow' ? 'Rainbow' : c[0].toUpperCase() + c.slice(1)}</span></button>`).join('');
    const views = VIEWS.map((v) => `<button class="cv" data-view="${v.id}" title="${v.label} (${v.key})"><kbd>${v.key}</kbd>${v.label}</button>`).join('');

    this.fmt = { fov: (v) => Math.round(v) + '°', brightness: (v) => Math.round(v * 100) + '%' };
    this.el.innerHTML = `
      <div class="p-head">
        <div class="p-title"><b>SHOW CONTROL</b><small id="p-status">Pre-show</small></div>
        <button class="ib" data-act="mute" title="Mute / unmute">${icon('sound')}</button>
        <button class="ib" data-act="hidepanel" title="Hide panel (H)">${icon('hide')}</button>
      </div>
      <div class="p-scroll">
      ${this.section('concert', 'Concert Controls', `
        <div class="row3">
          ${this.btn('Start Show', 'play', 'start', { primary: true })}
          ${this.btn('Pause', 'pause', 'pause', { toggle: 'paused' })}
          ${this.btn('Reset', 'reset', 'reset')}
        </div>
        <div class="row2">
          ${this.btn('Day / Night', 'sun', 'daynight', { toggle: 'day' })}
          ${this.btn('Auto Director', 'auto', 'autodir', { toggle: 'autoDirector', tip: 'Let the show run its own cues' })}
        </div>
        <div class="sub">Camera</div>
        <div class="views">${views}</div>
        ${this.slider('Camera zoom', 'fov', 22, 80, 1, this.fmt.fov)}
      `)}
      ${this.section('music', 'Music', `
        <div class="sub" id="p-track">Built-in show mix</div>
        <div class="sub" id="p-tstatus"></div>
        <div class="row3">
          ${this.btn('Load Songs', 'sound', 'loadSongs', { tip: 'Pick audio files you own (or drop them on the page / in the music folder)' })}
          ${this.btn('Prev', 'left', 'prevTrack')}
          ${this.btn('Next', 'right', 'nextTrack')}
        </div>
        <div class="views" id="p-tracks"></div>
        <div class="row3">${this.btn('30s Highlights', 'spark', 'highlights', { toggle: 'highlights', tip: 'Play only the best 30 seconds of each song (detected automatically)' })}</div>
        <input type="file" id="p-file" accept="audio/*" multiple hidden>
      `)}
      ${this.section('mixer', 'Mixer', `
        <div class="mixer">${CHANNELS.map(([k, label, min, max, step, f, meter]) => `
          <div class="ch${k === 'master' ? ' ch-master' : ''}">
            <output data-mixout="${k}">${mixFmt(f, this.d.audio.mix[k])}</output>
            <div class="fd">
              <input type="range" class="vf" data-mix="${k}" min="${min}" max="${max}" step="${step}" value="${this.d.audio.mix[k]}" title="${label}">
              ${meter ? `<div class="meter" data-meter="${k}"><i></i><b></b></div>` : ''}
            </div>
            <span>${label}</span>
          </div>`).join('')}
        </div>
        <div class="row4 mix-presets">${Object.keys(MIX_PRESETS).map((p) => `<button class="b" data-preset="${p}"><span>${p}</span></button>`).join('')}</div>
        <div class="sub" id="p-mixnote"></div>
      `)}
      ${this.section('spotify', 'Spotify', `
        <div class="sp-box" id="p-sp"></div>
        <div class="row3">
          ${this.btn('Tap Beat', 'hand', 'tap', { tip: 'Tap along on the beat, starting on a "1" (4+ taps) to lock the show to the song' })}
          ${this.btn('Earlier', 'left', 'nudgeL', { tip: 'Lights a little earlier (30 ms)' })}
          ${this.btn('Later', 'right', 'nudgeR', { tip: 'Lights a little later (30 ms)' })}
        </div>
        <div class="row3">${this.btn('Mark Highlight', 'spark', 'markHL', { tip: 'Make the 30-second clip of this song start here' })}</div>
      `)}
      ${this.section('setlist', 'Setlist', `
        <div class="sub" id="p-sl-hint">Each song has its own light show. Click one to load your own copy of it (or drop files named after the song).</div>
        <div class="setlist" id="p-setlist"></div>
      `)}
      ${this.section('globe', 'Globe Stage', `
        <div class="grid">
          ${this.btn('Earth', 'sun', 'globe0')}
          ${this.btn('Moon', 'off', 'globe1')}
          ${this.btn('Next Look', 'screen', 'globeNext', { tip: 'Grid / Rings / Sun / Panels' })}
          ${this.btn('Spin Platform', 'turn', 'globeSpin', { toggle: 'globeSpin' })}
          ${this.btn('Lasers', 'spot', 'lasers', { toggle: 'lasers' })}
          ${this.btn('Fireworks', 'spark', 'fireworks')}
          ${this.btn('Top Sparks', 'spark', 'topSparks', { tip: 'Gerbs round the performer on top of the globe' })}
        </div>
      `)}
      ${this.section('light', 'Lighting', `
        <div class="swatches">${colors}</div>
        <div class="row3">
          ${this.btn('Blackout', 'off', 'blackout', { toggle: 'blackout' })}
          ${this.btn('Strobe', 'bolt', 'strobe', { toggle: 'strobe' })}
          ${this.btn('Moving Spots', 'spot', 'spots', { toggle: 'movingSpots' })}
        </div>
        ${this.slider('Brightness', 'brightness', 0, 1.5, 0.01, this.fmt.brightness)}
      `)}
      ${this.section('fx', 'Stage Effects', `
        <div class="grid">
          ${this.btn('Smoke Burst', 'cloud', 'smoke')}
          ${this.btn('Continuous Fog', 'fog', 'fog', { toggle: 'fog' })}
          ${this.btn('Spark Fountain', 'spark', 'sparks')}
          ${this.btn('Stage Haze', 'haze', 'haze', { toggle: 'haze' })}
          ${this.btn('LED Flash', 'screen', 'flash', { tip: 'LED Screen Flash' })}
          ${this.btn('Full Stage', 'stage', 'full', { toggle: 'fullStage', tip: 'Full Stage Lighting' })}
          ${this.btn('Flames', 'flame', 'flames')}
          ${this.btn('CO₂ Jets', 'jet', 'co2')}
        </div>
        ${this.slider('Smoke intensity', 'smoke', 0, 1, 0.01)}
        ${this.slider('Effect intensity', 'effects', 0, 1, 0.01)}
      `)}
      ${this.section('crowd', 'Crowd', `
        <div class="grid">
          ${this.btn('Phone Lights', 'phone', 'phones', { toggle: 'phones', tip: 'Phone Flashlights ON/OFF' })}
          ${this.btn('Crowd Cheer', 'cheer', 'cheer')}
          ${this.btn('Crowd Jump', 'jump', 'jump')}
          ${this.btn('Crowd Wave', 'wave', 'wave')}
        </div>
        ${this.slider('Crowd energy', 'energy', 0, 1, 0.01)}
      `)}
      ${this.section('ye', 'Performer Movements', `
        <div class="row3">
          ${this.btn('Walk Left', 'left', 'walkLeft')}
          ${this.btn('Walk Center', 'center', 'walkCenter')}
          ${this.btn('Walk Right', 'right', 'walkRight')}
        </div>
        <div class="grid">
          ${this.btn('Raise Arms', 'arms', 'raiseArms')}
          ${this.btn('Point at Crowd', 'point', 'point')}
          ${this.btn('Dance', 'dance', 'dance')}
          ${this.btn('Turn Around', 'turn', 'turn')}
          ${this.btn('Stand Still', 'still', 'still')}
          ${this.btn('To Stage Edge', 'edge', 'walkEdge', { tip: 'Walk to the lip of the globe' })}
          ${this.btn('Raise One Arm', 'arm', 'raiseOne')}
          ${this.btn('Gesture', 'hand', 'gesture')}
          ${this.btn('Interact', 'mic', 'interact', { tip: 'Hold the mic out to the crowd' })}
          ${this.btn('Hype', 'jump', 'hype')}
          ${this.btn('Dramatic Stand', 'still', 'dramatic')}
          ${this.btn('Crouch', 'crouch', 'crouch')}
        </div>
      `)}
      ${this.section('perf', 'Graphics', `
        <div class="seg" data-seg="quality">
          ${['auto', 'low', 'medium', 'high'].map((q) => `<button data-q="${q}">${q[0].toUpperCase() + q.slice(1)}</button>`).join('')}
        </div>
        <div class="stats" id="p-stats"></div>
      `, false)}
      </div>`;
    this.tab = document.createElement('button');
    this.tab.className = 'p-tab';
    this.tab.innerHTML = `${icon('sliders')}<span>Controls</span>`;
    this.tab.title = 'Show panel (H)';
    document.body.appendChild(this.tab);
    this.tab.addEventListener('click', () => this.toggleHidden(false));

    this.el.addEventListener('click', (e) => {
      const h = e.target.closest('header');
      if (h && h.parentElement.classList.contains('sec')) { h.parentElement.classList.toggle('open'); return; }
      const v = e.target.closest('[data-view]');
      if (v) { this.cams.set(v.dataset.view); this.refresh(); return; }
      const q = e.target.closest('[data-q]');
      if (q) { state.quality = q.dataset.q; this.opts.onQuality?.(state.quality); this.refresh(); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      this.run(b.dataset.act);
      b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
    });
    this.el.querySelector('#p-file').addEventListener('change', (e) => { this.addSongs(e.target.files); e.target.value = ''; });
    this.el.querySelector('#p-tracks').addEventListener('click', (e) => {
      const t = e.target.closest('[data-track]');
      if (t) { this.opts.onFirstGesture?.(); this.d.playTrack(+t.dataset.track); }
    });
    this.el.querySelector('#p-setlist').addEventListener('click', (e) => {
      const b = e.target.closest('[data-song]');
      if (!b) return;
      const a = this.d.audio;
      const i = a.tracks.findIndex((t) => t.song?.id === b.dataset.song);
      this.opts.onFirstGesture?.();
      if (sp.connected) {
        const song = SONGS.find((s) => s.id === b.dataset.song);
        this.d.playSpotify(song, true);
      } else if (i >= 0) { this.d.playTrack(i); if (!state.playing) this.d.startShow(); }
      else { this.slot = b.dataset.song; this.el.querySelector('#p-file').click(); }
    });
    this.renderTracks();
    this.syncMixer();
    this.meters();
    this.el.addEventListener('click', (e) => {
      const p = e.target.closest('[data-preset]');
      if (!p) return;
      const v = MIX_PRESETS[p.dataset.preset];
      for (const [k] of CHANNELS) this.d.audio.setMix(k, v[k]);
      this.syncMixer();
    });
    this.el.addEventListener('input', (e) => {
      const mk = e.target.dataset.mix;
      if (mk) {
        const v = parseFloat(e.target.value);
        this.d.audio.setMix(mk, v);
        const ch = CHANNELS.find((c) => c[0] === mk);
        this.el.querySelector(`[data-mixout="${mk}"]`).textContent = mixFmt(ch[5], v);
        return;
      }
      const k = e.target.dataset.key;
      if (!k) return;
      state[k] = parseFloat(e.target.value);
      if (k === 'volume') this.d.audio.setVolume(state.volume);
      const o = this.el.querySelector(`[data-out="${k}"]`);
      if (o) o.textContent = (this.fmt[k] || ((v) => Math.round(v * 100) + '%'))(state[k]);
    });
  }

  run(act) {
    const d = this.d;
    switch (act) {
      case 'start': this.opts.onFirstGesture?.(); d.startShow(); break;
      case 'pause': d.pauseShow(); break;
      case 'reset': d.resetShow(); this.cams.set('audience'); break;
      case 'daynight': state.night = !state.night; emit('changed'); break;
      case 'autodir': state.autoDirector = !state.autoDirector; emit('changed'); break;
      case 'mute': state.muted = !state.muted; this.opts.onMute?.(state.muted); emit('changed'); break;
      case 'hidepanel': this.toggleHidden(true); break;
      case 'loadSongs': this.slot = null; this.el.querySelector('#p-file').click(); break;
      case 'highlights': {
        state.highlights = !state.highlights;
        const a = this.d.audio;
        if (a.spSong) this.d.playSpotify(a.spSong.song);
        else if (a.current >= 0) this.d.playTrack(a.current);   // re-cue the current song
        break;
      }
      case 'tap': {
        const r = this.d.tap();
        if (!state.playing) this.flash('Start a song first, then tap along');
        else if (r && !r.bpm) this.flash(`Keep tapping… (${r.count})`);
        else if (r?.bpm) this.flash(`Locked: ${r.bpm} BPM`);
        break;
      }
      case 'nudgeL': this.d.audio.nudge(-0.03); break;
      case 'nudgeR': this.d.audio.nudge(0.03); break;
      case 'markHL': if (!this.d.audio.markHighlight()) this.flash('Play a Spotify song first'); break;
      case 'spConnect': {
        const id = (this.el.querySelector('#p-spid')?.value || '').trim();
        if (!/^[0-9a-f]{32}$/i.test(id)) { this.flash("That doesn't look like a Spotify Client ID (32 letters and numbers)"); break; }
        if (!sp.okHost()) { location.href = sp.redirectUri + '?sp=connect&cid=' + id; break; }
        sp.login(id);
        break;
      }
      case 'spDisconnect': this.d.audio.leaveSpotify(); sp.disconnect(); this.flash('Spotify disconnected'); this.renderTracks(); break;
      case 'nextTrack': case 'prevTrack': {
        const a = this.d.audio, n = a.tracks.length;
        if (!n) { this.el.querySelector('#p-file').click(); break; }
        const i = act === 'nextTrack' ? (a.current + 1) % n : (a.current <= 0 ? n - 1 : a.current - 1);
        this.opts.onFirstGesture?.(); this.d.playTrack(i);
        break;
      }
      default: this.opts.onFirstGesture?.(); d.action(act);
    }
  }

  addSongs(files) {
    this.opts.onFirstGesture?.();
    const added = this.d.audio.addFiles(files, this.slot);
    this.slot = null;
    if (added.length) { this.d.playTrack(added[0]).then(() => { if (!state.playing) this.d.startShow(); }); }
  }

  syncMixer() {
    const M = this.d.audio.mix;
    for (const [k, , , , , f] of CHANNELS) {
      const i = this.el.querySelector(`[data-mix="${k}"]`);
      if (i && document.activeElement !== i) i.value = M[k];
      const o = this.el.querySelector(`[data-mixout="${k}"]`);
      if (o) o.textContent = mixFmt(f, M[k]);
    }
    const note = this.el.querySelector('#p-mixnote');
    if (note) note.textContent = this.d.audio.spSong
      ? 'Spotify plays outside this page\'s mixer: Ye and Master set Spotify\'s own volume (max 100%). The crowd can\'t sing along to Spotify (its audio is locked) - load your own song files for that. Echo, Bass and Loud work on your own files too.'
      : 'Sing: the crowd sings along with the vocals of songs you load, loudest on the hooks. Loud pushes the music into a limiter without clipping.';
  }

  // level meters on the mixer, ~30 fps while the panel is open
  meters() {
    const tick = () => {
      requestAnimationFrame(tick);
      const box = this.el.querySelector('.mixer');
      if (!box || !box.offsetParent || !this.d.audio.ctx) return;
      if ((this.mt = (this.mt || 0) + 1) % 2) return;
      const L = this.d.audio.levels();
      for (const [k, v] of Object.entries(L)) {
        const m = this.el.querySelector(`[data-meter="${k}"]`);
        if (!m) continue;
        m.firstElementChild.style.height = (v.level * 100).toFixed(1) + '%';
        m.lastElementChild.style.bottom = (v.peak * 100).toFixed(1) + '%';
        m.classList.toggle('hot', v.peak > 0.94);
      }
    };
    tick();
  }

  flash(msg) {
    this.d.audio.setStatus(msg);
  }

  renderSpotify() {
    const box = this.el.querySelector('#p-sp');
    if (!box) return;
    const uri = sp.redirectUri;
    if (sp.connected) {
      const a = this.d.audio;
      box.innerHTML = '<div class="sub"><span class="sp-dot on"></span>Connected — click a setlist song to play it'
        + (a.spSong ? '<br>Now: <b>' + a.spSong.hit.name + '</b> · ' + Math.round(a.spBpm) + ' BPM' + (a.spSynced ? ' (tapped)' : ' (approx)') : '') + '</div>'
        + '<div class="row3">' + this.btn('Disconnect', 'off', 'spDisconnect') + '</div>';
      return;
    }
    if (box.dataset.mode === 'form') return;          // don't wipe what the user is typing
    box.dataset.mode = 'form';
    box.innerHTML = '<div class="sub">Plays the real songs through <b>your Spotify Premium</b> account (Chrome or Edge, or your Spotify app as the speaker).<br>'
      + '1. At developer.spotify.com/dashboard create an app (Web API + Web Playback SDK).<br>'
      + '2. Add this Redirect URI: <code>' + uri + '</code><br>'
      + '3. Paste its Client ID:</div>'
      + '<input id="p-spid" class="sp-input" placeholder="Client ID" spellcheck="false" value="' + (sp.clientId || '') + '">'
      + '<div class="row3">' + this.btn('Connect Spotify', 'sound', 'spConnect') + '</div>';
  }

  renderTracks() {
    this.renderSpotify();
    this.syncMixer?.();
    const a = this.d.audio;
    const box = this.el.querySelector('#p-tracks');
    if (!box) return;
    const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    box.innerHTML = [{ name: 'Built-in show mix', i: -1 }, ...a.tracks.map((t, i) => ({ name: t.name, i }))]
      .map((t) => '<button class="cv' + (t.i === a.current ? ' on' : '') + '" data-track="' + t.i + '" title="' + esc(t.name) + '">' + esc(t.name) + '</button>').join('');
    this.el.querySelector('#p-track').textContent = state.track + (state.song && state.song.toLowerCase() !== state.track.toLowerCase() ? ` — ${state.song} show` : '');
    const sl = this.el.querySelector('#p-setlist');
    if (sl) {
      const cur = a.spSong ? a.spSong.song.id : a.tracks[a.current]?.song?.id;
      const hint = this.el.querySelector('#p-sl-hint');
      if (hint) hint.textContent = sp.connected ? 'Click a song to play it through Spotify with its own light show.' : 'Each song has its own light show. Connect Spotify above, or click a song to load your own copy of it.';
      sl.innerHTML = SONGS.map((s, k) => {
        const has = sp.connected || a.tracks.some((t) => t.song?.id === s.id);
        return '<button class="song' + (cur === s.id ? ' on' : '') + (has ? ' has' : '') + '" data-song="' + s.id + '" title="' + (has ? 'Play' : 'Load your copy of') + ' ' + s.title + '">'
          + '<i>' + (k + 1) + '</i><b>' + s.title + '</b><em>' + (has ? s.tag + (sp.connected ? ' · Spotify' : '') : 'load file…') + '</em></button>';
      }).join('');
    }
    this.el.querySelector('#p-tstatus').textContent = a.status || (a.tracks.length ? '' : 'Load your own songs (MP3/M4A/WAV…) or drop them here');
  }

  toggleHidden(h) {
    document.body.classList.toggle('panel-hidden', h);
  }

  key(e) {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
    const k = e.key.toLowerCase();
    if (k === 'h') this.toggleHidden(!document.body.classList.contains('panel-hidden'));
    const v = VIEWS.find((x) => x.key === k);
    if (v) { this.cams.set(v.id); this.refresh(); }
    if (k === ' ' && e.target === document.body) { e.preventDefault(); state.playing ? this.d.pauseShow() : this.d.startShow(); }
  }

  refresh() {
    const s = state;
    const tog = { paused: s.paused, day: !s.night, autoDirector: s.autoDirector, blackout: s.blackout, strobe: s.strobe,
      movingSpots: s.movingSpots, lasers: s.lasers, globeSpin: s.globeSpin, highlights: s.highlights, fog: s.fog, haze: s.haze, fullStage: s.fullStage, phones: s.phones };
    this.el.querySelectorAll('[data-toggle]').forEach((b) => b.classList.toggle('on', !!tog[b.dataset.toggle]));
    this.el.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === s.color && !s.blackout));
    this.el.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === this.cams.view));
    this.el.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('on', b.dataset.q === s.quality));
    this.el.querySelector('[data-act="start"]').classList.toggle('on', s.playing && !s.paused);
    this.el.querySelector('[data-act="mute"]').classList.toggle('muted', s.muted);
    this.renderTracks();
    for (const k of ['fov', 'brightness', 'smoke', 'effects', 'energy', 'volume']) {
      const i = this.el.querySelector(`[data-key="${k}"]`);
      if (i && document.activeElement !== i) i.value = s[k];
    }
  }

  // called ~4×/s from main
  status(info) {
    const s = state;
    const mm = Math.floor(s.showTime / 60), ss = Math.floor(s.showTime % 60);
    const t = `${mm}:${String(ss).padStart(2, '0')}`;
    const live = s.playing ? (s.paused ? 'PAUSED' : 'LIVE') : 'PRE-SHOW';
    document.getElementById('p-status').textContent = s.playing ? `${live} · ${s.section} · ${t}` : 'Pre-show · doors open';
    this.hud.innerHTML = `<span class="dot ${s.playing && !s.paused ? 'live' : ''}"></span>${live}${s.playing ? ` <b>${s.section}</b> ${t}` : ''} <em>${Math.round(BPM)} BPM</em><span class="fps">${info.fps} fps</span>`;
    const st = document.getElementById('p-stats');
    if (st && st.offsetParent) {
      st.innerHTML = `<div><span>Resolution scale</span><b>${info.scale.toFixed(2)}×</b></div>
        <div><span>Crowd (LOD0 / 1 / 2 / far)</span><b>${info.lod.join(' / ')}</b></div>
        <div><span>Draw calls · triangles</span><b>${info.calls} · ${(info.tris / 1e6).toFixed(2)}M</b></div>
        <div><span>Spectators</span><b>${info.crowd.toLocaleString()}</b></div>`;
    }
  }
}
