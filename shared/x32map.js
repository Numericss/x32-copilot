// X32 OSC address helpers and value conversions.
// Shared by the Node server and the browser UI (plain ES module, no deps).
//
// Mappings follow the community-documented X32 OSC protocol
// (Patrick-Gilles Maillot, "Unofficial X32/M32 OSC Remote Protocol").
// The console stores most parameters as floats in 0..1; these helpers convert
// to and from real-world units.

export const X32_PORT = 10023;

export const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const pad2 = (n) => String(n).padStart(2, '0');

// ---------------------------------------------------------------- faders
// Four linear segments: -inf..-60, -60..-30, -30..-10, -10..+10 dB.
export function faderToDb(f) {
  if (f <= 0) return -Infinity;
  if (f >= 0.5) return f * 40 - 30;
  if (f >= 0.25) return f * 80 - 50;
  if (f >= 0.0625) return f * 160 - 70;
  return f * 480 - 90;
}
export function dbToFader(db) {
  if (!Number.isFinite(db) || db <= -90) return 0;
  if (db >= 10) return 1;
  if (db >= -10) return (db + 30) / 40;
  if (db >= -30) return (db + 50) / 80;
  if (db >= -60) return (db + 70) / 160;
  return (db + 90) / 480;
}

// ---------------------------------------------------------------- generic
const lin = (lo, hi) => ({
  to: (x) => lo + clamp01(x) * (hi - lo),
  from: (v) => clamp01((v - lo) / (hi - lo)),
});
const log = (lo, hi) => ({
  to: (x) => lo * Math.pow(hi / lo, clamp01(x)),
  from: (v) => clamp01(Math.log(v / lo) / Math.log(hi / lo)),
});

export const MAP = {
  eqFreq: log(20, 20000), // Hz
  eqGain: lin(-15, 15), // dB
  eqQ: log(10, 0.3), // 0 -> Q 10 (narrow), 1 -> Q 0.3 (wide)
  hpf: log(20, 400), // Hz
  trim: lin(-18, 18), // dB (digital trim)
  headampGain: lin(-12, 60), // dB
  pan: lin(-100, 100),
  dynThr: lin(-60, 0), // dB
  dynAttack: lin(0, 120), // ms
  dynRelease: log(5, 4000), // ms
  dynMakeup: lin(0, 24), // dB
  dynKnee: lin(0, 5),
  gateThr: lin(-80, 0), // dB
  gateRange: lin(3, 60), // dB
};

export const EQ_TYPES = ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut'];
export const EQ_TYPE_LABELS = {
  LCut: 'low cut',
  LShv: 'low shelf',
  PEQ: 'parametric',
  VEQ: 'vintage parametric',
  HShv: 'high shelf',
  HCut: 'high cut',
};
export const DYN_RATIOS = [1.1, 1.3, 1.5, 2, 2.5, 3, 4, 5, 7, 10, 20, 100];

export function nearestRatioIndex(r) {
  let best = 0;
  DYN_RATIOS.forEach((v, i) => {
    if (Math.abs(Math.log(v / r)) < Math.abs(Math.log(DYN_RATIOS[best] / r))) best = i;
  });
  return best;
}

