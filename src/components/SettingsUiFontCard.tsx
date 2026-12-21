/**
 * [INPUT]: appStore 提供界面字体/字号状态、导航动作与切换动作；bookStore 提供自定义导入字体；uiTypography 提供预设、选项与中英混排栈；SystemFontModal 提供本机字体浏览器。
 * [OUTPUT]: 导出 SettingsUiFontCard（外观与界面 › 界面字体与字号卡片），默认只展示两套预设、界面缩放、实时混排预览与可直达「阅读与输出」的提示，并将中/西/等宽三排详细选择器收进折叠区。
 * [POS]: 挂载在 SettingsAppearancePanel「主题与字体」子页，独立于正文与电子书排版。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import {
  activeUiTypography,
  applyAppUiFontPreset,
  navigateSettings,
  pinnedSystemFonts,
  resetAppUiTypography,
  setAppUiTypography,
} from "../store/appStore";
import { bookAppearance, importCustomFontViaPicker } from "../store/bookStore";
import {
  builtinFontCached,
  builtinFontLoading,
  fontDisplayLabel,
  isOptionalBuiltInFont,
} from "../utils/fonts";
import {
  DEFAULT_UI_TYPOGRAPHY,
  resolveUiFontStacks,
  UI_EN_FONT_OPTIONS,
  UI_FONT_PRESETS,
  UI_FONT_SCALE_OPTIONS,
  UI_MONO_FONT_OPTIONS,
  UI_ZH_FONT_OPTIONS,
} from "../utils/uiTypography";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, ChevronDown, ChevronRight, Ico, Plus, SlidersHorizontal, Upload } from "./Icons";
import { settingAnchor } from "./SettingsJump";
import { SipSpinner } from "./SipArt";
import { SipSegmentedControl } from "./SipChrome";
import { openFontPickerModal } from "./SystemFontModal";

interface UiFontChip {
  id: string;
  label: string;
  kind?: "builtin" | "custom" | "system";
}

export function SettingsUiFontCard() {
  const typo = activeUiTypography;
  const importing = signal(false);
  const customOpen = signal(false);

  const previewStacks = computed(() => resolveUiFontStacks(typo()));
  const presetLabel = computed(() => {
    const p = typo().preset;
    if (p === "modern") return "现代精密";
    if (p === "editorial") return "人文书房";
    return "自定义";
  });
  const scalePercent = computed(() => `${Math.round(typo().scale * 100)}%`);
  const isDirty = computed(
    () =>
      typo().preset !== DEFAULT_UI_TYPOGRAPHY.preset ||
      Math.abs(typo().scale - DEFAULT_UI_TYPOGRAPHY.scale) > 1e-4
  );

  const zhChips = computed<UiFontChip[]>(() => {
    const out: UiFontChip[] = [];
    const seen = new Set<string>();
    const push = (item: UiFontChip) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      out.push(item);
    };
    const customs = bookAppearance().customFonts || [];
    for (const f of UI_ZH_FONT_OPTIONS) {
      push({ id: f.id, label: f.label, kind: "builtin" });
    }
    for (const cf of customs) {
      push({ id: cf.name, label: cf.name, kind: "custom" });
    }
    for (const fam of pinnedSystemFonts()) {
      push({ id: fam, label: fontDisplayLabel(fam, customs), kind: "system" });
    }
    const cur = typo().zh.trim();
    if (cur && !seen.has(cur)) {
      push({ id: cur, label: fontDisplayLabel(cur, customs), kind: "system" });
    }
    return out;
  });

  const enChips = computed<UiFontChip[]>(() => {
    const out: UiFontChip[] = [];
    const seen = new Set<string>();
    const push = (id: string, label: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, label });
    };
    for (const f of UI_EN_FONT_OPTIONS) {
      push(f.id, f.label);
    }
    const cur = typo().en.trim();
    if (cur && !seen.has(cur)) {
      push(cur, fontDisplayLabel(cur, bookAppearance().customFonts));
    }
    return out;
  });

  const monoChips = computed<UiFontChip[]>(() => {
    const out: UiFontChip[] = [];
    const seen = new Set<string>();
    const push = (id: string, label: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, label });
    };
    for (const f of UI_MONO_FONT_OPTIONS) {
      push(f.id, f.label);
    }
    const cur = typo().mono.trim();
    if (cur && !seen.has(cur)) {
      push(cur, fontDisplayLabel(cur, bookAppearance().customFonts));
    }
    return out;
  });

  const customFontSummary = computed(() => {
    const zh = zhChips().find((c) => c.id === typo().zh)?.label
      || fontDisplayLabel(typo().zh, bookAppearance().customFonts);
    const en = enChips().find((c) => c.id === typo().en)?.label
      || fontDisplayLabel(typo().en, bookAppearance().customFonts);
    const mono = monoChips().find((c) => c.id === typo().mono)?.label
      || fontDisplayLabel(typo().mono, bookAppearance().customFonts);
    return `${zh} · ${en} · ${mono}`;
  });

  async function handleImportZhFont() {
    if (importing()) return;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: false,
        onImported: async (font) => {
          await setAppUiTypography({ zh: font.name });
        },
      });
    } finally {
      importing.set(false);
    }
  }

  return (
    <View
      testID="settings-ui-font-card"
      ref={settingAnchor("ui-fonts")}
      class="rounded-2xl border border-border bg-card p-5 gap-4"
    >
      {/* Header */}
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Ico icon={SlidersHorizontal} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">界面字体与字号</Text>
          <Text testID="ui-font-status-text" class="text-[11.5px] text-muted-foreground">
            {`· ${presetLabel()} · ${scalePercent()}`}
          </Text>
        </View>
        <If when={isDirty()}>
          <View
            testID="ui-font-reset-btn"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => void resetAppUiTypography()}
            class="rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
          >
            <Text class="text-[11.5px] text-sip-accent">恢复默认</Text>
          </View>
        </If>
      </View>

      {/* Two Curated Presets */}
      <View class="flex-row gap-3">
        <Each of={UI_FONT_PRESETS}>
          {(preset) => {
            const active = () => typo().preset === preset().id;
            const stacks = () => resolveUiFontStacks(preset());
            return (
              <View
                testID={`ui-font-preset-${preset().id}`}
                role="button"
                accessibilityState={{ selected: active() }}
                style={{ cursor: "pointer" }}
                onPress={() => void applyAppUiFontPreset(preset().id)}
                class={
                  active()
                    ? "flex-1 min-w-0 rounded-xl border border-sip-dot/28 bg-sip-dot/[0.06] px-3.5 py-3 gap-1.5 active:opacity-80"
                    : "flex-1 min-w-0 rounded-xl border border-border bg-sidebar/60 hover:bg-accent px-3.5 py-3 gap-1.5 active:opacity-80"
                }
              >
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5 min-w-0">
                    <Text class="text-[13px] font-semibold text-foreground">{preset().name}</Text>
                    <If when={Boolean(preset().isDefault)}>
                      <View class="rounded bg-muted px-1.5 py-0.5">
                        <Text class="text-[9.5px] text-muted-foreground">默认</Text>
                      </View>
                    </If>
                  </View>
                  <View style={{ width: 15, height: 15 }} class="items-center justify-center">
                    <If when={active()}>
                      <Ico icon={Check} size={13} class={SIP_ACCENT.text} />
                    </If>
                  </View>
                </View>

                <Text
                  class="text-[13.5px] text-foreground/90"
                  style={{ fontFamily: stacks().sans }}
                >
                  细品 Sip · 2026 精选阅读
                </Text>

                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {preset().subtitle}
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground/85">
                  {preset().description}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>

      {/* Interface Font Scale */}
      <View class="flex-row flex-wrap items-center justify-between gap-3 pt-1">
        <View class="flex-row items-center gap-2">
          <Text class="text-[12px] font-medium text-foreground">界面缩放</Text>
          <Text class="text-[11px] text-muted-foreground">仅影响界面文字大小</Text>
        </View>
        <SipSegmentedControl<string>
          testID="ui-font-scale-seg"
          size="xs"
          options={UI_FONT_SCALE_OPTIONS.map((o) => ({
            id: String(o.value),
            label: o.label,
            testID: `ui-font-scale-${o.label.replace("%", "")}`,
          }))}
          value={() => {
            const cur = typo().scale;
            const match = UI_FONT_SCALE_OPTIONS.reduce((best, o) =>
              Math.abs(o.value - cur) < Math.abs(best.value - cur) ? o : best
            );
            return String(match.value);
          }}
          onChange={(id) => void setAppUiTypography({ scale: Number(id) })}
        />
      </View>

      {/* Live Mixed CJK / Latin / Mono Preview Strip */}
      <View class="rounded-xl border border-border/70 bg-secondary/60 px-3.5 py-2.5 gap-1.5">
        <Text
          class="text-[13.5px] font-medium text-foreground"
          style={{ fontFamily: previewStacks().sans }}
        >
          今日细品 · Podcast & Newsletter 中英混排
        </Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text
            class="text-[12px] text-muted-foreground"
            style={{ fontFamily: previewStacks().sans, fontVariant: ["tabular-nums"] }}
          >
            3,659 篇未读 · 42 分钟前
          </Text>
          <View class="rounded border border-border bg-card px-1.5 py-0.5">
            <Text
              class="text-[10.5px] text-foreground"
              style={{ fontFamily: previewStacks().mono }}
            >
              ⌘K
            </Text>
          </View>
          <View class="rounded bg-muted px-1.5 py-0.5">
            <Text
              class="text-[10.5px] text-muted-foreground"
              style={{ fontFamily: previewStacks().mono }}
            >
              font-sans
            </Text>
          </View>
        </View>
        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
          <Text class="text-[10.5px] text-muted-foreground/80">
            西文字体优先于中文字体生效，数字与字母更利落
          </Text>
          <View
            testID="ui-font-goto-reading"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => navigateSettings("reading", "typography")}
            class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
          >
            <Text class="text-[10.5px] font-medium text-sip-accent">
              前往「阅读与输出」调整正文字体
            </Text>
          </View>
        </View>
      </View>

      {/* Collapsible Custom Font Families */}
      <View class="pt-1 border-t border-border/60 gap-3">
        <View
          testID="ui-font-custom-toggle"
          role="button"
          accessibilityState={{ expanded: customOpen() }}
          style={{ cursor: "pointer" }}
          onPress={() => customOpen.set(!customOpen())}
          class="flex-row items-center justify-between gap-3 rounded-lg px-2 py-1.5 hover:bg-accent active:opacity-75"
        >
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <Ico
              icon={customOpen() ? ChevronDown : ChevronRight}
              size={14}
              class="text-muted-foreground"
            />
            <Text class="text-[12px] font-medium text-foreground">自定义中英与等宽字体</Text>
          </View>
          <Text class="flex-1 min-w-0 text-right text-[11px] text-muted-foreground line-clamp-1">
            {customFontSummary()}
          </Text>
        </View>

        <If when={customOpen()}>
          <View class="gap-3.5 px-1 pb-1">
            {/* Custom CJK Font */}
            <View class="gap-2">
              <Text class="text-[11.5px] font-medium text-muted-foreground">界面中文字体</Text>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Each of={zhChips()}>
                  {(chip) => {
                    const active = () => typo().zh === chip().id;
                    const loading = () =>
                      Boolean(chip().id && isOptionalBuiltInFont(chip().id) && builtinFontLoading()[chip().id]);
                    const needDownload = () =>
                      Boolean(chip().id && isOptionalBuiltInFont(chip().id) && !builtinFontCached()[chip().id]);
                    return (
                      <View
                        role="button"
                        style={{ cursor: loading() ? "default" : "pointer" }}
                        onPress={() => {
                          if (!loading()) void setAppUiTypography({ zh: chip().id });
                        }}
                        class={
                          active()
                            ? "flex-row items-center gap-1.5 rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                            : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                        }
                      >
                        <If when={loading()}>
                          <SipSpinner size={11} color={SIP_ACCENT.mark} />
                        </If>
                        <Text
                          class={
                            active()
                              ? "text-[11.5px] font-medium text-foreground"
                              : "text-[11.5px] text-muted-foreground"
                          }
                        >
                          {needDownload() ? `${chip().label}` : chip().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
                <View
                  testID="ui-font-zh-more"
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() =>
                    openFontPickerModal({
                      title: "界面中文字体",
                      previewLanguage: "zh",
                      currentFont: () => typo().zh,
                      onSelect: (zh) => void setAppUiTypography({ zh }),
                      applyImportToBook: false,
                    })
                  }
                  class="flex-row items-center gap-1 rounded-lg border border-dashed border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                >
                  <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
                  <Text class="text-[11.5px] font-medium text-foreground">更多本机字体</Text>
                </View>
                <View
                  testID="ui-font-zh-import"
                  role="button"
                  style={{ cursor: importing() ? "default" : "pointer" }}
                  onPress={() => void handleImportZhFont()}
                  class="flex-row items-center gap-1 rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                >
                  <If
                    when={importing()}
                    else={<Ico icon={Upload} size={11} class="text-muted-foreground" />}
                  >
                    <SipSpinner size={11} color={SIP_ACCENT.mark} />
                  </If>
                  <Text class="text-[11.5px] text-muted-foreground">导入</Text>
                </View>
              </View>
            </View>

            {/* Custom Latin / Digits Font */}
            <View class="gap-2">
              <Text class="text-[11.5px] font-medium text-muted-foreground">界面西文与数字</Text>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Each of={enChips()}>
                  {(chip) => {
                    const active = () => typo().en === chip().id;
                    return (
                      <View
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => void setAppUiTypography({ en: chip().id })}
                        class={
                          active()
                            ? "rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                            : "rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                        }
                      >
                        <Text
                          class={
                            active()
                              ? "text-[11.5px] font-medium text-foreground"
                              : "text-[11.5px] text-muted-foreground"
                          }
                        >
                          {chip().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
                <View
                  testID="ui-font-en-more"
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() =>
                    openFontPickerModal({
                      title: "界面西文与数字字体",
                      previewLanguage: "en",
                      defaultTab: "all",
                      pinOnSelect: false,
                      currentFont: () => typo().en,
                      onSelect: (en) => void setAppUiTypography({ en }),
                      applyImportToBook: false,
                    })
                  }
                  class="flex-row items-center gap-1 rounded-lg border border-dashed border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                >
                  <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
                  <Text class="text-[11.5px] font-medium text-foreground">更多本机西文</Text>
                </View>
              </View>
            </View>

            {/* Custom Monospace / Shortcut Font */}
            <View class="gap-2">
              <Text class="text-[11.5px] font-medium text-muted-foreground">等宽与快捷键字体</Text>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Each of={monoChips()}>
                  {(chip) => {
                    const active = () => typo().mono === chip().id;
                    return (
                      <View
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => void setAppUiTypography({ mono: chip().id })}
                        class={
                          active()
                            ? "rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                            : "rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                        }
                      >
                        <Text
                          class={
                            active()
                              ? "text-[11.5px] font-medium text-foreground"
                              : "text-[11.5px] text-muted-foreground"
                          }
                        >
                          {chip().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
                <View
                  testID="ui-font-mono-more"
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() =>
                    openFontPickerModal({
                      title: "界面等宽与快捷键字体",
                      previewLanguage: "en",
                      defaultTab: "all",
                      pinOnSelect: false,
                      currentFont: () => typo().mono,
                      onSelect: (mono) => void setAppUiTypography({ mono }),
                      applyImportToBook: false,
                    })
                  }
                  class="flex-row items-center gap-1 rounded-lg border border-dashed border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                >
                  <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
                  <Text class="text-[11.5px] font-medium text-foreground">更多本机等宽</Text>
                </View>
              </View>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
