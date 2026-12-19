// ---------------------------------------------------------------------------------------------
// Spotify: the setlist songs play through the user's own Spotify Premium account (their own
// developer Client ID, PKCE login, no secret). Playback happens either inside this page (Spotify's
// Web Playback SDK, needs Chrome/Edge) or, when that player won't start, on the user's own Spotify
// app (desktop / phone) with the show acting as the remote.
//
// Spotify never gives a web page the audio itself, so the show can't detect beats from it. It
// follows the playback position and the song's tempo instead; Tap Beat in the panel locks the
// grid to what you hear.
// ---------------------------------------------------------------------------------------------

const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state';
const PLAYER_NAME = 'Stadium Night (web player)';
const KEY = 'yestadium.sp.';
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(KEY + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem(KEY + k, JSON.stringify(v)),
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export const sp = {
  get clientId() { return store.get('client', ''); },
  get tok() { return store.get('tok', null); },
  get connected() { return !!(this.clientId && this.tok?.refresh); },
  // On a real website: this page's own https address. Locally Spotify only accepts http on
  // 127.0.0.1 (never "localhost").
  get redirectUri() {
    if (location.protocol === 'https:') return location.origin + location.pathname.replace(/index\.html$/, '');
    return `http://127.0.0.1:${location.port || 80}/`;
  },
  okHost: () => location.hostname === '127.0.0.1' || location.protocol === 'https:',

  async login(clientId) {
    if (!this.okHost()) { location.href = this.redirectUri + '?sp=connect'; return; }
    const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'[b % 66]).join('');
    const verifier = rand(64), state = rand(16);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const challenge = btoa(String.fromCharCode(...hash)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    store.set('client', clientId);
    sessionStorage.setItem(KEY + 'auth', JSON.stringify({ verifier, state }));
    location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
      response_type: 'code', client_id: clientId, scope: SCOPES, redirect_uri: this.redirectUri,
      code_challenge_method: 'S256', code_challenge: challenge, state,
    });
  },
  // on page load: finish the login when Spotify sends the user back with ?code=. Returns a message.
  async finishLogin() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return '';
    const saved = JSON.parse(sessionStorage.getItem(KEY + 'auth') || 'null');
    sessionStorage.removeItem(KEY + 'auth');
    history.replaceState(null, '', location.pathname);
    if (q.has('error')) return q.get('error') === 'access_denied' ? 'Spotify connection cancelled' : 'Spotify login failed: ' + q.get('error');
    if (!saved || saved.state !== q.get('state')) return 'Spotify login expired, please try again';
    try {
      await this.tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: this.redirectUri, code_verifier: saved.verifier });
      return 'Spotify connected. Pick a song in the setlist.';
    } catch (e) { return 'Spotify login failed: ' + e.message; }
  },
  async tokenRequest(body) {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...body, client_id: this.clientId }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error_description || d.error || 'HTTP ' + r.status);
    const tok = { access: d.access_token, refresh: d.refresh_token || this.tok?.refresh, exp: Date.now() + (d.expires_in - 60) * 1000 };
    store.set('tok', tok);
    return tok;
  },
  async token() {
    const t = this.tok;
    if (!t?.refresh) throw new Error('Spotify is not connected');
    if (t.access && Date.now() < t.exp) return t.access;
    try { return (await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh })).access; }
    catch (e) { if (/invalid_grant|revoked/i.test(e.message)) store.set('tok', null); throw Object.assign(new Error('Spotify sign-in expired. Reconnect Spotify.'), { reason: 'auth' }); }
  },
  async api(path, opts = {}, retry = true) {
    const r = await fetch('https://api.spotify.com/v1' + path, { ...opts, headers: { Authorization: 'Bearer ' + await this.token(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (r.status === 401 && retry) { const t = this.tok; if (t) store.set('tok', { ...t, exp: 0 }); return this.api(path, opts, false); }
    if (r.status === 204 || r.status === 202) return null;
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error?.message || 'Spotify error ' + r.status), { status: r.status, reason: d.error?.reason || '' });
    return d;
  },
  disconnect() { store.set('tok', null); },

  // the song on Spotify, by title + artist (cached)
  async find(song) {
    const cache = store.get('find', {});
    if (cache[song.id]) return cache[song.id];
    const items = (await this.api('/search?' + new URLSearchParams({ q: `track:${song.title} artist:Kanye West`, type: 'track', limit: 10, market: 'from_token' }))).tracks?.items || [];
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const want = norm(song.title);
    const byYe = items.filter((i) => i.artists?.some((a) => /^(kanye west|ye)$/i.test(a.name)));
    const pick = byYe.find((i) => norm(i.name) === want) || byYe.find((i) => norm(i.name).startsWith(want)) || byYe[0] || null;
    if (!pick) return null;
    const hit = { uri: pick.uri, name: pick.name, duration: pick.duration_ms / 1000, album: pick.album?.name || '' };
    cache[song.id] = hit; store.set('find', cache);
    return hit;
  },

  // per-song tap-synced tempo / highlight start, remembered between visits
  getSync(id) { return store.get('sync', {})[id] || null; },
  setSync(id, v) { const all = store.get('sync', {}); all[id] = { ...(all[id] || {}), ...v }; store.set('sync', all); },
};

// ---------------------------------------------------------------------------------------------
// Player: one Spotify track at a time. Exposes an interpolated position for the show clock.
// ---------------------------------------------------------------------------------------------
export class SpotifyPlayer {
  constructor() {
    this.player = null; this.deviceId = null; this.sdkReady = null; this.sdkBroken = '';
    this.via = null; this.appDevice = null;
    this.uri = null; this.playing = false; this.pos = 0; this.posAt = performance.now(); this.dur = 0;
    this.poll = null; this.volume = 0.9;
    this.onStatus = null;
  }

  get position() {
    return this.playing ? this.pos + (performance.now() - this.posAt) / 1000 : this.pos;
  }

  status(s) { this.onStatus?.(s); }

  loadSdk() {
    if (this.sdkBroken) return Promise.reject(new Error(this.sdkBroken));
    if (this.deviceId) return Promise.resolve();
    if (this.sdkReady) return this.sdkReady;
    this.sdkReady = new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => fail('timeout'), 10000);
      const fail = (why, permanent = true) => {
        if (done) return;
        done = true; clearTimeout(timer); this.sdkReady = null;
        if (permanent) this.sdkBroken = why;
        reject(new Error(why));
      };
      const setup = () => {
        if (this.player) return;
        const p = this.player = new window.Spotify.Player({ name: PLAYER_NAME, getOAuthToken: (cb) => sp.token().then(cb).catch((e) => console.warn(e.message)), volume: this.volume });
        p.addListener('ready', ({ device_id }) => { this.deviceId = device_id; this.sdkBroken = ''; if (!done) { done = true; clearTimeout(timer); resolve(); } });
        p.addListener('not_ready', () => { this.deviceId = null; });
        p.addListener('initialization_error', ({ message }) => fail('browser: ' + message));
        p.addListener('authentication_error', ({ message }) => fail('auth: ' + message));
        p.addListener('account_error', ({ message }) => fail('premium: ' + message));
        p.addListener('player_state_changed', (s) => { if (this.via === 'web') this.onState(s && { paused: s.paused, position: s.position, duration: s.duration, uri: s.track_window?.current_track?.uri, linked: s.track_window?.current_track?.linked_from?.uri }); });
        p.connect().then((ok) => { if (!ok) fail('connect returned false'); });
      };
      if (window.Spotify?.Player) { setup(); return; }
      window.onSpotifyWebPlaybackSDKReady = setup;
      const sc = document.createElement('script');
      sc.src = 'https://sdk.scdn.co/spotify-player.js';
      sc.onerror = () => fail('script failed to load', false);
      document.head.append(sc);
    });
    return this.sdkReady;
  }

  async findAppDevice() {
    const list = ((await sp.api('/me/player/devices')) || {}).devices || [];
    const ok = list.filter((d) => d.id && !d.is_restricted && d.name !== PLAYER_NAME);
    return ok.find((d) => d.is_active) || ok.find((d) => d.type === 'Computer') || ok[0] || null;
  }

  async startOn(device, uri, posMs) {
    for (let i = 0; ; i++) {
      try { return await sp.api(`/me/player/play?device_id=${device}`, { method: 'PUT', body: JSON.stringify({ uris: [uri], position_ms: Math.max(0, Math.round(posMs)) }) }); }
      catch (e) { if (e.status !== 404 || i === 2) throw e; await wait(900); }
    }
  }

  onState(s) {
    if (!s) return;
    if (s.uri && s.uri !== this.uri && s.linked !== this.uri) return;     // something else is playing
    // Spotify reports positions late by roughly half a poll; keep our clock smooth unless it drifts
    const reported = s.position / 1000;
    const drift = reported - this.position;
    if (s.paused !== !this.playing || Math.abs(drift) > 0.25) { this.pos = reported; this.posAt = performance.now(); }
    else { this.pos = this.position + drift * 0.15; this.posAt = performance.now(); }
    this.playing = !s.paused;
    if (s.duration) this.dur = s.duration / 1000;
  }

  // play `uri` from `fromSec`. Must be called from a click (the SDK needs a user gesture).
  async play(uri, fromSec = 0) {
    this.player?.activateElement?.();
    this.stopPoll();
    this.uri = uri; this.pos = fromSec; this.posAt = performance.now(); this.playing = false;
    let err = null;
    try {
      this.status('Starting Spotify player…');
      await this.loadSdk();
      this.via = 'web';
      await this.startOn(this.deviceId, uri, fromSec * 1000);
    } catch (e) {
      err = e;
      if (/^premium/.test(e.message)) throw Object.assign(new Error('this account needs Spotify Premium'), { status: 403 });
      this.via = null;
    }
    if (!this.via) {
      this.status('Using your Spotify app…');
      this.appDevice = await this.findAppDevice();
      if (!this.appDevice) throw new Error('Open the Spotify app on this computer (or your phone), then press play again' + (err ? '' : ''));
      this.via = 'app';
      await this.startOn(this.appDevice.id, uri, fromSec * 1000);
    }
    this.pos = fromSec; this.posAt = performance.now(); this.playing = true;
    this.setVolume(this.volume);
    this.poll = setInterval(() => this.refresh(), this.via === 'web' ? 400 : 1000);
    this.status(this.via === 'web' ? 'Playing in this page' : `Playing on ${this.appDevice.name}`);
  }

  async refresh() {
    try {
      if (this.via === 'web') {
        const s = await this.player.getCurrentState();
        if (s) this.onState({ paused: s.paused, position: s.position, duration: s.duration, uri: s.track_window?.current_track?.uri, linked: s.track_window?.current_track?.linked_from?.uri });
      } else {
        const t0 = performance.now();
        const s = await sp.api('/me/player?additional_types=track');
        if (!s) return;
        const lag = (performance.now() - t0) / 2000;     // half the round trip, in seconds
        this.onState({ paused: !s.is_playing, position: (s.progress_ms || 0) + (s.is_playing ? lag * 1000 : 0), duration: s.item?.duration_ms, uri: s.item?.uri, linked: s.item?.linked_from?.uri });
      }
    } catch (e) { console.warn('Spotify state:', e.message); }
  }

  stopPoll() { clearInterval(this.poll); this.poll = null; }
  q() { return this.via === 'app' && this.appDevice ? `?device_id=${this.appDevice.id}` : ''; }
  quiet(path, opts) { return sp.api(path, opts).catch((e) => console.warn('Spotify', path, e.message)); }

  async pause() {
    this.pos = this.position; this.playing = false; this.posAt = performance.now();
    if (this.via === 'web') await this.player?.pause(); else if (this.via) await this.quiet('/me/player/pause' + this.q(), { method: 'PUT' });
  }
  async resume() {
    if (!this.uri) return;
    this.posAt = performance.now(); this.playing = true;
    if (this.via === 'web') await this.player?.resume(); else if (this.via) await this.quiet('/me/player/play' + this.q(), { method: 'PUT' });
  }
  async seek(sec) {
    this.pos = sec; this.posAt = performance.now();
    if (this.via === 'web') await this.player?.seek(Math.round(sec * 1000));
    else if (this.via) await this.quiet(`/me/player/seek?position_ms=${Math.round(sec * 1000)}${this.via === 'app' ? '&device_id=' + this.appDevice.id : ''}`, { method: 'PUT' });
  }
  setVolume(v) {
    this.volume = v;
    if (this.via === 'web') this.player?.setVolume(v);
    else if (this.via === 'app' && this.appDevice?.supports_volume) {
      clearTimeout(this.volT);
      this.volT = setTimeout(() => this.quiet(`/me/player/volume?volume_percent=${Math.round(v * 100)}&device_id=${this.appDevice.id}`, { method: 'PUT' }), 300);
    }
  }
  async stop() { this.stopPoll(); if (this.uri && this.playing) await this.pause(); this.uri = null; }
}
