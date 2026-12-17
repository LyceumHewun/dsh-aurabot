import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize } from '../../src/core/config/index.ts'
import { createTasks } from '../../packages/modules/chat/subagent/tasks.ts'
import { access, mainTool, childGuard } from '../../packages/modules/chat/subagent/policy.ts'

const room = 'group:123#qq/adapter-onebot'
const owner = '10001'
const scope = { platform: 'qq', botId: 'adapter-onebot' }
const tick = async (t, ms = 0) => {
  t.mock.timers.tick(ms)
  for (let i = 0; i < 5; i++) await new Promise(setImmediate)
}
const success = { stopReason: 'completed', output: [
  { type: 'reasoning', text: '内部推理' }, { type: 'text', text: 'receipt42' },
] }
function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aura-queue-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cfg = normalize({ enabled: true,
    inboundAccess: { groups: [{ platform: 'qq', id: '123' }] },
    workspaceDir: join(root, 'work'), owners: [{ platform: 'qq', userId: owner }],
    group: { ownerTools: 'owner' }, delegatedTaskMinutes: 1 })
  const calls = [], notices = [], interrupts = [], files = []
  const ctx = { room, user: owner, rank: 5, parent: { id: 'main' }, sid: 'main' }
  const bot = { platform: 'qq', id: scope.botId, selfId: '888', status: 'online' }
  const deps = {
    scope, botOf: () => bot, getConfig: () => cfg, log: { warn() {} },
    buildTools: options.buildTools,
    rankOf: () => ctx.rank, current: () => !options.reset,
    sendFile: async (...args) => { files.push(args); return true },
    dsh: { subagents: {
      getProvider: () => ({ continuable: !options.unsupported }),
      startActivation: async spec => {
        if (options.startFailure) throw Error('startup failed')
        const result = Promise.withResolvers()
        const row = { spec, result, disposed: 0 }
        calls.push(row)
        if (options.open) await options.open.promise
        return { childId: spec.childId, result: result.promise,
          dispose: async () => { row.disposed++; if (options.hang) await new Promise(() => {}) } }
      },
      interrupt(id) { interrupts.push(id) },
    } },
    wake: async (room, text, review) => {
      if (options.busy) return { reason: 'busy' }
      review.claim()
      notices.push({ room, text, id: review.id })
      return { ok: true }
    },
  }
  let tasks = createTasks(deps)
  t.after(() => {
    tasks.dispose()
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })
  const run = (action, args = {}) => tasks.tool(() => ctx).execute({ action, ...args })
  const start = async (args = {}) => {
    const count = calls.length
    const res = await run('start', { goal: '计算', ...args })
    assert.equal(res.ok, true, res.message)
    await t.waitFor(() => assert.ok(calls.length > count || tasks.review(res.id).state === 'failed'))
    await tick(t)
    return res.id
  }
  return { ctx, cfg, bot, run, calls, notices, start, files, interrupts, get tasks() { return tasks },
    restart() { tasks.dispose(); tasks = createTasks(deps) } }
}

test('工具分层，四级必须另开授权，普通用户不能派本机操作', t => {
  const { cfg } = setup(t)
  assert.equal(access(cfg, room, owner, 5), 'host')
  assert.equal(access(cfg, room, 'other', 4), 'workspace')
  cfg.delegateAdminHost = true
  cfg.group.ownerTools = 'members'
  assert.equal(access(cfg, room, 'other', 4), 'host')
  assert.equal(access(cfg, room, 'other', 3), 'workspace')
  cfg.permissions.level4 = cfg.permissions.level4.filter(k => k !== 'localWrite')
  assert.equal(access(cfg, room, 'other', 4), 'workspace')
  cfg.forceDelegation = false
  cfg.longTasks = false
  assert.equal(access(cfg, room, owner, 5), 'host')
  for (const name of ['bash', 'pwsh', 'run_code', 'subagent', 'aura-tool-edit_local_text', 'aura-tool-browser_click'])
    assert.equal(mainTool(name), false)
  assert.ok(mainTool('aura-tool-task'))
})

