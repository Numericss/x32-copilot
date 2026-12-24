// The message box: grows with the text, Enter sends, Shift+Enter starts a new
// line. While the assistant works, a light runs along its top edge and the
// send button becomes Stop.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, Mic, Square } from "lucide-react";
import { cn } from "@/lib/utils";

const ROUND =
  "grid size-9 shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11";

type Props = {
  busy: boolean;
  placeholder: string;
  note: string;
  onSend: (text: string) => void;
  onStop: () => void;
  onMic: () => void;
  onTyping: (hasText: boolean) => void;
};

export function Composer({ busy, placeholder, note, onSend, onStop, onMic, onTyping }: Props) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const ready = text.trim().length > 0;

  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    b.style.height = "0";
    b.style.height = `${Math.min(b.scrollHeight, 168)}px`;
  }, [text]);

  const submit = () => {
    if (!ready || busy) return;
    onSend(text.trim());
    setText("");
    onTyping(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onClick={(e) => e.target === e.currentTarget && box.current?.focus()}
      className="relative overflow-hidden rounded-2xl border border-input bg-popover pt-3 pr-2 pb-2 pl-4 transition-colors focus-within:border-primary/70"
    >
      {busy && (
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[2px] overflow-hidden">
          <span className="running-light absolute inset-y-0 left-0 w-1/3" />
        </span>
      )}
      <textarea
        ref={box}
        value={text}
        rows={1}
        aria-label="Message"
        placeholder={placeholder}
        onKeyDown={key}
        onChange={(e) => {
          setText(e.target.value);
          onTyping(e.target.value.trim().length > 0);
        }}
        className="block w-full resize-none bg-transparent pr-2 text-[15px] leading-6 outline-none placeholder:text-muted-foreground pointer-coarse:text-base"
      />
      <div className="mt-1 flex items-center gap-1.5">
        <span className="mr-auto truncate text-xs text-muted-foreground">{note}</span>
        <button type="button" onClick={onMic} disabled={busy} aria-label="Speak instead of typing" title="Speak instead of typing" className={cn(ROUND, "text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40")}>
          <Mic className="size-[18px]" />
        </button>
        {busy ? (
          <button type="button" onClick={onStop} aria-label="Stop" title="Stop" className={cn(ROUND, "bg-foreground text-background hover:bg-foreground/85")}>
            <Square className="size-3.5 fill-current" />
          </button>
        ) : (
          <button type="submit" disabled={!ready} aria-label="Send" title="Send" className={cn(ROUND, "bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-secondary disabled:text-muted-foreground")}>
            <ArrowUp className="size-[18px]" />
          </button>
        )}
      </div>
    </form>
  );
}
