import { tempV2Dir } from '../helpers/v2-data.js'
import { resolveChatModel } from '../../src/core/config/chat-model.ts'
import { registerModuleRoutes } from '../../packages/app/panel/system/modules.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { qqScanSessions } from '../../packages/adapters/qq/qq-official/src/qr.ts'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { createModules } from '../../src/core/module/index.ts'

import { setTimeout as delay } from 'node:timers/promises'

const silent = { info() {}, debug() {}, warn() {}, error() {} }

function fixture(t, ext = {}, builtins = [], core = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-instances-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let cfg = {
    modules: Object.fromEntries(builtins.map((def) => [def.id, { enabled: true }])),
    ext,
    safeMode: false,
    debug: false,
  }
  const warnings = []
  const modules = createModules({
    ctx: {},
    core,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
    },
    logger: { child: () => ({ ...silent, warn: (...args) => warnings.push(args.join(' ')) }) },
    version: 'test',
    builtins,
  })
  t.after(() => {
    modules.dispose()
    if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previousDir
  })
  return {
    dir,
    modules,
    warnings,
    config: () => cfg,
    setConfig(next) {
      cfg = next
    },
    setExt(next) {
      cfg = { ...cfg, ext: { ...cfg.ext, ...next } }
    },
    write(id, code) {
      cfg.modules[id] = { enabled: true }
      const path = join(dir, 'modules', id)
      mkdirSync(path, { recursive: true })
      writeFileSync(
        join(path, 'package.json'),
        JSON.stringify({ name: id, type: 'module', main: 'index.mjs', aurabot: { api: 3 } }),
      )
      writeFileSync(join(path, 'index.mjs'), code)
    },
  }
}

test('冷启动、重载和重复保存不实测；手动开启和测试均实测，业务错误和恢复唤醒面板', async (t) => {
  let checks = 0,
    tests = 0
  let issue = false
  const f = fixture(t, {}, [
    {
      id: 'broken',
      kind: 'service',
      apply() {
        throw Error('缺少依赖')
      },
    },
    {
      id: 'svc',
      kind: 'service',
      apply(ctx) {
        ctx.provide('generator', {
          async generate() {
            if (issue) throw Error('HTTP 503')
            return 'image'
          },
        })
        return {
          checkService() {
            checks++
            return false
          },
          testService() {
            tests++
            return true
          },
        }
      },
    },
  ])
  await f.modules.boot()
  const rows = (id) =>
    [f.modules.status(), f.modules.summarizeModules().modules].map((list) =>
      list.find((row) => row.id === id),
    )
  for (const row of rows('broken')) assert.equal(row.serviceError, '缺少依赖')
  for (const row of rows('svc')) assert.equal(row.serviceState, 'failed')
  await f.modules.reload('svc')
  assert.deepEqual([checks, tests], [1, 0])
  const on = f.config(),
    off = { ...on, modules: { ...on.modules, svc: { enabled: false } } }
  f.setConfig(off)
  await f.modules.sync()
  f.setConfig(on)
  await f.modules.sync()
  f.modules.testEnabledServices(off, on)
  f.modules.testEnabledServices(on, on)
  await delay(0)
  assert.deepEqual([checks, tests], [1, 1])
  assert.equal((await f.modules.testService('svc')).ok, true)
  assert.equal(tests, 2)
  const service = f.modules.services.require('generator')
  let view = await f.modules.healthUpdates(-1)
  assert.equal(view.entries.svc.serviceState, 'ready')
  issue = true
  const failed = f.modules.healthUpdates(view.revision)
  await assert.rejects(service.generate(), /503/)
  view = await failed
  assert.equal(view.entries.svc.serviceError, 'HTTP 503')
  await f.modules.reload('svc')
  for (const row of rows('svc')) assert.equal(row.serviceState, 'failed')
  const recovered = f.modules.healthUpdates(view.revision)
  issue = false
  assert.equal(await f.modules.services.require('generator').generate(), 'image')
  assert.equal((await recovered).entries.svc.serviceState, 'ready')
  assert.deepEqual([checks, tests], [1, 2])
})

function multiModuleSource(key, { reusable = true } = {}) {
  return `
    const { Schema } = globalThis.aurabot
    const state = globalThis[${JSON.stringify(key)}]
    import { join } from 'node:path'
    export const name = 'multi'
    export const reusable = ${reusable}
    export const kind = 'adapter'
    export const config = Schema.object({ tag: Schema.string().title('Tag') })
    export function apply(ctx, config) {
      if (ctx.dataDir() !== join(ctx.baseDir, 'data')) throw Error('实例的数据目录不在 baseDir/data')
      state.runs.push({ id: ctx.id, tag: ctx.config.tag, dir: ctx.dataDir() })
      ctx.server.get('/who', () => ({ tag: ctx.config.tag }))
      return { dispose() { state.disposed++ } }
    }
  `
}

