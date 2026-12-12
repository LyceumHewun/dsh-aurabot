import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUpdateApplier, installV2, linkInstallOf, selectedMirrors, updatePlan } from '../src/core/update.js'

const pkg = { name: 'dsh-aurabot-qq', version: '1.3.2' }
const plan = { ok: true, newer: true, ...updatePlan({ latest: '2.0.0-beta.30', mirror: selectedMirrors({ mirror: 'ghfast' })[0] }) }
const body = { confirm: true, version: plan.latest, mirror: plan.mirror }

test('只安装明确确认且二次检查一致的版本和镜像，拒绝并发及重复安装', async () => {
  let installs = 0
  const apply = createUpdateApplier({
    check: async ({ force, confirmedMirror }) => {
      assert.equal(force, true)
      assert.equal(confirmedMirror, body.mirror)
      return plan
    },
    install: async (actual) => { installs++; assert.equal(actual, plan); return { ok: true } },
  })
  assert.equal((await apply({})).ok, false)
  assert.equal((await apply({ ...body, confirm: false })).ok, false)
  assert.equal((await apply({ ...body, version: '2.0.0' })).ok, false)
  assert.equal(installs, 0)
  const first = apply({ ...body, installUrl: 'https://untrusted.test/x.tgz' })
  assert.equal((await apply(body)).ok, false)
  assert.match((await first).message, /重启 DSH.*备份后迁移/)
  assert.equal((await apply(body)).ok, true)
  assert.equal(installs, 1)
})

test('DSH 管理器按镜像 URL 和期望包名、版本安装，失败时不尝试直连', async () => {
  const calls = []
  const manager = {
    listBundles: async () => [{ ...pkg, installed: true, availability: 'profile' }],
    installBundle: async (...args) => { calls.push(args); return { application: calls.length === 1 ? 'failed' : 'restart-required' } },
  }
  const apply = createUpdateApplier({
    check: async () => plan,
    install: (plan) => installV2({ pkg, manager, plan }),
  })
  assert.equal((await apply(body)).ok, false)
  assert.deepEqual(calls, [[plan.installUrl, { enabled: true, expected: { name: pkg.name, version: body.version } }]])
  assert.equal((await apply(body)).ok, true)
  assert.equal(calls.length, 2)
})

test('HMR 走当前宿主 CLI，失败不切换直连，必须核对安装结果', async (t) => {
  const profileDir = mkdtempSync(join(tmpdir(), 'aurabot-cli-'))
  t.after(() => rmSync(profileDir, { recursive: true, force: true }))
  const dir = join(profileDir, 'node_modules', pkg.name)
  mkdirSync(dir, { recursive: true })
  const runCli = async (args) => { assert.deepEqual(args, plan.args); return { ok: true } }
  const install = () => installV2({ pkg, hmr: true, profileDir, plan, runCli })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
  assert.equal((await install()).ok, false)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, version: plan.latest }))
  assert.equal((await install()).ok, true)
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [pkg.name]: 'link:dev' } }))
  assert.equal((await install()).ok, false)
})

test('本地 link: 安装保护：读 profile package.json，只认 link: 依赖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-update-link-'))
  try {
    const pkg = (dependencies) => { writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'profile', dependencies })) }
    pkg({ 'dsh-aurabot-qq': 'link:/home/ubuntu/work/dsh-aurabot-qq' })
    assert.equal(linkInstallOf({ profileDir: dir, packageName: 'dsh-aurabot-qq' }), 'link:/home/ubuntu/work/dsh-aurabot-qq')
    pkg({ 'dsh-aurabot-qq': 'github:aureth-labs/dsh-aurabot-qq#v1.2.0' })
    assert.equal(linkInstallOf({ profileDir: dir, packageName: 'dsh-aurabot-qq' }), '', '正常安装不能被 link 保护误判')
    pkg({})
    assert.equal(linkInstallOf({ profileDir: dir, packageName: 'dsh-aurabot-qq' }), '')
    assert.equal(linkInstallOf({ profileDir: '', packageName: 'dsh-aurabot-qq' }), '', '没有 profile 目录时按无保护处理')
    writeFileSync(join(dir, 'package.json'), '{bad json')
    assert.equal(linkInstallOf({ profileDir: dir, packageName: 'dsh-aurabot-qq' }), '', '坏 JSON 不能抛错中断更新')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
