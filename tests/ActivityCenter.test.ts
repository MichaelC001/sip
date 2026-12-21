/**
 * [INPUT]: depends on expect, test from "nsh/test" and activity store helpers from ../src/store/activity
 * [OUTPUT]: 校验中英文字体与任务记录分离。验证 PDF 的后台状态、来源、失败和定位。verifies deliverable classification, title cleaning, raw CLI error message sanitization, single-item dismiss, and scoped background task clearing that preserves generated deliverables
 * [POS]: Automated regression suite for the dual-tab「生成产出 / 后台任务」Activity Center store
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  cleanDeliverableTitle,
  clearTaskActivities,
  dismissActivityEntry,
  exportPdfWithActivity,
  isExportingPdf,
  formatActivityMessage,
  isDeliverableActivity,
  mergedActivities,
  upsertClientActivity,
} from "../src/store/activity";

test("isDeliverableActivity separates AI videos/images from background tasks", () => {
  expect(isDeliverableActivity({ kind: "video" })).toBe(true);
  expect(isDeliverableActivity({ kind: "ai" })).toBe(true);
  expect(isDeliverableActivity({ kind: "other", artifactPath: "/tmp/out.mp4" })).toBe(true);
  expect(isDeliverableActivity({ kind: "transcribe" })).toBe(false);
  expect(isDeliverableActivity({ kind: "translate" })).toBe(false);
  expect(isDeliverableActivity({ kind: "sync" })).toBe(false);
});

test("PDF 导出离开原文后仍可追踪，完成后定位准确，错误保留原文入口", async () => {
  const original = sipApi.exportPdf;
  const reveal = sipApi.revealPath;
  const path = "D:\\下载\\资料 #1 (2).pdf";
  let shown = "";
  let finish!: (result: { path: string }) => void;
  try {
    let family = "";
    sipApi.exportPdf = (_, __, fonts) => {
      family = [fonts.fontFamily, fonts.englishFontFamily].join("/");
      return new Promise(resolve => { finish = resolve; });
    };
    sipApi.revealPath = async (s) => { shown = s; return { ok: true, path: s }; };
    const current = (key: string) => mergedActivities().find(t => t.targetKey === key)!;
    const task = exportPdfWithActivity("文章", "<p>正文不会写入任务</p>", "article:test-pdf", {
      fontFamily: "Noto Sans SC", englishFontFamily: "Georgia",
    });
    expect(family).toBe("Noto Sans SC/Georgia");
    expect(JSON.stringify(current("article:test-pdf")).includes("Georgia")).toBe(false);
    expect(current("article:test-pdf").status).toBe("running");
    expect(isExportingPdf("article:test-pdf")).toBe(true);
    expect(isExportingPdf("article:test-pdf", "文章")).toBe(true);
    expect(isExportingPdf("article:test-pdf", "其他内容")).toBe(false);
    expect(isExportingPdf("article:next")).toBe(false);
    expect(Boolean(current("article:test-pdf").onReveal)).toBe(false);
    finish({ path });
    await task;
    const done = current("article:test-pdf");
    expect(done.status).toBe("done");
    expect(isExportingPdf("article:test-pdf")).toBe(false);
    expect(done.artifactPath).toBe(path);
    expect(Boolean(done.onOpen)).toBe(true);
    expect(isDeliverableActivity(done)).toBe(false);
    expect(JSON.stringify(done).includes("正文不会写入任务")).toBe(false);
    done.onReveal!();
    expect(shown).toBe(path);
    sipApi.exportPdf = async () => { throw new Error("下载目录不可用"); };
    await exportPdfWithActivity("字幕", "", "media:pdf-test", { fontFamily: "LXGW WenKai" }).catch(() => {});
    const failed = current("media:pdf-test");
    expect(failed.status).toBe("error");
    expect(isExportingPdf("media:pdf-test")).toBe(false);
    expect(failed.message).toContain("下载目录不可用");
    expect(Boolean(failed.onOpen)).toBe(true);
    expect(Boolean(failed.onReveal)).toBe(false);
    dismissActivityEntry(done);
    dismissActivityEntry(failed);
  } finally {
    sipApi.exportPdf = original;
    sipApi.revealPath = reveal;
  }
});

test("cleanDeliverableTitle strips redundant kind prefixes", () => {
  expect(cleanDeliverableTitle("讲解视频 · 量子计算入门", "video")).toBe("量子计算入门");
  expect(cleanDeliverableTitle("AI 生图 · 提示词图解", "ai")).toBe("提示词图解");
  expect(cleanDeliverableTitle("普通标题", "video")).toBe("普通标题");
});

test("formatActivityMessage cleans raw crispasr CLI warnings and local paths", () => {
  expect(
    formatActivityMessage({
      kind: "transcribe",
      status: "error",
      message:
        "Qwen3-ASR 识别失败: crispasr: warning: no speech detected in '/Users/joe/Library/Application Support/ai.qiaomu.sip/media-core/work/86194f7db0fcb5dba9da-367'",
    }),
  ).toBe("未检测到人声（可能是纯音乐或静音）");

  expect(
    formatActivityMessage({
      kind: "transcribe",
      status: "error",
      message: "crispasr: error: failed to decode in '/Users/joe/test.wav'",
    }),
  ).toBe("failed to decode");

  expect(
    formatActivityMessage({
      kind: "translate",
      status: "done",
      message: "AI 精翻完成 (124/124 句)",
    }),
  ).toBe("AI 精翻完成 (124/124 句)");
});

test("dismissActivityEntry removes only target error and clearTaskActivities preserves deliverables", () => {
  const now = Date.now();
  upsertClientActivity({
    id: "test-video-1",
    kind: "video",
    title: "讲解视频 · 成品视频",
    message: "已完成",
    status: "done",
    artifactPath: "/tmp/video.mp4",
    updatedAt: now,
  });
  upsertClientActivity({
    id: "test-img-1",
    kind: "ai",
    title: "AI 生图 · 成品图片",
    message: "已完成",
    status: "done",
    artifactPath: "/tmp/img.png",
    updatedAt: now - 10,
  });
  upsertClientActivity({
    id: "test-err-1",
    kind: "transcribe",
    title: "音视频转写 · source",
    message: "没有识别出文字",
    status: "error",
    updatedAt: now - 20,
  });
  upsertClientActivity({
    id: "test-sync-1",
    kind: "sync",
    title: "WebDAV 同步",
    message: "认证失败",
    status: "error",
    updatedAt: now - 30,
  });

  const errEntry = mergedActivities().find((it) => it.id === "test-err-1");
  expect(errEntry).toBeDefined();
  dismissActivityEntry(errEntry!);

  expect(mergedActivities().some((it) => it.id === "test-err-1")).toBe(false);
  expect(mergedActivities().some((it) => it.id === "test-sync-1")).toBe(true);

  clearTaskActivities();

  const remaining = mergedActivities();
  expect(remaining.some((it) => it.id === "test-sync-1")).toBe(false);
  expect(remaining.some((it) => it.id === "test-video-1")).toBe(true);
  expect(remaining.some((it) => it.id === "test-img-1")).toBe(true);

  // Clean up test client entries
  for (const id of ["test-video-1", "test-img-1"]) {
    const item = mergedActivities().find((it) => it.id === id);
    if (item) dismissActivityEntry(item);
  }
});
