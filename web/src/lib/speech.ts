// Speech to text with the browser's own recognizer (Chrome, Edge, Safari), and
// a microphone level for the figure to move with.

type Result = { isFinal: boolean; 0: { transcript: string } };
type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<Result> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
type RecognizerClass = new () => Recognizer;

function recognizer(): RecognizerClass | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}
export const canHearSpeech = () => Boolean(recognizer());

const PROBLEMS: Record<string, string> = {
  "not-allowed": "The microphone isn't allowed for this page. Allow it in your browser's site settings (the icon left of the address), then try again.",
  "service-not-allowed": "This browser has speech recognition turned off. Type your message, or try Chrome.",
  "audio-capture": "No microphone was found. Connect one, then try again.",
  network: "Speech recognition couldn't reach the internet. Check the connection, or type your message.",
};

/** Listen until stopped. `onText` gets everything heard so far. Returns a stop function. */
export function hearSpeech(onText: (settled: string, guess: string) => void, onProblem: (text: string) => void) {
  const Recognizer = recognizer();
  if (!Recognizer) {
    onProblem("This browser can't turn speech into text. Use Chrome, Edge or Safari, or type your message.");
    return () => {};
  }
  const rec = new Recognizer();
  rec.lang = navigator.language || "en-US";
  rec.continuous = true;
  rec.interimResults = true;
  let on = true;
  let before = ""; // from earlier runs: browsers end a run after a silence
  let settled = "";
  let quickEnds = 0;
  let began = Date.now();
  const join = (a: string, b: string) => `${a} ${b}`.trim();
  const fail = (text: string) => {
    on = false;
    onProblem(text);
  };

  rec.onresult = (e) => {
    let done = "";
    let guess = "";
    for (const r of Array.from(e.results)) {
      if (r.isFinal) done = join(done, r[0].transcript.trim());
      else guess = join(guess, r[0].transcript.trim());
    }
    settled = join(before, done);
    if (on) onText(settled, guess);
  };
  rec.onerror = (e) => {
    if (on && PROBLEMS[e.error]) fail(PROBLEMS[e.error]);
  };
  rec.onend = () => {
    if (!on) return;
    before = settled;
    quickEnds = Date.now() - began < 500 ? quickEnds + 1 : 0;
    if (quickEnds > 3) return fail("Speech recognition keeps stopping. Type your message instead.");
    began = Date.now();
    rec.start();
  };
  rec.start();
  return () => {
    on = false;
    rec.abort();
  };
}

/** Follow how loud the microphone is, 0..1. Returns a stop function. */
export function followMic(onLevel: (v: number) => void) {
  let stopped = false;
  let stop = () => {
    stopped = true;
  };
  void (async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const meter = ctx.createAnalyser();
      meter.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(meter);
      const wave = new Float32Array(meter.fftSize);
      const timer = setInterval(() => {
        meter.getFloatTimeDomainData(wave);
        let sum = 0;
        for (const v of wave) sum += v * v;
        const db = 10 * Math.log10(sum / wave.length + 1e-9);
        onLevel(Math.max(0, Math.min(1, (db + 55) / 40)));
      }, 40);
      stop = () => {
        stopped = true;
        clearInterval(timer);
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      };
      if (stopped) stop();
    } catch {
      // Only the figure's movement depends on this; the recognizer reports problems.
    }
  })();
  return () => stop();
}
