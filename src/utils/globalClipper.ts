/**
 * [INPUT]: depends on Clipboard, Notifications, signal from "nsh", sipApi from "../api/client", trackClientActivity from "../store/activity", showGlobalFeedback from "../store/globalHud", classifyClipboardUrl from "./format", and formatGlobalShortcutLabel from "./globalShortcuts"
 * [OUTPUT]: exports DEFAULT_GLOBAL_CLIP_SHORTCUT, globalClipBusy, formatShortcutLabel, triggerGlobalClipboardClip, and triggerGlobalClipboardOpen
 * [POS]: Jot-style clipboard clipper & instant-reader actions invoked by system-wide global shortcuts (⌥⌘O silent clip / optional openClipboard) with floating desktop HUD + in-app toast feedback on every branch
 * [PROTOCOL]: Update this header on change, then check ../GEMINI.md
 */
import { Clipboard, Notifications, signal } from "nsh";
import { sipApi } from "../api/client";
import { trackClientActivity } from "../store/activity";
import { showGlobalFeedback } from "../store/globalHud";
import { classifyClipboardUrl, type ClassifiedClipboardUrl } from "./format";
import { formatGlobalShortcutLabel } from "./globalShortcuts";

export const DEFAULT_GLOBAL_CLIP_SHORTCUT = "alt+mod+o";

export const globalClipBusy = signal(false);

let lastClipText = "";
let lastClipAt = 0;

export type ClipUrlFolderResult = Awaited<ReturnType<typeof sipApi.clipUrlToFolder>>;

export interface GlobalClipHandlers {
  notify: (msg: string, tone?: "info" | "error") => void;
  saveSnippet: (text: string) => Promise<void>;
  subscribeMediaUrl: (url: string) => Promise<void>;
  onClippedResult?: (res: ClipUrlFolderResult) => void;
  onClippedFolderReady?: () => Promise<void>;
}

export interface GlobalOpenClipboardHandlers {
  notify: (msg: string, tone?: "info" | "error") => void;
  focusWindow: () => void;
  routeClipboardHit: (hit: ClassifiedClipboardUrl) => void;
  openRawUrl: (url: string) => void;
}

export function formatShortcutLabel(shortcut: string): string {
  return formatGlobalShortcutLabel(shortcut);
}

function shortHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url.length > 42 ? `${url.slice(0, 42)}…` : url;
  }
}

async function sendSilentSystemNotice(title: string, body: string) {
  try {
    const perm = await Notifications.permission();
    if (perm === "granted") {
      await Notifications.show({ id: `sip-clip-${Date.now()}`, title, body });
    }
  } catch {
    // Ignore when system notifications are unavailable
  }
}

