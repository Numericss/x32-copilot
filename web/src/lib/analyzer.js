// Audio analysis in the browser (Web Audio): spectrum, pitch/tuning, and the
// measurements the assistant asks for. Also contains the "virtual band": a
// synthetic multitrack used with the simulator, with deliberate problems to fix.

import { THIRD_OCTAVE, noteFromFreq, EQ_TYPES, MAP, faderToDb, eqResponseDb } from '@shared/x32map.js';

const FFT = 8192;

// ---------------------------------------------------------------- pitch (YIN)
export function yin(buf, sampleRate, minF = 38, maxF = 1400, threshold = 0.12) {
  const W = 1024;
  const tauMin = Math.max(2, Math.floor(sampleRate / maxF));
  const tauMax = Math.min(Math.floor(sampleRate / minF), buf.length - W - 1);
  if (tauMax <= tauMin) return null;
  let e = 0;
  for (let i = 0; i < W; i++) e += buf[i] * buf[i];
  if (Math.sqrt(e / W) < 0.003) return null; // below about -50 dBFS
  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) {
      const d = buf[i] - buf[i + tau];
      s += d * d;
    }
    running += s;
    cmnd[tau] = running ? (s * tau) / running : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cmnd[t] < threshold) {
      while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  const x0 = cmnd[tau - 1], x1 = cmnd[tau], x2 = tau < tauMax ? cmnd[tau + 1] : x1;
  const den = x0 + x2 - 2 * x1;
  const better = den ? tau + (x0 - x2) / (2 * den) : tau;
  return { freq: sampleRate / better, clarity: 1 - x1 };
}

const midiHz = (m, cents = 0) => 440 * Math.pow(2, (m - 69 + cents / 100) / 12);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (a, q) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};
const db10 = (p) => (p > 0 ? 10 * Math.log10(p) : -120);
const r1 = (v) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------- virtual band
const PROG = [45, 41, 48, 43]; // Am F C G roots (midi, octave 2)
const CHORDS = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
const MELODY = [ // [step, midi, length in 16ths] per bar - original line
  [[0, 64, 6], [6, 62, 2], [8, 60, 4], [12, 57, 4]],
  [[0, 57, 4], [4, 60, 4], [8, 65, 6], [14, 64, 2]],
  [[0, 64, 4], [4, 67, 4], [8, 64, 4], [12, 60, 4]],
  [[0, 62, 8], [8, 59, 4]],
];
const BV_NOTES = [60, 57, 55, 59];

// Each instrument's built-in "problem" (before the console EQ), and its tuning offset.
export const BAND_SPEC = {
  1: { name: 'Kick', gain: 0.45, fx: [['peaking', 400, 1.4, 6]] },
  2: { name: 'Snare', gain: 0.55, fx: [['peaking', 900, 9, 9]] },
  3: { name: 'Bass', gain: 0.32, fx: [['peaking', 90, 1.2, 8]] },
  4: { name: 'Guitar', gain: 0.4, detune: -28, fx: [['peaking', 250, 1.0, 8]] },
  5: { name: 'Keys', gain: 0.12, fx: [] },
  6: { name: 'Lead Vox', gain: 0.28, detune: -18, rumble: true, fx: [['peaking', 3150, 2.5, 10]] },
  7: { name: 'BV', gain: 0.18, fx: [] },
  8: { name: 'Hi-Hat', gain: 0.25, fx: [['highshelf', 8000, 0.7, 6]] },
};

