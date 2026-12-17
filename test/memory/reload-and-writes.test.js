import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { testDatabase } from '../helpers/database.js'
import { openBotMemories, MemoryConflictError } from '../../packages/modules/memory/engine/store/store.ts'

for (const driver of ['sqlite', 'records']) {
  test(driver + ' 并发短写入保留全部变更，跨代冲突从数据库刷新，失败不阻塞后续写入', async (t) => {
    const db = await testDatabase(t, driver)
    const old = (await openBotMemories(db)).open('bot')
    const current = await openBotMemories(db)
    const a = current.open('bot'), b = current.open('bot')
    const append = (store, id) => store.write(() => {
      const state = store.load()
      state.items.push({ id, text: 'test ' + id })
      store.save(state)
    })
    await append(old, 'old')
    const ids = Array.from({ length: 20 }, (_, i) => String(i))
    await Promise.all(ids.map((id, i) => append(i % 2 ? a : b, id)))
    let attempts = 0
    await assert.rejects(a.write(() => { attempts++; throw new MemoryConflictError() }), MemoryConflictError)
    assert.equal(attempts, 4)
    await append(b, 'last')
    const stored = (await openBotMemories(db)).open('bot').load()
    assert.deepEqual(stored.items.map(m => m.id), ['old', ...ids, 'last'])
  })
}

test('真实向量模型跨热重载和并发调用只建一次会话', async () => {
  const instances = await Promise.all([1, 2, 3].map(async (i) =>
    (await import('../../packages/modules/memory/engine/vector/embed.ts?hmr=' + i)).createEmbedder(resolve('data/models')),
  ))
  const vectors = await Promise.all(instances.map(instance => instance.embed('热重载测试')))
  assert.equal(globalThis[Symbol.for('aurabot.memory.wasm.v1')].sessions.size, 1)
  assert.equal(vectors[0].length, 512)
  assert.ok(Math.abs(Math.hypot(...vectors[0]) - 1) < 1e-5)
  for (const v of vectors) assert.deepEqual(v, vectors[0])
})
