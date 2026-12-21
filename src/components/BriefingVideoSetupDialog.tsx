/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。briefingVideo 提供每日偏好。VideoChoice 显示新建与重绘共用的画风。
 * [OUTPUT]: 设置区滚动，确认按钮常驻。确认后提交本次画风、画幅、素材、音色和片尾。显示首镜与进度。
 * [POS]: 整期和单篇共用。切换目标或关窗清除单次选择。BriefingVideoDefaults 写入每日偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { toFileUrl } from "../utils/desktopFiles";
import { effect, Image, Scroll, signal, Text, Video, View } from "nsh";
import {
  briefingAssetsByDate,
  briefingVideoJobsByDate,
  briefingVideoPrefs,
  briefingVideoSetupOpen,
  briefingVideoSetupSingleId,
  cancelBriefingVideo,
  closeBriefingVideoSetup,
  launchBriefingVideo,
  saveBriefingVideoPrefs,
  videoStageShortLabel,
} from "../store/briefingVideo";
import type {
  BriefingPrewarmedImage,
  BriefingVideoFormat,
  DailyBriefingPayload,
} from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Ico,
  ImageIcon,
  PenLine,
  Play,
} from "./Icons";
import { BriefingVideoDefaults } from "./BriefingVideoDefaults";
import { BRIEFING_CHOICES, briefingPreset } from "./BriefingVideoStyles";
import { VideoChoice } from "./VideoChoices";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

interface BriefingVideoSetupDialogProps {
  briefing: () => DailyBriefingPayload | null;
}

const FORMAT_CARDS: ReadonlyArray<{
  id: BriefingVideoFormat;
  label: string;
  duration: string;
  ratio: "9:16" | "16:9";
  hint: string;
}> = [
  {
    id: "fast_vertical",
    label: "75s 竖屏速报",
    duration: "约 1:15",
    ratio: "9:16",
    hint: "视频号 / 小红书 / 抖音",
  },
  {
    id: "fast_landscape",
    label: "90s 横屏早报",
    duration: "约 1:30",
    ratio: "16:9",
    hint: "B 站 / YouTube / 大屏",
  },
  {
    id: "full_edition",
    label: "完整期刊导读",
    duration: "约 3 分钟",
    ratio: "16:9",
    hint: "精读 + 速览双章节编排",
  },
];

const ASPECT_OPTIONS: ReadonlyArray<{ id: "9:16" | "3:4" | "16:9" | "1:1"; label: string }> = [
  { id: "9:16", label: "9:16" },
  { id: "3:4", label: "3:4" },
  { id: "16:9", label: "16:9" },
  { id: "1:1", label: "1:1" },
];

const STAGE_STEPS = [
  { key: "director", label: "选材编导", threshold: 0.14 },
  { key: "audio", label: "补画配音", threshold: 0.34 },
  { key: "rendering", label: "原生渲染", threshold: 0.56 },
  { key: "review", label: "质检交付", threshold: 0.92 },
] as const;

