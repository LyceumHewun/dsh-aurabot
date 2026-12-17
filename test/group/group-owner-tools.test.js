import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  canUseHostTools,
  groupOwnerTools,
  HOST_SAFE_TOOLS,
  isHostTool,
  levelFor,
  presetFor,
  sessionPresetFor,
} from '../../src/chat/policy/rules/access.ts'
import { normalize, DEFAULTS } from '../../src/core/config/index.ts'
import { rulesText } from '../../src/persona/personas.ts'
import { readClientSource } from '../helpers/client-source.js'

import { hubSource } from '../helpers/hub-source.js'
const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')
const GROUP = {
  kind: 'group',
  chatId: 'group:100200300#qq/adapter-onebot',
  groupId: '100200300',
  userId: '100200300',
}
const OTHER_GROUP = {
  kind: 'group',
  chatId: 'group:200300400#qq/adapter-onebot',
  groupId: '200300400',
}
const cfgWith = (group) =>
  normalize({
    owners: [{ platform: 'qq', userId: '10001' }],
    allow: { groups: ['100200300', '200300400'] },
    group,
  })

test('groupOwnerTools：默认仅管理员，群聊才有效，私聊一律 off', () => {
  assert.equal(groupOwnerTools(normalize({}), GROUP), 'owner')
  assert.equal(groupOwnerTools(cfgWith({ ownerTools: 'owner' }), GROUP), 'owner')
  assert.equal(groupOwnerTools(cfgWith({ ownerTools: 'members' }), GROUP), 'members')
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'all' }), GROUP),
    'off',
    'all 模式已移除，写 all 一律按 off',
  )
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'owner' }), { kind: 'private', userId: '10001' }),
    'off',
  )
  assert.equal(
    groupOwnerTools(cfgWith({ ownerTools: 'owner' }), { kind: 'system', system: 'autotelic' }),
    'off',
  )
})

test('groupOwnerTools：ownerToolsGroups 非空时只对列出的群生效', () => {
  const cfg = cfgWith({ ownerTools: 'owner', ownerToolsGroups: ['100200300'] })
  assert.equal(groupOwnerTools(cfg, GROUP), 'owner')
  assert.equal(groupOwnerTools(cfg, OTHER_GROUP), 'off')
  const all = cfgWith({ ownerTools: 'all', ownerToolsGroups: [] })
  assert.equal(groupOwnerTools(all, OTHER_GROUP), 'off', 'all 模式已移除')
})

test('levelFor：开了本机工具的群给 group-full，其余群仍旧 social', () => {
  assert.equal(levelFor(cfgWith({ ownerTools: 'owner' }), GROUP), 'group-full')
  assert.equal(levelFor(cfgWith({ ownerTools: 'all' }), GROUP), 'social', 'all 不再抬档')
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }] }), GROUP),
    'group-full',
  )
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerLevel: 'full' }), {
      kind: 'private',
      userId: '10001',
    }),
    'full',
  )
  assert.equal(
    levelFor(normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerLevel: 'full' }), {
      kind: 'private',
      userId: '20002',
    }),
    'social',
  )
})

test('presetFor：group-full 走专用 preset，不能落到 private', () => {
  assert.equal(presetFor('group-full', normalize({})), 'aurabot-group-owner')
  assert.equal(presetFor('social', normalize({})), 'aurabot-social')
  assert.equal(presetFor('full', normalize({ longTasks: false })), 'aurabot-private-long')
  assert.equal(presetFor('full', normalize({ longTasks: true })), 'aurabot-private-long')
})

test('配置归一化：默认仅管理员，非法值回落 off，群号列表收成数组', () => {
  assert.equal(DEFAULTS.group.ownerTools, 'owner')
  assert.deepEqual(DEFAULTS.group.ownerToolsGroups, [])
  assert.equal(normalize({}).group.ownerTools, 'owner')
  assert.equal(normalize({ group: { ownerTools: 'owner' } }).group.ownerTools, 'owner')
  assert.equal(normalize({ group: { ownerTools: 'yes' } }).group.ownerTools, 'off')
  assert.equal(normalize({ group: { ownerTools: true } }).group.ownerTools, 'off')
  assert.equal(
    normalize({ group: { ownerTools: 'all' } }).group.ownerTools,
    'off',
    'all 模式必须归一到 off',
  )
  assert.deepEqual(
    normalize({ group: { ownerToolsGroups: '100200300, 200300400' } }).group.ownerToolsGroups,
    ['100200300', '200300400'],
  )
})

test('人格：group-owner 按授权派活，social 仍然明说没有', () => {
  const base = normalize({ owners: [{ platform: 'qq', userId: '10001' }], ownerName: '主人' })
  const groupOwner = rulesText('group-owner', base)
  assert.match(groupOwner, /只能通过 aura-tool-task 委派/)
  assert.match(groupOwner, /按发起人的实际授权/)
  assert.ok(groupOwner.includes('别把命令输出'), 'group-owner 要有群可见的收敛提示')
  assert.ok(!groupOwner.includes('你不能跑命令'), 'group-owner 不能再说自己没有工具')
  const social = rulesText('social', base)
  assert.ok(social.includes('你不能跑命令'), 'social 仍要明说没有工具')
})

