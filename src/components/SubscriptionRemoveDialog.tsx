/**
 * [INPUT]: 侧栏与发现页传入订阅类型、ID 和名称。appStore 执行单条退订。
 * [OUTPUT]: requestSubscriptionRemoval 请求确认。SubscriptionRemoveDialog 展示清理范围与失败重试。
 * [POS]: SipShell 只挂载一个确认框。批量整理与本地文件夹各自保留专用确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { deleteMediaShowById, deletePersonalFeedById, mediaShows, personalFeeds } from "../store/appStore";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type Removal = { kind: "feed" | "show"; id: string; title: string };

const target = signal<Removal | null>(null);
const busy = signal(false);
const failed = signal(false);

export function requestSubscriptionRemoval(item: Removal) {
  if (target() || busy() || !item.id || (item.kind === "show" && item.id === "single")) return;
  failed.set(false);
  target.set(item);
}

export function SubscriptionRemoveDialog() {
  function close() {
    if (!busy()) target.set(null);
  }

  async function remove() {
    const item = target();
    if (!item || busy()) return;
    const show = item.kind === "show";
    const list = show ? mediaShows() : personalFeeds();
    if (!list.some(source => source.id === item.id)) return close();
    busy.set(true);
    failed.set(false);
    try {
      const removed = show ? await deleteMediaShowById(item.id) : await deletePersonalFeedById(item.id);
      if (removed) target.set(null);
      else failed.set(true);
    } finally {
      busy.set(false);
    }
  }

  return (
    <SipDialog
      open={() => !!target()}
      testID="subscription-remove-dialog"
      role="alertdialog"
      title={() => t("discover.removeConfirm")}
      size="sm"
      onClose={close}
      closeDisabled={busy}
      bodyClass="px-5 py-4 gap-2"
      footerRight={
        <>
          <SipButton testID="subscription-keep" size="sm" variant="secondary"
            label={() => t("discover.keep")} onPress={close} disabled={busy} />
          <SipButton testID="subscription-remove-confirm" size="sm" variant="danger"
            label={() => t(failed() ? "discover.catalogRetry" : "discover.remove")}
            loadingLabel={t("discover.removing")} loading={busy} disabled={busy} onPress={remove} />
        </>
      }
    >
      <Text class="text-[16px] font-semibold text-foreground line-clamp-3">{target()?.title}</Text>
      <Text class="text-[13px] text-muted-foreground">
        {t(target()?.kind === "show" ? "discover.removeShowImpact" : "discover.removeFeedImpact")}
      </Text>
      <If when={failed()}>
        <View testID="subscription-remove-failed">
          <Text class="text-[13px] text-destructive">{t("discover.removeFailed")}</Text>
        </View>
      </If>
    </SipDialog>
  );
}
