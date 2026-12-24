import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { followMic, hearSpeech } from "@/lib/speech";

/** Talk instead of typing: shows the words as they're heard, then sends them. */
export function VoiceInput({ level, onSend, onClose }: { level: RefObject<number>; onSend: (text: string) => void; onClose: () => void }) {
  const [settled, setSettled] = useState("");
  const [guess, setGuess] = useState("");
  const [problem, setProblem] = useState("");
  const send = useRef<HTMLButtonElement>(null);
  const words = `${settled} ${guess}`.trim();

  useEffect(() => {
    send.current?.focus();
    const stopSpeech = hearSpeech(
      (s, g) => {
        setSettled(s);
        setGuess(g);
      },
      setProblem,
    );
    const stopMic = followMic((v) => {
      level.current = v;
    });
    return () => {
      stopSpeech();
      stopMic();
      level.current = 0;
    };
  }, [level]);

  return (
    <div role="group" aria-label="Voice input" className="flex min-h-0 flex-1 flex-col px-5 pb-4" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="min-h-0 flex-1 overflow-y-auto pt-2 text-center text-xl leading-snug text-balance" aria-live="polite">
        {words ? (
          <p>
            {settled} <span className="text-muted-foreground">{guess}</span>
          </p>
        ) : (
          <p className={problem ? "mx-auto max-w-sm text-base text-warning" : "text-muted-foreground"}>
            {problem || "Say what you'd like to change"}
          </p>
        )}
        {words && problem && <p className="mt-3 text-sm text-warning">{problem}</p>}
      </div>
      <div className="mt-4 flex justify-center gap-2">
        <Button variant="secondary" size="lg" onClick={onClose}>
          Cancel
        </Button>
        {/* Not `disabled`, so it can hold the focus from the start. */}
        <Button ref={send} size="lg" aria-disabled={!words} className="aria-disabled:opacity-50" onClick={() => words && onSend(words)}>
          <ArrowUp className="size-4" />
          Send
        </Button>
      </div>
      <p className="mt-3 text-center text-xs text-muted-foreground">Your browser turns the speech into text, and some browsers use an online service for it.</p>
    </div>
  );
}
