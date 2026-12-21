/**
 * [INPUT]: nsh/test 挂载 FontManager 的合成阅读窗口。
 * [OUTPUT]: 核对移除范围、活动字体回退、失败重试、目录地址、按需预览和下载期间改选。
 * [POS]: 真实本机字体扫描由 App.test.tsx 验证。此处不依赖系统字体或网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("管理字体能移除离线常用项和当前字体，保留系统列表、导入项与字号", async () => {
  using app = await open("./FontManager.tsx", { locale: "zh-CN" });
  await app.press("id:open-font-manager");
  await app.waitFor("id:font-remove-Missing");
  expect(app.shows("id:font-remove-LXGW WenKai")).toBe(false);
  await app.press("id:font-remove-Missing");
  await app.press("id:font-remove-confirm");
  await app.waitUntil(() => !app.shows("id:font-remove-Missing"));
  await app.press("id:font-remove-Songti SC");
  await app.waitFor("text:当前文字会改用霞鹜文楷。");
  await app.press("id:font-remove-cancel");
  expect(app.shows("id:font-remove-Songti SC")).toBe(true);
  await app.press("id:font-remove-Songti SC");
  await app.press("id:font-remove-confirm");
  await app.waitUntil(() => !app.shows("id:font-remove-Songti SC"));
  await app.waitFor("id:font-remove-demo");
  await app.press("id:system-font-done");
  await app.waitFor("text:saved:LXGW WenKai:19:");
  expect(app.shows("text:deletes:0")).toBe(true);
  await app.press("id:open-system-font-picker");
  await app.press("id:font-row-Songti SC");
  await app.press("id:font-tab-added");
  await app.waitFor("id:font-remove-Songti SC");
});

test("移除导入副本清理相关读写位置，保留其他字体", async () => {
  const notes = { width: 386, type: { fontFamily: "样本字体", fontSize: 18 } };
  using app = await open("./FontManager.tsx", {
    locale: "zh-CN", storage: { "shelf.notes.v1": JSON.stringify(notes) },
  });
  await app.press("id:open-font-manager");
  await app.press("id:font-row-样本字体");
  await app.press("id:font-remove-demo");
  await app.press("id:font-remove-confirm");
  await app.waitUntil(() => !app.shows("id:font-remove-demo"));
  await app.press("id:system-font-done");
  await app.waitFor("text:other:::Georgia");
  await app.waitFor("text:book:LXGW WenKai:0");
  await app.waitFor("text:saved:LXGW WenKai:19:Songti SC,Missing");
  expect(app.shows("text:deletes:1")).toBe(true);
  expect(JSON.parse(app.storage()["shelf.notes.v1"])).toEqual({
    width: 386, type: { fontFamily: "LXGW WenKai", fontSize: 18 },
  });
});

test("常用字体写入失败会保留字体和当前选择", async () => {
  using app = await open("./FontManager.tsx", { locale: "zh-CN" });
  await app.press("id:toggle-failure");
  await app.press("id:open-font-manager");
  await app.press("id:font-remove-Songti SC");
  await app.press("id:font-remove-confirm");
  await app.waitFor("id:font-remove-cancel");
  await app.press("id:font-remove-cancel");
  await app.waitFor("id:font-remove-Songti SC");
  await app.press("id:system-font-done");
  await app.waitFor("text:saved:Songti SC:19:Songti SC,Missing");
  await app.waitFor("text:宋体-简");
});

test("OSFCC 从浏览器打开，开源字体仅按需下载，下载失败不改变排版", async () => {
  using app = await open("./FontManager.tsx", { locale: "zh-CN" });
  await app.press("id:open-font-manager");
  await app.press("id:font-catalog");
  expect(app.openedUrls()).toEqual(["https://drxie.github.io/OSFCC/"]);
  await app.press("id:font-tab-open");
  await app.waitFor("id:font-action-gensen");
  await app.type("id:font-sample", "测试用字");
  await app.press("id:font-action-genyo");
  await app.waitFor("text:无法加载「源样明体」，请检查网络后重试");
  await app.press("id:system-font-done");
  await app.waitFor("text:previews:1");
  await app.waitFor("text:saved:Songti SC:19:Songti SC,Missing");
});

test("较早发起的内置字体下载不得覆盖后选字体", async () => {
  using app = await open("./FontManager.tsx", { locale: "zh-CN" });
  await app.setViewport(1200, 900);
  await app.press("id:open-font-manager");
  await app.press("id:font-tab-local");
  await app.press("id:font-row-Noto Serif SC");
  await app.press("id:font-row-PingFang SC");
  await app.waitFor("text:cached:true");
  await app.press("id:system-font-done");
  await app.waitFor("text:saved:PingFang SC:19:Songti SC,Missing");
});

test("快捷字体栏也保留下载期间最后选中的字体", async () => {
  using app = await open("./FontManager.tsx", { locale: "zh-CN" });
  await app.setViewport(1200, 900);
  await app.press("id:font-chip-Noto Serif SC");
  await app.press("id:font-chip-PingFang SC");
  await app.waitFor("text:cached:true");
  await app.waitFor("text:saved:PingFang SC:19:Songti SC,Missing");
});
