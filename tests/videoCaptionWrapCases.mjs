/**
 * [INPUT]: videoStageFixture 加载生产字幕脚本。模拟可变字宽、自然行框和字体加载。
 * [OUTPUT]: 验证译文断点、超宽回退、字体重载后的整句试排、反向定位和测量次数。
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
  return Object.assign(state, {seek, secondary, cue, active:() =>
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
