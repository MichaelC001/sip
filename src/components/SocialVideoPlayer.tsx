/**
 * [INPUT]: depends on effect/Image/openUrl/signal/Text/Video/View/WebView from "nsh", Icons (ExternalLink, Globe, Ico, Maximize2, Play), SipSpinner from ./SipArt, sipApi from ../api/client, SocialVideoMeta from "../types", lightboxActive from "../store/appStore", MAC_SAFARI_UA and resolveSocialMediaUrl from "../utils/socialMeta", showVideoContextMenu from "../utils/mediaContextMenu", and MediaLightbox from "./MediaLightbox"
 * [OUTPUT]: exports SocialVideoPlayer component for inline social video & GIF playback with on-demand Jike/Weibo video URL resolution/refresh, fullscreen zoom, zero-clutter native right-click download/copy menu, and seamless Safari WKWebView fallback across ArticleReader and SocialStreamView
 * [POS]: Shared inline video player component supporting direct X/Bluesky streaming, proxy MP4/HLS URLs, on-demand Jike mediaMeta/interactive & Weibo statuses/show refresh, poster previews, fullscreen lightbox playback, and WKWebView/browser fallback
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, openUrl, signal, Text, Video, View, WebView } from "nsh";
import { sipApi } from "../api/client";
import { lightboxActive } from "../store/appStore";
import type { SocialVideoMeta } from "../types";
import { showVideoContextMenu } from "../utils/mediaContextMenu";
import { MAC_SAFARI_UA, resolveSocialMediaUrl } from "../utils/socialMeta";
import { ExternalLink, Globe, Ico, Maximize2, Play } from "./Icons";
import { MediaLightbox } from "./MediaLightbox";
import { SipSpinner } from "./SipArt";

function formatDurationBadge(sec?: number | null, isGif?: boolean): string {
  if (isGif) return "GIF";
  if (!sec || sec <= 0 || !Number.isFinite(sec)) return "视频";
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function SocialVideoPlayer(props: {
  video: SocialVideoMeta;
  compact?: boolean;
  onOpenOrigin?: () => void;
  originUrl?: string | null;
  title?: string;
}) {
  const playing = signal(false);
  const failed = signal(false);
  const webFallback = signal(false);
  const webError = signal(false);
  const fullscreen = signal(false);
  const resolvedOverride = signal<string | null>(null);
  const resolving = signal(false);
  const retriedRefresh = signal(false);

  // Reset player state when switching to a different post/video
  effect(() => {
    const _u = props.video.url;
    playing.set(false);
    failed.set(false);
    webFallback.set(false);
    webError.set(false);
    fullscreen.set(false);
    resolvedOverride.set(null);
    resolving.set(false);
    retriedRefresh.set(false);
  });

  // Synchronize global lightboxActive lifecycle strictly with fullscreen state and unmount cleanup
  effect(() => {
    if (!fullscreen()) return;
    lightboxActive.set(true);
    return () => {
      lightboxActive.set(false);
    };
  });

  const videoUrl = () => {
    const raw = resolvedOverride() ?? props.video.url;
    return resolveSocialMediaUrl(raw, "video");
  };
  const posterUrl = () => (props.video.poster ? resolveSocialMediaUrl(props.video.poster, "image") : "");

  const isJikeVideoContext = () =>
    props.video.url.startsWith("jike-video://") ||
    Boolean(props.originUrl && props.originUrl.includes("okjike.com/originalPost")) ||
    props.video.url.includes("ruguoapp") ||
    props.video.url.includes("jike") ||
    props.video.url.includes("jellow");

  const isWeiboVideoContext = () =>
    props.video.url.includes("weibocdn.com") ||
    props.video.url.includes("sinaimg.cn") ||
    props.video.url.includes("miaopai.com") ||
    Boolean(props.originUrl && (props.originUrl.includes("weibo.com") || props.originUrl.includes("m.weibo.cn")));

  async function ensureResolvedForPlay(): Promise<boolean> {
    const current = resolvedOverride() ?? props.video.url;
    if (!current.startsWith("jike-video://")) return true;
    if (resolving()) return false;
    resolving.set(true);
    try {
      const res = await sipApi.resolveJikeVideo(current);
      if (res?.url) {
        resolvedOverride.set(res.url);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      resolving.set(false);
    }
  }

  function triggerVideoFallback() {
    failed.set(true);
    if (/^https?:\/\//i.test(fallbackHref()) && !webError()) {
      webFallback.set(true);
    }
  }

  async function handleStartPlay() {
    if (resolving()) return;
    const ok = await ensureResolvedForPlay();
    if (ok) {
      playing.set(true);
    } else if (/^https?:\/\//i.test(props.originUrl || "")) {
      failed.set(true);
      webFallback.set(true);
      playing.set(true);
    } else {
      failed.set(true);
      playing.set(true);
    }
  }

  async function handleOpenFullscreen() {
    if (resolving()) return;
    await ensureResolvedForPlay();
    playing.set(false);
    fullscreen.set(true);
    lightboxActive.set(true);
  }

  const ratioHeight = () => {
    const maxH = props.compact ? 260 : 380;
    const minH = props.compact ? 170 : 220;
    const w = props.video.width ?? 0;
    const h = props.video.height ?? 0;
    if (w > 0 && h > 0) {
      const targetW = props.compact ? 420 : 620;
      const scaled = Math.round((h / w) * targetW);
      return Math.max(minH, Math.min(maxH, scaled));
    }
    return props.compact ? 220 : 300;
  };

  const fallbackHref = () => props.originUrl || props.video.url;

  function openVideoMenu(pos?: { x: number; y: number }) {
    showVideoContextMenu(
      {
        url: resolvedOverride() ?? props.video.url,
        isGif: props.video.isGif,
        title: props.title,
        originUrl: props.originUrl,
        onFullscreen: () => void handleOpenFullscreen(),
      },
      pos
    );
  }

  return (
    <View
      testID="social-video-card"
      onContextMenu={(e) => openVideoMenu(e.pagePosition)}
      class="w-full rounded-xl overflow-hidden border border-[#E6E3DB] dark:border-[#2E2D2A] bg-[#141413]"
      style={{ height: ratioHeight() }}
    >
      <If
        when={!playing()}
        else={
          <If
            when={!failed()}
            else={
              <If
                when={!webFallback()}
                else={
                  <View class="relative w-full h-full bg-[#141413]">
                    <WebView
                      src={fallbackHref()}
                      userAgent={MAC_SAFARI_UA}
                      class="w-full h-full"
                      onError={() => {
                        webError.set(true);
                        webFallback.set(false);
                      }}
                    />
                    <View
                      class="flex-row items-center gap-1.5"
                      style={{
                        position: "absolute",
                        top: 10,
                        right: 10,
                      }}
                    >
                      <View
                        class="flex-row items-center gap-1 rounded-full border border-white/20 px-2.5 py-1"
                        style={{ backgroundColor: "rgba(20, 19, 17, 0.78)" }}
                      >
                        <Ico icon={Globe} size={11} class="text-[#FFA45C]" />
                        <Text class="text-[11px] font-medium text-white">网页播放</Text>
                      </View>
                      <View
                        onPress={() => {
                          const target = fallbackHref();
                          if (props.onOpenOrigin) props.onOpenOrigin();
                          else if (target) void openUrl(target);
                        }}
                        role="button"
                        style={{
                          cursor: "pointer",
                          backgroundColor: "rgba(20, 19, 17, 0.78)",
                        }}
                        class="flex-row items-center gap-1 rounded-full border border-white/20 px-2.5 py-1 hover:opacity-90 active:opacity-75"
                      >
                        <Ico icon={ExternalLink} size={11} class="text-white" />
                        <Text class="text-[11px] font-medium text-white">浏览器打开</Text>
                      </View>
                      <View
                        onPress={() => {
                          webFallback.set(false);
                          webError.set(false);
                          failed.set(false);
                          playing.set(false);
                        }}
                        role="button"
                        style={{
                          cursor: "pointer",
                          backgroundColor: "rgba(20, 19, 17, 0.78)",
                        }}
                        class="rounded-full border border-white/20 px-2.5 py-1 hover:opacity-90 active:opacity-75"
                      >
                        <Text class="text-[11px] font-medium text-white">返回封面</Text>
                      </View>
                    </View>
                  </View>
                }
              >
                <View class="w-full h-full items-center justify-center gap-2.5 bg-[#1B1A18] px-4">
                  <Text class="text-[12.5px] font-medium text-[#E5E1D8] text-center">
                    {webError() ? "网页视频加载受阻，可在外部浏览器观看" : "内嵌播放器暂无法解码该视频流"}
                  </Text>
                  <View class="flex-row flex-wrap items-center justify-center gap-2">
                    <View
                      testID="social-video-webview-btn"
                      onPress={() => {
                        webError.set(false);
                        webFallback.set(true);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-sip-dot hover:opacity-90 active:opacity-75 px-3 py-1.5"
                    >
                      <Ico icon={Globe} size={13} class="text-white" />
                      <Text class="text-[12px] font-medium text-white">应用内网页播放</Text>
                    </View>
                    <View
                      onPress={() => {
                        const target = fallbackHref();
                        if (props.onOpenOrigin) props.onOpenOrigin();
                        else if (target) void openUrl(target);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-white/12 hover:bg-white/18 active:opacity-75 px-2.5 py-1.5"
                    >
                      <Ico icon={ExternalLink} size={12.5} class="text-[#E5E1D8]" />
                      <Text class="text-[12px] text-[#E5E1D8]">浏览器打开</Text>
                    </View>
                    <View
                      onPress={() => {
                        failed.set(false);
                        webError.set(false);
                        playing.set(false);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-lg bg-white/8 hover:bg-white/14 active:opacity-75 px-2.5 py-1.5"
                    >
                      <Text class="text-[12px] text-[#C5C0B6]">返回封面</Text>
                    </View>
                  </View>
                </View>
              </If>
            }
          >
            <View class="relative w-full h-full">
              <Video
                testID="social-video-native"
                src={videoUrl()}
                poster={posterUrl() || undefined}
                controls={true}
                paused={false}
                onContextMenu={(e) => openVideoMenu(e.pagePosition)}
                onError={() => {
                  if (isJikeVideoContext() && !retriedRefresh()) {
                    retriedRefresh.set(true);
                    const target = props.video.url.startsWith("jike-video://")
                      ? props.video.url
                      : props.originUrl || props.video.url;
                    void sipApi
                      .resolveJikeVideo(target)
                      .then((res) => {
                        if (res?.url) {
                          resolvedOverride.set(res.url);
                          failed.set(false);
                          return;
                        }
                        triggerVideoFallback();
                      })
                      .catch(() => triggerVideoFallback());
                    return;
                  }
                  if (isWeiboVideoContext() && !retriedRefresh() && props.originUrl) {
                    retriedRefresh.set(true);
                    void sipApi
                      .resolveWeiboVideo(props.originUrl)
                      .then((res) => {
                        if (res?.url) {
                          resolvedOverride.set(res.url);
                          failed.set(false);
                          return;
                        }
                        triggerVideoFallback();
                      })
                      .catch(() => triggerVideoFallback());
                    return;
                  }
                  triggerVideoFallback();
                }}
                class="w-full h-full"
              />
              <View
                testID="social-video-expand-btn"
                onPress={() => {
                  playing.set(false);
                  fullscreen.set(true);
                }}
                role="button"
                style={{
                  cursor: "pointer",
                  position: "absolute",
                  top: 10,
                  right: 10,
                  backgroundColor: "rgba(20, 19, 17, 0.72)",
                }}
                class="flex-row items-center gap-1 rounded-full border border-white/20 px-2.5 py-1 hover:opacity-90 active:opacity-75"
              >
                <Ico icon={Maximize2} size={11.5} class="text-white" />
                <Text class="text-[11px] font-medium text-white">放大</Text>
              </View>
            </View>
          </If>
        }
      >
        <View class="relative w-full h-full">
          <View
            testID="social-video-play-btn"
            onPress={() => void handleStartPlay()}
            role="button"
            style={{ cursor: resolving() ? "wait" : "pointer" }}
            class="w-full h-full items-center justify-center relative active:opacity-90"
          >
            <If when={Boolean(posterUrl())}>
              <Image
                src={posterUrl()}
                class="w-full h-full object-cover"
                style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
              />
            </If>
            <View
              class="w-full h-full items-center justify-center"
              style={{ backgroundColor: "rgba(18, 17, 15, 0.28)" }}
            >
              <View
                class="rounded-full items-center justify-center border border-white/25"
                style={{
                  width: props.compact ? 46 : 56,
                  height: props.compact ? 46 : 56,
                  backgroundColor: "rgba(24, 23, 21, 0.72)",
                }}
              >
                <If
                  when={resolving()}
                  else={<Ico icon={Play} size={props.compact ? 20 : 24} class="text-white" />}
                >
                  <SipSpinner size={props.compact ? 18 : 22} color="#FFFFFF" />
                </If>
              </View>
              <View
                class="rounded-md px-2 py-0.5 border border-white/15"
                style={{
                  position: "absolute",
                  right: 10,
                  bottom: 10,
                  backgroundColor: "rgba(20, 19, 17, 0.78)",
                }}
              >
                <Text
                  class="text-[11px] font-medium text-[#F5F4F0]"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {resolving()
                    ? "解析视频中…"
                    : formatDurationBadge(
                        props.video.durationSec ??
                          (props.video.durationMs ? props.video.durationMs / 1000 : null),
                        props.video.isGif
                      )}
                </Text>
              </View>
            </View>
          </View>
          <View
            testID="social-video-expand-btn"
            onPress={() => void handleOpenFullscreen()}
            role="button"
            style={{
              cursor: "pointer",
              position: "absolute",
              top: 10,
              right: 10,
              backgroundColor: "rgba(20, 19, 17, 0.72)",
            }}
            class="flex-row items-center gap-1 rounded-full border border-white/20 px-2.5 py-1 hover:opacity-90 active:opacity-75"
          >
            <Ico icon={Maximize2} size={11.5} class="text-white" />
            <Text class="text-[11px] font-medium text-white">放大</Text>
          </View>
        </View>
      </If>
      <MediaLightbox
        open={() => fullscreen()}
        video={() =>
          fullscreen()
            ? { ...props.video, url: resolvedOverride() ?? props.video.url }
            : null
        }
        originUrl={() => props.originUrl ?? null}
        title={() => props.title}
        onClose={() => {
          fullscreen.set(false);
          lightboxActive.set(false);
        }}
      />
    </View>
  );
}
