import { useRef, useState } from "react";
import { motion } from "motion/react";
import { Fader } from "@/components/copilot/Fader";
import { LedMeter } from "@/components/copilot/LedMeter";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { meterValue, selectStrip, setParam, startPracticeMode, useDesk } from "@/lib/desk";
import { faderToDb, parseStrip, stripAddr } from "@shared/x32map.js";
import { shortDb, stripLabel, stripShort } from "@/lib/words";

const PAGES = {
  ch1: { label: "Channels 1–16", hint: "Your inputs: microphones and instruments.", ids: Array.from({ length: 16 }, (_, i) => `ch${i + 1}`) },
  ch17: { label: "Channels 17–32", hint: "More inputs.", ids: Array.from({ length: 16 }, (_, i) => `ch${i + 17}`) },
  bus: { label: "Mix buses", hint: "Mixes sent out: monitors, streams and recorders.", ids: Array.from({ length: 16 }, (_, i) => `bus${i + 1}`) },
  fxrtn: { label: "Effect returns", hint: "Reverb and delay coming back into the main mix.", ids: Array.from({ length: 8 }, (_, i) => `fxrtn${i + 1}`) },
} as const;
type Page = keyof typeof PAGES;

/** The X32's scribble-strip colours, 0..7 (8..15 are the same, inverted). */
const STRIP_COLORS = ["transparent", "#ff5d5d", "#35d07f", "#e9c946", "#5aa9ff", "#c77dff", "#3fd0d4", "#e8eaed"];

function Strip({ id }: { id: string }) {
  const s = parseStrip(id);
  const A = stripAddr(s);
  const name = useDesk((st) => String(st.values[A.name] ?? ""));
  const fader = useDesk((st) => st.values[A.fader] as number | undefined);
  const on = useDesk((st) => st.values[A.on] as number | undefined);
  const color = useDesk((st) => st.values[`${s.base}/config/color`] as number | undefined);
  const selected = useDesk((st) => st.selected === id);
  const flash = useDesk((st) => st.flash[id] ?? 0);
  const muted = on === 0;
  const last = useRef(0);
  const level = meterValue(id);

  const move = (v: number) => {
    const now = Date.now();
    if (now - last.current > 40) {
      last.current = now;
      setParam(A.fader, v, "f");
    }
  };

  return (
    <div
      className={cn(
        "relative flex w-[72px] shrink-0 flex-col items-center gap-1.5 rounded-xl border px-1.5 pt-2 pb-1.5 transition-colors",
        selected ? "border-primary/60 bg-primary/[0.07]" : "border-border bg-background/40 hover:bg-background/70",
      )}
    >
      {/* Claude just changed this channel: a brief amber outline. */}
      {flash > 0 && (
        <motion.span
          key={flash}
          aria-hidden="true"
          className="pointer-events-none absolute -inset-px rounded-xl"
          style={{ boxShadow: "inset 0 0 0 2px var(--primary), 0 0 16px color-mix(in oklab, var(--primary) 45%, transparent)" }}
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 1.8, ease: "easeOut" }}
        />
      )}
      <span
        className="h-1 w-8 rounded-full"
        style={{ background: color ? STRIP_COLORS[color % 8] : "var(--border)" }}
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => selectStrip(id)}
        className={cn(
          "w-full truncate rounded-md py-1 text-center text-[12.5px] leading-tight font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          name ? "text-foreground" : "text-muted-foreground",
        )}
        title={`Show the details of ${stripLabel(id, name)}`}
      >
        {name || stripShort(id)}
        <span className="block h-3.5 text-[11px] font-normal text-muted-foreground">{name ? stripShort(id) : ""}</span>
      </button>
      <Fader
        value={fader ?? 0}
        level={level}
        label={`${stripLabel(id, name)} volume`}
        format={(v) => shortDb(faderToDb(v))}
        dimmed={muted}
        onChange={move}
        onCommit={(v) => setParam(A.fader, v, "f")}
      />
      <button
        type="button"
        onClick={() => setParam(A.on, muted ? 1 : 0, "i")}
        aria-pressed={muted}
        aria-label={`Mute ${stripLabel(id, name)}`}
        className={cn(
          "h-8 w-full rounded-md border text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11",
          muted
            ? "border-destructive bg-destructive text-[#2a0606]"
            : "border-border bg-secondary text-muted-foreground hover:text-foreground",
        )}
        title={muted ? "Muted: press to turn it back on" : "Press to mute"}
      >
        {muted ? "Muted" : "Mute"}
      </button>
    </div>
  );
}

function MainMeter() {
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5 px-2 pt-3.5" title="Main mix level, left and right">
      <span className="h-[42px] text-[13px] font-medium">Main</span>
      <div className="flex h-[156px] gap-1">
        <LedMeter level={meterValue("main1")} className="h-full" />
        <LedMeter level={meterValue("main2")} className="h-full" />
      </div>
      <span className="text-[11px] text-muted-foreground">L R</span>
    </div>
  );
}

export function Mixer() {
  const connected = useDesk((s) => s.status.connected);
  const socket = useDesk((s) => s.socket);
  const [page, setPage] = useState<Page>("ch1");

  return (
    <section aria-label="Mixer" className="panel flex min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-3 pb-2">
        <div className="mr-auto">
          <h2 className="text-sm font-semibold">Mixer</h2>
          <p className="text-xs text-muted-foreground">{PAGES[page].hint} Drag a fader, or tap a name to see its settings.</p>
        </div>
        <Tabs value={page} onValueChange={(v) => setPage(v as Page)}>
          <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none]">
            {(Object.keys(PAGES) as Page[]).map((p) => (
              <TabsTrigger key={p} value={p} className="text-[13px] pointer-coarse:h-10">
                {PAGES[p].label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </header>

      {connected ? (
        <div className="fade-r flex gap-1.5 overflow-x-auto pr-8 pb-3 pl-3 [scrollbar-width:thin]">
          {PAGES[page].ids.map((id) => (
            <Strip key={id} id={id} />
          ))}
          <MainMeter />
        </div>
      ) : (
        <div className="mx-3 mb-3 flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
          <p className="max-w-md text-sm text-muted-foreground">
            {socket === "closed"
              ? "The app server isn't running. Start it again from the terminal, then this page reconnects by itself."
              : "No desk connected yet. Use Desk (top left) to connect to your X32, or try practice mode with a virtual band."}
          </p>
          {socket !== "closed" && (
            <button
              type="button"
              className="min-h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 pointer-coarse:min-h-11"
              onClick={startPracticeMode}
            >
              Try practice mode
            </button>
          )}
        </div>
      )}
    </section>
  );
}
