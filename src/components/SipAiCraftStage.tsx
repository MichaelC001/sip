/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (Animated, AnimatedValue, Canvas, cleanup, signal, Text, View)
 * [OUTPUT]: exports SipAiCraftStage — 60fps bespoke Canvas artwork, 4-step live pipeline checklist, queue-state indicator, cancel action, smooth progress bar, and clickable rotating reading aphorisms
 * [POS]: Shared engaging AI processing stage mounted inside MediaCardDeckPanel and MediaCompanionPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { Animated, AnimatedValue, Canvas, cleanup, colorScheme, signal, Text, View } from "nsh";

const CRAFT_QUOTES: readonly { text: string; by: string }[] = [
  { text: "把百本好书读透，胜过草草翻千本。", by: "纳瓦尔" },
  { text: "等待时可先在上方挑好风格与字体。", by: "小贴士" },
  { text: "讲到外行一秒懂，才算真理解。", by: "费曼" },
  { text: "生成后自动缓存，下次打开秒看。", by: "本地缓存" },
  { text: "信息越便宜，判断越稀缺。", by: "查理·芒格" },
  { text: "按 ← / → 翻页，点击卡片全屏查看。", by: "快捷键" },
  { text: "好内容会匿名同步社区，惠及同频读者。", by: "社区共享" },
  { text: "读书之乐，在于偶遇说中心事的一句话。", by: "林语堂" },
];

const CRAFT_STAGES: Record<"cards" | "deep" | "guide", readonly { at: number; label: string }[]> = {
  cards: [
    { at: 0, label: "检索共享与配图" },
    { at: 3, label: "拆解核心观点" },
    { at: 10, label: "提炼标题与金句" },
    { at: 20, label: "渲染高清卡片" },
  ],
  deep: [
    { at: 0, label: "读取逐字稿" },
    { at: 4, label: "梳理章节骨架" },
    { at: 12, label: "撰写深度长文" },
    { at: 26, label: "核对细节收束" },
  ],
  guide: [
    { at: 0, label: "读取内容脉络" },
    { at: 3, label: "提炼关键看点" },
    { at: 9, label: "整理结构导读" },
    { at: 17, label: "写入本地缓存" },
  ],
};

