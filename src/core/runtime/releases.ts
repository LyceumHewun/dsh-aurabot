import { updateJson } from '../net/update-fetch.ts'
import type { GithubMirrorOptions } from '../config/github-mirrors.ts'
import type { DownloadTransport } from '../net/github-download.ts'
import { legacyManifest, releaseManifest, releaseRows, withFallback } from './update-index.ts'
import { compareVersions } from './update.ts'

export type PackageRelease = { version: string; url: string; sha256: string; size: number }
const cache = new Map<string, { until: number; rows: Promise<any[]> }>()
function timeout(signal?: AbortSignal) {
  const limit = AbortSignal.timeout(12000)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

async function github(
  repo: string,
  signal: AbortSignal | undefined,
  mirrors: GithubMirrorOptions,
  fetcher?: DownloadTransport['fetcher'],
) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) throw Error('无效仓库')
  const key = JSON.stringify([repo, mirrors])
  const hit = cache.get(key)
  if (hit && hit.until > Date.now()) return hit.rows
  const load = async () => {
    const rows = []
    for (let page = 1; page <= 10; page++) {
      const data = await updateJson(
        'https://api.github.com/repos/' + repo + '/releases?per_page=100&page=' + page,
        timeout(signal),
        mirrors,
        fetcher,
      )
      if (!Array.isArray(data)) throw Error('发行清单无效')
      rows.push(...data)
      if (data.length < 100) break
    }
    return rows
  }
  if (signal) return load()
  if (cache.size >= 16) cache.delete(cache.keys().next().value!)
  const rows = load().catch((e) => {
    cache.delete(key)
    throw e
  })
  cache.set(key, { until: Date.now() + 300000, rows })
  return rows
}
export function packagesOf(
  rows: any[],
  repo: string,
  prefix: string,
  framework = false,
): PackageRelease[] {
  const result: PackageRelease[] = []
  for (const row of rows) {
    if (row.draft || !row.tag_name?.startsWith(prefix)) continue
    const version = row.tag_name.slice(prefix.length)
    if (
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ||
      (framework && !version.startsWith('2.'))
    )
      continue
    const file = framework ? 'aurabot-' + version + '.tgz' : row.tag_name + '.zip'
    const url = 'https://github.com/' + repo + '/releases/download/' + row.tag_name + '/' + file
    const asset = row.assets?.find(
      (a) => a.name === file && a.browser_download_url === url && a.state === 'uploaded',
    )
    if (
      !asset ||
      !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 1 ||
      asset.size > (framework ? 128 : 25) * 1024 * 1024
    )
      continue
    result.push({ version, url, size: asset.size, sha256: asset.digest.slice(7) })
  }
  return result.sort((a, b) => compareVersions(b.version, a.version))
}
export async function frameworkVersions(signal?: AbortSignal, mirrors: GithubMirrorOptions = {}) {
  const repo = 'aureth-labs/dsh-aurabot'
  const parse = (rows: any[]) => {
    const versions = packagesOf(rows, repo, 'v', true)
    if (!versions.length) throw Error('没有可校验的 V2 发行包')
    return versions
  }
  return withFallback(signal,
    async () => parse(releaseRows(await updateJson(releaseManifest, timeout(signal), mirrors))),
    () => withFallback(signal, async () => parse(await github(repo, signal, mirrors)), async () => {
      const data = await updateJson(legacyManifest, timeout(signal), mirrors) as { name: string; releases?: unknown[] }
      if (data.name !== 'dsh-aurabot-qq' || !Array.isArray(data.releases)) throw Error('发行清单无效')
      return parse(data.releases)
    }),
  )
}
export async function pluginVersions(
  entry: { version: string; artifact: { url: string } },
  transport?: DownloadTransport,
) {
  const match =
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/download\/([\w.-]+-v)([^/]+)\/([^/]+)$/.exec(
      entry.artifact.url,
    )
  if (!match || match[3] !== entry.version || match[4] !== match[2] + match[3] + '.zip') return []
  const [, repo, prefix] = match
  return packagesOf(
    await github(repo, undefined, transport?.mirrors || {}, transport?.fetcher),
    repo,
    prefix,
  ).filter((p) => compareVersions(p.version, entry.version) < 0)
}
