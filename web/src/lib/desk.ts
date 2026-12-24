// The one place the app talks to the X32 Copilot server: a WebSocket, the desk's
// values, live meters, the selected channel and the chat with Claude.
// Components read it with useDesk(selector); meters bypass React entirely and
// drive motion values, so 15 meter updates a second cost no re-renders.

import { useSyncExternalStore } from "react";
import { motionValue, type MotionValue } from "motion/react";
import { toast } from "sonner";
import { pad2 } from "@shared/x32map.js";
import { analyzer } from "@/lib/audio";

export type Status = {
  connected: boolean;
  host?: string;
  port?: number;
  info?: { name?: string; model?: string; firmware?: string } | null;
  simulator?: boolean;
  model?: string;
  backend?: "plan" | "api" | "local";
};

export type StripData = {
  strip: string;
  name?: string;
  fader_db: number | "-inf";
  muted: boolean;
  pan?: string;
  trim_db?: number;
  hpf?: { on: boolean; freq_hz: number };
  eq?: { on: boolean; bands: { band: number; type: string; freq_hz: number; gain_db: number; q: number }[] };
  dynamics?: {
    on: boolean;
    mode?: string;
    threshold_db: number;
    ratio: number | string;
    attack_ms: number;
    release_ms: number;
    makeup_db?: number;
    knee?: number;
  };
  gate?: { on: boolean; threshold_db: number; range_db: number };
  sends?: { bus: number; bus_name?: string; level_db: number | "-inf"; on: boolean }[];
  meter_dbfs?: { peak: number; [k: string]: number };
};

export type ToolStep = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  state: "running" | "done" | "error";
  result?: string;
};
export type Part = { kind: "text"; text: string } | { kind: "tools"; steps: ToolStep[] };
export type ChatMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; parts: Part[]; error?: string; stopped?: boolean };

export type ConsoleFound = { name?: string; ip: string; model?: string; firmware?: string };

export type DeskState = {
  socket: "connecting" | "open" | "closed";
  status: Status;
  values: Record<string, number | string>;
  selected: string | null;
  detail: StripData | null;
  scan: ConsoleFound[] | null;
  scanning: boolean;
  flash: Record<string, number>;
  chat: {
    messages: ChatMessage[];
    busy: boolean;
    status: string | null;
    /** When text last arrived, for the "answering" state. */
    lastText: number;
    lastError: number;
  };
  audio: { running: boolean; label: string; channels: number; displayCh: number; source: string };
};

let state: DeskState = {
  socket: "connecting",
  status: { connected: false },
  values: {},
  selected: null,
  detail: null,
  scan: null,
  scanning: false,
  flash: {},
  chat: { messages: [], busy: false, status: null, lastText: 0, lastError: 0 },
  audio: { running: false, label: "", channels: 0, displayCh: 1, source: "" },
};

