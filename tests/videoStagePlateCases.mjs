/**
 * [INPUT]: videoStageFixture 读取预检与绘制脚本。测试画布记录路径落笔时的实际坐标。
 * [OUTPUT]: 验证整块标牌避开字幕，检查双语留白、并排读数、小字下限、路径重建、进出场和跳帧一致性。
 * [POS]: 用能耗读数验证不同画幅和底板。真实字体、阴影与实际录制由 WebKit 验片。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

const identity = {a:1,b:0,c:0,d:1,e:0,f:0}
const point = (m,x,y) => [m.a*x+m.c*y+m.e,m.b*x+m.d*y+m.f]

function meter({shape='fillRect', kind='', pair=false, bilingual=false, count=2, vertical=false, exit=false, tail=false}={}) {
  const [width,height] = vertical ? [540,960] : [960,540]
  const W = 2*width, H = 2*height, w = .16*W, h = (pair?.148:.047)*H
  const canvas = {localName:'canvas',width:W,height:H,isConnected:true,childNodes:[],closest:()=>false,
    getBoundingClientRect:()=>({left:0,top:0,right:width,bottom:height,width,height})}
  let top = bilingual ? .855:.865
  const pill = {
    textContent:kind==='empty'?'':'这个月用了多少电',
    getBoundingClientRect:()=>({left:width*.27,right:width*.73,top:top*height,bottom:.963*height,
      width:.46*width,height:(.963-top)*height})
  }
  const cues = Array.from({length:count},(_,i)=>({startSec:i*4,endSec:i*4+4}))
  const times = cues.map(c=>c.startSec+2)
  let visits=0, bad=false, color='#273745', output, probing=false
  class Context {
    canvas=canvas
    stack=[]
    matrix=identity
    globalCompositeOperation='source-over'
    globalAlpha=1
    fillStyle='#273745'
    getTransform() { return {...this.matrix} }
    save() { this.stack.push(this.matrix) }
    restore() { this.matrix=this.stack.pop() ?? identity }
    setTransform(a,b,c,d,e,f) { this.matrix={a,b,c,d,e,f} }
    beginPath() { this.path=[] }
    moveTo(x,y) { this.path.push(point(this.matrix,x,y)) }
    lineTo(x,y) { this.path.push(point(this.matrix,x,y)) }
    closePath() {}
    rect(x,y,w,h) { this.path=[point(this.matrix,x,y),point(this.matrix,x+w,y+h)] }
    roundRect(x,y,w,h) { this.path=[point(this.matrix,x,y),point(this.matrix,x+w,y+h)] }
    fill() { output.path=this.path;output.plate=this.getTransform() }
    fillRect(x,y,w,h) { this.rect(x,y,w,h);this.fill() }
    measureText() {
      return {width:92,actualBoundingBoxLeft:46,actualBoundingBoxRight:46,
        actualBoundingBoxAscent:.019*H,actualBoundingBoxDescent:.008*H}
    }
    fillText(label,x,y) { output.mark={label,pos:point(this.matrix,x,y),m:this.getTransform()} }
    strokeText() {}
  }
  const proto=Context.prototype
  const methods=Object.getOwnPropertyDescriptors(proto)
  const window={CanvasRenderingContext2D:Context}
  const document={getElementById:id=>id==='sip-video-cues'?{textContent:JSON.stringify(cues)}:
    id==='sip-sub-pill'?pill:null,body:{querySelectorAll:()=>[canvas]}}
  const env={window,document,getComputedStyle:el=>({
    opacity:kind==='hidden' && probing && el===pill ? 0:1,visibility:'visible',display:'block'})}
  const wrap=runInNewContext(runtime('video_stage_text.js'),env)
  const audit=runInNewContext(runtime('video_stage_audit.js'),env)
  function draw(t) {
    visits++
    probing=!!window.__sipVideoSeek.plateProbe
    const c=new Context(), u=t%4
    const start=exit ? 0:Math.max(0,1-u/.55)
    const end=tail ? Math.max(0,1-Math.abs(2-u)/.35):Math.max(0,1-(4-u)/.55)
    const phase=Math.max(start,end)
    if (bilingual) top=kind==='tight'?.837:kind==='wrap' && phase>0?.835:.855
    const x=(kind==='side'?.18:pair?.28:.5)*W
    const path=pair?.68+.45*phase:bilingual?.783+.14*phase:.71+.21*phase
    const y=(kind==='static'?.92:kind==='clear'?.71:kind==='moving'?.75-.02*u+.17*phase:path)*H
    const angle=kind==='tilt'?.33:.02
    output={}
    function board(cx=x,cy=y) {
      if (kind!=='bare') c.save()
      c.setTransform(1,angle,-angle,1,kind==='drift'?cx+u*11:cx,kind==='buried' && u===0?1.09*H:cy)
      c.fillStyle=kind==='change' && phase>0?'#002414':color
      if (kind==='transparent') c.globalAlpha=.7
      if (kind==='blend') c.globalCompositeOperation='lighter'
      if (shape==='fillRect') c.fillRect(-w,-h,w*2,h*2)
      else {
        c.beginPath()
        if (shape==='fold'||shape==='triangle') {
          c.moveTo(-w,-h)
          c.lineTo(w-10,-h)
          if (shape==='fold') { c.lineTo(w,-h+9); c.lineTo(w,h) }
          c.lineTo(-w,h)
          c.closePath()
        } else c[shape](-w,-h,2*w,2*h,8)
        c.fill()
      }
      if (kind==='reset') {
        const {a,b,c:skew,d,e,f}=c.getTransform()
        c.setTransform(a,b,skew,d,e,f)
      }
      if (bad || kind==='fault' && probing) throw Error('绘制中断')
      c.save()
      if (kind==='outline') c.strokeText('用电量',0,0)
      c.fillText('用电量',0,kind==='outside'?-h:0)
      c.restore()
      if (kind!=='open' && kind!=='bare') c.restore()
    }
    board()
    if (pair) {
      output.first=output.plate
      const peer=kind==='overlap'?.55:kind==='cut' && u>3.9?.75:.72
      board(peer*W,kind==='split'?y-20:y)
    }
    if (kind==='duplicate') board()
    output.restored=c.getTransform()
  }
  function restored() {
    assert.deepEqual(Object.getOwnPropertyDescriptors(proto),methods)
    assert.ok(!('plateProbe' in window.__sipVideoSeek))
  }
  window.__sipVideoSeek=wrap(draw,cues,[])
  const result=JSON.parse(audit({times,width,height,safe:kind==='off'?0:(bilingual?.19:.16)*height}))
  restored()
  assert.equal(result.fatal,false)
  return {result,H,w,h,visits,restored,
    original(t) { draw(t);return output },
    render(t) { window.__sipVideoSeek(t);restored();return output },
    record() { window.__sipVideoSeek=wrap(draw,cues,result.inks) },
    change() { color='#ff0000' }, fail() { bad=true }}
}

test('带字标牌在停靠处保留原图。入场与离场都在字幕上方，底板和字按同一矩阵绘制',()=>{
  for (const shape of ['fillRect','rect','roundRect','fold']) for (const vertical of [false,true]) {
    const s=meter({shape,vertical})
    assert.deepEqual(s.result.inks.map(r=>r.shot),[0,1],shape)
    assert.deepEqual(s.result.labels,[['用电量'],['用电量']])
    const preview=s.render(.07)
    s.record()
    assert.deepEqual(s.render(2.3),s.original(2.3))
    for (const t of [.07,3.93,.28,7.92,.05,.07]) {
      const next=s.render(t), m=next.plate
      assert.deepEqual(next.mark.m,m)
      assert.deepEqual(next.mark.pos,[m.e,m.f])
      assert.deepEqual(next.path[0],point(m,-s.w,-s.h))
      assert.ok(next.path.every(([,y])=>y<=.84*s.H))
      assert.ok(m.a===m.d && m.a<1 && m.a*.027>=.021)
      assert.deepEqual(next.restored,identity)
    }
    assert.deepEqual(s.render(.07),preview)
    s.change()
    assert.deepEqual(s.render(.07),s.original(.07))
  }
})

test('只在退场扫到字幕或抽样正值退场时，也能在同镜两次停靠位置核对',()=>{
  for (const tail of [false,true]) {
    const s=meter({exit:true,tail})
    const t=tail?2:3.93
    assert.equal(s.result.inks.length,2)
    assert.ok(s.render(t).plate.f < s.original(t).plate.f)
  }
})

test('双语预留区比实际字幕高时保留停靠点。字幕实测高度变化或间隔不足时不压缩',()=>{
  const s=meter({bilingual:true})
  assert.equal(s.result.inks.length,2)
  assert.deepEqual(s.render(2.3),s.original(2.3))
  assert.ok(s.render(.07).path.every(([,y])=>y<=.845*s.H))
  for(const kind of ['wrap','tight']) assert.deepEqual(meter({bilingual:true,kind}).result.inks,[])
})

test('并列读数刚露头时继续核对轨迹。只有上一镜仍在画外的同组标牌才跨镜收远',()=>{
  const s=meter({pair:true})
  assert.deepEqual(s.result.inks.map(x=>x.shot),[0,0,1,1])
  assert.ok(s.result.inks[2].startSec<4)
  s.record()
  assert.deepEqual(s.render(1.5),s.original(1.5))
  for(const t of [.22,4.08,4.22,.1]){
    const out=s.render(t)
    assert.ok(out.plate.f<s.original(t).plate.f)
    assert.equal(out.first.f,out.plate.f)
    assert.equal(out.first.a,out.plate.a)
    assert.notEqual(out.first.e,out.plate.e)
    assert.ok(out.path.every(([,y])=>y<=.84*s.H))
  }
  const cut=meter({pair:true,kind:'cut'})
  assert.equal(cut.result.inks[2].startSec,4)
  for(const kind of ['overlap','split']) assert.deepEqual(meter({pair:true,kind}).result.inks,[])
})


test('缺少独立实底、完整停靠或真实遮挡时不动。保护镜头、描边、复杂轮廓和另一侧标牌',()=>{
  for (const kind of ['off','empty','hidden','bare','open','static','clear','drift','change','moving',
                      'transparent','blend','outline','side','outside','duplicate','tilt','reset','fault']) {
    const s=meter({kind})
    assert.deepEqual(s.result.inks,[],kind)
    assert.deepEqual(s.render(.07),s.original(.07))
  }
  assert.deepEqual(meter({shape:'triangle'}).result.inks,[])
})

test('完全在画外的标牌不被提前拉回。绘制中断也恢复原型，复测和原有检查共享预算',()=>{
  const s=meter({kind:'buried'})
  assert.equal(s.result.inks.length,2)
  assert.deepEqual(s.render(0),s.original(0))
  s.fail()
  assert.throws(()=>s.render(.1),/绘制中断/)
  s.restored()
  const many=meter({count:60})
  assert.ok(many.result.inks.length>0 && many.visits<=60+36)
})
