import { normalize } from '../../src/core/config/index.ts'
import { roomKey } from '../../src/core/bot/room.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTransport } from '../../packages/app/runtime/transport.ts'
import { currentPersona, personaNow, personaDataDir, savePersona } from '../../src/persona/personas.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { removeSeededOwnerFacts } from '../../packages/modules/memory/owner-facts.ts'

test('同一位主人并发发来私聊和群聊，统一使用实例角色卡', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-persona-bind-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  savePersona('xiaohui', { name: '小绘精灵', body: '来自星庇所。' })
  const bot = { platform: 'test-platform', id: 'agent-A', selfId: 'self' }
  const cfg = normalize({
    enabled: true,
    inboundAccess: { allBots: [{ platform: bot.platform, botId: bot.id }] },
    owners: [{ platform: bot.platform, botId: bot.id, userId: 'owner' }],
    persona: {
      dataOwner: 'dafeiyu',
      current: 'dafeiyu',
      bindings: [
        { platform: bot.platform, botId: bot.id, persona: 'xiaohui' },
        { platform: bot.platform, botId: bot.id, type: 'user', id: 'owner', persona: 'xiaohui' },
        { platform: bot.platform, type: 'group', id: 'lobby', persona: 'dafeiyu' },
      ],
    },
    memory: { enabled: true },
  })
  const seen = []
  const transport = createTransport({
    getConfig: () => cfg,
    directory: { observe: () => 5 },
    log: {
      info() {},
      warn() {},
      error(message, reason) {
        throw reason instanceof Error ? reason : Error(message + reason)
      },
    },
    emit() {},
    hasListeners: () => false,
    beforeMessage() {},
    async respond(session) {
      await new Promise((resolve) => setImmediate(resolve))
      const card = currentPersona(personaNow(cfg))
      seen.push([session.type, card.name, card.body])
    },
  })
  t.after(() => transport.closeQuoteHistory())
  await Promise.all(
    ['group', 'private'].map((type) =>
      transport.dispatchInbound(bot, {
        type,
        channelId: type === 'group' ? 'lobby' : 'dm-inbox',
        userId: 'owner',
        content: '你叫什么名字？',
      }),
    ),
  )
  assert.deepEqual(seen.map(([type, name]) => [type, name]).sort(), [
    ['group', '小绘精灵'],
    ['private', '小绘精灵'],
  ])
  assert.match(seen.find((row) => row[0] === 'private')[2], /星庇所/)
  await transport.dispatchInbound(bot, {
    type: 'group',
    channelId: 'other-room',
    userId: 'owner',
    content: '你叫什么名字？',
  })
  assert.equal(seen.at(-1)[1], '小绘精灵')
  await transport.dispatchInbound(bot, {
    type: 'group',
    channelId: 'other-room',
    userId: 'someone-else',
    content: '你叫什么名字？',
  })
  assert.equal(seen.at(-1)[1], '小绘精灵')
  const stores = new Map()
  const memory = (id) => {
    if (!stores.has(id)) {
      stores.set(
        id,
        createMemoryStore({
          getConfig: () => cfg,
          directory: personaDataDir(cfg, id),
          log: { info() {}, debug() {}, error() {}, warn() {} },
          hub: {},
          dsh: {},
        }),
      )
    }
    return stores.get(id)
  }
  const close = () => {
    for (const store of stores.values()) store.close()
    stores.clear()
  }
  const chatId = roomKey({ platform: bot.platform, botId: bot.id, type: 'private', id: 'owner' })
  const store = memory('xiaohui')
  store.add({ chatId, about: 'owner', text: 'owner 是此机器人的主人。', source: 'owner-binding' })
  store.add({ chatId, about: 'owner', text: '喜欢海边', source: 'manual' })
  removeSeededOwnerFacts(store)
  removeSeededOwnerFacts(store)
  assert.deepEqual(
    store.list('').map((row) => row.text),
    ['喜欢海边'],
  )
  close()
})
