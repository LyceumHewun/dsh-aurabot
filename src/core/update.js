import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assertPublicUrl } from './net.js'

const STAGE = { alpha: 1, beta: 2, rc: 3 }
const PLATFORM_LABEL = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const REPO = 'aureth-labs/dsh-aurabot'
const MANIFEST = 'https://raw.githubusercontent.com/' + REPO + '/v2/package.json'
const V2_VERSION = /^2\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** 比较 x.y.z、x.y.z-beta.n、x.y.z-rc.n：a > b 返回正数；同一版本号里 beta < rc < 正式版。 */
export function compareVersions(a, b) {
  const [ca, ba] = String(a || '0').split('-')
  const [cb, bb] = String(b || '0').split('-')
  const pa = ca.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = cb.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  if (!ba || !bb) return (ba ? 0 : 1) - (bb ? 0 : 1)
  const [sa, na] = ba.split('.')
  const [sb, nb] = bb.split('.')
  if (sa !== sb) return (STAGE[sa] || 0) - (STAGE[sb] || 0)
  return (parseInt(na, 10) || 0) - (parseInt(nb, 10) || 0)
}

/** 找 dsh CLI：桌面版优先用安装目录里的 cli，找不到就用 PATH 里的 dsh。 */
export function findCli({ platform = process.platform, exePath = process.execPath, resourcesPath = process.resourcesPath || '', env = process.env } = {}) {
  const bin = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const roots = []
  if (resourcesPath) roots.push(resourcesPath)
  if (exePath) {
    const dir = dirname(exePath)
    roots.push(platform === 'darwin' ? join(dir, '..', 'Resources') : join(dir, 'resources'))
  }
  if (platform === 'win32' && env.LOCALAPPDATA) roots.push(join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources'))
  for (const root of roots) {
    const p = join(root, 'runtime', 'cli', 'bin', bin)
    if (existsSync(p)) return { cli: p, mode: 'desktop', resourcesPath: root }
  }
  return { cli: 'dsh', mode: 'web', resourcesPath: '' }
}

/** 宿主环境：面板据此决定命令怎么写、显示哪个平台标签。 */
export function hostEnv(opts = {}) {
  const platform = opts.platform || process.platform
  const profile = opts.profile || process.env.DSH_PROFILE || 'desktop'
  const found = opts.cli ? { cli: opts.cli, mode: opts.mode || 'custom', resourcesPath: opts.resourcesPath || '' } : findCli({ ...opts, platform })
  return {
    platform,
    label: PLATFORM_LABEL[platform] || platform,
    mode: found.mode,
    modeLabel: found.mode === 'desktop' ? '桌面版' : found.mode === 'web' ? '网页版' : '自定义',
    profile,
    cli: found.cli,
    resourcesPath: found.resourcesPath,
    shell: platform === 'win32' ? 'powershell' : 'shell',
  }
}

// 仅使用能直接给 DSH 传递 .tgz URL 的镜像。EdgeOne / 香港使用迁移后的域名，避免重定向。
export const MIRROR_PRESETS = [
  { id: 'edgeone', label: 'EdgeOne', prefix: 'https://edgeone.gh-proxy.org/' },
  { id: 'hk', label: '香港', prefix: 'https://hk.gh-proxy.org/' },
  { id: 'ghproxy', label: 'GH Proxy', prefix: 'https://gh-proxy.com/' },
  { id: 'llkk', label: 'LLKK', prefix: 'https://gh.llkk.cc/' },
  { id: 'ghfast', label: 'ghfast.top', prefix: 'https://ghfast.top/' },
]

export function resolveMirror(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '')
  const key = raw.toLowerCase().replace(/^(https:\/\/(?:edgeone|hk)\.gh-proxy)\.com$/, '$1.org')
  if (key === 'gh-proxy') return 'https://gh-proxy.com/'
  const preset = MIRROR_PRESETS.find((p) => [p.id, new URL(p.prefix).host, p.prefix.slice(0, -1)].includes(key))
  if (preset) return preset.prefix
  // 自定义前缀也会作为 CLI 参数传递，只允许 HTTPS 主机和简单路径。
  if (!/^https:\/\/[\w.-]+(?::\d+)?(?:\/[\w.-]+)*$/i.test(raw)) return ''
  try {
    const url = new URL(raw + '/')
    if (/(^|\.)(github\.com|githubusercontent\.com|npmjs\.org|npmjs\.com)\.?$/i.test(url.hostname)) return ''
    return url.href
  } catch { return '' }
}

