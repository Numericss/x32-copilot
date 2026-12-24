// API-key chat backend (X32_BACKEND=api): Claude + the X32 tools, as a streaming
// manual tool-use loop on the Messages API.
// The same loop runs a local model (X32_BACKEND=local) through Ollama, which
// accepts Messages API requests: no Claude-only options, no Anthropic credentials.
// The loop is hand-written (not the SDK tool runner) so every tool call can be
// shown live in the UI and a running turn can be stopped from the browser.

import Anthropic from '@anthropic-ai/sdk';
import { TOOL_DEFINITIONS } from './tools.js';
import { SYSTEM_PROMPT } from './prompt.js';

const MODEL = process.env.X32_MODEL || 'claude-sonnet-5-5';
const EFFORT = process.env.X32_EFFORT || 'medium';
const USE_FALLBACKS = process.env.X32_FALLBACKS !== 'off';
const MAX_STEPS = 30; // tool round-trips per user message

/** The local model: Ollama on this computer unless X32_LOCAL_URL says otherwise. */
export const LOCAL_URL = (process.env.X32_LOCAL_URL || 'http://localhost:11434').replace(/\/+$/, '');
export const LOCAL_MODEL = process.env.X32_LOCAL_MODEL || 'gpt-oss:20b';
// `eager_input_streaming` is a Claude API option; local servers don't know it.
// For a local model: no eager_input_streaming (Ollama doesn't take it), and no
// allow_large_change, since the server ignores it in local mode (the 6 dB limit
// on a single raise always applies there).
const LOCAL_TOOLS = TOOL_DEFINITIONS.map(({ eager_input_streaming, input_schema, ...tool }) => {
  const { allow_large_change, ...properties } = input_schema.properties ?? {};
  return { ...tool, input_schema: { ...input_schema, properties } };
});

/** Before the final `fallback` block, drop blocks the API will not accept back. */
function echoableContent(content) {
  let last = -1;
  content.forEach((b, i) => {
    if (b.type === 'fallback') last = i;
  });
  if (last < 0) return content;
  return content.filter((b, i) => i >= last || b.type === 'text' || b.type === 'fallback');
}

export class ChatSession {
  /**
   * @param {object} o
   * @param {(name:string, input:any) => Promise<{ok:boolean, text:string}>} o.runTool
   * @param {(msg:object) => void} o.emit  sends an event to the browser
   * @param {boolean} [o.local]  run a local model through Ollama instead of Claude
   */
  constructor({ runTool, emit, local = false }) {
    this.runTool = runTool;
    this.emit = emit;
    this.local = local;
    this.messages = [];
    this.busy = false;
    this.abort = null;
    this.client = null;
  }

  reset() {
    this.stop();
    this.messages = [];
  }

  stop() {
    this.abort?.abort();
  }

