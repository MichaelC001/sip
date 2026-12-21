/**
 * [INPUT]: video_stage_audit 提供成组行名和剩余取色预算。video_stage_clock 提供口播起音。
 * [OUTPUT]: inspect 复核静止的双行图。wrap 在同一横坐标沿两条原线同步读图。
 * [POS]: 只识别有实测旁白、等宽、同向的两条折线。用单精度对齐线宽。录制时核对原路径，不读像素。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(cues, inks) => {
  const clean = text => text.replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();

  // 两个行名都须在本镜旁白中单独出现。允许上下顺序与口播顺序不同。
  function timing(cue, rows, width, height) {
    if (!(cue?.speech >= 3 && cue.speech <= cue.endSec-cue.startSec+.01)) return;
    const clock = window.SipStage?.shot?.(cue.startSec);
    if (!clock || !cue.parts.every(p => p.marks?.length === [...clean(p.text)].length &&
        p.marks.every(x => Number.isFinite(x) && x>=0 && x<1))) return;
    const speech = cue.parts.map(p => clean(p.text)).join('');
    const pair = rows.filter(r => {
      if (r.x>width*.32 || r.y<height*.16 || r.w>width*.22 || r.alpha!==1) return false;
      const word=clean(r.text);
      return word.length>=2 && speech.includes(word) && speech.indexOf(word)===speech.lastIndexOf(word);
    }).sort((a,b) => a.y-b.y);
    if (pair.length!==2) return;
    const [a,b]=pair;
    if (Math.abs(a.x-b.x)>width*.055 || b.y-a.y<height*.1 ||
        Math.max(a.h,b.h)>1.35*Math.min(a.h,b.h) ||
        clean(a.text).includes(clean(b.text)) || clean(b.text).includes(clean(a.text))) return;
    const hits=pair.map(r => clock.at(r.text));
    if (!hits.every(Number.isFinite)) return;
    const from=Math.max(...hits,cue.startSec+.18*cue.speech);
    const until=Math.min(cue.endSec-.3,cue.startSec+cue.speech-.06);
    if (until-from<2.1) return;
    return {from,until,pair};
  }

  // 只临时观察这一张画布。原画仍由作者画一次，复杂路径、旋转、裁切和虚线不参与。
  function capture(canvas, draw) {
    let ctx;
    try { ctx=canvas.getContext('2d'); } catch { draw(); return; }
    if (!ctx) { draw(); return; }
    const curves=[], hooks=[];
    let points, first, invalid=false;
    const stop=()=>{ points=undefined; };
    const hook=(name, before)=>{
      const fn=ctx[name];
      if (!fn) return;
      if (Object.hasOwn(ctx,name)) throw Error();
      Object.defineProperty(ctx,name,{configurable:true,writable:true,value:function(...args) {
        if (this===ctx && !invalid) {
          try { before(...args); } catch { invalid=true; }
        }
        return fn.apply(this,args);
      }});
      hooks.push(name);
    };
    try {
      hook('beginPath',()=>{points=[];});
      hook('moveTo',(x,y)=>{
        if (!points || points.length || !Number.isFinite(x) || !Number.isFinite(y)) return stop();
        first=ctx.getTransform();
        if (!(first.a>0 && first.d>0) || first.b || first.c) return stop();
        points.push([x*first.a+first.e,y*first.d+first.f]);
      });
      hook('lineTo',(x,y)=>{
        if (!points?.length || points.length>=1201 || !Number.isFinite(x) || !Number.isFinite(y)) return stop();
        const u=x*first.a+first.e, step=u-points.at(-1)[0];
        if (step<=0 || step>canvas.width*.045) return stop();
        points.push([u,y*first.d+first.f]);
      });
      hook('stroke',(...args)=>{
        const line=points;
        stop();
        if (args.length || !line || line.length<32 || ctx.globalAlpha<.8 ||
            ctx.globalCompositeOperation!=='source-over' || ctx.getLineDash().length ||
            ctx.lineWidth*first.a>Math.min(canvas.width,canvas.height)*.008 ||
            (ctx.filter && ctx.filter!=='none') || !/^#[\da-f]{6}$/i.test(ctx.strokeStyle)) return;
        const left=line[0][0], right=line.at(-1)[0], w=canvas.width, h=canvas.height;
        if (left<w*.1 || right>w*.98 || right-left<w*.46) return;
        const ys=line.map(p=>p[1]), top=Math.min(...ys), bottom=Math.max(...ys);
        if (top<h*.12 || bottom-top<h*.023 || bottom-top>h*.26) return;
        const color=ctx.strokeStyle;
        // 不把几百个原始点写回 HTML。核对整条折线，避免包围盒相同但峰位变动。
        let shape=0;
        for (const [x,y] of line) {
          shape=Math.imul(31,shape)+Math.round(x*32)|0;
          shape=Math.imul(31,shape)+Math.round(y*32)|0;
        }
        // Chromium 以单精度读回线宽。只统一签名精度，原画仍使用作者的笔宽。
        const key=[line.length,shape,Math.fround(ctx.lineWidth),color].join('/');
        curves.push({left,right,top,bottom,color,key,line});
      });
      for (const method of ['closePath','rect','roundRect','arc','arcTo','ellipse','quadraticCurveTo',
        'bezierCurveTo','translate','scale','rotate','setTransform','resetTransform','transform','restore','fill']) {
        hook(method,stop);
      }
      hook('clip',()=>{invalid=true;});
    } catch { invalid=true; }
    try { draw(); }
    finally { for (const key of hooks) delete ctx[key]; }
    if (!invalid && curves.length===2) return curves.sort((a,b)=>a.top-b.top);
  }

  // 同一画布、同一轴段，两条线均留出文字和字幕间距。不同采样密度可共用一把横尺。
  function aligned(curves,pair,canvas,safeTop,marks) {
    if (!curves) return false;
    const [a,b]=curves, h=canvas.height;
    if (Math.abs(a.left-b.left)>.5 || Math.abs(a.right-b.right)>.5 ||
        b.top-a.bottom<h*.045 || b.bottom>safeTop*h-.035*h) return false;
    const margin=Math.min(h,canvas.width)*.027;
    if (marks.some(r=>!pair.includes(r) && r.x+r.w/2>a.left-margin && r.x-r.w/2<a.right+margin &&
        r.y+r.h/2>a.top-margin && r.y-r.h/2<b.bottom+margin)) return false;
    return curves.every((c,i)=>{
      const row=pair[i];
      return row.x+row.w/2 < c.left-h*.01 && row.y>c.top-h*.06 && row.y<c.bottom+h*.06;
    });
  }

  // 先核对原始路径，再核对图内像素。已有移动读数、动线或行进标记时保持原画。
  function inspect(legends,safeTop,other,remaining) {
    const rules=[];
    if (remaining<2 || document.querySelectorAll('canvas').length!==1) return rules;
    let attempts=0;
    for (const {shot,canvas,rows,marks=rows} of legends) {
      if (attempts>=3 || remaining<2) break;
      if (other.some(r=>r.shot===shot) || !canvas.isConnected) continue;
      const cue=cues[shot], {width,height}=canvas;
      const span=timing(cue,rows,width,height);
      if (!span) continue;
      attempts++;
      const {from,until,pair}=span;
      try {
        const at = p => {
          const lines=capture(canvas,()=>window.__sipVideoSeek(from+(until-from)*p));
          if (!window.__sipLastSeekError && aligned(lines,pair,canvas,safeTop,marks)) return lines;
        };
        const curves=at(.07);
        if (!curves) continue;
        const [a,b]=curves;
        const scratch=document.createElement('canvas');
        scratch.width=192; scratch.height=96;
        const pen=scratch.getContext('2d',{willReadFrequently:true});
        const sample = p => {
          const next=at(p);
          if (!next || !next.every((c,i)=>c.key===curves[i].key && c.line.every(
            ([x,y],j)=>x===curves[i].line[j][0] && y===curves[i].line[j][1]))) return;
          pen.drawImage(canvas,a.left,a.top-6,a.right-a.left,b.bottom-a.top+12,0,0,192,96);
          remaining--;
          return pen.getImageData(0,0,192,96).data;
        };
        const one=sample(.61), two=one && sample(.91);
        if (!two || !one.every((n,i)=>n===two[i])) continue;
        rules.push({shot,trace:{width,height,from,until,keys:curves.map(c=>c.key)}});
      } catch {} // 无法确认静止时不添加读点。
      finally { window.__sipLastSeekError=''; }
    }
    return rules;
  }

  // 对原折线做分段线性定位。横坐标来自同一时钟，绝不按两条线各自的弧长前进。
  function locate(line,x) {
    let i=1;
    while (i<line.length-1 && line[i][0]<x) i++;
    const [x0,y0]=line[i-1], [x1,y1]=line[i];
    return [x,y0+(y1-y0)*(x-x0)/(x1-x0)];
  }
  // 游标掠过明显的折返点后，沿原色留一道很短的波纹。密集波形不逐点强调。
  function echo(ctx,line,x,span,s) {
    const reach=span*.028;
    const turns=[];
    for (let i=1;i<line.length-1;i++) {
      const [u,y]=line[i];
      if (u-reach<=line[0][0] || u+reach>=line.at(-1)[0] ||
          (y-line[i-1][1])*(y-line[i+1][1])<=0) continue;
      const a=y-locate(line,u-reach)[1], b=y-locate(line,u+reach)[1];
      if (a*b>0 && Math.min(Math.abs(a),Math.abs(b))>6*s) turns.push(line[i]);
    }
    if (turns.length>6) return;
    for (const [u,y] of turns) {
      const age=(x-u)/span/.12;
      if (age<0 || age>=1) continue;
      const ring=new Path2D();
      ring.arc(u,y,s*(10+19*age*(2-age)),0,Math.PI*2);
      ctx.lineWidth=s*(3.4-1.3*age);
      ctx.globalAlpha*=.83*(1-age);
      ctx.stroke(ring);
      break;
    }
  }
  function paint(canvas,curves,u) {
    const ctx=canvas.getContext('2d');
    const side=Math.min(canvas.width,canvas.height), s=side/1080;
    const left=Math.max(...curves.map(c=>c.left)), right=Math.min(...curves.map(c=>c.right));
    const x=left+(right-left)*u;
    const points=curves.map(c=>locate(c.line,x));
    const opacity=Math.min(1,u*14,(1-u)*14);
    ctx.save();
    try {
      ctx.setTransform(1,0,0,1,0,0);
      ctx.globalCompositeOperation='source-over';
      ctx.shadowColor='transparent'; ctx.filter='none'; ctx.setLineDash([]);
      ctx.lineCap='round';ctx.lineJoin='round';
      const guide=new Path2D();
      guide.moveTo(...points[0]); guide.lineTo(...points[1]);
      ctx.lineWidth=2*s;ctx.globalAlpha=opacity*.39;ctx.strokeStyle=curves[0].color;
      ctx.stroke(guide);
      curves.forEach(({color,line},i)=>{
        const start=Math.max(left,x-(right-left)*.115);
        const trail=new Path2D();
        trail.moveTo(...locate(line,start));
        for (const p of line) if (p[0]>start && p[0]<x) trail.lineTo(...p);
        trail.lineTo(...points[i]);
        const ink=ctx.createLinearGradient(start,0,x,0);
        ink.addColorStop(0,color+'00');ink.addColorStop(1,color);
        ctx.strokeStyle=ink;
        ctx.globalAlpha=opacity*.19;ctx.lineWidth=s*17;ctx.stroke(trail);
        ctx.globalAlpha=opacity;ctx.lineWidth=s*7;ctx.stroke(trail);
        const dot=new Path2D();
        dot.arc(...points[i],10*s,0,Math.PI*2);
        const [r,g,b]=color.match(/[\da-f]{2}/gi).map(v=>parseInt(v,16));
        ctx.lineWidth=5*s;
        ctx.strokeStyle=(.21*r+.72*g+.07*b)>135 ? '#18242e':'#fffef8';
        ctx.fillStyle=color;
        ctx.stroke(dot); ctx.fill(dot);
        ctx.strokeStyle=color;
        echo(ctx,line,x,right-left,s);
      });
    } finally { ctx.restore(); }
  }

  function wrap(draw) {
    return t=>{
      const rules=inks.length ? inks : window.__sipVideoSeek?.previewInks;
      const target=Array.isArray(rules) && rules.find(r=>r.trace && t>r.trace.from && t<r.trace.until)?.trace;
      if (!target) return draw(t);
      const canvas=document.querySelectorAll('canvas');
      if (canvas.length!==1 || canvas[0].width!==target.width || canvas[0].height!==target.height) return draw(t);
      const lines=capture(canvas[0],()=>draw(t));
      if (!lines || !lines.every((c,i)=>c.key===target.keys?.[i])) return;
      try { paint(canvas[0],lines,(t-target.from)/(target.until-target.from)); }
      catch {} // 图层不可用时保留已经画完的原帧。
    };
  }
  return {inspect,wrap};
}
