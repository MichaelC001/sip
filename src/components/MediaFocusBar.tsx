/**
 * [INPUT]: MediaWorkspace 提供同一播放会话。PlaybackControls 提供定位与倍速。
 * [OUTPUT]: MediaFocusBar 显示时间、播放控制与画面开关。
 * [POS]: 固定在专注正文下方。只转发操作，不加载第二份媒体。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { mediaFocus } from "../store/mediaReading";
import { formatClock } from "../utils/format";
import { t } from "../utils/i18n";
import { Ico, Pause, Play, Tv } from "./Icons";
import { RateMenu, SeekBar } from "./PlaybackControls";
import { SipSpinner } from "./SipArt";
import { SipIconButton } from "./SipChrome";

export function MediaFocusBar(p: {
  width: number;
  video: boolean;
  paused: () => boolean;
  loading: () => boolean;
  time: () => number;
  duration: () => number;
  rate: () => number;
  toggle: () => void;
  seek: (seconds: number) => void;
  changeRate: (next: number) => void;
}) {
  const preview = signal<number | null>(null);
  const showing = () => mediaFocus() === "video";
  return <View class="absolute bottom-0 left-0 right-0 items-center bg-background">
    <View testID="media-focus-bar" style={{width:p.width,height:54}}
      class="border-t border-border flex-row items-center gap-3 px-6">
      <View testID="media-focus-play" role="button" onPress={p.toggle}
        accessibilityLabel={t(p.paused() ? "media.play" : "media.pause")}
        class="w-8 h-8 bg-primary rounded-full items-center justify-center hover:opacity-90 active:opacity-75"
        style={{cursor:"pointer"}}>
        <If when={p.loading()} else={<Ico icon={p.paused()?Play:Pause} size={15} class="text-primary-foreground"/>}>
          <SipSpinner size={14}/>
        </If>
      </View>
      <Text testID="media-focus-time" class="text-[11px] text-muted-foreground font-mono">
        {formatClock(preview() ?? p.time())}
      </Text>
      <View class="flex-1">
        <SeekBar fraction={() => p.duration()>0 ? p.time()/p.duration() : 0}
          disabled={() => p.duration()<=0} resize={() => {}}
          drag={f => preview.set(f===null ? null : f*p.duration())} seek={f => p.seek(f*p.duration())}/>
      </View>
      <Text class="text-[11px] text-muted-foreground font-mono">{formatClock(p.duration())}</Text>
      <RateMenu rate={p.rate} change={p.changeRate}/>
      <If when={p.video}>
        <SipIconButton icon={Tv} testID="media-focus-video" active={showing} tooltipPlacement="top"
          tooltip={() => t(showing() ? "media.hideVideo" : "media.showVideo")}
          onPress={() => mediaFocus.set(showing() ? "reading" : "video")}/>
      </If>
    </View>
  </View>;
}
