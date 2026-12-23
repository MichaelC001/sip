/**
 * [INPUT]: 首位导入 selectionStorageHook 控制划线记忆色持久化读回与写入失败；静态引入 firstTouch 和 briefingVideo 供原生测试解包。选文工具栏、真实 MediaTranscriptBody 和三类合成选文。内存替换翻译与可控延迟写入。
 * [OUTPUT]: 原生浮条、右键划线入口、真实字幕行内/浮层选文、翻译弹窗和可核对的入库/锁定状态。
 * [POS]: 隔离用户收藏，供 Selection.test.tsx 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {armFailNextHighlightWrite,releaseHighlightRead} from "./selectionStorageHook";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import {mount,Overlay,signal,Text,View} from "nsh";
import {Window} from "nsh/desktop";
import {sipApi} from "../src/api/client";
import {SelectionBar,SelectionTranslation,selectionAction} from "../src/components/SelectionTools";
import {MediaTranscriptBody} from "../src/components/MediaTranscriptBody";
import {articlePassage,bookPassage,mediaPassage,type Passage} from "../src/store/selection";
import {activeBookDetail} from "../src/store/bookStore";
import {HighlightsView} from "../src/components/HighlightsView";
import {activeChannel,activeEpisodeDetail,highlights,vocabBook} from "../src/store/appStore";
import type {BookDetailPayload,BookItem,EpisodeDetail,RssArticle,VocabBookResponse,BookLookupResponse} from "../src/types";

const sentence="Listen to the river.";
const article=articlePassage({id:"a",sourceName:"声音散步",link:"https://example.org/river"} as RssArticle,
  "河边的清晨","river",sentence,14);
const book=bookPassage({id:"b",title:"河流",author:"河岸"} as BookItem,
  {text:"river",sentence,cfi:"epubcfi(/6/4)",page:8},"春日");
const episodeDetail={episode:{id:"p",title:"沿河",videoId:"v"},show:{title:"散步"},
  transcript:{segments:[{text:sentence,start:18,end:21}]},study:{offset:2},zh:["听听河流。"]} as unknown as EpisodeDetail;
const media=mediaPassage(episodeDetail,0,sentence);

const deferSave=signal(false);
const saveAttempts=signal(0);
const held=signal(false);
const subtitleOpen=signal(false);
let selectSubtitleForTest:((idx:number,text:string,bounds?:{origin:{x:number;y:number};size:{width:number;height:number}}|null)=>void)|null=null;
const pendingSaves:Array<{resolve:()=>void;reject:(e:Error)=>void}>=[];

sipApi.bookLookup=async()=>({translation:"河流"} as BookLookupResponse);
sipApi.addHighlight=async payload=>{
  saveAttempts.update(n=>n+1);
  if(deferSave()){
    await new Promise<void>((resolve,reject)=>{pendingSaves.push({resolve,reject});});
  }
  return {highlight:{timeLabel:"",quoteZh:"",note:"",...payload,id:payload.sourceId,createdAt:0}};
};
sipApi.addVocabWord=async item=>({words:[item]} as unknown as VocabBookResponse);
sipApi.getBookDetail=async id=>({book:{id,lastCfi:"old",lastPage:1},appearance:{},prompts:[]} as unknown as BookDetailPayload);
sipApi.getEpisodeDetail=async id=>({episode:{id,title:"沿河",progress:80},study:{offset:3}} as unknown as EpisodeDetail);
const selected=signal<Passage|null>(null);
const latest=()=>highlights()[0];
const word=()=>vocabBook()?.words[0];
mount(()=><Window id="main" title="选文" defaultSize={{width:900,height:650}}>
  <View class="flex-1 items-center justify-start pt-4 gap-3 bg-[#FAF9F6]">
    <View class="flex-row flex-wrap gap-3">
      <View testID="article" onPress={()=>selected.set(article)}><Text>文章</Text></View>
      <View testID="book" onPress={()=>selected.set(book)}><Text>电子书</Text></View>
      <View testID="media" onPress={()=>selected.set(media)}><Text>播客</Text></View>
      <View testID="context-color" onPress={()=>selectionAction("color",{passage:()=>article,close:()=>selected.set(null)})}><Text>右键划线</Text></View>
      <View testID="release-highlight-read" onPress={()=>releaseHighlightRead()}><Text>释放读回</Text></View>
      <View testID="fail-next-color-write" onPress={()=>armFailNextHighlightWrite()}><Text>失败一次</Text></View>
      <View testID="defer-save" onPress={()=>deferSave.set(!deferSave())}><Text>挂起写入</Text></View>
      <View testID="resolve-save" onPress={()=>{pendingSaves.shift()?.resolve();}}><Text>完成写入</Text></View>
      <View testID="reject-save" onPress={()=>{pendingSaves.shift()?.reject(new Error("save failed"));}}><Text>失败写入</Text></View>
      <View testID="dismiss-selection" onPress={()=>selected.set(null)}><Text>关闭浮条</Text></View>
      <View testID="show-subtitle" onPress={()=>subtitleOpen.set(!subtitleOpen())}><Text>字幕组件</Text></View>
      <View testID="subtitle-select-overlay" onPress={()=>selectSubtitleForTest?.(0,"river",{origin:{x:220,y:220},size:{width:80,height:20}})}><Text>字幕选词</Text></View>
    </View>
    <Text>{`attempts:${saveAttempts()}|hold:${held()?1:0}`}</Text>
    <Text class="text-[22px]">{sentence}</Text>
    <If when={subtitleOpen()}>
      <View style={{width:620,height:260}}>
        <MediaTranscriptBody
          detail={()=>episodeDetail}
          activeSegmentIndex={()=>0}
          autoFetchingSub={()=>false}
          enginePickerOpen={()=>false}
          setEnginePickerOpen={()=>{}}
          onSeek={()=>{}}
          onRegisterSelectForTest={fn=>{selectSubtitleForTest=fn;}}
        />
      </View>
    </If>
    <View testID="library" onPress={()=>{
      highlights.update(items=>items.map(h=>h.sourceKind==="media"?{...h,sourceUrl:""}:h));
      activeChannel.set({mode:"highlights",label:"金句"});
    }}><Text>金句</Text></View>
    <If when={activeChannel().mode==="highlights"}>
      <View style={{width:840,height:380}}><HighlightsView/></View>
    </If>
    <If when={activeBookDetail()}>{d=><Text>{d().book.lastCfi+"@"+d().book.lastPage}</Text>}</If>
    <If when={activeEpisodeDetail()}>{d=><Text>{d().episode.id+"@"+d().episode.progress}</Text>}</If>
    <If when={!!word()}><Text>{[word()?.word,word()?.meaning,word()?.episodeId,word()?.sentence].join("|")}</Text></If>
    <If when={!!latest()}>
    <Text>{[latest()?.sourceId,latest()?.sourceTitle,latest()?.sourceAuthor,latest()?.sourceUrl].join("|")}</Text>
    <Text>{[latest()?.quoteOrig,latest()?.quoteZh,latest()?.positionOrder,latest()?.timeLabel,latest()?.timestampSec].join("|")}</Text>
    <Text>{[latest()?.color,latest()?.note,latest()?.tags?.join(","),highlights().length].join("|")}</Text>
    </If>
    <If when={selected()}>{p=>
      <Overlay anchor={{origin:{x:420,y:420},size:{width:60,height:24}}} placement="top" offset={8}>
        <SelectionBar prefix="sample" passage={p} canLookup ask={()=>{}} hold={v=>held.set(v)} close={()=>selected.set(null)}/>
      </Overlay>}
    </If>
    <SelectionTranslation/>
  </View>
</Window>);