function state(t, modules, key) {
  const previous = globalThis[key]
  const value = { runs: [], disposed: 0 }
  globalThis[key] = value
  t.after(() => {
    if (previous === undefined) delete globalThis[key]
    else globalThis[key] = previous
  })
  return { value, get: () => globalThis[key] }
}

test('内置适配器与独立包共用异步启动、实例配置及卸载', async (t) => {
  const stopped = []
  const plugin = {
    id: 'transport',
    name: 'Transport',
    kind: 'adapter',
    reusable: true,
    settings: [{ key: 'token', type: 'password' }],
    async apply(ctx, config) {
      await Promise.resolve()
      assert.equal(config.token, ctx.instanceId === 'transport' ? 'main-fixture' : undefined)
      return { tag: config.tag, dispose: () => stopped.push(ctx.instanceId) }
    },
  }
  const f = fixture(
    t,
    {
      transport: {
        tag: 'main',
        token: 'main-fixture',
        instances: [{ id: 'other', config: { tag: 'other' } }],
      },
    },
    [plugin],
  )
  await f.modules.boot()
  assert.equal(f.modules.use('transport').tag, 'main')
  assert.deepEqual(f.modules.instances('transport'), ['other'])
  const cfg = f.config()
  cfg.owners = [
    { platform: 'sample', botId: 'transport', userId: 'one' },
    { platform: 'sample', botId: 'transport@other', userId: 'two' },
  ]
  const routes = new Map()
  let applied
  registerConnectionRoutes({
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    mods: f.modules,
    adapterRegistry: { connections: () => [] },
    getConfig: f.config,
    setConfig: (next) => {
      const before = cfg.ext
      Object.assign(cfg, next)
      applied = f.modules.reloadOnConfigChange(before, next.ext)
    },
  })
  const remove = (instance) =>
    routes.get('/panel/connect/remove')({ method: 'POST', body: { instance } })
  assert.equal((await remove('transport')).ok, true)
  await applied
  assert.deepEqual(
    cfg.owners.map((row) => row.userId),
    ['two'],
  )
  assert.equal(cfg.ext.transport.token, undefined)
  assert.deepEqual(stopped, ['transport'])
  assert.deepEqual(f.modules.instances('transport'), ['other'])
  assert.equal((await remove('transport@other')).ok, true)
  await applied
  assert.deepEqual(cfg.ext.transport.instances, [])
  assert.deepEqual(cfg.owners, [])
  assert.deepEqual(stopped.sort(), ['transport', 'transport@other'])
})

test('添加机器人保存账号与人格，私聊验证后再绑定主人，相同请求与删除均按实例隔离', async (t) => {
  const { listPersonas, savePersona } = await import('../../src/persona/personas.ts')
  const { normalize } = await import('../../src/core/config/index.ts')
  const { boundPersona } = await import('../../src/persona/bindings.ts')
  const plugin = {
    id: 'transport',
    name: 'transport',
    kind: 'adapter',
    reusable: true,
    platforms: ['sample'],
    config: Schema.object({ token: Schema.string().role('secret').required() }),
    apply() {},
  }
  const wildcard = { ...plugin, id: 'multi-protocol', platforms: ['*', 'another'] }
  const f = fixture(t, {}, [plugin, wildcard])
  savePersona('second', { name: '第二人格', body: '独立的测试人格。' })
  const cards = listPersonas()
  assert.ok(cards.length >= 2)
  let cfg = normalize({ enabled: false })
  let writes = 0
  const routes = new Map()
  registerConnectionRoutes({
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    mods: f.modules,
    adapterRegistry: { connections: () => [] },
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
      writes++
    },
  })
  const create = (opts) =>
    routes.get('/panel/connect')({
      method: 'POST',
      body: {
        newAccount: true,
        adapterId: 'transport',
        platform: 'sample',
        persona: cards[0].id,
        requestId: '1'.repeat(32),
        settings: { token: 'first' },
        ...opts,
      },
    })
  for (const bad of [
    { setupModel: { provider: 'broken', model: '' } },
    { adapterId: 'multi-protocol', platform: 'undeclared' },
    { adapterId: 'multi-protocol', platform: 'sample' },
    { platform: 'another' },
    { ownerIds: ['unverified'] },
    { persona: 'unknown-card' },
    { settings: { token: '' } },
  ]) {
    assert.equal((await create(bad)).ok, false)
    assert.equal(writes, 0)
  }
  const main = await create({ setupModel: { provider: 'local', model: 'sample' } })
  assert.deepEqual(cfg.inboundAccess.privateUsers, [])
  assert.equal(cfg.chatModels.pendingBots[main.instance].model, 'sample')
  assert.notEqual(cfg.model.model, 'sample')
  assert.match(main.instance, /^transport@[0-9a-f-]{36}$/)
  assert.equal(writes, 1)
  assert.deepEqual(cfg.owners, [])
  assert.equal((await create({})).instance, main.instance)
  assert.equal(writes, 1)
  const second = await create({
    requestId: '2'.repeat(32),
    persona: cards[1].id,
    settings: { token: 'second' },
  })
  assert.notEqual(second.instance, main.instance)
  assert.equal(writes, 2)
  assert.equal(cfg.ext.transport.instances[0].config.token, 'first')
  assert.equal(cfg.ext.transport.instances[1].config.token, 'second')
  const role = (botId) => boundPersona(cfg, { platform: 'sample', botId, type: 'private', id: 'a' })
  assert.equal(role(main.instance), cards[0].id)
  assert.equal(role(second.instance), cards[1].id)
  assert.deepEqual(cfg.owners, [])
  await routes.get('/panel/connect/remove')({ method: 'POST', body: { instance: main.instance } })
  assert.deepEqual(
    cfg.persona.bindings.map((row) => row.botId),
    [second.instance],
  )
  assert.deepEqual(cfg.owners, [])
  assert.deepEqual(cfg.inboundAccess.privateUsers, [])
  assert.equal((await create({ adapterId: 'multi-protocol', platform: 'another' })).ok, true)
})

