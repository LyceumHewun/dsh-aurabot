import { tempV2Dir } from '../helpers/v2-data.js'
import { fileURLToPath } from 'node:url'
import { buildWav } from '../../src/core/message/media/wav.ts'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { dataDir as storeDir } from '../../src/core/store/index.ts'
import { rowsOf } from '../helpers/chatlog.mjs'

const OWNER = '10000001'
const BOT = '20000002'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 10000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  throw new Error('等不到条件成立：' + String(fn))
}

let mock, fake, api, dataDir
const modDir = (id) => storeDir('modules', id)
function writeMod(id, code) {
  mkdirSync(modDir(id), { recursive: true })
  writeFileSync(
    join(modDir(id), 'package.json'),
    JSON.stringify({
      name: id,
      version: '1.0.0',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(join(modDir(id), 'index.mjs'), code)
}
const echoCode = (pong) => `
import { Schema } from 'aurabot'
export const name = '回声'
export const Config = Schema.object({ greet: Schema.string().default('你好'), secret: Schema.string().role('secret') })
export function apply(ctx, config) {
  ctx.on('chat/message', async msg => { if (msg.text !== 'ping') return false; await ctx.chat.deliver(msg.chatId, '<message>${pong}</message>'); return true })
  ctx.on('reply', text => text.replace('在呢', '在呢～'))
  ctx.command('echo <value:text>').alias('回声').action(({ session }, value) => session.send('echo: ' + value))
  ctx.tool(() => ctx.defineTool({ name: 'echo_tool', description: '回声', execute: async () => ({ ok: true }) }), ['echo_tool'])
  ctx.rule(() => '你会说回声')
  ctx.rule('\\uFEFF---\\r\\nname: hidden-example\\r\\n---\\r\\n# 测试规则\\r\\n\\r\\n示例正文')
  ctx.rule('---\\n---\\n空文件头正文\\n---\\n保留分隔线')
  ctx.rule('撤销的规则')()
  ctx.server.get('/hi', () => ({ ok: true, hi: config.greet }))
  return { shout: s => String(s).toUpperCase() }
}`
const senderCode = `
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { h } from 'aurabot'
export function apply(ctx) {
  const bot = () => ctx.bots.get('adapter-onebot', 'qq')
  const source = (name, bytes) => { const path = ctx.dataDir(name); writeFileSync(path, bytes); return pathToFileURL(path).href }
  const attachment = h.file(source('a.txt', '模块发的文件'), 'a.txt')
  ctx.server.get('/file', async () => ({ ok: true, result: await bot().sendPrivateMessage('10000001', [attachment]) }))
  ctx.server.get('/file-group', async () => ({ ok: true, result: await bot().sendMessage('777', [attachment]) }))
  ctx.server.get('/voice', async () => ({ ok: true, result: await bot().sendPrivateMessage('10000001', [h.voice(source('tone.wav', Buffer.from('${buildWav(
    Array.from({ length: 4800 }, (_, i) => Math.round(8000 * Math.sin(i * 0.1))),
    24000,
  ).toString('base64')}', 'base64')))]) }))
}`
const sentTo = (id) =>
  mock.calls
    .filter((c) => c.action === 'send_private_msg' && String(c.params.user_id) === String(id))
    .map((c) =>
      Array.isArray(c.params.message)
        ? c.params.message.map((s) => s.data.text || '').join('')
        : c.params.message,
    )
const priv = (t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(OWNER),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(OWNER), nickname: 'xiaoming' },
  message: [{ type: 'text', data: { text: t } }],
})
const mod = async (id) => (await fake.call('/modules')).json().list.find((m) => m.id === id)

async function brain({ text }) {
  if (text.includes('联动测试')) return '收到联动'
  if (text.includes('[附加背景]')) return '钩子收到|||第二条'
  if (text.includes('强制回')) return '群里收到'
  if (text.includes('在吗')) return '在呢'
  return '嗯'
}

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-mod-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        privateUsers: [{ platform: 'qq', botId: 'adapter-onebot', id: OWNER }],
        groups: [{ platform: 'qq', botId: 'adapter-onebot', id: '777' }],
      },
      group: { interjectChance: 0 },
      ext: {
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0 },
      chat: { triggers: { poke: true } },
      bili: { enabled: true },
      modules: {
        ...Object.fromEntries(
          [
            'echo',
            'flagged',
            'switchy',
            'plain',
            'sender',
            'reloady',
            'video',
            'multi',
            'hooks-demo',
            'weather',
            'reply-demo',
            'delete-keep',
            'delete-purge',
          ].map((id) => [id, { enabled: true }]),
        ),
        'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] },
        asr: { enabled: false },
      },
      files: { enabled: true, maxMB: 5, dirs: [dataDir] },
    }),
  )
  writeMod('echo', echoCode('pong'))
  const flagCode = (field) =>
    `import { Schema } from 'aurabot'; export const Config = Schema.object({ ${field} }); export function apply() {}`
  writeMod('flagged', flagCode('enabled: Schema.boolean(), loggedIn: Schema.boolean()'))
  writeMod('switchy', flagCode('enabled: Schema.boolean()'))
  writeMod('plain', flagCode('city: Schema.string()'))
  writeMod('sender', senderCode)

  mkdirSync(modDir('reloady'), { recursive: true })
  writeFileSync(
    join(modDir('reloady'), 'package.json'),
    JSON.stringify({
      name: 'reloady',
      version: '1.0.0',
      type: 'module',
      main: 'index.mjs',
      aurabot: { displayName: '重载测试', api: 3, reloadOnConfig: true },
    }),
  )
  writeFileSync(
    join(modDir('reloady'), 'index.mjs'),
    `
export const name = 'reloady'
export function apply(_ctx, config) {
  globalThis.__reloadyStarts = (globalThis.__reloadyStarts || 0) + 1
  globalThis.__reloadyGreet = (config && config.greet) || null
}
`,
  )
  writeMod(
    'video',
    `export function apply(ctx) {
    ctx.server.get('/video/test-history', () => ({ ok: true, mine: true }))
    ctx.command('video-probe').action(() => { globalThis.__wrote = (globalThis.__wrote || 0) + 1; return 'ok' })
  }`,
  )
  fake = createFakeDsh({
    brain: async (args) =>
      (await brain(args))
        .split('|||')
        .map((line) => '<message>' + line + '</message>')
        .join(''),
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
})

