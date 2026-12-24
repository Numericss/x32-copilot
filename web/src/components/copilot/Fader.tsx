// A channel fader: a slot with a dB scale, a cap you drag, and an LED meter.
//
// Made for a live desk, so nothing can make it jump: pressing the slot doesn't
// move it (drags are relative, wherever they start), there is no scroll-wheel
// control, and the End key, which would mean +10 dB, does nothing. Hold Shift
// for fine moves. Sideways swipes still scroll the mixer.
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MotionValue } from "motion/react";
import { dbToFader } from "@shared/x32map.js";
import { cn } from "@/lib/utils";
import { LedMeter } from "@/components/copilot/LedMeter";

const HEIGHT = 156;
const CAP = 30;
const TRAVEL = HEIGHT - CAP;
const MARKS = [10, 5, 0, -5, -10, -20, -30, -50];
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const topOf = (v: number) => (1 - v) * TRAVEL;

type Props = {
  /** 0..1, as the desk counts it (0.75 = 0 dB). */
  value: number;
  level: MotionValue<number>;
  label: string;
  format: (v: number) => string;
  dimmed?: boolean;
  onChange: (v: number) => void;
  onCommit: (v: number) => void;
};

export function Fader({ value, level, label, format, dimmed, onChange, onCommit }: Props) {
  const [held, setHeld] = useState<number | null>(null);
  const drag = useRef({ y: 0, v: 0 });
  const shown = clamp(held ?? value);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, v: clamp(value) };
    setHeld(drag.current.v);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (held === null) return;
    const d = drag.current;
    d.v = clamp(d.v + ((d.y - e.clientY) / TRAVEL) * (e.shiftKey ? 0.2 : 1));
    d.y = e.clientY;
    setHeld(d.v);
    onChange(d.v);
  };
  const up = () => {
    if (held === null) return;
    if (drag.current.v !== clamp(value)) onCommit(drag.current.v);
    setHeld(null);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.005 : 0.02;
    const by: Record<string, number> = {
      ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step, PageUp: 0.08, PageDown: -0.08,
    };
    if (!(e.key in by)) return;
    e.preventDefault();
    onCommit(clamp(value + by[e.key]));
  };

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex gap-1.5" style={{ height: HEIGHT }}>
        <LedMeter level={level} className={cn("h-full", dimmed && "opacity-40")} />
        <div
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={Math.round(shown * 1000) / 1000}
          aria-valuetext={`${format(shown)} dB`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
          className="group relative h-full w-9 cursor-grab touch-pan-x rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          {MARKS.map((db) => (
            <span
              key={db}
              aria-hidden="true"
              className={cn("absolute inset-x-0.5 h-px", db === 0 ? "bg-foreground/55" : "bg-foreground/15")}
              style={{ top: topOf(dbToFader(db)) + CAP / 2 }}
            />
          ))}
          <span
            aria-hidden="true"
            className="absolute inset-y-1 left-1/2 w-[7px] -translate-x-1/2 rounded-full bg-black shadow-[inset_0_1px_3px_rgb(0_0_0/0.9),0_0_0_1px_rgb(255_255_255/0.07)]"
          />
          <span
            aria-hidden="true"
            className={cn(
              "absolute inset-x-0.5 top-0 flex items-center rounded-[5px] shadow-[inset_0_1px_0_rgb(255_255_255/0.18),inset_0_-1px_0_rgb(0_0_0/0.5),0_0_0_1px_rgb(0_0_0/0.7),0_5px_9px_rgb(0_0_0/0.6)]",
              held === null && "transition-transform duration-200 ease-out motion-reduce:transition-none",
            )}
            style={{
              height: CAP,
              transform: `translateY(${topOf(shown)}px)`,
              background: "linear-gradient(#4a525f, #2c323c 40%, #1f242b 50%, #2c323c 60%, #3a414c)",
            }}
          >
            <span
              className={cn(
                "h-[2px] w-full transition-colors",
                dimmed ? "bg-muted-foreground" : held !== null ? "bg-primary" : "bg-foreground group-hover:bg-primary",
              )}
            />
          </span>
        </div>
      </div>
      <span
        className={cn(
          "font-mono text-[11px] tabular-nums",
          held !== null ? "text-primary" : dimmed ? "text-muted-foreground" : "text-foreground/90",
        )}
      >
        {format(shown)}
      </span>
    </div>
  );
}
