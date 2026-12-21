/**
 * [INPUT]: ReaderScale 和 Player 提供侧栏、阅读器与播放器。测试存储区分文章侧栏缺省和空数组。模拟手动检查或正在升级时的阅读视图。
 * [OUTPUT]: 验证文章侧栏的独立开关、对话回退与临时笔记。核对换栏后的页脚数字与切文归零。通过文章菜单核对中英文字体。区分更新建议与进行中的任务。验证长文换栏、专注模式、伴读和字幕命令、分组检索、跨设备标记已读后连续翻页、输入焦点、订阅行复用与窄窗列宽。
 * [POS]: 用可重复的渲染工作量检查退化。耗时留给单独的性能对照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test, type App } from "nsh/test";

function openReader(storage: Record<string, string> = {}) {
  return open("./ReaderScale.tsx", {
    clock: {}, locale: "zh-CN", platform: "macos", width: 1380, height: 860,
    storage: { "audit.size": "1000", ...storage },
  });
}

const first = "id:sidebar-member-rss:feed-0";
const last = "id:sidebar-member-rss:feed-999";
const sidebar = "id:sidebar-scroll";
const editLast = "id:sidebar-edit-sub-feed-999";

test("千条订阅只挂载视口附近的行，滚到末尾能选中正确的来源", async () => {
  using app = await openReader();
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.waitFor(first);
  expect(app.texts().filter(t => t.startsWith("阅读来源 ")).length).toBeLessThan(150);
  expect(app.shows(last)).toBe(false);
  await app.keyboard.press("j");
  await app.waitFor("text:河畔观察手记 · 2 篇");
  await app.scroll(sidebar, 50000);
  await app.waitFor(last);
  expect(app.accessibility(last)?.label).toBe("阅读来源 999");
  await app.press(last);
  expect(app.accessibility(last)?.selected).toBe(true);
  await app.scroll(sidebar, -50000);
  await app.waitFor(first);
  expect(app.accessibility(first)?.selected).toBe(false);
  await app.press(first);
  await app.waitFor("text:河畔观察手记 · 1 篇");
  expect(app.accessibility(first)?.selected).toBe(true);
});

test("千条订阅编辑时隐藏末项，重开编辑仍可恢复该项", async () => {
  using app = await openReader();
  await app.waitFor("text:河畔观察手记 · 1 篇");
  for (const checked of [true, false]) {
    await app.press("id:sidebar-edit-btn");
    await app.waitFor("id:sidebar-edit-done-btn");
    expect(app.texts().filter(t => t.startsWith("阅读来源 ")).length).toBeLessThan(150);
    if (!app.shows(editLast)) await app.scroll(sidebar, 50000);
    await app.waitFor(editLast);
    expect(app.accessibility(editLast)?.checked).toBe(String(checked));
    await app.press(editLast);
    expect(app.accessibility(editLast)?.checked).toBe(String(!checked));
    await app.press("id:sidebar-edit-done-btn");
    if (!app.shows("id:sidebar-member-rss:feed-998")) await app.scroll(sidebar, 50000);
    await app.waitFor("id:sidebar-member-rss:feed-998");
    expect(app.shows(last)).toBe(!checked);
  }
});

for (const group of ["folder", "kind"]) {
  test("大分组展开和再次折叠后不遗留订阅行 " + group, async () => {
    using app = await openReader({ "audit.group": group });
    const toggle = group === "folder" ? "id:sidebar-folder-toggle-0" : "id:sidebar-kind-group-article";
    await app.waitFor(toggle);
    if (group === "folder") await app.press(toggle);
    await app.waitFor(first);
    expect(app.shows(last)).toBe(false);
    await app.scroll(sidebar, 50000);
    await app.waitFor(last);
    await app.scroll(sidebar, -50000);
    await app.waitFor(first);
    await app.press(toggle);
    expect(app.shows(first)).toBe(false);
    expect(app.shows(last)).toBe(false);
  });
}

for (const group of ["mixed", "audio"]) {
  test("混合或纯视听分组能从首屏连续加载到末集 " + group, async () => {
    using app = await openReader({ "audit.group": group, "audit.size": "12" });
    await app.waitFor("text:我的频道");
    await app.press("text:我的频道");
    if (group === "mixed") {
      await app.waitFor("id:stream-modality-media");
      await app.press("id:stream-modality-media");
    }
    await app.waitFor("text:组内节目 1");
    await app.waitFor("text:80 集");
    expect(app.shows("text:组外节目 1")).toBe(false);
    await app.scroll("id:media-stream-list", 15000);
    await app.waitFor("text:125 集");
    await app.scroll("id:media-stream-list", 15000);
    await app.waitFor("text:组内节目 125");
    expect(app.shows("id:media-load-more-btn")).toBe(false);
    await app.press("text:组内节目 125");
    await app.waitUntil(() => app.count("text:组内节目 125") >= 2);
  });
}

test("极宽偏好下打开笔记，收起导航与伴读均可还原宽窗布局", async () => {
  using app = await openReader({ "audit.wide": "1", "audit.size": "16" });
  await app.setViewport(1680, 900);
  await app.waitFor("text:河畔观察手记 · 1 篇");
  const width = (id: string) => app.layout("id:" + id)?.width ?? 0;
  await app.keyboard.press("h");
  await app.waitFor("id:article-inspector");
  await app.wait(60);
  expect(width("sidebar-expanded")).toBe(320);
  expect(width("stream-column")).toBe(460);
  expect(width("article-inspector")).toBe(480);
  await app.setViewport(980, 640);
  await app.wait(80);
  expect(width("article-column")).toBeGreaterThanOrEqual(396);
  expect(width("stream-column")).toBeGreaterThanOrEqual(250);
  expect(width("article-inspector")).toBeGreaterThanOrEqual(310);
  for (const id of ["article-navigation", "article-typography", "article-more", "article-inspector-close"]) {
    expect(app.layout("id:" + id)?.clipped).toBe(false);
  }
  expect(app.shows("id:sidebar-expanded")).toBe(false);
  await app.press("id:article-navigation");
  await app.waitFor("id:navigation-drawer");
  await app.keyboard.press("escape");
  expect(app.shows("id:navigation-drawer")).toBe(false);
  expect(app.shows("id:article-inspector")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:article-inspector")).toBe(false);
  expect(width("article-column")).toBeGreaterThanOrEqual(396);
  await app.setViewport(1680, 900);
  await app.keyboard.press("h");
  await app.wait(60);
  expect(width("sidebar-expanded")).toBe(320);
  expect(width("stream-column")).toBe(460);
  expect(width("article-inspector")).toBe(480);
});

const articleOptions = ["cards", "notes"] as const;
type ArticleOption = typeof articleOptions[number];
const articleTab = (id: ArticleOption | "chat") => "id:article-tab-" + id;
const articleOption = (id: ArticleOption) => "id:article-option-" + id;
const articleTabsKey = "audit.articleTabs";

async function checkArticleTabs(app: App, enabled: ArticleOption[]) {
  await app.waitFor(articleTab("chat"));
  expect(app.accessibility(articleTab("chat"))?.selected).toBe(true);
  await app.waitFor("id:ai-composer-send");
  for (const id of articleOptions) expect(app.shows(articleTab(id))).toBe(enabled.includes(id));
}

function checkArticleOptions(app: App, enabled: ArticleOption[]) {
  for (const id of articleOptions) {
    expect(app.accessibility(articleOption(id))?.checked).toBe(String(enabled.includes(id)));
  }
}

async function findArticleOptions(app: App, enabled: ArticleOption[]) {
  const input = "id:settings-search-input";
  const title = "文章侧栏标签";
  await app.keyboard.press("mod+,");
  await app.waitFor(input);
  await app.type(input, title);
  await app.waitFor("id:settings-search-hit-0");
  expect(app.accessibility("id:settings-search-hit-0")?.label).toBe(title);
  await app.submit(input);
  await app.waitFor("id:settings-target-article-tabs");
  await app.wait(150);
  checkArticleOptions(app, enabled);
}

async function toggleArticleOption(app: App, id: ArticleOption, enabled: ArticleOption[]) {
  await app.press(articleOption(id));
  await app.waitUntil(() => app.storage()[articleTabsKey] === JSON.stringify(enabled));
  checkArticleOptions(app, enabled);
}

test("文章侧栏默认显示卡片和笔记，同时关闭仍可提问，音视频保留自己的卡片和导读", async () => {
  using app = await openReader({
    "audit.size": "12", "audit.group": "audio", "audit.mediaTabs": JSON.stringify(["cards", "guide"]),
  });
  await app.waitFor("id:article-document");
  await app.press("id:article-inspector-open");
  await checkArticleTabs(app, ["cards", "notes"]);
  await app.press(articleTab("cards"));
  expect(app.accessibility(articleTab("cards"))?.selected).toBe(true);
  await findArticleOptions(app, ["cards", "notes"]);
  await toggleArticleOption(app, "cards", ["notes"]);
  await toggleArticleOption(app, "notes", []);
  await app.press("id:settings-back-btn");
  await checkArticleTabs(app, []);
  await app.type("text:就这篇文章提问，或让 AI 画图解…", "文章提到了哪些鸟？");
  expect(app.shows("text:文章提到了哪些鸟？")).toBe(true);
  await app.press("id:article-inspector-close");
  await app.waitFor("text:我的频道");
  await app.press("text:我的频道");
  await app.waitFor("id:media-tab-cards");
  expect(app.shows("id:media-tab-guide")).toBe(true);
  expect(app.shows("id:media-tab-deep")).toBe(false);
});

for (const current of articleOptions) {
  test("恢复单项文章侧栏，关闭当前项后切回对话，另一项可独立开启 · " + current, async () => {
    const other = current === "cards" ? "notes" : "cards";
    using app = await openReader({ "audit.size": "12", [articleTabsKey]: JSON.stringify([current]) });
    await app.waitFor("id:article-document");
    await app.press("id:article-inspector-open");
    await checkArticleTabs(app, [current]);
    await app.press(articleTab(current));
    expect(app.accessibility(articleTab(current))?.selected).toBe(true);
    await findArticleOptions(app, [current]);
    await toggleArticleOption(app, current, []);
    await toggleArticleOption(app, other, [other]);
    await app.press("id:settings-back-btn");
    await checkArticleTabs(app, [other]);
    await app.press(articleTab(other));
    expect(app.accessibility(articleTab(other))?.selected).toBe(true);
  });
}

test("恢复全关的文章侧栏后，H 可临时打开笔记，切回对话不改变偏好", async () => {
  using app = await openReader({ "audit.size": "12", [articleTabsKey]: "[]" });
  await app.waitFor("id:article-document");
  await app.press("id:article-inspector-open");
  await checkArticleTabs(app, []);
  await app.keyboard.press("h");
  await app.waitFor("id:doc-note-empty-trigger");
  expect(app.accessibility(articleTab("notes"))?.selected).toBe(true);
  expect(app.shows(articleTab("cards"))).toBe(false);
  await app.press(articleTab("chat"));
  await checkArticleTabs(app, []);
  await findArticleOptions(app, []);
  expect(app.storage()[articleTabsKey]).toBe("[]");
});

test("窄窗保留播放与字幕操作，右方括号切换字幕栏", async () => {
  using app = await open("./Player.tsx", { locale: "zh-CN", platform: "macos", clock: {} });
  await app.setViewport(980, 640);
  await app.waitFor("id:media-companion");
  await app.wait(60);
  expect(app.layout("id:media-stage")!.width).toBeGreaterThanOrEqual(380);
  expect(app.layout("id:media-companion")!.width).toBeGreaterThanOrEqual(290);
  expect(app.layout("id:media-companion")!.clipped).toBe(false);
  await app.press("id:media-navigation");
  await app.waitFor("id:navigation-drawer");
  await app.press("id:navigation-scrim");
  await app.keyboard.press("]");
  expect(app.shows("id:media-companion")).toBe(false);
  await app.keyboard.press("]");
  await app.waitFor("id:media-companion");
  expect(app.shows("id:media-play-toggle")).toBe(true);
});

test("分组查找末集、清空和只看有字幕都保留当前单集", async () => {
  using app = await openReader({ "audit.group": "audio", "audit.size": "12" });
  await app.waitFor("text:我的频道");
  await app.press("text:我的频道");
  await app.waitFor("text:80 集");
  await app.waitUntil(() => app.count("text:组内节目 1") >= 2);
  await app.press("id:stream-search-toggle");
  const input = "id:stream-search-input";
  await app.waitFor(input);
  await app.type(input, "125");
  await app.submit(input);
  const lastEpisode = "id:stream-episode-ep-244";
  await app.waitFor(lastEpisode);
  expect(app.accessibility(lastEpisode)?.selected).toBe(false);
  expect(app.shows("id:stream-episode-ep-120")).toBe(false);
  expect(app.shows("text:组内节目 1")).toBe(true);
  await app.press("id:stream-search-clear");
  await app.waitFor("id:stream-episode-ep-120");
  expect(app.accessibility("id:stream-episode-ep-120")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await app.press("id:stream-filter-btn");
  await app.press("id:stream-filter-transcribed");
  await app.waitFor(lastEpisode);
  expect(app.accessibility(lastEpisode)?.selected).toBe(false);
  expect(app.shows("text:组内节目 1")).toBe(true);
});

test("输入框内打字不切文，点选结果后 J 和 K 只遍历匹配的文章", async () => {
  using app = await openReader({ "audit.size": "12" });
  await app.waitFor("text:河畔观察手记 · 1 篇");
  const input = "id:stream-search-input";
  await app.keyboard.press("mod+f");
  await app.waitFor(input);
  await app.wait(30);
  await app.keyboard.press("j");
  expect(app.value(input)).toBe("j");
  expect(app.shows("text:河畔观察手记 · 1 篇")).toBe(true);
  await app.clear(input);
  await app.type(input, "城市");
  await app.submit(input);
  await app.waitUntil(() => !app.shows("id:stream-article-article-1"));
  await app.press("id:stream-article-article-0");
  await app.keyboard.press("j");
  await app.waitFor("text:河畔观察手记 · 6 篇");
  await app.keyboard.press("k");
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.keyboard.press("mod+f");
  await app.keyboard.press("j");
  expect(app.value(input)).toBe("j");
  expect(app.shows("text:河畔观察手记 · 1 篇")).toBe(true);
});

for (const mode of ["local", "sync"]) {
  test("未读列表逐篇阅读时，跨两次分页不漏读 · " + mode, async () => {
    using app = await openReader({ "audit.size": "12", "audit.paged": mode });
    await app.waitFor("text:河畔观察手记 · 1 篇");
    await app.press("id:stream-filter-btn");
    await app.press("id:stream-filter-unread");
    await app.waitFor("id:stream-article-article-1");
    await app.press("id:stream-article-article-1");
    for (let n = 2; n <= 30; n++) {
      await app.waitFor("text:河畔观察手记 · " + n + " 篇");
      if (n < 30) await app.keyboard.press("j");
    }
  });
}

test("百段长文在专注与分栏之间切换时保持阅读位置", async () => {
  using app = await openReader({ "audit.size": "20", "audit.long": "1" });
  await app.setViewport(980, 640);
  await app.waitFor("id:article-document");
  await app.keyboard.press("h");
  await app.wait(200);
  const layout = (id: string) => app.layout("id:article-" + id)!;
  const progress = () => app.texts().find(text => /^\d+%$/.test(text));
  await app.scroll("id:article-scroll", 5600);
  await app.wait(250);
  const location = () => (layout("scroll").y - layout("document").y + 100) / layout("document").height;
  const start = location();
  await app.keyboard.press("f");
  await app.wait(250);
  expect(layout("column").width).toBeGreaterThan(580);
  const focused = location();
  await app.keyboard.press("escape");
  await app.wait(250);
  const back = location();
  await app.keyboard.press("]");
  await app.wait(250);
  expect(app.shows("id:article-inspector")).toBe(false);
  const noNotes = location();
  await app.setViewport(1380, 860);
  await app.wait(250);
  const wider = location();
  await app.setViewport(980, 640);
  await app.wait(250);
  const smaller = location();
  await app.scroll("id:article-scroll", 12000);
  await app.wait(250);
  await app.keyboard.press("f");
  await app.wait(250);
  const bottom = (id: string) => layout(id).y + layout(id).height;
  expect(Math.abs(bottom("scroll") - bottom("document"))).toBeLessThan(48);
  expect(progress()).toBe("100%");
  await app.keyboard.press("j");
  await app.waitFor("text:河畔观察手记 · 2 篇");
  await app.wait(150);
  expect(progress()).toBe("0%");
  expect(location()).toBeLessThan(0.02);
  expect(start).toBeGreaterThan(0.12);
  for (const position of [focused, back, noNotes, wider, smaller]) {
    expect(Math.abs(position - start)).toBeLessThan(0.015);
  }
});

for (const state of ["offer", "running"]) {
  test(`阅读与专注模式都不展示本机工具更新浮卡 · ${state}`, async () => {
    using app = await openReader({ "audit.size": "20", "audit.update": state });
    await app.waitFor("id:article-document");
    expect(app.shows("id:cli-update-toast")).toBe(false);
    await app.keyboard.press("f");
    await app.wait(300);
    expect(app.accessibility("id:article-focus")?.selected).toBe(true);
    expect(app.shows("id:cli-update-toast")).toBe(false);
    await app.keyboard.press("escape");
    await app.wait(300);
    expect(app.shows("id:cli-update-toast")).toBe(false);
  });
}

test("专注阅读保留笔记、连续切文与分栏偏好，Esc 先退出专注", async () => {
  using app = await openReader({ "audit.size": "36" });
  await app.waitFor("text:河畔观察手记 · 1 篇");
  const width = (id: string) => app.layout("id:" + id)!.width;
  const focus = "id:article-focus";
  expect(app.accessibility(focus)?.selected).toBe(false);
  await app.press(focus);
  await app.wait(100);
  expect(app.accessibility(focus)?.selected).toBe(true);
  expect(width("article-column")).toBeGreaterThanOrEqual(1378);
  expect(app.layout("id:article-navigation")!.x).toBeGreaterThanOrEqual(70);
  await app.keyboard.press("h");
  await app.waitFor("id:article-inspector");
  await app.setViewport(980, 640);
  await app.wait(100);
  expect(width("article-column")).toBeGreaterThanOrEqual(498);
  expect(app.layout(focus)?.clipped).toBe(false);
  await app.keyboard.press("j");
  await app.waitFor("text:河畔观察手记 · 2 篇");
  await app.keyboard.press("escape");
  expect(app.accessibility(focus)?.selected).toBe(false);
  expect(app.shows("id:article-inspector")).toBe(true);
  expect(app.accessibility("id:stream-article-article-1")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await app.setViewport(1380, 860);
  await app.wait(100);
  expect(width("sidebar-expanded")).toBe(226);
  expect(width("stream-column")).toBe(320);
  await app.keyboard.press("f");
  await app.keyboard.press("mod+f");
  await app.waitFor("id:stream-search-input");
  expect(app.accessibility(focus)?.selected).toBe(false);
});

test("命令面板的专注和字幕切换与键盘使用相同的目标", async () => {
  using app = await openReader({ "audit.size": "12" });
  await app.waitFor("text:河畔观察手记 · 1 篇");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", ">专注阅读");
  await app.waitFor("id:act-reading-focus");
  await app.press("id:act-reading-focus");
  expect(app.accessibility("id:article-focus")?.selected).toBe(true);
  await app.keyboard.press("[");
  expect(app.accessibility("id:article-focus")?.selected).toBe(false);
  expect(app.shows("id:sidebar-expanded")).toBe(true);
  using player = await open("./Player.tsx", { locale: "zh-CN", platform: "macos", clock: {} });
  await player.waitFor("id:media-companion");
  await player.keyboard.press("mod+k");
  await player.waitFor("id:command-input");
  await player.type("id:command-input", ">切换字幕栏");
  await player.waitFor("id:act-inspector");
  await player.press("id:act-inspector");
  expect(player.shows("id:media-companion")).toBe(false);
  await player.keyboard.press("]");
  await player.waitFor("id:media-companion");
});

test("文章专注阅读自动隐藏并恢复伴读栏、支持 alt+f 切换，且文章与 AI 对话可左右互换", async () => {
  using app = await openReader({ "audit.size": "12" });
  await app.waitFor("text:河畔观察手记 · 1 篇");

  // 1. 打开右侧 AI 伴读栏并测试左右互换
  await app.press("id:article-inspector-open");
  await app.waitFor("id:article-inspector");
  const rightBefore = app.layout("id:article-inspector")!.x;
  const colBefore = app.layout("id:article-column")!.x;
  expect(rightBefore).toBeGreaterThan(colBefore);

  await app.press("id:article-inspector-swap");
  await app.wait(220);
  const leftAfter = app.layout("id:article-inspector")!.x;
  const colAfter = app.layout("id:article-column")!.x;
  expect(leftAfter).toBeLessThan(colAfter);

  await app.press("id:article-inspector-swap");
  await app.wait(220);
  expect(app.layout("id:article-inspector")!.x).toBeGreaterThan(app.layout("id:article-column")!.x);

  // 2. 已打开伴读栏时进入专注阅读会自动隐藏伴读栏，退出专注自动恢复
  await app.keyboard.press("alt+f");
  await app.wait(260);
  expect(app.accessibility("id:article-focus")?.selected).toBe(true);
  expect(app.shows("id:article-inspector")).toBe(false);

  await app.keyboard.press("alt+f");
  await app.wait(220);
  expect(app.accessibility("id:article-focus")?.selected).toBe(false);
  expect(app.shows("id:article-inspector")).toBe(true);
});

test("文章 PDF · 通过更多菜单导出当前中英文字体",async()=>{
  using app = await openReader({ "audit.pdf":"on", "audit.size":"2" });
  await app.waitFor("id:article-more");
  await app.press("id:article-more");
  await app.waitFor("text:导出为 A4 PDF");
  await app.press("text:导出为 A4 PDF");
  await app.waitUntil(()=>Boolean(app.storage()["audit.pdf.fonts"]));
  expect(app.storage()["audit.pdf.fonts"]).toBe("Noto Sans SC/Charter");
});
