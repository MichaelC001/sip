/**
 * [INPUT]: NSH HTML 解析器、阅读主题、ArticleInk 同屏样本。
 * [OUTPUT]: 核对嵌套字色、链接、标记和切换主题后的原文。
 * [POS]: 覆盖公众号与外部 HTML 的正文对比度。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { TextView } from "nsh/base";
import { prepareDocumentImages } from "../src/utils/articleImages";
import { SIP_THEMES } from "../src/utils/tokens";
import { articleInk } from "../src/utils/articleInk";

test("同文切换深浅主题", async () => {
  using app = await open("./ArticleInk.tsx", { platform: "macos" });
  for (const scheme of ["dark", "light", "dark"] as const) {
    await app.setColorScheme(scheme);
    expect(app.layout("id:raw")!.height).toBe(app.layout("id:prepared")!.height);
    expect(app.texts().filter((s) => s.includes("第一段正文")).length).toBe(2);
  }
});

function ratio(fg: string, bg: string) {
  function lum(s: string) {
    const parts = [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
    return parts.reduce((sum, n, i) => sum + [0.2126, 0.7152, 0.0722][i]
      * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4), 0);
  }
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("五套阅读主题在深浅模式下均能辨认原文与强调色", () => {
  for (const theme of SIP_THEMES) {
    for (const colors of [theme.light, theme.dark]) {
      const resolve = articleInk(colors);
      for (const source of ["#000000", "#111111", "#333333", "#ffffff", "#673bb7", "#ffd800", "#790027"]) {
        const color = resolve(source) ?? colors.ink;
        expect(ratio(color, colors.paper) >= 4.5).toBe(true);
        if (ratio(source, colors.paper) >= 4.5) expect(color).toBe(source);
      }
      expect(resolve(colors.ink)).toBe(colors.ink);
      expect(resolve("rgba(35,12,42,0.15)")).toBe(undefined);
      expect(resolve("var(--irrelevant)")).toBe(undefined);
    }
    const dark = articleInk(theme.dark);
    expect(dark("rgb(0, 0, 0)")).toBe(undefined);
    expect(dark("#111")).toBe(undefined);
    expect(dark("rgba(100% 100% 100% / 1)")).toBe("rgba(100% 100% 100% / 1)");
    const purple = dark("#673bb7")!;
    expect(parseInt(purple.slice(5), 16) > parseInt(purple.slice(3, 5), 16)).toBe(true);
  }
});

test("原文字色只影响当前主题，链接与标记自行配色，保留字序和结构", () => {
  const doc = TextView.parseHtml(
    '<p><span style="color:rgb(0, 0, 0)">正文<strong>强调</strong></span></p>' +
    '<ul><li><span style="color:#111">列表</span></li></ul>' +
    '<blockquote><p><span style="color:#111">引用</span></p></blockquote>' +
    '<table><tr><td><span style="color:#111">表格</span></td></tr></table>' +
    '<p><a href="https://example.org"><span style="color:#fefefe">原文</span></a>' +
    '<mark><span style="color:#fefefe">标记</span></mark></p>'
  );
  const raw = JSON.stringify(doc);
  expect(raw.includes("rgb(0, 0, 0)")).toBe(true);
  const { light, dark } = SIP_THEMES[0];
  const prepared = prepareDocumentImages(doc, { colors: dark }).doc;
  expect(JSON.stringify(prepared)).toBe(JSON.stringify(doc, (key, v) => key === "color" ? undefined : v));
  const other = JSON.stringify(prepareDocumentImages(doc, { colors: light }).doc);
  expect(other.includes("rgb(0, 0, 0)")).toBe(true);
  expect(other.includes("#fefefe")).toBe(false);
  expect(JSON.stringify(doc)).toBe(raw);
  expect(prepareDocumentImages(doc).doc).toBe(doc);
});
