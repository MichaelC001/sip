/**
 * [INPUT]: videoStageFixture 在内存画布运行产品排版脚本。
 * [OUTPUT]: 验证漏写字号单位与画笔复原。核对模糊阴影、填字与描边的透明度。检查原型还原。
 * [POS]: VideoStage.test.mjs 加载本组用例。逐层核对绘制实参，独立于字幕测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { typeStage, auditCaption } from './videoStageFixture.mjs'

// 只在试画字形时模拟透明度丢失。正片画布不得读回。
function shadowStage(broken, denied = false) {
  const {Canvas,ctx,window,wrap} = typeStage()
  const seen = [], checks = []
  window.document = {createElement() {
    let method
    return {getContext:()=>({
      fillText() {method='fillText'},
      strokeText() {method='strokeText'},
      getImageData() {
        checks.push(method)
        if (denied) throw Error('禁止读取')
        return {data:new Uint8ClampedArray([255,255,255, broken.includes(method) ? 255 : 25])}
      }
    })}
  }}
  Object.assign(ctx,{shadowBlur:4,shadowColor:'rgba(0, 0, 0, 0.7)',globalAlpha:.25,
    fillStyle:'#bcde10',strokeStyle:'rgba(4, 52, 9, 0.5)',globalCompositeOperation:'source-over',
    getImageData(){assert.fail('不可读取正片')}})
  const proto = Canvas.prototype
  for (const op of ['fillText','strokeText']) proto[op] = function(text) {
    seen.push([this.globalAlpha,this[op==='fillText'?'fillStyle':'strokeStyle']])
    if (text==='异常') throw Error(text)
  }
  return {proto,ctx,wrap,seen,checks}
}

test('试画只做一次。模糊阴影下的填字和描边单独补偿。异常退出也恢复原色和原型', () => {
  const {proto,ctx,wrap,seen,checks} = shadowStage(['fillText','strokeText'])
  const {fillText,strokeText} = proto
  const draw = wrap(t=>{
    ctx.fillText('换乘',24,25)
    ctx.strokeText(t ? '异常':'换乘',24,25)
  })
  draw(0)
  assert.throws(()=>draw(1),/异常/)
  assert.deepEqual(checks,['fillText','strokeText'])
  const expected = [[1,'rgba(188,222,16,0.25)'],[1,'rgba(4, 52, 9,0.125)']]
  assert.deepEqual(seen,[...expected,...expected])
  assert.equal(ctx.globalAlpha,.25)
  assert.equal(ctx.fillStyle,'#bcde10')
  assert.equal(ctx.strokeStyle,'rgba(4, 52, 9, 0.5)')
  assert.equal(proto.fillText,fillText)
  assert.equal(proto.strokeText,strokeText)
})

test('不改正确画笔、无模糊、透明阴影、渐变和特殊合成。拒绝读取时沿用原画', () => {
  for (const denied of [false,true]) {
    const {ctx,wrap,seen} = shadowStage(['strokeText'],denied)
    const texture = {}
    wrap(()=>{
      ctx.fillText('上行',2,3)
      ctx.strokeText('上行',2,3)
      ctx.shadowBlur=0
      ctx.strokeText('上行',2,3)
      ctx.shadowBlur=4
      ctx.shadowColor='rgba(0, 0, 0, 0)'
      ctx.strokeText('上行',2,3)
      ctx.shadowColor='#000000'
      ctx.globalCompositeOperation='copy'
      ctx.strokeText('上行',2,3)
      ctx.globalCompositeOperation='source-over'
      ctx.strokeStyle=texture
      ctx.strokeText('上行',2,3)
    })(0)
    const orig = [.25,'rgba(4, 52, 9, 0.5)']
    assert.deepEqual(seen,[[.25,'#bcde10'],denied?orig:[1,'rgba(4, 52, 9,0.125)'],orig,orig,orig,[.25,texture]])
  }
})

test('预检按每一笔的合成透明度记录文字。渐隐文字不遮挡字幕', () => {
  const {labels,issues}=auditCaption(c=>{
    c.globalAlpha=.5
    c.fillStyle='rgba(120, 20, 0, 0.6)'
    c.strokeStyle='#223344'
    c.fillText('已离场',190,254)
    c.strokeText('描边可见',20,50)
    c.globalAlpha=1
    c.strokeStyle='rgba(100, 20, 0, 0.1)'
    c.strokeText('虚化描边',20,50)
    c.fillText('入场',20,80)
  })
  assert.deepEqual(labels,[['描边可见','入场'],['描边可见','入场']])
  assert.deepEqual(issues,[])
})

test('只给明确字体族前的两位裸字号补单位，保留字重、合法字号、行高和宽度', () => {
  const {Canvas,wrap,ctx} = typeStage()
  const descriptor = Object.getOwnPropertyDescriptor(Canvas.prototype,'font')
  wrap(() => {
    ctx.font='40   "PingFang SC","Hiragino Sans GB",sans-serif'
    assert.equal(ctx.font,'40px   "PingFang SC","Hiragino Sans GB",sans-serif')
    ctx.fillText('绕行一圈的时间',112,99,300)
    ctx.font="23.5 'A', serif"
    assert.equal(ctx.font,"23.5px 'A', serif")
    ctx.font='24 sans-serif'
    assert.equal(ctx.font,'24px sans-serif')
    for (const spec of ['10px serif','700 "Title"','40 20px "Title"','60 medium serif',
      '50 1.2em/1.4 system-ui','50% serif','italic 400 34px "A"','0 "A"','42 serif-extra','24 480']) {
      ctx.font=spec
      assert.equal(ctx.font,spec)
    }
  })(1)
  assert.deepEqual(ctx.calls,[['绕行一圈的时间',112,99,300]])
  assert.deepEqual(Object.getOwnPropertyDescriptor(Canvas.prototype,'font'),descriptor)
})

test('恢复误填最大宽度的字号，保留合法小字、引号字体名和显式宽度', () => {
  const {Canvas,wrap,ctx} = typeStage()
  const initial = Object.getOwnPropertyDescriptor(Canvas.prototype,'font')
  wrap(() => {
    ctx.font = '750 88px 815'
    assert.equal(ctx.font,'750 88px sans-serif')
    ctx.fillText('哪里更快？',100,434)
    ctx.fillText('下一行',100,566)
    ctx.font = 'bold 42px 560'
    ctx.fillText('总计',10,50,320)
    for (const font of ['9px sans-serif','88px "815"','italic 600 18px A, serif']) {
      ctx.font=font
      assert.equal(ctx.font,font)
    }
  })(1)
  assert.deepEqual(ctx.calls,[['哪里更快？',100,434,815],['下一行',100,566],['总计',10,50,320]])
  assert.deepEqual(Object.getOwnPropertyDescriptor(Canvas.prototype,'font'),initial)
  assert.throws(()=>wrap(()=>{throw Error('异常')})(2),/异常/)
  assert.deepEqual(Object.getOwnPropertyDescriptor(Canvas.prototype,'font'),initial)
})

test('字号和字色必须成对写反才复原。不同画布、合法字体和异常退出互不影响', () => {
  const {Canvas,wrap,ctx} = typeStage(), other = new Canvas()
  Object.defineProperty(Canvas.prototype,'fillStyle',{configurable:true,
    set(v){ this.ink = v }, get(){ return this.ink }})
  const original = Object.getOwnPropertyDescriptor(Canvas.prototype,'fillStyle')
  const bad = '900 #ffd040px "A", sans-serif'
  assert.throws(()=>wrap(()=>{
    ctx.font=bad
    ctx.fillStyle=73.5
    assert.equal(ctx.font,'900 73.5px "A", sans-serif')
    assert.equal(ctx.fillStyle,'#ffd040')
    ctx.font=bad
    other.fillStyle=40
    assert.equal(other.fillStyle,40)
    ctx.font='15px "A #ddfpx regular"'
    ctx.fillStyle=21
    assert.equal(ctx.font,'15px "A #ddfpx regular"')
    ctx.font=bad
    ctx.fillStyle='#123'
    assert.equal(ctx.fillStyle,'#123')
    throw Error('退出绘制')
  })(3),/退出绘制/)
  assert.deepEqual(Object.getOwnPropertyDescriptor(Canvas.prototype,'fillStyle'),original)
})

test('同一标签的阴影随正文复原。其他文字、独立写错和同字跨帧保留原画笔', () => {
  const {Canvas,wrap,ctx:c} = typeStage()
  const states = [], calls = []
  const proto = Canvas.prototype
  const valid = Object.getOwnPropertyDescriptor(proto, 'font')
  Object.defineProperty(proto, 'font', {...valid, set(v){
    if (!v.includes('#')) valid.set.call(this,v)
  }})
  Object.defineProperty(proto,'fillStyle',{configurable:true,
    get(){ return this.ink }, set(v){ if (typeof v === 'string') this.ink = v }})
  c.save = () => states.push([c.currentFont,c.ink,c.matrix])
  c.restore = () => { [c.currentFont,c.ink,c.matrix] = states.pop() }
  c.setTransform = m => { c.matrix = m }
  c.fillStyle = '#000'
  proto.fillText = function(value,x){ calls.push([value,x,this.font,this.fillStyle]) }
  function label(text,x,ink) {
    c.save()
    c.font='bold #ffc800px sans-serif'
    c.fillStyle=ink
    c.fillText(text,x,18,160)
    c.restore()
  }
  const draw = wrap(t=>{
    if (t===1) {
      label('涨幅',23,'#141414')
      label('涨幅',20,48)
      label('另一个',45,'#434343')
    }
    label('月',20,t===1?'#246':34)
  })
  draw(1)
  draw(2)
  assert.deepEqual(calls,[
    ['涨幅',23,'bold 48px sans-serif','#141414'],
    ['涨幅',20,'bold 48px sans-serif','#ffc800'],
    ['另一个',45,'10px sans-serif','#434343'],
    ['月',20,'10px sans-serif','#246'],
    ['月',20,'bold 34px sans-serif','#ffc800'],
  ])
  assert.equal(c.font,'10px sans-serif')
  assert.equal(c.fillStyle,'#000')
  assert.deepEqual(states,[])
})
