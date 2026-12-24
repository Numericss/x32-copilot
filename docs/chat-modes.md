# Choosing who runs the chat

Set the mode in `.env`, then restart the app. The label in the chat box shows which model is answering.

## Claude plan (the default)

The chat runs on your Claude subscription through Claude Code, and counts toward your plan's limits. You don't need an API key.

If Claude Code isn't signed in, run `claude` in a terminal and type `/login`.

The default model is Claude Sonnet 5.5. For harder judgement calls, use Opus, which reaches your limits sooner:

```
X32_MODEL=claude-opus-5-5
```

In this mode the app ignores any `ANTHROPIC_API_KEY`, so a chat never bills an API account by surprise. Claude can only use the X32 tools: Claude Code's own tools (files, terminal, web), settings, hooks and plugins are switched off. These chats are not saved to Claude Code's history.

## Claude API

The chat is billed by use to a Claude Console account, which is separate from a Claude subscription.

```
X32_BACKEND=api
```

Sign in with your browser, using Anthropic's command-line tool:

```bash
brew install anthropics/tap/ant
```

```bash
ant auth login
```

Or create an API key in the Claude Console and add it to `.env` as `ANTHROPIC_API_KEY`. Never paste a key into the chat.

If Claude declines a request, this mode can retry it on another model. `X32_FALLBACKS=off` turns that off.

## Local: a model on your own computer

The chat runs through [Ollama](https://ollama.com). It needs no Claude account, and the chat stays on your computer.

Expect cruder mixing choices than Claude's, so try it in practice mode first. In our test on a MacBook Pro (M4 Pro, 24 GB), `gpt-oss:20b` answered simple requests in 2 to 15 seconds and took about half a minute to listen and fix something. It used about 12 GB of memory while running.

1. Install [Ollama](https://ollama.com/download) 0.14 or newer and open it.

2. Download the model (about 13 GB):

   ```bash
   ollama pull gpt-oss:20b
   ```

3. Make a copy with a bigger memory. Ollama's default can be too small for the desk's tools and instructions. The copy shares the download, so it takes no extra space.

   ```bash
   printf 'FROM gpt-oss:20b\nPARAMETER num_ctx 32768\n' > /tmp/x32.Modelfile
   ```

   ```bash
   ollama create gpt-oss:20b-32k -f /tmp/x32.Modelfile
   ```

4. Add this to `.env` and restart the app:

   ```
   X32_BACKEND=local
   X32_LOCAL_MODEL=gpt-oss:20b-32k
   ```

Ollama has to be open while you chat. Your Claude sign-in is never sent to it. To go back to Claude, set `X32_BACKEND=plan`.
