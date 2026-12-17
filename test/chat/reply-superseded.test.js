import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const root = mkdtempSync(join(tmpdir(), 'aurabot-reply-superseded-'))
process.env.AURABOT_WORKSPACE = join(root, 'workspace')
const { createHub } = await import('../helpers/hub.js')
after(() => cleanupDir(root))
const owner = '10000001',
  bot = '20000002',
  group = '30000003'

for (const stage of ['生成中', '发送前', '网关回执前']) {
  test(
    stage === '网关回执前'
      ? '已提交给网关的多气泡回复发完后再处理补充'
      : '同一发言人在' + stage + '补充，只有新回复投递',
    async (t) => {
      process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'case-'))
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
      const entered = Promise.withResolvers(),
        resume = Promise.withResolvers()
      const sent = [],
        cfg = normalize({
          enabled: true,
          owners: [{ platform: 'qq', userId: owner }],
          inboundAccess: {
            privateUsers: [{ platform: 'qq', id: owner }],
            groups: [{ platform: 'qq', id: group }],
          },
          voice: { enabled: false },
          stickers: { enabled: false },
        })
      const fake = createFakeDsh({
        brain: async ({ text }) => {
          if (text.includes('补充问题')) return '<message>新的答复</message>'
          if (stage === '生成中') {
            entered.resolve()
            await resume.promise
          }
          return (
            '<message>旧的答复</message>' +
            (stage === '网关回执前' ? '<message>第二段</message>' : '')
          )
        },
      })
      const hub = createHub({
        dsh: fake.ctx,
        getConfig: () => cfg,
        hooks: {
          send: async (segments) => {
            if (stage === '发送前' && JSON.stringify(segments).includes('旧的答复')) {
              entered.resolve()
              await resume.promise
            }
            return segments
          },
        },
        log: Object.fromEntries(['info', 'warn', 'error', 'debug'].map((key) => [key, () => {}])),
        onebot: {
          connected: true,
          async call(action, params) {
            if (action === 'send_private_msg' || action === 'send_group_msg')
              sent.push(JSON.stringify(params.message))
            if (stage === '网关回执前' && sent.length === 1 && action === 'send_private_msg') {
              entered.resolve()
              await resume.promise
            }
            return { message_id: sent.length + 1 }
          },
        },
      })
      const off = fake.ctx.on('session/event', hub.onSessionEvent)
      t.after(() => {
        resume.resolve()
        hub.dispose()
        off()
        fake.dispose()
      })
      const isGroup = stage === '发送前'
      const say = (message_id, words) =>
        hub.onMessage({
          post_type: 'message',
          message_type: isGroup ? 'group' : 'private',
          group_id: group,
          user_id: owner,
          self_id: bot,
          message_id,
          message: [
            ...(isGroup && message_id === 1 ? [{ type: 'at', data: { qq: bot } }] : []),
            { type: 'text', data: { text: words } },
          ],
        })
      await say(1, '请看看这个问题？')
      t.mock.timers.tick(15000)
      await entered.promise
      await say(2, '还想问个补充问题？')
      t.mock.timers.tick(15000)
      resume.resolve()
      if (stage === '网关回执前') {
        for (let i = 0; i < 300 && sent.length < 3; i++) {
          await new Promise(setImmediate)
          t.mock.timers.tick(2000)
        }
        assert.equal(sent.length, 3)
        assert.match(sent[0], /旧的答复/)
        assert.match(sent[1], /第二段/)
        assert.match(sent[2], /新的答复/)
        return
      }
      for (let i = 0; i < 300 && !sent.length; i++) await new Promise(setImmediate)
      assert.equal(fake.turns.length, 2)
      assert.equal(sent.length, 1)
      assert.match(sent[0], /新的答复/)
    },
  )
}
