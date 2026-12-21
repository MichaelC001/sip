/**
 * [INPUT]: 使用 Kubai 双色图形与原始关键帧数据（def.moves / def.ms）、5 套主题色板、悬停/选中状态与系统减少动态效果偏好。
 * [OUTPUT]: 导出 KubaiIcon 与 resolveKubaiTones。三态双色层次（idle / hover / active）在素纸纯墨与 4 套彩色主题下均保持通透的主辅层分离，hover 不再糊成一片黑。Canvas 60fps 原生引擎完整执行 kubai087/kubai-icons 的 moves（关键帧数组、标量目标、rest 初始态、a0/c0 动态层、window 遮罩与 w 描边生长），区分一次性动作与保持姿态动作，遵守 reduceMotion 与零布局抖动。
 * [POS]: 侧栏、编辑行、折叠栏与底栏图标共用路径与长度缓存。组件卸载时停止全部动效。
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
  reduceMotion,
} from "nsh";
import {
  KUBAI_DUOTONE_ICONS,
  type KubaiDuotoneIconDef,
  type KubaiDuotoneLayer,
  type KubaiIconName,
  type KubaiMoveSpec,
  type KubaiPoseRest,
} from "../utils/kubaiIconsData";
import { activeThemePalette, type SipThemePalette } from "../utils/tokens";

/**
 * Authentic kubai087/kubai-icons duotone motion rhythm (from styles/duotone/motion.mjs):
 * - Enter: cubic-bezier(0.34, 1.56, 0.64, 1) subtle tactile overshoot
 * - Leave: cubic-bezier(0.33, 1, 0.68, 1) clean settle with zero overshoot
 * - Duration: base 460ms + 105ms per extra keyframe segment (or icon-specific `def.ms`)
 * - 18ms hover-intent guard keeps hover responsive while skipping accidental cursor flashes
 */
const DURATION_BASE = 460;
const STEP_MS = 105;
const LEAVE_MS = 300;
const HOVER_INTENT_MS = 18;
const TONE_MS = 150;
const FIT_SCALE: Record<string, number> = { square: 13 / 12 };
const SAMPLE_STEPS = 32;
const INPUT_RANGE = Array.from({ length: SAMPLE_STEPS + 1 }, (_, i) => i / SAMPLE_STEPS);

type MoveKey = "x" | "y" | "r" | "s" | "sx" | "sy" | "a" | "w";

const REST_POSE: Required<KubaiPoseRest> = {
  x: 0,
  y: 0,
  r: 0,
  s: 1,
  sx: 1,
  sy: 1,
  a: 1,
  w: 1,
};

const MOVE_KEYS: readonly MoveKey[] = ["x", "y", "r", "s", "sx", "sy", "a", "w"];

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

/** Tactile hover enter curve matching kubai-icons. */
const EASE_ENTER = cubicBezier(0.34, 1.56, 0.64, 1);
/** Smooth settle curve with no overshoot. */
const EASE_LEAVE = cubicBezier(0.33, 1, 0.68, 1);

const inOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Exact keyframe tracker ported from kubai087/kubai-icons `styles/duotone/motion.mjs`. */
function track(
  from: number,
  v: number | readonly number[],
  q: number,
  ease: (x: number) => number
): number {
  const pts = [from, ...(Array.isArray(v) ? v : [v])];
  const n = pts.length - 1;
  if (n === 1) return from + (pts[1] - from) * ease(q);
  const k = Math.min(n - 1e-9, Math.max(0, q * n));
  const way = (j: number) => Math.sign(pts[j + 1] - pts[j]);
  let a = Math.floor(k);
  let b = a + 1;
  const d = way(a);
  if (d) {
    while (a > 0 && way(a - 1) === d) a--;
    while (b < n && way(b) === d) b++;
  }
  const t = (k - a) / (b - a);
  return pts[a] + (pts[b] - pts[a]) * (b === n ? ease(t) : inOutCubic(t));
}

