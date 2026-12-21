/**
 * [INPUT]: Scroll 上报视口、滚动偏移。正文容器上报排版尺寸。
 * [OUTPUT]: MediaReadingScroll 在重排或返回标签后恢复视口位置和文末状态。
 * [POS]: 精读、导读与问答共用。流式追加内容时不主动滚动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Scroll, View, type ScrollRef, type Size } from "nsh";
import type { JSX } from "nsh/jsx-runtime";

export type ReadingPosition = { episode: string; y: number; size: Size; end: boolean };
export type ReadingPositions = Partial<Record<"deep" | "guide" | "chat", ReadingPosition>>;

export function MediaReadingScroll(p: {
  id: keyof ReadingPositions;
  positions: ReadingPositions;
  episode: string;
  paper?: boolean;
  progress?: (value: number) => void;
  children: JSX.Element;
}) {
  let scroll: ScrollRef | undefined;
  let content: Size | undefined;
  let episode = p.episode;
  let y = 0, height = 0, max = 0;
  const chat = p.id === "chat";
  function record(next: number) {
    y = Math.max(0, Math.min(max, next));
    if (content) p.positions[p.id] = { episode, y, size:content, end:max > 0 && y >= max-1 };
    p.progress?.(max > 0 ? Math.round(y / max * 100) : 0);
  }
  function layout(size: Size) {
    if (!size.width || !size.height) return;
    const old = content;
    content = size;
    if (episode !== p.episode) {
      episode = p.episode;
      record(0);
      scroll?.scrollTo({ y:0, animated:false });
      return;
    }
    if (!height || old?.width === size.width) return;
    const saved = p.positions[p.id];
    if (!saved?.y || saved.episode !== episode) return;
    const anchor = Math.min(height / 4, 100);
    max = Math.max(0, size.height - height);
    const target = saved.size.width === size.width ? saved.y : (saved.y + anchor) / saved.size.height * size.height - anchor;
    record(saved.end ? max : target);
    scroll?.scrollTo({y,animated:false});
  }
  return <Scroll ref={ref => {scroll=ref;}} testID={"media-scroll-"+p.id}
    smoothWheel scrollEventThrottle={32}
    class={p.paper ? "flex-1 bg-[#FBF8F1] dark:bg-[#161513]" : "flex-1"}
    onLayout={e => {
      if (!e.bounds.size.height) return;
      height=e.bounds.size.height;
      if (content && !max) {
        const size=content;
        content=undefined;
        layout(size);
      }
    }}
    onScroll={e => {
      height = e.size.height;
      max = Math.max(0,e.contentSize.height-height);
      record(e.offset.y);
    }}
    onScrollEnd={e => record(e.offset.y)}>
    <View testID={"media-text-"+p.id} onLayout={e => layout(e.bounds.size)}
      class={chat ? "px-4 py-4 gap-3" : "px-7 py-6 pb-16 items-center"}>
      {p.children}
    </View>
  </Scroll>;
}
