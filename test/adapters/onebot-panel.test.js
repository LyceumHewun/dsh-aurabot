import { tempV2Dir } from '../helpers/v2-data.js'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const BOT = '20000002'
const BASE = '/ext/adapter-onebot'
let mock
let fake

before(async () => {
  const dataDir = tempV2Dir(join(tmpdir(), 'aurabot-onebot-panel-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', userId: '10000001' }],
      modules: { 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
      ext: {
        'adapter-onebot': {
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
          selfId: BOT,
        },
      },
    }),
  )
  fake = createFakeDsh({ brain: async () => '嗯' })
  const host = await import('../../packages/app/index.ts')
  await host.apply(fake.ctx).ready
  const result = (await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })).json()
  assert.equal(result.ok, true, result.message)
})

after(async () => {
  fake?.dispose()
  await mock?.close()
  setTimeout(() => process.exit(0), 200).unref()
})

test('宿主连接快照只有通用字段，OneBot 细节在适配器自己的接口里', async () => {
  const { adapters } = (await fake.call('/panel/adapters')).json()
  assert.deepEqual(
    adapters.filter((adapter) => adapter.id.includes('onebot')).map((adapter) => adapter.id).sort(),
    ['adapter-onebot'],
  )
  const { connections } = (await fake.call('/panel/connections')).json()
  const row = connections.find((c) => c.platform === 'qq')
  assert.equal(row.status, 'online')
  assert.equal(row.instance, 'adapter-onebot')
  assert.equal(row.id, 'adapter-onebot')
  assert.equal(row.selfId, BOT)
  assert.equal(Object.hasOwn(row, 'login'), false)
  const status = (await fake.call(BASE + '/status')).json()
  assert.equal(status.state, 'connected')
  assert.equal(status.login.uin, BOT)
  assert.equal(status.problem, '')
})

test('适配器接口：测试连接、表情目录', async () => {
  const tested = (await fake.call(BASE + '/test')).json()
  assert.equal(tested.ok, true, tested.message)
  const faces = (await fake.call(BASE + '/faces')).json()
  assert.ok(faces.faces.length > 100)
  assert.ok(faces.emojis.length > 0)
})

test('宿主不再挂 OneBot 专属路由', async () => {
  for (const path of ['/onebot/reconnect', '/onebot/test', '/panel/faces', '/avatar/sync-qq']) {
    const res = await fake.call(path, {}).catch(() => null)
    assert.notEqual(res?.json?.().ok, true, path)
  }
})
