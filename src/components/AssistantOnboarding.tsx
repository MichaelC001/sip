/**
 * [INPUT]: AssistantPersonaPicker 提供三位助理预览和各自草稿。assistant 保存选择与头像。
 * [OUTPUT]: 初次打开即可开始阅读。只保存当前选中的名字。展开后可切换全部预设。
 * [POS]: 助理对话页首访卡。选择在开始阅读时生效。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, View } from "nsh";
import { Input } from "nsh/base";
import {
  activeAssistantPersona, assistantAvatarGenerating, assistantConfig,
  generateCustomAssistantAvatar, updateAssistantConfig,
} from "../store/assistant";
import { notify } from "../store/appStore";
import { findAssistantPreset } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { AssistantPersonaPicker, createPersonaDrafts } from "./AssistantPersonaPicker";
import { ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";

export function AssistantOnboarding(props: { compact: () => boolean }) {
  const selected = signal(findAssistantPreset(assistantConfig().activePersonaId).id);
  const expanded = signal(false);
  const fields = createPersonaDrafts(selected);
  const saving = signal(false);

  async function start() {
    if (saving()) return;
    saving.set(true);
    try {
      const id = selected();
      const ok = await updateAssistantConfig({
        onboarded: true, activePersonaId: id,
        personaOverride: { id, name: fields.name().trim() || findAssistantPreset(id).defaultName },
      });
      if (ok) notify(t("assistant.partnerStarted", { name: activeAssistantPersona().name }));
    } finally {
      saving.set(false);
    }
  }

  return (
    <View class="w-full" style={{ maxWidth: 800 }}>
      <View testID="assistant-onboarding-card"
        class={`rounded-2xl border border-border bg-card ${props.compact() ? "p-3 gap-3" : "p-5 gap-4"}`}>
        <AssistantPersonaPicker onboarding selected={selected} expanded={expanded}
          onSelect={id => { if (!saving()) selected.set(id); }} onToggle={() => expanded.update(open => !open)} />
        <View class="gap-2">
          <View class="flex-row items-center gap-2">
            <Input testID="onboard-name-input" accessibilityLabel={t("assistant.namePartner")}
              value={fields.name()} onChange={e => fields.edit({ name: e.value })}
              placeholder={t("assistant.namePartner")} selectTextOnFocus readonly={saving()}
              class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground" />
            <SipButton testID="onboard-confirm-btn" label={() => t("assistant.startReading")}
              size="sm" variant="primary" loading={saving} onPress={start} />
          </View>
          <View class="flex-row items-center gap-2">
            <Input testID="onboard-avatar-prompt-input" accessibilityLabel={t("assistant.avatarIdea")}
              value={fields.prompt()} onChange={e => fields.edit({ prompt: e.value })}
              placeholder={t("assistant.avatarIdea")}
              class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground" />
            <If when={Boolean(fields.prompt().trim())}>
              <SipButton testID="onboard-avatar-ai-btn" label={() => t("assistant.avatarMake")}
                loadingLabel={t("assistant.avatarMaking")} size="sm" icon={ImageIcon} variant="secondary"
                loading={assistantAvatarGenerating} onPress={() => generateCustomAssistantAvatar(fields.prompt(), selected())} />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
