# How it works

```
 Browser page  <-- WebSocket -->  Node server  <-- OSC over UDP -->  X32
 mixer, chat,                     chat session,
 analyzer                         tools, safety limits
     ^                                 |
     | USB audio                       v
    X32                       Claude, or a local model
```

The AI never talks to the desk directly. It asks for one of 19 tools, and the server checks each request against the safety limits before anything is sent.

## The code

| Where | What it does |
|---|---|
| `src/server.js` | Web server and WebSocket. One chat session per open page |
| `src/tools.js` | The tools, their input checks and the safety limits |
| `src/prompt.js` | The instructions the AI gets |
| `src/agent-plan.js` | The chat on a Claude plan (Claude Agent SDK) |
| `src/agent.js` | The chat on the Claude API, and on a local model through Ollama |
| `src/x32client.js`, `src/osc.js` | OSC messages to and from the desk, change updates and meters |
| `src/mock-x32.js` | The practice desk |
| `shared/x32map.js` | X32 addresses and value ranges, used by the server and the page |
| `web/src/app/` | The screens: top bar, mixer, selected channel, listen & tune, chat |
| `web/src/lib/desk.ts` | The page's connection to the server, and its state |
| `web/src/lib/analyzer.js` | Spectrum, pitch detection and the practice band's sound |
| `web/src/components/copilot/` | Controls made for this app: the knob, faders, sliders, meters, chat box and step list |
| `web/src/components/ui/` | Basic controls from [shadcn/ui](https://ui.shadcn.com) |
| `test/` | Tests for the safety limits and for undo |

The page is React with TypeScript and Tailwind, built by Vite into `dist/`.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Build the page and start the app |
| `npm run sim` | The same, with the practice desk |
| `npm test` | Test the safety limits and undo against the practice desk |
| `npm run typecheck` | Check the types |
| `npm run build` | Build the page only |
| `npm run mock` | Run the practice desk on its own |

To work on the page with instant reload, run the server in one terminal:

```bash
npm run serve
```

and the page in another, then open <http://localhost:5173>:

```bash
npm run dev:web
```

## Limits of the practice desk

It covers what this app uses, not the whole X32. The hints for effect settings are approximate, so check effect changes by ear on a real desk.
