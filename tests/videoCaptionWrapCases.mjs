/**
 * [INPUT]: videoStageFixture 加载生产字幕脚本。模拟可变字宽、自然行框和字体加载。
 * [OUTPUT]: 验证主字幕口播数量的分词与起音、译文断点、超宽回退、字体重载后的整句试排、反向定位和测量次数。
 * [POS]: 不依赖具体字体和文章。触发条件与浏览器最终排版分开核验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { runtime } from './videoStageFixture.mjs'

const source = runtime('video_caption_hud.js')
const choose = runInNewContext(source + '\nphraseBreak', { document:{} })

function wrap(sample, limit = 33) {
  const [a,b] = sample.split('|')
  const words = (a+b).split(' ').map(text => ({text, width:text.length}))
  const cut = choose(words, a.trim().split(' ').length, limit, 1)
  return words.slice(0, cut).map(w => w.text).join(' ')
}

test('专名与数量尽量同排，避免把新句的首词留在上一行', () => {
  assert.equal(wrap('Eight visitors rode from Lake |Placid to the big fair.'), 'Eight visitors rode')
  assert.equal(wrap('The letter came to A. |B. Smith early today.'), 'The letter came')
  assert.equal(wrap('In the desert, 15 |km felt like a lifetime.'), 'In the desert,')
  assert.equal(wrap('We found tens of |thousands of little birds.'), 'We found tens of thousands')
  assert.equal(wrap('The birds went quiet. Then |we heard a bell.'), 'The birds went quiet.')
})

test('自然断行合理、余量不足或只能留下孤词时保留原排版', () => {
  assert.equal(wrap('The train arrived |before the last ship.'), '')
  assert.equal(wrap('The view changed. |The sun was rising.'), '')
  assert.equal(wrap('The birds went quiet. Then |we heard a bell.', 19), '')
  assert.equal(wrap('Welcome to New |York City everyone.'), '')
})

// ---- 行框与时间轴 ----
const sentence = 'The birds went quiet. Then we heard a bell.'
function screen(text = sentence) {
  const state = { reads:0, split:text.indexOf('we heard'), rows:2 }
  class Node {
    style = {}
    childNodes = []
    get firstChild() { return this.childNodes[0] }
    get childElementCount() { return this.childNodes.filter(n => n instanceof Node).length }
    get textContent() { return this.childNodes.map(n => n.textContent).join('') }
    set textContent(value) { this.childNodes = value ? [{textContent:value}] : [] }
    appendChild(n) { this.childNodes.push(n) }
    replaceChildren(...children) {
      this.childNodes = children.map(c => typeof c === 'string' ? {textContent:c} : c)
    }
    getBoundingClientRect() {
      if (this === secondary) return {left:0, right:32, width:32, height:this.childElementCount && state.taller ? 60 : 40}
      const top = this === secondary.firstChild ? 0 : 20
      return {top, left:0, right:state.overflow ? 34 : this.textContent.length}
    }
  }
  const elements = new Map()
  function get(id) {
    if (!elements.has(id)) elements.set(id, new Node())
    return elements.get(id)
  }
  const secondary = get('sip-sub-secondary')
  get('sip-sub-pill').scrollHeight = 80
  function createRange() {
    state.reads++
    let start, end
    return {
      selectNodeContents() {},
      setStart(node, index) { start = index },
      setEnd(node, index) { end = index },
      getClientRects() {
        if (state.error) throw Error('行框暂不可用')
        if (start === undefined) return Array.from({length:state.rows}, (_, i) => ({top:i*20, height:20}))
        const top = start < state.split ? 0 : 20
        const left = top ? start - state.split : start
        return [{top, left, width:end-start, right:left+end-start}]
      },
    }
  }
  const cue = {
    startSec:0, endSec:6, speech:6, parts:[{at:0,text:'风停',marks:[0,.4]}],
    translation:[{at:0,text},{at:.75,text:'One last call.'}],
  }
  const seek = runInNewContext(source + '\nupdateHud', {
    document:{createRange, createElement:() => new Node(), getElementById:get,
      fonts:{addEventListener:(_,fn) => {state.refresh = fn}}},
    getComputedStyle:() => ({lineHeight:'20px'}),
    maxHeight:120, SHOW_SUBS:true, TOTAL:6, CUES:[cue],
  })
  return Object.assign(state, {seek, secondary, cue, primary:get('sip-sub-primary'), active:() =>
    get('sip-sub-primary').childNodes.find(n => n.className.endsWith('-now'))?.textContent})
}

test('译文保留原空格。切换高亮不测宽。倒放和字体重载按当前行框重新定位', () => {
  const v = screen()
  v.seek(0)
  assert.equal(v.secondary.textContent, sentence)
  assert.equal(v.secondary.firstChild.textContent, 'The birds went quiet.')
  assert.equal(v.active(), '风')
  v.seek(3)
  assert.equal(v.active(), '停')
  assert.equal(v.reads, 1)
  v.seek(5)
  assert.equal(v.secondary.textContent, 'One last call.')
  v.seek(0)
  assert.equal(v.secondary.firstChild.textContent, 'The birds went quiet.')
  v.split = sentence.indexOf('Then')
  v.refresh()
  v.seek(0)
  assert.equal(v.secondary.childElementCount, 0)
  assert.equal(v.secondary.textContent, sentence)
})

test('字体重载时用纯文本试排整句，内联盒多出的 1 像素不会触发分段', () => {
  const v = screen()
  v.cue.wholeTranslation = sentence
  v.cue.translation = [{at:0,text:'The birds went quiet.'},{at:.5,text:'Then we heard a bell.'}]
  // WebKit 会将内联字形下沿计入 scrollHeight，实际两行的位置和高度不变。
  Object.defineProperty(v.secondary, 'scrollHeight', {get:() => v.secondary.childElementCount ? 41 : 40})
  v.seek(0)
  assert.equal(v.secondary.scrollHeight, 41)
  v.refresh()
  v.seek(4)
  assert.equal(v.secondary.textContent, sentence)
  assert.equal(v.secondary.childElementCount, 2)
})

test('跳过手工换行和无空格文字。测量报错、行数变化、溢出或增高时还原纯文本', () => {
  for (const text of ['保留原有行文',sentence.replace(' Then','\nThen'),sentence.replace(' we','\u00a0we')]) {
    const v = screen(text)
    v.seek(0)
    assert.equal(v.reads, 0)
    assert.equal(v.secondary.textContent, text)
  }
  for (const scenario of [{rows:1},{rows:3},{error:true},{overflow:true},{taller:true}]) {
    const v = Object.assign(screen(), scenario)
    v.seek(0)
    assert.equal(v.secondary.childElementCount, 0)
    assert.equal(v.secondary.textContent, sentence)
  }
})

// ---- 主字幕里的口播数量 ----
test('同一百分比从首字起音整体点亮，后词仍按原字位起音，反向定位可复现', () => {
  const v = screen()
  const text = '涨幅百分之一百一十六后回落'
  v.cue.parts = [{at:0, text, marks:[.01,.06,.1,.15,.2,.27,.31,.36,.39,.44,.68,.74,.81]}]
  for (const t of [.1,.44,.679,.1]) {
    v.seek(t*6)
    assert.equal(v.active(), '百分之一百一十六')
  }
  v.seek(.68*6)
  assert.match(v.active(), /^后/)
  v.seek(.099*6)
  assert.doesNotMatch(v.active(), /百/)
  assert.equal(v.reads, 1)
})

test('同一镜里独立高亮小数、金额、时间和量词，保留中英文、空格及原始字位', () => {
  for (const intl of [Intl, {}]) {
    const tokenize = runInNewContext(source + '\ntokenizeSubtitle', { document:{}, Intl:intl })
    for (const [text, groups] of [
      ['到二〇三一年八月还有三十一个月', ['二〇三一年','八月','三十一个月']],
      ['每小时走十点五公里要二十八个小时', ['十点五公里','二十八个小时']],
      ['几十年间有数千个样本，误差不到三分之一秒', ['几十年','数千个','三分之一秒']],
      ['降至负零点二摄氏度，再降两个百分点', ['负零点二摄氏度，','两个百分点']],
      ['用时十一小时二十二分三十七秒', ['十一小时','二十二分','三十七秒']],
      ['预算一万两千美元约为原来的百分之十四点二', ['一万两千美元','百分之十四点二']],
      ['共两百五十六个请求相似度达到零点九九九', ['两百五十六个','零点九九九']],
      ['𠮷的 A1 增长千分之七，比 12.8% 低', ['千分之七，','12.8% ']],
    ]) {
      const count = s => s.match(/[\p{L}\p{N}]/gu)?.length ?? 0
      const tokens = tokenize(text, Array.from({length:count(text)}, (_, i) => i/count(text)))
      let copy = ''
      for (const token of tokens) {
        assert.equal(token.offset, count(copy))
        copy += token.text
      }
      assert.equal(copy, text)
      for (const word of groups) assert.ok(tokens.some(t => t.text === word), word)
    }
  }
})

test('无完整起音沿用估时分词。中文常用词、日期和阿拉伯数字保持原切法', () => {
  const tokenize = runInNewContext(source + '\ntokenizeSubtitle', {document:{}, Intl:{}})
  const words = (text, marks) => Array.from(tokenize(text, marks), t=>t.text)
  const s = '增长百分之三十'
  assert.deepEqual(words(s), ['增长','百分','之三','十'])
  assert.deepEqual(words(s,[.1,.2]), words(s))
  for (const text of ['万一只有一半，十分重要','一心一意也要一直坚持','2029年5月4日走完8.3公里']) {
    assert.deepEqual(words(text, Array.from(text.match(/[\p{L}\p{N}]/gu),(_,i)=>i/50)), words(text))
  }
})

test('窄屏长数字允许折行，跨行仍整组点亮。短比例和原有阿拉伯日期不拆行', () => {
  const v = screen()
  for (const [text,unit] of [['百分之一百一十六',true],['2029年12月31日',true],['一千二百三十四万五千六百七十八美元',false]]) {
    v.cue.parts = [{at:0, text, marks:Array.from(text,(_,i)=>i/text.length)}]
    for (const t of [0,2,4,0]) {
      v.seek(t)
      assert.equal(v.active(),text)
      assert.equal(v.primary.firstChild.className.includes('sip-unit'),unit)
    }
  }
})