test('接线契约：preset、人格变量、闸门、面板开关都在', () => {
  const yml = read('cordis.patch.yml')
  assert.ok(yml.includes('id: preset-aurabot-group-owner'), '缺 preset-aurabot-group-owner')
  assert.ok(yml.includes('id: aurabot-group-owner'), 'preset 的 id 要叫 aurabot-group-owner')
  assert.ok(yml.includes('{{aurabot_rules_group_owner}}'), 'preset 要挂 group-owner 的人格变量')
  assert.ok(/order: 62/.test(yml), 'order 62 与 social(61)/autotelic(63) 不能撞')

  const host = read('packages/app/index.ts')
  assert.ok(
    host.includes("variable('aurabot_rules_group_owner'"),
    'host 没定义 aurabot_rules_group_owner',
  )
  assert.ok(host.includes("rulesText('group-owner'"), 'host 没把 group-owner 传给 rulesText')

  const hub = hubSource()
  assert.ok(
    hub.includes('applyGroupGate(key, turnSendersAllOwner(sessionId, st))'),
    'pushToSession 保留调用兼容',
  )
  assert.ok(!hub.includes('GROUP_GUEST_SAFE'), '不再通过动态 GROUP_GUEST_SAFE 收放工具而打碎前缀缓存')

  const dangerous = [
    'bash',
    'pwsh',
    'read',
    'write',
    'edit',
    'glob',
    'grep',
    'read_image',
    'web_fetch',
    'spawn_teammate',
    'team_task_create',
    'team_task_update',
    'create_skill',
    'working_directory',
    'remote_upload_file',
    'remote_read_session',
    'job_kill',
    'schedule_create',
    'mcp__fastctx__run',
    'mcp__fastctx__run_background',
    'mcp__fastctx__replace',
    'mcp__fastctx__inspect_local_file',
  ]
  for (const bad of dangerous) {
    assert.ok(!HOST_SAFE_TOOLS.some((re) => re.test(bad)), `白名单不能匹配 ${bad}`)
    assert.equal(isHostTool(bad), true, `isHostTool 必须识别 ${bad}`)
  }

  for (const ok of [
    'todo_write',
    'ask_user_question',
    'recall_memory',
    'web_search',
    'aura-tool-draw_image',
    'mcp__AkashaTerminal_mihoyoAll__akasha_search',
  ]) {
    assert.equal(isHostTool(ok), false, `安全或插件工具不应被判定为本机高危工具：${ok}`)
  }

  const client = readClientSource()
  assert.ok(client.includes("f.choices('group.ownerTools'"), '面板缺 group.ownerTools 选择')
  assert.ok(!/group\.ownerTools'[^)]*value: 'all'/.test(client), '面板不得再提供 all 档')
  assert.ok(client.includes("f.list('group.ownerToolsGroups'"), '面板缺 ownerToolsGroups 列表')
})

test('sessionPresetFor 与 canUseHostTools：所有非 chat 会话静态挂全工具，执行期仅放行主人与 4 级以上管理员', () => {
  const base = normalize({
    owners: [
      { platform: 'qq', botId: 'bot1', userId: '10001', role: 5 },
      { platform: 'qq', botId: 'bot1', userId: '10002', role: 4 },
    ],
    allow: { groups: ['100200300'] },
    longTasks: false,
    group: { ownerTools: 'owner' },
  })
  assert.equal(sessionPresetFor('social', base, { kind: 'private' }), 'aurabot-group-owner')
  assert.equal(sessionPresetFor('social', { ...base, longTasks: true }, { kind: 'private' }), 'aurabot-group-owner')
  assert.equal(sessionPresetFor('social', base, { kind: 'group' }), 'aurabot-group-owner')
  assert.equal(sessionPresetFor('full', base, { kind: 'private' }), 'aurabot-private-long')
  assert.equal(sessionPresetFor('social', { ...base, ownerLevel: 'chat' }, { kind: 'group' }), 'aurabot-social')

  // 群聊 ownerTools='owner' 或 'members'：4 级管理员与 5 级主人可用，1~3 级拦截
  for (const mode of ['owner', 'members']) {
    const cfg = cfgWith({ ownerTools: mode })
    assert.equal(canUseHostTools(cfg, { kind: 'group', groupId: '100200300', rank: 5 }), true)
    assert.equal(canUseHostTools(cfg, { kind: 'group', groupId: '100200300', rank: 4 }), true)
    assert.equal(canUseHostTools(cfg, { kind: 'group', groupId: '100200300', rank: 3 }), false)
    assert.equal(canUseHostTools(cfg, { kind: 'group', groupId: '100200300', rank: 1 }), false)
  }

  // 群聊 ownerTools='off'：所有人均不可用本机工具
  const offCfg = cfgWith({ ownerTools: 'off' })
  assert.equal(canUseHostTools(offCfg, { kind: 'group', groupId: '100200300', rank: 5 }), false)
  assert.equal(canUseHostTools(offCfg, { kind: 'group', groupId: '100200300', rank: 4 }), false)

  // 私聊：必须私聊对端 ID 与主人或 4 级以上用户一致，且发言人匹配
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '10001', rank: 5, peerRank: 5, senders: ['10001'] }),
    true,
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '10002', rank: 4, peerRank: 4, senders: ['10002'] }),
    true,
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '10003', rank: 4, peerRank: 4, senders: ['10003'] }),
    true,
    '动态授权的 4 级管理员私聊 ID 一致时放行',
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '99999', rank: 4, peerRank: 1, senders: ['99999'] }),
    false,
    '私聊人 ID 非主人且非 4 级用户时拦截',
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '10001', rank: 5, peerRank: 5, senders: ['99999'] }),
    false,
    '发言人与私聊人 ID 不一致时拦截',
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '', rank: 5, peerRank: 5 }),
    false,
    '缺少私聊人 ID 时拦截',
  )
  assert.equal(
    canUseHostTools(base, { kind: 'private', platform: 'qq', botId: 'bot1', userId: '99999', rank: 1, peerRank: 1 }),
    false,
  )
})

