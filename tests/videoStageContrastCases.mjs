/**
 * [INPUT]: videoStageFixture 加载预检和录制脚本。测试画布在每次落笔前提供独立底色。
 * [OUTPUT]: 验证跨镜图注取色、编号联动、细字笔画、双向交接、原色保护和取样上限。
 * [POS]: 用合成明暗变化检验修正条件。真实字形和画面由 WebKit 成片复核。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {auditCaption, typeStage} from './videoStageFixture.mjs'

const paper='#f8f6ef', pen='#1c3045'
const style={font:'500 20px serif',textAlign:'left',textBaseline:'middle'}
function pixels(width,height,tone) {
  const data=new Uint8ClampedArray(width*height*4)
  for(let i=0;i<data.length;i+=4) {
    const gray=tone(Math.floor(i/(4*width)),i/4%width)
    if(gray===null) continue
    data.fill(gray,i,i+3)
    data[i+3]=255
  }
  return {data}
}

// 主画布每行按落笔时的灰度取色。复测画布只缩放各行底图，最后合读一次。
function inspect({portrait=false, dark=false, kind='', count=2, backdrop, note}={}) {
  let reads=0, strips=0
  const bands=[]
  const width=portrait?540:960, height=portrait?960:540
  const cues=Array.from({length:count},(_,i)=>({startSec:i*4,endSec:i*4+4}))
  const times=cues.map(c=>c.startSec+2.08)
  const sampler={
    clearRect(){bands.length=0},
    drawImage(canvas,x,y,w,h,dx,dy,dw,dh) {
      if(kind==='copyError') throw Error('底色不可取')
      for(let i=0;i<dh;i++) bands[dy+i]=canvas.gray
    },
    getImageData(x,y,w,h) {
      strips++
      if(kind==='readError') throw Error('拒绝读回')
      return pixels(w,h,(row,col)=>kind==='mixed' && col<w/3?8:
        kind==='transparent' && col===1 ? null : bands[row])
    }
  }
  const r=auditCaption((c,t)=>{
    Object.assign(c,style)
    if(kind==='fine') c.measureText=()=>({width:80,actualBoundingBoxLeft:0,actualBoundingBoxRight:80,
      actualBoundingBoxAscent:10,actualBoundingBoxDescent:3})
    const light=dark?25:230, strong=dark?230:25
    const at=t%4
    c.canvas.gray=t>=4*(count-1) && kind!=='watermark' && kind!=='palette' ?strong:backdrop?backdrop(at):light
    c.getImageData=(x,y,w,h)=>{
      reads++
      return pixels(w,h,()=>c.canvas.gray)
    }
    c.fillStyle=kind==='palette' && t>=4?pen:dark?pen:paper
    const left='From', right='To port'
    const x=width-120
    c.fillText(left,18,24)
    if(kind==='one')return
    if(kind==='faint' && at<1)c.globalAlpha=.83
    if(kind==='shadow' && at>3)c.shadowColor='#010203'
    if(kind==='saturated')c.fillStyle='#dd7c18'
    if(kind==='missing' && at>3)return
    if(kind==='tilt' && at>3)c.getTransform=()=>({a:2,b:0,c:.02,d:2,e:40,f:20})
    c.fillText(right,x+(kind==='moving' && at<1?8:0),24)
    if(kind==='stroke' && at>3)c.strokeText(right,x,24)
    if(kind==='copy' && at<1)c.fillText(right,x,72)
    if(kind==='clear' && at<1)c.clearRect(0,0,width*2,height*2)
    if(kind==='sameSlot' && at>3)c.fillText('Map',x,24)
    if(kind==='counter')c.fillText('03',130,24)
    if(note)note(c,t)
  },{times,cues,safe:0,width,height,sampler})
  assert.deepEqual(r.failed,[])
  assert.deepEqual(r.issues,[])
  return {...r,cues,reads,strips}
}

test('浅底版头连同编号一起换色。反差方向不同的副行独立选色，原文不变',()=>{
  const r=inspect({kind:'counter',note:c=>{
    c.fillStyle=pen
    c.canvas.gray=31
    c.fillText('Shelf',18,115)
  }})
  const words=['From','To port','03','Shelf']
  assert.deepEqual(r.labels,[words,words])
  assert.deepEqual(r.inks.map(a=>a.text),words)
  assert.equal(r.strips,3)
  assert.ok(r.inks.every(a=>a.shot===0 && a.tint))
  assert.ok(r.inks.slice(0,3).every(a=>a.from===paper && a.to===r.inks[0].to && parseInt(a.to.slice(1,3),16)<40))
  assert.ok(parseInt(r.inks[3].to.slice(1,3),16)>230)
})
test('竖屏暗底深字改用同色相亮墨，不修改同位置已清楚的后镜',()=>{
  const {inks}=inspect({portrait:true,dark:true})
  assert.equal(inks.length,2)
  assert.ok(inks.every(a=>a.from===pen && a.shot===0 && a.slot.width===1080 &&
    a.slot.height===1920 && parseInt(a.to.slice(1,3),16)>210))
})

const dim=t=>t<=2.1?230:t<3.29?111:25
const dawn=t=>t<.75?25:t<2?111:230
test('同镜从亮到暗或从暗到亮，核实交接点再同时换色。两端强反差突切不猜中间色',()=>{
  for(const [backdrop,early,low,high] of [[dim,false,2.08,3.36],[dawn,true,.72,2.08]]) {
    const {inks,strips}=inspect({backdrop})
    assert.equal(inks.length,2)
    assert.equal(strips,4)
    assert.ok(inks[0].turn.at>low && inks[0].turn.at<high)
    assert.equal(inks[0].turn.early,early)
    assert.deepEqual(inks[1].turn,inks[0].turn)
  }
  assert.deepEqual(inspect({backdrop:t=>t<3.23?230:25}).inks,[])
  assert.deepEqual(inspect({backdrop:t=>t>1 && t<3?230:25}).inks,[])
})

test('单个角标、恒淡水印、复制失败、透明底、叠字和局部运动都沿用画稿',()=>{
  for(const kind of ['one','watermark','mixed','transparent','copyError','readError','saturated',
    'shadow','tilt','faint','missing','stroke','moving','copy','clear','sameSlot']){
    assert.deepEqual(inspect({kind}).inks,[],kind)
  }
})
test('保护已有配色、单个数字、强调色及非边缘说明',()=>{
  const result=inspect({note:c=>{
    c.fillText('30',18,101)
    c.fillText('Center',400,120)
    c.fillStyle='#edb55b'
    c.fillText('Sun',18,116)
    c.canvas.gray=36
    c.fillStyle=paper
    c.fillText('Wind',18,152)
  }})
  assert.deepEqual(result.inks.map(r=>r.text),['From','To port'])
  const palette=inspect({kind:'palette'})
  assert.equal(palette.inks.length,2)
  assert.ok(palette.inks.every(a=>a.to===pen && !a.tint))
  assert.equal(palette.strips,0)
})
test('合读复用全片 64 次局部取色预算。多镜超限不在中途突然变色',()=>{
  const normal=inspect({count:7})
  assert.equal(normal.inks.length,12)
  assert.equal(normal.strips,18)
  assert.ok(normal.reads+normal.strips<=64)
  for(const count of [8,40]) {
    const {reads,strips,inks}=inspect({count})
    assert.ok(reads+strips<=64)
    assert.equal(strips,0)
    assert.deepEqual(inks,[])
  }
})

function recording() {
  const stage=typeStage()
  Object.assign(stage.ctx,style,{canvas:{isConnected:true,width:1920,height:1080},
    matrix:{a:2,b:0,c:0,d:2,e:40,f:20},globalAlpha:1,fillStyle:paper,globalCompositeOperation:'source-over',
    getImageData(){assert.fail('录制不可回读')}})
  return stage
}

test('倒放和跳帧使用相同交接点。两端回到原色，录制保留渐隐和下一笔画法',()=>{
  for(const backdrop of [dim,dawn]) {
    const {inks,cues}=inspect({backdrop})
    const {turn,to}=inks[0], {at,early,ink}=turn
    const {Canvas,ctx,wrap,window}=recording()
    ctx.globalAlpha=.4
    let colors=[]
    Canvas.prototype.fillText=function(){
      assert.equal(this.globalAlpha,.4)
      colors.push(this.fillStyle)
    }
    function paint(){
      ctx.fillText('From',18,24)
      assert.equal(ctx.fillStyle,paper)
      ctx.fillText('From',19,24)
      ctx.fillText('Other',18,24)
    }
    window.__sipVideoSeek=wrap(paint,cues)
    window.__sipVideoSeek.previewInks=inks
    const movie=wrap(paint,cues,JSON.parse(JSON.stringify(inks)))
    const start=early?0:3.999, middle=early?at/2:(4+at)/2
    for(const [t,color] of [[4,paper],[start,paper],[at,early?to:ink],[at-.001,early?ink:to],
      [at+.001,early?to:ink],[at-.001,early?ink:to]]) {
      colors=[]
      window.__sipVideoSeek(t)
      movie(t)
      assert.deepEqual(colors,[color,paper,paper,color,paper,paper])
    }
    colors=[]
    window.__sipVideoSeek(middle)
    movie(middle)
    assert.equal(colors[0],colors[3])
    assert.ok(![paper,ink,to].includes(colors[0]))
  }
})

test('同色细笔随交接渐强再还原，按画布缩放补偿。半透明字和其他笔画保持原样',()=>{
  assert.ok(inspect({backdrop:dim}).inks.every(r=>!r.weight))
  const {inks,cues}=inspect({backdrop:dim,kind:'fine'})
  const {turn,weight}=inks[0]
  assert.ok(weight>0 && weight<1)
  const {Canvas,ctx,wrap}=recording()
  let saved,lines=[],letters=[]
  Object.assign(ctx,{
    lineWidth:6,lineJoin:'miter',strokeStyle:'#334455',dash:[2,3],
    save(){saved={lineWidth:this.lineWidth,lineJoin:this.lineJoin,strokeStyle:this.strokeStyle,
      globalAlpha:this.globalAlpha,dash:this.dash}},
    restore(){Object.assign(this,saved)},
    setLineDash(dash){this.dash=Array.from(dash)}
  })
  Canvas.prototype.strokeText=function(text,x,y){
    assert.equal(this.lineJoin,'round')
    assert.deepEqual(this.dash,[])
    lines.push([text,x,y,this.lineWidth,this.strokeStyle,this.globalAlpha])
  }
  Canvas.prototype.fillText=function(text){
    assert.equal(this.lineWidth,6)
    assert.equal(this.lineJoin,'miter')
    assert.equal(this.strokeStyle,'#334455')
    assert.deepEqual(this.dash,[2,3])
    letters.push([text,this.fillStyle,this.globalAlpha])
  }
  const seek=wrap(()=>{ctx.fillText('From',18,24);ctx.fillText('Other',18,24)},cues,inks)
  for(const t of [turn.at,turn.at/2,(turn.at+4)/2,0,4]){
    lines=[];letters=[]
    seek(t)
    assert.equal(letters.length,2)
    assert.equal(letters[0][2],1)
    assert.deepEqual(letters[1],['Other',paper,1])
    if(t===0 || t===4)assert.deepEqual(lines,[])
    else {
      assert.equal(lines.length,1)
      assert.deepEqual(lines[0].slice(0,5),['From',18,24,weight/2,letters[0][1]])
      assert.ok(Math.abs(lines[0][5]-(t===turn.at?1:.5))<1e-6)
    }
  }
  ctx.globalAlpha=.65
  seek(turn.at)
  assert.deepEqual(lines,[])
  assert.deepEqual(letters.at(-2),['From',turn.ink,.65])
})

test('交接点或颜色无效时沿用原笔画，异常不传播到下一帧',()=>{
  const {inks,cues}=inspect({backdrop:dim})
  const {Canvas,ctx,wrap}=recording()
  const colors=[]
  Canvas.prototype.fillText=function(){colors.push(this.fillStyle)}
  for (const delta of [{at:'2'},{ink:'rgb(0,0,0)'},{early:0},{at:-1},{at:4}]) {
    const bad={...inks[0],turn:{...inks[0].turn,...delta}}
    wrap(()=>ctx.fillText('From',18,24),cues,[bad])(1)
    assert.equal(colors.at(-1),paper)
  }
  wrap(()=>ctx.fillText('From',18,24),cues,inks)(1)
  assert.equal(colors.at(-1),inks[0].to)
})
