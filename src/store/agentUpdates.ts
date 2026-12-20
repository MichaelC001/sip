/**
 * [INPUT]: depends on nsh primitives (computed, signal, Storage), sipApi, appStore (notify, scanLocalAgents), types (AgentCatalogItem, AgentCliUpdateInfo, AgentCliUpdateRunState)
 * [OUTPUT]: exports localAgentCatalog, cliUpdatesMap, cliUpdateRuns, cliUpdatesChecking, cliLastCheckedAt, cliUpdateCheckEnabled, cliUpdateToastSession, cliFailureDialogTarget, cliUpdatesList, cliRunnableUpdates, cliAvailableUpdateCount, cliUpdatesVisibleInToast, offerKeyForUpdate, shouldShowCliUpdateToast, hydrateCliUpdatePrefs, setCliUpdateCheckEnabled, checkAgentCliUpdates, runAgentCliUpdate, runAllAgentCliUpdates, retryFailedAgentCliUpdates, dismissCliUpdateToast, openCliUpdateFailureDialog, closeCliUpdateFailureDialog
 * [POS]: Singleton state machine for local CLI Agent update discovery, Orca-style daily/per-version toast dismissal memory, parallel safe upgrades, and failure diagnostics
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Storage } from "nsh";
import { sipApi } from "../api/client";
import type {
  AgentCatalogItem,
  AgentCliUpdateInfo,
  AgentCliUpdateRunState,
} from "../types";

const CLI_UPDATE_PREFS_KEY = "sip.agentCliUpdates.prefs.v1";
const CLI_UPDATE_CARD_KEY = "sip.agentCliUpdateCard.v1";
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

interface CardMemory {
  closedAt: number;
  seen: string[];
}

export interface CliUpdateToastTarget {
  kind: string;
  name: string;
  from: string;
  to: string;
}

export interface CliUpdateToastSession {
  targets: CliUpdateToastTarget[];
  shownKeys: string[];
}

export const localAgentCatalog = signal<AgentCatalogItem[]>([]);
export const cliUpdatesMap = signal<Record<string, AgentCliUpdateInfo>>({});
export const cliUpdateRuns = signal<Record<string, AgentCliUpdateRunState>>({});
export const cliUpdatesChecking = signal(false);
export const cliLastCheckedAt = signal<number | null>(null);
export const cliUpdateCheckEnabled = signal(true);
export const cliUpdateCardMemory = signal<CardMemory>({ closedAt: 0, seen: [] });
export const cliUpdateToastSession = signal<CliUpdateToastSession | null>(null);
export const cliFailureDialogTarget = signal<{ kind: string; name: string } | null>(null);

let notifyFn: ((text: string, tone?: "info" | "error") => void) | null = null;
let rescanFn: ((quiet?: boolean) => Promise<void>) | null = null;
let prefsHydrated = false;
let checkInFlight: Promise<AgentCliUpdateInfo[]> | null = null;

export function setCliUpdateHooks(hooks: {
  notify?: (text: string, tone?: "info" | "error") => void;
  rescan?: (quiet?: boolean) => Promise<void>;
}) {
  if (hooks.notify) notifyFn = hooks.notify;
  if (hooks.rescan) rescanFn = hooks.rescan;
}

export function offerKeyForUpdate(u: Pick<AgentCliUpdateInfo, "kind" | "latestVersion">): string {
  return `${u.kind}@${u.latestVersion}`;
}

/**
 * Pure helper mirroring Orca's daily cooldown + per-release offer memory:
 * - If no actionable updates exist, hide.
 * - If any update key has never been seen before, show immediately (even within 24h of a prior dismiss).
 * - Otherwise wait 24h from `closedAt`.
 */
export function shouldShowCliUpdateToast(
  updates: readonly AgentCliUpdateInfo[],
  memory: CardMemory,
  now = Date.now()
): boolean {
  const actionable = updates.filter((u) => !u.message);
  if (actionable.length === 0) return false;
  const seenSet = new Set(memory.seen);
  const hasNewRelease = actionable.some((u) => !seenSet.has(offerKeyForUpdate(u)));
  if (hasNewRelease) return true;
  if (!memory.closedAt) return true;
  return now - memory.closedAt >= DAILY_COOLDOWN_MS;
}

