/**
 * [INPUT]: AssistantExcerpt 控制长摘录的可见行数。页面提供会话内的练习状态。助理仓库提供建议和反馈。assistantNextStep 从原文生成练习。
 * [OUTPUT]: 阅读建议展示可定位原句。保存文章偏好后追加同题原句和对读入口。将追问和出处交给页面。回忆题按轮次保存作答、译文提示和核对状态。仅在能填写时显示理解追问。答对后保留第二问的草稿。复习安排和原文操作分组换行。重答清空本题，不改复习间隔。查看出处不结束练习。长摘录与译文一起展开。
 * [POS]: 学习助理的单条阅读建议。页面负责打开出处及发起对话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { actOnAssistantNextStep, assistantBusy, assistantNextStepBusy } from "../store/assistant";
import { notify } from "../store/appStore";
import type { AssistantNextStep, AssistantPickCard, AssistantStudy } from "../types";
import {
  formatNextStepLabel, formatNextStepPrimaryAction, formatNextStepQuestion, formatNextStepReason,
  formatNextStepSource, formatNextStepTitle, matchesRecall, nextStepDiscussion, passageStudy, recallComparison, recallCue, recallTranslationHint,
  type NextStepTranslate,
} from "../utils/assistantNextStep";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { EyeOff, Heart, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { createStudyExcerpt, StudyExcerptToggle } from "./AssistantExcerpt";
import { AssistantRelatedPassage, type AssistantRelatedPassageSession, createAssistantRelatedPassage } from "./AssistantRelatedPassage";
import { SipTooltip } from "./SipTooltip";

const tr: NextStepTranslate = (key, params) =>
  params ? t(key as Parameters<typeof t>[0], params as never) : t(key as Parameters<typeof t>[0]);

// 练习和对话同寿。看完出处返回时沿用原题，换题时清空上一次的作答。
export function createAssistantStudySession() {
  const practice = signal<{ step: AssistantNextStep; round: number } | null>(null);
  const revealedAttempt = signal("");
  const translationHintAttempt = signal("");
  const attempt = signal({ id: "", text: "" });
  const reflection = signal({ id: "", text: "" });
  let round = 0;

  function clearAnswer() {
    revealedAttempt.set("");
    translationHintAttempt.set("");
    attempt.set({ id: "", text: "" });
    reflection.set({ id: "", text: "" });
  }

  function draw(step: AssistantNextStep) {
    clearAnswer();
    practice.set({ step, round: ++round });
  }

  function close() {
    clearAnswer();
    practice.set(null);
  }

  return { practice, revealedAttempt, translationHintAttempt, attempt, reflection, clearAnswer, draw, close };
}

export function AssistantStudyCard(props: {
  getStep: () => AssistantNextStep;
  opening: () => boolean;
  session: ReturnType<typeof createAssistantStudySession>;
  practiceLoading: () => boolean;
  changePractice: () => void;
  onOpen: (step: AssistantNextStep) => unknown;
  onOpenPick: (pick: AssistantPickCard) => unknown;
  relatedSession: AssistantRelatedPassageSession;
  onDiscuss: (prompt: string, study?: AssistantStudy) => unknown;
}) {
  const { practice, revealedAttempt, translationHintAttempt, attempt, reflection } = props.session;
  const choices = props.relatedSession;
  const step = props.getStep;
  const related = createAssistantRelatedPassage(props.relatedSession);
  const owner = () => JSON.stringify([step()?.key, step()?.startQuote, practice()?.round]);
  const practicing = () => Boolean(practice());
  const attemptId = () => practicing() ? `practice:${practice()?.round}:${step().key}` : `daily:${step().key}`;
  const ownAnswer = () => attempt().id === attemptId() ? attempt().text : "";
  const isReview = () => step().mode === "review";
  const revealed = () => isReview() && revealedAttempt() === attemptId();
  const matched = computed(() => revealed() && matchesRecall(step(), ownAnswer()));
  const secondAnswer = () => matched() && reflection().id === attemptId() ? reflection().text : "";
  const hasReflection = () => Boolean(secondAnswer().trim());
  const field = () => matched() ? "apply:" + attemptId() : attemptId();
  const fieldHint = () => matched() ? t("assistant.nextStepReflectionHint") : t("assistant.nextStepAnswerHint");
  const compare = () => {
    if (busy()) return;
    revealedAttempt.set(attemptId());
  };
  const liked = () => choices.liked(step()?.key, step()?.startQuote);
  const busy = () => assistantNextStepBusy() || choices.saving(step()?.key) || props.opening() || props.practiceLoading();
  const discuss = () => {
    if (busy() || assistantBusy()) return;
    props.onDiscuss(...nextStepDiscussion(step(), tr, ownAnswer(), secondAnswer()));
  };
  const discussionLabel = () => {
    if (matched()) return hasReflection() ? t("assistant.nextStepAnswerCoach") : t("assistant.nextStepNewCase");
    if (ownAnswer().trim()) return t("assistant.nextStepAnswerCoach");
    return isReview() ? t("assistant.nextStepPractice") : t("assistant.nextStepDiscuss");
  };
  const hint = computed(() => recallCue(step()));
  const translationHint = computed(() => recallTranslationHint(step()));
  const translationHintOpen = () => translationHintAttempt() === attemptId();
  const review = createStudyExcerpt(() => [
    ownAnswer(), step().recallAnswer, step().recallAnswerZh, step().recallNote,
  ].filter(Boolean).join("\n"), attemptId);
  const noteHint = createStudyExcerpt(() => hint()?.kind === "note" ? hint()!.text : "", attemptId);
  const translated = createStudyExcerpt(() => translationHint() || "", attemptId);
  const primaryLabel = () => formatNextStepPrimaryAction(step(), revealed(), tr);
  const title = () => formatNextStepTitle(step(), tr);
  const source = () => formatNextStepSource(step(), tr);
  const excerpt = () => !isReview() ? (step().startQuote || step().sourceExcerpt)?.trim() : "";
  const likeLabel = () => liked() ? t("assistant.nextStepMoreLikeDone") : t("assistant.nextStepMoreLike");

  async function respond(action: "snooze" | "skip" | "recalled" | "more_like" | "not_interested") {
    if (busy() || (action === "more_like" && liked())) return;
    const target = step();
    const current = owner();
    const quote = target.targetKind === "article" && target.startQuote?.trim();
    const write = () => actOnAssistantNextStep(target, action, action === "snooze" ? 24 : undefined);
    const saved = action === "more_like" || action === "not_interested"
      ? await choices.save(target.key, action === "more_like" ? (target.startQuote?.trim() || "") : null, write)
      : await write();
    if (!saved) return;
    if (action === "more_like") {
      if (quote) {
        void related.load(target.key, current, target.targetId, quote, () => owner() === current,
          () => notify(t("assistant.nextStepMoreLikeDone")));
        return;
      }
    } else {
      choices.clear(target.key);
      const drawAnother = practicing() && action === "skip";
      props.session.close();
      if (drawAnother) props.changePractice();
    }
    const messages = {
      more_like: t("assistant.nextStepMoreLikeDone"), not_interested: t("assistant.nextStepLessLikeDone"),
      skip: t("assistant.nextStepSkipped"), snooze: t("assistant.nextStepDeferred"),
      recalled: t("assistant.nextStepRecalled"),
    };
    notify(messages[action]);
  }

  return (
    <View class="w-full" style={{ maxWidth: 800 }}>
      <View testID="assistant-next-step-card" class="rounded-2xl border border-border bg-card p-4 gap-2.5">
        <View class="flex-row gap-2 items-center">
          <Text class="text-[11px] font-medium text-sip-dot">{formatNextStepLabel(step(), tr)}</Text>
          <View class="flex-1 min-w-0">
            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{source() === title() ? "" : source()}</Text>
          </View>
          <If when={practicing()}>
            <SipButton testID="assistant-practice-close" label={() => t("assistant.practiceClose")}
              size="xs" variant="ghost" disabled={busy} onPress={props.session.close} />
          </If>
          <If when={!revealed() && !practicing()}>
            <View role="button" testID="assistant-next-step-like"
              accessibilityLabel={likeLabel()} tooltip={<SipTooltip label={likeLabel} />}
              style={{ cursor: "pointer", width: 28, height: 28 }}
              class="rounded-md items-center justify-center hover:bg-accent"
              onPress={() => void respond("more_like")}>
              <Ico icon={Heart} size={14} class={liked() ? SIP_ACCENT.text : "text-muted-foreground"} />
            </View>
            <View role="button" testID="assistant-next-step-less" accessibilityLabel={t("assistant.nextStepLessLike")}
              tooltip={<SipTooltip label={() => t("assistant.nextStepLessLike")} />}
              style={{ cursor: "pointer", width: 28, height: 28 }}
              class="rounded-md items-center justify-center hover:bg-accent"
              onPress={() => void respond("not_interested")}>
              <Ico icon={EyeOff} size={14} class="text-muted-foreground" />
            </View>
          </If>
        </View>
        <View class="gap-1">
          <Text testID="assistant-next-step-title" class="text-[16px] font-semibold leading-[23px] text-foreground line-clamp-2">
            {title()}
          </Text>
          <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-2">
            {formatNextStepReason(step(), tr)}
          </Text>
        </View>
        <If when={Boolean(excerpt()) || (!revealed() && Boolean(hint()))}>
          <View testID="assistant-next-step-cue" class="rounded-xl bg-secondary/45 px-3 py-2.5 gap-1">
            <If when={Boolean(excerpt()) || hint()?.kind === "note"}>
              <Text class="text-[11px] text-muted-foreground">
                {!excerpt() ? t("assistant.nextStepNoteLabel")
                  : step().startQuote ? t("assistant.nextStepExcerpt") : t("assistant.nextStepPreview")}
              </Text>
            </If>
            <StudyExcerptToggle excerpt={noteHint} testID="assistant-note-expand" />
            <Text class={noteHint.collapsed() ? "line-clamp-3 text-[13.5px] leading-[21px] text-foreground"
              : "text-[13.5px] leading-[21px] text-foreground"}>{excerpt() || hint()?.text || ""}</Text>
          </View>
        </If>
        <If when={revealed()}>
          <View testID="assistant-next-step-answer" class="rounded-xl bg-secondary/45 px-3 py-2.5 gap-1.5">
            <StudyExcerptToggle excerpt={review} testID="assistant-review-expand" />
            <If when={Boolean(ownAnswer().trim())}>
              <View class="flex-row items-center gap-1">
                <Text testID="assistant-next-step-attempt" class={review.collapsed()
                  ? "flex-1 line-clamp-2 text-[12px] leading-[18px] text-muted-foreground"
                  : "flex-1 text-[12px] leading-[18px] text-muted-foreground"}>
                  {recallComparison(step(), tr, ownAnswer())}
                </Text>
                <If when={!matched()}>
                  <SipButton testID="assistant-recall-retry" label={() => t("assistant.nextStepRetryRecall")}
                    size="xs" variant="secondary" disabled={busy} onPress={props.session.clearAnswer} />
                </If>
              </View>
            </If>
            <Text class={review.collapsed() ? "line-clamp-4 text-[14px] leading-[22px] text-foreground"
              : "text-[14px] leading-[22px] text-foreground"}>{step().recallAnswer || ""}</Text>
            <If when={Boolean(step().recallAnswerZh) && step().recallAnswerZh !== step().recallAnswer}>
              <Text class={review.collapsed() ? "line-clamp-3 text-[13px] leading-[20px] text-muted-foreground"
                : "text-[13px] leading-[20px] text-muted-foreground"}>{step().recallAnswerZh}</Text>
            </If>
            <If when={Boolean(step().recallNote) && step().recallNote !== step().recallAnswer}>
              <Text class={review.collapsed() ? "line-clamp-2 text-[12px] leading-[18px] text-muted-foreground pt-1 border-t border-border/50"
                : "text-[12px] leading-[18px] text-muted-foreground pt-1 border-t border-border/50"}>
                {t("assistant.nextStepMyNote", { text: step().recallNote || "" })}
              </Text>
            </If>
          </View>
        </If>
        <If when={!revealed() || matched()}>
          <Text testID="assistant-study-question" class="text-[13px] leading-[20px] text-foreground">
            {formatNextStepQuestion(step(), tr, revealed())}
          </Text>
        </If>
        <If when={isReview() && (!revealed() || matched())}>
          <Each of={[field()]}>
            {(id) => (
              <Input testID={matched() ? "assistant-reflection" : "assistant-next-step-write"}
                value={matched() ? secondAnswer() : ownAnswer()}
                placeholder={fieldHint()} accessibilityLabel={fieldHint()}
                class="h-9 px-3 rounded-lg bg-background border border-border text-[13px] text-foreground"
                onChange={(e) => {
                  if (id() !== field()) return;
                  const answer = matched() ? reflection : attempt;
                  answer.set({ id: attemptId(), text: e.value.slice(0, 500) });
                }}
                onSubmit={() => {
                  if (id() !== field()) return;
                  if (!revealed()) compare();
                  else if (hasReflection()) discuss();
                }} />
            )}
          </Each>
          <If when={!revealed() && Boolean(translationHint())}>
            <View class="gap-1 items-start">
              <SipButton testID="assistant-next-step-translation-toggle"
                label={() => tr(translationHintOpen() ? "assistant.nextStepHideTranslationHint" : "assistant.nextStepShowTranslationHint")}
                size="xs" variant="ghost" disabled={busy}
                onPress={() => translationHintAttempt.set(translationHintOpen() ? "" : attemptId())} />
              <If when={translationHintOpen()}>
                <StudyExcerptToggle excerpt={translated} testID="assistant-hint-expand" />
                <Text testID="assistant-next-step-translation-hint" class={translated.collapsed()
                  ? "line-clamp-4 self-stretch rounded-lg bg-secondary/45 px-3 py-2 text-[13px] leading-[20px] text-muted-foreground"
                  : "self-stretch rounded-lg bg-secondary/45 px-3 py-2 text-[13px] leading-[20px] text-muted-foreground"}>
                  {translationHint()}
                </Text>
              </If>
            </View>
          </If>
        </If>
        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
          <If when={revealed()}>
            <View class="flex-row flex-wrap items-center gap-1">
              <SipButton testID="assistant-next-step-next" label={() => t("assistant.nextStepUnderstood")}
                size="sm" variant={() => hasReflection() ? "secondary" : "primary"} disabled={busy} onPress={() => respond("recalled")} />
              <SipButton testID="assistant-next-step-practice" label={() => t("assistant.nextStepPracticeAgain")}
                size="sm" variant="secondary" disabled={busy} onPress={() => respond("snooze")} />
            </View>
          </If>
          <View class="flex-row flex-wrap items-center gap-1">
            <If when={isReview() && !revealed()} else={
              <SipButton testID="assistant-next-step-primary" label={primaryLabel} size="sm"
                variant={() => revealed() ? "ghost" : "primary"} loading={props.opening} disabled={busy}
                onPress={() => props.onOpen(step())} />
            }>
              <SipButton testID="assistant-next-step-reveal" label={primaryLabel} size="sm" variant="primary"
                disabled={busy} onPress={compare} />
            </If>
            <If when={!isReview() || revealed()}>
              <SipButton testID="assistant-next-step-discuss" label={discussionLabel}
                size="sm" variant={() => hasReflection() ? "primary" : "ghost"}
                disabled={() => busy() || assistantBusy()} onPress={discuss} />
            </If>
          </View>
          <If when={!revealed()}>
            <View class="flex-row flex-wrap items-center gap-1">
              <SipButton testID="assistant-next-step-swap" label={() => t("assistant.nextStepSwap")}
                size="xs" variant="ghost" disabled={busy} onPress={() => respond("skip")} />
              <SipButton testID="assistant-next-step-defer" label={() => t("assistant.nextStepDefer")}
                size="xs" variant="ghost" disabled={busy} onPress={() => respond("snooze")} />
            </View>
          </If>
        </View>
        <AssistantRelatedPassage pick={() => related.get(step()?.key, owner())}
          original={() => {
            const item = step();
            return item?.targetKind === "article" ? passageStudy(item.targetId, item) : undefined;
          }}
          testID={() => "assistant-related-daily-" + step().targetId} onOpen={props.onOpenPick}
          onDiscuss={props.onDiscuss} discussionBusy={() => busy() || assistantBusy()} />
      </View>
    </View>
  );
}
