import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createEpochDedup,
  EPHEMERAL_EPOCH_TURNS,
  pruneCompletedEpochEphemeral,
  sessionStreamProxy,
} from '../../src/core/llm/usage/proxy.ts'
import { receivesGroupMemory, sharingMode } from '../../src/chat/memory-sharing.ts'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'

const turnMessage = (i) => ({
  role: 'user',
  source: { kind: 'aurabot' },
  content: [
    { type: 'text', text: `【本轮附注（系统提供，不是对方说的话）】\n\n第 ${i} 轮附注` },
    { type: 'text', text: `<message id="${i}" userId="1001">你好 ${i}</message>` },
  ],
})

test('周期性瞬态附注裁剪：同一周期内只追加不改前缀，跨周期后批量剥离过期附注', () => {
  assert.equal(EPHEMERAL_EPOCH_TURNS, 8)
  const history = []
  for (let i = 1; i <= 8; i++) {
    history.push(turnMessage(i), { role: 'assistant', content: `回复 ${i}` })
    assert.equal(pruneCompletedEpochEphemeral(history), history, `第 ${i} 轮不改历史前缀`)
  }

  // 第 9 轮触发对第 1~8 轮的批量剥离，且第 9 轮自身保留附注
  history.push(turnMessage(9))
  const after9 = pruneCompletedEpochEphemeral(history)
  assert.notEqual(after9, history)
  for (let k = 0; k < 8; k++) {
    const userMsg = after9[k * 2]
    assert.equal(userMsg.content.length, 1)
    assert.match(userMsg.content[0].text, /<message id=/)
    assert.doesNotMatch(userMsg.content[0].text, /【本轮附注/)
  }
  assert.equal(after9[16].content.length, 2)
  assert.match(after9[16].content[0].text, /第 9 轮附注/)

  // 第 10 轮仍在第 2 个周期内，前 17 条与第 9 轮裁剪结果字节级一致
  const with10 = [...history, { role: 'assistant', content: '回复 9' }, turnMessage(10)]
  const after10 = pruneCompletedEpochEphemeral(with10)
  assert.deepEqual(after10.slice(0, 17), after9)
  assert.equal(after10[18].content.length, 2)

  // 仅包含附注的单 block 消息不会被裁空
  const soloOnly = Array.from({ length: 9 }, (_, idx) => ({
    role: 'user',
    source: { kind: 'aurabot' },
    content: [{ type: 'text', text: `【本轮附注（系统提供，不是对方说的话）】\n\n单块 ${idx}` }],
  }))
  assert.equal(pruneCompletedEpochEphemeral(soloOnly), soloOnly)

  // sessionStreamProxy 透传主聊天请求时应用周期裁剪
  let sent
  const proxy = sessionStreamProxy(
    (id) => (id === 'chat-1' ? 'group:1#qq/bot' : ''),
    undefined,
    undefined,
    undefined,
    (req) => {
      sent = req
      return []
    },
  )
  proxy(Object.freeze({ sessionId: 'chat-1', messages: Object.freeze(history) }), () => [])
  assert.deepEqual(sent.messages, after9)
})

test('跨群记忆共享默认关闭，老配置 ownerBrief 仅限主人私聊', () => {
  const base = {
    owners: [{ platform: 'qq', botId: 'bot1', userId: '10000001' }],
    inboundAccess: {
      groups: [
        { platform: 'qq', botId: 'bot1', id: '777' },
        { platform: 'qq', botId: 'bot1', id: '888' },
      ],
      privateUsers: [],
      blockedUsers: [],
    },
  }
  assert.equal(sharingMode(base), 'off')
  assert.equal(receivesGroupMemory(base, 'group:777#qq/bot1'), false)
  assert.equal(receivesGroupMemory(base, 'private:10000001#qq/bot1'), false)

  const legacyOwner = { ...base, group: { ownerBrief: { enabled: true } } }
  assert.equal(sharingMode(legacyOwner), 'owner')
  assert.equal(receivesGroupMemory(legacyOwner, 'private:10000001#qq/bot1'), true)
  assert.equal(receivesGroupMemory(legacyOwner, 'group:777#qq/bot1'), false)

  const explicitGroups = { ...base, memory: { sharing: 'groups' } }
  assert.equal(sharingMode(explicitGroups), 'groups')
  assert.equal(receivesGroupMemory(explicitGroups, 'group:777#qq/bot1'), true)
})

