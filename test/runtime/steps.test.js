import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  takeInterim,
  reasoningOf,
  everyStepMode,
  mergeStepText,
  similarText,
} from '../../packages/modules/chat/turn/steps.ts'

const blank = () => ({ interimTurn: -1, interimText: '', interimStep: -1 })

test('每段都发：第一段没有上一段可发', () => {
  const st = blank()
  assert.equal(takeInterim(st, { turn: 1, step: 1, text: '第一句' }), null)
  assert.equal(st.interimText, '第一句')
  assert.equal(st.interimStep, 1)
})

test('每段都发：第二步时把上一段交出来', () => {
  const st = blank()
  takeInterim(st, { turn: 125, step: 1, text: '能接，而且不用动 ASR 主体：librosa 只负责算特征…' })
  assert.equal(
    takeInterim(st, { turn: 125, step: 2, text: '哦，原来夸的是「两条语音都读对了」' }),
    '能接，而且不用动 ASR 主体：librosa 只负责算特征…',
  )
})

test('每段都发：三个 step 依次把前两段发出去，最后一段留给 turn/end', () => {
  const st = blank()
  assert.equal(takeInterim(st, { turn: 7, step: 1, text: 'A' }), null)
  assert.equal(takeInterim(st, { turn: 7, step: 2, text: 'B' }), 'A')
  assert.equal(takeInterim(st, { turn: 7, step: 3, text: 'C' }), 'B')
  assert.equal(st.interimText, 'C', '最后一段留在状态里，由 turn/end 发')
})

test('每段都发：同样的话不重复发', () => {
  const st = blank()
  takeInterim(st, { turn: 3, step: 1, text: '一样的话' })
  assert.equal(takeInterim(st, { turn: 3, step: 2, text: '一样的话' }), null)
})

test('每段都发：跨轮不发（上一轮最后一段已经发过了）', () => {
  const st = blank()
  takeInterim(st, { turn: 3, step: 1, text: '上一轮的话' })
  assert.equal(takeInterim(st, { turn: 4, step: 1, text: '这一轮的话' }), null)
  assert.equal(st.interimText, '这一轮的话')
})

test('每段都发：step 没递增就不发（同一步重复事件、或事件乱序）', () => {
  const st = blank()
  takeInterim(st, { turn: 5, step: 2, text: '第二段' })
  assert.equal(takeInterim(st, { turn: 5, step: 2, text: '第二段改了口' }), null)
  assert.equal(takeInterim(st, { turn: 5, step: 1, text: '更早的一段' }), null)
})

test('每段都发：空正文不动状态', () => {
  const st = blank()
  takeInterim(st, { turn: 9, step: 1, text: '有内容' })
  assert.equal(takeInterim(st, { turn: 9, step: 2, text: '   ' }), null)
  assert.equal(st.interimText, '有内容', '空的一段不该把上一段顶掉')
  assert.equal(st.interimStep, 1)
})

test('每段都发：没有 step 号（老事件）不发', () => {
  const st = blank()
  takeInterim(st, { turn: 11, step: 1, text: 'A' })
  assert.equal(takeInterim(st, { turn: 11, step: undefined, text: 'B' }), null)
})

test('思考：只取 reasoning 块，不混正文', () => {
  const message = {
    content: [
      { type: 'reasoning', text: '先想一下' },
      { type: 'text', text: '要说的话' },
    ],
  }
  assert.equal(reasoningOf(message), '先想一下')
  assert.equal(reasoningOf({ content: [{ type: 'text', text: '只有正文' }] }), '')
  assert.equal(reasoningOf(null), '')
})

test("每段都发='auto'：纯对话轮照常分条（本轮没有工具调用）", () => {
  assert.equal(everyStepMode('auto', { sawToolCall: false }), true)
})

test("每段都发='auto'：这一轮调过工具就不分条（过程话并进最终回复）", () => {
  const st = { sawToolCall: true }
  assert.equal(everyStepMode('auto', st), false)

  assert.equal(everyStepMode('auto', {}), true)
})

test("每段都发：true/false 语义不变，'auto' 之外的字符串按关闭处理", () => {
  assert.equal(everyStepMode(true, {}), true)
  assert.equal(everyStepMode(false, {}), false)
  assert.equal(everyStepMode(undefined, {}), false)
  assert.equal(everyStepMode('on', {}), true, "非空字符串仍是旧行为（Boolean('on')=true）")
})

test('不分条时的攒段：两段都留下，用空行分开（工具轮丢中间段那次现场）', () => {
  const a = '是我发的，不是子代理。那是我自己整理后发出去的。'
  const b = '证据站得住，不过有一条推理我还没完全接受。'
  const merged = mergeStepText(mergeStepText('', a), b)
  assert.ok(merged.includes('是我发的'), '前一段不能丢')
  assert.ok(merged.includes('证据站得住'), '后一段也要在')
  assert.equal(merged, `${a}\n\n${b}`)
})

test('不分条时的攒段：重复段不重复拼', () => {
  assert.equal(mergeStepText('A 段', 'A 段'), 'A 段')
  assert.equal(mergeStepText('前一句。后一句。', '后一句。'), '前一句。后一句。')
  assert.equal(
    mergeStepText('短的旧稿', '长的旧稿短的旧稿'),
    '长的旧稿短的旧稿',
    '后一段已包含前一段时取后一段',
  )
})

test('近似判定：同一份结果复述两遍 → 高相似，真补充 → 低相似', () => {
  const a =
    '核完了：四篇里一共 117 条能核对的事实，对上 103 条，部分对 8 条，对不上 4 条，本机查不到 2 条。'
  const b =
    '核对完了，报告在报告.md。一共核了 117 条，对上 103 条，部分对 8 条，对不上 4 条，本机查不到 2 条。'
  const c = '另外还有一条我拿不准：8.18 那天日记里写的天气和你说的对不上。'
  assert.ok(similarText(a, b) >= 0.45, `复述应高相似，实际 ${similarText(a, b).toFixed(2)}`)
  assert.ok(similarText(a, c) < 0.45, `补充应低相似，实际 ${similarText(a, c).toFixed(2)}`)
  assert.equal(similarText(a, a), 1)
  assert.equal(similarText('', a), 0)
})
