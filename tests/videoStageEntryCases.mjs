/**
 * [INPUT]: videoStageFixture 提供双倍画布、预检与录制脚本。
 * [OUTPUT]: 验证入镜显字、交接角标与持续叠字。校验倒放、预览、歧义与补采上限。
 * [POS]: 以不同方向、位置和时长构造运动。标签与原稿无关。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { typeStage, auditCaption } from './videoStageFixture.mjs'

const cues = [{startSec:0,endSec:4},{startSec:4,endSec:8}]
const style = {font:'18px serif',textAlign:'left',textBaseline:'alphabetic',fillStyle:'#123456'}
const matrix = {a:2,b:0,c:0,d:2,e:40,f:20}
function captions(mode='') {
  return auditCaption((c,t)=>{
    if (t>=4) return
    if (mode==='fault' && Math.abs(t-1.2)<.01) throw Error('缺帧')
    Object.assign(c,style)
    const x=mode==='edge'?850:340
    c.fillText('港口仓库',x,180)
    if (mode==='late' && t<1.5) return
    if (mode!=='inline') c.textAlign='center'
    const text=mode==='number'?'出口 20 箱':mode==='duplicate'?'港口仓库':mode==='part'?'仓库':'到港船只'
    const dx=mode==='move'?4*(t-2):0
    if (mode==='stroke') c.strokeText(text,x+63,185)
    if (mode==='double') c.fillText(text,x,290)
    if (mode==='fade') c.globalAlpha=t<1.8 ? .8 : 1
    if (mode==='shadow') c.shadowColor='#990000'
    if (mode==='tilt') c.getTransform=()=>({...matrix,c:.01})
    c.fillText(text,x+(mode==='same'?0:mode==='touch'?76:63)+dx,185)
  },{cues,times:[2,6]})
}

test('独立短注在三个时刻原位重叠才报修，不移动文字或删除内容',()=>{
  const {issues,labels,inks}=captions()
  assert.equal(issues.length,1)
  assert.match(issues[0],/第 1 镜 .*港口仓库.*到港船只.*持续重叠/)
  assert.deepEqual(labels[0].sort(),['到港船只','港口仓库'])
  assert.deepEqual(inks,[])
})

test('叠字复检跳过擦边、经过、渐变、遮罩边缘、数值和不确定测量',()=>{
  for (const mode of ['touch','move','number','same','inline','duplicate','part','stroke','double','fade','shadow','tilt','late','fault','edge']) {
    const {issues,failed}=captions(mode)
    assert.deepEqual(issues,[],mode)
    assert.deepEqual(failed,[],mode)
  }
})

function inspect(mode='') {
  return auditCaption((c,t)=>{
    if (t>=4) return
    if (mode==='fault' && t<.4) throw Error('补采异常')
    Object.assign(c,style)
    const d=(t-.5)*500
    const mark=()=>{
      c.fillText('货架',mode==='both'?390+d/2:390,216)
    }
    if (mode!=='reverse') mark()
    if (t>=.36 || mode==='always' || (t>=.2 && ['fading','readable'].includes(mode))) {
      c.fillStyle='#89d3e4'
      c.globalAlpha=t<.36 ? (mode==='fading' ? .15 : .4) : (t<.57 ? .75 : 1)
      if (mode==='blur') c.shadowColor='#ff4400'
      if (mode==='glow') c.filter='blur(5px)'
      if (mode==='stroke') c.strokeText('包裹',390+d,216)
      if (mode==='duplicate') c.fillText('包裹',320,170)
      if (mode==='tilt') c.getTransform=()=>({...matrix,b:.2})
      if (mode!=='blink' || t<.9) {
        c.fillText(mode==='units'?'18 箱':mode==='identical'?'货架':'包裹',
          mode==='still'?390:mode==='vertical'?401:390+d,
          mode==='vertical'?216-d:mode==='apart'?170:216)
      }
      c.globalAlpha=1
      c.fillStyle=style.fillStyle
    }
    if (mode==='reverse') mark()
  },{cues,times:[2,6]})
}

test('入镜标注穿过固定短注时错开显字，保留原文与位置',()=>{
  for (const mode of ['','reverse','vertical','fading']) {
    const {inks,issues,labels}=inspect(mode)
    assert.equal(inks.length,1,mode)
    const [r]=inks
    assert.equal(r.text,'包裹')
    assert.equal(r.shot,0)
    assert.equal(r.from,'#89d3e4')
    assert.ok(r.revealSec>.5 && r.revealSec<=.8)
    assert.deepEqual(issues,[])
    assert.deepEqual(labels[0].sort(),['包裹','货架'])
  }
})

test('不改早已出现的文字、数值、笔画、同字、并行运动或缺帧',()=>{
  for (const mode of ['always','readable','apart','units','still','identical','duplicate','stroke','both','blur','glow','tilt','fault','blink']) {
    const {inks,failed,issues}=inspect(mode)
    assert.deepEqual(inks,[],mode)
    assert.deepEqual(failed,[],mode)
    assert.deepEqual(issues,[],mode)
  }
})

test('显字只跟本镜时间。预览与录制倒放一致，其他文字和画笔不变',()=>{
  const rules=inspect().inks
  const begin=rules[0].revealSec
  for (const preview of [true,false]) {
    const {Canvas,ctx,wrap,window}=typeStage()
    Object.assign(ctx,style,{canvas:{width:1920,height:1080,isConnected:true},matrix,
      globalAlpha:.75,globalCompositeOperation:'source-over',fillStyle:'#89d3e4'})
    let drawn=[]
    const original=Canvas.prototype.fillText=function(text,x,y){drawn.push([text,x,y,this.globalAlpha])}
    window.__sipVideoSeek={previewInks:preview?rules:[]}
    const seek=wrap(()=>{
      ctx.fillText('包裹',411,216)
      ctx.fillText('货架',390,216)
    },cues,preview?[]:rules)
    for (const t of [1.45, .5, begin+.06, 4.5, .5]) {
      drawn=[]
      seek(t)
      assert.deepEqual(drawn.at(-1),['货架',390,216,.75])
      const a=drawn.find(row=>row[0]==='包裹')?.[3] ?? 0
      if (t===.5) assert.equal(a,0)
      else if (t===begin+.06) assert.ok(a>0&&a<.75)
      else assert.equal(a,.75)
      assert.equal(ctx.globalAlpha,.75)
      assert.equal(Canvas.prototype.fillText,original)
    }
    ctx.fillStyle='#123456'
    drawn=[]
    seek(.5)
    assert.deepEqual(drawn[0],['包裹',411,216,.75])
  }
})

test('标注补采有总上限，不额外读取像素',()=>{
  const cues=Array.from({length:64},(_,i)=>({startSec:4*i,endSec:4*(i+1)}))
  let reads=0,seeks=0
  const result=auditCaption((c,t)=>{
    seeks++
    c.getImageData=()=>{ reads++; throw Error('不应取色') }
    Object.assign(c,style)
    c.fillText('入库',180+t%4*25,145)
    c.fillText('出库',660,300)
  },{cues,times:cues.map(c=>c.startSec+2)})
  assert.deepEqual(result.inks,[])
  assert.ok(seeks>64 && seeks<=64+36)
  assert.equal(reads,0)
})

// ---- 同一角落交接两条短注 ----
function exchange(mode='') {
  let seeks=0
  const result=auditCaption((c,t)=>{
    seeks++
    Object.assign(c,style,{fillStyle:'#8799a8'})
    const x=mode==='middle'?420:39
    const old=mode==='number'?'仓库 2':'装船示意'
    const next=mode==='same'?old:'到港实拍'
    if (t<4) {
      c.fillText(old,x,39)
      if (mode==='stroke') c.strokeText(old,x,39)
      if (mode==='double') c.fillText(old,x,180)
    }
    if (t>=(mode==='cut'?4:mode==='blink'?3.89:3.148)) {
      if (mode==='fade' && t<4) c.globalAlpha=.8
      if (mode==='fault' && t<4) throw Error('采样中断')
      if (mode==='move' && t<4) c.fillText(next,x+10,39)
      else c.fillText(next,x,39)
    }
  },{cues,times:[2,6]})
  assert.ok(seeks<=2+36)
  return result
}

test('角标交接仅撤下同一落点的旧字，预览、录制和倒放一致',()=>{
  const {inks,labels}=exchange()
  assert.equal(inks.length,1)
  assert.ok(inks[0].retireSec>=3.12 && inks[0].retireSec<=3.148)
  assert.deepEqual(labels,[['装船示意'],['到港实拍']])
  for (const preview of [true,false]) {
    const {ctx,wrap,window}=typeStage()
    Object.assign(ctx,style,{canvas:{width:1920,height:1080,isConnected:true},matrix,
      globalCompositeOperation:'source-over',globalAlpha:1,fillStyle:'#8799a8'})
    window.__sipVideoSeek={previewInks:preview?inks:[]}
    const seek=wrap(t=>{
      ctx.fillText('装船示意',39,39)
      if(t>=3.148)ctx.fillText('到港实拍',39,39)
      ctx.fillText('装船示意',590,39)
    },cues,preview?[]:inks)
    for(const t of [3.15,2,4.2,3.85,3.08]){
      ctx.calls.length=0
      seek(t)
      const left=ctx.calls.filter(a=>a[1]===39).map(a=>a[0])
      assert.deepEqual(left,t<3.148?['装船示意']:t<4?['到港实拍']:['装船示意','到港实拍'])
      assert.equal(ctx.calls.at(-1)[1],590)
    }
  }
})

test('角标交接保留数字、切镜、位置变化、短闪和作者的渐隐。遇到不确定画笔就跳过',()=>{
  for(const mode of ['number','same','cut','middle','stroke','double','move','blink','fade','fault']){
    const {inks,failed}=exchange(mode)
    assert.deepEqual(inks,[],mode)
    assert.deepEqual(failed,[])
  }
})
