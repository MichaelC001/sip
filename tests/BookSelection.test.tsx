/**
 * [INPUT]: BookSelection 的真实阅读器与模拟书页画布消息。
 * [OUTPUT]: 验证本地默认、持久化、快捷键、引擎去重、过期结果和保存保护。
 * [POS]: 在隔离数据目录验证书内选文。不访问外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const preferenceKey = "reading.bookSelectionPopover";
const launch = (storage: Record<string, string> = {}) =>
  open("./BookSelection.tsx", { platform: "macos", locale: "zh-CN", storage, width: 1080, height: 720 });
type ReaderTest = Awaited<ReturnType<typeof launch>>;

async function canvasMessage(app: ReaderTest, type: string, message: object) {
  await app.nativeEvent("id:book-reader-canvas", "message", { data: JSON.stringify({ type, ...message }) });
}

async function select(app: ReaderTest, text: string, trigger = "dblclick", cfi = "epubcfi(/6/4)") {
  await canvasMessage(app, "selection", {
    text, trigger, cfi, sentence: "书中语境：" + text, page: 2, rect: { x: 500, y: 280, width: 80, height: 20 },
  });
}

test("书内浮卡默认离线，保存显式标签与引擎并在 PDF 和生词入口恢复", async () => {
  let storage: Record<string, string> = {};
  {
    using app = await launch();
    await select(app, "missing");
    await app.waitFor("text:missing/offline/");
    await app.waitFor("text:离线词典未查到释义。可切换到「翻译」或打开深度词卡。");
    expect(app.storage()[preferenceKey]).toBe(undefined);
    await app.press("id:book-popover-translate");
    await app.waitFor("text:译文 auto missing");
    await app.press("id:book-popover-engine-ai");
    await app.waitFor("text:译文 ai missing");
    await app.press("id:book-popover-engine-ai");
    await app.waitFor("text:missing/offline/|missing/auto/ja|missing/ai/ja");
    await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"translate","engine":"ai"}');
    await app.press("id:book-popover-close");
    await select(app, "forest");
    await app.waitFor("text:译文 ai forest");
    storage = app.storage();
  }

  using app = await launch(storage);
  await app.press("id:fixture-pdf");
  await select(app, "river", "dblclick", "pdf-page:2");
  await app.waitFor("text:译文 ai river");
  await app.press("id:book-popover-close");
  await app.press("id:fixture-epub");
  await canvasMessage(app, "vocabClick", {
    word: "bank", sentence: "By the river bank.", page: 2, cfi: "epubcfi(/6/4)",
    rect: { x: 500, y: 280, width: 80, height: 20 },
  });
  await app.waitFor("text:译文 ai bank");
  await app.waitFor("text:river/ai/ja|bank/ai/ja");
  await app.press("id:book-popover-engine-auto");
  await app.waitFor("text:译文 auto bank");
  await app.press("id:book-popover-lookup");
  await app.waitFor("text:词典释义 bank");
  await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"lookup","engine":"auto"}');
});

test("书内选区快捷键只指定本次动作，迟到或失败的结果不能替换当前译文或收藏", async () => {
  using app = await launch({ [preferenceKey]: '{"mode":"translate","engine":"ai"}' });
  await select(app, "slow");
  await app.waitFor("text:slow/ai/ja");
  await canvasMessage(app, "selectionShortcut", { key: "d" });
  await app.waitFor("text:词典释义 slow");
  expect(app.storage()[preferenceKey]).toBe('{"mode":"translate","engine":"ai"}');
  await app.press("id:book-popover-close");
  await select(app, "failure", "drag");
  await canvasMessage(app, "selectionShortcut", { key: "t" });
  await app.waitFor("text:暂无译文，请重试或切换引擎。");
  await app.press("id:book-popover-save-word");
  await app.nativeEvent("id:book-reader-canvas", "release", {});
  expect(app.shows("text:译文 ai slow")).toBe(false);
  expect(app.shows("text:保存结果：无")).toBe(true);
  expect(app.storage()[preferenceKey]).toBe('{"mode":"translate","engine":"ai"}');
});
