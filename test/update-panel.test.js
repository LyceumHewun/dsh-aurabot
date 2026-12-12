import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
const component = new Script(source.slice(source.indexOf('    function UpdateIcon('), source.indexOf('    // 老用户升级后')) + '\nUpdateNotes')
const release = { ok: true, newer: true, latest: '2.0.0-beta.30', current: '1.3.2', mirror: 'https://gh-proxy.com/', mirrorLabel: 'GH Proxy' }

// 单独挂载概览的更新组件，模拟状态、effect 和原生 dialog，不需要 DSH 或浏览器。
function mount({ get, post, location, clock = Date }) {
  const state = [], effects = []
  let index, pending, nodes, open = false, timer
  const dialog = { showModal() { open = true }, close() { open = false } }
  const renderComponent = component.runInNewContext({
    setTimeout: (cb) => { timer = cb }, clearTimeout: () => { timer = null },
    get, post, panelGet: get, location, URL, Date: clock, Fragment: 'fragment', Btn: 'button',
    h(type, props, ...children) {
      if (typeof type === 'function') return type(props || {})
      if (type === 'dialog') props.ref.current = dialog
      const node = { type, props, children }
      nodes.push(node)
      return node
    },
    useRef: () => ({ current: null }),
    useState(value) {
      const i = index++
      if (!(i in state)) state[i] = value
      return [state[i], (next) => { state[i] = typeof next === 'function' ? next(state[i]) : next }]
    },
    useEffect(fn, deps) {
      const i = index++
      const last = effects[i]
      if (!last || last.key !== deps[0]) pending.push(() => {
        last?.cleanup?.()
        effects[i] = { key: deps[0], cleanup: fn() }
      })
    },
  })
  return {
    async render() {
      index = 0
      pending = []
      nodes = []
      renderComponent({ st: { version: release.current }, toast() {} })
      for (const run of pending) run()
      await new Promise((resolve) => setImmediate(resolve))
      return open
    },
    poll: () => timer(),
    bar: () => nodes.find((n) => n.props?.role === 'progressbar')?.props,
    click: (label) => nodes.find((node) => node.type === 'button' && node.children.includes(label)).props.onClick(),
    text: () => nodes.flatMap((n) => n.children.filter((child) => typeof child === 'string')).join(''),
  }
}

test('每次进入概览提示大版本风险，取消不更新，立即更新仍需确认，确定才提交安装', async () => {
  const calls = []
  const io = {
    get: async (url) => { assert.equal(url, '/update/check'); return release },
    post: async (url, body) => { calls.push([url, { ...body }]); return { ok: true, message: '请重启 DSH' } },
  }
  for (let visit = 0; visit < 2; visit++) {
    const panel = mount(io)
    await panel.render()
    assert.equal(await panel.render(), true)
    assert.match(panel.text(), /大版本更新.*丢失部分数据.*人格.*记忆.*印象.*备份后迁移.*V1 仅修复必要的错误，不再新增功能/)
    assert.match(panel.text(), /测试版/)
    panel.click('取消')
    assert.equal(await panel.render(), false)
    assert.equal(await panel.render(), false)
    assert.deepEqual(calls, [])
    if (visit === 1) {
      panel.click('立即更新')
      assert.equal(await panel.render(), true)
      assert.deepEqual(calls, [])
      await panel.click('确定')
      assert.equal(await panel.render(), false)
      assert.match(panel.text(), /请重启 DSH/)
      assert.deepEqual(calls, [['/update/apply', { confirm: true, version: release.latest, mirror: release.mirror, background: true }]])
    }
  }
})

test('镜像失败不弹窗，手动重新检测成功后才提示', async () => {
  const panel = mount({ get: async (url) => url.endsWith('?force=1') ? release : { ok: false, message: '镜像不可用' } })
  await panel.render()
  assert.equal(await panel.render(), false)
  assert.match(panel.text(), /镜像不可用/)
  await panel.click('重新检测')
  assert.equal(await panel.render(), true)
})

