/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (computed, Scroll, signal, Text, View), Input from "nsh/base", sipApi.fetchProviderModels, RemoteModelInfo, Icons, SipButton
 * [OUTPUT]: exports ProviderModelCatalog inline saved-model manager + remote catalog fetcher with live search and quick-add
 * [POS]: Embedded inside SettingsAiPanel's active provider card so OpenRouter and OpenAI-compatible gateways support remote model discovery, filtering, pinning, and removal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import type { RemoteModelInfo } from "../types";
import { Check, ChevronDown, Plus, RefreshCw, Search, X, Ico } from "./Icons";
import { splitModelId } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";

const MAX_VISIBLE_RESULTS = 80;

export function normalizeModelId(providerId: string, model: string): string {
  const trimmed = model.trim();
  if (providerId === "google-gemini") {
    return trimmed.replace(/^models\//, "");
  }
  return trimmed;
}

const QUICK_FILTERS = [
  { id: "all", label: "全部" },
  { id: "free", label: "免费" },
  { id: "claude", label: "Claude" },
  { id: "gpt", label: "GPT" },
  { id: "gemini", label: "Gemini" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "qwen", label: "Qwen" },
] as const;

function formatContext(len?: number): string {
  if (!len || len <= 0) return "";
  if (len >= 1_000_000) {
    const m = len / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (len >= 1_000) {
    return `${Math.round(len / 1_000)}K`;
  }
  return `${len}`;
}

export interface ProviderModelCatalogProps {
  providerId: () => string;
  providerName: () => string;
  baseUrl: () => string;
  apiKeyDraft: () => string;
  selectedModel: () => string;
  savedModels: () => string[];
  onSelectModel: (modelId: string) => void;
  onUpdateSavedModels: (nextModels: string[], setAsCurrentModel?: string) => Promise<void>;
}

export function ProviderModelCatalog(props: ProviderModelCatalogProps) {
  const catalogByProvider = signal<Record<string, RemoteModelInfo[]>>({});
  const fetchingProvider = signal<string | null>(null);
  const fetchErrorByProvider = signal<Record<string, string>>({});
  const drawerOpenByProvider = signal<Record<string, boolean>>({});
  const searchQuery = signal("");
  const savedExpanded = signal(false);
  const savedFilter = signal("");
  const activeFilter = signal<(typeof QUICK_FILTERS)[number]["id"]>("all");
  const mutatingModelId = signal<string | null>(null);

  const currentCatalog = computed(() => catalogByProvider()[props.providerId()] ?? []);
  const isFetching = computed(() => fetchingProvider() === props.providerId());
  const currentError = computed(() => fetchErrorByProvider()[props.providerId()] ?? "");
  const isDrawerOpen = computed(() => Boolean(drawerOpenByProvider()[props.providerId()]));

  const normalizedSavedModels = computed(() => {
    const pid = props.providerId();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of props.savedModels()) {
      const id = normalizeModelId(pid, raw);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  });

  const savedSet = computed(() => new Set(normalizedSavedModels()));
  const visibleSavedModels = computed(() => {
    const all = normalizedSavedModels();
    const q = savedFilter().trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const base = tokens.length > 0 ? all.filter((m) => tokens.every((t) => m.toLowerCase().includes(t))) : all;
    if (savedExpanded() || tokens.length > 0 || base.length <= 8) {
      return base;
    }
    const active = normalizeModelId(props.providerId(), props.selectedModel());
    const head = base.slice(0, 8);
    if (active && base.includes(active) && !head.includes(active)) {
      return [active, ...base.slice(0, 7)];
    }
    return head;
  });
  const hiddenSavedCount = computed(() => Math.max(0, normalizedSavedModels().length - visibleSavedModels().length));

  const hasMultiVendorCatalog = computed(() => {
    const list = currentCatalog();
    if (list.length <= 16) return false;
    const vendors = ["claude", "gpt", "gemini", "deepseek", "qwen"];
    let matched = 0;
    for (const v of vendors) {
      if (list.some((m) => `${m.id} ${m.name}`.toLowerCase().includes(v))) {
        matched++;
        if (matched >= 2) return true;
      }
    }
    return false;
  });

  const canQuickAddDraft = computed(() => {
    const typed = normalizeModelId(props.providerId(), props.selectedModel());
    return typed.length > 0 && !savedSet().has(typed);
  });

  const filteredAll = computed(() => {
    const list = currentCatalog();
    const q = searchQuery().trim().toLowerCase();
    const f = activeFilter();
    return list.filter((m) => {
      if (f === "free" && !m.isFree) return false;
      if (f !== "all" && f !== "free") {
        const hay = `${m.id} ${m.name}`.toLowerCase();
        if (!hay.includes(f)) return false;
      }
      if (!q) return true;
      const tokens = q.split(/\s+/).filter(Boolean);
      const hay = `${m.id} ${m.name}${m.isFree ? " free 免费" : ""}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  });

  const visibleResults = computed(() => filteredAll().slice(0, MAX_VISIBLE_RESULTS));
  const hiddenCount = computed(() => Math.max(0, filteredAll().length - MAX_VISIBLE_RESULTS));

  async function pullModels() {
    const pid = props.providerId();
    if (fetchingProvider()) return;
    fetchingProvider.set(pid);
    fetchErrorByProvider.update((prev) => ({ ...prev, [pid]: "" }));
    try {
      const res = await sipApi.fetchProviderModels(
        pid,
        props.baseUrl().trim() || undefined,
        props.apiKeyDraft().trim() || undefined
      );
      catalogByProvider.update((prev) => ({ ...prev, [pid]: res.models }));
      drawerOpenByProvider.update((prev) => ({ ...prev, [pid]: true }));
      searchQuery.set("");
      activeFilter.set("all");
      if (res.models.length === 0) {
        fetchErrorByProvider.update((prev) => ({
          ...prev,
          [pid]: "接口已连通，但未返回可用模型列表，可直接在上方手动填写模型名。",
        }));
      } else {
        notify(`已拉取 ${props.providerName()} ${res.models.length} 个模型`);
      }
    } catch (e) {
      const msg = String(e);
      fetchErrorByProvider.update((prev) => ({ ...prev, [pid]: msg }));
      notify(`拉取模型列表失败：${msg}`, "error");
    } finally {
      fetchingProvider.set(null);
    }
  }

  function toggleDrawer() {
    const pid = props.providerId();
    drawerOpenByProvider.update((prev) => ({ ...prev, [pid]: !prev[pid] }));
  }

  async function toggleSavedModel(modelId: string) {
    const pid = props.providerId();
    const id = normalizeModelId(pid, modelId);
    if (!id || mutatingModelId()) return;
    mutatingModelId.set(id);
    try {
      const current = normalizedSavedModels();
      if (current.includes(id)) {
        const next = current.filter((m) => m !== id);
        await props.onUpdateSavedModels(next);
      } else {
        const next = [...current, id];
        await props.onUpdateSavedModels(next);
      }
    } finally {
      mutatingModelId.set(null);
    }
  }

  async function pickAndAddModel(modelId: string) {
    const pid = props.providerId();
    const id = normalizeModelId(pid, modelId);
    if (!id || mutatingModelId()) return;
    mutatingModelId.set(id);
    try {
      const current = normalizedSavedModels();
      const next = current.includes(id) ? current : [...current, id];
      props.onSelectModel(id);
      await props.onUpdateSavedModels(next, id);
    } finally {
      mutatingModelId.set(null);
    }
  }

  return (
    <View class="gap-2.5">
      {/* Header: Saved Models + Pull Remote Catalog Action */}
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-[11px] font-medium text-muted-foreground">
          常用模型（点击选用，自动同步至问答切换器）
        </Text>
        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
          <If when={currentCatalog().length > 0}>
            <View
              onPress={toggleDrawer}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-md border border-border bg-card hover:bg-accent px-2 py-1 active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">
                {isDrawerOpen() ? "收起搜索" : `搜索模型 (${currentCatalog().length})`}
              </Text>
              <Ico icon={ChevronDown} size={11} class="text-muted-foreground" />
            </View>
          </If>
          <SipButton
            label={() =>
              currentCatalog().length > 0 ? "刷新模型" : "拉取模型列表"
            }
            loadingLabel="拉取中…"
            icon={RefreshCw}
            size="xs"
            variant="secondary"
            loading={isFetching}
            onPress={() => void pullModels()}
          />
        </View>
      </View>

      {/* Saved Model Chips (with overflow collapse, inline filter, remove, and quick-add) */}
      <If when={savedExpanded() && normalizedSavedModels().length > 12}>
        <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1">
          <Ico icon={Search} size={12} class="text-muted-foreground" />
          <View class="flex-1 min-w-0">
            <Input
              value={savedFilter()}
              placeholder={`筛选已添加的 ${normalizedSavedModels().length} 个常用模型…`}
              onChange={(e) => savedFilter.set(e.value)}
              class="text-[11.5px] text-foreground"
            />
          </View>
          <If when={savedFilter().length > 0}>
            <View
              onPress={() => savedFilter.set("")}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded p-0.5 hover:bg-accent active:opacity-75"
            >
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </If>
        </View>
      </If>

      <View class="flex-row flex-wrap items-center gap-1.5">
        <Each of={visibleSavedModels()}>
          {(m) => {
            const active = () =>
              normalizeModelId(props.providerId(), props.selectedModel()) === m();
            const shortM = () => splitModelId(m()).shortName;
            return (
              <View
                class={
                  active()
                    ? "flex-row items-center gap-1 rounded-md bg-[#E96F1A]/10 border border-sip-dot/25 pl-2 pr-1 py-0.5"
                    : "flex-row items-center gap-1 rounded-md border border-border bg-card hover:bg-accent pl-2 pr-1 py-0.5"
                }
              >
                <View
                  onPress={() => props.onSelectModel(m())}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="active:opacity-75"
                >
                  <Text
                    class={
                      active()
                        ? "text-[11px] font-mono font-medium text-sip-accent"
                        : "text-[11px] font-mono text-muted-foreground"
                    }
                  >
                    {shortM()}
                  </Text>
                </View>
                <View
                  onPress={() => void toggleSavedModel(m())}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded p-0.5 hover:bg-[#E7E5DF] dark:hover:bg-[#322F2A] active:opacity-75"
                >
                  <Ico icon={X} size={10} class="text-muted-foreground" />
                </View>
              </View>
            );
          }}
        </Each>
        <If when={normalizedSavedModels().length > 8}>
          <View
            onPress={() => {
              savedExpanded.update((v) => !v);
              if (savedExpanded()) savedFilter.set("");
            }}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
          >
            <Text class="text-[11px] text-muted-foreground">
              {savedExpanded() ? "收起" : `展开全部 (${normalizedSavedModels().length}${hiddenSavedCount() > 0 ? "" : ""})`}
            </Text>
          </View>
        </If>
        <If when={canQuickAddDraft()}>
          <View
            onPress={() => void toggleSavedModel(props.selectedModel())}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md border border-dashed border-[#E96F1A]/45 bg-[#E96F1A]/5 hover:bg-[#E96F1A]/10 px-2 py-0.5 active:opacity-75"
          >
            <Ico icon={Plus} size={10} class={SIP_ACCENT.icon} />
            <Text class="text-[11px] text-sip-accent">
              添加到常用
            </Text>
          </View>
        </If>
        <If when={normalizedSavedModels().length === 0 && !canQuickAddDraft()}>
          <Text class="text-[11px] text-[#9A958C]">
            暂无常用模型，点击右侧「拉取模型列表」搜索添加，或在上方直接输入模型 ID。
          </Text>
        </If>
      </View>

      {/* Inline Error Banner (Proximity Feedback) */}
      <If when={currentError().length > 0}>
        <View class="rounded-lg bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900 px-3 py-2">
          <Text class="text-[11.5px] text-red-700 dark:text-red-300">{currentError()}</Text>
        </View>
      </If>

      {/* Remote Catalog Search & Quick-Add Box */}
      <If when={isDrawerOpen() && currentCatalog().length > 0}>
        <View class="rounded-xl border border-border bg-card p-3 gap-2.5">
          {/* Search Input Row */}
          <View class="flex-row items-center gap-2 rounded-lg border border-border bg-sidebar px-2.5 py-1.5">
            <Ico icon={Search} size={13} class="text-muted-foreground" />
            <View class="flex-1 min-w-0">
              <Input
                value={searchQuery()}
                placeholder={`在 ${currentCatalog().length} 个模型中搜索，如 claude / gemini / gpt / deepseek / free…`}
                onChange={(e) => searchQuery.set(e.value)}
                class="text-[12px] text-foreground"
              />
            </View>
            <If when={searchQuery().length > 0}>
              <View
                onPress={() => searchQuery.set("")}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded p-0.5 hover:bg-[#E7E5DF] dark:hover:bg-[#2C2A26] active:opacity-75"
              >
                <Ico icon={X} size={12} class="text-muted-foreground" />
              </View>
            </If>
            <Text class="text-[10.5px] text-muted-foreground" style={{ flexShrink: 0 }}>
              {filteredAll().length} / {currentCatalog().length}
            </Text>
          </View>

          {/* Quick Vendor / Free Filters for Multi-Vendor Catalogs (e.g. OpenRouter) */}
          <If when={hasMultiVendorCatalog()}>
            <View class="flex-row flex-wrap items-center gap-1">
              <Each of={QUICK_FILTERS as unknown as { id: (typeof QUICK_FILTERS)[number]["id"]; label: string }[]}>
                {(flt) => {
                  const selected = () => activeFilter() === flt().id;
                  return (
                    <View
                      onPress={() => activeFilter.set(flt().id)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        selected()
                          ? "rounded-full bg-primary px-2.5 py-0.5 active:opacity-75"
                          : "rounded-full bg-[#F5F3EE] dark:bg-[#242320] hover:bg-[#EAE7E0] dark:hover:bg-[#2D2B27] px-2.5 py-0.5 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          selected()
                            ? "text-[10.5px] font-medium text-primary-foreground"
                            : "text-[10.5px] text-muted-foreground"
                        }
                      >
                        {flt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Scrollable Model Results */}
          <If
            when={visibleResults().length > 0}
            else={
              <View class="py-5 items-center">
                <Text class="text-[12px] text-muted-foreground">
                  没有匹配「{searchQuery() || activeFilter()}」的模型，换个关键词试试
                </Text>
              </View>
            }
          >
            <Scroll style={{ maxHeight: 270 }} contentClass="gap-1">
              <Each of={visibleResults()}>
                {(item) => {
                  const itemId = () => normalizeModelId(props.providerId(), item().id);
                  const added = () => savedSet().has(itemId());
                  const isCurrent = () =>
                    normalizeModelId(props.providerId(), props.selectedModel()) === itemId();
                  const ctxText = () => formatContext(item().contextLength);
                  const showTitle = () =>
                    item().name && item().name.toLowerCase() !== itemId().toLowerCase();
                  return (
                    <View
                      class={
                        isCurrent()
                          ? "flex-row items-center justify-between gap-2.5 rounded-lg bg-sip-dot/10 border border-sip-dot/35 px-2.5 py-2"
                          : "flex-row items-center justify-between gap-2.5 rounded-lg border border-transparent hover:bg-accent px-2.5 py-2"
                      }
                    >
                      <View class="flex-1 min-w-0 gap-0.5">
                        <View class="flex-row items-center gap-1.5 flex-wrap">
                          <Text class="line-clamp-1 text-[12px] font-mono font-medium text-foreground">
                            {item().id}
                          </Text>
                          <If when={ctxText().length > 0}>
                            <View class="rounded bg-muted px-1.5 py-0.5">
                              <Text class="text-[9.5px] font-mono text-muted-foreground">
                                {ctxText()}
                              </Text>
                            </View>
                          </If>
                          <If when={item().isFree}>
                            <View class="rounded bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5">
                              <Text class="text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300">
                                免费
                              </Text>
                            </View>
                          </If>
                        </View>
                        <If when={showTitle()}>
                          <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                            {item().name}
                          </Text>
                        </If>
                      </View>

                      <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                        <View
                          onPress={() => void pickAndAddModel(item().id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            isCurrent()
                              ? "rounded-md bg-sip-dot/12 border border-sip-dot/35 px-2 py-1"
                              : "rounded-md border border-border bg-card hover:bg-accent px-2 py-1 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              isCurrent()
                                ? "text-[11px] font-medium text-sip-accent"
                                : "text-[11px] text-muted-foreground"
                            }
                          >
                            {isCurrent() ? "当前模型" : "选用"}
                          </Text>
                        </View>
                        <View
                          onPress={() => void toggleSavedModel(item().id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            added()
                              ? "flex-row items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/55 border border-emerald-200 dark:border-emerald-900 px-2 py-1 active:opacity-75"
                              : "flex-row items-center gap-1 rounded-md bg-primary hover:opacity-90 px-2 py-1 active:opacity-75"
                          }
                        >
                          <Ico
                            icon={added() ? Check : Plus}
                            size={11}
                            class={
                              added()
                                ? "text-emerald-700 dark:text-emerald-300"
                                : "text-primary-foreground"
                            }
                          />
                          <Text
                            class={
                              added()
                                ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                                : "text-[11px] font-medium text-primary-foreground"
                            }
                          >
                            {added() ? "已添加" : "添加"}
                          </Text>
                        </View>
                      </View>
                    </View>
                  );
                }}
              </Each>
              <If when={hiddenCount() > 0}>
                <View class="py-2 items-center">
                  <Text class="text-[11px] text-muted-foreground">
                    还有 {hiddenCount()} 个匹配模型未展开，输入更精确关键词即可秒查
                  </Text>
                </View>
              </If>
            </Scroll>
          </If>
        </View>
      </If>
    </View>
  );
}
