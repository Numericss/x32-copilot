// The tools Claude uses to read and change the X32 mix.
// Each tool has a Zod schema (validated before it runs) and a JSON schema for the API.

import { z } from 'zod';
import {
  parseStrip, stripAddr, MAP, EQ_TYPES, EQ_TYPE_LABELS, DYN_RATIOS, nearestRatioIndex,
  FX_TYPES, FX_PARAM_HINTS, FX_SOURCES, faderToDb, dbToFader, linToDb, pad2, fmtDb, fmtHz,
} from '../shared/x32map.js';

const MAX_BOOST_DB = 6; // larger single-step raises need allow_large_change

// Addresses Claude may not touch through the raw OSC tool: system/admin
// actions, routing and outputs (can silence the show), phantom power (can damage mics).
const BLOCKED = [/^\/-/, /^\/config\/routing/, /^\/outputs\//, /\/phantom$/, /^\/headamp\/\d+\/phantom/, /^\/load/, /^\/save/, /^\/copy/, /^\/delete/, /^\/rename/, /\/\//];
export const isBlockedAddress = (a) => BLOCKED.some((re) => re.test(a));

// Addresses that set how loud something is. The raw OSC tool may not write them,
// or it would get around the limit on a single raise (guardRaise): faders,
// sends, trim, EQ gain, compressor makeup and preamp gain.
const LEVELS = [/\/fader$/, /\/m?level$/, /\/trim$/, /\/eq\/\d+\/g$/, /\/mgain$/, /^\/headamp\/\d+\/gain$/];
export const isLevelAddress = (a) => LEVELS.some((re) => re.test(a));

// ------------------------------------------------------------ meter tracking
export class MeterTracker {
  constructor(x32, windowFrames = 40) {
    this.frames = [];
    this.windowFrames = windowFrames; // ~2 s at 20 Hz
    x32.on('meters', (m) => {
      this.frames.push({ in: m.in, auxin: m.auxin, fxrtn: m.fxrtn, bus: m.bus, mtx: m.mtx, main: m.main, mono: m.mono });
      if (this.frames.length > this.windowFrames) this.frames.shift();
    });
  }
  /** {peak, avg} in dBFS over the window, or null if no meter data. */
  level(group, index) {
    const vals = this.frames.map((f) => f[group]?.[index]).filter((v) => typeof v === 'number');
    if (!vals.length) return null;
    const peak = Math.max(...vals);
    const avg = Math.sqrt(vals.reduce((s, v) => s + v * v, 0) / vals.length);
    return { peak: +linToDb(peak).toFixed(1), avg: +linToDb(avg).toFixed(1) };
  }
}

// ------------------------------------------------------------ helpers
let nameCache = null; // set by createToolRunner: lets "Lead Vox" resolve to ch6
function byName(ref) {
  if (!nameCache) return null;
  const want = String(ref).trim().toLowerCase();
  for (const [a, v] of nameCache) {
    const m = /^\/(ch|auxin|fxrtn|bus|mtx)\/(\d\d)\/config\/name$/.exec(a) || /^\/(dca)\/(\d)\/config\/name$/.exec(a);
    if (m && typeof v === 'string' && v.trim().toLowerCase() === want) return parseStrip(`${m[1]}${+m[2]}`);
  }
  return null;
}

function needStrip(ref, need) {
  const s = parseStrip(ref) || byName(ref);
  if (!s) throw new Error(`Unknown strip "${ref}". Use ch1-ch32, auxin1-8, fxrtn1-8, bus1-16, mtx1-6, dca1-8, main or mono.`);
  if (need && !s[need]) throw new Error(`${s.id} has no ${need === 'eqBands' ? 'EQ' : need} on the X32.`);
  return s;
}
const round = (v, d = 1) => (Number.isFinite(v) ? +v.toFixed(d) : v);
const dbOut = (db) => (Number.isFinite(db) ? round(db) : '-inf');
const panLabel = (p) => (Math.abs(p) < 1 ? 'C' : p < 0 ? `L${Math.round(-p)}` : `R${Math.round(p)}`);

async function stripName(x32, s) {
  const n = await x32.getCached(stripAddr(s).name);
  return n ? `${s.id} "${n}"` : s.id;
}

export async function readStrip(x32, meters, ref, { sends = false } = {}) {
  const s = needStrip(ref);
  const A = stripAddr(s);
  const addrs = [A.name, A.fader, A.on];
  if (!s.dca) addrs.push(A.pan);
  if (s.eqBands) {
    addrs.push(A.eqOn);
    for (let i = 1; i <= s.eqBands; i++) addrs.push(...Object.values(A.band(i)));
  }
  if (s.hpf) addrs.push(A.hpOn, A.hpf);
  if (s.trim) addrs.push(A.trim);
  if (s.dyn) addrs.push(...Object.values(A.dyn));
  if (s.gate) addrs.push(...Object.values(A.gate));
  if (sends && s.sends) for (let b = 1; b <= 16; b++) addrs.push(...Object.values(A.send(b)), `/bus/${pad2(b)}/config/name`);
  const v = await x32.getMany(addrs);
  if (v[A.fader] === undefined) throw new Error(`No reply from the console for ${s.id}.`);

  const out = { strip: s.id, name: v[A.name] || '', fader_db: dbOut(faderToDb(v[A.fader])), muted: v[A.on] === 0 };
  if (!s.dca) out.pan = panLabel(MAP.pan.to(v[A.pan] ?? 0.5));
  if (s.trim && v[A.trim] !== undefined) out.trim_db = round(MAP.trim.to(v[A.trim]));
  if (s.hpf) out.hpf = { on: v[A.hpOn] === 1, freq_hz: Math.round(MAP.hpf.to(v[A.hpf])) };
  if (s.eqBands) {
    out.eq = {
      on: v[A.eqOn] === 1,
      bands: Array.from({ length: s.eqBands }, (_, k) => {
        const b = A.band(k + 1);
        const type = EQ_TYPES[v[b.type]] ?? String(v[b.type]);
        return {
          band: k + 1, type, freq_hz: Math.round(MAP.eqFreq.to(v[b.f])),
          gain_db: round(MAP.eqGain.to(v[b.g]), 2), q: round(MAP.eqQ.to(v[b.q]), 2),
        };
      }),
    };
  }
  if (s.dyn) {
    const d = A.dyn;
    out.dynamics = {
      on: v[d.on] === 1, mode: v[d.mode] === 1 ? 'expander' : 'compressor',
      threshold_db: round(MAP.dynThr.to(v[d.thr])), ratio: DYN_RATIOS[v[d.ratio]] ?? v[d.ratio],
      attack_ms: round(MAP.dynAttack.to(v[d.attack])), release_ms: Math.round(MAP.dynRelease.to(v[d.release])),
      makeup_db: round(MAP.dynMakeup.to(v[d.mgain])), knee: round(MAP.dynKnee.to(v[d.knee])),
    };
  }
  if (s.gate) {
    out.gate = { on: v[A.gate.on] === 1, threshold_db: round(MAP.gateThr.to(v[A.gate.thr])), range_db: round(MAP.gateRange.to(v[A.gate.range])) };
  }
  if (sends && s.sends) {
    out.sends = [];
    for (let b = 1; b <= 16; b++) {
      const sa = A.send(b);
      const lvl = faderToDb(v[sa.level]);
      if (Number.isFinite(lvl)) out.sends.push({ bus: b, bus_name: v[`/bus/${pad2(b)}/config/name`] || '', level_db: dbOut(lvl), on: v[sa.on] === 1 });
    }
  }
  if (s.meter) {
    const lv = meters.level(s.meter[0], s.meter[1]);
    if (lv) out.meter_dbfs = { ...lv, note: s.kind === 'ch' ? 'input level, pre-fader' : 'output level' };
  }
  return out;
}

/** Every OSC address that makes up a strip's sound (for snapshots). */
function stripAddresses(s) {
  const A = stripAddr(s);
  const list = [A.fader, A.on];
  if (s.dca) return list;
  list.push(A.pan);
  if (s.eqBands) {
    list.push(A.eqOn);
    for (let i = 1; i <= s.eqBands; i++) list.push(...Object.values(A.band(i)));
  }
  if (s.hpf) list.push(A.hpOn, A.hpf);
  if (s.trim) list.push(A.trim);
  if (s.dyn) list.push(...Object.values(A.dyn));
  if (s.gate) list.push(...Object.values(A.gate));
  if (s.sends) for (let b = 1; b <= 16; b++) list.push(...Object.values(A.send(b)));
  return list;
}

// ------------------------------------------------------------ schemas
const strip = z.string().describe('Strip id: ch1-ch32 (input channels), auxin1-8, fxrtn1-8 (effect returns), bus1-16 (mix buses), mtx1-6, dca1-8, main (main LR) or mono.');
const allowLarge = z.boolean().optional().describe(`Set true only when the user explicitly asked for a big change. Without it, a single call may not raise a level or EQ boost by more than ${MAX_BOOST_DB} dB.`);

const SCHEMAS = {
  get_mixer_overview: {
    description: 'List every channel, bus and the main mix with name, fader level, mute state and live meter level. Call this first to find which channel is which instrument (e.g. "lead vocal" -> ch6), and whenever you need a picture of the whole mix.',
    schema: z.object({}).strict(),
  },
  get_strip: {
    description: 'Read the full settings of one strip: fader, mute, pan, trim, high-pass filter, every EQ band, compressor, gate, and (optionally) its sends to the mix buses. Call this before changing a strip so you adjust from its current settings.',
    schema: z.object({ strip, include_sends: z.boolean().optional().describe('Also list sends to buses 1-16 (monitor mixes and effect buses).') }).strict(),
  },
  set_fader: {
    description: 'Set a fader level: either to a level (db) or by an amount from where it is now (change_db). Give one of the two, not both. Use for balancing levels.',
    schema: z.object({
      strip,
      db: z.number().min(-90).max(10).optional().describe('Absolute level in dB (-90 = off, 0 = unity, +10 max).'),
      change_db: z.number().min(-60).max(20).optional().describe('Relative change in dB, e.g. -3.'),
      allow_large_change: allowLarge,
    }).strict(),
  },
  set_mute: {
    description: 'Mute or unmute a strip. Only unmute when the user asks for it.',
    schema: z.object({ strip, muted: z.boolean() }).strict(),
  },
  set_pan: {
    description: 'Set the pan position of a strip.',
    schema: z.object({ strip, pan: z.number().min(-100).max(100).describe('-100 = hard left, 0 = centre, 100 = hard right.') }).strict(),
  },
  set_eq_band: {
    description: 'Change one band of a strip\'s parametric EQ (channels have 4 bands, buses/main have 6). Give only the fields you want to change. Prefer cuts to boosts.',
    schema: z.object({
      strip,
      band: z.number().int().min(1).max(6),
      type: z.enum(EQ_TYPES).optional().describe('LCut=low cut, LShv=low shelf, PEQ=parametric bell, VEQ=vintage bell, HShv=high shelf, HCut=high cut.'),
      freq_hz: z.number().min(20).max(20000).optional(),
      gain_db: z.number().min(-15).max(15).optional(),
      q: z.number().min(0.3).max(10).optional().describe('Bandwidth: 0.3 = very wide, 10 = very narrow. ~1.4 is a musical default.'),
      eq_on: z.boolean().optional().describe('Turn the whole EQ section on or off.'),
      allow_large_change: allowLarge,
    }).strict(),
  },
  set_hpf: {
    description: 'Set the high-pass (low-cut) filter of an input channel. Use it to remove rumble, stage noise and mud below an instrument\'s useful range (e.g. ~80-120 Hz on vocals).',
    schema: z.object({ strip, on: z.boolean().optional(), freq_hz: z.number().min(20).max(400).optional() }).strict(),
  },
  set_dynamics: {
    description: 'Set the compressor of a channel, bus or main. Give only the fields you want to change.',
    schema: z.object({
      strip,
      on: z.boolean().optional(),
      threshold_db: z.number().min(-60).max(0).optional(),
      ratio: z.number().min(1.1).max(100).optional().describe(`Snapped to the nearest console value: ${DYN_RATIOS.join(', ')}.`),
      attack_ms: z.number().min(0).max(120).optional(),
      release_ms: z.number().min(5).max(4000).optional(),
      makeup_db: z.number().min(0).max(24).optional(),
      knee: z.number().min(0).max(5).optional(),
      allow_large_change: allowLarge,
    }).strict(),
  },
  set_gate: {
    description: 'Set the noise gate of an input channel (useful on drums/toms to cut bleed).',
    schema: z.object({
      strip,
      on: z.boolean().optional(),
      threshold_db: z.number().min(-80).max(0).optional(),
      range_db: z.number().min(3).max(60).optional(),
    }).strict(),
  },
  set_trim: {
    description: 'Set the digital input trim of a channel (-18..+18 dB): either to a level (trim_db) or by an amount (change_db), not both. Use for gain staging when an input is much too hot or too quiet.',
    schema: z.object({ strip, trim_db: z.number().min(-18).max(18).optional(), change_db: z.number().min(-36).max(36).optional(), allow_large_change: allowLarge }).strict(),
  },
  set_send: {
    description: 'Set how much of a strip is sent to a mix bus: a monitor mix, or an effects bus that feeds a reverb/delay (check get_fx for which bus feeds which effect). This is how you add or reduce reverb on an instrument. For the level give either level_db or change_db, not both.',
    schema: z.object({
      strip,
      bus: z.number().int().min(1).max(16),
      level_db: z.number().min(-90).max(10).optional(),
      change_db: z.number().min(-60).max(20).optional(),
      on: z.boolean().optional(),
      allow_large_change: allowLarge,
    }).strict(),
  },
  get_fx: {
    description: 'Show the effects rack: which effect is loaded in slots 1-8, which mix bus feeds each of slots 1-4, and (when slot is given) that slot\'s parameter values.',
    schema: z.object({ slot: z.number().int().min(1).max(8).optional() }).strict(),
  },
  set_fx: {
    description: 'Change an effect: load a different effect type into a slot and/or set its parameters (normalised 0-1 values; parameter meaning depends on the effect type, see get_fx). Only change the effect type when the user asks.',
    schema: z.object({
      slot: z.number().int().min(1).max(8),
      type: z.string().optional().describe('Effect code or name, e.g. HALL, PLAT, ROOM, DLY, CRS, "Plate Reverb".'),
      params: z.array(z.object({ index: z.number().int().min(1).max(64), value: z.number().min(0).max(1) }).strict()).max(64).optional(),
    }).strict(),
  },
  analyze_audio: {
    description: 'Listen to one or more input channels through the computer\'s audio input (the X32 USB card) for a few seconds, and get per-channel measurements: level, 1/3-octave spectrum, dominant frequencies, spectral balance, and pitch/tuning statistics (median note, cents sharp/flat, how stable). Use this to diagnose tone problems (mud, boom, harshness, sibilance, feedback rings) and to check whether a singer or instrument is in tune. Needs the analyzer running in the app.',
    schema: z.object({
      channels: z.array(z.number().int().min(1).max(32)).min(1).max(8).describe('X32 input channel numbers to analyze at the same time.'),
      seconds: z.number().min(1).max(8).optional().describe('How long to listen (default 3).'),
    }).strict(),
  },
  save_snapshot: {
    description: 'Save the current settings of some strips under a name (in this app, not on the console), so you can A/B compare or go back later.',
    schema: z.object({ name: z.string().min(1).max(40), strips: z.array(strip).min(1).max(48) }).strict(),
  },
  recall_snapshot: {
    description: 'Restore strips to a snapshot saved with save_snapshot. Pass no name to list saved snapshots.',
    schema: z.object({ name: z.string().max(40).optional() }).strict(),
  },
  undo_changes: {
    description: 'Undo the most recent changes made to the console. Use when the user says "undo", "put it back", or a change made things worse.',
    schema: z.object({ count: z.number().int().min(1).max(50).optional().describe('How many changes to undo (default 1).'), only_mine: z.boolean().optional().describe('Only undo changes you (the assistant) made. Default true.') }).strict(),
  },
  osc_get: {
    description: 'Read any X32 OSC address directly (advanced; for parameters the other tools do not cover). Returns the raw value.',
    schema: z.object({ address: z.string().regex(/^\/[A-Za-z0-9_/.-]+$/) }).strict(),
  },
  osc_set: {
    description: 'Write any X32 OSC address directly (advanced). Routing, outputs, phantom power and system/scene actions are blocked for safety. It also refuses levels (faders, sends, trim, EQ gain, makeup, preamp gain): use the tool for each, which limits how far a level can jump.',
    schema: z.object({ address: z.string().regex(/^\/[A-Za-z0-9_/.-]+$/), value: z.union([z.number(), z.string()]), type: z.enum(['f', 'i', 's']) }).strict(),
  },
};

export const TOOL_DEFINITIONS = Object.entries(SCHEMAS).map(([name, { description, schema }]) => {
  const { $schema, ...input_schema } = z.toJSONSchema(schema);
  return { name, description, input_schema, eager_input_streaming: true };
});

// ------------------------------------------------------------ executors
/**
 * @param {object} deps
 * @param {import('./x32client.js').X32Client} deps.x32
 * @param {MeterTracker} deps.meters
 * @param {Map} deps.snapshots  shared name -> {strips, values}
 * @param {(req:{channels:number[], seconds:number}) => Promise<object|null>} deps.analyze
 * @param {boolean} [deps.allowLargeChanges]  false: allow_large_change is ignored, so
 *   no single call can raise a level by more than MAX_BOOST_DB (used in local mode)
 */
export function createToolRunner({ x32, meters, snapshots, analyze, allowLargeChanges = true }) {
  const SRC = 'ai';
  nameCache = x32.cache;
  const warmNames = () =>
    x32.getMany(
      [
        ...Array.from({ length: 32 }, (_, i) => `/ch/${pad2(i + 1)}/config/name`),
        ...Array.from({ length: 8 }, (_, i) => `/auxin/${pad2(i + 1)}/config/name`),
        ...Array.from({ length: 8 }, (_, i) => `/fxrtn/${pad2(i + 1)}/config/name`),
        ...Array.from({ length: 16 }, (_, i) => `/bus/${pad2(i + 1)}/config/name`),
        ...Array.from({ length: 8 }, (_, i) => `/dca/${i + 1}/config/name`),
      ],
      { useCache: true },
    );
  const set = (a, v, t = 'f') => x32.set(a, v, t, { source: SRC });

  const guardRaise = (fromDb, toDb, allow, what) => {
    const from = Number.isFinite(fromDb) ? fromDb : -90;
    if (!(allow && allowLargeChanges) && toDb - from > MAX_BOOST_DB + 1e-6)
      throw new Error(
        `Refused: that raises ${what} by ${(toDb - from).toFixed(1)} dB in one step (limit ${MAX_BOOST_DB} dB). ` +
          (allowLargeChanges
            ? 'Raise it in smaller steps, or confirm with the user and pass allow_large_change: true.'
            : 'Raise it in smaller steps, and check how it sounds in between.'),
      );
  };

  // Set-to and move-by in one call is ambiguous. Smaller models often fill in
  // every field (db: 0 next to change_db: 2); taking either one silently would
  // do the wrong thing, so refuse and let the model say which it meant.
  const pickLevel = (absName, abs, change) => {
    if (abs === undefined && change === undefined) throw new Error(`Give ${absName} or change_db.`);
    if (abs !== undefined && change !== undefined && change !== 0)
      throw new Error(
        `Refused: give either ${absName} (set it to a level) or change_db (move it by an amount), not both. Nothing was changed.`,
      );
    return abs !== undefined ? { abs } : { change };
  };

  const handlers = {
    async get_mixer_overview() {
      const lines = [];
      const groups = [
        ...Array.from({ length: 32 }, (_, i) => `ch${i + 1}`),
        ...Array.from({ length: 8 }, (_, i) => `auxin${i + 1}`),
        ...Array.from({ length: 8 }, (_, i) => `fxrtn${i + 1}`),
        ...Array.from({ length: 16 }, (_, i) => `bus${i + 1}`),
        ...Array.from({ length: 8 }, (_, i) => `dca${i + 1}`),
        'main',
      ].map(parseStrip);
      const addrs = groups.flatMap((s) => {
        const A = stripAddr(s);
        return [A.name, A.fader, A.on];
      });
      const v = await x32.getMany(addrs);
      const silent = [];
      for (const s of groups) {
        const A = stripAddr(s);
        const name = v[A.name] || '';
        const fdb = faderToDb(v[A.fader]);
        const lv = s.meter ? meters.level(s.meter[0], s.meter[1]) : null;
        const hasSignal = lv && lv.peak > -70;
        if (!name && !Number.isFinite(fdb) && !hasSignal) {
          silent.push(s.id);
          continue;
        }
        const quietReturn = (s.kind === 'auxin' || s.kind === 'fxrtn') && !hasSignal;
        const unnamedOut = (s.kind === 'bus' || s.kind === 'dca') && !name && !hasSignal;
        if (quietReturn || unnamedOut) {
          silent.push(s.id);
          continue;
        }
        let line = `${s.id}${name ? ` "${name}"` : ''}: fader ${fmtDb(fdb)}${v[A.on] === 0 ? ', MUTED' : ''}`;
        if (lv && hasSignal) line += `, meter peak ${lv.peak} / avg ${lv.avg} dBFS`;
        else if (lv) line += ', silent';
        lines.push(line);
      }
      if (silent.length) lines.push(`(not shown - silent or unused: ${silent.join(', ')})`);
      lines.push('Channel meters are input levels (pre-fader); bus/main meters are output levels.');
      return lines.join('\n');
    },

    async get_strip({ strip: ref, include_sends }) {
      return JSON.stringify(await readStrip(x32, meters, ref, { sends: include_sends }));
    },

    async set_fader({ strip: ref, db, change_db, allow_large_change }) {
      const s = needStrip(ref);
      const A = stripAddr(s);
      const { abs, change } = pickLevel('db', db, change_db);
      const cur = faderToDb(await x32.get(A.fader));
      const target = Math.min(10, Math.max(-90, abs ?? (Number.isFinite(cur) ? cur : -90) + change));
      guardRaise(cur, target, allow_large_change, `${s.id} fader`);
      await set(A.fader, dbToFader(target));
      return `${await stripName(x32, s)} fader: ${fmtDb(cur)} -> ${fmtDb(faderToDb(dbToFader(target)))}`;
    },

    async set_mute({ strip: ref, muted }) {
      const s = needStrip(ref);
      await set(stripAddr(s).on, muted ? 0 : 1, 'i');
      return `${await stripName(x32, s)} ${muted ? 'muted' : 'unmuted'}`;
    },

    async set_pan({ strip: ref, pan }) {
      const s = needStrip(ref);
      if (s.dca) throw new Error('DCAs have no pan.');
      await set(stripAddr(s).pan, MAP.pan.from(pan));
      return `${await stripName(x32, s)} pan -> ${panLabel(pan)}`;
    },

    async set_eq_band({ strip: ref, band, type, freq_hz, gain_db, q, eq_on, allow_large_change }) {
      const s = needStrip(ref, 'eqBands');
      if (band > s.eqBands) throw new Error(`${s.id} has ${s.eqBands} EQ bands.`);
      const A = stripAddr(s);
      const B = A.band(band);
      const parts = [];
      if (gain_db !== undefined) {
        const cur = MAP.eqGain.to(await x32.get(B.g));
        if (gain_db > 0) guardRaise(Math.max(0, cur), gain_db, allow_large_change, `band ${band} boost`);
        await set(B.g, MAP.eqGain.from(gain_db));
        parts.push(`gain ${cur.toFixed(1)} -> ${gain_db.toFixed(1)} dB`);
      }
      if (type !== undefined) {
        await set(B.type, EQ_TYPES.indexOf(type), 'i');
        parts.push(`type ${EQ_TYPE_LABELS[type]}`);
      }
      if (freq_hz !== undefined) {
        await set(B.f, MAP.eqFreq.from(freq_hz));
        parts.push(`freq ${fmtHz(freq_hz)}`);
      }
      if (q !== undefined) {
        await set(B.q, MAP.eqQ.from(q));
        parts.push(`Q ${q}`);
      }
      if (eq_on !== undefined) {
        await set(A.eqOn, eq_on ? 1 : 0, 'i');
        parts.push(`EQ ${eq_on ? 'on' : 'off'}`);
      } else if (parts.length && (await x32.getCached(A.eqOn)) === 0) {
        await set(A.eqOn, 1, 'i');
        parts.push('EQ switched on');
      }
      if (!parts.length) throw new Error('Nothing to change.');
      return `${await stripName(x32, s)} EQ band ${band}: ${parts.join(', ')}`;
    },

    async set_hpf({ strip: ref, on, freq_hz }) {
      const s = needStrip(ref, 'hpf');
      const A = stripAddr(s);
      const parts = [];
      if (freq_hz !== undefined) {
        await set(A.hpf, MAP.hpf.from(freq_hz));
        parts.push(fmtHz(freq_hz));
      }
      const turnOn = on ?? (freq_hz !== undefined ? true : undefined);
      if (turnOn !== undefined) {
        await set(A.hpOn, turnOn ? 1 : 0, 'i');
        parts.push(turnOn ? 'on' : 'off');
      }
      return `${await stripName(x32, s)} high-pass: ${parts.join(', ')}`;
    },

    async set_dynamics({ strip: ref, on, threshold_db, ratio, attack_ms, release_ms, makeup_db, knee, allow_large_change }) {
      const s = needStrip(ref, 'dyn');
      const D = stripAddr(s).dyn;
      const parts = [];
      // Checked before anything is written, so a refusal changes nothing.
      const curMakeup = makeup_db === undefined ? 0 : MAP.dynMakeup.to(await x32.get(D.mgain));
      if (makeup_db !== undefined) guardRaise(curMakeup, makeup_db, allow_large_change, `${s.id} compressor makeup`);
      if (threshold_db !== undefined) { await set(D.thr, MAP.dynThr.from(threshold_db)); parts.push(`threshold ${threshold_db} dB`); }
      if (ratio !== undefined) { const i = nearestRatioIndex(ratio); await set(D.ratio, i, 'i'); parts.push(`ratio ${DYN_RATIOS[i]}:1`); }
      if (attack_ms !== undefined) { await set(D.attack, MAP.dynAttack.from(attack_ms)); parts.push(`attack ${attack_ms} ms`); }
      if (release_ms !== undefined) { await set(D.release, MAP.dynRelease.from(release_ms)); parts.push(`release ${release_ms} ms`); }
      if (makeup_db !== undefined) {
        await set(D.mgain, MAP.dynMakeup.from(makeup_db));
        parts.push(`makeup ${curMakeup.toFixed(1)} -> ${makeup_db} dB`);
      }
      if (knee !== undefined) { await set(D.knee, MAP.dynKnee.from(knee)); parts.push(`knee ${knee}`); }
      if (on !== undefined) { await set(D.on, on ? 1 : 0, 'i'); parts.push(on ? 'on' : 'off'); }
      if (!parts.length) throw new Error('Nothing to change.');
      return `${await stripName(x32, s)} compressor: ${parts.join(', ')}`;
    },

    async set_gate({ strip: ref, on, threshold_db, range_db }) {
      const s = needStrip(ref, 'gate');
      const G = stripAddr(s).gate;
      const parts = [];
      if (threshold_db !== undefined) { await set(G.thr, MAP.gateThr.from(threshold_db)); parts.push(`threshold ${threshold_db} dB`); }
      if (range_db !== undefined) { await set(G.range, MAP.gateRange.from(range_db)); parts.push(`range ${range_db} dB`); }
      if (on !== undefined) { await set(G.on, on ? 1 : 0, 'i'); parts.push(on ? 'on' : 'off'); }
      if (!parts.length) throw new Error('Nothing to change.');
      return `${await stripName(x32, s)} gate: ${parts.join(', ')}`;
    },

    async set_trim({ strip: ref, trim_db, change_db, allow_large_change }) {
      const s = needStrip(ref, 'trim');
      const A = stripAddr(s);
      const { abs, change } = pickLevel('trim_db', trim_db, change_db);
      const cur = MAP.trim.to(await x32.get(A.trim));
      const target = Math.min(18, Math.max(-18, abs ?? cur + change));
      guardRaise(cur, target, allow_large_change, `${s.id} trim`);
      await set(A.trim, MAP.trim.from(target));
      return `${await stripName(x32, s)} trim: ${fmtDb(cur)} -> ${fmtDb(target)}`;
    },

    async set_send({ strip: ref, bus, level_db, change_db, on, allow_large_change }) {
      const s = needStrip(ref, 'sends');
      const S = stripAddr(s).send(bus);
      const busName = await x32.getCached(`/bus/${pad2(bus)}/config/name`);
      const parts = [];
      if (level_db !== undefined || change_db !== undefined) {
        const { abs, change } = pickLevel('level_db', level_db, change_db);
        const cur = faderToDb(await x32.get(S.level));
        const target = Math.min(10, Math.max(-90, abs ?? (Number.isFinite(cur) ? cur : -90) + change));
        guardRaise(cur, target, allow_large_change, `the send to bus ${bus}`);
        await set(S.level, dbToFader(target));
        parts.push(`${fmtDb(cur)} -> ${fmtDb(faderToDb(dbToFader(target)))}`);
      }
      if (on !== undefined) { await set(S.on, on ? 1 : 0, 'i'); parts.push(on ? 'on' : 'off'); }
      if (!parts.length) throw new Error('Nothing to change.');
      return `${await stripName(x32, s)} send to bus ${bus}${busName ? ` "${busName}"` : ''}: ${parts.join(', ')}`;
    },

    async get_fx({ slot }) {
      const slots = slot ? [slot] : [1, 2, 3, 4, 5, 6, 7, 8];
      const addrs = slots.flatMap((n) => [`/fx/${n}/type`, ...(n <= 4 ? [`/fx/${n}/source/l`, `/fx/${n}/source/r`] : [])]);
      const v = await x32.getMany(addrs);
      const out = [];
      for (const n of slots) {
        const t = FX_TYPES[v[`/fx/${n}/type`]];
        const entry = { slot: n, type: t ? `${t[0]} (${t[1]})` : String(v[`/fx/${n}/type`]) };
        if (n <= 4) {
          const src = FX_SOURCES[v[`/fx/${n}/source/l`]] ?? v[`/fx/${n}/source/l`];
          entry.fed_by = src;
          entry.returns_on = [`fxrtn${n * 2 - 1}`, `fxrtn${n * 2}`];
          const m = /^MIX(\d+)$/.exec(src || '');
          if (m) entry.hint = `Send channels to bus ${m[1]} to feed this effect.`;
        } else entry.fed_by = 'insert only';
        if (slot) {
          const pv = await x32.getMany(Array.from({ length: 16 }, (_, i) => `/fx/${n}/par/${pad2(i + 1)}`));
          const hints = (t && FX_PARAM_HINTS[t[0]]) || [];
          entry.params = Array.from({ length: 16 }, (_, i) => ({
            index: i + 1, value: round(pv[`/fx/${n}/par/${pad2(i + 1)}`], 3), ...(hints[i] ? { likely: hints[i] } : {}),
          })).filter((p) => p.value !== undefined);
          entry.note = 'Values are normalised 0-1. Parameter names marked "likely" are unverified hints.';
        }
        out.push(entry);
      }
      return JSON.stringify(out);
    },

    async set_fx({ slot, type, params }) {
      const parts = [];
      if (type !== undefined) {
        const key = type.trim().toLowerCase();
        const idx = FX_TYPES.findIndex(([code, name]) => code.toLowerCase() === key || name.toLowerCase() === key);
        if (idx < 0) throw new Error(`Unknown effect type "${type}". Known: ${FX_TYPES.map((t) => t[0]).join(', ')}`);
        await set(`/fx/${slot}/type`, idx, 'i');
        parts.push(`type -> ${FX_TYPES[idx][1]}`);
      }
      for (const p of params || []) {
        await set(`/fx/${slot}/par/${pad2(p.index)}`, p.value);
        parts.push(`par ${p.index} = ${p.value}`);
      }
      if (!parts.length) throw new Error('Nothing to change.');
      return `FX slot ${slot}: ${parts.join(', ')}`;
    },

    async analyze_audio({ channels, seconds = 3 }) {
      const res = await analyze({ channels, seconds });
      if (!res) return 'Listening is off. To turn it on: in "Listen & tune", choose the X32 USB input under "Audio from" (in practice mode, "Practice band"), then press "Start listening".';
      return JSON.stringify(res);
    },

    async save_snapshot({ name, strips }) {
      const parsed = strips.map((r) => needStrip(r));
      const addrs = parsed.flatMap(stripAddresses);
      const v = await x32.getMany(addrs);
      const values = Object.entries(v).filter(([, val]) => val !== undefined).map(([a, val]) => [a, val, x32.types.get(a) || 'f']);
      snapshots.set(name, { strips: parsed.map((s) => s.id), values, at: new Date().toISOString() });
      return `Saved snapshot "${name}" (${parsed.map((s) => s.id).join(', ')}; ${values.length} parameters).`;
    },

    async recall_snapshot({ name }) {
      if (!name) {
        if (!snapshots.size) return 'No snapshots saved yet.';
        return [...snapshots.entries()].map(([n, s]) => `"${n}": ${s.strips.join(', ')} (saved ${s.at})`).join('\n');
      }
      const snap = snapshots.get(name);
      if (!snap) throw new Error(`No snapshot named "${name}". Saved: ${[...snapshots.keys()].join(', ') || 'none'}`);
      let changed = 0;
      for (const [a, val, t] of snap.values) {
        if (x32.cache.get(a) !== val) {
          await set(a, val, t);
          changed++;
        }
      }
      return `Recalled "${name}" (${snap.strips.join(', ')}): ${changed} parameters changed.`;
    },

    async undo_changes({ count = 1, only_mine = true }) {
      const done = await x32.undo(count, only_mine ? SRC : null);
      if (!done.length) return 'Nothing to undo.';
      return `Undid ${done.length} change(s): ${done.map((c) => c.address).join(', ')}`;
    },

    async osc_get({ address }) {
      const v = await x32.get(address);
      return v === undefined ? `No reply for ${address} (the console ignores unknown addresses).` : `${address} = ${JSON.stringify(v)}`;
    },

    async osc_set({ address, value, type }) {
      if (isBlockedAddress(address)) throw new Error(`Blocked for safety: ${address}. Ask the user to change this on the console.`);
      if (isLevelAddress(address))
        throw new Error(
          address.startsWith('/headamp/')
            ? `Refused: ${address} is a preamp gain. Ask the user to change it on the console, or use set_trim.`
            : `Refused: ${address} sets a level. Use set_fader, set_send, set_trim, set_eq_band or set_dynamics instead; they limit how far a level can jump.`,
        );
      const before = await x32.get(address);
      if (before === undefined) throw new Error(`The console did not answer for ${address}; it may not exist.`);
      await set(address, value, type);
      return `${address}: ${JSON.stringify(before)} -> ${JSON.stringify(value)}`;
    },
  };

  /** Validate then run. Returns {ok, text}. */
  return async function runTool(name, input) {
    const spec = SCHEMAS[name];
    if (!spec) return { ok: false, text: `Unknown tool ${name}` };
    const parsed = spec.schema.safeParse(input ?? {});
    if (!parsed.success) {
      return { ok: false, text: JSON.stringify({ INVALID_INPUT: JSON.stringify(input), issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }) };
    }
    const needsConsole = name !== 'recall_snapshot' || parsed.data.name;
    if (needsConsole && name !== 'analyze_audio' && !x32.connected) return { ok: false, text: 'Not connected to an X32. Ask the user to connect in the top bar.' };
    try {
      // Strip given by name ("Lead Vox")? Make sure the channel names are cached first.
      const refs = [parsed.data.strip, ...(parsed.data.strips || [])].filter(Boolean);
      if (refs.some((r) => !parseStrip(r))) await warmNames();
      return { ok: true, text: await handlers[name](parsed.data) };
    } catch (err) {
      return { ok: false, text: err.message };
    }
  };
}

/** The same tools as plain {name, description, schema} for the Agent SDK backend. */
export const TOOL_SPECS = Object.entries(SCHEMAS).map(([name, { description, schema }]) => ({ name, description, schema }));
