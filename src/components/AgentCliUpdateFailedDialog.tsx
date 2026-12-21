/**
 * [INPUT]: depends on nsh (Clipboard, Scroll, signal, Text, View), agentUpdates store, SipDialog, SipDialogFooter, SipButton, Icons (AlertCircle, Check, Copy, Ico, RefreshCw)
 * [OUTPUT]: exports AgentCliUpdateFailedDialog showing exact executed command, version gap, ANSI-cleaned output log, and one-click retry/copy actions
 * [POS]: Mounted globally in SipShell alongside UpdateWhatsNewCard; triggered from SettingsAiAgents failure chips
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Scroll, signal, Text, View } from "nsh";
import {
  cliFailureDialogTarget,
  cliUpdateRuns,
  cliUpdatesMap,
  closeCliUpdateFailureDialog,
  runAgentCliUpdate,
} from "../store/agentUpdates";
import { AlertCircle, Check, Copy, Ico, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog, SipDialogFooter } from "./SipDialog";

export function AgentCliUpdateFailedDialog() {
  const copiedCmd = signal(false);
  const copiedLog = signal(false);
  const copyFailed = signal(false);

  async function copyText(text: string, which: "cmd" | "log") {
    copyFailed.set(false);
    try {
      const res = await Clipboard.write({ text });
      if (res === "failed") throw new Error("copy failed");
      if (which === "cmd") {
        copiedCmd.set(true);
        setTimeout(() => copiedCmd.set(false), 2000);
      } else {
        copiedLog.set(true);
        setTimeout(() => copiedLog.set(false), 2000);
      }
    } catch {
      copyFailed.set(true);
    }
  }

  return (
    <If when={cliFailureDialogTarget()}>
      {(target) => {
        const run = () => cliUpdateRuns()[target().kind];
        const info = () => cliUpdatesMap()[target().kind];
        const command = () => run()?.command || info()?.command || "";
        const installed = () => run()?.installedVersion || info()?.installedVersion || "";
        const latest = () => run()?.latestVersion || info()?.latestVersion || "";
        const output = () => run()?.output || "命令未输出错误信息。";
        const canRetry = () => Boolean(info()?.runnable);

        return (
          <SipDialog
            open={() => Boolean(cliFailureDialogTarget())}
            onClose={closeCliUpdateFailureDialog}
            size="lg"
            title={`无法更新 ${target().name}`}
            testID="cli-update-failed-dialog"
          >
            <View class="p-5 gap-3.5">
              <View class="flex-row items-start gap-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 px-3.5 py-2.5">
                <Ico
                  icon={AlertCircle}
                  size={15}
                  class="text-red-600 dark:text-red-400 shrink-0"
                />
                <View class="flex-1 gap-0.5">
                  <Text class="text-[12.5px] font-medium text-red-800 dark:text-red-200">
                    {installed() && latest()
                      ? `尝试从 v${installed()} 升级到 v${latest()} 时失败`
                      : "执行升级命令时遇到问题"}
                  </Text>
                  <If when={Boolean(info()?.message)}>
                    <Text class="text-[11.5px] leading-[17px] text-red-700/90 dark:text-red-300/90">
                      {info()!.message}
                    </Text>
                  </If>
                </View>
              </View>

              <If when={Boolean(command())}>
                <View class="gap-1">
                  <Text class="text-[11.5px] font-medium text-muted-foreground">
                    执行的命令
                  </Text>
                  <View class="rounded-lg bg-sidebar border border-border px-3 py-2">
                    <Text class="text-[12px] font-mono text-foreground">
                      {command()}
                    </Text>
                  </View>
                </View>
              </If>

              <View class="gap-1">
                <Text class="text-[11.5px] font-medium text-muted-foreground">
                  命令输出（已去除 ANSI 控制符）
                </Text>
                <Scroll
                  class="rounded-xl bg-sidebar border border-border p-3"
                  style={{ maxHeight: 240 }}
                >
                  <Text class="text-[11.5px] leading-[18px] font-mono text-foreground/90">
                    {output()}
                  </Text>
                </Scroll>
              </View>
            </View>

            <If when={copyFailed()}>
              <Text class="text-[12px] text-muted-foreground">复制失败，请重试</Text>
            </If>
            <SipDialogFooter
              left={
                <View class="flex-row items-center gap-1.5">
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={copiedLog() ? Check : Copy}
                    label={copiedLog() ? "已复制日志" : "复制日志"}
                    onPress={() => void copyText(output(), "log")}
                  />
                  <If when={Boolean(command())}>
                    <SipButton
                      size="xs"
                      variant="ghost"
                      icon={copiedCmd() ? Check : Copy}
                      label={copiedCmd() ? "已复制命令" : "复制命令"}
                      onPress={() => void copyText(command(), "cmd")}
                    />
                  </If>
                </View>
              }
              right={
                <View class="flex-row items-center gap-2">
                  <SipButton
                    size="sm"
                    variant="secondary"
                    label="关闭"
                    onPress={closeCliUpdateFailureDialog}
                  />
                  <If when={canRetry()}>
                    <SipButton
                      size="sm"
                      variant="primary"
                      icon={RefreshCw}
                      label="重试更新"
                      onPress={() => {
                        const kind = target().kind;
                        closeCliUpdateFailureDialog();
                        void runAgentCliUpdate(kind);
                      }}
                    />
                  </If>
                </View>
              }
            />
          </SipDialog>
        );
      }}
    </If>
  );
}