test('闸门静态化：群里非主人说话也不再动态收走工具 schema，保持前缀稳定', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.AURABOT_WORKSPACE = mkdtempSync(join(tmpdir(), 'aurabot-group-gate-'))
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { createHub } = await import('../helpers/hub.js')

  const OWNER = '10001'
  const OTHER = '20002'
  const G = '100200300'
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    allow: { groups: [G] },
    longTasks: false,
    group: { ownerTools: 'owner' },
  })
  const fake = createFakeDsh({ brain: () => '好' })
  const log = { info() {}, warn() {}, debug() {}, error() {} }
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: { call: async () => ({}) },
    buildTools: () => [],
  })
  const chat = {
    kind: 'group',
    chatId: `group:${G}#qq/adapter-onebot`,
    groupId: G,
    userId: OTHER,
    nickname: '别人',
  }

  await hub.pushToSession(chat, [{ type: 'text', text: '跑个 pwd' }], OTHER, {
    queryText: '跑个 pwd',
  })
  const agent = fake.agents.get([...fake.agents.keys()].pop())
  assert.ok(agent, '群会话没建起来')
  assert.equal(agent.guestLocked, 1, '主会话静态限制为委派工具，不随说话人动态开关')

  const sid = [...fake.agents.keys()].pop()
  hub.simulateTurn(sid, [OWNER])
  assert.equal(hub.turnSendersAllOwner(sid), true, '全是主人时应当识别为全主人')
  hub.simulateTurn(sid, [OWNER, OTHER])
  assert.equal(hub.turnSendersAllOwner(sid), false, '掺了别人时识别为非全主人')
  hub.simulateTurn(sid, [OTHER])
  assert.equal(hub.turnSendersAllOwner(sid), false, '只有别人时识别为非全主人')
})

test('工具闸：新会话主从静态委派限制不随首轮说话人二次加锁', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.AURABOT_WORKSPACE = mkdtempSync(join(tmpdir(), 'aurabot-group-tools-first-'))
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { createHub } = await import('../helpers/hub.js')

  const OWNER = '10001'
  const OTHER = '30003'
  const G = '100200300'
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    allow: { groups: [G] },
    longTasks: false,
    group: { ownerTools: 'owner' },
  })
  const chat = {
    kind: 'group',
    chatId: `group:${G}#qq/adapter-onebot`,
    groupId: G,
    userId: OWNER,
    nickname: '主人',
  }
  const build = () => {
    const fake = createFakeDsh({ brain: () => '好' })
    const log = { info() {}, warn() {}, debug() {}, error() {} }
    const hub = createHub({
      dsh: fake.ctx,
      getConfig: () => cfg,
      log,
      onebot: { call: async () => ({}) },
      buildTools: () => [],
    })
    return { fake, hub }
  }

  const first = build()
  await first.hub.pushToSession(chat, [{ type: 'text', text: 'pwd' }], OWNER, { queryText: 'pwd' })
  assert.equal(
    first.fake.agents.get([...first.fake.agents.keys()].pop())?.guestLocked,
    1,
    '主会话始终限制原生工具',
  )

  const second = build()
  await second.hub.pushToSession(
    { ...chat, userId: OTHER, nickname: '路人' },
    [{ type: 'text', text: 'pwd' }],
    OTHER,
    { queryText: 'pwd' },
  )
  assert.equal(
    second.fake.agents.get([...second.fake.agents.keys()].pop())?.guestLocked,
    1,
    '陌生人首轮同样保持静态限制，不再二次叠加 restrictGuest',
  )
})
