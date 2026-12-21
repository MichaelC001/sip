/**
 * [INPUT]: 作者绘制的独立画布、目标画笔与当帧光学或印刷参数。
 * [OUTPUT]: lens 从指定焦点采样凸透镜。inkPlate 沿透明轮廓印下线纹或网点。
 * [POS]: 自由舞台复用作者原画。镜头、构图和套色次序归画稿决定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  const limit=(v,a,b)=>Math.max(a,Math.min(b,v));
  let scratch,cell;
  function usable(ctx,source) {
    return source && source!==ctx.canvas && source.width>0 && source.height>0;
  }
  function lens(ctx,source,options={}) {
    if(!usable(ctx,source))return;
    const {width:w,height:h}=source;
    const {x=ctx.canvas.width/2,y=ctx.canvas.height/2,radius=Math.min(w,h)*.24,
      u=.5,v=.5,zoom=1.6,angle=0}=options;
    if(![x,y,radius,u,v,zoom,angle].every(Number.isFinite)||radius<=0||zoom<=0)return;
    const span=Math.min(w,h)/(2*limit(zoom,1,12));
    const left=limit(u*w,span,w-span),top=limit(v*h,span,h-span);
    ctx.save();
    try {
      ctx.translate(x,y);
      ctx.beginPath();ctx.arc(0,0,radius,0,2*Math.PI);ctx.clip();
      // 中心与边缘的放大率不同。各条带的边界共用同一个径向映射，避免主线在弧面断开。
      const count=limit(Math.ceil(radius/3),24,128);
      const warp=k=>k*(.72+.28*k*k);
      for(let i=0;i<count;i++){
        const a=2*i/count-1,b=2*(i+1)/count-1;
        const dy=warp(a),dh=warp(b)-dy,dx=.72+.28*((a+b)*.5)**2;
        ctx.drawImage(source,left-span*dx,top+dy*span,2*span*dx,dh*span,
          -radius,a*radius,2*radius,(b-a)*radius+.36);
      }
      const rim=ctx.createRadialGradient(0,0,radius*.62,0,0,radius);
      rim.addColorStop(0,'rgba(8,24,40,0)');
      rim.addColorStop(.86,'rgba(11,31,43,.22)');
      rim.addColorStop(.95,'rgba(169,235,255,.44)');
      rim.addColorStop(1,'rgba(8,21,34,.68)');
      ctx.fillStyle=rim;ctx.fillRect(-radius,-radius,2*radius,2*radius);
      ctx.rotate(angle);
      const glow=ctx.createRadialGradient(-.39*radius,-.66*radius,0,-.4*radius,-.61*radius,.53*radius);
      glow.addColorStop(0,'rgba(255,253,236,.69)');glow.addColorStop(1,'rgba(225,249,255,0)');
      ctx.fillStyle=glow;ctx.fillRect(-radius,-radius,2*radius,2*radius);
    } finally {ctx.restore();}
  }

  function inkPlate(ctx,source,options={}) {
    if(!usable(ctx,source))return;
    const {width:w,height:h}=source;
    const {ink='#1c2331',x=0,y=0,pitch=8,angle=0,coverage=.52,dots=false,bend=0}=options;
    if(![x,y,pitch,angle,coverage,bend].every(Number.isFinite)||coverage<=0)return;
    const step=limit(pitch,2,256),weight=Math.min(1,coverage);
    if(!scratch)scratch=document.createElement('canvas');
    if(scratch.width!==w||scratch.height!==h){scratch.width=w;scratch.height=h;}
    const g=scratch.getContext('2d');
    if(!g)return;
    g.clearRect(0,0,w,h);
    g.save();
    try {
      g.translate(w/2,h/2);g.rotate(angle);
      g.fillStyle=ink;g.strokeStyle=ink;
      if(dots){
        // 一格网点只绘制一次。整版平铺，避免大幅场景逐点调用画笔。
        if(!cell)cell=document.createElement('canvas');
        if(cell.width!==Math.round(step))cell.width=cell.height=Math.round(step);
        const dot=cell.getContext('2d'),r=cell.width*.5;
        dot.clearRect(0,0,cell.width,cell.height);
        dot.fillStyle=ink;dot.beginPath();dot.arc(r,r,r*Math.sqrt(weight),0,2*Math.PI);dot.fill();
        g.fillStyle=g.createPattern(cell,'repeat');
        const side=Math.hypot(w,h)*.5;
        g.fillRect(-side,-side,side*2,side*2);
      }else{
        const side=Math.hypot(w,h)*.5,curve=limit(bend,-side,side);
        g.lineWidth=step*weight;g.beginPath();
        const n=Math.ceil((side+Math.abs(curve))/step);
        for(let i=-n;i<=n;i++){
          g.moveTo(-side,i*step);g.quadraticCurveTo(0,i*step+2*curve,side,i*step);
        }
        g.stroke();
      }
    } finally {g.restore();}
    g.save();
    try {g.globalCompositeOperation='destination-in';g.drawImage(source,0,0);}
    finally {g.restore();}
    ctx.save();
    try {ctx.globalCompositeOperation='multiply';ctx.drawImage(scratch,x,y);}
    finally {ctx.restore();}
  }
  return {lens,inkPlate};
})()
