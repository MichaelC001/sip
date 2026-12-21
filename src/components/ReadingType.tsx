/**
 * [INPUT]: FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl、SIP_THEMES、appStore 明暗与主题动作、宿主传入的排版值、双语排印偏好和更新函数。
 * [OUTPUT]: ReadingType 提供明暗与五套界面主题快捷切换、内置与本机中英字体及英文字号偏移选择、六项基础排版控制以及可选的「双语排印」（顺序与 4 套译文样式）。
 * [POS]: 文章与书摘共用 Popup 内的排版面板。各自负责保存和恢复设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, Text, View } from "nsh";
import {
  EnglishFontChipStrip,
  EnglishSizeOffsetControl,
  FontChipStrip,
} from "./FontPicker";
import { sipColorTransition, sipPressStyle } from "../utils/motion";
import { SIP_THEMES } from "../utils/tokens";
import { SipSegmentedControl } from "./SipChrome";
import type { BilingualOrder, BilingualStyle, SipColorMode, SipSettings } from "../types";
import {
  activeColorMode,
  activeThemeId,
  setAppColorMode,
  setAppTheme,
  type CompanionTypographyPrefs,
} from "../store/appStore";

type TypePrefs = Pick<SipSettings, "fontFamily" | "fontSize" | "lineHeight" | "maxWidth">;
type SpacingPrefs = Pick<CompanionTypographyPrefs, "articlePaper" | "articleParaSpacing" | "articleLetterSpacing">;
export type BilingualPrefs = { bilingualOrder?: BilingualOrder; bilingualStyle?: BilingualStyle };
export type EnglishTypePrefs = { englishFontFamily?: string; englishFontSizeOffset?: number };
export type ReadingPrefs = TypePrefs & SpacingPrefs;
export function ReadingType(p: {
  title: string;
  hint: string;
  type: () => TypePrefs;
  spacing: () => SpacingPrefs;
  onType: (v: Partial<TypePrefs>) => void;
  onSpacing: (v: Partial<SpacingPrefs>) => void;
  bilingual?: () => BilingualPrefs;
  onBilingual?: (v: Partial<BilingualPrefs>) => void;
  english?: () => EnglishTypePrefs;
  onEnglish?: (v: Partial<EnglishTypePrefs>) => void;
  onBeforeOpenFontPicker?: () => void;
  reset: () => void;
}) {
  return (
    <View
      class="rounded-2xl border border-border bg-card p-4 gap-3.5 shadow-lg"
      style={{ width: 296 }}
    >
      <View class="flex-row items-center justify-between pb-1 border-b border-border">
        <View class="flex-row items-center gap-1.5">
          <Text class="text-[12px] font-semibold text-foreground">{p.title}</Text>
          <Text class="text-[10px] text-muted-foreground">{p.hint}</Text>
        </View>
        <View
          onPress={() => void p.reset()}
          role="button"
          style={{ cursor: "pointer" }}
          class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
        >
          <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
        </View>
      </View>
      <View class="gap-1.5 pb-1 border-b border-border">
        <View class="flex-row items-center justify-between">
          <Text class="text-[11px] font-medium text-muted-foreground">明暗与主题</Text>
          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
            <Each
              of={[
                { id: "system" as SipColorMode, label: "系统" },
                { id: "light" as SipColorMode, label: "浅" },
                { id: "dark" as SipColorMode, label: "深" },
              ]}
            >
              {(m) => (
                <View
                  onPress={() => void setAppColorMode(m().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    activeColorMode() === m().id
                      ? "rounded px-2 py-0.5 bg-background border border-border"
                      : "rounded px-2 py-0.5 border border-transparent hover:bg-accent"
                  }
                >
                  <Text class="text-[10.5px] text-foreground">{m().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </View>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={SIP_THEMES}>
            {(t) => {
              const active = () => activeThemeId() === t().id;
              return (
                <View
                  onPress={() => void setAppTheme(t().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "flex-row items-center gap-1 rounded-md border border-sip-dot/30 bg-card px-2 py-1 active:opacity-75"
                      : "flex-row items-center gap-1 rounded-md border border-border bg-background hover:bg-secondary px-2 py-1 active:opacity-75"
                  }
                >
                  <View
                    class="w-2 h-2 rounded-full"
                    style={{ backgroundColor: t()[colorScheme()].accentDot }}
                  />
                  <Text
                    class={
                      active()
                        ? "text-[11px] font-medium text-foreground"
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {t().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
      <FontChipStrip
        title={p.english ? "中文字体" : "阅读字体"}
        modalTitle={p.title || "阅读字体"}
        compact={true}
        value={() => p.type().fontFamily}
        onChange={(fontFamily) => void p.onType({ fontFamily })}
        onBeforeOpenModal={p.onBeforeOpenFontPicker}
      />

      <If when={Boolean(p.english && p.onEnglish)}>
        <View class="gap-2.5">
          <EnglishFontChipStrip
            title="英文字体"
            scope="global"
            compact={true}
            collapsible={true}
            value={() => p.english!().englishFontFamily ?? ""}
            onChange={(englishFontFamily) => void p.onEnglish!({ englishFontFamily })}
            onBeforeOpenModal={p.onBeforeOpenFontPicker}
          />
          <View class="flex-row items-center justify-between">
            <Text class="text-[11px] font-medium text-muted-foreground">英文字号偏移</Text>
            <EnglishSizeOffsetControl
              compact={true}
              testIDPrefix="aa-en-offset"
              value={() => p.english!().englishFontSizeOffset ?? 0}
              onChange={(englishFontSizeOffset) =>
                void p.onEnglish!({ englishFontSizeOffset })
              }
            />
          </View>
        </View>
      </If>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">字号</Text>
        <View class="flex-row items-center gap-2">
          <View
            onPress={() => void p.onType({ fontSize: Math.max(14, p.type().fontSize - 1) })}
            role="button"
            style={{ cursor: p.type().fontSize <= 14 ? "not-allowed" : "pointer" }}
            class={
              p.type().fontSize <= 14
                ? "rounded-md border border-border px-2.5 py-0.5 items-center justify-center opacity-40"
                : "rounded-md border border-border px-2.5 py-0.5 items-center justify-center hover:bg-accent active:opacity-75"
            }
          >
            <Text class="text-[12px] font-medium text-foreground">A-</Text>
          </View>
          <Text class="text-[12px] font-mono text-foreground" style={{ fontVariant: ["tabular-nums"] }}>
            {p.type().fontSize}px
          </Text>
          <View
            onPress={() => void p.onType({ fontSize: Math.min(26, p.type().fontSize + 1) })}
            role="button"
            style={{ cursor: p.type().fontSize >= 26 ? "not-allowed" : "pointer" }}
            class={
              p.type().fontSize >= 26
                ? "rounded-md border border-border px-2.5 py-0.5 items-center justify-center opacity-40"
                : "rounded-md border border-border px-2.5 py-0.5 items-center justify-center hover:bg-accent active:opacity-75"
            }
          >
            <Text class="text-[12px] font-medium text-foreground">A+</Text>
          </View>
        </View>
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">行距</Text>
        <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
          <Each
            of={[
              { v: 1.65, label: "紧凑" },
              { v: 1.85, label: "舒适" },
              { v: 2.1, label: "宽松" },
            ]}
          >
            {(lh) => (
              <View
                onPress={() => void p.onType({ lineHeight: lh().v })}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  Math.abs(p.type().lineHeight - lh().v) < 0.05
                    ? "rounded-md bg-background shadow-xs px-2.5 py-0.5 items-center justify-center"
                    : "rounded-md px-2.5 py-0.5 items-center justify-center hover:bg-background/50 active:opacity-75"
                }
              >
                <Text
                  class={
                    Math.abs(p.type().lineHeight - lh().v) < 0.05
                      ? "text-[11px] font-medium text-foreground"
                      : "text-[11px] font-medium text-muted-foreground"
                  }
                >
                  {lh().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">段距</Text>
        <SipSegmentedControl<string>
          size="xs"
          options={[
            { id: "0.65", label: "紧凑" },
            { id: "1", label: "适中" },
            { id: "1.45", label: "宽裕" },
          ]}
          value={() => {
            const v = p.spacing().articleParaSpacing;
            return v < 0.82 ? "0.65" : v > 1.22 ? "1.45" : "1";
          }}
          onChange={(id) => void p.onSpacing({ articleParaSpacing: Number(id) })}
        />
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">字距</Text>
        <SipSegmentedControl<string>
          size="xs"
          options={[
            { id: "0", label: "标准" },
            { id: "0.4", label: "微松" },
            { id: "0.9", label: "舒展" },
          ]}
          value={() => {
            const v = p.spacing().articleLetterSpacing;
            return v < 0.2 ? "0" : v > 0.65 ? "0.9" : "0.4";
          }}
          onChange={(id) => void p.onSpacing({ articleLetterSpacing: Number(id) })}
        />
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">纸面</Text>
        <SipSegmentedControl<"default" | "paper" | "mist">
          size="xs"
          options={[
            { id: "default", label: "纯白" },
            { id: "paper", label: "暖纸" },
            { id: "mist", label: "浅灰" },
          ]}
          value={() => p.spacing().articlePaper}
          onChange={(articlePaper) => void p.onSpacing({ articlePaper })}
        />
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-[11px] font-medium text-muted-foreground">版心宽度</Text>
        <SipSegmentedControl<string>
          size="xs"
          options={[
            { id: "620", label: "窄" },
            { id: "740", label: "标准" },
            { id: "860", label: "宽" },
          ]}
          value={() => String(p.type().maxWidth)}
          onChange={(id) => void p.onType({ maxWidth: Number(id) })}
        />
      </View>

      <If when={Boolean(p.bilingual && p.onBilingual)}>
        <View class="pt-2.5 mt-0.5 border-t border-border gap-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-[11px] font-medium text-muted-foreground">双语顺序</Text>
            <SipSegmentedControl<BilingualOrder>
              size="xs"
              options={[
                { id: "orig-first", label: "原文在上", testID: "aa-bilingual-order-orig-first" },
                { id: "zh-first", label: "中文在上", testID: "aa-bilingual-order-zh-first" },
              ]}
              value={() => p.bilingual!().bilingualOrder ?? "orig-first"}
              onChange={(bilingualOrder) => void p.onBilingual!({ bilingualOrder })}
            />
          </View>

          <View class="flex-row items-center justify-between">
            <Text class="text-[11px] font-medium text-muted-foreground">译文样式</Text>
            <SipSegmentedControl<BilingualStyle>
              size="xs"
              options={[
                { id: "subtle", label: "纯排", testID: "aa-bilingual-style-subtle" },
                { id: "tint", label: "批注", testID: "aa-bilingual-style-tint" },
                { id: "paper", label: "微底", testID: "aa-bilingual-style-paper" },
                { id: "blur", label: "遮罩", testID: "aa-bilingual-style-blur" },
              ]}
              value={() => p.bilingual!().bilingualStyle ?? "subtle"}
              onChange={(bilingualStyle) => void p.onBilingual!({ bilingualStyle })}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
