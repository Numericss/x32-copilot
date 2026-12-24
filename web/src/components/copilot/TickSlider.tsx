// A sideways fader for one setting: a slot, a cap, and a labelled scale under
// it. `origin` is where the coloured bar starts (0 for a boost or cut), and
// `log` spaces the scale the way we hear pitch. Built on Radix's slider, which
// brings the keyboard and touch handling.
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

type Props = {
  value: number;
  min: number;
  max: number;
  step?: number;
  label: string;
  format: (v: number) => string;
  marks: number[];
  markText?: (v: number) => string;
  origin?: number;
  log?: boolean;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  className?: string;
};

const FINE = 400; // positions along a log scale

export function TickSlider({
  value, min, max, step = 1, label, format, marks, markText = String, origin = min, log, onChange, onCommit, className,
}: Props) {
  /** Where a value sits, 0..1. */
  const at = (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const pos = Math.round(at(clamp(value)) * FINE);
  const fromPos = (p: number) => {
    const v = clamp(Math.round((min * (max / min) ** (p / FINE)) / step) * step);
    // One key press must always move it, even where the scale is crowded.
    return v === value && p !== pos ? clamp(value + Math.sign(p - pos) * step) : v;
  };
  const read = ([v]: number[]) => (log ? fromPos(v) : v);
  const a = at(clamp(origin));
  const b = at(clamp(value));

  return (
    <div className={cn("px-2 pt-1", className)}>
      <SliderPrimitive.Root
        className="relative flex h-9 touch-none items-center select-none pointer-coarse:h-11"
        min={log ? 0 : min}
        max={log ? FINE : max}
        step={log ? 1 : step}
        value={[log ? pos : clamp(value)]}
        onValueChange={(v) => onChange(read(v))}
        onValueCommit={(v) => onCommit?.(read(v))}
      >
        <SliderPrimitive.Track className="relative h-[7px] grow rounded-full bg-black shadow-[inset_0_1px_3px_rgb(0_0_0/0.9),0_0_0_1px_rgb(255_255_255/0.07)]">
          <span
            className="absolute inset-y-[2px] rounded-full bg-primary"
            style={{ left: `${Math.min(a, b) * 100}%`, width: `${Math.abs(b - a) * 100}%` }}
          />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          aria-label={label}
          aria-valuetext={format(value)}
          className="group flex h-6 w-[18px] cursor-grab justify-center rounded-[5px] shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_0_0_1px_rgb(0_0_0/0.7),0_3px_7px_rgb(0_0_0/0.6)] outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          style={{ background: "linear-gradient(90deg, #4a525f, #2c323c 38%, #1f242b 50%, #2c323c 62%, #3a414c)" }}
        >
          <span className="h-full w-[2px] bg-foreground transition-colors group-hover:bg-primary group-active:bg-primary" />
        </SliderPrimitive.Thumb>
      </SliderPrimitive.Root>
      <div className="relative mx-[9px] h-6" aria-hidden="true">
        {marks.map((m) => (
          <span
            key={m}
            className="absolute top-0 flex -translate-x-1/2 flex-col items-center gap-0.5 text-[11px] leading-none text-muted-foreground tabular-nums"
            style={{ left: `${at(m) * 100}%` }}
          >
            <span className="h-1.5 w-px bg-foreground/25" />
            {markText(m)}
          </span>
        ))}
      </div>
    </div>
  );
}
