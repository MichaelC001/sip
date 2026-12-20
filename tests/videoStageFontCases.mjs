/**
 * [INPUT]: videoStageFixture 在内存画布运行产品排版脚本。
 * [OUTPUT]: 验证宽度、字号与颜色错位的复原条件。检查阴影和原型还原。
 * [POS]: VideoStage.test.mjs 加载本组用例。逐层核对绘制实参，独立于字幕测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { typeStage } from './videoStageFixture.mjs'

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