export class VirtualBand {
  constructor(ctx) {
    this.ctx = ctx;
    this.bpm = 112;
    this.step16 = 60 / this.bpm / 4;
    this.nextStep = 0;
    this.nextTime = ctx.currentTime + 0.15;
    this.noise = this.#noiseBuffer();
    this.ch = {};
    this.mix = ctx.createGain();
    this.mix.gain.value = 0.8;
    for (let c = 1; c <= 8; c++) this.#buildChannel(c);
    this.timer = setInterval(() => this.#schedule(), 40);
  }

  #noiseBuffer() {
    const b = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  #buildChannel(c) {
    const ctx = this.ctx;
    const spec = BAND_SPEC[c];
    const input = ctx.createGain();
    input.gain.value = spec.gain;
    let node = input;
    for (const [type, f, q, g] of spec.fx) {
      const bq = ctx.createBiquadFilter();
      Object.assign(bq, { type });
      bq.frequency.value = f;
      bq.Q.value = q;
      bq.gain.value = g;
      node.connect(bq);
      node = bq;
    }
    // Console processing that the simulator mirrors: HPF + 4-band EQ.
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 10;
    hp.Q.value = 0.707;
    node.connect(hp);
    node = hp;
    const eq = [1, 2, 3, 4].map(() => {
      const bq = ctx.createBiquadFilter();
      bq.type = 'peaking';
      bq.gain.value = 0;
      node.connect(bq);
      node = bq;
      return bq;
    });
    const tap = ctx.createGain(); // post-EQ, pre-fader
    node.connect(tap);
    const fader = ctx.createGain();
    const pan = ctx.createStereoPanner();
    tap.connect(fader).connect(pan).connect(this.mix);
    this.ch[c] = { input, hp, eq, tap, fader, pan, state: { eqOn: true, bands: [], hpOn: false, hpFreq: 80, fader: 0.75, on: 1, pan: 0.5 } };
    if (spec.rumble) {
      const o = ctx.createOscillator();
      o.frequency.value = 52;
      const g = ctx.createGain();
      g.gain.value = 0.06; // stage rumble / handling noise for the HPF to remove
      o.connect(g).connect(input);
      o.start();
    }
  }

  tap(c) {
    return this.ch[c]?.tap;
  }

  /** Load a strip's settings (as returned by the server's readStrip). */
  applyStrip(data) {
    const c = Number(/^ch(\d+)$/.exec(data?.strip || '')?.[1]);
    const ch = this.ch[c];
    if (!ch) return;
    const s = ch.state;
    if (data.eq) {
      s.eqOn = data.eq.on;
      s.bands = data.eq.bands.map((b) => ({ type: b.type, freq: b.freq_hz, gain: b.gain_db, q: b.q }));
    }
    if (data.hpf) {
      s.hpOn = data.hpf.on;
      s.hpFreq = data.hpf.freq_hz;
    }
    this.#apply(c);
  }

  /** Follow a raw OSC parameter change from the console. */
  updateParam(address, value) {
    const m = /^\/ch\/(\d\d)\/(.+)$/.exec(address);
    if (!m) return;
    const c = Number(m[1]);
    const ch = this.ch[c];
    if (!ch) return;
    const s = ch.state;
    const p = m[2];
    let b;
    if (p === 'eq/on') s.eqOn = value === 1;
    else if ((b = /^eq\/(\d)\/(type|f|g|q)$/.exec(p))) {
      const band = (s.bands[b[1] - 1] ??= { type: 'PEQ', freq: 1000, gain: 0, q: 2 });
      if (b[2] === 'type') band.type = EQ_TYPES[value];
      if (b[2] === 'f') band.freq = MAP.eqFreq.to(value);
      if (b[2] === 'g') band.gain = MAP.eqGain.to(value);
      if (b[2] === 'q') band.q = MAP.eqQ.to(value);
    } else if (p === 'preamp/hpon') s.hpOn = value === 1;
    else if (p === 'preamp/hpf') s.hpFreq = MAP.hpf.to(value);
    else if (p === 'mix/fader') s.fader = value;
    else if (p === 'mix/on') s.on = value;
    else if (p === 'mix/pan') s.pan = value;
    else return;
    this.#apply(c);
  }

  setMixValue(address, value) {
    this.updateParam(address, value);
  }

