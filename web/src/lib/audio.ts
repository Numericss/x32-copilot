// The browser-side audio analyzer, shared by the Listen & tune panel and by
// the store (which answers Claude's analyze_audio requests with it).
import { Analyzer } from "@/lib/analyzer.js";

export const analyzer = new Analyzer();

// Handy for debugging in the browser console.
(window as unknown as { x32copilot?: unknown }).x32copilot = { analyzer };
