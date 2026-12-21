/**
 * [INPUT]: assets/fonts 提供 43 款离线字样。sipApi 请求目录白名单字体。catalogFamily 校正注册字族。bookStore 保存已添加字体与本地导入。
 * [OUTPUT]: OpenFontGallery 提供 7 大分类筛选（明朝宋体 / 楷体书法 / 现代黑体 / 圆体展示 / 英文衬线 / 英文无衬线 / 代码等宽）、实时关键词搜索、授权与风格说明、可编辑实时试排，以及需官方渠道下载后导入的免费/个人非商用字体导航卡。
 * [POS]: 管理字体的开源页。预览只写缓存，用户点击添加后才写入字体列表与阅读偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  colorScheme,
  computed,
  Image,
  type ImageAsset,
  openUrl,
  registerFont,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";
import atkinson from "../../assets/fonts/atkinson-sample.png";
import chillRound from "../../assets/fonts/chill-round-sample.png";
import chironHei from "../../assets/fonts/chiron-hei-sample.png";
import chironSung from "../../assets/fonts/chiron-sung-sample.png";
import crimsonPro from "../../assets/fonts/crimson-pro-sample.png";
import dmSans from "../../assets/fonts/dm-sans-sample.png";
import douyin from "../../assets/fonts/douyin-sample.png";
import ebGaramond from "../../assets/fonts/eb-garamond-sample.png";
import firaCode from "../../assets/fonts/fira-code-sample.png";
import fraunces from "../../assets/fonts/fraunces-sample.png";
import geist from "../../assets/fonts/geist-sample.png";
import genryu from "../../assets/fonts/genryu-sample.png";
import genseki from "../../assets/fonts/genseki-sample.png";
import gensen from "../../assets/fonts/gensen-sample.png";
import genwan from "../../assets/fonts/genwan-sample.png";
import genyo from "../../assets/fonts/genyo-sample.png";
import genyog from "../../assets/fonts/genyog-sample.png";
import huiwen from "../../assets/fonts/huiwen-sample.png";
import ibmPlexMono from "../../assets/fonts/ibm-plex-mono-sample.png";
import ibmPlexSans from "../../assets/fonts/ibm-plex-sans-sample.png";
import ibmPlexSerif from "../../assets/fonts/ibm-plex-serif-sample.png";
import instrumentSerif from "../../assets/fonts/instrument-serif-sample.png";
import inter from "../../assets/fonts/inter-sample.png";
import jetbrainsMono from "../../assets/fonts/jetbrains-mono-sample.png";
import kleeOne from "../../assets/fonts/klee-one-sample.png";
import literata from "../../assets/fonts/literata-sample.png";
import lora from "../../assets/fonts/lora-sample.png";
import lxgwHeart from "../../assets/fonts/lxgw-heart-sample.png";
import lxgwMarker from "../../assets/fonts/lxgw-marker-sample.png";
import lxgwScreen from "../../assets/fonts/lxgw-screen-sample.png";
import lxgwXihei from "../../assets/fonts/lxgw-xihei-sample.png";
import lxgwZhenkai from "../../assets/fonts/lxgw-zhenkai-sample.png";
import lxgwZhisong from "../../assets/fonts/lxgw-zhisong-sample.png";
import mashanzheng from "../../assets/fonts/mashanzheng-sample.png";
import newsreader from "../../assets/fonts/newsreader-sample.png";
import playfair from "../../assets/fonts/playfair-sample.png";
import plusJakarta from "../../assets/fonts/plus-jakarta-sample.png";
import shippori from "../../assets/fonts/shippori-sample.png";
import smiley from "../../assets/fonts/smiley-sample.png";
import sourceSerif from "../../assets/fonts/source-serif-sample.png";
import zcoolHuangyou from "../../assets/fonts/zcool-huangyou-sample.png";
import zcoolXiaowei from "../../assets/fonts/zcool-xiaowei-sample.png";
import zhimangxing from "../../assets/fonts/zhimangxing-sample.png";
import { sipApi } from "../api/client";
import { addCatalogFont, bookAppearance, importCustomFontViaPicker } from "../store/bookStore";
import {
  catalogFamily,
  OPEN_FONTS,
  type OpenFontCategory,
  registeredCustomFamilies,
} from "../utils/fonts";
import { t } from "../utils/i18n";
import { activeThemePalette } from "../utils/tokens";
import { Download, ExternalLink, Ico, Plus, Search, Upload, X } from "./Icons";
import { SipButton } from "./SipButton";

const specimens: Record<string, ImageAsset> = {
  genyo,
  genyog,
  gensen,
  genryu,
  genwan,
  huiwen,
  "lxgw-zhisong": lxgwZhisong,
  "lxgw-heart": lxgwHeart,
  "chiron-sung": chironSung,
  shippori,
  "zcool-xiaowei": zcoolXiaowei,
  "lxgw-zhenkai": lxgwZhenkai,
  "lxgw-screen": lxgwScreen,
  "klee-one": kleeOne,
  mashanzheng,
  zhimangxing,
  genseki,
  "lxgw-xihei": lxgwXihei,
  "chiron-hei": chironHei,
  "chill-round": chillRound,
  douyin,
  smiley,
  "lxgw-marker": lxgwMarker,
  "zcool-huangyou": zcoolHuangyou,
  "source-serif": sourceSerif,
  literata,
  newsreader,
  lora,
  "eb-garamond": ebGaramond,
  "crimson-pro": crimsonPro,
  "ibm-plex-serif": ibmPlexSerif,
  playfair,
  fraunces,
  "instrument-serif": instrumentSerif,
  inter,
  atkinson,
  geist,
  "ibm-plex-sans": ibmPlexSans,
  "plus-jakarta": plusJakarta,
  "dm-sans": dmSans,
  "jetbrains-mono": jetbrainsMono,
  "fira-code": firaCode,
  "ibm-plex-mono": ibmPlexMono,
};

const CJK_SAMPLE = "穿过林间的小路，山风翻开了书页。";
const LATIN_SAMPLE = "The quick brown fox jumps · 0123456789";

function countCategory(id: "all" | OpenFontCategory): number {
  return id === "all" ? OPEN_FONTS.length : OPEN_FONTS.filter((f) => f.category === id).length;
}

const CATEGORY_TABS: ReadonlyArray<{ id: "all" | OpenFontCategory; label: string }> = [
  { id: "all", label: `全部 ${countCategory("all")}` },
  { id: "serif", label: `明朝宋体 ${countCategory("serif")}` },
  { id: "kai", label: `楷体书法 ${countCategory("kai")}` },
  { id: "sans", label: `现代黑体 ${countCategory("sans")}` },
  { id: "display", label: `圆体展示 ${countCategory("display")}` },
  { id: "latin-serif", label: `英文衬线 ${countCategory("latin-serif")}` },
  { id: "latin-sans", label: `英文无衬线 ${countCategory("latin-sans")}` },
  { id: "mono", label: `代码等宽 ${countCategory("mono")}` },
];

const EXTERNAL_FREE_FONTS: ReadonlyArray<{
  name: string;
  url: string;
  badge: string;
  note: string;
}> = [
  {
    name: "仓耳今楷 / 仓耳免费字库",
    url: "https://tsanger.cn",
    badge: "个人非商用体验 · 6 套免费商用",
    note: "仓耳今楷需官网获取个人体验；渔阳体、与墨、舒圆体等 6 套永久免费商用",
  },
  {
    name: "方正免费商用字体（黑体/书宋/仿宋/楷体）",
    url: "https://www.foundertype.com",
    badge: "基础四款免费商用 · 禁二次分发",
    note: "方正黑体、方正书宋、方正仿宋、方正楷体官网下载后可免费使用",
  },
  {
    name: "小米 MiSans",
    url: "https://hyperos.mi.com/font/",
    badge: "免费商用 · 禁二次分发",
    note: "全字重无衬线系统字体，直连小米官网下载后导入",
  },
  {
    name: "华为 HarmonyOS Sans",
    url: "https://developer.huawei.com/consumer/cn/design/resource/",
    badge: "免费商用 · 禁二次分发",
    note: "温润现代多语言界面字体，从华为开发者联盟下载后导入",
  },
  {
    name: "OPPO Sans",
    url: "https://www.coloros.com/index/newsDetail?id=72",
    badge: "免费商用",
    note: "简洁利落的现代屏幕字体，官方下载后一键导入",
  },
];

export function OpenFontGallery(props: {
  current: () => string;
  onSelect: (family: string) => void | Promise<void>;
  onAdding: (busy: boolean) => void;
}) {
  const text = signal("");
  const query = signal("");
  const adding = signal("");
  const category = signal<"all" | OpenFontCategory>("all");
  const importing = signal(false);

  const visibleFonts = computed(() => {
    const cat = category();
    const q = query().trim().toLowerCase();
    return OPEN_FONTS.filter((f) => {
      if (cat !== "all" && f.category !== cat) return false;
      if (!q) return true;
      return (
        f.label.toLowerCase().includes(q) ||
        f.family.toLowerCase().includes(q) ||
        f.author.toLowerCase().includes(q) ||
        f.note.toLowerCase().includes(q) ||
        f.license.toLowerCase().includes(q) ||
        f.id.toLowerCase().includes(q)
      );
    });
  });

  async function handleImportDownloaded() {
    if (importing() || adding()) return;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: false,
        onImported: async (font) => {
          await props.onSelect(font.name);
        },
      });
    } finally {
      importing.set(false);
    }
  }

  function resetFilters() {
    query.set("");
    category.set("all");
  }

  return (
    <View class="flex-1 min-h-0">
      <View class="px-5 pb-2 gap-2">
        <Text class="text-[12px] text-muted-foreground">{t("fonts.openHint")}</Text>
        <View class="flex-row items-center gap-2">
          <View class="flex-1 min-w-0 rounded-lg border border-border bg-card px-3 h-8 justify-center">
            <Input
              testID="font-sample"
              value={text()}
              onChange={(e) => text.set(e.value)}
              placeholder={t("fonts.sample")}
              class="text-[12.5px] text-foreground"
            />
          </View>
          <View class="w-[180px] shrink-0 flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 h-8">
            <Ico icon={Search} size={13} class="text-muted-foreground shrink-0" />
            <Input
              testID="font-filter"
              value={query()}
              onChange={(e) => query.set(e.value)}
              placeholder="搜索字体或作者"
              class="flex-1 min-w-0 text-[12px] text-foreground"
            />
            <If when={!!query()}>
              <View
                testID="font-filter-clear"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => query.set("")}
                class="rounded p-0.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={X} size={12} class="text-muted-foreground" />
              </View>
            </If>
          </View>
        </View>
        <View class="flex-row flex-wrap items-center gap-1">
          <Each of={CATEGORY_TABS}>
            {(tab) => {
              const active = () => category() === tab().id;
              return (
                <View
                  testID={`font-cat-${tab().id}`}
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => category.set(tab().id)}
                  class={
                    active()
                      ? "rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2 py-0.5 active:opacity-75"
                      : "rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2 py-0.5 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      active()
                        ? "text-[11px] font-medium text-foreground"
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {tab().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <Scroll class="flex-1 min-h-0">
        <View class="px-5 gap-2 pb-4">
          <If when={visibleFonts().length === 0}>
            <View class="rounded-xl border border-border bg-card/60 px-4 py-6 items-center gap-2">
              <Text class="text-[12.5px] text-muted-foreground">没有找到匹配的字体</Text>
              <SipButton
                testID="font-filter-reset"
                size="xs"
                variant="secondary"
                label="清空筛选"
                onPress={resetFilters}
              />
            </View>
          </If>

          <Each of={visibleFonts()} key={(f) => f.id}>
            {(item) => {
              const working = signal(false);
              const preview = signal("");
              const error = signal("");
              const saved = computed(() =>
                bookAppearance().customFonts.find((f) => f.id === item().key)
              );
              const family = () => registeredCustomFamilies()[item().key] || preview();
              const selected = () =>
                !!family() && !!saved() && saved()?.name === props.current();
              const fallbackSample = () => (item().isLatin ? LATIN_SAMPLE : CJK_SAMPLE);

              async function load() {
                if (working() || adding() || selected()) return;
                error.set("");
                if (!family()) {
                  working.set(true);
                  try {
                    const { url } = await sipApi.previewCatalogFont(item().id);
                    const result = await registerFont(url);
                    if (!result?.family) throw new Error("font");
                    preview.set(catalogFamily(item().key, result.family));
                  } catch {
                    error.set(t("fonts.downloadFailed", { name: item().label }));
                  } finally {
                    working.set(false);
                  }
                  return;
                }
                adding.set(item().id);
                props.onAdding(true);
                try {
                  const font = preview()
                    ? await addCatalogFont(item().id, family())
                    : saved()!;
                  preview.set("");
                  await props.onSelect(font.name);
                } catch (e) {
                  error.set(t("fonts.addFailed", { error: String(e) }));
                } finally {
                  adding.set("");
                  props.onAdding(false);
                }
              }

              return (
                <View class="gap-1.5 px-3.5 py-2.5 border border-border rounded-xl bg-background">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-2 flex-1 min-w-0 flex-wrap">
                      <Text class="text-[14px] font-semibold text-foreground">{item().label}</Text>
                      <View class="rounded bg-muted px-1.5 py-0.5">
                        <Text class="text-[10px] text-muted-foreground">{item().license}</Text>
                      </View>
                      <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                        {item().family} · {item().size}
                      </Text>
                    </View>
                    <SipButton
                      testID={`font-action-${item().id}`}
                      size="xs"
                      icon={!family() ? Download : saved() ? undefined : Plus}
                      variant={() => (selected() ? "ghost" : family() ? "primary" : "secondary")}
                      label={() =>
                        selected()
                          ? t("fonts.current")
                          : !family()
                            ? t("fonts.preview")
                            : saved()
                              ? t("fonts.use")
                              : t("fonts.addUse")
                      }
                      disabled={() => !!adding() || selected()}
                      loading={() => working() || adding() === item().id}
                      loadingLabel={t("fonts.loading")}
                      safetyTimeoutMs={0}
                      onPress={load}
                    />
                  </View>

                  <Text class="text-[11px] text-muted-foreground/90">
                    {`${item().author} · ${item().note}`}
                  </Text>

                  <If when={!!error()}>
                    <Text class="text-[12px] text-destructive line-clamp-2">{error()}</Text>
                  </If>

                  <If
                    when={!!family()}
                    else={
                      <View class="h-[30px] justify-center">
                        <Image
                          src={specimens[item().id]}
                          accessibilityLabel={fallbackSample()}
                          class="object-contain"
                          style={{
                            width: item().isLatin ? 360 : 320,
                            height: 20,
                            tintColor: activeThemePalette(colorScheme()).ink,
                          }}
                        />
                      </View>
                    }
                  >
                    <Text
                      testID={`font-specimen-${item().id}`}
                      style={{ fontFamily: family() }}
                      class="text-[20px] leading-[30px] text-foreground line-clamp-2"
                    >
                      {text().trim() || fallbackSample()}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>

          {/* More official free / personal-non-commercial fonts (no direct redistribution) */}
          <View class="mt-2 rounded-xl border border-border bg-card/70 p-3.5 gap-2.5">
            <View class="flex-row items-center justify-between gap-2">
              <View class="gap-0.5 flex-1 min-w-0">
                <Text class="text-[13px] font-semibold text-foreground">
                  更多官方免费字体（下载后导入）
                </Text>
                <Text class="text-[11px] text-muted-foreground">
                  部分厂商字体允许免费使用但禁止第三方直链分发，从官网下载 TTF/OTF 后可一键导入 Sip。
                </Text>
              </View>
              <SipButton
                testID="open-font-import-downloaded"
                size="xs"
                variant="secondary"
                icon={Upload}
                loading={importing}
                loadingLabel="导入中…"
                label="导入本地字体"
                onPress={() => void handleImportDownloaded()}
              />
            </View>
            <View class="gap-1.5">
              <Each of={EXTERNAL_FREE_FONTS}>
                {(ext) => (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => void openUrl(ext().url)}
                    class="flex-row items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2 hover:bg-accent active:opacity-75"
                  >
                    <View class="flex-1 min-w-0 gap-0.5">
                      <View class="flex-row items-center gap-1.5 flex-wrap">
                        <Text class="text-[12.5px] font-medium text-foreground">
                          {ext().name}
                        </Text>
                        <View class="rounded bg-muted px-1.5 py-0.5">
                          <Text class="text-[10px] text-muted-foreground">{ext().badge}</Text>
                        </View>
                      </View>
                      <Text class="text-[11px] text-muted-foreground line-clamp-1">
                        {ext().note}
                      </Text>
                    </View>
                    <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
                  </View>
                )}
              </Each>
            </View>
          </View>
        </View>
      </Scroll>
    </View>
  );
}