after(async () => {
  await fake?.dispose()
  await mock?.close()
})

test('自己写的模块加载了；同名的替换了内置的；关掉的内置模块没在跑', async () => {
  const echo = await mod('echo')
  assert.equal(echo.running, 'user')
  assert.deepEqual(echo.tools, ['aura-tool-echo_tool'])
  assert.deepEqual(echo.commands, ['echo'])
  const diary = await mod('video')
  assert.equal(diary.running, 'user')
  assert.equal(diary.builtin, true)
  assert.equal(diary.forkedFrom, '2.0.0', '记下了替换时内置模块的版本')
  assert.equal((await mod('asr')).running, null)
  assert.equal((await mod('memory')).running, 'builtin')

  assert.equal((await fake.call('/video/test-history')).json().mine, true)
  const off = (await fake.call('/asr/state')).json()
  assert.equal(off.ok, false)
  assert.equal(off.moduleOff, true)

  assert.equal((await fake.call('/ext/echo/hi')).json().hi, '你好')
})

test('清单写了 reloadOnConfig：保存设置后重载，apply 拿到新 config', async () => {
  await until(async () => (await mod('reloady'))?.running)
  const starts = globalThis.__reloadyStarts
  assert.ok(starts >= 1, '模块要先跑起来')

  const saved = await fake.call('/save', { ext: { reloady: { greet: '新招呼' } } })
  assert.equal(saved.json().ok, true)

  await until(() => globalThis.__reloadyGreet === '新招呼')
  assert.ok(globalThis.__reloadyStarts > starts, '启动次数要增加，说明重载过')
})

test('没写 reloadOnConfig：保存设置不重载，内存态保持', async () => {
  const before = await mod('plain')
  await fake.call('/save', { ext: { plain: { city: '杭州' } } })
  await sleep(400)
  const after = await mod('plain')
  assert.equal(after.startedAt, before.startedAt)
})