// FX types, in the console's enum order (FX slots 1-4 accept all of them;
// slots 5-8 are insert-only and accept a subset).
export const FX_TYPES = [
  ['HALL', 'Hall Reverb'], ['AMBI', 'Ambience'], ['RPLT', 'Rich Plate'], ['ROOM', 'Room Reverb'],
  ['CHAM', 'Chamber Reverb'], ['PLAT', 'Plate Reverb'], ['VREV', 'Vintage Reverb'], ['VRM', 'Vintage Room'],
  ['GATE', 'Gated Reverb'], ['RVRS', 'Reverse Reverb'], ['DLY', 'Stereo Delay'], ['3TAP', '3-Tap Delay'],
  ['4TAP', '4-Tap Delay'], ['CRS', 'Stereo Chorus'], ['FLNG', 'Stereo Flanger'], ['PHAS', 'Stereo Phaser'],
  ['DIMC', 'Dimensional Chorus'], ['FILT', 'Mood Filter'], ['ROTA', 'Rotary Speaker'], ['PAN', 'Tremolo/Panner'],
  ['SUB', 'Sub Octaver'], ['D/RV', 'Delay/Reverb'], ['CR/R', 'Chorus/Reverb'], ['FL/R', 'Flanger/Reverb'],
  ['D/CR', 'Delay/Chorus'], ['D/FL', 'Delay/Flanger'], ['MODD', 'Modulation Delay'], ['GEQ2', 'Dual Graphic EQ'],
  ['GEQ', 'Stereo Graphic EQ'], ['TEQ2', 'Dual TruEQ'], ['TEQ', 'Stereo TruEQ'], ['DES2', 'Dual De-Esser'],
  ['DES', 'Stereo De-Esser'], ['P1A2', 'Dual Xtec EQ1'], ['P1A', 'Stereo Xtec EQ1'], ['PQ5S', 'Dual Xtec EQ5'],
  ['PQ5', 'Stereo Xtec EQ5'], ['WAVD', 'Wave Designer'], ['LIM', 'Precision Limiter'], ['CMB2', 'Dual Combinator'],
  ['CMB', 'Stereo Combinator'], ['FAC2', 'Dual Fair Compressor'], ['FAC1M', 'M/S Fair Compressor'], ['FAC', 'Stereo Fair Compressor'],
  ['LEC2', 'Dual Leisure Compressor'], ['LEC', 'Stereo Leisure Compressor'], ['ULC2', 'Dual Ultimo Compressor'], ['ULC', 'Stereo Ultimo Compressor'],
  ['ENH2', 'Dual Enhancer'], ['ENH', 'Stereo Enhancer'], ['EXC2', 'Dual Exciter'], ['EXC', 'Stereo Exciter'],
  ['IMG', 'Stereo Imager'], ['EDI', 'Edison EX1'], ['SON', 'Sound Maxer'], ['AMP2', 'Dual Guitar Amp'],
  ['AMP', 'Stereo Guitar Amp'], ['DRV2', 'Dual Tube Stage'], ['DRV', 'Stereo Tube Stage'], ['PIT2', 'Dual Pitch Shifter'],
  ['PIT', 'Stereo Pitch Shifter'],
];

// Likely parameter names for the most common effects (first parameters only).
// Unverified against every firmware: treat as hints, check on the console.
export const FX_PARAM_HINTS = {
  HALL: ['Pre-delay', 'Decay', 'Size', 'Damping', 'Diffuse', 'Level', 'Lo Cut', 'Hi Cut'],
  PLAT: ['Pre-delay', 'Decay', 'Size', 'Damping', 'Diffuse', 'Level', 'Lo Cut', 'Hi Cut'],
  ROOM: ['Pre-delay', 'Decay', 'Size', 'Damping', 'Diffuse', 'Level', 'Lo Cut', 'Hi Cut'],
  DLY: ['Mix', 'Time', 'Mode', 'Factor L', 'Factor R', 'Offset L/R', 'Lo Cut', 'Hi Cut', 'Feedback Lo Cut', 'Feedback L', 'Feedback R', 'Feedback Hi Cut'],
  CRS: ['Speed', 'Depth L', 'Depth R', 'Delay L', 'Delay R', 'Mix', 'Lo Cut', 'Hi Cut', 'Phase', 'Wave', 'Spread'],
};

// FX slot 1-4 input source enum.
export const FX_SOURCES = ['INS', ...Array.from({ length: 16 }, (_, i) => `MIX${i + 1}`), 'M/C'];

// ---------------------------------------------------------------- strips
/**
 * Parse a loose strip reference ("ch6", "channel 6", "bus 13", "main",
 * "fx1", "aux2", "mtx1", "dca3") into its OSC base path and capabilities.
 */
