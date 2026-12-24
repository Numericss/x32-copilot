// X32 Copilot server: serves the web app, bridges the browser to the console
// (WebSocket <-> OSC/UDP) and runs the Claude chat sessions.
//
//   npm start            connect to a real console (X32_HOST in .env, or from the UI)
//   npm run sim          start the built-in simulator and connect to it

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { X32Client } from './x32client.js';
import { startMockX32 } from './mock-x32.js';
import { createToolRunner, MeterTracker, readStrip, isBlockedAddress } from './tools.js';
import { ChatSession as ApiChatSession, LOCAL_MODEL, LOCAL_URL } from './agent.js';
import { PlanChatSession } from './agent-plan.js';
import { pad2, linToDb, X32_PORT } from '../shared/x32map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// The React app, built by `npm run build` (Vite) into dist/.
const PUBLIC = path.resolve(here, '../dist');
const HTTP_PORT = Number(process.env.PORT) || 8032;
const BIND = process.env.BIND || '127.0.0.1';
const SIM = process.argv.includes('--sim') || process.env.X32_SIM === '1';
// Chat backend: 'plan' (default) uses your Claude subscription through Claude Code;
// 'api' uses an API key or `ant auth login` on the Claude API; 'local' runs a
// model on this computer through Ollama.
const BACKEND = ((b) => (b === 'api' || b === 'local' ? b : 'plan'))((process.env.X32_BACKEND || 'plan').toLowerCase());
const CHAT_MODEL = BACKEND === 'local' ? LOCAL_MODEL : process.env.X32_MODEL || 'claude-sonnet-5-5';

const x32 = new X32Client();
const meters = new MeterTracker(x32);
const snapshots = new Map();
let simulator = null;

// ------------------------------------------------------------------ HTTP
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};
const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>X32 Copilot</title>
<body style="font:16px system-ui;background:#0d0f12;color:#e8eaed;padding:40px">
<h1>X32 Copilot isn't built yet</h1><p>Run <code>npm start</code> (it builds the app first), or <code>npm run build</code>, then reload.</p>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.resolve(PUBLIC, '.' + p);
    if (!file.startsWith(PUBLIC + path.sep)) throw new Error('outside');
    const body = await fs.readFile(file);
    // Built assets have content hashes in their names, so they can be cached for good.
    const cache = p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': cache });
    res.end(body);
  } catch {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' });
      res.end(NOT_BUILT);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
});

// ------------------------------------------------------------------ WebSocket
const wss = new WebSocketServer({ server, path: '/ws' });
const sendJson = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
const broadcast = (obj) => wss.clients.forEach((ws) => sendJson(ws, obj));

function statusMsg() {
  return { type: 'status', ...x32.status(), simulator: Boolean(simulator && x32.host === simulator.host && x32.port === simulator.port), model: CHAT_MODEL, backend: BACKEND };
}

/** Values the mixer view needs: names, faders, mutes, colours. */
async function mixerState() {
  const addrs = [];
  for (let c = 1; c <= 32; c++) addrs.push(`/ch/${pad2(c)}/config/name`, `/ch/${pad2(c)}/mix/fader`, `/ch/${pad2(c)}/mix/on`, `/ch/${pad2(c)}/config/color`, `/ch/${pad2(c)}/mix/pan`);
  for (let b = 1; b <= 16; b++) addrs.push(`/bus/${pad2(b)}/config/name`, `/bus/${pad2(b)}/mix/fader`, `/bus/${pad2(b)}/mix/on`);
  for (let r = 1; r <= 8; r++) addrs.push(`/fxrtn/${pad2(r)}/config/name`, `/fxrtn/${pad2(r)}/mix/fader`, `/fxrtn/${pad2(r)}/mix/on`);
  addrs.push('/main/st/mix/fader', '/main/st/mix/on');
  return x32.getMany(addrs);
}

x32.on('status', () => broadcast(statusMsg()));
x32.on('param', (p) => broadcast({ type: 'param', ...p }));

let lastMeterSend = 0;
x32.on('meters', (m) => {
  const now = Date.now();
  if (now - lastMeterSend < 66) return; // ~15 fps to the browser
  lastMeterSend = now;
  const db = (arr) => (arr || []).map((v) => Math.max(-90, Math.round(linToDb(v) * 10) / 10));
  broadcast({ type: 'meters', in: db(m.in), bus: db(m.bus), fxrtn: db(m.fxrtn), main: db(m.main) });
});

