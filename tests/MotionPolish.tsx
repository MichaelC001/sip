/**
 * [INPUT]: depends on mount, signal, Text, View from "nsh", Window from "nsh/desktop", KubaiIcon, SipWorkingDot, SipSegmentedControl, and SipChevron/SipCopyButton/SipCountingNumber/SipSwitch
 * [OUTPUT]: mounts an isolated headless test window exercising SipSwitch, SipSegmentedControl, SipCopyButton, SipChevron, SipCountingNumber, representative KubaiIcon instances, and SipWorkingDot
 * [POS]: Test fixture for MotionPolish.test.tsx with zero network or storage side effects
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { KubaiIcon } from "../src/components/KubaiIcon";
import { SipWorkingDot } from "../src/components/SipArt";
import { SipSegmentedControl } from "../src/components/SipChrome";
import {
  SipChevron,
  SipCopyButton,
  SipCountingNumber,
  SipSwitch,
} from "../src/components/SipMotion";
import type { KubaiIconName } from "../src/utils/kubaiIconsData";

const checked = signal(false);
const disabled = signal(false);
const tab = signal<"a" | "b" | "c">("a");
const open = signal(false);
const num = signal(42);
const copyCount = signal(0);
const iconHovered = signal(false);
const iconActive = signal(false);
const SAMPLE_ICONS: KubaiIconName[] = [
  "compass",
  "inbox",
  "folder",
  "shuffle",
  "book-open",
  "panel-left-close",
  "folder-check",
  "sun",
];

mount(() => (
  <Window id="main" title="MotionPolish">
    <View class="p-4 gap-3 bg-background">
      <View class="flex-row items-center gap-2">
        <SipSwitch
          testID="motion-switch"
          accessibilityLabel="测试开关"
          checked={checked}
          disabled={disabled}
          onToggle={() => checked.update((v) => !v)}
        />
        <Text testID="motion-switch-state">{checked() ? "switch:on" : "switch:off"}</Text>
        <View
          testID="motion-switch-lock"
          role="button"
          onPress={() => disabled.set(true)}
        >
          <Text>锁定</Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        <SipSegmentedControl
          testID="motion-seg"
          options={[
            { id: "a", label: "全部", testID: "seg-a" },
            { id: "b", label: "文章", testID: "seg-b" },
            { id: "c", label: "播客", testID: "seg-c" },
          ]}
          value={tab}
          onChange={(next) => tab.set(next)}
        />
        <Text testID="motion-seg-state">{`seg:${tab()}`}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <SipCopyButton
          testID="motion-copy"
          label="复制"
          copiedLabel="已复制"
          resetMs={5000}
          onCopy={() => {
            copyCount.update((c) => c + 1);
            return true;
          }}
        />
        <Text testID="motion-copy-count">{`copies:${copyCount()}`}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <View
          testID="motion-chevron-btn"
          role="button"
          onPress={() => open.update((v) => !v)}
        >
          <SipChevron open={open} size={12} />
        </View>
        <Text testID="motion-chevron-state">{open() ? "chevron:open" : "chevron:closed"}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <SipCountingNumber value={num} format={(n) => `${n} 篇`} durationMs={0} />
        <View
          testID="motion-count-inc"
          role="button"
          onPress={() => num.set(108)}
        >
          <Text>更新计数</Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        {SAMPLE_ICONS.map((name) => (
          <KubaiIcon
            name={name}
            size={17}
            hovered={iconHovered}
            active={iconActive}
          />
        ))}
        <SipWorkingDot size={10} />
        <View
          testID="motion-kubai-hover"
          role="button"
          onPress={() => iconHovered.update((v) => !v)}
        >
          <Text>{iconHovered() ? "kubai:hovered" : "kubai:idle"}</Text>
        </View>
        <View
          testID="motion-kubai-active"
          role="button"
          onPress={() => iconActive.update((v) => !v)}
        >
          <Text>{iconActive() ? "kubai:active" : "kubai:inactive"}</Text>
        </View>
      </View>
    </View>
  </Window>
));
