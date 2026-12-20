/**
 * [INPUT]: depends on Text, View from "nsh", displays, isAvailable, Window from "nsh/desktop", globalHudMessage from ../store/globalHud, Icons (AlertCircle, CheckCircle2, Ico, SipLogo), and SipSpinner
 * [OUTPUT]: exports GlobalShortcutHud floating non-activating desktop overlay pill displaying real-time global shortcut feedback when Sip is in the background
 * [POS]: Mounted once in SipShell; returns null on headless/non-desktop environments
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { displays, isAvailable, Window } from "nsh/desktop";
import { dismissGlobalHud, globalHudMessage } from "../store/globalHud";
import { AlertCircle, CheckCircle2, Ico, SipLogo } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SIP_ACCENT } from "../utils/tokens";

export function GlobalShortcutHud() {
  if (!isAvailable) return null;

  const hudPos = () => {
    const list = displays();
    const target = list.find((d) => d.primary) ?? list[0];
    if (!target) return { x: 960, y: 24 };
    const b = target.visibleBounds ?? target.bounds;
    return {
      x: Math.round(b.origin.x + b.size.width - 364),
      y: Math.round(b.origin.y + 18),
    };
  };

  return (
    <Window
      id="global-hud"
      kind="panel"
      open={Boolean(globalHudMessage())}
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
      defaultSize={{ width: 348, height: 68 }}
      defaultPosition={hudPos()}
    >
      <If when={Boolean(globalHudMessage())}>
        {() => {
          const msg = () => globalHudMessage()!;
          return (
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
          );
        }}
      </If>
    </Window>
  );
}
