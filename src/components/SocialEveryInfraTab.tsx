/**
 * [INPUT]: depends on nsh primitives (openUrl, signal, Text, View), nsh/base (Input), sipApi, SocialConfigStatus, SipButton, SocialPlatformSubsCard, and Icons
 * [OUTPUT]: exports SocialEveryInfraTab managing EveryInfra API Key configuration, zero-cost balance/rate-limit verification, capability overview, and Telegram/Threads/Medium/Google News quick subscriptions
 * [POS]: [ EveryInfra ] tab mounted inside SettingsSocialPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { sipApi } from "../api/client";
import type { SocialConfigStatus } from "../types";
import { Check, ExternalLink, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

const EVERYINFRA_CONSOLE_URL = "https://everyinfra.com/app";
const EVERYINFRA_SUB_PLATFORMS = ["telegram", "threads", "medium", "google_news", "xiaohongshu"];

export function SocialEveryInfraTab(props: {
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onRunTest: () => void;
  onSavePatch: (
    patch: Parameters<typeof sipApi.saveSocialConfig>[0],
    label: string,
  ) => Promise<void>;
}) {
  const apiKeyDraft = signal("");
  const configured = () => Boolean(props.cfg()?.everyinfraConfigured);
  const testRes = () => props.testResults().everyinfra ?? null;

  async function saveKeyAndTest() {
    const clean = apiKeyDraft().trim();
    if (!clean) return;
    await props.onSavePatch({ everyinfraApiKey: clean }, "EveryInfra API Key");
    apiKeyDraft.set("");
    props.onRunTest();
  }

  return (
    <View testID="social-tab-everyinfra" class="flex-col gap-4">
      {/* 1. API Key & Zero-Cost Account Verification Card */}
      <View class="flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <View class="flex-row items-center gap-2">
            <Text class="text-[14px] font-semibold text-foreground">
              EveryInfra 数据与检索 API
            </Text>
            <View
              testID="everyinfra-status-badge"
              class={
                configured()
                  ? "rounded-full bg-emerald-500/12 px-2 py-0.5"
                  : "rounded-full bg-muted px-2 py-0.5"
              }
            >
              <Text
                class={
                  configured()
                    ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                    : "text-[11px] text-muted-foreground"
                }
              >
                {configured()
                  ? `已配置（${props.cfg()?.everyinfraMask || "已保存"}）`
                  : "未配置"}
              </Text>
            </View>
          </View>
          <SipButton
            size="xs"
            variant="secondary"
            icon={ExternalLink}
            label="控制台 / 充值"
            onPress={() => openUrl(EVERYINFRA_CONSOLE_URL)}
          />
        </View>

        <Text class="text-[12px] leading-[1.6] text-muted-foreground">
          一个 Key 扩充全网/新闻/学术检索、多平台实时帖子搜索与新订阅源。按量计费（查余额与连通性免费），本机自动缓存 10 分钟；全局「全部」搜索不会自动扣费。
        </Text>

        <View class="flex-row items-center gap-2">
          <Input
            testID="everyinfra-key-input"
            value={apiKeyDraft()}
            onChange={(e) => apiKeyDraft.set(e.value)}
            placeholder={
              configured()
                ? "已保存 API Key（输入新值覆盖）"
                : "粘贴 EveryInfra API Key（ei_...）"
            }
            onSubmit={() => void saveKeyAndTest()}
            class="flex-1"
          />
        </View>

        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="everyinfra-save-btn"
            size="sm"
            variant="primary"
            icon={Check}
            label="保存 Key"
            loadingLabel="保存中…"
            loading={() => props.saving()}
            disabled={() => !apiKeyDraft().trim()}
            onPress={() => void saveKeyAndTest()}
          />
          <SipButton
            testID="everyinfra-test-btn"
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            label="免费查余额 / 测试"
            loadingLabel="查询中…"
            loading={() => props.testingPlatform() === "everyinfra"}
            onPress={props.onRunTest}
          />
          <If when={configured()}>
            <SipButton
              testID="everyinfra-clear-btn"
              size="sm"
              variant="secondary"
              label="清除 Key"
              onPress={() =>
                void props.onSavePatch(
                  { everyinfraApiKey: "" },
                  "已清除 EveryInfra API Key",
                )
              }
            />
          </If>
        </View>

        <If when={Boolean(testRes())}>
          <View
            testID="everyinfra-test-result"
            class={
              testRes()?.ok
                ? "rounded-lg border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2"
                : "rounded-lg border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2"
            }
          >
            <Text
              class={
                testRes()?.ok
                  ? "text-[12px] text-emerald-800 dark:text-emerald-200"
                  : "text-[12px] text-rose-800 dark:text-rose-200"
              }
            >
              {testRes()?.text}
            </Text>
          </View>
        </If>
      </View>

      {/* 2. Capabilities Overview Card */}
      <View class="flex-col gap-2.5 rounded-xl border border-border bg-card p-4">
        <Text class="text-[13.5px] font-semibold text-foreground">接入能力一览</Text>
        <View class="flex-col gap-2">
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">新增订阅源</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              支持 Telegram 公开频道（t.me/...）、Threads（threads.net/@...）、Medium 作者（medium.com/@...）、Google News 主题（gnews:关键词）与小红书博主主页（xiaohongshu.com/user/profile/...）。
            </Text>
          </View>
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">新增信息检索</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              探索发现支持前缀 web: 全网、news: 新闻、scholar: 学术、xhs: 小红书博主与笔记（配置 API Key 后自动在探索发现解锁小红书入口），以及 X / 微博 / 知乎 / Telegram / Threads / Substack / Medium 实时帖子检索。
            </Text>
          </View>
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">免登录自动兜底</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              X / Reddit / 微博 / 知乎 / 公众号 / 小红书在未登录、直连限流或 Cookie 过期时自动切换，减少断流。
            </Text>
          </View>
        </View>
      </View>

      {/* 3. Quick Subscribe Card */}
      <SocialPlatformSubsCard
        platforms={EVERYINFRA_SUB_PLATFORMS}
        showPlatformBadge={true}
        title="已订阅的 EveryInfra 扩展来源"
        addPlaceholder="粘贴 t.me/频道、threads.net/@账号、medium.com/@作者、小红书主页或 gnews:关键词"
        emptyTitle="还没有订阅 Telegram / Threads / Medium / Google News / 小红书来源"
        emptyHint="配置 API Key 后，粘贴链接或输入 gnews:AI 即可订阅。"
      />
    </View>
  );
}
