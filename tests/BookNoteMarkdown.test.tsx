/**
 * [INPUT]: BookNoteMarkdown.tsx harness and Selection.tsx harness
 * [OUTPUT]: End-to-end headless UI tests confirming multi-line Markdown editing/saving in BookReaderInspector and SelectionBar
 * [POS]: Regression tests for multi-line highlight notes with newlines and Unicode bullets
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("BookReaderInspector 编辑批注支持多行 Markdown 与保留换行", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(520, 700);
  await app.waitFor("id:book-note-edit-hl-book-1");
  await app.press("id:book-note-edit-hl-book-1");
  await app.waitFor("id:book-note-editor-hl-book-1");

  const md = "1. 第一点\n\n• 创业启示：先让业务流动\n• 个人成长：持续交付";
  await app.clear("id:book-note-editor-hl-book-1");
  await app.type("id:book-note-editor-hl-book-1", md);
  await app.press("id:book-note-save-hl-book-1");

  await app.waitFor(`text:SAVED:${JSON.stringify(md)}`);
  await app.waitFor("text:创业启示：先让业务流动");
  await app.waitFor("text:个人成长：持续交付");
  expect(app.shows("id:book-note-editor-hl-book-1")).toBe(false);
});

test("SelectionBar 写想法支持多行输入并完整保留换行", async () => {
  using app = await open("./Selection.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:book");
  await app.press("id:sample-more");
  await app.press("id:sample-note");
  await app.waitFor("id:sample-draft");

  await app.type("id:sample-draft", "第一行思考\n\n- 第二行要点");
  await app.press("id:sample-save");
  await app.waitFor("text:amber|第一行思考\n\n- 第二行要点||1");
});
