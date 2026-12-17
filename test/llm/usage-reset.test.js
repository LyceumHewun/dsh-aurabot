import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { testDatabase } from '../helpers/database.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { withActiveBot } from '../../src/core/module/context/bot-scope.ts'
import { createContextUsage } from '../../src/core/llm/usage/context.ts'
import { accountKey, resetKeys } from '../../src/core/llm/usage/account.ts'
import {
  initUsage,
  closeUsage,
  recordUsage,
  recordSessionUsage,
  resetUsage,
  usageReport,
} from '../../src/core/llm/usage/usage.ts'

const bot = { platform: 'qq', botId: 'adapter/a', selfId: '123' }

for (const driver of ['sqlite', 'records']) {
  test(driver + ' 单机器人重置涵盖旧记录、后台、缓存和所有日期，重启后从零继续', async (t) => {
    const dir = tempV2Dir(join(tmpdir(), 'usage-reset-'))
    process.env.AURABOT_DATA_DIR = dir
    const db = await testDatabase(t, driver)
    t.after(async () => {
      await closeUsage()
      delete process.env.AURABOT_DATA_DIR
      cleanupDir(dir)
    })
    const start = () =>
      initUsage(
        () => db,
        () => bot.selfId,
      )
    start()
    const now = Date.now()
    const usage = { inputTokens: 71, outputTokens: 9, cacheReadTokens: 40, cacheWriteTokens: 30 }
    const event = {
      seq: 1,
      time: now,
      type: 'assistant/message',
      data: { turn: 1, step: 1, usage },
    }
    recordUsage({ module: 'memory', at: now - 86400000, usage })
    recordSessionUsage('one', 'group:7#qq/adapter/a', event)
    recordUsage({ module: 'community/video', chat: 'system:ext-video:run#qq/adapter%2Fa', usage })
    assert.equal((await usageReport({ range: 'all' })).current.totalTokens, 450)
    await db.set('usage_entry', { id: 'one:1' }, { account: null, cycle: null })
    const keys = resetKeys(bot, true)
    assert.equal(await resetUsage(keys), true)
    await closeUsage()
    start()
    recordSessionUsage('one', 'group:7#qq/adapter/a', event)
    recordSessionUsage('one', 'group:7#qq/adapter/a', { ...event, seq: 2 })
    const after = await usageReport()
    assert.equal(after.firstRecordAt, null)
    for (const row of [after.current, ...Object.values(after.ranges)]) {
      assert.equal(row.runs, 0)
      assert.equal(row.totalTokens, 0)
      assert.equal(row.cachedTokens, 0)
    }
    assert.deepEqual(after.current.byModule, [])
    assert.deepEqual(after.current.byChat, [])
    assert.deepEqual(after.current.byDay, [])
    assert.equal(
      Object.values(after.current.chatParts).reduce((a, b) => a + b),
      0,
    )
    recordUsage({ module: 'chat', at: now, usage })
    const reset = resetUsage(keys)
    recordUsage({ module: 'memory', at: now, usage: { inputTokens: 12 } })
    assert.equal(await reset, true)
    assert.equal((await usageReport()).current.totalTokens, 12)
  })
}

test('重置同一实例所有登录账号的用量，保留其他插件调用、共享统计及其他机器人的最近请求', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'usage-multi-'))
  process.env.AURABOT_DATA_DIR = dir
  const db = await testDatabase(t)
  t.after(async () => {
    await closeUsage()
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(dir)
  })
  assert.equal(accountKey(bot), accountKey({ ...bot, selfId: 'old' }))
  initUsage(() => db)
  const chat = 'private:2#qq/adapter/a'
  const add = (module, chat) => recordUsage({ module, chat, usage: { inputTokens: 9 } })
  add('old-login', chat)
  await usageReport()
  await db.set('usage_entry', { chat }, { account: JSON.stringify(['qq', bot.botId, 'old']) })
  add('chat', chat)
  add('autotelic', 'system:autotelic-act:task#qq/adapter%2Fa')
  withActiveBot(bot, () => add('community/video'))
  add('other-platform', 'group:3#discord/adapter/a')
  add('other-instance', 'group:3#qq/adapter/abc')
  add('shared')
  const keys = resetKeys(bot, false)
  assert.equal(await resetUsage(keys), true)
  const report = await usageReport()
  assert.deepEqual(report.current.byModule.map((m) => m.key).sort(), [
    'other-instance',
    'other-platform',
    'shared',
  ])
  assert.equal(report.current.totalTokens, 27)
  const context = createContextUsage(
    () => [],
    undefined,
    undefined,
    (id) => id,
  )
  const observe = (sessionId) => context.observe({ sessionId, messages: [], system: 'test' })
  observe('other')
  context.reset(keys)
  assert.ok(context.latest())
  observe(accountKey(bot))
  context.reset(keys)
  assert.equal(context.latest(), undefined)
})
