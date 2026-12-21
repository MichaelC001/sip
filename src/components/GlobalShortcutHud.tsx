/**
 * [INPUT]: globalHudMessage 提供提示和目标屏幕。hudPlacement 按当前可用区域定位。
 * [OUTPUT]: GlobalShortcutHud 在目标屏幕右上角显示不抢焦点的独立提示。
 * [POS]: SipShell 挂载一次。只在收到桌面反馈时创建窗口。消息更新沿用原窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Text, View } from "nsh";
import { displays, isAvailable, Window } from "nsh/desktop";
import { dismissGlobalHud, globalHudMessage } from "../store/globalHud";
import { AlertCircle, CheckCircle2, Ico, SipLogo } from "./Icons";
import { SipSpinner } from "./SipArt";
import { hudDisplay, hudPosition, hudSize } from "../utils/hudPlacement";
import { SIP_ACCENT } from "../utils/tokens";

export function GlobalShortcutHud() {
  if (!isAvailable) return null;

  const items = computed(() => {
    const msg = globalHudMessage();
    if (!msg) return [];
    const screen = hudDisplay(displays(), msg.displayId);
    if (!screen) return [];
    return [{ msg, screen, position: hudPosition(screen) }];
  });

  return <Each of={items()} key={item => item.screen.id}>{item => {
    const msg = () => item().msg;
    return (
      <Window
        id="global-hud"
        kind="panel"
        display={item().screen.id}
        defaultPosition={item().position}
        defaultSize={hudSize}
        frame="none"
        transparent
        shadow={false}
        resizable={false}
        movable={false}
        focusable={false}
        activate={false}
        taskbar={false}
        level="floating"
        workspaces="all"
        closeOnEscape={false}
        closeOnBlur={false}
      >
        <View class="flex-1 p-1 justify-center">
          <View
            role="button"
            onPress={() => dismissGlobalHud(msg().id)}
            class="flex-row items-center gap-3 rounded-2xl border border-border bg-card/95 px-3.5 py-2.5 shadow-lg"
            style={{ cursor: "pointer" }}
          >
            <View
              class={
                msg().tone === "success"
                  ? "w-7 h-7 rounded-xl bg-emerald-500/12 items-center justify-center"
                  : msg().tone === "error"
                    ? "w-7 h-7 rounded-xl bg-red-500/12 items-center justify-center"
                    : "w-7 h-7 rounded-xl bg-muted items-center justify-center"
              }
              style={{ flexShrink: 0 }}
            >
              <If when={msg().tone === "loading"}>
                <SipSpinner size={14} color={SIP_ACCENT.mark} />
              </If>
              <If when={msg().tone === "success"}>
                <Ico
                  icon={CheckCircle2}
                  size={15}
                  class="text-emerald-600 dark:text-emerald-400"
                />
              </If>
              <If when={msg().tone === "error"}>
                <Ico
                  icon={AlertCircle}
                  size={15}
                  class="text-red-600 dark:text-red-400"
                />
              </If>
              <If when={msg().tone === "info"}>
                <SipLogo size={18} />
              </If>
            </View>
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
                {msg().title}
              </Text>
              <If when={Boolean(msg().detail)}>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                  {msg().detail ?? ""}
                </Text>
              </If>
            </View>
          </View>
        </View>
      </Window>
    );
  }}</Each>;
}
