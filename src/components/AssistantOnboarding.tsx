/**
 * [INPUT]: 助理预设、昵称草稿及头像生成接口。
 * [OUTPUT]: 保存首访选择并开启已有的学习助理。
 * [POS]: 对话页的首访卡片。聊天和建议独立于首访设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { activeAssistantPersona, assistantAvatarGenerating, assistantConfig, assistantPresets, generateCustomAssistantAvatar, updateAssistantConfig } from "../store/assistant";
import { notify } from "../store/appStore";
import type { AssistantPreset } from "../types";
import { findAssistantPreset, resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";

function chunkRows<T>(items: readonly T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(items.slice(i, i + cols));
  }
  return rows;
}

export function AssistantOnboarding(props: { compact: () => boolean }) {
  const obPersonaId = signal(assistantConfig().activePersonaId || "shiba-editor");
  const obName = signal(findAssistantPreset(obPersonaId()).defaultName);
  const obAvatarPrompt = signal("");
  const obSaving = signal(false);
  const cols = computed(() => (props.compact() ? 2 : 3));
  const presetRows = computed(() => chunkRows(assistantPresets(), cols()));

  function renderPresetCard(preset: AssistantPreset) {
    const selected = () => obPersonaId() === preset.id;
    return (
      <View
        testID={`onboard-preset-${preset.id}`}
        onPress={() => {
          obPersonaId.set(preset.id);
          obName.set(preset.defaultName);
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          selected()
            ? "relative flex-1 min-w-0 rounded-xl border border-sip-dot/60 bg-sip-dot/[0.06] px-3 py-3 items-center gap-2"
            : "relative flex-1 min-w-0 rounded-xl border border-border bg-background hover:bg-accent/50 px-3 py-3 items-center gap-2 active:opacity-80"
        }
      >
        <View
          style={{
            position: "absolute",
            top: 7,
            right: 7,
            width: 17,
            height: 17,
            opacity: selected() ? 1 : 0,
          }}
          class="rounded-full bg-sip-dot/15 items-center justify-center"
        >
          <Ico icon={Check} size={10.5} class={SIP_ACCENT.text} />
        </View>
        <View
          style={{ width: 46, height: 46, flexShrink: 0 }}
          class="rounded-full overflow-hidden border border-border/70 bg-muted"
        >
          <Image
            src={resolveAssistantAvatarSource(preset.avatar)}
            style={{ width: 46, height: 46 }}
            class="object-cover"
          />
        </View>
        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[13px] font-semibold text-foreground text-center line-clamp-1">
            {preset.defaultName}
          </Text>
          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center">
            {preset.tag}
          </Text>
        </View>
      </View>
    );
  }

  async function completeOnboarding() {
    if (obSaving()) return;
    obSaving.set(true);
    try {
      const targetId = obPersonaId();
      const ok = await updateAssistantConfig({
        onboarded: true,
        activePersonaId: targetId,
        personaOverride: {
          id: targetId,
          name: obName().trim() || findAssistantPreset(targetId).defaultName,
        },
      });
      if (ok) notify(`已启用「${activeAssistantPersona().name}」`);
    } finally {
      obSaving.set(false);
    }
  }

  return (
    <View class="w-full" style={{ maxWidth: 800 }}>
      <View
        testID="assistant-onboarding-card"
        class="rounded-2xl border border-border bg-card p-5 gap-4"
      >
        <View class="gap-1">
          <Text class="text-[16px] font-semibold text-foreground">
            {t("assistant.onboardTitle")}
          </Text>
          <Text class="text-[12.5px] text-muted-foreground">
            {t("assistant.onboardSubtitle")}
          </Text>
        </View>

        <View class="gap-2.5">
          {presetRows().map((row) => (
            <View class="flex-row gap-2.5">
              {row.map((preset) => renderPresetCard(preset))}
              {row.length < cols()
                ? Array.from({ length: cols() - row.length }).map(() => (
                    <View class="flex-1 min-w-0" />
                  ))
                : null}
            </View>
          ))}
        </View>

        <View class="flex-row flex-wrap items-center gap-2 pt-2 border-t border-border">
          <Input
            testID="onboard-name-input"
            value={obName()}
            onChange={(e) => obName.set(e.value)}
            placeholder={t("assistant.namePartner")}
            style={{ width: 160 }}
            class="h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
          />
          <Input
            value={obAvatarPrompt()}
            onChange={(e) => obAvatarPrompt.set(e.value)}
            placeholder={t("assistant.avatarIdea")}
            class="flex-1 min-w-[180px] h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
          />
          <If when={Boolean(obAvatarPrompt().trim())}>
            <SipButton
              label={t("assistant.avatarMake")}
              loadingLabel="生成中…"
              size="sm"
              icon={ImageIcon}
              variant="secondary"
              loading={() => assistantAvatarGenerating()}
              onPress={() => void generateCustomAssistantAvatar(obAvatarPrompt(), obPersonaId())}
            />
          </If>
          <SipButton
            testID="onboard-confirm-btn"
            label={t("assistant.startReading")}
            size="sm"
            variant="primary"
            loading={() => obSaving()}
            onPress={() => void completeOnboarding()}
          />
        </View>
      </View>
    </View>
  );
}
