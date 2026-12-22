/**
 * [INPUT]: 助理预设、昵称草稿及头像生成接口。
 * [OUTPUT]: 保存首访选择并开启已有的学习助理。
 * [POS]: 对话页的首访卡片。聊天和建议独立于首访设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { activeAssistantPersona, assistantAvatarGenerating, assistantConfig, assistantPresets, generateCustomAssistantAvatar, updateAssistantConfig } from "../store/assistant";
import { notify } from "../store/appStore";
import { findAssistantPreset, resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";

export function AssistantOnboarding(props: { compact: () => boolean }) {
  const obPersonaId = signal(assistantConfig().activePersonaId || "shiba-editor");
  const obName = signal(findAssistantPreset(obPersonaId()).defaultName);
  const obAvatarPrompt = signal("");
  const obSaving = signal(false);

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

        <View class="flex-row flex-wrap gap-2.5">
          {assistantPresets().map((preset) => {
            const selected = () => obPersonaId() === preset.id;
            return (
              <View
                testID={`onboard-preset-${preset.id}`}
                onPress={() => {
                  obPersonaId.set(preset.id);
                  obName.set(preset.defaultName);
                }}
                role="button"
                style={{ cursor: "pointer", width: props.compact() ? "48%" : "31.5%", minWidth: 120 }}
                class={
                  selected()
                    ? "rounded-xl border border-sip-dot bg-sip-dot/[0.06] p-3 flex-row items-center gap-2.5"
                    : "rounded-xl border border-border bg-background hover:bg-accent/50 p-3 flex-row items-center gap-2.5 active:opacity-80"
                }
              >
                <View
                  style={{ width: 42, height: 42, flexShrink: 0 }}
                  class="rounded-full overflow-hidden border border-border/70 bg-muted"
                >
                  <Image
                    src={resolveAssistantAvatarSource(preset.avatar)}
                    style={{ width: 42, height: 42 }}
                    class="object-cover"
                  />
                </View>
                <View class="flex-1 min-w-0 gap-0.5">
                  <View class="flex-row items-center gap-1">
                    <Text class="text-[13px] font-semibold text-foreground">
                      {preset.defaultName}
                    </Text>
                    <If when={selected()}>
                      <Ico icon={Check} size={12} class={SIP_ACCENT.text} />
                    </If>
                  </View>
                  <Text class="text-[11px] text-muted-foreground line-clamp-1">
                    {preset.tag}
                  </Text>
                </View>
              </View>
            );
          })}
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