test('主会话忙时等候，验收、返工与自动返工上限', async t => {
  const options = { busy: true }
  const s = setup(t, options)
  const id = await s.start()
  const child = s.calls[0].spec.childId
  assert.ok(childGuard(child).allow('pwsh'))
  assert.equal(childGuard(child).allow('subagent'), false)
  assert.match((await s.run('status')).message, /pwsh/)
  s.calls[0].result.resolve(success)
  await tick(t)
  await tick(t, 100)
  assert.equal(s.notices.length, 0)
  options.busy = false
  await tick(t, 1600)
  assert.equal(s.notices.length, 1)
  assert.match(s.notices[0].text, /receipt42/)
  assert.doesNotMatch(s.notices[0].text, /内部推理/)
  s.ctx.review = id
  const redo = await s.run('rework', { id, goal: '重新验证' })
  assert.ok(redo.ok)
  await t.waitFor(() => assert.ok(s.calls.length === 2))
  assert.notEqual(s.calls[1].spec.childId, child)
  s.calls[1].result.resolve(success)
  await tick(t)
  s.ctx.review = redo.id
  assert.equal((await s.run('rework', { id: redo.id, goal: '再改' })).ok, false)
  assert.ok((await s.run('accept', { id: redo.id })).ok)
  assert.ok(s.tasks.review(redo.id).accepted)
})

test('同群其他人、不同会话、歧义取消及迟到成功不能误改终态', async t => {
  const s = setup(t)
  const id = await s.start()
  assert.equal(s.tasks.cancelText(room, 'other', '算了吧，不做了'), undefined)
  assert.equal(s.tasks.cancelText(room + '2', owner, '算了吧，不做了'), undefined)
  const second = await s.start()
  assert.equal(s.tasks.cancelText(room, owner, '算了吧 不做了'), 'clarify')
  s.ctx.user = 'other'
  assert.equal((await s.run('cancel', { id })).ok, false)
  s.ctx.user = owner
  assert.ok((await s.run('cancel', { id })).ok)
  assert.equal(s.tasks.cancelText(room, owner, '算了吧 不做了'), 'cancelled')
  s.calls[0].result.resolve(success)
  await tick(t, 100)
  await tick(t, 2000)
  assert.equal(s.tasks.review(second).state, 'cancelled')
  assert.equal(s.tasks.review(id).state, 'cancelled')
  assert.equal(s.notices.length, 2)
  assert.equal(s.calls[0].disposed, 1)
})

test('指定编号只取消该项，陌生编号和引用短语不影响唯一剩余任务', async t => {
  const s = setup(t)
  const a = await s.start()
  const b = await s.start()
  assert.equal(s.tasks.cancelText(room, owner, '取消任务 ' + b), 'cancelled')
  assert.equal(s.tasks.cancelText(room, owner, '取消任务 ' + b), undefined)
  assert.equal(s.tasks.cancelText(room, owner, '他说不做了'), undefined)
  assert.equal(s.tasks.review(b).state, 'cancelled')
  assert.equal(s.tasks.review(a).state, 'running')
})

test('超时释放挂起时再次中断，主会话只接收一次通知', async t => {
  const s = setup(t, { hang: true })
  const id = await s.start()
  await tick(t, 60000)
  await tick(t, 100)
  await tick(t, 5000)
  assert.equal(s.tasks.review(id).state, 'timeout')
  assert.equal(s.notices.length, 1)
  assert.equal(s.interrupts.length, 2)
  assert.equal(childGuard(s.calls[0].spec.childId).allow('pwsh'), false)
  assert.match((await s.run('status')).message, /未确认退出/)
})

test('启动失败、模型拒绝和重启中断都回报，不重跑', async t => {
  const options = { startFailure: true }
  const s = setup(t, options)
  const a = await s.start()
  await tick(t, 100)
  options.startFailure = false
  const b = await s.start()
  s.calls[0].result.resolve({ ...success, stopReason: 'refusal' })
  await tick(t)
  await tick(t, 100)
  const c = await s.start()
  s.restart()
  await tick(t, 1600)
  assert.deepEqual([a, b, c].map(id => s.tasks.review(id).state), ['failed', 'failed', 'interrupted'])
  assert.equal(s.notices.length, 3)
  assert.equal(s.calls.length, 2)
  s.restart()
  await tick(t, 2000)
  assert.equal(s.notices.length, 3)
})

test('普通用户仅能在工作区新建文件，重置会话后禁止回传', async t => {
  const options = {}
  const s = setup(t, options)
  s.ctx.rank = 1
  s.ctx.user = 'member'
  assert.equal((await s.run('start', { goal: '写', filename: '../private.txt' })).ok, false)
  await s.start({ filename: '测试.txt' })
  assert.equal(childGuard(s.calls[0].spec.childId).allow('read'), false)
  assert.equal(s.calls[0].spec.agentPreset, 'aurabot-social')
  s.calls[0].result.resolve(success)
  await t.waitFor(() => assert.ok(s.files.length === 1))
  assert.equal(readFileSync(s.files[0][1], 'utf8'), 'receipt42')
  options.reset = true
  await tick(t, 100)
  assert.equal(s.notices.length, 0)
})

