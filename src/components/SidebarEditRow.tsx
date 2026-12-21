/**
 * [INPUT]: depends on nsh (Text, View, signal, JSX), Icons (Check, Ico), KubaiIcon, kubaiIconsData (KubaiIconName)
 * [OUTPUT]: 勾选状态与辅助功能同步。exports SidebarEditCheckRow preserving left navigation icons with a lightweight right-side 16×16 circular check indicator (zero layout jitter, zero left bars)
 * [POS]: Shared row primitive used by Sidebar and SidebarSubscriptions during in-place sidebar editing
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View, type JSX } from "nsh";
import type { KubaiIconName } from "../utils/kubaiIconsData";
import { Check, Ico } from "./Icons";
import { KubaiIcon } from "./KubaiIcon";

export function SidebarEditCheckRow(props: {
  testID?: string;
  label: string;
  checked: () => boolean;
  hint?: () => string;
  indent?: number;
  dimmed?: () => boolean;
  icon?: string;
  kubai?: KubaiIconName | (() => KubaiIconName);
  leading?: () => JSX.Element;
  onToggle: () => void;
}) {
  const hovered = signal(false);
  return (
    <View
      testID={props.testID}
      role="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked() }}
      onPress={props.onToggle}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{
        minHeight: 30,
        paddingLeft: 10 + (props.indent ?? 0) * 16,
        cursor: "pointer",
        opacity: props.dimmed?.() ? 0.42 : props.checked() ? 1 : 0.62,
      }}
      class="flex-row items-center justify-between gap-2 rounded-lg border border-transparent pr-2.5 py-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
    >
      <View class="flex-row items-center gap-2 flex-1 min-w-0">
        <If when={Boolean(props.leading || props.kubai || props.icon)}>
          <View
            style={{ flexShrink: 0, width: 15, height: 15 }}
            class="items-center justify-center"
          >
            <If
              when={Boolean(props.leading)}
              else={
                <If
                  when={Boolean(props.kubai)}
                  else={
                    <If when={props.icon}>
                      {(ic) => (
                        <Ico
                          icon={ic()}
                          size={13.5}
                          class={props.checked() ? "text-foreground/75" : "text-muted-foreground"}
                        />
                      )}
                    </If>
                  }
                >
                  <KubaiIcon name={props.kubai!} size={15} hovered={hovered} />
                </If>
              }
            >
              {props.leading?.()}
            </If>
          </View>
        </If>
        <Text
          class={
            props.checked()
              ? "line-clamp-1 text-[13px] leading-[19px] font-medium text-foreground flex-1 min-w-0"
              : "line-clamp-1 text-[13px] leading-[19px] font-medium text-muted-foreground flex-1 min-w-0"
          }
        >
          {props.label}
        </Text>
      </View>
      <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
        <If when={props.hint && props.hint() !== ""}>
          <Text
            style={{ flexShrink: 0 }}
            class="text-[10.5px] text-muted-foreground/75"
          >
            {props.hint?.()}
          </Text>
        </If>
        <View
          style={{
            flexShrink: 0,
            width: 16,
            height: 16,
            borderRadius: 8,
          }}
          class={
            props.checked()
              ? "bg-sip-accent/90 border border-transparent items-center justify-center"
              : "border border-muted-foreground/40 bg-transparent items-center justify-center"
          }
        >
          <If when={props.checked()}>
            <Ico icon={Check} size={10} strokeWidth={2.5} class="text-white" />
          </If>
        </View>
      </View>
    </View>
  );
}
