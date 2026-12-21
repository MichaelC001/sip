/**
 * [INPUT]: desktopPlatform 统一系统识别。depends on bundled default LXGW WenKai WOFF2 asset in assets/fonts/ (auto-registered before first frame by NSH), registerFont/signal from "nsh", sipApi from ../api/client, and font types from ../types
 * [OUTPUT]: OPEN_FONTS 记录开源字体的内容编号。catalogFamily 统一预览与重启后的字族名。exports FONT_OPTIONS, ENGLISH_FONT_OPTIONS, FOLLOW_ZH_FONT, optional built-in font on-demand download/registration (ensureBuiltInFont/hydrateBuiltInFonts/builtinFontCached/builtinFontLoading), systemFonts/loading signals, loadSystemFonts(), registerCustomFontNative(), syncCustomFontsToNative(), isBuiltInFont(), resolveFontFamily(), resolveEnglishFontFamily(), resolveEnglishFontSize(), clampEnglishSizeOffset(), formatEnglishSizeOffset(), resolveEffectiveBookEnglishFont(), fontDisplayLabel(), englishFontDisplayLabel(), resolveBookWebFont(), and resolveBookEnglishWebFont()
 * [POS]: Unified typography registry powering Sip's bundled default, on-demand built-in, imported custom, and macOS local system fonts across native Text and WKWebView book surfaces
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { registerFont, signal } from "nsh";
import { isMacPlatform, isWindowsPlatform } from "./desktopPlatform";
import { sipApi } from "../api/client";
import type { BookAppearance, CustomFontEntry, SystemFontEntry } from "../types";
import WENKAI_FAMILY from "../../assets/fonts/wenkai.woff2";

const isWindows = isWindowsPlatform();

/** Clean Windows sans-serif stack preventing DirectWrite fallback to legacy SimSun (宋体). */
const WINDOWS_SANS_FALLBACK =
  '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';

const WINDOWS_ENGLISH_FALLBACKS: Record<string, string> = {
  Charter: 'Charter, Cambria, Georgia, serif',
  "Iowan Old Style": '"Iowan Old Style", Cambria, Georgia, serif',
  Baskerville: 'Baskerville, Georgia, serif',
  "Helvetica Neue": '"Helvetica Neue", "Segoe UI Variable Text", "Segoe UI", Arial, sans-serif',
};

export const FONT_OPTIONS = [
  { id: "LXGW WenKai", label: "霞鹜文楷", family: WENKAI_FAMILY, alwaysBundled: true },
  {
    id: "Noto Serif SC",
    label: "思源宋体",
    family: isWindows ? WENKAI_FAMILY : "Songti SC",
    alwaysBundled: false,
  },
  {
    id: "Noto Sans SC",
    label: "思源黑体",
    family: isWindows ? WINDOWS_SANS_FALLBACK : "PingFang SC",
    alwaysBundled: false,
  },
  {
    id: "Zhuque Fangsong",
    label: "朱雀仿宋",
    family: isWindows ? WENKAI_FAMILY : "STFangsong",
    alwaysBundled: false,
  },
  {
    id: "PingFang SC",
    label: isWindows ? "微软雅黑 (系统)" : "苹方系统",
    family: isWindows ? WINDOWS_SANS_FALLBACK : "PingFang SC",
    alwaysBundled: true,
  },
] as const;

// 文件摘要与 font_catalog.rs 一致。相同文件经本机导入也能匹配。
export const OPEN_FONTS = [
  { id: "genyo", key: "cf-585606291e", label: "源样明体", family: "GenYoMin2 TC", size: "16.2 MB" },
  { id: "genyog", key: "cf-8f49bf82d2", label: "源样黑体", family: "GenYoGothic2 TC", size: "10.8 MB" },
  { id: "gensen", key: "cf-86b50c3309", label: "源泉圆体", family: "GenSenRounded2 TC", size: "16.2 MB" },
] as const;

export function catalogFamily(key: string, registered: string): string {
  // NSH 按 Core Text 的字族名核对匹配。注册返回的本地化名称会触发系统回退。
  if (isMacPlatform()) return OPEN_FONTS.find((font) => font.key === key)?.family ?? registered;
  return registered;
}

export const FOLLOW_ZH_FONT = "__follow_zh__";

export const ENGLISH_FONT_OPTIONS = [
  { id: "", label: "跟随中文", family: "" },
  { id: "Charter", label: "Charter", family: "Charter" },
  { id: "Georgia", label: "Georgia", family: "Georgia" },
  { id: "Iowan Old Style", label: "Iowan Old Style", family: "Iowan Old Style" },
  { id: "Baskerville", label: "Baskerville", family: "Baskerville" },
  { id: "Helvetica Neue", label: "Helvetica Neue", family: "Helvetica Neue" },
] as const;

