# X32 Copilot

[![CI](https://github.com/Numericss/x32-copilot/actions/workflows/ci.yml/badge.svg)](https://github.com/Numericss/x32-copilot/actions/workflows/ci.yml)

**Chat with your Behringer X32.** Say "the vocal sounds harsh", "is anyone out of tune?" or "bring the kick up 2 dB". Claude reads the desk, listens to the band, and moves the faders, EQ, dynamics and effects for you.

![X32 Copilot in practice mode: the mixer and EQ on the left, and on the right a chat where Claude found an out-of-tune guitar and raised a buried lead vocal](docs/images/overview.jpg)

## What it does

- **Mixes by chat.** Faders, mutes, pan, EQ, low cut, compressor, gate, sends and effects, by typing or talking. Every change can be undone.
- **Listens before it changes things.** It measures several channels at once, finds mud, rumble, harshness or a buried vocal, and listens again after a change.
- **Checks tuning.** It tells you who is sharp or flat, and by how many cents. The X32 has no pitch correction, so the player still has to retune.
- **Shows the desk live.** Faders, meters and channel settings in plain words, in step with the console.
- **Fits a phone or tablet.** Chat, mixer and tuner each get their own screen. See `BIND` under [Settings](#settings) to open it from one.
- **Has a practice mode.** A pretend desk with an 8-piece band, so you can try everything without a console.

![The Listen and tune panel showing the guitar's spectrum and a tuner reading flat](docs/images/listen-and-tune.jpg)

## Try it in 3 steps

You need [Node.js](https://nodejs.org) 22.12 or newer. For the chat, you also need [Claude Code](https://code.claude.com/docs) installed and signed in with your Claude account.

1. Get the code:

   ```bash
   git clone https://github.com/Numericss/x32-copilot.git
   ```

   ```bash
   cd x32-copilot
   ```

2. Install it:

   ```bash
   npm install
   ```

3. Start practice mode:

   ```bash
   npm run sim
   ```

Open <http://localhost:8032> in Chrome or Edge. Press **Start listening**, then ask "Listen to the band and fix the biggest problem".

## Connect your X32

1. Put the computer on the same network as the desk.
2. Start the app:

   ```bash
   npm start
   ```

3. Open <http://localhost:8032>, click **Desk** at the top and type the desk's IP address, or press **Find desk**. On the X32 the address is under **SETUP > Network**.

To let the app hear the band, run a USB cable from the card on the back of the X32 straight to the computer. The full guide, with fixes for common problems, is in [Connecting your X32](docs/connecting.md).

## Choose who runs the chat

| Mode | What you need | Good to know |
|---|---|---|
| **Claude plan** (default) | A Claude subscription, with Claude Code signed in | Counts toward your plan's limits. No API key |
| **Claude API** | A Claude Console account | Billed by use |
| **Local** | [Ollama](https://ollama.com) and about 13 GB for the model | Works without internet, but makes cruder mixing choices |

Setup for each one is in [Choosing who runs the chat](docs/chat-modes.md).

## Safety

This app can change a live desk, so try new things in practice mode first.

**Enforced in the code**, whatever the AI tries:

- No single step raises a fader, send, trim, EQ boost or compressor makeup by more than 6 dB, unless you asked for a big change. In local mode there is no exception.
- Routing, outputs, phantom power, preamp gain and scenes (load, save, delete) are off limits.
- An unclear level request ("set it to" and "move it by" together) is refused, and nothing changes.

**Told to the AI**, but not locked: it only unmutes a channel, moves the main fader or swaps an effect when you ask.

These limits are for the AI. When you move a fader yourself, nothing holds it back. The limit is per step, and undoing a change or recalling a snapshot puts levels straight back where they were. The effects have their own output levels, and the 6 dB limit doesn't cover those.

## Settings

Copy `.env.example` to `.env` and change what you need, then restart the app. `.env` stays on your computer and is never uploaded.

| Setting | Default | What it does |
|---|---|---|
| `X32_HOST` | none | The desk's IP address, to connect at startup |
| `X32_BACKEND` | `plan` | Who runs the chat: `plan`, `api` or `local` |
| `X32_MODEL` | `claude-sonnet-5-5` | The Claude model. `claude-opus-5-5` is stronger and uses more of your plan |
| `X32_EFFORT` | `medium` | How hard Claude thinks: `low`, `medium`, `high`, `xhigh` or `max` |
| `X32_LOCAL_MODEL` | `gpt-oss:20b` | Local mode: the Ollama model. It must support tools |
| `X32_LOCAL_URL` | `http://localhost:11434` | Local mode: where Ollama runs |
| `X32_FALLBACKS` | on | API mode: `off` stops it switching models when a request is declined |
| `X32_PORT` | `10023` | The desk's control port |
| `PORT` | `8032` | The web page's port |
| `BIND` | `127.0.0.1` | `0.0.0.0` opens the page to phones and tablets on your network |

With `BIND=0.0.0.0`, **anyone on that network can control the desk**. Only use it on a network you trust.

## For developers

```bash
npm test
```

```bash
npm run typecheck
```

[How it works](docs/how-it-works.md) covers the code, the practice desk and working on the page with instant reload.

## License

[MIT](LICENSE): use it, change it and share it, as long as you keep the copyright notice.

The buttons, menus and other basic controls come from [shadcn/ui](https://ui.shadcn.com), also under the MIT license ([notice](THIRD-PARTY-NOTICES.md)). The faders, sliders, meters and the knob were made for this project.

This is an independent project. It is not made or endorsed by Behringer or Anthropic.
