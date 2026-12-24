// Claude-plan chat backend (the default, X32_BACKEND=plan).
//
// Runs the chat on the user's Claude subscription (Pro, Max, Team...) through the
// Claude Agent SDK, which drives the Claude Code that is signed in on this
// computer, so usage counts against the plan's limits instead of an API key.
// The X32 tools run inside this process as an in-process MCP server; Claude
// Code's own tools (files, shell, web) are switched off.
//
// One Claude Code process per browser tab is kept alive for the whole
// conversation (streaming input), so only the first message pays its startup.

import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { TOOL_SPECS } from './tools.js';
import { SYSTEM_PROMPT } from './prompt.js';

const MODEL = process.env.X32_MODEL || 'claude-sonnet-5-5';
const EFFORT = process.env.X32_EFFORT || 'medium';
const MAX_STEPS = 30; // tool calls per user message
const SERVER = 'x32';
const PREFIX = `mcp__${SERVER}__`;
const ALLOWED_TOOLS = TOOL_SPECS.map((t) => PREFIX + t.name);
const shortName = (name) => (name?.startsWith(PREFIX) ? name.slice(PREFIX.length) : name);

/** Environment for the Claude Code process. */
function childEnv() {
  const env = { ...process.env };
  // An API key in the environment would take precedence over the plan login and
  // bill the API instead; this backend is for the plan, so leave it out.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  // Started from inside a Claude Code session (for example its preview pane):
  // drop that session's own variables so the chat runs as a client of its own.
  if (env.CLAUDECODE) {
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_') || k === 'ANTHROPIC_BASE_URL') delete env[k];
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'x32-copilot/0.1.0';
  return env;
}

/** Async queue of user messages fed to the long-running query. */
class Inbox {
  constructor() {
    this.items = [];
    this.waiter = null;
    this.closed = false;
  }
  push(item) {
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w({ value: item, done: false });
    } else this.items.push(item);
  }
  close() {
    this.closed = true;
    if (this.waiter) {
      this.waiter({ value: undefined, done: true });
      this.waiter = null;
    }
  }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => (this.waiter = resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

export class PlanChatSession {
  /**
   * @param {object} o
   * @param {(name:string, input:any) => Promise<{ok:boolean, text:string}>} o.runTool
   * @param {(msg:object) => void} o.emit  sends an event to the browser
   */
  constructor({ runTool, emit }) {
    this.runTool = runTool;
    this.emit = emit;
    this.busy = false;
    this.q = null;
    this.inbox = null;
    this.turn = null;
  }

  makeServer() {
    return createSdkMcpServer({
      name: SERVER,
      version: '0.1.0',
      alwaysLoad: true,
      tools: TOOL_SPECS.map((t) =>
        tool(t.name, t.description, t.schema.shape, async (args) => {
          const r = await this.runTool(t.name, args ?? {});
          return { content: [{ type: 'text', text: r.text }], ...(r.ok ? {} : { isError: true }) };
        }),
      ),
    });
  }

  start() {
    this.inbox = new Inbox();
    const q = query({
      prompt: this.inbox,
      options: {
        model: MODEL,
        effort: EFFORT,
        systemPrompt: SYSTEM_PROMPT,
        tools: [], // no files, shell or web: only the X32 tools below
        mcpServers: { [SERVER]: this.makeServer() },
        strictMcpConfig: true,
        allowedTools: ALLOWED_TOOLS,
        permissionMode: 'dontAsk', // anything not in allowedTools is refused
        settingSources: [], // ignore the user's Claude Code settings, hooks, CLAUDE.md and plugins
        skills: [],
        persistSession: false, // keep these chats out of Claude Code's history
        includePartialMessages: true,
        env: childEnv(),
      },
    });
    this.q = q;
    this.pump(q);
  }

  async pump(q) {
    let failure = null;
    try {
      for await (const m of q) this.onMessage(m);
    } catch (err) {
      failure = err;
    } finally {
      if (this.q === q) {
        this.q = null;
        this.inbox = null;
      }
      if (this.turn) this.finish({ error: failure || new Error('Claude Code stopped unexpectedly.') });
    }
  }

  onMessage(m) {
    const t = this.turn;
    if (!t || m.parent_tool_use_id) return;

    if (m.type === 'stream_event') {
      const ev = m.event;
      if (ev.type === 'content_block_start') {
        const kind = ev.content_block?.type;
        if (kind === 'tool_use') this.emit({ type: 'chat_status', text: `using ${shortName(ev.content_block.name)}...` });
        else if (kind === 'thinking') this.emit({ type: 'chat_status', text: 'thinking...' });
        else if (kind === 'text' && t.needNewline) {
          this.emit({ type: 'chat_delta', text: '\n' });
          t.needNewline = false;
        }
      } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        this.emit({ type: 'chat_delta', text: ev.delta.text });
      }
      return;
    }

    if (m.type === 'assistant') {
      if (m.error) {
        t.errorCode = m.error;
        t.errorText = textOf(m.message?.content);
        return;
      }
      for (const b of m.message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        t.tools.set(b.id, { name: shortName(b.name), input: b.input });
        this.emit({ type: 'chat_tool', id: b.id, name: shortName(b.name), input: b.input, state: 'running' });
        if (++t.steps > MAX_STEPS && !t.limitHit) {
          t.limitHit = true;
          this.q?.interrupt().catch(() => {});
        }
      }
      return;
    }

    if (m.type === 'user') {
      const content = Array.isArray(m.message?.content) ? m.message.content : [];
      for (const b of content) {
        if (b.type !== 'tool_result') continue;
        const call = t.tools.get(b.tool_use_id) ?? { name: 'tool', input: {} };
        this.emit({ type: 'chat_tool', id: b.tool_use_id, name: call.name, input: call.input, state: b.is_error ? 'error' : 'done', result: textOf(b.content) });
        t.needNewline = true;
      }
      return;
    }

    if (m.type === 'result') this.finish({ result: m });
  }

  finish({ result, error }) {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    this.busy = false;
    if (t.limitHit) {
      this.emit({ type: 'chat_error', message: `Stopped after ${MAX_STEPS} tool calls in one reply. Ask again with a narrower request.` });
    } else if (t.stopped) {
      this.emit({ type: 'chat_status', text: 'stopped' });
    } else if (error) {
      this.emit({ type: 'chat_error', message: describePlanError(null, error.message || String(error)) });
    } else if (t.errorCode || result.is_error || result.subtype !== 'success') {
      const text = t.errorText || (result.subtype === 'success' ? result.result : result.errors?.join('; '));
      this.emit({ type: 'chat_error', message: describePlanError(t.errorCode, text) });
      // Start a fresh Claude Code next time, e.g. after the user signs in.
      if (t.errorCode === 'authentication_failed' || /log ?in/i.test(text || '')) this.close();
    }
    this.emit({ type: 'chat_done' });
    t.resolve();
  }

  async ask(text, context = '') {
    if (this.busy) {
      this.emit({ type: 'chat_error', message: 'Still working on the last message. Press Stop first.' });
      return;
    }
    this.busy = true;
    const done = new Promise((resolve) => {
      this.turn = { resolve, tools: new Map(), steps: 0, needNewline: false, errorCode: null, errorText: '', stopped: false, limitHit: false };
    });
    try {
      if (!this.q) {
        this.emit({ type: 'chat_status', text: 'starting Claude...' });
        this.start();
      }
      const content = context ? `<mixer_context>\n${context}\n</mixer_context>\n\n${text}` : text;
      this.inbox.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null });
    } catch (err) {
      this.finish({ error: err });
    }
    await done;
  }

  stop() {
    if (!this.turn) return;
    this.turn.stopped = true;
    this.q?.interrupt().catch(() => {});
  }

  /** Forget the conversation (the next message starts a new Claude Code session). */
  reset() {
    if (this.turn) this.turn.stopped = true;
    this.close();
  }

  close() {
    const q = this.q;
    this.q = null;
    this.inbox?.close();
    this.inbox = null;
    try {
      q?.close();
    } catch {}
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

function describePlanError(code, text = '') {
  const t = String(text || '').trim();
  const signIn = 'Sign in to Claude Code with your Claude account: in a terminal run `claude`, type `/login` and pick your Claude subscription. Then send the message again.';
  if (code === 'authentication_failed' || /not logged in|please run \/login|invalid.*(token|credential)|oauth/i.test(t)) return `Claude Code isn't signed in to a Claude plan on this computer. ${signIn}`;
  if (code === 'rate_limit' || /usage limit|rate limit/i.test(t)) return `You've hit your Claude plan's usage limit for now.${t ? ` ${t}` : ''}`;
  if (code === 'billing_error') return `Your Claude account has a billing problem.${t ? ` ${t}` : ''}`;
  if (code === 'model_not_found' || /model/i.test(t) && /not (found|available|supported)/i.test(t)) return `Your plan can't use ${MODEL} here.${t ? ` ${t}` : ''} Set X32_MODEL to another model and restart.`;
  if (code === 'overloaded' || code === 'server_error') return 'Claude is busy or had a server error. Try again in a moment.';
  if (/ENOENT|spawn|executable/i.test(t)) return `Couldn't start Claude Code from the Agent SDK (${t}). Run npm install again.`;
  return t || `Claude error (${code || 'unknown'}).`;
}
