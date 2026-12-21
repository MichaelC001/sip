/**
 * [INPUT]: videoStageFixture 按实际调用顺序复测画布和字幕。每行可独立改变底色。
 * [OUTPUT]: 核对同列图例和小标题。混合背景、笔色、位移或配对失稳时保留原笔画。
 * [POS]: 检查预检与录制的交界。颜色观感由实际录制和缩小后的像素核验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditCaption, typeStage } from './videoStageFixture.mjs'

const peach='#ffbb84', mint='#82eed0'
const style={font:'500 14px sans-serif',textAlign:'left',textBaseline:'middle'}
function chart({kind='',portrait=false,count=2,stack=false}={}) {
  const width=portrait?540:960, height=portrait?960:540
  const cues=Array.from({length:count},(_,i)=>({startSec:i*4,endSec:i*4+4}))
  const times=cues.map(c=>c.startSec+2.08)
  let reads=0
  const cells=[]
  const sampler={
    clearRect(){cells.length=0},
    drawImage(canvas,x,y,w,h,dx,dy,dw,dh) {
      for(let i=0;i<dh;i++) cells[dy+i]=canvas.gray
    },
    getImageData(x,y,w,h) {
      reads++
      if (kind==='error') throw Error('不可取色')
      const data=new Uint8ClampedArray(w*h*4)
      for(let i=0;i<w*h;i++){
        const gray=kind==='edge' && i%w<w/2?20:cells[Math.floor(i/w)]
        data.fill(gray,4*i,4*i+3)
        data[4*i+3]=kind==='transparent' && i===0?0:255
      }
      return {data}
    }
  }
  const result=auditCaption((c,t)=>{
    const at=t%4, phase=at/4
    if(kind==='late' && phase<.38) return
    const x=kind==='center'?width/2-46:kind==='right'?width-114:32
    const y=height*.26
    Object.assign(c,style)
    if(kind==='right') c.textAlign='right'
    c.measureText=()=>{
      const h=c.font===style.font?11:18
      return {width:75,actualBoundingBoxLeft:0,actualBoundingBoxRight:75,
        actualBoundingBoxAscent:h-2,actualBoundingBoxDescent:2}
    }
    c.fillStyle=kind==='muted'?'#999591':kind==='dim'?'#a03509':peach
    c.canvas.gray=t>=4 && count===2 || kind==='clear' || (kind==='flash' && phase<.4) ? 26 : 143
    if(kind==='soft' && phase>.75)c.globalAlpha=.88
    if(kind==='early' && phase<.4)c.globalAlpha=.8
    if(kind==='shadow') c.shadowColor='#08111a'
    const word=kind==='number'?'84':'Orchid'
    c.fillText(word,x+(kind==='move' && phase>.75?4:0),y)
    if(kind==='doubled') c.fillText(word,x,y+54)
    if(kind==='outline' && phase<.4) c.strokeText(word,x,y)
    if(kind==='solo' || (kind==='exit' && phase>.7)) return
    c.canvas.gray=26
    if(stack)c.font='600 22px sans-serif'
    c.fillStyle=kind==='same'?peach:stack || kind==='plain'?'#eef1fa':mint
    c.fillText('Petal',x+(kind==='stagger'?46:kind==='wander' && phase>.55?7:0),y+(stack?26:height*.31))
    if(kind==='erase' && phase<.4)c.clearRect(0,0,2*width,2*height)
  },{times,cues,sampler,width,height,safe:0})
  assert.deepEqual(result.issues,[])
  return {...result,cues,reads}
}

test('同列双色与小标题只托住难辨的字，亮暗与笔色独立，横竖屏均保留原色',()=>{
  for(const portrait of [true,false]) for(const stack of [false,true]) for(const kind of ['','late','right']) {
    const {inks,reads,labels}=chart({kind,portrait,stack})
    assert.deepEqual(labels,[['Orchid','Petal'],['Orchid','Petal']])
    assert.equal(inks.length,1)
    assert.equal(inks[0].shot,0)
    assert.equal(inks[0].text,'Orchid')
    assert.equal(inks[0].from,peach)
    assert.equal(inks[0].to,peach)
    assert.ok(inks[0].rim>0 && inks[0].rim<=3.24)
    assert.ok(inks[0].weight>0 && inks[0].weight<1)
    assert.equal(reads,4)
  }
})

test('保护独立装饰、原有描边、半透明、数字和不稳定的配对，短时闪光与读回失败不补边',()=>{
  for(const kind of ['solo','plain','same','stagger','shadow','soft','early','outline','transparent',
    'move','wander','exit','erase','center','edge','doubled','muted','dim','number','clear','flash','error']){
    assert.deepEqual(chart({kind}).inks,[],kind)
  }
})

test('合读次数与同一镜头内的行数无关。多镜只使用余量',()=>{
  const complete=chart({count:6})
  assert.equal(complete.reads,18)
  assert.equal(complete.inks.length,6)
  for(const count of [7,38]) {
    const result=chart({count})
    assert.deepEqual(result.inks,[])
    assert.ok(result.reads<=24)
  }
})

test('录制与预览复用原色和位置，跳帧与渐隐不串色，暗边位于实笔之前',()=>{
  const {inks,cues}=chart()
  const {Canvas,ctx,wrap,window}=typeStage()
  const saved=[],ops=[]
  const original={globalAlpha:1,lineWidth:4,lineJoin:'bevel',dash:[2,4],strokeStyle:'#abcdf0',
    shadowColor:'rgba(0, 0, 0, 0)',shadowBlur:5,shadowOffsetX:3,shadowOffsetY:8}
  Object.assign(ctx,style,original,{canvas:{isConnected:true,width:1920,height:1080},
    fillStyle:peach,matrix:{a:2,b:0,c:0,d:2,e:40,f:20},globalCompositeOperation:'source-over',
    save(){saved.push(Object.fromEntries(Object.keys(original).map(k=>[k,this[k]])))},
    restore(){Object.assign(this,saved.pop())},
    setLineDash(v){this.dash=Array.from(v)},getImageData(){assert.fail('录制不读像素')}})
  Canvas.prototype.strokeText=function(text,x,y){
    ops.push([this.strokeStyle,this.globalAlpha,this.lineWidth,this.shadowBlur,text,x,y])
    assert.equal(this.lineJoin,'round')
    assert.deepEqual(this.dash,[])
    if(this.strokeStyle!==peach) assert.deepEqual([this.shadowOffsetX,this.shadowOffsetY],[0,0])
  }
  Canvas.prototype.fillText=function(text,x,y){
    for(const k of Object.keys(original))assert.deepEqual(this[k],original[k])
    ops.push([this.fillStyle,this.globalAlpha,text,x,y])
  }
  const y=540*.26
  const paint=()=>{ctx.fillText('Orchid',32,y);ctx.fillText('Orchid',34,y);ctx.fillText('Petal',32,y)}
  window.__sipVideoSeek=wrap(paint,cues)
  window.__sipVideoSeek.previewInks=inks
  const movie=wrap(paint,cues,JSON.parse(JSON.stringify(inks)))
  for(const seek of [movie,window.__sipVideoSeek]){
    for(const [t,alpha] of [[1,1],[4,1],[2,.36],[.3,0],[3,1]]){
      original.globalAlpha=ctx.globalAlpha=alpha
      ops.length=0
      seek(t)
      assert.deepEqual(ops.slice(-3),[[peach,alpha,'Orchid',32,y],[peach,alpha,'Orchid',34,y],[peach,alpha,'Petal',32,y]])
      assert.equal(ops.length,t>=4 || !alpha?3:alpha<1?4:5)
      if(ops.length>3) {
        assert.equal(ops[0][1],1)
        assert.equal(ops[0][2],inks[0].rim/2)
        assert.equal(ops[0][3],inks[0].rim*2.15)
        assert.ok(ops[0][0].endsWith(', '+(.5*alpha)+')'))
        if(ops.length===5)assert.equal(ops[1][0],peach)
      }
    }
  }
})