function keyframeCount(spec: KubaiMoveSpec): number {
  let max = 1;
  for (const k of MOVE_KEYS) {
    const val = spec[k];
    if (Array.isArray(val) && val.length > max) {
      max = val.length;
    }
  }
  return max;
}

function specDuration(def: KubaiDuotoneIconDef): number {
  if (typeof def.ms === "number" && def.ms > 0) return def.ms;
  const moves = Object.values(def.moves || {});
  if (moves.length === 0) return DURATION_BASE;
  const maxFrames = Math.max(1, ...moves.map(keyframeCount));
  return DURATION_BASE + STEP_MS * (maxFrames - 1);
}

function finalMoveValue(v: number | readonly number[]): number {
  return Array.isArray(v) ? v[v.length - 1] : (v as number);
}

const oneShotCache = new Map<string, boolean>();

function isOneShotIcon(def: KubaiDuotoneIconDef): boolean {
  const hit = oneShotCache.get(def.name);
  if (hit !== undefined) return hit;

  let result = true;
  if (def.name === "sun") {
    // 8 rays rotate 45° into an identical symmetric resting pose.
    result = true;
  } else {
    const moves = Object.values(def.moves || {});
    if (moves.length === 0) {
      result = true;
    } else {
      for (const spec of moves) {
        const rest = { ...REST_POSE, ...(spec.rest || {}) };
        for (const k of MOVE_KEYS) {
          if (k in spec && spec[k] !== undefined) {
            const end = finalMoveValue(spec[k]!);
            if (Math.abs(end - rest[k]) > 1e-4) {
              result = false;
              break;
            }
          }
        }
        if (!result) break;
      }
    }
  }
  oneShotCache.set(def.name, result);
  return result;
}

function sampleChannel(
  progress: AnimatedValue,
  fn: (q: number) => number
): number | AnimatedNode {
  const vals = INPUT_RANGE.map(fn);
  const first = vals[0];
  let constant = true;
  for (let i = 1; i < vals.length; i++) {
    if (Math.abs(vals[i] - first) > 1e-5) {
      constant = false;
      break;
    }
  }
  if (constant) return first;
  return progress.interpolate({
    inputRange: INPUT_RANGE,
    outputRange: vals,
    extrapolate: "clamp",
  });
}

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

export interface KubaiToneSet {
  idlePrimary: string;
  idleSecondary: string;
  hoverPrimary: string;
  hoverSecondary: string;
  activePrimary: string;
  activeSecondary: string;
}

/**
 * Three-tier duotone palette across idle / hover / active states.
 * Keeps the secondary body light and airy (~25%–38% mix over the sidebar surface)
 * so foreground micro-motion always reads crisply on both monochrome and chromatic themes.
 */
export function resolveKubaiTones(
  pal: SipThemePalette,
  isDark: boolean,
  explicit?: string
): KubaiToneSet {
  const bg = pal.list;
  const activeBg = pal.card;

  if (explicit) {
    const sec = mixHexOpaque(explicit, bg, isDark ? 0.36 : 0.30);
    return {
      idlePrimary: explicit,
      idleSecondary: sec,
      hoverPrimary: explicit,
      hoverSecondary: sec,
      activePrimary: explicit,
      activeSecondary: sec,
    };
  }

  const isMono = pal.accentDot.toLowerCase() === pal.ink.toLowerCase();

  const idlePrimary = isMono
    ? mixHexOpaque(pal.ink, bg, isDark ? 0.52 : 0.56)
    : mixHexOpaque(pal.muted, bg, isDark ? 0.80 : 0.78);
  const idleSecondary = mixHexOpaque(idlePrimary, bg, isDark ? 0.38 : 0.36);

  const hoverPrimary = isMono
    ? mixHexOpaque(pal.ink, bg, isDark ? 0.84 : 0.78)
    : pal.accentDot;
  const hoverSecondary = isMono
    ? mixHexOpaque(pal.ink, bg, isDark ? 0.28 : 0.25)
    : mixHexOpaque(pal.accentDot, bg, isDark ? 0.32 : 0.28);

  const activePrimary = isMono
    ? pal.ink
    : isDark
      ? pal.accentDot
      : pal.accentText;
  const activeSecondary = isMono
    ? mixHexOpaque(pal.ink, activeBg, isDark ? 0.34 : 0.30)
    : mixHexOpaque(pal.accentDot, activeBg, isDark ? 0.38 : 0.34);

  return {
    idlePrimary,
    idleSecondary,
    hoverPrimary,
    hoverSecondary,
    activePrimary,
    activeSecondary,
  };
}

