/**
 * [INPUT]: Player 合成节目、内存偏好与 NSH 窗口几何。
 * [OUTPUT]: 验证标签显隐、跨入口设置、换位拖拽和专注往返。
 * [POS]: 覆盖伴读栏与播放器的协作，不依赖外部视频或 AI。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { readMediaTabs, visibleMediaTab } from "../src/store/mediaReading";

function player(storage: Record<string,string> = {}, locale = "zh-CN") {
  return open("./Player.tsx", {platform:"macos", width:1480, height:840, locale, storage, clock:{}});
}
const panel = "id:media-companion", stage = "id:media-stage";
const swap = "id:media-swap", focus = "id:media-focus", menu = "id:media-tab-menu";
const tab = (name: string) => "id:media-tab-" + name;
const option = (name: string) => "id:media-option-" + name;

test("媒体偏好区分缺省与全关，旧值和异常值都不能超过四个标签", () => {
  expect(readMediaTabs(undefined)).toEqual(["deep","cards"]);
  expect(readMediaTabs([])).toEqual([]);
  expect(readMediaTabs(["cards","guide","deep","guide","chat"])).toEqual(["deep","cards"]);
  expect(readMediaTabs(["guide","guide","bad"])).toEqual(["guide"]);
  expect(visibleMediaTab("deep", [], false)).toBe("chat");
  expect(visibleMediaTab("cards", ["deep"], true)).toBe("transcript");
});

test("换位带着栏宽，分隔线跟随，专注与画面逐层退出", async () => {
  using app = await player();
  await app.waitFor(tab("deep"));
  const order = ["transcript","deep","chat","cards"].map(id => app.layout(tab(id))!.x);
  expect(order).toEqual([...order].sort((a,b) => a-b));
  expect(app.shows(tab("guide"))).toBe(false);
  const width = () => app.layout(panel)!.width;
  const before = width();
  expect(app.layout(panel)!.x).toBeGreaterThan(app.layout(stage)!.x);
  await app.press(tab("deep"));
  await app.press(swap);
  await app.wait(220);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  expect(width()).toBe(before);
  await app.drag("id:splitter-media", {x:48});
  expect(width()).toBeGreaterThan(before);
  const resized = width();
  await app.press(focus);
  await app.wait(220);
  expect(Math.abs(app.layout(panel)!.x+width()/2-740)).toBeLessThan(2);
  expect(app.shows("id:splitter-media")).toBe(false);
  expect(app.shows("id:media-focus-bar")).toBe(true);
  expect(app.layout("id:media-focus-bar")!.y).toBeGreaterThanOrEqual(app.layout(panel)!.height);
  await app.press("id:media-focus-video");
  expect(app.layout(stage)!.x).toBeGreaterThanOrEqual(app.layout(panel)!.x+width());
  expect(app.layout("id:video-frame")!.height).toBeGreaterThan(80);
  await app.keyboard.press("escape");
  expect(app.accessibility("id:media-focus-video")?.selected).toBe(false);
  await app.keyboard.press("escape");
  expect(width()).toBe(resized);
  expect(app.accessibility(tab("deep"))?.selected).toBe(true);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  await app.press(swap);
  await app.drag("id:splitter-media", {x:32});
  expect(width()).toBeLessThan(resized);
});

test("前台与设置共用标签偏好，隐藏当前页后不留空白", async () => {
  using app = await player();
  await app.waitFor(tab("deep"));
  await app.press(tab("deep"));
  await app.press(menu);
  expect(app.accessibility(option("guide"))?.disabled).toBe(true);
  await app.press(option("deep"));
  await app.press(option("guide"));
  await app.keyboard.press("escape");
  expect(app.shows(tab("deep"))).toBe(false);
  expect(app.accessibility(tab("transcript"))?.selected).toBe(true);
  await app.press(tab("guide"));
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-search-input");
  await app.type("id:settings-search-input","伴读标签");
  await app.submit("id:settings-search-input");
  await app.waitFor(option("guide"));
  await app.wait(150);
  expect(app.accessibility(option("guide"))?.checked).toBe("true");
  await app.press(option("guide"));
  await app.press(option("cards"));
  await app.keyboard.press("escape");
  if (app.shows("id:settings-search-input")) await app.keyboard.press("escape");
  await app.waitFor(tab("transcript"));
  expect(app.shows(tab("chat"))).toBe(true);
  for(const id of ["cards","guide","deep"]) expect(app.shows(tab(id))).toBe(false);
});

test("精读重排保持进度，切换布局保留问答草稿", async () => {
  using app = await player({"media.long":"1"});
  await app.waitFor(tab("deep"));
  await app.press(tab("deep"));
  const scroller = "id:media-scroll-deep", text = "id:media-text-deep";
  await app.waitFor(text);
  const location = () => (app.layout(scroller)!.y - app.layout(text)!.y + 100) / app.layout(text)!.height;
  await app.scroll(scroller, 2100);
  await app.wait(100);
  const start=location();
  expect(start).toBeGreaterThan(0.1);
  for(const button of [swap,focus,focus]) {
    await app.press(button);
    await app.wait(240);
    expect(Math.abs(location()-start)).toBeLessThan(0.025);
  }
  await app.press(tab("chat"));
  await app.type("text:就这期节目提问，或让 AI 画图解…","草稿保留");
  for(const button of [swap,focus,focus]) {
    await app.press(button);
    expect(app.shows("text:草稿保留")).toBe(true);
  }
  await app.press(tab("deep"));
  await app.wait(240);
  expect(Math.abs(location()-start)).toBeLessThan(0.025);
  await app.scroll(scroller,50000);
  await app.press(focus);
  await app.wait(240);
  const bottom=(selector:string) => app.layout(selector)!.y+app.layout(selector)!.height;
  expect(Math.abs(bottom(text)-bottom(scroller))).toBeLessThan(3);
});

test("上下字幕布局也能只保留问答，进入专注后可直接看字幕", async () => {
  using app = await player({"media.tabs":"[]","media.below":"1","media.left":"1"});
  await app.waitFor(tab("chat"));
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
  expect(app.shows(tab("transcript"))).toBe(false);
  expect(app.layout(panel)!.x).toBeLessThan(app.layout(stage)!.x);
  await app.press(focus);
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
  await app.press(tab("transcript"));
  await app.keyboard.press("escape");
  expect(app.accessibility(tab("chat"))?.selected).toBe(true);
});

for(const locale of ["zh-CN","en","ja","zh-TW"]) {
  test("窄窗标签与阅读工具完整可见 "+locale, async () => {
    using app=await player({},locale);
    await app.setViewport(980,680);
    await app.waitFor(menu);
    for (const button of [tab("transcript"),tab("deep"),tab("chat"),tab("cards"),menu,swap,focus,"id:media-collapse"]) {
      expect(app.layout(button)!.clipped).toBe(false);
    }
  });
}
