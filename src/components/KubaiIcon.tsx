/**
 * [INPUT]: depends on Animated, AnimatedNode, AnimatedValue, Canvas, Path2D, cleanup, colorScheme, effect from "nsh", KUBAI_DUOTONE_ICONS / KubaiIconName from ../utils/kubaiIconsData, activeThemePalette from ../utils/tokens
 * [OUTPUT]: exports KubaiIcon (macOS-calibrated subtle 60fps Canvas duotone icon renderer using kubai087/kubai-icons artwork with Apple HIG / Linear restrained micro-motion, cubic-bezier(0.16,1,0.3,1) crisp settle, zero overshoot, and theme-synced opaque dual-tone palette)
 * [POS]: Signature subtle animated duotone icon component for Sidebar navigation; coexists with Lucide Ico for compact micro-toolbar controls
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Animated,
  type AnimatedNode,
  AnimatedValue,
  Canvas,
  cleanup,
  colorScheme,
  effect,
  Path2D,
} from "nsh";
import {
  KUBAI_DUOTONE_ICONS,
  type KubaiDuotoneIconDef,
  type KubaiDuotoneLayer,
  type KubaiIconName,
} from "../utils/kubaiIconsData";
import { activeThemePalette } from "../utils/tokens";

/**
 * macOS Sidebar Micro-Interaction Calibration (Apple HIG + Linear / Things 3):
 * - Crisp, weightless settle: cubic-bezier(0.16, 1, 0.3, 1) — zero cartoon bounce/overshoot
 * - Snappy timing: 200ms enter, 220ms leave, 45ms hover-intent guard against fast cursor sweeps
 * - Layer-scoped micro-amplitude: 0.6–1.4px local shifts or 12°–22° single-pass turns; outer frame never jitters
 */
const ENTER_MS = 200;
const LEAVE_MS = 220;
const HOVER_INTENT_MS = 45;
const FIT_SCALE: Record<string, number> = { square: 13 / 12 };
const SAMPLE_STEPS = 16;
const INPUT_RANGE = Array.from({ length: SAMPLE_STEPS + 1 }, (_, i) => i / SAMPLE_STEPS);

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-5) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    return sy(t);
  };
}

/** Snappy native macOS ease-out: fast start, weightless stop, zero wobble. */
const EASE_SNAPPY = cubicBezier(0.16, 1, 0.3, 1);

interface SubtleLayerMotion {
  x?: number;
  y?: number;
  r?: number;
  s?: number;
  sx?: number;
  sy?: number;
  o?: [number, number];
}

/**
 * Curated subtle layer-scoped micro-motion per icon (16×16 coordinate units).
 * Every motion stays within calm macOS desktop tolerances while preserving each icon's tactile personality.
 */
