/**
 * [INPUT]: NSH List、本地封面服务、微信读书封面和两种书籍记录。
 * [OUTPUT]: ShelfGrid 按可用宽度复用书格。ShelfCover 统一封面与缺图版式。
 * [POS]: 两个书架共用的显示层。调用方负责筛选、打开书籍和书摘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, List, signal, Text, View } from "nsh";
import { bookCoverSrc, weReadStitchedLocalIds } from "../store/bookStore";
import type { BookItem, WeReadBook } from "../types";
import { Cloud, Ico } from "./Icons";
import { shelfLayout } from "./shelfLayout";

export type ShelfBook = BookItem | WeReadBook;
export const shelfId = (b: ShelfBook) => ("bookId" in b ? `weread:${b.bookId}` : b.id);

export function shelfProgress(b: ShelfBook) {
  const cloud = "bookId" in b;
  const percent = cloud ? b.readingProgress : Math.round(b.progressFraction * 100);
  if ((cloud ? b.finishReading : b.status === "finished") || percent >= 100) return "已读完";
  return percent > 0 ? `${percent}%` : "未读";
}

const palettes = [
  ["#F4EDE1", "#805633"],
  ["#E4EDE7", "#395E50"],
  ["#E6ECF3", "#37536C"],
  ["#F6E7E0", "#873E30"],
  ["#ECE9E3", "#5C5045"],
] as const;

export function ShelfCover(p: { book: ShelfBook; width: number }) {
  const failed = signal("");
  const source = computed(() => {
    const b = p.book;
    return "bookId" in b ? (/^https?:/.test(b.cover) ? b.cover : null) : bookCoverSrc(b);
  });
  const palette = computed(() => {
    let hash = 0;
    for (const c of shelfId(p.book)) hash = (hash * 31 + c.charCodeAt(0)) | 0;
    return palettes[Math.abs(hash) % palettes.length];
  });
  const height = () => Math.round(p.width * 1.4);
  return (
    <View
      class="rounded overflow-hidden items-center justify-center relative"
      style={{ width: p.width, height: height(), backgroundColor: palette()[0], flexShrink: 0 }}
    >
      <If
        when={source() && failed() !== source()}
        else={
          <View class="w-full h-full justify-center" style={{ paddingHorizontal: p.width > 80 ? 12 : 4 }}>
            <View class="h-[2px] w-4 mb-2" style={{ backgroundColor: palette()[1] }} />
            <Text
              class="line-clamp-3 font-semibold"
              style={{ fontSize: p.width > 80 ? 15 : 9, lineHeight: p.width > 80 ? 21 : 12, color: palette()[1] }}
            >
              {p.book.title}
            </Text>
            <If when={p.width > 80}>
              <Text class="mt-2 text-[11px] line-clamp-1" style={{ color: palette()[1] }}>
                {p.book.author}
              </Text>
            </If>
          </View>
        }
      >
        <Image
          fadeDuration={0}
          onError={() => failed.set(source() || "")}
          src={source()!}
          style={{ width: p.width, height: height() }}
          class="object-cover"
        />
      </If>
      <If when={!("bookId" in p.book) && p.book.syncStatus === "cloud_only" && p.width >= 44}>
        <View
          testID={`shelf-cloud-badge-${shelfId(p.book)}`}
          class="absolute bottom-1.5 right-1.5 rounded-full bg-black/55 items-center justify-center"
          style={{ width: 20, height: 20 }}
        >
          <Ico icon={Cloud} size={11} class="text-white" />
        </View>
      </If>
      <View class="absolute inset-0 border border-border rounded" />
    </View>
  );
}

export function ShelfGrid<T extends ShelfBook>(p: {
  onCover?: (book: T) => void;
  books: T[];
  selected?: string;
  onOpen: (book: T) => void;
  onNotes: (book: T) => void;
  onMenu: (book: T, pos: { x: number; y: number }) => void;
}) {
  const width = signal(0);
  const layout = computed(() => shelfLayout(width(), p.books.length));
  return (
    <View
      class="flex-1 min-w-0"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) width.set(Math.floor(e.bounds.size.width));
      }}
    >
      <If when={width() > 0}>
        <List
          class="flex-1"
          smoothWheel
          testID="shelf-grid"
          each={p.books}
          keyExtractor={shelfId}
          numColumns={layout().columns}
          estimatedItemSize={layout().height}
          contentStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 20 }}
        >
          {(book) => {
            const count = () => {
              const b = book();
              return "bookId" in b ? b.noteCount + b.reviewCount : b.highlightCount;
            };
            const tag = () => {
              const b = book();
              return "bookId" in b
                ? b.localBookId
                  ? "EPUB"
                  : ""
                : weReadStitchedLocalIds().has(b.id)
                  ? "微信读书"
                  : b.format.toUpperCase();
            };
            const selected = () => p.selected === shelfId(book());
            return (
              <View class="items-center" style={{ height: layout().height }}>
                <View
                  style={{ width: layout().cover + 8 }}
                  onContextMenu={(e) => p.onMenu(book(), e.pagePosition)}
                >
                  <View
                    testID={`shelf-open-${shelfId(book())}`}
                    role="button"
                    onPress={() => (p.onCover ?? p.onOpen)(book())}
                    style={{ cursor: "pointer" }}
                    class="active:opacity-80"
                  >
                    <View
                      class={
                        selected()
                          ? "rounded-lg border-2 border-sip-dot p-0.5"
                          : "rounded-lg border-2 border-transparent p-0.5 hover:border-[#DAD6CF] dark:hover:border-[#4A4845]"
                      }
                    >
                      <ShelfCover book={book()} width={layout().cover} />
                    </View>
                  </View>
                  <View
                    testID={`shelf-title-${shelfId(book())}`}
                    onPress={() => p.onOpen(book())}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="px-1 pt-1.5 gap-0.5"
                  >
                    <Text class="line-clamp-2 text-[13px] leading-[18px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                      {book().title}
                    </Text>
                    <Text class="line-clamp-1 text-[11.5px] leading-[16px] text-[#77736D] dark:text-[#AAA69E]">
                      {book().author || "未知作者"}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`shelf-notes-${shelfId(book())}`}
                    onPress={() => p.onNotes(book())}
                    class="flex-row items-center justify-between px-1 py-1 rounded hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    style={{ cursor: "pointer" }}
                  >
                    <Text class="text-[11px] text-[#827D75] dark:text-[#ABA79E]">{shelfProgress(book())}</Text>
                    <Text
                      class={
                        selected()
                          ? "text-[11px] text-sip-accent"
                          : "text-[11px] text-[#68655F] dark:text-[#B6B1A9]"
                      }
                    >
                      {count() > 0 ? `${count()} ${"bookId" in book() ? "笔记" : "划线"}` : tag() || "书摘"}
                    </Text>
                  </View>
                </View>
              </View>
            );
          }}
        </List>
      </If>
    </View>
  );
}
