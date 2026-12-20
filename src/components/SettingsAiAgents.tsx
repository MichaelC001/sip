/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (cleanup, Clipboard, computed, openUrl, Picker, signal, Text, View), sipApi, appStore, agentUpdates store, AgentPoolStatus, Icons, SipButton, SipTooltip
 * [OUTPUT]: exports SettingsAiAgents local CLI Agent discovery (23 CLIs), concurrency cap (1..6), live pool status & reset, smart release-feed update check & inline upgrade controls, Picker-First custom executable path overrides, login-command quick copy, and collapsible supported CLI catalog
 * [POS]: Mounted as Section 1 inside SettingsAiPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { cleanup, Clipboard, computed, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  checkAgentCliUpdates,
  cliRunnableUpdates,
  cliUpdateCheckEnabled,
  cliUpdateRuns,
  cliUpdatesChecking,
  cliUpdatesMap,
  localAgentCatalog,
  openCliUpdateFailureDialog,
  runAgentCliUpdate,
  runAllAgentCliUpdates,
  setCliUpdateCheckEnabled,
} from "../store/agentUpdates";
import {
  agentsScanning,
  localAgents,
  notify,
  reloadSettings,
  scanLocalAgents,
  switchChatModel,
  unifiedSettings,
} from "../store/appStore";
import type { AgentPoolStatus } from "../types";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Ico,
  RefreshCw,
  RotateCcw,
  Terminal,
} from "./Icons";
import { AgentModelSelector } from "./AgentModelSelector";
import { BrandIcon, resolveProviderEfforts } from "./BrandIcon";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function SettingsAiAgents() {
  const switchingAgentId = signal<string | null>(null);
  const fetchingAgentKind = signal<string | null>(null);
  const resettingPool = signal(false);
  const resetDone = signal(false);
  const poolStatuses = signal<AgentPoolStatus[]>([]);
  const testingId = signal<string | null>(null);
  const agentResults = signal<Record<string, { ok: boolean; text: string }>>({});
  const copiedKey = signal<string | null>(null);
  const expandedPaths = signal<Record<string, boolean>>({});
  const catalogExpanded = signal(false);

  async function refreshPoolStatus() {
    try {
      const res = await sipApi.getAgentPoolStatus();
      poolStatuses.set(res.pools);
    } catch {
      // Ignore transient status fetch errors
    }
  }
  void refreshPoolStatus();
  const poolPoll = setInterval(() => void refreshPoolStatus(), 2500);
  cleanup(() => clearInterval(poolPoll));

  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const cliConcurrency = computed(() => {
    const raw = sub().cliMaxConcurrency;
    return typeof raw === "number" ? Math.min(6, Math.max(1, Math.round(raw))) : 3;
  });
  const poolTotals = computed(() => {
    let active = 0;
    let queued = 0;
    for (const p of poolStatuses()) {
      active += p.active;
      queued += p.queued;
    }
    return { active, queued };
  });
  const defaultProviderId = computed(
    () => (typeof sub().defaultProvider === "string" && sub().defaultProvider) || "deepseek"
  );

  const detectedIds = computed(() => new Set(localAgents().map((a) => a.id)));
  const uninstalledCatalog = computed(() =>
    localAgentCatalog().filter((item) => !detectedIds().has(item.id))
  );
  const shownCatalog = computed(() => {
    const list = uninstalledCatalog();
    if (catalogExpanded()) return list;
    return localAgents().length === 0 ? list.slice(0, 6) : [];
  });

  function markCopied(key: string, label: string) {
    copiedKey.set(key);
    setTimeout(() => {
      if (copiedKey() === key) copiedKey.set(null);
    }, 2400);
    notify(label);
  }

  async function copyCmd(key: string, cmd: string, msg = "已复制命令") {
    if (!cmd.trim()) return;
    try {
      const res = await Clipboard.write({ text: cmd });
      if (res === "failed") throw new Error("copy failed");
      markCopied(key, msg);
    } catch {
      notify("复制失败", "error");
    }
  }

  async function pickExecutablePath(agentId: string, agentName: string) {
    try {
      const { path } = await sipApi.pickAgentExecutable(`选择 ${agentName} 可执行文件`);
      if (!path) return;
      await saveAgentCliPath(agentId, agentName, path);
    } catch (e) {
      notify(`选择可执行文件失败：${String(e)}`, "error");
    }
  }

  async function saveAgentCliPath(agentId: string, agentName: string, cliPath: string) {
    const u = unifiedSettings();
    if (!u) return;
    const prevProvs = ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
    const prevOne = prevProvs[agentId] ?? {};
    const nextOne = { ...prevOne, id: agentId, protocol: "cli", cliPath: cliPath.trim() };
    try {
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          providers: { ...prevProvs, [agentId]: nextOne },
        },
      });
      unifiedSettings.set(saved);
      notify(cliPath.trim() ? `已指定 ${agentName} 路径，正在重新检测…` : `已恢复 ${agentName} 自动探测`);
      await scanLocalAgents(true);
    } catch (e) {
      notify(`保存路径失败：${String(e)}`, "error");
    }
  }

  async function setCliConcurrency(n: number) {
    const u = unifiedSettings();
    if (!u) return;
    try {
      const saved = await sipApi.saveSettings({
        subcast: { ...u.subcast, cliMaxConcurrency: n },
      });
      unifiedSettings.set(saved);
      void refreshPoolStatus();
      notify(`本机 Agent 并发上限已设为 ${n} 路`);
    } catch (e) {
      notify(`设置失败：${String(e)}`, "error");
    }
  }

  async function handleResetPool() {
    if (resettingPool()) return;
    resettingPool.set(true);
    try {
      const res = await sipApi.resetAgentPool();
      poolStatuses.set(res.pools);
      resetDone.set(true);
      setTimeout(() => resetDone.set(false), 2400);
      notify("已重置本机 AI 连接并释放所有并发锁");
    } catch (e) {
      notify(`重置失败：${String(e)}`, "error");
    } finally {
      resettingPool.set(false);
    }
  }

  async function pullAgentModels(kind: string, name: string) {
    if (fetchingAgentKind()) return;
    fetchingAgentKind.set(kind);
    try {
      const res = await sipApi.fetchAgentModels(kind);
      await reloadSettings();
      notify(`已拉取 ${name} ${res.savedIds.length} 个可用模型档位`);
    } catch (e) {
      notify(`拉取 ${name} 模型失败：${String(e)}`, "error");
    } finally {
      fetchingAgentKind.set(null);
    }
  }

  function effortsForAgent(agId: string): string[] {
    return resolveProviderEfforts(sub(), unifiedSettings()?.providers, agId);
  }

  async function selectAgentDefaultModel(agId: string, agName: string, modelId: string) {
    const u = unifiedSettings();
    if (!u) return;
    const prevProvs = ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
    const prevOne = prevProvs[agId] ?? {};
    const nextModel = modelId.trim();
    const nextEfforts = resolveProviderEfforts(sub(), u.providers, agId, nextModel);
    const prevEffort = typeof prevOne.effort === "string" ? prevOne.effort : "";
    const nextEffort = prevEffort && nextEfforts.includes(prevEffort) ? prevEffort : "";
    try {
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          providers: {
            ...prevProvs,
            [agId]: { ...prevOne, id: agId, protocol: "cli", model: nextModel, effort: nextEffort },
          },
        },
      });
      unifiedSettings.set(saved);
      notify(nextModel ? `已设 ${agName} 默认模型：${nextModel}` : `已恢复 ${agName} 自带默认模型`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function selectAgentDefaultEffort(agId: string, agName: string, effort: string) {
    const u = unifiedSettings();
    if (!u) return;
    const prevProvs = ((u.subcast.providers as Record<string, Record<string, unknown>>) ?? {});
    const prevOne = prevProvs[agId] ?? {};
    const nextEffort = effort.trim();
    try {
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          providers: { ...prevProvs, [agId]: { ...prevOne, id: agId, protocol: "cli", effort: nextEffort } },
        },
      });
      unifiedSettings.set(saved);
      notify(nextEffort ? `已设 ${agName} 推理档：${nextEffort}` : `已恢复 ${agName} 默认推理档`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function setAgentDefault(agId: string, agName: string) {
    const u = unifiedSettings();
    if (!u || switchingAgentId()) return;
    switchingAgentId.set(agId);
    try {
      const saved = await sipApi.saveSettings({
        subcast: {
          ...u.subcast,
          defaultProvider: agId,
          chatProvider: agId,
          chatModel: "",
        },
      });
      unifiedSettings.set(saved);
      await switchChatModel(agId, "");
      notify(`已将默认 AI 切换为本地 Agent：${agName}`);
    } catch (e) {
      notify(`切换失败：${String(e)}`, "error");
    } finally {
      switchingAgentId.set(null);
    }
  }

  async function testAgent(providerId: string) {
    if (testingId()) return;
    testingId.set(providerId);
    agentResults.update((prev) => {
      const next = { ...prev };
      delete next[providerId];
      return next;
    });
    try {
      const res = await sipApi.testLlm(providerId);
      const outcome = {
        ok: res.ok,
        text: `${res.ok ? "连接成功" : "需检查"} · ${res.model} (${res.ms} ms)${res.reply ? ` — ${res.reply}` : ""}`,
      };
      agentResults.update((prev) => ({ ...prev, [providerId]: outcome }));
      notify(res.ok ? `测试连通成功（${res.ms} ms）` : outcome.text, res.ok ? "info" : "error");
    } catch (e) {
      const outcome = { ok: false, text: `连接失败：${String(e)}` };
      agentResults.update((prev) => ({ ...prev, [providerId]: outcome }));
      notify(outcome.text, "error");
    } finally {
      testingId.set(null);
    }
  }

  return (
    <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
      {/* Header Toolbar */}
      <View class="flex-row flex-wrap items-center justify-between gap-2.5">
        <View class="gap-0.5 flex-1 min-w-[200px]">
          <View class="flex-row items-center gap-2">
            <Ico icon={Terminal} size={14} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">
              本机 AI Agent
            </Text>
            <Text class="text-[12px] text-muted-foreground">
              · 使用已登录的账号（支持 {localAgentCatalog().length || 23} 款 CLI）
            </Text>
          </View>
        </View>
        <View class="flex-row flex-wrap items-center gap-1.5" style={{ flexShrink: 0 }}>
          <View
            role="button"
            onPress={() => void setCliUpdateCheckEnabled(!cliUpdateCheckEnabled())}
            tooltip={
              <SipTooltip
                label={cliUpdateCheckEnabled() ? "启动后静默检查本机 CLI 更新" : "已关闭启动自动检查更新"}
                placement="top"
              />
            }
            style={{ cursor: "pointer" }}
            class={
              cliUpdateCheckEnabled()
                ? "rounded-lg border border-border bg-sidebar hover:bg-accent px-2.5 py-1 flex-row items-center gap-1.5 active:opacity-75"
                : "rounded-lg border border-dashed border-border bg-transparent hover:bg-accent px-2.5 py-1 flex-row items-center gap-1.5 active:opacity-75"
            }
          >
            <View
              class={
                cliUpdateCheckEnabled()
                  ? "w-1.5 h-1.5 rounded-full bg-emerald-500"
                  : "w-1.5 h-1.5 rounded-full bg-slate-400"
              }
            />
            <Text class="text-[11px] font-medium text-muted-foreground">
              自动检查更新
            </Text>
          </View>
          <If when={cliRunnableUpdates().length > 0}>
            <SipButton
              label={() => `一键更新 ${cliRunnableUpdates().length} 个`}
              icon={Download}
              size="xs"
              variant="primary"
              onPress={() => runAllAgentCliUpdates()}
            />
          </If>
          <SipButton
            label="检查更新"
            loadingLabel="检查中…"
            icon={Download}
            size="xs"
            variant="secondary"
            loading={cliUpdatesChecking}
            onPress={() => void checkAgentCliUpdates(false, true)}
          />
          <SipButton
            label="重新扫描"
            loadingLabel="扫描中…"
            icon={RefreshCw}
            size="xs"
            variant="secondary"
            loading={agentsScanning}
            onPress={() => scanLocalAgents(false)}
          />
        </View>
      </View>

      {/* Pool Status Bar */}
      <View class="flex-row flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-sidebar px-3.5 py-2">
        <View class="flex-row items-center gap-2 flex-wrap">
          <Text class="text-[11.5px] font-medium text-muted-foreground">并发上限</Text>
          <View class="flex-row items-center gap-1">
            {[1, 2, 3, 4, 5, 6].map((n) => {
              const active = () => cliConcurrency() === n;
              return (
                <View
                  onPress={() => void setCliConcurrency(n)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "rounded-md bg-primary px-2 py-0.5 active:opacity-75"
                      : "rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
                  }
                >
                  <Text class={active() ? "text-[11px] font-mono font-medium text-primary-foreground" : "text-[11px] font-mono text-muted-foreground"}>
                    {`${n}`}
                  </Text>
                </View>
              );
            })}
          </View>
          <Text class="text-[11px] text-muted-foreground">
            {poolTotals().active > 0 || poolTotals().queued > 0
              ? `运行中 ${poolTotals().active} · 排队 ${poolTotals().queued}`
              : "连接正常 · 超限自动排队"}
          </Text>
        </View>
        <SipButton
          label="重置 AI 连接"
          loadingLabel="重置中…"
          doneLabel="已重置"
          icon={RotateCcw}
          size="xs"
          variant="secondary"
          loading={resettingPool}
          done={resetDone}
          onPress={() => void handleResetPool()}
        />
      </View>

      {/* Detected Agents List */}
      <If
        when={localAgents().length > 0}
        else={
          <View class="rounded-xl bg-sidebar border border-dashed border-border px-4 py-4">
            <Text class="text-[12px] text-muted-foreground">
              {agentsScanning()
                ? "正在查找本机工具…"
                : "未自动检测到本机 CLI，可在下方安装或通过「指定路径…」手动绑定。"}
            </Text>
          </View>
        }
      >
        <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
          <Each of={localAgents()}>
            {(ag, idx) => {
              const isDef = () => defaultProviderId() === ag().id;
              const rowResult = () => agentResults()[ag().id];
              const upd = () => cliUpdatesMap()[ag().kind];
              const run = () => cliUpdateRuns()[ag().kind];
              const isUpdating = () => run()?.phase === "running" || run()?.phase === "queued";
              const isFailed = () => run()?.phase === "failed";
              const pathOpen = () => Boolean(expandedPaths()[ag().id]);
              const cleanVer = () =>
                (ag().version || "")
                  .replace(/\([^)]*\)/g, "")
                  .replace(/^[a-zA-Z0-9_-]+\s+/, "")
                  .trim();
              const copyUpdKey = () => `upd:${ag().kind}`;
              const copyLoginKey = () => `login:${ag().kind}`;

              return (
                <View
                  class={
                    idx() > 0
                      ? "border-t border-border px-3.5 py-2.5 gap-2"
                      : "px-3.5 py-2.5 gap-2"
                  }
                >
                  <View class="flex-row flex-wrap items-center justify-between gap-2.5">
                    <View class="flex-row items-center gap-2 flex-1 min-w-[180px]">
                      <BrandIcon providerId={ag().id} preferProvider size={17} />
                      <View
                        class={
                          rowResult()?.ok === false || ag().login === "needsLogin"
                            ? "w-2 h-2 rounded-full bg-amber-500"
                            : rowResult()?.ok === true || ag().login === "ready"
                              ? "w-2 h-2 rounded-full bg-emerald-500"
                              : "w-2 h-2 rounded-full bg-slate-400 dark:bg-slate-500"
                        }
                        style={{ flexShrink: 0 }}
                      />
                      <Text class="text-[13px] font-medium text-foreground">
                        {ag().name}
                      </Text>
                      <If when={cleanVer().length > 0}>
                        <Text class="text-[11px] font-mono text-muted-foreground">
                          {cleanVer()}
                        </Text>
                      </If>
                      <If when={ag().login === "needsLogin"}>
                        <View
                          role="button"
                          onPress={() =>
                            ag().loginCommand &&
                            void copyCmd(copyLoginKey(), ag().loginCommand!, "已复制登录命令")
                          }
                          tooltip={
                            <SipTooltip
                              label={
                                ag().loginCommand
                                  ? `点击复制登录命令：${ag().loginCommand}`
                                  : "请先在终端完成登录"
                              }
                              placement="top"
                            />
                          }
                          style={{ cursor: ag().loginCommand ? "pointer" : "default" }}
                          class="rounded-full bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200/80 dark:hover:bg-amber-900/60 px-2 py-0.5 flex-row items-center gap-1 active:opacity-75"
                        >
                          <Text class="text-[10px] font-medium text-amber-800 dark:text-amber-300">
                            {copiedKey() === copyLoginKey() ? "已复制登录命令" : "需先登录"}
                          </Text>
                        </View>
                      </If>
                      <If when={ag().customPath}>
                        <View class="rounded bg-card border border-border px-1.5 py-0.5">
                          <Text class="text-[9.5px] text-muted-foreground">自定义路径</Text>
                        </View>
                      </If>
                    </View>

                    <View class="flex-row flex-wrap items-center gap-1.5" style={{ flexShrink: 0 }}>
                      {/* Inline Orca-Style Update Control */}
                      <If when={Boolean(upd())}>
                        <If
                          when={isFailed()}
                          else={
                            <If
                              when={upd()!.runnable}
                              else={
                                <If
                                  when={Boolean(upd()!.url)}
                                  else={
                                    <If
                                      when={Boolean(upd()!.message)}
                                      else={
                                        <View
                                          tooltip={
                                            <SipTooltip
                                              label={`${upd()!.installedVersion} → ${upd()!.latestVersion} · ${upd()!.command}`}
                                              placement="top"
                                            />
                                          }
                                        >
                                          <SipButton
                                            label={copiedKey() === copyUpdKey() ? "已复制" : "复制升级命令"}
                                            icon={copiedKey() === copyUpdKey() ? Check : Copy}
                                            size="xs"
                                            variant="secondary"
                                            onPress={() =>
                                              void copyCmd(copyUpdKey(), upd()!.command, "已复制升级命令")
                                            }
                                          />
                                        </View>
                                      }
                                    >
                                      <View
                                        tooltip={<SipTooltip label={upd()!.message!} placement="top" />}
                                        class="rounded-md bg-card border border-border px-2 py-1"
                                      >
                                        <Text class="text-[10.5px] text-muted-foreground">需手动更新</Text>
                                      </View>
                                    </If>
                                  }
                                >
                                  <SipButton
                                    label="打开更新页"
                                    icon={ExternalLink}
                                    size="xs"
                                    variant="secondary"
                                    onPress={() => upd()!.url && void openUrl(upd()!.url!)}
                                  />
                                </If>
                              }
                            >
                              <View
                                tooltip={
                                  <SipTooltip
                                    label={`${upd()!.installedVersion} → ${upd()!.latestVersion} · ${upd()!.command}`}
                                    placement="top"
                                  />
                                }
                              >
                                <SipButton
                                  label={`更新 → v${upd()!.latestVersion}`}
                                  loadingLabel="更新中…"
                                  icon={Download}
                                  size="xs"
                                  variant="secondary"
                                  loading={isUpdating}
                                  onPress={() => void runAgentCliUpdate(ag().kind)}
                                />
                              </View>
                            </If>
                          }
                        >
                          <View class="flex-row items-center gap-1">
                            <View
                              role="button"
                              onPress={() => openCliUpdateFailureDialog(ag().kind, ag().name)}
                              style={{ cursor: "pointer" }}
                              class="rounded-md bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 px-2 py-1 flex-row items-center gap-1 active:opacity-75"
                            >
                              <Ico icon={AlertCircle} size={11} class="text-red-600 dark:text-red-400" />
                              <Text class="text-[10.5px] font-medium text-red-700 dark:text-red-300">
                                更新失败 · 查看
                              </Text>
                            </View>
                            <If when={upd()!.runnable}>
                              <SipButton
                                label="重试"
                                size="xs"
                                variant="secondary"
                                onPress={() => void runAgentCliUpdate(ag().kind)}
                              />
                            </If>
                          </View>
                        </If>
                      </If>

                      <SipButton
                        label="拉取模型"
                        loadingLabel="拉取中…"
                        size="xs"
                        variant="secondary"
                        loading={() => fetchingAgentKind() === ag().kind}
                        disabled={() => Boolean(fetchingAgentKind()) && fetchingAgentKind() !== ag().kind}
                        onPress={() => void pullAgentModels(ag().kind, ag().name)}
                      />
                      <SipButton
                        label="测试"
                        loadingLabel="测试中…"
                        size="xs"
                        variant="secondary"
                        loading={() => testingId() === ag().id}
                        disabled={() => Boolean(testingId()) && testingId() !== ag().id}
                        onPress={() => void testAgent(ag().id)}
                      />
                      <SipButton
                        label={() => (isDef() ? "当前默认" : "设为默认")}
                        loadingLabel="切换中…"
                        icon={isDef() ? Check : undefined}
                        size="xs"
                        variant={() => (isDef() ? "accent" : "primary")}
                        loading={() => switchingAgentId() === ag().id}
                        disabled={() => isDef()}
                        onPress={() => void setAgentDefault(ag().id, ag().name)}
                      />
                    </View>
                  </View>

                  <View class="flex-row flex-wrap items-center justify-between gap-2">
                    <AgentModelSelector
                      agentId={() => ag().id}
                      agentName={() => ag().name}
                      models={() => {
                        const provs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
                        const raw = provs[ag().id]?.models;
                        return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
                      }}
                      selectedModel={() => {
                        const provs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
                        const val = provs[ag().id]?.model;
                        return typeof val === "string" ? val : "";
                      }}
                      onSelectModel={(mdl) => selectAgentDefaultModel(ag().id, ag().name, mdl)}
                      efforts={() => effortsForAgent(ag().id)}
                      selectedEffort={() => {
                        const provs = (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {};
                        const val = provs[ag().id]?.effort;
                        return typeof val === "string" ? val : "";
                      }}
                      onSelectEffort={(lvl) => selectAgentDefaultEffort(ag().id, ag().name, lvl)}
                    />
                    <View
                      role="button"
                      onPress={() =>
                        expandedPaths.update((prev) => ({ ...prev, [ag().id]: !prev[ag().id] }))
                      }
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                    >
                      <Text class="text-[10.5px] text-muted-foreground">
                        {pathOpen() ? "收起路径" : "可执行路径"}
                      </Text>
                      <Ico icon={pathOpen() ? ChevronUp : ChevronDown} size={10} class="text-muted-foreground" />
                    </View>
                  </View>

                  <If when={pathOpen()}>
                    <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-lg bg-card border border-border px-2.5 py-1.5">
                      <Text class="text-[11px] font-mono text-muted-foreground flex-1 min-w-[160px] line-clamp-1">
                        {ag().path}
                      </Text>
                      <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                        <SipButton
                          label="浏览替换…"
                          icon={FolderOpen}
                          size="xs"
                          variant="secondary"
                          onPress={() => void pickExecutablePath(ag().id, ag().name)}
                        />
                        <If when={ag().customPath}>
                          <SipButton
                            label="恢复自动"
                            size="xs"
                            variant="ghost"
                            onPress={() => void saveAgentCliPath(ag().id, ag().name, "")}
                          />
                        </If>
                        <If when={Boolean(ag().docsUrl)}>
                          <SipButton
                            label="文档"
                            icon={ExternalLink}
                            size="xs"
                            variant="ghost"
                            onPress={() => ag().docsUrl && void openUrl(ag().docsUrl!)}
                          />
                        </If>
                      </View>
                    </View>
                  </If>

                  <If when={Boolean(rowResult())}>
                    <View
                      class={
                        rowResult()!.ok
                          ? "rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 px-3 py-1.5"
                          : "rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3 py-1.5"
                      }
                    >
                      <Text
                        class={
                          rowResult()!.ok
                            ? "text-[11.5px] text-emerald-800 dark:text-emerald-300"
                            : "text-[11.5px] text-red-700 dark:text-red-300"
                        }
                      >
                        {rowResult()!.text}
                      </Text>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Collapsible Third-Party Supported CLI Catalog */}
      <If when={uninstalledCatalog().length > 0}>
        <View class="gap-2 pt-0.5">
          <View
            role="button"
            onPress={() => catalogExpanded.update((v) => !v)}
            style={{ cursor: "pointer" }}
            class="flex-row items-center justify-between rounded-xl border border-border bg-sidebar hover:bg-accent px-3.5 py-2 active:opacity-75"
          >
            <Text class="text-[12px] font-medium text-foreground">
              {`更多支持的第三方 CLI（共 ${localAgentCatalog().length} 款，未安装 ${uninstalledCatalog().length} 款）`}
            </Text>
            <Ico
              icon={catalogExpanded() ? ChevronUp : ChevronDown}
              size={13}
              class="text-muted-foreground"
            />
          </View>

          <If when={shownCatalog().length > 0}>
            <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
              <Each of={shownCatalog()}>
                {(item, idx) => {
                  const copyKey = () => `inst:${item().kind}`;
                  return (
                    <View
                      class={
                        idx() > 0
                          ? "border-t border-border px-3.5 py-2 flex-row flex-wrap items-center justify-between gap-2.5"
                          : "px-3.5 py-2 flex-row flex-wrap items-center justify-between gap-2.5"
                      }
                    >
                      <View class="flex-row items-center gap-2.5 flex-1 min-w-[200px]">
                        <BrandIcon providerId={item().id} preferProvider size={16} />
                        <View class="flex-1 min-w-0">
                          <Text class="text-[12.5px] font-medium text-foreground line-clamp-1">
                            {item().name}
                          </Text>
                          <Text class="text-[11px] text-muted-foreground line-clamp-1">
                            {item().summary}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                        <View
                          tooltip={
                            <SipTooltip label={item().installCommand} placement="top" />
                          }
                        >
                          <SipButton
                            label={copiedKey() === copyKey() ? "已复制" : "复制安装命令"}
                            icon={copiedKey() === copyKey() ? Check : Copy}
                            size="xs"
                            variant="secondary"
                            onPress={() =>
                              void copyCmd(copyKey(), item().installCommand, `已复制 ${item().name} 安装命令`)
                            }
                          />
                        </View>
                        <SipButton
                          label="指定路径…"
                          icon={FolderOpen}
                          size="xs"
                          variant="ghost"
                          onPress={() => void pickExecutablePath(item().id, item().name)}
                        />
                        <SipButton
                          label="官网"
                          icon={ExternalLink}
                          size="xs"
                          variant="ghost"
                          onPress={() => void openUrl(item().docsUrl)}
                        />
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