function SipCraftArtwork(props: { kind: "cards" | "deep" | "guide" }) {
  const phase = new AnimatedValue(0);
  const anim = Animated.loop(
    Animated.keyframes(phase, {
      keyframes: [0, 1],
      duration: 2800,
      iterations: 1,
    })
  );
  void anim.start();
  cleanup(() => anim.stop());

  const sway = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-4, 4, -4] });
  const lift = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [3, -3, 3] });
  const sweepX = phase.interpolate({ inputRange: [0, 1], outputRange: [26, 98] });
  const lineW1 = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [16, 46, 16] });
  const lineW2 = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [44, 20, 44] });
  const orbitR = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [15, 22, 15] });

  return (
    <Canvas
      style={{ width: 120, height: 74 }}
      draw={(cx) => {
        cx.lineCap = "round";
        cx.lineJoin = "round";
        if (props.kind === "cards") {
          cx.fillStyle = "rgba(235, 228, 218, 0.72)";
          cx.strokeStyle = "rgba(180, 170, 156, 0.55)";
          cx.lineWidth = 1.2;
          cx.beginPath();
          cx.roundRect(sway.mul(-0.6).add(16), 14, 42, 52, 7);
          cx.fill();
          cx.stroke();

          cx.fillStyle = "rgba(252, 232, 226, 0.78)";
          cx.strokeStyle = "rgba(233, 111, 26, 0.28)";
          cx.beginPath();
          cx.roundRect(sway.mul(0.6).add(62), 14, 42, 52, 7);
          cx.fill();
          cx.stroke();

          cx.fillStyle = "#FFFFFF";
          cx.strokeStyle = "rgba(233, 111, 26, 0.45)";
          cx.lineWidth = 1.5;
          cx.beginPath();
          cx.roundRect(38, lift.add(8), 44, 56, 8);
          cx.fill();
          cx.stroke();

          cx.fillStyle = SIP_ACCENT.mark;
          cx.beginPath();
          cx.roundRect(45, lift.add(16), 16, 3.5, 2);
          cx.fill();

          cx.strokeStyle = "#55524C";
          cx.lineWidth = 2;
          cx.beginPath();
          cx.moveTo(45, lift.add(28));
          cx.lineTo(74, lift.add(28));
          cx.moveTo(45, lift.add(36));
          cx.lineTo(68, lift.add(36));
          cx.moveTo(45, lift.add(44));
          cx.lineTo(62, lift.add(44));
          cx.stroke();

          cx.fillStyle = "rgba(233, 111, 26, 0.82)";
          cx.beginPath();
          cx.arc(sweepX.mul(0.35).add(35), lift.add(54), 2.4, 0, Math.PI * 2);
          cx.fill();
        } else if (props.kind === "deep") {
          cx.fillStyle = "#FFFFFF";
          cx.strokeStyle = "rgba(180, 170, 156, 0.65)";
          cx.lineWidth = 1.4;
          cx.beginPath();
          cx.roundRect(24, 8, 72, 58, 9);
          cx.fill();
          cx.stroke();

          cx.fillStyle = SIP_ACCENT.mark;
          cx.beginPath();
          cx.roundRect(34, 18, 28, 4, 2);
          cx.fill();

          cx.strokeStyle = "#4A4741";
          cx.lineWidth = 2.2;
          cx.beginPath();
          cx.moveTo(34, 31);
          cx.lineTo(lineW1.add(34), 31);
          cx.moveTo(34, 41);
          cx.lineTo(lineW2.add(34), 41);
          cx.moveTo(34, 51);
          cx.lineTo(lineW1.mul(0.8).add(34), 51);
          cx.stroke();

          cx.fillStyle = SIP_ACCENT.mark;
          cx.beginPath();
          cx.arc(lineW1.add(38), 31, 2.8, 0, Math.PI * 2);
          cx.fill();
        } else {
          cx.strokeStyle = "rgba(233, 111, 26, 0.16)";
          cx.lineWidth = 1.4;
          cx.beginPath();
          cx.arc(60, 37, orbitR.add(10), 0, Math.PI * 2);
          cx.stroke();

          cx.strokeStyle = "rgba(233, 111, 26, 0.36)";
          cx.lineWidth = 1.6;
          cx.beginPath();
          cx.arc(60, 37, orbitR, 0, Math.PI * 2);
          cx.stroke();

          cx.fillStyle = SIP_ACCENT.mark;
          cx.beginPath();
          cx.arc(60, 37, 5.5, 0, Math.PI * 2);
          cx.fill();

          cx.fillStyle = "#D97706";
          cx.beginPath();
          cx.arc(sway.mul(3.4).add(60), lift.mul(2.4).add(22), 3.4, 0, Math.PI * 2);
          cx.fill();
          cx.fillStyle = activeThemePalette(colorScheme()).ink;
          cx.beginPath();
          cx.arc(sway.mul(-3.2).add(60), lift.mul(-2.2).add(52), 3.0, 0, Math.PI * 2);
          cx.fill();
        }
      }}
    />
  );
}

/**
 * Engaging, serene 60fps AI Crafting Stage for Cards, Deep Read, and Guide.
 * Turns waiting into pleasant occupied time: 60fps artwork + 4-step live pipeline + clickable rotating reading aphorisms.
 */
