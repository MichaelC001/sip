/**
 * [INPUT]: SipShell 提供栏目的后退与前进。SipIconButton 统一按钮提示与可访问名称。
 * [OUTPUT]: SidebarHeader 显示字标、访问记录、折叠开关和全局搜索入口。
 * [POS]: 侧栏固定区域。检索与命令复用 CommandModal，频道筛选留在列表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { activeChannel, commandOpen, previewSession, readerReturnStack, settingsReturnTarget } from "../store/appStore";
import { backTarget, forwardTarget, type BrowseDirection } from "../store/navigation";
import { resolveFontFamily } from "../utils/fonts";
import { resolvedUiLocale, t } from "../utils/i18n";
import { ChevronLeft, ChevronRight, Ico, PanelLeftClose, Search } from "./Icons";
import { SipBrewLogo } from "./SipArt";
import { SipIconButton } from "./SipChrome";
import { isMacPlatform, SipTooltip } from "./SipTooltip";

export function SidebarHeader(props: {
  navigate: (direction: BrowseDirection) => void;
  collapse: () => void;
}) {
  const mac = isMacPlatform();
  const previous = () => {
    if (activeChannel().mode === "settings") return settingsReturnTarget()?.point.channel.label;
    const stack = readerReturnStack();
    if (stack.length) return stack[stack.length - 1].title || t("nav.back");
    if (previewSession()) return t("nav.discover");
    if ("fromWalk" in activeChannel()) return t("nav.walk");
    return backTarget()?.label;
  };
  const next = () => activeChannel().mode === "settings" || previewSession() ||
    "fromWalk" in activeChannel() ? undefined : forwardTarget()?.label;

  return (
    <View class="gap-2.5">
      <View class="flex-row items-center justify-between" style={{ height: 30 }}>
        <View class="flex-row items-center gap-2">
          <SipBrewLogo size={22} />
          <If when={resolvedUiLocale().startsWith("zh")} else={
            <Text testID="brand-en" class="text-foreground"
              style={{ fontFamily: '"Arial Rounded MT Bold", "Segoe UI Variable Display", "Segoe UI", sans-serif', fontSize: 19, fontWeight: "700" }}>
              Sip
            </Text>
          }>
            <Text testID="brand-zh" class="text-foreground"
              style={{ fontFamily: resolveFontFamily("Zhuque Fangsong"), fontSize: 18.5, fontWeight: "600", position: "relative", top: -1.5 }}>
              {t("brand.name")}
            </Text>
          </If>
        </View>
        <View class="flex-row items-center">
          <SipIconButton testID="sidebar-back" icon={ChevronLeft} iconSize={17}
            tooltip={() => previous() ? t("common.returnTo", { label: previous()! }) : t("nav.back")}
            tooltipShortcut="Mod+[" disabled={() => !previous()} onPress={() => props.navigate("back")} />
          <SipIconButton testID="sidebar-forward" icon={ChevronRight} iconSize={17}
            tooltip={() => next() ? t("nav.forwardTo", { label: next()! }) : t("nav.forward")}
            tooltipShortcut="Mod+]" disabled={() => !next()} onPress={() => props.navigate("forward")} />
          <SipIconButton testID="sidebar-collapse-btn" icon={PanelLeftClose} iconSize={15}
            tooltip={() => t("common.collapseSidebar")} tooltipShortcut="[" onPress={props.collapse} />
        </View>
      </View>
      <View testID="sidebar-cmd-btn" role="button"
        accessibilityLabel={t("nav.globalSearch")}
        tooltip={<SipTooltip label={() => t("nav.globalSearch")} shortcut="Mod+K" />}
        onPress={() => commandOpen.set(true)}
        style={{ cursor: "pointer", height: 32 }}
        class="flex-row items-center gap-2 rounded-lg px-2.5 border border-foreground/10 bg-background/70 hover:bg-background hover:border-foreground/20 active:opacity-75">
        <Ico icon={Search} size={14} class="text-muted-foreground" />
        <Text class="flex-1 min-w-0 line-clamp-1 text-[12.5px] text-muted-foreground">
          {t("nav.searchActions")}
        </Text>
        <Text class="text-[11.5px] font-medium text-muted-foreground">{mac ? "⌘K" : "Ctrl K"}</Text>
      </View>
    </View>
  );
}