/**
 * Estimates polyline length for stroked SVG paths composed of M/L/H/V commands
 * (sufficient for kubai-icons' `w` stroke-draw animations such as `shuffle` and `folder-check`).
 */
function measureStrokeLength(d: string): number {
  const tokens = d.match(/[MLHVZmlhvz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return 0;

  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let total = 0;

  const nextNum = () => Number(tokens[i++]);
  const isCmd = (s: string) => /^[MLHVZmlhvz]$/.test(s);

  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
    }
    if (cmd === "M" || cmd === "m") {
      if (i + 1 >= tokens.length) break;
      const x = nextNum();
      const y = nextNum();
      cx = cmd === "m" ? cx + x : x;
      cy = cmd === "m" ? cy + y : y;
      sx = cx;
      sy = cy;
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      if (i + 1 >= tokens.length) break;
      const x = nextNum();
      const y = nextNum();
      const nx = cmd === "l" ? cx + x : x;
      const ny = cmd === "l" ? cy + y : y;
      total += Math.hypot(nx - cx, ny - cy);
      cx = nx;
      cy = ny;
    } else if (cmd === "H" || cmd === "h") {
      if (i >= tokens.length) break;
      const x = nextNum();
      const nx = cmd === "h" ? cx + x : x;
      total += Math.abs(nx - cx);
      cx = nx;
    } else if (cmd === "V" || cmd === "v") {
      if (i >= tokens.length) break;
      const y = nextNum();
      const ny = cmd === "v" ? cy + y : y;
      total += Math.abs(ny - cy);
      cy = ny;
    } else if (cmd === "Z" || cmd === "z") {
      total += Math.hypot(sx - cx, sy - cy);
      cx = sx;
      cy = sy;
      cmd = "";
    } else {
      i++;
    }
  }
  return total;
}

interface CachedLayerEntry {
  layer: KubaiDuotoneLayer;
  key: string;
  part: string;
  main: Path2D;
  fillEvenOdd: boolean;
  isWindow: boolean;
  strokeLength: number;
  clip?: Path2D;
  strokeCuts?: Array<{ path: Path2D; sw: number }>;
}

interface CachedPartGroup {
  part: string;
  entries: CachedLayerEntry[];
}

const partGroupCache = new Map<string, CachedPartGroup[]>();

