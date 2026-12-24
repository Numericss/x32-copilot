import { useCallback, useEffect, useRef, useState } from "react";
import { TickSlider } from "@/components/copilot/TickSlider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  holdDetailRefresh,
  meters,
  patchDetail,
  setParam,
  useDesk,
  type StripData,
} from "@/lib/desk";
import { MAP, eqResponseDb, parseStrip, stripAddr } from "@shared/x32map.js";
import { drawFreqGrid, freqOfX, setupCanvas, xOfFreq } from "@/lib/analyzer.js";
import { EQ_TYPE_WORDS, dbText, hzText, levelWords, stripLabel, stripShort } from "@/lib/words";
import { token } from "@/lib/theme";

const EQ_RANGE = 15;

/** "+3", "−2.5", "0" */
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

/** Addresses of a channel, bus or FX return (everything but a DCA). */
type StripAddr = Extract<ReturnType<typeof stripAddr>, { band: unknown }>;
const addrOf = (strip: string) => stripAddr(parseStrip(strip)) as StripAddr;

type EqState = {
  eq: { on: boolean; bands: { type: string; freq: number; gain: number; q: number }[] };
  hpf: { on: boolean; freq: number } | null;
};
export function eqStateOf(d: StripData | null): EqState | null {
  if (!d?.eq) return null;
  return {
    eq: { on: d.eq.on, bands: d.eq.bands.map((b) => ({ type: b.type, freq: b.freq_hz, gain: b.gain_db, q: b.q })) },
    hpf: d.hpf ? { on: d.hpf.on, freq: d.hpf.freq_hz } : null,
  };
}

/** Send at most every `ms`, and always the last value. */
function useThrottle(ms = 50) {
  const last = useRef(0);
  return useCallback(
    (fn: () => void, force = false) => {
      const now = Date.now();
      if (force || now - last.current > ms) {
        last.current = now;
        fn();
      }
    },
    [ms],
  );
}

function sendBand(d: StripData, i: number) {
  const band = d.eq!.bands[i];
  const B = addrOf(d.strip).band(i + 1);
  setParam(B.f, MAP.eqFreq.from(band.freq_hz), "f");
  if (!band.type.endsWith("Cut")) setParam(B.g, MAP.eqGain.from(band.gain_db), "f");
}

// ─────────────────────────────────────────────────────────── EQ curve

