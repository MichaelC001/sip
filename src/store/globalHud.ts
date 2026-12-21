/**
 * [INPUT]: NSH 提供应用和主窗口状态。sipApi 和 hudPlacement 确定目标屏幕。
 * [OUTPUT]: showGlobalFeedback 选择提示位置。captureGlobalFeedback 让剪藏各阶段共用同一屏幕。
 * [POS]: 前台用 appStore.notify。后台用 GlobalShortcutHud。过期计时器不能关闭新提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { lifecycle, signal } from "nsh";
import { displays, isAvailable, Window } from "nsh/desktop";
import { sipApi } from "../api/client";
import { hudDisplay } from "../utils/hudPlacement";
import { notify } from "./appStore";

export type GlobalHudTone = "loading" | "success" | "info" | "error";

export interface GlobalHudMessage {
  id: number;
  tone: GlobalHudTone;
  title: string;
  detail?: string;
  displayId?: string;
}

interface Feedback {
  tone: GlobalHudTone;
  title: string;
  detail?: string;
  inAppMessage?: string;
  durationMs?: number;
  forceHud?: boolean;
}

export const globalHudMessage = signal<GlobalHudMessage | null>(null);
let nextHudId = 1;
let hudTimer: ReturnType<typeof setTimeout> | null = null;

export function isMainWindowFocused(): boolean {
  if (!isAvailable) return true;
  const state = Window.get("main")?.state();
  return lifecycle() === "active" && !!state?.focused && state.visible && !state.minimized;
}

function shortcutDisplay() {
  if (!isAvailable) return undefined;
  const screens = displays();
  const primary = screens.find(d => d.primary);
  const pointer = primary && screens.length > 1
    ? sipApi.shortcutPointer(primary.bounds.size.height) : undefined;
  return hudDisplay(screens, Window.get("main")?.state()?.display?.id, pointer)?.id;
}

export function captureGlobalFeedback() {
  const displayId = shortcutDisplay();
  return (opts: Feedback) => showGlobalFeedback(opts, displayId);
}

export function dismissGlobalHud(id?: number): void {
  if (id !== undefined && globalHudMessage()?.id !== id) return;
  if (hudTimer !== null) clearTimeout(hudTimer);
  hudTimer = null;
  globalHudMessage.set(null);
}

export function showGlobalFeedback(opts: Feedback, displayId = shortcutDisplay()): number {
  const id = nextHudId++;
  if (!isAvailable || (!opts.forceHud && isMainWindowFocused())) {
    // 剪藏期间切回 Sip，收起仍在显示的进度。
    dismissGlobalHud();
    const text = opts.inAppMessage ?? (opts.detail ? `${opts.title} · ${opts.detail}` : opts.title);
    notify(text, opts.tone === "error" ? "error" : "info");
    return id;
  }

  if (hudTimer !== null) clearTimeout(hudTimer);
  globalHudMessage.set({ id, displayId, tone: opts.tone, title: opts.title, detail: opts.detail });
  const ttl = opts.durationMs ?? (opts.tone === "loading" ? 20000 : opts.tone === "error" ? 5000 : 3600);
  hudTimer = setTimeout(() => dismissGlobalHud(id), ttl);
  return id;
}
