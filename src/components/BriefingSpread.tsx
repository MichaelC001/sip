/**
 * [INPUT]: DailyBriefingPanel 提供精读、字体、播报进度和读写动作。
 * [OUTPUT]: BriefingSpread 按可用宽度排头条和两篇副文。图片加载时先显示导读。
 * [POS]: 本组件只组织版面。面板决定期次、文章替换、已读提交与阅读位置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import type { BriefingDeepItem } from "../types";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { BookOpen, Check, ChevronRight, Circle, Clapperboard, Ico, Shuffle } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

interface SpreadProps {
  items: () => BriefingDeepItem[];
  serif: () => string;
  canReplace: () => boolean;
  replacing: () => string | null;
  writing: (id: string) => boolean;
  playing: (id: string) => boolean;
  image: (url?: string | null) => string | null;
  reject: (url: string) => void;
  open: (item: BriefingDeepItem) => void;
  toggle: (item: BriefingDeepItem) => void;
  replace: (item: BriefingDeepItem) => void;
  video: (id: string) => void;
}

interface StoryProps {
  spread: SpreadProps;
  item: () => BriefingDeepItem;
  rank: number;
}

function Story(props: StoryProps) {
  const spread = props.spread;
  const item = props.item;
  const lead = props.rank === 1;
  const read = () => item().isRead;
  const spoken = () => spread.playing(item().id);
  const pending = () => spread.writing(item().id);
  const readLabel = () => t(read() ? "briefing.unreadAction" : "briefing.readAction");
  const replaceLabel = () => t(spread.replacing() === item().id ? "briefing.replacing" : "briefing.replace");
  const cta = () => t(read() ? "briefing.readAgain" : "briefing.startReading");
  const picture = computed(() => spread.image(item().image));
  const ready = signal("");
  const why = computed(() => {
    const note = item().why?.trim();
    if (!note || note === item().hook.trim() || note.startsWith("已为你换入一篇")) return "";
    return note;
  });
  const subject = computed(() => {
    const tag = item().tag?.trim();
    return !tag || ["深度精读", "精读", "必精读", "今日头条", item().sourceName].includes(tag) ? "" : tag;
  });
  const cardWidth = signal(0);
  const wide = () => cardWidth() >= 415;
  const shortTitle = computed(() => (item().titleOrig?.trim() !== item().title.trim() ? item().titleOrig?.trim() : ""));
  function accept(url: string, size?: { width?: number; height?: number }) {
    const { width = 0, height = 0 } = size || {};
    if (width && height && (width < (lead ? 160 : 80) || height < (lead ? 90 : 60))) spread.reject(url);
    else ready.set(url);
  }
  return (
    <View
      testID={`briefing-story-${props.rank}`}
      onLayout={e => cardWidth.set(Math.round(e.bounds.size.width))}
      style={{ flex: 1, minWidth: 0 }}
      class={`rounded-2xl border overflow-hidden justify-between ${spoken() ? "border-sip-accent" : "border-border"} ${lead ? "bg-secondary/30" : "bg-card"}`}
    >
      <View
        testID={`briefing-open-${props.rank}`}
        role="button" accessibilityLabel={`${cta()} · ${item().title}`}
        onPress={() => spread.open(item())} style={{ cursor: "pointer" }}
        class={`flex-1 min-w-0 hover:bg-secondary/45 active:opacity-80 ${lead ? "px-6 pt-5 pb-4 gap-4" : "px-4 pt-4 pb-3 gap-2.5"}`}
      >
        <View class="flex-row items-center gap-2">
          <Text class={`text-[12px] font-semibold font-mono ${SIP_ACCENT.text}`}>{String(props.rank).padStart(2, "0")}</Text>
          <Text class="text-[12.5px] font-medium text-foreground/80 line-clamp-1" style={{flexShrink:1}}>{item().sourceName}</Text>
          <If when={!!subject() && wide()}>
            <Text class="text-[12px] text-muted-foreground line-clamp-1" style={{flexShrink:1}}>·  {subject()}</Text>
          </If>
          <View class="flex-1"/>
          <If when={item().minutes > 0}>
            <Text class="text-[12px] text-muted-foreground">{t("reader.readLength",{n:item().minutes})}</Text>
          </If>
        </View>
        <View class="flex-row items-start gap-3">
          <View class={lead ? "flex-1 min-w-0 gap-3" : "flex-1 min-w-0 gap-1.5"}>
            <View class="gap-1">
              <Text
                testID={`briefing-title-${props.rank}`}
                style={{fontFamily: spread.serif()}}
                class={`font-semibold ${read() ? "text-foreground/75" : "text-foreground"} ${lead ? (wide() ? "text-[27px] leading-[38px]" : "text-[23px] leading-[32px]") : "text-[18px] leading-[25px] line-clamp-3"}`}
              >{item().title}</Text>
              <If when={Boolean(shortTitle())}>
                <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-1">{shortTitle()}</Text>
              </If>
            </View>
            <If when={!!item().hook && item().hook.trim() !== item().title.trim()}>
              <Text class={lead ? "text-[15px] leading-[24px] text-foreground/80 line-clamp-5" : "text-[13px] leading-[20px] text-muted-foreground line-clamp-2"}>{item().hook}</Text>
            </If>
          </View>
          <If when={!lead && Boolean(picture()) && wide()}>
            <Image src={picture()!} fadeDuration={120}
              style={{width:76,height:68,borderRadius:8,objectFit:"cover"}}
              onLoad={e=>accept(picture()!,e.size)} onError={()=>spread.reject(picture()!)} />
          </If>
        </View>
        <If when={lead && Boolean(picture())}>
          <View class="w-full rounded-xl overflow-hidden bg-secondary/55 justify-center"
            style={{height:wide() ? 166 : 126}}>
            <If when={ready() !== picture()}>
              <View class="px-5 gap-2">
                <Text class={`text-[12px] font-medium ${SIP_ACCENT.text}`}>{t("briefing.pickedForYou")}</Text>
                <Text class="text-[14px] leading-[22px] text-foreground/80 line-clamp-3">{why() || item().sourceName}</Text>
              </View>
            </If>
            <Image src={picture()!} fadeDuration={120} onLoad={e=>accept(picture()!,e.size)} onError={()=>spread.reject(picture()!)}
              style={{position:"absolute",top:0,left:0,width:"100%",height:"100%",objectFit:"cover"}}/>
          </View>
        </If>
        <If when={lead && !picture() && !!why()}>
          <View class="border-t border-border pt-4 gap-2">
            <Text class={`text-[12px] font-medium ${SIP_ACCENT.text}`}>{t("briefing.pickedForYou")}</Text>
            <Text style={{ fontFamily:spread.serif() }} class="text-[16px] leading-[25px] text-foreground/85 line-clamp-4">{why()}</Text>
          </View>
        </If>
        <If when={Boolean(why()) && (!lead || Boolean(picture())) && wide()}>
          <Text class="text-[12px] leading-[19px] text-muted-foreground line-clamp-2">{why()}</Text>
        </If>
      </View>
      <View class={lead ? "px-5 pb-3" : "px-3.5 pb-2.5"}>
        <View class="flex-row items-center gap-1 border-t border-border/75 pt-2.5">
          <View testID={`briefing-read-${props.rank}`} role="button"
            accessibilityLabel={readLabel()} accessibilityState={{disabled:pending(), selected:read()}}
            tooltip={<SipTooltip label={readLabel}/>}
            style={{height:30,cursor:pending() ? "default" : "pointer"}}
            onPress={()=> { if (!pending()) spread.toggle(item()); }}
            class="flex-row items-center rounded-lg gap-1.5 px-2 hover:bg-secondary active:opacity-75">
            <If when={pending()} else={<Ico icon={read() ? Check : Circle} size={14} class={read() ? SIP_ACCENT.text : "text-muted-foreground"}/>}>
              <SipSpinner size={13}/>
            </If>
            <Text class={`text-[12px] ${read() ? SIP_ACCENT.text : "text-muted-foreground"}`}>
              {t(read() ? "briefing.readState" : "briefing.readAction")}
            </Text>
          </View>
          <If when={spread.canReplace()}>
            <View testID={`briefing-replace-${props.rank}`} role="button"
              accessibilityLabel={replaceLabel()} accessibilityState={{disabled:!!spread.replacing()}}
              tooltip={<SipTooltip label={() => t("briefing.replaceTooltip")}/>}
              onPress={()=>spread.replace(item())} style={{height:30,minWidth:30,cursor:spread.replacing() ? "default" : "pointer"}}
              class="rounded-lg flex-row items-center justify-center px-2 gap-1.5 hover:bg-secondary active:opacity-75">
              <If when={spread.replacing() === item().id} else={<Ico icon={Shuffle} size={14} class="text-muted-foreground"/>}>
                <SipSpinner size={13}/>
              </If>
              <If when={wide()}><Text class="text-[12px] text-muted-foreground">{replaceLabel()}</Text></If>
            </View>
          </If>
          <View testID={`briefing-video-${props.rank}`} role="button" accessibilityLabel={t("briefing.makeVideo")}
            tooltip={<SipTooltip label={()=>t("briefing.makeVideo")}/>}
            onPress={()=>spread.video(item().id)} style={{width:30,height:30,cursor:"pointer"}}
            class="items-center justify-center rounded-lg hover:bg-secondary active:opacity-75">
            <Ico icon={Clapperboard} size={15} class="text-muted-foreground"/>
          </View>
          <View class="flex-1"/>
          <View testID={`briefing-cta-${props.rank}`} role="button"
            accessibilityLabel={`${cta()} · ${item().title}`} style={{height:32,cursor:"pointer"}}
            onPress={()=>spread.open(item())}
            class={`flex-row items-center gap-1.5 rounded-lg active:opacity-75 ${lead ? "bg-primary px-3 hover:opacity-90" : "px-2 hover:bg-secondary"}`}>
            <If when={lead}><Ico icon={BookOpen} size={14} class="text-primary-foreground"/></If>
            <Text class={`text-[12.5px] font-medium ${lead ? "text-primary-foreground" : "text-foreground"}`}>{cta()}</Text>
            <If when={!lead}><Ico icon={ChevronRight} size={13} class="text-muted-foreground"/></If>
          </View>
        </View>
      </View>
    </View>
  );
}

export function BriefingSpread(props: SpreadProps) {
  const width = signal(1000);
  const stacked = () => width() < 680;
  return (
    <View testID="briefing-spread" class={stacked() ? "gap-3" : "flex-row gap-4"}
      onLayout={e=>width.set(Math.round(e.bounds.size.width))}>
      <View style={stacked() ? {width:"100%"} : {flex:width() < 825 ? 1 : 1.17,minWidth:0}}>
        <Story item={()=>props.items()[0]} spread={props} rank={1}/>
      </View>
      <If when={props.items().length>1}>
        <View class="gap-3" style={stacked() ? {width:"100%"} : {flex:1,minWidth:0}}>
          <Each of={props.items().slice(1)}>{(item,idx) =>
            <Story item={item} spread={props} rank={idx()+2}/>
          }</Each>
        </View>
      </If>
    </View>
  );
}