function EqCurve({ d }: { d: StripData }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const handles = useRef<{ i: number; x: number; y: number }[]>([]);
  const drag = useRef<{ i: number } | null>(null);
  const throttle = useThrottle(50);

  const draw = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const { g, w, h } = setupCanvas(c);
    const yOf = (db: number) => h / 2 - (db / (EQ_RANGE + 3)) * (h / 2);
    drawFreqGrid(g, w, h, [
      [yOf(12), "+12"],
      [yOf(6), "+6"],
      [yOf(0), "0"],
      [yOf(-6), "-6"],
      [yOf(-12), "-12"],
    ]);
    const es = eqStateOf(d);
    handles.current = [];
    if (!es) return;
    const amber = token("--primary", "#f5a524");
    g.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const db = eqResponseDb(es.eq, es.hpf, freqOfX(x, w));
      const y = yOf(Math.max(-EQ_RANGE - 3, Math.min(EQ_RANGE + 3, db)));
      if (x) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.strokeStyle = es.eq.on ? amber : "#6b7280";
    g.lineWidth = 2;
    g.stroke();
    es.eq.bands.forEach((b, i) => {
      const x = xOfFreq(b.freq, w);
      const y = b.type.endsWith("Cut") ? yOf(0) : yOf(b.gain);
      handles.current.push({ i, x, y });
      g.beginPath();
      g.arc(x, y, 10, 0, Math.PI * 2);
      g.fillStyle = es.eq.on ? amber : "#4b5563";
      g.fill();
      g.fillStyle = "#1a1203";
      g.font = "bold 11px system-ui";
      g.textAlign = "center";
      g.fillText(String(i + 1), x, y + 3.5);
      g.textAlign = "start";
    });
  }, [d]);

  useEffect(() => {
    draw();
    const ro = new ResizeObserver(draw);
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  }, [draw]);

  const pos = (e: React.PointerEvent | React.WheelEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };

  return (
    <canvas
      ref={canvas}
      className="h-[170px] w-full cursor-crosshair touch-none rounded-lg"
      aria-label="EQ curve. Drag a numbered dot to move that band; scroll over it to make it wider or narrower."
      onPointerDown={(e) => {
        const { x, y } = pos(e);
        const hit = handles.current.find((hd) => Math.hypot(hd.x - x, hd.y - y) < (e.pointerType === "touch" ? 26 : 14));
        if (!hit) return;
        drag.current = { i: hit.i };
        holdDetailRefresh(true);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current || !d.eq) return;
        const { x, y, w, h } = pos(e);
        const i = drag.current.i;
        const cx = Math.max(0, Math.min(w, x));
        const cy = Math.max(0, Math.min(h, y));
        let next: StripData | null = null;
        patchDetail((cur) => {
          const bands = cur.eq!.bands.map((b, j) => {
            if (j !== i) return b;
            const freq_hz = Math.round(Math.max(20, Math.min(20000, freqOfX(cx, w))));
            const gain_db = b.type.endsWith("Cut")
              ? b.gain_db
              : Math.round(Math.max(-EQ_RANGE, Math.min(EQ_RANGE, ((h / 2 - cy) / (h / 2)) * (EQ_RANGE + 3))) * 4) / 4;
            return { ...b, freq_hz, gain_db };
          });
          next = { ...cur, eq: { ...cur.eq!, bands } };
          return next;
        });
        throttle(() => next && sendBand(next, i));
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        sendBand(d, drag.current.i);
        drag.current = null;
        setTimeout(() => holdDetailRefresh(false), 400);
      }}
      onPointerCancel={() => {
        drag.current = null;
        holdDetailRefresh(false);
      }}
      onWheel={(e) => {
        const { x, y } = pos(e);
        const hit = handles.current.find((hd) => Math.hypot(hd.x - x, hd.y - y) < 15);
        if (!hit || !d.eq) return;
        const band = d.eq.bands[hit.i];
        const q = Math.round(Math.max(0.3, Math.min(10, band.q * (e.deltaY < 0 ? 1.12 : 1 / 1.12))) * 100) / 100;
        patchDetail((cur) => ({
          ...cur,
          eq: { ...cur.eq!, bands: cur.eq!.bands.map((b, j) => (j === hit.i ? { ...b, q } : b)) },
        }));
        const B = addrOf(d.strip).band(hit.i + 1);
        setParam(B.q, MAP.eqQ.from(q), "f");
      }}
    />
  );
}

// ─────────────────────────────────────────────────────────── pieces

function Section({
  title,
  hint,
  on,
  onToggle,
  children,
  className,
}: {
  title: string;
  hint: string;
  on?: boolean;
  onToggle?: (on: boolean) => void;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("rounded-xl border border-border bg-background/40 p-3", className)}>
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        {onToggle && (
          <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {on ? "On" : "Off"}
            <Switch checked={!!on} onCheckedChange={onToggle} aria-label={`${title} on or off`} />
          </label>
        )}
      </div>
      <div className={cn(on === false && "opacity-50")}>{children}</div>
    </div>
  );
}

function useLiveDb(strip: string) {
  const [db, setDb] = useState<number | undefined>(undefined);
  useEffect(() => {
    const m = /^(ch|bus|fxrtn)(\d+)$/.exec(strip);
    if (!m) return;
    const t = setInterval(() => {
      const arr = m[1] === "ch" ? meters.in : m[1] === "bus" ? meters.bus : meters.fxrtn;
      setDb(arr?.[Number(m[2]) - 1]);
    }, 300);
    return () => clearInterval(t);
  }, [strip]);
  return db;
}

