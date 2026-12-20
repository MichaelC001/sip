/**
 * [INPUT]: 识别设置、任务列表、单集 ID、activity store、SipPixelFriend 像素书友与 sipApi 转写命令。
 * [OUTPUT]: EngineDialog 选择本次引擎和语言；TranscriptionProgress 显示紧凑顶栏进度；TranscriptionCraftStage 使用像素小动物（金刚鹦鹉）搭配 4 步流水线、计时/进度与可点击轮换陪伴金句。
 * [POS]: 字幕侧栏与播放器下方共用。选择引擎不修改全局偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { openActivityCenter } from "../store/activity";
import { activeTasks, notify, openSettingsPage, unifiedSettings } from "../store/appStore";
import { recognition, supportsFastAlignToggle } from "../store/transcription";
import type { TaskStatus } from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Cloud, Cpu, Ico, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipPixelFriend } from "./SipPixelFriend";

const label="text-[13px] font-semibold text-foreground";
const hint="text-[12px] text-muted-foreground";
const languages=[["auto","自动"],["zh","中文"],["en","英语"],["ja","日语"],["ko","韩语"]];

function localModelBadgeNote(m: { id: string; installed: boolean; sizeMb: number }): string {
  if (!m.installed) return `需下载 ${m.sizeMb} MB`;
  if (m.id === "qwen3-asr") return "中文推荐";
  if (m.id === "qwen3-asr-q4") return "极速 Q4 · 快约 40%";
  if (m.id === "cohere-transcribe-2.0-nano") return "极速 · 逐词时间轴";
  if (m.id === "sensevoice") return "超快中英";
  if (m.id === "paraformer") return "超快中文";
  return "";
}

export function EngineDialog(p:{existing:boolean;close:()=>void;start:(choice:string,language:string,fastMode:boolean,autoProofread:boolean)=>void}){
  const cfg = () => unifiedSettings();
  const initialCurrent = recognition(cfg());
  const cloud = signal(initialCurrent.engine !== "local");
  const model = signal(initialCurrent.model);
  const services = () => cfg()?.asrPresets ?? [];
  const ready = (id:string) => services().some(s=>s.id===id&&(!s.needsKey||s.hasKey));
  const service = signal(cloud()?initialCurrent.engine:(services().find(s=>ready(s.id))??services()[0])?.id??"");
  const lang = signal(initialCurrent.language);
  const fastMode = signal(initialCurrent.fastMode);
  const autoProofread = signal(initialCurrent.autoProofread);
  const available = () => cloud()?ready(service()):!!cfg()?.localModels?.some(m=>m.id===model()&&m.installed);
  const showAlignMode = () => supportsFastAlignToggle(cloud()?service():"local", model());
  const options = computed(()=>cloud()
    ?services().map(s=>({id:s.id,name:s.name,note:ready(s.id)?"":"未配置"}))
    :(cfg()?.localModels??[]).map(m=>({id:m.id,name:m.name.replace(/（(中文)?推荐）/,""),note:localModelBadgeNote(m)})));
  const selected = ()=>cloud()?service():model();
  const langChoices = computed(() => {
    const curLang = recognition(cfg()).language;
    return languages.some(([id])=>id===curLang)?languages:[...languages,[curLang,curLang]];
  });
  function settings(){p.close();openSettingsPage("asr");}
  return <SipDialog
    testID="engine-dialog"
    title={p.existing?"重新识别字幕":"选择识别引擎"}
    subtitle={p.existing?"识别期间可继续阅读。新版需重新翻译和精读。每期只保留上一版，可随时切回。":undefined}
    width={468}
    height={556}
    onClose={p.close}
    footerLeft={<SipButton variant="ghost" label="识别设置" onPress={settings}/>}
    footerRight={<>
      <SipButton variant="secondary" label="取消" onPress={p.close}/>
      <SipButton variant="primary" testID="engine-submit"
        label={()=>available()?(p.existing?"重新识别":"开始识别"):cloud()?"配置服务":"下载模型"}
        onPress={()=>{
          if(!available())return settings();
          const choice=cloud()?service():"local:"+model();
          p.start(choice,lang(),fastMode(),autoProofread());p.close();
        }}/>
    </>}
  >
    <View class="flex-row items-center gap-2">
      <SipButton testID="engine-local" label="本机" variant={()=>cloud()?"secondary":"primary"} onPress={()=>cloud.set(false)}/>
      <SipButton testID="engine-cloud" label="云端" variant={()=>cloud()?"primary":"secondary"} onPress={()=>cloud.set(true)}/>
      <Text class={hint}>{cloud()?"音频将发送给所选服务":"在这台 Mac 上识别"}</Text>
    </View>
    <Scroll class="flex-1 min-h-0" contentClass="gap-1">
      <Each of={options()}>{o=><View testID={"engine-"+o().id} role="button" style={{ cursor: "pointer" }} onPress={()=> (cloud()?service:model).set(o().id)}
        class={"flex-row px-3 py-2 items-center rounded-lg gap-2 "+(selected()===o().id?"bg-sip-dot/12":"hover:bg-accent active:opacity-75")}>
        <Text class={"flex-1 "+label}>{o().name}</Text>
        <Text class={hint}>{o().note}</Text>
        <Text class={`text-[13px] font-semibold ${SIP_ACCENT.text}`}>{selected()===o().id?"✓":" "}</Text>
      </View>}</Each>
      <If when={!options().length}><Text class={hint}>请先在识别设置中添加服务。</Text></If>
    </Scroll>
    <View class="gap-1.5 pt-2 border-t border-border/60">
      <View class="flex-row items-center gap-1.5 flex-wrap">
        <Text class={hint}>语境精校　</Text>
        <SipButton size="xs" testID="asr-proofread-off" label="关闭" variant={()=>!autoProofread()?"primary":"ghost"} onPress={()=>autoProofread.set(false)}/>
        <SipButton size="xs" testID="asr-proofread-on" label="AI 精校" variant={()=>autoProofread()?"primary":"ghost"} onPress={()=>autoProofread.set(true)}/>
      </View>
      <Text class="text-[11px] text-muted-foreground">
        {() => autoProofread()
          ? `初转后自动用 ${initialCurrent.proofreadModelLabel} 结合简介与热词修同音错字`
          : "仅保留语音模型原始识别结果"}
      </Text>
    </View>
    <If when={showAlignMode()}>
      <View class="gap-1.5">
        <View class="flex-row items-center gap-1.5 flex-wrap">
          <Text class={hint}>时间轴　　</Text>
          <SipButton size="xs" testID="asr-mode-accurate" label="精准（逐词）" variant={()=>!fastMode()?"primary":"ghost"} onPress={()=>fastMode.set(false)}/>
          <SipButton size="xs" testID="asr-mode-fast" label="快速（句级 · 快 15–20%）" variant={()=>fastMode()?"primary":"ghost"} onPress={()=>fastMode.set(true)}/>
        </View>
        <Text class="text-[11px] text-muted-foreground">
          {() => fastMode()
            ? "跳过逐词对齐（保留句级时间轴），不降文字准确率"
            : "启用逐词时间轴对齐，适合跟读与逐词高亮"}
        </Text>
      </View>
    </If>
    <View class="flex-row items-center gap-1 flex-wrap">
      <Text class={hint}>音频语言　</Text>
      <Each of={langChoices()}>{l=>
        <SipButton size="xs" testID={"asr-lang-"+l()[0]} label={l()[1]} variant={()=>lang()===l()[0]?"primary":"ghost"} onPress={()=>lang.set(l()[0])}/>
      }</Each>
    </View>
  </SipDialog>;
}

export function TranscriptionProgress(p:{task:()=>TaskStatus}){
  const pending=signal(false);
  const stage=()=>p.task().stage;
  const pct=()=>Math.max(0,Math.min(100,Math.round(p.task().progress*100)));
  async function send(action:"pause"|"resume"|"stop"){
    if(pending())return;
    pending.set(true);
    const key=p.task().id;
    try{
      const {tasks}=await sipApi.controlTranscription(key.slice("transcribe:".length),action);
      const match=tasks.find(t=>t.id===key&&!t.done);
      if(match)activeTasks.update(list=>list.map(t=>t.id===key&&!t.done?match:t));
    }catch(e){notify(String(e),"error");}
    finally{pending.set(false);}
  }
  return <View class="px-3 py-2 gap-2 rounded-lg bg-secondary border border-border/60">
    <View class="flex-row items-center gap-1.5">
      <Text class={"flex-1 min-w-0 line-clamp-1 "+hint}>{p.task().message}</Text>
      <Text class={hint} style={{ fontVariant: ["tabular-nums"] }}>{pct()+"%"}</Text>
      <If when={stage()==="paused"||stage()==="cohere"}>
        <SipButton size="xs" testID="asr-pause" disabled={pending} label={()=>stage()==="paused"?"继续":"暂停"}
          onPress={()=>send(stage()==="paused"?"resume":"pause")}/>
      </If>
      <If when={stage()!=="stopping"&&stage()!=="saving"}>
        <SipButton size="xs" testID="asr-stop" disabled={pending} label="停止" onPress={()=>send("stop")}/>
      </If>
    </View>
    <View class="h-1 rounded-full bg-black/[0.07] dark:bg-white/[0.1] overflow-hidden">
      <View class="h-full rounded-full bg-sip-dot" style={{width:`${pct()}%`}}/>
    </View>
  </View>;
}

const TRANSCRIBE_TIPS: readonly { text: string; by: string }[] = [
  { text: "等待时可先点左侧播放先听起来，转写会在后台安静完成。", by: "边听边等" },
  { text: "长节目可在设置里切换豆包或 Groq 云端，两小时几分钟搞定。", by: "提速技巧" },
  { text: "可以随时切去逛「随机漫步」或读文章，转写不会中断。", by: "后台运行" },
  { text: "听一档好播客，像在深夜和智者并肩散步。", by: "细品" },
  { text: "转写完成后自动写入本机缓存，下次打开即刻秒看。", by: "本地缓存" },
  { text: "把百本好书读透，胜过草草翻千本。", by: "纳瓦尔" },
  { text: "信息越便宜，判断越稀缺。", by: "查理·芒格" },
  { text: "转写好后可一键开启双语对照、AI 导读与图文卡片。", by: "下一步" },
];

const TRANSCRIBE_STEPS = [
  { label: "提取音频" },
  { label: "语音识别" },
  { label: "断句校对" },
  { label: "写入字幕" },
] as const;

const taskStartTimes = new Map<string, number>();
const taskPeakProgress = new Map<string, number>();

function rememberTaskStart(id: string): number {
  const existing = taskStartTimes.get(id);
  if (existing !== undefined) return existing;
  if (taskStartTimes.size > 64) {
    const oldest = taskStartTimes.keys().next().value;
    if (oldest !== undefined) taskStartTimes.delete(oldest);
  }
  const now = Date.now();
  taskStartTimes.set(id, now);
  return now;
}

function monotonicProgress(id: string, raw: number): number {
  const safe = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
  const prev = taskPeakProgress.get(id) ?? 0;
  const next = Math.max(prev, safe);
  if (taskPeakProgress.size > 64 && !taskPeakProgress.has(id)) {
    const oldest = taskPeakProgress.keys().next().value;
    if (oldest !== undefined) taskPeakProgress.delete(oldest);
  }
  taskPeakProgress.set(id, next);
  return next;
}

export function resolveTranscribeStepIndex(stage: string, progress: number): number {
  const s = (stage || "").toLowerCase();
  if (s === "saving" || s === "done") return 3;
  if (s === "aligning" || s === "postprocess") return 2;
  if (s === "transcribe" || s === "cohere" || s === "paused" || s === "stopping") return 1;
  if (
    s === "starting" ||
    s === "fetch" ||
    s === "download" ||
    s === "downloading" ||
    s === "preparing" ||
    s === "extract" ||
    s === "runtime"
  ) {
    return 0;
  }
  if (progress >= 0.97) return 3;
  if (progress >= 0.94) return 2;
  if (progress < 0.08) return 0;
  return 1;
}

export function formatTranscribeEta(
  elapsedSec: number,
  progress: number,
  stage: string
): string | null {
  if ((stage || "").toLowerCase() !== "transcribe") return null;
  const asrFrac = (progress - 0.08) / 0.88;
  if (elapsedSec < 20 || asrFrac < 0.03 || asrFrac >= 0.98) return null;
  const leftSec = Math.ceil((elapsedSec * (1 - asrFrac)) / asrFrac);
  if (!Number.isFinite(leftSec) || leftSec <= 0) return null;
  if (leftSec >= 60) return `约剩 ${Math.ceil(leftSec / 60)} 分钟`;
  return `约剩 ${leftSec} 秒`;
}

function formatElapsedClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Serene pixel-friend transcription stage shown when an episode has no transcript yet.
 * Replaces empty white space with the transcript pixel friend, unified progress card, 4-step pipeline, controls, and fixed-height rotating companion quotes.
 */
