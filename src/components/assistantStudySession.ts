/**
 * [INPUT]: assistant 提供指定划线和当日建议。sipApi 按偏好抽取下一题。
 * [OUTPUT]: createAssistantStudySession 保留作答、提示和复习状态。useHighlightPractice 让指定题优先于尚未返回的抽题。
 * [POS]: 卡片按轮次读取草稿。打开原文只卸载视图，结束指定练习才恢复之前的题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal } from "nsh";
import { sipApi } from "../api/client";
import { activeChannel } from "../store/appStore";
import { assistantNextStep, assistantNextStepBusy, requestedPractice } from "../store/assistant";
import type { AssistantNextStep } from "../types";
import { t } from "../utils/i18n";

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

  const hasPrevious = signal(false);
  let resume: (() => void) | undefined;

  function showSelected(step: AssistantNextStep) {
    const last = practice();
    if (last && last.step.key === step.key && last.step.recallAnswer === step.recallAnswer) {
      // 重复点击或只改了译文，保留读者刚写的内容。
      practice.set({ ...last, step });
      return;
    }
    if (!resume && (last || attempt().text || revealedAttempt() || translationHintAttempt())) {
      const original = attempt(), thought = reflection();
      const revealed = revealedAttempt(), hint = translationHintAttempt();
      resume = () => {
        practice.set(last);
        attempt.set(original);
        reflection.set(thought);
        revealedAttempt.set(revealed);
        translationHintAttempt.set(hint);
      };
      hasPrevious.set(true);
    }
    draw(step);
  }

  function close() {
    const restore = resume;
    resume = undefined;
    hasPrevious.set(false);
    if (restore) restore();
    else {
      clearAnswer();
      practice.set(null);
    }
  }

  function reset() {
    resume = undefined;
    close();
  }

  return { practice, revealedAttempt, translationHintAttempt, attempt, reflection,
    hasPrevious, clearAnswer, draw, showSelected, close, reset };
}

export type AssistantStudySession = ReturnType<typeof createAssistantStudySession>;

export function useHighlightPractice(session: AssistantStudySession, opening: () => boolean,
  show: (selected: boolean) => void) {
  const practiceLoading = signal(false);
  const practiceNotice = signal("");
  const studyStep = () => session.practice()?.step ?? assistantNextStep();
  let revision = 0;
  cleanup(() => { revision++; });

  effect(() => {
    const chosen = requestedPractice();
    if (!chosen) return;
    // 视图先挂载滚动区。若该帧收到新选择，只呈现最后一次点击。
    const timer = setTimeout(() => {
      if (chosen !== requestedPractice() || activeChannel().mode !== "assistant") return;
      revision++;
      practiceLoading.set(false);
      practiceNotice.set("");
      session.showSelected(chosen);
      requestedPractice.set(null);
      show(true);
    }, 0);
    cleanup(() => clearTimeout(timer));
  });

  async function practiceHighlight() {
    if (practiceLoading() || assistantNextStepBusy() || opening()) return;
    const ticket = ++revision;
    const origin = activeChannel();
    const current = () => ticket === revision && activeChannel() === origin;
    practiceLoading.set(true);
    practiceNotice.set("");
    try {
      const { nextStep } = await sipApi.getHighlightPractice(studyStep()?.key);
      if (!current()) return;
      if (!nextStep) {
        practiceNotice.set(t("assistant.practiceEmpty"));
        return;
      }
      session.draw(nextStep);
      show(false);
    } catch {
      if (current()) practiceNotice.set(t("assistant.practiceFailed"));
    } finally {
      if (ticket === revision) practiceLoading.set(false);
    }
  }

  return { practiceLoading, practiceNotice, studyStep, practiceHighlight };
}
