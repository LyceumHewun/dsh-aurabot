import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantReplyText } from '../../packages/modules/chat/hub.ts'

const msg = (content) => ({ content })

const call = { type: 'tool_use', name: 'send_file' }
const visible = '<message>我应该用低落的口气回一句</message><message><text>好</text></message>'

for (const blocks of [[], [call]]) {
  test('只收完整的顶层消息块，工具调用数 ' + blocks.length, () => {
    const read = (text) => assistantReplyText(msg([{ type: 'text', text }, ...blocks]))
    assert.equal(read('开头' + visible + '结尾'), blocks.length ? '' : visible)
    for (const raw of [
      '白纸蓝莓',
      '<text>再见</text>',
      '<img src="test.png"/>',
      '<message>半句',
      '`<message>例子</message>`',
      '&lt;message&gt;字面量&lt;/message&gt;',
      '<quote>' + visible + '</quote>',
    ]) {
      assert.equal(read(raw), '')
    }
    assert.equal(
      read('<message><img src="test.png"/></message>'),
      '<message><img src="test.png"/></message>',
    )
    assert.equal(assistantReplyText(msg([{ type: 'reasoning', text: visible }, ...blocks])), '')
  })
}

test('空回复静默；同一步骤的正文分片可以组成一个消息块', () => {
  assert.equal(assistantReplyText(null), '')
  assert.equal(assistantReplyText(msg([])), '')
  assert.equal(
    assistantReplyText(
      msg([
        { type: 'text', text: '<message>第一行' },
        { type: 'text', text: '第二行</message>' },
      ]),
    ),
    '<message>第一行\n第二行</message>',
  )
})

test('启用额外正文标记时仍须有消息块，标记外的块不会进入候选回复', () => {
  const read = (text) => assistantReplyText(msg([{ type: 'text', text }, call]), true)
  assert.equal(read(visible), '')
  assert.equal(read('⟦REPLY⟧裸文本⟦/REPLY⟧'), '')
  assert.equal(read('<message>草稿</message>⟦REPLY⟧' + visible + '⟦/REPLY⟧'), visible)
})
