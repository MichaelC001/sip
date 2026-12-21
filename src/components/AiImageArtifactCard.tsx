/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。SIP_ACCENT from "../utils/tokens", nsh primitives (Clipboard, Image, Text, View, signal), sipApi, appStore (notify), imageArtifacts (AiImageArtifactData, IMAGE_ASPECT_RATIOS, ImageAspectRatio, getImageStylePreset), showImageContextMenu from "../utils/mediaContextMenu", Icons, SipSpinner, SipTooltip
 * [OUTPUT]: exports AiImageArtifactCard (inline generated-image card with click-to-lightbox preview, one-click aspect-ratio re-draw pills, Finder reveal, path copy, and turn-into-video handoff), ImageGenProgressBar (non-blocking background drawing status bar), and ImageGenErrorCard (inline retry/dismiss card)
 * [POS]: Image artifact presentation component mounted inside AiArtifactCard and AI chat panels across Article, Media, and Book readers
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { desktopFiles, localFilePath } from "../utils/desktopFiles";
import { Clipboard, Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, openAiProviderSettings } from "../store/appStore";
import { classifyAiError } from "../utils/aiErrorAction";
import { showImageContextMenu } from "../utils/mediaContextMenu";
import {
  getImageStylePreset,
  IMAGE_ASPECT_RATIOS,
  type AiImageArtifactData,
  type ImageAspectRatio,
} from "../utils/imageArtifacts";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Check,
  Clapperboard,
  Copy,
  FolderOpen,
  Ico,
  ImageIcon,
  Maximize2,
  RefreshCw,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export interface AiImageArtifactCardProps {
  image: () => AiImageArtifactData;
  onImagePress?: (event: { image: { src: string } }) => void;
  onRedrawWithRatio?: (image: AiImageArtifactData, nextRatio: ImageAspectRatio) => void;
  onTurnIntoVideo?: (image: AiImageArtifactData) => void;
}

function ratioToNumeric(ratio: ImageAspectRatio): number {
  if (ratio === "16:9") return 16 / 9;
  if (ratio === "9:16") return 9 / 16;
  if (ratio === "3:4") return 3 / 4;
  if (ratio === "4:3") return 4 / 3;
  return 1;
}

