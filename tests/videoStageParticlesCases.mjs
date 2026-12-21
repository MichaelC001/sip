/**
 * [INPUT]: videoStageFixture 读取原生舞台内嵌的点群、折光与印版脚本。
 * [OUTPUT]: 验证按秒回放、投影曲线、分层采样、离焦、图层复用、取景和蒙版边界。
 * [POS]: 在独立上下文模拟加速失效。真实光栅化交给 WebKit 验片。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

function brush(width = 1920, height = 1080) {
  const stack = []
  return {
    canvas: {width, height}, calls: [], globalAlpha: .7, globalCompositeOperation: 'source-over',
    fillStyle: 'old', strokeStyle: 'old',
    save() {
      const {globalAlpha, globalCompositeOperation, fillStyle, strokeStyle} = this
      stack.push({globalAlpha, globalCompositeOperation, fillStyle, strokeStyle})
    },
    restore() { Object.assign(this, stack.pop()) },
    translate(x, y) { this.calls.push(['translate', x, y]) },
    rotate(a) { this.calls.push(['rotate', a]) },
    fillRect(x, y, w, h) { this.calls.push(['mark', x+w/2, y+h/2, w, this.fillStyle, this.globalAlpha]) },
    drawImage(...args) { this.calls.push(['draw', this.globalCompositeOperation, ...args]) },
    clearRect(...args) { this.calls.push(['clear', ...args]) },
    arc(...args) { this.calls.push(['arc', ...args]) },
    quadraticCurveTo(...args) { this.calls.push(['curve', ...args]) },
    beginPath() {}, moveTo() {}, stroke() {}, fill() {}, clip() {},
    createPattern(_, repeat) { return repeat },
    createRadialGradient() { return { addColorStop() {} } },
  }
}

function particles(createElement = () => ({getContext: () => null})) {
  return runInNewContext(runtime('video_stage_particles.js'), {document: {createElement}})
}

function checkBrush(ctx) {
  assert.equal(ctx.globalAlpha, .7)
  assert.equal(ctx.globalCompositeOperation, 'source-over')
  assert.equal(ctx.fillStyle, 'old')
}

test('点群只在初始化采样，回放和另开窗口同帧同色', () => {
  const create = particles()
  let n = 0
  const shape = (a, b, c, i) => {
    n++
    return [a-.5, b-.5, c-.5, -.5, .25, 0, i*0x13202]
  }
  const cloud = create(shape, 15)
  const marks = (paint, t) => {
    const ctx = brush()
    paint(ctx, t, {yaw: .2, tilt: .1})
    checkBrush(ctx)
    return ctx.calls
  }
  const first = marks(cloud, .64)
  assert.equal(first.length, 16)
  assert.notDeepEqual(marks(cloud, 0), first)
  assert.deepEqual(marks(cloud, .64), first)
  assert.equal(n, 15)
  assert.deepEqual(marks(particles()(shape, 15), .64), first)
})

test('透视点群按弧线控制点转弯，转动相机，离焦扩散并衰减', () => {
  const create = particles()
  const curve = create(() => [-.5,0,0, .5,0,0, 0xff6601, 0,1,0], 1)
  const at = (paint, t, opts = {}) => {
    const ctx = brush()
    paint(ctx, t, {scale: 200, ...opts})
    assert.deepEqual(ctx.calls[0], ['translate',960,540])
    return ctx.calls[1]
  }
  assert.deepEqual(at(curve, -.5).slice(1, 5), [-100,0,800/1080,'rgb(255,102,1)'])
  assert.deepEqual(at(curve, .5).slice(1, 3), [0,100])
  assert.equal(at(curve, 2)[1], 100)
  assert.ok(Math.abs(at(curve, 1, {roll: Math.PI/2})[2]-100) < .001)
  const deep = create(() => [.25,0,1, .25,0,1], 1)
  assert.equal(at(deep, 0)[1], 75)
  const defocused = at(deep, 0, {blur: 6})
  const sharp = at(deep, 0, {blur: 6, focus: 1})
  assert.equal(defocused[3], sharp[3]*3)
  assert.ok(Math.abs(defocused[5]*9-sharp[5]) < 1e-6)
})

test('点群拒绝错参，空集、近裁面和不可见点均不分配图形设备', () => {
  let devices = 0
  const create = particles(() => { devices++; return {getContext: () => null} })
  assert.throws(() => create(3), /坐标函数/)
  for (const sample of [[0], [1,2,3,4,5,NaN], [1,2,3,4,5,6,7,8]]) {
    assert.throws(() => create(() => sample, 1), /返回/)
  }
  const ctx = brush()
  create(() => [], -1)(ctx, 0)
  create(() => [0,0,3,0,0,3], 1)(ctx, 0)
  create(() => [4,0,0,4,0,0], 1)(ctx, 0)
  create(() => [0,0,0,0,0,0], 1)(ctx, 0, {yaw: Infinity})
  assert.equal(devices, 0)
  assert.ok(ctx.calls.every(([k]) => k === 'translate'))
  checkBrush(ctx)
})

test('二维回退按粒子编号取样，一颗离开画面时其余静止点不闪烁', () => {
  const create = particles()
  const cloud = create((u,v,w,i) => i ? [u,v,0,u,v,0] : [0,0,0,2,0,0], 16000)
  function still(t) {
    const ctx = brush()
    cloud(ctx, t)
    return ctx.calls.filter(([k,x,y]) => k === 'mark' && x+y > 0)
  }
  const before = still(0), after = still(1)
  assert.ok(before.length >= 7999 && before.length <= 8000)
  const stayed = after.filter((v,i) => v[1] === before[i]?.[1] && v[2] === before[i]?.[2])
  assert.equal(stayed.length, before.length)
})

test('降采样不抹去按奇偶编号交替绘制的左右两翼', () => {
  const ctx = brush()
  particles()((u,v,w,i) => {
    const x = i%2 ? .5 : -.5
    return [x,v,0,x,v,0]
  }, 32000)(ctx, .5)
  const marks = ctx.calls.filter(([k]) => k === 'mark')
  assert.equal(marks.length, 8000)
  const left = marks.filter(([,x]) => x<0).length
  assert.ok(left>3750 && left<4250, String(left))
})

test('两群点共用一层，只上传可见点。设备丢失后继续在二维画布绘制', () => {
  let devices = 0, lost = false
  const uploads = []
  const gl = new Proxy({
    getProgramParameter: () => true, isContextLost: () => lost, getError: () => 0, NO_ERROR: 0,
    bufferData: (_, points, hint, start, len) => uploads.push([start,len,points[0]]),
  }, { get: (target,k) => target[k] ?? (() => ({})) })
  const create = particles(() => {
    devices++
    return {getContext: kind => kind === 'webgl2' ? gl : null}
  })
  const ctx = brush()
  const make = i => create((a,b,c,j) => [j*3+i,0,0,0,0,0], 3)
  const first = make(.5)
  first(ctx, 0)
  make(.25)(ctx, 0)
  assert.equal(devices, 1)
  assert.deepEqual(uploads, [[0,7,.5],[0,7,.25]])
  assert.equal(ctx.calls[1][2], ctx.calls[3][2])
  assert.equal(ctx.calls[1][2].width, 1080)
  lost = true
  first(ctx, 0)
  assert.equal(ctx.calls.at(-1)[0], 'mark')
  assert.equal(ctx.calls.at(-1)[1], 270)
  checkBrush(ctx)
})

function materials() {
  const layers = []
  const document = {createElement() {
    const ctx = brush(300,150)
    layers.push(ctx)
    return {...ctx.canvas, getContext: () => ctx}
  }}
  return {layers, ...runInNewContext(runtime('video_stage_materials.js'), {document})}
}

test('透镜贴边时取景仍在图内，分带连续，不反馈采样目标画布', () => {
  const {lens} = materials()
  const ctx = brush(), source = {width: 860,height: 400}
  lens(ctx, ctx.canvas)
  lens(ctx, source, {radius: -1})
  assert.equal(ctx.calls.length, 0)
  lens(ctx, source, {x:16,y:70,radius:145,u:-.1,v:2,zoom:2,angle:.7})
  const strips = ctx.calls.filter(([k]) => k === 'draw')
  assert.deepEqual(ctx.calls[0], ['translate',16,70])
  assert.equal(strips.length, 49)
  let prev = 200
  for (const [,,src,x,y,w,h] of strips) {
    assert.equal(src, source)
    assert.ok(x>=0 && x+w<=860 && y+h<=400.001)
    assert.ok(Math.abs(prev-y)<1e-6 && h>0)
    prev = y+h
  }
  assert.equal(prev, 400)
  assert.ok(ctx.calls.some(([k,a]) => k === 'rotate' && a === .7))
  checkBrush(ctx)
})

test('弧线和网点印版逐次清空，只在透明蒙版内套色并恢复合成状态', () => {
  const {layers, inkPlate} = materials()
  const ctx = brush(), source = {width:240,height:120}
  inkPlate(ctx, ctx.canvas)
  inkPlate(ctx, source, {coverage: 0})
  assert.equal(layers.length, 0)
  inkPlate(ctx, source, {x:5,y:-2,bend:30,pitch:14})
  const plate = layers[0]
  assert.ok(plate.calls.some(([k]) => k === 'curve'))
  assert.deepEqual(plate.calls.at(-1), ['draw','destination-in',source,0,0])
  assert.deepEqual(ctx.calls[0].slice(0,2), ['draw','multiply'])
  assert.deepEqual(ctx.calls[0].slice(3), [5,-2])
  inkPlate(ctx, source, {dots:true,pitch:12,ink:'#aa3322'})
  inkPlate(ctx, source, {dots:true,pitch:8,ink:'#335577'})
  assert.equal(layers.length, 2)
  assert.equal(plate.calls.filter(([k]) => k === 'clear').length, 3)
  assert.equal(layers[1].calls.filter(([k]) => k === 'clear').length, 2)
  assert.equal(layers[1].calls.at(-1)[1], 4)
  checkBrush(ctx)
  checkBrush(plate)
})
