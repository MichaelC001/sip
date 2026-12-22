/**
 * [INPUT]: 使用系统平台选择快捷键。按需读取本机服务的地址与连接码。
 * [OUTPUT]: 提供 Sip 扩展的安装、配对与阅读提示。另列乔木剪藏商店入口。
 * [POS]: 设置的外部连接首卡。文件夹页复用乔木剪藏商店地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, cleanup, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { isMacPlatform } from "../utils/desktopPlatform";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { BookOpen, Check, Copy, ExternalLink, FileText, Highlighter, Ico, Languages } from "./Icons";
import { SipButton } from "./SipButton";

export const QIAOMU_CLIPPER_STORE_URL =
  "https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo";
const SIP_EXTENSION_GUIDE = "https://github.com/joeseesun/sip/tree/main/extensions/sip-extension";

export function SettingsClipperCard() {
  const copying = signal(false);
  const copied = signal(false);
  const keys = isMacPlatform() ? "Option + S" : "Alt + S";
  const hints = [
    { icon: Languages, label: () => t("browserExtension.translate") },
    { icon: Highlighter, label: () => t("browserExtension.highlight") },
    { icon: FileText, label: () => t("browserExtension.clip", { keys }) },
  ];
  let reset: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(reset));

  async function copyFallbackCode() {
    if (copying()) return;
    copying.set(true);
    try {
      const st = await sipApi.getMcpStatus();
      if (!st.running || !st.port || !st.token) {
        notify(t("browserExtension.unavailable"), "error");
        return;
      }
      const url = `http://127.0.0.1:${st.port}`;
      const code = `sip://connect?url=${encodeURIComponent(url)}&token=${encodeURIComponent(st.token)}`;
      await Clipboard.write({ text: code });
      copied.set(true);
      clearTimeout(reset);
      reset = setTimeout(() => copied.set(false), 2200);
    } catch {
      notify(t("common.copyFailed"), "error");
    } finally {
      copying.set(false);
    }
  }

  return (
    <View testID="settings-clipper-card" class="rounded-2xl border border-border bg-card p-5 gap-3">
      <View class="flex-row items-center gap-2">
        <Ico icon={BookOpen} size={15} class={SIP_ACCENT.icon} />
        <Text class="flex-1 text-[15px] font-semibold text-foreground">{t("browserExtension.title")}</Text>
      </View>
      <Text class="text-[12.5px] leading-relaxed text-muted-foreground">{t("browserExtension.connect")}</Text>
      <View class="rounded-xl border border-border bg-sidebar p-3.5 gap-2.5">
        {hints.map((item) => (
          <View class="flex-row items-start gap-2.5">
            <View class="pt-0.5" style={{ flexShrink: 0 }}>
              <Ico icon={item.icon} size={13} class={SIP_ACCENT.icon} />
            </View>
            <Text class="flex-1 min-w-0 text-[12.5px] leading-relaxed text-foreground">{item.label()}</Text>
          </View>
        ))}
      </View>
      <View class="gap-2">
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="sip-extension-guide"
            label={() => t("browserExtension.install")}
            size="sm"
            variant="accent"
            icon={ExternalLink}
            onPress={() => void openUrl(SIP_EXTENSION_GUIDE)}
          />
          <SipButton
            testID="clipper-card-copy-code"
            label={() => (copied() ? t("browserExtension.copied") : t("browserExtension.copy"))}
            loadingLabel={t("browserExtension.copying")}
            loading={copying}
            size="sm"
            variant={() => (copied() ? "success" : "secondary")}
            icon={copied() ? Check : Copy}
            onPress={() => void copyFallbackCode()}
          />
        </View>
        <Text class="text-[11.5px] leading-relaxed text-muted-foreground">{t("browserExtension.manual")}</Text>
      </View>
      <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <Text class="text-[12px] leading-relaxed text-muted-foreground">{t("browserExtension.qiaomu")}</Text>
        <SipButton
          testID="clipper-open-store"
          label={() => t("browserExtension.store")}
          size="sm"
          variant="ghost"
          icon={ExternalLink}
          onPress={() => void openUrl(QIAOMU_CLIPPER_STORE_URL)}
        />
      </View>
    </View>
  );
}