test('静态/动态记忆上下文拆分：群聊换人与私聊跨分钟不再破坏 runtime-context 前缀', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-ctx-split-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const OWNER = '10000001'
  const A = '20000001'
  const B = '20000002'
  let speakers = [A]
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: OWNER }],
    memory: { enabled: true, sharing: 'off', adaptStyle: true, profileOnlyAcquainted: false },
  })
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 12, 0).getTime() })
  const mem = createMemoryStore({
    directory: dir,
    getConfig: () => cfg,
    hub: { speakersOf: () => speakers },
  })
  t.after(() => mem.close())

  assert.equal(mem.savePersonaPerson(A, { text: '甲喜欢喝茶', persona: '温和' }).ok, true)
  assert.equal(mem.savePersonaPerson(B, { text: '乙喜欢摄影', persona: '话多' }).ok, true)
  assert.equal(mem.saveChat('group:777#qq/adapter-onebot', { vibe: '轻松聊天' }).ok, true)
  mem.addEvent({
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    text: '给主人倒了一杯热茶',
    about: OWNER,
  })

  const groupChat = { kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' }
  const gStatic1 = mem.contextFor(groupChat, 's-group', { staticOnly: true })
  speakers = [B]
  const gStatic2 = mem.contextFor(groupChat, 's-group', { staticOnly: true })
  assert.equal(gStatic1, gStatic2)
  assert.match(gStatic1, /轻松聊天/)
  assert.doesNotMatch(gStatic1, /甲喜欢喝茶|乙喜欢摄影/)

  const gDynA = mem.dynamicContextFor(groupChat, 's-group', [A])
  const gDynB = mem.dynamicContextFor(groupChat, 's-group', [B])
  assert.match(gDynA, /甲喜欢喝茶/)
  assert.match(gDynB, /乙喜欢摄影/)

  const ownerChat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
  const oStatic1 = mem.contextFor(ownerChat, 's-owner', { staticOnly: true })
  t.mock.timers.tick(2 * 60 * 60_000)
  const oStatic2 = mem.contextFor(ownerChat, 's-owner', { staticOnly: true })
  assert.equal(oStatic1, oStatic2)
  assert.doesNotMatch(oStatic1, /你最近做过的事/)
  assert.match(mem.dynamicContextFor(ownerChat, 's-owner'), /你最近做过的事：2 小时前给主人倒了一杯热茶/)

  // 跨房间隔离：仅在私聊或 B 群有记忆的 C，在 A 群不会泄漏私聊/B 群的 text/persona，但保留称呼
  const C = '20000003'
  mem.add({
    text: 'C在私聊说过的心事',
    about: C,
    speaker: C,
    status: 'fact',
    chatId: `private:${C}#qq/adapter-onebot`,
  })
  assert.equal(
    mem.savePersonaPerson(C, {
      alias: '阿丙',
      text: '私聊里的秘密印象',
      persona: '私聊性格',
      style: '私聊语气',
      handle: '私聊相处',
    }).ok,
    true,
  )
  const gDynC = mem.dynamicContextFor(groupChat, 's-group', [C])
  assert.match(gDynC, /称呼：阿丙/)
  assert.doesNotMatch(gDynC, /私聊里的秘密印象|私聊性格|私聊语气|私聊相处/)

  // 一旦 C 在当前群也沉淀了记忆，则本群完整生效
  mem.add({
    text: 'C在777群聊过动漫',
    about: C,
    speaker: C,
    status: 'fact',
    chatId: groupChat.chatId,
  })
  const gDynCInRoom = mem.dynamicContextFor(groupChat, 's-group', [C])
  assert.match(gDynCInRoom, /私聊里的秘密印象/)
})

test('createEpochDedup 与周期裁剪边界严格同步，且对话资料/群事件块同样按周期剥离', () => {
  const dedup = createEpochDedup(8)
  assert.equal(dedup.accept('s1', '候选A'), '候选A')
  for (let i = 2; i <= 7; i++) assert.equal(dedup.accept('s1', '候选A'), '')
  // 第 8 轮内容变化触发注入，但第 9 轮跨过周期边界时仍强制重新注入，避免 7 轮空窗
  assert.equal(dedup.accept('s1', '候选B'), '候选B')
  assert.equal(dedup.accept('s1', '候选B'), '候选B')
  assert.equal(dedup.accept('s1', '候选B'), '')

  const msgs = Array.from({ length: 9 }, (_, i) => ({
    role: 'user',
    source: { kind: 'aurabot' },
    content: [
      { type: 'text', text: '【同一机器人实例、同一聊天的对话资料】\n历史片段 ' + i },
      { type: 'text', text: '【这个聊天刚才发生的事，只是记录，不用逐条回应】\n事件 ' + i },
      { type: 'text', text: `<message id="${i}" userId="1001">正文 ${i}</message>` },
    ],
  }))
  const pruned = pruneCompletedEpochEphemeral(msgs, 8)
  for (let i = 0; i < 8; i++) {
    assert.equal(pruned[i].content.length, 1)
    assert.match(pruned[i].content[0].text, /正文/)
  }
  assert.equal(pruned[8].content.length, 3)
})
