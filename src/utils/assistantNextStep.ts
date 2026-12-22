/**
 * [INPUT]: 原生建议提供原文、笔记、来源及行为依据。词典提供四语文案。
 * [OUTPUT]: 复制与朗读保留原句来源。生成回忆线索、核对后的练习、推荐理由及带引文的追问。
 * [POS]: 助理卡片与测试共享纯函数。只从保存内容取材。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssistantMessage, AssistantNextStep } from "../types";

export type NextStepTranslate = (key: string, params?: Record<string, string | number>) => string;

// 复制和朗读不能只留下“先看这一段”。同一段已经出现在回复正文时不重复念。
export function assistantAnswerText(message: Pick<AssistantMessage, "content" | "picks">): string {
  const parts = [message.content];
  for (const card of message.picks ?? []) {
    const quote = card.startQuote?.trim();
    const title = card.titleZh?.trim() || card.title.trim();
    const source = [title, card.sourceName?.trim()].filter(Boolean).join(" · ");
    if (quote) {
      if (!message.content.includes(quote)) parts.push([source, quote].filter(Boolean).join("\n"));
      else if (title && !message.content.includes(title)) parts.push(source);
    } else if (title && !message.content.includes(title)) {
      parts.push([source, card.reasonDetail?.trim() || card.summary?.trim()].filter(Boolean).join("\n"));
    }
  }
  return parts.join("\n\n");
}

export function formatNextStepLabel(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  return step.mode === "review"
    ? tr("assistant.nextStepReviewLabel")
    : tr("assistant.nextStepReadLabel");
}

export function formatNextStepSource(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const raw = (step.sourceName || "").trim();
  if (raw) return raw;
  switch (step.signalKind) {
    case "due_vocab":
      return tr("assistant.nextStepSourceVocab");
    case "highlight_review":
      return tr("assistant.nextStepSourceHighlight");
    case "unfinished_media":
      return tr("assistant.nextStepSourceMedia");
    case "unfinished_book":
      return tr("assistant.nextStepSourceBook");
    case "recent_clipping":
      return tr("assistant.nextStepSourceClipping");
    default:
      return tr("assistant.nextStepSourceArticle");
  }
}

export function formatNextStepTitle(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const t = (step.titleZh || step.title || "").trim();
  if (t) return t;
  return step.signalKind === "highlight_review"
    ? tr("assistant.nextStepUntitledHighlight")
    : tr("assistant.nextStepSourceArticle");
}

export function formatNextStepReason(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const count = Math.max(0, Math.round(step.reasonCount || 0));
  const days = Math.max(0, Math.round(step.reasonDaysAgo || 0));
  const detail = (step.reasonDetail || "").trim();

  if (step.reasonCode === "new_vocab") return tr("assistant.nextStepReasonNewWord");
  if (step.reasonCode === "related_saved" && detail) return tr("assistant.nextStepReasonSavedTitle", { title: detail });
  if (step.reasonCode === "recent_learning_topic" && detail) return tr("assistant.nextStepReasonMatchTopic", { topic: detail });

  switch (step.signalKind) {
    case "due_vocab":
      return tr("assistant.nextStepReasonDueVocab", { count });
    case "unfinished_media":
      return tr("assistant.nextStepReasonUnfinishedMedia", { percent: count });
    case "unfinished_book":
      return detail
        ? tr("assistant.nextStepReasonUnfinishedBookChapter", { percent: count, chapter: detail })
        : tr("assistant.nextStepReasonUnfinishedBook", { percent: count });
    case "highlight_review":
      return days <= 0
        ? tr("assistant.nextStepReasonHighlightToday")
        : tr("assistant.nextStepReasonHighlightDays", { days });
    case "recent_clipping":
      return days <= 0
        ? tr("assistant.nextStepReasonClippingToday")
        : tr("assistant.nextStepReasonClippingDays", { days });
    case "saved_unread":
      return tr("assistant.nextStepReasonSavedUnread");
    case "recent_highlight_match":
      return detail
        ? tr("assistant.nextStepReasonMatchTopic", { topic: detail })
        : tr("assistant.nextStepReasonMatch");
    default:
      return tr("assistant.nextStepReasonSavedUnread");
  }
}

export type RecallCue = { kind: "note" | "sentence" | "cloze"; text: string; missing?: string };

// 只挖掉一个能从上下文推断的细节。没有足够的提示时，改问读者当时的想法。
export function recallCue(step: AssistantNextStep): RecallCue | null {
  if (step.mode !== "review") return null;
  const normal = (value?: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
  const answer = normal(step.recallAnswer);
  const hint = normal(step.recallPrompt || step.recallNote);
  if (step.signalKind === "due_vocab") {
    return hint && !hint.includes(answer) ? { kind: "sentence", text: hint } : null;
  }
  if (step.signalKind !== "highlight_review" || !answer) return null;
  if (hint && !hint.toLowerCase().includes(answer.toLowerCase()) &&
      !(step.recallAnswerZh && hint.includes(normal(step.recallAnswerZh)))) {
    return { kind: "note", text: hint };
  }
  if (answer.length < 14 || answer.length > 320) return null;
  const mark = answer.match(/[“「『"]([^”」』"\n]{2,32})[”」』"]/)?.[1]
    || answer.match(/\d+(?:[.,]\d+)?(?:%|％|倍|个月|分钟|小时|年|天|周|秒|亿|万)/)?.[0]
    || answer.match(/(?:因为|在于|意味着|取决于|关键是|也就是说|because |depends on |means |requires )([^，。？！,.!?]{3,58})[。.!！]?$/i)?.[1];
  if (!mark || answer.length - mark.length < 10 || answer.indexOf(mark) !== answer.lastIndexOf(mark)) return null;
  if (formatNextStepTitle(step, () => "").toLowerCase().includes(mark.toLowerCase())) return null;
  return { kind: "cloze", text: answer.replace(mark, "____"), missing: mark };
}

export function matchesRecall(step: AssistantNextStep, response: string): boolean {
  const clean = (raw: string) => raw.trim().toLowerCase().replace(/\s+/g, " ");
  const expected = recallCue(step)?.missing || step.recallAnswer;
  return Boolean(expected && clean(response) && clean(expected) === clean(response));
}

export function nextStepDiscussion(step: AssistantNextStep, tr: NextStepTranslate, response = ""): string {
  const title = formatNextStepTitle(step, tr);
  const source = formatNextStepSource(step, tr);
  const body = (step.recallAnswer || step.sourceExcerpt || "").trim();
  const note = (step.recallNote || step.recallPrompt || "").trim();
  const kind = step.signalKind;
  const attempt = response.trim().slice(0, 500);
  const cue = recallCue(step);
  const question = attempt ? tr("assistant.nextStepAskCoach")
    : kind === "due_vocab" ? tr("assistant.nextStepAskVocab", { word: title })
    : kind === "highlight_review" ? tr("assistant.nextStepAskQuote")
    : body ? tr("assistant.nextStepAskRead") : tr("assistant.nextStepAskPreview");
  return [
    title === source ? title : tr("assistant.nextStepDiscussionSource", { title, source }),
    body ? "“" + (body.length > 600 ? body.slice(0, 599) + "…" : body) + "”" : "",
    note && note !== body ? tr(kind === "due_vocab" ? "assistant.nextStepContext" : "assistant.nextStepMyNote", { text: note.slice(0, 240) }) : "",
    attempt && cue?.kind === "cloze" ? tr("assistant.nextStepPracticeQuestion", { text: cue.text }) : "",
    attempt ? tr("assistant.nextStepAnswerCompare", { text: attempt }) : "",
    question,
  ].filter(Boolean).join("\n");
}

export function formatNextStepQuestion(
  step: AssistantNextStep,
  tr: NextStepTranslate,
  revealed = false
): string {
  const title = formatNextStepTitle(step, tr);
  const detail = (step.reasonDetail || "").trim();

  switch (step.signalKind) {
    case "due_vocab":
      if (revealed) return tr("assistant.nextStepApplyVocab", { word: title });
      return tr(recallCue(step) ? "assistant.nextStepQuestionDueVocab" : "assistant.nextStepRecallWord", { word: title });
    case "highlight_review":
      if (revealed) return tr("assistant.nextStepApplyQuote");
      switch (recallCue(step)?.kind) {
        case "cloze": return tr("assistant.nextStepComplete");
        case "note": return tr("assistant.nextStepQuestionHighlightWithNote");
        default: return tr("assistant.nextStepQuestionHighlight");
      }
    case "unfinished_media":
      return tr("assistant.nextStepQuestionUnfinishedMedia");
    case "unfinished_book":
      return detail
        ? tr("assistant.nextStepQuestionUnfinishedBookChapter", { chapter: detail })
        : tr("assistant.nextStepQuestionUnfinishedBook");
    case "recent_clipping":
      return tr(step.sourceExcerpt ? "assistant.nextStepQuestionExcerpt" : "assistant.nextStepQuestionClipping");
    case "saved_unread":
      return tr("assistant.nextStepQuestionSavedUnread");
    case "recent_highlight_match":
      return detail
        ? tr("assistant.nextStepQuestionMatchTopic", { topic: detail })
        : tr("assistant.nextStepQuestionMatch");
    default:
      return tr("assistant.nextStepQuestionSavedUnread");
  }
}

export function formatNextStepPrimaryAction(
  step: AssistantNextStep,
  revealed: boolean,
  tr: NextStepTranslate
): string {
  if (step.mode === "review") {
    if (!revealed) {
      return step.signalKind === "due_vocab"
        ? tr("assistant.nextStepRevealMeaning")
        : tr("assistant.nextStepRevealQuote");
    }
    if (step.revisitKind === "web") return tr("assistant.nextStepOpenWeb");
    if (step.revisitKind === "highlight") return tr("assistant.nextStepOpenNote");
    return tr("assistant.nextStepRevisitSource");
  }
  switch (step.signalKind) {
    case "unfinished_media":
      return tr("assistant.nextStepContinueMedia");
    case "unfinished_book":
      return tr("assistant.nextStepContinueBook");
    default:
      return tr("assistant.nextStepOpenRead");
  }
}