const listeners = new Set<() => void>();
function set(patch: Partial<DeskState> | ((s: DeskState) => Partial<DeskState>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
function setChat(patch: Partial<DeskState["chat"]> | ((c: DeskState["chat"]) => Partial<DeskState["chat"]>)) {
  set((s) => ({ chat: { ...s.chat, ...(typeof patch === "function" ? patch(s.chat) : patch) } }));
}
export const getDesk = () => state;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Read part of the store. The selector must return a primitive or a stored object. */
export function useDesk<T>(selector: (s: DeskState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

// ─────────────────────────────────────────────────────────── meters

/** Latest meter frame, dB per channel. Read by canvases in their own loops. */
export const meters: { in: number[]; bus: number[]; fxrtn: number[]; main: number[] } = {
  in: [],
  bus: [],
  fxrtn: [],
  main: [],
};
const meterValues = new Map<string, MotionValue<number>>();
const toPct = (db: number | undefined) =>
  db === undefined || !Number.isFinite(db) ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100));

/** A 0..100 motion value that follows a strip's meter ("ch1", "bus3", "fxrtn2", "main1"). */
export function meterValue(id: string) {
  let mv = meterValues.get(id);
  if (!mv) {
    mv = motionValue(0);
    meterValues.set(id, mv);
  }
  return mv;
}
function applyMeters(m: typeof meters) {
  Object.assign(meters, m);
  for (const [id, mv] of meterValues) {
    const k = /^(ch|bus|fxrtn|main)(\d+)$/.exec(id);
    if (!k) continue;
    const arr = k[1] === "ch" ? m.in : k[1] === "bus" ? m.bus : k[1] === "fxrtn" ? m.fxrtn : m.main;
    mv.set(toPct(arr?.[Number(k[2]) - 1]));
  }
}

// ─────────────────────────────────────────────────────────── socket

let ws: WebSocket | null = null;
let retry = 0;

export function send(obj: Record<string, unknown>) {
  if (ws?.readyState === 1) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

export function connectSocket() {
  if (ws) return;
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  const sock = new WebSocket(url);
  ws = sock;
  set({ socket: "connecting" });
  sock.onopen = () => {
    retry = 0;
    set({ socket: "open" });
  };
  sock.onmessage = (e) => onMessage(JSON.parse(e.data));
  sock.onclose = () => {
    ws = null;
    set((s) => ({
      socket: "closed",
      status: { ...s.status, connected: false },
      chat: s.chat.busy ? { ...s.chat, busy: false, status: null } : s.chat,
    }));
    setTimeout(connectSocket, Math.min(5000, 1000 + retry++ * 500));
  };
}

const stripOf = (address: string) => {
  const m = /^\/(ch|bus|fxrtn)\/(\d\d)\//.exec(address);
  return m ? `${m[1]}${Number(m[2])}` : null;
};

let detailTimer: ReturnType<typeof setTimeout> | undefined;
function refreshDetailSoon() {
  clearTimeout(detailTimer);
  detailTimer = setTimeout(() => state.selected && send({ type: "strip", strip: state.selected }), 200);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function onMessage(m: any) {
  switch (m.type) {
    case "status": {
      const status = { ...state.status, ...m } as Status & { type?: string };
      delete status.type;
      set({ status });
      break;
    }
    case "mixer":
      set((s) => ({ values: { ...s.values, ...m.values } }));
      syncBandMix();
      if (!state.selected) selectStrip("ch1");
      break;
    case "param": {
      set((s) => {
        const id = stripOf(m.address);
        return {
          values: { ...s.values, [m.address]: m.value },
          flash: id && m.source === "ai" ? { ...s.flash, [id]: Date.now() } : s.flash,
        };
      });
      analyzer.band?.updateParam(m.address, m.value);
      const id = stripOf(m.address);
      if (id && id === state.selected && !holdDetail) refreshDetailSoon();
      break;
    }
    case "meters":
      applyMeters(m);
      break;
    case "strip":
      if (m.purpose === "band") analyzer.band?.applyStrip(m.data);
      else if (m.data?.strip === state.selected && !holdDetail) set({ detail: m.data });
      break;
    case "scan_result":
      set({ scan: m.consoles, scanning: false });
      break;
    case "toast":
      if (m.level === "error") toast.error(m.text);
      else toast(m.text);
      break;
    case "chat_delta":
      chatDelta(m.text);
      break;
    case "chat_tool":
      chatTool(m);
      break;
    case "chat_status":
      if (m.text === "stopped") {
        setChat({ status: null });
        markStopped();
        toast("Stopped");
      } else setChat({ status: m.text });
      break;
    case "chat_error":
      chatError(m.message);
      break;
    case "chat_done":
      setChat({ busy: false, status: null });
      break;
    case "analysis_request":
      void handleAnalysis(m);
      break;
  }
}

// ─────────────────────────────────────────────────────────── desk actions

/** Set an OSC value on the desk, and show it here right away. */
export function setParam(address: string, value: number, argType: "f" | "i" = "f") {
  set((s) => ({ values: { ...s.values, [address]: value } }));
  send({ type: "set", address, value, argType });
}

/** While true, incoming detail refreshes are held back (an EQ handle is being dragged). */
let holdDetail = false;
export function holdDetailRefresh(on: boolean) {
  holdDetail = on;
  if (!on) refreshDetailSoon();
}
/** Change the shown detail locally (EQ drag) without asking the desk. */
export function patchDetail(fn: (d: StripData) => StripData) {
  if (state.detail) set({ detail: fn(state.detail) });
}

export function selectStrip(id: string) {
  set({ selected: id, detail: state.detail?.strip === id ? state.detail : null });
  send({ type: "strip", strip: id });
  const m = /^ch(\d+)$/.exec(id);
  if (m) {
    const n = Number(m[1]);
    if (analyzer.running && n <= analyzer.channelCount) analyzer.setDisplayChannel(n);
    else if (!analyzer.running) analyzer.displayCh = n;
    setAudio({ displayCh: analyzer.displayCh });
  }
}

export function connectTo(host: string) {
  send({ type: "connect", host });
}
export function startPracticeMode() {
  send({ type: "use_simulator" });
}
export function scanForDesks() {
  set({ scanning: true, scan: null });
  send({ type: "scan" });
}
export function undoLast() {
  send({ type: "undo", count: 1 });
}

// ─────────────────────────────────────────────────────────── chat

function lastAssistant(messages: ChatMessage[]) {
  const last = messages[messages.length - 1];
  return last && last.role === "assistant" ? last : null;
}
function updateAssistant(fn: (m: Extract<ChatMessage, { role: "assistant" }>) => Extract<ChatMessage, { role: "assistant" }>) {
  setChat((c) => {
    const msgs = c.messages.slice();
    const last = lastAssistant(msgs);
    if (last) msgs[msgs.length - 1] = fn(last);
    else msgs.push(fn({ role: "assistant", parts: [] }));
    return { messages: msgs };
  });
}

function chatDelta(text: string) {
  updateAssistant((m) => {
    const parts = m.parts.slice();
    const tail = parts[parts.length - 1];
    if (tail?.kind === "text") parts[parts.length - 1] = { kind: "text", text: tail.text + text };
    else {
      if (!text.trim()) return m;
      parts.push({ kind: "text", text: text.replace(/^\n+/, "") });
    }
    return { ...m, parts };
  });
  setChat({ status: null, lastText: Date.now() });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function chatTool(t: any) {
  const step: ToolStep = {
    id: t.id,
    name: String(t.name).replace(/^mcp__[^_]+__/, ""),
    input: t.input ?? {},
    state: t.state,
    result: t.result,
  };
  updateAssistant((m) => {
    let found = false;
    const parts = m.parts.map((p) => {
      if (p.kind !== "tools") return p;
      const steps = p.steps.map((s) => {
        if (s.id !== step.id) return s;
        found = true;
        return { ...s, ...step, input: Object.keys(step.input).length ? step.input : s.input };
      });
      return { kind: "tools" as const, steps };
    });
    if (!found) {
      const tail = parts[parts.length - 1];
      if (tail?.kind === "tools") parts[parts.length - 1] = { kind: "tools", steps: [...tail.steps, step] };
      else parts.push({ kind: "tools", steps: [step] });
    }
    return { ...m, parts };
  });
}

function chatError(message: string) {
  updateAssistant((m) => ({ ...m, error: message }));
  setChat({ lastError: Date.now() });
}
function markStopped() {
  updateAssistant((m) => ({
    ...m,
    stopped: true,
    parts: m.parts.map((p) =>
      p.kind === "tools"
        ? { kind: "tools", steps: p.steps.map((s) => (s.state === "running" ? { ...s, state: "error", result: "Stopped" } : s)) }
        : p,
    ),
  }));
}

export function sendChat(text: string) {
  const t = text.trim();
  if (!t || state.chat.busy) return;
  if (!send({ type: "chat", text: t, context: buildContext() })) {
    toast.error("The app server isn't reachable. Is it still running?");
    return;
  }
  setChat((c) => ({
    messages: [...c.messages, { role: "user", text: t }, { role: "assistant", parts: [] }],
    busy: true,
    status: "thinking...",
  }));
}
export function stopChat() {
  send({ type: "chat_stop" });
}
export function newChat() {
  send({ type: "chat_reset" });
  setChat({ messages: [], busy: false, status: null });
}

function buildContext() {
  const st = state.status;
  const lines: string[] = [];
  lines.push(
    st.connected
      ? `Console: connected (${st.simulator ? "built-in simulator with a virtual band on ch1-8" : `X32 at ${st.host}`}).`
      : "Console: NOT connected.",
  );
  if (state.detail)
    lines.push(`The user has ${state.detail.strip}${state.detail.name ? ` "${state.detail.name}"` : ""} selected in the app.`);
  lines.push(
    analyzer.running
      ? `Analyzer: running on "${analyzer.deviceLabel}", ${analyzer.channelCount} channel(s) available, showing channel ${analyzer.displayCh}. Tap: ${analyzer.tapNote}.`
      : "Analyzer: not running (analyze_audio will not work until the user presses Start listening in the Listen & tune panel).",
  );
  lines.push(`Tuner reference: A4 = ${analyzer.a4} Hz.`);
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────── audio

export function setAudio(patch: Partial<DeskState["audio"]>) {
  set((s) => ({ audio: { ...s.audio, ...patch } }));
}

export function syncBandMix() {
  if (!analyzer.band) return;
  for (let c = 1; c <= 8; c++) {
    for (const p of ["mix/fader", "mix/on", "mix/pan"]) {
      const a = `/ch/${pad2(c)}/${p}`;
      if (state.values[a] !== undefined) analyzer.band.updateParam(a, state.values[a]);
    }
  }
}

export function loadBandStrips() {
  for (let c = 1; c <= 8; c++) send({ type: "strip", strip: `ch${c}`, purpose: "band" });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleAnalysis(m: any) {
  if (!analyzer.running) {
    send({ type: "analysis_result", id: m.id, result: null });
    return;
  }
  const names: Record<number, string> = {};
  for (let c = 1; c <= 32; c++) names[c] = String(state.values[`/ch/${pad2(c)}/config/name`] ?? "");
  try {
    const channels = await analyzer.snapshot(m.channels, m.seconds, names);
    send({
      type: "analysis_result",
      id: m.id,
      result: { source: analyzer.deviceLabel, tap: analyzer.tapNote, seconds: m.seconds, channels },
    });
  } catch (err) {
    send({ type: "analysis_result", id: m.id, result: { error: (err as Error).message } });
  }
}

/** A channel's name from the desk, if it has one. */
export function channelName(values: DeskState["values"], strip: string) {
  const m = /^(ch|bus|fxrtn)(\d+)$/.exec(strip);
  if (!m) return "";
  return String(values[`/${m[1]}/${pad2(Number(m[2]))}/config/name`] ?? "");
}

/** Who answers in the chat: "Claude", or "Local AI" when a model runs on this computer. */
export function useAiName(): string {
  return useDesk((s) => (s.status.backend === "local" ? "Local AI" : "Claude"));
}
