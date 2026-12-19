// Crowd sing-along. Runs in the audio thread.
//
// Input: the song you loaded (stereo). Output: a stadium of people singing along with it.
//   1. Vocal pick-out (STFT, 2048/512): keep what sits in the centre of the stereo mix
//      (lead vocals are mixed centre, pads/guitars/reverbs are wide), then a harmonic /
//      percussive split (median filters) drops the drum hits, and a band-pass keeps the
//      voice range. What's left is mostly the sung line, words included.
//   2. Crowd: that line is re-sung by 24 "people", each a little late (40–300 ms, people
//      and distance), a little off pitch (slow ±10–35 cent drift), duller with distance,
//      fading in and out (nobody sings every word), spread across the stands.
// Nothing is stored or sent anywhere: it only processes what's playing.

const N = 2048, H = 512, BINS = N / 2 + 1, T = 9, FR = 8;
const VOICES = 24;

function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  // in-place complex FFT; inverse uses +i twiddles (caller scales)
  return (re, im, inv) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cos[k], wi = inv ? sin[k] : -sin[k];
          const a = i + j, b = a + half;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  };
}

// median of a small scratch array (insertion sort, n ≤ 17)
function median(a, n) {
  for (let i = 1; i < n; i++) {
    const v = a[i]; let j = i - 1;
    while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; }
    a[j + 1] = v;
  }
  return a[n >> 1];
}

