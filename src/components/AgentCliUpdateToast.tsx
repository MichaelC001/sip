/**
 * [INPUT]: SipShell 提供专注与全屏状态。depends on nsh (Clipboard, computed, createMotion, effect, openUrl, Scroll, signal, Text, View), agentUpdates store, appStore (notify, postUpdateNotice, toastMessage), BrandIcon, SipSpinner, SipButton, SipTooltip, Icons
 * [OUTPUT]: 专注时推迟更新建议。保留用户触发的进度与结果。exports AgentCliUpdateToast non-modal bottom-right floating card mirroring Orca's offer/updating/failed/done state machine with expandable list and inline copy/open/retry controls
 * [POS]: Mounted in SipShell beneath UpdateWhatsNewCard priority; lets users update detected local CLIs without interrupting reading
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, createMotion, effect, openUrl, Scroll, signal, Text, View } from "nsh";
import {
  cliRunnableUpdates,
  cliUpdateRuns,
  cliUpdatesList,
  cliUpdateToastSession,
  cliUpdatesVisibleInToast,
  dismissCliUpdateToast,
  openCliUpdateFailureDialog,
  retryFailedAgentCliUpdates,
  runAgentCliUpdate,
  runAllAgentCliUpdates,
} from "../store/agentUpdates";
import { notify, postUpdateNotice, toastMessage } from "../store/appStore";
import { BrandIcon } from "./BrandIcon";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Ico,
  X,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

const DONE_AUTO_HIDE_MS = 3000;

export function AgentCliUpdateToast(props: { walking: () => boolean; quiet: boolean }) {
  const listOpen = signal(false);
  const copiedKind = signal<string | null>(null);
  let doneTimer: ReturnType<typeof setTimeout> | null = null;

  const visible = computed(() =>
    !postUpdateNotice() && (!props.quiet || cliUpdateToastSession() !== null) && cliUpdatesVisibleInToast()
  );

  const offerRows = computed(() => cliUpdatesList().filter((u) => !u.message));

  const view = computed<"offer" | "updating" | "failed" | "done">(() => {
    const sess = cliUpdateToastSession();
    if (!sess) return "offer";
    const runs = cliUpdateRuns();
    const phases = sess.targets.map((t) => runs[t.kind]?.phase ?? "done");
    if (phases.includes("running") || phases.includes("queued")) return "updating";
    if (phases.includes("failed")) return "failed";
    return "done";
  });

  const stats = computed(() => {
    const sess = cliUpdateToastSession();
    if (!sess) {
      const startable = cliRunnableUpdates().length;
      return {
        total: startable || offerRows().length,
        settled: 0,
        failed: 0,
        retryable: 0,
        canUpdate: startable > 0,
      };
    }
    const runs = cliUpdateRuns();
    const updates = cliUpdatesList();
    let settled = 0;
    let failed = 0;
    let retryable = 0;
    for (const t of sess.targets) {
      const ph = runs[t.kind]?.phase ?? "done";
      if (ph === "done" || ph === "failed") settled += 1;
      if (ph === "failed") {
        failed += 1;
        if (updates.some((u) => u.kind === t.kind && u.runnable)) {
          retryable += 1;
        }
      }
    }
    return {
      total: sess.targets.length,
      settled,
      failed,
      retryable,
      canUpdate: false,
    };
  });

  effect(() => {
    const v = view();
    const isVis = visible();
    if (doneTimer) {
      clearTimeout(doneTimer);
      doneTimer = null;
    }
    if (isVis && v === "done") {
      doneTimer = setTimeout(() => {
        doneTimer = null;
        dismissCliUpdateToast();
      }, DONE_AUTO_HIDE_MS);
    }
  });

  async function copyCommand(kind: string, cmd: string) {
    try {
      const res = await Clipboard.write({ text: cmd });
      if (res === "failed") throw new Error("copy failed");
      copiedKind.set(kind);
      setTimeout(() => {
        if (copiedKind() === kind) copiedKind.set(null);
      }, 2400);
      notify("已复制升级命令");
    } catch {
      notify("复制失败", "error");
    }
  }

  return (
    <If when={visible()}>
      {() => {
        const motion = createMotion({ enter: "fadeInUp", duration: 220 });
        const bottomOffset = () => {
          const base = props.walking() ? 98 : 20;
          return toastMessage() ? base + 54 : base;
        };
        const title = () => {
          const v = view();
          const st = stats();
          if (v === "offer") {
            return `${st.total} 个本机 CLI 可更新`;
          }
          if (v === "updating") {
            return `正在更新 ${Math.min(st.settled + 1, st.total)} / ${st.total} 个 CLI…`;
          }
          if (v === "failed") {
            return `${st.failed} 个 CLI 更新失败`;
          }
          return `${st.total} 个 CLI 已更新`;
        };

        return (
          <View
            testID="cli-update-toast"
            class="absolute right-5 w-[356px] rounded-2xl border border-border bg-popover shadow-2xl overflow-hidden"
            style={[
              motion.style,
              {
                bottom: bottomOffset(),
                maxWidth: "42%",
              },
            ]}
          >
            {/* Header Row */}
            <View class="flex-row items-center gap-2.5 px-3.5 py-2.5">
              <View class="w-5 h-5 items-center justify-center shrink-0">
                <If when={view() === "updating"}>
                  <SipSpinner size={15} trackColor="rgba(128,128,128,0.22)" />
                </If>
                <If when={view() === "done"}>
                  <Ico icon={CheckCircle2} size={16} class="text-emerald-600 dark:text-emerald-400" />
                </If>
                <If when={view() === "failed"}>
                  <Ico icon={AlertCircle} size={16} class="text-red-600 dark:text-red-400" />
                </If>
                <If when={view() === "offer"}>
                  <Ico icon={Download} size={15} class="text-muted-foreground" />
                </If>
              </View>

              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
                  {title()}
                </Text>
                <View
                  role="button"
                  onPress={() => listOpen.update((v) => !v)}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 self-start rounded px-1 -ml-1 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">
                    {listOpen() ? "收起列表" : "展开列表"}
                  </Text>
                  <Ico
                    icon={listOpen() ? ChevronUp : ChevronDown}
                    size={11}
                    class="text-muted-foreground"
                  />
                </View>
              </View>

              <If when={view() === "offer" && stats().canUpdate}>
                <SipButton
                  size="xs"
                  variant="primary"
                  label={`更新 ${stats().total} 个`}
                  onPress={() => runAllAgentCliUpdates()}
                />
              </If>
              <If when={view() === "failed" && stats().retryable > 0}>
                <SipButton
                  size="xs"
                  variant="primary"
                  label={`重试 ${stats().retryable} 个`}
                  onPress={() => retryFailedAgentCliUpdates()}
                />
              </If>
              <If when={view() !== "done"}>
                <View
                  testID="cli-update-toast-close"
                  role="button"
                  accessibilityLabel="关闭更新提示"
                  tooltip={<SipTooltip label={view() === "updating" ? "隐藏（后台继续更新）" : "今天不再提醒"} placement="top" align="end" />}
                  onPress={() => dismissCliUpdateToast()}
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="w-6 h-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={13} class="text-muted-foreground" />
                </View>
              </If>
            </View>

            {/* Expandable List */}
            <If when={listOpen()}>
              <Scroll
                class="border-t border-border/70 px-2.5 py-2"
                style={{ maxHeight: 220 }}
              >
                <View class="gap-1">
                  <If
                    when={view() === "offer"}
                    else={
                      <Each of={cliUpdateToastSession()?.targets ?? []}>
                        {(t) => {
                          const phase = () => cliUpdateRuns()[t().kind]?.phase ?? "done";
                          return (
                            <View class="flex-row items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-accent/60">
                              <BrandIcon providerId={`cli-${t().kind}`} preferProvider size={15} />
                              <View class="flex-1 min-w-0">
                                <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                                  {t().name}
                                </Text>
                                <Text class="text-[10.5px] font-mono text-muted-foreground">
                                  {`${t().from} → ${t().to}`}
                                </Text>
                              </View>
                              <If when={phase() === "running" || phase() === "queued"}>
                                <SipSpinner size={12} trackColor="rgba(128,128,128,0.2)" />
                              </If>
                              <If when={phase() === "done"}>
                                <Ico icon={CheckCircle2} size={14} class="text-emerald-600 dark:text-emerald-400" />
                              </If>
                              <If when={phase() === "failed"}>
                                <SipButton
                                  size="xs"
                                  variant="ghost"
                                  label="失败 · 详情"
                                  onPress={() => openCliUpdateFailureDialog(t().kind, t().name)}
                                />
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    }
                  >
                    <Each of={offerRows()}>
                      {(u) => {
                        const isCopied = () => copiedKind() === u().kind;
                        const phase = () => cliUpdateRuns()[u().kind]?.phase ?? "idle";
                        return (
                          <View class="flex-row items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-accent/60">
                            <BrandIcon providerId={u().id} preferProvider size={15} />
                            <View class="flex-1 min-w-0">
                              <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                                {u().name}
                              </Text>
                              <Text class="text-[10.5px] font-mono text-muted-foreground">
                                {`${u().installedVersion} → ${u().latestVersion}`}
                              </Text>
                            </View>
                            <If when={phase() === "running"}>
                              <SipSpinner size={12} trackColor="rgba(128,128,128,0.2)" />
                            </If>
                            <If when={phase() === "failed"}>
                              <SipButton
                                size="xs"
                                variant="ghost"
                                label="详情"
                                onPress={() => openCliUpdateFailureDialog(u().kind, u().name)}
                              />
                            </If>
                            <If when={phase() !== "running" && phase() !== "failed"}>
                              <If
                                when={u().runnable}
                                else={
                                  <If
                                    when={Boolean(u().url)}
                                    else={
                                      <SipButton
                                        size="xs"
                                        variant="secondary"
                                        icon={isCopied() ? Check : Copy}
                                        label={isCopied() ? "已复制" : "复制命令"}
                                        onPress={() => void copyCommand(u().kind, u().command)}
                                      />
                                    }
                                  >
                                    <SipButton
                                      size="xs"
                                      variant="secondary"
                                      icon={ExternalLink}
                                      label="打开"
                                      onPress={() => u().url && void openUrl(u().url!)}
                                    />
                                  </If>
                                }
                              >
                                <SipButton
                                  size="xs"
                                  variant="secondary"
                                  label="更新"
                                  onPress={() => void runAgentCliUpdate(u().kind)}
                                />
                              </If>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </If>
                </View>
              </Scroll>
            </If>
          </View>
        );
      }}
    </If>
  );
}
