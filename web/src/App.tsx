import { useRef, useState } from "react";
import { AudioLines, MessageSquare, SlidersVertical } from "lucide-react";
import { Toaster } from "sonner";
import { TopBar } from "@/app/TopBar";
import { Mixer } from "@/app/Mixer";
import { ChannelDetail } from "@/app/ChannelDetail";
import { SoundPanel } from "@/app/SoundPanel";
import { ChatPanel } from "@/app/ChatPanel";
import { useDesk } from "@/lib/desk";
import { cn } from "@/lib/utils";

const VIEWS = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "mixer", label: "Mixer", icon: SlidersVertical },
  { id: "listen", label: "Listen", icon: AudioLines },
] as const;
type View = (typeof VIEWS)[number]["id"];

/** Wide screens show everything; phones and tablets show one part at a time. */
export default function App() {
  const [view, setView] = useState<View>("chat");
  const busy = useDesk((s) => s.chat.busy);
  const desk = useRef<HTMLDivElement>(null);

  return (
    <>
      <div className="flex h-full flex-col">
        <TopBar
          onShowListen={() => {
            setView("listen");
            requestAnimationFrame(() => document.getElementById("listen")?.scrollIntoView({ behavior: "smooth", block: "start" }));
          }}
        />
        <main className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 p-2 sm:p-3 lg:grid-cols-[minmax(0,1fr)_minmax(380px,440px)] xl:grid-cols-[minmax(0,1fr)_minmax(420px,500px)]">
          <div className={cn("min-h-0 min-w-0 lg:order-2 lg:block", view !== "chat" && "hidden")}>
            <ChatPanel />
          </div>
          <div
            ref={desk}
            className={cn(
              "min-h-0 min-w-0 overflow-y-auto overscroll-contain rounded-2xl [scrollbar-width:thin] lg:order-1 lg:block lg:pr-1",
              view === "chat" && "hidden",
            )}
          >
            <div className={cn("space-y-3 lg:mb-3 lg:block", view === "listen" && "hidden")}>
              <Mixer />
              <ChannelDetail />
            </div>
            <div className={cn("lg:block", view === "mixer" && "hidden")}>
              <SoundPanel />
            </div>
          </div>
        </main>
        <nav aria-label="Parts of the app" className="grid grid-cols-3 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden">
          {VIEWS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setView(id);
                desk.current?.scrollTo(0, 0); // Mixer and Listen share one scroller
              }}
              aria-current={view === id ? "page" : undefined}
              className={cn(
                "relative flex h-14 flex-col items-center justify-center gap-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                view === id ? "text-primary" : "text-muted-foreground",
              )}
            >
              <Icon className="size-5" />
              {label}
              {id === "chat" && busy && view !== "chat" && (
                <span className="absolute top-2 left-1/2 ml-3 size-2 rounded-full bg-primary" aria-label="working" />
              )}
            </button>
          ))}
        </nav>
      </div>
      <Toaster theme="dark" position="bottom-left" mobileOffset={{ bottom: 72 }} richColors closeButton />
    </>
  );
}