export function AiImageArtifactCard(props: AiImageArtifactCardProps) {
  const boxWidth = signal(340);
  const aspect = signal(ratioToNumeric(props.image().aspectRatio));
  const copiedPath = signal(false);

  const imgHeight = () => {
    const w = Math.max(160, boxWidth());
    const a = aspect();
    if (!Number.isFinite(a) || a <= 0) return 260;
    return Math.max(150, Math.min(460, Math.round(w / a)));
  };

  const styleLabel = () => {
    const st = props.image().style;
    if (!st || st === "auto") return "";
    return getImageStylePreset(st).label;
  };

  async function handleReveal() {
    const img = props.image();
    const target = img.path || img.fileUrl;
    if (!target) return;
    try {
      await sipApi.revealChatVideo(target);
    } catch (e) {
      notify(`打开所在目录失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    }
  }

  function handleCopyPath() {
    const img = props.image();
    const p = img.path || localFilePath(img.fileUrl);
    if (!p) return;
    void Clipboard.write({ text: p });
    copiedPath.set(true);
    notify("已复制图片本地路径");
    setTimeout(() => copiedPath.set(false), 1600);
  }

  function openLightbox() {
    props.onImagePress?.({ image: { src: props.image().fileUrl } });
  }

  return (
    <View class="rounded-xl border border-border/80 bg-card overflow-hidden my-1">
      {/* Header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2 border-b border-border/50 bg-secondary/25">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Ico icon={ImageIcon} size={13} class={SIP_ACCENT.icon} />
          <Text class="text-[12px] font-semibold text-foreground line-clamp-1">
            {props.image().title || "AI 生成图解"}
          </Text>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <View class="px-1.5 py-0.5 rounded bg-secondary/70">
            <Text class="text-[10px] font-medium text-foreground">
              {props.image().aspectRatio}
            </Text>
          </View>
          <If when={Boolean(styleLabel())}>
            <View class="px-1.5 py-0.5 rounded bg-secondary/70">
              <Text class="text-[10px] text-muted-foreground">{styleLabel()}</Text>
            </View>
          </If>
        </View>
      </View>

      {/* Clickable full-bleed preview */}
      <View
        onLayout={(e) => {
          if (e.bounds.size.width > 80) boxWidth.set(Math.floor(e.bounds.size.width));
        }}
        onPress={openLightbox}
        onContextMenu={(e) => {
          const img = props.image();
          showImageContextMenu(
            {
              src: img.path || img.fileUrl,
              title: img.title || "AI 生成图解",
              onZoom: openLightbox,
            },
            e.pagePosition
          );
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class="w-full bg-muted/35 items-center justify-center active:opacity-90"
      >
        <Image
          src={props.image().fileUrl}
          onLoad={(e) => {
            if (e.size.width > 0 && e.size.height > 0) {
              aspect.set(e.size.width / e.size.height);
            }
          }}
          style={{ width: boxWidth(), height: imgHeight() }}
          class="object-contain"
        />
      </View>

      {/* Quick aspect-ratio re-draw strip + utility actions */}
      <View class="px-2.5 py-2 border-t border-border/50 bg-card gap-2">
        <If when={Boolean(props.onRedrawWithRatio)}>
          <View class="flex-row items-center justify-between gap-1.5 flex-wrap">
            <View class="flex-row items-center gap-1">
              <Ico icon={RefreshCw} size={10.5} class="text-muted-foreground" />
              <Text class="text-[10.5px] text-muted-foreground">换比例重画</Text>
            </View>
            <View class="flex-row items-center gap-1 flex-wrap">
              <Each of={[...IMAGE_ASPECT_RATIOS]}>
                {(spec) => {
                  const isCurrent = () => props.image().aspectRatio === spec().id;
                  return (
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => props.onRedrawWithRatio?.(props.image(), spec().id)}
                      class={
                        isCurrent()
                          ? "flex-row items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-1.5 py-0.5 active:opacity-75"
                          : "flex-row items-center gap-1 rounded-md border border-border/70 bg-secondary/40 hover:bg-secondary/80 px-1.5 py-0.5 active:opacity-75"
                      }
                    >
                      <SipTooltip
                        label={() =>
                          isCurrent()
                            ? `按 ${spec().label}（${spec().hint}）再画一张`
                            : `一键切换为 ${spec().label}（${spec().hint}）重画`
                        }
                      />
                      <View
                        class={
                          isCurrent()
                            ? "rounded-[2px] border border-primary"
                            : "rounded-[2px] border border-muted-foreground/70"
                        }
                        style={{ width: Math.max(7, Math.round(spec().boxW * 0.75)), height: Math.max(7, Math.round(spec().boxH * 0.75)) }}
                      />
                      <Text
                        class={
                          isCurrent()
                            ? "text-[10px] font-semibold text-foreground"
                            : "text-[10px] text-muted-foreground"
                        }
                      >
                        {spec().shortLabel}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        <View class="flex-row items-center justify-between gap-1.5 flex-wrap">
          <View class="flex-row items-center gap-1 flex-wrap">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={openLightbox}
              class="flex-row items-center gap-1 rounded-md border border-border/70 bg-secondary/40 hover:bg-secondary/80 px-2 py-1 active:opacity-75"
            >
              <Ico icon={Maximize2} size={11} class="text-muted-foreground" />
              <Text class="text-[10.5px] text-foreground">放大</Text>
            </View>

            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => void handleReveal()}
              class="flex-row items-center gap-1 rounded-md border border-border/70 bg-secondary/40 hover:bg-secondary/80 px-2 py-1 active:opacity-75"
            >
              <SipTooltip label={`${desktopFiles.reveal}原图文件`} />
              <Ico icon={FolderOpen} size={11} class="text-muted-foreground" />
              <Text class="text-[10.5px] text-foreground">定位</Text>
            </View>

            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={handleCopyPath}
              class="flex-row items-center gap-1 rounded-md border border-border/70 bg-secondary/40 hover:bg-secondary/80 px-2 py-1 active:opacity-75"
            >
              <Ico
                icon={copiedPath() ? Check : Copy}
                size={11}
                class={copiedPath() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
              />
              <Text class="text-[10.5px] text-foreground">
                {copiedPath() ? "已复制" : "路径"}
              </Text>
            </View>
          </View>

          <If when={Boolean(props.onTurnIntoVideo)}>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onTurnIntoVideo?.(props.image())}
              class="flex-row items-center gap-1 rounded-md border border-primary/35 bg-primary/10 hover:bg-primary/15 px-2 py-1 active:opacity-75"
            >
              <SipTooltip label="延续当前构图比例，生成配套讲解视频" />
              <Ico icon={Clapperboard} size={11} class={SIP_ACCENT.icon} />
              <Text class="text-[10.5px] font-medium text-foreground">做讲解视频</Text>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

export function ImageGenProgressBar(props: {
  message: () => string;
  aspectRatio: () => ImageAspectRatio;
}) {
  return (
    <View class="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 gap-1.5 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <SipSpinner size={12} color={SIP_ACCENT.mark} />
          <Text class="flex-1 min-w-0 text-[12px] font-medium text-foreground line-clamp-1">
            {props.message() || "正在后台生图…"}
          </Text>
        </View>
        <View class="px-1.5 py-0.5 rounded bg-secondary/70" style={{ flexShrink: 0 }}>
          <Text class="text-[10px] font-medium text-foreground">{props.aspectRatio()}</Text>
        </View>
      </View>
      <Text class="text-[10.5px] text-muted-foreground">
        后台生图中，可继续提问或切换其他内容，完成后自动回写本对话
      </Text>
    </View>
  );
}

export function ImageGenErrorCard(props: {
  message: () => string;
  onRetry: () => void;
  onDismiss: () => void;
  onOpenSettings?: (providerId?: string, subTab?: "engines" | "scenarios") => void;
}) {
  const guidance = () => classifyAiError(props.message());
  const openSettings = () => {
    const g = guidance();
    if (!g) return;
    if (props.onOpenSettings) props.onOpenSettings(g.providerId, g.subTab);
    else openAiProviderSettings(g.providerId, g.subTab);
  };
  return (
    <View class="rounded-xl border border-red-300/60 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/35 px-3 py-2.5 gap-2 my-1">
      <If
        when={Boolean(guidance())}
        else={
          <View class="flex-row items-center justify-between gap-2">
            <Text class="flex-1 min-w-0 text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
              {props.message()}
            </Text>
            <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
              <View
                testID="image-gen-error-retry"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => props.onRetry()}
                class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
              >
                <Text class="text-[11px] font-medium text-primary-foreground">重试</Text>
              </View>
              <View
                testID="image-gen-error-dismiss"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => props.onDismiss()}
                class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
              >
                <Text class="text-[11px] text-foreground">关闭</Text>
              </View>
            </View>
          </View>
        }
      >
        <View class="gap-2">
          <Text class="text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
            {props.message()}
          </Text>
          <View class="flex-row items-center justify-end gap-1.5">
            <View
              testID="image-gen-error-primary"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={openSettings}
              class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {guidance()?.label ?? "去配置模型"}
              </Text>
            </View>
            <View
              testID="image-gen-error-retry"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onRetry()}
              class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
            >
              <Text class="text-[11px] text-foreground">重试</Text>
            </View>
            <View
              testID="image-gen-error-dismiss"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onDismiss()}
              class="px-2 py-1 rounded-md hover:bg-secondary/70 active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">关闭</Text>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