class CrowdChoir extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fft = makeFFT(N);
    this.win = new Float32Array(N);
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    this.inL = new Float32Array(N); this.inR = new Float32Array(N); this.inPos = 0; this.hopCount = 0;
    this.lr = new Float32Array(N); this.li = new Float32Array(N);
    this.rr = new Float32Array(N); this.ri = new Float32Array(N);
    this.acc = new Float32Array(N);
    this.fifo = new Float32Array(H); this.fifoPos = 0;
    this.hist = new Float32Array(T * BINS); this.histPos = 0;
    this.mag = new Float32Array(BINS);
    this.scratch = new Float32Array(2 * FR + 1);
    // voice-range weighting per bin
    this.band = new Float32Array(BINS);
    for (let k = 0; k < BINS; k++) {
      const f = (k * sampleRate) / N;
      const lo = Math.min(1, Math.max(0, (f - 170) / 110));   // fade in 170–280 Hz
      const hi = Math.min(1, Math.max(0, (5200 - f) / 1800)); // fade out 3.4–5.2 kHz
      this.band[k] = lo * hi;
    }
    let last = 0; for (let k = 0; k < BINS; k++) if (this.band[k] > 0) last = k;
    this.top = Math.min(BINS, last + 1 + FR);   // bins above this are outside the voice range
    // the crowd
    this.dl = new Float32Array(32768); this.dlPos = 0;
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    this.voices = [];
    for (let v = 0; v < VOICES; v++) {
      const near = v < 6;                            // a few people right around you
      const base = near ? 0.035 + rnd() * 0.06 : 0.09 + Math.pow(rnd(), 0.8) * 0.21;
      const rate = 0.12 + rnd() * 0.35;              // pitch drift speed (Hz)
      const cents = 10 + rnd() * 25;                 // pitch drift amount
      const depth = (cents / 1731) / (2 * Math.PI * rate); // delay swing (s) giving that drift
      const pan = (v % 2 ? 1 : -1) * (near ? 0.3 + rnd() * 0.6 : 0.2 + rnd() * 0.8);  // alternate sides
      const ang = (pan + 1) * Math.PI / 4;
      this.voices.push({
        base, rate, depth, ph: rnd() * Math.PI * 2,
        aRate: 0.04 + rnd() * 0.12, aPh: rnd() * Math.PI * 2,  // drops in and out
        gl: Math.cos(ang), gr: Math.sin(ang),
        gain: near ? 0.9 + rnd() * 0.3 : 0.55 + rnd() * 0.4,
        lp: near ? 0.55 + rnd() * 0.25 : 0.18 + rnd() * 0.25,   // duller further away
        z: 0, d0: base,
      });
    }
    this.norm = 1.6 / Math.sqrt(VOICES);
  }

  frame() {
    const { lr, li, rr, ri, win, inL, inR, fft, hist, mag, band, scratch } = this;
    for (let i = 0, p = this.inPos; i < N; i++, p = (p + 1) % N) {
      lr[i] = inL[p] * win[i]; li[i] = inR[p] * win[i];   // left + i·right: one FFT for both
      rr[i] = 0; ri[i] = 0;
    }
    fft(lr, li, false);
    // 1. centre extraction
    const hp = this.histPos * BINS, top = this.top;
    for (let k = 0; k < top; k++) {
      const a = lr[k], b = li[k], kn = (N - k) % N, c = lr[kn], d = li[kn];
      const Lr = 0.5 * (a + c), Li = 0.5 * (b - d), Rr = 0.5 * (b + d), Ri = 0.5 * (c - a);
      const pw = Lr * Lr + Li * Li + Rr * Rr + Ri * Ri + 1e-12;
      let sim = (2 * (Lr * Rr + Li * Ri)) / pw;  // 1 = same in both speakers
      sim = sim > 0 ? sim * sim * sim * sim : 0;
      const cr = 0.5 * (Lr + Rr) * sim, ci = 0.5 * (Li + Ri) * sim;
      rr[k] = cr; ri[k] = ci;                     // the centre channel
      mag[k] = Math.sqrt(cr * cr + ci * ci);
      hist[hp + k] = mag[k];
    }
    this.histPos = (this.histPos + 1) % T;
    // 2. harmonic / percussive split: sustained notes are steady in time, drum hits are spread across frequency
    for (let k = 0; k < top; k++) {
      for (let t = 0; t < T; t++) scratch[t] = hist[t * BINS + k];
      const harm = median(scratch, T);
      let n = 0;
      for (let j = k - FR; j <= k + FR; j++) if (j >= 0 && j < top) scratch[n++] = mag[j];
      const perc = median(scratch, n);
      const h2 = harm * harm, p2 = perc * perc;
      const m = (h2 / (h2 + p2 + 1e-12)) * band[k];
      rr[k] *= m; ri[k] *= m;
    }
    for (let k = 1; k < N / 2; k++) { rr[N - k] = rr[k]; ri[N - k] = -ri[k]; }
    fft(rr, ri, true);
    // overlap-add (Hann² at 75% overlap sums to 1.5)
    const acc = this.acc, s = 1 / (N * 1.5);
    for (let i = 0; i < N; i++) acc[i] += rr[i] * win[i] * s;
    this.fifo.set(acc.subarray(0, H));
    acc.copyWithin(0, H); acc.fill(0, N - H);
    this.fifoPos = 0;
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const L = inp[0], R = inp[1] || inp[0];
    const oL = out[0], oR = out[1] || out[0];
    const n = oL.length;
    const dl = this.dl, dlMask = dl.length - 1, len = dl.length;
    // vocal estimate → delay line
    const start = this.dlPos;
    for (let i = 0; i < n; i++) {
      this.inL[this.inPos] = L ? L[i] : 0;
      this.inR[this.inPos] = R ? R[i] : 0;
      this.inPos = (this.inPos + 1) % N;
      if (++this.hopCount >= H) { this.hopCount = 0; this.frame(); }
      dl[this.dlPos] = this.fifo[this.fifoPos++] || 0;
      this.dlPos = (this.dlPos + 1) & dlMask;
    }
    oL.fill(0); if (oR !== oL) oR.fill(0);
    // the crowd re-sings it (delay swing interpolated across the block)
    const dt = n / sampleRate;
    for (const v of this.voices) {
      v.ph += 2 * Math.PI * v.rate * dt; v.aPh += 2 * Math.PI * v.aRate * dt;
      const d1 = v.base + v.depth * Math.sin(v.ph);
      const amp = v.gain * (0.55 + 0.45 * Math.sin(v.aPh)) * this.norm;
      const d0 = v.d0; v.d0 = d1;
      let z = v.z; const a = v.lp;
      for (let i = 0; i < n; i++) {
        const d = (d0 + ((d1 - d0) * i) / n) * sampleRate;
        let rp = start + i - d; if (rp < 0) rp += len; else if (rp >= len) rp -= len;
        const i0 = rp | 0, fr = rp - i0;
        const x = dl[i0] + (dl[(i0 + 1) & dlMask] - dl[i0]) * fr;
        z += a * (x - z);
        oL[i] += z * amp * v.gl;
        if (oR !== oL) oR[i] += z * amp * v.gr;
      }
      v.z = z;
    }
    return true;
  }
}

registerProcessor('crowd-choir', CrowdChoir);