test('刷新概览恢复当前进度，展示下载量与依赖数量，成功后不再弹窗', async () => {
  const progress = { phase: 'download', busy: true, received: 1048576, total: 2097152, latest: release.latest, startedAt: Date.now() }
  const panel = mount({ get: async () => ({ ok: true, progress: { ...progress } }) })
  await panel.render()
  assert.equal(await panel.render(), false)
  assert.equal(panel.bar()['aria-valuenow'], 50)
  assert.match(panel.text(), /1.0 \/ 2.0 MiB/)
  Object.assign(progress, { phase: 'install', added: 13, packages: 42 })
  await panel.poll()
  await panel.render()
  assert.match(panel.text(), /13 \/ 42 个依赖/)
  Object.assign(progress, { phase: 'done', busy: false, result: { ok: true, message: '请重启 DSH' } })
  await panel.poll()
  assert.equal(await panel.render(), false)
  assert.equal(panel.bar(), undefined)
  assert.match(panel.text(), /V2 安装完成/)
})

test('点击确定后后台轮询，失败时显示重试并折叠错误日志', async () => {
  const panel = mount({
    get: async (url) => url === '/update/check' ? release : { ok: true, progress: {
      phase: 'failed', busy: false, result: { ok: false, message: '安装失败', output: 'error detail' },
    } },
    post: async () => ({ ok: true, progress: { phase: 'check', latest: release.latest, busy: true, startedAt: Date.now() } }),
  })
  await panel.render()
  await panel.render()
  await panel.click('确定')
  assert.equal(await panel.render(), false)
  assert.equal(panel.bar()['aria-label'], '核对版本')
  await panel.poll()
  assert.equal(await panel.render(), false)
  assert.match(panel.text(), /重试更新.*查看错误详情/)
  panel.click('重试更新')
  assert.equal(await panel.render(), true)
})

test('重载时等待 V2 启动，旧进度接口消失后确认目标版本并打开新版概览', async () => {
  const progress = { phase: 'install', busy: true, latest: release.latest, startedAt: Date.now() }
  const navigations = []
  const location = { href: 'http://localhost/?panel=aurabot&aurabotTab=settings#test', replace: (href) => navigations.push(href) }
  let boot = { ok: true, version: release.current, bootId: 'v1' }
  const panel = mount({
    location,
    get: async (url) => {
      if (url === '/update/check') return release
      if (url === '/panel/bootstrap') return boot
      assert.equal(url, '/update/progress')
      return boot.ok && boot.version === release.current ? { ok: true, progress: { ...progress, phase: 'reload' } } : { ok: false, moduleOff: true }
    },
    post: async () => ({ ok: true, progress }),
  })
  await panel.render()
  await panel.render()
  assert.match(panel.text(), /自动重载插件/)
  await panel.click('确定')
  await panel.render()
  await panel.poll()
  await panel.render()
  assert.equal(panel.bar()['aria-label'], '加载新版')
  boot = { ok: false, code: 'BOOTSTRAPPING' }
  await panel.poll()
  await panel.render()
  assert.match(panel.text(), /等待 V2 就绪/)
  boot = { ok: true, version: '2.0.0-beta.29', bootId: 'other' }
  await panel.poll()
  assert.deepEqual(navigations, [])
  boot = { ok: true, version: release.latest, bootId: 'new' }
  await panel.poll()
  assert.deepEqual(navigations, ['http://localhost/?panel=aurabot&aurabotTab=overview&aurabotBoot=new#test'])
})

test('切回概览时可继续等待新版，同一实例不会循环刷新，超时不重复安装', async () => {
  let now = 100
  const progress = { phase: 'done', busy: false, latest: release.latest, startedAt: now, result: { ok: true, reloading: true } }
  const panel = mount({
    clock: { now: () => now },
    location: { href: 'http://localhost/?aurabotBoot=same', replace: () => assert.fail('重复刷新') },
    get: async (url) => url === '/panel/bootstrap' ? { ok: true, version: release.latest, bootId: 'same' } : { ok: true, progress },
  })
  await panel.render()
  assert.equal(await panel.render(), false)
  await panel.poll()
  now += 61000
  await panel.poll()
  await panel.render()
  assert.match(panel.text(), /无法确认 V2.*刷新页面/)
  assert.doesNotMatch(panel.text(), /重试更新/)
})