test('B站配置与实例登录文件迁移到共享账号目录，重启沿用且备份排除登录态', async (t) => {
  const { normalize, loadConfig, commitConfig } = await import('../../src/core/config/index.ts')
  const { prepareStorage } = await import('../../src/core/store/layout.ts')
  const { migrateBilibiliSessions, accountSessionFile } = await import(
    '../../packages/app/panel/platform/bilibili-session.ts'
  )
  const { accountFile, readSession } = await import('../../packages/modules/bilibili/session.ts')
  const { skipped } = await import('../../packages/app/backup/backup.ts')
  fixture(t)
  prepareStorage()
  const id = 'adapter-bilibili'
  const { writeSession } = await import('../../packages/modules/bilibili/session.ts')
  writeSession(accountSessionFile('existing', '43'), 'saved-cookie')
  const old = commitConfig(
    normalize({
      ext: {
        [id]: {
          selfId: '21',
          cookie: 'base-secret',
          instances: [
            { id: 'second', config: { selfId: '42', cookie: 'other-secret' } },
            { id: 'existing', config: { selfId: '43' } },
          ],
        },
      },
    }),
  )
  const next = migrateBilibiliSessions(old)
  commitConfig(next, old)
  const restored = loadConfig()
  assert.equal(migrateBilibiliSessions(restored), restored)
  assert.doesNotMatch(JSON.stringify(restored.ext[id]), /cookie|secret/)
  assert.equal(readSession(accountFile('21')), 'base-secret')
  assert.equal(readSession(accountFile('42')), 'other-secret')
  assert.equal(readSession(accountFile('43')), 'saved-cookie')
  assert.equal(readSession(accountSessionFile('existing', '43')), undefined)
  assert.equal(readSession(accountSessionFile('second', '21')), undefined)
  assert.ok(
    skipped(
      'modules-data/@aurabot-plugin/adapter-bilibili/instances/second/adapter/adapter-bilibili/42.json',
    ),
  )
  assert.ok(skipped('data/plugins/@aurabot-plugin/bilibili/accounts/42.json'))
  assert.ok(!skipped('modules-data/@aurabot-plugin/adapter-bilibili/settings.json'))
})

test('B站扫码从面板建号，凭据留在服务端并绑定到对应实例', async (t) => {
  const { normalize } = await import('../../src/core/config/index.ts')
  const { config } = await import('../../packages/adapters/bilibili/src/plugin.ts')
  const id = 'adapter-bilibili'
  const f = fixture(t, {}, [
    { id, config, platforms: ['bilibili'], kind: 'adapter', reusable: true, apply() {} },
  ])
  let cfg = normalize({ enabled: true })
  f.setConfig(cfg)
  await f.modules.boot()
  let authorize
  const biliScans = qqScanSessions((callbacks) => {
    authorize = callbacks.onSuccess
  })
  t.after(() => biliScans.dispose())
  const routes = new Map()
  registerConnectionRoutes({
    biliScans,
    mods: f.modules,
    adapterRegistry: { connections: () => [] },
    http: { route: (p, fn) => routes.set(p, fn), readBody: (req) => req.body },
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
      f.setConfig(cfg)
    },
  })
  const invoke = (p, body) => routes.get(p)({ method: 'POST', body })
  const requestId = 'a'.repeat(32)
  const scan = (action, ticket) => invoke('/panel/bilibili/scan', { requestId, ticket, action })
  const { ticket } = await scan('start')
  authorize([{ appId: '42', appSecret: 'synthetic-cookie' }])
  await new Promise((resolve) => setImmediate(resolve))
  const status = await scan('status', ticket)
  assert.match(status.instance, /^adapter-bilibili@[0-9a-f-]{36}$/, status.message)
  const { accountFile, readSession } = await import('../../packages/modules/bilibili/session.ts')
  const file = accountFile('42')
  assert.equal(readSession(file), 'synthetic-cookie')
  assert.ok(!JSON.stringify(cfg).includes('synthetic-cookie'))
  assert.equal(cfg.ext[id].instances[0].config.selfId, '42')
  assert.ok(!JSON.stringify(status).includes('synthetic-cookie'))
  assert.ok(!JSON.stringify(await routes.get('/panel/adapters')()).includes('synthetic-cookie'))
  assert.equal((await invoke('/panel/connect/remove', { instance: status.instance })).ok, true)
  assert.equal(readSession(file), 'synthetic-cookie')
})