export function selectedMirrors({ mirror, proxies } = {}) {
  // 保留旧版指定的单一镜像。空配置自动并行，错误配置不能降级为直连。
  if (mirror) {
    const prefix = resolveMirror(mirror)
    if (!prefix) return []
    return [MIRROR_PRESETS.find((p) => p.prefix === prefix) || { prefix, label: new URL(prefix).host }]
  }
  return MIRROR_PRESETS.filter((p) => !proxies?.length || proxies.includes(p.id))
}

/**
 * 本地 `link:` 安装保护：读 profile 的 package.json，返回这个插件被 link 的依赖值（不是 link 返回空串）。
 * profileDir 为空、文件不存在、JSON 坏了都按「没有保护信息」处理，调用方继续正常更新流程。
 * readFile 可注入，方便单测不依赖真实 DSH profile。
 */
export function linkInstallOf({ profileDir = '', packageName = '', readFile = readFileSync } = {}) {
  if (!profileDir || !packageName) return ''
  try {
    const pkg = JSON.parse(readFile(join(profileDir, 'package.json'), 'utf8'))
    const dep = pkg?.dependencies?.[packageName]
    return typeof dep === 'string' && dep.startsWith('link:') ? dep : ''
  } catch (error) {
    return ''
  }
}

export function updatePlan({ latest, mirror, env = hostEnv() }) {
  if (!V2_VERSION.test(latest) || !mirror || resolveMirror(mirror.prefix) !== mirror.prefix) throw Error('无效的 V2 更新目标')
  if (!/^[\w.-]+$/.test(env.profile)) throw Error('无效的 DSH 配置名称')
  const tag = 'v' + latest
  const releaseUrl = 'https://github.com/' + REPO + '/releases'
  const installUrl = mirror.prefix + releaseUrl + '/download/' + tag + '/aurabot-' + latest + '.tgz'
  const args = ['plugin', '--profile', env.profile, 'add', installUrl]
  const command = (env.platform === 'win32' ? '& ' : '') + '"' + env.cli + '" ' + args.join(' ')
  return { tag, latest, mirror: mirror.prefix, mirrorLabel: mirror.label, installUrl, args, command, tagUrl: releaseUrl + '/tag/' + tag }
}

// 分支源码缺少 lib 和 dist。只在同一镜像既能识别 V2 清单、又能读取编译好的发布包时提示升级。
async function probe(mirror, { pkg, env, fetchImpl, signal }) {
  if (!mirror.id) await assertPublicUrl(mirror.prefix)
  const options = { signal, redirect: 'error', headers: { 'Cache-Control': 'no-cache' } }
  const response = await fetchImpl(mirror.prefix + MANIFEST, options)
  if (!response.ok) throw Error('清单 HTTP ' + response.status)
  const { name, version } = await response.json()
  if (name !== pkg.name || typeof version !== 'string' || !V2_VERSION.test(version)) throw Error('无效的 V2 清单')
  const plan = updatePlan({ latest: version, mirror, env })
  const archive = await fetchImpl(plan.installUrl, { ...options, headers: { Range: 'bytes=0-2' } })
  const reader = archive.body?.getReader()
  try {
    if (!archive.ok || !reader) throw Error('安装包 HTTP ' + archive.status)
    const magic = [0x1f, 0x8b, 0x08]
    let i = 0
    while (i < magic.length) {
      const { done, value } = await reader.read()
      if (done) throw Error('安装包不完整')
      for (const byte of value) {
        if (byte !== magic[i++]) throw Error('镜像没有返回 gzip 安装包')
        if (i === magic.length) break
      }
    }
  } finally {
    // 镜像可能忽略 Range，探测阶段不要下载整个包。
    await reader?.cancel()
  }
  return { ok: true, current: pkg.version, newer: compareVersions(version, pkg.version) > 0, ...plan }
}