wss.on('connection', (ws) => {
  let reqId = 0;
  const pendingAnalysis = new Map();

  // analyze_audio is answered by this browser tab's Web Audio analyzer.
  const analyze = ({ channels, seconds }) =>
    new Promise((resolve) => {
      const id = ++reqId;
      const t = setTimeout(() => {
        pendingAnalysis.delete(id);
        resolve(null);
      }, seconds * 1000 + 6000);
      pendingAnalysis.set(id, (r) => {
        clearTimeout(t);
        resolve(r);
      });
      sendJson(ws, { type: 'analysis_request', id, channels, seconds });
    });

  const runTool = createToolRunner({ x32, meters, snapshots, analyze, allowLargeChanges: BACKEND !== 'local' });
  const Session = BACKEND === 'plan' ? PlanChatSession : ApiChatSession;
  const chat = new Session({ runTool, emit: (m) => sendJson(ws, m), local: BACKEND === 'local' });

  sendJson(ws, statusMsg());
  if (x32.connected) mixerState().then((values) => sendJson(ws, { type: 'mixer', values }));

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    try {
      switch (msg.type) {
        case 'connect': {
          const host = String(msg.host || '').trim();
          if (!host) return;
          sendJson(ws, { type: 'toast', text: `Connecting to ${host}...` });
          await x32.connect(host, Number(msg.port) || X32_PORT);
          broadcast(statusMsg());
          broadcast({ type: 'mixer', values: await mixerState() });
          break;
        }
        case 'use_simulator': {
          await ensureSimulator();
          await x32.connect(simulator.host, simulator.port);
          broadcast(statusMsg());
          broadcast({ type: 'mixer', values: await mixerState() });
          break;
        }
        case 'scan':
          sendJson(ws, { type: 'scan_result', consoles: await X32Client.scan() });
          break;
        case 'mixer':
          if (x32.connected) sendJson(ws, { type: 'mixer', values: await mixerState() });
          break;
        case 'set': {
          const a = String(msg.address || '');
          if (!/^\/[A-Za-z0-9_/.-]+$/.test(a) || isBlockedAddress(a)) throw new Error(`Not allowed: ${a}`);
          await x32.set(a, msg.value, ['f', 'i', 's'].includes(msg.argType) ? msg.argType : 'f', { source: 'ui' });
          break;
        }
        case 'strip':
          sendJson(ws, { type: 'strip', purpose: msg.purpose || 'detail', data: await readStrip(x32, meters, msg.strip, { sends: msg.purpose !== 'band' }) });
          break;
        case 'undo': {
          const done = await x32.undo(Number(msg.count) || 1);
          sendJson(ws, { type: 'toast', text: done.length ? done.length === 1 ? 'Undid the last change' : `Undid the last ${done.length} changes` : 'Nothing to undo' });
          break;
        }
        case 'chat':
          chat.ask(String(msg.text || '').slice(0, 4000), String(msg.context || '').slice(0, 2000));
          break;
        case 'chat_stop':
          chat.stop();
          break;
        case 'chat_reset':
          chat.reset();
          break;
        case 'analysis_result': {
          const fin = pendingAnalysis.get(msg.id);
          if (fin) {
            pendingAnalysis.delete(msg.id);
            fin(msg.result ?? null);
          }
          break;
        }
      }
    } catch (err) {
      sendJson(ws, { type: 'toast', level: 'error', text: err.message });
    }
  });

  ws.on('close', () => (chat.close ? chat.close() : chat.stop()));
});

// ------------------------------------------------------------------ startup
async function ensureSimulator() {
  if (simulator) return simulator;
  for (const port of [X32_PORT, X32_PORT + 100, X32_PORT + 200]) {
    try {
      simulator = await startMockX32({ host: '127.0.0.1', port, quiet: true });
      console.log(`Simulator running on 127.0.0.1:${port}`);
      return simulator;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error('Could not start the simulator (ports in use).');
}

server.listen(HTTP_PORT, BIND, async () => {
  const shown = BIND === '0.0.0.0' ? 'localhost' : BIND;
  console.log(`X32 Copilot: open http://${shown}:${HTTP_PORT}`);
  console.log(
    BACKEND === 'local'
      ? `Chat: local model ${LOCAL_MODEL} through Ollama at ${LOCAL_URL}.`
      : BACKEND === 'api'
        ? 'Chat: Claude API (API key or ant auth login).'
        : 'Chat: your Claude plan, through Claude Code (set X32_BACKEND=api to use an API key, or local to run a model on this computer).',
  );
  if (BIND === '0.0.0.0') console.log('Listening on all interfaces: anyone on this network can open the app and control the console.');
  try {
    if (SIM) {
      await ensureSimulator();
      await x32.connect(simulator.host, simulator.port);
      console.log('Connected to the simulator.');
    } else if (process.env.X32_HOST) {
      await x32.connect(process.env.X32_HOST, Number(process.env.X32_PORT) || X32_PORT);
      console.log(`Connected to X32 at ${process.env.X32_HOST} (${x32.info?.model} firmware ${x32.info?.firmware}).`);
    } else {
      console.log('No console yet: enter its IP in the app, or press "Find desk".');
    }
  } catch (err) {
    console.log(`Console connection failed: ${err.message}`);
  }
});
