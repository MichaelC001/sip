/**
 * [INPUT]: depends on cleanup, signal, Text, View, KeyEvent, ViewRef from "nsh", Icons (AlertCircle, Ico, RotateCcw, X), SipButton, SipTooltip, and globalShortcuts helpers (activeRecordingShortcutId, formatGlobalShortcutLabel, formatGlobalShortcutParts, keyEventToShortcut, startShortcutRecording, stopShortcutRecording)
 * [OUTPUT]: exports KeycapGroup, ShortcutPillSwitch, and ShortcutRecorderControl (Rockshot-style tactile keycap recorder with click-to-record, fixed-slot clear/reset buttons, conflict banner with swap action, and zero hover jitter)
 * [POS]: Shared reusable shortcut display & recording components used by SettingsShortcutsPanel and inline SettingsReadingPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, signal, Text, View } from "nsh";
import type { KeyEvent, ViewRef } from "nsh";
import type { GlobalShortcutActionId } from "../types";
import {
  activeRecordingShortcutId,
  formatGlobalShortcutLabel,
  formatGlobalShortcutParts,
  keyEventToShortcut,
  startShortcutRecording,
  stopShortcutRecording,
} from "../utils/globalShortcuts";
import { AlertCircle, Ico, RotateCcw, X } from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function KeycapChip(props: { label: string; emphasis?: boolean }) {
  return (
    <View
      class={
        props.emphasis
          ? "rounded-md border border-sip-accent/40 bg-sip-accent/10 items-center justify-center"
          : "rounded-md border border-border bg-background items-center justify-center"
      }
      style={{
        minWidth: 22,
        height: 21,
        paddingLeft: 5.5,
        paddingRight: 5.5,
      }}
    >
      <Text
        class={
          props.emphasis
            ? "text-[11px] font-mono font-medium text-sip-accent"
            : "text-[11px] font-mono font-medium text-foreground"
        }
      >
        {props.label}
      </Text>
    </View>
  );
}

export function KeycapGroup(props: { parts: readonly string[]; emphasis?: boolean }) {
  return (
    <View class="flex-row items-center gap-1">
      <Each of={[...props.parts]}>
        {(part) => <KeycapChip label={part()} emphasis={props.emphasis} />}
      </Each>
    </View>
  );
}

export function ShortcutPillSwitch(props: {
  testID?: string;
  checked: () => boolean;
  disabled?: () => boolean;
  tooltipLabel?: string | (() => string);
  onToggle: () => void;
}) {
  const isDisabled = () => Boolean(props.disabled?.());
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={typeof props.tooltipLabel === "string" ? props.tooltipLabel : props.tooltipLabel?.()}
      tooltip={props.tooltipLabel ? <SipTooltip label={props.tooltipLabel} placement="top" /> : undefined}
      onPress={() => {
        if (isDisabled()) return;
        props.onToggle();
      }}
      style={{
        width: 34,
        height: 20,
        flexShrink: 0,
        cursor: isDisabled() ? "default" : "pointer",
        alignItems: props.checked() ? "flex-end" : "flex-start",
        opacity: isDisabled() ? 0.5 : 1,
      }}
      class={
        props.checked()
          ? "rounded-full bg-sip-dot justify-center px-0.5 active:opacity-80"
          : "rounded-full bg-border justify-center px-0.5 active:opacity-80"
      }
    >
      <View class="rounded-full bg-white shadow-sm" style={{ width: 16, height: 16 }} />
    </View>
  );
}

export interface ShortcutConflictInfo {
  message: string;
  swapLabel?: string;
  onSwap?: () => void;
  onDismiss?: () => void;
}

export interface ShortcutRecorderControlProps {
  actionId: GlobalShortcutActionId;
  value: () => string;
  defaultShortcut: string;
  disabled?: () => boolean;
  issue?: () => ShortcutConflictInfo | null;
  onChange: (nextCanonical: string) => void;
  onInvalid?: (reason: string) => void;
  onClear?: () => void;
}

export function ShortcutRecorderControl(props: ShortcutRecorderControlProps) {
  let fieldRef: ViewRef | undefined;
  const localError = signal<string | null>(null);
  const recording = () => activeRecordingShortcutId() === props.actionId;
  const isDisabled = () => Boolean(props.disabled?.());

  const parts = () => formatGlobalShortcutParts(props.value());
  const hasValue = () => parts().length > 0;
  const isDefault = () => props.value() === props.defaultShortcut;

  function beginRecord() {
    if (isDisabled()) return;
    localError.set(null);
    props.issue?.()?.onDismiss?.();
    if (recording()) {
      stopShortcutRecording(props.actionId);
      return;
    }
    startShortcutRecording(props.actionId, (canonical) => {
      localError.set(null);
      props.onChange(canonical);
    });
    fieldRef?.focus();
  }

  function endRecord() {
    if (recording()) {
      stopShortcutRecording(props.actionId);
    }
  }

  function handleClear() {
    if (isDisabled() || !hasValue()) return;
    localError.set(null);
    if (props.onClear) {
      props.onClear();
    } else {
      props.onChange("");
    }
  }

  function handleReset() {
    if (isDisabled() || isDefault()) return;
    localError.set(null);
    props.onChange(props.defaultShortcut);
  }

  function handleKeyDown(e: KeyEvent) {
    if (!recording()) return;
    const res = keyEventToShortcut(e);
    if (res.kind === "ignore") return;
    if (res.kind === "cancel") {
      localError.set(null);
      endRecord();
      return;
    }
    if (res.kind === "clear") {
      localError.set(null);
      endRecord();
      handleClear();
      return;
    }
    if (res.kind === "invalid") {
      localError.set(res.reason);
      props.onInvalid?.(res.reason);
      return;
    }
    localError.set(null);
    endRecord();
    props.onChange(res.shortcut);
  }

  cleanup(() => {
    stopShortcutRecording(props.actionId);
  });

  const activeIssue = () => {
    const ext = props.issue?.();
    if (ext) return ext;
    const err = localError();
    if (err) {
      return {
        message: err,
        onDismiss: () => localError.set(null),
      } satisfies ShortcutConflictInfo;
    }
    return null;
  };

  return (
    <View class="flex-col items-end gap-1.5" style={{ flexShrink: 0 }}>
      <View class="flex-row items-center gap-1">
        {/* Fixed-slot Clear button (zero hover/visibility jitter) */}
        <View
          testID={`shortcut-clear-${props.actionId}`}
          role="button"
          tooltip={<SipTooltip label="清空快捷键" placement="top" />}
          onPress={handleClear}
          style={{
            width: 24,
            height: 24,
            flexShrink: 0,
            opacity: !recording() && hasValue() && !isDisabled() ? 1 : 0,
            cursor: !recording() && hasValue() && !isDisabled() ? "pointer" : "default",
            pointerEvents: !recording() && hasValue() && !isDisabled() ? "auto" : "none",
          }}
          class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
        >
          <Ico icon={X} size={13} class="text-muted-foreground" />
        </View>

        {/* Fixed-slot Reset button (zero layout jitter) */}
        <View
          testID={`shortcut-reset-${props.actionId}`}
          role="button"
          tooltip={
            <SipTooltip
              label={() => `恢复默认 ${formatGlobalShortcutLabel(props.defaultShortcut)}`}
              placement="top"
            />
          }
          onPress={handleReset}
          style={{
            width: 24,
            height: 24,
            flexShrink: 0,
            opacity: !recording() && !isDefault() && !isDisabled() ? 1 : 0,
            cursor: !recording() && !isDefault() && !isDisabled() ? "pointer" : "default",
            pointerEvents: !recording() && !isDefault() && !isDisabled() ? "auto" : "none",
          }}
          class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
        >
          <Ico icon={RotateCcw} size={12.5} class="text-muted-foreground" />
        </View>

        {/* Tactile Keycap Recorder Field */}
        <View
          ref={(node) => {
            fieldRef = node;
          }}
          testID={`shortcut-recorder-${props.actionId}`}
          role="button"
          focusable={!isDisabled()}
          captureKeys={recording() ? "all" : "none"}
          tooltip={
            <SipTooltip
              label={() =>
                isDisabled()
                  ? "先开启开关再录制"
                  : recording()
                    ? "按下组合键 · ⌫ 清空 · Esc 取消"
                    : "点击录制快捷键，按 ⌫ 清空"
              }
              placement="top"
            />
          }
          onPress={beginRecord}
          onKeyDown={handleKeyDown}
          onBlur={endRecord}
          style={{
            minWidth: 128,
            height: 32,
            paddingLeft: 9,
            paddingRight: 9,
            flexShrink: 0,
            cursor: isDisabled() ? "default" : "pointer",
            opacity: isDisabled() ? 0.55 : 1,
          }}
          class={
            recording()
              ? "rounded-lg border border-sip-accent bg-sip-accent/10 items-center justify-center"
              : activeIssue()
                ? "rounded-lg border border-amber-500/70 bg-amber-500/5 items-center justify-center hover:bg-amber-500/10 active:opacity-80"
                : "rounded-lg border border-border bg-sidebar items-center justify-center hover:bg-accent active:opacity-80"
          }
        >
          <If
            when={recording()}
            else={
              <If
                when={hasValue()}
                else={<Text class="text-[11.5px] text-muted-foreground">未设置</Text>}
              >
                <KeycapGroup parts={parts()} />
              </If>
            }
          >
            <Text class="text-[11.5px] font-medium text-sip-accent">按下快捷键…</Text>
          </If>
        </View>
      </View>

      <If when={Boolean(activeIssue())}>
        <View class="flex-row items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5">
          <Ico icon={AlertCircle} size={12} class="text-amber-600 dark:text-amber-400" />
          <Text class="text-[11px] text-amber-800 dark:text-amber-200">
            {activeIssue()?.message ?? ""}
          </Text>
          <If when={Boolean(activeIssue()?.onSwap)}>
            <SipButton
              size="xs"
              variant="secondary"
              label={activeIssue()?.swapLabel || "互换快捷键"}
              onPress={() => activeIssue()?.onSwap?.()}
            />
          </If>
          <If when={Boolean(activeIssue()?.onDismiss)}>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => activeIssue()?.onDismiss?.()}
              class="rounded px-1 py-0.5 hover:bg-amber-500/20 active:opacity-75"
            >
              <Text class="text-[10.5px] text-amber-700 dark:text-amber-300">忽略</Text>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