function getPartGroups(def: KubaiDuotoneIconDef): CachedPartGroup[] {
  const hit = partGroupCache.get(def.name);
  if (hit) return hit;

  const entries: CachedLayerEntry[] = def.layers.map((layer, idx) => {
    const key = String(layer.n ?? idx);
    const part = layer.part ?? `#${idx}`;
    const isWindow = layer.part === "window" && layer.clip === "M0 0";
    const fillCuts = (layer.cut || []).filter((c) => !c.sw);
    const strokeCuts = (layer.cut || [])
      .filter((c) => typeof c.sw === "number" && c.sw > 0)
      .map((c) => ({ path: new Path2D(c.d), sw: c.sw! }));
    const strokeLength = layer.sw ? measureStrokeLength(layer.d) : 0;

    if (!layer.sw && (fillCuts.length > 0 || isWindow)) {
      const combined = fillCuts.length > 0
        ? `${layer.d} ${fillCuts.map((c) => c.d).join(" ")}`
        : layer.d;
      return {
        layer,
        key,
        part,
        main: new Path2D(combined),
        fillEvenOdd: true,
        isWindow,
        strokeLength,
        clip: !isWindow && layer.clip ? new Path2D(layer.clip) : undefined,
        strokeCuts: strokeCuts.length > 0 ? strokeCuts : undefined,
      };
    }

    return {
      layer,
      key,
      part,
      main: new Path2D(layer.d),
      fillEvenOdd: false,
      isWindow: false,
      strokeLength,
      clip: layer.clip ? new Path2D(layer.clip) : undefined,
      strokeCuts: strokeCuts.length > 0 ? strokeCuts : undefined,
    };
  });

  // Group consecutive layers sharing the same `part` so knockouts cut only earlier parts,
  // never siblings within the same visual part (e.g. `shuffle`'s upper arrow shaft + head).
  const groups: CachedPartGroup[] = [];
  for (const entry of entries) {
    const prev = groups[groups.length - 1];
    if (prev && prev.part === entry.part) {
      prev.entries.push(entry);
    } else {
      groups.push({ part: entry.part, entries: [entry] });
    }
  }

  partGroupCache.set(def.name, groups);
  return groups;
}

function applyMoveTransform(
  cx: Parameters<Parameters<typeof Canvas>[0]["draw"]>[0],
  progress: AnimatedValue,
  spec: KubaiMoveSpec | undefined,
  ease: (x: number) => number
) {
  if (!spec) return;
  const rest = { ...REST_POSE, ...(spec.rest || {}) };
  const hasX = spec.x !== undefined || spec.rest?.x !== undefined;
  const hasY = spec.y !== undefined || spec.rest?.y !== undefined;
  const hasR = spec.r !== undefined || spec.rest?.r !== undefined;
  const hasS = spec.s !== undefined || spec.rest?.s !== undefined;
  const hasSx = spec.sx !== undefined || spec.rest?.sx !== undefined;
  const hasSy = spec.sy !== undefined || spec.rest?.sy !== undefined;
  if (!hasX && !hasY && !hasR && !hasS && !hasSx && !hasSy) return;

  const [ox, oy] = spec.o || [8, 8];
  const tx = hasX
    ? sampleChannel(progress, (q) => ox + track(rest.x, spec.x ?? rest.x, q, ease))
    : ox;
  const ty = hasY
    ? sampleChannel(progress, (q) => oy + track(rest.y, spec.y ?? rest.y, q, ease))
    : oy;

  cx.translate(tx, ty);
  if (hasR) {
    cx.rotate(
      sampleChannel(progress, (q) => (track(rest.r, spec.r ?? rest.r, q, ease) * Math.PI) / 180)
    );
  }
  if (hasS || hasSx || hasSy) {
    const sx = sampleChannel(
      progress,
      (q) =>
        track(rest.s, spec.s ?? rest.s, q, ease) *
        track(rest.sx, spec.sx ?? rest.sx, q, ease)
    );
    const sy = sampleChannel(
      progress,
      (q) =>
        track(rest.s, spec.s ?? rest.s, q, ease) *
        track(rest.sy, spec.sy ?? rest.sy, q, ease)
    );
    cx.scale(sx, sy);
  }
  cx.translate(-ox, -oy);
}

function resolveMoveAlpha(
  progress: AnimatedValue,
  spec: KubaiMoveSpec | undefined,
  ease: (x: number) => number
): number | AnimatedNode | null {
  if (!spec) return null;
  const rest = { ...REST_POSE, ...(spec.rest || {}) };
  const hasA = spec.a !== undefined || spec.rest?.a !== undefined;
  const hasW = spec.w !== undefined || spec.rest?.w !== undefined;
  if (!hasA && !hasW) return null;

  return sampleChannel(progress, (q) => {
    const a = hasA ? clamp01(track(rest.a, spec.a ?? rest.a, q, ease)) : 1;
    if (hasW) {
      const w = clamp01(track(rest.w, spec.w ?? rest.w, q, ease));
      if (w < 0.01) return 0;
    }
    return a;
  });
}

