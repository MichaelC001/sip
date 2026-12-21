/**
 * [INPUT]: mediaReading 限制标签数。appStore 保存显示偏好。Popup 锚定菜单。
 * [OUTPUT]: MediaReadingHeader 展示伴读操作。MediaTabSettings 供顶栏与设置页共用。
 * [POS]: 只控制布局和标签。播放器和正文始终由原组件持有。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View, type ViewRef } from "nsh";
import { companionPrefs, updateCompanionPrefs } from "../store/appStore";
import { mediaTabLimit, optionalMediaTabs, type CompanionTab, type OptionalMediaTab } from "../store/mediaReading";
import { t } from "../utils/i18n";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { ArrowLeftRight, BookOpen, ChevronDown, Feather, Ico, Layers, Maximize2,
  MessageSquare, Minimize2, PanelLeftClose, PanelRightClose, Subtitles } from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipIconButton } from "./SipChrome";
import { SipTooltip } from "./SipTooltip";

const tabs = {
  transcript: { label: () => t("media.tabTranscript"), icon: Subtitles },
  deep: { label: () => t("media.tabDeep"), icon: BookOpen },
  chat: { label: () => t("media.tabChat"), icon: MessageSquare },
  cards: { label: () => t("media.tabCards"), icon: Layers },
  guide: { label: () => t("media.tabGuide"), icon: Feather },
};

export function MediaTabSettings() {
  const enabled = () => companionPrefs().mediaTabs;
  const full = () => enabled().length >= mediaTabLimit;
  const toggle = (id: OptionalMediaTab) => {
    const current = enabled();
    if (!current.includes(id) && full()) return;
    void updateCompanionPrefs({
      mediaTabs: current.includes(id) ? current.filter(key => key !== id) : [...current, id],
    });
  };
  return <View class="gap-1">
    <Text class="text-[12px] font-semibold text-foreground">{t("media.readingTabs")}</Text>
    <Text class="text-[11px] text-muted-foreground">{t("media.tabsHint")}</Text>
    <Each of={optionalMediaTabs}>{id => {
      const on = () => enabled().includes(id());
      const locked = () => !on() && full();
      return <View role="button" testID={"media-option-" + id()}
        accessibilityLabel={tabs[id()].label()} accessibilityState={{ checked: on(), disabled: locked() }}
        tooltip={<SipTooltip label={() => locked() ? t("media.tabsFull") : tabs[id()].label()} />}
        onPress={() => toggle(id())} class="flex-row items-center gap-2 py-1.5 rounded-md hover:bg-muted"
        style={{cursor:locked() ? "default" : "pointer", opacity:locked() ? 0.58 : 1}}>
        <Ico icon={tabs[id()].icon} size={14} class="text-muted-foreground"/>
        <Text class="flex-1 text-[12px] text-foreground">{tabs[id()].label()}</Text>
        <View class={on() ? "rounded-full p-0.5 items-end bg-sip-dot" : "rounded-full p-0.5 items-start bg-border"} style={{width:32}}>
          <View class="rounded-full bg-white" style={{width:15,height:15}}/>
        </View>
      </View>;
    }}</Each>
    <If when={full()}><Text class="text-[11px] text-muted-foreground">{t("media.tabsFull")}</Text></If>
  </View>;
}

export function MediaReadingHeader(p: {
  active: () => CompanionTab;
  choose: (id: CompanionTab) => void;
  transcript: () => boolean;
  width: () => number;
  focused: () => boolean;
  reserveWindowButtons: () => boolean;
  aaRef: (ref: ViewRef) => void;
  aaOpen: () => boolean;
  toggleAa: () => void;
  swap: () => void;
  toggleFocus: () => void;
  collapse: () => void;
}) {
  const menu = signal(false);
  const anchor = popupAnchor();
  const left = () => companionPrefs().mediaPanelLeft;
  const visible = computed(() => (Object.keys(tabs) as CompanionTab[]).filter(id =>
    id === "transcript" ? p.transcript() : id === "chat" || companionPrefs().mediaTabs.includes(id)));
  const inset = () => p.reserveWindowButtons() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 6;
  // 先去掉标签图标。仍放不下译名时只显示图标和悬停提示。
  const mode = computed(() => {
    const space = p.width() - inset() - (p.focused() ? 90 : 142);
    const labels = visible().reduce((sum,id) => sum + 12 +
      Array.from(tabs[id].label()).reduce((w,c) => w + (c.charCodeAt(0)>255 ? 13 : 8),0),0);
    return space >= labels + visible().length * 18 ? "full" : space >= labels ? "text" : "icons";
  });
  return <View desktop={{windowDrag:true}} testID="media-reading-header"
    class="flex-row items-center pr-1.5 border-b border-border overflow-hidden"
    style={{height:44,flexShrink:0,paddingLeft:inset()}}>
    <Each of={visible()} key={id => id}>{id => {
      const active = () => id() === p.active();
      const tab = tabs[id()];
      return <View testID={"media-tab-" + id()} role="tab" accessibilityLabel={tab.label()}
        accessibilityState={{selected:active()}} onPress={() => p.choose(id())}
        tooltip={<SipTooltip label={tab.label} disabled={() => mode() !== "icons"}/>}
        class="h-full flex-row items-center justify-center gap-1 px-1.5 hover:bg-muted active:opacity-75"
        style={{flexShrink:0,cursor:"pointer",borderBottomWidth:2,borderBottomColor:active()?SIP_ACCENT.mark:"transparent"}}>
        <If when={mode() !== "text"}><Ico icon={tab.icon} size={14} class={active()?SIP_ACCENT.icon:"text-muted-foreground"}/></If>
        <If when={mode() !== "icons"}>
          <Text class={active()?"text-[12.5px] font-semibold text-foreground":"text-[12.5px] font-medium text-muted-foreground"}>{tab.label()}</Text>
        </If>
      </View>;
    }}</Each>
    <View ref={anchor.ref}>
      <SipIconButton size="sm" icon={ChevronDown} testID="media-tab-menu" tooltip={() => t("media.readingTabs")}
        active={menu} onPress={() => menu.update(v => !v)}/>
    </View>
    <If when={menu()}>
      <Popup anchor={anchor} close={() => menu.set(false)}>
        <SipPopoverCard class="w-[256px] p-3"><MediaTabSettings/></SipPopoverCard>
      </Popup>
    </If>
    <View class="flex-1"/>
    <If when={p.active() !== "cards"}>
      <View ref={p.aaRef} role="button" testID="media-typography" onPress={p.toggleAa}
        accessibilityLabel={t("media.typography")} tooltip={<SipTooltip label={() => t("media.typography")} disabled={p.aaOpen}/>}
        style={{cursor:"pointer"}} class="rounded-md w-7 h-6 items-center justify-center hover:bg-muted active:opacity-75">
        <Text class="text-[12px] font-semibold text-muted-foreground">Aa</Text>
      </View>
    </If>
    <If when={!p.focused()}>
      <SipIconButton size="sm" icon={ArrowLeftRight} testID="media-swap" onPress={p.swap}
        tooltip={() => t(left() ? "media.moveRight" : "media.moveLeft")}/>
    </If>
    <SipIconButton size="sm" icon={p.focused()?Minimize2:Maximize2} testID="media-focus" active={p.focused}
      tooltip={() => t(p.focused() ? "command.leaveFocus" : "command.focusReading")}
      tooltipShortcut={p.focused()?"Esc":undefined} onPress={p.toggleFocus}/>
    <If when={!p.focused()}>
      <SipIconButton size="sm" icon={left()?PanelLeftClose:PanelRightClose} testID="media-collapse"
        tooltip={() => t("media.collapseReading")} onPress={p.collapse}/>
    </If>
  </View>;
}