export function TranscriptionCraftStage(p: {
  task: () => TaskStatus;
  engineLabel?: string;
  durationLabel?: string;
  compact?: boolean;
}) {
  const pending = signal(false);
  const taskId = () => p.task().id;
  const initialStart = rememberTaskStart(p.task().id);
  const elapsedSec = signal(Math.max(0, Math.floor((Date.now() - initialStart) / 1000)));
  const tipIdx = signal(0);

  const clockTimer = setInterval(() => {
    if (p.task().stage !== "paused") {
      const startedAt = rememberTaskStart(taskId());
      elapsedSec.set(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }
  }, 1000);
  const tipTimer = setInterval(() => {
    tipIdx.set((tipIdx() + 1) % TRANSCRIBE_TIPS.length);
  }, 8500);
  cleanup(() => {
    clearInterval(clockTimer);
    clearInterval(tipTimer);
  });

  const stage = () => p.task().stage;
  const paused = () => stage() === "paused";
  const isCloudEngine = () => (p.engineLabel || "").includes("云端");
  const smoothProgress = () => monotonicProgress(taskId(), p.task().progress);
  const pct = () => Math.max(0, Math.min(100, Math.round(smoothProgress() * 100)));
  const activeStep = () => resolveTranscribeStepIndex(stage(), smoothProgress());
  const etaText = () => formatTranscribeEta(elapsedSec(), smoothProgress(), stage());
  const currentTip = () => TRANSCRIBE_TIPS[tipIdx() % TRANSCRIBE_TIPS.length];

  async function send(action: "pause" | "resume" | "stop") {
    if (pending()) return;
    pending.set(true);
    const key = p.task().id;
    try {
      const { tasks } = await sipApi.controlTranscription(key.slice("transcribe:".length), action);
      const match = tasks.find((t) => t.id === key && !t.done);
      if (match) activeTasks.update((list) => list.map((t) => (t.id === key && !t.done ? match : t)));
    } catch (e) {
      notify(String(e), "error");
    } finally {
      pending.set(false);
    }
  }

  return (
    <View
      testID="transcription-craft-stage"
      class={
        p.compact
          ? "w-full items-center justify-center py-4 px-4 gap-3.5"
          : "w-full items-center justify-center py-6 px-5 gap-4"
      }
      style={{ maxWidth: 404 }}
    >
      <SipPixelFriend kind="transcript" compact={p.compact} />

      {/* Heading + Non-breaking Metadata Capsules */}
      <View class="items-center gap-2 w-full">
        <Text class="text-[15px] font-semibold text-foreground text-center">
          {paused() ? "已暂停转写" : p.task().message || "正在聆听并转写音频…"}
        </Text>
        <If when={Boolean(p.engineLabel || p.durationLabel)}>
          <View class="flex-row items-center justify-center flex-wrap gap-1.5">
            <If when={Boolean(p.engineLabel)}>
              <View class="flex-row items-center gap-1.5 rounded-full border border-border/70 bg-muted/60 px-2.5 py-0.5">
                <Ico icon={isCloudEngine() ? Cloud : Cpu} size={11} class="text-muted-foreground" />
                <Text class="text-[11px] text-muted-foreground">{p.engineLabel}</Text>
              </View>
            </If>
            <If when={Boolean(p.durationLabel)}>
              <View class="flex-row items-center gap-1 rounded-full border border-border/70 bg-muted/60 px-2.5 py-0.5">
                <Text class="text-[11px] text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                  {`总长 ${p.durationLabel}`}
                </Text>
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* Unified Progress Card */}
      <View class="w-full rounded-2xl border border-border/75 bg-card px-4 py-3.5 gap-3">
        <View class="flex-row items-baseline justify-between gap-2">
          <Text
            class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {() => {
              const stepLabel = TRANSCRIBE_STEPS[activeStep()]?.label ?? "语音识别";
              const parts = [stepLabel, `已用 ${formatElapsedClock(elapsedSec())}`];
              const eta = etaText();
              if (eta) parts.push(eta);
              return parts.join(" · ");
            }}
          </Text>
          <Text
            class={`text-[16px] font-semibold ${paused() ? "text-muted-foreground" : SIP_ACCENT.text}`}
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {`${pct()}%`}
          </Text>
        </View>

        <View class="h-2 rounded-full bg-black/[0.06] dark:bg-white/[0.1] overflow-hidden">
          <View
            class={paused() ? "h-full rounded-full bg-muted-foreground/50" : "h-full rounded-full bg-sip-dot"}
            style={{ width: `${pct() > 0 ? Math.max(2, pct()) : 0}%` }}
          />
        </View>

        {/* 4-Step Pipeline with Connected Hairlines */}
        <View class="flex-row items-start justify-between pt-0.5">
          {TRANSCRIBE_STEPS.map((st, idx) => {
            const done = () => idx < activeStep();
            const active = () => idx === activeStep();
            const lineLeftActive = () => idx <= activeStep();
            const lineRightActive = () => idx < activeStep();
            return (
              <View class="flex-1 items-center gap-1.5">
                <View class="w-full flex-row items-center">
                  <View
                    class={`h-px flex-1 ${
                      idx === 0
                        ? "bg-transparent"
                        : lineLeftActive()
                          ? "bg-sip-dot/45"
                          : "bg-border/70"
                    }`}
                  />
                  <View
                    class={`w-4 h-4 rounded-full items-center justify-center ${
                      done()
                        ? "bg-emerald-500/15"
                        : active()
                          ? paused()
                            ? "bg-muted-foreground/20"
                            : "bg-sip-dot/18"
                          : "bg-muted"
                    }`}
                  >
                    <If
                      when={done()}
                      else={
                        <View
                          class={`w-1.5 h-1.5 rounded-full ${
                            active()
                              ? paused()
                                ? "bg-muted-foreground"
                                : "bg-sip-dot"
                              : "bg-muted-foreground/30"
                          }`}
                        />
                      }
                    >
                      <Ico icon={Check} size={10} class="text-emerald-600 dark:text-emerald-400" />
                    </If>
                  </View>
                  <View
                    class={`h-px flex-1 ${
                      idx === TRANSCRIBE_STEPS.length - 1
                        ? "bg-transparent"
                        : lineRightActive()
                          ? "bg-sip-dot/45"
                          : "bg-border/70"
                    }`}
                  />
                </View>
                <Text
                  class={`text-[10.5px] text-center ${
                    active()
                      ? "font-medium text-foreground"
                      : done()
                        ? "text-muted-foreground"
                        : "text-muted-foreground/55"
                  }`}
                >
                  {st.label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Controls */}
      <View class="flex-row items-center justify-center gap-2">
        <If when={stage() === "paused" || stage() === "cohere"}>
          <SipButton
            size="sm"
            testID="asr-pause"
            variant="secondary"
            fixedWidth={88}
            disabled={pending}
            label={() => (stage() === "paused" ? "继续转写" : "暂停")}
            onPress={() => send(stage() === "paused" ? "resume" : "pause")}
          />
        </If>
        <SipButton
          size="sm"
          variant="secondary"
          label="后台任务"
          onPress={() => openActivityCenter()}
        />
        <If when={stage() !== "stopping" && stage() !== "saving"}>
          <SipButton
            size="sm"
            testID="asr-stop"
            variant="ghost"
            loading={pending}
            loadingLabel="停止中…"
            disabled={pending}
            label="停止"
            onPress={() => send("stop")}
          />
        </If>
      </View>

      {/* Fixed-Height Clickable Rotating Companion Card (Zero Layout Jitter, No Left Vertical Bar) */}
      <View
        role="button"
        onPress={() => tipIdx.set((tipIdx() + 1) % TRANSCRIBE_TIPS.length)}
        style={{ cursor: "pointer", height: p.compact ? 80 : 88 }}
        class="w-full rounded-2xl border border-border/70 bg-muted/45 hover:bg-muted/75 active:opacity-80 px-4 py-3 justify-between"
      >
        <View style={{ height: 38, justifyContent: "center" }}>
          <Text class="text-[12px] leading-[19px] text-foreground/85 line-clamp-2">
            {currentTip().text}
          </Text>
        </View>
        <View class="flex-row items-center justify-between">
          <Text class="text-[11px] text-muted-foreground">—— {currentTip().by}</Text>
          <View class="flex-row items-center gap-1">
            <Ico icon={RefreshCw} size={10} class="text-muted-foreground" />
            <Text class="text-[10.5px] text-muted-foreground">点击换一条</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
