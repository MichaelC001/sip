/**
 * [INPUT]: depends on signal from "nsh", KeyEvent from "nsh/types", GlobalShortcut from "nsh/desktop", isMacPlatform from "../components/SipTooltip", and GlobalShortcutActionId / GlobalShortcutBinding / SipSettings from "../types"
 * [OUTPUT]: exports GLOBAL_SHORTCUT_DEFS, normalizeShortcut, formatGlobalShortcutParts, formatGlobalShortcutLabel, keyEventToShortcut, resolveGlobalShortcuts, findGlobalShortcutConflict, buildGlobalShortcutsPatch, activeRecordingShortcutId, isRecordingShortcut, startShortcutRecording, stopShortcutRecording, cancelActiveShortcutRecording, feedRecordedKeystroke, globalShortcutStatuses, syncAllGlobalShortcuts, suspendGlobalShortcuts, and unregisterAllGlobalShortcuts
 * [POS]: Unified system-wide global shortcut registry, keycap formatting, Rockshot-style keystroke capture/validation, conflict detection, and OS registration coordinator
 * [PROTOCOL]: Update this header on change, then check ../GEMINI.md
 */
import { signal } from "nsh";
import type { KeyEvent } from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import { isMacPlatform } from "../components/SipTooltip";
import type {
  GlobalShortcutActionId,
  GlobalShortcutBinding,
  SipSettings,
} from "../types";

export interface GlobalShortcutDef {
  id: GlobalShortcutActionId;
  title: string;
  description: string;
  defaultShortcut: string;
  defaultEnabled: boolean;
  category: "capture" | "window" | "media";
}

export const GLOBAL_SHORTCUT_DEFS: readonly GlobalShortcutDef[] = [
  {
    id: "clipClipboard",
    title: "静默剪藏剪贴板",
    description: "在后台将剪贴板链接（网页/微信/X/音视频）或文字闪念收入 Sip，并弹出轻提示反馈",
    defaultShortcut: "alt+mod+o",
    defaultEnabled: true,
    category: "capture",
  },
  {
    id: "openClipboard",
    title: "剪贴板链接直读",
    description: "唤起 Sip 并立即提取剪贴板链接进入双语精读或音视频预览（默认留空，按需设置）",
    defaultShortcut: "",
    defaultEnabled: true,
    category: "capture",
  },
  {
    id: "toggleWindow",
    title: "唤起 / 隐藏 Sip",
    description: "在任意应用中一键显示或收起 Sip 主窗口（默认留空，按需设置）",
    defaultShortcut: "",
    defaultEnabled: true,
    category: "window",
  },
  {
    id: "openCommand",
    title: "全局速搜与命令面板",
    description: "唤起 Sip 并直接打开跨文章、书籍、播客与金句的全局搜索（默认留空，按需设置）",
    defaultShortcut: "",
    defaultEnabled: true,
    category: "window",
  },
  {
    id: "togglePlayback",
    title: "后台播放 / 暂停音视频",
    description: "无需切回 Sip，随时暂停或继续当前播客或视频播放（默认留空，按需设置）",
    defaultShortcut: "",
    defaultEnabled: true,
    category: "media",
  },
];

const GLOBAL_SHORTCUT_DEF_MAP: Record<GlobalShortcutActionId, GlobalShortcutDef> =
  GLOBAL_SHORTCUT_DEFS.reduce(
    (acc, def) => {
      acc[def.id] = def;
      return acc;
    },
    {} as Record<GlobalShortcutActionId, GlobalShortcutDef>
  );

const LEGACY_CLIP_DEFAULT = "alt+shift+s";

export interface GlobalShortcutStatus {
  registered: string | null;
  error: string | null;
}

export type GlobalShortcutActionHandlers = Record<GlobalShortcutActionId, () => void>;

export interface ResolvedGlobalShortcuts {
  masterEnabled: boolean;
  bindings: Record<GlobalShortcutActionId, GlobalShortcutBinding>;
}

export type KeyCaptureResult =
  | { kind: "cancel" }
  | { kind: "clear" }
  | { kind: "ignore" }
  | { kind: "invalid"; reason: string }
  | { kind: "shortcut"; shortcut: string };

const MODIFIER_KEYS = new Set([
  "meta",
  "os",
  "super",
  "command",
  "control",
  "ctrl",
  "alt",
  "option",
  "altgraph",
  "shift",
  "capslock",
  "numlock",
  "scrolllock",
  "fn",
  "fnlock",
]);

