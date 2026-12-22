/**
 * [INPUT]: 原生建议提供原文、笔记、来源及行为依据。词典提供四语文案。
 * [OUTPUT]: 根据原句提出导读问题。为回忆题生成挖空和安全译文提示。核对挖空答案或完整原句。复制和朗读保留出处。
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

const recallQuantity = /[\d０-９]+(?:[.,．，][\d０-９]+)?\s*(?:[%％]|倍|个月|分钟|小时|年|天|周|秒|亿|万)/g;

function clozeDetail(answer: string): string | undefined {
  return answer.match(/[“「『"]([^”」』"\n]{2,32})[”」』"]/)?.[1]
    || answer.match(recallQuantity)?.[0]
    || answer.match(/(?:因为|在于|意味着|取决于|关键是|也就是说|because |depends on |means |requires )([^，。？！,.!?]{3,58})[。.!！]?$/i)?.[1];
}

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
  const mark = clozeDetail(answer);
  if (!mark || answer.length - mark.length < 10 || answer.indexOf(mark) !== answer.lastIndexOf(mark)) return null;
  if (formatNextStepTitle(step, () => "").toLowerCase().includes(mark.toLowerCase())) return null;
  return { kind: "cloze", text: answer.replace(mark, "____"), missing: mark };
}

export function recallTranslationHint(step: AssistantNextStep): string | null {
  if (step.mode !== "review" || step.signalKind !== "highlight_review") return null;
  const answer = step.recallAnswer?.trim();
  const translation = step.recallAnswerZh?.trim();
  if (!answer || !translation) return null;

  // 只用保存的整段译文。遇到原句、挖空词或原文数字时，省略整条提示。
  const fingerprint = (raw: string) => raw.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const hint = fingerprint(translation);
  if (!hint || hint.includes(fingerprint(answer))) return null;
  const detail = clozeDetail(answer);
  if (detail && hint.includes(fingerprint(detail))) return null;
  const latinWords = (raw: string) => raw.normalize("NFKC").toLowerCase().match(/[a-z]{2,}/g) ?? [];
  const sourceWords = new Set(latinWords(answer));
  if (latinWords(translation).some((word) => sourceWords.has(word))) return null;
  const numbers = answer.normalize("NFKC").match(/\d+(?:[.,]\d+)?/g) ?? [];
  return numbers.some((number) => hint.includes(fingerprint(number))) ? null : translation;
}

export function matchesRecall(step: AssistantNextStep, response: string): boolean {
  const clean = (raw: string) => raw.normalize("NFKC").toLowerCase().trim()
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ").replace(/\s+%/g, "%");
  const actual = clean(response);
  return Boolean(actual && [recallCue(step)?.missing, step.recallAnswer].some((expected) => expected && clean(expected) === actual));
}

export function nextStepDiscussion(step: AssistantNextStep, tr: NextStepTranslate, response = ""): string {
  const title = formatNextStepTitle(step, tr);
  const source = formatNextStepSource(step, tr);
  const body = (step.recallAnswer || step.startQuote || step.sourceExcerpt || "").trim();
  const note = (step.recallNote || step.recallPrompt || "").trim();
  const kind = step.signalKind;
  const attempt = response.trim().slice(0, 500);
  const cue = recallCue(step);
  const question = attempt ? tr("assistant.nextStepAskCoach")
    : kind === "due_vocab" ? tr("assistant.nextStepAskVocab", { word: title })
    : kind === "highlight_review" ? tr("assistant.nextStepAskQuote")
    : step.startQuote ? tr("assistant.nextStepDiscussPassage", { question: formatNextStepQuestion(step, tr) })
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

// 只问原句能引出的具体问题。没有明显线索时沿用收藏和阅读经历。
function passageQuestion(step: AssistantNextStep, tr: NextStepTranslate): string | null {
  const quote = step.startQuote?.trim();
  if (!quote || step.targetKind !== "article") return null;
  if (/\d\s*[%％]|\b\d+(?:\.\d+)?\s+percent\b|百分之[一二三四五六七八九十百零\d]/i.test(quote)) {
    return tr("assistant.nextStepReadPercent");
  }
  if (/因为|因為|导致|導致|之所以|原因是|原因在于|原因在於|原因で|によって生じ|\b(because|causes?|caused by|leads? to|results? in|due to)\b/i.test(quote)) {
    return tr("assistant.nextStepReadCause");
  }
  if (/相比|相较|相較|对比|對比|と比べ|に比べ|\b(compared (to|with)|more than|less than|in contrast to|versus)\b/i.test(quote)) {
    return tr("assistant.nextStepReadContrast");
  }
  return step.reasonCode === "related_saved" ? tr("assistant.nextStepReadSaved") : null;
}

export function formatNextStepQuestion(
  step: AssistantNextStep,
  tr: NextStepTranslate,
  revealed = false
): string {
  const question = passageQuestion(step, tr);
  if (question) return question;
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
        default: return tr(recallTranslationHint(step) ? "assistant.nextStepTryRecall" : "assistant.nextStepQuestionHighlight");
      }
    case "unfinished_media":
      return tr("assistant.nextStepQuestionUnfinishedMedia");
    case "unfinished_book":
      return detail
        ? tr("assistant.nextStepQuestionUnfinishedBookChapter", { chapter: detail })
        : tr("assistant.nextStepQuestionUnfinishedBook");
    case "recent_clipping":
      return tr(step.startQuote || step.sourceExcerpt ? "assistant.nextStepQuestionExcerpt" : "assistant.nextStepQuestionClipping");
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
      return tr(step.startQuote ? "assistant.pickStart" : "assistant.nextStepOpenRead");
  }
}
