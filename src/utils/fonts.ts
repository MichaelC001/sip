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

export type OpenFontCategory =
  | "serif"
  | "kai"
  | "sans"
  | "display"
  | "latin-serif"
  | "latin-sans"
  | "mono";

export interface OpenFontEntry {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly family: string;
  readonly size: string;
  readonly category: OpenFontCategory;
  readonly license: string;
  readonly author: string;
  readonly note: string;
  readonly isLatin?: boolean;
}

// 文件摘要与 font_catalog.rs 一致。相同文件经本机导入也能匹配。
export const OPEN_FONTS: readonly OpenFontEntry[] = [
  // ── 原有 3 款 ButTaiwan 2.100（保持首位以兼容既有测试与收藏映射） ──
  {
    id: "genyo",
    key: "cf-585606291e",
    label: "源样明体",
    family: "GenYoMin2 TC",
    size: "16.2 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "经典思源衍生明体，温润耐看适合长文精读",
  },
  {
    id: "genyog",
    key: "cf-8f49bf82d2",
    label: "源样黑体",
    family: "GenYoGothic2 TC",
    size: "10.8 MB",
    category: "sans",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "印刷感无衬线黑体，界面与标题清晰扎实",
  },
  {
    id: "gensen",
    key: "cf-86b50c3309",
    label: "源泉圆体",
    family: "GenSenRounded2 TC",
    size: "16.2 MB",
    category: "display",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "柔和圆角黑体，轻松亲和适合播客字幕与卡片",
  },
  // ── 明朝 / 宋体系列 ──
  {
    id: "genryu",
    key: "cf-8b4988af4f",
    label: "源流明体",
    family: "GenRyuMin2 TC",
    size: "16.5 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "略带手写韵味的铅字明体，文学与书摘质感出众",
  },
  {
    id: "genwan",
    key: "cf-028e19001e",
    label: "源云明体",
    family: "GenWanMin2 TC",
    size: "22.8 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "圆柔舒缓的云朵感明体，久读不刺眼",
  },
  {
    id: "huiwen",
    key: "cf-90bb5b835f",
    label: "汇文明朝体",
    family: "Huiwen-mincho",
    size: "24.9 MB",
    category: "serif",
    license: "CC0 1.0",
    author: "汇文开源",
    note: "复原旧铅字印刷风貌，极有复古书刊气息",
  },
  {
    id: "lxgw-zhisong",
    key: "cf-fd5856f9e4",
    label: "霞鹜新致宋",
    family: "LXGW Neo ZhiSong",
    size: "10.5 MB",
    category: "serif",
    license: "IPA 1.0",
    author: "霞鹜 LXGW",
    note: "衍生自 IPAmj 明朝，笔画清秀骨力匀称",
  },
  {
    id: "lxgw-heart",
    key: "cf-c31ad15b1b",
    label: "霞鹜铭心宋",
    family: "LXGW Heart Serif",
    size: "11.1 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "霞鹜 LXGW",
    note: "轻柔文艺的新式明朝体，散文随笔首选",
  },
  {
    id: "chiron-sung",
    key: "cf-6bfe507ced",
    label: "昭源宋体",
    family: "Chiron Sung HK",
    size: "24.2 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "昭源字型",
    note: "现代出版笔形平衡，繁简屏幕锐度极佳",
  },
  {
    id: "shippori",
    key: "cf-769b5269f0",
    label: "筑紫风·しっぽり明朝",
    family: "Shippori Mincho",
    size: "8.7 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "Fontdasu",
    note: "东京筑紫风经典明朝体，笔形温润书卷气浓",
  },
  {
    id: "zcool-xiaowei",
    key: "cf-a42b620140",
    label: "站酷小薇体",
    family: "站酷小薇体",
    size: "6.3 MB",
    category: "serif",
    license: "SIL OFL 1.1",
    author: "站酷 · 李大卫",
    note: "兼具杂志时尚感与清晰度的优雅中文衬线体",
  },
  // ── 楷体 / 书法系列 ──
  {
    id: "lxgw-zhenkai",
    key: "cf-0080f74d98",
    label: "霞鹜臻楷",
    family: "LXGW ZhenKai Slab GB",
    size: "17.5 MB",
    category: "kai",
    license: "SIL OFL 1.1",
    author: "霞鹜 LXGW",
    note: "比文楷略粗更显端庄，标题与电子书都清晰",
  },
  {
    id: "lxgw-screen",
    key: "cf-0df4009ac9",
    label: "霞鹜文楷屏幕版",
    family: "LXGW WenKai GB Screen",
    size: "26.5 MB",
    category: "kai",
    license: "SIL OFL 1.1",
    author: "霞鹜 LXGW",
    note: "针对高分与普通屏幕调优的 GB 规范楷体",
  },
  {
    id: "klee-one",
    key: "cf-74cb0a6523",
    label: "Klee One 硬笔楷书",
    family: "Klee One",
    size: "8.7 MB",
    category: "kai",
    license: "SIL OFL 1.1",
    author: "Fontworks",
    note: "霞鹜文楷的日本原版母体，清秀克制的手写硬笔楷书",
  },
  {
    id: "mashanzheng",
    key: "cf-6d2546bb18",
    label: "马善政毛笔楷书",
    family: "Ma Shan Zheng",
    size: "5.9 MB",
    category: "kai",
    license: "SIL OFL 1.1",
    author: "马善政 · 站酷",
    note: "经典毛笔楷书，古诗词、书摘卡片与标题神韵十足",
  },
  {
    id: "zhimangxing",
    key: "cf-644e0cae9b",
    label: "钟齐志莽行书",
    family: "Zhi Mang Xing",
    size: "4.1 MB",
    category: "kai",
    license: "SIL OFL 1.1",
    author: "钟齐字库",
    note: "飘逸洒脱的中文行书书法，书摘海报与封面金句绝配",
  },
  // ── 现代黑体系列 ──
  {
    id: "genseki",
    key: "cf-7e84d8d9a2",
    label: "源石黑体",
    family: "GenSekiGothic2 TC",
    size: "16.5 MB",
    category: "sans",
    license: "SIL OFL 1.1",
    author: "ButTaiwan",
    note: "硬朗方正的现代黑体，信息流列表一目了然",
  },
  {
    id: "lxgw-xihei",
    key: "cf-2e938517d1",
    label: "霞鹜新晰黑",
    family: "LXGW Neo XiHei",
    size: "7.5 MB",
    category: "sans",
    license: "IPA 1.0",
    author: "霞鹜 LXGW",
    note: "轻量高清黑体（仅 7.5 MB），冷启动加载极快",
  },
  {
    id: "chiron-hei",
    key: "cf-5d738a314d",
    label: "昭源黑体",
    family: "Chiron Hei HK",
    size: "16.2 MB",
    category: "sans",
    license: "SIL OFL 1.1",
    author: "昭源字型",
    note: "平衡现代无衬线与印刷习惯，界面感极佳",
  },
  {
    id: "chill-round",
    key: "cf-d09f8e9191",
    label: "寒蝉圆黑体",
    family: "Chill Round Gothic",
    size: "9.4 MB",
    category: "sans",
    license: "SIL OFL 1.1",
    author: "Warren2060",
    note: "全网高口碑圆角黑体，基于思源黑体柔化，屏幕久读舒适",
  },
  // ── 圆体 / 标题展示 ──
  {
    id: "douyin",
    key: "cf-fbecfacdfa",
    label: "抖音美好体",
    family: "DouyinSans",
    size: "1.9 MB",
    category: "display",
    license: "SIL OFL 1.1",
    author: "字节跳动 · 方正",
    note: "仅 1.9 MB 的醒目现代标题体，海报与封面利器",
  },
  {
    id: "smiley",
    key: "cf-139b5dcbe7",
    label: "得意黑",
    family: "Smiley Sans",
    size: "2.0 MB",
    category: "display",
    license: "SIL OFL 1.1",
    author: "atelier-anchor",
    note: "全网现象级开源潮流斜体，海报封面与醒目标题首选",
  },
  {
    id: "lxgw-marker",
    key: "cf-7b86faec87",
    label: "霞鹜漫黑",
    family: "LXGW Marker Gothic",
    size: "3.6 MB",
    category: "display",
    license: "SIL OFL 1.1",
    author: "霞鹜 LXGW",
    note: "仅 3.6 MB 的马克笔手绘圆黑体，轻松活泼适合笔记与字幕",
  },
  {
    id: "zcool-huangyou",
    key: "cf-54f0c0df43",
    label: "站酷庆科黄油体",
    family: "ZCOOL QingKe HuangYou",
    size: "8.3 MB",
    category: "display",
    license: "SIL OFL 1.1",
    author: "站酷 · 郑庆科",
    note: "几何圆润大字重创意字体，明快醒目的标题与封面担当",
  },
  // ── 英文衬线（latin-serif） ──
  {
    id: "source-serif",
    key: "cf-edf160d0d5",
    label: "Source Serif 4",
    family: "Source Serif 4",
    size: "0.2 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Adobe",
    note: "Readwise 同款经典西文出版衬线体，英文精读首选",
    isLatin: true,
  },
  {
    id: "literata",
    key: "cf-b41138c937",
    label: "Literata",
    family: "Literata",
    size: "1.0 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "TypeTogether · Google",
    note: "Google Play Books 专属长文电子书衬线，口碑第一",
    isLatin: true,
  },
  {
    id: "newsreader",
    key: "cf-8a08d13f8a",
    label: "Newsreader",
    family: "Newsreader",
    size: "0.5 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Production Type",
    note: "Readwise Reader / Matter 同款深度长文杂志衬线",
    isLatin: true,
  },
  {
    id: "lora",
    key: "cf-822a6621cc",
    label: "Lora",
    family: "Lora",
    size: "0.2 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Cyreal",
    note: "温润均衡的现代书卷衬线，长文与双语对照通吃",
    isLatin: true,
  },
  {
    id: "eb-garamond",
    key: "cf-ef9512f92f",
    label: "EB Garamond",
    family: "EB Garamond",
    size: "0.9 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Georg Duffner",
    note: "文艺复兴古典出版传奇衬线，英文精装书标杆",
    isLatin: true,
  },
  {
    id: "crimson-pro",
    key: "cf-16aa9fb730",
    label: "Crimson Pro",
    family: "Crimson Pro",
    size: "0.2 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Jacques Le Bailly",
    note: "精致学术与散文衬线，极小体积高辨识度",
    isLatin: true,
  },
  {
    id: "ibm-plex-serif",
    key: "cf-e882efa9c4",
    label: "IBM Plex Serif",
    family: "IBM Plex Serif",
    size: "0.2 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "IBM",
    note: "IBM 设计体系人文衬线，技术文档与专栏首选",
    isLatin: true,
  },
  {
    id: "playfair",
    key: "cf-c40f229376",
    label: "Playfair Display",
    family: "Playfair Display",
    size: "0.3 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Claus Eggers Sørensen",
    note: "高对比度时尚杂志大标题衬线，封面与引文惊艳",
    isLatin: true,
  },
  {
    id: "fraunces",
    key: "cf-177ff6c0f1",
    label: "Fraunces",
    family: "Fraunces",
    size: "0.4 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Undercase Type",
    note: "复古柔软的独立设计杂志衬线，书摘卡片质感极强",
    isLatin: true,
  },
  {
    id: "instrument-serif",
    key: "cf-498efd461f",
    label: "Instrument Serif",
    family: "Instrument Serif",
    size: "0.1 MB",
    category: "latin-serif",
    license: "SIL OFL 1.1",
    author: "Rodrigo Fuenzalida",
    note: "当代极简设计网站最火窄体杂志衬线",
    isLatin: true,
  },
  // ── 英文无衬线（latin-sans） ──
  {
    id: "inter",
    key: "cf-29160a80ff",
    label: "Inter",
    family: "Inter",
    size: "0.9 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "Rasmus Andersson",
    note: "界面西文与数字黄金标准，大 x-height 混排利落",
    isLatin: true,
  },
  {
    id: "atkinson",
    key: "cf-5a455d1cfa",
    label: "Atkinson Hyperlegible Next",
    family: "Atkinson Hyperlegible Next",
    size: "0.1 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "Braille Institute",
    note: "盲人研究所出品、Readwise 社区最受推崇的超易读无衬线",
    isLatin: true,
  },
  {
    id: "geist",
    key: "cf-73894e0448",
    label: "Geist",
    family: "Geist",
    size: "0.2 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "Vercel",
    note: "Vercel 出品，极简现代界面与科技阅读首选无衬线",
    isLatin: true,
  },
  {
    id: "ibm-plex-sans",
    key: "cf-3b031aa421",
    label: "IBM Plex Sans",
    family: "IBM Plex Sans",
    size: "0.5 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "IBM",
    note: "工业设计级中立无衬线，中英混排节奏极稳",
    isLatin: true,
  },
  {
    id: "plus-jakarta",
    key: "cf-89b3fb38aa",
    label: "Plus Jakarta Sans",
    family: "Plus Jakarta Sans",
    size: "0.2 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "Tokotype",
    note: "圆润现代几何无衬线，标题与卡片灵动清爽",
    isLatin: true,
  },
  {
    id: "dm-sans",
    key: "cf-8cd08d97e8",
    label: "DM Sans",
    family: "DM Sans",
    size: "0.2 MB",
    category: "latin-sans",
    license: "SIL OFL 1.1",
    author: "Colophon Foundry",
    note: "低对比度极简几何无衬线，小字号信息密度极佳",
    isLatin: true,
  },
  // ── 代码等宽（mono） ──
  {
    id: "jetbrains-mono",
    key: "cf-e6fd0d7e91",
    label: "JetBrains Mono",
    family: "JetBrains Mono",
    size: "0.3 MB",
    category: "mono",
    license: "SIL OFL 1.1",
    author: "JetBrains",
    note: "等宽代码与快捷键徽章首选，数字对齐清爽",
    isLatin: true,
  },
  {
    id: "fira-code",
    key: "cf-9335b082b3",
    label: "Fira Code",
    family: "Fira Code",
    size: "0.3 MB",
    category: "mono",
    license: "SIL OFL 1.1",
    author: "Nikita Prokopov",
    note: "全网星标最高的开源连字编程字体，代码阅读利器",
    isLatin: true,
  },
  {
    id: "ibm-plex-mono",
    key: "cf-6a3412f058",
    label: "IBM Plex Mono",
    family: "IBM Plex Mono",
    size: "0.1 MB",
    category: "mono",
    license: "SIL OFL 1.1",
    author: "IBM",
    note: "机械优雅的工程等宽字体，时间戳与代码块绝配",
    isLatin: true,
  },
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
