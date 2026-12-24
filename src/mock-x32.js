// A small X32 simulator: answers OSC queries, stores sets, sends /xremote
// change notifications and synthetic meters. Lets you try the app with no console.
//
//   node src/mock-x32.js            (listens on 127.0.0.1:10023)

import dgram from 'node:dgram';
import { pathToFileURL } from 'node:url';
import { encode, decode, encodeMeterBlob } from './osc.js';
import { MAP, dbToFader, faderToDb, pad2, X32_PORT } from '../shared/x32map.js';

// The virtual band (matches the synthetic audio in the browser analyzer).
export const SIM_BAND = [
  { ch: 1, name: 'Kick', level: -14, color: 1 },
  { ch: 2, name: 'Snare', level: -16, color: 1 },
  { ch: 3, name: 'Bass', level: -12, color: 3 },
  { ch: 4, name: 'Guitar', level: -15, color: 4 },
  { ch: 5, name: 'Keys', level: -18, color: 5 },
  { ch: 6, name: 'Lead Vox', level: -17, color: 2 },
  { ch: 7, name: 'BV', level: -20, color: 6 },
  { ch: 8, name: 'Hi-Hat', level: -24, color: 1 },
];

function initialState() {
  const s = new Map(); // address -> {type, value}
  const put = (a, type, value) => s.set(a, { type, value });

  for (let c = 1; c <= 32; c++) {
    const b = `/ch/${pad2(c)}`;
    const band = SIM_BAND.find((x) => x.ch === c);
    put(`${b}/config/name`, 's', band ? band.name : '');
    put(`${b}/config/color`, 'i', band ? band.color : 0);
    // Deliberately imperfect starting mix: vocal buried, guitar too loud.
    const fdb = !band ? -Infinity : band.name === 'Lead Vox' ? -9 : band.name === 'Guitar' ? 3 : 0;
    put(`${b}/mix/fader`, 'f', dbToFader(fdb));
    put(`${b}/mix/on`, 'i', 1);
    put(`${b}/mix/pan`, 'f', band?.name === 'Guitar' ? 0.35 : band?.name === 'Keys' ? 0.65 : 0.5);
    put(`${b}/preamp/trim`, 'f', MAP.trim.from(0));
    put(`${b}/preamp/hpon`, 'i', 0);
    put(`${b}/preamp/hpf`, 'f', MAP.hpf.from(80));
    put(`${b}/eq/on`, 'i', 1);
    const defaults = [[1, 120], [2, 500], [2, 2000], [4, 10000]]; // [type, freq]
    defaults.forEach(([type, f], i) => {
      put(`${b}/eq/${i + 1}/type`, 'i', type);
      put(`${b}/eq/${i + 1}/f`, 'f', MAP.eqFreq.from(f));
      put(`${b}/eq/${i + 1}/g`, 'f', MAP.eqGain.from(0));
      put(`${b}/eq/${i + 1}/q`, 'f', MAP.eqQ.from(2));
    });
    put(`${b}/dyn/on`, 'i', 0);
    put(`${b}/dyn/mode`, 'i', 0);
    put(`${b}/dyn/thr`, 'f', MAP.dynThr.from(-20));
    put(`${b}/dyn/ratio`, 'i', 4);
    put(`${b}/dyn/attack`, 'f', MAP.dynAttack.from(10));
    put(`${b}/dyn/release`, 'f', MAP.dynRelease.from(150));
    put(`${b}/dyn/mgain`, 'f', MAP.dynMakeup.from(0));
    put(`${b}/dyn/knee`, 'f', MAP.dynKnee.from(2));
    put(`${b}/gate/on`, 'i', 0);
    put(`${b}/gate/thr`, 'f', MAP.gateThr.from(-60));
    put(`${b}/gate/range`, 'f', MAP.gateRange.from(60));
    for (let m = 1; m <= 16; m++) {
      const vocal = band && (band.name === 'Lead Vox' || band.name === 'BV');
      put(`${b}/mix/${pad2(m)}/level`, 'f', vocal && m === 13 ? dbToFader(-12) : 0);
      put(`${b}/mix/${pad2(m)}/on`, 'i', 1);
    }
  }

  const strips = [
    ...Array.from({ length: 8 }, (_, i) => [`/auxin/${pad2(i + 1)}`, `Aux ${i + 1}`, 4]),
    ...Array.from({ length: 8 }, (_, i) => [`/fxrtn/${pad2(i + 1)}`, `FX${Math.floor(i / 2) + 1}${i % 2 ? 'R' : 'L'}`, 4]),
    ...Array.from({ length: 16 }, (_, i) => [
      `/bus/${pad2(i + 1)}`,
      { 13: 'Rev Hall', 14: 'Rev Plate', 15: 'Delay', 16: 'Chorus' }[i + 1] || (i < 6 ? `Mon ${i + 1}` : ''),
      6,
    ]),
    ...Array.from({ length: 6 }, (_, i) => [`/mtx/${pad2(i + 1)}`, `Mtx ${i + 1}`, 6]),
    ['/main/st', 'LR', 6],
    ['/main/m', 'M/C', 6],
  ];
  for (const [b, name, bands] of strips) {
    put(`${b}/config/name`, 's', name);
    put(`${b}/mix/fader`, 'f', dbToFader(b === '/main/m' ? -Infinity : 0));
    put(`${b}/mix/on`, 'i', 1);
    put(`${b}/mix/pan`, 'f', 0.5);
    put(`${b}/eq/on`, 'i', 1);
    for (let i = 1; i <= bands; i++) {
      put(`${b}/eq/${i}/type`, 'i', 2);
      put(`${b}/eq/${i}/f`, 'f', MAP.eqFreq.from([100, 300, 1000, 3000, 8000, 12000][i - 1]));
      put(`${b}/eq/${i}/g`, 'f', MAP.eqGain.from(0));
      put(`${b}/eq/${i}/q`, 'f', MAP.eqQ.from(2));
    }
    if (bands === 4) {
      put(`${b}/preamp/trim`, 'f', MAP.trim.from(0));
      for (let m = 1; m <= 16; m++) {
        put(`${b}/mix/${pad2(m)}/level`, 'f', 0);
        put(`${b}/mix/${pad2(m)}/on`, 'i', 1);
      }
    } else {
      put(`${b}/dyn/on`, 'i', 0);
      put(`${b}/dyn/thr`, 'f', MAP.dynThr.from(-20));
      put(`${b}/dyn/ratio`, 'i', 4);
      put(`${b}/dyn/attack`, 'f', MAP.dynAttack.from(10));
      put(`${b}/dyn/release`, 'f', MAP.dynRelease.from(150));
      put(`${b}/dyn/mgain`, 'f', MAP.dynMakeup.from(0));
      put(`${b}/dyn/knee`, 'f', MAP.dynKnee.from(2));
      put(`${b}/dyn/mode`, 'i', 0);
    }
  }
  for (let d = 1; d <= 8; d++) {
    put(`/dca/${d}/fader`, 'f', dbToFader(0));
    put(`/dca/${d}/on`, 'i', 1);
    put(`/dca/${d}/config/name`, 's', ['Drums', 'Band', 'Vocals', 'FX', '', '', '', ''][d - 1]);
  }
  // FX rack: slots 1-4 fed from mix buses 13-16.
  const fx = [[0, 13], [5, 14], [10, 15], [13, 16], [28, 0], [28, 0], [28, 0], [28, 0]];
  fx.forEach(([type, src], i) => {
    const n = i + 1;
    put(`/fx/${n}/type`, 'i', type);
    if (n <= 4) {
      put(`/fx/${n}/source/l`, 'i', src);
      put(`/fx/${n}/source/r`, 'i', src);
    }
    for (let p = 1; p <= 64; p++) put(`/fx/${n}/par/${pad2(p)}`, 'f', 0.5);
  });
  return s;
}

