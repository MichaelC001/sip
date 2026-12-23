/**
 * [INPUT]: scrollFollowIntent 提供会话顶部留白。assistantPickReason 提供与卡片一致的检索文字。学习助理状态、阅读来源与对话滚动控制器。独立组件渲染首访、会话和学习建议。
 * [OUTPUT]: 核对出处后恢复题卡、作答和当前问题位置。快捷操作行右端预留回底位置。推荐文章与续读入口定位到卡片原句。原句、练习与普通对话共用发送入口。每次本地抽题开启独立作答。搜索命中后跳转至对应消息。快捷提示向上展开。练习短答重查划线目标或打开原词条。恢复聊天位置及草稿。重试保留新草稿。普通问题仅回填或复制。
 * [POS]: SipShell 的学习助理页面。集中处理导航、工具栏和会话输入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, computed, effect, Image, openUrl, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { sipApi } from "../api/client";
import {
  activeAssistantPersona,
  actOnAssistantNextStep,
  askLearningAssistant,
  type AssistantChatRow,
  retryAssistantStudy,
  assistantBusy,
  assistantConfig,
  assistantHeartbeatBusy,
  assistantMemoryModalOpen,
  assistantMessages,
  assistantNextStep,
  assistantNextStepBusy,
  assistantPersonaModalOpen,
  clearLearningAssistant,
  markAssistantSeen,
  refreshAssistantNextStep,
  stopLearningAssistant,
  triggerAssistantHeartbeat,
} from "../store/assistant";
import {
  escapeDismissTick,
  focusArticlePassage,
  highlights,
  openHighlightFromCommand,
  notify,
  openDiscoverBookFromCommand,
  activeChannel,
  activeArticle,
  activeEpisodeDetail,
  openEpisodeFromCommand,
  openPreviewArticle,
  openRecommendationDetail,
  pendingAssistantPreview,
  pushReaderReturn,
  selectChannel,
  sidebarVisible,
} from "../store/appStore";
import { openBookReader, parseBookDeepLink } from "../store/bookStore";
import type { AssistantNextStep, AssistantStudy, AssistantPickCard, DiscoverPreviewTarget } from "../types";
import { localizedPick } from "../utils/assistantPickReason";
import { classifyAssistantLink } from "../utils/assistantLinks";
import { AssistantConversation } from "./AssistantConversation";
import { createAssistantRelatedPassageSession } from "./AssistantRelatedPassage";
import { AssistantOnboarding } from "./AssistantOnboarding";
import { AssistantStudyCard, createAssistantStudySession } from "./AssistantStudyCard";
import { resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import { TOP_ANCHOR_PADDING_PX } from "../utils/scrollFollowIntent";
import {
  AiChatFindBar,
  AiScrollToBottomPill,
  AiUnifiedComposer,
  createChatAutoScroll,
  type AiComposerMode,
  type ChatAutoScrollController,
  type ImageAspectRatio,
} from "./AiChatPrimitives";
import { AssistantMemoryModal } from "./AssistantMemoryModal";
import { AssistantPersonaModal } from "./AssistantPersonaModal";
import {
  ChevronDown,
  Feather,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { PreviewDrawer } from "./PreviewDrawer";

const quickPrompts = () => [
  { id: "five", label: t("assistant.quickFive"), prompt: t("assistant.promptFive") },
  { id: "practice", label: t("assistant.quickPractice") },
  { id: "compare", label: t("assistant.quickCompare"), prompt: t("assistant.promptCompare") },
];

type StudyPosition = { messageId: string; offset: number };
let pendingStudyPosition: StudyPosition | null = null;
let retainedDraft = "";
const studySession = createAssistantStudySession();
const relatedSession = createAssistantRelatedPassageSession();

let singletonAssistantScroll: ChatAutoScrollController | null = null;

/** Shared module-level scroll controller so returning to the assistant restores exact conversation offset. */
export function getAssistantChatScroll(): ChatAutoScrollController {
  if (!singletonAssistantScroll) {
    singletonAssistantScroll = createChatAutoScroll({
      isStreaming: () => assistantBusy() || assistantHeartbeatBusy(),
    });
  }
  return singletonAssistantScroll;
}