export function SipAiCraftStage(props: {
  kind: "cards" | "deep" | "guide";
  modelLabel?: string;
  subtitle?: string;
  compact?: boolean;
  queueStatus?: () => string;
  onCancel?: () => void;
}) {
  const elapsed = signal(0);
  const quoteIdx = signal(Math.floor(Math.random() * CRAFT_QUOTES.length));

  const timer = setInterval(() => {
    const next = elapsed() + 1;
    elapsed.set(next);
    if (next > 0 && next % 5 === 0) {
      quoteIdx.update((i) => (i + 1) % CRAFT_QUOTES.length);
    }
  }, 1000);
  cleanup(() => clearInterval(timer));

  const stages = CRAFT_STAGES[props.kind];
  const tau = props.kind === "deep" ? 26 : props.kind === "cards" ? 18 : 15;
  const queueMsg = () => props.queueStatus?.().trim() ?? "";
  const isQueued = () => queueMsg().length > 0;
  const pct = () =>
    isQueued() ? 12 : Math.min(95, Math.round(12 + 83 * (1 - Math.exp(-elapsed() / tau))));

  const activeStepIdx = () => {
    if (isQueued()) return 0;
    const s = elapsed();
    let idx = 0;
    for (let i = 0; i < stages.length; i++) {
      if (s >= stages[i].at) idx = i;
    }
    return idx;
  };

  const currentQuote = () => CRAFT_QUOTES[quoteIdx() % CRAFT_QUOTES.length];
  const heading =
    props.kind === "cards"
      ? "正在制作图文卡片"
      : props.kind === "deep"
        ? "正在撰写深度精读"
        : "正在提炼智能导读";

  return (
    <View
      class="w-full rounded-2xl border border-border bg-card px-4 py-4 gap-3.5 shadow-sm"
      style={{ maxWidth: 344 }}
    >
      <If when={!props.compact}>
        <View class="items-center gap-1.5">
          <SipCraftArtwork kind={props.kind} />
          <Text class="text-[13.5px] font-semibold text-foreground text-center">
            {heading}
          </Text>
          <If when={Boolean(props.subtitle)}>
            <Text class="text-[11px] text-muted-foreground text-center">{props.subtitle}</Text>
          </If>
        </View>
      </If>

      <If when={isQueued()}>
        <View class="rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 px-2.5 py-1.5 flex-row items-center gap-1.5">
          <View class="rounded bg-amber-500/20 px-1.5 py-0.5">
            <Text class="text-[10px] font-semibold text-amber-800 dark:text-amber-300">排队中</Text>
          </View>
          <Text class="flex-1 min-w-0 line-clamp-1 text-[11px] text-amber-800 dark:text-amber-300">
            {queueMsg()}
          </Text>
        </View>
      </If>

      <View class="gap-1.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] font-medium text-[#3F3D39] dark:text-[#DDD9D0]">
            {isQueued() ? "排队等待空闲并发通道…" : stages[activeStepIdx()].label}
          </Text>
          <Text class="text-[11px] font-mono font-medium text-sip-accent">
            {`${pct()}%`}
          </Text>
        </View>
        <View class="h-1.5 rounded-full bg-[#EFECE6] dark:bg-[#2B2926] overflow-hidden">
          <View
            class={
              isQueued()
                ? "h-full rounded-full bg-amber-500"
                : "h-full rounded-full bg-sip-dot"
            }
            style={{ width: `${pct()}%` }}
          />
        </View>
        <View class="flex-row items-center justify-between">
          <Text class="text-[10.5px] text-muted-foreground">{props.modelLabel || "AI 引擎"}</Text>
          <Text class="text-[10.5px] font-mono text-muted-foreground">{`已用时 ${elapsed()}s`}</Text>
        </View>
      </View>

      <If when={!props.compact}>
        <View class="gap-1.5 pt-1 border-t border-[#F2F0EC] dark:border-[#242320]">
          <Each of={[...stages]}>
            {(st, idx) => {
              const done = () => idx() < activeStepIdx();
              const current = () => idx() === activeStepIdx();
              return (
                <View class="flex-row items-center gap-2">
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: done()
                        ? "#10B981"
                        : current()
                          ? SIP_ACCENT.mark
                          : "#D8D4CC",
                    }}
                  />
                  <Text
                    class={
                      current()
                        ? "text-[11.5px] font-medium text-foreground"
                        : done()
                          ? "text-[11px] text-muted-foreground"
                          : "text-[11px] text-[#A8A49D] dark:text-[#66635E]"
                    }
                  >
                    {done() ? `✓ ${st().label}` : st().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <View
        onPress={() => quoteIdx.update((i) => (i + 1) % CRAFT_QUOTES.length)}
        role="button"
        style={{ cursor: "pointer", height: 76 }}
        class="rounded-xl bg-muted hover:bg-accent active:opacity-80 px-3 py-2.5 justify-between"
      >
        <View style={{ height: 36, justifyContent: "center" }}>
          <Text class="text-[11.5px] leading-[18px] text-muted-foreground line-clamp-2">
            {`「${currentQuote().text}」`}
          </Text>
        </View>
        <View class="flex-row items-center justify-between">
          <Text class="text-[10px] text-[#9A958E]">{`— ${currentQuote().by}`}</Text>
          <Text class="text-[10px] text-[#B5B0A8]">点击换一条</Text>
        </View>
      </View>

      <If when={Boolean(props.onCancel)}>
        <View class="items-center">
          <View
            onPress={() => props.onCancel?.()}
            role="button"
            style={{ cursor: "pointer" }}
            class="rounded-lg border border-border bg-muted hover:bg-accent px-3 py-1 active:opacity-75"
          >
            <Text class="text-[11px] font-medium text-muted-foreground">
              取消任务
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}
