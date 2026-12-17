import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { oneBotAccountId } from '../../src/core/config/state/onebot.ts'
import assert from 'node:assert/strict'
import { testDatabase } from '../helpers/database.js'
import { openBotMemories } from '../../packages/modules/memory/engine/store/store.ts'
import { apply as installMood } from '../../packages/modules/mood/index.ts'
import { roomMemory } from '../../packages/modules/memory/rooms.ts'

const external = 'adapter-onebot',
  retired = 'adapter-onebot-notrainmeow', managed = oneBotAccountId(external)
const duplicate = external + '@' + randomUUID()
const scope = (id, platform = 'qq') => JSON.stringify([platform, id])
const room = (id) => 'group:123#qq/' + id
for (const driver of ['sqlite', 'records'])
  test('OneBot 内外置双向读取同一份记忆，忽略旧内置档案 ' + driver, async (t) => {
    const db = await testDatabase(t, driver)
    const repo = await openBotMemories(db)
    const old = { items: [{ id: 'orphan', text: '保留旧档' }] }
    await db.upsert('bot_memory', [{ scope: scope(retired), version: 1, state: old }])
    const ext = repo.open(scope(external)),
      other = repo.open(scope(duplicate))
    const state = {
      items: [{ id: 'first', text: room(external), chatId: room(external) }],
      chats: { [room(external)]: { vibe: '热闹' } },
      shortTerm: { [room(external)]: { text: '今天' } },
      profiles: { a: { birthdayRoom: room(external) } },
    }
    await ext.run(() => ext.save(state))
    await other.run(() => other.save({ items: [{ id: 'separate', text: '独立记忆' }] }))
    const inside = (await openBotMemories(db)).open(scope(managed))
    const v = inside.load()
    assert.equal(v.items[0].chatId, room(managed))
    assert.equal(v.items[0].text, room(external))
    assert.equal(v.profiles.a.birthdayRoom, room(managed))
    assert.equal(v.shortTerm[room(managed)].text, '今天')
    assert.equal(v.chats[room(managed)].vibe, '热闹')
    v.items.push({ id: 'second', text: '内置补充', chatId: room(managed) })
    await inside.run(() => inside.save(v))
    assert.equal((await openBotMemories(db)).open(scope(external)).load().items[1].chatId, room(external))
    const again = await openBotMemories(db)
    assert.deepEqual(again.open(scope(managed)).load(), v)
    assert.equal(again.open(scope(duplicate)).load().items[0].text, '独立记忆')
    assert.deepEqual((await db.get('bot_memory', { scope: scope(retired) }))[0].state, old)
    for (const key of [scope(managed + '@other'), scope('adapter-qq'), scope(managed, 'sandbox')])
      assert.deepEqual(again.open(key).load().items, [])
    const rooms = roomMemory(
      () => db,
      () => '',
      () => true,
    )
    t.after(() => rooms.close())
    const at = (bot) => ({ room: room(bot), user: '42', persona: 'abc' })
    await rooms.remember(at(managed), '喜欢苹果')
    assert.equal((await rooms.recall(at(external), '苹果', 1))[0].text, '喜欢苹果')
    assert.equal((await rooms.recall(at(managed + '@other'), '苹果', 1)).length, 0)
  })
test('心情按同一实例后缀共享，保留其他 adapter 的边界', () => {
  const mood = installMood({
    root: { config: {} },
    on() {},
    server: { get() {} },
    scope: { isActive: true },
  })
  const get = (id) => mood.forBot({ botId: id, platform: 'qq' })
  assert.equal(get(external), get(managed))
  assert.notEqual(get(external), get(duplicate))
  assert.notEqual(get(external), get(managed + '@a'))
  assert.notEqual(get('adapter-qq'), get(managed))
  assert.notEqual(get(external), get(retired))
})
