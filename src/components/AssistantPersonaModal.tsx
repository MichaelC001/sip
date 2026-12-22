/**
 * [INPUT]: depends on nsh (effect, Image, Scroll, signal, Text, View), Input from "nsh/base", assistant store, assistantPersonas, SipDialog, SipButton, Icons
 * [OUTPUT]: exports AssistantPersonaModal for hot-swapping between the 6 built-in personas (柴主编/橘博士/狐台长/夜航/卡皮巴拉/发条), renaming, AI avatar generation via Codex/image_gen, and local image upload
 * [POS]: Overlay modal opened from LearningAssistantView header or Sidebar context menu
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  assistantAvatarGenerating,
  assistantConfig,
  assistantPersonaModalOpen,
  assistantPresets,
  generateCustomAssistantAvatar,
  pickLocalAssistantAvatar,
  switchAssistantPersona,
  updateAssistantConfig,
} from "../store/assistant";
import {
  findAssistantPreset,
  resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, FolderOpen, Ico, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog, SipDialogFooter } from "./SipDialog";

export function AssistantPersonaModal() {
  const customName = signal("");
  const customAvatarPrompt = signal("");
  const savingName = signal(false);

  effect(() => {
    if (!assistantPersonaModalOpen()) return;
    const cfg = assistantConfig();
    const preset = findAssistantPreset(cfg.activePersonaId);
    const ov = cfg.personas?.[preset.id];
    customName.set(ov?.name?.trim() || preset.defaultName);
  });

  const activeId = () => assistantConfig().activePersonaId;
  const activePreset = () => findAssistantPreset(activeId());
  const activeAvatar = () =>
    assistantConfig().personas?.[activeId()]?.avatar?.trim() || activePreset().avatar;

  async function saveCustomName() {
    if (savingName()) return;
    savingName.set(true);
    try {
      await updateAssistantConfig({
        onboarded: true,
        personaOverride: {
          id: activeId(),
          name: customName().trim(),
        },
      });
    } finally {
      savingName.set(false);
    }
  }

  return (
    <SipDialog
      open={() => assistantPersonaModalOpen()}
      onClose={() => assistantPersonaModalOpen.set(false)}
      title="学习助理形象与性格"
      subtitle="6 位助理共用同一套阅读记忆与对话流，切换后立即生效"
      size="lg"
    >
      <Scroll smoothWheel style={{ maxHeight: 500 }} contentClass="p-5 gap-5">
        {/* 6 Preset Personas Grid */}
        <View class="gap-2">
          <Text class="text-[12px] font-medium text-muted-foreground">
            选择当前值班助理
          </Text>
          <View class="flex-row flex-wrap gap-2.5">
            {assistantPresets().map((preset) => {
              const isSelected = () => activeId() === preset.id;
              const displayName = () =>
                assistantConfig().personas?.[preset.id]?.name?.trim() || preset.defaultName;
              const displayAvatar = () =>
                assistantConfig().personas?.[preset.id]?.avatar?.trim() || preset.avatar;
              return (
                <View
                  testID={`persona-card-${preset.id}`}
                  onPress={() => void switchAssistantPersona(preset.id)}
                  role="button"
                  accessibilityLabel={`切换为 ${displayName()}`}
                  accessibilityState={{ selected: isSelected() }}
                  style={{ cursor: "pointer", width: "31.5%", minWidth: 165 }}
                  class={
                    isSelected()
                      ? "rounded-xl border border-sip-dot bg-sip-dot/[0.06] p-3 flex-row items-center gap-2.5"
                      : "rounded-xl border border-border bg-card hover:bg-accent/50 p-3 flex-row items-center gap-2.5 active:opacity-80"
                  }
                >
                  <View
                    style={{ width: 44, height: 44, flexShrink: 0 }}
                    class="rounded-full overflow-hidden border border-border/70 bg-muted"
                  >
                    <Image
                      src={resolveAssistantAvatarSource(displayAvatar())}
                      style={{ width: 44, height: 44 }}
                      class="object-cover"
                    />
                  </View>
                  <View class="flex-1 min-w-0 gap-0.5">
                    <View class="flex-row items-center gap-1">
                      <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                        {displayName()}
                      </Text>
                      <If when={isSelected()}>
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
        </View>

        {/* Rename & Avatar Customization */}
        <View class="rounded-xl border border-border bg-secondary/40 p-4 gap-4">
          <View class="flex-row items-center gap-3">
            <View
              style={{ width: 56, height: 56, flexShrink: 0 }}
              class="rounded-full overflow-hidden border border-border bg-card"
            >
              <Image
                src={resolveAssistantAvatarSource(activeAvatar())}
                style={{ width: 56, height: 56 }}
                class="object-cover"
              />
            </View>
            <View class="flex-1 min-w-0 gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                自定义名字
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="persona-name-input"
                  value={customName()}
                  onChange={(e) => customName.set(e.value)}
                  placeholder={activePreset().defaultName}
                  class="flex-1 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
                <SipButton
                  testID="persona-name-save-btn"
                  label="保存名字"
                  size="sm"
                  variant="secondary"
                  loading={() => savingName()}
                  onPress={() => void saveCustomName()}
                />
              </View>
            </View>
          </View>

          <View class="gap-2 pt-3 border-t border-border">
            <Text class="text-[12px] font-medium text-foreground">
              换头像（AI 生成或本地选择）
            </Text>
            <View class="flex-row items-center gap-2">
              <Input
                testID="persona-avatar-prompt-input"
                value={customAvatarPrompt()}
                onChange={(e) => customAvatarPrompt.set(e.value)}
                placeholder="描述想要的头像，如：戴草帽看书的小熊猫"
                class="flex-1 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
              />
              <SipButton
                testID="persona-avatar-ai-btn"
                label="AI 生成头像"
                loadingLabel="生成中…"
                size="sm"
                icon={ImageIcon}
                variant="primary"
                loading={() => assistantAvatarGenerating()}
                onPress={() => {
                  const p = customAvatarPrompt().trim();
                  if (p) void generateCustomAssistantAvatar(p, activeId());
                }}
              />
              <SipButton
                testID="persona-avatar-pick-btn"
                label="本地图片…"
                size="sm"
                icon={FolderOpen}
                variant="secondary"
                onPress={() => void pickLocalAssistantAvatar(activeId())}
              />
            </View>
          </View>
        </View>
      </Scroll>

      <SipDialogFooter
        right={
          <SipButton
            label="完成"
            size="sm"
            variant="secondary"
            onPress={() => assistantPersonaModalOpen.set(false)}
          />
        }
      />
    </SipDialog>
  );
}
