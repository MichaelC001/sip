/**
 * [INPUT]: AssistantPersonaPicker 提供候选与编辑草稿。assistant 保存名字、头像与切换结果。
 * [OUTPUT]: 切换助理时保留当前窗口内的输入。完成时保存当前助理的新名字。关闭后重置展示范围。
 * [POS]: 学习助理与侧栏共用对话框。不重建对话或阅读记忆。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  activeAssistantPersona, assistantAvatarGenerating, assistantConfig, assistantPersonaModalOpen,
  generateCustomAssistantAvatar, pickLocalAssistantAvatar, switchAssistantPersona, updateAssistantConfig,
} from "../store/assistant";
import { findAssistantPreset, resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { t } from "../utils/i18n";
import { AssistantPersonaPicker, createPersonaDrafts } from "./AssistantPersonaPicker";
import { FolderOpen, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function AssistantPersonaModal() {
  const activeId = () => assistantConfig().activePersonaId;
  const preset = () => findAssistantPreset(activeId());
  const fields = createPersonaDrafts(activeId);
  const expanded = signal(false);
  const saving = signal(false);
  const dirty = () => fields.name().trim() !== fields.savedName();
  const compact = signal(false);

  function close() {
    assistantPersonaModalOpen.set(false);
    expanded.set(false);
    fields.reset();
  }

  async function saveName() {
    if (saving()) return false;
    if (!dirty()) return true;
    const id = activeId();
    const value = fields.name();
    saving.set(true);
    try {
      const ok = await updateAssistantConfig({
        onboarded: true, personaOverride: { id, name: value.trim() || preset().defaultName },
      });
      if (ok) fields.saved(id, value);
      return ok;
    } finally {
      saving.set(false);
    }
  }

  return (
    <SipDialog
      open={assistantPersonaModalOpen} onClose={close} autoFocus={false}
      title={() => t("assistant.partnerEdit")} subtitle={() => t("assistant.partnerShared")}
      closeLabel={t("assistant.partnerDismiss")}
      width={620} maxHeight="88%" bodyClass="min-h-0 shrink"
      footerLeft={
        <View style={{ maxWidth: compact() ? 155 : 340 }}>
          <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
            {t("assistant.partnerOnDuty", { name: activeAssistantPersona().name })}
          </Text>
        </View>
      }
      footerRight={
        <SipButton testID="persona-done-btn" label={() => t("assistant.partnerDone")}
          size="sm" variant="secondary" disabled={saving} onPress={async () => {
            if (await saveName()) close();
          }} />
      }
    >
      <Scroll testID="persona-scroll" smoothWheel style={{ maxHeight: 540, flexShrink: 1 }}
        onLayout={e => compact.set(e.bounds.size.width < 490)}
        contentClass={compact() ? "px-3 py-3 gap-3" : "px-5 py-4 gap-4"}>
        <AssistantPersonaPicker selected={activeId} expanded={expanded}
          onSelect={id => { if (id !== activeId() || !assistantConfig().onboarded) void switchAssistantPersona(id); }}
          onToggle={() => expanded.update(open => !open)} />
        <View class="pt-3 border-t border-border gap-3">
          <View class="flex-row items-center gap-3">
            <View class="rounded-full overflow-hidden border border-border/80 bg-muted"
              style={{ width: 48, height: 48, flexShrink: 0 }}>
              <Image src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                  style={{ width: 48, height: 48 }} class="object-cover" />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{activeAssistantPersona().name}</Text>
              <Text class="text-[12px] leading-[18px] text-muted-foreground">{preset().greeting}</Text>
            </View>
          </View>
          <View class="gap-1.5">
            <Text class="text-[12px] font-medium text-foreground">{t("assistant.partnerSavedName")}</Text>
            <View class="flex-row items-center gap-2">
              <Input testID="persona-name-input" accessibilityLabel={t("assistant.namePartner")}
                value={fields.name()} onChange={e => fields.edit({ name: e.value })}
                placeholder={preset().defaultName} selectTextOnFocus
                class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground" />
              <SipButton testID="persona-name-save-btn" label={() => t("assistant.partnerSave")}
                size="sm" variant="secondary" disabled={() => !dirty()} loading={saving} onPress={saveName} />
            </View>
          </View>
          <View class="gap-1.5">
            <Text class="text-[12px] font-medium text-foreground">{t("assistant.partnerAvatar")}</Text>
            <View class={compact() ? "gap-2" : "flex-row items-center gap-2"}>
              <Input testID="persona-avatar-prompt-input" accessibilityLabel={t("assistant.avatarIdea")}
                value={fields.prompt()} onChange={e => fields.edit({ prompt: e.value })}
                placeholder={t("assistant.avatarIdea")}
                class={`${compact() ? "w-full" : "flex-1 min-w-0"} h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground`} />
              <View class="flex-row items-center flex-wrap gap-2">
                <SipButton testID="persona-avatar-ai-btn" label={() => t("assistant.avatarMake")}
                  loadingLabel={t("assistant.avatarMaking")} size="sm" icon={ImageIcon} variant="primary"
                  loading={assistantAvatarGenerating} disabled={() => !fields.prompt().trim()}
                  onPress={() => generateCustomAssistantAvatar(fields.prompt(), activeId())} />
                <SipButton testID="persona-avatar-pick-btn" label={() => t("assistant.partnerFile")}
                  size="sm" icon={FolderOpen} variant="secondary" onPress={() => pickLocalAssistantAvatar(activeId())} />
              </View>
            </View>
          </View>
        </View>
      </Scroll>
    </SipDialog>
  );
}
