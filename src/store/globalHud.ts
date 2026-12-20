/**
 * [INPUT]: depends on signal from "nsh", isAvailable and Window from "nsh/desktop", and notify from ./appStore
 * [OUTPUT]: exports GlobalHudTone, GlobalHudMessage, globalHudMessage, isMainWindowFocused, showGlobalFeedback, and dismissGlobalHud
 * [POS]: Cross-app feedback router for global shortcuts (in-app toast when Sip is focused; floating non-activating desktop HUD pill when Sip is in background)
 * [PROTOCOL]: Update this header on change, then check ../GEMINI.md
 */
import { signal } from "nsh";
import { focusedWindow, isAvailable } from "nsh/desktop";
import { notify } from "./appStore";

export type GlobalHudTone = "loading" | "success" | "info" | "error";

export interface GlobalHudMessage {
  id: number;
  tone: GlobalHudTone;
  title: string;
  detail?: string;
}

export const globalHudMessage = signal<GlobalHudMessage | null>(null);

let nextHudId = 1;
let hudTimer: ReturnType<typeof setTimeout> | null = null;

export function isMainWindowFocused(): boolean {
  if (!isAvailable) return true;
  try {
    return Boolean(focusedWindow());
  } catch {
    return true;
  }
}

export function dismissGlobalHud(id?: number): void {
  const cur = globalHudMessage();
  if (id !== undefined && cur && cur.id !== id) return;
  if (hudTimer) {
    clearTimeout(hudTimer);
    hudTimer = null;
  }
  globalHudMessage.set(null);
}

export function showGlobalFeedback(opts: {
  tone: GlobalHudTone;
  title: string;
  detail?: string;
  inAppMessage?: string;
  durationMs?: number;
  forceHud?: boolean;
}): number {
  const id = nextHudId++;
  const focused = isMainWindowFocused();
  const compactMsg =
    opts.inAppMessage ??
    (opts.detail ? `${opts.title} · ${opts.detail}` : opts.title);

  if (focused || !isAvailable) {
    notify(compactMsg, opts.tone === "error" ? "error" : "info");
  }

  if (isAvailable && (!focused || opts.forceHud)) {
    if (hudTimer) {
      clearTimeout(hudTimer);
      hudTimer = null;
    }
    globalHudMessage.set({
      id,
      tone: opts.tone,
      title: opts.title,
      detail: opts.detail,
    });
    const ttl =
      opts.durationMs ??
      (opts.tone === "loading" ? 20000 : opts.tone === "error" ? 4000 : 2600);
    hudTimer = setTimeout(() => {
      dismissGlobalHud(id);
    }, ttl);
  }

  return id;
}
