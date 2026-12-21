/**
 * [INPUT]: depends on nsh (Text, View, type ViewStyle), Icons (Ico), SipTooltip, and SIP_LAYOUT from ../utils/tokens
 * [OUTPUT]: 分段控件支持等宽选择。动态的按钮提示同步为辅助功能名称。exports SipPageHeader, SipSegmentedControl, and SipIconButton shared chrome primitives
 * [POS]: Single source of truth for cross-page top bar geometry (TOP_BAR_H: 48), anti-jitter segmented controls, and uniform icon buttons across all Sip views
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View, type ViewStyle } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import {
  SIP_SPRING_PILL,
  sipButtonTransition,
  sipColorTransition,
  sipIconPressStyle,
  sipPressStyle,
  sipSpringTransition,
} from "../utils/motion";
import { SIP_LAYOUT } from "../utils/tokens";
import { Ico } from "./Icons";
import { SipTooltip, type SipTooltipProps } from "./SipTooltip";

export interface SipPageHeaderProps {
  title?: string | (() => string);
  left?: JSX.Element;
  center?: JSX.Element;
  right?: JSX.Element;
  paddingLeft?: number;
  class?: string;
  style?: ViewStyle;
  testID?: string;
}

export function SipPageHeader(props: SipPageHeaderProps) {
  const titleText = () =>
    typeof props.title === "function" ? props.title() : (props.title ?? "");
  return (
    <View
      testID={props.testID}
      class={`flex-row items-center gap-2 border-b border-border bg-background pr-4 ${props.class ?? ""}`}
      style={{
        height: SIP_LAYOUT.TOP_BAR_H,
        paddingLeft: props.paddingLeft ?? 16,
        flexShrink: 0,
        ...(props.style ?? {}),
      }}
    >
      <If when={Boolean(props.left)}>
        <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
          {props.left}
        </View>
      </If>
      <If when={Boolean(titleText())}>
        <Text class="text-[14.5px] font-semibold text-foreground line-clamp-1" style={{ flexShrink: 0 }}>
          {titleText()}
        </Text>
      </If>
      <If when={Boolean(props.center)}>
        <View class="flex-row items-center gap-1.5 min-w-0">{props.center}</View>
      </If>
      <View class="flex-1" />
      <If when={Boolean(props.right)}>
        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
          {props.right}
        </View>
      </If>
    </View>
  );
}

export interface SipSegmentOption<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: string;
  testID?: string;
}

export interface SipSegmentedControlProps<T extends string = string> {
  options: readonly SipSegmentOption<T>[] | (() => readonly SipSegmentOption<T>[]);
  value: () => T;
  onChange: (id: T) => void;
  size?: "xs" | "sm";
  fill?: boolean;
  class?: string;
  testID?: string;
}

export function SipSegmentedControl<T extends string = string>(
  props: SipSegmentedControlProps<T>,
) {
  const resolved = () =>
    typeof props.options === "function" ? props.options() : props.options;
  const isXs = (props.size ?? "sm") === "xs";
  const itemHeight = isXs ? 22 : props.fill ? 30 : 24;
  const itemPad = props.fill ? "flex-1 min-w-0 px-1" : isXs ? "px-2" : "px-2.5";
  const textClass = isXs ? "text-[11px]" : "text-[12px]";

  const rects = signal<Record<string, { x: number; width: number }>>({});
  const pillReady = signal(false);

  const activeRect = () => rects()[props.value()];
  const hasPill = () => Boolean(activeRect() && activeRect()!.width > 0);

  return (
    <View
      testID={props.testID}
      class={`rounded-lg bg-muted p-0.5 ${props.class ?? ""}`}
      style={{ flexShrink: 0, borderCurve: "continuous" }}
    >
      <View class="relative flex-row items-center gap-0.5" style={{ flex: props.fill ? 1 : undefined }}>
        <If when={hasPill()}>
          <View
            class="absolute top-0 bottom-0 left-0 rounded-md bg-background shadow-xs"
            style={{
              pointerEvents: "none",
              width: activeRect()?.width ?? 0,
              transform: [{ translateX: activeRect()?.x ?? 0 }],
              borderCurve: "continuous",
              ...(pillReady() ? sipSpringTransition("transform", SIP_SPRING_PILL) : {}),
            }}
          />
        </If>
        <Each of={resolved()} key={(o) => o.id}>
          {(opt) => {
            const active = () => props.value() === opt().id;
            return (
              <View
                testID={opt().testID}
                role="tab"
                accessibilityLabel={opt().label}
                accessibilityState={{ selected: active() }}
                onPress={() => {
                  if (hasPill() && !pillReady()) pillReady.set(true);
                  props.onChange(opt().id);
                }}
                onLayout={(e) => {
                  const id = opt().id;
                  const x = e.bounds.origin.x;
                  const width = e.bounds.size.width;
                  if (width <= 0) return;
                  const prev = rects()[id];
                  if (prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - width) < 0.5) return;
                  rects.update((m) => ({ ...m, [id]: { x, width } }));
                }}
                activeStyle={sipPressStyle(false, 0.97)}
                class={`flex-row items-center justify-center gap-1 rounded-md ${itemPad} ${
                  active()
                    ? hasPill()
                      ? ""
                      : "bg-background shadow-xs"
                    : "hover:bg-background/45"
                }`}
                style={{
                  height: itemHeight,
                  cursor: "pointer",
                  flexShrink: props.fill ? 1 : 0,
                  borderCurve: "continuous",
                  ...sipColorTransition(120),
                }}
              >
                <If when={Boolean(opt().icon)}>
                  <Ico
                    icon={opt().icon!}
                    size={isXs ? 11 : 12}
                    class={active() ? "text-foreground" : "text-muted-foreground"}
                  />
                </If>
                <Text
                  class={`${textClass} font-medium ${
                    active() ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  {opt().label}
                </Text>
                <If when={opt().count !== undefined && opt().count! > 0}>
                  <Text
                    class="text-[10.5px] font-medium text-muted-foreground"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {String(opt().count)}
                  </Text>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export interface SipIconButtonProps {
  icon: string;
  onPress: () => unknown;
  tooltip?: string | (() => string);
  tooltipShortcut?: string;
  tooltipPlacement?: SipTooltipProps["placement"];
  active?: () => boolean;
  disabled?: () => boolean;
  size?: "sm" | "md";
  iconSize?: number;
  iconClass?: string | (() => string);
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
}

export function SipIconButton(props: SipIconButtonProps) {
  const isDisabled = () => Boolean(props.disabled?.());
  const isActive = () => Boolean(props.active?.());
  const dim = (props.size ?? "md") === "sm" ? 24 : SIP_LAYOUT.TOOLBAR_BTN_H;
  const icoSize = props.iconSize ?? ((props.size ?? "md") === "sm" ? 13 : 14);
  const resolvedIconClass = () => {
    if (typeof props.iconClass === "function") return props.iconClass();
    if (props.iconClass) return props.iconClass;
    return isActive() ? "text-foreground" : "text-muted-foreground";
  };

  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={
        props.accessibilityLabel ??
        (typeof props.tooltip === "function" ? props.tooltip() : props.tooltip)
      }
      accessibilityState={{ disabled: isDisabled(), selected: isActive() }}
      tooltip={
        props.tooltip ? (
          <SipTooltip
            label={props.tooltip}
            shortcut={props.tooltipShortcut}
            placement={props.tooltipPlacement}
          />
        ) : undefined
      }
      onPress={() => {
        if (isDisabled()) return;
        void props.onPress();
      }}
      activeStyle={sipIconPressStyle(isDisabled())}
      class={`items-center justify-center rounded-lg ${
        isDisabled()
          ? "opacity-45"
          : isActive()
            ? "bg-muted"
            : "hover:bg-accent"
      } ${props.class ?? ""}`}
      style={{
        width: dim,
        height: dim,
        flexShrink: 0,
        cursor: isDisabled() ? "not-allowed" : "pointer",
        ...sipButtonTransition(),
      }}
    >
      <Ico icon={props.icon} size={icoSize} class={resolvedIconClass()} />
    </View>
  );
}
