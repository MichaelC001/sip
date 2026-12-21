/**
 * [INPUT]: readingProgress 保存全局选择。ReadingProgress 提供阅读器使用的淡出时序和文字。
 * [OUTPUT]: ReadingProgressSettings 提供三种显示方式和可滚动的文章预览。可选 borderedTop 控制外部分割线。
 * [POS]: 挂载在「阅读与输出 › 正文与布局 › 阅读体验」顶部。预览用独立的滚动位置，不改阅读记录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { reduceMotion, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { readingProgressMode, setReadingProgressMode, type ReadingProgressMode } from "../store/readingProgress";
import { t } from "../utils/i18n";
import { Play } from "./Icons";
import { createReadingPulse, ReadingProgressText } from "./ReadingProgress";
import { settingAnchor } from "./SettingsJump";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";

const lineHeight = 19;
const previewHeight = 4 * lineHeight;

export function ReadingProgressSettings(props: { borderedTop?: boolean } = {}) {
  const wide = signal(false);
  const pulse = createReadingPulse();
  const percent = signal(33);
  const side = () => readingProgressMode() === "scroll";
  const hint = () => {
    if (side()) return t("readingProgress.scrollHint");
    return readingProgressMode() === "hidden" ? t("readingProgress.hiddenHint") : t("readingProgress.footerHint");
  };
  let sample: ScrollRef | undefined;
  let range = 0;

  function record(y: number) {
    if (range <= 0) return;
    percent.set(Math.max(0, Math.min(100, Math.round(y / range * 100))));
    if (side()) pulse.show();
  }

  // 演示停在整行。用户自己滚动时，按实际偏移计算进度。
  function move(ratio: number, animate: boolean) {
    if (!sample || !range) return;
    const y = Math.min(range, Math.round(range * ratio / lineHeight) * lineHeight);
    sample.scrollTo({ y, animated: animate && !reduceMotion() });
    record(y);
  }

  function demonstrate() {
    move(percent() < 50 ? 0.8 : 0.2, true);
  }

  function select(mode: ReadingProgressMode) {
    if (mode !== readingProgressMode()) void setReadingProgressMode(mode);
    if (mode === "scroll") demonstrate();
    else pulse.reset();
  }

  return (
    <View ref={settingAnchor("reading-progress")} testID="settings-target-reading-progress"
      onLayout={e => wide.set(e.bounds.size.width >= 580)}
      class={(wide() ? "flex-row items-center gap-5" : "gap-3") + (props.borderedTop ? " pt-3 border-t border-border" : "")}>
      <View class={wide() ? "flex-1 min-w-0 gap-2" : "gap-2"}>
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <Text class="text-[13px] font-medium text-foreground">{t("readingProgress.title")}</Text>
          <SipButton size="xs" variant="ghost" icon={Play} label={() => t("readingProgress.preview")}
            testID="settings-reading-progress-demo" onPress={demonstrate} />
        </View>
        <View class="flex-row">
          <SipSegmentedControl<ReadingProgressMode>
            options={() => [
              { id: "footer", label: t("readingProgress.footer"), testID: "settings-reading-progress-footer" },
              { id: "scroll", label: t("readingProgress.scroll"), testID: "settings-reading-progress-scroll" },
              { id: "hidden", label: t("readingProgress.hidden"), testID: "settings-reading-progress-hidden" },
            ]}
            value={readingProgressMode} onChange={select}
          />
        </View>
        <View class="gap-1">
          <Text testID="settings-reading-progress-hint" class="text-[12px] leading-[18px] text-foreground">{hint()}</Text>
          <Text class="text-[11.5px] leading-[17px] text-muted-foreground">{t("readingProgress.scope")}</Text>
        </View>
      </View>

      <View class="relative overflow-hidden rounded-xl border border-border bg-background pt-3"
        style={{ width: wide() ? 250 : "100%", height: previewHeight + 44, flexShrink: 0 }}>
        <Scroll ref={ref => { sample = ref; }} smoothWheel scrollEventThrottle={32} contentClass="items-center"
          testID="settings-reading-progress-preview" accessibilityLabel={t("readingProgress.preview")}
          style={{ height: previewHeight, flexShrink: 0 }}
          onScroll={e => record(e.offset.y)} onScrollEnd={e => record(e.offset.y)}>
          <View testID="settings-reading-progress-sample" class="w-full pl-4 pr-12" style={{ maxWidth: 278 }} onLayout={e => {
            const next = Math.max(0, e.bounds.size.height - previewHeight);
            if (next === range) return;
            range = next;
            move(percent() / 100, false);
          }}>
            <Text style={{ lineHeight }} class="text-[12px] text-foreground">{t("readingProgress.sampleTicket")}</Text>
            <Text style={{ lineHeight }} class="text-[12px] text-foreground">{t("readingProgress.sampleTrain")}</Text>
            <Text style={{ lineHeight }} class="text-[12px] text-foreground">{t("readingProgress.sampleSea")}</Text>
            <Text style={{ lineHeight }} class="text-[12px] text-foreground">{t("readingProgress.sampleWindow")}</Text>
          </View>
        </Scroll>
        <View style={{ pointerEvents: "none", top: side() ? Math.round(previewHeight * percent() / 100) : undefined }}
          class={side()
            ? "absolute right-2 h-6 w-10 items-center justify-center"
            : "absolute bottom-0 left-0 right-0 h-8 items-center justify-center"}>
          <ReadingProgressText testID="settings-reading-progress-value" visible={pulse.visible()} label={percent() + "%"} />
        </View>
      </View>
    </View>
  );
}
