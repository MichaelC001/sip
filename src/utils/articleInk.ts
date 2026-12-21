/**
 * [INPUT]: NSH HTML 解析结果中的字色。阅读主题提供纸色和墨色。
 * [OUTPUT]: articleInk 只修正难以辨认的字色。返回 undefined 时继承父级。
 * [POS]: 准备原文时调用。双语、用户划线和生词提示随后叠加。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
type RGB = [number, number, number];
export interface ReadingColors { paper: string; ink: string }

function hex(value: string): RGB | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (!match) return null;
  const digits = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  const bits = parseInt(digits, 16);
  return [bits >> 16, (bits >> 8) & 255, bits & 255];
}

function parseInk(value: string): RGB | null {
  if (value.startsWith("#")) return hex(value);
  const match = /^rgba?\(([^()]*)\)$/i.exec(value);
  if (!match) return null;
  const parts = match[1].trim().split(/[\s,/]+/);
  // 不把透明度丢掉。半透明和不能可靠解析的字色交给父级排版。
  if (parts.length === 4 && (Number(parts[3]) === 1 || parts[3] === "100%")) parts.pop();
  if (parts.length !== 3) return null;
  const channels = parts.map((s) =>
    s.endsWith("%") ? Number(s.slice(0, -1)) * 255 / 100 : Number(s));
  return channels.every((n) => n >= 0 && n <= 255) ? channels as RGB : null;
}

function luminance([r, g, b]: RGB): number {
  const linear = (channel: number) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

// 针对普通字号采用 WCAG 2.2 的 4.5:1 门槛。只在当前文档内复用重复字色。
export function articleInk({ paper, ink }: ReadingColors) {
  const background = hex(paper);
  const foreground = hex(ink);
  const base = background && luminance(background);
  const cache = new Map<string, string | undefined>();
  function readable(rgb: RGB) {
    if (base === null) return false;
    const l = luminance(rgb);
    return (Math.max(base, l) + 0.05) / (Math.min(base, l) + 0.05) >= 4.5;
  }
  function resolve(source: string): string | undefined {
    const rgb = parseInk(source.trim());
    if (!rgb || !foreground) return undefined;
    if (readable(rgb)) return source;
    // 黑白正文跟随正文、引用或链接的主题色。彩色小标题逐步向主题墨色靠近。
    if (Math.max(...rgb) - Math.min(...rgb) < 20) return undefined;
    for (let step = 1; step < 16; step++) {
      const mixed = rgb.map((v, i) => Math.round(v + (foreground[i] - v) * step / 16)) as RGB;
      if (readable(mixed)) return "#" + mixed.map((v) => v.toString(16).padStart(2, "0")).join("");
    }
    return undefined;
  }
  return (color: string) => {
    if (!cache.has(color)) cache.set(color, resolve(color));
    return cache.get(color);
  };
}
