/**
 * [INPUT]: 伴读栏提供单集、标签与纸色。Scroll 上报视口，内层 View 上报正文大小。
 * [OUTPUT]: MediaReadingScroll 记录当前标签的阅读位置。按排版宽度恢复正文或文末。
 * [POS]: 精读、导读与问答共用。问答与生成中的正文只滚动，不显示百分比。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, View, type ScrollRef, type Size } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { readingProgressMode } from "../store/readingProgress";
import { createReadingPosition, ReadingProgress } from "./ReadingProgress";

export type ReadingPosition = { episode: string; y: number; size: Size; end: boolean };
export type ReadingPositions = Partial<Record<"deep" | "guide" | "chat", ReadingPosition>>;

export function MediaReadingScroll(p: {
  id: keyof ReadingPositions;
  positions: ReadingPositions;
  episode: string;
  paper?: boolean;
  ready?: boolean;
  children: JSX.Element;
}) {
  const chat = p.id === "chat";
  let ref: ScrollRef | undefined;
  let content: Size | undefined;
  let episode = p.episode;
  let y = 0, height = 0, max = 0;
  const move = (target: number) => ref?.scrollTo({y:target, animated:false});
  const progress = createReadingPosition(move);
  const surface = () => p.paper ? "bg-[#FBF8F1] dark:bg-[#161513]" : "bg-background";
  effect(() => {
    if (episode === p.episode) return;
    episode = p.episode;
    y = max = 0;
    progress.reset();
    move(0);
    if (content) progress.measure(content.height);
  });

  function record(offset: number, scrolling: boolean) {
    y = Math.max(0, Math.min(max, offset));
    if (content && (chat || p.ready)) p.positions[p.id] = {episode, y, size:content, end:max>0 && y>=max-1};
    progress.record(y, max, scrolling);
  }

  function layout(size: Size) {
    if (!size.width || !size.height) return;
    const old = content;
    content = size;
    progress.measure(size.height);
    if (!height) return;
    max = Math.max(0, size.height - height);
    const prior = p.positions[p.id];
    if (old?.width === size.width || !prior?.y || prior.episode !== episode) {
      progress.record(y, max, false);
      return;
    }
    const anchor = Math.min(100, height/4);
    const target = prior.size.width === size.width ? prior.y : (prior.y + anchor) / prior.size.height * size.height - anchor;
    record(prior.end ? max : target, false);
    move(y);
  }

  return <View class="flex-1 relative overflow-hidden" onLayout={e=>progress.height.set(e.bounds.size.height)}>
    <Scroll ref={r=>{ref=r;}} testID={"media-scroll-"+p.id}
      smoothWheel scrollEventThrottle={32} class={chat ? "flex-1" : "flex-1 "+surface()}
      onLayout={e=>{
        const first = !height;
        height=e.bounds.size.height;
        if (!content || !height) return;
        if (first) {
          const size=content;
          content=undefined;
          layout(size);
        } else {
          // 首次附加页脚会缩短视口。恢复文末时要对齐新的可滚动范围。
          const atEnd = !chat && p.ready && max > 0 && y >= max - 1;
          max=Math.max(0, content.height-height);
          if (atEnd && y !== max) {
            record(max,false);
            move(y);
          } else {
            progress.record(y,max,false);
          }
        }
      }}
      onScroll={e=>{
        max=Math.max(0,(content?.height ?? e.contentSize.height) - (height || e.size.height));
        record(e.offset.y,true);
      }}
      onScrollEnd={e=>record(e.offset.y,true)}>
      <View testID={"media-text-"+p.id} onLayout={e=>layout(e.bounds.size)}
        class={chat ? "px-4 py-4 gap-3" : readingProgressMode()==="scroll" ? "pl-3 pr-11 py-6 pb-16 items-center" : "px-7 py-6 pb-16 items-center"}>
        {p.children}
      </View>
    </Scroll>
    <ReadingProgress id={"media-progress-"+p.id} enabled={!chat && !!p.ready} surface={surface()} state={progress}/>
  </View>;
}
