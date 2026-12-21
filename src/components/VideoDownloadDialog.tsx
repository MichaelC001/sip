/**
 * [INPUT]: videoDownload 提供真实字幕、时间、双语行序和烧录预览。SipChrome 提供分段选项。
 * [OUTPUT]: VideoDownloadDialog 同步切换字幕、行序和字体。提示发布方式与缺译数量。本地导出标明保留原件。
 * [POS]: SipShell 常驻。只在右键下载时挂载选项，不持有传输任务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, keymap, Scroll, Text, View, windowSize } from "nsh";
import {
  bilingual, canCycleSample, captionSample, changeContent, cycleCaptionSample, samplePosition, originalFirst, swapSubtitleOrder,
  canConfirmVideoDownload, confirmVideoDownload, dismissVideoDownload, downloadFeatures,
  downloadOptionsFailed, downloadRequest, fontPreview, previewSubtitleFont, qualityLimit,
  requestVideoDownload, selectSubtitleMode, subtitleContent, subtitleFont, subtitleMode,
} from "../store/videoDownload";
import type { SubtitleFont, VideoDownloadChoices } from "../types";
import { t } from "../utils/i18n";
import { formatDuration } from "../utils/format";
import { ArrowUpDown, ChevronLeft, ChevronRight, Download, Folder, Ico } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipDialog } from "./SipDialog";

const rowTitle = "text-[12.5px] font-semibold text-foreground";
const note = "text-[11.5px] leading-[17px] text-muted-foreground";
const compact = () => (windowSize().height || 760) < 656;
const qualityLabel = (height: number) => height === 2160 ? "4K" : `${height}p`;

function QualityOptions() {
  const caps = () => downloadFeatures()?.qualityCaps ?? [];
  return (
    <If when={caps().length > 0} else={
      <View class="flex-row items-center justify-between gap-2">
        <Text class={rowTitle}>{t("media.saveFixed")}</Text>
        <Text class={note + " shrink"}>{downloadRequest()?.local ? t("media.saveLocalHint") : t("media.saveFixedHint")}</Text>
      </View>
    }>
      <View class="gap-1.5">
        <View class="flex-row items-center gap-3 justify-between">
          <Text class={rowTitle}>{t("media.saveQuality")}</Text>
          <Text class={note + " shrink text-right"}>
            {qualityLimit()
              ? t("media.saveCapHint", { height: qualityLabel(qualityLimit()!) })
              : t("media.saveAutoHint")}
          </Text>
        </View>
        <SipSegmentedControl
          fill
          options={() => [
            { id: "auto", label: t("media.saveAuto"), testID: "download-auto" },
            ...caps().map(h => ({ id: String(h), label: qualityLabel(h), testID: "download-" + h })),
          ]}
          value={() => String(qualityLimit() || "auto")}
          onChange={id => qualityLimit.set(id === "auto" ? undefined : Number(id))}
        />
      </View>
    </If>
  );
}

function SubtitleFontOptions() {
  return (
    <View class="gap-1.5" testID="download-fonts">
      <Text class={rowTitle}>{t("media.saveFont")}</Text>
      <SipSegmentedControl<SubtitleFont>
        fill
        options={() => [
          { id: "sans", label: t("media.saveSans"), testID: "download-sans" },
          { id: "serif", label: t("media.saveSerif"), testID: "download-serif" },
          { id: "wenkai", label: t("media.saveKai"), testID: "download-wenkai" },
        ]}
        value={subtitleFont}
        onChange={id => void previewSubtitleFont(id)}
      />
    </View>
  );
}

function CaptionPreview() {
  const missing = () => fontPreview()?.state === "missing";
  const burn = () => subtitleMode() === "burn";
  const top = () => originalFirst() || !bilingual() ? captionSample()?.original : captionSample()?.translation;
  const bottom = () => !bilingual() ? "" : originalFirst() ? captionSample()?.translation : captionSample()?.original;
  const description = () => [top(), bottom()].filter(Boolean).join(" · ");
  const title = () => burn() ? (bilingual() ? t("media.saveBothPreview") : t("media.saveOriginalPreview")) : t("media.saveTrackPreview");
  return (
    <View class="rounded-xl overflow-hidden pt-1.5 pb-1" testID="download-preview"
      style={{ backgroundColor: "#243343" }}>
      <View class="flex-row items-center gap-2 pl-3 pr-1.5" style={{ height: 24 }}>
        <Text testID="download-preview-title" class="text-[11.5px] font-medium text-white/80">{title()}</Text>
        <If when={captionSample()}>
          <Text testID="download-preview-time" class="text-[11.5px] text-white/65 flex-1"
            style={{fontVariant:["tabular-nums"]}}>{formatDuration(captionSample()?.startSec) || "00:00"}</Text>
          <If when={canCycleSample()}>
            <View class="flex-row items-center">
              <View testID="download-prev-caption" role="button" accessibilityLabel={t("media.savePrevCue")}
                onPress={() => cycleCaptionSample(-1)} class="items-center justify-center rounded-md hover:bg-white/10 active:opacity-75"
                style={{ height: 24, width: 28, cursor: "pointer" }}>
                <Ico icon={ChevronLeft} size={13} class="text-white/85" />
              </View>
              <Text testID="download-preview-index" class="text-[11.5px] text-white/75"
                style={{ fontVariant: ["tabular-nums"] }}>{samplePosition()}</Text>
              <View testID="download-next-caption" role="button" accessibilityLabel={t("media.saveNextCue")}
                onPress={() => cycleCaptionSample(1)} class="flex-row items-center gap-0.5 rounded-md px-1.5 hover:bg-white/10 active:opacity-75"
                style={{ height: 24, cursor: "pointer" }}>
                <Text class="text-[11.5px] text-white">{t("media.saveNextCue")}</Text>
                <Ico icon={ChevronRight} size={13} class="text-white/85" />
              </View>
            </View>
          </If>
        </If>
      </View>
      <If when={burn()} else={
        <View class="gap-1 px-4 pt-1.5 pb-2.5">
          <Text testID="download-top-caption" class="text-[13px] leading-[18px] text-white text-center">{top()}</Text>
          <If when={bottom()}>
            <Text testID="download-bottom-caption" class="text-[12px] leading-[17px] text-white/85 text-center">{bottom()}</Text>
          </If>
        </View>
      }>
        <View class="flex-row items-center justify-center gap-2" style={{height:86}}>
          <If when={fontPreview()?.url} else={
            <If when={fontPreview()?.state === "loading"} else={
              <View class="flex-row items-center justify-center gap-2 px-3">
                <Text class="text-[11px] text-white shrink">
                  {missing() ? t("media.saveFontMissing") : t("media.saveFontError")}
                </Text>
                <SipButton testID="download-fetch-font" variant="secondary" size="xs"
                  label={() => missing() ? t("media.saveFontFetch") : t("media.saveRetry")}
                  onPress={() => void previewSubtitleFont(subtitleFont(), true)} />
              </View>
            }>
              <Text class="text-[11.5px] text-white">{t("media.saveFontLoading")}</Text>
            </If>
          }>
            {(url) => (
              <Image testID="download-type-preview" src={url()} accessibilityLabel={description()} class="object-contain"
                style={{ width: "100%", height: 86 }} />
            )}
          </If>
        </View>
      </If>
    </View>
  );
}

function LanguageOptions() {
  const missing = () => downloadFeatures()?.missingTranslations ?? 0;
  const orderLabel = () => originalFirst()
    ? (downloadFeatures()?.englishOriginal ? t("media.saveEnglishFirst") : t("media.saveOriginalFirst"))
    : t("media.saveChineseFirst");
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class={rowTitle}>{t("media.saveLanguage")}</Text>
        <If when={downloadFeatures()?.hasTranslation} else={<Text class={note + " shrink"}>{t("media.saveNoTranslation")}</Text>}>
          <View class="flex-row items-center gap-2">
            <If when={bilingual()}>
              <SipButton testID="download-swap-order" variant="ghost" size="sm" icon={ArrowUpDown}
                label={orderLabel} tooltip={t("media.saveSwapOrder")}
                accessibilityLabel={() => orderLabel() + " · " + t("media.saveSwapOrder")}
                onPress={swapSubtitleOrder} />
            </If>
            <SipSegmentedControl<VideoDownloadChoices["subtitleContent"]>
              options={() => [
                { id: "original", label: t("media.saveOriginal"), testID: "download-original" },
                { id: "bilingual", label: t("media.saveBoth"), testID: "download-bilingual" },
              ]}
              value={subtitleContent}
              onChange={changeContent}
            />
          </View>
        </If>
      </View>
      <If when={bilingual() && missing() > 0}>
        <Text testID="download-caption-warning" class="text-[11.5px] leading-[17px] text-amber-700 dark:text-amber-300">
          {t("media.savePartial", {count: missing()})}
        </Text>
      </If>
    </View>
  );
}

function SubtitleOptions() {
  const help = () => {
    if (subtitleMode() === "burn") return t("media.saveBurnHint");
    if (subtitleMode() === "soft") return t("media.saveSoftHint");
    return t("media.saveNoneHint");
  };
  return (
    <If when={downloadFeatures()?.hasSubtitles} else={
      <View class="flex-row items-center justify-between gap-2">
        <Text class={rowTitle}>{t("media.saveSubtitles")}</Text>
        <Text class={note}>{t("media.saveNoCaptions")}</Text>
      </View>
    }>
      <View class="gap-1.5">
        <View class="flex-row justify-between items-center gap-3">
          <Text class={rowTitle}>{t("media.saveSubtitles")}</Text>
          <If when={compact()}><Text class={note + " text-right shrink"}>{help()}</Text></If>
        </View>
        <SipSegmentedControl<VideoDownloadChoices["subtitleMode"]>
          fill
          options={() => [
            { id: "none", label: t("media.saveNone"), testID: "download-none" },
            { id: "soft", label: t("media.saveSoft"), testID: "download-soft" },
            { id: "burn", label: t("media.saveBurn"), testID: "download-burn" },
          ]}
          value={subtitleMode}
          onChange={selectSubtitleMode}
        />
        <If when={!compact()}><Text class={note} testID="download-subtitle-note">{help()}</Text></If>
      </View>
      <If when={subtitleMode() !== "none"}>
        <LanguageOptions />
        <If when={subtitleMode() === "burn"}><SubtitleFontOptions /></If>
        <CaptionPreview />
      </If>
    </If>
  );
}

export function VideoDownloadDialog() {
  const primaryLabel = () => {
    const local = downloadRequest()?.local;
    if (subtitleMode() === "burn" && bilingual()) {
      return local ? t("media.saveExportBoth") : t("media.saveDownloadBoth");
    }
    return local ? t("media.saveLocalStart") : t("media.saveStart");
  };
  effect(() => {
    if (!downloadRequest()) return;
    return keymap.bind("enter", confirmVideoDownload, { when: "always", overFocused: "pointer" });
  });
  return (
    <SipDialog
      open={() => Boolean(downloadRequest())}
      autoFocus={false}
      testID="video-download-dialog"
      closeTestID="download-close"
      closeLabel={t("media.saveClose")}
      title={() => downloadRequest()?.local ? t("media.saveLocalTitle") : t("media.saveTitle")}
      subtitle={() => downloadRequest()?.title ?? ""}
      width={520}
      onClose={dismissVideoDownload}
      bodyClass="min-h-0 shrink"
      footerLeft={
        <View class="flex-row items-center gap-1.5">
          <Ico icon={Folder} size={13} class="text-muted-foreground" />
          <Text class={note}>{t("media.saveFolder")}</Text>
        </View>
      }
      footerRight={
        <>
          <SipButton testID="download-dismiss" variant="ghost" size="sm"
            label={() => t("media.saveCancel")} onPress={dismissVideoDownload} />
          <SipButton testID="download-start" variant="primary" icon={Download} size="sm"
            label={primaryLabel}
            disabled={() => !canConfirmVideoDownload()}
            onPress={confirmVideoDownload} />
        </>
      }
    >
      <Scroll testID="download-options" contentClass={compact() ? "px-5 py-2 gap-1.5" : "px-5 py-3 gap-3"}
        style={{maxHeight: Math.max(160, (windowSize().height || 760) * 0.9 - 134), flexShrink:1}}>
        <If when={downloadFeatures()} else={
          <View class="flex-row items-center gap-2 py-2">
            <SipSpinner size={14} />
            <Text class={note}>{t("media.saveLoading")}</Text>
          </View>
        }>
          <If when={downloadOptionsFailed()} else={
            <If when={downloadRequest()?.episodeId} else={<Text class={note}>{t("media.saveNoOptions")}</Text>}>
              <QualityOptions />
              <SubtitleOptions />
            </If>
          }>
            <View class="flex-row items-center gap-3">
              <Text class={note + " flex-1"}>{t("media.saveLoadError")}</Text>
              <SipButton variant="secondary" size="xs" label={() => t("media.saveRetry")}
                onPress={() => { const request = downloadRequest(); if (request) void requestVideoDownload(request); }} />
            </View>
          </If>
        </If>
      </Scroll>
    </SipDialog>
  );
}
