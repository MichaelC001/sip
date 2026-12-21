/**
 * [INPUT]: depends on Clipboard/colorScheme/effect/signal/Text/View/WebView/type WebViewRef from "nsh", sipApi (savePoster, saveArtifactHtml), appStore (aiArtifactModal, closeAiArtifactModal, notify, notifyFileSaved, sipSettings), bookStore (bookAppearance, bookServer), aiArtifacts (buildArtifactCanvasHtml), fonts (resolveBookWebFont), tokens (activeThemePalette), Icons, SipButton, SipDialog, SipTooltip
 * [OUTPUT]: exports AiArtifactModal fullscreen interactive WKWebView canvas for AI-generated mindmap, svg, and interactive html artifacts with zoom/pan/expand-collapse, podcast timestamp seeking, PNG/Clipboard export, and standalone HTML / OpenArtifacts export
 * [POS]: Mounted globally in SipShell alongside PosterModal and MediaLightbox; opened by AiArtifactCard from Article, Media, and Book AI Q&A
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Clipboard,
  colorScheme,
  effect,
  signal,
  Text,
  View,
  WebView,
  type WebViewRef,
} from "nsh";
import { sipApi } from "../api/client";
import {
  aiArtifactModal,
  closeAiArtifactModal,
  notify,
  notifyFileSaved,
  sipSettings,
} from "../store/appStore";
import { bookAppearance, bookServer } from "../store/bookStore";
import { buildArtifactCanvasHtml } from "../utils/aiArtifacts";
import { resolveBookWebFont } from "../utils/fonts";
import { activeThemePalette } from "../utils/tokens";
import {
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  Download,
  FileText,
  GitBranch,
  Ico,
  ImageIcon,
  Layers,
  Minus,
  Plus,
  RotateCcw,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";

export function AiArtifactModal() {
  let webViewRef: WebViewRef | null = null;
  const zoomPct = signal(100);
  const copiedSource = signal(false);
  const copyingPng = signal(false);
  const copiedPng = signal(false);
  const savingPng = signal(false);
  const savingHtml = signal(false);
  const savingOpenArt = signal(false);

  let exportTicket = 0;
  let pendingPngAction: {
    ticket: number;
    mode: "copy" | "save";
  } | null = null;

  const state = () => aiArtifactModal();
  const artifact = () => state()?.artifact ?? null;

  const canvasHtml = () => {
    const art = artifact();
    if (!art) return "";
    const pal = activeThemePalette();
    const isDark = colorScheme() === "dark";
    const baseUrl = bookServer()?.baseUrl;
    const fontFamily = sipSettings().fontFamily;
    const webFont = resolveBookWebFont(fontFamily, bookAppearance(), baseUrl);
    return buildArtifactCanvasHtml(art, pal, isDark, baseUrl, {
      fontFamily,
      ...webFont,
    });
  };

  effect(() => {
    const _art = artifact()?.id;
    zoomPct.set(100);
    copiedSource.set(false);
    copiedPng.set(false);
    copyingPng.set(false);
    savingPng.set(false);
    savingHtml.set(false);
    savingOpenArt.set(false);
    pendingPngAction = null;
  });

  function sendCmd(cmd: Record<string, unknown>) {
    if (!webViewRef) return;
    try {
      webViewRef.postMessage(JSON.stringify(cmd));
    } catch {
      // ignore
    }
  }

  function requestPng(mode: "copy" | "save") {
    const art = artifact();
    if (!art || art.kind === "html") return;
    if (copyingPng() || savingPng()) return;
    const ticket = ++exportTicket;
    pendingPngAction = { ticket, mode };
    if (mode === "copy") copyingPng.set(true);
    else savingPng.set(true);
    sendCmd({ type: "exportPng", ticket });
    setTimeout(() => {
      if (pendingPngAction?.ticket === ticket) {
        pendingPngAction = null;
        copyingPng.set(false);
        savingPng.set(false);
        notify("导出图片超时，请重试", "error");
      }
    }, 10000);
  }

  async function handleWebMessage(raw: string) {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "zoom" && typeof msg.scale === "number") {
      zoomPct.set(msg.scale);
      return;
    }
    if (msg.type === "seek" && typeof msg.seconds === "number") {
      const seek = state()?.onSeekSeconds;
      if (seek) {
        seek(msg.seconds);
        notify(`已跳转到 ${msg.label || `${msg.seconds}s`}`);
      }
      return;
    }
    if (msg.type === "png" && pendingPngAction && msg.ticket === pendingPngAction.ticket) {
      const mode = pendingPngAction.mode;
      pendingPngAction = null;
      const dataUri = String(msg.dataUri || "");
      try {
        if (mode === "copy") {
          await Clipboard.writeImage(dataUri);
          copiedPng.set(true);
          notify("已复制高清图片到剪贴板");
          setTimeout(() => copiedPng.set(false), 1800);
        } else {
          const saved = await sipApi.savePoster(dataUri);
          notifyFileSaved("导图已保存至 " + saved.filePath, saved.filePath);
        }
      } catch (err) {
        notify("处理图片失败：" + String(err), "error");
      } finally {
        copyingPng.set(false);
        savingPng.set(false);
      }
      return;
    }
    if (msg.type === "error" && pendingPngAction && msg.ticket === pendingPngAction.ticket) {
      pendingPngAction = null;
      copyingPng.set(false);
      savingPng.set(false);
      notify(String(msg.message || "导出失败"), "error");
    }
  }

  async function copySource() {
    const art = artifact();
    if (!art) return;
    try {
      await Clipboard.writeText(art.code);
      copiedSource.set(true);
      setTimeout(() => copiedSource.set(false), 1600);
    } catch {
      notify("复制失败", "error");
    }
  }

  async function exportHtmlFile(toOpenArtifacts: boolean) {
    const art = artifact();
    if (!art) return;
    if (toOpenArtifacts ? savingOpenArt() : savingHtml()) return;
    if (toOpenArtifacts) savingOpenArt.set(true);
    else savingHtml.set(true);
    try {
      const html = canvasHtml();
      const res = await sipApi.saveArtifactHtml({
        title: art.title,
        html,
        toOpenArtifacts,
      });
      notifyFileSaved(
        toOpenArtifacts
          ? "已保存到 OpenArtifacts：" + res.filePath
          : "HTML 图解已保存至 " + res.filePath,
        res.filePath
      );
    } catch (err) {
      notify("导出 HTML 失败：" + String(err), "error");
    } finally {
      savingHtml.set(false);
      savingOpenArt.set(false);
    }
  }

  const kindTitle = () => {
    const k = artifact()?.kind;
    if (k === "mindmap") return "思维导图";
    if (k === "mermaid") return "Mermaid 图表";
    if (k === "infographic") return "矢量信息图";
    if (k === "svg") return "矢量图解";
    return "交互图解";
  };

  const kindIcon = () => {
    const k = artifact()?.kind;
    if (k === "mindmap" || k === "mermaid") return GitBranch;
    if (k === "svg" || k === "infographic") return Layers;
    return Code2;
  };

  return (
    <SipDialog
      open={Boolean(artifact())}
      onClose={closeAiArtifactModal}
      title={`${kindTitle()} · ${artifact()?.title ?? ""}`}
      testID="ai-artifact-modal"
      closeTestID="ai-artifact-modal-close"
      backdropTone="dark"
      width={1120}
      height={740}
      maxWidth="95%"
      maxHeight="92%"
      bodyClass="flex-1 min-h-0 flex-col"
      footerLeft={
        <View class="flex-row items-center gap-1.5">
          <If when={artifact()?.kind !== "html"}>
            <View
              role="button"
              onPress={() => sendCmd({ type: "zoomOut" })}
              style={{ cursor: "pointer" }}
              class="h-7 w-7 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
            >
              <SipTooltip label="缩小" placement="top" />
              <Ico icon={Minus} size={13} class="text-foreground" />
            </View>
            <Text class="text-[11.5px] tabular-nums text-muted-foreground px-1">
              {zoomPct()}%
            </Text>
            <View
              role="button"
              onPress={() => sendCmd({ type: "zoomIn" })}
              style={{ cursor: "pointer" }}
              class="h-7 w-7 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
            >
              <SipTooltip label="放大" placement="top" />
              <Ico icon={Plus} size={13} class="text-foreground" />
            </View>
            <View
              role="button"
              onPress={() => sendCmd({ type: "fit" })}
              style={{ cursor: "pointer" }}
              class="h-7 px-2 rounded-lg border border-border bg-card flex-row items-center gap-1 hover:bg-accent active:opacity-75"
            >
              <SipTooltip label="适配画布（双击画布也可重置）" placement="top" />
              <Ico icon={RotateCcw} size={12} class="text-muted-foreground" />
              <Text class="text-[11px] text-muted-foreground">适配</Text>
            </View>
          </If>

          <If when={artifact()?.kind === "mindmap"}>
            <View
              role="button"
              onPress={() => sendCmd({ type: "expandAll" })}
              style={{ cursor: "pointer" }}
              class="h-7 px-2 rounded-lg border border-border bg-card flex-row items-center gap-1 hover:bg-accent active:opacity-75"
            >
              <SipTooltip label="展开全部节点" placement="top" />
              <Ico icon={ChevronsUpDown} size={12} class="text-muted-foreground" />
              <Text class="text-[11px] text-muted-foreground">全部展开</Text>
            </View>
            <View
              role="button"
              onPress={() => sendCmd({ type: "collapseLeaves" })}
              style={{ cursor: "pointer" }}
              class="h-7 px-2 rounded-lg border border-border bg-card flex-row items-center gap-1 hover:bg-accent active:opacity-75"
            >
              <SipTooltip label="仅保留主干与一级分支" placement="top" />
              <Ico icon={ChevronsDownUp} size={12} class="text-muted-foreground" />
              <Text class="text-[11px] text-muted-foreground">收起末级</Text>
            </View>
          </If>

          <If when={artifact()?.kind === "html"}>
            <View class="flex-row items-center gap-1.5">
              <Ico icon={kindIcon()} size={13} class="text-muted-foreground" />
              <Text class="text-[11.5px] text-muted-foreground">
                本地沙盒交互画布 · 支持导出独立 HTML 或同步到 OpenArtifacts
              </Text>
            </View>
          </If>
        </View>
      }
      footerRight={
        <View class="flex-row items-center gap-2">
          <SipButton
            label={
              copiedSource()
                ? "已复制"
                : artifact()?.kind === "mindmap"
                  ? "复制大纲"
                  : "复制源码"
            }
            icon={copiedSource() ? Check : Copy}
            size="sm"
            variant="secondary"
            onPress={() => void copySource()}
          />
          <If when={artifact()?.kind !== "html"}>
            <SipButton
              label={copiedPng() ? "已复制图片" : copyingPng() ? "生成中…" : "复制图片"}
              icon={copiedPng() ? Check : ImageIcon}
              size="sm"
              variant="secondary"
              disabled={() => copyingPng() || savingPng()}
              onPress={() => requestPng("copy")}
            />
            <SipButton
              label={savingPng() ? "保存中…" : "保存 PNG"}
              icon={Download}
              size="sm"
              variant="primary"
              disabled={() => copyingPng() || savingPng()}
              onPress={() => requestPng("save")}
            />
          </If>
          <SipButton
            label={savingHtml() ? "导出中…" : "导出 HTML"}
            icon={FileText}
            size="sm"
            variant={artifact()?.kind === "html" ? "primary" : "secondary"}
            disabled={() => savingHtml() || savingOpenArt()}
            onPress={() => void exportHtmlFile(false)}
          />
          <SipButton
            label={savingOpenArt() ? "保存中…" : "OpenArtifacts"}
            icon={Code2}
            size="sm"
            variant="secondary"
            tooltip="保存到用户目录下的 OpenArtifacts 文件夹，供 Open Artifacts 协作与发布"
            disabled={() => savingHtml() || savingOpenArt()}
            onPress={() => void exportHtmlFile(true)}
          />
        </View>
      }
    >
      <View class="flex-1 min-h-0 bg-background">
        <If when={Boolean(canvasHtml())}>
          <WebView
            testID="ai-artifact-webview"
            ref={(r) => {
              webViewRef = r;
            }}
            html={canvasHtml()}
            onMessage={(e) => void handleWebMessage(e.data)}
            class="w-full h-full"
          />
        </If>
      </View>
    </SipDialog>
  );
}
