/**
 * [INPUT]: depends on nsh/test (open, test, expect) and Sip App.tsx / assistant store
 * [OUTPUT]: 验证复制与朗读中的原句和来源。验证不同书库、位置、语言和主动回忆。 verifies pure 今日细品 (no 更多推荐 tab), sidebar 学习助理 entry, 6 preset personas (including 卡皮巴拉), onboarding + rename, persona hot-swap modal, and layered memory/heartbeat modal
 * [POS]: Regression test suite for Sip Personal Learning Assistant Phase 1
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { passageRange } from "../src/utils/passageFocus";
import { classifyAssistantLink, isRawFeedUrl } from "../src/utils/assistantLinks";
import {
  assistantAnswerText, recallCue, nextStepDiscussion,
  formatNextStepLabel,
  formatNextStepPrimaryAction,
  formatNextStepQuestion,
  formatNextStepReason,
  formatNextStepSource,
  formatNextStepTitle,
} from "../src/utils/assistantNextStep";
import {
  getAssistantChatScroll,
  resetAssistantChatScrollForTest,
} from "../src/components/LearningAssistantView";
import type { AssistantNextStep } from "../src/types";

test("learning assistant onboarding, 6 presets, persona switching, and memory modal", async () => {
  using app = await open("../App.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 1320,
    height: 840,
  });

  await app.waitFor("id:sidebar-assistant-btn");
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");

  // Onboarding card shows all 6 named presets including 卡皮巴拉
  await app.waitFor("id:assistant-onboarding-card");
  expect(app.shows("text:柴主编")).toBe(true);
  expect(app.shows("text:橘博士")).toBe(true);
  expect(app.shows("text:狐台长")).toBe(true);
  expect(app.shows("text:夜航")).toBe(true);
  expect(app.shows("text:卡皮巴拉")).toBe(true);
  expect(app.shows("text:发条")).toBe(true);

  // Pick 卡皮巴拉 and confirm onboarding
  await app.press("id:onboard-preset-capybara-zen");
  await app.press("id:onboard-confirm-btn");
  await app.waitUntil(() => !app.shows("id:assistant-onboarding-card"));
  expect(app.shows("text:卡皮巴拉")).toBe(true);

  // Open persona modal and hot-swap to 狐台长
  await app.press("id:assistant-header-persona-btn");
  await app.waitFor("id:persona-card-fox-host");
  await app.press("id:persona-card-fox-host");
  await app.keyboard.press("escape");
  await app.wait(120);
  expect(app.shows("text:狐台长")).toBe(true);

  // Open Memory & Heartbeat modal and verify all 4 layered tabs
  await app.press("id:assistant-memory-btn");
  await app.waitFor("id:assistant-mem-tab-user");
  expect(app.shows("text:读者档案")).toBe(true);
  expect(app.shows("text:阅读偏好")).toBe(true);
  expect(app.shows("text:主动提醒")).toBe(true);
  expect(app.shows("text:学习记录")).toBe(true);
  await app.press("id:assistant-mem-tab-heartbeat");
  await app.waitFor("id:assistant-heartbeat-toggle");
  await app.keyboard.press("escape");
});

test("助理的复制和朗读保留两段原句和各自的出处", () => {
  const card = {
    id: "a", title: "一周后", sourceId: "one", sourceName: "甲刊", kind: "article", summary: "",
    startQuote: "第一段原句。", publishedTs: 1, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
  };
  const next = { ...card, title: "八周后", sourceName: "乙刊", startQuote: "第二段原句。" };
  expect(assistantAnswerText({ content: "比较时间。", picks: [card, next] }))
    .toBe("比较时间。\n\n一周后 · 甲刊\n第一段原句。\n\n八周后 · 乙刊\n第二段原句。");
  expect(assistantAnswerText({ content: "我引用第一段原句。", picks: [card] })).toBe("我引用第一段原句。\n\n一周后 · 甲刊");
});

test("assistant link classifier routes feeds, media, social, books, and articles to in-app preview", () => {
  expect(isRawFeedUrl("https://www.bestblogs.dev/feeds/rss?source=qingke")).toBe(true);
  expect(isRawFeedUrl("https://example.com/blog/feed.xml")).toBe(true);
  expect(isRawFeedUrl("https://stratechery.com/2026/widgets/")).toBe(false);

  expect(classifyAssistantLink("sip://open/article/art%2F1")).toEqual({
    type: "open",
    kind: "article",
    id: "art/1",
  });
  expect(
    classifyAssistantLink(
      `sip://preview/rss?url=${encodeURIComponent("https://example.com/feed.xml")}&title=${encodeURIComponent("青稞 AI")}`
    )
  ).toEqual({
    type: "preview",
    target: { kind: "rss", url: "https://example.com/feed.xml", title: "青稞 AI" },
  });
  expect(
    classifyAssistantLink("https://www.youtube.com/@a16z", "a16z")
  ).toEqual({
    type: "preview",
    target: { kind: "media", input: "https://www.youtube.com/@a16z", title: "a16z" },
  });
  expect(
    classifyAssistantLink("https://www.xiaoyuzhoufm.com/episode/123", "晚点聊")
  ).toEqual({
    type: "preview",
    target: { kind: "media", input: "https://www.xiaoyuzhoufm.com/episode/123", title: "晚点聊" },
  });
  expect(
    classifyAssistantLink("https://x.com/vista8", "乔木")
  ).toEqual({
    type: "preview",
    target: { kind: "social", input: "https://x.com/vista8", title: "乔木" },
  });
  expect(
    classifyAssistantLink("https://stratechery.com/2026/widgets/", "Widgets")
  ).toEqual({
    type: "web_article",
    url: "https://stratechery.com/2026/widgets/",
    title: "Widgets",
  });
  expect(
    classifyAssistantLink("https://www.bestblogs.dev/feeds/rss?id=1", "青稞 AI")
  ).toEqual({
    type: "preview",
    target: { kind: "rss", url: "https://www.bestblogs.dev/feeds/rss?id=1", title: "青稞 AI" },
  });
  expect(classifyAssistantLink("sip://preview/book?title=Designing")).toEqual({
    type: "discover_book",
    query: "Designing",
  });
});

test("assistantNextStep formatters produce concrete reason, source, and guiding question", () => {
  const tr = (key: string, params?: Record<string, string | number>) => {
    const p = params ? JSON.stringify(params) : "";
    return `${key}${p}`;
  };

  const vocabStep: AssistantNextStep = {
    key: "vocab:w1",
    mode: "review",
    signalKind: "due_vocab",
    targetKind: "vocab",
    targetId: "w1",
    revisitKind: "vocab",
    revisitId: "w1",
    sourceId: "vocab",
    sourceName: "Sample Podcast",
    title: "serendipity",
    reasonCode: "due_vocab",
    reasonCount: 5,
    reasonDaysAgo: 2,
    recallPrompt: "Reading widely invites serendipity.",
    recallAnswer: "意外发现珍宝的运气",
    progress: 0,
    timestamp: Date.now(),
  };
  expect(formatNextStepLabel(vocabStep, tr)).toBe("assistant.nextStepReviewLabel");
  expect(formatNextStepSource(vocabStep, tr)).toBe("Sample Podcast");
  expect(formatNextStepTitle(vocabStep, tr)).toBe("serendipity");
  expect(formatNextStepReason(vocabStep, tr)).toContain('"count":5');
  expect(formatNextStepQuestion(vocabStep, tr)).toContain("serendipity");
  expect(formatNextStepPrimaryAction(vocabStep, false, tr)).toBe("assistant.nextStepRevealMeaning");
  expect(formatNextStepPrimaryAction(vocabStep, true, tr)).toBe("assistant.nextStepRevisitSource");

  const hlStep: AssistantNextStep = {
    key: "highlight:h1",
    mode: "review",
    signalKind: "highlight_review",
    targetKind: "highlight",
    targetId: "h1",
    revisitKind: "article",
    revisitId: "art-1",
    sourceId: "art-1",
    sourceName: "Meadows",
    title: "Systems Thinking",
    reasonCode: "highlight_review",
    reasonCount: 1,
    reasonDaysAgo: 4,
    recallPrompt: "产品增长里的反馈回路",
    recallAnswer: "Feedback loops govern complex systems.",
    progress: 0,
    timestamp: Date.now(),
  };
  expect(formatNextStepPrimaryAction(hlStep, false, tr)).toBe("assistant.nextStepRevealQuote");
  expect(formatNextStepPrimaryAction(hlStep, true, tr)).toBe("assistant.nextStepRevisitSource");
  expect(formatNextStepReason(hlStep, tr)).toContain('"days":4');
  expect(formatNextStepQuestion(hlStep, tr)).toBe("assistant.nextStepQuestionHighlightWithNote");

  const bookStep: AssistantNextStep = {
    key: "book:b1",
    mode: "read",
    signalKind: "unfinished_book",
    targetKind: "book",
    targetId: "b1",
    revisitKind: "book",
    revisitId: "b1",
    sourceId: "book:b1",
    sourceName: "",
    title: "DDIA",
    reasonCode: "unfinished_book",
    reasonCount: 38,
    reasonDaysAgo: 1,
    reasonDetail: "Chapter 5: Replication",
    progress: 0.38,
    timestamp: Date.now(),
  };
  expect(formatNextStepSource(bookStep, tr)).toBe("assistant.nextStepSourceBook");
  expect(formatNextStepReason(bookStep, tr)).toContain("Chapter 5: Replication");
  expect(formatNextStepPrimaryAction(bookStep, false, tr)).toBe("assistant.nextStepContinueBook");
});

test("assistant scroll singleton restores exact conversation offset after unmount/remount", () => {
  resetAssistantChatScrollForTest();
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;

  const ctrl = getAssistantChatScroll();
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout({ bounds: { origin: { x: 0, y: 0 }, size: { width: 760, height: 600 } } });
  ctrl.onBottomLayout({ bounds: { origin: { x: 0, y: 1800 }, size: { width: 760, height: 1 } } });
  ctrl.syncScope("assistant:main");

  // User scrolls up to read earlier conversation turns
  ctrl.onWheel({ delta: { x: 0, y: -30 } } as any);
  ctrl.onScroll({
    offset: { x: 0, y: 340 },
    contentSize: { width: 760, height: 1800 },
    size: { width: 760, height: 600 },
  } as any);

  // Simulate navigating away (unmount) and returning (remount)
  ctrl.scrollRef(null);
  calls.length = 0;
  const remounted = getAssistantChatScroll();
  expect(remounted).toBe(ctrl);
  remounted.scrollRef(fakeScroll);
  expect(calls.at(-1)?.y).toBe(340);
  resetAssistantChatScrollForTest();
});

test("窄窗保留真实助理入口，空书库单独验证", async () => {
  using app = await open("../App.tsx", { platform: "macos", locale: "en", width: 480, height: 720 });
  if (!app.shows("id:sidebar-assistant-btn")) await app.keyboard.press("[");
  await app.waitFor("id:sidebar-assistant-btn");
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");
  await app.waitFor("id:assistant-header-persona-btn");
});

test("网页划线按上下文重定位，兼容 UTF-16 和 Markdown 断行", () => {
  const text = "  🙂 第一处：the same phrase。\n\n第二处：the\tsame   phrase，后面有注释。";
  const item = { id: "second", quoteOrig: "the same phrase", anchorJson: JSON.stringify({
    quote: { exact: "the same phrase", prefix: "第二处：", suffix: "，后面有注释。" },
  }) };
  const range = passageRange(text, item)!;
  expect(range.start).toBe(text.lastIndexOf("the"));
  expect(text.slice(range.start, range.end)).toBe("the\tsame   phrase");
  expect(passageRange("一段完全不同的文字", item)).toBeNull();
});

test("回忆题只从引文取材，笔记不泄题，追问带上原句和批注", () => {
  const tr = (key: string, p?: Record<string, string | number>) => key + JSON.stringify(p ?? {});
  const quote = "After one week recall had improved by 30% in the trial.";
  const step: AssistantNextStep = {
    key: "highlight:one", mode: "review", signalKind: "highlight_review",
    targetKind: "highlight", targetId: "one", sourceId: "a", sourceName: "Lab", title: "Retrieval",
    reasonCode: "highlight_review", reasonCount: 1, reasonDaysAgo: 4,
    recallPrompt: quote, recallAnswer: quote, progress: 0, timestamp: 1,
  };
  expect(recallCue(step)?.text).toBe("After one week recall had improved by ____ in the trial.");
  const annotated = { ...step, recallPrompt: "给我的写作练习", recallNote: "给我的写作练习" };
  expect(recallCue(annotated)?.kind).toBe("note");
  const question = nextStepDiscussion(annotated, tr);
  expect(question).toContain(quote);
  expect(question).toContain("给我的写作练习");
  expect(question).toContain("Retrieval");
  expect(recallCue({ ...step, recallPrompt: null, recallAnswer: "过短" })).toBeNull();
  expect(recallCue({ ...step, recallPrompt: null, recallAnswer: "最后锻炼的效果取决于反复练习。" })?.kind).toBe("cloze");
});