test('模块接管消息、改写回复、加命令；她的规则里有模块补的话，没有关掉模块的本事', async () => {
  mock.push(priv('ping'))
  await until(() => sentTo(OWNER).includes('pong'))
  const turns = fake.turns.length
  await sleep(500)
  assert.equal(fake.turns.length, turns, '被模块接管的消息不交给她')

  mock.push(priv('在吗'))
  await until(() => sentTo(OWNER).includes('在呢～'))

  mock.push(priv('/回声 你好'))
  await until(() => sentTo(OWNER).includes('echo: 你好'))
  assert.ok((await mod('echo')).commands.includes('echo'))
  mock.push(priv('/video-probe'))
  await until(() => globalThis.__wrote === 1)

  const rules = fake.variables.get('aurabot_rules_private')()
  assert.match(rules, /你会说回声/)
  assert.doesNotMatch(rules, /你会刷 B 站/, 'B 站模块关着就不说她会刷 B 站')

  const agent = [...fake.agents.values()].find((a) =>
    String(a.preset).startsWith('aurabot-private'),
  )
  assert.ok(agent.tools.has('aura-tool-echo_tool'))
  assert.ok(!agent.tools.has('aura-tool-bili_watch'))
  assert.ok(agent.tools.has('aura-tool-remember'))
  assert.ok(agent.tools.has('aura-tool-organize_memory'))
})

