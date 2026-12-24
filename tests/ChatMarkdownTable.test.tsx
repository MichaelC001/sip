/**
 * [INPUT]: depends on expect, open, test from "nsh/test" and ./ChatMarkdownTable.tsx fixture
 * [OUTPUT]: verifies narrow sidebars render stacked table cards while wide panes switch 2-col tables to wrapping grid and keep 5-col tables stacked
 * [POS]: Headless NSH UI test suite for ChatMarkdownTable inside AiArtifactMessage
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("AiArtifactMessage 表格在窄栏叠卡、宽栏等比折行且多列表保持叠卡", async () => {
  using app = await open("./ChatMarkdownTable.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 360,
    height: 800,
  });

  await app.waitFor("id:chat-md-table-compact");
  expect(app.shows("id:chat-md-table-grid")).toBe(false);
  expect(app.shows("text:30 秒广告仅耗 90 积分")).toBe(true);
  expect(app.shows("text:适合快速验证")).toBe(true);

  const longCell = "text:这段较长的表格说明应在栏内自动换行，切换到更宽的视图后仍然可以读完最后一行。";
  const box = app.layout(longCell)!;
  expect(box.width).toBeGreaterThan(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.height).toBeGreaterThan(app.layout("text:30 秒广告仅耗 90 积分")!.height);
  await app.setViewport(640, 800);
  await app.waitFor("id:chat-md-table-grid");
  const wide = app.layout(longCell)!;
  expect(wide.x + wide.width).toBeLessThanOrEqual(640);
  // 五列表格需要至少 725 点，640 点时仍按行叠放。
  expect(app.shows("id:chat-md-table-compact")).toBe(true);
});
