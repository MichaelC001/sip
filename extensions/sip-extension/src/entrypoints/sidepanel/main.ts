/**
 * [INPUT]: Chrome 标签激活与导航事件，内容脚本提取当前网页。
 * [OUTPUT]: 侧栏随当前标签和同标签导航切换来源。
 * [POS]: Chrome 侧栏入口。核对标签和地址后把正文交给伴读会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { COMPANION_STYLES, mountCompanionBrainUI } from "../../lib/companionBrainUI.ts";
import { companionSourceKey } from "../../lib/companionSessions.ts";
import { getBrowserRuntime } from "../../lib/storage.ts";
import type { PageContext } from "../../lib/types.ts";

const style = document.createElement("style");
style.textContent = COMPANION_STYLES;
document.head.appendChild(style);

interface PanelTab {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
}

let panelWindow: number | undefined;
async function getActiveTabContext(): Promise<PageContext | null> {
  const tabsApi = getBrowserRuntime()?.tabs;
  if (!tabsApi) return null;
  const [tab]: PanelTab[] = await tabsApi.query({ active: true, currentWindow: true });
  if (typeof tab?.id !== "number") return null;
  const result = await tabsApi.sendMessage(tab.id, { type: "EXTRACT_PAGE_CONTEXT" })
    .catch(() => null) as PageContext | null;
  const [current]: PanelTab[] = await tabsApi.query({ active: true, currentWindow: true });
  if (current?.id !== tab.id) return null;
  panelWindow = current.windowId;
  const expected = current.url || tab.url;
  if (result?.url && (!expected || companionSourceKey(result.url) === companionSourceKey(expected))) {
    return result;
  }
  if (expected && /^https?:\/\//i.test(expected)) {
    return { url: expected, title: current.title || expected, text: "" };
  }
  return null;
}

const app = document.getElementById("app")!;
const controller = mountCompanionBrainUI({ root: app, getPageContext: getActiveTabContext });
const chromeTabs = (globalThis as {
  chrome?: {
    tabs?: {
      onActivated?: { addListener: (callback: (info: { windowId: number }) => void) => void };
      onUpdated?: {
        addListener: (callback: (
          id: number,
          change: { url?: string; status?: string },
          tab: { active?: boolean; windowId?: number },
        ) => void) => void;
      };
    };
  };
}).chrome?.tabs;

chromeTabs?.onActivated?.addListener(({ windowId }) => {
  if (panelWindow === undefined || panelWindow === windowId) void controller.refreshContext();
});
chromeTabs?.onUpdated?.addListener((_id, change, tab) => {
  if (tab.active && (panelWindow === undefined || panelWindow === tab.windowId)
    && (change.url !== undefined || change.status === "complete")) {
    void controller.refreshContext();
  }
});