  async ask(text, context = '') {
    if (this.busy) {
      this.emit({ type: 'chat_error', message: 'Still working on the last message. Press Stop first.' });
      return;
    }
    this.busy = true;
    const startLen = this.messages.length;
    const content = context ? `<mixer_context>\n${context}\n</mixer_context>\n\n${text}` : text;
    this.messages.push({ role: 'user', content });
    this.abort = new AbortController();
    let appendedAssistant = false;
    let retries = 0;

    try {
      // Local: a placeholder key and no bearer token, so the Anthropic
      // credentials on this computer are never sent to the local server.
      this.client ??= this.local
        ? new Anthropic({ baseURL: LOCAL_URL, apiKey: 'ollama', authToken: null, maxRetries: 0 })
        : new Anthropic();
      for (let step = 0; step < MAX_STEPS; step++) {
        let stream;
        if (this.local) {
          const params = {
            model: LOCAL_MODEL,
            max_tokens: 8192,
            system: SYSTEM_PROMPT,
            tools: LOCAL_TOOLS,
            messages: this.messages,
          };
          stream = this.client.messages.stream(params, { signal: this.abort.signal });
        } else {
          const params = {
            model: MODEL,
            max_tokens: 64000,
            system: SYSTEM_PROMPT,
            tools: TOOL_DEFINITIONS,
            messages: this.messages,
            output_config: { effort: EFFORT },
            cache_control: { type: 'ephemeral' },
          };
          if (USE_FALLBACKS) {
            params.betas = ['server-side-fallback-2026-07-01'];
            params.fallbacks = 'default';
          }
          stream = this.client.beta.messages.stream(params, { signal: this.abort.signal });
        }
        stream.on('text', (delta) => this.emit({ type: 'chat_delta', text: delta }));
        stream.on('streamEvent', (ev) => {
          if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use')
            this.emit({ type: 'chat_status', text: `using ${ev.content_block.name}...` });
          if (ev.type === 'content_block_start' && ev.content_block.type === 'thinking')
            this.emit({ type: 'chat_status', text: 'thinking...' });
        });

        let message;
        try {
          message = await stream.finalMessage();
          retries = 0;
        } catch (err) {
          // Unparseable streamed tool input or a dropped connection: re-issue the turn.
          if (err instanceof Anthropic.APIError || this.abort.signal.aborted || retries++ >= 2) throw err;
          this.emit({ type: 'chat_status', text: 'connection hiccup, retrying...' });
          continue;
        }

        if (message.stop_reason === 'refusal') {
          this.emit({ type: 'chat_delta', text: '\n(The model declined to continue this request.)' });
          if (!appendedAssistant) this.messages.length = startLen;
          break;
        }

        const toolUses = message.content.filter((b) => b.type === 'tool_use');
        if (toolUses.length && message.stop_reason === 'max_tokens') throw new Error('The reply was cut off (max_tokens) in the middle of a tool call.');

        const echoed = echoableContent(message.content);
        this.messages.push({ role: 'assistant', content: echoed });
        appendedAssistant = true;

        const runnable = echoed.filter((b) => b.type === 'tool_use');
        if (message.stop_reason === 'pause_turn') continue;
        if (!runnable.length) break;

        const results = [];
        for (const tu of runnable) {
          this.emit({ type: 'chat_tool', id: tu.id, name: tu.name, input: tu.input, state: 'running' });
          const r = await this.runTool(tu.name, tu.input);
          this.emit({ type: 'chat_tool', id: tu.id, name: tu.name, input: tu.input, state: r.ok ? 'done' : 'error', result: r.text });
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: r.text, ...(r.ok ? {} : { is_error: true }) });
        }
        this.messages.push({ role: 'user', content: results });
        if (this.abort.signal.aborted) break;
        this.emit({ type: 'chat_delta', text: '\n' });
      }
    } catch (err) {
      if (!appendedAssistant) this.messages.length = startLen;
      if (this.abort.signal.aborted || err instanceof Anthropic.APIUserAbortError) {
        this.emit({ type: 'chat_status', text: 'stopped' });
      } else {
        this.emit({ type: 'chat_error', message: this.local ? describeLocalError(err) : describeError(err) });
      }
    } finally {
      this.busy = false;
      this.abort = null;
      this.emit({ type: 'chat_done' });
    }
  }
}

function describeLocalError(err) {
  const msg = err?.error?.error?.message || err?.error?.message || err?.message || String(err);
  if (err instanceof Anthropic.APIConnectionError)
    return `Can't reach Ollama at ${LOCAL_URL}. Open the Ollama app (or run \`ollama serve\` in a terminal), then try again.`;
  if (/model/i.test(msg) && /not found|pull/i.test(msg))
    return `Ollama doesn't have ${LOCAL_MODEL} yet. Download it in a terminal with \`ollama pull ${LOCAL_MODEL}\`, then try again.`;
  if (err instanceof Anthropic.NotFoundError)
    return `The server at ${LOCAL_URL} doesn't accept this kind of request. Update Ollama (version 0.14 or newer), then try again.`;
  if (/does not support tools|tools? (are|is) not supported/i.test(msg))
    return `${LOCAL_MODEL} can't use tools, so it can't work the desk. Set X32_LOCAL_MODEL to a model that can, such as gpt-oss:20b.`;
  if (err instanceof Anthropic.APIError) return `The local model stopped with an error${err.status ? ` (${err.status})` : ''}: ${msg}`;
  return msg;
}

function describeError(err) {
  const signIn = 'Sign in with `ant auth login` (or put ANTHROPIC_API_KEY in a .env file), then restart the app.';
  if (err instanceof Anthropic.AuthenticationError) return `Claude rejected the credentials. ${signIn}`;
  if (err instanceof Anthropic.PermissionDeniedError) return `This Anthropic account cannot use ${MODEL}: ${err.message}`;
  if (err instanceof Anthropic.RateLimitError) return 'Rate limited by the Claude API; wait a few seconds and try again.';
  if (err instanceof Anthropic.BadRequestError) return `Claude API rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Cannot reach the Claude API. Check the internet connection.';
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status ?? ''}: ${err.message}`;
  if (/api.?key|credential|auth/i.test(err?.message || '')) return `No Claude credentials found. ${signIn}`;
  return err?.message || String(err);
}
