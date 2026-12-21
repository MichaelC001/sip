/**
 * [INPUT]: videoDownload 提供片源能力、阶段性选择、字体预览与确认。SipChrome 提供分段选项。
 * [OUTPUT]: VideoDownloadDialog 统一选择画质、字幕和烧录字体。本地导出标明保留原件。
 * [POS]: SipShell 常驻。只在右键下载时挂载选项，不持有传输任务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, keymap, Text, View } from "nsh";
import {
  canConfirmVideoDownload, confirmVideoDownload, dismissVideoDownload, downloadFeatures,
  downloadOptionsFailed, downloadRequest, fontPreview, previewSubtitleFont, qualityLimit,
  requestVideoDownload, selectSubtitleMode, subtitleContent, subtitleFont, subtitleMode,
} from "../store/videoDownload";
import type { SubtitleFont, VideoDownloadChoices } from "../types";
import { t } from "../utils/i18n";
import { Download, Folder, Ico } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipDialog } from "./SipDialog";

const rowTitle = "text-[12.5px] font-semibold text-foreground";
const note = "text-[11.5px] leading-[17px] text-muted-foreground";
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
        <Text class={rowTitle}>{t("media.saveQuality")}</Text>
        <SipSegmentedControl
          fill
          options={() => [
            { id: "auto", label: t("media.saveAuto"), testID: "download-auto" },
            ...caps().map(h => ({ id: String(h), label: qualityLabel(h), testID: "download-" + h })),
          ]}
          value={() => String(qualityLimit() || "auto")}
          onChange={id => qualityLimit.set(id === "auto" ? undefined : Number(id))}
        />
        <Text class={note}>
          {qualityLimit()
            ? t("media.saveCapHint", { height: qualityLabel(qualityLimit()!) })
            : t("media.saveAutoHint")}
        </Text>
      </View>
    </If>
  );
}

function SubtitleFontOptions() {
  const missing = () => fontPreview()?.state === "missing";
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
      <View
        class="flex-row items-center justify-center rounded-lg overflow-hidden gap-2 px-2"
        style={{ height: 54, backgroundColor: "#263849" }}
      >
        <If when={fontPreview()?.url} else={
          <If when={fontPreview()?.state === "loading"} else={
            <>
              <Text class="text-[11px] text-white shrink">
                {missing() ? t("media.saveFontMissing") : t("media.saveFontError")}
              </Text>
              <SipButton testID="download-fetch-font" variant="secondary" size="xs"
                label={() => missing() ? t("media.saveFontFetch") : t("media.saveRetry")}
                onPress={() => void previewSubtitleFont(subtitleFont(), true)} />
            </>
          }>
            <Text class="text-[11.5px] text-white">{t("media.saveFontLoading")}</Text>
          </If>
        }>
          {(url) => (
            <Image testID="download-type-preview" src={url()} class="object-contain"
              style={{ width: "100%", height: 44 }} />
          )}
        </If>
      </View>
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
        <Text class={rowTitle}>{t("media.saveSubtitles")}</Text>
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
        <Text class={note} testID="download-subtitle-note">{help()}</Text>
        <If when={subtitleMode() !== "none"}>
          <View class="flex-row items-center justify-between gap-3 mt-1.5">
            <Text class={rowTitle}>{t("media.saveLanguage")}</Text>
            <If when={downloadFeatures()?.hasTranslation} else={<Text class={note}>{t("media.saveOriginal")}</Text>}>
              <SipSegmentedControl<VideoDownloadChoices["subtitleContent"]>
                options={() => [
                  { id: "original", label: t("media.saveOriginal"), testID: "download-original" },
                  { id: "bilingual", label: t("media.saveBoth"), testID: "download-bilingual" },
                ]}
                value={subtitleContent}
                onChange={value => subtitleContent.set(value)}
              />
            </If>
          </View>
        </If>
      </View>
      <If when={subtitleMode() === "burn"}>{() => <SubtitleFontOptions />}</If>
    </If>
  );
}

export function VideoDownloadDialog() {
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
      width={448}
      onClose={dismissVideoDownload}
      bodyClass="px-5 py-4 gap-4"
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
            label={() => downloadRequest()?.local ? t("media.saveLocalStart") : t("media.saveStart")}
            disabled={() => !canConfirmVideoDownload()}
            onPress={confirmVideoDownload} />
        </>
      }
    >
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
    </SipDialog>
  );
}
