// Plain-language names for channels, values and Claude's tool steps.

export function stripShort(id: string) {
  const m = /^(ch|bus|fxrtn|dca)(\d+)$/.exec(id);
  if (!m) return id;
  const n = m[2];
  return m[1] === "ch" ? `Ch ${n}` : m[1] === "bus" ? `Bus ${n}` : m[1] === "fxrtn" ? `FX return ${n}` : `DCA ${n}`;
}

/** "Kick (ch 1)" when named, "Ch 1" when not. */
export function stripLabel(id: string, name?: string) {
  const short = stripShort(id);
  return name ? `${name} (${short.toLowerCase()})` : short;
}

export function dbText(db: number | "-inf" | undefined, digits = 1) {
  if (db === undefined) return "–";
  if (db === "-inf" || !Number.isFinite(db)) return "off (−∞)";
  return `${db > 0 ? "+" : ""}${db.toFixed(digits)} dB`;
}

export function shortDb(db: number) {
  if (!Number.isFinite(db)) return "−∞";
  const v = Math.round(db * 10) / 10 || 0; // never "-0.0"
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;
}

export function hzText(hz: number) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}

export const EQ_TYPE_WORDS: Record<string, string> = {
  LCut: "Low cut",
  LShv: "Low shelf",
  PEQ: "Bell",
  VEQ: "Vintage bell",
  HShv: "High shelf",
  HCut: "High cut",
};

/** How loud a channel's input is, in words. */
export function levelWords(peak: number | undefined) {
  if (peak === undefined || !Number.isFinite(peak) || peak <= -90) return { text: "No signal", tone: "muted" as const };
  if (peak > -6) return { text: "Hot: close to clipping", tone: "bad" as const };
  if (peak > -24) return { text: "Good level", tone: "good" as const };
  if (peak > -45) return { text: "Quiet", tone: "warn" as const };
  return { text: "Very quiet", tone: "muted" as const };
}

// ─────────────────────────────────────────────────────────── tool steps

type Input = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v));
const signed = (v: number, unit: string) => `${v > 0 ? "+" : ""}${v} ${unit}`;

/**
 * One line saying what Claude did (or is doing) in a tool step.
 * `nameOf` turns a strip id into "Kick (ch 1)".
 */
export function toolTitle(name: string, input: Input, running: boolean, nameOf: (id: string) => string) {
  const s = input.strip ? nameOf(String(input.strip)) : "";
  const ing = (doing: string, did: string) => (running ? doing : did);
  switch (name) {
    case "get_mixer_overview":
      return ing("Looking over the whole desk", "Looked over the whole desk");
    case "get_strip":
      return ing(`Reading ${s}`, `Read ${s}`);
    case "set_fader":
      if (input.change_db !== undefined) return ing(`Changing ${s} volume by ${signed(num(input.change_db), "dB")}`, `Changed ${s} volume by ${signed(num(input.change_db), "dB")}`);
      return ing(`Setting ${s} volume to ${input.db} dB`, `Set ${s} volume to ${input.db} dB`);
    case "set_mute":
      return input.muted ? ing(`Muting ${s}`, `Muted ${s}`) : ing(`Unmuting ${s}`, `Unmuted ${s}`);
    case "set_pan":
      return ing(`Panning ${s}`, `Panned ${s}`);
    case "set_eq_band":
      return ing(`Shaping the tone of ${s} (EQ band ${input.band})`, `Shaped the tone of ${s} (EQ band ${input.band})`);
    case "set_hpf":
      return ing(`Setting the low cut on ${s}`, `Set the low cut on ${s}`);
    case "set_dynamics":
      return ing(`Adjusting the compressor on ${s}`, `Adjusted the compressor on ${s}`);
    case "set_gate":
      return ing(`Adjusting the noise gate on ${s}`, `Adjusted the noise gate on ${s}`);
    case "set_trim":
      return ing(`Adjusting input gain on ${s}`, `Adjusted input gain on ${s}`);
    case "set_send": {
      const bus = nameOf(`bus${input.bus}`);
      return ing(`Changing how much of ${s} goes to ${bus}`, `Changed how much of ${s} goes to ${bus}`);
    }
    case "get_fx":
      return ing(`Reading effect ${input.slot}`, `Read effect ${input.slot}`);
    case "set_fx":
      return ing(`Changing effect ${input.slot}`, `Changed effect ${input.slot}`);
    case "analyze_audio": {
      const ch = Array.isArray(input.channels) ? input.channels.map((c) => nameOf(`ch${c}`)).join(", ") : "the band";
      return ing(`Listening to ${ch}`, `Listened to ${ch}`);
    }
    case "save_snapshot":
      return ing(`Saving a snapshot "${input.name}"`, `Saved a snapshot "${input.name}"`);
    case "recall_snapshot":
      return ing(`Restoring snapshot "${input.name}"`, `Restored snapshot "${input.name}"`);
    case "undo_changes":
      return ing("Undoing changes", "Undid changes");
    case "osc_get":
      return ing(`Reading ${input.address}`, `Read ${input.address}`);
    case "osc_set":
      return ing(`Setting ${input.address}`, `Set ${input.address}`);
    default:
      return ing(`Running ${name}`, `Ran ${name}`);
  }
}

const KEY_WORDS: Record<string, string> = {
  db: "volume",
  change_db: "change",
  freq_hz: "frequency",
  gain_db: "boost/cut",
  q: "width (Q)",
  threshold_db: "threshold",
  range_db: "range",
  attack_ms: "attack",
  release_ms: "release",
  makeup_db: "makeup gain",
  trim_db: "input gain",
  level_db: "level",
  eq_on: "EQ",
  on: "on",
  seconds: "seconds",
};

/** The details of a step's request, as short "label: value" lines. */
export function toolDetails(name: string, input: Input) {
  const out: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (k === "strip" || k === "allow_large_change") continue;
    if (name === "analyze_audio" && k === "channels") continue;
    let val: string;
    if (typeof v === "boolean") val = v ? "on" : "off";
    else if (Array.isArray(v)) val = v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ");
    else if (v && typeof v === "object") val = JSON.stringify(v);
    else if (k.endsWith("_hz")) val = hzText(num(v));
    else if (k.endsWith("_db") || k === "db") val = `${v} dB`;
    else if (k.endsWith("_ms")) val = `${v} ms`;
    else val = String(v);
    out.push(`${KEY_WORDS[k] ?? k.replace(/_/g, " ")}: ${val}`);
  }
  return out;
}

/** Short result text worth showing, or null when the result is a data dump. */
export function toolResultLine(name: string, result: string | undefined) {
  if (!result) return null;
  if (name.startsWith("get_") || name === "analyze_audio" || name === "osc_get") return null;
  const t = result.trim();
  if (t.startsWith("{") || t.startsWith("[")) return null;
  return t.length > 220 ? `${t.slice(0, 220)}…` : t;
}

export type ToolKind = "read" | "listen" | "change";
export function toolKind(name: string): ToolKind {
  if (name === "analyze_audio") return "listen";
  if (name.startsWith("get_") || name === "osc_get") return "read";
  return "change";
}
