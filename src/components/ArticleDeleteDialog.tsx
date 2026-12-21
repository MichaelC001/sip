/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。depends on Text, View from "nsh", appStore (articleDeleteBusy, articleDeleteDialogTarget, deleteArticleById), Icons (Trash2), SipButton, and SipDialog
 * [OUTPUT]: exports ArticleDeleteDialog confirmation modal for local Markdown / web-clip articles (remove from list vs move Markdown file to Trash)
 * [POS]: Mounted once in SipShell alongside XBookmarkDeleteDialog whenever articleDeleteDialogTarget() is non-null
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { desktopFiles } from "../utils/desktopFiles";
import { Text, View } from "nsh";
import {
  articleDeleteBusy,
  articleDeleteDialogTarget,
  deleteArticleById,
} from "../store/appStore";
import { Trash2 } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function ArticleDeleteDialog() {
  function handleClose() {
    if (!articleDeleteBusy()) {
      articleDeleteDialogTarget.set(null);
    }
  }

  async function runDelete(trashFile: boolean) {
    const target = articleDeleteDialogTarget();
    if (!target || articleDeleteBusy()) return;
    articleDeleteBusy.set(true);
    try {
      const ok = await deleteArticleById(target, { trashFile });
      if (ok) {
        articleDeleteDialogTarget.set(null);
      }
    } finally {
      articleDeleteBusy.set(false);
    }
  }

  return (
    <SipDialog
      open={() => Boolean(articleDeleteDialogTarget())}
      title="删除本地文章"
      subtitle={`可仅从 Sip 列表移除，或同时将本地文件移入${desktopFiles.trash}`}
      size="sm"
      closeDisabled={() => articleDeleteBusy()}
      onClose={handleClose}
      bodyClass="px-5 py-4 gap-3"
      footerLeft={
        <SipButton
          size="sm"
          variant="ghost"
          label="取消"
          disabled={() => articleDeleteBusy()}
          onPress={handleClose}
        />
      }
      footerRight={
        <>
          <SipButton
            testID="article-delete-list-only-btn"
            size="sm"
            variant="secondary"
            label="仅从列表移除"
            disabled={() => articleDeleteBusy()}
            onPress={() => void runDelete(false)}
          />
          <SipButton
            testID="article-delete-trash-btn"
            size="sm"
            variant="danger"
            icon={Trash2}
            label={`移入${desktopFiles.trash}`}
            loadingLabel="删除中…"
            loading={() => articleDeleteBusy()}
            disabled={() => articleDeleteBusy()}
            onPress={() => void runDelete(true)}
          />
        </>
      }
    >
      <View class="rounded-xl border border-border bg-card px-3.5 py-3 gap-1.5">
        <Text class="text-[11px] font-medium text-muted-foreground">
          即将删除的文章
        </Text>
        <Text class="text-[13px] font-medium text-foreground line-clamp-2">
          {articleDeleteDialogTarget()?.titleZh || articleDeleteDialogTarget()?.title || ""}
        </Text>
        <If when={Boolean(articleDeleteDialogTarget()?.localPath)}>
          <Text class="text-[11px] font-mono text-muted-foreground line-clamp-2">
            {articleDeleteDialogTarget()?.localPath ?? ""}
          </Text>
        </If>
      </View>
    </SipDialog>
  );
}