const MOD_ALIASES: Record<string, "ctrl" | "alt" | "shift" | "mod"> = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  mod: "mod",
  cmdorctrl: "mod",
  cmd: "mod",
  command: "mod",
  meta: "mod",
  super: "mod",
  win: "mod",
};

const MOD_ORDER: readonly ("ctrl" | "alt" | "shift" | "mod")[] = [
  "ctrl",
  "alt",
  "shift",
  "mod",
];

// Reverse map for macOS Option-key characters when GPUI reports e.code === ""
const MAC_OPTION_KEY_MAP: Record<string, string> = {
  "å": "a", "Å": "a",
  "∫": "b", "ı": "b",
  "ç": "c", "Ç": "c",
  "∂": "d", "Î": "d",
  "´": "e",
  "ƒ": "f", "Ï": "f",
  "©": "g", "˝": "g",
  "˙": "h", "Ó": "h",
  "ˆ": "n", "˜": "n",
  "∆": "j", "Ô": "j",
  "˚": "k", "": "k",
  "¬": "l", "Ò": "l",
  "µ": "m", "Â": "m",
  "ø": "o", "Ø": "o",
  "π": "p", "∏": "p",
  "œ": "q", "Œ": "q",
  "®": "r", "‰": "r",
  "ß": "s", "Í": "s",
  "†": "t", "ˇ": "t",
  "¨": "u",
  "√": "v", "◊": "v",
  "∑": "w", "„": "w",
  "≈": "x", "˛": "x",
  "¥": "y", "Á": "y",
  "Ω": "z", "¸": "z",
  "\u00a0": "space",
  "¡": "1", "™": "2", "£": "3", "¢": "4", "∞": "5",
  "§": "6", "¶": "7", "•": "8", "ª": "9", "º": "0",
  "–": "minus", "—": "minus",
  "≠": "plus", "±": "plus",
  "“": "[", "”": "[", "‘": "]", "’": "]",
  "«": "\\", "»": "\\",
  "…": ";", "æ": "'", "Æ": "'",
  "≤": ",", "≥": ".", "÷": "/",
  "`": "`",
};

const SHIFTED_SYMBOL_MAP: Record<string, string> = {
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  "_": "minus",
  "+": "plus",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  "\"": "'",
  "<": ",",
  ">": ".",
  "?": "/",
  "~": "`",
};

const CODE_KEY_MAP: Record<string, string> = {
  Space: "space",
  Enter: "enter",
  NumpadEnter: "enter",
  Tab: "tab",
  Minus: "minus",
  Equal: "plus",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
};

const RESERVED_MAC_COMBOS: Record<string, string> = {
  "mod+q": "⌘Q 为系统退出应用快捷键，请更换组合",
  "mod+h": "⌘H 为系统隐藏应用快捷键，请更换组合",
  "mod+m": "⌘M 为系统最小化窗口快捷键，请更换组合",
  "ctrl+mod+f": "⌃⌘F 为系统全屏快捷键，请更换组合",
  "mod+tab": "⌘Tab 为系统切换应用快捷键，请更换组合",
  "mod+space": "⌘Space 通常被系统聚焦搜索占用，请更换组合",
};

const RESERVED_OTHER_COMBOS: Record<string, string> = {
  "alt+f4": "Alt+F4 为系统关闭窗口快捷键，请更换组合",
  "mod+q": "Ctrl+Q 为系统退出快捷键，请更换组合",
};

function normalizeKeyToken(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === "=" || lower === "equal") return "plus";
  if (lower === "-" || lower === "hyphen") return "minus";
  if (lower === "esc") return "escape";
  if (lower === "return") return "enter";
  if (lower === "arrowup") return "up";
  if (lower === "arrowdown") return "down";
  if (lower === "arrowleft") return "left";
  if (lower === "arrowright") return "right";
  if (lower === "pgup") return "pageup";
  if (lower === "pgdn") return "pagedown";
  if (lower === " ") return "space";
  return lower;
}

/**
 * Normalizes a shortcut string into canonical order: ctrl+alt+shift+mod+<key>.
 * Empty input returns "".
 */
export function normalizeShortcut(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return "";

  const mods = new Set<"ctrl" | "alt" | "shift" | "mod">();
  let key = "";
  for (const part of parts) {
    const mod = MOD_ALIASES[part];
    if (mod) {
      mods.add(mod);
    } else {
      key = normalizeKeyToken(part);
    }
  }
  if (!key) return "";
  const orderedMods = MOD_ORDER.filter((m) => mods.has(m));
  return [...orderedMods, key].join("+");
}

