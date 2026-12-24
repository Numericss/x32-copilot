import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ChevronRight, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Composer } from "@/components/copilot/Composer";
import { LiveKnob, type KnobMood } from "@/components/copilot/LiveKnob";
import { StepList } from "@/components/copilot/StepList";
import { analyzer } from "@/lib/audio";
import { cn } from "@/lib/utils";
import {
  channelName,
  getDesk,
  newChat,
  sendChat,
  stopChat,
  useAiName,
  useDesk,
  type ChatMessage,
  type ToolStep,
} from "@/lib/desk";
import { stripLabel, toolKind, toolTitle } from "@/lib/words";
import { RichText } from "@/app/RichText";
import { VoiceInput } from "@/app/VoiceInput";

const nameOf = (id: string) => stripLabel(id, channelName(getDesk().values, id));

/** Re-render every `ms` while `on`, for states that fade with time. */
function useTick(ms: number, on: boolean) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms, on]);
}

function runningStep(messages: ChatMessage[]): ToolStep | null {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  for (let i = last.parts.length - 1; i >= 0; i--) {
    const p = last.parts[i];
    if (p.kind !== "tools") continue;
    for (let j = p.steps.length - 1; j >= 0; j--) if (p.steps[j].state === "running") return p.steps[j];
  }
  return null;
}

/** What the figure shows, and the words under it. */
function useFigure(typing: boolean, dictating: boolean): { mood: KnobMood; caption: string } {
  const socket = useDesk((s) => s.socket);
  const connected = useDesk((s) => s.status.connected);
  const simulator = useDesk((s) => s.status.simulator);
  const chat = useDesk((s) => s.chat);
  const now = Date.now();
  const recentError = now - chat.lastError < 4000;
  const speakingNow = now - chat.lastText < 700;
  useTick(250, chat.busy || recentError);

  if (socket === "closed") return { mood: "asleep", caption: "The app server is offline. Start it again to carry on." };
  if (recentError) return { mood: "error", caption: "Something went wrong. The message is in the chat." };
  if (dictating) return { mood: "voice", caption: "Listening to you…" };
  if (chat.busy) {
    const step = runningStep(chat.messages);
    if (step) {
      const kind = toolKind(step.name);
      if (kind === "listen") return { mood: "hearing", caption: `${toolTitle(step.name, step.input, true, nameOf)}…` };
      if (kind === "read") return { mood: "reading", caption: "Reading the desk…" };
      return { mood: "changing", caption: "Changing the desk…" };
    }
    if (speakingNow) return { mood: "speaking", caption: "Answering…" };
    return {
      mood: "thinking",
      caption: chat.status?.startsWith("starting") ? "Starting up…" : "Thinking…",
    };
  }
  if (typing) return { mood: "attentive", caption: "Go on, I'm listening." };
  if (!connected)
    return { mood: "idle", caption: "Ready. Connect your desk (top left) or try practice mode." };
  return {
    mood: "idle",
    caption: simulator ? "Ready. Practice mode: a virtual band is playing." : "Ready. Ask me anything about the mix.",
  };
}

function useSuggestions() {
  const connected = useDesk((s) => s.status.connected);
  const simulator = useDesk((s) => s.status.simulator);
  const listening = useDesk((s) => s.audio.running);
  const selected = useDesk((s) => s.selected);
  const selName = useDesk((s) => (s.selected ? channelName(s.values, s.selected) : ""));
  return useMemo(() => {
    const sel = selected ? stripLabel(selected, selName) : null;
    if (!connected) return ["How do I connect my X32?", "What can you do on the desk?"];
    if (simulator)
      return [
        "Listen to the band and fix the biggest problems",
        "Is anyone out of tune?",
        "Make the lead vocal sit on top of the mix",
        "Clean up the mud in the guitar",
        "Add a little reverb to the vocals",
      ];
    const out = listening
      ? [
          sel ? `Listen to ${sel} and tell me how it sounds` : "Listen to channel 1 and tell me how it sounds",
          sel ? `Is ${sel} in tune?` : "Is anything out of tune?",
          "Is anything too loud or close to clipping?",
        ]
      : ["Give me a quick overview of the desk", "Which channels are muted?", "Show me the monitor mixes"];
    if (sel && !listening) out.push(`What's set on ${sel}?`);
    return out;
  }, [connected, simulator, listening, selected, selName]);
}

function Answer({ index, live }: { index: number; live: boolean }) {
  const msg = useDesk((s) => s.chat.messages[index]);
  if (!msg || msg.role !== "assistant") return null;
  const empty = msg.parts.length === 0;
  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed">
      {msg.parts.map((p, i) =>
        p.kind === "text" ? (
          <RichText key={i} text={p.text} />
        ) : (
          // Steps fold once something follows them, or the answer is finished.
          <StepList key={i} steps={p.steps} live={live && i === msg.parts.length - 1} nameOf={nameOf} />
        ),
      )}
      {msg.error && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {msg.error}
        </p>
      )}
      {msg.stopped && <p className="text-xs text-muted-foreground">Stopped.</p>}
      {empty && !live && !msg.error && !msg.stopped && <p className="text-muted-foreground">(No reply.)</p>}
    </div>
  );
}

