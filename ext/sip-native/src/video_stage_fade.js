/**
 * [INPUT]: 作者的单帧绘制函数与浏览器的 Canvas 画笔。
 * [OUTPUT]: 保留原绘制时钟。只校正近透明渐变在部分引擎中的白闪。
 * [POS]: 包住画布绘制。预检、录制和跳帧共用。独立画布探测一次，不读原片像素。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
draw => {
  const proto=window.CanvasRenderingContext2D?.prototype, Gradient=window.CanvasGradient;
  if (!proto || typeof Gradient!=='function') return draw;

  // 部分 WebKit 后端会把近乎透明的线性渐变画成不透明白块。
  // 以默认画布试绘。强制 CPU 读回会绕过实际录制使用的绘图后端。
  try {
    const canvas=window.document.createElement('canvas');
    canvas.width=canvas.height=2;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#122a49';
    ctx.fillRect(0,0,2,2);
    const ramp=ctx.createLinearGradient(0,0,0,2);
    ramp.addColorStop(0,'#b41442');
    ramp.addColorStop(1,'#fbd8a2');
    ctx.globalAlpha=.000001;
    ctx.fillStyle=ramp;
    ctx.fillRect(0,0,2,2);
    const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
    if (!(Math.min(r,g,b,a)>=250)) return draw;
  } catch { return draw; }

  // 实测异常上沿约 0.0000153。此范围的足色叠加不到 8 位色阶的百分之一。
  // 保留作者读回的透明度。仅在落笔瞬间归零。依赖源透明度擦除底图的合成保持原样。
  const masks=new Set(['copy','source-in','source-out','destination-in','destination-atop']);
  const methods=['fillRect','strokeRect','fill','stroke','fillText','strokeText'];
  function guardGradientFade(paint,style) {
    return function() {
      const alpha=this.globalAlpha;
      if (!(alpha>0 && alpha<.000016) || !(this[style] instanceof Gradient) ||
          masks.has(this.globalCompositeOperation)) return paint.apply(this,arguments);
      try {
        this.globalAlpha=0;
        return paint.apply(this,arguments);
      } finally { this.globalAlpha=alpha; }
    };
  }
  return t=>{
    const saved=[];
    try {
      for (const key of methods) {
        const field=Object.getOwnPropertyDescriptor(proto,key);
        if (!field?.writable || typeof field.value!=='function') continue;
        const guarded=guardGradientFade(field.value,key.startsWith('fill')?'fillStyle':'strokeStyle');
        proto[key]=guarded;
        saved.push([key,field.value,guarded]);
      }
      return draw(t);
    } finally {
      for (const [key,prior,guarded] of saved) if (proto[key]===guarded) proto[key]=prior;
    }
  };
}
