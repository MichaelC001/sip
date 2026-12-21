/**
 * [INPUT]: SipShell、分组排序和本地文件夹接口的合成数据。
 * [OUTPUT]: 挂载隔离的订阅窗口。模拟剪藏目录与普通笔记目录。
 * [POS]: Folders.test.tsx 验证添加、改名和移除。测试不访问用户目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel, settingsSection } from "../src/store/appStore";
import type { ObsidianSource, RssArticle, UnifiedSettings } from "../src/types";

const folderPath = "/demo/Clip";
let sources: ObsidianSource[] = [];
const sample = "风中的书页";
activeChannel.set({mode:"settings",section:"folders",label:"设置"});
settingsSection.set("folders");
let folders:string[]=[];
sipApi.bootstrap = async()=>({qiaomuSources:[],personalFeeds:[],shows:[],folders,settings:{providers:[],subcast:{}} as unknown as UnifiedSettings});
sipApi.createFolder=async name=>({folders:folders=[...folders,name]});
sipApi.moveFolder=async(name,up)=>{
  const i=folders.indexOf(name);
  const j=up?i-1:i+1;
  if(j<0||j>=folders.length)throw new Error("超出分组范围");
  const copy=[...folders];
  [copy[i],copy[j]]=[copy[j],copy[i]];
  return {folders:folders=copy};
};
sipApi.renameFolder=async(old,name)=>({folders:folders=folders.map(f=>f===old?name:f),personalFeeds:[],showGroups:{}});
sipApi.deleteFolder=async name=>({folders:folders=folders.filter(f=>f!==name),personalFeeds:[],showGroups:{}});
sipApi.detectAgents = async()=>({agents:[]});
sipApi.tasks = async()=>({tasks:[]});
sipApi.discoverObsidianVaults = async()=>({vaults:[{name:"阅读笔记",path:"/demo",
  suggestedFolders:[{name:"Clip",path:folderPath,mdCount:1,sample}]}]});
sipApi.pickLocalFolder = async()=>({path:"/demo/Notes/"});
sipApi.addObsidianSource = async p=>{
  if(p.writebackMode!=="readonly" || !p.recursive) throw new Error("未按只读方式添加");
  const source:ObsidianSource={id:p.folderPath,folderPath:p.folderPath,name:p.name!,writebackMode:"readonly",
    recursive:true,vaultRoot:"/demo",enabled:true,fileCount:1,unreadCount:1,lastScanAt:1,createdAt:1};
  sources=[...sources,source];
  return {source,sources,scan:{indexed:1,removed:0,revision:100}};
};
sipApi.updateLocalFolder = async p=>{
  sources=sources.map(s=>s.id===p.id?{...s,...p}:s);
  return {sources};
};
sipApi.deleteObsidianSource = async id=>({sources:sources=sources.filter(s=>s.id!==id)});
function article(id:string) {
  const source=sources.find(s=>s.id===id)!;
  return {id:"obsdoc:"+id,sourceId:id,sourceName:source.name,origin:"obsidian",title:id===folderPath?sample:"第二个文件夹的笔记",
    isRead:false,summary:"[读书笔记](https://example.org)",contentHtml:"读书笔记",link:"",publishedTs:1,highlightCount:1} as RssArticle;
}
sipApi.listArticles = async p=>({articles:p.sourceId?[article(p.sourceId)]:sources.map(s=>article(s.id))});
sipApi.getArticle = async id=>({article:{...article(id.slice(7)),isRead:true}});
mount(()=><Window id="main" title="Sip" defaultSize={{width:1160,height:800}} titleBar={{style:"hidden",height:36}}><SipShell/></Window>);
