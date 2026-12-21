/**
 * [INPUT]: depends on nsh primitives (Text, View), Input from "nsh/base", Icons (Check), SipButton
 * [OUTPUT]: exports SettingsSegmentedTabs, SettingsSwitchRow, SettingsSecretField, and splitModelId helper for consistent, zero-jitter settings UI
 * [POS]: Shared presentation primitives across all SettingsView panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  SIP_SPRING_PILL,
  sipColorTransition,
  sipPressStyle,
  sipSpringTransition,
} from "../utils/motion";
import { Check, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { SipSwitch } from "./SipMotion";

export interface SegmentedTabItem {
  id: string;
  label: string;
  badge?: string | number;
}

export function SettingsSegmentedTabs(props: {
  tabs: SegmentedTabItem[];
  value: () => string;
  onChange: (id: string) => void;
}) {
  const rects = signal<Record<string, { x: number; width: number }>>({});
  const pillReady = signal(false);

  const activeRect = () => rects()[props.value()];
  const hasPill = () => Boolean(activeRect() && activeRect()!.width > 0);

  return (
    <View
      class="self-start rounded-xl border border-border/55 bg-muted p-1"
      style={{ borderCurve: "continuous" }}
    >
      <View class="relative flex-row items-center gap-1">
        <If when={hasPill()}>
          <View
            class="absolute top-0 bottom-0 left-0 rounded-lg border border-border/50 bg-card shadow-xs"
            style={{
              pointerEvents: "none",
              width: activeRect()?.width ?? 0,
              transform: [{ translateX: activeRect()?.x ?? 0 }],
              borderCurve: "continuous",
              ...(pillReady() ? sipSpringTransition("transform", SIP_SPRING_PILL) : {}),
            }}
          />
        </If>
        <Each of={props.tabs}>
          {(tab) => {
            const active = () => props.value() === tab().id;
            return (
              <View
                testID={`settings-tab-${tab().id}`}
                onPress={() => {
                  if (hasPill() && !pillReady()) pillReady.set(true);
                  props.onChange(tab().id);
                }}
                onLayout={(e) => {
                  const id = tab().id;
                  const x = e.bounds.origin.x;
                  const width = e.bounds.size.width;
                  if (width <= 0) return;
                  const prev = rects()[id];
                  if (prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - width) < 0.5) return;
                  rects.update((m) => ({ ...m, [id]: { x, width } }));
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.97)}
                style={{ cursor: "pointer", borderCurve: "continuous", ...sipColorTransition(120) }}
                class={
                  active()
                    ? hasPill()
                      ? "flex-row items-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5"
                      : "flex-row items-center gap-1.5 rounded-lg border border-border/50 bg-card px-3 py-1.5"
                    : "flex-row items-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-accent"
                }
              >
                <Text
                  class={
                    active()
                      ? "text-[12.5px] font-medium text-foreground"
                      : "text-[12.5px] font-medium text-muted-foreground"
                  }
                >
                  {tab().label}
                </Text>
                <If when={tab().badge !== undefined && tab().badge !== ""}>
                  <View class="rounded-full bg-secondary px-1.5 py-0.5">
                    <Text class="text-[10px] font-mono text-muted-foreground">
                      {String(tab().badge)}
                    </Text>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function SettingsSwitchRow(props: {
  testID?: string;
  title: string;
  desc?: string;
  checked: () => boolean;
  onToggle: () => void;
  borderedTop?: boolean;
}) {
  return (
    <View
      testID={props.testID}
      onPress={props.onToggle}
      role="button"
      activeStyle={{ opacity: 0.85 }}
      style={{ cursor: "pointer", ...sipColorTransition(120) }}
      class={
        props.borderedTop
          ? "flex-row items-center justify-between gap-4 border-t border-border px-3.5 py-2.5 hover:bg-accent"
          : "flex-row items-center justify-between gap-4 px-3.5 py-2.5 hover:bg-accent"
      }
    >
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-[13px] font-medium text-foreground">{props.title}</Text>
        <If when={Boolean(props.desc)}>
          <Text class="text-[11.5px] text-muted-foreground">{props.desc}</Text>
        </If>
      </View>
      <SipSwitch checked={props.checked} interactive={false} />
    </View>
  );
}

export function SettingsSecretField(props: {
  testID?: string;
  label?: string;
  hasSavedKey: () => boolean;
  editing: () => boolean;
  onToggleEdit: (next: boolean) => void;
  value: () => string;
  onChange: (value: string) => void;
  placeholder: () => string;
  savedHint?: string;
}) {
  const showSavedMask = () => props.hasSavedKey() && !props.editing();

  return (
    <View class="gap-1.5" testID={props.testID}>
      <If when={Boolean(props.label)}>
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11px] font-medium text-muted-foreground">
            {props.label}
          </Text>
          <If when={props.hasSavedKey() && props.editing()}>
            <Text class="text-[11px] text-muted-foreground">留空保存将保留原密钥</Text>
          </If>
        </View>
      </If>

      <If
        when={showSavedMask()}
        else={
          <View class="flex-row items-center gap-2">
            <View class="flex-1 rounded-lg border border-border bg-card px-3 py-2">
              <Input
                value={props.value()}
                masked
                placeholder={props.placeholder()}
                onChange={(e) => props.onChange(e.value)}
                class="text-[12.5px] text-foreground"
              />
            </View>
            <If when={props.hasSavedKey()}>
              <SipButton
                label="取消"
                size="xs"
                variant="ghost"
                onPress={() => {
                  props.onChange("");
                  props.onToggleEdit(false);
                }}
              />
            </If>
          </View>
        }
      >
        <View class="flex-row items-center justify-between gap-2 rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/25 px-3 py-1.5">
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <Ico icon={Check} size={13} class="text-emerald-600 dark:text-emerald-400" />
            <Text class="text-[12.5px] font-mono tracking-wider text-foreground">
              ••••••••••••••••
            </Text>
            <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              {props.savedHint ?? "已安全保存"}
            </Text>
          </View>
          <SipButton
            testID={props.testID ? `${props.testID}-change` : undefined}
            label="更换密钥"
            size="xs"
            variant="secondary"
            onPress={() => props.onToggleEdit(true)}
          />
        </View>
      </If>
    </View>
  );
}

export function splitModelId(id: string): { shortName: string; namespace: string } {
  const trimmed = id.trim();
  const idx = trimmed.indexOf("/");
  if (idx <= 0 || idx === trimmed.length - 1) {
    return { shortName: trimmed, namespace: "" };
  }
  return {
    namespace: trimmed.slice(0, idx),
    shortName: trimmed.slice(idx + 1),
  };
}
