/**
 * [INPUT]: 来源标签的正文或字幕快照、离线列表和 Sip 回环客户端。
 * [OUTPUT]: 向独立扩展页交接一次性快照。只允许扩展页读取和重发离线记录。
 * [POS]: 后台检查消息来源。网页只可提交本页内容，不可取回其他页面的数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createOutbox, validateClip, validSource } from "./offlineClips.ts";
import { clipPage } from "./sipBridge.ts";
import { getBrowserRuntime, getStorageArea } from "./storage.ts";
import type { ClipDocument } from "./clipReceipt.ts";
import type { CaptionCue } from "./types.ts";

export interface ClipDraft {
  page: ClipDocument;
  rows?: CaptionCue[];
  localFile?: boolean;
}
type Sender = { url?: string; tab?: { id?: number; url?: string; incognito?: boolean } };
const drafts = new Map<string, ClipDraft>();
let queue: ReturnType<typeof createOutbox> | undefined;
function outbox() {
  const store = getStorageArea();
  if (!store) throw new Error("无法访问扩展存储");
  return queue ??= createOutbox(store, clipPage);
}

export function trustedPage(sender: Sender, name: string): boolean {
  if (!sender.url) return false;
  const url = new URL(sender.url);
  return url.protocol === location.protocol && url.host === location.host && url.pathname === "/" + name + ".html";
}

export async function deskMessage(msg: Record<string, unknown>, sender: Sender) {
  const desk = trustedPage(sender, "notebook");
  const popup = trustedPage(sender, "popup");
  const source = sender.tab?.url;
  const type = msg.type;
  const id = String(msg.id || "");
  if (type === "SIP_DESK_BEGIN") {
    const tabs = getBrowserRuntime()?.tabs;
    if (!tabs?.create) throw new Error("无法打开预览页");
    let draft: ClipDraft;
    if (popup && typeof msg.tabId === "number") {
      const snapshot = await tabs.sendMessage(msg.tabId, { type: "GET_CLIP_DRAFT", url: msg.url, notes: msg.notes === true }) as ClipDraft;
      if (!snapshot?.page || snapshot.page.url !== msg.url) throw new Error("页面已变化，请刷新原网页再试");
      draft = snapshot;
    } else {
      draft = msg.draft as ClipDraft;
      const local = popup && sender.url?.endsWith("/popup.html?files") && draft?.localFile;
      if (!local && (!source || !validSource(source) || draft?.page?.url !== source)) throw new Error("视频已切换，请重新选择字幕");
    }
    if (draft.rows && !draft.rows.length) throw new Error("尚未获取字幕，请先开启字幕或用本机语音转写");
    if (!draft.rows) validateClip(draft.page);
    const key = crypto.randomUUID();
    drafts.set(key, draft);
    setTimeout(() => drafts.delete(key), 60_000);
    try { await tabs.create({ url: new URL("notebook.html#" + key, location.href).href }); }
    catch { drafts.delete(key); throw new Error("无法打开预览，请重试"); }
    return { ok: true };
  }
  if (type === "SIP_DESK_PUT") {
    const page = msg.page as ClipDocument;
    if (!desk && (!source || source !== page?.url)) throw new Error("请在原页面暂存");
    if (sender.tab?.incognito) throw new Error("隐私窗口不保留离线记录");
    return { ok: true, queuedOffline: true, id: await outbox().put(page) };
  }
  if (type === "SIP_DESK_COUNT" && popup) return { count: (await outbox().list()).length };
  if (!desk) throw new Error("请从 Sip 剪藏页面操作");
  switch (type) {
    case "SIP_DESK_TAKE": {
      const draft = drafts.get(id);
      drafts.delete(id);
      if (!draft) throw new Error("预览已失效，请从原网页重新打开");
      return { ok: true, draft };
    }
    case "SIP_DESK_SAVE": {
      const page = msg.page as ClipDocument;
      validateClip(page);
      if (!page.markdown?.trim() || page.html) throw new Error("请检查预览正文");
      return clipPage(page);
    }
    case "SIP_DESK_LIST": return { ok: true, items: await outbox().list() };
    case "SIP_DESK_DELETE": await outbox().remove(id); return { ok: true };
    case "SIP_DESK_RETRY": return outbox().retry(id);
    default: throw new Error("不支持的剪藏操作");
  }
}
