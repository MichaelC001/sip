/**
 * [INPUT]: SubCast 的模型清单、引擎、语言和服务密钥状态。
 * [OUTPUT]: recognition 选择本机模型，返回本次转写的参数和可见名称。
 * [POS]: 字幕、导入文件和设置共享选择规则。本地文件只用本机。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { UnifiedSettings } from "../types";

export const COHERE_ID = "cohere-transcribe-2.0-nano";

export function supportsFastAlignToggle(engine: string, model: string): boolean {
  if (engine === "deepseek") return true;
  if (engine !== "local") return false;
  return (
    model === "qwen3-asr" ||
    model === "qwen3-asr-q4" ||
    model.startsWith("file:qwen3-asr")
  );
}

export function recognition(settings:UnifiedSettings|null, override?:string) {
  const prefs=settings?.subcast;
  const catalog=settings?.localModels??[];
  const specific = override?.startsWith("local:") ? override.slice(6) : null;
  const requested = specific ? "local" : override || (settings?.useCohere ? "local" : String(prefs?.asrEngine || "local"));
  const preset = settings?.asrPresets?.find(p=>p.id===requested);
  const cloud = preset && (!preset.needsKey || preset.hasKey) ? preset : null;
  const engine = cloud?.id || "local";
  const candidates = cloud ? catalog.filter(m=>m.id!==COHERE_ID) : catalog;
  const id = specific || (settings?.useCohere && !cloud ? COHERE_ID : prefs?.asrModel);
  const preferred = candidates.find(m=>m.id===id);
  const local = preferred?.installed ? preferred : candidates.find(m=>m.installed) ?? preferred ?? candidates[0];
  const model = local?.id || "qwen3-asr";
  const language = typeof prefs?.asrLanguage==="string" && prefs.asrLanguage.trim()?prefs.asrLanguage.trim():"auto";
  const fastMode = prefs?.asrAlign === false;
  const autoProofread = prefs?.asrProofread === true;
  const proofreadPid =
    (typeof prefs?.proofreadProvider === "string" && prefs.proofreadProvider.trim()) ||
    (typeof prefs?.defaultProvider === "string" && prefs.defaultProvider.trim()) ||
    "";
  const proofreadPreset = settings?.providers?.find((p) => p.id === proofreadPid);
  const proofreadModelLabel = proofreadPreset?.name || (proofreadPid ? proofreadPid : "默认 AI");
  const cleanName = (s: string) => s.replace(/（[^）]*推荐[^）]*）/g, "").replace(/\s+/g, " ").trim();
  const localName = cleanName(local?.name || "Qwen3-ASR");
  const shortLabel = cloud ? cleanName(cloud.name) : localName;
  const label = cloud ? "云端 · " + shortLabel : "本机 · " + localName;
  const requestedName = preset ? cleanName(preset.name) : requested === "local" ? localName : requested;
  return {
    engine,
    model,
    language,
    fastMode,
    autoProofread,
    proofreadModelLabel,
    label,
    shortLabel,
    requestedName,
    unavailable: requested !== "local" && !cloud,
    installed: !!local?.installed,
  };
}
