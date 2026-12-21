/**
 * [INPUT]: 设置页调用 sipApi 手动检查或执行更新。启动发现只写 localAgentCatalog。
 * [OUTPUT]: 提供本机工具目录、检查结果、逐项更新状态和用户主动展开的失败日志。
 * [POS]: 仅设置页展示 CLI 更新。不读旧版启动检查偏好，不产生全局通知。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
import type { AgentCatalogItem, AgentCliUpdateInfo, AgentCliUpdateRunState } from "../types";

export const localAgentCatalog = signal<AgentCatalogItem[]>([]);
export const cliUpdatesMap = signal<Record<string, AgentCliUpdateInfo>>({});
export const cliUpdateRuns = signal<Record<string, AgentCliUpdateRunState>>({});
export const cliUpdatesChecking = signal(false);
export const cliCheckNote = signal("");
export const cliFailureDialogTarget = signal<{ kind: string; name: string } | null>(null);
export const cliRunning = computed(() =>
  Object.values(cliUpdateRuns()).some((r) => r.phase === "running" || r.phase === "queued")
);
export const cliRunnableUpdates = computed(() =>
  Object.values(cliUpdatesMap()).filter((u) => u.runnable)
);

export async function checkAgentCliUpdates() {
  if (cliUpdatesChecking() || cliRunning()) return;
  cliUpdatesChecking.set(true);
  cliCheckNote.set("");
  try {
    const { updates } = await sipApi.checkAgentUpdates(true);
    const next: Record<string, AgentCliUpdateInfo> = {};
    for (const u of updates) next[u.kind] = u;
    cliUpdatesMap.set(next);
    cliUpdateRuns.set({});
    cliCheckNote.set(updates.length ? "" : "未发现可用更新");
  } catch (e) {
    cliCheckNote.set(`检查失败，${String(e).replace(/^Error:\s*/i, "")}`);
  } finally {
    cliUpdatesChecking.set(false);
  }
}

export async function runAgentCliUpdate(kind: string): Promise<boolean> {
  const existing = cliUpdateRuns()[kind];
  const info = cliUpdatesMap()[kind];
  if (!info?.runnable || cliUpdatesChecking() || existing?.phase === "running" || existing?.phase === "queued") {
    return false;
  }
  const update = (state: AgentCliUpdateRunState) =>
    cliUpdateRuns.update((prev) => ({ ...prev, [kind]: state }));
  const { command, installedVersion, latestVersion } = info;
  update({ phase: "running", command, installedVersion, latestVersion });
  try {
    const result = await sipApi.runAgentUpdate(kind);
    update({
      phase: result.ok ? "done" : "failed",
      command: result.command,
      output: result.output,
      installedVersion: result.installedVersion ?? (result.ok ? null : installedVersion),
      latestVersion: result.latestVersion ?? latestVersion,
      finishedAt: Date.now(),
    });
    if (result.ok) {
      cliUpdatesMap.update((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
    }
    return result.ok;
  } catch (e) {
    update({ phase: "failed", command, output: String(e), installedVersion, latestVersion, finishedAt: Date.now() });
    return false;
  }
}

export function runAllAgentCliUpdates() {
  if (cliRunning() || cliUpdatesChecking()) return;
  for (const item of cliRunnableUpdates()) void runAgentCliUpdate(item.kind);
}

export function openCliUpdateFailureDialog(kind: string, name: string) {
  cliFailureDialogTarget.set({ kind, name });
}

export function closeCliUpdateFailureDialog() {
  cliFailureDialogTarget.set(null);
}