export const cliUpdatesList = computed<AgentCliUpdateInfo[]>(() =>
  Object.values(cliUpdatesMap()).sort((a, b) => a.name.localeCompare(b.name))
);

export const cliRunnableUpdates = computed<AgentCliUpdateInfo[]>(() =>
  cliUpdatesList().filter((u) => u.runnable)
);

export const cliAvailableUpdateCount = computed<number>(() => cliUpdatesList().length);

export const cliUpdatesVisibleInToast = computed<boolean>(() => {
  if (cliUpdateToastSession() !== null) return true;
  return shouldShowCliUpdateToast(cliUpdatesList(), cliUpdateCardMemory());
});

function persistCardMemory(next: CardMemory) {
  cliUpdateCardMemory.set(next);
  try {
    void Storage.setItem(CLI_UPDATE_CARD_KEY, JSON.stringify(next)).catch(() => {});
  } catch {
    // Ignore headless environments without Storage
  }
}

export async function hydrateCliUpdatePrefs() {
  if (prefsHydrated) return;
  prefsHydrated = true;
  try {
    const rawPrefs = await Storage.getItem(CLI_UPDATE_PREFS_KEY);
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs) as { autoCheck?: unknown };
      if (typeof parsed.autoCheck === "boolean") {
        cliUpdateCheckEnabled.set(parsed.autoCheck);
      }
    }
  } catch {
    // Ignore corrupt or missing storage
  }
  try {
    const rawMem = await Storage.getItem(CLI_UPDATE_CARD_KEY);
    if (rawMem) {
      const parsed = JSON.parse(rawMem) as Partial<CardMemory>;
      cliUpdateCardMemory.set({
        closedAt: typeof parsed.closedAt === "number" ? parsed.closedAt : 0,
        seen: Array.isArray(parsed.seen)
          ? parsed.seen.filter((x): x is string => typeof x === "string")
          : [],
      });
    }
  } catch {
    // Ignore corrupt or missing storage
  }
}

export async function setCliUpdateCheckEnabled(enabled: boolean) {
  cliUpdateCheckEnabled.set(enabled);
  try {
    await Storage.setItem(CLI_UPDATE_PREFS_KEY, JSON.stringify({ autoCheck: enabled }));
  } catch {
    // Ignore headless storage failures
  }
  notifyFn?.(enabled ? "已开启本机 CLI 自动检查更新" : "已关闭本机 CLI 自动检查更新");
}

export async function checkAgentCliUpdates(quiet = true, force = false): Promise<AgentCliUpdateInfo[]> {
  if (checkInFlight) return checkInFlight;
  cliUpdatesChecking.set(true);
  const run = (async () => {
    try {
      const res = await sipApi.checkAgentUpdates(force);
      const next: Record<string, AgentCliUpdateInfo> = {};
      for (const u of res.updates ?? []) {
        next[u.kind] = u;
      }
      cliUpdatesMap.set(next);
      cliLastCheckedAt.set(res.checkedAt ?? Date.now());
      if (!quiet) {
        if (res.updates.length > 0) {
          notifyFn?.(`发现 ${res.updates.length} 个本机 CLI 有可用更新`);
        } else {
          notifyFn?.("已检测的本机 CLI 均为最新版本");
        }
      }
      return res.updates ?? [];
    } catch (e) {
      if (!quiet) {
        notifyFn?.(`检查 CLI 更新失败：${String(e)}`, "error");
      }
      return [];
    } finally {
      cliUpdatesChecking.set(false);
      checkInFlight = null;
    }
  })();
  checkInFlight = run;
  return run;
}