  #apply(c) {
    const { hp, eq, fader, pan, state: s } = this.ch[c];
    const t = this.ctx.currentTime;
    hp.frequency.setTargetAtTime(s.hpOn ? s.hpFreq : 10, t, 0.02);
    eq.forEach((bq, i) => {
      const b = s.bands[i];
      if (!b || !s.eqOn) {
        bq.type = 'peaking';
        bq.gain.setTargetAtTime(0, t, 0.02);
        return;
      }
      const type = { LCut: 'highpass', HCut: 'lowpass', LShv: 'lowshelf', HShv: 'highshelf' }[b.type] || 'peaking';
      if (bq.type !== type) bq.type = type;
      bq.frequency.setTargetAtTime(b.freq, t, 0.02);
      bq.Q.setTargetAtTime(type === 'highpass' || type === 'lowpass' ? 0.707 : b.q, t, 0.02);
      bq.gain.setTargetAtTime(b.gain, t, 0.02);
    });
    const g = s.on ? Math.pow(10, faderToDb(s.fader) / 20) || 0 : 0;
    fader.gain.setTargetAtTime(g, t, 0.03);
    pan.pan.setTargetAtTime((s.pan - 0.5) * 2, t, 0.03);
  }

  // ------------------------------------------------ sequencer
  #schedule() {
    const ahead = this.ctx.currentTime + 0.2;
    while (this.nextTime < ahead) {
      this.#playStep(this.nextStep, this.nextTime);
      this.nextStep = (this.nextStep + 1) % 64;
      this.nextTime += this.step16;
    }
  }

  #playStep(step, t) {
    const bar = step >> 4;
    const s = step % 16;
    const root = PROG[bar];
    const chord = CHORDS[bar].map((iv) => root + iv);
    if ([0, 8, 11].includes(s)) this.#kick(t);
    if (s === 4 || s === 12) this.#snare(t);
    if (s % 2 === 0) this.#hat(t, s % 4 === 2 ? 1 : 0.55);
    if ([0, 3, 6, 8, 11, 14].includes(s)) this.#bass(t, root - 12);
    if (s % 2 === 0) {
      const arp = [0, 1, 2, 1, 0, 1, 2, 1][s / 2];
      this.#pluck(t, chord[arp] + 12 + (s === 6 || s === 14 ? 12 : 0));
    }
    if (s === 0) this.#pad(t, chord.map((n) => n + 24), this.step16 * 16);
    for (const [st, note, len] of MELODY[bar]) if (st === s) this.#voice(6, t, note, len * this.step16 * 0.95, [730, 1090, 2440]);
    if (s === 0) this.#voice(7, t, BV_NOTES[bar], this.step16 * 15, [320, 870, 2240], 0);
  }

  #env(t, a, peak, d, target) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    g.connect(target);
    return g;
  }

  #kick(t) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.12);
    o.connect(this.#env(t, 0.003, 1, 0.38, this.ch[1].input));
    o.start(t);
    o.stop(t + 0.45);
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 2500;
    n.connect(hp).connect(this.#env(t, 0.001, 0.25, 0.02, this.ch[1].input));
    n.start(t, Math.random());
    n.stop(t + 0.05);
  }

  #snare(t) {
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2000;
    bp.Q.value = 0.6;
    n.connect(bp).connect(this.#env(t, 0.001, 0.9, 0.2, this.ch[2].input));
    n.start(t, Math.random());
    n.stop(t + 0.25);
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(180, t + 0.1);
    o.connect(this.#env(t, 0.001, 0.7, 0.12, this.ch[2].input));
    o.start(t);
    o.stop(t + 0.15);
  }

  #hat(t, vel) {
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    n.connect(hp).connect(this.#env(t, 0.001, vel, 0.05, this.ch[8].input));
    n.start(t, Math.random());
    n.stop(t + 0.08);
  }

  #bass(t, note) {
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = midiHz(note);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(300, t + 0.25);
    o.connect(lp).connect(this.#env(t, 0.005, 1, 0.3, this.ch[3].input));
    o.start(t);
    o.stop(t + 0.35);
  }

  #pluck(t, note) {
    const f = midiHz(note, BAND_SPEC[4].detune);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4000, t);
    lp.frequency.exponentialRampToValueAtTime(900, t + 0.4);
    lp.connect(this.#env(t, 0.004, 1, 0.42, this.ch[4].input));
    for (const [type, mult, g] of [['sawtooth', 1, 0.6], ['triangle', 2, 0.3]]) {
      const o = this.ctx.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      const og = this.ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start(t);
      o.stop(t + 0.5);
    }
  }

  #pad(t, notes, len) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.15);
    g.gain.setValueAtTime(0.5, t + len - 0.2);
    g.gain.linearRampToValueAtTime(0.0001, t + len);
    g.connect(this.ch[5].input);
    for (const n of notes) {
      const o = this.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = midiHz(n);
      o.connect(g);
      o.start(t);
      o.stop(t + len + 0.05);
    }
  }

  #voice(c, t, note, len, formants, vibratoDepth = 22) {
    const spec = BAND_SPEC[c];
    const f = midiHz(note, spec.detune || 0);
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    if (vibratoDepth) {
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 5.4;
      const depth = this.ctx.createGain();
      depth.gain.setValueAtTime(0, t);
      depth.gain.linearRampToValueAtTime(f * (Math.pow(2, vibratoDepth / 1200) - 1), t + Math.min(0.4, len));
      lfo.connect(depth).connect(o.frequency);
      lfo.start(t);
      lfo.stop(t + len + 0.1);
    }
    const out = this.ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(1, t + 0.05);
    out.gain.setValueAtTime(1, t + Math.max(0.06, len - 0.08));
    out.gain.linearRampToValueAtTime(0.0001, t + len);
    out.connect(this.ch[c].input);
    formants.forEach((ff, i) => {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = ff;
      bp.Q.value = 7;
      const g = this.ctx.createGain();
      g.gain.value = [3, 2, 1.2][i];
      o.connect(bp).connect(g).connect(out);
    });
    o.start(t);
    o.stop(t + len + 0.05);
  }

  stop() {
    clearInterval(this.timer);
  }
}

