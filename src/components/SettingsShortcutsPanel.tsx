/**
 * [INPUT]: depends on computed, signal, Text, View from "nsh", Icons (Ico, Keyboard, RotateCcw), SipButton, SipTooltip (formatPlatformShortcut), ShortcutRecorderControl (KeycapGroup, ShortcutConflictInfo, ShortcutPillSwitch, ShortcutRecorderControl), appStore (notify, sipSettings, updateSipTypography), and globalShortcuts (GLOBAL_SHORTCUT_DEFS, areGlobalShortcutsAtDefault, buildGlobalShortcutsPatch, findGlobalShortcutConflict, formatGlobalShortcutLabel, globalShortcutStatuses, resolveGlobalShortcuts)
 * [OUTPUT]: 导航列出后退和前进。文末动作说明已读和续读。按上下文列出专注、伴读和播放快捷键。exports SettingsShortcutsPanel featuring Rockshot-style system-wide global shortcut management with live recording, conflict detection/swap, OS occupancy feedback, master switch, and grouped platform-aware in-app shortcut reference
 * [POS]: Settings › 快捷键 dedicated page inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import type { GlobalShortcutActionId } from "../types";
import { notify, sipSettings, updateSipTypography } from "../store/appStore";
import {
  areGlobalShortcutsAtDefault,
  buildGlobalShortcutsPatch,
  DEFAULT_READING_FOCUS_SHORTCUT,
  findGlobalShortcutConflict,
  formatGlobalShortcutLabel,
  GLOBAL_SHORTCUT_DEFS,
  globalShortcutStatuses,
  resolveGlobalShortcuts,
  resolveReadingFocusShortcut,
} from "../utils/globalShortcuts";
import { SIP_ACCENT } from "../utils/tokens";
import { Ico, Keyboard, RotateCcw } from "./Icons";
import {
  KeycapGroup,
  ShortcutPillSwitch,
  ShortcutRecorderControl,
  type ShortcutConflictInfo,
} from "./ShortcutRecorderControl";
import { SipButton } from "./SipButton";
import { formatPlatformShortcut } from "./SipTooltip";

interface ReferenceShortcutGroup {
  title: string;
  items: ReadonlyArray<readonly [string, string]>;
}

const IN_APP_SHORTCUT_GROUPS: readonly ReferenceShortcutGroup[] = [
  {
    title: "通用与导航",
    items: [
      ["Mod+,", "打开设置"],
      ["Mod+K", "搜索与命令"],
      ["Mod+[", "返回上一栏目或原文"],
      ["Mod+]", "前进到下一栏目"],
      ["Mod+Shift+A", "后台任务中心"],
      ["Mod+V", "剪贴板链接直读或预览"],
      ["[ / ]", "切换侧栏 / 伴读或字幕栏"],
      ["Esc", "关闭弹层 / 退出全屏"],
    ],
  },
  {
    title: "阅读与双语",
    items: [
      ["F / Esc", "专注阅读 / 恢复分栏"],
      ["T", "切换双语 / 中文 / 原文"],
      ["j / k", "下一篇 / 上一篇（含漫步）"],
      ["e", "标为已读并继续下一篇"],
      ["s / m", "收藏 / 已读"],
      ["r / o", "朗读 / 打开原文"],
      ["1 / 2 / 3", "改写 / 翻译 / 原文"],
    ],
  },
  {
    title: "音视频播放",
    items: [
      ["Mod+F", "字幕内搜索 / 列表搜索"],
      ["F / Esc", "视频全屏 / 退出全屏"],
      ["J / K / L", "后退 15 秒 / 播放暂停 / 前进 30 秒"],
      ["↑ / ↓", "上一句 / 下一句"],
      ["C / M", "切换字幕 / 静音"],
    ],
  },
  {
    title: "电子书与灯箱",
    items: [
      ["← / →", "电子书翻页 / 灯箱 / 卡片 / 漫步"],
      ["Space / ⇧Space", "电子书下/上一页 / 播放暂停 / 漫步"],
      ["PgUp / PgDn", "电子书上一页 / 下一页"],
      ["= / - / 0", "灯箱与 PDF 缩放 / 还原大小"],
    ],
  },
];

function formatRefTokens(raw: string): string[] {
  if (raw.includes(" / ")) {
    const parts = raw.split(" / ");
    return parts.flatMap((part, idx) =>
      idx === 0
        ? formatPlatformShortcut(part)
        : ["/", ...formatPlatformShortcut(part)]
    );
  }
  return formatPlatformShortcut(raw);
}

export function SettingsShortcutsPanel() {
  const conflictMap = signal<Partial<Record<GlobalShortcutActionId, ShortcutConflictInfo>>>({});
  const readingFocusIssue = signal<ShortcutConflictInfo | null>(null);
  const resetting = signal(false);

  const resolved = computed(() => resolveGlobalShortcuts(sipSettings()));
  const readingFocusShortcut = computed(() => resolveReadingFocusShortcut(sipSettings()));
  const inAppShortcutGroups = computed<readonly ReferenceShortcutGroup[]>(() => {
    const focusCombo = readingFocusShortcut();
    const focusRef = focusCombo
      ? `F / ${formatGlobalShortcutLabel(focusCombo)} / Esc`
      : "F / Esc";
    return IN_APP_SHORTCUT_GROUPS.map((g) =>
      g.title === "阅读与双语"
        ? {
            ...g,
            items: g.items.map((item) =>
              item[1] === "专注阅读 / 恢复分栏" ? ([focusRef, item[1]] as const) : item
            ),
          }
        : g
    );
  });
  const atDefault = computed(() => areGlobalShortcutsAtDefault(sipSettings()));

  const summaryStats = computed(() => {
    const r = resolved();
    const statuses = globalShortcutStatuses();
    let activeCount = 0;
    let errorCount = 0;
    for (const def of GLOBAL_SHORTCUT_DEFS) {
      const b = r.bindings[def.id];
      const st = statuses[def.id];
      if (r.masterEnabled && b.enabled && b.shortcut) {
        if (st.error) errorCount += 1;
        else activeCount += 1;
      }
    }
    return { activeCount, errorCount, total: GLOBAL_SHORTCUT_DEFS.length };
  });

  function clearConflict(id: GlobalShortcutActionId) {
    conflictMap.update((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function toggleMaster() {
    const r = resolved();
    const next = !r.masterEnabled;
    await updateSipTypography(buildGlobalShortcutsPatch(sipSettings(), { masterEnabled: next }));
    notify(next ? "已启用全局快捷键" : "已暂停全部全局快捷键");
  }

  async function toggleAction(id: GlobalShortcutActionId) {
    const r = resolved();
    const next = !r.bindings[id].enabled;
    clearConflict(id);
    await updateSipTypography(
      buildGlobalShortcutsPatch(sipSettings(), { binding: { [id]: { enabled: next } } })
    );
  }

  async function applyShortcut(id: GlobalShortcutActionId, canonical: string) {
    const cur = sipSettings();
    const r = resolveGlobalShortcuts(cur);

    if (!canonical) {
      clearConflict(id);
      await updateSipTypography(
        buildGlobalShortcutsPatch(cur, { binding: { [id]: { shortcut: "" } } })
      );
      notify("已清空快捷键");
      return;
    }

    const conflict = findGlobalShortcutConflict(id, canonical, r);
    if (conflict) {
      const original = r.bindings[id].shortcut;
      conflictMap.update((prev) => ({
        ...prev,
        [id]: {
          message: `与「${conflict.title}」冲突`,
          swapLabel: "互换快捷键",
          onSwap: () => {
            clearConflict(id);
            clearConflict(conflict.id);
            void updateSipTypography(
              buildGlobalShortcutsPatch(sipSettings(), {
                binding: {
                  [id]: { shortcut: canonical, enabled: true },
                  [conflict.id]: { shortcut: original },
                },
              })
            ).then(() => {
              notify(`已与「${conflict.title}」互换快捷键`);
            });
          },
          onDismiss: () => clearConflict(id),
        },
      }));
      return;
    }

    clearConflict(id);
    await updateSipTypography(
      buildGlobalShortcutsPatch(cur, {
        binding: { [id]: { shortcut: canonical, enabled: true } },
      })
    );
    notify(`已更新快捷键为 ${formatGlobalShortcutLabel(canonical)}`);
  }

  async function applyReadingFocusShortcut(canonical: string) {
    const cur = sipSettings();
    if (!canonical) {
      readingFocusIssue.set(null);
      await updateSipTypography({ readingFocusShortcut: "" });
      notify("已清空专注阅读组合键（仍可使用单键 F 与 Esc）");
      return;
    }
    const r = resolveGlobalShortcuts(cur);
    if (r.masterEnabled) {
      for (const def of GLOBAL_SHORTCUT_DEFS) {
        const b = r.bindings[def.id];
        if (b.enabled && b.shortcut === canonical) {
          readingFocusIssue.set({
            message: `与全局快捷键「${def.title}」冲突`,
            onDismiss: () => readingFocusIssue.set(null),
          });
          return;
        }
      }
    }
    readingFocusIssue.set(null);
    await updateSipTypography({ readingFocusShortcut: canonical });
    notify(`已更新文章专注阅读快捷键为 ${formatGlobalShortcutLabel(canonical)}`);
  }

  async function resetAllShortcuts() {
    if (resetting() || atDefault()) return;
    resetting.set(true);
    conflictMap.set({});
    try {
      await updateSipTypography(buildGlobalShortcutsPatch(sipSettings(), { resetAll: true, masterEnabled: true }));
      notify("已恢复全部默认全局快捷键");
    } finally {
      resetting.set(false);
    }
  }

  return (
    <View class="gap-5">
      {/* Card 1: System-wide Global Shortcuts */}
      <View class="rounded-2xl border border-border bg-card overflow-hidden">
        {/* Header Bar */}
        <View class="p-5 gap-3 border-b border-border">
          <View class="flex-row items-center justify-between gap-3">
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Ico icon={Keyboard} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14.5px] font-semibold text-foreground">全局快捷键</Text>
              <View
                class={
                  !resolved().masterEnabled
                    ? "rounded-full bg-muted px-2 py-0.5"
                    : summaryStats().errorCount > 0
                      ? "rounded-full bg-amber-500/12 px-2 py-0.5"
                      : "rounded-full bg-emerald-500/12 px-2 py-0.5"
                }
              >
                <Text
                  class={
                    !resolved().masterEnabled
                      ? "text-[10.5px] font-medium text-muted-foreground"
                      : summaryStats().errorCount > 0
                        ? "text-[10.5px] font-medium text-amber-700 dark:text-amber-300"
                        : "text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400"
                  }
                >
                  {!resolved().masterEnabled
                    ? "已全部暂停"
                    : summaryStats().errorCount > 0
                      ? `${summaryStats().errorCount} 项冲突`
                      : `已生效 ${summaryStats().activeCount} 项`}
                </Text>
              </View>
            </View>
            <View class="flex-row items-center gap-2.5 shrink-0">
              <SipButton
                testID="shortcuts-reset-all-btn"
                size="xs"
                variant="ghost"
                icon={RotateCcw}
                label="恢复默认"
                loading={resetting}
                disabled={() => atDefault()}
                onPress={() => void resetAllShortcuts()}
              />
              <ShortcutPillSwitch
                testID="shortcuts-master-toggle"
                checked={() => resolved().masterEnabled}
                tooltipLabel={() => (resolved().masterEnabled ? "暂停全部全局快捷键" : "启用全部全局快捷键")}
                onToggle={() => void toggleMaster()}
              />
            </View>
          </View>
          <Text class="text-[12px] leading-[18px] text-muted-foreground">
            默认仅启用「静默剪藏剪贴板」（{formatGlobalShortcutLabel("alt+mod+o")}）。点击按键框录制组合键，按退格键清空，Esc 取消。
          </Text>
        </View>

        {/* Action Rows */}
        <View
          style={{
            opacity: resolved().masterEnabled ? 1 : 0.55,
          }}
        >
          <Each of={[...GLOBAL_SHORTCUT_DEFS]}>
            {(def, idx) => {
              const binding = () => resolved().bindings[def().id];
              const status = () => globalShortcutStatuses()[def().id];
              const rowDisabled = () =>
                !resolved().masterEnabled || (Boolean(binding().shortcut) && !binding().enabled);
              const rowIssue = (): ShortcutConflictInfo | null => {
                const local = conflictMap()[def().id];
                if (local) return local;
                const osErr = status().error;
                if (resolved().masterEnabled && binding().enabled && osErr) {
                  return { message: osErr };
                }
                return null;
              };
              const statusDotClass = () => {
                if (!resolved().masterEnabled || !binding().enabled || !binding().shortcut) {
                  return "w-1.5 h-1.5 rounded-full bg-muted-foreground/40";
                }
                if (status().error || conflictMap()[def().id]) {
                  return "w-1.5 h-1.5 rounded-full bg-amber-500";
                }
                if (status().registered) {
                  return "w-1.5 h-1.5 rounded-full bg-emerald-500";
                }
                return "w-1.5 h-1.5 rounded-full bg-muted-foreground/60";
              };
              const statusLabel = () => {
                if (!resolved().masterEnabled) return "全局暂停";
                if (!binding().enabled) return "已停用";
                if (!binding().shortcut) return "未设置";
                if (status().error || conflictMap()[def().id]) return "需处理";
                if (status().registered) return "已生效";
                return "待生效";
              };

              return (
                <View
                  testID={`shortcut-row-${def().id}`}
                  class={
                    idx() > 0
                      ? "border-t border-border px-5 py-3.5 flex-row items-start justify-between gap-4 hover:bg-accent/35"
                      : "px-5 py-3.5 flex-row items-start justify-between gap-4 hover:bg-accent/35"
                  }
                >
                  <View class="flex-1 min-w-0 gap-1">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[13px] font-medium text-foreground">
                        {def().title}
                      </Text>
                      <View class="flex-row items-center gap-1">
                        <View class={statusDotClass()} />
                        <Text class="text-[10.5px] text-muted-foreground">
                          {statusLabel()}
                        </Text>
                      </View>
                    </View>
                    <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                      {def().description}
                    </Text>
                  </View>

                  <View class="flex-row items-start gap-3 shrink-0 pt-0.5">
                    <ShortcutRecorderControl
                      actionId={def().id}
                      value={() => binding().shortcut}
                      defaultShortcut={def().defaultShortcut}
                      disabled={rowDisabled}
                      issue={rowIssue}
                      onChange={(next) => void applyShortcut(def().id, next)}
                    />
                    <View style={{ paddingTop: 6 }}>
                      <ShortcutPillSwitch
                        testID={`shortcut-toggle-${def().id}`}
                        checked={() => Boolean(binding().shortcut) && binding().enabled}
                        disabled={() => !resolved().masterEnabled || !binding().shortcut}
                        tooltipLabel={() =>
                          !binding().shortcut
                            ? "先点击左侧按键框录制快捷键"
                            : binding().enabled
                              ? "停用此快捷键"
                              : "启用此快捷键"
                        }
                        onToggle={() => void toggleAction(def().id)}
                      />
                    </View>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Card 2: Grouped In-App Shortcuts Reference */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        <View class="gap-1">
          <Text class="text-[14px] font-semibold text-foreground">应用内快捷键</Text>
          <Text class="text-[11.5px] text-muted-foreground">
            在 Sip 窗口获得焦点且非文字输入态时生效，自动按当前视图隔离。
          </Text>
        </View>

        <View
          testID="shortcut-row-readingFocus"
          class="rounded-xl border border-border/80 bg-muted/35 px-4 py-3 flex-row items-start justify-between gap-4"
        >
          <View class="flex-1 min-w-0 gap-1">
            <Text class="text-[13px] font-medium text-foreground">文章专注阅读</Text>
            <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
              隐藏侧栏、列表与右侧 AI 伴读栏进入专注阅读（默认 {formatGlobalShortcutLabel(DEFAULT_READING_FOCUS_SHORTCUT)}，单键 F 与 Esc 仍可用）
            </Text>
          </View>
          <View class="shrink-0 pt-0.5">
            <ShortcutRecorderControl
              actionId="readingFocus"
              value={readingFocusShortcut}
              defaultShortcut={DEFAULT_READING_FOCUS_SHORTCUT}
              issue={readingFocusIssue}
              onChange={(next) => void applyReadingFocusShortcut(next)}
            />
          </View>
        </View>

        <View class="gap-4">
          <Each of={[...inAppShortcutGroups()]}>
            {(group) => (
              <View class="gap-2">
                <Text class="text-[11px] font-semibold tracking-wider text-muted-foreground">
                  {group().title}
                </Text>
                <View class="flex-row flex-wrap gap-x-6 gap-y-1">
                  <Each of={[...group().items]}>
                    {(row) => (
                      <View
                        class="flex-row items-center justify-between gap-2 py-1.5 border-b border-border/50"
                        style={{ width: "47%" }}
                      >
                        <Text class="text-[12px] text-muted-foreground flex-1 min-w-0 line-clamp-1">
                          {row()[1]}
                        </Text>
                        <KeycapGroup parts={formatRefTokens(row()[0])} />
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
