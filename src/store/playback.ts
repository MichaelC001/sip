/**
 * [INPUT]: 当前窗口、节目时间轴和播放器动作。
 * [OUTPUT]: 新句开始即结束前句的停留。转发文稿搜索。索引字幕结束时间。注册唯一的播放器快捷键接收方，统一处理全屏、退出和画面点按。
 * [POS]: SipShell 先判断焦点和弹窗。MediaWorkspace 挂载期间才响应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal } from "nsh";
import { currentWindow, type WindowMode } from "nsh/desktop";
import { mediaFullscreen } from "./appStore";

export type PlayerAction = "find"|"toggle"|"back"|"forward"|"shortBack"|"shortForward"|"previous"|"next"|"full"|"captions"|"faster"|"slower"|"mute"|"louder"|"quieter"|"larger"|"smaller"|"exit";
let receiver:((action:PlayerAction)=>void)|null=null;
let playingGetter:(()=>boolean)|null=null;
export function hasMediaPlayer(): boolean { return receiver !== null; }
export function isMediaPlaying(): boolean { return Boolean(playingGetter?.()); }
export function playerAction(action:PlayerAction){receiver?.(action);}

export function mediaSurface(handle:(action:PlayerAction)=>void, playing:()=>boolean, video:()=>boolean){
  const visible=signal(true), interacting=signal(false);
  let hide:ReturnType<typeof setTimeout>|undefined;
  let click:ReturnType<typeof setTimeout>|undefined;
  let previous:WindowMode="normal";
  const win=currentWindow();
  const unsubscribe=win?.on("modeChange",e=>{
    if(!e.minimized && e.mode!=="fullScreen" && mediaFullscreen())mediaFullscreen.set(false);
  });
  function fullscreen(next:boolean){
    if(next===mediaFullscreen() || (next && !video()))return;
    if(next)previous=win?.state()?.mode??"normal";
    mediaFullscreen.set(next);
    if(previous!=="fullScreen")win?.setMode(next?"fullScreen":previous);
  }
  function wake(){
    clearTimeout(hide);
    visible.set(true);
    if(mediaFullscreen() && playing() && !interacting())hide=setTimeout(()=>visible.set(false),2500);
  }
  function cancelClick(){clearTimeout(click);click=undefined;}
  function press(count:number){
    if(count===2 || (count===1 && click!==undefined)){
      cancelClick();
      fullscreen(!mediaFullscreen());
    }else if(count===0){
      handle("toggle");
    }else if(count===1){
      click=setTimeout(()=>{click=undefined;handle("toggle");},300);
    }
  }
  const receive=(action:PlayerAction)=>{
    if(action==="exit" && interacting())return;
    wake();
    cancelClick();
    if(action==="full")fullscreen(!mediaFullscreen());
    else if(action==="exit")fullscreen(false);
    else handle(action);
  };
  receiver=receive;
  playingGetter=playing;
  effect(wake);
  cleanup(()=>{
    if(receiver===receive)receiver=null;
    if(playingGetter===playing)playingGetter=null;
    unsubscribe?.();
    cancelClick(); clearTimeout(hide);
    fullscreen(false);
  });
  return {fullscreen,press,cancelClick,wake,visible,interacting};
}

// 按结束时间二分，保留重叠时先出现的句子。乱序字幕沿用逐条判断。
export function subtitleAt(lines: readonly {start:number;end:number}[]) {
  const ordered=lines.every((line,i)=>!i || (line.start>=lines[i-1].start && line.end>=lines[i-1].end));
  return (time:number)=>{
    if (!ordered) {
      const active = lines.findIndex(l => l.start <= time && time < l.end);
      return active >= 0 ? active : lines.findIndex(l => l.start <= time && time <= l.end + 0.35);
    }
    let lo=0,hi=lines.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(lines[mid].end+0.35<time)lo=mid+1;
      else hi=mid;
    }
    // 只在空隙保留末句。点下一句开头时不能被上一句的 350ms 余量拦住。
    while (lo + 1 < lines.length && lines[lo].end <= time && lines[lo + 1].start <= time) lo++;
    return lo<lines.length && lines[lo].start<=time ? lo : -1;
  };
}
