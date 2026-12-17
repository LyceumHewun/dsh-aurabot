import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'

function setup(chat = {}) {
  const sent = [],
    rewrites = []
  const noop = () => {}
  const session = { id: 'sample' }
  const { onSessionEvent } = createTurnEvents({
    isDisposed: () => false,
    sessionToChat: new Map([['sample', 'private:1#qq/adapter-onebot']]),
    store: { sessionPersona: new Map(), pnow: () => ({ id: 'test' }) },
    turnState: new Map(),
    getConfig: () => ({ chat }),
    log: { info: noop, debug: noop, warn: noop },
    turnGuard: { markRunning: noop, clearRunning: noop },
    slowNoticeSent: new Set(),
    clearSlowNotices: noop,
    stopTyping: noop,
    release: noop,
    sendChain: new Map(),
    chainSend: (_, send) => send(),
    deliver: async (_, text) => {
      sent.push(text)
      return { sent: text }
    },
    mounted: new Map([['sample', { agent: { followup: async (msg) => rewrites.push(msg) } }]]),
  })
  return {
    sent,
    rewrites,
    step: (turn, content, step = 1) =>
      onSessionEvent(session, {
        type: 'assistant/message',
        data: { turn, step, message: { content } },
      }),
    end: (turn) =>
      onSessionEvent(session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } }),
  }
}
const reasoning = { type: 'reasoning', text: '定稿：<message>绝不发送</message>' }
const text = (text) => ({ type: 'text', text })
const call = { type: 'tool-call', id: 'a', name: 'browser_open' }
test('只有思考最多重写一次，旧开关不能把思考转成正文', () => {
  const s = setup({ rescueFromThinking: true })
  for (const n of [1, 2]) {
    s.step(n, [reasoning])
    s.end(n)
  }
  assert.equal(s.rewrites.length, 1)
  assert.ok(!JSON.stringify(s.rewrites).includes('绝不发送'))
  assert.deepEqual(s.sent, [])
})
test('只有思考后重写成功，只发新正文', () => {
  const s = setup()
  s.step(1, [reasoning])
  s.end(1)
  s.step(2, [text('<message>正式回复</message>')])
  s.end(2)
  assert.deepEqual(s.sent, ['<message>正式回复</message>'])
})
test('合法工具前言和最终的三条重复均保留，混入旁白的工具步不发', () => {
  const s = setup()
  const visible = '<message>我去查一下</message>'
  const triple = '<message>今天如果是疯狂星期四就好了</message>'.repeat(3)
  s.step(1, [reasoning, text(visible), call])
  s.step(1, [text('考虑回复' + visible.repeat(2)), call], 2)
  s.step(1, [text(triple)], 3)
  s.end(1)
  assert.deepEqual(s.sent, [visible, triple])
})
test('混杂候选草稿仅使用最后定稿段，明确沉默和工具后无正文不重试', () => {
  const s = setup()
  const final = '<message>没缓过来呢</message>'
  s.step(1, [text('候选<message>草稿</message>一条即可。' + final.repeat(2))])
  s.end(1)
  s.step(2, [reasoning, text('/')])
  s.end(2)
  s.step(3, [reasoning, call])
  s.step(3, [reasoning], 2)
  s.end(3)
  assert.deepEqual(s.sent, [final])
  assert.equal(s.rewrites.length, 0)
})
