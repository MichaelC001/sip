/**
 * [INPUT]: desktopPlatform 统一系统识别。NSH AudioPlayer 播放 sip-agents.mp3。Canvas 读取录音响度。
 * [OUTPUT]: PodcastSample 提供播放、暂停、双语跟读与按句回听。
 * [POS]: 使用指南页独占短音频。离页释放，不写入节目进度。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { AudioPlayer, Canvas, cleanup, effect, keymap, signal, Text, View } from "nsh";
import { isWindowsPlatform } from "../utils/desktopPlatform";
import sample from "../../assets/sip-agents.mp3";
import { Ico, Pause, Play, RotateCcw } from "./Icons";
import { SipSpinner } from "./SipArt";

const jade = "#176650";
const muted = "#6a6154";
const serif = isWindowsPlatform() ? "Georgia" : "Baskerville";
const duration = 6.04425;
const lines = [
  { start: 0, en: "We gave two AI agents the same task.", zh: "我们让两个 AI 智能体做同一件事。" },
  {
    start: 3.074,
    en: "The faster one missed a step,\nand the slower one caught it.",
    zh: "快的那个漏了一步，慢的那个发现了。",
  },
] as const;

// ---- 将原始录音分成 48 段，按最大均方根振幅归一化 ----
const peaks = [
  42, 75, 79, 54, 22, 59, 59, 7, 78, 100, 92, 26, 63, 61, 65, 46, 54, 78, 43, 60, 22, 9, 0, 0, 54, 34, 91, 32, 74, 68,
  79, 73, 42, 25, 71, 14, 2, 1, 93, 64, 39, 83, 82, 72, 39, 74, 30, 4,
];

export function PodcastSample(props: { active: () => boolean }) {
  const state = signal<"paused" | "loading" | "playing" | "ended" | "error">("paused");
  const time = signal(0);
  const active = () => (time() >= lines[1].start ? 1 : 0);
  let player: AudioPlayer | null = null;

  function release() {
    const old = player;
    player = null;
    old?.dispose();
  }
  cleanup(release);

  function fail() {
    release();
    state.set("error");
  }

  function playReady(p: AudioPlayer) {
    try {
      p.seek(time());
      state.set("playing");
      void p.play().catch(() => {
        if (player === p && state() === "playing") fail();
      });
    } catch {
      fail();
    }
  }

  function listen(start: number) {
    // 加载过程中多次点句，只在音频就绪后跳转到最后一次选择。
    time.set(start);
    if (state() === "loading") return;
    if (player) {
      playReady(player);
      return;
    }
    try {
      const p = new AudioPlayer(sample);
      player = p;
      state.set("loading");
      p.on("load", () => {
        if (player === p && state() === "loading") playReady(p);
      });
      p.on("progress", ({ currentTime }) => {
        if (player === p && state() === "playing") time.set(Math.min(duration, currentTime));
      });
      p.on("end", () => {
        if (player !== p) return;
        time.set(duration);
        state.set("ended");
      });
      p.on("error", () => {
        if (player === p) fail();
      });
      p.preload();
    } catch {
      fail();
    }
  }

  function toggle() {
    if (state() === "loading") {
      release();
      state.set("paused");
    } else if (state() === "playing") {
      player?.pause();
      state.set("paused");
    } else {
      listen(state() === "ended" ? 0 : time());
    }
  }
  // 卷起的纸页仍在绘制。切走时立即停止声音，忽略空格键。
  keymap.bind("space", () => props.active() && toggle(), { when: "notEditing", overFocused: "pointer" });
  effect(() => {
    if (!props.active() && player) {
      release();
      state.set("paused");
    }
  });

  return (
    <View style={{ height: 249 }}>
      <View class="flex-row items-center gap-4">
        <View
          testID="guide-play"
          role="button"
          accessibilityLabel={state() === "playing" ? "暂停试听" : state() === "loading" ? "取消加载" : "播放试听"}
          onPress={toggle}
          class="items-center justify-center rounded-full hover:opacity-85 active:opacity-65"
          style={{ width: 46, height: 46, cursor: "pointer", backgroundColor: jade }}
        >
          <If
            when={state() === "loading"}
            else={
              <Ico
                icon={state() === "playing" ? Pause : state() === "ended" ? RotateCcw : Play}
                size={20}
                class="text-[#fff9e9]"
                strokeWidth={2}
              />
            }
          >
            <SipSpinner size={18} color="#fff9e9" />
          </If>
        </View>
        <Canvas
          class="flex-1"
          style={{ height: 40 }}
          draw={(c, size) => {
            const cursor = (time() / duration) * peaks.length;
            const pitch = size.width / peaks.length;
            c.lineCap = "round";
            c.lineWidth = 3;
            peaks.forEach((peak, i) => {
              const x = (i + 0.5) * pitch;
              const h = 0.5 + peak * 0.155;
              c.beginPath();
              c.moveTo(x, 20 - h);
              c.lineTo(x, 20 + h);
              c.strokeStyle = i < cursor ? jade : "#98afa0";
              c.stroke();
            });
          }}
        />
        <Text style={{ fontSize: 13, color: muted, fontFamily: "Menlo" }}>{`0:0${Math.floor(time())} / 0:06`}</Text>
      </View>
      <View class="mt-3 gap-1">
        <Each of={lines}>
          {(line, i) => (
            <View
              testID={`guide-line-${i()}`}
              role="button"
              accessibilityLabel={`回听第${i() + 1}句，${line().zh}`}
              accessibilityState={{ selected: active() === i() }}
              onPress={() => listen(line().start)}
              class="flex-row gap-3 py-2 px-2.5 rounded-md hover:opacity-85 active:opacity-65"
              style={{ cursor: "pointer", backgroundColor: active() === i() ? "#e4eddf" : "transparent" }}
            >
              <Text style={{ fontSize: 12, lineHeight: 22, color: active() === i() ? jade : muted }}>
                {i() === 0 ? "0:00" : "0:03"}
              </Text>
              <View class="flex-1 gap-1">
                <Text
                  style={{
                    fontFamily: serif,
                    fontSize: 18,
                    lineHeight: 21,
                    color: active() === i() ? "#104e3e" : "#36392f",
                  }}
                >
                  {line().en}
                </Text>
                <Text style={{ fontSize: 13, lineHeight: 18, color: muted }}>{line().zh}</Text>
              </View>
            </View>
          )}
        </Each>
      </View>
      <View class="flex-row items-center justify-between mt-3">
        <Text style={{ fontSize: 12, color: state() === "error" ? "#993b24" : muted }}>
          {state() === "error" ? "播放失败，点播放键重试" : "点句回听 · 空格播放或暂停"}
        </Text>
        <Text style={{ fontSize: 12, color: muted }}>原创 AI 合成示例</Text>
      </View>
    </View>
  );
}