export async function runAgentCliUpdate(kind: string): Promise<boolean> {
  const existingRun = cliUpdateRuns()[kind];
  if (existingRun?.phase === "running" || existingRun?.phase === "queued") {
    return false;
  }
  const info = cliUpdatesMap()[kind];
  cliUpdateRuns.update((prev) => ({
    ...prev,
    [kind]: {
      phase: "running",
      command: info?.command,
      installedVersion: info?.installedVersion ?? null,
      latestVersion: info?.latestVersion ?? null,
    },
  }));
  try {
    const res = await sipApi.runAgentUpdate(kind);
    if (res.ok) {
      cliUpdateRuns.update((prev) => ({
        ...prev,
        [kind]: {
          phase: "done",
          command: res.command,
          output: res.output,
          installedVersion: res.installedVersion ?? info?.latestVersion ?? null,
          latestVersion: res.latestVersion ?? info?.latestVersion ?? null,
          finishedAt: Date.now(),
        },
      }));
      cliUpdatesMap.update((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
      notifyFn?.(`${info?.name ?? kind} 已更新${res.installedVersion ? `至 v${res.installedVersion}` : ""}`);
      if (rescanFn) void rescanFn(true);
      return true;
    }
    cliUpdateRuns.update((prev) => ({
      ...prev,
      [kind]: {
        phase: "failed",
        command: res.command,
        output: res.output,
        installedVersion: res.installedVersion ?? info?.installedVersion ?? null,
        latestVersion: res.latestVersion ?? info?.latestVersion ?? null,
        finishedAt: Date.now(),
      },
    }));
    notifyFn?.(`${info?.name ?? kind} 更新失败，可点击查看日志`, "error");
    return false;
  } catch (e) {
    cliUpdateRuns.update((prev) => ({
      ...prev,
      [kind]: {
        phase: "failed",
        command: info?.command,
        output: String(e),
        installedVersion: info?.installedVersion ?? null,
        latestVersion: info?.latestVersion ?? null,
        finishedAt: Date.now(),
      },
    }));
    notifyFn?.(`${info?.name ?? kind} 更新失败：${String(e)}`, "error");
    return false;
  }
}

export function rememberShownOfferKeys(shownKeys: readonly string[]) {
  const prev = cliUpdateCardMemory();
  const merged = Array.from(new Set([...prev.seen, ...shownKeys])).slice(-64);
  persistCardMemory({ closedAt: Date.now(), seen: merged });
}

export function dismissCliUpdateToast() {
  const sess = cliUpdateToastSession();
  const keys = sess
    ? sess.shownKeys
    : cliUpdatesList()
        .filter((u) => !u.message)
        .map(offerKeyForUpdate);
  rememberShownOfferKeys(keys);
  cliUpdateToastSession.set(null);
}

export function runAllAgentCliUpdates() {
  const runnable = cliRunnableUpdates();
  if (runnable.length === 0) return;
  const shownKeys = cliUpdatesList()
    .filter((u) => !u.message)
    .map(offerKeyForUpdate);
  rememberShownOfferKeys(shownKeys);
  cliUpdateToastSession.set({
    shownKeys,
    targets: runnable.map((u) => ({
      kind: u.kind,
      name: u.name,
      from: u.installedVersion,
      to: u.latestVersion,
    })),
  });
  for (const u of runnable) {
    void runAgentCliUpdate(u.kind);
  }
}

export function retryFailedAgentCliUpdates() {
  const sess = cliUpdateToastSession();
  const runs = cliUpdateRuns();
  const updates = cliUpdatesMap();
  const kinds = sess
    ? sess.targets.map((t) => t.kind).filter((k) => runs[k]?.phase === "failed" && updates[k]?.runnable)
    : Object.keys(runs).filter((k) => runs[k]?.phase === "failed" && updates[k]?.runnable);
  for (const k of kinds) {
    void runAgentCliUpdate(k);
  }
}

export function openCliUpdateFailureDialog(kind: string, name: string) {
  cliFailureDialogTarget.set({ kind, name });
}

export function closeCliUpdateFailureDialog() {
  cliFailureDialogTarget.set(null);
}
