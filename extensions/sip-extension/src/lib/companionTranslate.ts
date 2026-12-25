/**
 * [INPUT]: 共用语言列表、选区卡快照、当前网页会话与 Sip 翻译、问答接口。
 * [OUTPUT]: 在侧栏校对原文、切换目标语言、重译、复制和追问。
 * [POS]: 按网页会话保留输入。请求只读提交时的选文和译文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import { SELECTION_ENGINE_LABELS } from "./selectionEngineChoice.ts";
import type { CompanionSession } from "./companionSessions.ts";
import type { StudyPage } from "./companionStudy.ts";
import type { ExtSettings, PageContext, PageAskResponse, TranslateEngine } from "./types.ts";

import { languageOptions, isLanguage, type Language } from "./languages.ts";
export interface TranslationDraft {
  text: string;
  result: string;
  target: Language;
  engine: TranslateEngine;
}

type Turn = { question: string; answer: string };
interface Work extends TranslationDraft {
  question: string;
  turns: Turn[];
  revision: number;
  pending?: "translate" | "ask";
  message?: string;
  update?: () => void;
}
const drafts = new WeakMap<CompanionSession, Work>();

export function receiveTranslation(session: CompanionSession, input: TranslationDraft) {
  const current = drafts.get(session);
  if (current && (!input.text || (current.text === input.text && current.target === input.target && (!input.result || current.result === input.result)))) return;
  drafts.set(session, { ...input, turns: [], revision: 0, question: "" });
}

export function mountTranslation(root: HTMLElement, session: CompanionSession, page: PageContext,
  settings?: ExtSettings | null, actions?: StudyPage) {
  const work: Work = drafts.get(session) ?? {
    text: "", result: "", question: "", revision: 0, turns: [],
    target: settings?.targetLang ?? "zh-CN",
    engine: settings?.selectionTranslateEngine ?? settings?.translateEngine ?? "auto",
  };
  drafts.set(session, work);
  root.innerHTML = `
    <div class="ct-line"><b>原文</b><button class="cs-link" data-t="selection">用网页选文</button></div>
    <textarea class="ct-source" data-t="text" aria-label="待译原文" placeholder="粘贴或输入文字…" rows="5"></textarea>
    <div class="ct-line ct-options">
      <select data-t="target" aria-label="译入语言">${languageOptions(work.target, "译为")}</select>
      <select data-t="engine" aria-label="本次引擎"></select>
      <button class="cb-btn-pri" data-t="translate" title="Ctrl / ⌘ + Enter">翻译</button>
    </div>
    <div class="ct-output" data-t="output">
      <div class="ct-line"><b>译文</b><button class="cs-link" data-t="copy">复制译文</button></div>
      <div class="ct-answer" data-t="result" dir="auto"></div>
    </div>
    <div data-t="turns"></div>
    <form class="ct-ask"><textarea rows="2" data-t="question" aria-label="追问这段文字" placeholder="这句为什么这样翻？" maxlength="1000"></textarea>
      <div class="ct-line"><span class="cb-muted">仅围绕此段和译文</span><button class="cb-btn-sec" data-t="ask">追问</button></div>
    </form>
    <div role="status" class="cb-muted" data-t="status"></div>
  `;
  const get = <T extends HTMLElement = HTMLButtonElement>(name: string) =>
    root.querySelector<T>('[data-t="' + name + '"]')!;
  const source = get<HTMLTextAreaElement>("text"), question = get<HTMLTextAreaElement>("question");
  const target = get<HTMLSelectElement>("target"), engine = get<HTMLSelectElement>("engine");
  for (const [key, label] of Object.entries(SELECTION_ENGINE_LABELS)) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = label;
    engine.append(option);
  }
  source.value = work.text;
  question.value = work.question;
  target.value = work.target;
  engine.value = work.engine;
  get("selection").hidden = !actions;
  const update = () => {
    get("translate").disabled = !!work.pending || !work.text.trim();
    get("translate").textContent = work.pending === "translate" ? "翻译中…" : work.result ? "重译" : "翻译";
    get("output").hidden = !work.result;
    get("result").textContent = work.result;
    get("ask").disabled = !!work.pending || !work.text.trim() || !work.question.trim();
    get("ask").textContent = work.pending === "ask" ? "回答中…" : "追问";
    get("status").textContent = work.message || "";
    get("turns").replaceChildren();
    for (const turn of work.turns) {
      for (const [cls, value] of [["cb-chat-user", turn.question], ["cb-chat-ai", turn.answer]]) {
        const line = document.createElement("div");
        line.className = cls;
        line.textContent = value;
        get("turns").append(line);
      }
    }
  };
  const edit = () => {
    work.revision++;
    work.text = source.value;
    work.engine = engine.value as TranslateEngine;
    work.target = isLanguage(target.value) ? target.value : "zh-CN";
    work.pending = work.message = undefined;
    work.result = "";
    work.turns = [];
    update();
  };
  source.oninput = edit;
  question.oninput = () => {
    work.question = question.value;
    get("ask").disabled = !!work.pending || !work.text.trim() || !work.question.trim();
  };
  get("selection").onmousedown = event => event.preventDefault();
  get("selection").onclick = async event => {
    if (!event.isTrusted || !actions) return;
    const rev = work.revision;
    const value = await actions.selection(page.url).catch(() => "");
    if (!root.isConnected || rev !== work.revision) return;
    if (value.trim()) {
      source.value = value;
      edit();
      source.focus();
    } else {
      work.message = "请先在原网页选择一段文字。";
      update();
    }
  };
  get("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(work.result); work.message = "已复制译文"; }
    catch { work.message = "复制失败，请选中译文后手动复制"; }
    work.update?.();
  };
  async function submit(kind: "translate" | "ask") {
    const text = work.text.trim(), q = work.question.trim();
    if (work.pending || !text || (kind === "ask" && !q)) return;
    const context = "原文\n" + text + (work.result ? "\n\n译文\n" + work.result : "");
    if (kind === "ask" ? Array.from(context).length > 9000 : Array.from(text).length > 4000) {
      work.message = "文字过长，请选短一些再试。";
      update();
      return;
    }
    const rev = ++work.revision;
    work.pending = kind;
    work.message = "";
    update();
    try {
      if (kind === "translate") {
        const r = await sendBgMessage<{ok: boolean; translations?: string[]; error?: string}>({
          type: "SIP_TRANSLATE_BATCH", texts: [text], title: page.title, engine: work.engine,
          target: work.target, persona: settings?.translatePersona, glossary: settings?.glossary, force: true,
        });
        if (rev !== work.revision) return;
        const result = r?.translations?.[0]?.trim();
        if (!r?.ok || !result) throw new Error(r?.error || "没有收到译文，请重试。");
        if (result !== work.result) work.turns = [];
        work.result = result;
      } else {
        const response = await sendBgMessage<PageAskResponse>({
          type: "SIP_AI_ASK", title: page.title, url: page.url, text: context, question: q,
          history: work.turns.slice(-3).flatMap(turn => [
            { role: "user", content: turn.question }, { role: "assistant", content: turn.answer },
          ]),
        });
        if (rev !== work.revision) return;
        if (!response?.ok || !response.answer?.trim()) throw new Error(response?.error || "没有收到回答，请重试。");
        work.turns.push({ question: q, answer: response.answer.trim() });
        if (work.question.trim() === q) work.question = "";
      }
    } catch (error) {
      if (rev === work.revision) work.message = error instanceof Error ? error.message : "请求失败，请重试。";
    } finally {
      if (rev === work.revision) {
        work.pending = undefined;
        work.update?.();
        if (root.isConnected && kind === "ask") question.scrollIntoView({ block: "nearest" });
      }
    }
  }
  get("translate").onclick = () => void submit("translate");
  target.onchange = engine.onchange = () => { edit(); void submit("translate"); };
  source.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit("translate");
    }
  };
  root.querySelector("form")!.onsubmit = e => { e.preventDefault(); void submit("ask"); };
  question.onkeydown = e => {
    if (e.key !== "Enter" || e.isComposing || e.shiftKey) return;
    e.preventDefault();
    void submit("ask");
  };
  work.update = () => { question.value = work.question; update(); };
  update();
  return () => { work.update = undefined; };
}