export function createUpdateChecker({ pkg, log, env = hostEnv(), fetchImpl = fetch, settings = () => ({}) }) {
  let cache
  async function lookup(mirrors) {
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(12000)])
    try {
      return await Promise.any(mirrors.map((mirror) => probe(mirror, { pkg, env, fetchImpl, signal })))
    } catch (error) {
      log?.debug?.('V2 镜像检查失败', error.errors?.map((e) => e.message))
      return { ok: false, message: '无法通过所选 GitHub 镜像读取 V2 版本或安装包，请稍后重试或在「安全防护」更换镜像。' }
    } finally {
      stop.abort()
    }
  }
  return async function check({ force = false, confirmedMirror } = {}) {
    const mirrors = selectedMirrors(settings()).filter((m) => !confirmedMirror || m.prefix === confirmedMirror)
    if (!mirrors.length) return { ok: false, message: 'GitHub 镜像配置无效或已更改，请检查「安全防护」后重新检测。' }
    if (confirmedMirror) return lookup(mirrors)
    const key = mirrors.map((m) => m.prefix).join(',')
    if (cache?.key === key && (cache.pending || (!force && cache.until > Date.now()))) return cache.value
    const entry = { key, pending: true, value: lookup(mirrors) }
    cache = entry
    const result = await entry.value
    entry.pending = false
    entry.until = result.ok ? Date.now() + 10 * 60_000 : 0
    return result
  }
}

// HMR 宿主不允许管理器直接覆盖正在运行的插件，沿用 CLI 安装，再核对实际落盘的版本。
export async function installV2({ plan, pkg, manager, profileDir, hmr, runCli }) {
  if (linkInstallOf({ profileDir, packageName: pkg.name }) || process.env.AURABOT_DEV === '1') {
    return { ok: false, message: '当前为本地链接或开发模式，已保留源码，请在正式安装的 V1 中升级。' }
  }
  if (compareVersions(process.versions.node, '22.18.0') < 0) {
    return { ok: false, message: 'V2 需要 Node.js 22.18.0 或更高版本，请先更新 DSH 运行环境。' }
  }
  if (manager?.listBundles) {
    const bundle = (await manager.listBundles()).find((b) => b.name === pkg.name)
    if (!bundle?.installed || bundle.availability !== 'profile' || !bundle.version?.startsWith('1.')) {
      return { ok: false, message: '当前 DSH 配置中没有可替换的 V1 安装，请检查插件管理。' }
    }
  }
  if (manager?.installBundle && !hmr) {
    const expected = { name: pkg.name, version: plan.latest }
    const result = await manager.installBundle(plan.installUrl, { enabled: true, expected })
    if (['applied', 'restart-required'].includes(result?.application)) return { ok: true }
    return { ok: false, message: 'DSH 未能完成 V2 安装，请检查插件管理或更换 GitHub 镜像。' }
  }
  const result = await runCli(plan.args)
  if (!result.ok || !profileDir) return result
  const actual = JSON.parse(readFileSync(join(profileDir, 'node_modules', pkg.name, 'package.json'), 'utf8'))
  if (actual.name !== pkg.name || actual.version !== plan.latest) return { ok: false, message: '安装版本与确认的 V2 版本不符，请检查 DSH 插件管理。' }
  return result
}

// 浏览器只能确认显示过的版本和镜像。安装地址由服务端在锁内重新校验并生成。
export function createUpdateApplier({ check, install }) {
  let busy = false
  let installed
  return async (body) => {
    if (body?.confirm !== true || !body.version || !body.mirror) return { ok: false, message: '请先确认 V2 大版本升级和数据丢失风险。' }
    if (busy) return { ok: false, message: '正在更新，请稍候。' }
    if (installed) return installed
    busy = true
    try {
      const plan = await check({ force: true, confirmedMirror: body.mirror })
      if (!plan.ok) return plan
      if (!plan.newer || plan.latest !== body.version || plan.mirror !== body.mirror) return { ok: false, message: 'V2 版本或镜像已变化，请重新检测并确认。' }
      const result = await install(plan)
      if (!result.ok) return result
      installed = { ok: true, message: '已通过 ' + plan.mirrorLabel + ' 安装 v' + plan.latest + '。请重启 DSH，在 V2 引导中选择「备份后迁移」，再核对人格和记忆。' }
      return installed
    } catch (error) {
      return { ok: false, message: 'V2 更新失败：' + error.message }
    } finally {
      busy = false
    }
  }
}

/** CHANGELOG.md 里某个版本那一段（「## 0.3.0」到下一个「## 」）。 */
export function changelogSection(text, version) {
  const lines = String(text || '').split(/\r?\n/)
  const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${String(version).replace(/\./g, '\\.')}\\b`).test(l))
  if (start < 0) return ''
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim()
}
