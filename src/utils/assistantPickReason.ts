/**
 * [INPUT]: 推荐引擎提供原因编号、原始主题和书名。i18n 提供当前界面语言。
 * [OUTPUT]: 把系统理由转换成界面文案。旧消息和未知原因保留原有文字。
 * [POS]: 选读卡、聊天搜索、复制与朗读共用。保留原标题与原句，不改写聊天记录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssistantPickCard } from "../types";
import { t } from "./i18n";

export function localizedPick(card: AssistantPickCard): AssistantPickCard {
  const subject = card.reasonSubject?.trim();
  const percent = Math.round(card.progress * 100);
  const show = (reasonTag: string, reasonDetail = "") => ({ ...card, reasonTag, reasonDetail });
  switch (card.reasonCode) {
    case "liked":
      return show(t("assistant.pickLiked"), subject
        ? t("assistant.nextStepReasonLikedTopic", { topic: subject }) : t("assistant.pickLikedWhy"));
    case "related_saved":
      return show(t("assistant.pickSaved"), subject ? t("assistant.nextStepReasonSavedTitle", { title: subject }) : "");
    case "interest":
      return show(t("assistant.pickInterest"), subject
        ? t("assistant.nextStepReasonMatchTopic", { topic: subject }) : t("assistant.pickInterestWhy"));
    case "resume_book":
      return show(t("assistant.pickResumeBook"), t("assistant.nextStepReasonUnfinishedBook", { percent }));
    case "shelf":
      return show(t("assistant.pickShelf"));
    case "related_book":
      return show(t("assistant.pickBook"), subject ? t("assistant.pickBookWhy", { title: subject }) : "");
    case "highlighted":
      return show(t("assistant.pickHighlights"), t("assistant.pickHighlightsWhy"));
    case "recent_topic":
      return show(t("assistant.pickRecentTopic"), t("assistant.nextStepReasonMatch"));
    case "transcript":
      return show(t("assistant.pickTranscript"));
    case "guide":
      return show(t("assistant.pickGuide"));
    case "resume_media":
      return show(t("assistant.pickResumeMedia"), t("assistant.nextStepReasonUnfinishedMedia", { percent }));
    case "unplayed":
      return show(t("assistant.pickUnplayed"));
    case "fresh":
      return show(t("assistant.pickFresh"));
    case "unread":
      return show(t("assistant.pickUnread"));
  }
  if (card.isExternal) {
    switch (card.actionKind) {
      case "preview_rss": return show(t("assistant.pickOther"), t("assistant.pickSampleRss"));
      case "preview_media": return show(t("assistant.pickOther"), t("assistant.pickSampleMedia"));
      case "discover_book": return show(t("assistant.pickOther"), t("assistant.pickSampleBook"));
    }
  }
  return card;
}