const SUBTLE_MOTIONS: Record<KubaiIconName, Record<string, SubtleLayerMotion>> = {
  // 收件箱：前兜微轻抬 0.7px
  inbox: { "1": { y: -0.7 } },
  // 太阳：光芒轻转 18°，核心微亮放大 3%
  sun: { "0": { r: 18, o: [8, 8] }, "1": { s: 1.04, o: [8, 8] } },
  // 月亮：新月微倾 -6°，星点轻浮 -0.6px
  moon: { "0": { r: -6, o: [8, 8] }, "1": { y: -0.6, s: 1.08, o: [12, 4] } },
  // 随机漫步：上支箭头微前推 0.7px，下支微前推 0.5px
  shuffle: { "1": { x: 0.5, y: 0.3 }, "3": { x: 0.7, y: -0.3 } },
  // 指南针：指针轻盈旋至经典 28° 东北角（顺滑无回弹狂甩，移开回正）
  compass: { "1": { r: 28, o: [8, 8] } },
  // 电子书架：右页与文字轻柔微张（取消夸张翻页穿帮）
  "book-open": {
    "1": { sx: 0.94, o: [8, 8] },
    "3": { sx: 0.94, o: [8, 8] },
  },
  // 收藏书签：顶部丝带轻盈下探 10%
  bookmark: { "1": { sy: 1.12, o: [8.5, 1] } },
  // 知识本：书页两行文字轻柔右移 0.6px
  "book-text": { "2": { x: 0.6 }, "3": { x: 0.9 } },
  // 全部订阅文件夹：内部卡片轻轻探头 1.5px（不是 5.5px 弹飞）
  folder: { "0": { y: -1.5 } },
  // 全部动态：气泡内三点轻柔微浮
  "message-circle": { "1": { y: -0.5 }, "2": { y: -0.8 }, "3": { y: -0.5 } },
  // 全部音视频：屏幕微亮轻扩 4%
  tv: { "1": { s: 1.04, o: [8, 8] } },
  // 全局搜索：放大镜轻斜移 0.6px
  search: { all: { x: 0.5, y: -0.5, r: -6, o: [8, 8] } },
  // 设置：齿轮单次轻转 24°
  settings: { all: { r: 24, o: [8, 8] } },
  // RSS：外圈电波微扩 4%
  rss: { "2": { s: 1.04, o: [3, 13] }, "3": { s: 1.06, o: [3, 13] } },
  // 剪藏与导入：箭头轻落 0.9px
  "inbox-arrow-down": { "2": { y: 0.9 } },
  // 打开文件夹：前盖微张 0.5px
  "folder-open": { "1": { y: 0.5, sy: 0.95, o: [8, 14] } },
  // 本地已同步文件夹：对勾轻弹 8%
  "folder-check": { "1": { s: 1.08, o: [8, 9] } },
  // 乔木精选 / 博客：经线轻盈微收
  globe: { "1": { sx: 0.82, o: [8, 8] } },
  // 播客：双耳罩轻合 0.45px
  headphones: { "1": { x: 0.45 }, "2": { x: -0.45 } },
  // Newsletter：信封轻抬 0.5px
  mail: { "1": { y: -0.5 } },
  // 收起侧栏：分栏与箭头轻左移
  "panel-left-close": { "1": { x: -0.6 }, "2": { x: -0.8 } },
  // 展开侧栏：左栏轻右移
  sidebar: { "1": { x: 0.6 } },
  // 编辑侧栏：两枚滑块微错位
  sliders: { "1": { x: -1.1 }, "2": { x: 1.1 } },
  // 金句划线：荧光笔轻提右移
  highlighter: { "1": { x: 0.5, y: -0.4 }, "2": { x: 0.5, y: -0.4 } },
  // 生词本：字母轻抬、波浪线微舒展
  "spell-check": { "1": { y: -0.5 }, "2": { sx: 1.05, o: [8, 10.625] } },
  // 学习统计：三柱轻盈微抬
  "chart-bar": {
    "0": { sy: 1.08, o: [3.67, 14] },
    "1": { sy: 1.04, o: [8, 14] },
    "2": { sy: 1.1, o: [12.33, 14] },
  },
  // 全局搜索指令键：符号轻盈微扩
  command: { "1": { s: 1.06, o: [8, 8] } },
  // 在读书籍：书脊轻移
  book: { "1": { x: -0.3 } },
};

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return [r, g, b];
}