test('静态系统规则只注入一次 Markdown 正文，保留段落并支持撤销', () => {
  for (const kind of ['private', 'social', 'group_owner']) {
    const render = fake.variables.get('aurabot_rules_' + kind)
    for (let i = 0; i < 2; i++) {
      const text = render()
      assert.match(text, /\n# 测试规则\r?\n\r?\n示例正文/)
      assert.match(text, /空文件头正文\n---\n保留分隔线/)
      assert.doesNotMatch(text, /hidden-example|撤销的规则/)
      assert.equal(text.split('示例正文').length, 2)
    }
  }
})

test('面板里关掉可选内置模块可启停，内置核心模块锁定不可关闭', async () => {
  await fake.call('/save', {
    modules: {
      song: { enabled: false },
      stickers: { enabled: false },
      persona: { enabled: false },
    },
  })
  assert.equal((await mod('song')).running, null)
  assert.equal((await mod('stickers')).running, 'builtin')
  assert.equal((await mod('stickers')).locked, true)
  assert.equal((await mod('persona')).running, 'builtin')
  assert.equal((await mod('persona')).locked, true)
  assert.equal((await mod('adapter-sandbox')).locked, true)
  await fake.call('/save', { modules: { song: { enabled: true } } })
  assert.equal((await mod('song')).running, 'builtin')
})

test('改了模块文件：几秒内自动重新加载', async () => {
  await sleep(50)
  writeMod('echo', echoCode('pong2'))
  await until(
    async () =>
      (await mod('echo')).startedAt > 0 &&
      (mock.push(priv('ping')), await sleep(600), sentTo(OWNER).includes('pong2')),
    15000,
  )
})

test('替换版写坏了：先用回内置的，面板看得到报错', async () => {
  writeMod('mood', 'export default { id: "mood", setup( {')
  const m = await until(async () => {
    const x = await mod('mood')
    return x.error ? x : null
  }, 15000)
  assert.equal(m.running, 'builtin')
  assert.equal(m.fallback, true)
  assert.ok(api.mood.label(), '内置的心情照常能用')
})

test('安全模式：自己写的一个都不加载，内置的回来', async () => {
  await fake.call('/save', { safeMode: true })
  assert.equal((await mod('echo')).running, null)
  assert.doesNotMatch(fake.variables.get('aurabot_rules_private')(), /示例正文/)
  assert.equal((await mod('video')).running, 'builtin')
  await fake.call('/save', { safeMode: false })
  assert.equal((await mod('echo')).running, 'user')
  assert.equal(fake.variables.get('aurabot_rules_private')().split('示例正文').length, 2)
  assert.equal((await mod('video')).running, 'user')
})

test('新建模块：从模板建，能直接跑', async () => {
  const r = (await fake.call('/modules/create', { id: 'my-ext', name: '我的扩展' })).json()
  assert.equal(r.ok, true, r.message)
  assert.match(r.prompt, /API\.md/)
  await fake.call('/save', { modules: { 'my-ext': { enabled: true } } })
  const m = await mod('my-ext')
  assert.equal(m.running, 'user', m.error)
  assert.match(r.file, /index\.ts$/)
  assert.equal(
    m.settings.some((field) => field.key === 'greeting'),
    true,
  )
  assert.equal((await fake.call('/modules/create', { id: 'Bad Id' })).json().ok, false)
})

test('模块设置里的密码不回传给面板', async () => {
  await fake.call('/save', { ext: { echo: { secret: 'abc123', greet: '嗨' } } })
  const cfg = (await fake.call('/state')).json().config
  assert.equal(cfg.ext.echo.secret, '')
  assert.equal(cfg.ext.echo.secretSet, true)
  assert.equal(cfg.ext.echo.greet, '嗨')
  await fake.call('/save', { ext: { echo: { secret: '', greet: '嗨' } } })
  assert.equal(api.getConfig().ext.echo.secret, 'abc123', '面板传回空串 = 不改')
})

test('联动：开放接口要密钥，只能发给白名单，能调模块', async () => {
  assert.equal((await fake.call('/open/info')).json().ok, false)
  await fake.call('/save', { bridge: { http: true } })
  const token = (await fake.call('/bridge/token')).json().token
  assert.match(token, /^ab_/)
  const h = { authorization: 'Bearer ' + token }
  assert.equal(
    (await fake.call('/open/info', null, { authorization: 'Bearer wrong' })).json().ok,
    false,
  )
  const info = (await fake.call('/open/info', null, h)).json()
  assert.equal(info.ok, true)
  assert.ok(info.modules.some((m) => m.id === 'echo'))
  assert.equal(
    (
      await fake.call('/open/send', { target: 'private:123#qq/adapter-onebot', text: 'x' }, h)
    ).json().ok,
    false,
  )
  const r = (await fake.call('/open/send', { text: '<message>联动发的</message>' }, h)).json()
  assert.equal(r.ok, true)
  await until(() => sentTo(OWNER).includes('联动发的'))
  assert.equal(
    (await fake.call('/open/call', { module: 'echo', method: 'shout', args: ['hi'] }, h)).json()
      .result,
    'HI',
  )
  assert.equal((await fake.call('/open/call', { module: 'nope', method: 'x' }, h)).json().ok, false)
  const ev = (await fake.call('/open/events', null, h)).json()
  assert.ok(ev.list.some((e) => e.type === 'message'))

  assert.equal((await fake.call('/state')).json().config.bridge.token, '')
  await fake.call('/save', { bridge: { token: 'hack' } })
  assert.equal(api.getConfig().bridge.token, token)
})

test('联动：别的 DSH 插件能 ctx.get(aurabot)；打开后 DSH 会话有全局工具，她自己的 QQ 会话屏蔽掉', async () => {
  const svc = fake.ctx.get('aurabot')
  assert.ok(svc && typeof svc.send === 'function')
  assert.equal(svc.use('echo').shout('a'), 'A')
  assert.equal(fake.ctx.globalTools.size, 0, '默认不挂全局工具')
  await fake.call('/save', { bridge: { dshTools: true } })
  assert.ok(fake.ctx.globalTools.has('aura-tool-aurabot_qq_send'))
  const r = await fake.ctx.globalTools
    .get('aura-tool-aurabot_qq_send')
    .execute({ text: '<message>从 DSH 发的</message>' })
  assert.equal(r.ok, true)
  await until(() => sentTo(OWNER).includes('从 DSH 发的'))

  mock.push(priv('在吗'))
  const agent = [...fake.agents.values()].find((a) =>
    String(a.preset).startsWith('aurabot-private'),
  )
  await until(() => agent.denied.has('aura-tool-aurabot_qq_send'))
  await fake.call('/save', { bridge: { dshTools: false } })
  assert.equal(fake.ctx.globalTools.size, 0)
})

test('改她怎么想、怎么说：群聊决定、提示词、拆条、最终发送、模型、人格、规则、戳一戳都能改', async () => {
  writeMod(
    'hooks-demo',
    `import { h } from 'aurabot'
  export function apply(api) {
    api.on('group/decide', (d, { msg }) => (msg.text.includes('强制回') ? { reply: true, mode: 'must', reason: '模块说要回' } : undefined))
    api.on('prompt', (content) => content.map(part => part.type === 'text' && part.text.includes('钩子测试') ? { ...part, text: part.text + ' [附加背景]' } : part))
    api.on('reply/items', (items) => (items.some((i) => i.value === '钩子收到') ? [...items, { kind: 'text', value: '尾巴' }] : undefined))
    api.on('chat/before-send', (message) => message.map((s) => (s.type === 'text' && s.attrs.content === '第二条' ? h.text('第二条!') : s)))
    api.on('model', (sel, chat) => (chat.kind === 'private' ? { provider: 'fake', model: 'hooked' } : undefined))
    api.on('persona', (t) => t + ' 【模块人格】')
    api.on('rules', (t, kind) => t + ' 【模块规则 ' + kind + '】')
    api.on('poke', async (ev) => { await api.bots.get('adapter-onebot', 'qq').sendPrivateMessage(String(ev.userId), '别戳'); return true })
  }`,
  )
  await until(async () => (await mod('hooks-demo'))?.running === 'user')
  assert.match(fake.variables.get('aurabot_persona')(), /【模块人格】/)
  assert.match(fake.variables.get('aurabot_rules_social')(), /【模块规则 social】/)

  mock.push(priv('钩子测试'))
  await until(() => sentTo(OWNER).includes('尾巴'), 22000)
  assert.ok(sentTo(OWNER).includes('第二条!'), '最终发送被改写')
  const agent = [...fake.agents.values()].find((a) =>
    String(a.preset).startsWith('aurabot-private'),
  )
  assert.ok(
    agent.events.some((e) => e.type === 'model/selection' && e.data.model === 'hooked'),
    '私聊换成了模块指定的模型',
  )

  mock.push({
    message_type: 'group',
    sub_type: 'normal',
    group_id: 777,
    user_id: 123456,
    message_id: 99,
    sender: { user_id: 123456, nickname: '群友', card: '群友', role: 'member' },
    message: [{ type: 'text', data: { text: '强制回一下' } }],
  })
  await until(
    () =>
      mock.calls.some(
        (c) =>
          c.action === 'send_group_msg' &&
          String(c.params.group_id) === '777' &&
          c.params.message.some((s) => s.data?.text === '群里收到'),
      ),
    22000,
  )

  mock.push({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    target_id: Number(BOT),
    user_id: Number(OWNER),
    self_id: Number(BOT),
  })
  await until(() => sentTo(OWNER).includes('别戳'))
  rmSync(modDir('hooks-demo'), { recursive: true, force: true })
  await until(async () => !(await mod('hooks-demo')))
  assert.doesNotMatch(
    fake.variables.get('aurabot_persona')(),
    /【模块人格】/,
    '模块删掉后改写也撤掉了',
  )
})

test('多文件模块：改了哪个文件都重新加载；模块自己装的 npm 包找得到', async () => {
  const d = modDir('multi')
  mkdirSync(join(d, 'lib'), { recursive: true })
  mkdirSync(join(d, 'node_modules', 'fakepkg'), { recursive: true })
  writeFileSync(
    join(d, 'node_modules', 'fakepkg', 'package.json'),
    JSON.stringify({ name: 'fakepkg', type: 'module', main: 'index.js' }),
  )
  writeFileSync(join(d, 'node_modules', 'fakepkg', 'index.js'), "export const x = 'pkg'")
  writeFileSync(join(d, 'lib', 'val.mjs'), "export const v = 'v1'")
  writeMod(
    'multi',
    `import { v } from './lib/val.mjs'
import { x } from 'fakepkg'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export function apply(api) {
  api.server.get('/val', async () => ({ ok: true, v: v + '-' + x + '-' + readFileSync(join(api.pluginDir, 'data.txt'), 'utf8') }))
}`,
  )
  writeFileSync(join(d, 'data.txt'), 'd1')
  await until(async () => (await fake.call('/ext/multi/val')).json().v === 'v1-pkg-d1', 15000)
  await sleep(1100)
  writeFileSync(join(d, 'lib', 'val.mjs'), "export const v = 'v2'")
  await until(async () => (await fake.call('/ext/multi/val')).json().v === 'v2-pkg-d1', 15000)
  assert.ok(!existsSync(join(d, '.aurabot-cache')), '热加载无需在插件目录生成副本')
})

test('模拟测试：消息、命令、她的回复都走一遍模块，但不真发到 QQ；工具能直接调', async () => {
  const before = mock.calls.length
  const r = (
    await fake.call('/modules/simulate', {
      as: 'owner',
      kind: 'private',
      text: 'ping',
      reply: '<message>在呢</message>',
    })
  ).json()
  assert.equal(r.ok, true)
  assert.match(r.steps.join('\n'), /接管/)
  assert.ok(r.sent.some((s) => s.text === 'pong2'))
  assert.ok(
    r.sent.some((s) => s.text === '在呢～'),
    '她的回复经过了模块改写',
  )
  const c = (
    await fake.call('/modules/simulate', { as: 'owner', kind: 'private', text: '/echo 你好' })
  ).json()
  assert.match(c.steps[0], /指令 \/echo.*不执行/)
  const priorCount = globalThis.__wrote
  assert.match(
    (await fake.call('/modules/simulate', { as: 'owner', text: '/video-probe' })).json().steps[0],
    /不执行/,
  )
  assert.equal(globalThis.__wrote, priorCount)
  const tools = (await fake.call('/modules/tools?as=owner&kind=private')).json()
  assert.equal(tools.level, 'full')
  assert.ok(tools.list.some((t) => t.name === 'aura-tool-echo_tool'))
  const t = (
    await fake.call('/modules/tool', { as: 'owner', kind: 'private', name: 'echo_tool', args: {} })
  ).json()
  assert.equal(t.result.ok, true)
  const catalog = (await fake.call('/modules/tool-catalog')).json()
  const instance = catalog.tools.find((tool) => tool.name === 'aura-tool-echo_tool').instance
  const account = catalog.accounts.find(
    (bot) => bot.platform === 'qq' && bot.botId === 'adapter-onebot',
  )
  assert.ok(account)
  const request = {
    ...account,
    instance,
    name: 'aura-tool-echo_tool',
    as: 'other',
    kind: 'group',
    groupId: '777',
    args: {},
  }
  const probe = async (payload) =>
    (await fake.call('/modules/tool', { ...request, ...payload })).json()
  assert.equal((await probe({})).result.ok, true)
  assert.equal((await probe({ instance: 'wrong-instance' })).ok, false)
  assert.equal((await probe({ selfId: 'changed' })).ok, false)
  assert.equal((await probe({ args: [] })).ok, false)
  assert.equal((await probe({ args: { invalid: 42 } })).ok, false)
  const scoped = (
    await fake.call(
      '/modules/tools?' +
        new URLSearchParams({ ...account, instance, as: 'other', kind: 'group', groupId: '777' }),
    )
  ).json()
  assert.equal(scoped.target.id, '777')
  assert.equal((await probe({ scopeKey: scoped.scopeKey })).ok, true)
  assert.equal((await probe({ scopeKey: scoped.scopeKey, groupId: '888' })).ok, false)
  assert.ok(scoped.authority <= 1)
  assert.deepEqual(
    scoped.list.map((item) => item.name),
    ['aura-tool-echo_tool'],
  )
  assert.equal(
    mock.calls.filter((x) => /^send_/.test(x.action)).length,
    mock.calls.slice(0, before).filter((x) => /^send_/.test(x.action)).length,
    '没有真的发消息',
  )
  assert.ok(existsSync(storeDir('modules', 'API.md')), '扩展接口文档可读')
})

test('模拟测试不写真实聊天流水：不会凭空产生 10001 人物记忆', async () => {
  const rows = () => {
    return rowsOf(dataDir).filter((row) =>
      JSON.stringify(row).includes('private:10001#qq/adapter-onebot'),
    )
  }
  assert.deepEqual(rows(), [], '测试开始前不应有 10001 流水')
  await fake.call('/modules/simulate', {
    as: 'other',
    kind: 'private',
    text: 'ping',
    reply: '<message>在呢</message>',
  })
  await sleep(80)
  assert.deepEqual(rows(), [], '模拟测试不能写进真实聊天流水')
})

test('只看 API.md 从零写出来的模块（查天气）能直接加载：命令、工具、设置都挂上了', async () => {
  writeMod('weather', readFileSync(new URL('../fixtures/weather/index.mjs', import.meta.url)))
  const m = await until(async () => {
    const x = await mod('weather')
    return x?.running === 'user' ? x : null
  }, 15000)
  assert.deepEqual(m.commands, ['天气'])
  assert.deepEqual(m.tools, ['aura-tool-weather_now'])
  assert.equal(m.settings.length, 3)
  assert.equal(api.getConfig().ext.weather.city, '北京', '默认值写进了配置')
  assert.match(fake.variables.get('aurabot_rules_private')(), /你会查天气/)
})

test('api.reply 在群里以引用回复发出；api.isOwner 认得主人', async () => {
  writeMod(
    'reply-demo',
    `export function apply(ctx) {
    ctx.middleware(async (session, next) => session.content === '引用我' ? session.send([ctx.h.quote(session.messageId), ctx.h.text(ctx.accessOf(session) === 'owner' ? '主人好' : '你好')]) : next())
  }`,
  )
  await until(async () => (await mod('reply-demo'))?.running === 'user')
  mock.push({
    message_type: 'group',
    sub_type: 'normal',
    group_id: 777,
    user_id: 123456,
    message_id: 4242,
    sender: { user_id: 123456, nickname: '群友', card: '群友', role: 'member' },
    message: [{ type: 'text', data: { text: '引用我' } }],
  })
  const c = await until(() =>
    mock.calls.find(
      (x) =>
        x.action === 'send_group_msg' &&
        Array.isArray(x.params.message) &&
        x.params.message.some((s) => s.data?.text === '你好'),
    ),
  )
  assert.ok(c.params.message.some((s) => s.type === 'reply' && String(s.data.id) === '4242'))
})

function fakePng(w, h, salt = 0) {
  const b = Buffer.alloc(64 + salt)
  b[0] = 0x89
  b[1] = 0x50
  b[2] = 0x4e
  b[3] = 0x47
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  b[40] = salt
  return b
}

test('#3 表情：从 平台收藏导入（已有的跳过、不再往 QQ 里加一遍）；主人让她存刚发的那张', async () => {
  const fav = [fakePng(200, 200, 1), fakePng(200, 200, 2)].map(
    (b) => 'base64://' + b.toString('base64'),
  )
  mock.state.favorites = fav
  const adds = mock.calls.filter((c) => c.action === 'add_custom_face').length
  const r = (
    await fake.call('/sticker/import-favorites?botId=adapter-onebot&platform=qq&selfId=' + BOT, {})
  ).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(r.added, 2)
  assert.equal(
    (
      await fake.call(
        '/sticker/import-favorites?botId=adapter-onebot&platform=qq&selfId=' + BOT,
        {},
      )
    ).json().existed,
    2,
    '第二次全是已有的',
  )
  assert.equal(
    mock.calls.filter((c) => c.action === 'add_custom_face').length,
    adds,
    '没往 平台收藏里重复加',
  )
  const lib = (await fake.call('/stickers?botId=adapter-onebot&platform=qq&selfId=' + BOT)).json()
    .items
  assert.equal(lib.filter((i) => i.from === 'chat').length, 2)

  const png = fakePng(180, 180, 7)
  mock.push(priv('看这个'))
  mock.push({
    message_type: 'private',
    sub_type: 'friend',
    user_id: Number(OWNER),
    message_id: 777,
    sender: { user_id: Number(OWNER), nickname: 'xiaoming' },
    message: [
      {
        type: 'image',
        data: { file: 'base64://' + png.toString('base64'), sub_type: 1, summary: '[动画表情]' },
      },
    ],
  })
  await sleep(500)
  const t = (
    await fake.call('/modules/tool', {
      as: 'owner',
      kind: 'private',
      name: 'save_sticker',
      args: { name: '测试表情' },
    })
  ).json()
  assert.equal(t.ok, true, t.message)
  assert.match(t.result.message, /存好了|已经有这张/)
  const other = (
    await fake.call('/modules/tool', {
      as: 'other',
      kind: 'private',
      name: 'save_sticker',
      args: {},
    })
  ).json()
  assert.ok(!other.ok || other.result.ok === false, '别人让她存不行')
})

test('#1 重新连接：等结果再回话，连上了就说连上了', async () => {
  const r = (await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(r.message, '连上了')
  assert.equal((await fake.call('/state')).json().problem, '')
})

test('#52 模块 API：h.file 发本机文件（私聊 / 群）', async () => {
  const p = (await fake.call('/ext/sender/file')).json()
  assert.equal(p.ok, true)
  const fileFor = (action, key, id) =>
    mock
      .sent(action)
      .filter((call) => String(call.params[key]) === id)
      .flatMap((call) => (Array.isArray(call.params.message) ? call.params.message : []))
      .findLast((part) => part.type === 'file')
  const privateFile = fileFor('send_private_msg', 'user_id', OWNER)
  assert.equal(privateFile?.data.name, 'a.txt')
  assert.equal(readFileSync(fileURLToPath(privateFile.data.file), 'utf8'), '模块发的文件')
  const g = (await fake.call('/ext/sender/file-group')).json()
  assert.equal(g.ok, true, JSON.stringify(g))
  assert.equal(fileFor('send_group_msg', 'group_id', '777')?.data.file, privateFile.data.file)
})

test('#52 模块 API：h.voice 把音频文件当语音条发', async () => {
  const response = (await fake.call('/ext/sender/voice')).json()
  assert.equal(response.ok, true, JSON.stringify(response))
  const call = mock
    .sent('send_private_msg')
    .filter(
      (c) =>
        Array.isArray(c.params.message) &&
        c.params.message.some((s) => s.type === 'record' && Boolean(s.data.file)),
    )
    .at(-1)
  assert.ok(call, '语音条发出去了')
})

test('模块状态带标签状态点：有 enabled 设置使用对应状态，其余模块不显示（#166）', async () => {
  assert.equal((await mod('flagged')).flag, 'enabled')
  assert.equal((await mod('switchy')).flag, 'enabled')
  assert.equal((await mod('plain')).flag, '')
})

test('删除自己写的模块：源码归档到 .trash，默认保留数据和设置', async () => {
  writeMod(
    'delete-keep',
    `export function apply(api) {
    api.server.get('/alive', async () => ({ ok: true }))
  }`,
  )
  await until(async () => (await mod('delete-keep'))?.running === 'user')
  const data = storeDir('modules-data', 'delete-keep')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'state.json'), '{}')
  await fake.call('/save', { ext: { 'delete-keep': { keep: 'yes' } } })

  const r = (await fake.call('/modules/remove', { id: 'delete-keep' })).json()
  assert.equal(r.ok, true, r.message)
  assert.match(r.archive, /^modules\/\.trash\/delete-keep-/)
  assert.equal(existsSync(modDir('delete-keep')), false, '模块目录已移走')
  assert.equal(existsSync(join(data, 'state.json')), true, '数据默认保留')
  assert.equal(api.getConfig().ext['delete-keep'].keep, 'yes', '设置默认保留')
  assert.equal(await mod('delete-keep'), undefined, '状态列表里不再有它')
})

