/**
 * [INPUT]: assets/fonts 提供离线字样。sipApi 请求目录白名单字体。catalogFamily 校正注册字族。bookStore 保存已添加字体。
 * [OUTPUT]: OpenFontGallery 在本机呈现可编辑的样文。添加成功后向调用方传递字体名。
 * [POS]: 管理字体的开源页。预览只写缓存，用户点击添加后才写入字体列表与阅读偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, computed, Image, registerFont, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import genyo from "../../assets/fonts/genyo-sample.png";
import genyog from "../../assets/fonts/genyog-sample.png";
import gensen from "../../assets/fonts/gensen-sample.png";
import { activeThemePalette } from "../utils/tokens";
import { sipApi } from "../api/client";
import { addCatalogFont, bookAppearance } from "../store/bookStore";
import { catalogFamily, OPEN_FONTS, registeredCustomFamilies } from "../utils/fonts";
import { t } from "../utils/i18n";
import { Download, Plus } from "./Icons";
import { SipButton } from "./SipButton";

const specimens = { genyo, genyog, gensen };
const sample = "穿过林间的小路，山风翻开了书页。";

export function OpenFontGallery(props: {
  current: () => string;
  onSelect: (family: string) => void | Promise<void>;
  onAdding: (busy: boolean) => void;
}) {
  const text = signal("");
  const adding = signal("");
  return (
    <View class="flex-1 min-h-0">
      <View class="px-5 pb-2.5 gap-2">
        <Text class="text-[12px] text-muted-foreground">{t("fonts.openHint")}</Text>
        <View class="rounded-lg border border-border bg-card px-3 h-9 justify-center">
          <Input testID="font-sample" value={text()} onChange={(e) => text.set(e.value)}
            placeholder={t("fonts.sample")} class="text-[13px] text-foreground" />
        </View>
      </View>
      <Scroll class="flex-1 min-h-0">
        <View class="px-5 gap-2 pb-3">
          <Each of={OPEN_FONTS}>
            {(item) => {
              const working = signal(false);
              const preview = signal("");
              const error = signal("");
              const saved = computed(() => bookAppearance().customFonts.find((f) => f.id === item().key));
              const family = () => registeredCustomFamilies()[item().key] || preview();
              const selected = () => !!family() && !!saved() && saved()?.name === props.current();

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
                  const font = preview() ? await addCatalogFont(item().id, family()) : saved()!;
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
                <View class="gap-2 px-3.5 py-2.5 border border-border rounded-xl bg-background">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <Text class="text-[14px] font-semibold text-foreground">{item().label}</Text>
                      <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                        {item().family} · {item().size}
                      </Text>
                    </View>
                    <SipButton testID={`font-action-${item().id}`} size="xs"
                      icon={!family() ? Download : saved() ? undefined : Plus}
                      variant={() => selected() ? "ghost" : family() ? "primary" : "secondary"}
                      label={() => selected() ? t("fonts.current") : !family() ? t("fonts.preview")
                        : saved() ? t("fonts.use") : t("fonts.addUse")}
                      disabled={() => !!adding() || selected()}
                      loading={() => working() || adding() === item().id} loadingLabel={t("fonts.loading")}
                      safetyTimeoutMs={0} onPress={load} />
                  </View>
                  <If when={!!error()}>
                    <Text class="text-[12px] text-destructive line-clamp-2">{error()}</Text>
                  </If>
                  <If when={!!family()} else={
                    <View class="h-[30px] justify-center">
                      <Image src={specimens[item().id]} accessibilityLabel={sample} class="object-contain"
                        style={{ width: 320, height: 20, tintColor: activeThemePalette(colorScheme()).ink }} />
                    </View>
                  }>
                    <Text testID={`font-specimen-${item().id}`} style={{ fontFamily: family() }}
                      class="text-[20px] leading-[30px] text-foreground line-clamp-2">{text().trim() || sample}</Text>
                  </If>
                </View>
              );
            }}
          </Each>
          <Text class="text-[11.5px] text-muted-foreground">ButTaiwan · Regular · TC · SIL Open Font License 1.1</Text>
        </View>
      </Scroll>
    </View>
  );
}
