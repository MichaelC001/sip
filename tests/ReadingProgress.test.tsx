/**
 * [INPUT]: ReaderScale 与 Player 提供独立窗口、不同长度的正文及隔离存储。
 * [OUTPUT]: 检查阅读进度位置、回顶往返、独立标签、短文和连续滚动淡出。
 * [POS]: 覆盖真实阅读器。设置预览和电子书分别由 ReadingSettings 与 Shelf 测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const reader = (mode: string, long = true) => open("./ReaderScale.tsx", {
  platform:"macos", locale:"zh-CN", width:1380, height:long ? 860 : 1600, clock:{},
  storage:{"audit.size":"12", "audit.long":long ? "1" : "", "sip.reading.progress":mode},
});
const article = "id:article-scroll";
const progress = "id:article-progress";
const top = progress+"-top";
const indicator = progress+"-label";

test("页脚 · 旧偏好回退到页脚，点回顶再返回不丢段落", async () => {
  using app = await reader("legacy");
  await app.waitFor("id:article-document");
  await app.scroll(article,2100);
  await app.waitFor(top);
  const pos = () => app.layout("id:article-document")!.y;
  const before = pos();
  const box = app.layout(article)!;
  const label = app.layout(indicator)!;
  expect(Math.abs(box.x + box.width/2 - label.x - label.width/2)).toBeLessThan(2);
  expect(label.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
  expect(app.shows(progress)).toBe(false);
  expect(app.texts().filter(s=>/^\d+%$/.test(s)).length).toBe(1);
  await app.press(top);
  await app.waitFor(progress+"-return");
  expect(pos()).toBeGreaterThan(before+1500);
  await app.press(progress+"-return");
  await app.waitFor(top);
  expect(Math.abs(pos()-before)).toBeLessThan(3);
  await app.scroll(article,99999);
  await app.waitFor("text:100%");
  await app.press("id:article-next");
  await app.waitFor("text:河畔观察手记 · 2 篇");
  expect(app.shows(progress+"-return")).toBe(false);
  expect(app.shows(top)).toBe(false);
});

test("回顶后重新排版仍可返回同一段", async () => {
  using app = await reader("footer");
  await app.setViewport(980,640);
  await app.waitFor("id:article-document");
  const body = () => app.layout("id:article-document")!;
  const location = () => (app.layout(article)!.y - body().y + 100) / body().height;
  await app.scroll(article,4200);
  await app.waitFor(top);
  const before = location();
  const width = body().width;
  await app.press(top);
  await app.waitFor(progress+"-return");
  await app.waitUntil(() => location() < 0.02);
  await app.keyboard.press("f");
  await app.wait(250);
  expect(body().width).toBeGreaterThan(width+50);
  await app.press(progress+"-return");
  await app.waitFor(top);
  await app.wait(250);
  expect(Math.abs(location()-before)).toBeLessThan(0.015);
});

test("右侧 · 连续滚动重置 1.5 秒，淡出不改变正文宽度或位置", async () => {
  using app = await reader("scroll");
  await app.waitFor("id:article-document");
  const doc = () => app.layout("id:article-document")!;
  const width = doc().width;
  await app.scroll(article,1800);
  await app.waitFor(top);
  const label = app.layout(indicator)!;
  expect(label.x).toBeGreaterThanOrEqual(doc().x+doc().width);
  await app.wait(950);
  await app.scroll(article,500);
  await app.wait(900);
  expect(app.shows(top)).toBe(true);
  const y = doc().y;
  await app.wait(900);
  expect(app.shows(top)).toBe(false);
  expect(app.shows(indicator)).toBe(false);
  expect(doc().y).toBe(y);
  expect(doc().width).toBe(width);
  await app.scroll(article,-120);
  await app.waitFor(top);
});

test("短文不占页脚空间", async () => {
  using app = await reader("footer",false);
  await app.waitFor("id:article-document");
  const box = app.layout(article)!;
  expect(app.layout("id:article-document")!.height).toBeLessThan(box.height);
  expect(box.y+box.height).toBeGreaterThan(1595);
  await app.wheel(article, {y:1300});
  expect(app.shows(indicator)).toBe(false);
});

for (const mode of ["footer","scroll","hidden"]) {
  test("精读和导读各自记录位置 · "+mode, async () => {
    using app = await open("./Player.tsx", {
      platform:"macos",locale:"zh-CN",width:1480,height:840,clock:{},
      storage:{"progress.long":"1","media.long":"1","sip.reading.progress":mode,"media.tabs":JSON.stringify(["deep","guide"])},
    });
    await app.waitFor("text:精读");
    await app.press("text:精读");
    await app.waitFor("id:deep-read");
    const deep = "id:media-scroll-deep";
    const y = () => app.layout("id:media-text-deep")!.y;
    const start = y();
    await app.scroll(deep,1300);
    await app.wait(200);
    const saved = y();
    expect(start-saved).toBeGreaterThan(1000);
    const id = "id:media-progress-deep-top";
    expect(app.shows(id)).toBe(mode!=="hidden");
    if (mode === "footer") {
      await app.press(id);
      await app.waitFor("id:media-progress-deep-return");
      await app.press("id:media-progress-deep-return");
      await app.waitUntil(()=>Math.abs(y()-saved)<3);
    }
    await app.press("text:导读");
    await app.waitFor("id:media-scroll-guide");
    await app.scroll("id:media-scroll-guide",550);
    await app.wait(100);
    expect(app.shows("id:media-progress-guide-top")).toBe(mode!=="hidden");
    await app.wait(1800);
    expect(app.shows("id:media-progress-guide-label")).toBe(mode==="footer");
    await app.press("text:精读");
    await app.waitFor("id:media-text-deep");
    await app.wait(150);
    expect(Math.abs(y()-saved)).toBeLessThan(3);
    if (mode === "footer") {
      await app.scroll(deep,99999);
      await app.waitFor("text:100%");
      await app.press("id:media-tab-guide");
      await app.waitFor("id:media-scroll-guide");
      await app.press("id:media-tab-deep");
      await app.waitFor("id:media-text-deep");
      await app.wait(250);
      const bottom = (id:string) => app.layout(id)!.y + app.layout(id)!.height;
      expect(Math.abs(bottom(deep)-bottom("id:media-text-deep"))).toBeLessThan(3);
      expect(app.shows("text:100%")).toBe(true);
    }
  });
}
