import { useEffect, useState } from "react";
import { AudioLines, Bot, Loader2, Radar, SlidersHorizontal, Undo2, Wifi } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { connectTo, scanForDesks, undoLast, useAiName, useDesk, startPracticeMode } from "@/lib/desk";

type Tone = "good" | "warn" | "bad" | "off";
const DOT: Record<Tone, string> = {
  good: "bg-success shadow-[0_0_8px_var(--success)]",
  warn: "bg-warning",
  bad: "bg-destructive",
  off: "bg-muted-foreground/50",
};

function Pill({
  tone,
  label,
  value,
  icon,
  className,
  ...rest
}: React.ComponentProps<"button"> & { tone: Tone; label: string; value: string; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-9 min-w-0 items-center gap-2 rounded-full border border-border bg-secondary/60 pr-3 pl-2.5 text-left text-sm pointer-coarse:h-11 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className,
      )}
      {...rest}
    >
      <span className="text-muted-foreground">{icon}</span>
      <span className={cn("size-2 shrink-0 rounded-full", DOT[tone])} />
      <span className="flex min-w-0 gap-1">
        <span className="shrink-0 text-muted-foreground max-sm:sr-only">{label}:</span>
        <span className="truncate max-sm:first-letter:uppercase">{value}</span>
      </span>
    </button>
  );
}

function DeskPill() {
  const socket = useDesk((s) => s.socket);
  const status = useDesk((s) => s.status);
  const scan = useDesk((s) => s.scan);
  const scanning = useDesk((s) => s.scanning);
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState(status.host && !status.simulator ? status.host : "");

  useEffect(() => {
    if (status.host && !status.simulator) setHost(status.host);
  }, [status.host, status.simulator]);

  let tone: Tone = "off";
  let value = "not connected";
  if (socket === "closed") {
    tone = "bad";
    value = "app server offline";
  } else if (status.connected && status.simulator) {
    tone = "warn";
    value = "practice mode";
  } else if (status.connected) {
    tone = "good";
    value = `connected · ${status.host}`;
  } else if (status.host) {
    tone = "bad";
    value = `no reply from ${status.host}`;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Pill tone={tone} label="Desk" value={value} icon={<SlidersHorizontal className="size-4" />} title="Connect to your X32" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3">
        <div>
          <h3 className="text-sm font-semibold">Connect to your X32</h3>
          <p className="text-xs text-muted-foreground">
            The desk and this computer need to be on the same network. The desk's address is on its Setup → Network
            screen.
          </p>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (host.trim()) {
              connectTo(host.trim());
              setOpen(false);
            }
          }}
        >
          <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.50" aria-label="Desk IP address" />
          <Button type="submit" disabled={!host.trim()}>
            <Wifi className="size-4" />
            Connect
          </Button>
        </form>
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={scanForDesks} disabled={scanning}>
            {scanning ? <Loader2 className="size-4 animate-spin" /> : <Radar className="size-4" />}
            Find desk
          </Button>
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => {
              startPracticeMode();
              setOpen(false);
            }}
            title="A pretend desk with a virtual band, for trying things out safely"
          >
            Practice mode
          </Button>
        </div>
        {scan && (
          <div className="space-y-1">
            {scan.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No desk answered. Check that this computer is on the same network as the X32.
              </p>
            )}
            {scan.map((c) => (
              <button
                key={c.ip}
                type="button"
                className="w-full rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => {
                  setHost(c.ip);
                  connectTo(c.ip);
                  setOpen(false);
                }}
              >
                <span className="font-medium">{c.name || "X32"}</span>{" "}
                <span className="text-muted-foreground">
                  {c.ip} · {c.model} {c.firmware}
                </span>
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Practice mode is a pretend desk with a virtual band. Nothing you do there reaches the real desk.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function AudioPill({ onShow }: { onShow: () => void }) {
  const audio = useDesk((s) => s.audio);
  return (
    <Pill
      tone={audio.running ? "good" : "off"}
      label="Sound"
      value={audio.running ? `listening · ${audio.label}` : "not listening"}
      icon={<AudioLines className="size-4" />}
      title="The chat can only hear the band while this is on. Opens Listen & tune."
      onClick={onShow}
    />
  );
}

function ClaudePill() {
  const socket = useDesk((s) => s.socket);
  const backend = useDesk((s) => s.status.backend);
  const model = useDesk((s) => s.status.model);
  const busy = useDesk((s) => s.chat.busy);
  const ai = useAiName();
  return (
    <Pill
      tone={socket !== "open" ? "off" : busy ? "warn" : "good"}
      label={ai}
      value={socket !== "open" ? "waiting" : busy ? "working" : "ready"}
      icon={<Bot className="size-4" />}
      title={
        backend === "local"
          ? `Chat runs on ${model ?? "a local model"}, on this computer, through Ollama.`
          : backend === "api"
            ? "Chat runs on the Claude API."
            : "Chat runs on your Claude subscription through Claude Code."
      }
      className="hidden lg:flex"
    />
  );
}

export function TopBar({ onShowListen }: { onShowListen: () => void }) {
  const connected = useDesk((s) => s.status.connected);
  return (
    <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 sm:px-4">
      <div className="mr-2 flex items-center gap-2">
        <img src="/favicon.svg" alt="" className="size-6" />
        <h1 className="text-[15px] font-semibold tracking-tight">X32 Copilot</h1>
      </div>
      <div className="order-3 grid w-full grid-cols-2 gap-2 md:order-none md:flex md:w-auto">
        <DeskPill />
        <AudioPill onShow={onShowListen} />
        <ClaudePill />
      </div>
      <div className="ml-auto">
        <Button
          variant="outline"
          className="h-9 pointer-coarse:h-11"
          onClick={undoLast}
          disabled={!connected}
          title="Put back the last change made to the desk (by you or the chat)"
        >
          <Undo2 className="size-4" />
          Undo<span className="-ml-1 max-lg:hidden">last change</span>
        </Button>
      </div>
    </header>
  );
}