export function resetAssistantChatScrollForTest(): void {
  singletonAssistantScroll?.dispose();
  singletonAssistantScroll = null;
  pendingStudyPosition = null;
  retainedDraft = "";
  studySession.close();
  relatedSession.reset();
}

export function LearningAssistantView() {
  const draft = signal(retainedDraft);
  const available = signal(680);
  const compact = () => available() < 630;
  const tiny = () => available() < 395;
  const { practice } = studySession;
  const practiceLoading = signal(false);
  const practiceNotice = signal("");
  const studyStep = () => practice()?.step ?? assistantNextStep();
  const hasStudyLink = () => Boolean(studyStep()) && assistantMessages().length > 0 && !needsOnboarding();
  const composerMode = signal<AiComposerMode>("ask");
  const imgRatio = signal<ImageAspectRatio>("1:1");
  const findOpen = signal(false);
  const findQuery = signal("");
  const findMessageId = signal<string | null>(null);
  const findMatches = computed(() => {
    const query = findQuery().trim().toLowerCase();
    if (!query) return [];
    return assistantMessages().flatMap((message, index) => {
      const cards = (message.picks ?? []).map(localizedPick).flatMap((pick) => [
        pick.titleZh || pick.title, pick.sourceName, pick.startQuote || pick.summary, pick.reasonTag, pick.reasonDetail,
      ]);
      return [message.content, ...cards].some((text) => text?.toLowerCase().includes(query))
        ? [{ id: message.id, index }] : [];
    });
  });
  const findIndex = () => findMatches().findIndex((match) => match.id === findMessageId());
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  const previewingUrl = signal(false);
  const openingStep = signal<string | null>(null);
  let mounted = true;
  cleanup(() => {
    mounted = false;
    retainedDraft = draft();
  });

  const chatScroll = getAssistantChatScroll();
  chatScroll.syncScope("assistant:main");
  let viewport: ScrollRef | null = null;
  let offsetY = 0;
  const messagePositions = new Map<string, number>();
  let studyOrigin: StudyPosition | null = null;
  let resumePosition = pendingStudyPosition;
  pendingStudyPosition = null;
  // 短答需要保留提问下方的留白，否则恢复坐标会被滚动范围截断。
  if (resumePosition && Math.abs(resumePosition.offset + TOP_ANCHOR_PADDING_PX) <= 1
      && assistantMessages().findLast(row => row.role === "user")?.id === resumePosition.messageId) {
    chatScroll.anchorNewTurn();
    resumePosition = null;
  }
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { if (resumeTimer !== undefined) clearTimeout(resumeTimer); });

  function jumpToFindMatch(position: number, animated: boolean) {
    const match = findMatches()[position];
    if (!match) return;
    findMessageId.set(match.id);
    resumePosition = null;
    studyOrigin = null;
    chatScroll.scrollToTurn(match.index, animated);
  }

  function changeFindQuery(query: string) {
    findQuery.set(query);
    findMessageId.set(null);
    jumpToFindMatch(0, false);
  }

  function stepFind(delta: -1 | 1) {
    const count = findMatches().length;
    if (!count) return;
    const index = findIndex();
    const next = index < 0 ? (delta > 0 ? 0 : count - 1) : (index + delta + count) % count;
    jumpToFindMatch(next, true);
  }

  function conversationPosition(): StudyPosition | null {
    // 第一轮问题会停在顶部留白下方。以同一留白找回它，保留像素取整的余量。
    const edge = offsetY + TOP_ANCHOR_PADDING_PX + 1;
    const message = assistantMessages().findLast((entry) => (messagePositions.get(entry.id) ?? Infinity) <= edge);
    return message ? { messageId: message.id, offset: offsetY - messagePositions.get(message.id)! } : null;
  }

  function jumpToStudy() {
    studyOrigin = conversationPosition();
    chatScroll.scrollToTop(true);
  }

  function rememberMessagePosition(id: string, y: number) {
    messagePositions.set(id, y);
    if (resumePosition?.messageId !== id) return;
    if (resumeTimer !== undefined) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      const next = resumePosition;
      if (!next || !viewport) return;
      resumePosition = null;
      chatScroll.pauseForJump();
      viewport.scrollTo({ y: Math.max(0, (messagePositions.get(id) ?? y) + next.offset), animated: false });
    }, 100);
  }

  let heartbeatScrollTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (heartbeatScrollTimer) clearTimeout(heartbeatScrollTimer);
  });

  effect(() => {
    void refreshAssistantNextStep();
  });

  effect(() => {
    chatScroll.syncTurnCount(assistantMessages().length);
  });

  effect(() => {
    const pending = pendingAssistantPreview();
    if (pending) {
      previewTarget.set(pending);
      pendingAssistantPreview.set(null);
    }
  });

  function pushAssistantReturn() {
    const name = activeAssistantPersona().name || "学习助理";
    pushReaderReturn({
      articleId: "__assistant__",
      title: name,
      channel: { mode: "assistant", label: name },
    });
  }

  let lastAssistantEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastAssistantEsc) {
      lastAssistantEsc = tick;
      if (previewTarget()) {
        previewTarget.set(null);
      }
    }
  });

  effect(() => {
    void markAssistantSeen();
  });

  const needsOnboarding = computed(() => !assistantConfig().onboarded);

  // 临时题只覆盖视图。退出或换回今日建议时，保留原对话和未发送的草稿。
  async function practiceHighlight() {
    if (practiceLoading() || assistantNextStepBusy() || openingStep()) return;
    practiceLoading.set(true);
    practiceNotice.set("");
    const origin = activeChannel();
    try {
      const { nextStep } = await sipApi.getHighlightPractice(studyStep()?.key);
      if (!mounted || activeChannel() !== origin) return;
      if (!nextStep) {
        practiceNotice.set(t("assistant.practiceEmpty"));
        return;
      }
      jumpToStudy();
      studySession.draw(nextStep);
    } catch {
      if (mounted) practiceNotice.set(t("assistant.practiceFailed"));
    } finally {
      if (mounted) practiceLoading.set(false);
    }
  }

  async function submitPrompt(override?: string, intent?: "five" | "compare" | AssistantStudy) {
    practiceNotice.set("");
    const q = (override ?? draft()).trim();
    if (!q || assistantBusy()) return;
    if (!override) draft.set("");
    studyOrigin = null;
    chatScroll.anchorNewTurn();
    await askLearningAssistant(q, intent);
  }

  async function recoverReply(row: AssistantChatRow) {
    const pending = row.interruption;
    if (!pending || assistantBusy()) return;
    if (pending.intent) {
      studyOrigin = null;
      chatScroll.anchorNewTurn();
      await retryAssistantStudy(row.id);
    } else if (draft()) {
      try {
        await Clipboard.write({ text: pending.question });
        notify(t("common.copied"));
      } catch {
        notify(t("common.copyFailed"), "error");
      }
    } else {
      draft.set(pending.question);
    }
  }

  async function handlePickNow() {
    if (assistantHeartbeatBusy()) return;
    const prevCount = assistantMessages().length;
    const spoke = await triggerAssistantHeartbeat({ force: true, kind: "daily_pick" });
    if (!spoke) return;
    if (assistantMessages().length > prevCount) {
      if (heartbeatScrollTimer) clearTimeout(heartbeatScrollTimer);
      heartbeatScrollTimer = setTimeout(() => {
        heartbeatScrollTimer = null;
        if (assistantMessages().length > prevCount) {
          chatScroll.scrollToTurn(prevCount, true);
        } else {
          chatScroll.jumpToBottom(true);
        }
      }, 60);
    }
  }

  async function handleAssistantLinkPress(rawUrl: string, fallbackTitle?: string) {
    const classified = classifyAssistantLink(rawUrl, fallbackTitle);
    if (classified.type === "ignore") return;
    if (classified.type === "open") {
      if (classified.kind === "article") {
        pushAssistantReturn();
        await openRecommendationDetail(classified.id, "article", { keepReturnStack: true });
      } else if (classified.kind === "media") {
        pushAssistantReturn();
        await openRecommendationDetail(classified.id, "media", { keepReturnStack: true });
      } else if (classified.kind === "book") {
        pushAssistantReturn();
        await openBookReader(classified.id, { keepReturnStack: true });
      } else if (classified.kind === "highlight") {
        await openNextStepTarget(classified.id);
      }
      return;
    }
    if (classified.type === "preview") {
      previewTarget.set(classified.target);
      return;
    }
    if (classified.type === "discover_book") {
      openDiscoverBookFromCommand(classified.query);
      return;
    }
    // Check if any recent non-external recommendation card matches this URL
    const norm = classified.url.trim().replace(/\/+$/, "").toLowerCase();
    for (const msg of assistantMessages()) {
      for (const pick of msg.picks ?? []) {
        if (pick.isExternal) continue;
        const pickUrl = (pick.url || pick.actionUrl || "").trim().replace(/\/+$/, "").toLowerCase();
        if (pickUrl && pickUrl === norm) {
          await openPickCard(pick);
          return;
        }
      }
    }
    if (previewingUrl()) return;
    previewingUrl.set(true);
    notify("正在提取文章预览…");
    try {
      const resp = await sipApi.previewWebArticle(classified.url);
      if (resp?.article) {
        await openPreviewArticle(
          resp.article,
          [resp.article],
          resp.article.sourceName || classified.title || "网页预览",
          classified.url
        );
        return;
      }
      notify("未能提取正文，已尝试打开原网页");
      await openUrl(classified.url);
    } catch {
      notify("未能提取正文，已尝试打开原网页");
      await openUrl(classified.url);
    } finally {
      previewingUrl.set(false);
    }
  }

  async function openPickCard(card: AssistantPickCard) {
    if (card.actionKind === "study_source" && card.kind === "vocab") {
      pendingStudyPosition = conversationPosition();
      pushAssistantReturn();
      await selectChannel({ mode: "vocab", wordId: card.id, label: t("nav.vocabFull") }, { keepReturnStack: true });
      return;
    }
    if ((card.actionKind === "compare_source" || card.actionKind === "study_source") && card.kind === "highlight") {
      await openNextStepTarget(card.id);
      return;
    }
    const extUrl = card.actionUrl || card.url || "";
    if (card.isExternal && card.actionKind === "preview_rss" && extUrl) {
      previewTarget.set({
        kind: "rss",
        url: extUrl,
        title: card.titleZh || card.title,
        subtitle: card.sourceName,
        description: card.summary,
      });
      return;
    }
    if (card.isExternal && card.actionKind === "preview_media" && extUrl) {
      previewTarget.set({
        kind: "media",
        input: extUrl,
        title: card.titleZh || card.title,
        subtitle: card.sourceName,
        intro: card.summary,
        cover: card.cover ?? undefined,
      });
      return;
    }
    if (card.isExternal && card.actionKind === "discover_book") {
      openDiscoverBookFromCommand(card.title || "");
      return;
    }
    if (card.isExternal && extUrl) {
      await handleAssistantLinkPress(extUrl, card.titleZh || card.title);
      return;
    }
    if (card.kind === "book") {
      pushAssistantReturn();
      await openBookReader(card.id, { keepReturnStack: true });
      return;
    }
    pendingStudyPosition = conversationPosition();
    pushAssistantReturn();
    const opened = await openRecommendationDetail(card.id, card.kind === "media" ? "media" : "article", {
      keepReturnStack: true,
    });
    if (opened && card.kind === "article" && card.startQuote) {
      await focusArticlePassage(card.id, "", card.startQuote);
    }
  }

  // 历史链接只读出处。打开它不算完成今日练习，也不改变下一次复习时间。
  async function openNextStepTarget(target: AssistantNextStep | string) {
    if (openingStep()) return;
    const origin = activeChannel();
    const current = () => mounted && activeChannel() === origin && (typeof target === "string" || studyStep()?.key === target.key);
    const keep = { keepReturnStack: true };
    const leaveStudy = () => {
      pendingStudyPosition = typeof target === "string" ? conversationPosition()
        : target.mode === "review" ? null : studyOrigin;
    };
    openingStep.set(typeof target === "string" ? "highlight:" + target : target.key);
    try {
      const lookup = typeof target === "string" ? await sipApi.getHighlightSource(target) : null;
      if (!current()) return;
      const step = typeof target === "string" ? lookup?.source : target;
      if (!step) {
        notify(t("assistant.sourceRemoved"));
        return;
      }
      const kind = step.revisitKind || step.targetKind;
      const id = step.revisitId || step.targetId;
      const known = lookup ?? highlights().find(h => step.signalKind === "highlight_review" && h.id === step.targetId);
      if (kind === "web" && /^https?:\/\//i.test(id)) {
        // 网页可能尚未剪藏。预览失败时，笔记本仍能显示当时保存的原句。
        const result = await sipApi.previewWebArticle(id).catch(() => null);
        if (!current()) return;
        const article = result?.article;
        if (article) {
          leaveStudy();
          await openPreviewArticle(article, [article], article.sourceName || step.sourceName || step.title, id);
          if (activeArticle()?.id !== article.id) return;
          await focusArticlePassage(article.id, step.targetId, step.recallAnswer ?? "", known?.anchorJson);
        } else {
          notify(t("assistant.nextStepWebFallback"));
          leaveStudy();
          pushAssistantReturn();
          await openHighlightFromCommand(step.targetId, "", keep);
          return;
        }
      } else if (kind === "media" && step.revisitTimestampSec != null) {
        const detail = await sipApi.getEpisodeDetail(id);
        if (!current()) return;
        leaveStudy();
        pushAssistantReturn();
        const episode = { ...detail.episode, progress: Math.max(0, step.revisitTimestampSec) };
        await openEpisodeFromCommand(id, { ...keep, detail: { ...detail, episode } });
        if (activeEpisodeDetail()?.episode.id !== id) return;
      } else if (kind === "book") {
        const link = parseBookDeepLink(step.url || "");
        const position = link?.bookId === id ? link : undefined;
        const opened = await openBookReader(id, {
          ...keep,
          ...position,
          beforeNavigate: () => {
            if (!current()) return false;
            leaveStudy();
            pushAssistantReturn();
            return true;
          },
        });
        if (!opened) return;
      } else {
        leaveStudy();
        pushAssistantReturn();
        if (kind === "vocab") {
          await selectChannel({ mode: "vocab", wordId: id, label: t("nav.vocabFull") }, keep);
          if (activeChannel().mode !== "vocab") return;
        } else if (kind === "highlight" || kind === "web") {
          await openHighlightFromCommand(step.targetId, "", keep);
          if (activeChannel().mode !== "highlights") return;
        } else if (kind === "media") {
          if (!await openRecommendationDetail(id, "media", keep)) return;
        } else {
          const sourceKind = (step.signalKind === "recent_clipping" || step.signalKind === "unread_note") ? "obsidian" : known?.sourceKind;
          if (!await openRecommendationDetail(id, "article", { ...keep, sourceKind })) return;
          if (step.signalKind === "highlight_review") {
            await focusArticlePassage(id, step.targetId, step.recallAnswer ?? "", known?.anchorJson);
          } else if (step.startQuote) {
            await focusArticlePassage(id, "", step.startQuote);
          }
        }
      }
      // 核对出处不算一次复习。回到题卡后由读者选择下一次练习时间。
      if (typeof target !== "string" && step.mode !== "review") void actOnAssistantNextStep(step, "open");
    } catch (error) {
      if (current()) notify(String(error), "error");
    } finally {
      openingStep.set(null);
    }
  }

  return (
    <If
      when={!previewTarget()}
      else={
        <PreviewDrawer
          target={() => previewTarget()}
          onBack={() => previewTarget.set(null)}
          backLabel="返回学习助理"
        />
      }
    >
    <View testID="learning-assistant-view" class="flex-1 bg-background flex-col overflow-hidden"
      onLayout={(e) => available.set(e.bounds.size.width)}>
      {/* Top Bar */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-5 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? (compact() ? 8 : 20) : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
          paddingRight: compact() ? 8 : 20,
        }}
      >
        <View class="flex-row items-center gap-2 min-w-0">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>

          <View
            testID="assistant-header-persona-btn"
            onPress={() => assistantPersonaModalOpen.set(true)}
            role="button"
            accessibilityLabel={t("assistant.switchPersona")}
            tooltip={<SipTooltip label={() => t("assistant.switchPersona")} />}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
          >
            <View
              style={{ width: 26, height: 26, flexShrink: 0 }}
              class="rounded-full overflow-hidden border border-border/80 bg-muted"
            >
              <Image
                src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                style={{ width: 26, height: 26 }}
                class="object-cover"
              />
            </View>
            <If when={!tiny()}>
              <View style={{ maxWidth: compact() ? 75 : 140 }}>
                <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{activeAssistantPersona().name}</Text>
              </View>
            </If>
            <If when={available() > 775}>
              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{activeAssistantPersona().tag}</Text>
            </If>
            <Ico icon={ChevronDown} size={13} class="text-muted-foreground" />
          </View>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={hasStudyLink()}>
            <SipButton testID="assistant-jump-study"
              label={() => practice() ? t("assistant.nextStepReviewLabel") : t("assistant.quickStudy")}
              tooltip={() => studyStep()?.titleZh || studyStep()?.title || ""}
              variant="secondary" size="sm" onPress={jumpToStudy} />
          </If>
          <SipButton
            testID="assistant-pick-now-btn"
            label={() => tiny() ? "" : compact() ? t("assistant.pickShort") : t("assistant.pickNow")}
            accessibilityLabel={() => t("assistant.pickNow")}
            tooltip={() => t("assistant.pickNow")}
            loadingLabel={t("assistant.picking")}
            size="sm"
            icon={tiny() || !compact() ? RefreshCw : undefined}
            variant="ghost"
            loading={() => assistantHeartbeatBusy()}
            onPress={() => void handlePickNow()}
          />
          <SipButton
            testID="assistant-memory-btn"
            label={() => tiny() ? "" : compact() ? t("assistant.memoryShort") : t("assistant.memoryAndHeartbeat")}
            accessibilityLabel={() => t("assistant.memoryAndHeartbeat")}
            tooltip={() => t("assistant.memoryAndHeartbeat")}
            size="sm"
            icon={tiny() || !compact() ? Feather : undefined}
            variant="secondary"
            onPress={() => assistantMemoryModalOpen.set(true)}
          />
        </View>
      </View>

      <If when={findOpen()}>
        <View class="relative shrink-0 z-10" style={{ height: 46 }}>
          <AiChatFindBar
            testID="assistant-find-bar"
            open={() => findOpen()}
            query={() => findQuery()}
            matchCount={() => findMatches().length}
            activeIndex={() => Math.max(0, findIndex())}
            onPrev={() => stepFind(-1)}
            onNext={() => stepFind(1)}
            onQueryChange={changeFindQuery}
            onClose={() => {
              findOpen.set(false);
              findQuery.set("");
              findMessageId.set(null);
            }}
          />
        </View>
      </If>

      {/* Scrollable Centered Conversation Stream */}
      <View class="flex-1 min-h-0 relative">
        <Scroll
          testID="assistant-conversation-scroll"
          ref={(ref) => {
            viewport = ref;
            chatScroll.scrollRef(ref);
          }}
          onLayout={chatScroll.onViewportLayout}
          onScroll={(event) => {
            offsetY = event.offset.y;
            chatScroll.onScroll(event);
          }}
          onScrollDragStart={() => { resumePosition = null; chatScroll.onScrollDragStart(); }}
          onWheel={(event) => { resumePosition = null; chatScroll.onWheel(event); }}
          scrollEventThrottle={32}
          smoothWheel
          class="flex-1"
          contentClass="items-center px-5 pt-6 pb-8 gap-5"
        >
          <If when={needsOnboarding()}>
            <AssistantOnboarding compact={compact} />
          </If>

          {/* 阅读入口和复习卡共享一个位置。 */}
          <If when={!needsOnboarding() && Boolean(studyStep())}>
            <AssistantStudyCard
              getStep={() => studyStep()!}
              session={studySession}
              practiceLoading={practiceLoading}
              changePractice={() => void practiceHighlight()}
              opening={() => Boolean(openingStep())}
              onOpen={openNextStepTarget}
              onOpenPick={openPickCard} relatedSession={relatedSession}
              onDiscuss={submitPrompt}
            />
          </If>

          {/* Quiet intro when timeline is empty */}
          <If when={!needsOnboarding() && !studyStep() && assistantMessages().length === 0 && !assistantBusy() && !assistantHeartbeatBusy()}>
            <View class="w-full items-center py-8 gap-4" style={{ maxWidth: 800 }}>
              <View
                style={{ width: 64, height: 64 }}
                class="rounded-full overflow-hidden border border-border bg-card"
              >
                <Image
                  src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                  style={{ width: 64, height: 64 }}
                  class="object-cover"
                />
              </View>
              <View class="items-center gap-1 max-w-[460px]">
                <Text class="text-[15px] font-semibold text-foreground">
                  {activeAssistantPersona().name}
                </Text>
                <Text class="text-[13px] leading-[21px] text-muted-foreground text-center">
                  {activeAssistantPersona().greeting}
                </Text>
              </View>
            </View>
          </If>

          <AssistantConversation chatScroll={chatScroll} onLink={handleAssistantLinkPress} relatedSession={relatedSession}
            hasDraft={() => Boolean(draft())} onRecover={recoverReply}
            onOpenPick={openPickCard} onDiscuss={submitPrompt} onMessageLayout={rememberMessagePosition} />

          <View
            ref={chatScroll.bottomRef}
            onLayout={chatScroll.onBottomLayout}
            style={{ height: 1 }}
          />
          <View style={{ height: chatScroll.spacerHeight() }} />
        </Scroll>
      </View>

      {/* Bottom Centered Composer (Reusing AiUnifiedComposer) */}
      <View class="items-center px-5 pb-4 pt-2 border-t border-border/60 bg-background">
        <View class="w-full gap-1.5" style={{ maxWidth: 800 }}>
          <If when={!needsOnboarding()}>
            <If when={Boolean(practiceNotice())}>
              <Text testID="assistant-practice-notice" class="text-[12px] leading-[17px] text-muted-foreground">{practiceNotice()}</Text>
            </If>
            <View class="flex-row items-center gap-1">
              <View testID="assistant-quick-exercises" class="flex-1 min-w-0 flex-row flex-wrap items-center gap-x-1.5 gap-y-1">
                {quickPrompts().map((qp) => (
                  <SipButton testID={`assistant-quick-${qp.id}`} size="xs" variant="ghost"
                    label={qp.label}
                    loading={() => qp.id === "practice" && practiceLoading()} loadingLabel={t("assistant.practiceLoading")}
                    disabled={() => assistantBusy() || practiceLoading() || assistantNextStepBusy() || Boolean(openingStep())}
                    tooltip={qp.prompt} tooltipPlacement="top"
                    onPress={() => qp.id === "practice" ? practiceHighlight()
                      : submitPrompt(qp.label, qp.id === "five" ? "five" : "compare")} />
                ))}
              </View>
              <View style={{ width: 26, height: 26 }}>
                <AiScrollToBottomPill inline
                  testID="assistant-scroll-bottom-pill"
                  visible={() => chatScroll.showJumpPill()}
                  streaming={() => assistantBusy() || assistantHeartbeatBusy()}
                  unreadCount={() => chatScroll.unreadCount(assistantMessages().length)}
                  onPress={() => { studyOrigin = null; chatScroll.jumpToBottom(true); }}
                />
              </View>
            </View>
          </If>
          <AiUnifiedComposer
            scope="all"
            value={() => draft()}
            onChange={(v) => {
              draft.set(v);
              chatScroll.clearUnread();
            }}
            onSubmit={() => void submitPrompt()}
            onStop={stopLearningAssistant}
            placeholder={() => t("assistant.placeholder")}
            busy={() => assistantBusy()}
            mode={() => composerMode()}
            onModeChange={(m) => composerMode.set(m)}
            ratio={() => imgRatio()}
            onRatioChange={(r) => imgRatio.set(r)}
            hasTurns={() => assistantMessages().length > 0}
            onOpenFind={() => findOpen.set(true)}
            onClear={() => void clearLearningAssistant()}
          />
        </View>
      </View>

      <AssistantPersonaModal />
      <AssistantMemoryModal />
    </View>
    </If>
  );
}