export const systemFonts = signal<SystemFontEntry[]>([]);
export const systemFontsLoaded = signal(false);
export const systemFontsLoading = signal(false);
export const registeredCustomFamilies = signal<Record<string, string>>({});
export const builtinFontFamilies = signal<Record<string, string>>({});
export const builtinFontCached = signal<Record<string, boolean>>({});
export const builtinFontLoading = signal<Record<string, boolean>>({});

let inFlightScan: Promise<SystemFontEntry[]> | null = null;
const inFlightBuiltin = new Map<string, Promise<boolean>>();

export function isBuiltInFont(id: string): boolean {
  return FONT_OPTIONS.some((f) => f.id === id);
}

export function isOptionalBuiltInFont(id: string): boolean {
  const f = FONT_OPTIONS.find((x) => x.id === id);
  return Boolean(f && !f.alwaysBundled);
}

export async function ensureBuiltInFont(id: string): Promise<boolean> {
  if (!isOptionalBuiltInFont(id)) return true;
  if (builtinFontFamilies()[id]) return true;
  const existing = inFlightBuiltin.get(id);
  if (existing) return existing;

  builtinFontLoading.update((prev) => ({ ...prev, [id]: true }));
  const job = (async () => {
    try {
      const res = await sipApi.ensureBuiltinFont(id);
      if (res?.cached) {
        builtinFontCached.update((prev) => ({ ...prev, [id]: true }));
        if (res.url) {
          try {
            const reg = await registerFont(res.url);
            if (reg?.family) {
              builtinFontFamilies.update((prev) => ({ ...prev, [id]: reg.family }));
            }
          } catch {
            // Headless test runners or formats handled by WebView still mark cached
          }
        }
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      builtinFontLoading.update((prev) => ({ ...prev, [id]: false }));
      inFlightBuiltin.delete(id);
    }
  })();
  inFlightBuiltin.set(id, job);
  return job;
}

export async function hydrateBuiltInFonts(activeIds: string[] = []): Promise<void> {
  try {
    const res = await sipApi.builtinFontsStatus();
    const statusMap = res?.fonts ?? {};
    const cached: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(statusMap)) {
      cached[k] = Boolean(v?.cached);
    }
    builtinFontCached.set(cached);
    const wanted = new Set<string>();
    for (const f of FONT_OPTIONS) {
      if (!f.alwaysBundled && cached[f.id]) wanted.add(f.id);
    }
    for (const id of activeIds) {
      if (isOptionalBuiltInFont(id)) wanted.add(id);
    }
    for (const id of wanted) {
      void ensureBuiltInFont(id);
    }
  } catch {
    // Offline or mocked test environment
  }
}

export async function loadSystemFonts(refresh = false): Promise<SystemFontEntry[]> {
  if (!refresh && systemFontsLoaded() && systemFonts().length > 0) {
    return systemFonts();
  }
  if (inFlightScan && !refresh) {
    return inFlightScan;
  }
  systemFontsLoading.set(true);
  const job = (async () => {
    try {
      const res = await sipApi.listSystemFonts(refresh);
      const list = Array.isArray(res?.fonts) ? res.fonts : [];
      systemFonts.set(list);
      systemFontsLoaded.set(true);
      return list;
    } catch {
      return systemFonts();
    } finally {
      systemFontsLoading.set(false);
      inFlightScan = null;
    }
  })();
  inFlightScan = job;
  return job;
}

export async function registerCustomFontNative(
  entry: Pick<CustomFontEntry, "id" | "name">,
  source: Uint8Array | string
): Promise<string | null> {
  try {
    const res = await registerFont(source);
    if (res?.family) {
      const fam = catalogFamily(entry.id, res.family);
      registeredCustomFamilies.update((prev) => ({
        ...prev,
        [entry.id]: fam,
        [entry.name]: fam,
      }));
      return fam;
    }
  } catch {
    // Headless test runners or unsupported sources fail gracefully without breaking UI
  }
  return null;
}

export async function syncCustomFontsToNative(
  customFonts: CustomFontEntry[],
  baseUrl?: string
): Promise<void> {
  if (!baseUrl || !Array.isArray(customFonts) || customFonts.length === 0) return;
  const reg = registeredCustomFamilies();
  for (const cf of customFonts) {
    if (reg[cf.id] || reg[cf.name]) continue;
    const url = `${baseUrl}/fonts/custom/${encodeURIComponent(cf.id)}`;
    await registerCustomFontNative(cf, url);
  }
}