// ---------------------------------------------------------------- analyzer
export class Analyzer {
  constructor() {
    this.ctx = null;
    this.running = false;
    this.kind = null; // 'virtual' | 'device'
    this.deviceLabel = '';
    this.taps = {}; // channel -> AudioNode
    this.channelCount = 0;
    this.band = null;
    this.display = null;
    this.displayCh = 1;
    this.listenMode = 'off';
    this.listenNode = null;
    this.a4 = 440;
    this.td = new Float32Array(FFT);
    this.fd = new Float32Array(FFT / 2);
  }

  static async listInputs() {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === 'audioinput');
  }

  async start(source) {
    await this.stop();
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (source === 'virtual') {
      this.kind = 'virtual';
      this.deviceLabel = 'Practice band';
      this.band = new VirtualBand(this.ctx);
      this.channelCount = 8;
      for (let c = 1; c <= 8; c++) this.taps[c] = this.band.tap(c);
      this.tapNote = 'post-EQ, pre-fader (practice band): console EQ and HPF changes show up in the analysis';
    } else {
      this.kind = 'device';
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: source ? { exact: source } : undefined,
          channelCount: { ideal: 32 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const track = this.stream.getAudioTracks()[0];
      this.deviceLabel = track.label;
      const src = this.ctx.createMediaStreamSource(this.stream);
      const n = Math.max(1, track.getSettings().channelCount || src.channelCount || 2);
      const split = this.ctx.createChannelSplitter(n);
      src.connect(split);
      this.channelCount = n;
      for (let c = 1; c <= n; c++) {
        const g = this.ctx.createGain();
        split.connect(g, c - 1);
        this.taps[c] = g;
      }
      this.tapNote = 'USB channel N = X32 input N; with the default USB routing this is the raw input, before the console EQ, dynamics and fader';
    }
    this.display = this.ctx.createAnalyser();
    this.display.fftSize = FFT;
    this.display.smoothingTimeConstant = 0.75;
    this.running = true;
    this.setDisplayChannel(Math.min(this.displayCh, this.channelCount));
    this.setListen(this.listenMode);
    return { channels: this.channelCount, label: this.deviceLabel };
  }

  async stop() {
    this.running = false;
    this.band?.stop();
    this.band = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.taps = {};
    this.displayTap = null;
    this.listenNode = null;
    if (this.ctx) await this.ctx.close().catch(() => {});
    this.ctx = null;
  }

  setDisplayChannel(c) {
    if (!this.running) {
      this.displayCh = c;
      return;
    }
    if (this.displayTap) {
      try {
        this.displayTap.disconnect(this.display);
      } catch {}
    }
    this.displayCh = c;
    this.displayTap = this.taps[c] || null;
    this.displayTap?.connect(this.display);
    if (this.listenMode === 'channel') this.setListen('channel');
  }

  setListen(mode) {
    this.listenMode = mode;
    if (!this.ctx) return;
    this.listenNode?.disconnect();
    this.listenNode = null;
    if (mode === 'off') return;
    const g = this.ctx.createGain();
    g.gain.value = 0.9;
    if (mode === 'mix' && this.band) this.band.mix.connect(g);
    else this.taps[this.displayCh]?.connect(g);
    g.connect(this.ctx.destination);
    this.listenNode = g;
  }

  /** Live display data: spectrum (dB per bin) and pitch. */
  readDisplay() {
    if (!this.running) return null;
    this.display.getFloatFrequencyData(this.fd);
    this.display.getFloatTimeDomainData(this.td);
    const p = yin(this.td.subarray(FFT - 4096), this.ctx.sampleRate);
    let peak = 0;
    for (let i = FFT - 4096; i < FFT; i++) peak = Math.max(peak, Math.abs(this.td[i]));
    return { spectrum: this.fd, sampleRate: this.ctx.sampleRate, pitch: p && p.clarity > 0.82 ? p : null, peakDb: 20 * Math.log10(peak || 1e-9) };
  }

  /** The display channel's sound as `n` levels, 0..1, from 40 Hz to 14 kHz. For small displays. */
  readBands(n) {
    if (!this.running) return null;
    this.bandFd ??= new Float32Array(FFT / 2);
    this.display.getFloatFrequencyData(this.bandFd);
    const binHz = this.ctx.sampleRate / FFT;
    const edge = (i) => 40 * Math.pow(350, i / n);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const from = Math.max(1, Math.round(edge(i) / binHz));
      const to = Math.max(from + 1, Math.round(edge(i + 1) / binHz));
      let top = -200;
      for (let k = from; k < to && k < this.bandFd.length; k++) top = Math.max(top, this.bandFd[k]);
      out[i] = Math.max(0, Math.min(1, (top + 88) / 62));
    }
    return out;
  }

  /** Measure several channels for `seconds`; returns a compact report per channel. */
  async snapshot(channels, seconds = 3, names = {}) {
    if (!this.running) return null;
    const sr = this.ctx.sampleRate;
    const binHz = sr / FFT;
    const jobs = channels.map((c) => {
      if (!this.taps[c]) return { c, error: `Channel ${c} is not available: the audio input exposes ${this.channelCount} channel(s).` };
      const an = this.ctx.createAnalyser();
      an.fftSize = FFT;
      an.smoothingTimeConstant = 0;
      this.taps[c].connect(an);
      return { c, an, sumPow: new Float64Array(FFT / 2), frames: 0, active: 0, rms: [], peak: 0, pitches: [] };
    });
    const td = new Float32Array(FFT);
    const fd = new Float32Array(FFT / 2);
    const frames = Math.max(5, Math.round(seconds * 10));
    for (let k = 0; k < frames; k++) {
      await new Promise((r) => setTimeout(r, 100));
      for (const j of jobs) {
        if (j.error) continue;
        j.an.getFloatTimeDomainData(td);
        j.frames++;
        let e = 0, pk = 0;
        for (let i = FFT - 4800; i < FFT; i++) {
          e += td[i] * td[i];
          pk = Math.max(pk, Math.abs(td[i]));
        }
        const rms = Math.sqrt(e / 4800);
        j.peak = Math.max(j.peak, pk);
        if (rms < 0.0018) continue; // about -55 dBFS: treat as silence
        j.active++;
        j.rms.push(rms);
        j.an.getFloatFrequencyData(fd);
        for (let i = 0; i < fd.length; i++) j.sumPow[i] += Math.pow(10, fd[i] / 10);
        const p = yin(td.subarray(FFT - 4096), sr);
        if (p && p.clarity > 0.85) j.pitches.push(p.freq);
      }
    }
    jobs.forEach((j) => j.an && this.taps[j.c]?.disconnect(j.an));

    return jobs.map((j) => {
      const base = { channel: j.c, name: names[j.c] || BAND_SPEC[j.c]?.name || '' };
      if (j.error) return { ...base, error: j.error };
      if (!j.active) return { ...base, silent: true, peak_dbfs: r1(20 * Math.log10(j.peak || 1e-9)) };
      const pow = Array.from(j.sumPow, (p) => p / j.active);
      // 1/3-octave bands relative to the loudest band
      const bands = THIRD_OCTAVE.map((fc) => {
        const lo = fc * Math.pow(2, -1 / 6), hi = fc * Math.pow(2, 1 / 6);
        let s = 0;
        for (let i = Math.max(1, Math.floor(lo / binHz)); i <= Math.min(pow.length - 1, Math.ceil(hi / binHz)); i++) s += pow[i];
        return [fc, db10(s)];
      });
      const maxB = Math.max(...bands.map((b) => b[1]));
      const range = (lo, hi) => db10(pow.reduce((s, p, i) => (i * binHz >= lo && i * binHz < hi ? s + p : s), 0));
      const total = range(20, 20000);
      let num = 0, den = 0;
      pow.forEach((p, i) => {
        if (i * binHz >= 20) {
          num += p * i * binHz;
          den += p;
        }
      });
      // Narrow peaks that stand out from the local average (rings, resonances, strong notes).
      const sm = pow.map((_, i) => {
        const lo = Math.max(1, Math.floor(i / 1.26)), hi = Math.min(pow.length - 1, Math.ceil(i * 1.26));
        let s = 0;
        for (let k = lo; k <= hi; k++) s += pow[k];
        return s / (hi - lo + 1);
      });
      const peaks = [];
      for (let i = 3; i < pow.length - 1; i++) {
        const f = i * binHz;
        if (f < 40 || f > 16000) continue;
        if (pow[i] > pow[i - 1] && pow[i] >= pow[i + 1]) {
          const prom = db10(pow[i]) - db10(sm[i]);
          if (prom > 7 && db10(pow[i]) > maxB - 40) {
            const a = db10(pow[i - 1]), b = db10(pow[i]), c = db10(pow[i + 1]);
            const off = (a - c) / (2 * (a - 2 * b + c) || 1);
            peaks.push({ freq_hz: Math.round((i + off) * binHz), prominence_db: r1(prom), level_db_rel: r1(db10(pow[i]) - maxB) });
          }
        }
      }
      peaks.sort((x, y) => y.prominence_db - x.prominence_db);

      const rmsAvg = Math.sqrt(j.rms.reduce((s, v) => s + v * v, 0) / j.rms.length);
      const out = {
        ...base,
        level: {
          rms_dbfs: r1(20 * Math.log10(rmsAvg)),
          peak_dbfs: r1(20 * Math.log10(j.peak)),
          crest_db: r1(20 * Math.log10(j.peak / rmsAvg)),
          active_fraction: r1(j.active / j.frames),
        },
        spectral_centroid_hz: Math.round(num / den),
        balance_db_rel_total: {
          sub_20_60: r1(range(20, 60) - total),
          low_60_250: r1(range(60, 250) - total),
          lowmid_250_800: r1(range(250, 800) - total),
          mid_800_2500: r1(range(800, 2500) - total),
          presence_2500_6000: r1(range(2500, 6000) - total),
          air_6000_20000: r1(range(6000, 20000) - total),
        },
        third_octave_db_rel: bands.map(([f, d]) => [f, r1(Math.max(-60, d - maxB))]),
        prominent_peaks: peaks.slice(0, 6).map((p) => {
          const n = noteFromFreq(p.freq_hz, this.a4);
          return { ...p, nearest_note: n ? `${n.label}${n.cents >= 0 ? '+' : ''}${n.cents}c` : null };
        }),
      };
      const readings = j.pitches.map((f) => noteFromFreq(f, this.a4)).filter(Boolean);
      if (readings.length >= 3) {
        const cents = readings.map((n) => n.cents);
        const med = median(cents);
        const counts = {};
        readings.forEach((n) => {
          (counts[n.label] ??= []).push(n.cents);
        });
        out.pitch = {
          reference_a4_hz: this.a4,
          pitched_fraction: r1(readings.length / j.active),
          median_cents_offset: Math.round(med),
          spread_cents_iqr: Math.round(quantile(cents, 0.75) - quantile(cents, 0.25)),
          notes: Object.entries(counts)
            .sort((a, b) => b[1].length - a[1].length)
            .slice(0, 6)
            .map(([note, cs]) => ({ note, readings: cs.length, median_cents: Math.round(median(cs)) })),
          verdict: Math.abs(med) <= 8 ? 'in tune' : `${med < 0 ? 'flat' : 'sharp'} by about ${Math.abs(Math.round(med))} cents`,
        };
      } else out.pitch = { pitched_fraction: r1(readings.length / Math.max(1, j.active)), verdict: 'no stable pitch (unpitched or polyphonic source)' };
      return out;
    });
  }
}

