import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModuleEvents } from '../../src/core/module/kernel/events.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { config } from '../../packages/modules/outbound-filter/config.ts'
import { apply } from '../../packages/modules/outbound-filter/filter.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'

test('出站正文、链接和附件名在实际投递前脱敏，修改规则与失败关闭生效', async () => {
  const settings = schemaDefaults(config)
  const warnings = []
  const events = createModuleEvents((owner, event, error) => {
    throw error
  })
  events.subscribe('observer', 'before-send', () => true)
  apply({
    config: settings,
    logger: { warn: (warning) => warnings.push(warning) },
    on: (name, fn) => events.subscribe('filter', name, fn),
  })
  const sent = []
  let lastDelivered = null
  const deliver = createSendEvents(events.claim, (name) => sent.push(name))
  const send = (...elements) =>
    deliver({ id: 'one', platform: 'test' }, 'private', 'recipient', elements, async (actual) => {
      lastDelivered = actual
      sent.push('transport')
      return 'receipt'
    })
  const text = (content) => ({ type: 'text', attrs: { content } })
  const redacted = async (...elements) => {
    const old = sent.length
    assert.equal(await send(...elements), 'receipt')
    assert.deepEqual(sent.slice(old), ['transport', 'send'])
    return lastDelivered
  }
  const blocked = async (...elements) => {
    const old = sent.length
    assert.deepEqual(await send(...elements), { ok: false, cancelled: true })
    assert.equal(sent.length, old)
  }
  const secret = 'fixture-example-12345'
  assert.deepEqual(await redacted(text('当前目录是 /home/annie/Aurabot/chats')), [
    text('当前目录是 [已脱敏]'),
  ])
  const winPathOut = await redacted(text('配置在C:\\\\Users\\\\tester\\\\settings.json'))
  assert.ok(winPathOut[0].attrs.content.includes('[已脱敏]'))
  assert.ok(!winPathOut[0].attrs.content.includes('tester'))
  assert.deepEqual(await redacted(text('文件位于/home/tester/private')), [text('文件位于[已脱敏]')])
  assert.deepEqual(await redacted(text('测试【sk-apikey】')), [text('测试【[已脱敏]】')])
  for (const value of [
    'SK-APIKEY',
    'AB-token1234',
    'KG_12345678',
    'API key: test12345',
    '192.168.3.3',
    '172.31.5.12',
    'http://[fd12::17]:8800/',
    '/workspace/project/config.json',
    Buffer.from('/tmp/a').toString('base64'),
    Buffer.from('D:\\音乐\\参考.mp3').toString('base64url'),
  ]) {
    const out = await redacted(text(value))
    assert.equal(out.length, 1)
    assert.equal(out[0].type, 'text')
    assert.ok(out[0].attrs.content.includes('[已脱敏]'))
    assert.ok(!out[0].attrs.content.includes(value))
  }
  assert.deepEqual(await redacted(text('sk-1234567890abcdef')), [text('[已脱敏]')])
  assert.deepEqual(
    await redacted(text('sk-1234567890abcdef 和 ｓｋ－１２３４５６７８９０ａｂｃｄｅｆ')),
    [text('[已脱敏] 和 [已脱敏]')],
  )
  const fileOut = await redacted({ type: 'file', attrs: { name: 'sk-apikey.txt' } })
  assert.equal(fileOut[0].type, 'file')
  assert.ok(fileOut[0].attrs.name.includes('[已脱敏]'))
  assert.ok(!fileOut[0].attrs.name.includes('sk-apikey'))
  assert.deepEqual(
    await redacted(text('-----BEGIN '), {
      type: 'strong',
      attrs: {},
      children: [text('PRIVATE KEY-----')],
    }),
    [text('[已脱敏]')],
  )
  const imgMetaOut = await redacted({
    type: 'image',
    attrs: { src: 'file:///private/photo.jpg', title: 'api_key=' + secret },
  })
  assert.equal(imgMetaOut[0].type, 'image')
  assert.equal(imgMetaOut[0].attrs.src, 'file:///private/photo.jpg')
  assert.ok(imgMetaOut[0].attrs.title.includes('[已脱敏]'))
  assert.ok(!imgMetaOut[0].attrs.title.includes(secret))
  assert.deepEqual(
    await redacted({
      type: 'image',
      attrs: { src: 'https://example.org/photo?access_token=' + secret },
    }),
    [text('[已脱敏]')],
  )
  assert.deepEqual(
    await redacted({ type: 'a', attrs: { href: 'https://example.org/?api_key=' + secret } }),
    [text('[已脱敏]')],
  )
  const sentBefore = sent.length
  assert.equal(await send(text('公开网页 https://example.org/home/docs')), 'receipt')
  assert.equal(
    await send({ type: 'image', attrs: { src: 'file:///private/photo.jpg', name: 'photo.jpg' } }),
    'receipt',
  )
  assert.deepEqual(sent.slice(sentBefore), ['transport', 'send', 'transport', 'send'])
  assert.equal(await send(text('仅讨论 sk- 前缀和 apiKey 字段')), 'receipt')
  settings.patterns = ['[']
  await blocked(text('等待修正规则'))
  await blocked(text('仍在等待'))
  assert.equal(warnings.filter((line) => line.includes('格式无效')).length, 1)
  settings.patterns = ['EXAMPLE']
  assert.deepEqual(await redacted(text('example')), [text('[已脱敏]')])
  assert.equal(await send(text('可以发送')), 'receipt')
  assert.ok(warnings.every((line) => !line.includes(secret)))
  assert.ok(warnings.some((line) => line.includes('已脱敏')))
})

test('原样保存的旧默认规则升级，自定义和空规则保留', () => {
  const legacy = [
    String.raw`\b[A-Z]:[\\/][^\s<>|]+|file:\/\/|\\\\[\w.-]+\\[^\s<>|]+`,
    String.raw`(?<![a-z0-9./_-])\/(?:Users|home|root|etc|var|tmp|opt|mnt|srv|private|Volumes|usr|run)\/[^\s<>]+`,
    String.raw`\b(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b`,
    String.raw`\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|authorization)\s*["']?\s*[:=]\s*["']?(?:bearer\s+)?[\w./+=-]{8,}`,
    String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----`,
  ]
  const rules = (patterns) =>
    normalize({ ext: { 'outbound-filter': { patterns } } }).ext['outbound-filter'].patterns
  assert.equal(rules(legacy), undefined)
  assert.deepEqual(rules([...legacy, '自定义']), [...legacy, '自定义'])
  assert.deepEqual(rules([]), [])
})