function displayKeyToken(key: string, mac: boolean): string {
  const k = key.toLowerCase();
  if (k === "space") return "Space";
  if (k === "enter") return mac ? "↵" : "Enter";
  if (k === "tab") return mac ? "⇥" : "Tab";
  if (k === "escape") return "Esc";
  if (k === "backspace") return mac ? "⌫" : "Backspace";
  if (k === "delete") return mac ? "⌦" : "Del";
  if (k === "plus") return "=";
  if (k === "minus") return "-";
  if (k === "up") return "↑";
  if (k === "down") return "↓";
  if (k === "left") return "←";
  if (k === "right") return "→";
  if (k === "home") return "Home";
  if (k === "end") return "End";
  if (k === "pageup") return "PgUp";
  if (k === "pagedown") return "PgDn";
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(k)) return k.toUpperCase();
  return k.toUpperCase();
}

export function formatGlobalShortcutParts(
  shortcut: string | undefined | null,
  mac = isMacPlatform()
): string[] {
  const normalized = normalizeShortcut(shortcut);
  if (!normalized) return [];
  const rawParts = normalized.split("+");
  const key = rawParts[rawParts.length - 1];
  const modSet = new Set(rawParts.slice(0, -1));
  const displayOrder: readonly ("ctrl" | "alt" | "shift" | "mod")[] = mac
    ? ["ctrl", "alt", "shift", "mod"] // Apple HIG: ⌃ ⌥ ⇧ ⌘
    : ["mod", "alt", "shift", "ctrl"]; // Windows/Linux: Ctrl+Alt+Shift
  const modTokens = displayOrder
    .filter((m) => modSet.has(m))
    .map((p) => {
      if (p === "mod") return mac ? "⌘" : "Ctrl";
      if (p === "ctrl") return mac ? "⌃" : "Ctrl";
      if (p === "alt") return mac ? "⌥" : "Alt";
      return mac ? "⇧" : "Shift";
    });
  return [...modTokens, displayKeyToken(key, mac)];
}

export function formatGlobalShortcutLabel(
  shortcut: string | undefined | null,
  mac = isMacPlatform()
): string {
  const parts = formatGlobalShortcutParts(shortcut, mac);
  if (parts.length === 0) return "";
  return mac ? parts.join("") : parts.join("+");
}

function isFunctionKey(key: string): boolean {
  return /^f([1-9]|1[0-9]|2[0-4])$/.test(key);
}