// ---------------------------------------------------------------- drawing
const FMIN = 20, FMAX = 20000;
export const xOfFreq = (f, w) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * w;
export const freqOfX = (x, w) => FMIN * Math.pow(FMAX / FMIN, x / w);

export function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight || Number(canvas.getAttribute('height'));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

export function drawFreqGrid(g, w, h, dbLines) {
  g.fillStyle = '#0f1216';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#1d222a';
  g.lineWidth = 1;
  g.font = '11px ui-monospace, Menlo, monospace';
  g.fillStyle = '#7f8996';
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
    const x = Math.round(xOfFreq(f, w)) + 0.5;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
    g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 3, h - 4);
  }
  for (const [y, label] of dbLines) {
    g.beginPath();
    g.moveTo(0, Math.round(y) + 0.5);
    g.lineTo(w, Math.round(y) + 0.5);
    g.stroke();
    // Under its line, so a flat EQ curve does not run through it, unless there is no room.
    g.fillText(label, 3, y + 13 < h - 2 ? y + 13 : y - 4);
  }
}

/** Spectrum of the display channel, with an optional EQ curve overlay. */
export function drawSpectrum(canvas, data, eqState) {
  const { g, w, h } = setupCanvas(canvas);
  const top = -10, bottom = -100;
  const yOf = (db) => ((top - db) / (top - bottom)) * h;
  drawFreqGrid(g, w, h, [[yOf(-30), '-30'], [yOf(-60), '-60'], [yOf(-90), '-90']]);
  if (data) {
    const { spectrum, sampleRate } = data;
    const binHz = sampleRate / (spectrum.length * 2);
    g.beginPath();
    let started = false;
    for (let x = 0; x <= w; x++) {
      const f0 = freqOfX(x, w), f1 = freqOfX(x + 1, w);
      let i0 = Math.max(1, Math.floor(f0 / binHz)), i1 = Math.max(i0, Math.floor(f1 / binHz));
      let m = -200;
      for (let i = i0; i <= i1 && i < spectrum.length; i++) m = Math.max(m, spectrum[i]);
      const y = yOf(Math.max(bottom, m));
      if (!started) {
        g.moveTo(x, y);
        started = true;
      } else g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(53,208,127,0.55)');
    grad.addColorStop(1, 'rgba(53,208,127,0.05)');
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = '#35d07f';
    g.lineWidth = 1.2;
    g.stroke();
  }
  if (eqState) {
    // EQ curve: 0 dB at the vertical middle, +/-15 dB to the edges.
    g.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const db = eqResponseDb(eqState.eq, eqState.hpf, freqOfX(x, w));
      const y = h / 2 - (Math.max(-18, Math.min(18, db)) / 18) * (h / 2);
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.strokeStyle = 'rgba(245,165,36,0.85)';
    g.setLineDash([4, 3]);
    g.lineWidth = 1.5;
    g.stroke();
    g.setLineDash([]);
  }
}