test('扫码授权回调直接启动 AppID 实例，人格可并行保存，只有上线后才签发绑定码', async (t) => {
  const { listPersonas } = await import('../../src/persona/personas.ts')
  const { normalize } = await import('../../src/core/config/index.ts')
  const id = 'adapter-qq-official'
  const started = []
  const ready = new Map()
  const def = {
    id,
    kind: 'adapter',
    platforms: ['qq'],
    reusable: true,
    config: Schema.object({
      appId: Schema.string().required(),
      clientSecret: Schema.string().required().role('secret'),
    }),
    apply(ctx, settings) {
      started.push([ctx.instanceId, settings.appId])
      ready.set(ctx.instanceId, false)
    },
  }
  const f = fixture(t, {}, [def])
  let cfg = normalize({ enabled: true })
  f.setConfig(cfg)
  await f.modules.boot()
  let sync
  const sessions = []
  const qqScans = qqScanSessions((callbacks, options) => sessions.push({ callbacks, options }))
  t.after(() => qqScans.dispose())
  const routes = new Map()
  registerConnectionRoutes({
    qqScans,
    pairing: { issue: () => ({ code: '123456' }) },
    http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
    mods: f.modules,
    adapterRegistry: {
      connections: () =>
        Array.from(ready, ([instance, online]) => ({
          instance,
          id: instance,
          selfId: online ? 'long-openid' : '',
          platform: 'qq',
          status: online ? 'online' : 'connecting',
        })),
    },
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
      f.setConfig(cfg)
      sync = f.modules.sync()
    },
  })
  const call = (path, body) => routes.get(path)({ method: 'POST', body })
  const requestId = '1'.repeat(32)
  const scan = (action, ticket) => call('/panel/qq-official/scan', { action, ticket, requestId })
  const { ticket: old } = await scan('start')
  const { ticket } = await scan('start')
  assert.equal(sessions[0].options.signal.aborted, true)
  const credential = [{ appId: '102131053', appSecret: 'test-secret', userOpenid: 'scanner' }]
  sessions[0].callbacks.onSuccess(credential)
  assert.equal((await scan('status', old)).phase, 'expired')
  const body = {
    newAccount: true,
    adapterId: id,
    platform: 'qq',
    persona: listPersonas()[0].id,
    requestId,
    scanTicket: ticket,
  }
  assert.equal((await call('/panel/connect', body)).ok, false)
  sessions[1].callbacks.onSuccess(credential)
  await new Promise((resolve) => setImmediate(resolve))
  await sync
  const state = await scan('status', ticket)
  assert.equal(state.phase, 'authorized')
  const instanceKey = state.instance
  assert.match(instanceKey, /^adapter-qq-official@[0-9a-f-]{36}$/)
  assert.equal(state.appId, '102131053')
  assert.equal(state.instance, instanceKey)
  assert.equal(state.connection, 'connecting')
  assert.deepEqual(started, [[instanceKey, '102131053']])
  assert.equal(
    cfg.persona.bindings.some((b) => b.botId === instanceKey),
    false,
  )
  assert.ok(!JSON.stringify(state).includes('test-secret'))
  assert.equal((await call('/panel/connect', { ...body, requestId: '2'.repeat(32) })).ok, false)
  assert.equal(qqScans.credentials(ticket, requestId), undefined)
  assert.equal(cfg.ext[id].instances[0].config.clientSecret, 'test-secret')
  await scan('cancel', ticket)
  const persona = { ...body, phase: 'persona', instanceKey }
  delete persona.scanTicket
  assert.equal((await call('/panel/connect', persona)).instance, instanceKey)
  await sync
  assert.equal((await call('/panel/connect', persona)).instance, instanceKey)
  assert.equal(cfg.persona.bindings.find((b) => b.botId === instanceKey)?.persona, body.persona)
  assert.equal(started.length, 1)
  const owner = { instance: instanceKey, platform: 'qq', botId: instanceKey, selfId: 'long-openid' }
  assert.equal((await call('/panel/connect/owner', owner)).ok, false)
  ready.set(instanceKey, true)
  assert.equal((await call('/panel/connect/owner', owner)).code, '123456')
  assert.deepEqual(cfg.owners, [])
  assert.equal((await call('/panel/connections', {})).connections[0].appId, '102131053')
  const duplicate = await call('/panel/connect', {
    ...body,
    scanTicket: undefined,
    requestId: '3'.repeat(32),
    settings: { appId: '102131053', clientSecret: 'new-secret' },
  })
  assert.equal(duplicate.ok, true)
  assert.notEqual(duplicate.instance, instanceKey)
  assert.equal(cfg.ext[id].instances.length, 2)
  await sync
})