const TONE_CLASS = {
  good: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  muted: "text-muted-foreground",
} as const;

// ─────────────────────────────────────────────────────────── panel

export function ChannelDetail() {
  const selected = useDesk((s) => s.selected);
  const d = useDesk((s) => s.detail);
  const connected = useDesk((s) => s.status.connected);
  const live = useLiveDb(selected ?? "");
  const throttle = useThrottle(60);

  if (!connected) return null;
  if (!selected) return <Empty text="Tap a channel name in the mixer to see its settings here." />;
  if (!d || d.strip !== selected) return <Empty text={`Reading ${stripShort(selected)} from the desk…`} />;

  const A = addrOf(d.strip);
  const level = levelWords(live);
  const faderDb = d.fader_db === "-inf" ? -Infinity : d.fader_db;

  return (
    <section className="panel p-4" aria-label="Channel settings">
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs text-muted-foreground">Selected channel</p>
          <h2 className="text-lg font-semibold tracking-tight">{stripLabel(d.strip, d.name)}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="secondary">Volume {dbText(faderDb)}</Badge>
          {d.muted && <Badge variant="destructive">Muted</Badge>}
          {d.pan && <Badge variant="secondary">Pan {d.pan}</Badge>}
          {d.strip.startsWith("ch") && (
            <Badge variant="outline" className={TONE_CLASS[level.tone]} title="Live input level">
              {level.text}
              {live !== undefined && Number.isFinite(live) && live > -90 ? ` · ${Math.round(live)} dBFS` : ""}
            </Badge>
          )}
        </div>
      </header>

      <div className="grid gap-3 xl:grid-cols-2">
        {d.eq && (
          <Section
            title="Tone (EQ)"
            hint="Boost or cut frequencies. Drag the numbered dots, or use the sliders."
            on={d.eq.on}
            onToggle={(on) => setParam(A.eqOn, on ? 1 : 0, "i")}
            className="xl:col-span-2"
          >
            <EqCurve d={d} />
            <div className={cn("mt-3 grid gap-x-3 gap-y-2 sm:grid-cols-2", d.eq.bands.length > 4 ? "xl:grid-cols-3" : "xl:grid-cols-4")}>
              {d.eq.bands.map((b, i) => (
                <div key={b.band}>
                  <p className="flex items-baseline justify-between gap-2 px-2 text-xs">
                    <span className="font-medium">
                      {i + 1}. {EQ_TYPE_WORDS[b.type] ?? b.type}
                    </span>
                    <span className="text-muted-foreground tabular-nums">{hzText(b.freq_hz)}</span>
                  </p>
                  {b.type.endsWith("Cut") ? (
                    <p className="px-2 py-3 text-xs text-muted-foreground">Cuts everything past this point. Drag its dot to move it.</p>
                  ) : (
                    <TickSlider
                      min={-EQ_RANGE}
                      max={EQ_RANGE}
                      step={0.25}
                      origin={0}
                      value={b.gain_db}
                      marks={[-EQ_RANGE, 0, EQ_RANGE]}
                      markText={signed}
                      label={`Band ${i + 1} boost or cut`}
                      format={(v) => `${signed(v)} dB`}
                      onChange={(v) => {
                        holdDetailRefresh(true);
                        let next: StripData | null = null;
                        patchDetail((cur) => {
                          next = {
                            ...cur,
                            eq: { ...cur.eq!, bands: cur.eq!.bands.map((x, j) => (j === i ? { ...x, gain_db: v } : x)) },
                          };
                          return next;
                        });
                        throttle(() => next && sendBand(next, i));
                      }}
                      onCommit={(v) => {
                        const B = addrOf(d.strip).band(i + 1);
                        setParam(B.g, MAP.eqGain.from(v), "f");
                        setTimeout(() => holdDetailRefresh(false), 300);
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        {d.hpf && (
          <Section
            title="Low cut"
            hint="Removes rumble and boom below the frequency you pick. Most voices: 80–120 Hz."
            on={d.hpf.on}
            onToggle={(on) => setParam(A.hpOn, on ? 1 : 0, "i")}
          >
            <TickSlider
              log
              min={20}
              max={400}
              marks={[20, 50, 100, 200, 400]}
              format={hzText}
              label="Low cut frequency"
              value={Math.round(d.hpf.freq_hz)}
              onChange={(hz) => {
                patchDetail((cur) => ({ ...cur, hpf: { ...cur.hpf!, freq_hz: hz } }));
                throttle(() => setParam(A.hpf, MAP.hpf.from(hz), "f"));
              }}
              onCommit={(hz) => setParam(A.hpf, MAP.hpf.from(hz), "f")}
            />
            <p className="mt-1 px-2 text-sm">Cutting below <b>{hzText(d.hpf.freq_hz)}</b></p>
          </Section>
        )}

        {d.trim_db !== undefined && (
          <Section title="Input gain (trim)" hint="How loud the signal comes in, before everything else. Aim for a good level, not hot.">
            <TickSlider
              min={-18}
              max={18}
              step={0.5}
              origin={0}
              marks={[-18, -9, 0, 9, 18]}
              markText={signed}
              format={(v) => `${signed(v)} dB`}
              label="Input gain"
              value={d.trim_db}
              onChange={(db) => {
                patchDetail((cur) => ({ ...cur, trim_db: db }));
                throttle(() => setParam(A.trim, MAP.trim.from(db), "f"));
              }}
              onCommit={(db) => setParam(A.trim, MAP.trim.from(db), "f")}
            />
            <p className="mt-1 px-2 text-sm"><b>{dbText(d.trim_db)}</b></p>
          </Section>
        )}

        {d.dynamics && (
          <Section
            title="Compressor"
            hint="Evens out loud and soft moments so it sits steady in the mix."
            on={d.dynamics.on}
            onToggle={(on) => setParam(A.dyn.on, on ? 1 : 0, "i")}
          >
            <p className="text-sm">
              Starts working above <b>{d.dynamics.threshold_db} dB</b>, squeezes <b>{d.dynamics.ratio}:1</b>.
            </p>
            <p className="text-xs text-muted-foreground">
              Reacts in {d.dynamics.attack_ms} ms, lets go over {d.dynamics.release_ms} ms
              {d.dynamics.makeup_db ? ` · adds back ${d.dynamics.makeup_db} dB` : ""}. Ask in the chat to change these.
            </p>
          </Section>
        )}

        {d.gate && (
          <Section
            title="Noise gate"
            hint="Silences the mic when nobody is using it, to cut spill and hiss."
            on={d.gate.on}
            onToggle={(on) => setParam(A.gate.on, on ? 1 : 0, "i")}
          >
            <p className="text-sm">
              Closes below <b>{d.gate.threshold_db} dB</b>, turning it down by <b>{d.gate.range_db} dB</b>.
            </p>
          </Section>
        )}

        {!!d.sends?.length && (
          <Section
            title="Sends to mixes"
            hint="How much of this channel goes to each monitor or stream mix."
            className="xl:col-span-2"
          >
            <ul className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
              {d.sends.map((x) => {
                const lvl = x.level_db === "-inf" ? -Infinity : x.level_db;
                return (
                  <li key={x.bus} className="flex items-center justify-between gap-2 border-b border-border/50 py-1">
                    <span className="truncate">
                      {x.bus_name || `Bus ${x.bus}`}
                      {x.bus_name && <span className="text-muted-foreground"> · bus {x.bus}</span>}
                    </span>
                    <span className={cn("tabular-nums", !x.on && "text-muted-foreground line-through")}>
                      {dbText(lvl)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}
      </div>
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <section className="rounded-2xl border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">
      {text}
    </section>
  );
}
