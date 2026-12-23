/**
 * [INPUT]: depends on nsh (cleanup, computed, effect, Image, Scroll, signal, Text, View), Input from "nsh/base", assistant store, assistantPersonas, SipDialog, SipButton, Icons
 * [OUTPUT]: exports AssistantPersonaModal for hot-swapping between the 9 built-in personas, local avatar upload/reset (no AI generation), renaming, reply-length selector, style-trait chips, and editable per-persona personality prompt with unified save/reset
 * [POS]: Overlay modal opened from LearningAssistantView header or Sidebar context menu
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  assistantAvatarPicking,
  assistantConfig,
  assistantPersonaModalOpen,
  assistantPresets,
  pickLocalAssistantAvatar,
  resetLocalAssistantAvatar,
  switchAssistantPersona,
  updateAssistantConfig,
} from "../store/assistant";
import type {
  AssistantPreset,
  AssistantReplyLength,
  AssistantStyleTraitId,
} from "../types";
import {
  ASSISTANT_REPLY_LENGTH_OPTIONS,
  ASSISTANT_STYLE_TRAIT_OPTIONS,
  findAssistantPreset,
  normalizeReplyLength,
  resolveAssistantAvatarSource,
} from "../utils/assistantPersonas";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, ChevronDown, ChevronUp, FolderOpen, Ico, RotateCcw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const MAX_PROMPT_CHARS = 600;

function chunkRows<T>(items: readonly T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    rows.push(items.slice(i, i + cols));
  }
  return rows;
}

function sameTraits(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

export function AssistantPersonaModal() {
  const customName = signal("");
  const replyLength = signal<AssistantReplyLength>("balanced");
  const styleTraits = signal<AssistantStyleTraitId[]>([]);
  const stylePrompt = signal("");
  const saving = signal(false);
  const savedFlash = signal(false);
  const resettingAvatar = signal(false);
  const showAll = signal(false);

  let wasOpen = false;
  let lastSyncedPersonaId = "";
  let savedFlashTimer: ReturnType<typeof setTimeout> | null = null;

  function clearSavedFlash() {
    if (savedFlashTimer) {
      clearTimeout(savedFlashTimer);
      savedFlashTimer = null;
    }
    savedFlash.set(false);
  }

  cleanup(() => {
    clearSavedFlash();
  });

  function defaultPromptFor(id: string): string {
    return (
      assistantPresets().find((p) => p.id === id)?.defaultPrompt?.trim() ||
      findAssistantPreset(id).defaultPrompt?.trim() ||
      ""
    );
  }

  function hydrateDraftFor(id: string) {
    const cfg = assistantConfig();
    const preset = findAssistantPreset(id);
    const ov = cfg.personas?.[preset.id];
    const fallbackPrompt = defaultPromptFor(preset.id);
    customName.set(ov?.name?.trim() || preset.defaultName);
    replyLength.set(normalizeReplyLength(ov?.replyLength));
    styleTraits.set(Array.isArray(ov?.styleTraits) ? [...ov.styleTraits] : []);
    stylePrompt.set(ov?.customPrompt?.trim() || fallbackPrompt);
    clearSavedFlash();
  }

  effect(() => {
    const isOpen = assistantPersonaModalOpen();
    if (!isOpen) {
      wasOpen = false;
      lastSyncedPersonaId = "";
      clearSavedFlash();
      return;
    }
    const curId = assistantConfig().activePersonaId;
    if (!wasOpen) {
      wasOpen = true;
      showAll.set(false);
      lastSyncedPersonaId = curId;
      hydrateDraftFor(curId);
      return;
    }
    // Only re-hydrate draft when switching persona; never clobber edits on avatar pick/reset.
    if (curId !== lastSyncedPersonaId) {
      lastSyncedPersonaId = curId;
      hydrateDraftFor(curId);
    }
  });

  const activeId = () => assistantConfig().activePersonaId;
  const activePreset = () => findAssistantPreset(activeId());
  const activeOverride = () => assistantConfig().personas?.[activeId()];
  const activeDefaultPrompt = () => defaultPromptFor(activeId());
  const activeDisplayName = () =>
    activeOverride()?.name?.trim() || activePreset().defaultName;
  const activeAvatar = () =>
    activeOverride()?.avatar?.trim() || activePreset().avatar;
  const hasCustomAvatar = () => Boolean(activeOverride()?.avatar?.trim());

  const hasUnsavedChanges = computed(() => {
    const preset = activePreset();
    const ov = activeOverride();
    const fallbackPrompt = activeDefaultPrompt();
    const savedName = ov?.name?.trim() || preset.defaultName;
    const draftName = customName().trim() || preset.defaultName;
    const savedLength = normalizeReplyLength(ov?.replyLength);
    const savedTraits = Array.isArray(ov?.styleTraits) ? ov.styleTraits : [];
    const savedPrompt = ov?.customPrompt?.trim() || fallbackPrompt;
    const draftPrompt = stylePrompt().trim() || fallbackPrompt;
    return (
      draftName !== savedName ||
      replyLength() !== savedLength ||
      !sameTraits(styleTraits(), savedTraits) ||
      draftPrompt !== savedPrompt
    );
  });

  const isStyleCustomized = computed(() => {
    const fallbackPrompt = activeDefaultPrompt();
    const draftPrompt = stylePrompt().trim();
    return (
      replyLength() !== "balanced" ||
      styleTraits().length > 0 ||
      (draftPrompt.length > 0 && draftPrompt !== fallbackPrompt)
    );
  });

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

  function toggleStyleTrait(traitId: AssistantStyleTraitId) {
    clearSavedFlash();
    styleTraits.update((list) =>
      list.includes(traitId)
        ? list.filter((id) => id !== traitId)
        : [...list, traitId],
    );
  }

  function resetStyleDraftToDefault() {
    clearSavedFlash();
    replyLength.set("balanced");
    styleTraits.set([]);
    stylePrompt.set(activeDefaultPrompt());
  }

  async function savePersonaChanges(targetId = activeId()): Promise<boolean> {
    if (saving()) return false;
    saving.set(true);
    clearSavedFlash();
    try {
      const preset = findAssistantPreset(targetId);
      const fallbackPrompt = defaultPromptFor(targetId);
      const trimmedName = customName().trim();
      const nextName = trimmedName === preset.defaultName ? "" : trimmedName;
      const trimmedPrompt = stylePrompt().trim();
      const nextPrompt = trimmedPrompt === fallbackPrompt ? "" : trimmedPrompt;
      const ok = await updateAssistantConfig({
        onboarded: true,
        personaOverride: {
          id: targetId,
          name: nextName,
          replyLength: replyLength(),
          styleTraits: [...styleTraits()],
          customPrompt: nextPrompt,
        },
      });
      if (ok) {
        savedFlash.set(true);
        savedFlashTimer = setTimeout(() => {
          savedFlashTimer = null;
          savedFlash.set(false);
        }, 1800);
      }
      return ok;
    } finally {
      saving.set(false);
    }
  }

  async function handleSelectPersona(nextId: string) {
    const curId = activeId();
    if (nextId === curId) return;
    if (hasUnsavedChanges()) {
      await savePersonaChanges(curId);
    }
    await switchAssistantPersona(nextId);
  }

  async function handleResetAvatar() {
    if (resettingAvatar() || assistantAvatarPicking()) return;
    resettingAvatar.set(true);
    try {
      await resetLocalAssistantAvatar(activeId());
    } finally {
      resettingAvatar.set(false);
    }
  }

  async function handleDone() {
    if (hasUnsavedChanges()) {
      const ok = await savePersonaChanges(activeId());
      if (!ok) return;
    }
    assistantPersonaModalOpen.set(false);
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
        onPress={() => void handleSelectPersona(preset.id)}
        role="button"
        accessibilityLabel={`切换为 ${displayName()}`}
        accessibilityState={{ selected: isSelected() }}
        style={{ cursor: "pointer" }}
        class={
          isSelected()
            ? "relative flex-1 min-w-0 rounded-xl border border-sip-dot/60 bg-sip-dot/[0.06] px-3 py-3 items-center gap-2"
            : "relative flex-1 min-w-0 rounded-xl border border-border bg-card hover:bg-accent/50 px-3 py-3 items-center gap-2 active:opacity-80"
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
          style={{ width: 48, height: 48, flexShrink: 0 }}
          class="rounded-full overflow-hidden border border-border/70 bg-muted"
        >
          <Image
            src={resolveAssistantAvatarSource(displayAvatar())}
            style={{ width: 48, height: 48 }}
            class="object-cover"
          />
        </View>

        <View class="w-full items-center gap-0.5 min-w-0">
          <Text class="text-[13px] font-semibold text-foreground text-center line-clamp-1">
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
      width={640}
      maxHeight="88%"
      bodyClass="p-0"
      footerLeft={
        <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
          {`当前值班：${activeDisplayName()} · ${isStyleCustomized() ? "已自定义性格" : activePreset().tag}`}
        </Text>
      }
      footerRight={
        <View class="flex-row items-center gap-2">
          <SipButton
            testID="persona-save-btn"
            label="保存改动"
            loadingLabel="保存中…"
            doneLabel="已保存"
            size="sm"
            variant={() => (hasUnsavedChanges() ? "primary" : "secondary")}
            loading={() => saving()}
            done={() => savedFlash()}
            disabled={() => !hasUnsavedChanges() && !saving()}
            onPress={() => void savePersonaChanges()}
          />
          <SipButton
            testID="persona-done-btn"
            label="完成"
            size="sm"
            variant="secondary"
            disabled={() => saving()}
            onPress={() => void handleDone()}
          />
        </View>
      }
    >
      <Scroll smoothWheel style={{ maxHeight: 580 }} contentClass="px-5 py-4 gap-4">
        {/* Persona Selector (3 balanced cards by default, expand to all 9) */}
        <View class="gap-2">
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

          <View class="gap-2">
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

        {/* Compact Identity + Style Customization Section */}
        <View class="pt-4 border-t border-border gap-4">
          {/* 1. Compact Identity Row: Avatar + Name + Local Image Picker */}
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
            <View class="flex-1 min-w-0 gap-1.5">
              <View class="flex-row items-center gap-2">
                <Input
                  testID="persona-name-input"
                  value={customName()}
                  onChange={(e) => {
                    clearSavedFlash();
                    customName.set(e.value.slice(0, 16));
                  }}
                  placeholder={activePreset().defaultName}
                  class="flex-1 min-w-0 h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
                <View style={{ flexShrink: 0 }}>
                  <SipButton
                    testID="persona-avatar-pick-btn"
                    label="本地换图"
                    loadingLabel="选择中…"
                    size="sm"
                    icon={FolderOpen}
                    variant="secondary"
                    loading={() => assistantAvatarPicking()}
                    onPress={() => void pickLocalAssistantAvatar(activeId())}
                  />
                </View>
                <If when={hasCustomAvatar()}>
                  <View style={{ flexShrink: 0 }}>
                    <SipButton
                      testID="persona-avatar-reset-btn"
                      label="恢复默认"
                      size="sm"
                      variant="ghost"
                      loading={() => resettingAvatar()}
                      onPress={() => void handleResetAvatar()}
                    />
                  </View>
                </If>
              </View>
              <View class="flex-row items-center gap-2 min-w-0">
                <View class="rounded-md bg-muted px-2 py-0.5" style={{ flexShrink: 0 }}>
                  <Text class="text-[10.5px] text-muted-foreground">
                    {activePreset().tag}
                  </Text>
                </View>
                <Text class="text-[11.5px] leading-[16px] text-muted-foreground line-clamp-1 flex-1 min-w-0">
                  {activePreset().greeting}
                </Text>
              </View>
            </View>
          </View>

          {/* 2. Structured Quick Style Controls */}
          <View class="gap-3">
            <View class="gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                回复篇幅
              </Text>
              <View class="flex-row items-center gap-2">
                {ASSISTANT_REPLY_LENGTH_OPTIONS.map((opt) => {
                  const selected = () => replyLength() === opt.id;
                  return (
                    <View
                      testID={`persona-length-${opt.id}`}
                      role="button"
                      accessibilityState={{ selected: selected() }}
                      onPress={() => {
                        clearSavedFlash();
                        replyLength.set(opt.id);
                      }}
                      style={{ cursor: "pointer" }}
                      class={
                        selected()
                          ? "flex-1 rounded-lg border border-sip-dot/60 bg-sip-dot/[0.08] px-3 py-1.5 items-center justify-center active:opacity-80"
                          : "flex-1 rounded-lg border border-border bg-background hover:bg-accent/50 px-3 py-1.5 items-center justify-center active:opacity-80"
                      }
                    >
                      <Text
                        class={
                          selected()
                            ? `text-[12px] font-medium ${SIP_ACCENT.text}`
                            : "text-[12px] text-foreground/80"
                        }
                      >
                        {opt.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            <View class="gap-1.5">
              <Text class="text-[12px] font-medium text-foreground">
                表达倾向
              </Text>
              <View class="flex-row flex-wrap gap-2">
                {ASSISTANT_STYLE_TRAIT_OPTIONS.map((trait) => {
                  const selected = () => styleTraits().includes(trait.id);
                  return (
                    <View
                      testID={`persona-trait-${trait.id}`}
                      role="button"
                      accessibilityState={{ selected: selected() }}
                      onPress={() => toggleStyleTrait(trait.id)}
                      style={{ cursor: "pointer" }}
                      class={
                        selected()
                          ? "rounded-full border border-sip-dot/60 bg-sip-dot/[0.08] px-3 py-1 active:opacity-80"
                          : "rounded-full border border-border bg-background hover:bg-accent/50 px-3 py-1 active:opacity-80"
                      }
                    >
                      <Text
                        class={
                          selected()
                            ? `text-[11.5px] font-medium ${SIP_ACCENT.text}`
                            : "text-[11.5px] text-foreground/80"
                        }
                      >
                        {trait.label}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          </View>

          {/* 3. Direct Editable Personality & Tone Prompt */}
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2 min-h-[22px]">
              <View class="flex-row items-center gap-2">
                <Text class="text-[12px] font-medium text-foreground">
                  性格与语气设定
                </Text>
                <If when={isStyleCustomized()}>
                  <View
                    testID="persona-customized-badge"
                    class="rounded-md bg-sip-dot/10 px-1.5 py-0.5"
                  >
                    <Text class={`text-[10px] font-medium ${SIP_ACCENT.text}`}>
                      已自定义
                    </Text>
                  </View>
                </If>
              </View>
              <If when={isStyleCustomized()}>
                <View
                  testID="persona-style-reset-btn"
                  role="button"
                  onPress={resetStyleDraftToDefault}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={RotateCcw} size={11.5} class="text-muted-foreground" />
                  <Text class="text-[11.5px] text-muted-foreground">
                    恢复默认
                  </Text>
                </View>
              </If>
            </View>

            <Input
              testID="persona-prompt-input"
              multiline
              value={stylePrompt()}
              onChange={(e) => {
                clearSavedFlash();
                stylePrompt.set(e.value.slice(0, MAX_PROMPT_CHARS));
              }}
              placeholder={activeDefaultPrompt()}
              style={{ height: 92 }}
              class="w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-[12.5px] leading-[19px] text-foreground"
            />

            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-muted-foreground">
                仅影响表达口吻与回复风格，不影响阅读记忆与工具能力
              </Text>
              <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                {`${stylePrompt().trim().length}/${MAX_PROMPT_CHARS}`}
              </Text>
            </View>
          </View>
        </View>
      </Scroll>
    </SipDialog>
  );
}
