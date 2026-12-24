// UDP/OSC connection to a Behringer X32 (or the bundled simulator).
// Keeps a cache of parameter values, subscribes to change notifications
// (/xremote) and meters, and records every change so it can be undone.

import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { encode, decode, decodeMeterBlob } from './osc.js';
import { X32_PORT, METERS0, METERS2 } from '../shared/x32map.js';

const RENEW_MS = 8000; // /xremote and /meters subscriptions last 10 s
const HEARTBEAT_MS = 4000;

/** Moves closer together than this belong to the same drag. */
const DRAG_GAP_MS = 1500;
const eqBandOf = (address) => /^.*\/eq\/\d+(?=\/)/.exec(address)?.[0];

export class X32Client extends EventEmitter {
  constructor() {
    super();
    this.host = null;
    this.port = X32_PORT;
    this.sock = null;
    this.cache = new Map(); // address -> value
    this.types = new Map(); // address -> 'i' | 'f' | 's'
    this.pending = new Map(); // address -> [resolve]
    this.connected = false;
    this.info = null;
    this.changeLog = [];
    this.meters = { in: [], auxin: [], fxrtn: [], bus: [], mtx: [], main: [], mono: [] };
    this.lastReply = 0;
    this.timers = [];
  }

  async connect(host, port = X32_PORT) {
    this.disconnect();
    this.host = host;
    this.port = port;
    this.cache.clear();
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (buf) => this.#onMessage(buf));
    this.sock.on('error', (err) => this.emit('error', err));
    await new Promise((resolve) => this.sock.bind(0, resolve));

    const info = await this.get('/info', 1500, true);
    if (!info) {
      this.#setConnected(false);
      throw new Error(`No reply from an X32 at ${host}:${port}`);
    }
    this.info = { version: info[0], name: info[1], model: info[2], firmware: info[3] };
    this.#setConnected(true);
    this.#subscribe();
    this.timers.push(setInterval(() => this.#subscribe(), RENEW_MS));
    this.timers.push(
      setInterval(async () => {
        const r = await this.get('/info', 1500, true);
        this.#setConnected(Boolean(r));
      }, HEARTBEAT_MS),
    );
    return this.info;
  }

  disconnect() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    if (this.sock) {
      try {
        this.sock.close();
      } catch {}
    }
    this.sock = null;
    this.#setConnected(false);
  }

  #setConnected(v) {
    if (this.connected !== v) {
      this.connected = v;
      this.emit('status', this.status());
    }
  }

  status() {
    return { connected: this.connected, host: this.host, port: this.port, info: this.info };
  }