export function parseStrip(ref) {
  if (ref && typeof ref === 'object') return ref;
  const s = String(ref ?? '').toLowerCase().replace(/[\s_\-.#]/g, '');
  let m;
  const mk = (kind, num, base, extra) => ({ kind, num, base, id: num ? `${kind}${num}` : kind, ...extra });
  if ((m = s.match(/^(?:ch|chan|channel|in|input)?(\d{1,2})$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 32)
      return mk('ch', n, `/ch/${pad2(n)}`, { eqBands: 4, dyn: true, gate: true, hpf: true, sends: true, trim: true, meter: ['in', n - 1] });
  }
  if ((m = s.match(/^(?:auxin|aux|auxinput)(\d)$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 8)
      return mk('auxin', n, `/auxin/${pad2(n)}`, { eqBands: 4, sends: true, trim: true, meter: ['auxin', n - 1] });
  }
  if ((m = s.match(/^(?:fxrtn|fxreturn|fxret|rtn|fx)(\d)$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 8) return mk('fxrtn', n, `/fxrtn/${pad2(n)}`, { eqBands: 4, sends: true, meter: ['fxrtn', n - 1] });
  }
  if ((m = s.match(/^(?:bus|mix|mixbus|mon|monitor)(\d{1,2})$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 16) return mk('bus', n, `/bus/${pad2(n)}`, { eqBands: 6, dyn: true, meter: ['bus', n - 1] });
  }
  if ((m = s.match(/^(?:mtx|matrix)(\d)$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 6) return mk('mtx', n, `/mtx/${pad2(n)}`, { eqBands: 6, dyn: true, meter: ['mtx', n - 1] });
  }
  if ((m = s.match(/^dca(\d)$/))) {
    const n = +m[1];
    if (n >= 1 && n <= 8) return mk('dca', n, `/dca/${n}`, { dca: true });
  }
  if (/^(main|mainlr|lr|st|stereo|master|mains)$/.test(s))
    return mk('main', 0, '/main/st', { eqBands: 6, dyn: true, meter: ['main', 0], label: 'Main LR' });
  if (/^(mono|m|mc|center|mainmono|monocenter)$/.test(s))
    return mk('mono', 0, '/main/m', { eqBands: 6, dyn: true, meter: ['mono', 0], label: 'Mono/Center' });
  return null;
}

/** OSC addresses for the common controls of a strip. */
export function stripAddr(strip) {
  const b = strip.base;
  if (strip.dca) {
    return { fader: `${b}/fader`, on: `${b}/on`, name: `${b}/config/name` };
  }
  return {
    name: `${b}/config/name`,
    fader: `${b}/mix/fader`,
    on: `${b}/mix/on`,
    pan: `${b}/mix/pan`,
    eqOn: `${b}/eq/on`,
    band: (i) => ({
      type: `${b}/eq/${i}/type`,
      f: `${b}/eq/${i}/f`,
      g: `${b}/eq/${i}/g`,
      q: `${b}/eq/${i}/q`,
    }),
    hpOn: `${b}/preamp/hpon`,
    hpf: `${b}/preamp/hpf`,
    trim: `${b}/preamp/trim`,
    dyn: {
      on: `${b}/dyn/on`, thr: `${b}/dyn/thr`, ratio: `${b}/dyn/ratio`, attack: `${b}/dyn/attack`,
      release: `${b}/dyn/release`, mgain: `${b}/dyn/mgain`, knee: `${b}/dyn/knee`, mode: `${b}/dyn/mode`,
    },
    gate: { on: `${b}/gate/on`, thr: `${b}/gate/thr`, range: `${b}/gate/range` },
    send: (bus) => ({ level: `${b}/mix/${pad2(bus)}/level`, on: `${b}/mix/${pad2(bus)}/on` }),
  };
}

export const STRIP_GROUPS = {
  ch: 32, auxin: 8, fxrtn: 8, bus: 16, mtx: 6, dca: 8,
};

// Meter layout of the /meters/0 (inputs page) and /meters/2 (outputs page) blobs.
export const METERS0 = { in: [0, 32], auxin: [32, 8], fxrtn: [40, 8], bus: [48, 16], mtx: [64, 6] };
export const METERS2 = { bus: [0, 16], mtx: [16, 6], main: [22, 2], mono: [24, 1] };

export const linToDb = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
export const fmtDb = (db, digits = 1) => (Number.isFinite(db) ? `${Number(db.toFixed(digits)) >= 0 ? '+' : ''}${db.toFixed(digits).replace(/^-(0(\.0+)?)$/, '$1')} dB` : '-inf dB');
export const fmtHz = (hz) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`);

// ---------------------------------------------------------------- music
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteFromFreq(freq, a4 = 440) {
  if (!(freq > 0)) return null;
  const midiFloat = 69 + 12 * Math.log2(freq / a4);
  const midi = Math.round(midiFloat);
  const cents = Math.round((midiFloat - midi) * 100);
  return {
    midi,
    name: NOTE_NAMES[((midi % 12) + 12) % 12],
    octave: Math.floor(midi / 12) - 1,
    label: `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`,
    cents,
    target: a4 * Math.pow(2, (midi - 69) / 12),
  };
}

// 1/3-octave band centre frequencies (ISO 266), 20 Hz - 20 kHz.
export const THIRD_OCTAVE = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
];

// ---------------------------------------------------------------- EQ curve
// Magnitude response (dB) of one EQ band at frequency f, RBJ cookbook biquads.
export function bandResponseDb(band, f, fs = 48000) {
  const { type, freq, gain, q } = band;
  const w0 = (2 * Math.PI * freq) / fs;
  const w = (2 * Math.PI * f) / fs;
  const A = Math.pow(10, gain / 40);
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'LCut': { // 2nd-order high-pass
      const qq = Math.SQRT1_2;
      const al = Math.sin(w0) / (2 * qq);
      b0 = (1 + cosw0) / 2; b1 = -(1 + cosw0); b2 = (1 + cosw0) / 2;
      a0 = 1 + al; a1 = -2 * cosw0; a2 = 1 - al;
      break;
    }
    case 'HCut': { // 2nd-order low-pass
      const qq = Math.SQRT1_2;
      const al = Math.sin(w0) / (2 * qq);
      b0 = (1 - cosw0) / 2; b1 = 1 - cosw0; b2 = (1 - cosw0) / 2;
      a0 = 1 + al; a1 = -2 * cosw0; a2 = 1 - al;
      break;
    }
    case 'LShv': {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosw0 + sq);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
      b2 = A * ((A + 1) - (A - 1) * cosw0 - sq);
      a0 = (A + 1) + (A - 1) * cosw0 + sq;
      a1 = -2 * ((A - 1) + (A + 1) * cosw0);
      a2 = (A + 1) + (A - 1) * cosw0 - sq;
      break;
    }
    case 'HShv': {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosw0 + sq);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
      b2 = A * ((A + 1) + (A - 1) * cosw0 - sq);
      a0 = (A + 1) - (A - 1) * cosw0 + sq;
      a1 = 2 * ((A - 1) - (A + 1) * cosw0);
      a2 = (A + 1) - (A - 1) * cosw0 - sq;
      break;
    }
    default: { // PEQ / VEQ: peaking
      b0 = 1 + alpha * A; b1 = -2 * cosw0; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cosw0; a2 = 1 - alpha / A;
    }
  }
  // |H(e^jw)|
  const cw = Math.cos(w), sw = Math.sin(w), c2w = Math.cos(2 * w), s2w = Math.sin(2 * w);
  const nr = b0 + b1 * cw + b2 * c2w, ni = -(b1 * sw + b2 * s2w);
  const dr = a0 + a1 * cw + a2 * c2w, di = -(a1 * sw + a2 * s2w);
  const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  return 20 * Math.log10(Math.max(mag, 1e-9));
}

/** Total EQ response in dB at f. `eq` = {on, bands:[{type,freq,gain,q}]}, `hpf` = {on, freq} */
export function eqResponseDb(eq, hpf, f) {
  let db = 0;
  if (eq?.on) for (const b of eq.bands || []) db += bandResponseDb(b, f);
  if (hpf?.on) db += bandResponseDb({ type: 'LCut', freq: hpf.freq, gain: 0, q: 0.707 }, f);
  return db;
}
