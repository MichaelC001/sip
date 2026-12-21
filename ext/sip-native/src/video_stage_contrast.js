/**
 * [INPUT]: video_stage_audit 提供已取色的顶角、成组图例、分镜时间窗和填字前的采样入口。
 * [OUTPUT]: 跨镜图注在三次采样中位置不变且字色难辨时，返回图注用色和细字补墨规则。成组亮色图例只补暗边，保留原色。
 * [POS]: 仅预检调用。每帧合读一条底色样本。原片已有的角标取色和交接优先。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({corners, legends = [], cues, inks, frame, light, ratio, remaining}) => {
  // 先看同一行字在别的镜头是否清楚。排除一直淡印的装饰。
  // 同镜至少两处同色图注同时难读，再复测这组字和邻近的短注。
  const weak = 2.65, clear = 4.2;
  const same = (a,b) => a.key === b.key && a.text === b.text && a.from === b.from;
  const jobs = new Map();
  for (const a of corners) {
    if (a.bg.filter(y => ratio(y,a.fg) < weak).length < a.bg.length*.6 ||
        !corners.some(b => b.canvas === a.canvas && same(a,b) && b.shot !== a.shot &&
          b.bg.filter(y => ratio(y,b.fg) >= clear).length > b.bg.length*.6)) continue;
    if (!jobs.has(a.shot)) jobs.set(a.shot, []);
    jobs.get(a.shot).push(a);
  }
  const paired = list => list.some(a => list.some(b => a.text !== b.text &&
    a.from === b.from && Math.abs(a.slot.x-b.slot.x) > a.slot.width*.05));
  for (const [shot, list] of jobs) {
    if (cues[shot].endSec-cues[shot].startSec < 1.5 || !paired(list) ||
        list.some(a=>a.canvas!==list[0].canvas) ||
        inks.some(rule=>rule.shot===shot && rule.slot && rule.slot.y<=rule.slot.height*.3)) jobs.delete(shot);
  }
  // 一镜取三帧。底色明暗跨越字色时，再核对一次交接点。预算不足时不截断同一组图注。
  if (jobs.size*4 > Math.min(remaining,24)) return [];

  // 彩色图例靠色相区分对象。只认同列的彩色对照项，或紧贴说明行的彩色小标题。
  const channels=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16));
  const vivid=rgb=>Math.max(...rgb)-Math.min(...rgb)>=80 && light(...rgb)>=.45;
  function pairs({canvas, rows, shot}) {
    const {width,height}=canvas, unit=Math.min(width,height);
    const candidates=[];
    for (const a of rows) {
      const {align,font}=a.slot;
      if (!/^(left|right|start)$/.test(align) ||
          a.y-a.h/2<height*.12 || a.y+a.h/2>height*.73 || a.h>unit*.04 ||
          a.w>width*.28 || (a.x>width*.36 && a.x<width*.64) ||
          inks.some(c=>c.shot===shot && (c.text===a.text || c.plate || c.panel))) continue;
      const rgb=channels(a.from);
      if (!vivid(rgb)) continue;
      const edge=b=>b.x+(align==='right'?1:-1)*b.w/2;
      for (const b of rows) {
        if (b.text===a.text || b.from===a.from || b.slot.align!==align ||
            Math.abs(edge(a)-edge(b))>a.h || Math.abs(b.y-a.y)<(a.h+b.h)*.65) continue;
        const other=channels(b.from);
        const column=font===b.slot.font && Math.abs(edge(a)-edge(b))<=a.h*.25 &&
          vivid(other) && rgb.some((v,i)=>Math.abs(v-other[i])>=80);
        const heading=b.y>a.y && b.y-a.y<=a.h*3.25 && b.h>a.h*1.12;
        if (column || heading) { candidates.push([a,b]); break; }
      }
    }
    return candidates;
  }
  const groups=legends.map(g=>({canvas:g.canvas,shot:g.shot,pairs:pairs(g)})).filter(g=>g.pairs.length);
  if (!jobs.size && !groups.length) return [];

  // 将同帧各行落笔前的底色缩到一条带上，读回次数不随行数增长。
  const cols=24, rows=8, maxLines=12, strip=document.createElement('canvas');
  strip.width=cols;
  strip.height=rows*maxLines;
  const paint=strip.getContext('2d',{willReadFrequently:true});
  paint.imageSmoothingEnabled=false;
  function sample(canvas, t, targets, seen) {
    if (remaining<=0) return [];
    remaining--;
    const list=[];
    const {width,height}=canvas, unit=Math.min(width,height);
    paint.clearRect(0,0,strip.width,strip.height);
    const marks=frame(canvas,t,(ctx,args,m,b) => {
      if (ctx.canvas !== canvas || (targets && !targets.has(b.text))) return;
      seen?.add(b.text);
      if (list.length >= maxLines || m.b || m.c ||
          ctx.globalAlpha !== 1 || args.length !== 3 || b.text !== args[0] ||
          !Number.isFinite(args[1]) || !Number.isFinite(args[2]) ||
          b.text.length > 40 || !/[\p{L}\p{N}]/u.test(b.text) ||
          !/^(left|right|start)$/.test(ctx.textAlign) || ctx.direction === 'rtl' ||
          (ctx.filter && ctx.filter !== 'none') || (ctx.shadowColor && ctx.shadowColor !== 'rgba(0, 0, 0, 0)')) return;
      const l=b.x-b.w/2, top=b.y-b.h/2, from=ctx.fillStyle;
      if (l<0 || top<0 || l+b.w>width || top+b.h>height || !/^#[\da-f]{6}$/i.test(from)) return;
      if (!targets && (top+b.h>height*.30 || b.h<unit*.014 || b.h>unit*.048 || b.w>width*.38 ||
          (l>width*.18 && l+b.w<width*.82))) return;
      const rgb=channels(from);
      if (!targets && Math.max(...rgb)-Math.min(...rgb)>76) return;
      const slot={width,height,x:args[1]*m.a+m.e,y:args[2]*m.d+m.f,sx:m.a,sy:m.d,
        font:ctx.font,align:ctx.textAlign,baseline:ctx.textBaseline};
      const key=JSON.stringify(slot);
      paint.drawImage(canvas,l,top,b.w,b.h,0,list.length*rows,cols,rows);
      list.push({box:b,key,slot,text:b.text,from,rgb,fg:light(...rgb),head:top+b.h<=height*.12});
    });
    if (!marks) return targets ? null : [];
    if (!list.length) return [];
    const pixels=paint.getImageData(0,0,cols,list.length*rows).data;
    const result=[];
    for (const [i,a] of list.entries()) {
      if (!marks.includes(a.box) || list.some(b=>b!==a && a.key===b.key)) continue;
      const bg=[];
      for (let j=i*cols*rows*4;j<(i+1)*cols*rows*4;j+=4) {
        if (pixels[j+3]!==255) break;
        bg.push(light(pixels[j],pixels[j+1],pixels[j+2]));
      }
      if (bg.length===cols*rows) result.push({...a,bg:bg.sort((a,b)=>a-b)});
    }
    return result;
  }
  // 在原色相上分别试深墨与亮墨。按较难读的一端评分，保护原来清楚的笔画。
  const tail=.12;
  const quantile=(bg,p)=>bg[Math.floor((bg.length-1)*p)];
  const median=a=>quantile(a.bg,.5);
  const score=(a,fg)=>quantile(a.bg.map(y=>ratio(y,fg)).sort((a,b)=>a-b),tail);
  function shade(a, dark) {
    const origin=dark?Math.min(...a.rgb):Math.max(...a.rgb);
    const rgb=a.rgb.map(c=>Math.round((dark?1:254)+(c-origin)*.085));
    return {fg:light(...rgb), to:'#'+rgb.map(x=>x.toString(16).padStart(2,'0')).join('')};
  }
  function choose(group, a) {
    const choices=[];
    for (const dark of [true,false]) {
      const {fg,to}=shade(a,dark);
      const scores=group.map(x=>score(x,fg));
      // 图注可以从清楚变为难读，也可以反过来。只接受一次单向交接。
      const edge=a.head ? [0,2].find(i=>scores[i]<3 && score(group[i],a.fg)>=3.5) : undefined;
      const minimum=Math.min(...scores.filter((_,i)=>i!==edge));
      if (minimum<2.75 || group.some((r,i)=>i!==edge &&
          (ratio(median(r),fg)<3 || scores[i]<score(r,a.fg) ||
           r.bg.filter(y=>ratio(y,a.fg)>=3 && ratio(y,fg)<weak).length>r.bg.length*tail))) continue;
      choices.push({score:minimum,to,fg,edge,other:edge===undefined ? undefined : shade(a,!dark)});
    }
    return choices.sort((x,y)=>y.score-x.score)[0];
  }
  function crossing(lines, ts) {
    const edge=lines[0].choice.edge;
    if (lines.length<2 || lines.some(r=>r.choice.edge!==edge)) return;
    // 以两种字色各自最弱的一行为准，在两次采样之间估计对比度相等的时刻。
    function difference(i) {
      const opposite=Math.min(...lines.map(r=>score(r.group[i],r.choice.other.fg)));
      const revised=Math.min(...lines.map(r=>score(r.group[i],r.choice.fg)));
      return Math.log(revised/opposite);
    }
    const from=difference(1), to=difference(edge);
    if (!(from>0 && to<0)) return;
    return ts[1]+(ts[edge]-ts[1])*from/(from-to);
  }
  const fixes=[];
  for (const [shot, anchors] of jobs) {
    const {startSec,endSec}=cues[shot];
    const ts=[.18,.52,.84].map(p=>startSec+p*(endSec-startSec));
    const samples=ts.map(t=>sample(anchors[0].canvas,t));
    const stable=[];
    for (const a of samples[1]) {
      const group=samples.map(all=>all.find(b=>same(a,b)));
      if (group.every(Boolean)) stable.push({a,group});
    }
    const titles=stable.map(r=>r.a).filter(a=>anchors.some(hit=>same(a,hit)));
    if (!paired(titles)) continue;
    const accepted=[];
    for (const {a,group} of stable) {
      const {slot,text,from}=a;
      // 编号须与同一行的图注同色。保留单个数值、强调色以及仅短暂掠过的亮纹。
      const peer=a.head && titles.some(b=>b.from===from && Math.abs(b.slot.y-slot.y)<=a.box.h*.5);
      if (!peer && !/\p{L}.*\p{L}/u.test(text)) continue;
      if (group.filter(b=>ratio(median(b),b.fg)<(peer?3.5:weak)).length<2) continue;
      const choice=choose(group,a);
      if (choice && (!peer || choice.score>=3.8)) {
        accepted.push({a,group,choice});
      }
    }
    if (!paired(titles.filter(a=>accepted.some(r=>r.a===a)))) continue;
    // 版头同一帧换色。再次实绘交接点，逐行核对两种字色都能读清。
    const switches=accepted.filter(r=>r.choice.edge!==undefined);
    if (switches.length) {
      const time=crossing(switches,ts);
      if (!Number.isFinite(time)) continue;
      const cross=sample(anchors[0].canvas,time);
      if (!switches.every(({a,choice})=>cross.some(b=>same(a,b) &&
          score(b,choice.other.fg)>=3.5 && score(b,choice.fg)>=3.5))) continue;
      for (const r of switches) r.time=time;
    }
    for (const {a:{slot,text,from,box},choice,time} of accepted) {
      const rule={shot,slot,text,from,tint:true,to:choice.to};
      if (choice.other) rule.turn={at:time,early:choice.edge===0,ink:choice.other.to};
      // 只给反差余量小的细字补墨。输出空间增宽不足一像素，字宽与锚点不变。
      if ((choice.other || choice.score<5) && box.h<=34 && slot.sx===slot.sy &&
          !/\b(?:bold|[6-9]00)\b/.test(slot.font)) rule.weight=Math.min(.68,box.h*.04);
      fixes.push(rule);
    }
  }
  // 先看镜中底色。明确失去反差才补采。给入镜后才出现的文字保留三次核对。
  remaining=Math.min(remaining,24);
  if (groups.length>remaining) return fixes;
  const pending=[];
  const poor=a=>a && a.bg.filter(y=>ratio(y,a.fg)<weak).length>a.bg.length*.55;
  for (const {canvas,shot,pairs} of groups) {
    const {startSec,endSec}=cues[shot];
    const words=new Set(pairs.flat().map(b=>b.text));
    function take(phase,seen) {
      try { return sample(canvas,startSec+(endSec-startSec)*phase,words,seen); }
      catch { return null; }
    }
    const middle=take(.52);
    if (!middle) continue;
    const hit=row=>middle.find(a=>a.text===row.text && a.from===row.from);
    const weakPairs=[];
    for (const [label,peer] of pairs) {
      const a=hit(label), b=hit(peer);
      if (poor(a) && b && !fixes.some(c=>c.shot===shot && c.text===a.text)) weakPairs.push({a,b});
    }
    if (weakPairs.length) pending.push({shot,take,weakPairs});
  }
  // 同列图例跨镜延续。先为整批留足早、中后、晚三个补采点，避免中途耗尽而突然丢失暗边。
  if (pending.length*3>remaining) return fixes;
  for (const {shot,take,weakPairs} of pending) {
    const seen=new Set(), late=take(.84), early=take(.20,seen);
    if (!late || !early) continue;
    let entering;
    for (const {a,b} of weakPairs) {
      const check=rows=>poor(rows.find(c=>same(c,a))) && rows.some(c=>same(c,b));
      if (!check(late)) continue;
      if (seen.has(a.text)) {
        if (!check(early)) continue;
      } else {
        entering ??= take(.68) || [];
        if (!check(entering)) continue;
      }
      const {slot,text,from,box}=a;
      if (slot.sx!==slot.sy || slot.sx<=0) continue;
      const rim=Math.min(box.h*.14,Math.min(slot.width,slot.height)*.003);
      const rule={shot,slot,text,from,to:from,tint:true,rim};
      if (!/\b(?:bold|[6-9]00)\b/.test(slot.font)) rule.weight=Math.min(.65,box.h*.026);
      fixes.push(rule);
    }
  }
  return fixes;
}
