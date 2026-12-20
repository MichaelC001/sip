/**
 * [INPUT]: briefingVideo 提供日报偏好。制片页保留音色和片尾的输入草稿。
 * [OUTPUT]: BriefingVideoDefaults 展开每日预设、字幕、音色、片尾和预制选项。
 * [POS]: 日报默认风格与手动制片的单次选择分开。输入草稿由制片页在提交时保存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { type Signal, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { briefingVideoPrefs, saveBriefingVideoPrefs } from "../store/briefingVideo";
import { BRIEFING_STYLES } from "./BriefingVideoStyles";
import { Check, ChevronDown, ChevronUp, Ico, SlidersHorizontal } from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function BriefingVideoDefaults(props: {
  voiceInput: Signal<string>;
  hostInput: Signal<string>;
  sloganInput: Signal<string>;
}) {
  const { voiceInput, hostInput, sloganInput } = props;
  const advancedOpen = signal(false);
  return (
    <View class="rounded-xl border border-border/80 bg-secondary/15 overflow-hidden">
      <View
        role="button"
        testID="briefing-video-defaults"
        onPress={() => advancedOpen.set(!advancedOpen())}
        style={{ cursor: "pointer" }}
        class="flex-row items-center justify-between px-3 py-2.5 hover:bg-secondary/40 active:opacity-75"
      >
        <View class="flex-row items-center gap-2">
          <Ico icon={SlidersHorizontal} size={12.5} class="text-muted-foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">
            默认风格、音色、片尾名片与每日自动预制
          </Text>
        </View>
        <Ico
          icon={advancedOpen() ? ChevronUp : ChevronDown}
          size={13}
          class="text-muted-foreground"
        />
      </View>

      <If when={advancedOpen()}>
        <View class="gap-3 px-3 pb-3 pt-1 border-t border-border/60">
          {/* 日报默认风格 */}
          <View class="gap-1.5">
            <Text class="text-[11px] text-muted-foreground">日报默认风格（含每日自动预制）</Text>
            <View class="flex-row gap-1.5">
              {BRIEFING_STYLES.map((st) => {
                const active = () => briefingVideoPrefs().visualStyle === st.id;
                return (
                  <View
                    role="button"
                    tooltip={<SipTooltip label={st.desc} />}
                    testID={"briefing-default-" + st.id}
                    accessibilityLabel={st.label}
                    accessibilityState={{ selected: active() }}
                    onPress={() => saveBriefingVideoPrefs({ visualStyle: st.id })}
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "flex-1 rounded-lg border border-primary bg-primary/10 px-2 py-1.5 items-center"
                        : "flex-1 rounded-lg border border-border bg-card px-2 py-1.5 items-center hover:bg-secondary active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] font-medium text-foreground">
                      {st.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          {/* 字幕、图源与音色 */}
          <View class="flex-row items-center gap-2 flex-wrap">
            <SipButton
              size="xs"
              variant={briefingVideoPrefs().showSubtitles ? "primary" : "secondary"}
              label={() => (briefingVideoPrefs().showSubtitles ? "字幕已开" : "隐藏字幕")}
              onPress={() =>
                saveBriefingVideoPrefs({
                  showSubtitles: !briefingVideoPrefs().showSubtitles,
                })
              }
            />
            <SipButton
              size="xs"
              variant={briefingVideoPrefs().bilingualSubtitles ? "primary" : "secondary"}
              label={() => (briefingVideoPrefs().bilingualSubtitles ? "双语字幕" : "单语字幕")}
              onPress={() =>
                saveBriefingVideoPrefs({
                  bilingualSubtitles: !briefingVideoPrefs().bilingualSubtitles,
                  showSubtitles: true,
                })
              }
            />
            <SipButton
              size="xs"
              variant={briefingVideoPrefs().showSourceBadge ? "primary" : "secondary"}
              label={() => (briefingVideoPrefs().showSourceBadge ? "显示图源角标" : "隐藏图源角标")}
              onPress={() =>
                saveBriefingVideoPrefs({
                  showSourceBadge: !briefingVideoPrefs().showSourceBadge,
                })
              }
            />
          </View>

          <View class="gap-1">
            <Text class="text-[11px] text-muted-foreground">
              主播音色（留空默认跟随早报 TTS 设置）
            </Text>
            <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
              <Input
                value={voiceInput()}
                onChange={(e) => voiceInput.set(e.value)}
                placeholder="留空自动匹配，如 zh-CN-YunxiNeural"
                class="text-[11.5px] text-foreground"
              />
            </View>
          </View>

          {/* 片尾名片 */}
          <View class="rounded-lg border border-border/70 bg-card p-2.5 gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11.5px] font-medium text-foreground">
                主理人片尾名片
              </Text>
              <SipButton
                size="xs"
                variant={briefingVideoPrefs().brandOutro.enabled ? "primary" : "secondary"}
                label={() => (briefingVideoPrefs().brandOutro.enabled ? "已开启" : "未开启")}
                onPress={() =>
                  saveBriefingVideoPrefs({
                    brandOutro: {
                      ...briefingVideoPrefs().brandOutro,
                      enabled: !briefingVideoPrefs().brandOutro.enabled,
                    },
                  })
                }
              />
            </View>
            <If when={briefingVideoPrefs().brandOutro.enabled}>
              <View class="gap-1.5">
                <View class="flex-row gap-2">
                  <View class="flex-1 rounded-md border border-border bg-background px-2 py-1">
                    <Input
                      value={hostInput()}
                      onChange={(e) => hostInput.set(e.value)}
                      placeholder="你的昵称 / 栏目名"
                      class="text-[11px] text-foreground"
                    />
                  </View>
                  <View class="flex-2 rounded-md border border-border bg-background px-2 py-1" style={{ flex: 2 }}>
                    <Input
                      value={sloganInput()}
                      onChange={(e) => sloganInput.set(e.value)}
                      placeholder="片尾口号，如：每天几分钟读懂世界"
                      class="text-[11px] text-foreground"
                    />
                  </View>
                </View>
                <View
                  role="button"
                  onPress={() =>
                    saveBriefingVideoPrefs({
                      brandOutro: {
                        ...briefingVideoPrefs().brandOutro,
                        showSipColophon: !briefingVideoPrefs().brandOutro.showSipColophon,
                      },
                    })
                  }
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 py-0.5"
                >
                  <View
                    class={
                      briefingVideoPrefs().brandOutro.showSipColophon
                        ? "w-3.5 h-3.5 items-center justify-center rounded border border-primary bg-primary"
                        : "w-3.5 h-3.5 rounded border border-border bg-background"
                    }
                  >
                    <If when={briefingVideoPrefs().brandOutro.showSipColophon}>
                      <Ico icon={Check} size={9.5} class="text-primary-foreground" />
                    </If>
                  </View>
                  <Text class="text-[10.5px] text-muted-foreground">
                    片尾柔和标注「由 Sip 细品编排」（替代强制水印）
                  </Text>
                </View>
              </View>
            </If>
          </View>

          {/* 每日预制 */}
          <View
            role="button"
            onPress={() =>
              saveBriefingVideoPrefs({
                autoPrebuildDaily: !briefingVideoPrefs().autoPrebuildDaily,
              })
            }
            style={{ cursor: "pointer" }}
            class="flex-row items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 hover:bg-secondary/40 active:opacity-75"
          >
            <View class="flex-1 min-w-0">
              <Text class="text-[11.5px] font-medium text-foreground">
                每日简报就绪后自动预制成片
              </Text>
              <Text class="text-[10px] text-muted-foreground">
                每天仅自动生成一次，调整顺序不会重复生成
              </Text>
            </View>
            <View
              class={
                briefingVideoPrefs().autoPrebuildDaily
                  ? "rounded-full bg-primary px-2.5 py-0.5"
                  : "rounded-full bg-secondary px-2.5 py-0.5"
              }
            >
              <Text
                class={
                  briefingVideoPrefs().autoPrebuildDaily
                    ? "text-[10.5px] font-medium text-primary-foreground"
                    : "text-[10.5px] text-muted-foreground"
                }
              >
                {briefingVideoPrefs().autoPrebuildDaily ? "已开启" : "已关闭"}
              </Text>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
