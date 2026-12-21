/**
 * [INPUT]: MediaWorkspace 提供校准段落、试听时间和跳转。audioCues 配对双语句子。
 * [OUTPUT]: AudioSubtitles 在播放器下方显示可重听的当前句和可跳转的下一句。
 * [POS]: 音频双栏视图优先显示完整当前句。共用字幕偏好与译文，不请求转写，也不启动第二个播放器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import type { EpisodeDetail, TranscriptSegment } from "../types";
import { companionPrefs, sipSettings } from "../store/appStore";
import { audioCues, captionLines, type AudioCue } from "../utils/audioCues";
import { isNonChineseText } from "../utils/bilingual";
import { resolveEnglishFontFamily, resolveEnglishFontSize, resolveFontFamily } from "../utils/fonts";
import { formatClock } from "../utils/format";
import { t } from "../utils/i18n";
import { Ico, RotateCcw } from "./Icons";
import { SipTooltip } from "./SipTooltip";

export function AudioSubtitles(props: {
  detail: () => EpisodeDetail;
  lines: () => TranscriptSegment[];
  index: () => number;
  time: () => number;
  seek: (at: number) => void;
}) {
  const width = signal(600);
  const height = signal(360);
  const compact = computed(() => width() < 510 || height() < 255);
  const currentHeight = signal(140);
  // 以排版后的实际高度为准。先尊重用户开关，再在空间足够时展示下一句预读。
  const showNext = computed(
    () =>
      sipSettings().audioSubtitlesShowNext !== false &&
      height() - currentHeight() >= (width() < 460 ? 208 : 178)
  );
  const font = computed(() => resolveFontFamily(companionPrefs().subtitleFont));
  const latin = computed(() => resolveEnglishFontFamily(
    sipSettings().englishFontFamily, companionPrefs().subtitleFont,
  ));

  // 进度条拖动只预览。处在无声片段时不把上句一直留在屏幕上。
  const row = computed(() => {
    const playing = props.index();
    if (playing >= 0) return playing;
    const lines = props.lines();
    const at = props.time();
    let lo = 0, hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid].start < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  const cues = (i: number) => audioCues(
    props.lines()[i], props.detail().zh?.[i], props.detail().study, compact(),
  );
  const current = computed(() => cues(row()));
  const following = computed(() => cues(row() + 1));
  const piece = computed(() => {
    const parts = current();
    if (parts.length < 2) return 0;
    const at = props.time();
    let i = 0;
    while (i + 1 < parts.length && parts[i + 1].start <= at) ++i;
    return i;
  });
  const now = computed(() => current()[piece()]);
  const waiting = computed(() => props.index() < 0 && props.time() > 0);
  const next = computed(() => current()[piece() + 1] ?? following()[0]);

  function Caption(p: { cue: () => AudioCue; preview?: boolean }) {
    const pair = computed(() => captionLines(p.cue(), sipSettings().subtitleMode,
      sipSettings().subtitleOrder !== "orig-first"));
    const upcoming = () => Boolean(p.preview) || waiting();
    const action = () => t(upcoming() ? "media.nextSentence" : "media.replaySentence");
    const stamp = () => formatClock(p.cue().start);

    const sizeLimit = computed(() => {
      if (p.preview) return 18;
      const maxSize = compact() ? 22 : 31;
      if (height() >= 8 * maxSize * 1.5 + 46) return maxSize;
      // 预留时间戳和间距。按中英文字宽估算行数，大字号优先在窄屏换行。
      const available = Math.max(1, Math.min(700, width()) - 24);
      const widths = pair().map(s => s.length * (isNonChineseText(s) ? 0.55 : 1));
      for (let size = maxSize; size > 13; --size) {
        const rows = widths.reduce((n, em) => n + Math.min(4, Math.ceil(em * size / available)), 0);
        if (rows * Math.round(size * 1.5) + 46 <= height()) return size;
      }
      return 13;
    });

    function Line(l: { second?: boolean }) {
      const text = () => pair()[l.second ? 1 : 0] ?? "";
      const foreign = computed(() => isNonChineseText(text()));
      const size = computed(() => {
        const base = sipSettings().subtitleFontSize || 15;
        const emphasis = p.preview ? 0 : compact() ? 4 : 7;
        const nominal = l.second ? base + (p.preview ? -1 : 1) : base + emphasis;
        const chosen = foreign() ? resolveEnglishFontSize(nominal, sipSettings().englishFontSizeOffset, 12, 32) : nominal;
        return Math.min(chosen, sizeLimit());
      });
      return <Text
        testID={"audio-" + (p.preview ? "next" : "current") + (l.second ? "-secondary" : "-primary")}
        class={l.second || upcoming() ? "text-muted-foreground text-center" : "text-foreground text-center"}
        adjustsFontSizeToFit minimumFontScale={0.72}
        style={{
          fontFamily: foreign() ? latin() : font(),
          fontSize: size(), lineHeight: Math.round(size() * 1.5),
          fontWeight: l.second || upcoming() ? "400" : "500",
          numberOfLines: p.preview ? 3 : 4,
        }}>{text()}</Text>;
    }

    return <View testID={p.preview ? "audio-next" : "audio-current"} role="button"
      accessibilityLabel={action() + " " + stamp() + " " + pair().join(" ")}
      tooltip={<SipTooltip label={action} placement="top" />}
      onPress={() => props.seek(p.cue().start)}
      onLayout={e => { if (!p.preview) currentHeight.set(Math.ceil(e.bounds.size.height)); }}
      style={{ cursor: "pointer", flexShrink: 0, maxWidth: p.preview ? 620 : 700 }}
      class="w-full items-center rounded-xl py-2 px-3 gap-1.5 hover:bg-accent active:opacity-75">
      <View class="flex-row items-center gap-1">
        <If when={!upcoming()} else={<Text class="text-[11px] text-muted-foreground">{t("media.nextSentence")}</Text>}>
          <Ico icon={RotateCcw} size={12} class="text-sip-accent" />
        </If>
        <Text class={upcoming() ? "text-[11px] font-mono text-muted-foreground" : "text-[12px] font-mono font-medium text-sip-accent"}>
          {stamp()}
        </Text>
      </View>
      <Line />
      <If when={Boolean(pair()[1])}><Line second /></If>
    </View>;
  }

  return <View testID="audio-subtitles" class="flex-1 min-h-0 items-center justify-start overflow-hidden"
    style={{
      paddingTop: Math.min(36, Math.max(10, Math.round(height() * 0.075))),
      paddingBottom: 12,
    }}
    onLayout={e => {
      width.set(Math.round(e.bounds.size.width));
      height.set(Math.round(e.bounds.size.height));
    }}>
    <If when={now()}>{cue => <Caption cue={cue} />}</If>
    <If when={showNext() && !waiting() && now() ? next() : null}>{cue =>
      <View class="w-full items-center" style={{ marginTop: Math.min(22, Math.max(10, Math.round(height() * 0.04))) }}>
        <Caption cue={cue} preview />
      </View>
    }</If>
  </View>;
}