/** Opaque sRGB color mix matching kubai-icons' `color-mix(in srgb, primary weight, bg)`. */
function mixHexOpaque(primaryHex: string, bgHex: string, primaryWeight: number): string {
  const p = parseHexRgb(primaryHex);
  const b = parseHexRgb(bgHex);
  if (!p || !b) return primaryHex;
  const w = Math.max(0, Math.min(1, primaryWeight));
  const r = Math.round(p[0] * w + b[0] * (1 - w));
  const g = Math.round(p[1] * w + b[1] * (1 - w));
  const bl = Math.round(p[2] * w + b[2] * (1 - w));
  const toHex = (v: number) => v.toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

interface CachedLayerEntry {
  layer: KubaiDuotoneLayer;
  main: Path2D;
  fillEvenOdd: boolean;
  clip?: Path2D;
  strokeCuts?: Array<{ path: Path2D; sw: number }>;
}

const pathCache = new Map<string, CachedLayerEntry[]>();

function getStaticLayers(def: KubaiDuotoneIconDef): CachedLayerEntry[] {
  const hit = pathCache.get(def.name);
  if (hit) return hit;

  // Exclude kubai-icons' motion-only duplicate/hidden helper layers (c0/c1/a0/a1)
  // so every icon renders with crisp, artifact-free geometry at rest and on hover.
  const visibleLayers = def.layers.filter((l) => !/^[ca]\d+$/.test(String(l.n)));

  const built = visibleLayers.map((layer: KubaiDuotoneLayer): CachedLayerEntry => {
    const fillCuts = (layer.cut || []).filter((c) => !c.sw);
    const strokeCuts = (layer.cut || [])
      .filter((c) => typeof c.sw === "number" && c.sw > 0)
      .map((c) => ({ path: new Path2D(c.d), sw: c.sw! }));

    if (!layer.sw && fillCuts.length > 0) {
      const combined = `${layer.d} ${fillCuts.map((c) => c.d).join(" ")}`;
      return {
        layer,
        main: new Path2D(combined),
        fillEvenOdd: true,
        clip: layer.clip ? new Path2D(layer.clip) : undefined,
        strokeCuts: strokeCuts.length > 0 ? strokeCuts : undefined,
      };
    }

    return {
      layer,
      main: new Path2D(layer.d),
      fillEvenOdd: false,
      clip: layer.clip ? new Path2D(layer.clip) : undefined,
      strokeCuts: strokeCuts.length > 0 ? strokeCuts : undefined,
    };
  });

  pathCache.set(def.name, built);
  return built;
}

function easeChannel(
  progress: AnimatedValue,
  from: number,
  to: number
): number | AnimatedNode {
  if (Math.abs(to - from) < 1e-5) return from;
  return progress.interpolate({
    inputRange: INPUT_RANGE,
    outputRange: INPUT_RANGE.map((q) => from + (to - from) * EASE_SNAPPY(q)),
    extrapolate: "clamp",
  });
}

export interface KubaiIconProps {
  name: KubaiIconName | (() => KubaiIconName);
  size?: number;
  /** True when the navigation row is currently selected. */
  active?: () => boolean;
  /** True when the parent row/button is hovered. */
  hovered?: () => boolean;
  /** Optional explicit primary tint override (defaults to theme accent on active/hover, calm muted otherwise). */
  color?: () => string | undefined;
}

export function KubaiIcon(props: KubaiIconProps) {
  const sz = props.size ?? 15;
  const progress = new AnimatedValue(0);
  const lit = new AnimatedValue(
    (props.active?.() ?? false) || (props.hovered?.() ?? false) ? 1 : 0
  );

  let motionAnim: ReturnType<typeof Animated.timing> | null = null;
  let colorAnim: ReturnType<typeof Animated.timing> | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let wasHovered = false;
  let wasActive = props.active?.() ?? false;

  const resolveName = (): KubaiIconName =>
    typeof props.name === "function" ? props.name() : props.name;

  const resolveDef = (): KubaiDuotoneIconDef =>
    KUBAI_DUOTONE_ICONS[resolveName()] as unknown as KubaiDuotoneIconDef;

  function clearHoverTimer() {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  }

  function animateLit(toLit: number) {
    colorAnim?.stop();
    colorAnim = Animated.timing(lit, {
      toValue: toLit,
      duration: 160,
      easing: "easeOut",
    });
    void colorAnim.start();
  }

  function animateProgress(toValue: number, duration: number) {
    motionAnim?.stop();
    motionAnim = Animated.timing(progress, {
      toValue,
      duration,
      easing: "linear",
    });
    void motionAnim.start();
  }

  effect(() => {
    const hovered = props.hovered?.() ?? false;
    const isActive = props.active?.() ?? false;

    animateLit(hovered || isActive ? 1 : 0);

    if (hovered && !wasHovered) {
      clearHoverTimer();
      // Subtle hover-intent guard: avoids noisy flickering when cursor sweeps rapidly down the sidebar
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        if (props.hovered?.()) {
          animateProgress(1, ENTER_MS);
        }
      }, HOVER_INTENT_MS);
    } else if (!hovered && wasHovered) {
      clearHoverTimer();
      animateProgress(0, LEAVE_MS);
    } else if (!hovered && isActive && !wasActive) {
      // Discrete gentle confirmation nudge on click/keyboard selection (Apple HIG discrete feedback)
      clearHoverTimer();
      motionAnim?.stop();
      const nudgeIn = Animated.timing(progress, {
        toValue: 1,
        duration: 160,
        easing: "linear",
      });
      const settleOut = Animated.timing(progress, {
        toValue: 0,
        duration: 220,
        easing: "linear",
      });
      motionAnim = nudgeIn;
      void Animated.sequence([nudgeIn, settleOut]).start();
    }

    wasHovered = hovered;
    wasActive = isActive;
  });

  cleanup(() => {
    clearHoverTimer();
    motionAnim?.stop();
    colorAnim?.stop();
  });

  return (
    <Canvas
      style={{ width: sz, height: sz }}
      draw={(cx) => {
        const iconName = resolveName();
        const def = resolveDef();
        const entries = getStaticLayers(def);
        const motionMap = SUBTLE_MOTIONS[iconName] || {};
        const pal = activeThemePalette();
        const isDark = colorScheme() === "dark";
        const explicit = props.color?.();

        const bgSurface = isDark ? "#232325" : "#F6F5F3";
        const idlePrimary = isDark ? "#A6A39D" : "#6E6A63";
        const idleSecondary = mixHexOpaque(idlePrimary, bgSurface, isDark ? 0.36 : 0.34);
        const litPrimary = explicit || pal.accentDot;
        const litSecondary = mixHexOpaque(litPrimary, bgSurface, isDark ? 0.42 : 0.38);

        const primaryPaint = explicit
          ? litPrimary
          : lit.interpolate({
              inputRange: [0, 1],
              outputRange: [idlePrimary, litPrimary],
              extrapolate: "clamp",
            });
        const secondaryPaint = explicit
          ? litSecondary
          : lit.interpolate({
              inputRange: [0, 1],
              outputRange: [idleSecondary, litSecondary],
              extrapolate: "clamp",
            });

        const fit = (def.key && FIT_SCALE[def.key]) || 1;
        const unitScale = sz / 16;

        cx.save();
        cx.scale(unitScale, unitScale);
        if (fit !== 1) {
          cx.translate(8, 8);
          cx.scale(fit, fit);
          cx.translate(-8, -8);
        }

        const applySubtle = (m?: SubtleLayerMotion) => {
          if (!m) return;
          const [ox, oy] = m.o || [8, 8];
          const tx = easeChannel(progress, ox, ox + (m.x ?? 0));
          const ty = easeChannel(progress, oy, oy + (m.y ?? 0));
          cx.translate(tx, ty);
          if (m.r) {
            cx.rotate(easeChannel(progress, 0, (m.r * Math.PI) / 180));
          }
          const targetSx = (m.s ?? 1) * (m.sx ?? 1);
          const targetSy = (m.s ?? 1) * (m.sy ?? 1);
          if (Math.abs(targetSx - 1) > 1e-4 || Math.abs(targetSy - 1) > 1e-4) {
            cx.scale(easeChannel(progress, 1, targetSx), easeChannel(progress, 1, targetSy));
          }
          cx.translate(-ox, -oy);
        };

        if (motionMap.all) {
          applySubtle(motionMap.all);
        }

        entries.forEach((entry, idx) => {
          const { layer } = entry;
          const layerKey = String(layer.n ?? idx);
          const layerMotion = motionMap[layerKey];
          const paint = layer.tone === "b" ? secondaryPaint : primaryPaint;

          cx.save();
          if (layerMotion) applySubtle(layerMotion);

          if (layer.gap && layer.gap > 0) {
            cx.save();
            cx.globalCompositeOperation = "destination-out";
            cx.strokeStyle = "#000000";
            cx.lineCap = "round";
            cx.lineJoin = "round";
            cx.lineWidth = ((layer.sw ?? 0) + layer.gap * 2) / fit;
            cx.stroke(entry.main);
            cx.restore();
          }

          if (entry.clip) {
            cx.clip(entry.clip);
          }

          if (layer.sw) {
            cx.strokeStyle = paint;
            cx.lineWidth = layer.sw / fit;
            cx.lineCap = "round";
            cx.lineJoin = "round";
            cx.stroke(entry.main);
          } else {
            cx.fillStyle = paint;
            cx.fill(entry.main, entry.fillEvenOdd ? "evenodd" : "nonzero");
          }

          if (entry.strokeCuts && entry.strokeCuts.length > 0) {
            cx.save();
            cx.globalCompositeOperation = "destination-out";
            cx.strokeStyle = "#000000";
            cx.lineCap = "round";
            cx.lineJoin = "round";
            for (const sc of entry.strokeCuts) {
              cx.lineWidth = sc.sw / fit;
              cx.stroke(sc.path);
            }
            cx.restore();
          }

          cx.restore();
        });

        cx.restore();
      }}
    />
  );
}
