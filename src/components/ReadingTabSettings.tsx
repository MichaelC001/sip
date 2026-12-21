/**
 * [INPUT]: appStore 提供两组独立的标签偏好。mediaReading 定义可选项与顺序。
 * [OUTPUT]: ArticleTabSettings 和 MediaTabSettings 逐项切换侧栏标签。mediaTabItems 供伴读顶栏复用图标和名称。
 * [POS]: 设置页展示两组开关。播放器下拉菜单只复用音视频组。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { companionPrefs, updateCompanionPrefs } from "../store/appStore";
import { optionalArticleTabs, optionalMediaTabs } from "../store/mediaReading";
import { t } from "../utils/i18n";
import { BookOpen, Feather, Highlighter, Ico, Layers, MessageSquare, Subtitles } from "./Icons";
import { SipSwitch } from "./SipMotion";
import { sipColorTransition, sipPressStyle } from "../utils/motion";

export const mediaTabItems = {
  transcript: { label: () => t("media.tabTranscript"), icon: Subtitles },
  deep: { label: () => t("media.tabDeep"), icon: BookOpen },
  chat: { label: () => t("media.tabChat"), icon: MessageSquare },
  cards: { label: () => t("media.tabCards"), icon: Layers },
  guide: { label: () => t("media.tabGuide"), icon: Feather },
};
const articleTabItems = {
  cards: { label: () => t("reader.tabCards"), icon: Layers },
  notes: { label: () => t("reader.tabNotes"), icon: Highlighter },
};

function TabOptions<T extends string>(p: {
  group: "article" | "media";
  title: string;
  hint: string;
  ids: readonly T[];
  items: Record<T, { label: () => string; icon: string }>;
  enabled: () => readonly T[];
  save: (ids: T[]) => void;
}) {
  function toggle(id: T) {
    const current = p.enabled();
    p.save(current.includes(id) ? current.filter(key => key !== id) : [...current, id]);
  }
  return <View class="gap-1">
    <Text class="text-[12px] font-semibold text-foreground">{p.title}</Text>
    <Text class="text-[11px] leading-[16px] text-muted-foreground">{p.hint}</Text>
    <Each of={p.ids}>{id => {
      const on = () => p.enabled().includes(id());
      const item = p.items[id()];
      return <View role="switch" testID={p.group + "-option-" + id()}
        accessibilityLabel={item.label()} accessibilityState={{checked:on()}}
        onPress={() => toggle(id())} activeStyle={sipPressStyle(false, 0.988)}
        class="flex-row items-center gap-2 py-1.5 rounded-md hover:bg-muted"
        style={{cursor:"pointer", ...sipColorTransition(120)}}>
        <Ico icon={item.icon} size={14} class="text-muted-foreground"/>
        <Text class="flex-1 text-[12px] text-foreground">{item.label()}</Text>
        <SipSwitch checked={on} size="sm" interactive={false}/>
      </View>;
    }}</Each>
  </View>;
}

export function ArticleTabSettings() {
  return <TabOptions group="article" title={t("reader.sidebarTabs")} hint={t("reader.sidebarTabsHint")}
    ids={optionalArticleTabs} items={articleTabItems} enabled={() => companionPrefs().articleTabs}
    save={articleTabs => void updateCompanionPrefs({articleTabs})}/>;
}

export function MediaTabSettings() {
  return <TabOptions group="media" title={t("media.readingTabs")} hint={t("media.tabsHint")}
    ids={optionalMediaTabs} items={mediaTabItems} enabled={() => companionPrefs().mediaTabs}
    save={mediaTabs => void updateCompanionPrefs({mediaTabs})}/>;
}
