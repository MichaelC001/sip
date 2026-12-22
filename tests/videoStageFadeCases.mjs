/**
 * [INPUT]: videoStageFixture 提供实际的渐隐保护和同镜重试脚本。
 * [OUTPUT]: 验证独立试画、微弱渐变、画笔复原、合成模式和失败重试的边界。
 * [POS]: 用内存画布固定读回异常。真实像素由 WebKit 验片确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

function setup(result = 'white') {
  class CanvasGradient { addColorStop() {} }
  const gradient = new CanvasGradient()
  const calls = []
  let reads = 0
  class Canvas {
    fillStyle = '#e1cb8b'
    strokeStyle = '#e69925'
    globalAlpha = 1
    globalCompositeOperation = 'source-over'
    createLinearGradient() { return gradient }
    getImageData() {
      assert.notEqual(this, frame)
      reads++
      if (result === 'denied') throw Error('像素不可读')
      const damaged = this.fillStyle instanceof CanvasGradient &&
        this.globalAlpha > 0 && this.globalAlpha < .000016 && result === 'white'
      return {data:damaged ? [255,255,255,255] : [18,42,73,255]}
    }
  }
  const methods = ['fillRect','strokeRect','fill','stroke','fillText','strokeText']
  for (const method of methods) {
    Canvas.prototype[method] = function(...args) {
      if (this === frame) {
        calls.push({method,alpha:this.globalAlpha,args})
        if (args[0] === 'fail') throw Error('保留原异常')
      }
      return method
    }
  }
  const frame = new Canvas()
  const window = {
    CanvasRenderingContext2D:Canvas,CanvasGradient,
    document:{createElement:()=>({getContext:()=>new Canvas()})}
  }
  const wrap = runInNewContext('(' + runtime('video_stage_fade.js') + ')',{window})
  const descriptors = Object.getOwnPropertyDescriptors(Canvas.prototype)
  return {wrap,frame,gradient,methods,calls,proto:Canvas.prototype,reads:()=>reads,
    restored:()=>assert.deepEqual(Object.getOwnPropertyDescriptors(Canvas.prototype),descriptors)}
}

test('只有独立画布复现白闪才启用。正常或无权限时保持绘制函数身份',()=>{
  for (const kind of ['normal','denied']) {
    const s=setup(kind), draw=()=>17
    assert.equal(s.wrap(draw),draw)
    assert.equal(s.reads(),1)
    s.restored()
  }
  const bare=runInNewContext('(' + runtime('video_stage_fade.js') + ')',{window:{}})
  const draw=()=>{}
  assert.equal(bare(draw),draw)
})

test('趋近透明的渐变只在本笔归零。读回不进逐帧路径，跳帧保持原值和参数',()=>{
  const s=setup(), c=s.frame, path={}
  c.strokeStyle=c.fillStyle=s.gradient
  const render=s.wrap(t=>{
    for (const method of s.methods) {
      const prior=c.globalAlpha
      assert.equal(c[method](path,t,7),method)
      assert.equal(c.globalAlpha,prior)
      assert.equal(s.calls.at(-1).args[0],path)
      assert.equal(s.calls.at(-1).args[1],t)
      assert.equal(c.fillStyle,s.gradient)
      assert.equal(c.strokeStyle,s.gradient)
    }
    return t
  })
  for (const [time,a,y] of [[0,0,0],[4,.0000012,0],[6,1/65536,0],[3,.00002,.00002],[5,.82,.82],[4,.0000012,0]]) {
    c.globalAlpha=a
    assert.equal(render(time),time)
    assert.ok(s.calls.slice(-s.methods.length).every(x=>x.alpha===y))
    s.restored()
  }
  assert.equal(s.reads(),1)
})

test('保留实色、纹理、擦除蒙版和有意的闪光。填字和描边按各自画笔判断',()=>{
  const s=setup(), c=s.frame, a=.000001
  s.wrap(()=>{
    c.globalAlpha=a
    c.strokeStyle=s.gradient
    c.fillRect(); c.stroke()
    c.fillStyle={};c.fill()
    c.fillStyle=s.gradient
    for (const mode of ['copy','destination-in','destination-atop','source-in','source-out']) {
      c.globalCompositeOperation=mode
      c.fillRect()
    }
    c.globalCompositeOperation='screen'
    c.fillRect()
    c.globalAlpha=.9;c.fillRect()
  })()
  assert.deepEqual(s.calls.map(x=>x.alpha),[a,0,a,a,a,a,a,a,0,.9])
  s.restored()
})

test('画笔异常还原作者透明度。预检仍报错，录制走原来的同镜重试',()=>{
  const s=setup(), c=s.frame, a=.000003
  const seek=runInNewContext('(' + runtime('video_stage_seek.js') + ')')
  c.fillStyle=s.gradient
  c.globalAlpha=a
  const seen=[]
  const render=seek(s.wrap(t=>{
    seen.push(c.globalAlpha)
    c.fillRect(t===1?'fail':'ok')
  }),[{startSec:0,endSec:2}])
  assert.throws(()=>render(1),/保留原异常/)
  assert.equal(c.globalAlpha,a)
  s.restored()
  assert.equal(render(1,24),true)
  assert.deepEqual(seen,[a,a,a,a])
  assert.ok(s.calls.every(x=>x.alpha===0))
  assert.equal(c.globalAlpha,a)
  assert.equal(s.reads(),1)
  s.restored()
})

test('遇到已经锁定的方法保持原样，尊重调用方已有画笔，结束后完整复原',()=>{
  const s=setup(), c=s.frame, a=.000001
  c.fillStyle=s.gradient
  c.globalAlpha=a
  const prev=s.proto.fillRect
  Object.defineProperty(s.proto,'fillRect',{writable:false})
  const previous=s.proto.fill
  const hook=s.proto.fill=function(...args){return previous.apply(this,args)}
  s.wrap(()=>{c.fillRect();c.fill()})()
  assert.deepEqual(s.calls.map(x=>x.alpha),[a,0])
  assert.equal(s.proto.fillRect,prev)
  assert.equal(s.proto.fill,hook)
})
