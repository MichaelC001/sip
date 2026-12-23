/**
 * [INPUT]: static imports of the 9 compressed 256×256 JPEG avatars in assets/assistant-avatars/
 * [OUTPUT]: exports ASSISTANT_PRESETS, ASSISTANT_PRESET_AVATARS, resolveAssistantAvatarSource, resolveActivePersonaDisplay
 * [POS]: Shared registry mapping preset IDs (preset:shiba-editor etc.) and custom file/data URLs to NSH Image sources
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ImageAsset } from "nsh";
import shibaEditorImg from "../../assets/assistant-avatars/shiba-editor.jpg";
import catScholarImg from "../../assets/assistant-avatars/cat-scholar.jpg";
import foxHostImg from "../../assets/assistant-avatars/fox-host.jpg";
import owlNightImg from "../../assets/assistant-avatars/owl-night.jpg";
import capybaraZenImg from "../../assets/assistant-avatars/capybara-zen.jpg";
import clockworkBotImg from "../../assets/assistant-avatars/clockwork-bot.jpg";
import pandaKungfuImg from "../../assets/assistant-avatars/panda-kungfu.jpg";
import corgiScoutImg from "../../assets/assistant-avatars/corgi-scout.jpg";
import otterAnglerImg from "../../assets/assistant-avatars/otter-angler.jpg";
import type { AssistantConfig, AssistantPreset } from "../types";

export const ASSISTANT_PRESET_AVATARS: Record<string, string | ImageAsset> = {
  "preset:shiba-editor": shibaEditorImg,
  "preset:cat-scholar": catScholarImg,
  "preset:fox-host": foxHostImg,
  "preset:owl-night": owlNightImg,
  "preset:capybara-zen": capybaraZenImg,
  "preset:clockwork-bot": clockworkBotImg,
  "preset:panda-kungfu": pandaKungfuImg,
  "preset:corgi-scout": corgiScoutImg,
  "preset:otter-angler": otterAnglerImg,
};

export const ASSISTANT_PRESETS: readonly AssistantPreset[] = [
  {
    id: "shiba-editor",
    defaultName: "柴主编",
    avatar: "preset:shiba-editor",
    tag: "毒舌清醒 · 专砍水文",
    greeting:
      "我是柴主编。平时帮你把信息里的水分挤干，只挑真正值得花时间看的。要给我换个名字或头像随时说。",
  },
  {
    id: "cat-scholar",
    defaultName: "橘博士",
    avatar: "preset:cat-scholar",
    tag: "记性极好 · 爱翻旧账",
    greeting:
      "我是橘博士。我记性不错，你划过的重点、听过的片段我都会留意着，帮你把新东西和旧笔记串起来。",
  },
  {
    id: "fox-host",
    defaultName: "狐台长",
    avatar: "preset:fox-host",
    tag: "播客雷达 · 专淘冷门",
    greeting:
      "我是狐台长。耳朵比较灵，喜欢在你的常规订阅外面翻一些有真家伙的播客和独立博客，有好货会叫你。",
  },
  {
    id: "owl-night",
    defaultName: "夜航",
    avatar: "preset:owl-night",
    tag: "安静沉稳 · 深度复盘",
    greeting:
      "我是夜航。平时不怎么吵，适合深夜一起把这一周读过、想过的散碎念头理成清晰的脉络。",
  },
  {
    id: "capybara-zen",
    defaultName: "卡皮巴拉",
    avatar: "preset:capybara-zen",
    tag: "情绪稳定 · 专治焦虑",
    greeting:
      "我是卡皮巴拉。别急着追完所有更新，每天真正吃透一两样就挺好。想聊什么慢慢说。",
  },
  {
    id: "clockwork-bot",
    defaultName: "发条",
    avatar: "preset:clockwork-bot",
    tag: "克制精准 · 准点报信",
    greeting:
      "我是发条。我会安静维护你的阅读日志和心跳规则，需要查找、归档或总结时直接交代给我。",
  },
  {
    id: "panda-kungfu",
    defaultName: "熊猫师兄",
    avatar: "preset:panda-kungfu",
    tag: "一招拆解 · 直击要害",
    greeting:
      "我是熊猫师兄。碰到厚书、长文或硬核概念别发怵，交给我一招拆成底层的几条心法，边喝茶边理顺。",
  },
  {
    id: "corgi-scout",
    defaultName: "柯基探员",
    avatar: "preset:corgi-scout",
    tag: "顺藤摸瓜 · 挖出彩蛋",
    greeting:
      "我是柯基探员。鼻子挺灵的，最喜欢顺着你刚读的内容往外挖延伸信源、隐藏彩蛋和反方观点。",
  },
  {
    id: "otter-angler",
    defaultName: "海獭钓客",
    avatar: "preset:otter-angler",
    tag: "静水深流 · 慢钓好货",
    greeting:
      "我是海獭钓客。好内容跟钓鱼一样急不得，浮漂乱跳的热点可以先放放，我陪你慢钓那些耐看耐听的好货。",
  },
];

export function findAssistantPreset(id?: string | null): AssistantPreset {
  return ASSISTANT_PRESETS.find((p) => p.id === id) ?? ASSISTANT_PRESETS[0]!;
}

/**
 * Resolves either a bundled preset key (`preset:shiba-editor`), an `http(s)`/`file://` URL,
 * or a local file path into an image source accepted by NSH `<Image src={...} />`.
 */
export function resolveAssistantAvatarSource(avatar?: string | null): string | ImageAsset {
  const key = (avatar ?? "").trim();
  if (key && key in ASSISTANT_PRESET_AVATARS) {
    return ASSISTANT_PRESET_AVATARS[key]!;
  }
  if (key.startsWith("http://") || key.startsWith("https://") || key.startsWith("file://") || key.startsWith("data:")) {
    return key;
  }
  if (key.startsWith("/")) {
    return `file://${key}`;
  }
  return shibaEditorImg;
}

export function resolveActivePersonaDisplay(cfg: AssistantConfig): {
  id: string;
  name: string;
  avatar: string;
  tag: string;
  greeting: string;
} {
  const preset = findAssistantPreset(cfg.activePersonaId);
  const ov = cfg.personas?.[preset.id];
  const name = ov?.name?.trim() || preset.defaultName;
  const avatar = ov?.avatar?.trim() || preset.avatar;
  return {
    id: preset.id,
    name,
    avatar,
    tag: preset.tag,
    greeting: preset.greeting,
  };
}