function extractKeyFromEvent(e: KeyEvent, mac: boolean): string {
  const code = (e.code || "").trim();
  if (code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
    if (CODE_KEY_MAP[code]) return CODE_KEY_MAP[code];
  }

  const rawKey = e.key || "";
  if (!rawKey || rawKey === "Unidentified") return "";
  const lower = rawKey.toLowerCase();
  if (rawKey === " ") return "space";
  if (lower === "enter" || lower === "tab" || lower === "escape") return lower;
  if (lower === "arrowup") return "up";
  if (lower === "arrowdown") return "down";
  if (lower === "arrowleft") return "left";
  if (lower === "arrowright") return "right";
  if (lower === "home" || lower === "end" || lower === "pageup" || lower === "pagedown") {
    return lower;
  }
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower;

  if (mac && e.modifiers.alt && MAC_OPTION_KEY_MAP[rawKey]) {
    return normalizeKeyToken(MAC_OPTION_KEY_MAP[rawKey]);
  }
  if (SHIFTED_SYMBOL_MAP[rawKey]) {
    return SHIFTED_SYMBOL_MAP[rawKey];
  }
  if (rawKey.length === 1 && /^[a-z0-9[\]\\;',./`=-]$/i.test(rawKey)) {
    return normalizeKeyToken(rawKey);
  }
  return "";
}

/**
 * Converts a hardware KeyEvent into a validated canonical global shortcut string
 * (or cancel/clear/ignore/invalid directive).
 */
export function keyEventToShortcut(
  e: KeyEvent,
  mac = isMacPlatform()
): KeyCaptureResult {
  const keyLower = (e.key || "").trim().toLowerCase();
  const codeLower = (e.code || "").trim().toLowerCase();

  if (
    MODIFIER_KEYS.has(keyLower) ||
    codeLower.startsWith("shift") ||
    codeLower.startsWith("control") ||
    codeLower.startsWith("alt") ||
    codeLower.startsWith("meta") ||
    codeLower.startsWith("os")
  ) {
    return { kind: "ignore" };
  }

  const hasAnyMod = Boolean(
    e.modifiers.control || e.modifiers.alt || e.modifiers.shift || e.modifiers.platform
  );

  if (!hasAnyMod && (keyLower === "escape" || codeLower === "escape")) {
    return { kind: "cancel" };
  }

  if (
    !hasAnyMod &&
    (keyLower === "backspace" ||
      keyLower === "delete" ||
      codeLower === "backspace" ||
      codeLower === "delete")
  ) {
    return { kind: "clear" };
  }

  const key = extractKeyFromEvent(e, mac);
  if (!key) {
    return { kind: "invalid", reason: "不支持的按键，请使用字母、数字、方向键或 F1–F24" };
  }

  const mods = new Set<"ctrl" | "alt" | "shift" | "mod">();
  if (mac) {
    if (e.modifiers.platform) mods.add("mod");
    if (e.modifiers.control) mods.add("ctrl");
    if (e.modifiers.alt) mods.add("alt");
    if (e.modifiers.shift) mods.add("shift");
  } else {
    if (e.modifiers.control || e.modifiers.platform) mods.add("mod");
    if (e.modifiers.alt) mods.add("alt");
    if (e.modifiers.shift) mods.add("shift");
  }

  const hasPrimaryMod = mods.has("mod") || mods.has("alt") || mods.has("ctrl");
  if (!hasPrimaryMod && !isFunctionKey(key)) {
    return {
      kind: "invalid",
      reason: mac
        ? "请至少配合 ⌘ / ⌥ / ⌃ 之一使用"
        : "请至少配合 Ctrl / Alt 之一使用",
    };
  }

  const ordered = MOD_ORDER.filter((m) => mods.has(m));
  const canonical = [...ordered, key].join("+");

  const reserved = mac ? RESERVED_MAC_COMBOS[canonical] : RESERVED_OTHER_COMBOS[canonical];
  if (reserved) {
    return { kind: "invalid", reason: reserved };
  }

  return { kind: "shortcut", shortcut: canonical };
}

/**
 * Resolves all 6 global shortcuts with backward-compatible migration from legacy
 * `globalClipEnabled` / `globalClipShortcut`.
 */
export function resolveGlobalShortcuts(
  settings: Pick<
    SipSettings,
    "globalShortcutsEnabled" | "globalShortcuts" | "globalClipEnabled" | "globalClipShortcut"
  >
): ResolvedGlobalShortcuts {
  const masterEnabled = settings.globalShortcutsEnabled !== false;
  const saved = settings.globalShortcuts ?? {};
  const bindings = {} as Record<GlobalShortcutActionId, GlobalShortcutBinding>;

  for (const def of GLOBAL_SHORTCUT_DEFS) {
    const entry = saved[def.id];
    if (entry) {
      bindings[def.id] = {
        shortcut: normalizeShortcut(entry.shortcut),
        enabled: entry.enabled !== false,
      };
      continue;
    }

    if (def.id === "clipClipboard") {
      const legacyEnabled = settings.globalClipEnabled !== false;
      const legacyShortcut = normalizeShortcut(settings.globalClipShortcut);
      const useLegacyCustom =
        Boolean(legacyShortcut) && legacyShortcut !== LEGACY_CLIP_DEFAULT;
      bindings[def.id] = {
        shortcut: useLegacyCustom ? legacyShortcut : def.defaultShortcut,
        enabled: legacyEnabled,
      };
      continue;
    }

    bindings[def.id] = {
      shortcut: def.defaultShortcut,
      enabled: def.defaultEnabled,
    };
  }

  return { masterEnabled, bindings };
}

export function findGlobalShortcutConflict(
  actionId: GlobalShortcutActionId,
  candidate: string,
  resolved: ResolvedGlobalShortcuts
): { id: GlobalShortcutActionId; title: string } | null {
  const normalized = normalizeShortcut(candidate);
  if (!normalized) return null;
  for (const def of GLOBAL_SHORTCUT_DEFS) {
    if (def.id === actionId) continue;
    const other = resolved.bindings[def.id];
    if (!other || !other.shortcut) continue;
    if (normalizeShortcut(other.shortcut) === normalized) {
      return { id: def.id, title: def.title };
    }
  }
  return null;
}

export function buildGlobalShortcutsPatch(
  current: SipSettings,
  updater: {
    masterEnabled?: boolean;
    binding?: Partial<Record<GlobalShortcutActionId, Partial<GlobalShortcutBinding>>>;
    resetAll?: boolean;
  }
): Partial<SipSettings> {
  const resolved = resolveGlobalShortcuts(current);
  const nextMaster = updater.masterEnabled ?? resolved.masterEnabled;
  const nextBindings: Record<GlobalShortcutActionId, GlobalShortcutBinding> = {
    ...resolved.bindings,
  };

  if (updater.resetAll) {
    for (const def of GLOBAL_SHORTCUT_DEFS) {
      nextBindings[def.id] = {
        shortcut: def.defaultShortcut,
        enabled: def.defaultEnabled,
      };
    }
  }

  if (updater.binding) {
    for (const [rawId, patch] of Object.entries(updater.binding)) {
      const id = rawId as GlobalShortcutActionId;
      if (!patch || !GLOBAL_SHORTCUT_DEF_MAP[id]) continue;
      const prev = nextBindings[id];
      nextBindings[id] = {
        shortcut:
          patch.shortcut !== undefined ? normalizeShortcut(patch.shortcut) : prev.shortcut,
        enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled,
      };
    }
  }

  const clip = nextBindings.clipClipboard;
  return {
    globalShortcutsEnabled: nextMaster,
    globalShortcuts: nextBindings,
    globalClipEnabled: nextMaster && clip.enabled,
    globalClipShortcut: clip.shortcut || GLOBAL_SHORTCUT_DEF_MAP.clipClipboard.defaultShortcut,
  };
}

export function areGlobalShortcutsAtDefault(
  settings: Pick<
    SipSettings,
    "globalShortcutsEnabled" | "globalShortcuts" | "globalClipEnabled" | "globalClipShortcut"
  >
): boolean {
  const resolved = resolveGlobalShortcuts(settings);
  if (!resolved.masterEnabled) return false;
  return GLOBAL_SHORTCUT_DEFS.every((def) => {
    const cur = resolved.bindings[def.id];
    return cur.enabled === def.defaultEnabled && cur.shortcut === def.defaultShortcut;
  });
}

export const DEFAULT_READING_FOCUS_SHORTCUT = "alt+f";

export function resolveReadingFocusShortcut(
  settings: Pick<SipSettings, "readingFocusShortcut">
): string {
  if (settings.readingFocusShortcut === undefined || settings.readingFocusShortcut === null) {
    return DEFAULT_READING_FOCUS_SHORTCUT;
  }
  return normalizeShortcut(settings.readingFocusShortcut);
}

// ── Live Recording Coordinator & OS Registration State ────────────────────────

function makeEmptyStatuses(): Record<GlobalShortcutActionId, GlobalShortcutStatus> {
  return {
    clipClipboard: { registered: null, error: null },
    openClipboard: { registered: null, error: null },
    toggleWindow: { registered: null, error: null },
    openCommand: { registered: null, error: null },
    togglePlayback: { registered: null, error: null },
  };
}

export const globalShortcutStatuses = signal<
  Record<GlobalShortcutActionId, GlobalShortcutStatus>
>(makeEmptyStatuses());

export const activeRecordingShortcutId = signal<string | null>(null);

let activeRecordingCallback: ((canonical: string) => void) | null = null;
let lastSyncSettings: SipSettings | null = null;
let lastSyncHandlers: GlobalShortcutActionHandlers | null = null;
const registeredByAction = new Map<GlobalShortcutActionId, string>();
let syncGeneration = 0;

export function isRecordingShortcut(): boolean {
  return activeRecordingShortcutId() !== null;
}

export function startShortcutRecording(
  id: string,
  onCapture: (canonical: string) => void
): void {
  activeRecordingCallback = onCapture;
  activeRecordingShortcutId.set(id);
  suspendGlobalShortcuts();
}

export function stopShortcutRecording(id?: string): void {
  const current = activeRecordingShortcutId();
  if (id && current && current !== id) return;
  if (!current) return;
  activeRecordingCallback = null;
  activeRecordingShortcutId.set(null);
  if (lastSyncSettings && lastSyncHandlers) {
    void syncAllGlobalShortcuts(lastSyncSettings, lastSyncHandlers);
  }
}

export function cancelActiveShortcutRecording(): boolean {
  if (!activeRecordingShortcutId()) return false;
  stopShortcutRecording();
  return true;
}

export function feedRecordedKeystroke(keystroke: string): boolean {
  if (!activeRecordingShortcutId() || !activeRecordingCallback) return false;
  const normalized = normalizeShortcut(keystroke);
  if (!normalized) return false;
  const cb = activeRecordingCallback;
  activeRecordingCallback = null;
  activeRecordingShortcutId.set(null);
  cb(normalized);
  if (lastSyncSettings && lastSyncHandlers) {
    void syncAllGlobalShortcuts(lastSyncSettings, lastSyncHandlers);
  }
  return true;
}

export function suspendGlobalShortcuts(): void {
  syncGeneration += 1;
  for (const combo of registeredByAction.values()) {
    try {
      GlobalShortcut.unregister(combo);
    } catch {
      // ignore in headless or unsupported environments
    }
  }
  registeredByAction.clear();
}

export function unregisterAllGlobalShortcuts(): void {
  suspendGlobalShortcuts();
  globalShortcutStatuses.set(makeEmptyStatuses());
}

export async function syncAllGlobalShortcuts(
  settings: SipSettings,
  handlers: GlobalShortcutActionHandlers
): Promise<void> {
  lastSyncSettings = settings;
  lastSyncHandlers = handlers;

  if (activeRecordingShortcutId() !== null) {
    suspendGlobalShortcuts();
    return;
  }

  const gen = ++syncGeneration;
  // Detach from any ephemeral Solid/NSH effect Owner before calling GlobalShortcut.register:
  // NSH binds `cleanup(unregister)` to Owner::current(), so calling register synchronously
  // inside an effect causes macOS Carbon hotkeys to be silently unregistered on re-run.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (gen !== syncGeneration || activeRecordingShortcutId() !== null) {
    return;
  }

  const resolved = resolveGlobalShortcuts(settings);
  const nextStatuses = makeEmptyStatuses();

  // Decide desired combo per action (skip duplicate enabled shortcuts to avoid self-collision)
  const claimed = new Map<string, GlobalShortcutActionId>();
  const desired = new Map<GlobalShortcutActionId, string>();

  if (resolved.masterEnabled) {
    for (const def of GLOBAL_SHORTCUT_DEFS) {
      const b = resolved.bindings[def.id];
      if (!b.enabled || !b.shortcut) continue;
      const owner = claimed.get(b.shortcut);
      if (owner) {
        const ownerTitle = GLOBAL_SHORTCUT_DEF_MAP[owner].title;
        nextStatuses[def.id] = {
          registered: null,
          error: `与「${ownerTitle}」快捷键冲突`,
        };
        continue;
      }
      claimed.set(b.shortcut, def.id);
      desired.set(def.id, b.shortcut);
    }
  }

  // Unregister anything stale or disabled
  for (const [id, prevCombo] of Array.from(registeredByAction.entries())) {
    if (desired.get(id) !== prevCombo) {
      try {
        GlobalShortcut.unregister(prevCombo);
      } catch {
        // ignore
      }
      registeredByAction.delete(id);
    }
  }

  // Register missing / changed combos
  for (const def of GLOBAL_SHORTCUT_DEFS) {
    const combo = desired.get(def.id);
    if (!combo) continue;
    if (registeredByAction.get(def.id) === combo) {
      nextStatuses[def.id] = { registered: combo, error: null };
      continue;
    }

    try {
      const ok = await GlobalShortcut.register(combo, () => {
        if (activeRecordingShortcutId() !== null) return;
        handlers[def.id]();
      });
      if (gen !== syncGeneration) {
        if (ok) {
          try {
            GlobalShortcut.unregister(combo);
          } catch {
            // ignore
          }
        }
        return;
      }
      if (ok) {
        registeredByAction.set(def.id, combo);
        nextStatuses[def.id] = { registered: combo, error: null };
      } else {
        nextStatuses[def.id] = {
          registered: null,
          error: `已被其他应用占用，请点击按键框更换`,
        };
      }
    } catch (e) {
      if (gen !== syncGeneration) return;
      nextStatuses[def.id] = {
        registered: null,
        error: `注册失败：${String(e)}`,
      };
    }
  }

  if (gen === syncGeneration) {
    globalShortcutStatuses.set(nextStatuses);
  }
}
