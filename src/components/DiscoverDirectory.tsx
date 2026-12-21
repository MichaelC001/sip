/**
 * [INPUT]: sipApi.queryDiscovery 提供独立目录。调用方提供筛选结果与恢复动作。
 * [OUTPUT]: createDirectory 分开请求和重试。DirectoryState 显示加载、失败和空结果。
 * [POS]: 发现页和平台目录共用反馈。只有当前目录失败时才替换它的内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import type { DiscoveryItem } from "../types";
import { t } from "../utils/i18n";
import { DiscoverNoticeBar } from "./DiscoverPrimitives";
import { SipSpinner } from "./SipArt";
import { SipEmptyState } from "./SipEmptyState";

export function createDirectory(kind: "media" | "featured" | "wechat", limit: number) {
  const items = signal<DiscoveryItem[]>([]);
  const loading = signal(false);
  const failed = signal(false);
  let requested = false;
  async function fetchItems() {
    if (loading()) return;
    requested = true;
    loading.set(true);
    failed.set(false);
    try {
      const result = await sipApi.queryDiscovery(kind, "", limit);
      items.set(result.items);
    } catch {
      failed.set(true);
    } finally {
      loading.set(false);
    }
  }
  return {
    items, loading, failed, retry:fetchItems,
    ensure: () => { if (!requested) void fetchItems(); },
  };
}

export function DirectoryState(props:{
  id:string;
  name:string;
  loading:boolean;
  failed:boolean;
  empty:boolean;
  emptyTitle?:string;
  hint?:string;
  filtered?:boolean;
  retry:()=>void;
  reset?:()=>void;
  search?:()=>void;
}) {
  return (
    <>
      <If when={props.loading && props.empty}>
        <View testID={props.id+"-loading"} class="flex-row items-center justify-center py-7 gap-2">
          <SipSpinner size={15}/>
          <Text class="text-[13px] text-muted-foreground">{t("discover.catalogWorking")}</Text>
        </View>
      </If>
      <If when={!props.loading && props.failed}>
        <DiscoverNoticeBar testID={props.id+"-failed"} message={()=>t("discover.catalogOffline",{name:props.name})}
          actionTestID={props.id+"-retry"} actionLabel={()=>t("discover.catalogRetry")} onAction={props.retry}/>
      </If>
      <If when={!props.loading && !props.failed && props.empty && !!props.emptyTitle}>
        <View testID={props.id+"-empty"}>
          <SipEmptyState compact kind="compass" title={props.filtered?t("discover.filterEmpty"):props.emptyTitle!}
            hint={props.filtered?t("discover.catalogTip"):props.hint}
            primaryAction={props.filtered && props.reset
              ? {testID:props.id+"-reset",label:t("discover.reset"),onPress:props.reset}
              : props.search
                ? {testID:props.id+"-search", label:t("discover.allSearch"),onPress:props.search}
                : {testID:props.id+"-reload",label:t("discover.catalogRetry"),onPress:props.retry}}
            secondaryAction={!props.filtered && props.search ? {testID:props.id+"-reload",label:t("discover.catalogRetry"),onPress:props.retry}:undefined}/>
        </View>
      </If>
    </>
  );
}
