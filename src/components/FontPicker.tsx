/**
 * [INPUT]: appStore 提供常用字体。bookStore 提供导入字体。fonts 提供按需下载和字体名称。
 * [OUTPUT]: 中文字体栏可直接打开管理页。英文字体栏与字号偏移控件独立修改英文排版。
 * [POS]: 文章、书摘、电子书、伴读和设置共用排版入口。快捷选择只采用最后一次请求。SystemFontModal 负责移除。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import { notify, pinnedSystemFonts } from "../store/appStore";
import { bookAppearance, importCustomFontViaPicker } from "../store/bookStore";
import { t } from "../utils/i18n";
import {
  builtinFontCached, builtinFontLoading, clampEnglishSizeOffset,
  ENGLISH_FONT_OPTIONS, englishFontDisplayLabel, ensureBuiltInFont,
  FOLLOW_ZH_FONT, FONT_OPTIONS, fontDisplayLabel, formatEnglishSizeOffset, isOptionalBuiltInFont,
} from "../utils/fonts";
import { SIP_ACCENT } from "../utils/tokens";
import { ChevronDown, ChevronUp, Ico, Plus, Upload } from "./Icons";
import { SipSpinner } from "./SipArt";
import { openFontPickerModal } from "./SystemFontModal";
export { SystemFontModal, openFontPickerModal, closeFontPickerModal, type FontPickerSession, type FontFilterTab } from "./SystemFontModal";

interface QuickChipItem {
  id: string;
  label: string;
  kind: "builtin" | "custom" | "system";
}

export function FontChipStrip(props: {
  value: () => string;
  onChange: (fontFamily: string) => void | Promise<void>;
  title?: string;
  modalTitle?: string;
  compact?: boolean;
  showImportButton?: boolean;
  applyImportToBook?: boolean;
  onBeforeOpenModal?: () => void;
}) {
  const importing = signal(false);
  let selection = 0;

  const quickChips = computed<QuickChipItem[]>(() => {
    const out: QuickChipItem[] = [];
    const seen = new Set<string>();
    const push = (item: QuickChipItem) => {
      if (!item.id || seen.has(item.id)) return;
      seen.add(item.id);
      out.push(item);
    };

    for (const f of FONT_OPTIONS) {
      push({ id: f.id, label: f.label, kind: "builtin" });
    }
    const customs = bookAppearance().customFonts || [];
    for (const cf of customs) {
      push({ id: cf.name, label: cf.name, kind: "custom" });
    }
    for (const fam of pinnedSystemFonts()) {
      push({
        id: fam,
        label: fontDisplayLabel(fam, customs),
        kind: "system",
      });
    }
    const current = (props.value() || "").trim();
    if (current && !seen.has(current)) {
      push({
        id: current,
        label: fontDisplayLabel(current, customs),
        kind: "system",
      });
    }
    return out;
  });

  async function handleImport() {
    if (importing()) return;
    selection++;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: props.applyImportToBook ?? false,
        onImported: async (font) => {
          await props.onChange(font.name);
        },
      });
    } finally {
      importing.set(false);
    }
  }

  function handleOpenModal(manage = false) {
    selection++;
    props.onBeforeOpenModal?.();
    openFontPickerModal({
      title: props.modalTitle || props.title || "阅读字体",
      defaultTab: manage ? "added" : "recommended",
      currentFont: props.value,
      onSelect: props.onChange,
      applyImportToBook: props.applyImportToBook,
    });
  }

  async function selectWithEnsure(fontId: string) {
    const request = ++selection;
    if (
      isOptionalBuiltInFont(fontId) &&
      !builtinFontCached()[fontId]
    ) {
      const ok = await ensureBuiltInFont(fontId);
      if (request !== selection) return;
      if (!ok) {
        notify(t("fonts.downloadFailed", { name: fontDisplayLabel(fontId) }), "error");
        return;
      }
    }
    await props.onChange(fontId);
  }

  const padCls = props.compact ? "px-2.5 py-1 rounded-lg" : "px-3.5 py-2 rounded-xl";
  const textCls = props.compact ? "text-[11.5px]" : "text-[12px]";

  return (
    <View class="gap-1.5">
      <If when={Boolean(props.title || props.showImportButton)}>
        <View class="flex-row items-center justify-between">
          <If when={Boolean(props.title)}>
            <Text class="text-[11px] font-medium text-muted-foreground">
              {props.title}
            </Text>
          </If>
          <View class="flex-row items-center gap-1">
            <View
              testID="open-font-manager"
              role="button"
              accessibilityLabel={t("fonts.manage")}
              onPress={() => handleOpenModal(true)}
              style={{ cursor: "pointer" }}
              class="rounded-md px-1.5 py-1 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-sip-accent">{t("fonts.manage")}</Text>
            </View>
            <If when={Boolean(props.showImportButton)}>
              <View
                onPress={() => void handleImport()}
                role="button"
                style={{ cursor: importing() ? "default" : "pointer" }}
                class="flex-row items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <If
                  when={importing()}
                  else={<Ico icon={Upload} size={11} class={SIP_ACCENT.icon} />}
                >
                  <SipSpinner size={11} />
                </If>
                <Text class="text-[11px] font-medium text-sip-accent">
                  {importing() ? t("fonts.importing") : t("fonts.importFile")}
                </Text>
              </View>
            </If>
          </View>
        </View>
      </If>

      <View class="flex-row flex-wrap gap-1.5">
        <Each of={quickChips()}>
          {(item) => {
            const active = () => props.value() === item().id;
            const loading = () =>
              item().kind === "builtin" && Boolean(builtinFontLoading()[item().id]);
            return (
              <View
                testID={`font-chip-${item().id}`}
                onPress={() => void selectWithEnsure(item().id)}
                role="button"
                style={{ cursor: loading() ? "default" : "pointer" }}
                class={
                  active()
                    ? `${padCls} border border-transparent bg-primary hover:opacity-90 active:opacity-75 flex-row items-center justify-center gap-1`
                    : `${padCls} border border-border bg-background hover:bg-accent active:opacity-75 flex-row items-center justify-center gap-1`
                }
              >
                <If when={loading()}>
                  <SipSpinner size={11} />
                </If>
                <Text
                  class={
                    active()
                      ? `${textCls} font-medium text-primary-foreground`
                      : `${textCls} text-muted-foreground`
                  }
                >
                  {loading() ? t("fonts.loading") : item().label}
                </Text>
              </View>
            );
          }}
        </Each>

        <View
          testID="open-system-font-picker"
          onPress={() => handleOpenModal()}
          role="button"
          style={{ cursor: "pointer" }}
          class={`${padCls} border border-dashed border-border bg-sidebar hover:bg-accent active:opacity-75 flex-row items-center gap-1`}
        >
          <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
          <Text class={`${textCls} font-medium text-foreground`}>{t("fonts.localMore")}</Text>
        </View>
      </View>
    </View>
  );
}

interface EnglishChipItem {
  id: string;
  label: string;
}

export function EnglishFontChipStrip(props: {
  value: () => string;
  onChange: (fontFamily: string) => void | Promise<void>;
  scope: "global" | "book";
  globalEnglishFont?: () => string;
  title?: string;
  compact?: boolean;
  collapsible?: boolean;
  onBeforeOpenModal?: () => void;
}) {
  const expanded = signal(!props.collapsible);

  const chipItems = computed<EnglishChipItem[]>(() => {
    const customs = bookAppearance().customFonts || [];
    const globalId = (props.globalEnglishFont?.() || "").trim();
    const out: EnglishChipItem[] = [];
    const seen = new Set<string>();
    const push = (id: string, label: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, label });
    };

    if (props.scope === "book") {
      push(
        "",
        globalId ? `跟随全局 (${fontDisplayLabel(globalId, customs)})` : "跟随全局"
      );
      push(FOLLOW_ZH_FONT, "跟随中文");
      for (const f of ENGLISH_FONT_OPTIONS) {
        if (f.id) push(f.id, f.label);
      }
    } else {
      for (const f of ENGLISH_FONT_OPTIONS) {
        push(f.id, f.label);
      }
    }

    const cur = (props.value() || "").trim();
    if (cur && !seen.has(cur)) {
      push(cur, fontDisplayLabel(cur, customs));
    }
    return out;
  });

  const currentLabel = () =>
    englishFontDisplayLabel(
      props.value(),
      bookAppearance().customFonts || [],
      props.scope,
      props.globalEnglishFont?.()
    );

  function handleOpenEnglishModal() {
    props.onBeforeOpenModal?.();
    openFontPickerModal({
      title: props.scope === "book" ? "电子书英文字体" : "正文字体（英文）",
      currentFont: () => (props.value() || "").trim(),
      onSelect: props.onChange,
      currentLabel,
      applyImportToBook: false,
      defaultTab: "all",
      previewLanguage: "en",
      pinOnSelect: false,
    });
  }

  const padCls = props.compact ? "px-2.5 py-1 rounded-lg" : "px-3.5 py-2 rounded-xl";
  const textCls = props.compact ? "text-[11.5px]" : "text-[12px]";
  const modalBtnTestId =
    props.scope === "book" ? "open-book-english-font-picker" : "open-english-font-picker";

  return (
    <View class="gap-1.5">
      <If
        when={Boolean(props.collapsible)}
        else={
          <If when={Boolean(props.title)}>
            <Text class="text-[11px] font-medium text-muted-foreground">
              {props.title}
            </Text>
          </If>
        }
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11px] font-medium text-muted-foreground">
            {props.title || "英文字体"}
          </Text>
          <View
            testID={`toggle-english-strip-${props.scope}`}
            onPress={() => expanded.update((v) => !v)}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md border border-border bg-background hover:bg-accent active:opacity-75 px-2 py-0.5"
          >
            <Text class="text-[11px] text-foreground line-clamp-1">
              {currentLabel()}
            </Text>
            <Ico
              icon={expanded() ? ChevronUp : ChevronDown}
              size={11}
              class="text-muted-foreground"
            />
          </View>
        </View>
      </If>

      <If when={!props.collapsible || expanded()}>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={chipItems()}>
            {(item) => {
              const active = () => (props.value() || "").trim() === item().id;
              return (
                <View
                  onPress={() => void props.onChange(item().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? `${padCls} border border-transparent bg-primary hover:opacity-90 active:opacity-75 items-center justify-center`
                      : `${padCls} border border-border bg-background hover:bg-accent active:opacity-75 items-center justify-center`
                  }
                >
                  <Text
                    class={
                      active()
                        ? `${textCls} font-medium text-primary-foreground`
                        : `${textCls} text-muted-foreground`
                    }
                  >
                    {item().label}
                  </Text>
                </View>
              );
            }}
          </Each>

          <View
            testID={modalBtnTestId}
            onPress={handleOpenEnglishModal}
            role="button"
            style={{ cursor: "pointer" }}
            class={`${padCls} border border-dashed border-border bg-sidebar hover:bg-accent active:opacity-75 flex-row items-center gap-1`}
          >
            <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
            <Text class={`${textCls} font-medium text-foreground`}>{t("fonts.localMore")}</Text>
          </View>
        </View>
      </If>
    </View>
  );
}

export function EnglishSizeOffsetControl(props: {
  value: () => number;
  onChange: (offset: number) => void | Promise<void>;
  compact?: boolean;
  testIDPrefix?: string;
}) {
  const offset = () => clampEnglishSizeOffset(props.value());
  const atMin = () => offset() <= -3;
  const atMax = () => offset() >= 3;
  const prefix = props.testIDPrefix || "en-offset";

  return (
    <View class="flex-row items-center gap-2">
      <View
        testID={`${prefix}-dec`}
        onPress={() => {
          if (!atMin()) void props.onChange(offset() - 1);
        }}
        role="button"
        style={{ cursor: atMin() ? "not-allowed" : "pointer" }}
        class={
          atMin()
            ? props.compact
              ? "rounded-md border border-border px-2 py-0.5 opacity-40"
              : "rounded-lg border border-border px-2.5 py-1 opacity-40"
            : props.compact
              ? "rounded-md border border-border hover:bg-accent active:opacity-75 px-2 py-0.5"
              : "rounded-lg border border-border hover:bg-accent active:opacity-75 px-2.5 py-1"
        }
      >
        <Text class="text-[12px] text-foreground">−</Text>
      </View>
      <Text
        testID={`${prefix}-val`}
        class="text-[12px] font-mono text-foreground min-w-[36px] text-center"
      >
        {formatEnglishSizeOffset(offset())}
      </Text>
      <View
        testID={`${prefix}-inc`}
        onPress={() => {
          if (!atMax()) void props.onChange(offset() + 1);
        }}
        role="button"
        style={{ cursor: atMax() ? "not-allowed" : "pointer" }}
        class={
          atMax()
            ? props.compact
              ? "rounded-md border border-border px-2 py-0.5 opacity-40"
              : "rounded-lg border border-border px-2.5 py-1 opacity-40"
            : props.compact
              ? "rounded-md border border-border hover:bg-accent active:opacity-75 px-2 py-0.5"
              : "rounded-lg border border-border hover:bg-accent active:opacity-75 px-2.5 py-1"
        }
      >
        <Text class="text-[12px] text-foreground">+</Text>
      </View>
    </View>
  );
}
