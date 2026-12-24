// The chat's face: a console knob with a collar of LEDs that shows what the
// assistant is doing. While the app listens, the LEDs are the real spectrum of
// the channel on show; otherwise each mood has its own light pattern.
//
// The knob turns toward the mouse, can be dragged like a real pot (it springs
// back), and a click sends a ripple round the collar. Plain canvas, no library.
// It stops drawing when off screen or in a hidden tab, and with "reduce
// motion" on it shows one still picture per mood.
import { useEffect, useRef, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { token } from "@/lib/theme";

export type KnobMood =
  | "idle" // waiting; shows the sound if there is any
  | "attentive" // the user is typing
  | "voice" // the user is speaking
  | "thinking"
  | "reading" // reading the desk
  | "hearing" // measuring the band
  | "changing" // moving something on the desk
  | "speaking" // writing the answer
  | "error"
  | "asleep"; // the app server is gone

type Props = {
  mood: KnobMood;
  /** Live sound as `n` levels (0..1) from low to high pitch, or null when silent. */
  bands?: (n: number) => ArrayLike<number> | null;
  /** How loud the user's voice is, 0..1, for the "voice" mood. */
  voiceLevel?: RefObject<number>;
  /** performance.now() of the last key press, for the "attentive" mood. */
  lastKey?: RefObject<number>;
  className?: string;
};

// Like a real pot, the travel runs clockwise from half past seven to half past
// four. Positions along it are fractions, 0 to 1; 0.5 points straight up.
const START = 0.75 * Math.PI;
const SWEEP = 1.5 * Math.PI;
const TURN = 2 * Math.PI;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const angleAt = (f: number) => START + SWEEP * f;

function fractionToward(dx: number, dy: number) {
  const along = (Math.atan2(dy, dx) - START + 2 * TURN) % TURN;
  if (along <= SWEEP) return along / SWEEP;
  return along > SWEEP + (TURN - SWEEP) / 2 ? 0 : 1; // in the gap: the nearer end stop
}

/** A steady pseudo-random 0..1 for a whole number. */
const dice = (n: number) => {
  const v = Math.sin(n * 91.7 + 4.1) * 7919;
  return v - Math.floor(v);
};

/** A lively 0..1 wobble, different for each LED. */
const wobble = (t: number, i: number) =>
  0.5 + 0.25 * Math.sin(t * 7.3 + i * 0.9) + 0.25 * Math.sin(t * 11.9 - i * 1.7);

/** How strongly the mouse steers the knob in each mood. */
const STEER: Record<KnobMood, number> = {
  idle: 1, attentive: 1, voice: 0.3, thinking: 0.3, reading: 0.2,
  hearing: 0.4, changing: 0.2, speaking: 0.7, error: 0.3, asleep: 0,
};

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const blend = (a: Rgb, b: Rgb, k: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(" ")})`;

export function LiveKnob({ mood, bands, voiceLevel, lastKey, className }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ mood, bands, voiceLevel, lastKey, since: 0 });
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    const changed = live.current.mood !== mood;
    live.current = {
      mood, bands, voiceLevel, lastKey,
      since: changed ? performance.now() : live.current.since,
    };
    if (changed) redraw.current();
  }, [mood, bands, voiceLevel, lastKey]);

  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;

    const amber = toRgb(token("--primary", "#f5a524"));
    const green = toRgb(token("--success", "#35d07f"));
    const yellow = toRgb(token("--warning", "#e9c946"));
    const red = toRgb(token("--destructive", "#ff5d5d"));
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    let w = 0;
    let h = 0;
    let leds = 61;
    let rows = 5;
    let level = new Float32Array(leds);
    let knob = 0.5; // where it points
    let speed = 0;
    let asMeter = 0; // 0 = amber LEDs, 1 = green/yellow/red like a level meter
    let asAlarm = 0;
    let press = 0;
    const mouse = { x: 0, y: 0, at: -1e9 };
    let grabbed = false;
    let travelled = 0;
    let ripple = { from: 0.5, at: -1e9 };

    const pointing = () => {
      const r = c.getBoundingClientRect();
      return { dx: mouse.x - (r.left + r.width / 2), dy: mouse.y - (r.top + r.height / 2) };
    };

    /** Where the mood alone would point the knob. */
    const aim = (m: KnobMood, t: number, since: number, energy: number) => {
      switch (m) {
        case "asleep": return 0;
        case "error": return 0.5 + 0.05 * Math.sin(since * 42) * Math.exp(-since * 4);
        case "thinking": return 0.5 + 0.4 * Math.sin(t * 1.7);
        case "reading": return Math.floor((t * 4) % 13) / 12;
        case "changing": return 0.1 + 0.8 * (Math.round(dice(Math.floor(t / 0.65)) * 8) / 8);
        case "voice": return 0.15 + 0.7 * clamp01(live.current.voiceLevel?.current ?? 0);
        case "hearing": return 0.3 + 0.5 * energy;
        case "speaking": return 0.5 + 0.12 * Math.sin(t * 2.3) + 0.05 * Math.sin(t * 5.1);
        default: return 0.5 + 0.05 * Math.sin(t * 0.7);
      }
    };

    /** How far the LEDs at position `f` should be lit, 0..1. */
    const light = (m: KnobMood, f: number, i: number, t: number, sound: ArrayLike<number> | null) => {
      const near = Math.exp(-(((f - knob) / 0.07) ** 2));
      const fromTop = Math.abs(f - 0.5) * 2;
      switch (m) {
        case "asleep": return 0;
        case "error": return 0.35 + 0.25 * Math.sin(t * 5);
        case "thinking": {
          // A tail of light behind the moving knob.
          const behind = (knob - f) * (speed >= 0 ? 1 : -1);
          return behind >= -0.01 ? Math.exp(-behind / 0.13) : near * 0.5;
        }
        case "reading": return near > 0.4 ? 1 : f < knob ? 0.38 : 0.05;
        case "changing": return f <= knob + 0.01 ? 0.45 + 0.35 * f : 0.05;
        case "voice": {
          const v = clamp01(live.current.voiceLevel?.current ?? 0);
          return clamp01(0.1 + v * (1.25 - fromTop * 0.8) * (0.55 + 0.6 * wobble(t, i)));
        }
        case "speaking": {
          const syllable = 0.45 + 0.55 * Math.abs(Math.sin(t * 5.3) * Math.sin(t * 1.9 + 1));
          return clamp01(syllable * (1.1 - fromTop * 0.75) * (0.5 + 0.6 * wobble(t, i)));
        }
        case "attentive": {
          const key = Math.exp(-(performance.now() - (live.current.lastKey?.current ?? -1e9)) / 220);
          return clamp01(0.12 + near * 0.6 + key * (0.65 - fromTop * 0.4) * (0.5 + wobble(t, i) * 0.6));
        }
        default:
          if (sound) return sound[i];
          return 0.13 + 0.05 * Math.sin(t * 1.3 - fromTop * 3) + near * 0.55;
      }
    };

    const advance = (dt: number, now: number) => {
      const t = now / 1000;
      const m = live.current.mood;
      const since = (now - live.current.since) / 1000;
      const sound = m === "idle" || m === "hearing" ? (live.current.bands?.(leds) ?? null) : null;
      let energy = 0;
      if (sound) {
        for (let i = 0; i < leds; i++) energy += sound[i];
        energy /= leds;
      }

      let target = aim(m, t, since, energy);
      if (grabbed) {
        const p = pointing();
        target = fractionToward(p.dx, p.dy);
      } else if (now - mouse.at < 5000) {
        const p = pointing();
        if (Math.hypot(p.dx, p.dy) > 6) target += (fractionToward(p.dx, p.dy) - target) * STEER[m];
      }
      // A damped spring, in small steps so a slow frame can't overshoot.
      const n = Math.max(1, Math.ceil(dt / 0.008));
      for (let k = 0; k < n; k++) {
        speed += ((clamp01(target) - knob) * 130 - speed * 17) * (dt / n);
        knob = Math.max(-0.02, Math.min(1.02, knob + speed * (dt / n)));
      }

      const rippleAge = (now - ripple.at) / 1000;
      for (let i = 0; i < leds; i++) {
        const f = i / (leds - 1);
        let goal = light(m, f, i, t, sound);
        if (rippleAge < 0.9) {
          const front = Math.abs(f - ripple.from) - rippleAge * 1.15;
          goal = Math.max(goal, Math.exp(-((front / 0.045) ** 2)) * (1 - rippleAge / 0.9));
        }
        const pace = goal > level[i] ? 0.045 : 0.16;
        level[i] += (goal - level[i]) * (1 - Math.exp(-dt / pace));
      }
      const ease = 1 - Math.exp(-dt / 0.18);
      asMeter += ((sound || m === "hearing" ? 1 : 0) - asMeter) * ease;
      asAlarm += ((m === "error" ? 1 : 0) - asAlarm) * ease;
      press += ((grabbed ? 1 : 0) - press) * (1 - Math.exp(-dt / 0.06));
    };

    const paint = () => {
      const size = Math.min(w, h);
      if (size < 8) return;
      g.setTransform(c.width / w, 0, 0, c.height / h, 0, 0);
      g.clearRect(0, 0, w, h);
      g.translate(w / 2, h / 2 + size * 0.035); // the gap is at the bottom, so sit a little low
      const m = live.current.mood;

      // LEDs: rows of short capsules pointing outward.
      const inner = size * 0.335;
      const outer = size * 0.49;
      const pitch = (outer - inner) / rows;
      g.lineCap = "round";
      const width = Math.max(1.5, size * 0.0105);
      for (let row = 0; row < rows; row++) {
        const meterColor = row >= rows - 1 ? red : row >= rows - 2 ? yellow : green;
        const base: Rgb = [0, 1, 2].map((k) => amber[k] + (meterColor[k] - amber[k]) * asMeter) as Rgb;
        const color = blend(base, red, asAlarm);
        const r0 = inner + row * pitch + width * 0.5;
        const r1 = r0 + Math.max(0.1, pitch * 0.62 - width * 0.5);
        for (let i = 0; i < leds; i++) {
          const a = angleAt(i / (leds - 1));
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          const lit = clamp01(level[i] * rows - row);
          g.beginPath();
          g.moveTo(cos * r0, sin * r0);
          g.lineTo(cos * r1, sin * r1);
          g.lineWidth = width;
          g.strokeStyle = "#fff";
          g.globalAlpha = 0.075;
          g.stroke();
          if (lit < 0.03) continue;
          g.strokeStyle = color;
          g.globalAlpha = lit * 0.22;
          g.lineWidth = width * 2.8;
          g.stroke();
          g.globalAlpha = lit;
          g.lineWidth = width;
          g.stroke();
        }
      }
      g.globalAlpha = 1;

      // The knob: a shadow, a knurled skirt that turns, and a dished cap.
      const R = size * 0.275 * (1 - press * 0.025);
      const shade = g.createRadialGradient(0, size * 0.03, R * 0.7, 0, size * 0.03, R * 1.22);
      shade.addColorStop(0, "rgba(0,0,0,0.75)");
      shade.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = shade;
      g.beginPath();
      g.arc(0, size * 0.03, R * 1.22, 0, TURN);
      g.fill();

      const skirt = g.createLinearGradient(0, -R, 0, R);
      skirt.addColorStop(0, "#353c47");
      skirt.addColorStop(1, "#12151a");
      g.fillStyle = skirt;
      g.beginPath();
      g.arc(0, 0, R, 0, TURN);
      g.fill();

      const a = angleAt(knob);
      const notches = size < 150 ? 24 : 40;
      g.lineCap = "butt";
      g.lineWidth = Math.max(1, size * 0.006);
      for (let i = 0; i < notches; i++) {
        const b = a + ((i + 0.5) / notches) * TURN;
        g.strokeStyle = "rgba(0,0,0,0.5)";
        g.beginPath();
        g.moveTo(Math.cos(b) * R * 0.88, Math.sin(b) * R * 0.88);
        g.lineTo(Math.cos(b) * R * 0.985, Math.sin(b) * R * 0.985);
        g.stroke();
      }

      const cap = g.createLinearGradient(0, -R * 0.86, 0, R * 0.86);
      cap.addColorStop(0, "#2f3641");
      cap.addColorStop(1, "#1a1e25");
      g.fillStyle = cap;
      g.beginPath();
      g.arc(0, 0, R * 0.86, 0, TURN);
      g.fill();
      g.strokeStyle = "rgba(255,255,255,0.1)";
      g.lineWidth = 1;
      g.stroke();
      const dish = g.createLinearGradient(0, -R * 0.6, 0, R * 0.6);
      dish.addColorStop(0, "#14171c");
      dish.addColorStop(1, "#2a303a");
      g.fillStyle = dish;
      g.beginPath();
      g.arc(0, 0, R * 0.6, 0, TURN);
      g.fill();

      // The pointer line.
      const line = m === "asleep" ? "#5b6470" : blend(amber, red, asAlarm);
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      g.lineCap = "round";
      g.strokeStyle = line;
      g.shadowColor = line;
      g.shadowBlur = m === "asleep" ? 0 : size * 0.045;
      g.lineWidth = Math.max(2, size * 0.02);
      g.beginPath();
      g.moveTo(cos * R * 0.4, sin * R * 0.4);
      g.lineTo(cos * R * 0.76, sin * R * 0.76);
      g.stroke();
      g.shadowBlur = 0;
    };

    // ── the loop
    let raf = 0;
    let last = 0;
    let onScreen = true;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      // Calm moods don't need every frame.
      const calm = !grabbed && now - mouse.at > 1500 && now - ripple.at > 1000 &&
        (live.current.mood === "asleep" || (live.current.mood === "idle" && asMeter < 0.05));
      if (last && now - last < (calm ? 48 : 14)) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
      last = now;
      advance(dt, now);
      paint();
    };
    const run = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
      if (still.matches) {
        // One settled picture of this mood.
        knob = live.current.mood === "asleep" ? 0 : 0.5;
        speed = 0;
        for (let i = 0; i < leds; i++) level[i] = clamp01(light(live.current.mood, i / (leds - 1), i, 0.4, null));
        asAlarm = live.current.mood === "error" ? 1 : 0;
        asMeter = live.current.mood === "hearing" ? 1 : 0;
        paint();
      } else if (onScreen && !document.hidden) raf = requestAnimationFrame(frame);
    };
    redraw.current = () => {
      if (still.matches) run();
    };

    const resize = new ResizeObserver(() => {
      w = c.clientWidth;
      h = c.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      const small = Math.min(w, h) < 150;
      const count = small ? 31 : 61;
      rows = small ? 3 : 5;
      if (count !== leds) {
        leds = count;
        level = new Float32Array(leds);
      }
      if (still.matches) run();
      else paint();
    });
    resize.observe(c);
    const seen = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      run();
    });
    seen.observe(c);

    // ── the mouse
    const follow = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !grabbed) return;
      if (grabbed) travelled += Math.hypot(e.clientX - mouse.x, e.clientY - mouse.y);
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.at = performance.now();
    };
    const grab = (e: PointerEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.at = performance.now();
      grabbed = true;
      travelled = 0;
      c.setPointerCapture(e.pointerId);
    };
    const release = (e: PointerEvent) => {
      if (!grabbed) return;
      grabbed = false;
      if (e.type === "pointerup" && travelled < 8) {
        const p = pointing();
        ripple = { from: fractionToward(p.dx, p.dy), at: performance.now() };
      }
      if (e.pointerType === "touch") mouse.at = -1e9;
    };
    window.addEventListener("pointermove", follow, { passive: true });
    c.addEventListener("pointerdown", grab);
    c.addEventListener("pointerup", release);
    c.addEventListener("pointercancel", release);
    document.addEventListener("visibilitychange", run);
    still.addEventListener("change", run);

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
      window.removeEventListener("pointermove", follow);
      c.removeEventListener("pointerdown", grab);
      c.removeEventListener("pointerup", release);
      c.removeEventListener("pointercancel", release);
      document.removeEventListener("visibilitychange", run);
      still.removeEventListener("change", run);
      redraw.current = () => {};
    };
  }, []);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={cn("block cursor-grab touch-pan-y active:cursor-grabbing", className)}
    />
  );
}