  #subscribe() {
    this.send('/xremote');
    this.send('/meters', [{ type: 's', value: '/meters/0' }]);
    this.send('/meters', [{ type: 's', value: '/meters/2' }]);
  }

  send(address, args = []) {
    if (!this.sock || !this.host) return;
    const buf = encode(address, args);
    this.sock.send(buf, this.port, this.host);
  }

  #onMessage(buf) {
    const msg = decode(buf);
    if (!msg) return;
    this.lastReply = Date.now();
    const { address, args } = msg;

    if (address === '/meters/0' || address === '/meters/2') {
      const vals = decodeMeterBlob(args[0]?.value);
      const layout = address === '/meters/0' ? METERS0 : METERS2;
      for (const [key, [start, len]] of Object.entries(layout)) {
        if (vals.length >= start + len) this.meters[key] = vals.slice(start, start + len);
      }
      this.emit('meters', this.meters);
      return;
    }

    const waiters = this.pending.get(address);
    if (waiters) {
      this.pending.delete(address);
      const multi = args.length > 1 ? args.map((a) => a.value) : args[0]?.value;
      waiters.forEach((w) => w(multi));
    }
    if (args.length === 1 && ['i', 'f', 's'].includes(args[0].type)) {
      const prev = this.cache.get(address);
      this.cache.set(address, args[0].value);
      this.types.set(address, args[0].type);
      // Changes from the console surface or another app arrive here via /xremote.
      if (!waiters && prev !== args[0].value) this.emit('param', { address, value: args[0].value, source: 'console' });
    }
  }

  /** Query one parameter. Resolves undefined on timeout (the X32 ignores unknown addresses). */
  get(address, timeout = 700, raw = false) {
    return new Promise((resolve) => {
      if (!this.sock) return resolve(undefined);
      const list = this.pending.get(address) || [];
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        const l = this.pending.get(address);
        if (l) {
          const i = l.indexOf(fin);
          if (i >= 0) l.splice(i, 1);
          if (!l.length) this.pending.delete(address);
        }
        resolve(undefined);
      }, timeout);
      const fin = (v) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(raw ? (Array.isArray(v) ? v : [v]) : v);
      };
      list.push(fin);
      this.pending.set(address, list);
      this.send(address);
    });
  }

  /** Query many addresses with bounded concurrency. Returns {address: value}. */
  async getMany(addresses, { useCache = false, concurrency = 24 } = {}) {
    const out = {};
    const todo = [];
    for (const a of addresses) {
      if (useCache && this.cache.has(a)) out[a] = this.cache.get(a);
      else todo.push(a);
    }
    let i = 0;
    const worker = async () => {
      while (i < todo.length) {
        const a = todo[i++];
        out[a] = await this.get(a);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
    return out;
  }

  async getCached(address) {
    if (this.cache.has(address)) return this.cache.get(address);
    return this.get(address);
  }

  /**
   * Set a parameter. type: 'f' | 'i' | 's'. Records the previous value so it can be undone.
   * Returns the previous value (undefined if unknown).
   */
  async set(address, value, type = 'f', { source = 'ui', log = true } = {}) {
    if (!this.connected) throw new Error('Not connected to an X32');
    const before = log ? await this.getCached(address) : this.cache.get(address);
    if (type === 'f') value = Math.min(1, Math.max(0, Number(value)));
    if (type === 'i') value = Math.round(Number(value));
    this.send(address, [{ type, value }]);
    this.cache.set(address, value);
    this.types.set(address, type);
    if (log && before !== undefined && before !== value) {
      const drag = source === 'ui' && type === 'f' ? this.#dragOn(address) : null;
      if (drag) {
        drag.after = value;
        drag.at = Date.now();
      } else {
        this.changeLog.push({ address, type, before, after: value, source, at: Date.now() });
        if (this.changeLog.length > 1000) this.changeLog.shift();
      }
    }
    this.emit('param', { address, value, source });
    return before;
  }

  /**
   * The log entry this move continues, if it does. Dragging a fader sends many
   * small moves; they count as one change, so one undo puts the fader back
   * where the drag began. (An EQ dot moves two addresses of its band at once.)
   */
  #dragOn(address) {
    for (let k = this.changeLog.length - 1; k >= 0; k--) {
      const c = this.changeLog[k];
      if (c.source !== 'ui' || c.type !== 'f' || Date.now() - c.at > DRAG_GAP_MS) return null;
      if (c.address === address) return c;
      if (!eqBandOf(address) || eqBandOf(c.address) !== eqBandOf(address)) return null;
    }
    return null;
  }

  /** Revert the last n logged changes (optionally only those made by `source`). */
  async undo(n = 1, source = null) {
    const reverted = [];
    for (let k = this.changeLog.length - 1; k >= 0 && reverted.length < n; k--) {
      const c = this.changeLog[k];
      if (source && c.source !== source) continue;
      this.changeLog.splice(k, 1);
      await this.set(c.address, c.before, c.type, { log: false, source: 'undo' });
      reverted.push(c);
      // The rest of the same EQ dot's drag goes with it.
      const band = c.source === 'ui' && eqBandOf(c.address);
      for (let p; band && (p = this.changeLog[k - 1]) && p.source === 'ui' && eqBandOf(p.address) === band && c.at - p.at < DRAG_GAP_MS; k--) {
        this.changeLog.splice(k - 1, 1);
        await this.set(p.address, p.before, p.type, { log: false, source: 'undo' });
      }
    }
    return reverted;
  }

  /** Broadcast /xinfo on the LAN and collect consoles that answer. */
  static async scan(timeout = 1200) {
    const sock = dgram.createSocket('udp4');
    const found = new Map();
    await new Promise((r) => sock.bind(0, r));
    sock.setBroadcast(true);
    sock.on('message', (buf, rinfo) => {
      const m = decode(buf);
      if (m?.address === '/xinfo') {
        const [ip, name, model, firmware] = m.args.map((a) => a.value);
        found.set(rinfo.address, { ip: ip || rinfo.address, name, model, firmware });
      }
    });
    const msg = encode('/xinfo');
    sock.send(msg, X32_PORT, '255.255.255.255');
    sock.send(msg, X32_PORT, '127.0.0.1'); // local simulator
    await new Promise((r) => setTimeout(r, timeout));
    sock.close();
    return [...found.values()];
  }
}