test('reusable 插件：ext.<id>.instances 里的每个实例各跑一遍 apply', async (t) => {
  const f = fixture(t)
  await f.modules.boot()

  const key = '__aurabot_instances_' + randomUUID()
  const s = state(t, f.modules, key)
  f.write('multi', multiModuleSource(key))
  f.setExt({
    multi: { enabled: true, tag: 'base', instances: [{ id: 'second', config: { tag: 'two' } }] },
  })

  await f.modules.sync()

  assert.deepEqual(
    s.get().runs.map((run) => run.tag),
    ['base', 'two'],
    '主实例 + 一个额外实例都要启动',
  )
  assert.deepEqual(f.modules.instances('multi'), ['second'])

  assert.deepEqual([...new Set(s.get().runs.map((run) => run.id))], ['multi'])

  assert.notEqual(s.get().runs[0].dir, s.get().runs[1].dir)

  assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/who'), true)
  assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/second/who'), true)

  const second = (f.modules.status().find((m) => m.id === 'multi') || {}).instances || []
  assert.equal(second.length, 1)
  assert.equal(second[0].id, 'second')
  assert.equal(second[0].running, 'user')
})

test('改实例配置 → 只重启那个实例；删实例 → 停掉它', async (t) => {
  const f = fixture(t)
  await f.modules.boot()

  const key = '__aurabot_instances_' + randomUUID()
  const s = state(t, f.modules, key)
  f.write('multi', multiModuleSource(key))
  f.setExt({
    multi: {
      enabled: true,
      tag: 'base',
      instances: [
        { id: 'second', config: { tag: 'two' } },
        { id: 'third', config: { tag: 'three' } },
      ],
    },
  })
  await f.modules.sync()
  assert.deepEqual(
    s.get().runs.map((run) => run.tag),
    ['base', 'two', 'three'],
  )
  const disposedBefore = s.get().disposed
  const startedBefore = s.get().runs.length

  f.setExt({
    multi: {
      ...f.config().ext.multi,
      instances: [
        { id: 'second', config: { tag: 'two-changed' } },
        { id: 'third', config: { tag: 'three' } },
      ],
    },
  })
  await f.modules.sync()

  assert.deepEqual(
    s
      .get()
      .runs.slice(startedBefore)
      .map((run) => run.tag),
    ['two-changed'],
  )
  assert.deepEqual(f.modules.instances('multi').sort(), ['second', 'third'])
  assert.ok(s.get().disposed > disposedBefore, '改配置要真的卸掉旧实例')

  f.setExt({
    multi: {
      ...f.config().ext.multi,
      instances: [{ id: 'second', config: { tag: 'two-changed' } }],
    },
  })
  await f.modules.sync()
  assert.deepEqual(f.modules.instances('multi'), ['second'])
  assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/third/who'), false)
})

test('没声明 reusable 的插件：配置里写了 instances 也不起额外实例', async (t) => {
  const f = fixture(t)
  await f.modules.boot()

  const key = '__aurabot_instances_' + randomUUID()
  const s = state(t, f.modules, key)
  f.write('multi', multiModuleSource(key, { reusable: false }))
  f.setExt({
    multi: { enabled: true, tag: 'base', instances: [{ id: 'second', config: { tag: 'two' } }] },
  })

  await f.modules.sync()

  assert.deepEqual(
    s.get().runs.map((run) => run.tag),
    ['base'],
  )
  assert.deepEqual(f.modules.instances('multi'), [])
  assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/second/who'), false)
})

test('实例名写坏了（重复 / 非法）：忽略脏数据，主实例照常跑', async (t) => {
  const f = fixture(t)
  await f.modules.boot()

  const key = '__aurabot_instances_' + randomUUID()
  const s = state(t, f.modules, key)
  f.write('multi', multiModuleSource(key))
  f.setExt({
    multi: {
      enabled: true,
      tag: 'base',
      instances: [
        { id: 'ok', config: { tag: 'ok' } },
        { id: 'ok', config: { tag: 'dup' } },
        { id: 'bad name', config: { tag: 'bad' } },
        null,
        { config: { tag: 'nameless' } },
      ],
    },
  })

  await f.modules.sync()

  assert.deepEqual(
    s.get().runs.map((run) => run.tag),
    ['base', 'ok'],
  )
  assert.deepEqual(f.modules.instances('multi'), ['ok'])
})