test('启动卡住也能取消，迟到的执行句柄必须释放', async t => {
  const open = Promise.withResolvers()
  const s = setup(t, { open })
  const id = await s.start()
  const guard = childGuard(s.calls[0].spec.childId)
  assert.ok((await s.run('cancel', { id })).ok)
  await tick(t, 150)
  assert.equal(guard.prepare({}), false)
  assert.equal(s.notices.length, 1)
  open.resolve()
  await tick(t)
  assert.equal(s.calls[0].disposed, 1)
  assert.equal(s.tasks.review(id).state, 'cancelled')
})

test('浏览器绑定独立子会话，收回权限后禁止继续操作，重置清理原任务', async t => {
  const registered = []
  const s = setup(t, { buildTools: where => {
    assert.equal(where.task, true)
    assert.notEqual(where.sessionId, 'main')
    return [{ name: 'aura-tool-browser_open' }, { name: 'aura-tool-send_message' }]
  } })
  const id = await s.start()
  const child = childGuard(s.calls[0].spec.childId)
  const agent = { ctx: { tools: { register: tool => {
    registered.push(tool.name)
    return () => registered.pop()
  } } } }
  assert.ok(child.prepare(agent))
  assert.ok(child.prepare(agent))
  assert.deepEqual(registered, ['aura-tool-browser_open'])
  s.cfg.group.ownerTools = 'off'
  assert.equal(child.allow('pwsh'), false)
  assert.equal(child.prepare(agent), false)
  s.tasks.forget('main')
  await tick(t, 100)
  assert.equal(s.tasks.review(id), undefined)
  assert.equal(s.calls[0].disposed, 1)
  assert.deepEqual(registered, [])
  assert.deepEqual(s.notices, [])
})

test('宿主不支持子会话时明确拒绝，不改用前台工具', async t => {
  const s = setup(t, { unsupported: true })
  const r = await s.run('start', { goal: '跑脚本' })
  assert.equal(r.ok, false)
  assert.match(r.message, /宿主不支持独立子会话/)
  assert.equal(s.calls.length, 0)
})

test('仅原发起人可定向补充要求，取消后恢复使用独立子会话核对上次产物', async t => {
  const s = setup(t)
  const id = await s.start()
  const messages = []
  const child = childGuard(s.calls[0].spec.childId)
  assert.ok(child.prepare({ steer: m => messages.push(m) }))
  assert.ok(child.allow('pwsh'))
  s.ctx.user = '旁人'
  assert.equal((await s.run('steer', { id, goal: '无关消息' })).ok, false)
  s.ctx.user = owner
  assert.ok((await s.run('steer', { id, goal: '保留两位小数' })).ok)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].content[0].text, '发起人补充：保留两位小数')
  assert.ok((await s.run('cancel', { id })).ok)
  await tick(t)
  assert.equal((await s.run('steer', { id, goal: '迟到消息' })).ok, false)
  s.ctx.review = id
  assert.equal((await s.run('resume', { id })).ok, false)
  delete s.ctx.review
  const next = await s.run('resume', { id })
  assert.ok(next.ok, next.message)
  await t.waitFor(() => assert.equal(s.calls.length, 2))
  assert.notEqual(s.calls[1].spec.childId, s.calls[0].spec.childId)
  assert.notEqual(s.calls[1].spec.cwd, s.calls[0].spec.cwd)
  const text = s.calls[1].spec.prompt[0].text
  assert.match(text, /保留两位小数/)
  assert.match(text, /先核实.*pwsh/s)
  assert.ok(text.includes(JSON.stringify(s.calls[0].spec.cwd)))
  assert.doesNotMatch(text, /无关消息|迟到消息/)
  assert.equal((await s.run('retry', { id })).ok, false)
})

test('启动失败后允许手动重试，重启不自动重跑，原权限失效禁止恢复', async t => {
  const options = { startFailure: true }
  const s = setup(t, options)
  const id = await s.start()
  options.startFailure = false
  const r = await s.run('retry', { id })
  assert.ok(r.ok, r.message)
  await t.waitFor(() => assert.equal(s.calls.length, 1))
  await tick(t)
  assert.doesNotMatch(s.calls[0].spec.prompt[0].text, /从上次任务继续/)
  s.restart()
  await tick(t, 1600)
  assert.equal(s.calls.length, 1)
  s.ctx.rank = 1
  assert.equal((await s.run('resume', { id: r.id })).ok, false)
  s.ctx.rank = 5
  assert.ok((await s.run('resume', { id: r.id })).ok)
  await t.waitFor(() => assert.equal(s.calls.length, 2))
})
