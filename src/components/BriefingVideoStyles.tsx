/**
 * [INPUT]: videoArtifacts 提供讲解视频预设。types 约束日报原有风格。
 * [OUTPUT]: 新建和重绘共用 BRIEFING_CHOICES。briefingPreset 区分日报预设与完整提示。
 * [POS]: 本次选择不写每日偏好。BriefingRestyle 确认后将草稿交给放映室。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { BriefingVideoVisualStyle } from "../types";
import { VIDEO_CREATIVE_STYLES } from "../utils/videoArtifacts";
import { SipButton } from "./SipButton";

export const BRIEFING_STYLES: ReadonlyArray<{ id: BriefingVideoVisualStyle; label: string; desc: string }> = [
  { id: "editorial_paper", label: "暖纸杂志", desc: "Monocle 暖纸 + 霞鹜文楷" },
  { id: "editorial_ink", label: "深墨影院", desc: "胶片微粒 + 思源宋体" },
  { id: "modern_news", label: "现代速报", desc: "明快浅底 + 信息图动效" },
  { id: "auto", label: "导演自由", desc: "按当期题材自动定调" },
];

// 日报的「导演自由」与讲解视频的「自动匹配」共用同一指令。
export const BRIEFING_CHOICES = [...BRIEFING_STYLES, ...VIDEO_CREATIVE_STYLES.filter((s) => s.id !== "auto")];

export type BriefingStyleSelection =
  | { visualStyle: BriefingVideoVisualStyle; creativeHint?: never }
  | { visualStyle?: never; creativeHint: string };

export function briefingPreset(id: string): BriefingStyleSelection {
  const preset = BRIEFING_STYLES.find((s) => s.id === id);
  return preset ? { visualStyle: preset.id } : { creativeHint: id };
}

export function BriefingRestyle(props: {
  busy: () => boolean;
  onCancel: () => void;
  onConfirm: (style: BriefingStyleSelection) => void;
}) {
  const selected = signal("");
  const draft = signal<string | null>(null);
  const editing = signal(false);
  const preset = () => BRIEFING_CHOICES.find((s) => s.id === selected());
  const hint = () => editing() ? (draft() ?? "").trim() : selected();
  function edit() {
    if (draft() === null) {
      const current = preset();
      draft.set(!current || current.id === "auto" ? ""
        : briefingPreset(current.id).creativeHint ?? current.label + "｜" + current.desc);
    }
    editing.set(!editing());
  }
  function submitRestyle() {
    if (!hint() || props.busy()) return;
    props.onConfirm(editing() ? { creativeHint: hint() } : briefingPreset(selected()));
  }

  return (
    <View class="gap-2.5" testID="briefing-restyle-panel">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Text class="text-[12px] font-semibold text-foreground">{editing() ? "编辑风格提示" : "选择重绘风格"}</Text>
          <If when={!editing()}>
            <Text class="text-[11px] text-muted-foreground">{`共 ${BRIEFING_CHOICES.length} 种`}</Text>
          </If>
        </View>
        <SipButton
          size="xs" variant="ghost" testID="briefing-restyle-edit"
          label={() => editing() ? "返回预设" : draft() !== null ? "继续编辑" : preset() ? "编辑提示" : "手写风格"}
          onPress={edit}
        />
      </View>
      <If when={!editing()}>
        <Scroll testID="briefing-restyle-choices" style={{ height: 260 }}>
          <View class="flex-row flex-wrap gap-1.5 pr-1">
            {BRIEFING_CHOICES.map((s) => (
              <View
                role="button"
                testID={`briefing-restyle-${s.label}`}
                accessibilityLabel={s.label}
                accessibilityState={{ selected: selected() === s.id }}
                style={{ width: "32%", height: 32, cursor: "pointer" }}
                class={selected() === s.id
                  ? "items-center justify-center px-1 rounded-lg bg-primary"
                  : "items-center justify-center px-1 rounded-lg bg-secondary hover:bg-muted active:opacity-75"}
                onPress={() => { selected.set(s.id); draft.set(null); }}
              >
                <Text class={selected() === s.id
                  ? "text-[11.5px] line-clamp-1 font-medium text-primary-foreground"
                  : "text-[11.5px] line-clamp-1 text-foreground"}>{s.label}</Text>
              </View>
            ))}
          </View>
        </Scroll>
        <View class="gap-1" style={{ minHeight: 52 }}>
          <Text class="text-[12px] font-medium text-foreground">{preset()?.label ?? "请选择风格或手写提示"}</Text>
          <Text class="text-[11px] text-muted-foreground line-clamp-2">
            {preset()?.desc ?? "选择后可编辑提示，再点「开始重绘」。"}
          </Text>
        </View>
      </If>
      <If when={editing()}>
        <View class="rounded-lg border border-border bg-background p-2">
          <Input multiline testID="briefing-restyle-input" class="text-foreground"
            style={{ height: 164, fontSize: 12, lineHeight: 18 }}
            value={draft() ?? ""} onChange={(e) => draft.set(e.value)}
            placeholder="描述这期日报的画面、动作和镜头" />
        </View>
      </If>
      <Text class="text-[11px] text-muted-foreground line-clamp-2">
        {props.busy() ? "这期日报正在制片，完成后即可重绘。" : "沿用原片脚本和配音，仅本次重绘生效。"}
      </Text>
      <View class="flex-row items-center justify-end gap-2">
        <SipButton variant="secondary" size="sm" label="取消" onPress={props.onCancel} />
        <SipButton variant="primary" size="sm" label="开始重绘" testID="briefing-restyle-confirm"
          disabled={() => !hint() || props.busy()}
          onPress={submitRestyle} />
      </View>
    </View>
  );
}
