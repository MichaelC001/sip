/**
 * [INPUT]: 当前网页偏好、真实键盘事件和选区卡快照。
 * [OUTPUT]: 处理朗读与显示切换，向来源标签对应的侧栏交接一次选文。
 * [POS]: 正文只在内容脚本内短暂保留。唤醒消息不携带选文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { TranslationDraft } from "./companionTranslate.ts";

let pending: { url: string; draft: TranslationDraft } | undefined;
export function takeTranslation(url: string) {
  if (!pending || pending.url !== location.href || pending.url !== url) return;
  const value = pending.draft;
  pending = undefined;
  return value;
}

export async function openTranslation(draft: TranslationDraft) {
  const item = pending = { url: location.href, draft };
  setTimeout(() => { if (item === pending) pending = undefined; }, 12000);
  const result = await sendBgMessage<{ok: boolean; mode: string}>({
    type: "SIP_OPEN_COMPANION", translation: true,
  }).catch(() => null);
  if (result?.mode === "sidepanel" && pending === item) {
    // 已打开的侧栏没有加载事件。仅通知侧栏回到活动标签核对和读取。
    void sendBgMessage({ type: "TRANSLATION_AVAILABLE" }).catch(() => {});
  }
  if (!result?.ok && pending === item) pending = undefined;
  return !!result?.ok;
}

export function bindReadingShortcuts(active: () => boolean, actions: {
  page: () => boolean; speak: () => boolean; panel: () => void; captions: () => boolean;
}) {
  window.addEventListener("keydown", e => {
    if (!e.isTrusted || !e.altKey || e.metaKey || e.ctrlKey || e.defaultPrevented ||
        e.isComposing || e.keyCode === 229 || e.repeat || !active()) return;
    const node = e.composedPath()[0];
    if (node instanceof Element && ((node instanceof HTMLElement && node.isContentEditable) ||
        node.closest(".sip-ext-root, input, textarea, select, [role=textbox], [role=combobox]"))) return;
    const handled = e.shiftKey && e.code === "KeyM" ? actions.page()
      : !e.shiftKey && e.code === "KeyC" ? actions.captions()
      : e.shiftKey && e.code === "KeyR" ? actions.speak()
      : e.shiftKey && e.code === "KeyL" ? (actions.panel(), true) : false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}