export function resolveFontFamily(id: string): string {
  const builtinReg = builtinFontFamilies()[id];
  if (builtinReg) return builtinReg;
  const found = FONT_OPTIONS.find((f) => f.id === id);
  if (found) return found.family;
  const custom = registeredCustomFamilies()[id];
  if (custom) return custom;
  const trimmed = (id || "").trim();
  if (isWindows && trimmed && WINDOWS_ENGLISH_FALLBACKS[trimmed]) {
    return WINDOWS_ENGLISH_FALLBACKS[trimmed];
  }
  if (trimmed && trimmed !== "system" && trimmed !== FOLLOW_ZH_FONT) return trimmed;
  return WENKAI_FAMILY;
}

export function clampEnglishSizeOffset(offset?: number): number {
  if (typeof offset !== "number" || !Number.isFinite(offset)) return 0;
  return Math.max(-3, Math.min(3, Math.round(offset)));
}

export function formatEnglishSizeOffset(offset?: number): string {
  const n = clampEnglishSizeOffset(offset);
  return n > 0 ? `+${n}px` : `${n}px`;
}

export function resolveEnglishFontFamily(
  englishId: string | undefined,
  fallbackChineseId: string
): string {
  const en = (englishId || "").trim();
  if (!en || en === FOLLOW_ZH_FONT) {
    return resolveFontFamily(fallbackChineseId);
  }
  return resolveFontFamily(en);
}

export function resolveEnglishFontSize(
  baseSize: number,
  offset?: number,
  minSize = 11,
  maxSize = 36
): number {
  return Math.max(
    minSize,
    Math.min(maxSize, Math.round(baseSize + clampEnglishSizeOffset(offset)))
  );
}

export function resolveEffectiveBookEnglishFont(
  bookApp: Pick<BookAppearance, "englishFontFamily">,
  globalEnglishId?: string
): string {
  const local = (bookApp.englishFontFamily || "").trim();
  if (local === FOLLOW_ZH_FONT) return "";
  if (local) return local;
  return (globalEnglishId || "").trim();
}

export function fontDisplayLabel(id: string, customFonts: CustomFontEntry[] = []): string {
  const builtIn = FONT_OPTIONS.find((f) => f.id === id);
  if (builtIn) return builtIn.label;
  const sys = systemFonts().find((f) => f.family === id || f.id === id);
  if (sys) return sys.label || sys.family;
  const cf = customFonts.find((f) => f.name === id || f.id === id);
  if (cf) return cf.name;
  return id;
}

export function englishFontDisplayLabel(
  id: string | undefined,
  customFonts: CustomFontEntry[] = [],
  scope: "global" | "book" = "global",
  globalEnglishId?: string
): string {
  const val = (id || "").trim();
  if (scope === "book") {
    if (!val) {
      const g = (globalEnglishId || "").trim();
      return g ? `跟随全局 (${fontDisplayLabel(g, customFonts)})` : "跟随全局";
    }
    if (val === FOLLOW_ZH_FONT) return "跟随中文";
    return fontDisplayLabel(val, customFonts);
  }
  if (!val || val === FOLLOW_ZH_FONT) return "跟随中文";
  return fontDisplayLabel(val, customFonts);
}

export function resolveBookWebFont(
  fontFamily: string,
  appearance: BookAppearance,
  baseUrl?: string
): { customFontName?: string; customFontUrl?: string } {
  if (!baseUrl || !fontFamily) return {};
  const cf = (appearance.customFonts || []).find(
    (f) => f.name === fontFamily || f.id === fontFamily
  );
  if (cf) {
    return {
      customFontName: cf.name,
      customFontUrl: `${baseUrl}/fonts/custom/${encodeURIComponent(cf.id)}`,
    };
  }
  const sf = systemFonts().find(
    (f) => f.family === fontFamily && f.source === "user" && f.webServable
  );
  if (sf) {
    return {
      customFontName: sf.family,
      customFontUrl: `${baseUrl}/fonts/system/${encodeURIComponent(sf.id)}`,
    };
  }
  return {};
}

export function resolveBookEnglishWebFont(
  effectiveEnglishFamily: string,
  appearance: BookAppearance,
  baseUrl?: string
): { englishFontFamily?: string; englishFontUrl?: string } {
  const fam = (effectiveEnglishFamily || "").trim();
  if (!fam || fam === FOLLOW_ZH_FONT) return {};
  if (baseUrl) {
    const cf = (appearance.customFonts || []).find(
      (f) => f.name === fam || f.id === fam
    );
    if (cf) {
      return {
        englishFontFamily: cf.name,
        englishFontUrl: `${baseUrl}/fonts/custom/${encodeURIComponent(cf.id)}`,
      };
    }
    const sf = systemFonts().find(
      (f) => f.family === fam && f.source === "user" && f.webServable
    );
    if (sf) {
      return {
        englishFontFamily: sf.family,
        englishFontUrl: `${baseUrl}/fonts/system/${encodeURIComponent(sf.id)}`,
      };
    }
  }
  return { englishFontFamily: fam };
}
