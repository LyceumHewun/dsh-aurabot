import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { imageSize, mimeOf } from '../../../src/core/message/media/inspect.ts'

export interface GalleryItem {
  id: string
  sha256: string
  category: string
  file: string
  name: string
  tags: string[]
  note: string
  mime: string
  width: number
  height: number
  bytes: number
  source: string
  addedBy: string
  chatId: string
  at: number
}

interface GalleryIndexFile {
  version: number
  items: GalleryItem[]
}

export interface GalleryStoreOptions {
  maxItems?: number
}

const DEFAULT_CATEGORY = '默认'
const RESERVED_WIN_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

export function sanitizeCategory(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 48)
  if (!cleaned || cleaned === '.' || cleaned === '..' || RESERVED_WIN_NAME.test(cleaned)) {
    return DEFAULT_CATEGORY
  }
  return cleaned
}

export function cleanTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、\r\n]+/) : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of list) {
    const tag = String(entry ?? '')
      .trim()
      .slice(0, 32)
    if (!tag || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    out.push(tag)
    if (out.length >= 24) break
  }
  return out
}

function safeExt(mime: string, fallbackName = ''): string {
  if (EXT_BY_MIME[mime]) return EXT_BY_MIME[mime]
  const ext = extname(fallbackName).toLowerCase().replace(/^\./, '')
  if (ext === 'jpeg') return 'jpg'
  if (['png', 'jpg', 'gif', 'webp', 'bmp'].includes(ext)) return ext
  return 'png'
}

function insideRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return Boolean(rel && !rel.startsWith('..') && !isAbsolute(rel))
}

function toPosixRelative(root: string, abs: string): string {
  return relative(resolve(root), resolve(abs)).split('\\').join('/')
}

function removeDirIfEmpty(dirPath: string, root: string) {
  if (!insideRoot(root, dirPath)) return
  try {
    if (existsSync(dirPath) && readdirSync(dirPath).length === 0) {
      rmSync(dirPath, { recursive: false, force: true })
    }
  } catch {}
}