export async function triggerGlobalClipboardClip(handlers: GlobalClipHandlers): Promise<boolean> {
  if (globalClipBusy()) {
    showGlobalFeedback({
      tone: "info",
      title: "正在处理上一条剪藏",
      detail: "请稍候片刻",
    });
    return false;
  }

  let raw = "";
  try {
    raw = (await Clipboard.readText()).trim();
  } catch {
    showGlobalFeedback({
      tone: "error",
      title: "无法读取系统剪贴板",
      detail: "请检查系统剪贴板权限",
    });
    return false;
  }

  if (!raw) {
    showGlobalFeedback({
      tone: "info",
      title: "剪贴板为空",
      detail: "先复制任意链接或段落再按快捷键",
    });
    return false;
  }

  const preview = raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
  const now = Date.now();
  if (raw === lastClipText && now - lastClipAt < 2500) {
    showGlobalFeedback({
      tone: "info",
      title: "刚刚已剪藏过此内容",
      detail: preview,
    });
    return false;
  }
  lastClipText = raw;
  lastClipAt = now;

  globalClipBusy.set(true);
  const hit = classifyClipboardUrl(raw);
  const isBareUrl = /^https?:\/\/\S+$/i.test(raw);
  const targetUrl = hit?.url ?? (isBareUrl ? raw : null);

  if (hit?.kind === "media" && targetUrl) {
    const host = shortHost(targetUrl);
    showGlobalFeedback({
      tone: "loading",
      title: "正在后台收藏音视频…",
      detail: host,
    });
    try {
      await trackClientActivity(
        {
          id: `clip-media-${Date.now()}`,
          kind: "sync",
          title: "快捷收藏音视频",
          runningMessage: targetUrl,
          doneMessage: "已收入音视频列表",
        },
        async () => {
          await handlers.subscribeMediaUrl(targetUrl);
        }
      );
      showGlobalFeedback({
        tone: "success",
        title: "已收入 Sip · 音视频",
        detail: host,
        inAppMessage: "已后台收入音视频到 Sip",
      });
      await sendSilentSystemNotice("已收入 Sip · 音视频", targetUrl);
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      showGlobalFeedback({
        tone: "error",
        title: "音视频收藏失败",
        detail: msg || host,
      });
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  if (targetUrl) {
    const host = shortHost(targetUrl);
    showGlobalFeedback({
      tone: "loading",
      title: "正在静默剪藏…",
      detail: host,
    });
    try {
      const res = await trackClientActivity(
        {
          id: `clip-web-${Date.now()}`,
          kind: "sync",
          title: "快捷抓取网页全文",
          runningMessage: targetUrl,
          doneMessage: "已收入本地剪藏",
        },
        async () => sipApi.clipUrlToFolder(targetUrl)
      );
      const title = res?.title?.trim() || host;
      handlers.onClippedResult?.(res);
      showGlobalFeedback({
        tone: "success",
        title: "已收入 Sip 剪藏",
        detail: title,
        inAppMessage: `已收入「${title}」，抽空在剪藏细品`,
      });
      await sendSilentSystemNotice("已收入 Sip 剪藏", title);
      if (handlers.onClippedFolderReady) {
        void handlers.onClippedFolderReady();
      }
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      showGlobalFeedback({
        tone: "error",
        title: "剪藏失败",
        detail: msg || host,
      });
      await sendSilentSystemNotice("Sip 抓取受限", msg || targetUrl);
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  // Plain text snippet → save directly as a quick highlight/thought
  if (raw.length >= 4) {
    try {
      await handlers.saveSnippet(raw);
      showGlobalFeedback({
        tone: "success",
        title: "已收入随手闪念",
        detail: preview,
        inAppMessage: "已收入随手闪念到金句本",
      });
      await sendSilentSystemNotice("已收入 Sip 金句本", preview);
      return true;
    } catch (e) {
      showGlobalFeedback({
        tone: "error",
        title: "保存闪念失败",
        detail: String(e).replace(/^Error:\s*/i, ""),
      });
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  showGlobalFeedback({
    tone: "info",
    title: "未识别到可剪藏内容",
    detail: "请复制链接或 4 字以上文本",
  });
  globalClipBusy.set(false);
  return false;
}

export async function triggerGlobalClipboardOpen(
  handlers: GlobalOpenClipboardHandlers
): Promise<boolean> {
  let raw = "";
  try {
    raw = (await Clipboard.readText()).trim();
  } catch {
    showGlobalFeedback({
      tone: "error",
      title: "无法读取系统剪贴板",
      detail: "请检查系统剪贴板权限",
    });
    return false;
  }

  if (!raw) {
    showGlobalFeedback({
      tone: "info",
      title: "剪贴板为空",
      detail: "先复制文章、推文或视频链接再按快捷键",
    });
    return false;
  }

  const hit = classifyClipboardUrl(raw);
  if (hit) {
    handlers.focusWindow();
    handlers.notify("正在打开剪贴板链接…");
    handlers.routeClipboardHit(hit);
    return true;
  }

  if (/^https?:\/\/\S+$/i.test(raw)) {
    handlers.focusWindow();
    handlers.notify("正在打开剪贴板链接…");
    handlers.openRawUrl(raw);
    return true;
  }

  showGlobalFeedback({
    tone: "info",
    title: "剪贴板中未检测到链接",
    detail: "先复制文章、推文或视频链接再按快捷键",
  });
  return false;
}
