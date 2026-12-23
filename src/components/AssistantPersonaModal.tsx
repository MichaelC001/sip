/**
 * [INPUT]: depends on nsh (computed, effect, Image, Scroll, signal, Text, View), Input from "nsh/base", assistant store, assistantPersonas, SipDialog, SipButton, Icons
 * [OUTPUT]: exports AssistantPersonaModal for hot-swapping between the 9 built-in personas (defaults to a balanced 3-card row with 1-tap expand/collapse, zero tagline truncation, flush footer), renaming, AI avatar generation, and local image upload
 * [POS]: Overlay modal opened from LearningAssistantView header or Sidebar context menu
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, Scroll, signal, Text, View } from "nsh";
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
import type { AssistantPreset } from "../types";
import {
  findAssistantPreset,
  resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, ChevronDown, ChevronUp, FolderOpen, Ico, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

function chunkRows<T>(items: readonly T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(items.slice(i, i + cols));
  }
  return rows;
}

export function AssistantPersonaModal() {
  const customName = signal("");
  const customAvatarPrompt = signal("");
  const savingName = signal(false);
  const showAll = signal(false);

  let wasOpen = false;
  effect(() => {
    const isOpen = assistantPersonaModalOpen();
    if (!isOpen) {
      wasOpen = false;
      return;
    }
    const cfg = assistantConfig();
    const preset = findAssistantPreset(cfg.activePersonaId);
    const ov = cfg.personas?.[preset.id];
    customName.set(ov?.name?.trim() || preset.defaultName);
    if (!wasOpen) {
      wasOpen = true;
      showAll.set(false);
    }
  });

  const activeId = () => assistantConfig().activePersonaId;
  const activePreset = () => findAssistantPreset(activeId());
  const activeDisplayName = () =>
    assistantConfig().personas?.[activeId()]?.name?.trim() || activePreset().defaultName;
  const activeAvatar = () =>
    assistantConfig().personas?.[activeId()]?.avatar?.trim() || activePreset().avatar;

  const visiblePresets = computed<AssistantPreset[]>(() => {
    const all = assistantPresets();
    if (showAll() || all.length <= 3) return [...all];
    const curId = activeId();
    const curIdx = all.findIndex((p) => p.id === curId);
    if (curIdx >= 0 && curIdx < 3) {
      return all.slice(0, 3);
    }
    const cur = curIdx >= 0 ? all[curIdx]! : all[0]!;
    return [cur, ...all.filter((p) => p.id !== cur.id).slice(0, 2)];
  });

  const presetRows = computed(() => chunkRows(visiblePresets(), 3));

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

  function renderPersonaCard(preset: AssistantPreset) {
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
        style={{ cursor: "pointer" }}
        class={
          isSelected()
            ? "relative flex-1 min-w-0 rounded-xl border border-sip-dot/60 bg-sip-dot/[0.06] px-3 py-3.5 items-center gap-2"
            : "relative flex-1 min-w-0 rounded-xl border border-border bg-card hover:bg-accent/50 px-3 py-3.5 items-center gap-2 active:opacity-80"
        }
      >
        <View
          style={{
            position: "absolute",
            top: 8,
            right: 8,
            width: 18,
            height: 18,
            opacity: isSelected() ? 1 : 0,
          }}
          class="rounded-full bg-sip-dot/15 items-center justify-center"
        >
          <Ico icon={Check} size={11} class={SIP_ACCENT.text} />
        </View>

        <View
          style={{ width: 52, height: 52, flexShrink: 0 }}
          class="rounded-full overflow-hidden border border-border/70 bg-muted"
        >
          <Image
            src={resolveAssistantAvatarSource(displayAvatar())}
            style={{ width: 52, height: 52 }}
            class="object-cover"
          />
        </View>

        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[13.5px] font-semibold text-foreground text-center line-clamp-1">
            {displayName()}
          </Text>
          <Text class="text-[11px] leading-[15px] text-muted-foreground text-center">
            {preset.tag}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <SipDialog
      open={() => assistantPersonaModalOpen()}
      onClose={() => assistantPersonaModalOpen.set(false)}
      title="学习助理形象与性格"
      subtitle={() => `${assistantPresets().length} 位助理共用同一套阅读记忆与对话流，切换后立即生效`}
      width={620}
      maxHeight="88%"
      bodyClass="p-0"
      footerLeft={
        <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
          {`当前值班：${activeDisplayName()} · ${activePreset().tag}`}
        </Text>
      }
      footerRight={
        <SipButton
          label="完成"
          size="sm"
          variant="secondary"
          onPress={() => assistantPersonaModalOpen.set(false)}
        />
      }
    >
      <Scroll smoothWheel style={{ maxHeight: 540 }} contentClass="px-5 py-4 gap-5">
        {/* Persona Selector (3 balanced cards by default, expand to all 9) */}
        <View class="gap-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-medium text-muted-foreground">
              选择当前值班助理
            </Text>
            <If when={assistantPresets().length > 3}>
              <View
                testID="persona-toggle-all-btn"
                role="button"
                onPress={() => showAll.update((v) => !v)}
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[11.5px] font-medium text-foreground/80">
                  {showAll() ? "收起" : `展开全部 ${assistantPresets().length} 位`}
                </Text>
                <Ico
                  icon={showAll() ? ChevronUp : ChevronDown}
                  size={12.5}
                  class="text-muted-foreground"
                />
              </View>
            </If>
          </View>

          <View class="gap-2.5">
            {presetRows().map((row) => (
              <View class="flex-row gap-2.5">
                {row.map((preset) => renderPersonaCard(preset))}
                {row.length < 3
                  ? Array.from({ length: 3 - row.length }).map(() => (
                      <View class="flex-1 min-w-0" />
                    ))
                  : null}
              </View>
            ))}
          </View>
        </View>

        {/* Clean Hairline-Separated Customization Section */}
        <View class="pt-4 border-t border-border gap-4">
          <View class="flex-row items-center gap-3.5">
            <View
              style={{ width: 56, height: 56, flexShrink: 0 }}
              class="rounded-full overflow-hidden border border-border/80 bg-muted"
            >
              <Image
                src={resolveAssistantAvatarSource(activeAvatar())}
                style={{ width: 56, height: 56 }}
                class="object-cover"
              />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row items-center flex-wrap gap-2">
                <Text class="text-[14px] font-semibold text-foreground">
                  {activeDisplayName()}
                </Text>
                <View class="rounded-md bg-muted px-2 py-0.5">
                  <Text class="text-[10.5px] text-muted-foreground">
                    {activePreset().tag}
                  </Text>
                </View>
              </View>
              <Text class="text-[12px] leading-[18px] text-muted-foreground line-clamp-2">
                {activePreset().greeting}
              </Text>
            </View>
          </View>

          <View class="gap-3">
            <View class="gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                自定义名字
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="persona-name-input"
                  value={customName()}
                  onChange={(e) => customName.set(e.value)}
                  placeholder={activePreset().defaultName}
                  class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
                <View style={{ flexShrink: 0 }}>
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

            <View class="gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                换头像
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="persona-avatar-prompt-input"
                  value={customAvatarPrompt()}
                  onChange={(e) => customAvatarPrompt.set(e.value)}
                  placeholder="描述想要的头像，如：戴草帽看书的小熊猫"
                  class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
                <View style={{ flexShrink: 0 }}>
                  <SipButton
                    testID="persona-avatar-ai-btn"
                    label="AI 生成"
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
                </View>
                <View style={{ flexShrink: 0 }}>
                  <SipButton
                    testID="persona-avatar-pick-btn"
                    label="本地选择"
                    size="sm"
                    icon={FolderOpen}
                    variant="secondary"
                    onPress={() => void pickLocalAssistantAvatar(activeId())}
                  />
                </View>
              </View>
            </View>
          </View>
        </View>
      </Scroll>
    </SipDialog>
  );
}
