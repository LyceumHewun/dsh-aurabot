import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSuperAgent } from '../../packages/modules/memory/super-agent.ts'

test('group replies follow the confirmed bot account across personas under each sharing mode', async (t) => {
  const platform = 'qq',
    botId = 'sandbox-bot',
    selfId = 'account-1',
    persona = 'fish'
  const cfg = {
    owners: [{ platform, botId, userId: 'admin' }],
    memory: { sharing: 'groups' },
    group: { ownerBrief: { enabled: true, groups: [] } },
    inboundAccess: { groups: [{ platform, botId, id: 'A' }], privateUsers: [], blockedUsers: [] },
  }
  let clock = Date.now()
  const storage = await testDatabase(t)
  const agent = createSuperAgent(
    () => storage,
    () => ':memory:',
    () => cfg,
    () => clock,
  )
  const sent = {
    platform,
    botId,
    bot: { selfId },
    target: { type: 'group', id: 'A' },
    elements: [{ type: 'text', attrs: { content: '活动改到下午三点' } }],
    messageId: 'receipt',
  }
  const hint = (room = 'private:admin', account = selfId, actor = persona) =>
    agent.recall(room + '#qq/sandbox-bot', account, actor, '那我几点到')
  try {
    await agent.remember({ ...sent, messageId: '' }, persona)
    await agent.remember({ ...sent, target: { type: 'group', id: 'B' } }, persona)
    assert.equal(await hint(), '')
    await agent.remember(sent, persona)
    await agent.remember(sent, persona)
    assert.equal((await hint()).match(/下午三点/g).length, 1)
    for (const key of ['group:A', 'group:B', 'private:guest']) assert.equal(await hint(key), '')
    cfg.inboundAccess.groups.push({ platform, botId, id: 'B' })
    assert.match(await hint('group:B'), /下午三点/)
    assert.equal(await hint('private:guest'), '')
    cfg.memory = { sharing: 'owner' }
    assert.equal(await hint('group:B'), '')
    assert.match(await hint(), /下午三点/)
    cfg.memory.sharing = 'off'
    assert.equal(await hint(), '')
    assert.equal(await hint('group:B'), '')
    cfg.memory.sharing = 'groups'
    assert.match(await hint(undefined, 'account-2'), /下午三点/)
    assert.match(await hint(undefined, selfId, 'other'), /下午三点/)
    assert.match(await hint(undefined, selfId, 'other'), /fish/)
    cfg.group.ownerBrief.groups = ['B']
    assert.equal(await hint(), '')
    cfg.group.ownerBrief.groups = []
    cfg.inboundAccess.blacklistEnabled = true
    cfg.inboundAccess.blockedGroups = [{ platform, botId, id: 'A' }]
    assert.equal(await hint(), '')
    cfg.inboundAccess.blockedGroups = []
    await agent.invalidate({ platform, botId, selfId, channelId: 'A', messageId: sent.messageId })
    assert.equal(await hint(), '')
    await agent.remember(sent, persona)
    clock += 86400000
    assert.equal(await hint(), '')
  } finally {
    agent.close()
  }
})
