import { ID_RE } from '../loader.ts'

export const LOCAL_REGISTRY = 'aurabot:local-market'
export const REGISTRY_URL =
  'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot-qq-market-dev/market/market.json'
export const PAGES_URL = 'https://aureth-labs.github.io/dsh-aurabot-qq-market-dev/market.json'
export const MAX_ZIP_BYTES = 25 * 1024 * 1024

export interface CommunityModuleEntry {
  kind?: 'plugin' | 'adapter' | 'service'
  updatedAt?: string
  id: string
  owner: string
  name: string
  version: string
  packageName?: string
  displayName?: string
  source: string
  minPluginVersion: string
  api: number
  provides?: string[]
  requires?: string[]
  artifact: { url: string; size: number; sha256: string; mirror?: string }
}

export interface CommunityScriptEntry {
  id: string
  name: string
  description?: string
  version?: string
  author?: string
  tags?: string[]
  source: string
  rawUrl: string
  mirror?: string
  size: number
  sha256: string
}

export interface CommunityIndex {
  personas?: {
    id: string
    name: string
    description?: string
    tags?: string[]
    referenceImages?: string[]
    size: number
    sha256: string
    source?: string
    rawUrl?: string
    downloads?: number
    downloadUrl?: string
  }[]
  scripts?: CommunityScriptEntry[]
  schema: 2
  generatedAt: string
  entries: CommunityModuleEntry[]
  revoked?: { id: string; versions: string[]; reason: string }[]
}

export function parseCatalog(value: unknown): CommunityIndex {
  const index = value as CommunityIndex
  if (index?.schema !== 2 || !Array.isArray(index.entries))
    throw new Error('请选择 schema 2 的 V2 插件市场索引')
  const ids = new Set<string>()
  if (index.personas !== undefined && !Array.isArray(index.personas))
    throw Error('人格市场索引格式错误')
  const personaIds = new Set<string>()
  for (const card of index.personas ?? []) {
    if (
      !card ||
      typeof card.id !== 'string' ||
      !/^[a-z0-9_-]{1,40}$/.test(card.id) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(card.id) ||
      personaIds.has(card.id) ||
      typeof card.name !== 'string' ||
      !card.name.trim() ||
      typeof card.sha256 !== 'string' ||
      (card.description !== undefined && typeof card.description !== 'string') ||
      ((card.rawUrl !== undefined || card.source !== undefined) &&
        (typeof card.rawUrl !== 'string' ||
          !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[a-f0-9]{40}\/[^?#\s]+\.md$/i.test(
            card.rawUrl,
          ) ||
          typeof card.source !== 'string' ||
          !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^?#\s]+\.md$/i.test(card.source))) ||
      (card.downloads !== undefined &&
        (!Number.isSafeInteger(card.downloads) || card.downloads < 0)) ||
      (card.downloadUrl !== undefined &&
        (typeof card.downloadUrl !== 'string' ||
          !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/market-latest\//.test(
            card.downloadUrl,
          ))) ||
      (card.tags !== undefined &&
        (!Array.isArray(card.tags) || !card.tags.every((tag) => typeof tag === 'string'))) ||
      (card.referenceImages !== undefined &&
        (!Array.isArray(card.referenceImages) ||
          card.referenceImages.length > 8 ||
          !card.referenceImages.every(
            (url) => typeof url === 'string' && /^https?:\/\//i.test(url),
          ))) ||
      !/^[a-f0-9]{64}$/.test(card.sha256) ||
      !Number.isSafeInteger(card.size) ||
      card.size < 1 ||
      card.size > 262144
    ) {
      throw Error('人格市场条目无效或 ID 重复')
    }
    personaIds.add(card.id)
  }
  if (index.scripts !== undefined && !Array.isArray(index.scripts))
    throw Error('脚本市场索引格式错误')
  const scriptIds = new Set<string>()
  for (const script of index.scripts ?? []) {
    if (
      !script ||
      typeof script.id !== 'string' ||
      !/^[a-z][a-z0-9-]{1,39}$/.test(script.id) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(script.id) ||
      scriptIds.has(script.id) ||
      typeof script.name !== 'string' ||
      !script.name.trim() ||
      (script.description !== undefined && typeof script.description !== 'string') ||
      (script.version !== undefined && typeof script.version !== 'string') ||
      (script.author !== undefined && typeof script.author !== 'string') ||
      (script.tags !== undefined &&
        (!Array.isArray(script.tags) || !script.tags.every((tag) => typeof tag === 'string'))) ||
      typeof script.source !== 'string' ||
      !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^?#\s]+\.m?js$/i.test(script.source) ||
      typeof script.rawUrl !== 'string' ||
      !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[a-f0-9]{40}\/[^?#\s]+\.m?js$/i.test(
        script.rawUrl,
      ) ||
      (script.mirror !== undefined &&
        script.mirror !== 'artifacts/' + script.sha256 + '.js' &&
        script.mirror !== 'artifacts/' + script.sha256 + '.mjs') ||
      typeof script.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(script.sha256) ||
      !Number.isSafeInteger(script.size) ||
      script.size < 1 ||
      script.size > 262144
    ) {
      throw Error('脚本市场条目无效或 ID 重复')
    }
    scriptIds.add(script.id)
  }
  for (const entry of index.entries) {
    if (
      !entry ||
      !ID_RE.test(entry.id) ||
      !entry.id.startsWith(entry.owner + '/') ||
      !/^[a-z0-9][a-z0-9-]{0,39}$/.test(entry.name) ||
      typeof entry.version !== 'string' ||
      typeof entry.minPluginVersion !== 'string' ||
      !Number.isInteger(entry.api) ||
      (entry.provides !== undefined &&
        (!Array.isArray(entry.provides) || !entry.provides.every((id) => typeof id === 'string'))) ||
      (entry.requires !== undefined &&
        (!Array.isArray(entry.requires) || !entry.requires.every((id) => typeof id === 'string')))
    ) {
      throw new Error('市场条目的包名、依赖或版本不完整')
    }
    if (entry.packageName !== undefined) {
      const allowed = [entry.name, '@' + entry.owner + '/' + entry.name]
      if (['shangxueink', 'aureth-labs'].includes(entry.owner))
        allowed.push('@aurabot-plugin/' + entry.name)
      if (!allowed.includes(entry.packageName)) throw Error('插件包名与市场来源不一致：' + entry.id)
    }
    if (ids.has(entry.id)) throw new Error('市场包含重复包名 ' + entry.id)
    ids.add(entry.id)
    const artifact = entry.artifact
    if (
      !artifact ||
      !/^https:\/\//i.test(artifact.url) ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
      (artifact.mirror !== undefined &&
        artifact.mirror !== 'artifacts/' + artifact.sha256 + '.zip') ||
      !Number.isSafeInteger(artifact.size) ||
      artifact.size <= 0 ||
      artifact.size > MAX_ZIP_BYTES
    ) {
      throw new Error(entry.id + ' 的发行包信息无效')
    }
  }

  return index.personas
    ? { ...index, personas: index.personas.filter((card) => card.id !== 'dafeiyu') }
    : index
}
