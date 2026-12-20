/**
 * [INPUT]: 作者的绘制函数、分镜时间窗和预检确认的角标配色与位移。Canvas 提供字形和坐标变换。
 * [OUTPUT]: 复原缺少字号单位的画笔。修正模糊阴影文字的渐隐。单位避让数字。逐镜调整角标交接与入镜显字时机。
 * [POS]: 安装时在空画布检测填字和描边。逐帧不读像素。拼图与跳帧使用相同的规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(draw, cues = [], inks = []) => {
  const proto = window.CanvasRenderingContext2D?.prototype;
  if (!proto?.measureText || !proto.getTransform || !proto.fillText) return draw;
  // 部分 WebKit 画模糊阴影时忽略文字的 globalAlpha。每种画笔只在独立画布试画一次。
  function ignoresFade(method) {
    if (!proto[method] || !window.document) return false;
    try {
      const canvas = window.document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const ctx = canvas.getContext('2d');
      ctx.font = 'bold 18px sans-serif';
      ctx.shadowColor = '#000';
      ctx.shadowBlur = 2;
      ctx.globalAlpha = .1;
      ctx[method]('H', 4, 19);
      return ctx.getImageData(0,0,24,24).data.some((v,i) => i%4 === 3 && v > 128);
    } catch { return false; }
  }
  const fixFill = ignoresFade('fillText'), fixStroke = ignoresFade('strokeText');
  // 将透明度只乘进实色一次。阴影自动取字形的透明度。保留渐变、纹理和非标准色域。
  function fadeText(drawText, key) {
    return function(...args) {
      const a = this.globalAlpha;
      if (!(a < 1 && this.shadowBlur > 0) || this.shadowColor === 'rgba(0, 0, 0, 0)' ||
          this.globalCompositeOperation !== 'source-over') return drawText.apply(this,args);
      const ink = this[key];
      if (typeof ink !== 'string') return drawText.apply(this,args);
      const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(ink);
      const rgb = /^rgba?\((\d+,\s*\d+,\s*\d+)(?:,\s*([\d.]+))?\)$/i.exec(ink);
      if (!hex && !rgb) return drawText.apply(this,args);
      const channels = hex ? hex.slice(1).map(x => parseInt(x,16)).join(',') : rgb[1];
      try {
        this[key] = 'rgba('+channels+','+a*(rgb?.[2] ?? 1)+')';
        this.globalAlpha = 1;
        return drawText.apply(this,args);
      } finally {
        this.globalAlpha = a;
        this[key] = ink;
      }
    };
  }
  const widthAsFont = /^((?:(?:italic|oblique|normal|bold|[1-9]\d{0,2}|1000)\s+)*\d+(?:\.\d+)?px)\s+(\d+(?:\.\d+)?)$/i;
  // 两位数后紧跟明确的字体族，才视作漏写 px。保留数值字重、相对字号与行高。
  const unitlessSize = /^([1-9]\d(?:\.\d+)?)(?=\s+(?:"[^"]+"|'[^']+'|sans-serif|serif|monospace|system-ui)\s*(?:,|$))/i;
  const colorAsSize = /^(?:(?:italic|oblique|normal|bold|[1-9]\d{0,2}|1000)\s+)*(#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?)px\s+\S/i;
  const numeric = /^[+\-−]?\d+(?:[.,]\d+)*$/;
  const unit = /^(?:个|次|人|件|台|张|条|只|份|倍|倍速|亿|万|年|月|日|天|周|小时|分钟|秒|毫秒|元|米|公里|千米|克|千克|吨|%|％|‰|°|℃|ms|fps|kg|km|[KMGT]B)$/;

  function bounds(ctx, text, x, y, maxWidth) {
    const m = ctx.getTransform();
    if (m.b || m.a <= 0 || m.d <= 0 || Math.abs(m.c) > .25*m.a) return;
    const g = ctx.measureText(text);
    const scale = maxWidth > 0 && maxWidth < g.width ? maxWidth / g.width : 1;
    return {
      ctx, m, left:x-g.actualBoundingBoxLeft*scale, right:x+g.actualBoundingBoxRight*scale,
      top:y-g.actualBoundingBoxAscent, bottom:y+g.actualBoundingBoxDescent,
    };
  }

  function shift(a, b) {
    if (!b || a.ctx !== b.ctx || b.m.c || a.m.a !== b.m.a || a.m.d !== b.m.d) return 0;
    // 手绘数字常单独平移后斜切，再恢复坐标写单位。普通平移仍按不同图层处理。
    const dx = (a.m.e-b.m.e)/b.m.a, dy = (a.m.f-b.m.f)/b.m.d;
    const shear = a.m.c/b.m.a;
    if (!shear && (dx || dy)) return 0;
    // 只看两个字形共同覆盖的高度。斜体顶端伸出的部分不会挤走基线处的单位。
    const top = Math.max(a.top,b.top-dy), bottom = Math.min(a.bottom,b.bottom-dy);
    const height = b.bottom-b.top, width = b.right-b.left;
    const rightShift = dx + Math.max(shear*top,shear*bottom);
    const overlap = a.right+rightShift-b.left;
    // 排除主体内叠字、装饰性大字、上下标和跨栏。无法确认时保持原画。
    if (!(height > 0 && a.bottom-a.top >= 1.3*height && bottom-top >= .65*height &&
          b.left > a.left+rightShift && overlap > 0 && overlap < .5*width)) return 0;
    const delta = overlap + Math.max(1, height*.18);
    return (b.right+delta)*b.m.a+b.m.e <= b.ctx.canvas.width ? delta : 0;
  }

  // 百分比坐标经过 WebKit、Rust、WebKit 两次 JSON 转换后，末位会有舍入差异。
  const sameCoordinate = (a,b) => Math.abs(a-b) <= 4 * Number.EPSILON * Math.max(1,Math.abs(a),Math.abs(b));
  function matches(ctx, rule, x, y) {
    const slot = rule.slot;
    if (!ctx.canvas.isConnected || ctx.canvas.width !== slot.width || ctx.canvas.height !== slot.height ||
        ctx.font !== slot.font || ctx.textAlign !== slot.align || ctx.textBaseline !== slot.baseline ||
        (rule.revealSec === undefined && ctx.globalAlpha !== 1) || ctx.globalCompositeOperation !== 'source-over' ||
        (ctx.filter && ctx.filter !== 'none') || (ctx.shadowColor && ctx.shadowColor !== 'rgba(0, 0, 0, 0)')) return false;
    const m = ctx.getTransform();
    return !m.b && !m.c && sameCoordinate(m.a,slot.sx) && sameCoordinate(m.d,slot.sy) &&
      (rule.revealSec !== undefined || (sameCoordinate(x*m.a + m.e,slot.x) && sameCoordinate(y*m.d + m.f,slot.y)));
  }
  return t => {
    // 预检完成后才拍拼图。录制页始终用所选稿随页携带的规则。
    const rules = inks.length ? inks : window.__sipVideoSeek?.previewInks;
    const marks = !Array.isArray(rules) ? [] : rules.filter(c => {
      const cue = cues[c?.shot];
      if (!cue || !c.slot || !(t >= (c.startSec ?? cue.startSec) && t < cue.endSec)) return false;
      if (c.retireSec !== undefined) return Number.isFinite(c.retireSec) &&
        c.retireSec > cue.startSec && c.retireSec < cue.endSec && t > c.retireSec;
      if (c.revealSec !== undefined) return Number.isFinite(c.revealSec) && c.revealSec >= cue.startSec &&
        c.revealSec < cue.endSec && t < c.revealSec+.14;
      if (c.to !== undefined) return /^#[\da-f]{6}$/i.test(c.to);
      return Number.isFinite(c.dx) && Number.isFinite(c.dy) && c.slot.sx > 0 && c.slot.sy > 0 &&
        Math.abs(c.dx) <= c.slot.width*.06 && Math.abs(c.dy) <= c.slot.height*.05;
    });
    const originalFill = proto.fillText, originalStroke = proto.strokeText;
    const fill = fixFill ? fadeText(originalFill,'fillStyle') : originalFill;
    const font = Object.getOwnPropertyDescriptor(proto, 'font');
    const canSet = font?.configurable && font.set && font.get;
    let previous, limit, paint, swapped, deferred;
    // 颜色落到字号位置会让画布静默沿用小字。仅在下一次填色也误传正数时交换。
    function watchPaint(ctx, spec, hex) {
      if (!paint) {
        const style = Object.getOwnPropertyDescriptor(proto, 'fillStyle');
        if (!style?.configurable || !style.set) return;
        paint = style;
        Object.defineProperty(proto, 'fillStyle', {...style, set(value) {
          const pair = swapped;
          if (pair?.ctx === this && !pair.painted) {
            pair.painted = true;
            if (Number.isFinite(value) && value > 0) {
              pair.corrected = pair.spec.replace(pair.hex, String(value));
              font.set.call(this, pair.corrected);
              return style.set.call(this, pair.hex);
            }
          }
          return style.set.call(this, value);
        }});
      }
      swapped = {ctx, spec, hex};
    }
    // 先画阴影时只有错误的字号。只等同一帧的下一笔文字，未配对就沿用原画笔。
    function waitForFace(ctx, args, spec) {
      const m = ctx.getTransform();
      const {font:original, fillStyle, textAlign, textBaseline, globalAlpha, direction} = ctx;
      return (next, text) => {
        const same = next?.ctx === ctx && next.spec === spec && text === args[0];
        ctx.save();
        try {
          ctx.setTransform(m);
          font.set.call(ctx, same && next.corrected || original);
          paint.set.call(ctx, fillStyle);
          Object.assign(ctx, {textAlign, textBaseline, globalAlpha, direction});
          fill.apply(ctx, args);
        } finally { ctx.restore(); }
      };
    }
    // 绘制函数漏掉字体参数时，末尾的最大宽度会使整条 CSS 声明失效。
    // 仅识别裸数字。带引号的数字字体名、合法小字和其余字体不动。
    if (canSet) Object.defineProperty(proto, 'font', {...font, set(value) {
      limit = swapped = undefined;
      if (typeof value !== 'string') return font.set.call(this,value);
      const spec = value.trim();
      const size = unitlessSize.exec(spec);
      if (size) return font.set.call(this,size[1]+'px'+spec.slice(size[1].length));
      const color = spec.includes('#') && colorAsSize.exec(spec);
      if (color) watchPaint(this, value, color[1]);
      const match = widthAsFont.exec(spec);
      if (!match) return font.set.call(this,value);
      font.set.call(this,match[1]+' sans-serif');
      if (+match[2] > 0) limit = {ctx:this, font:this.font, width:+match[2]};
    }});
    proto.fillText = function(...args) {
      const pair = swapped?.ctx === this ? swapped : undefined;
      swapped = undefined;
      const prior = previous;
      previous = undefined;
      if (deferred) {
        const release = deferred;
        deferred = undefined;
        release(pair, args[0]);
      }
      if (pair?.painted && !pair.corrected && this.setTransform && this.save && this.restore) {
        deferred = waitForFace(this, args, pair.spec);
        return;
      }
      if (limit?.ctx === this && args.length === 3 && this.font === limit.font) args.push(limit.width);
      limit = undefined;
      const [value,x,y,max] = args;
      if (Number.isFinite(x) && Number.isFinite(y) && (typeof value === 'string' || typeof value === 'number')
          && (this.textAlign === 'left' || this.textAlign === 'center' ||
              (this.textAlign === 'start' && this.direction !== 'rtl'))) {
        if (numeric.test(value)) previous = bounds(this,value,x,y,max);
        else if (prior && unit.test(value)) args[1] += shift(prior,bounds(this,value,x,y,max));
      }
      if (marks.length && args.length === 3) {
        const rule = marks.find(c => c.text === value && c.from === this.fillStyle && matches(this,c,x,y));
        if (rule) {
          if (rule.retireSec !== undefined) return;
          if (rule.revealSec !== undefined) {
            const p = (t-rule.revealSec)/.14;
            if (p <= 0) return;
            const alpha = this.globalAlpha;
            this.globalAlpha = alpha*p*p*(3-2*p);
            try { return fill.apply(this,args); }
            finally { this.globalAlpha = alpha; }
          }
          // 位移以画布像素保存。只改这次调用的坐标，保留作者原色和后续绘制矩阵。
          if (!rule.to) {
            if (Number.isFinite(x) && Number.isFinite(y)) {
              args[1] += rule.dx/rule.slot.sx;
              args[2] += rule.dy/rule.slot.sy;
            }
            return fill.apply(this,args);
          }
          this.fillStyle = rule.to;
          try { return fill.apply(this,args); }
          finally { this.fillStyle = rule.from; }
        }
      }
      return fill.apply(this,args);
    };
    if (fixStroke) proto.strokeText = fadeText(originalStroke,'strokeStyle');
    try { return draw(t); }
    finally {
      proto.fillText = originalFill;
      if (fixStroke) proto.strokeText = originalStroke;
      if (paint) Object.defineProperty(proto, 'fillStyle', paint);
      if (canSet) Object.defineProperty(proto, 'font', font);
      deferred?.();
    }
  };
}
