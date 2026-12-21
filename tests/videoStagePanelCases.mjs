/**
 * [INPUT]: videoStageFixture 读取生产预检和绘制脚本。内存画布按 Canvas 顺序复合矩阵。
 * [OUTPUT]: 检验投影的图文方向、占地、作用域和跳帧一致性。保护倒影、翻页和未确认的画面。
 * [POS]: 用不同于实际影片的仪表与坐标系验证方向。最终像素由 WebKit 样片复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

const identity = {a:1, b:0, c:0, d:1, e:0, f:0}
const point = (m,x,y) => [x*m.a+y*m.c+m.e,x*m.b+y*m.d+m.f].map(n => Math.round(n*1e6)/1e6)
const area = m => m.a*m.d-m.b*m.c
const corners = m => [[0,0],[300,0],[300,180],[0,180]].map(p => point(m,...p)).sort()

function scene({axis='y', kind='', count=2, portrait=false}={}) {
  const [width,height] = portrait ? [540,960] : [960,540]
  const canvas = {
    localName:'canvas',isConnected:true,childNodes:[],width,height,closest:()=>false,
    getBoundingClientRect:()=>({left:0,top:0,right:width,bottom:height,width,height})
  }
  const cues = Array.from({length:count}, (_,i)=>({startSec:i*4,endSec:i*4+4}))
  const times = cues.map(c=>c.startSec+2)
  let output, visits = 0, inspections = 0
  class Context {
    canvas = canvas
    stack = []
    m = identity
    globalAlpha = 1
    globalCompositeOperation = 'source-over'
    fillStyle = '#405060'
    getTransform() { return {...this.m} }
    save() { this.stack.push(this.m) }
    restore() { if (this.stack.length) this.m=this.stack.pop() }
    setTransform(a,b,c,d,e,f) { this.m = {a,b,c,d,e,f} }
    transform(a,b,c,d,e,f) {
      const m=this.m
      this.m = {a:m.a*a+m.c*b,b:m.b*a+m.d*b,c:m.a*c+m.c*d,d:m.b*c+m.d*d,
        e:m.a*e+m.c*f+m.e,f:m.b*e+m.d*f+m.f}
    }
    measureText() { return {width:50,actualBoundingBoxLeft:0,actualBoundingBoxRight:50,
      actualBoundingBoxAscent:14,actualBoundingBoxDescent:4} }
    fillRect(x,y) { if (!x && !y) output.surface = this.getTransform() }
    fillText(text,x,y) { output[text] = {pin:point(this.m,x,y),m:this.getTransform()} }
  }
  const proto = Context.prototype
  const methods = Object.getOwnPropertyDescriptors(proto)
  const window = {CanvasRenderingContext2D:Context}
  const document = {
    getElementById:id=>id==='sip-video-cues'?{textContent:JSON.stringify(cues)}:null,
    body:{querySelectorAll:()=>[canvas]}
  }
  const env = {window, document, getComputedStyle:()=>({visibility:'visible',opacity:1,display:'block'})}
  const wrap = runInNewContext(runtime('video_stage_text.js'),env)
  const audit = runInNewContext(runtime('video_stage_audit.js'),env)
  function draw(t) {
    visits++
    if (window.__sipVideoSeek.panelProbe) inspections++
    const c = new Context()
    output = {}
    if (t>=4 && count===2) return
    if (kind==='reflection') c.fillText('水位',150,78)
    if (kind!=='bare') c.save()
    const left = axis==='x', up = axis==='y' && !(kind==='turn' && t>3)
    const k = kind==='flat'?0:.028
    const tilt = left ? -.62 : .62
    const mat=[tilt,k,kind==='rotate' ? .028 : k*.4,up?-.62:.62,150+t*3+(left?200:0),up?280:150]
    if (kind==='set') c.setTransform(...mat)
    else c.transform(...mat)
    if (kind==='alpha' || (kind==='fade' && t<.2)) c.globalAlpha=.45
    if (kind==='lost' && t>3) throw Error('未取得样本')
    if (t===1 && kind==='badFrame') throw Error('绘制中断')
    if (kind==='replace' && t>3) c.fillStyle='#304050'
    c.fillRect(0,0,300,180)
    c.fillStyle='#ffffff'
    if (kind==='nested') c.save()
    c.fillText('水位',20,35)
    if (kind==='nested') c.restore()
    if (kind==='ghost') c.fillStyle='rgba(255, 255, 255, 0)'
    if (kind!=='single') c.fillText('30 cm',20,kind==='row'?35:135)
    if (kind!=='open') {
      c.save()
      c.transform(.5,0,0,.5,12,22)
      output.curve = point(c.getTransform(),16,80)
      c.restore()
      if (kind!=='bare') c.restore()
      output.restored = c.getTransform()
    }
  }
  function checkCleanup() {
    assert.deepEqual(Object.getOwnPropertyDescriptors(proto),methods)
    assert.equal(window.__sipVideoSeek.panelProbe,undefined)
  }
  window.__sipVideoSeek = wrap(draw,cues)
  const baseline = t => { draw(t); return output }
  const read = t => { window.__sipVideoSeek(t); checkCleanup(); return output }
  const report = JSON.parse(audit({times,width,height,safe:0}))
  checkCleanup()
  assert.equal(report.fatal,false)
  assert.deepEqual(report.issues,[])
  assert.deepEqual(JSON.parse(JSON.stringify(window.__sipVideoSeek.previewInks??[])),report.inks)
  return {baseline, read, checkCleanup, visits, inspections, report, record() { window.__sipVideoSeek=wrap(draw,cues,report.inks) }}
}

test('投影整组转正。画框四角不动，曲线、文字、嵌套变换与相机同向，跳帧不积累位移',()=>{
  for (const axis of ['x','y']) for (const kind of ['','set','nested','fade']) {
    const s=scene({axis,kind,portrait:axis==='x'})
    assert.deepEqual(s.report.inks.map(r=>r.shot),[0],axis+kind)
    assert.deepEqual(s.report.labels[0],['水位','30 cm'])
    const first = s.read(.1)
    s.record()
    for (const t of [3.9,.1,2,1,3.9]) {
      const old=s.baseline(t), next=s.read(t), m=next.surface
      assert.ok(area(old.surface)<0 && area(m)>0 && m.a>0 && m.d>0,axis+kind)
      assert.deepEqual(corners(old.surface),corners(m))
      assert.deepEqual(next['水位'].m,m)
      assert.deepEqual(next['30 cm'].m,m)
      assert.ok(next['水位'].pin[1]<next['30 cm'].pin[1])
      assert.deepEqual(next.curve,point(m,20,62))
      assert.deepEqual(next.restored,identity)
    }
    assert.deepEqual(s.read(.1),first)
    assert.deepEqual(s.read(4),{})
  }
})

test('保留正向、反射、翻页、单行、隐字、同排、缺帧和没有完整恢复的局部画面',()=>{
  for (const kind of ['flat','rotate','reflection','turn','single','row','ghost','alpha','lost','replace','bare','open']) {
    const s=scene({kind})
    assert.deepEqual(s.report.inks,[],kind)
    assert.deepEqual(s.read(2),s.baseline(2))
  }
  const same=scene({axis:'upright'})
  assert.deepEqual(same.report.inks,[])
  assert.equal(same.inspections,0)
})

test('投影复测共用 36 帧预算，录制抛错也恢复原型',()=>{
  const dense=scene({count:20})
  assert.ok(dense.visits>20 && dense.visits<=56)
  const s=scene({kind:'badFrame'})
  s.record()
  assert.throws(()=>s.read(1),/绘制中断/)
  s.checkCleanup()
  assert.ok(area(s.read(2).surface)>0)
})
