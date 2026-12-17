import { tempV2Dir } from '../helpers/v2-data.js'
import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { readMemoryState } from '../helpers/memory-state.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createHub } from '../helpers/hub.js'
import { createMemoryStore } from '../helpers/memory-engine.js'

const QQ = '10000001'
const OTHER = '10000002'
const log = { info() {}, warn() {}, debug() {} }
const chat = (qq) => ({ kind: 'private', chatId: `private:${qq}#qq/adapter-onebot`, userId: qq })

async function setup(t) {
  const dir = tempV2Dir(join(tmpdir(), 'short-term-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(QQ) }],
    model: { provider: 'p', model: 'm' },
    memory: { dailyConsolidate: true, keepChatlogDays: -1, gistEnabled: false },
  })
  const calls = []
  let answer = '正在聊旅行，还答应帮忙查路线。'
  let hook = null
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        calls.push({ system, text: messages[0].content[0].text })
        if (hook) await hook()
        if (answer instanceof Error) throw answer
        yield { type: 'text-delta', text: JSON.stringify({ facts: [], shortTerm: answer }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const database = await testDatabase(t, 'sqlite', join(dir, 'database.sqlite'))
  const hub = createHub({
    services: (name) => (name === 'database' ? database : undefined),
    dsh,
    getConfig: () => cfg,
    log,
    onebot: {},
    stickers: {},
    tts: {},
  })
  const memory = createMemoryStore({ dsh, getConfig: () => cfg, hub, log })
  t.after(() => {
    hub.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return {
    cfg,
    hub,
    memory,
    calls,
    answer: (value) => {
      answer = value
    },
    hook: (value) => {
      hook = value
    },
    state: () => readMemoryState(dir),
  }
}

const note = (memory, via, text, at, qq = QQ) =>
  memory.noteVia({ via, chatId: chat(qq).chatId, who: 'user', text, at })

test('同号用户在不同平台和同平台第二账号的流水分别生成摘要', async (t) => {
  const { memory, calls, answer, cfg, state } = await setup(t)
  cfg.memory.profileOnlyAcquainted = false
  const rooms = ['private:42#matrix/home', 'private:42#matrix/work', 'private:42#telegram/home']
  for (const [i, chatId] of rooms.entries()) {
    const text = '旅行计划' + i
    assert.ok(
      (await memory.noteVia({ chatId, via: 'inbox', who: 'user', text, at: Date.now() - 300000 }))
        .ok,
    )
    answer('近期印象' + i)
    await memory.organizeMemory(chatId)
    assert.equal(calls.length, i + 1)
    assert.deepEqual(calls[i].text.match(/旅行计划\d/g), [text])
  }
  for (const [i, chatId] of rooms.entries()) {
    assert.equal(state().shortTerm[chatId].text, '近期印象' + i)
    assert.deepEqual(memory.contextVia({ chatId }).match(/近期印象\d/g), ['近期印象' + i])
  }
})

test('只有机器人提醒时不整理，也不把提醒里的猜测写入近期印象', async (t) => {
  const { memory, hub, calls, state } = await setup(t)
  const { chatId } = chat(QQ)
  await hub.logChat(chatId, 'bot', '四点了，该拉伸了，别又躺着刷手机一下午。')
  assert.ok((await memory.organizeMemory(chatId)).ok)
  assert.equal(calls.length, 0)
  assert.equal(state().shortTerm?.[chatId], undefined)
})

test('提醒后对方确认完成，私聊整理只依据对方原话并明确区分人称', async (t) => {
  const { memory, hub, calls, answer, state } = await setup(t)
  const { chatId } = chat(QQ)
  const now = Date.now()
  await hub.logChat(chatId, 'bot', '四点了，该拉伸了，别又躺着刷手机一下午。', '', { at: now - 2000 })
  await hub.logChat(chatId, '主人', '我已经拉伸完了', QQ, { at: now - 1000 })
  answer('对方说已经拉伸完了。')
  assert.ok((await memory.organizeMemory(chatId)).ok)
  assert.equal(calls.length, 1)
  const { text, system } = calls[0]
  assert.match(text, /主人\(10000001\)：我已经拉伸完了/)
  assert.doesNotMatch(text, /四点了|刷手机/)
  assert.match(system, /原话中的「我」指对方/)
  assert.match(system, /印象中的「我」指聊天角色/)
  assert.match(system, /只记录对方本人明确说过的/)
  assert.match(system, /提醒、提问或猜测/)
  assert.equal(state().shortTerm[chatId].text, '对方说已经拉伸完了。')
  assert.match(memory.contextVia({ chatId }), /对方说已经拉伸完了/)
})

test('按需跨平台整合，使用范围只限本人私聊', async (t) => {
  const { memory, hub, calls, answer, state } = await setup(t)
  const now = Date.now()
  await note(memory, 'douyin', '两小时前的旧话题', now - 3 * 3600_000)
  await note(memory, 'douyin', '准备去旅行', now - 4 * 60_000)
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0].text, /两小时前的旧话题/)
  assert.match(memory.recallHint(chat(QQ), '继续'), /正在聊旅行/)
  assert.match(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
  assert.doesNotMatch(memory.recallHint(chat(OTHER), '继续'), /正在聊旅行/)
  assert.doesNotMatch(
    memory.recallHint(
      { kind: 'group', chatId: 'group:123#qq/adapter-onebot', groupId: '123', userId: QQ },
      '继续',
    ),
    /正在聊旅行/,
  )
  assert.equal(
    memory.personaPerson(QQ).reflections.find((r) => r.key === chat(QQ).chatId).shortTerm.text,
    '正在聊旅行，还答应帮忙查路线。',
  )
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, 1)
  answer('旅行计划改为下周，对方有点累。')
  await hub.logChat(`private:${QQ}#qq/adapter-onebot`, '主人', '改到下周', QQ, { at: now - 1000 })
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, 2)
  assert.match(calls[1].text, /旧印象.*正在聊旅行/)
  assert.equal(state().shortTerm[chat(QQ).chatId].text, '旅行计划改为下周，对方有点累。')
  assert.doesNotMatch(state().shortTerm[chat(QQ).chatId].text, /答应帮忙查路线/)
})

test('切换平台后仍由模型决定何时整理，失败后保留旧印象并等待新消息', async (t) => {
  const { memory, calls, answer } = await setup(t)
  const now = Date.now()
  await note(memory, 'douyin', '最近的话', now - 2000)
  await memory.tick()
  assert.equal(calls.length, 0)
  await note(memory, 'heybox', '换个平台继续', now - 1000)
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, 1)
  answer(new Error('模型不可用'))
  await note(memory, 'douyin', '再换一个平台', now)
  await memory.organizeMemory(chat(QQ).chatId)
  assert.match(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
  const failed = calls.length
  answer('新的整合印象。')
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, failed)
  await note(memory, 'douyin', '后来有新进展', Date.now())
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(calls.length, failed + 1)
  assert.match(memory.contextVia({ chatId: chat(QQ).chatId }), /新的整合印象/)
})

test('过期、关闭和忘掉都不再使用；忘掉期间的结果丢弃', async (t) => {
  const { memory, cfg, calls, hook, state } = await setup(t)
  const now = Date.now()
  await note(memory, 'douyin', '计划去旅行', now - 4 * 60_000)
  await memory.organizeMemory(chat(QQ).chatId)
  cfg.memory.shortTermHours = 0.001
  assert.doesNotMatch(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
  cfg.memory.shortTermHours = 2
  cfg.memory.shortTerm = false
  assert.doesNotMatch(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
  await note(memory, 'heybox', '新内容', now)
  await memory.tick()
  assert.equal(calls.length, 1)
  cfg.memory.shortTerm = true
  hook(async () => {
    await memory.handleCommand(chat(QQ), '忘掉计划去旅行')
    hook(null)
  })
  await memory.organizeMemory(chat(QQ).chatId)
  assert.equal(state().shortTerm?.[chat(QQ).chatId], undefined)
  assert.doesNotMatch(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
  cfg.memory.shortTermHours = 0.000001
  await memory.organizeMemory(chat(QQ).chatId)
  assert.doesNotMatch(memory.contextVia({ chatId: chat(QQ).chatId }), /正在聊旅行/)
})