export function BriefingVideoSetupDialog(props: BriefingVideoSetupDialogProps) {
  const selectedIds = signal<string[]>([]);
  const aiOverrideIds = signal<string[]>([]);
  const showAllBriefs = signal(false);
  const styleOverride = signal("");
  const currentStyle = () => styleOverride() || briefingVideoPrefs().visualStyle;
  const submitting = signal(false);
  const hostInput = signal("");
  const sloganInput = signal("");
  const voiceInput = signal("");

  const curBriefing = () => props.briefing();
  const singleId = () => briefingVideoSetupSingleId();
  const liveJob = () => {
    const b = curBriefing();
    if (!b) return null;
    const j = briefingVideoJobsByDate()[b.date];
    return j?.status === "running" ? j : null;
  };

  const cachedMap = (): Record<string, BriefingPrewarmedImage[]> => {
    const b = curBriefing();
    if (!b) return {};
    return briefingAssetsByDate()[b.date]?.items ?? {};
  };

  // 切换画幅和成片形态保留画风。换日期或文章时不沿用临时选择。
  let lastInitKey = "";
  let styleTarget = "";
  effect(() => {
    if (!briefingVideoSetupOpen()) {
      lastInitKey = "";
      styleTarget = "";
      styleOverride.set("");
      return;
    }
    const b = curBriefing();
    if (!b) return;
    const sid = singleId();
    const target = JSON.stringify([b.date, sid]);
    if (target !== styleTarget) {
      styleTarget = target;
      styleOverride.set("");
    }
    const key = target + briefingVideoPrefs().format;
    if (key === lastInitKey) return;
    lastInitKey = key;

    if (sid) {
      selectedIds.set([sid]);
    } else {
      const defaults = [
        ...b.deepReads.map((d) => d.id),
        ...b.briefs
          .slice(0, briefingVideoPrefs().format === "full_edition" ? b.briefs.length : 3)
          .map((q) => q.id),
      ];
      selectedIds.set(defaults);
    }
    aiOverrideIds.set([]);
    showAllBriefs.set(briefingVideoPrefs().format === "full_edition");
    hostInput.set(briefingVideoPrefs().brandOutro.hostName);
    sloganInput.set(briefingVideoPrefs().brandOutro.slogan);
    voiceInput.set(briefingVideoPrefs().ttsVoice);
  });

  function toggleItem(id: string) {
    selectedIds.update((list) =>
      list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
    );
  }

  function toggleAiOverride(id: string) {
    aiOverrideIds.update((list) =>
      list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
    );
  }

  function chooseFormat(fmt: BriefingVideoFormat, ratio: "9:16" | "16:9") {
    saveBriefingVideoPrefs({ format: fmt, aspectRatio: ratio });
    const b = curBriefing();
    if (b && !singleId()) {
      const briefTake = fmt === "full_edition" ? b.briefs.length : 3;
      selectedIds.set([
        ...b.deepReads.map((d) => d.id),
        ...b.briefs.slice(0, briefTake).map((q) => q.id),
      ]);
      if (fmt === "full_edition") showAllBriefs.set(true);
    }
  }

  function itemImageInfo(id: string, fallbackUrl?: string | null): {
    thumb: string | null;
    count: number;
  } {
    const cached = cachedMap()[id];
    if (cached && cached.length > 0) {
      return { thumb: cached[0].localUrl || cached[0].url, count: cached.length };
    }
    const clean = fallbackUrl?.trim() ?? "";
    if (clean.startsWith("http://") || clean.startsWith("https://")) {
      return { thumb: clean, count: 1 };
    }
    return { thumb: null, count: 0 };
  }

  async function handleStart() {
    const b = curBriefing();
    if (!b || submitting() || liveJob()) return;
    const prefs = briefingVideoPrefs();
    const chosen = singleId() ? [singleId()!] : selectedIds();
    if (chosen.length === 0) return;

    submitting.set(true);
    try {
      const nextOutro = {
        ...prefs.brandOutro,
        hostName: hostInput().trim(),
        slogan: sloganInput().trim(),
      };
      const nextVoice = voiceInput().trim();
      saveBriefingVideoPrefs({ brandOutro: nextOutro, ttsVoice: nextVoice });

      const title = singleId()
        ? b.deepReads.find((d) => d.id === singleId())?.title ?? b.headline
        : `${b.headline} · 第${b.issueNumber}期`;

      await launchBriefingVideo({
        date: b.date,
        title,
        params: {
          date: b.date,
          format: prefs.format,
          aspectRatio: prefs.aspectRatio,
          ...briefingPreset(currentStyle()),
          singleItemId: singleId(),
          selectedItemIds: chosen,
          aiOverrideItemIds: aiOverrideIds(),
          useSourceImages: prefs.useSourceImages,
          enableKeyArt: prefs.enableKeyArt,
          showSourceBadge: prefs.showSourceBadge,
          showSubtitles: prefs.showSubtitles,
          bilingualSubtitles: prefs.bilingualSubtitles,
          ttsVoice: nextVoice || undefined,
          brandOutro: nextOutro,
        },
      });
    } finally {
      submitting.set(false);
    }
  }

  const estimateLabel = () => {
    const full = !singleId() && briefingVideoPrefs().format === "full_edition";
    const length = singleId() ? "45–75 秒" : full ? "2–3 分钟" : "60–90 秒";
    const mode = briefingPreset(currentStyle()).creativeHint
      ? "本次自由定制，制片较慢" : full ? "双章节制片" : "后台制片";
    return `成片约 ${length} · ${mode}`;
  };

  function renderMaterialRow(params: {
    id: string;
    tag: string;
    title: string;
    source: string;
    fallbackImage?: string | null;
    locked?: boolean;
  }) {
    const info = () => itemImageInfo(params.id, params.fallbackImage);
    const checked = () => params.locked || selectedIds().includes(params.id);
    const useAi = () => aiOverrideIds().includes(params.id);
    const prefs = () => briefingVideoPrefs();

    return (
      <View
        class={
          checked()
            ? "flex-row items-center gap-2.5 rounded-xl border border-border/80 bg-card px-2.5 py-2"
            : "flex-row items-center gap-2.5 rounded-xl border border-border/50 bg-secondary/20 px-2.5 py-2 opacity-65"
        }
      >
        <View
          role="button"
          accessibilityLabel={`选择 ${params.title}`}
          onPress={() => {
            if (!params.locked) toggleItem(params.id);
          }}
          style={{ cursor: params.locked ? "default" : "pointer", flexShrink: 0 }}
          class={
            checked()
              ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary"
              : "w-4 h-4 items-center justify-center rounded border border-border bg-background"
          }
        >
          <If when={checked()}>
            <Ico icon={Check} size={11} class="text-primary-foreground" />
          </If>
        </View>

        <View
          style={{ width: 48, height: 34, flexShrink: 0 }}
          class="rounded-md overflow-hidden border border-border/70 bg-secondary/60 items-center justify-center"
        >
          <If
            when={Boolean(info().thumb) && prefs().useSourceImages && !useAi()}
            else={
              <Ico
                icon={useAi() || info().count === 0 ? PenLine : ImageIcon}
                size={13}
                class="text-muted-foreground"
              />
            }
          >
            <Image
              src={info().thumb!}
              style={{ width: 48, height: 34 }}
              class="object-cover"
            />
          </If>
        </View>

        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-[12px] font-medium text-foreground line-clamp-1">
            {params.title}
          </Text>
          <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
            {params.tag} · {params.source}
          </Text>
        </View>

        <If when={checked() && prefs().useSourceImages && info().count > 0}>
          <View
            role="button"
            accessibilityLabel={useAi() ? "切回新闻原图" : "改用 AI 概念图"}
            tooltip={
              <SipTooltip
                label={useAi() ? "当前：AI 补画 · 点击切回原图" : `已预热 ${info().count} 张原图 · 点击改用 AI 画`}
              />
            }
            onPress={() => toggleAiOverride(params.id)}
            style={{ width: 78, cursor: "pointer", flexShrink: 0 }}
            class={
              useAi()
                ? `rounded-lg px-2 py-1 items-center bg-sip-dot/12 hover:opacity-90 active:opacity-75`
                : "rounded-lg px-2 py-1 items-center bg-secondary hover:bg-muted active:opacity-75"
            }
          >
            <Text
              class={
                useAi()
                  ? `text-[10.5px] font-medium ${SIP_ACCENT.text}`
                  : "text-[10.5px] font-medium text-foreground/85"
              }
            >
              {useAi() ? "AI 补画" : `原图 ×${info().count}`}
            </Text>
          </View>
        </If>

        <If when={checked() && (!prefs().useSourceImages || info().count === 0)}>
          <View
            style={{ width: 78, flexShrink: 0 }}
            class="rounded-lg px-2 py-1 items-center bg-secondary/70"
          >
            <Text class="text-[10.5px] text-muted-foreground">
              {prefs().enableKeyArt ? "AI 补画" : "动态排版"}
            </Text>
          </View>
        </If>
      </View>
    );
  }

  return (
    <SipDialog
      open={briefingVideoSetupOpen}
      onClose={closeBriefingVideoSetup}
      width={680}
      maxHeight="88%"
      bodyClass="shrink min-h-0 px-5 py-4 gap-3.5"
      testID="briefing-video-setup-dialog"
      title={() =>
        liveJob()
          ? "正在制片 · 今日细品"
          : singleId()
            ? "单篇精讲视频制片"
            : "今日细品 · 视频制片"
      }
      subtitle={() => {
        const b = curBriefing();
        if (!b) return "";
        return `第 ${b.issueNumber} 期 · ${b.date} ${b.weekday}`;
      }}
      titleLeading={
        <View class="w-8 h-8 rounded-lg bg-secondary items-center justify-center">
          <Ico icon={Clapperboard} size={15} class={SIP_ACCENT.icon} />
        </View>
      }
      footerLeft={
        <If
          when={Boolean(liveJob())}
          else={
            <Text class="text-[11px] text-muted-foreground">
              {estimateLabel()}
            </Text>
          }
        >
          <SipButton
            size="sm"
            variant="danger"
            label="取消制片"
            onPress={() => {
              const b = curBriefing();
              if (b) void cancelBriefingVideo(b.date);
            }}
          />
        </If>
      }
      footerRight={
        <If
          when={Boolean(liveJob())}
          else={
            <View class="flex-row items-center gap-2">
              <SipButton
                size="sm"
                variant="secondary"
                label="取消"
                onPress={closeBriefingVideoSetup}
              />
              <SipButton
                size="sm"
                variant="primary"
                testID="briefing-video-start-btn"
                icon={Play}
                label="开始制片"
                loading={submitting}
                loadingLabel="提交中…"
                disabled={() => !singleId() && selectedIds().length === 0}
                onPress={() => void handleStart()}
              />
            </View>
          }
        >
          <SipButton
            size="sm"
            variant="primary"
            label="后台继续，先去阅读"
            onPress={closeBriefingVideoSetup}
          />
        </If>
      }
    >
      {/* Live Non-Blocking Progress View */}
      <If when={Boolean(liveJob())}>
        <View class="gap-4 py-2">
          <View class="rounded-2xl border border-border bg-secondary/25 p-4 gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <SipSpinner size={14} />
                <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                  {liveJob()?.message || "正在制作视频早报…"}
                </Text>
              </View>
              <Text class="text-[12px] font-mono font-semibold text-foreground">
                {Math.round((liveJob()?.progress ?? 0.08) * 100)}%
              </Text>
            </View>

            <View class="h-2 rounded-full bg-border/80 overflow-hidden">
              <View
                class={`h-full rounded-full ${SIP_ACCENT.dotBg}`}
                style={{ width: `${Math.max(4, Math.round((liveJob()?.progress ?? 0.08) * 100))}%` }}
              />
            </View>

            <View class="flex-row items-center justify-between gap-2 pt-1">
              {STAGE_STEPS.map((st) => {
                const active = () => (liveJob()?.progress ?? 0) >= st.threshold - 0.05;
                return (
                  <View class="flex-1 items-center gap-1 rounded-lg bg-background/70 py-1.5 px-2">
                    <Text
                      class={
                        active()
                          ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {st.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          <If when={Boolean(liveJob()?.previewPath)}>
            <View class="rounded-xl border border-border bg-black/90 overflow-hidden items-center">
              <Video
                src={toFileUrl(liveJob()!.previewPath!)}
                controls={true}
                paused={true}
                style={{ width: "100%", height: 240 }}
              />
              <Text class="text-[11px] text-white/75 py-1.5">
                首镜样片已就绪 · 其余镜头仍在并行合成（{videoStageShortLabel(liveJob()?.stage)}）
              </Text>
            </View>
          </If>

          <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
            你可以直接关掉此弹窗继续阅读。制片会在后台完成事实复核、音画对轨与封面提取，完成后页眉按钮会自动变为「本期视频」。
          </Text>
        </View>
      </If>

      {/* Setup Configuration View */}
      <If when={!liveJob()}>
        <Scroll testID="briefing-setup-options" style={{ maxHeight: 520, flexShrink: 1, minHeight: 0 }}>
          <View class="gap-4 pr-1">
            {/* 1. Format & Aspect Ratio */}
            <If when={!singleId()}>
              <View class="gap-2">
                <Text class="text-[12px] font-semibold text-foreground">成片形态</Text>
                <View class="flex-row gap-2">
                  {FORMAT_CARDS.map((card) => {
                    const active = () => briefingVideoPrefs().format === card.id;
                    return (
                      <View
                        role="button"
                        onPress={() => chooseFormat(card.id, card.ratio)}
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-1 rounded-xl border border-primary bg-primary/5 p-2.5 gap-1"
                            : "flex-1 rounded-xl border border-border bg-card p-2.5 gap-1 hover:bg-secondary/50 active:opacity-75"
                        }
                      >
                        <View class="flex-row items-center justify-between gap-1">
                          <Text class="text-[12px] font-semibold text-foreground">
                            {card.label}
                          </Text>
                          <Text class="text-[10px] font-mono text-muted-foreground">
                            {card.duration}
                          </Text>
                        </View>
                        <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
                          {card.hint}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            </If>

            <View class="flex-row items-center justify-between gap-3 flex-wrap">
              <View class="flex-row" style={{ width: 200 }}>
                <VideoChoice label="本次风格" testID="briefing-create-style"
                  items={BRIEFING_CHOICES} selected={currentStyle} onSelect={(id) => styleOverride.set(id)} />
              </View>
              <View class="flex-row items-center gap-1.5">
                <Text class="text-[11.5px] text-muted-foreground">输出画幅</Text>
                {ASPECT_OPTIONS.map((opt) => {
                  const active = () => briefingVideoPrefs().aspectRatio === opt.id;
                  return (
                    <View
                      role="button"
                      onPress={() => saveBriefingVideoPrefs({ aspectRatio: opt.id })}
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "rounded-lg border border-primary bg-primary px-2.5 py-1"
                          : "rounded-lg border border-border bg-card px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11px] font-medium text-primary-foreground"
                            : "text-[11px] font-medium text-foreground"
                        }
                      >
                        {opt.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            {/* 2. Per-item Material Selection */}
            <View class="gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-semibold text-foreground">
                  {singleId()
                    ? "本次讲解文章"
                    : `本期入选内容（已选 ${selectedIds().length} 条）`}
                </Text>
                <Text class="text-[10.5px] text-muted-foreground">
                  L1 图片已静默预热 · 可逐条切换 AI 补画
                </Text>
              </View>

              <View class="gap-1.5">
                <Each
                  of={
                    singleId()
                      ? (curBriefing()?.deepReads ?? []).filter((d) => d.id === singleId())
                      : (curBriefing()?.deepReads ?? [])
                  }
                >
                  {(item) =>
                    renderMaterialRow({
                      id: item().id,
                      tag: item().tag || "必精读",
                      title: item().title,
                      source: item().sourceName,
                      fallbackImage: item().image,
                      locked: Boolean(singleId()),
                    })
                  }
                </Each>

                <If when={!singleId()}>
                  <Each
                    of={
                      showAllBriefs()
                        ? (curBriefing()?.briefs ?? [])
                        : (curBriefing()?.briefs ?? []).slice(0, 3)
                    }
                  >
                    {(item) =>
                      renderMaterialRow({
                        id: item().id,
                        tag: item().group || "速览",
                        title: item().headline,
                        source: item().sources[0] || "今日速览",
                        fallbackImage: item().image,
                      })
                    }
                  </Each>

                  <If when={(curBriefing()?.briefs.length ?? 0) > 3}>
                    <View
                      role="button"
                      onPress={() => showAllBriefs.set(!showAllBriefs())}
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center justify-center gap-1 rounded-xl py-1.5 hover:bg-secondary/60 active:opacity-75"
                    >
                      <Ico
                        icon={showAllBriefs() ? ChevronUp : ChevronDown}
                        size={12}
                        class="text-muted-foreground"
                      />
                      <Text class="text-[11px] text-muted-foreground">
                        {showAllBriefs()
                          ? "收起多余速览"
                          : `展开其余 ${(curBriefing()?.briefs.length ?? 0) - 3} 条速览`}
                      </Text>
                    </View>
                  </If>
                </If>
              </View>
            </View>

            {/* 3. Visual Strategy Switches */}
            <View class="flex-row gap-2">
              <View
                role="button"
                onPress={() =>
                  saveBriefingVideoPrefs({
                    useSourceImages: !briefingVideoPrefs().useSourceImages,
                  })
                }
                style={{ cursor: "pointer" }}
                class="flex-1 flex-row items-center gap-2 rounded-xl border border-border bg-secondary/20 px-3 py-2 hover:bg-secondary/40 active:opacity-75"
              >
                <View
                  class={
                    briefingVideoPrefs().useSourceImages
                      ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary"
                      : "w-4 h-4 rounded border border-border bg-background"
                  }
                >
                  <If when={briefingVideoPrefs().useSourceImages}>
                    <Ico icon={Check} size={11} class="text-primary-foreground" />
                  </If>
                </View>
                <View class="flex-1 min-w-0">
                  <Text class="text-[11.5px] font-medium text-foreground">
                    优先新闻原图
                  </Text>
                  <Text class="text-[10px] text-muted-foreground">
                    严格图文隔离并标注图源
                  </Text>
                </View>
              </View>

              <View
                role="button"
                onPress={() =>
                  saveBriefingVideoPrefs({
                    enableKeyArt: !briefingVideoPrefs().enableKeyArt,
                  })
                }
                style={{ cursor: "pointer" }}
                class="flex-1 flex-row items-center gap-2 rounded-xl border border-border bg-secondary/20 px-3 py-2 hover:bg-secondary/40 active:opacity-75"
              >
                <View
                  class={
                    briefingVideoPrefs().enableKeyArt
                      ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary"
                      : "w-4 h-4 rounded border border-border bg-background"
                  }
                >
                  <If when={briefingVideoPrefs().enableKeyArt}>
                    <Ico icon={Check} size={11} class="text-primary-foreground" />
                  </If>
                </View>
                <View class="flex-1 min-w-0">
                  <Text class="text-[11.5px] font-medium text-foreground">
                    AI 补充概念画面
                  </Text>
                  <Text class="text-[10px] text-muted-foreground">
                    同系列画风补足缺图镜头
                  </Text>
                </View>
              </View>
            </View>

            <BriefingVideoDefaults
              voiceInput={voiceInput} hostInput={hostInput} sloganInput={sloganInput}
            />
          </View>
        </Scroll>
      </If>
    </SipDialog>
  );
}