test('Schema 统一启动、热读、面板与实例更新，保留继承关系', async (t) => {
  const sessions = new Map()
  const plugin = {
    id: 'sample',
    reusable: true,
    config: Schema.object({
      options: Schema.object({ limit: Schema.natural().min(1), delay: Schema.natural() }),
      token: Schema.string().role('secret'),
    }),
    apply(ctx, config) {
      sessions.set(ctx.instanceId, { ctx, config })
    },
  }
  const f = fixture(
    t,
    {
      sample: {
        options: { limit: '2', delay: '5' },
        token: 'main',
        instances: [{ id: 'two', config: {} }],
      },
    },
    [plugin],
  )
  await f.modules.boot()
  const { ctx: main, config } = sessions.get('sample')
  const { ctx: two } = sessions.get('sample@two')
  assert.deepEqual(config, main.config)
  assert.equal(config.options.limit, 2)
  assert.equal(two.config.token, '')
  config.options.limit = 100
  assert.equal(main.config.options.limit, 2)
  two.updateConfig((current) => ({ options: { delay: String(current.options.delay + 1) } }))
  assert.deepEqual(f.config().ext.sample.instances[0].config, { options: { delay: 6 } })
  main.updateConfig({ options: { limit: '8' } })
  assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
  const before = structuredClone(f.config().ext)
  assert.throws(() => two.updateConfig({ token: 'other', options: { limit: 0 } }), /limit/)
  assert.deepEqual(f.config().ext, before)
  const invalid = structuredClone(before)
  invalid.sample.instances[0].config.options.delay = 'bad'
  assert.throws(() => f.modules.normalizeSettings(before, invalid, { sample: {} }), /delay/)
  const valid = structuredClone(before)
  valid.sample.instances[0].config.options.delay = '7'
  f.modules.normalizeSettings(before, valid, { sample: {} })
  assert.deepEqual(valid.sample.instances[0].config, { options: { delay: 7 } })
  f.setExt(invalid)
  assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
  assert.deepEqual(two.config.options, { limit: 8, delay: 6 })
  assert.equal(f.warnings.filter((w) => w.includes('delay')).length, 1)
  f.setExt(valid)
  assert.equal(two.config.options.delay, 7)
})

test('必需服务按实例启停，冲突插件等待原提供者退出', async (t) => {
  const providers = ['original', 'replacement'].map((id) => ({
    id,
    apply(ctx) {
      ctx.provide('translator', { id })
      return { id }
    },
  }))
  const events = []
  const app = {
    id: 'consumer',
    inject: ['translator'],
    apply(ctx) {
      const { id } = ctx.require('translator')
      events.push('start:' + id)
      ctx.on('dispose', () => events.push('stop:' + id))
      return { id }
    },
  }
  const f = fixture(t, {}, [app, ...providers])
  await f.modules.boot()
  assert.equal(f.modules.use('consumer').id, 'original')
  assert.match(
    f.modules.status().find((m) => m.id === 'replacement').error,
    /original.*replacement/,
  )
  f.config().modules.original = { enabled: false }
  f.modules.stop('original')
  assert.equal(f.modules.has('consumer'), false)
  assert.match(f.modules.status().find((m) => m.id === 'consumer').error, /translator/)
  await f.modules.sync()
  assert.equal(f.modules.use('consumer').id, 'replacement')
  assert.deepEqual(events, ['start:original', 'stop:original', 'start:replacement'])
  f.config().modules.replacement = { enabled: false }
  await f.modules.sync()
  assert.equal(f.modules.services.has('translator'), false)
  assert.equal(f.modules.has('consumer'), false)
})