test('删除模块 purge：模块数据和设置一起清掉', async () => {
  writeMod('delete-purge', `export function apply() {}`)
  await until(async () => (await mod('delete-purge'))?.running === 'user')
  const data = storeDir('modules-data', 'delete-purge')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'state.json'), '{}')
  await fake.call('/save', {
    modules: { 'delete-purge': { enabled: true } },
    ext: { 'delete-purge': { x: 1 } },
  })

  const r = (await fake.call('/modules/remove', { id: 'delete-purge', purge: true })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(existsSync(modDir('delete-purge')), false)
  assert.equal(existsSync(data), false, 'modules-data 已清掉')
  assert.equal(api.getConfig().ext['delete-purge'], undefined)
  assert.equal(api.getConfig().modules['delete-purge'], undefined)
})

test('删除内置模块的用户副本：删掉后自动回到内置版本', async () => {
  const before = await mod('video')
  assert.equal(before.builtin, true)
  assert.equal(before.hasUser, true)
  const r = (await fake.call('/modules/remove', { id: 'video' })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(existsSync(modDir('video')), false, '用户副本目录已移走')
  const after = await until(async () => {
    const m = await mod('video')
    return m?.running === 'builtin' ? m : null
  })
  assert.equal(after.builtin, true)
  assert.equal(after.hasUser, false)
})

test('删除模块接口拒绝路径穿越和非法 id', async () => {
  const r = (await fake.call('/modules/remove', { id: '../evil' })).json()
  assert.equal(r.ok, false)
  assert.match(r.message, /id 不对/)
})
