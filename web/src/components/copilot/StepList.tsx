// What the assistant did, in the order it did it. Changes to the desk stand
// out in amber with their before and after; reading and listening steps stay
// quiet, and fold into one line once the answer moves on.
import { useState, type ReactNode } from "react";
import { Bookmark, ChevronRight, Ear, Eye, Loader2, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ToolStep } from "@/lib/desk";
import { toolDetails, toolKind, toolResultLine, toolTitle } from "@/lib/words";

const ICONS = { listen: Ear, read: Eye, change: SlidersHorizontal };

/** "-9.0 dB -> -6.0 dB" out of a result line, when it has one short enough to show. */
function beforeAfter(result: string | null) {
  const m = result && /:\s*([^:,]+?)\s*->\s*([^,]+?)$/.exec(result);
  return m && m[1].length + m[2].length < 26 ? { before: m[1], after: m[2] } : null;
}

function Row({
  icon, tone, title, aside, open, onToggle, children,
}: {
  icon: ReactNode;
  tone: "quiet" | "change" | "error";
  title: ReactNode;
  aside?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-lg py-1.5 pr-2 pl-1.5 text-left text-[13px] outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-md [&_svg]:size-3.5",
            tone === "change" && "bg-primary/15 text-primary",
            tone === "error" && "bg-destructive/15 text-destructive",
            tone === "quiet" && "bg-secondary text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <span className={cn("min-w-0 flex-1", tone === "quiet" && "text-muted-foreground")}>{title}</span>
        {aside}
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150", open && "rotate-90")}
        />
      </button>
      {open && <div className="mt-0.5 mb-1.5 ml-[17px] space-y-0.5 border-l border-border pl-[21px] text-xs text-muted-foreground">{children}</div>}
    </li>
  );
}

function Step({ step, nameOf }: { step: ToolStep; nameOf: (id: string) => string }) {
  const [open, setOpen] = useState(false);
  const kind = toolKind(step.name);
  const running = step.state === "running";
  const failed = step.state === "error";
  const saved = step.name === "save_snapshot"; // changes nothing on the desk
  const Icon = failed ? TriangleAlert : saved ? Bookmark : ICONS[kind];
  const result = toolResultLine(step.name, step.result);
  const lines = toolDetails(step.name, step.input);
  if (result) lines.push(result.replaceAll("->", "→"));
  else if (failed && step.result) lines.push(step.result.slice(0, 220));
  const moved = kind === "change" && !failed ? beforeAfter(result) : null;
  return (
    <Row
      icon={running ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Icon />}
      tone={failed ? "error" : kind === "change" && !saved ? "change" : "quiet"}
      title={toolTitle(step.name, step.input, running, nameOf)}
      aside={
        failed ? (
          <span className="shrink-0 text-xs text-destructive">Not done</span>
        ) : (
          moved && (
            <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
              <span className="text-muted-foreground">{moved.before} → </span>
              {moved.after}
            </span>
          )
        )
      }
      open={open}
      onToggle={() => setOpen(!open)}
    >
      {lines.length ? lines.map((l, i) => <p key={i} className="break-words">{l}</p>) : <p>{running ? "Working…" : "Done."}</p>}
    </Row>
  );
}

export function StepList({ steps, live, nameOf }: { steps: ToolStep[]; live: boolean; nameOf: (id: string) => string }) {
  const [open, setOpen] = useState(false);
  const looks = steps.filter((s) => toolKind(s.name) !== "change" && s.state === "done");
  if (live || looks.length < 2)
    return (
      <ul className="space-y-0.5">
        {steps.map((s) => (
          <Step key={s.id} step={s} nameOf={nameOf} />
        ))}
      </ul>
    );
  const heard = looks.filter((s) => toolKind(s.name) === "listen").length;
  const read = looks.length - heard;
  const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
  return (
    <ul className="space-y-0.5">
      <Row
        icon={heard ? <Ear /> : <Eye />}
        tone="quiet"
        title={[heard && `Listened ${times(heard)}`, read && `${heard ? "read" : "Read"} the desk ${times(read)}`].filter(Boolean).join(", ")}
        open={open}
        onToggle={() => setOpen(!open)}
      >
        {looks.map((s) => (
          <p key={s.id}>{toolTitle(s.name, s.input, false, nameOf)}</p>
        ))}
      </Row>
      {steps
        .filter((s) => !looks.includes(s))
        .map((s) => (
          <Step key={s.id} step={s} nameOf={nameOf} />
        ))}
    </ul>
  );
}
