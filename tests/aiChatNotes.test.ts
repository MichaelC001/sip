/**
 * [INPUT]: depends on expect, test from "nsh/test", aiChatNotes helpers from ../src/utils/aiChatNotes, and slash menu helpers from ../src/utils/quickPrompts
 * [OUTPUT]: verifies AI companion note detection, thinking/prompt cleanup, timestamp extraction, single/merged/individual note formatting, Shift-range multi-select state, and /笔记 slash command gating
 * [POS]: Automated regression suite for WeChat-style multi-select & instant save-to-note across Article, Book, and Media AI companions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  AI_NOTE_TAG,
  cleanAiTurnContent,
  createChatNoteSelectionState,
  deriveNoteTitle,
  extractFirstTimestampSec,
  formatIndividualNotePayloads,
  formatMergedChatNote,
  formatSingleTurnPayload,
  isAiCompanionNoteHighlight,
  type AiSelectableTurn,
} from "../src/utils/aiChatNotes";
import { DEFAULT_QUICK_PROMPTS, filterSlashMenuItems } from "../src/utils/quickPrompts";

test("isAiCompanionNoteHighlight detects AI companion highlights cleanly", () => {
  expect(isAiCompanionNoteHighlight({ timeLabel: AI_NOTE_TAG })).toBe(true);
  expect(isAiCompanionNoteHighlight({ timeLabel: "第 12 页 · AI 伴读 · 3 条合并" })).toBe(true);
  expect(isAiCompanionNoteHighlight({ timeLabel: "03:21" })).toBe(false);
  expect(isAiCompanionNoteHighlight({})).toBe(false);
});

test("cleanAiTurnContent strips thinking blocks and compresses built-in quick prompts", () => {
  expect(
    cleanAiTurnContent({
      role: "assistant",
      content: "<think>先思考一下</think>\n\n核心结论是减少切换成本。",
    })
  ).toBe("核心结论是减少切换成本。");

  const feynman = DEFAULT_QUICK_PROMPTS.find((p) => p.id === "builtin-feynman")!;
  expect(
    cleanAiTurnContent({
      role: "user",
      content: feynman.body,
    })
  ).toBe(feynman.title);
});

test("extractFirstTimestampSec parses mm:ss and h:mm:ss timestamps", () => {
  expect(extractFirstTimestampSec("作者在 [04:15] 提到关键转折")).toEqual({
    seconds: 255,
    label: "04:15",
  });
  expect(extractFirstTimestampSec("回顾 [1:02:05] 的结论")).toEqual({
    seconds: 3725,
    label: "1:02:05",
  });
  expect(extractFirstTimestampSec("没有时间戳")).toBeNull();
});

test("formatSingleTurnPayload handles pair and answer_only modes", () => {
  const user: AiSelectableTurn = {
    index: 0,
    role: "user",
    content: "为什么专注力越来越稀缺？",
    sourceQuote: "注意力的带宽远小于信息供给。",
  };
  const assistant: AiSelectableTurn = {
    index: 1,
    role: "assistant",
    content: "<think>整理一下</think>\n因为环境不断打断深度工作 [02:30]。",
  };

  const pair = formatSingleTurnPayload(assistant, user, "深度工作", "pair");
  expect(pair.quoteOrig).toBe("注意力的带宽远小于信息供给。");
  expect(pair.noteMarkdown).toContain("### 为什么专注力越来越稀缺？");
  expect(pair.noteMarkdown).toContain("因为环境不断打断深度工作 [02:30]。");
  expect(pair.timestamp).toEqual({ seconds: 150, label: "02:30" });

  const only = formatSingleTurnPayload(assistant, user, "深度工作", "answer_only");
  expect(only.noteMarkdown).toBe("因为环境不断打断深度工作 [02:30]。");
  expect(only.noteMarkdown).not.toContain("### 为什么");
});

test("formatMergedChatNote handles mixed Q+A, answers-only, and standalone questions", () => {
  const turns: AiSelectableTurn[] = [
    { index: 0, role: "user", content: "第一问" },
    { index: 1, role: "assistant", content: "第一答 [01:10]" },
    { index: 3, role: "assistant", content: "独立第二答" },
    { index: 4, role: "user", content: "独立第三问", sourceQuote: "书内原句" },
  ];

  const merged = formatMergedChatNote(turns, "测试标题");
  expect(merged.title).toBe("第一问");
  expect(merged.countLabel).toBe("AI 伴读 · 4 条合并");
  expect(merged.timestamp).toEqual({ seconds: 70, label: "01:10" });
  expect(merged.noteMarkdown).toContain("### 第一问\n\n第一答 [01:10]");
  expect(merged.noteMarkdown).toContain("---\n\n独立第二答\n\n---");
  expect(merged.noteMarkdown).toContain("### 独立第三问\n\n> 书内原句");

  const answersOnly = formatMergedChatNote(
    [
      { index: 1, role: "assistant", content: "# 第一段要点\n细节 A" },
      { index: 3, role: "assistant", content: "第二段要点" },
    ],
    "测试标题"
  );
  expect(answersOnly.title).toBe("第一段要点");
  expect(answersOnly.noteMarkdown).not.toContain("### ");
  expect(answersOnly.noteMarkdown).toContain("\n\n---\n\n");
});

test("formatIndividualNotePayloads and deriveNoteTitle return clean fallbacks", () => {
  const payloads = formatIndividualNotePayloads(
    [
      { index: 0, role: "user", content: "什么是复利？" },
      { index: 1, role: "assistant", content: "复利是指收益再投资产生的指数增长。" },
    ],
    "纳瓦尔宝典"
  );
  expect(payloads.length).toBe(2);
  expect(payloads[0]!.quoteOrig).toBe("什么是复利？");
  expect(payloads[1]!.noteMarkdown).toContain("指数增长");
  expect(deriveNoteTitle([], "纳瓦尔宝典")).toBe("《纳瓦尔宝典》AI 伴读笔记");
});

test("createChatNoteSelectionState handles toggle, shift range, selectAll, selectAnswersOnly, counts, and exit", () => {
  const sel = createChatNoteSelectionState();
  const turns: AiSelectableTurn[] = [
    { index: 0, role: "user", content: "Q1" },
    { index: 1, role: "assistant", content: "A1" },
    { index: 2, role: "user", content: "Q2" },
    { index: 3, role: "assistant", content: "A2" },
  ];

  sel.enter([1]);
  expect(sel.active()).toBe(true);
  expect(sel.selectedIndices()).toEqual([1]);

  sel.toggle(3, true, [0, 1, 2, 3]);
  expect(sel.selectedIndices()).toEqual([1, 2, 3]);
  expect(sel.counts(turns)).toEqual({ total: 3, user: 1, assistant: 2 });

  sel.selectAnswersOnly(turns);
  expect(sel.selectedIndices()).toEqual([1, 3]);

  sel.toggle(0, true, [0, 1, 2, 3]);
  expect(sel.selectedIndices()).toEqual([0, 1, 2, 3]);

  sel.exit();
  expect(sel.active()).toBe(false);
  expect(sel.selectedIndices()).toEqual([]);
});

test("filterSlashMenuItems exposes /笔记 and /note only when conversation has turns", () => {
  const emptyItems = filterSlashMenuItems("笔记", {
    scope: "all",
    hasTurns: false,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(emptyItems.some((i) => i.kind === "action")).toBe(false);

  const zhItems = filterSlashMenuItems("笔记", {
    scope: "all",
    hasTurns: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(zhItems[0]?.kind).toBe("action");
  expect(zhItems[0]?.slash).toBe("笔记");

  const enItems = filterSlashMenuItems("note", {
    scope: "all",
    hasTurns: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(enItems[0]?.kind).toBe("action");
});