function applyStrokeDraw(
  cx: Parameters<Parameters<typeof Canvas>[0]["draw"]>[0],
  progress: AnimatedValue,
  spec: KubaiMoveSpec | undefined,
  strokeLength: number,
  ease: (x: number) => number
) {
  if (!spec || spec.w === undefined || strokeLength <= 0) return;
  const restW = spec.rest?.w ?? 1;
  cx.setLineDash([strokeLength, strokeLength * 2]);
  cx.lineDashOffset = sampleChannel(
    progress,
    (q) => strokeLength * (1 - clamp01(track(restW, spec.w!, q, ease)))
  );
}

export interface KubaiIconProps {
  name: KubaiIconName | (() => KubaiIconName);
  size?: number;
  /** True when the navigation row is currently selected. */
  active?: () => boolean;
  /** True when the parent row/button is hovered. */
  hovered?: () => boolean;
  /** Optional explicit primary tint override (e.g. error badge `#EF4444`). */
  color?: () => string | undefined;
}

export function KubaiIcon(props: KubaiIconProps) {
  const sz = props.size ?? 15;
  const progress = new AnimatedValue(0);
  let wasHovered = props.hovered?.() ?? false;
  let wasActive = props.active?.() ?? false;
  const initialTone = wasActive ? 1 : wasHovered ? 0.5 : 0;
  const tonePhase = new AnimatedValue(initialTone);
  let prevTone = initialTone;

  let motionAnim: ReturnType<typeof Animated.timing> | null = null;
  let toneAnim: ReturnType<typeof Animated.timing> | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;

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

  function animateTone(toTone: number) {
    toneAnim?.stop();
    toneAnim = Animated.timing(tonePhase, {
      toValue: toTone,
      duration: TONE_MS,
      easing: "easeOut",
    });
    void toneAnim.start();
  }

  function playEnter(def: KubaiDuotoneIconDef, oneShot: boolean) {
    motionAnim?.stop();
    if (oneShot) {
      progress.set(0);
    }
    motionAnim = Animated.timing(progress, {
      toValue: 1,
      duration: specDuration(def),
      easing: "linear",
    });
    void motionAnim.start();
  }

  function playLeave() {
    motionAnim?.stop();
    motionAnim = Animated.timing(progress, {
      toValue: 0,
      duration: LEAVE_MS,
      easing: "easeOut",
    });
    void motionAnim.start();
  }

  effect(() => {
    const hovered = props.hovered?.() ?? false;
    const isActive = props.active?.() ?? false;
    const def = resolveDef();
    const oneShot = isOneShotIcon(def);
    const nextTone = isActive ? 1 : hovered ? 0.5 : 0;

    if (reduceMotion()) {
      clearHoverTimer();
      motionAnim?.stop();
      toneAnim?.stop();
      progress.set(0);
      tonePhase.set(nextTone);
      prevTone = nextTone;
      wasHovered = hovered;
      wasActive = isActive;
      return;
    }

    if (nextTone !== prevTone) {
      animateTone(nextTone);
      prevTone = nextTone;
    }

    if (hovered && !wasHovered) {
      clearHoverTimer();
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        if (props.hovered?.()) {
          playEnter(resolveDef(), isOneShotIcon(resolveDef()));
        }
      }, HOVER_INTENT_MS);
    } else if (!hovered && wasHovered) {
      clearHoverTimer();
      if (!oneShot) {
        playLeave();
      }
    } else if (!hovered && isActive && !wasActive) {
      clearHoverTimer();
      motionAnim?.stop();
      if (oneShot) {
        progress.set(0);
        motionAnim = Animated.timing(progress, {
          toValue: 1,
          duration: Math.min(specDuration(def), 560),
          easing: "linear",
        });
      } else {
        motionAnim = Animated.sequence([
          Animated.timing(progress, {
            toValue: 1,
            duration: 240,
            easing: "linear",
          }),
          Animated.timing(progress, {
            toValue: 0,
            duration: 260,
            easing: "easeOut",
          }),
        ]);
      }
      void motionAnim.start();
    }

    wasHovered = hovered;
    wasActive = isActive;
  });

  cleanup(() => {
    clearHoverTimer();
    motionAnim?.stop();
    toneAnim?.stop();
  });

  return (
    <Canvas
      style={{ width: sz, height: sz }}
      draw={(cx) => {
        const def = resolveDef();
        const groups = getPartGroups(def);
        const moves = def.moves || {};
        const pal = activeThemePalette();
        const isDark = colorScheme() === "dark";
        const explicit = props.color?.();
        const tones = resolveKubaiTones(pal, isDark, explicit);

        const primaryPaint = explicit
          ? tones.activePrimary
          : tonePhase.interpolate({
              inputRange: [0, 0.5, 1],
              outputRange: [tones.idlePrimary, tones.hoverPrimary, tones.activePrimary],
              extrapolate: "clamp",
            });
        const secondaryPaint = explicit
          ? tones.activeSecondary
          : tonePhase.interpolate({
              inputRange: [0, 0.5, 1],
              outputRange: [tones.idleSecondary, tones.hoverSecondary, tones.activeSecondary],
              extrapolate: "clamp",
            });

        const fit = (def.key && FIT_SCALE[def.key]) || 1;
        const unitScale = sz / 16;
        const ease = EASE_ENTER;

        cx.save();
        cx.scale(unitScale, unitScale);
        if (fit !== 1) {
          cx.translate(8, 8);
          cx.scale(fit, fit);
          cx.translate(-8, -8);
        }

        if (moves.all) {
          applyMoveTransform(cx, progress, moves.all, ease);
          const allAlpha = resolveMoveAlpha(progress, moves.all, ease);
          if (allAlpha !== null) {
            cx.globalAlpha = allAlpha;
          }
        }

        for (const group of groups) {
          // Pass 1: Run destination-out knockouts for all gap/window layers in this part group
          // before painting any sibling layer in the same part.
          for (const entry of group.entries) {
            const { layer } = entry;
            if (!entry.isWindow && !(layer.gap && layer.gap > 0)) continue;
            const move = moves[entry.key];

            cx.save();
            applyMoveTransform(cx, progress, move, ease);
            const alpha = resolveMoveAlpha(progress, move, ease);
            if (alpha !== null) {
              cx.globalAlpha = alpha;
            }
            cx.globalCompositeOperation = "destination-out";
            cx.fillStyle = "#000000";
            cx.strokeStyle = "#000000";
            cx.lineCap = "round";
            cx.lineJoin = "round";

            if (entry.isWindow) {
              cx.fill(entry.main, "evenodd");
            } else if (layer.sw) {
              applyStrokeDraw(cx, progress, move, entry.strokeLength, ease);
              cx.lineWidth = (layer.sw + (layer.gap ?? 0) * 2) / fit;
              cx.stroke(entry.main);
            } else {
              cx.lineWidth = ((layer.gap ?? 0) * 2) / fit;
              cx.fill(entry.main, entry.fillEvenOdd ? "evenodd" : "nonzero");
              cx.stroke(entry.main);
            }
            cx.restore();
          }

          // Pass 2: Paint visible layers in this part group.
          for (const entry of group.entries) {
            if (entry.isWindow) continue;
            const { layer } = entry;
            const move = moves[entry.key];
            const paint = layer.tone === "b" ? secondaryPaint : primaryPaint;

            cx.save();
            applyMoveTransform(cx, progress, move, ease);
            const alpha = resolveMoveAlpha(progress, move, ease);
            if (alpha !== null) {
              cx.globalAlpha = alpha;
            }

            if (entry.clip) {
              cx.clip(entry.clip);
            }

            if (layer.sw) {
              applyStrokeDraw(cx, progress, move, entry.strokeLength, ease);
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
          }
        }

        cx.restore();
      }}
    />
  );
}
