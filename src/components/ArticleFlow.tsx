/**
 * [INPUT]: ArticleReader 提供当前版本、字体与滚动目标。appStore 提供列表相邻项。
 * [OUTPUT]: 纯中日文标题接近单行时微调字号，跨行时均衡行宽。ArticleHeading 呈现出处与标题。ArticleEnd 提供本篇操作和下一篇预览。
 * [POS]: 阅读区的首尾。编辑、排版和正文渲染留在 ArticleReader。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, openUrl, signal, Text, View } from "nsh";
import type { RssArticle } from "../types";
import {
  articleLoading, articleSequence, finishAndAdvance, finishingArticle, navigateStream,
  notify, pagingArticles, selectChannel, toggleArticleBookmark, translatedTitles,
} from "../store/appStore";
import { formatRelativeTime } from "../utils/format";
import { t } from "../utils/i18n";
import { Bookmark, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function ArticleHeading(props: {
  article: () => RssArticle;
  title: () => string;
  family: () => string;
  system: () => boolean;
  narrow: () => boolean;
}) {
  const art = props.article;
  const time = computed(() => formatRelativeTime(art().publishedTs));
  const headingWidth = signal(0);
  const metrics = computed(() => {
    const width = headingWidth();
    const base = (props.narrow() ? 24 : 30) - (props.system() ? 2 : 0);
    const title = props.title().trim();
    if (!width || !/^[\u3000-\u30ff\u3400-\u9fff\uff01-\uff60]+$/.test(title)) {
      return { fontSize: base };
    }
    // 只对全角等宽字估算。保留原字符串，复制和读屏不插入断行。
    const fit = Math.floor(width / title.length);
    if (fit >= base - 2) return { fontSize: Math.min(base, fit) };
    const rows = Math.ceil(title.length / Math.floor(width / base));
    if (rows > 4) return { fontSize: base };
    const measure = (Math.ceil(title.length / rows) + 1) * base;
    return { fontSize: base, maxWidth: Math.min(width, measure) };
  });
  const minutes = computed(() => {
    const n = art().readingMinutes;
    if (n && n > 0) return n;
    // 优先使用已存时长。摘要、图集、缺正文时不推算。
    const body = art().contentHtml;
    if (!body || body.length > 500000) return 0;
    const plain = body.replace(/<[^<>]*>/g, " ").replace(/&\w+;/g, " ");
    let cjk = 0, words = 0, inWord = false;
    for (let i = 0; i < plain.length; i++) {
      const c = plain.charCodeAt(i);
      if (c >= 0x3040 && c <= 0x9fff) { cjk++; inWord = false; }
      else if (c > 32 && (c >= 128 || c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122)) {
        if (!inWord) words++;
        inWord = true;
      } else inWord = false;
    }
    return Math.ceil(cjk / 350 + words / 230);
  });
  const original = () => /^https?:\/\//i.test(art().link) ? art().link : "";
  return (
    <View testID="article-heading" onLayout={e => headingWidth.set(Math.floor(e.bounds.size.width))} class="gap-3 pb-5 border-b border-border">
      <View class="flex-row items-center gap-3">
        <View class="flex-row items-center flex-wrap gap-2 flex-1 min-w-0">
          <If when={art().sourceName}>
            <Text class="text-[12.5px] font-semibold text-sip-accent line-clamp-1">{art().sourceName}</Text>
          </If>
          <If when={time()}>
            <Text class="text-[12px] text-muted-foreground">{time()}</Text>
          </If>
          <If when={articleLoading()} else={
            <If when={minutes() > 0}>
              <Text testID="article-read-time" class="text-[12px] text-muted-foreground">
                {time() ? "·  " : ""}{t("reader.readLength", { n: minutes() })}
              </Text>
            </If>
          }>
            <Text class="text-[12px] text-muted-foreground">{t("reader.loadingBody")}</Text>
          </If>
        </View>
        <If when={original()}>
          <View testID="article-open-original" role="button" accessibilityLabel={t("reader.openInBrowser")}
            tooltip={<SipTooltip label={() => t("reader.openInBrowser")} shortcut="O" />}
            onPress={async () => {
              try { await openUrl(original()); } catch { notify(t("reader.originalError"), "error"); }
            }}
            style={{ cursor: "pointer", height: 28, minWidth: 28, flexShrink: 0 }}
            class="flex-row items-center justify-center gap-1.5 px-1.5 rounded-md hover:bg-accent active:opacity-70">
            <If when={!props.narrow()}>
              <Text class="text-[12px] font-medium text-muted-foreground">{t("reader.openOriginal")}</Text>
            </If>
            <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
          </View>
        </If>
      </View>
      <Text testID="article-title" accessibilityLabel={props.title()}
        class={props.system() ? "font-semibold text-foreground" : "text-foreground"}
        style={{
          fontFamily: props.family(),
          ...metrics(),
          lineHeight: props.narrow() ? 33 : 42,
        }}>
        {props.title()}
      </Text>
      <If when={art().title.trim() && art().title.trim() !== props.title().trim()}>
        <Text class="text-[14px] leading-[21px] text-muted-foreground">{art().title}</Text>
      </If>
    </View>
  );
}

export function ArticleEnd(props: {
  article: () => RssArticle;
  returnToWalk: () => boolean;
  top: () => void;
  narrow: () => boolean;
}) {
  const art = props.article;
  const next = () => articleSequence().next;
  const previous = () => articleSequence().previous;
  const headline = (item?: RssArticle) => item ? item.titleZh || translatedTitles()[item.id] || item.title : "";
  const busy = () => finishingArticle() === art().id || (articleSequence().more && pagingArticles());
  const label = () => articleSequence().more ? t("reader.retryNext") :
    !art().isRead ? t("reader.finishNext") : t("foryou.nextArticle");

  return (
    <View testID="article-end" class="mt-4 pt-4 border-t border-border gap-4 pb-6">
      <View class="flex-row items-center justify-between flex-wrap gap-2">
        <View class="flex-row items-center gap-1">
          <SipButton testID="article-save-end" size="sm" icon={Bookmark}
            variant={() => art().isBookmarked ? "accent" : "secondary"}
            label={() => t(art().isBookmarked ? "reader.saved" : "reader.save")}
            tooltip={() => t(art().isBookmarked ? "reader.unsave" : "reader.save")} tooltipShortcut="S"
            onPress={() => toggleArticleBookmark(art())} />
          <SipButton testID="article-top" size="sm" variant="ghost" label={() => t("reader.top")}
            icon={ChevronUp} onPress={props.top} />
        </View>
        <If when={previous() && !props.returnToWalk()}>
          <SipButton testID="article-previous" size="sm" variant="ghost" label={() => t("foryou.prevArticle")}
            icon={ChevronLeft} tooltip={() => headline(previous())} tooltipShortcut="K"
            onPress={() => navigateStream(-1)} />
        </If>
      </View>
      <If when={props.returnToWalk()} else={
        <If when={next() || articleSequence().more} else={
          <If when={!art().isRead} else={
            <If when={articleSequence().index >= 0}>
              <Text testID="article-list-end" class="text-[12.5px] text-muted-foreground">{t("reader.loadedToEnd")}</Text>
            </If>
          }>
            <View class="items-start">
              <SipButton testID="article-finish" label={() => t("reader.markDone")} onPress={finishAndAdvance} loading={busy} />
            </View>
          </If>
        }>
          <View class={props.narrow() ? "gap-3 items-start" : "flex-row items-center gap-5"}>
            <If when={next()} else={<View class="flex-1" />}>
              <View class={props.narrow() ? "gap-1 w-full" : "flex-1 min-w-0 gap-1"}>
                <Text class="text-[12px] font-medium text-sip-accent line-clamp-1">{next()?.sourceName}</Text>
                <Text testID="article-next-title" accessibilityLabel={headline(next())} class="text-[15px] leading-[22px] font-semibold text-foreground line-clamp-2">
                  {headline(next())}
                </Text>
              </View>
            </If>
            <SipButton testID="article-next" label={label} variant="primary" icon={ChevronRight}
              loading={busy} onPress={finishAndAdvance} tooltip={label} tooltipShortcut="E" />
          </View>
        </If>
      }>
        <View class="items-start">
          <SipButton testID="article-walk" variant="primary" label={() => t("reader.goWalk")}
            onPress={() => selectChannel({ mode: "walk", label: t("nav.walk") })} />
        </View>
      </If>
    </View>
  );
}