test('复用适配器复制所选账号的参数；新实例停用且不返回连接凭据', async () => {
  const routes = new Map()
  const id = 'adapter-test'
  const source = { endpoint: 'local-second', token: 'fixture-second' }
  const def = {
    id,
    kind: 'adapter',
    reusable: true,
    defaults: {},
    settings: [
      { key: 'endpoint', type: 'string' },
      { key: 'token', type: 'password' },
    ],
  }
  const range = { mode: 'allow', channels: ['777'], private: false }
  let cfg = {
    adapterRanges: { [id + '@second']: range },
    ext: {
      [id]: {
        endpoint: 'local-first',
        token: 'fixture-first',
        instances: [{ id: 'second', enabled: true, config: source }],
      },
    },
  }
  registerModuleRoutes({
    http: { route: (key, fn) => routes.set(key, fn), readBody: (req) => req.body },
    mods: { status: () => [def] },
    getConfig: () => cfg,
    setConfig: (value) => {
      cfg = value
    },
  })
  const copy = (instance) =>
    routes.get('/modules/instance/copy')({ method: 'POST', body: { id, instance } })
  const result = await copy('second')
  assert.deepEqual(Object.keys(result).sort(), ['instance', 'ok'])
  const row = cfg.ext[id].instances.find((item) => item.id === result.instance)
  assert.equal(row.enabled, false)
  assert.deepEqual(row.config, source)
  assert.match(row.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(cfg.modules[id].instanceBotIds, [id + '@' + row.id])
  const copyRange = cfg.adapterRanges[id + '@' + row.id]
  assert.deepEqual(copyRange, range)
  copyRange.channels.push('888')
  assert.deepEqual(range.channels, ['777'])
  row.config.endpoint = 'changed'
  assert.equal(source.endpoint, 'local-second')
  assert.equal((await copy('missing')).ok, false)
  def.reusable = false
  assert.equal((await copy('second')).ok, false)
  assert.equal(cfg.ext[id].instances.length, 2)
})

test('聊天与后台思考按目标机器人选模型，同号会话可通过房间键找到实例', async () => {
  const { createSessionModels } = await import('../../packages/modules/chat/session/models.ts')
  const selection = (model) => ({ provider: 'fixture', model })
  const config = {
    model: selection('global'),
    chatModels: {
      bots: {
        '["qq","first","bot-a"]': selection('one'),
        '["qq","second","bot-b"]': selection('two'),
      },
    },
  }
  const { targetModel } = createSessionModels({
    dsh: {},
    getConfig: () => config,
    resolveBot: (id, platform) => ({ id, platform, selfId: id === 'first' ? 'bot-a' : 'bot-b' }),
  })
  assert.equal(
    targetModel({ chatId: 'private:42#qq/first', kind: 'private', userId: '42' }).model,
    'one',
  )
  const target = { platform: 'qq', botId: 'second', type: 'private', id: '42' }
  const thinking = { kind: 'system', chatId: 'system:job', roomTarget: target }
  assert.equal(targetModel(thinking).model, 'two')
  config.chatModels.privates = { 42: selection('person') }
  assert.equal(targetModel(thinking).model, 'person')
})

test('适配器切换登录账号后独立选择模型', () => {
  const chat = { kind: 'private', platform: 'qq', botId: 'satori', selfId: '100' }
  const config = {
    chatModels: { bots: { '["qq","satori","100"]': { provider: 'p', model: 'a' } } },
  }
  assert.equal(resolveChatModel(config, chat)?.model, 'a')
  assert.equal(resolveChatModel(config, { ...chat, selfId: '101' }), null)
})

test('重载撤销旧实例的等待并重新注册声明式工具', async (t) => {
  const { Pipeline } = await import('../../src/core/pipeline/index.ts')
  const { Session } = await import('../../src/core/pipeline/session.ts')
  const pipeline = new Pipeline()
  const f = fixture(t, {}, [], { pipeline })
  f.write(
    'weather',
    `
    import { defineTool, Schema } from 'aurabot'
    export const inject = ['tools']
    export function apply(ctx) {
      ctx.tools.define(defineTool({
        name: 'weather_forecast', description: '天气',
        args: Schema.object({ city: Schema.string().required(), days: Schema.number().default(3) }),
        run: ({ city, days }) => city + days,
      }))
      ctx.command('picture').action(async ({ session }) => {
        const reply = await session.prompt(60000, { question: '请发图', elements: true })
        if (reply) await session.send(reply[0].type)
      })
    }`,
  )
  await f.modules.boot()
  const [tool] = f.modules.buildTools({})
  assert.deepEqual(tool.parameters.required, ['city'])
  assert.equal(await tool.execute({ city: '上海' }), '上海3')
  assert.equal((await tool.execute({})).ok, false)

  const sent = []
  const bot = {
    id: 'bot',
    selfId: 'test',
    platform: 'sandbox',
    sendPrivateMessage: async (_, value) => {
      sent.push(value)
      return 'ok'
    },
  }
  const message = (content, elements) =>
    new Session({ bot, userId: 'a', channelId: 'a', type: 'private', content, elements, pipeline })
  await pipeline.dispatch(message('/picture'))
  assert.deepEqual(sent, ['请发图'])
  await f.modules.reload('weather')
  assert.equal(f.modules.buildTools({}).length, 1)
  await pipeline.dispatch(message('', [{ type: 'image', attrs: { url: 'first' } }]))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(sent, ['请发图'])
  await pipeline.dispatch(message('/picture'))
  await pipeline.dispatch(message('', [{ type: 'image', attrs: { url: 'second' } }]))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(sent, ['请发图', '请发图', 'image'])
})

test('停用调用方会取消它的 FFmpeg 任务，保留其他实例的任务', async (t) => {
  const jobs = []
  const service = {
    path: () => 'ffmpeg',
    run: (_, { signal }) => {
      jobs.push(signal)
      return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    },
  }
  const provider = {
    id: 'media-probe',
    name: 'media-probe',
    apply(ctx) {
      ctx.provide('ffmpeg', service)
    },
  }
  const f = fixture(t, {}, [provider])
  for (const id of ['first-job', 'second-job'])
    f.write(
      id,
      "export const inject = ['ffmpeg']; export function apply(ctx) { void ctx.ffmpeg.run(['-version']).catch(e => { if (e.name !== 'AbortError') throw e }) }",
    )
  await f.modules.boot()
  assert.equal(jobs.length, 2)
  await f.modules.reload('first-job')
  assert.equal(jobs.length, 3)
  assert.equal(jobs.filter((signal) => signal.aborted).length, 1)
  f.modules.dispose()
  assert.ok(jobs.every((signal) => signal.aborted))
})

test('实例重载隔离作用域、清掉延时回调并拒绝旧异步结果', async (t) => {
  const instances = []
  let ticks = 0,
    cleanups = 0
  const f = fixture(t, {}, [
    {
      id: 'scope-probe',
      name: 'scope-probe',
      apply(ctx) {
        instances.push(ctx)
        ctx.setTimeout(() => ticks++, 80)
        ctx.on('dispose', () => {
          cleanups++
        })
      },
    },
  ])
  await f.modules.boot()
  const [old] = instances
  assert.equal(old.private().scope, old.scope)
  let finish
  const pending = old.scope.run(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await f.modules.reload('scope-probe')
  assert.equal(old.scope.isActive, false)
  assert.equal(instances[1].scope.isActive, true)
  assert.equal(cleanups, 1)
  finish('late')
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(
    old.scope.run(() => {
      throw Error('不应执行')
    }),
    { name: 'AbortError' },
  )
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(ticks, 1)
  f.modules.dispose()
  assert.equal(cleanups, 2)
  assert.equal(instances[1].scope.isActive, false)
})

test('浏览器启动同时绑定调用插件和单次操作的取消信号', async (t) => {
  const signals = []
  const instances = []
  const browser = {
    launch: async ({ signal }) => {
      signals.push(signal)
      return {}
    },
  }
  const f = fixture(t, {}, [
    {
      id: 'browser-probe',
      name: '浏览器',
      apply(ctx) {
        ctx.provide('puppeteer', browser)
      },
    },
    {
      id: 'page-probe',
      name: '浏览器调用方',
      inject: ['puppeteer'],
      apply(ctx) {
        instances.push(ctx)
      },
    },
  ])
  await f.modules.boot()
  const client = instances[0].puppeteer
  const operation = new AbortController()
  await client.launch({ signal: operation.signal })
  await client.launch()
  operation.abort()
  assert.equal(signals[0].aborted, true)
  assert.equal(signals[1].aborted, false)
  await f.modules.reload('page-probe')
  assert.equal(signals[1].aborted, true)
  await assert.rejects(client.launch(), { name: 'AbortError' })
  await instances[1].puppeteer.launch()
  assert.equal(signals.length, 3)
  assert.equal(signals[2].aborted, false)
})

test('24 个前端入口并发注册，公布各自服务的端口，替换、冲突与卸载会释放监听', async (t) => {
  const contexts = {}
  const ids = Array.from({ length: 24 }, (_, index) => 'pages-' + index)
  const f = fixture(
    t,
    {},
    ids.map((id) => ({
      id,
      apply(ctx) {
        contexts[id] = ctx
      },
    })),
  )
  f.config().consoleNetwork = { host: '0.0.0.0', portStart: 8777, portEnd: 8797 }
  await f.modules.boot()
  const servers = []
  function options(index) {
    return {
      name: '页面 ' + index,
      path: '/page-' + index,
      entry: '/app/',
      localOnly: index % 2 === 0,
      createServer() {
        const server = createServer((req, res) => res.end(index + ' ' + req.url))
        servers.push(server)
        return server
      },
    }
  }
  const urls = await Promise.all(ids.map((id, index) => contexts[id].page(options(index))))
  assert.equal(new Set(urls.map((page) => new URL(page.url).port)).size, 24)
  const rows = f.modules.pages()
  await Promise.all(
    urls.map(async (page, index) => {
      const row = rows.find((row) => row.path === '/page-' + index)
      assert.equal(row.url, page.url)
      assert.equal(row.followConsoleNetwork, false)
      const request = new URL(page.url)
      assert.equal(request.hostname, '127.0.0.1')
      request.hostname = '127.0.0.1'
      assert.equal(await (await fetch(request)).text(), index + ' /app/')
    }),
  )
  const before = servers.length
  await assert.rejects(contexts[ids[1]].page(options(0)), /已经被/)
  assert.ok(servers.slice(before).every((server) => !server.listening))
  const replacement = await contexts[ids[0]].page(options(0))
  urls[0].dispose()
  assert.ok(f.modules.pages().some((row) => row.url === replacement.url))
  replacement.dispose()
  assert.equal(f.modules.pages().length, 23)
  for (const id of ids) f.config().modules[id].enabled = false
  await f.modules.sync()
  assert.equal(f.modules.pages().length, 0)
  assert.ok(servers.every((server) => !server.listening))
})
