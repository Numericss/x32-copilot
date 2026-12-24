import { useCallback, useEffect, useRef, useState } from "react";
import { Play, RefreshCw, Square, Usb } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TickSlider } from "@/components/copilot/TickSlider";
import { cn } from "@/lib/utils";
import { analyzer } from "@/lib/audio";
import { getDesk, loadBandStrips, setAudio, syncBandMix, useDesk } from "@/lib/desk";
import { Analyzer, drawSpectrum } from "@/lib/analyzer.js";
import { noteFromFreq, pad2 } from "@shared/x32map.js";
import { eqStateOf } from "@/app/ChannelDetail";

const X32_RE = /x-?usb|x32|behringer/i;
const ASK = "__ask__";
const VIRTUAL = "virtual";

type Device = { deviceId: string; label: string };

function useDevices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const refresh = useCallback(async () => {
    try {
      const list = (await Analyzer.listInputs()) as MediaDeviceInfo[];
      setDevices(list.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Audio input ${i + 1}` })));
      return list;
    } catch {
      return [];
    }
  }, []);
  useEffect(() => {
    void refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  const labelled = devices.some((d) => !/^Audio input \d+$/.test(d.label));
  const x32 = devices.find((d) => X32_RE.test(d.label)) ?? null;
  return { devices, refresh, labelled, x32 };
}

/** Spectrum and tuner, drawn in their own loop so React never re-renders per frame. */
function Display() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const note = useRef<HTMLSpanElement>(null);
  const oct = useRef<HTMLSpanElement>(null);
  const cents = useRef<HTMLSpanElement>(null);
  const hz = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const running = useDesk((s) => s.audio.running);

  useEffect(() => {
    let raf = 0;
    let lastFrame = 0;
    let smooth = 0;
    let seen = 0;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (t - lastFrame < 33) return;
      lastFrame = t;
      const c = canvas.current;
      if (!c) return;
      const data = analyzer.running ? analyzer.readDisplay() : null;
      const d = getDesk().detail;
      const overlay = d && d.strip === `ch${analyzer.displayCh}` ? eqStateOf(d) : null;
      drawSpectrum(c, data, overlay);
      const p = data?.pitch;
      const now = performance.now();
      const n = p ? noteFromFreq(p.freq, analyzer.a4) : null;
      if (p && n) {
        smooth = seen && now - seen < 300 ? smooth * 0.6 + n.cents * 0.4 : n.cents;
        seen = now;
        if (note.current) note.current.textContent = n.name;
        if (oct.current) oct.current.textContent = String(n.octave);
        if (cents.current) cents.current.textContent = `${smooth >= 0 ? "+" : ""}${Math.round(smooth)} cents`;
        if (hz.current) hz.current.textContent = `${p.freq.toFixed(1)} Hz`;
        if (needle.current) {
          needle.current.style.left = `${50 + Math.max(-50, Math.min(50, smooth))}%`;
          needle.current.style.opacity = "1";
        }
        if (box.current) box.current.dataset.tune = Math.abs(smooth) <= 8 ? "in" : "off";
      } else if (now - seen > 700) {
        if (needle.current) needle.current.style.opacity = "0.25";
        if (box.current) box.current.dataset.tune = "";
      }
      if (!analyzer.running) {
        // Nothing moving: one frame is enough until it starts.
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    raf = requestAnimationFrame(frame);
    const ro = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(frame);
    });
    if (canvas.current) ro.observe(canvas.current);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [running]);

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_220px]">
      <div>
        <canvas ref={canvas} className="h-[150px] w-full rounded-lg" aria-label="Spectrum of the channel you're listening to" />
        <p className="mt-1 text-xs text-muted-foreground">
          The green shape is the sound by pitch, low on the left, high on the right. The amber line is the channel's EQ.
        </p>
      </div>
      <div
        ref={box}
        className="group flex flex-col items-center justify-center rounded-lg border border-border bg-[var(--well)] p-3 data-[tune=in]:border-success/60"
        aria-label="Tuner"
      >
        <div className="flex items-baseline gap-0.5">
          <span ref={note} className="text-4xl font-semibold tabular-nums group-data-[tune=in]:text-success group-data-[tune=off]:text-warning">
            –
          </span>
          <span ref={oct} className="text-sm text-muted-foreground" />
        </div>
        <div className="relative mt-2 h-2 w-full rounded-full bg-secondary">
          <div className="absolute top-[-3px] left-1/2 h-3.5 w-px bg-success/70" />
          <div ref={needle} className="absolute top-[-4px] h-4 w-1 -translate-x-1/2 rounded-full bg-primary opacity-25 transition-[left] duration-100" style={{ left: "50%" }} />
        </div>
        <div className="mt-2 flex w-full justify-between text-xs text-muted-foreground tabular-nums">
          <span ref={cents}>flat ← → sharp</span>
          <span ref={hz} />
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">Green when within 8 cents.</p>
      </div>
    </div>
  );
}

export function SoundPanel() {
  const simulator = useDesk((s) => s.status.simulator);
  const connected = useDesk((s) => s.status.connected);
  const audio = useDesk((s) => s.audio);
  const { devices, refresh, labelled, x32 } = useDevices();
  const [source, setSource] = useState<string>("");
  const [listen, setListenMode] = useState<"off" | "channel" | "mix">("off");
  const [a4, setA4] = useState(440);
  const [busy, setBusy] = useState(false);

  // Pick a sensible source: the practice band in practice mode, otherwise the
  // X32's USB audio when the computer can see it. A source you chose yourself stays
  // chosen while it's still plugged in.
  const picked = useRef(false);
  useEffect(() => {
    if (audio.running) return;
    setSource((cur) => {
      const stillThere = cur === VIRTUAL || devices.some((d) => d.deviceId === cur);
      if (picked.current && stillThere) return cur;
      picked.current = false;
      if (simulator) return VIRTUAL;
      if (x32) return x32.deviceId;
      if (!labelled) return ASK;
      return devices[0]?.deviceId ?? ASK;
    });
  }, [simulator, devices, labelled, x32, audio.running]);
  const pickSource = (v: string) => {
    picked.current = true;
    setSource(v);
  };

  const channelCount = audio.running ? audio.channels : source === VIRTUAL ? 8 : x32 && source === x32.deviceId ? 32 : 2;
  const names = useDesk((s) => s.values);

  const start = async () => {
    if (analyzer.running) {
      await analyzer.stop();
      setAudio({ running: false, label: "", channels: 0 });
      return;
    }
    setBusy(true);
    try {
      let src = source;
      if (src === ASK) {
        // Ask once, so device names (and the X32's USB input) show up.
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        const list = (await refresh()) as MediaDeviceInfo[];
        const found = list.find((d) => X32_RE.test(d.label));
        src = found?.deviceId ?? list[0]?.deviceId ?? "";
        setSource(src);
      }
      analyzer.a4 = a4;
      const info = await analyzer.start(src);
      analyzer.setListen(listen === "mix" && !analyzer.band ? "channel" : listen);
      setAudio({ running: true, label: info.label, channels: info.channels, displayCh: analyzer.displayCh, source: src });
      if (src !== VIRTUAL && info.channels <= 2)
        toast("This input has only 2 channels. To hear any X32 channel, connect the X32's USB audio (all 32 channels).");
      if (src === VIRTUAL) {
        syncBandMix();
        loadBandStrips();
        if (!getDesk().status.simulator) toast("The practice band is a test signal, meant for practice mode.");
      }
      void refresh();
    } catch (err) {
      toast.error(`Couldn't start listening: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const showUsbNotice = connected && !simulator && labelled && !x32;

  return (
    <section id="listen" className="panel scroll-mt-4 p-4" aria-label="Listen and tune">
      <header className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Listen &amp; tune</h2>
          <p className="text-xs text-muted-foreground">
            Lets the app and the chat hear the band: see each channel's sound and check tuning.
          </p>
        </div>
        <Button onClick={start} disabled={busy} variant={audio.running ? "secondary" : "default"}>
          {audio.running ? <Square className="size-4" /> : <Play className="size-4" />}
          {audio.running ? "Stop listening" : "Start listening"}
        </Button>
      </header>

      {showUsbNotice && (
        <div className="mb-3 flex gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
          <Usb className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="space-y-1">
            <p className="font-medium">This computer can't see the desk's USB audio yet.</p>
            <p className="text-xs text-muted-foreground">
              Use a USB cable from the X-USB card on the back of the X32 straight to the computer (a hub can stop it
              working). When it's right, "X-USB" appears in the list below. Until then you can use the computer's own mic.
            </p>
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              <RefreshCw className="size-3.5" />
              Look again
            </Button>
          </div>
        </div>
      )}

      <div className="mb-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Audio from</p>
          <Select value={source} onValueChange={pickSource} disabled={audio.running}>
            <SelectTrigger className="w-full pointer-coarse:h-11!" aria-label="Audio from">
              <SelectValue placeholder="Choose an input" />
            </SelectTrigger>
            <SelectContent>
              {devices
                .filter((d) => d.deviceId)
                .map((d) => (
                  <SelectItem key={d.deviceId} value={d.deviceId}>
                    {X32_RE.test(d.label) ? `X32 USB audio (${d.label})` : d.label}
                  </SelectItem>
                ))}
              {!labelled && <SelectItem value={ASK}>Find desk audio (asks to use the microphone)</SelectItem>}
              <SelectItem value={VIRTUAL}>Practice band</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Channel</p>
          <Select
            value={String(Math.min(audio.displayCh, channelCount))}
            onValueChange={(v) => {
              const n = Number(v);
              if (analyzer.running) analyzer.setDisplayChannel(n);
              else analyzer.displayCh = n;
              setAudio({ displayCh: n });
            }}
          >
            <SelectTrigger className="w-full pointer-coarse:h-11!" aria-label="Channel to show">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: channelCount }, (_, i) => i + 1).map((c) => {
                const name = String(names[`/ch/${pad2(c)}/config/name`] ?? "");
                return (
                  <SelectItem key={c} value={String(c)}>
                    {c}
                    {name ? ` · ${name}` : ""}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Play through this computer</p>
          <Select
            value={listen}
            onValueChange={(v) => {
              let mode = v as typeof listen;
              if (mode === "mix" && analyzer.running && !analyzer.band) {
                toast("Whole mix only works with the practice band; playing this channel instead.");
                mode = "channel";
              }
              setListenMode(mode);
              analyzer.setListen(mode);
            }}
          >
            <SelectTrigger className="w-full pointer-coarse:h-11!" aria-label="Play through this computer">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">Off</SelectItem>
              <SelectItem value="channel">This channel</SelectItem>
              <SelectItem value="mix">Whole mix (practice band only)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Tuning reference: A4 = {a4} Hz</p>
          <TickSlider
            min={430}
            max={450}
            origin={440}
            marks={[430, 440, 450]}
            format={(v) => `${v} Hz`}
            label="Tuning reference"
            value={a4}
            onChange={(v) => {
              setA4(v);
              analyzer.a4 = v;
            }}
          />
        </div>
      </div>

      <p className={cn("mb-2 text-xs", audio.running ? "text-success" : "text-muted-foreground")}>
        {audio.running
          ? `Listening to ${audio.label} · ${audio.channels} channel${audio.channels === 1 ? "" : "s"}. The chat can now hear the band.`
          : "Not listening. The chat can't hear the band until you press Start listening."}
      </p>
      <Display />
    </section>
  );
}