export function startMockX32({ host = '127.0.0.1', port = X32_PORT, quiet = false } = {}) {
  const state = initialState();
  const sock = dgram.createSocket('udp4');
  const remotes = new Map(); // "ip:port" -> {address, port, until}
  const meterSubs = new Map(); // "ip:port|page" -> {address, port, page, until}
  const t0 = Date.now();
  const log = (...a) => !quiet && console.log('[mock-x32]', ...a);

  const reply = (rinfo, address, args) => sock.send(encode(address, args), rinfo.port, rinfo.address);

  sock.on('message', (buf, rinfo) => {
    const msg = decode(buf);
    if (!msg) return;
    const { address, args } = msg;
    const key = `${rinfo.address}:${rinfo.port}`;
    switch (address) {
      case '/info':
        return reply(rinfo, '/info', ['V2.07', 'osc-server', 'X32', '4.06'].map((v) => ({ type: 's', value: v })));
      case '/xinfo':
        return reply(rinfo, '/xinfo', [host, 'X32-SIMULATOR', 'X32', '4.06'].map((v) => ({ type: 's', value: v })));
      case '/status':
        return reply(rinfo, '/status', ['active', host, 'X32-SIMULATOR'].map((v) => ({ type: 's', value: v })));
      case '/xremote':
        remotes.set(key, { address: rinfo.address, port: rinfo.port, until: Date.now() + 10000 });
        return;
      case '/meters': {
        const page = args[0]?.value;
        if (page === '/meters/0' || page === '/meters/2')
          meterSubs.set(`${key}|${page}`, { address: rinfo.address, port: rinfo.port, page, until: Date.now() + 10000 });
        return;
      }
    }
    const entry = state.get(address);
    if (!entry) return; // the real console ignores unknown addresses
    if (args.length === 0) return reply(rinfo, address, [{ type: entry.type, value: entry.value }]);
    const a = args[0];
    if (a.type !== entry.type && !(entry.type === 'f' && a.type === 'i')) return;
    entry.value = entry.type === 'f' ? Math.min(1, Math.max(0, Number(a.value))) : a.value;
    log(address, '=', entry.value);
    // Notify the other /xremote clients, like the console does.
    const out = encode(address, [{ type: entry.type, value: entry.value }]);
    for (const [k, r] of remotes) {
      if (r.until < Date.now()) remotes.delete(k);
      else if (k !== key) sock.send(out, r.port, r.address);
    }
  });

  // Synthetic meters, 20 per second.
  const val = (a) => state.get(a)?.value;
  const timer = setInterval(() => {
    const now = Date.now();
    if (!meterSubs.size) return;
    const t = (now - t0) / 1000;
    const inputs = Array.from({ length: 32 }, (_, i) => {
      const band = SIM_BAND.find((x) => x.ch === i + 1);
      if (!band) return Math.pow(10, -90 / 20);
      const beat = (t * 2) % 1; // 120 bpm
      let db = band.level;
      if (['Kick', 'Snare', 'Hi-Hat'].includes(band.name)) {
        const phase = band.name === 'Snare' ? (beat + 0.5) % 1 : band.name === 'Hi-Hat' ? (t * 4) % 1 : beat;
        db += 6 - phase * 30;
      } else db += 3 * Math.sin(t * (1.3 + i * 0.37)) + (Math.random() - 0.5) * 2;
      return Math.pow(10, Math.max(-90, db) / 20);
    });
    // Rough post-fader sum for the main bus.
    let sumL = 0, sumR = 0;
    inputs.forEach((lv, i) => {
      const b = `/ch/${pad2(i + 1)}`;
      if (!val(`${b}/mix/on`)) return;
      const g = Math.pow(10, faderToDb(val(`${b}/mix/fader`)) / 20) || 0;
      const pan = val(`${b}/mix/pan`) ?? 0.5;
      const p = lv * g;
      sumL += p * p * Math.cos((pan * Math.PI) / 2) ** 2 * 2;
      sumR += p * p * Math.sin((pan * Math.PI) / 2) ** 2 * 2;
    });
    const mg = val('/main/st/mix/on') ? Math.pow(10, faderToDb(val('/main/st/mix/fader')) / 20) || 0 : 0;
    const mainL = Math.min(1.5, Math.sqrt(sumL) * mg);
    const mainR = Math.min(1.5, Math.sqrt(sumR) * mg);
    const buses = Array.from({ length: 16 }, () => Math.pow(10, -60 / 20));
    const page0 = [...inputs, ...Array(8).fill(1e-5), ...Array(8).fill(1e-4), ...buses, ...Array(6).fill(1e-5)];
    const page2 = [...buses, ...Array(6).fill(1e-5), mainL, mainR, 1e-5, ...Array(24).fill(1)];
    for (const [k, s] of meterSubs) {
      if (s.until < now) {
        meterSubs.delete(k);
        continue;
      }
      const vals = s.page === '/meters/0' ? page0 : page2;
      sock.send(encode(s.page, [{ type: 'b', value: encodeMeterBlob(vals) }]), s.port, s.address);
    }
  }, 50);

  return new Promise((resolve, reject) => {
    sock.once('error', reject);
    sock.bind(port, host, () => {
      log(`listening on ${host}:${port}`);
      resolve({
        host,
        port,
        state,
        close: () => {
          clearInterval(timer);
          sock.close();
        },
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockX32({ host: process.env.MOCK_HOST || '127.0.0.1', port: Number(process.env.MOCK_PORT) || X32_PORT });
}
