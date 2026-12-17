import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('群沙盒：主人在前台安排回看，后台单独判断并送回原群', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-revisit-group-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const channelId = 'sandbox-1'
  let result, prompt
  const fake = createFakeDsh({
    brain: async ({ text, callTool, toolNames }) => {
      if (text.includes('当时的关注点')) {
        prompt = text
        return '还没回来吗？'
      }
      if (text.includes('十五分钟') && !result) {
        // Only backdate the booking. Moving the adapter's clock breaks Satori heartbeats.
        const now = Date.now
        const clock = t.mock.method(Date, 'now', () => now() - 900_000)
        try {
          result = (await callTool('aura-tool-autotelic_revisit', {
            minutes: 15,
            reason: '等朋友回来',
          })) || { ok: false, tools: toolNames.filter((n) => n.includes('revisit')) }
        } finally {
          clock.mock.restore()
        }
      }
      return '<message>好呀</message>'
    },
  })
  t.after(() => {
    fake.dispose()
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
  })
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      owners: [{ platform: 'sandbox', userId: '10001' }],
      ext: { autotelic: { awakeFrom: 0, awakeTo: 24 } },
      inboundAccess: { groups: [{ platform: 'sandbox', id: channelId }] },
      chat: { maxInputWaitSec: 1 },
      group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function until(read) {
    for (let i = 0; i < 220; i++) {
      const value = await read()
      if (value) return value
      await delay(100)
    }
    assert.fail(JSON.stringify({ result, prompt, logs: fake.logs.slice(-10) }).slice(-1500))
  }
  const url = await until(async () => {
    const status = (await fake.call('/sandbox/status')).json()
    return status.connected && status.url
  })
  const state = async () => (await fetch(url + '/_sandbox/state')).json()
  const sent = async (text) =>
    (await state()).messages.some(
      (m) => m.direction === 'out' && m.channelId === channelId && m.content.includes(text),
    )
  const res = await fetch(url + '/_sandbox/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'group',
      channelId,
      userId: '10001',
      text: '@' + (await state()).self.name + ' 十五分钟后看看他回来了没有',
    }),
  })
  assert.ok(res.ok)
  await until(() => result)
  assert.ok(result.ok, JSON.stringify(result))
  await until(() => sent('好呀'))
  await until(() => sent('还没回来吗'))
  assert.match(prompt, /十五分钟/)
})
