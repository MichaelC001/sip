/**
 * [INPUT]: videoStageFixture 读取生产时钟和画布脚本。双通道测量用两条合成信号。
 * [OUTPUT]: 验证横轴对齐、旁白起音、跨引擎线宽、窄屏、跳帧、画布状态、取色预算和不介入的边界。
 * [POS]: 隔离路径和像素判断。实录中的清晰度与位置另用视频逐帧核对。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

function scene(options={}) {
  const {width=1200, height=680, words=['入口','出口'], text='比较入口与出口的压力波动'}=options
  const cue={startSec:2,endSec:8,speech:5.6,parts:[{text,at:0,marks:[...text].map((_,i)=>i*.045)}]}
  const cues=[cue], readings=[], draws=[], arcs=[]
  if (options.noMarks) delete cue.parts[0].marks
  if (options.short) cue.speech=1.7
  const window={SipStage:runInNewContext(runtime('video_stage_clock.js'))(cues)}
  class Path2D {
    points=[]
    moveTo(x,y){this.points.push([x,y])}
    lineTo(x,y){this.points.push([x,y])}
    arc(x,y,r){this.circle=[x,y,r]}
  }
  const matrix={a:1,b:0,c:0,d:1,e:0,f:0,isIdentity:true}
  const canvas={width,height,isConnected:true,getContext:()=>ctx}
  const rows=words.map((text,i)=>({text,x:width*.13,y:height*(.32+i*.26),w:60,h:24,alpha:1}))
  const marks=options.inside?[...rows,{x:width*.5,y:height*.44,w:30,h:24}]:rows
  const legends=[{canvas,shot:0,rows,marks}]
  const stack=[]
  class Context {
    canvas=canvas
    globalAlpha=1
    globalCompositeOperation='source-over'
    filter='none'
    shadowColor='rgba(0, 0, 0, 0)'
    save(){stack.push({...this})}
    restore(){const prev=stack.pop(); for(const key of Object.keys(this))delete this[key]; Object.assign(this,prev)}
    getTransform(){return matrix}
    getLineDash(){return options.dashed?[2,3]:[]}
    beginPath(){} moveTo(){} lineTo(){} arc(){} closePath(){} quadraticCurveTo(){} clip(){}
    stroke(path){if(path?.points.length)draws.push(path.points)}
    fill(path){if(path?.circle)arcs.push(path.circle)}
    fillText(){}
    setLineDash(){} setTransform(){}
    createLinearGradient(){return {addColorStop(){}}}
  }
  const ctx=new Context()
  if (options.own)ctx.lineTo=()=>{}
  const scratch={drawImage(){},getImageData(){
    readings.push(stamp)
    if (options.tainted) throw Error('unreadable')
    return {data:new Uint8ClampedArray([80,options.active?Math.round(stamp*10):1,40,255])}
  }}
  let stamp=0
  const document={querySelectorAll:()=>options.panels?[canvas,{}]:[canvas], createElement:()=>({getContext:()=>scratch})}
  const factory=runInNewContext(runtime('video_stage_trace.js'), {window,document,Path2D})
  const layer=factory(cues,[])
  function draw(t) {
    stamp=t
    if (options.clip)ctx.clip()
    for(let i=0;i<2;i++) {
      if (i && options.drop) continue
      const y=rows[i].y+(options.moves?t*5:0)
      ctx.fillText(rows[i].text,rows[i].x,y)
      ctx.beginPath()
      ctx.lineWidth=options.lineWidth??3
      ctx.strokeStyle=i?'#7bded4':'#ffe591'
      const n=i&&options.density?160:100
      for(let j=0;j<=n;j++) {
        const x=width*(.24+.65*j/n)+(i&&options.offset?18:0)
        const h=height*(options.flat?0:.065*Math.sin(2*Math.PI*j/n))
        if (!j)ctx.moveTo(x,y)
        else ctx.lineTo(x,y+(Boolean(i)!==!!options.invert?-h:h))
        if(options.mixed && j===53)ctx.quadraticCurveTo(1,1,2,2)
        if(options.fail && j===45)throw Error('断帧')
      }
      ctx.stroke()
    }
  }
  const render=layer.wrap(draw)
  window.__sipVideoSeek=render
  const inspect=(left=8)=>layer.inspect(legends,options.safeTop??.8,options.inks??[],left)
  const play=(t,rules=window.__sipVideoSeek.previewInks)=>{
    arcs.length=draws.length=0
    render.previewInks=rules
    render(t)
    return arcs.map(circle=>circle.slice())
  }
  return {inspect,play,window,ctx,readings,draws,stack,layer,cues,draw,factory}
}

test('两条原线按一把时间尺读数。镜头前后和起音前不动，跳帧与录制回放一致',()=>{
  for(const size of [{width:1200,height:680},{width:1080,height:1920}]) {
    const s=scene(size), rules=s.inspect()
    assert.equal(rules.length,1)
    assert.equal(rules[0].shot,0)
    assert.ok(rules[0].trace)
    assert.deepEqual(s.play(1,rules),[])
    assert.deepEqual(s.play(2.8),[])
    const mid=s.play(4.4)
    assert.equal(mid.length,2)
    assert.ok(Math.abs(mid[0][0]-mid[1][0])<.001)
    assert.ok(mid[0][1]<mid[1][1])
    const x=mid[0][0]
    assert.ok(x>size.width*.25&&x<size.width*.87)
    const y=size.height*(.32+.065*Math.sin(2*Math.PI*(x/size.width-.24)/.65))
    assert.ok(Math.abs(mid[0][1]-y)<.2)
    assert.ok(s.play(5)[0][0]>x)
    assert.deepEqual(s.play(4.4),mid)
    assert.deepEqual(s.play(7.8),[])
    assert.deepEqual(s.play(8),[])
    assert.equal(s.readings.length,2)
    const baked=s.factory(s.cues,JSON.parse(JSON.stringify(rules))).wrap(s.draw)
    assert.equal(s.play(4.4,[]).length,0)
    baked(4.4)
    assert.ok(s.draws.length>0)
    assert.equal(s.readings.length,2)
    assert.equal(s.stack.length,0)
    assert.equal(s.ctx.strokeStyle,'#7bded4')
    assert.equal(Object.hasOwn(s.ctx,'lineTo'),false)
  }
})

test('已在播放、有遮罩、非对应信号和未实测旁白由作者控制',()=>{
  for(const field of ['active','tainted','short','noMarks','panels','offset','mixed','dashed','moves','flat','drop','clip','inside']) {
    const s=scene({[field]:true})
    assert.equal(s.inspect().length,0,field)
    assert.equal(Object.hasOwn(s.ctx,'stroke'),false)
  }
  assert.equal(scene({text:'未指向这两条线'}).inspect().length,0)
  assert.equal(scene({text:'入口入口出口'}).inspect().length,0)
  assert.equal(scene({inks:[{shot:0,panel:'a'}]}).inspect().length,0)
  const own=scene({own:true}),original=own.ctx.lineTo
  assert.equal(own.inspect().length,0)
  assert.equal(own.ctx.lineTo,original)
  assert.equal(scene({safeTop:.57}).inspect().length,0)
  assert.equal(scene({words:['入口','入口']}).inspect().length,0)
  const s=scene()
  assert.equal(s.inspect(1).length,0)
  assert.equal(s.readings.length,0)
  assert.deepEqual(s.play(5),[])
})

test('画稿中途撤走一条线、改轨或抛错时不留浮点，不吞掉作者异常',()=>{
  const opts={},s=scene(opts),rules=s.inspect()
  assert.equal(rules.length,1)
  opts.drop=true
  assert.deepEqual(s.play(5,rules),[])
  opts.drop=false
  opts.offset=true
  assert.deepEqual(s.play(5),[])
  opts.offset=false
  opts.invert=true
  assert.deepEqual(s.play(5),[])
  opts.fail=true
  assert.throws(()=>s.play(5),/断帧/)
  assert.equal(Object.hasOwn(s.ctx,'lineTo'),false)
  assert.equal(Object.hasOwn(s.ctx,'stroke'),false)
  assert.equal(s.stack.length,0)
})

test('先说下行时等待上行实测起音。采样密度不同的曲线仍以同一横坐标比较',()=>{
  const s=scene({words:['北站','南站'],text:'先说南站再看北站的车流',density:true})
  const rules=s.inspect(), [r]=rules
  assert.equal(rules.length,1)
  const t=2+5.6*.045*6
  assert.ok(Math.abs(r.trace.from-t)<1e-8)
  assert.deepEqual(s.play(t-.01,rules),[])
  for (const u of [.13,.31,.53,.9]) {
    const dots=s.play(t+u*(r.trace.until-t))
    assert.equal(dots.length,2)
    assert.ok(dots.every(([x])=>Math.abs(x-1200*(.24+.65*u))<.001))
  }
})

test('同一条线跨画布引擎回放时容纳单精度差异，真实改宽仍保留原画',()=>{
  const source=scene({lineWidth:2.6}), other=scene({lineWidth:Math.fround(2.6)})
  const a=source.inspect(), b=other.inspect()
  assert.equal(a.length,1)
  assert.equal(b.length,1)
  assert.equal(other.play(4.4,a).length,2)
  assert.equal(source.play(4.4,b).length,2)
  assert.deepEqual(scene({lineWidth:2.601}).play(4.4,a),[])
})