function imageMime(buf: Buffer, filename = ''): string {
  const detected = mimeOf(buf)
  if (detected.startsWith('image/')) return detected
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  const ext = extname(filename).toLowerCase()
  if (ext === '.bmp' && buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  return ''
}

export function createGalleryStore(rootDir: string, opts: GalleryStoreOptions = {}) {
  const root = resolve(rootDir)
  const indexFile = join(root, 'index.json')
  const maxItems = Math.max(50, Math.min(5000, Number(opts.maxItems) || 500))

  function ensureRoot() {
    mkdirSync(root, { recursive: true })
  }

  function readIndex(): GalleryIndexFile {
    if (!existsSync(indexFile)) return { version: 1, items: [] }
    try {
      const parsed = JSON.parse(readFileSync(indexFile, 'utf8'))
      if (parsed && Array.isArray(parsed.items)) {
        return { version: 1, items: parsed.items }
      }
    } catch {}
    return { version: 1, items: [] }
  }

  function writeIndex(data: GalleryIndexFile) {
    ensureRoot()
    const tmp = `${indexFile}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: 1, items: data.items }, null, 2) + '\n', 'utf8')
    renameSync(tmp, indexFile)
  }

  function resolveItemPath(item: { file: string }): string | null {
    const abs = resolve(root, String(item.file || ''))
    return insideRoot(root, abs) ? abs : null
  }

  function syncDisk(): GalleryIndexFile {
    const data = readIndex()
    if (!existsSync(root)) return data
    let changed = false
    const kept: GalleryItem[] = []
    const indexedFiles = new Set<string>()
    for (const item of data.items) {
      const abs = resolveItemPath(item)
      if (!abs || !existsSync(abs)) {
        changed = true
        continue
      }
      const normFile = toPosixRelative(root, abs)
      if (item.file !== normFile) {
        item.file = normFile
        changed = true
      }
      indexedFiles.add(normFile.toLowerCase())
      kept.push(item)
    }
    const scanFolder = (folder: string, category: string) => {
      let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }> = []
      try {
        entries = readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const ext = extname(entry.name).toLowerCase()
        if (!IMAGE_EXTS.has(ext)) continue
        const abs = join(folder, entry.name)
        const rel = toPosixRelative(root, abs)
        if (indexedFiles.has(rel.toLowerCase())) continue
        try {
          const buf = readFileSync(abs)
          const mime = imageMime(buf, entry.name)
          if (!mime) continue
          const sha256 = createHash('sha256').update(buf).digest('hex')
          const size = imageSize(buf)
          const stat = statSync(abs)
          const id = sha256.slice(0, 12)
          kept.push({
            id,
            sha256,
            category,
            file: rel,
            name: basename(entry.name, ext).slice(0, 60),
            tags: [],
            note: '',
            mime,
            width: size.width,
            height: size.height,
            bytes: buf.length,
            source: 'local-folder',
            addedBy: '',
            chatId: '',
            at: Math.round(stat.mtimeMs || Date.now()),
          })
          indexedFiles.add(rel.toLowerCase())
          changed = true
        } catch {}
      }
    }
    scanFolder(root, DEFAULT_CATEGORY)
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        scanFolder(join(root, entry.name), sanitizeCategory(entry.name))
      }
    } catch {}
    if (changed) {
      data.items = kept
      writeIndex(data)
    }
    return data
  }

  function save(input: {
    buffer: Buffer
    category: string
    name?: string
    tags?: string[] | string
    note?: string
    source?: string
    addedBy?: string
    chatId?: string
  }) {
    const buf = input.buffer
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('图片内容为空')
    const mime = imageMime(buf)
    if (!mime) throw new Error('不是有效的图片格式（仅支持 png / jpg / gif / webp / bmp）')
    const data = syncDisk()
    const category = sanitizeCategory(input.category)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const tags = cleanTags(input.tags)
    const name = String(input.name ?? '')
      .trim()
      .slice(0, 80)
    const note = String(input.note ?? '')
      .trim()
      .slice(0, 300)
    const existing = data.items.find((item) => item.sha256 === sha256)
    if (existing) {
      const prevCategory = existing.category
      if (category && category !== existing.category) {
        const oldAbs = resolveItemPath(existing)
        const ext = safeExt(existing.mime || mime, existing.file)
        const nextDir = join(root, category)
        mkdirSync(nextDir, { recursive: true })
        const nextAbs = join(nextDir, `${existing.id}.${ext}`)
        if (oldAbs && existsSync(oldAbs) && oldAbs !== nextAbs) {
          renameSync(oldAbs, nextAbs)
          removeDirIfEmpty(resolve(oldAbs, '..'), root)
        } else if (!existsSync(nextAbs)) {
          writeFileSync(nextAbs, buf)
        }
        existing.category = category
        existing.file = toPosixRelative(root, nextAbs)
      }
      if (name) existing.name = name
      if (tags.length) existing.tags = cleanTags([...(existing.tags || []), ...tags])
      if (note) existing.note = note
      writeIndex(data)
      return {
        item: existing,
        deduplicated: true,
        movedFrom: prevCategory !== existing.category ? prevCategory : '',
        absPath: resolveItemPath(existing) || '',
      }
    }
    if (data.items.length >= maxItems) {
      throw new Error(`当前人格图库已达数量上限（${maxItems} 张），请先清理旧图片`)
    }
    const ext = safeExt(mime)
    let id = sha256.slice(0, 12)
    if (data.items.some((item) => item.id === id)) {
      id = sha256.slice(0, 16)
    }
    const folder = join(root, category)
    mkdirSync(folder, { recursive: true })
    const abs = join(folder, `${id}.${ext}`)
    writeFileSync(abs, buf)
    const size = imageSize(buf)
    const item: GalleryItem = {
      id,
      sha256,
      category,
      file: toPosixRelative(root, abs),
      name: name || `${category}-${id.slice(0, 6)}`,
      tags,
      note,
      mime,
      width: size.width,
      height: size.height,
      bytes: buf.length,
      source: String(input.source || '').slice(0, 240),
      addedBy: String(input.addedBy || '').slice(0, 64),
      chatId: String(input.chatId || '').slice(0, 128),
      at: Date.now(),
    }
    data.items.push(item)
    writeIndex(data)
    return {
      item,
      deduplicated: false,
      movedFrom: '',
      absPath: abs,
    }
  }

  function categories() {
    const data = syncDisk()
    const map = new Map<string, number>()
    for (const item of data.items) {
      map.set(item.category, (map.get(item.category) || 0) + 1)
    }
    return [...map.entries()]
      .map(([category, count]) => ({
        category,
        count,
        folder: join(root, category),
      }))
      .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, 'zh-CN'))
  }

  function list(filter: { category?: string; query?: string; limit?: number } = {}) {
    const data = syncDisk()
    const wantCategory = String(filter.category ?? '').trim()
    const normCategory = wantCategory ? sanitizeCategory(wantCategory) : ''
    const queryTokens = String(filter.query ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    const limit = Math.max(1, Math.min(100, Number(filter.limit) || 30))
    const matched = data.items.filter((item) => {
      if (wantCategory) {
        const catLower = item.category.toLowerCase()
        if (
          item.category !== normCategory &&
          catLower !== wantCategory.toLowerCase() &&
          !catLower.includes(wantCategory.toLowerCase())
        ) {
          return false
        }
      }
      if (queryTokens.length) {
        const haystack = [item.category, item.name, ...(item.tags || []), item.note, item.file]
          .join(' ')
          .toLowerCase()
        if (!queryTokens.every((token) => haystack.includes(token))) return false
      }
      return true
    })
    matched.sort((a, b) => b.at - a.at)
    return {
      total: data.items.length,
      matched: matched.length,
      items: matched.slice(0, limit),
    }
  }

  function get(id: string) {
    const key = String(id || '').trim()
    if (!key) return null
    const data = syncDisk()
    const item = data.items.find((entry) => entry.id === key || entry.sha256 === key)
    if (!item) return null
    const absPath = resolveItemPath(item)
    if (!absPath || !existsSync(absPath)) return null
    return { item, absPath }
  }

  function update(id: string, patch: { name?: string; tags?: string[] | string; note?: string }) {
    const data = syncDisk()
    const item = data.items.find((entry) => entry.id === id)
    if (!item) return null
    if (patch.name !== undefined) {
      const nextName = String(patch.name).trim().slice(0, 80)
      if (nextName) item.name = nextName
    }
    if (patch.tags !== undefined) item.tags = cleanTags(patch.tags)
    if (patch.note !== undefined) item.note = String(patch.note).trim().slice(0, 300)
    writeIndex(data)
    return item
  }

  function move(id: string, targetCategory: string) {
    const data = syncDisk()
    const item = data.items.find((entry) => entry.id === id)
    if (!item) return null
    const nextCategory = sanitizeCategory(targetCategory)
    if (nextCategory === item.category) return { item, moved: false }
    const oldAbs = resolveItemPath(item)
    if (!oldAbs || !existsSync(oldAbs)) return null
    const ext = safeExt(item.mime, item.file)
    const nextDir = join(root, nextCategory)
    mkdirSync(nextDir, { recursive: true })
    const nextAbs = join(nextDir, `${item.id}.${ext}`)
    renameSync(oldAbs, nextAbs)
    removeDirIfEmpty(resolve(oldAbs, '..'), root)
    item.category = nextCategory
    item.file = toPosixRelative(root, nextAbs)
    writeIndex(data)
    return { item, moved: true }
  }

  function renameCategory(fromCategory: string, toCategory: string) {
    const data = syncDisk()
    const from = sanitizeCategory(fromCategory)
    const to = sanitizeCategory(toCategory)
    if (from === to) return { count: 0, from, to }
    const targets = data.items.filter((item) => item.category === from)
    if (!targets.length) return { count: 0, from, to }
    const nextDir = join(root, to)
    mkdirSync(nextDir, { recursive: true })
    for (const item of targets) {
      const oldAbs = resolveItemPath(item)
      if (!oldAbs || !existsSync(oldAbs)) continue
      const ext = safeExt(item.mime, item.file)
      const nextAbs = join(nextDir, `${item.id}.${ext}`)
      if (oldAbs !== nextAbs) renameSync(oldAbs, nextAbs)
      item.category = to
      item.file = toPosixRelative(root, nextAbs)
    }
    removeDirIfEmpty(join(root, from), root)
    writeIndex(data)
    return { count: targets.length, from, to }
  }

  function remove(id: string) {
    const data = syncDisk()
    const idx = data.items.findIndex((entry) => entry.id === id)
    if (idx < 0) return null
    const [item] = data.items.splice(idx, 1)
    const abs = resolveItemPath(item)
    if (abs && existsSync(abs)) {
      rmSync(abs, { force: true })
      removeDirIfEmpty(resolve(abs, '..'), root)
    }
    writeIndex(data)
    return item
  }

  return {
    root,
    syncDisk,
    indexed: (id: string, category: string) => readIndex().items.find(item => item.id === id && item.category === category),
    save,
    categories,
    list,
    get,
    update,
    move,
    renameCategory,
    remove,
    absPath: resolveItemPath,
  }
}
