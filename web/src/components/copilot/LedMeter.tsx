// A column of LEDs that follows a level (0..100 = -60..0 dBFS): green, yellow
// from -18, red from -6. Only a cover slides, so 16 of these stay cheap.
import { useEffect, useRef } from "react";
import type { MotionValue } from "motion/react";
import { cn } from "@/lib/utils";

const LEDS = "linear-gradient(to top, var(--success) 70%, var(--warning) 70% 90%, var(--destructive) 90%)";
const GAPS = "repeating-linear-gradient(to top, #000 0 3px, transparent 3px 5px)";

export function LedMeter({ level, className }: { level: MotionValue<number>; className?: string }) {
  const cover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = (v: number) => {
      if (cover.current) cover.current.style.transform = `scaleY(${1 - v / 100})`;
    };
    show(level.get());
    return level.on("change", show);
  }, [level]);
  return (
    <div className={cn("relative w-[7px] overflow-hidden", className)} aria-hidden="true">
      <div className="absolute inset-0" style={{ background: LEDS, maskImage: GAPS, WebkitMaskImage: GAPS }} />
      <div
        ref={cover}
        className="absolute inset-0 origin-top bg-card/85 transition-transform duration-75 ease-linear motion-reduce:transition-none"
      />
    </div>
  );
}
