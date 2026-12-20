/**
 * [INPUT]: videoStageFixture 的双倍分辨率画布和真实舞台脚本。
 * [OUTPUT]: 验证下角边注只移往经多帧核对的空白。检查录制、拼图、反向跳转与拒绝条件。
 * [POS]: 按实际画布像素构造明暗带。测试不依赖文章、字体文件或特定词句。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { typeStage, auditCaption } from './videoStageFixture.mjs'

const cues = [{startSec:0,endSec:2},{startSec:2,endSec:4}]
const fg = '#c4d6df'
const matrix = {a:2,b:0,c:0,d:2,e:40,f:20}
function label(c, left) {
  Object.assign(c,{textAlign:left?'left':'right',textBaseline:'alphabetic',font:'20px serif',fillStyle:fg})
  c.measureText=()=>({width:80,actualBoundingBoxLeft:left?0:80,actualBoundingBoxRight:left?80:0,
    actualBoundingBoxAscent:15,actualBoundingBoxDescent:5})
}

function inspect(reason='',left=false) {
  let reads=0
  const result=auditCaption((c,t)=>{
    const x=left?70:850, y=405
    if(t>=2 && reason!=='continuous')return
    label(c,left)
    let over=false
    c.getImageData=(l,top,w,h)=>{
      reads++
      assert.ok(w*h<=65536 && l>=0 && top>=0 && l+w<=1920 && top+h<=1080)
      if(reason==='tainted')throw Error('不可采样')
      const data=new Uint8ClampedArray(w*h*4)
      for(let j=0;j<h;j++)for(let i=0;i<w;i++) {
        // 原位一半在浅色带。下一层绘画、时变背景和透明区均不能当作空白。
        const edge=left?l+i:1919-l-i
        const stripe=(edge>=260 && edge<350) || (reason==='ridge' && top+j<819)
        const moving=reason==='unstable' && t>1.5
        const bright=reason==='flat' || (reason==='covered' && over) || moving ||
          (reason!=='clear' && (stripe || (reason==='blocked' && edge<150)))
        const n=(j*w+i)*4
        if(bright)data.fill(226,n,n+3)
        if(reason!=='alpha')data[n+3]=255
      }
      return {data}
    }
    if(reason==='stroke')c.strokeText('Source',x,y)
    if(reason==='filter')c.filter='blur(2px)'
    if(reason==='fade' && t<.5)c.globalAlpha=.65
    if(reason==='color')c.fillStyle='#f7a000'
    if(reason==='shadow')c.shadowColor='#062638'
    if(reason==='spin')c.getTransform=()=>({...matrix,c:.1})
    if(reason==='duplicate')c.fillText('Over',x,y)
    if(reason==='fault' && t<.5)throw Error('补采失败')
    if(reason==='missing' && t>1.5)return
    c.fillText('Source',reason==='drift'&&t<.5?x+1:reason==='center'?540:x,
      reason==='subtitle'?482:y)
    over=true
    if(reason==='near')c.fillText('Side',x+65,y+2)
    if(reason==='clearRect')c.clearRect(0,0,1920,1080)
  },{cues})
  assert.deepEqual(result.issues,[],reason)
  assert.deepEqual(result.failed,[],reason)
  return {...result,reads}
}

test('左右下角的独立边注移到同镜稳定的空白，原色和安全边距保留',()=>{
  for(const left of [false,true]){
    const {inks,reads,labels}=inspect('',left)
    assert.deepEqual(labels,[['Source'],[]])
    assert.equal(inks.length,1)
    const [rule]=inks
    assert.equal(rule.shot,0)
    assert.equal(rule.from,fg)
    assert.ok((left?-1:1)*rule.dx>=76 && Math.abs(rule.dx)<=104)
    assert.equal(rule.dy,0)
    assert.ok(reads>=3 && reads<=12)
  }
})

test('拒绝挪动动态、跨镜、邻近其他字、带特效或没有足够留白的标注',()=>{
  for(const reason of ['clear','flat','stroke','filter','fade','spin','shadow','color','continuous',
      'duplicate','alpha','covered','blocked','tainted','unstable','drift','missing','fault',
      'center','subtitle','near','clearRect']){
    assert.deepEqual(inspect(reason).inks,[],reason)
  }
})

test('双轴避让只匹配原坐标和镜号。拼图与倒放录制一致，均不读取画布',()=>{
  const {inks}=inspect('ridge')
  assert.equal(inks.length,1)
  const [{dx,dy}]=inks
  assert.ok(dx>=76 && dx<=104 && dy>0 && dy<=40)
  const {ctx,Canvas,wrap,window}=typeStage()
  label(ctx,false)
  Object.assign(ctx,{canvas:{isConnected:true,width:1920,height:1080},globalAlpha:1,
    globalCompositeOperation:'source-over',matrix,getImageData:()=>assert.fail('录制读回')})
  const calls=[]
  Canvas.prototype.fillText=function(value,x,y){calls.push([value,x,y,this.fillStyle])}
  const draw=()=>{
    ctx.fillText('Source',850,405)
    ctx.fillText('Source',849,405)
    ctx.fillText('Source',850,405,68)
    ctx.fillText('Other',850,405)
  }
  const record=wrap(draw,cues,inks)
  window.__sipVideoSeek=wrap(draw,cues)
  window.__sipVideoSeek.previewInks=inks
  for (const [seek,t] of [[record,3],[record,1.9],[window.__sipVideoSeek,.15],[record,0]]) {
    calls.length=0
    seek(t)
    assert.deepEqual(calls,[
      ['Source',850+(t<2?dx/2:0),405+(t<2?dy/2:0),fg],['Source',849,405,fg],
      ['Source',850,405,fg],['Other',850,405,fg]
    ])
  }
  for(const invalid of [{dx:120},{dy:55},{dx:NaN},{dy:undefined}]){
    calls.length=0
    wrap(draw,cues,[{...inks[0],...invalid}])(1)
    assert.deepEqual(calls[0],['Source',850,405,fg])
  }
})

test('密集镜头共用读回上限，顶角先采，边注补采不超过十二次',()=>{
  for(const count of [16,59]){
    const cues=Array.from({length:count},(_,i)=>({startSec:i,endSec:i+1}))
    const times=cues.map(c=>c.startSec+.52)
    let reads=0, seeks=0
    const result=auditCaption((c,t)=>{
      seeks++
      label(c,false)
      c.getImageData=(l,top,w,h)=>{
        reads++
        const data=new Uint8ClampedArray(w*h*4)
        for(let n=3;n<data.length;n+=4)data[n]=255
        return {data}
      }
      c.fillStyle='#f2f6ff'
      c.fillText('Head',850,40)
      c.fillStyle=fg
      c.fillText('Note '+Math.floor(t),850,405)
    },{cues,times})
    assert.deepEqual(result.inks,[])
    assert.equal(reads,seeks)
    assert.ok(seeks>=count && seeks<=count+12 && reads<=64)
    if(count===16)assert.ok(seeks>count)
    else assert.equal(seeks,count)
  }
})
