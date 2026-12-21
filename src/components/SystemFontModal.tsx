/**
 * [INPUT]: FontPicker 传入当前字体与选择动作。appStore 保存常用字体。bookStore 导入或移除副本。
 * [OUTPUT]: SystemFontModal 浏览本机字体、管理已添加项、预览开源字体。提供打开和关闭会话的入口。
 * [POS]: SipShell 挂载唯一窗口。各排版入口只提交当前阅读区域的选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, List, openUrl, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { notify, pinnedSystemFonts, pinSystemFont, unpinSystemFont } from "../store/appStore";
import { bookAppearance, deleteCustomFont, importCustomFontViaPicker, isRetainedFontName } from "../store/bookStore";
import {
  builtinFontCached, builtinFontLoading, ENGLISH_FONT_OPTIONS, ensureBuiltInFont,
  FOLLOW_ZH_FONT, FONT_OPTIONS, fontDisplayLabel, isBuiltInFont,
  isOptionalBuiltInFont, loadSystemFonts, resolveFontFamily, systemFonts, systemFontsLoaded, systemFontsLoading,
} from "../utils/fonts";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Bookmark, Check, ExternalLink, Ico, RefreshCw, Search, Upload } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";
import { OpenFontGallery } from "./OpenFontGallery";

export type FontFilterTab = "recommended" | "user" | "all" | "added" | "open";

export interface FontPickerSession {
  title: string;
  currentFont: () => string;
  currentLabel?: () => string;
  onSelect: (fontFamily: string) => void | Promise<void>;
  applyImportToBook?: boolean;
  defaultTab?: FontFilterTab;
  previewLanguage?: "zh" | "en";
  pinOnSelect?: boolean;
}

const activeSession = signal<FontPickerSession | null>(null);

export function openFontPickerModal(session: FontPickerSession) {
  activeSession.set(session);
}

export function closeFontPickerModal() {
  activeSession.set(null);
}

interface ModalFontRow {
  key: string;
  family: string;
  label: string;
  kind: "builtin" | "custom" | "user" | "system";
  customId?: string;
  supportsCjk: boolean;
  pinned: boolean;
  missing?: boolean;
}

const OSFCC_URL = "https://drxie.github.io/OSFCC/";

async function browseCatalog() {
  try {
    if ((await openUrl(OSFCC_URL)).opened) return;
  } catch {
    // 统一提示系统拒绝或无法启动浏览器。
  }
  notify(t("fonts.catalogError"), "error");
}

function kindLabel(row: ModalFontRow) {
  if (row.missing) return t("fonts.missing");
  if (row.kind === "builtin") return t("fonts.builtin");
  if (row.kind === "custom") return t("fonts.imported");
  return row.kind === "user" ? t("fonts.installed") : t("fonts.system");
}

export function SystemFontModal() {
  let selection = 0;
  const query = signal("");
  const tab = signal<FontFilterTab>("recommended");
  const importing = signal(false);
  const removing = signal(false);
  const adding = signal(false);
  const pending = signal<ModalFontRow | null>(null);
  const local = () => tab() !== "added" && tab() !== "open";
  const current = () => activeSession()?.currentFont().trim() ?? "";
  const english = () => activeSession()?.previewLanguage === "en";
  const matches = (row: ModalFontRow) =>
    current() === row.family || (!!row.customId && current() === row.customId);
  const currentLabel = () => activeSession()?.currentLabel?.()
    ?? fontDisplayLabel(current(), bookAppearance().customFonts);

  effect(() => {
    const sess = activeSession();
    pending.set(null);
    if (!sess) return;
    query.set("");
    tab.set(sess.defaultTab ?? "recommended");
    untracked(() => {
      if (!systemFontsLoaded()) void loadSystemFonts();
    });
  });

  const customs = computed<ModalFontRow[]>(() => (bookAppearance().customFonts || []).map((cf) => ({
    key: `custom:${cf.id}`, family: cf.name, label: cf.name, kind: "custom",
    customId: cf.id, supportsCjk: true, pinned: false,
  })));

  const system = computed(() => {
    const rows = new Map<string, ModalFontRow>();
    const pins = new Set(pinnedSystemFonts());
    for (const sf of systemFonts()) {
      if (!sf.family || rows.has(sf.family)) continue;
      rows.set(sf.family, {
        key: `sys:${sf.id}`, family: sf.family, label: sf.label || sf.family,
        kind: sf.source, supportsCjk: sf.supportsCjk, pinned: pins.has(sf.family),
      });
    }
    return rows;
  });

  // 以已保存的快捷项为准。系统扫描结果不包含已经卸载的字体。
  const added = computed(() => {
    const rows = [...customs()];
    const names = new Set(rows.flatMap((r) => [r.family, r.customId]));
    const selected = current();
    const extra = english() && ENGLISH_FONT_OPTIONS.some((f) => f.id === selected) ? "" : selected;
    for (const family of new Set([...pinnedSystemFonts(), extra])) {
      if (!family || family === FOLLOW_ZH_FONT || isBuiltInFont(family) || names.has(family)) continue;
      rows.push(system().get(family) ?? {
        key: `saved:${family}`, family, label: family, kind: "system", supportsCjk: false,
        pinned: pinnedSystemFonts().includes(family), missing: systemFontsLoaded() && !systemFontsLoading(),
      });
    }
    return rows;
  });

  const localRows = computed(() => {
    const rows: ModalFontRow[] = FONT_OPTIONS.map((f) => ({
      key: `builtin:${f.id}`, family: f.id, label: f.label, kind: "builtin", supportsCjk: true, pinned: false,
    }));
    const seen = new Set(rows.map((r) => r.family));
    for (const row of [...customs(), ...system().values()]) {
      if (seen.has(row.family)) continue;
      seen.add(row.family);
      rows.push(row);
    }
    return rows;
  });

  const filteredRows = computed(() => {
    if (tab() === "added") return added();
    const q = query().trim().toLowerCase();
    return localRows().filter((row) => {
      if (tab() === "user" && row.kind !== "user" && row.kind !== "custom") return false;
      if (tab() === "recommended" && row.kind === "system" && !row.supportsCjk) return false;
      return !q || row.label.toLowerCase().includes(q) || row.family.toLowerCase().includes(q);
    });
  });

  async function select(row: ModalFontRow) {
    const sess = activeSession();
    if (!sess || row.missing || pending() || importing()) return;
    const request = ++selection;
    if (row.kind === "builtin" && isOptionalBuiltInFont(row.family) && !builtinFontCached()[row.family]) {
      const ready = await ensureBuiltInFont(row.family);
      if (activeSession() !== sess || request !== selection) return;
      if (!ready) {
        notify(t("fonts.downloadFailed", { name: row.label }), "error");
        return;
      }
    }
    await sess.onSelect(row.family);
    if (sess.pinOnSelect !== false && !isBuiltInFont(row.family) && !row.customId && !row.pinned) {
      await pinSystemFont(row.family);
    }
  }

  async function remove() {
    const row = pending();
    const sess = activeSession();
    if (!sess || !row || removing()) return;
    removing.set(true);
    try {
      if (row.customId) {
        if (!await deleteCustomFont(row.customId)) return;
      } else if (pinnedSystemFonts().includes(row.family) && !await unpinSystemFont(row.family)) {
        return;
      }
      // 删除导入字体会同步书籍和全局偏好。书摘等独立选择仍由调用方回退。
      if (activeSession() === sess && matches(row) && (!row.customId || !isRetainedFontName(row.family))) {
        await sess.onSelect(english() ? "" : FONT_OPTIONS[0].id);
      }
      pending.set(null);
    } finally {
      removing.set(false);
    }
  }

  async function importFile() {
    const sess = activeSession();
    if (!sess || importing()) return;
    selection++;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: sess.applyImportToBook ?? false,
        onImported: async (font) => {
          if (activeSession() !== sess) return;
          await sess.onSelect(font.name);
          tab.set("added");
        },
      });
    } finally {
      importing.set(false);
    }
  }

  return (
    <If when={Boolean(activeSession())}>
      <SipDialog
        testID="system-font-modal"
        onClose={closeFontPickerModal}
        closeDisabled={adding}
        title={() => t("fonts.manage")}
        subtitle={() => t("fonts.detected", { n: systemFonts().length })}
        width={680} height={600} maxWidth="92%" maxHeight="88%"
        bodyClass="flex-1 min-h-0 flex-col"
        headerExtra={
          <View class="flex-row items-center gap-1.5">
            <SipButton testID="font-refresh" label={() => t("fonts.refresh")} loadingLabel={t("fonts.scanning")}
              loading={systemFontsLoading} icon={RefreshCw} size="xs" variant="ghost"
              onPress={() => void loadSystemFonts(true)} />
            <SipButton testID="font-import" label={() => t("fonts.importFile")} loadingLabel={t("fonts.importing")}
              loading={importing} disabled={adding} icon={Upload} size="xs" variant="secondary" onPress={importFile} />
          </View>
        }
        footerLeft={
          <Text class="text-[12px] text-muted-foreground line-clamp-1" style={{ maxWidth: 470 }}>
            {activeSession()?.title} · <Text class="font-medium text-foreground">{currentLabel()}</Text>
          </Text>
        }
        footerRight={<SipButton testID="system-font-done" label={() => t("fonts.done")}
          size="sm" variant="primary" disabled={adding} onPress={closeFontPickerModal} />}
      >
        <View class="px-5 pt-3 pb-2.5 gap-3 shrink-0">
          <View class="flex-row items-center justify-between gap-2">
            <SipSegmentedControl
              options={() => [
                { id: "added", label: t("fonts.added"), count: added().length, testID: "font-tab-added" },
                { id: "local", label: t("fonts.local"), testID: "font-tab-local" },
                { id: "open", label: t("fonts.open"), testID: "font-tab-open" },
              ]}
              value={() => local() ? "local" : tab()}
              onChange={(id) => !adding() && tab.set(id === "local" ? (english() ? "all" : "recommended") : id as FontFilterTab)}
            />
            <SipButton testID="font-catalog" label={() => t("fonts.catalog")} icon={ExternalLink}
              size="xs" variant="ghost" onPress={browseCatalog} />
          </View>
          <If when={tab() === "added"}>
            <Text class="text-[12px] leading-[18px] text-muted-foreground">{t("fonts.addedHint")}</Text>
          </If>
          <If when={local()}>
            <View class="flex-row items-center gap-2">
              <View class="flex-row flex-1 min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 h-8">
                <Ico icon={Search} size={13} class="text-muted-foreground" />
                <View class="flex-1">
                  <Input testID="system-font-search" value={query()} onChange={(e) => query.set(e.value)}
                    placeholder={t("fonts.search")} class="text-[12.5px] text-foreground" />
                </View>
                <If when={query().length > 0}>
                  <SipButton label={() => t("fonts.clear")} size="xs" variant="ghost" onPress={() => query.set("")} />
                </If>
              </View>
              <SipSegmentedControl size="xs"
                options={() => [
                  { id: "recommended", label: t("fonts.recommended"), testID: "font-tab-recommended" },
                  { id: "user", label: t("fonts.installed"), testID: "font-tab-user" },
                  { id: "all", label: t("fonts.all"), testID: "font-tab-all" },
                ]}
                value={tab} onChange={(id) => tab.set(id as FontFilterTab)} />
            </View>
          </If>
        </View>
        <View class="flex-1 min-h-0" style={{ display: tab() === "open" ? "flex" : "none" }}>
          <OpenFontGallery current={current} onAdding={(busy) => {
            if (busy) selection++;
            adding.set(busy);
          }} onSelect={(id) => activeSession()?.onSelect(id)} />
        </View>
        <If when={tab() !== "open"}>
          <View class="flex-1 min-h-0">
            <If when={filteredRows().length > 0} else={
              <View class="flex-1 px-6 items-center justify-center gap-3">
                <If when={local() && systemFontsLoading()}><SipSpinner size={18} /></If>
                <Text class="text-[14px] font-medium text-foreground">
                  {tab() === "added" ? t("fonts.empty") : systemFontsLoading() ? t("fonts.scanning") : t("fonts.noMatch")}
                </Text>
                <Text class="text-[12px] text-muted-foreground text-center">
                  {tab() === "added" ? t("fonts.emptyHint") : t("fonts.searchHint")}
                </Text>
                <If when={tab() === "added"}>
                  <SipButton testID="font-empty-add" label={() => t("fonts.addLocal")} size="sm" variant="secondary"
                    onPress={() => tab.set(english() ? "all" : "recommended")} />
                </If>
              </View>
            }>
              <List class="flex-1 min-h-0" each={filteredRows()} keyExtractor={(r) => r.key} estimatedItemSize={74}>
                {(row) => {
                  const active = () => matches(row());
                  const loading = () => row().kind === "builtin" && !!builtinFontLoading()[row().family];
                  const pinLabel = () => t(row().pinned ? "fonts.unpin" : "fonts.pin");
                  return (
                    <View class="px-5 py-1">
                      <View class={active()
                        ? "rounded-xl border border-sip-dot/28 bg-accent px-3.5 py-2.5 flex-row items-center gap-3"
                        : "rounded-xl border border-border bg-background hover:bg-accent px-3.5 py-2.5 flex-row items-center gap-3"}>
                        <View testID={`font-row-${row().family}`} onPress={() => void select(row())} role="button"
                          style={{ cursor: row().missing ? "default" : "pointer" }}
                          class="flex-1 min-w-0 gap-1.5 active:opacity-80">
                          <View class="flex-row items-center gap-2">
                            <Text class="text-[13px] font-semibold text-foreground line-clamp-1 shrink">{row().label}</Text>
                            <Text class="text-[11px] text-muted-foreground shrink-0">{kindLabel(row())}</Text>
                            <If when={row().label !== row().family}>
                              <Text class="text-[11px] text-muted-foreground line-clamp-1 shrink">{row().family}</Text>
                            </If>
                          </View>
                          <If when={!row().missing}>
                            <Text class="text-[15px] text-foreground line-clamp-1" style={{ fontFamily: resolveFontFamily(row().family) }}>
                              {english() ? "The quick brown fox jumps over 123 · Read Slowly" : "细品慢读，见字如晤 · Sip Reader 123"}
                            </Text>
                          </If>
                        </View>
                        <If when={loading()}><SipSpinner size={13} /></If>
                        <If when={active() && !loading()}>
                          <View class="flex-row items-center gap-1 shrink-0">
                            <Ico icon={Check} size={13} class={SIP_ACCENT.icon} />
                            <Text class="text-[11px] font-medium text-sip-accent">{t("fonts.current")}</Text>
                          </View>
                        </If>
                        <If when={tab() === "added" || row().kind === "custom"}>
                          <SipButton testID={`font-remove-${row().customId || row().family}`} label={() => t("fonts.remove")}
                            accessibilityLabel={() => t("fonts.removeName", { name: row().label })}
                            size="xs" variant="secondary" disabled={importing} onPress={() => { selection++; pending.set(row()); }} />
                        </If>
                        <If when={local() && (row().kind === "user" || row().kind === "system")}>
                          <View testID={`font-pin-${row().family}`} accessibilityLabel={pinLabel()}
                            tooltip={<SipTooltip label={pinLabel} />} role="button" style={{ cursor: "pointer" }}
                            class="rounded-md p-2 hover:bg-card active:opacity-75"
                            onPress={() => void (row().pinned ? unpinSystemFont(row().family) : pinSystemFont(row().family))}>
                            <Ico icon={Bookmark} size={14} class={row().pinned ? SIP_ACCENT.icon : "text-muted-foreground"} />
                          </View>
                        </If>
                      </View>
                    </View>
                  );
                }}
              </List>
            </If>
          </View>
        </If>
      </SipDialog>
      <SipDialog open={() => !!pending()} testID="font-remove-dialog" role="alertdialog"
        title={() => t("fonts.removeName", { name: pending()?.label || "" })} size="sm"
        closeDisabled={removing} onClose={() => pending.set(null)} bodyClass="px-5 py-4 gap-2"
        footerRight={
          <>
            <SipButton testID="font-remove-cancel" label={() => t("fonts.cancel")} size="sm"
              variant="secondary" disabled={removing} onPress={() => pending.set(null)} />
            <SipButton testID="font-remove-confirm" label={() => t("fonts.remove")} size="sm"
              variant="danger" loading={removing} onPress={remove} />
          </>
        }>
        <Text class="text-[13px] text-foreground leading-[20px]">
          {t(pending()?.customId ? "fonts.removeCopyHint" : "fonts.removeLocalHint")}
        </Text>
        <If when={!pending()?.customId && pending() && matches(pending()!)}>
          <Text class="text-[13px] text-muted-foreground">{t(english() ? "fonts.resetEnglish" : "fonts.resetChinese")}</Text>
        </If>
      </SipDialog>
    </If>
  );
}