/** The messages. Follows new text, unless you've scrolled up to read. */
function Conversation({ messages, busy }: { messages: ChatMessage[]; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // When the user last touched the list. Folding steps also fires scroll
  // events, and those must not count as "scrolled up to read".
  const touched = useRef(-1e9);
  const [away, setAway] = useState(false);
  const toEnd = useCallback(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, []);
  const touch = () => {
    touched.current = performance.now();
  };

  useEffect(() => {
    follow.current = true;
    toEnd();
  }, [messages.length, toEnd]);
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (follow.current) toEnd();
      const b = box.current;
      if (b) setAway(b.scrollHeight - b.scrollTop - b.clientHeight >= 48);
    });
    if (content.current) ro.observe(content.current);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [toEnd]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={box}
        role="log"
        aria-label="Conversation"
        aria-busy={busy}
        tabIndex={0}
        className="h-full overflow-y-auto overscroll-contain px-4 py-3 outline-none [scrollbar-width:thin]"
        onWheel={touch}
        onTouchMove={touch}
        onKeyDown={touch}
        onPointerDown={touch}
        onScroll={(e) => {
          const b = e.currentTarget;
          const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 48;
          if (atEnd) follow.current = true;
          else if (performance.now() - touched.current < 1000) follow.current = false;
          setAway(!atEnd);
        }}
      >
        {/* Opening a step keeps it where it is instead of jumping to the end. */}
        <div ref={content} className="space-y-4" onClickCapture={() => (follow.current = false)}>
          {messages.map((m, i) =>
            m.role === "user" ? (
              <p key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2 text-[15px] break-words whitespace-pre-wrap">
                {m.text}
              </p>
            ) : (
              <Answer key={i} index={i} live={busy && i === messages.length - 1} />
            ),
          )}
        </div>
      </div>
      {away && (
        <Button
          variant="secondary"
          size="sm"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border border-border shadow-lg"
          onClick={() => {
            follow.current = true;
            toEnd();
          }}
        >
          <ArrowDown className="size-3.5" />
          Latest
        </Button>
      )}
    </div>
  );
}

/** Before the first message: things to ask, one tap each. */
function Starters({ items }: { items: string[] }) {
  return (
    <div className="shrink-0 px-3 pb-1">
      <h3 className="px-2 pb-1 text-base font-semibold tracking-tight">What should we work on?</h3>
      <ul>
        {items.map((t) => (
          <li key={t} className="border-t border-border/70 first:border-t-0">
            <button
              type="button"
              onClick={() => sendChat(t)}
              className="group flex min-h-10 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm text-foreground/90 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
            >
              <span className="flex-1">{t}</span>
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const soundBands = (n: number) => analyzer.readBands(n);

export function ChatPanel() {
  const messages = useDesk((s) => s.chat.messages);
  const busy = useDesk((s) => s.chat.busy);
  const model = useDesk((s) => s.status.model);
  const backend = useDesk((s) => s.status.backend);
  const [typing, setTyping] = useState(false);
  const [talking, setTalking] = useState(false);
  const figure = useFigure(typing, talking);
  const lastKey = useRef(-1e9);
  const voiceLevel = useRef(0);
  const suggestions = useSuggestions();
  const ai = useAiName();
  const started = messages.length > 0;
  const big = !started || talking;

  const modelLabel = !model
    ? ai
    : backend === "local"
      ? `${model} · on this computer`
      : `${model.replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, " $1.$2").replace(/^\w/, (c) => c.toUpperCase())} · ${backend === "api" ? "API" : "Claude plan"}`;

  return (
    <section aria-label={`Chat with ${ai}`} className="panel flex h-full min-h-0 flex-col overflow-clip">
      <header className="flex items-center justify-between gap-2 px-4 pt-3 pb-1">
        <h2 className="text-sm font-semibold">Ask {ai}</h2>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 pointer-coarse:h-11"
          onClick={newChat}
          disabled={busy || !started}
          title="Clear the conversation and start fresh"
        >
          <RotateCcw className="size-3.5" />
          New chat
        </Button>
      </header>

      {/* The figure has the stage until the first message, then steps aside. */}
      <div
        className={cn(
          "flex min-h-0 items-center",
          big ? "flex-1 basis-40 flex-col justify-center gap-2 px-4 pb-3" : "shrink-0 gap-3 border-b border-border px-4 pb-3",
        )}
      >
        <LiveKnob
          mood={figure.mood}
          bands={soundBands}
          voiceLevel={voiceLevel}
          lastKey={lastKey}
          className={big ? "max-h-[340px] min-h-[110px] w-full flex-1" : "size-[72px] shrink-0 max-sm:size-12"}
        />
        <p className={cn("text-sm text-muted-foreground", big && "text-center text-balance")} aria-live="polite">
          {figure.caption}
        </p>
      </div>

      {talking ? (
        <VoiceInput
          level={voiceLevel}
          onClose={() => setTalking(false)}
          onSend={(t) => {
            setTalking(false);
            sendChat(t);
          }}
        />
      ) : (
        <>
          {started ? <Conversation messages={messages} busy={busy} /> : <Starters items={suggestions} />}
          <div className="shrink-0 px-3 pt-2 pb-3">
            {started && !busy && (
              <div className="fade-x -mx-3 mb-2 flex gap-1.5 max-sm:hidden overflow-x-auto px-3 [scrollbar-width:none]">
                {suggestions.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => sendChat(t)}
                    className="h-8 shrink-0 rounded-full border border-border px-3 text-[13px] text-foreground/85 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11"
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            <Composer
              busy={busy}
              placeholder="Ask, or say what to change"
              note={modelLabel}
              onSend={sendChat}
              onStop={stopChat}
              onMic={() => setTalking(true)}
              onTyping={(has) => {
                lastKey.current = performance.now();
                setTyping(has);
              }}
            />
          </div>
        </>
      )}
    </section>
  );
}
