// ---------------------------------------------------------------------------------------------
// Setlist show profiles. No audio ships with the project: you load your own copy of a song and,
// when its file name matches (or you load it into a setlist slot), the show runs that song's
// look. Every cue still lands on the beats detected in your file.
//
// look[section]: color (state.color), pattern (moving-head pattern), globe (0 Earth, 1 Moon,
//   2 Grid, 3 Rings, 4 Sun, 5 Panels), lasers, fog, full (full-stage wash), phones, move (loop)
// cycle: what changes every `every` bars inside Hook/Drop
// kick:  what a detected kick does — none | pulse (globe+wash breathe) | flash (globe flash) |
//        strobe (white blinder hit) | bass (huge low pulse through the globe and the bowl)
// pyro:  0..1, how often the default flame / CO2 / spark cues are allowed to fire
// bpm:   approximate tempo, used for Spotify playback (no audio to analyse there); Tap Beat
//        in the panel replaces it with the exact one and remembers it
// blackoutHits: go dark for the last beat before a Hook/Drop, then hit everything (POWER)
// ---------------------------------------------------------------------------------------------

export const SONGS = [
  {
    id: 'runaway', bpm: 85, title: 'Runaway', tag: 'Emotional finale',
    match: /runaway/i,
    kick: 'none', pyro: 0.15, fireworks: 'outro',
    look: {
      Intro: { color: 'white', pattern: 'performer', globe: 1, lasers: false, fog: true, full: false, phones: true, move: 'dramatic' },
      Verse: { color: 'white', pattern: 'sky', globe: 1, lasers: false, fog: true, phones: true, move: 'idle' },
      Hook: { color: 'white', pattern: 'fan', globe: 0, lasers: false, fog: true, phones: true, move: 'dramatic' },
      Bridge: { color: 'blue', pattern: 'performer', globe: 1, lasers: false, fog: true, phones: true, move: 'dramatic' },
      Drop: { color: 'white', pattern: 'sky', globe: 0, lasers: false, fog: true, full: false, phones: true, move: 'dramatic' },
      Outro: { color: 'white', pattern: 'wash', globe: 0, lasers: false, fog: true, full: true, phones: true, move: 'idle' },
    },
  },
  {
    id: 'blackskinhead', bpm: 130, title: 'Black Skinhead', tag: 'Industrial percussion',
    match: /black\s*skin\s*head/i,
    kick: 'strobe', pyro: 0.9, fireworks: 'none',
    cycle: { every: 1, colors: ['red', 'white'], globes: [5, 3], patterns: ['ballyhoo', 'crowd'] },
    look: {
      Intro: { color: 'red', pattern: 'sky', globe: 5, lasers: false, fog: true, phones: false, move: 'dramatic' },
      Verse: { color: 'red', pattern: 'ballyhoo', globe: 3, lasers: false, fog: false, phones: false, move: 'hype' },
      Hook: { color: 'white', pattern: 'crowd', globe: 5, lasers: false, phones: false, move: 'hype' },
      Bridge: { color: 'red', pattern: 'performer', globe: 3, lasers: false, fog: true, move: 'dramatic' },
      Drop: { color: 'red', pattern: 'ballyhoo', globe: 5, lasers: false, phones: false, move: 'hype' },
      Outro: { color: 'red', pattern: 'sky', globe: 3, lasers: false, move: 'idle' },
    },
  },
  {
    id: 'power', bpm: 77, title: 'POWER', tag: 'Blackout-to-light',
    match: /\bpower\b/i,
    kick: 'pulse', pyro: 1, fireworks: 'drops', blackoutHits: true,
    cycle: { every: 4, globes: [4, 0, 2, 4], patterns: ['fan', 'wash', 'ballyhoo', 'sky'] },
    look: {
      Intro: { color: 'gold', pattern: 'sky', globe: 0, lasers: false, fog: true, move: 'dramatic' },
      Verse: { color: 'white', pattern: 'sweep', globe: 0, lasers: false, move: 'idle' },
      Hook: { color: 'gold', pattern: 'fan', globe: 4, lasers: true, full: true, move: 'raise' },
      Bridge: { color: 'white', pattern: 'performer', globe: 1, lasers: false, fog: true, move: 'dramatic' },
      Drop: { color: 'gold', pattern: 'wash', globe: 4, lasers: true, full: true, move: 'hype' },
      Outro: { color: 'gold', pattern: 'sky', globe: 0, lasers: false, move: 'idle' },
    },
  },
  {
    id: 'allofthelights', bpm: 142, title: 'All of the Lights', tag: 'Every colour, every light',
    match: /all\s*of\s*the\s*lights/i,
    kick: 'flash', pyro: 0.7, fireworks: 'drops',
    cycle: { every: 1, colors: ['rainbow', 'red', 'gold', 'blue', 'purple', 'white'], globes: [2, 3, 5, 4], patterns: ['ballyhoo', 'fan', 'sweep', 'crowd'] },
    look: {
      Intro: { color: 'rainbow', pattern: 'sky', globe: 2, lasers: true, phones: true, move: 'dramatic' },
      Verse: { color: 'purple', pattern: 'sweep', globe: 3, lasers: true, move: 'dance' },
      Hook: { color: 'rainbow', pattern: 'ballyhoo', globe: 5, lasers: true, full: true, move: 'dance' },
      Bridge: { color: 'blue', pattern: 'fan', globe: 2, lasers: true, move: 'dramatic' },
      Drop: { color: 'rainbow', pattern: 'ballyhoo', globe: 4, lasers: true, full: true, phones: true, move: 'hype' },
      Outro: { color: 'rainbow', pattern: 'crowd', globe: 0, lasers: true, full: true, phones: true, move: 'idle' },
    },
  },
  {
    id: 'bloodontheleaves', bpm: 74, title: 'Blood on the Leaves', tag: 'Dark, huge low end',
    match: /blood\s*on\s*the\s*leaves/i,
    kick: 'bass', pyro: 0.55, fireworks: 'none',
    look: {
      Intro: { color: 'purple', pattern: 'performer', globe: 1, lasers: false, fog: true, phones: false, move: 'dramatic' },
      Verse: { color: 'purple', pattern: 'sky', globe: 1, lasers: false, fog: true, move: 'dramatic' },
      Hook: { color: 'red', pattern: 'fan', globe: 4, lasers: false, fog: true, move: 'hype' },
      Bridge: { color: 'purple', pattern: 'performer', globe: 1, lasers: false, fog: true, move: 'dramatic' },
      Drop: { color: 'red', pattern: 'sky', globe: 4, lasers: false, fog: true, move: 'hype' },
      Outro: { color: 'purple', pattern: 'performer', globe: 1, lasers: false, fog: true, move: 'idle' },
    },
  },
  {
    id: 'stronger', bpm: 104, title: 'Stronger', tag: 'Blue & white, fast',
    match: /stronger/i,
    kick: 'flash', pyro: 0.6, fireworks: 'drops',
    cycle: { every: 1, colors: ['blue', 'white'], globes: [2, 5], patterns: ['fan', 'sweep'] },
    look: {
      Intro: { color: 'blue', pattern: 'sky', globe: 2, lasers: true, move: 'dramatic' },
      Verse: { color: 'blue', pattern: 'sweep', globe: 2, lasers: true, move: 'dance' },
      Hook: { color: 'white', pattern: 'fan', globe: 5, lasers: true, move: 'hype' },
      Bridge: { color: 'blue', pattern: 'performer', globe: 3, lasers: true, move: 'dramatic' },
      Drop: { color: 'blue', pattern: 'fan', globe: 5, lasers: true, full: true, move: 'hype' },
      Outro: { color: 'white', pattern: 'sky', globe: 2, lasers: true, move: 'idle' },
    },
  },
  {
    id: 'onsight', bpm: 76, title: 'On Sight', tag: 'Industrial chaos',
    match: /on\s*sight/i,
    kick: 'strobe', pyro: 0.8, fireworks: 'none', chaos: true,
    cycle: { every: 1, colors: ['white', 'red', 'white', 'white'], globes: [5, 3, 5, 2], patterns: ['ballyhoo', 'crowd', 'sweep', 'fan'] },
    look: {
      Intro: { color: 'white', pattern: 'static', globe: 5, lasers: false, fog: true, move: 'dramatic' },
      Verse: { color: 'white', pattern: 'ballyhoo', globe: 5, lasers: false, move: 'hype' },
      Hook: { color: 'red', pattern: 'crowd', globe: 3, lasers: false, move: 'hype' },
      Bridge: { color: 'white', pattern: 'performer', globe: 2, lasers: false, move: 'dramatic' },
      Drop: { color: 'white', pattern: 'ballyhoo', globe: 5, lasers: false, move: 'hype' },
      Outro: { color: 'white', pattern: 'static', globe: 5, lasers: false, move: 'idle' },
    },
  },
  {
    id: 'goodlife', bpm: 84, title: 'Good Life', tag: 'Bright and colourful',
    match: /good\s*life/i,
    kick: 'pulse', pyro: 0.6, fireworks: 'drops', wave: true,
    cycle: { every: 2, colors: ['gold', 'rainbow', 'purple', 'gold'], globes: [0, 4, 3, 0], patterns: ['crowd', 'sweep', 'fan', 'crowd'] },
    look: {
      Intro: { color: 'gold', pattern: 'crowd', globe: 0, lasers: false, phones: true, move: 'dance' },
      Verse: { color: 'gold', pattern: 'sweep', globe: 0, lasers: false, phones: true, move: 'dance' },
      Hook: { color: 'rainbow', pattern: 'crowd', globe: 4, lasers: true, full: true, phones: true, move: 'dance' },
      Bridge: { color: 'purple', pattern: 'fan', globe: 3, lasers: false, phones: true, move: 'idle' },
      Drop: { color: 'rainbow', pattern: 'crowd', globe: 4, lasers: true, full: true, phones: true, move: 'hype' },
      Outro: { color: 'gold', pattern: 'crowd', globe: 0, lasers: false, phones: true, move: 'idle' },
    },
  },
];

export const songById = (id) => SONGS.find((s) => s.id === id) || null;
export const matchSong = (name) => SONGS.find((s) => s.match.test(name)) || null;
