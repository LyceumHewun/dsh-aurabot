import { acquireConfigLock } from '../../store/sqlite-lock.ts'
import {
  existsSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, isAbsolute, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { InvalidPluginPackage, pluginPackage } from '../../store/plugin-package.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { migrateSandbox } from './sandbox.ts'
import { legacyOneBot, migrateOneBot, oneBotModule } from './onebot.ts'
import { sectionsByPlugin } from '../plugin-sections.ts'
import { layoutPath, storageRoot } from '../../store/layout.ts'

type Parts = Record<string, any>
function regularFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('配置路径不是独立文件：' + path)
}
function parse(path: string) {
  regularFile(path)
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}
function migrateLocalPath(_key: string, value: unknown) {
  if (typeof value !== 'string' || !isAbsolute(value)) return value
  const path = relative(storageRoot(), value)
  if (isAbsolute(path)) return value
  const rel = path.split(sep)
  if (rel[0] === 'data' && rel[1] === 'plugins' && rel[2])
    return join(storageRoot(), layoutPath(['modules-data', ...rel.slice(2)].join('/')))
  if (
    !rel[0] ||
    rel[0] === '..' ||
    isAbsolute(rel[0]) ||
    ['logs', 'config', 'mappings', 'data'].includes(rel[0])
  )
    return value
  return join(storageRoot(), layoutPath(rel.join('/')))
}
function atomic(path: string, value: any) {
  const temp = path + '.tmp-' + randomUUID()
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  })
  renameSync(temp, path)
}
function split(cfg: Parts): Parts {
  const { ext = {}, modules = {}, botOverrides = {}, ...global } = cfg
  const parts: Parts = Object.create(null)
  parts.global = global
  for (const id of new Set([
    ...Object.keys(ext),
    ...Object.keys(modules),
    ...Object.keys(botOverrides),
    ...Object.keys(sectionsByPlugin),
  ])) {
    const sections: Parts = {}
    for (const key of sectionsByPlugin[id] || [])
      if (Object.hasOwn(global, key)) {
        sections[key] = global[key]
        delete global[key]
      }
    const hasOverrides =
      Object.hasOwn(botOverrides, id) &&
      botOverrides[id] &&
      Object.keys(botOverrides[id]).length > 0
    if (
      Object.keys(sections).length ||
      Object.hasOwn(ext, id) ||
      Object.hasOwn(modules, id) ||
      hasOverrides
    )
      parts['plugin-' + encodeURIComponent(id)] = {
        id,
        ...(Object.hasOwn(modules, id) && { state: modules[id] }),
        ...(Object.hasOwn(ext, id) && { settings: ext[id] }),
        ...(hasOverrides && { botOverrides: botOverrides[id] }),
        sections,
      }
  }
  return parts
}
function combine(parts: Parts) {
  const cfg = {
    ...parts.global,
    ext: Object.create(null),
    modules: Object.create(null),
    botOverrides: Object.create(null),
  }
  for (const [key, part] of Object.entries(parts)) {
    if (key === 'global') continue
    if (key !== 'plugin-' + encodeURIComponent(part.id)) throw Error('插件配置名称不一致：' + key)
    Object.assign(cfg, part.sections)
    if (part.settings !== undefined) cfg.ext[part.id] = part.settings
    if (part.state !== undefined) cfg.modules[part.id] = part.state
    if (part.botOverrides !== undefined) cfg.botOverrides[part.id] = part.botOverrides
  }
  return cfg
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
type Entry = { packageName?: string; id: string; instance: string; uuid: string }
const keyOf = (id: string, instance = '') => JSON.stringify([id, instance])
function child(dir: string, name: string) {
  const path = join(dir, name)
  mkdirSync(path, { recursive: true })
  if (relative(path, realpathSync.native(path))) throw Error('配置目录不能是链接：' + path)
  return path
}
function checked(entries: Entry[]): Map<string, Entry> {
  const result = new Map<string, Entry>()
  const ids = new Set<string>()
  if (!Array.isArray(entries)) throw Error('插件实例映射无效')
  for (const entry of entries) {
    pluginPackage(entry.id)
    const key = keyOf(entry.id, entry.instance)
    if (
      typeof entry.instance !== 'string' ||
      !UUID.test(entry.uuid) ||
      result.has(key) ||
      ids.has(entry.uuid)
    )
      throw Error('插件实例映射冲突')
    result.set(key, { ...entry, packageName: pluginPackage(entry.id) })
    ids.add(entry.uuid)
  }
  return result
}
function transaction<T>(
  operation: (
    dir: string,
    apply: (changes: Parts, preferred?: Entry[]) => void,
    read: () => Parts,
    mapping: () => Entry[],
  ) => T,
): T {
  const root = storageRoot()
  const dir = child(root, 'config')
  const index = join(child(root, 'mappings'), 'plugin-instances.json')
  const file = ({ id, uuid }: Entry) => {
    const [scope, name] = pluginPackage(id).split('/')
    return join(child(child(dir, scope), name), uuid + '.json')
  }
  const legacyFile = (name: string) => {
    if (name !== 'global' && !/^plugin-[\w.%@-]+$/.test(name)) throw Error('无效的配置文件名')
    return join(dir, name + '.json')
  }
  const write = (path: string, value: any) => {
    regularFile(path)
    if (value !== null) atomic(path, value)
    else if (existsSync(path)) unlinkSync(path)
  }
  regularFile(join(dir, '.lock.sqlite'))
  const lock = acquireConfigLock(join(dir, '.lock.sqlite'))
  const journal = join(dir, '.pending.json')
  function replay(job: Parts, recovering = false) {
    if (job.format === 3) {
      let entries: Map<string, Entry>
      try {
        entries = checked(job.entries)
      } catch (error) {
        if (!recovering || !(error instanceof InvalidPluginPackage)) throw error
        renameSync(journal, join(dir, '.rejected-' + randomUUID() + '.json'))
        return
      }
      for (const [key, value] of Object.entries(job.put)) write(file(entries.get(key)!), value)
      if ('global' in job) write(legacyFile('global'), job.global)
      atomic(index, [...entries.values()])
      for (const old of checked(job.retired).values()) write(file(old), null)
      for (const name of job.legacy) write(legacyFile(name), null)
    } else {
      for (const [name, value] of Object.entries(job)) write(legacyFile(name), value)
    }
    unlinkSync(journal)
  }
  try {
    if (existsSync(journal)) replay(parse(journal), true)
    if (!existsSync(index) && readdirSync(dir).some((name) => name.startsWith('@'))) {
      const recovered: Entry[] = []
      for (const scope of readdirSync(dir).filter((n) => /^@[a-z0-9._-]+$/i.test(n))) {
        for (const name of readdirSync(child(dir, scope))) {
          const parent = child(child(dir, scope), name)
          const files = readdirSync(parent).filter(
            (f) => UUID.test(f.slice(0, -5)) && f.endsWith('.json'),
          )
          const used = new Set<string>()
          for (const filename of files) {
            const main = parse(join(parent, filename))
            if (
              typeof main?.id !== 'string' ||
              !Object.hasOwn(main, 'sections') ||
              pluginPackage(main.id) !== scope + '/' + name
            )
              continue
            recovered.push({ id: main.id, instance: '', uuid: filename.slice(0, -5) })
            used.add(filename)
            for (const { uuid } of main.instanceFiles || []) {
              if (!uuid) continue
              if (!UUID.test(uuid)) throw Error('插件实例映射无效')
              const item = parse(join(parent, uuid + '.json'))
              recovered.push({ id: main.id, instance: item.id ?? item.name, uuid })
              used.add(uuid + '.json')
            }
          }
          if (files.some((f) => !used.has(f))) throw Error('插件配置缺少主实例记录：' + parent)
        }
      }
      checked(recovered)
      atomic(index, recovered)
    }
    let entries = checked(existsSync(index) ? parse(index) : [])
    function apply(changes: Parts, preferred: Entry[] = [], legacy: string[] = []) {
      if (!Object.keys(changes).length) return
      const imported = checked(preferred)
      const used = new Set([...entries.values()].map((e) => e.uuid))

      for (const [previous, current] of [
        [legacyOneBot, oneBotModule],
        ['sandbox', sandboxAdapterId],
      ]) {
        if (changes['plugin-' + previous] !== null) continue
        for (const entry of entries.values())
          if (
            entry.id === previous &&
            imported.get(keyOf(current, entry.instance))?.uuid === entry.uuid
          )
            used.delete(entry.uuid)
      }
      const next = new Map(entries)
      const put: Parts = Object.create(null)
      const keep = (id: string, instance: string, value: any) => {
        const key = keyOf(id, instance)
        const candidate = imported.get(key)
        const entry =
          entries.get(key) ||
          (candidate && !used.has(candidate.uuid)
            ? candidate
            : { id, instance, uuid: UUID.test(instance) && !used.has(instance) ? instance : randomUUID() })
        used.add(entry.uuid)
        next.set(key, entry)
        if (!entries.has(key) || !isDeepStrictEqual(parse(file(entry)), value)) put[key] = value
        return entry.uuid
      }
      for (const [name, value] of Object.entries(changes)) {
        if (name === 'global') continue
        const id = decodeURIComponent(name.slice(7))
        pluginPackage(id)
        if (name !== 'plugin-' + encodeURIComponent(id) || (value && value.id !== id))
          throw Error('插件配置名称不一致')
        for (const [key, e] of entries) if (e.id === id) next.delete(key)
        if (!value) continue
        const main = structuredClone(value)
        const instances = main.settings?.instances
        if (Array.isArray(instances)) {
          const seen = new Set<string>()
          main.instanceFiles = instances.map((item) => {
            const name = item?.id ?? item?.name
            if (typeof name !== 'string' || !name || seen.has(name)) return { inline: item }
            seen.add(name)
            return { uuid: keep(id, name, item) }
          })
          delete main.settings.instances
        }
        keep(id, '', main)
      }
      const job = {
        format: 3,
        entries: [...next.values()],
        put,
        retired: [...entries].filter(([key]) => !next.has(key)).map(([, e]) => e),
        legacy,
        ...(Object.hasOwn(changes, 'global') && { global: changes.global }),
      }
      atomic(journal, job)
      replay(job)
      entries = next
    }
    const legacy = readdirSync(dir)
      .filter((name) => name.startsWith('plugin-') && name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
    if (legacy.length) {
      const changes: Parts = Object.create(null)
      for (const name of legacy) {
        const part = parse(legacyFile(name))
        if (entries.has(keyOf(part.id))) throw Error('新旧插件配置同时存在：' + part.id)
        changes[name] = JSON.parse(JSON.stringify(part), migrateLocalPath)
      }
      if (existsSync(legacyFile('global')))
        changes.global = JSON.parse(JSON.stringify(parse(legacyFile('global'))), migrateLocalPath)
      apply(changes, [], legacy)
    }
    const read = () => {
      const parts: Parts = Object.create(null)
      if (existsSync(legacyFile('global'))) parts.global = parse(legacyFile('global'))
      const byUuid = new Map([...entries.values()].map((e) => [e.uuid, e]))
      for (const entry of entries.values()) {
        if (entry.instance) continue
        const main = parse(file(entry))
        if (main.id !== entry.id) throw Error('插件配置与映射不符')
        if (main.instanceFiles) {
          main.settings.instances = main.instanceFiles.map((ref) => {
            if (Object.hasOwn(ref, 'inline')) return ref.inline
            const item = byUuid.get(ref.uuid)
            if (!item?.instance || item.id !== entry.id) throw Error('插件实例配置与映射不符')
            return parse(file(item))
          })
          delete main.instanceFiles
        }
        parts['plugin-' + encodeURIComponent(entry.id)] = main
      }
      return parts
    }
    return operation(dir, apply, read, () => [...entries.values()])
  } finally {
    lock.close()
  }
}
function delta(old: Parts, next: Parts) {
  const changes = Object.create(null)
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (!isDeepStrictEqual(old[key], next[key])) changes[key] = next[key] ?? null
  }
  return changes
}
export function backupSettings() {
  readSettings()
  return transaction((_dir, _apply, read, mapping) => ({
    ...combine(read()),
    $pluginInstances: mapping(),
  }))
}
export function readSettings() {
  return transaction((dir, apply, read, mapping) => {
    let parts = read()
    const legacy = join(dir, 'import.json')
    if (existsSync(legacy)) {
      const { $pluginInstances = [], ...config } = JSON.parse(
        JSON.stringify(parse(legacy)),
        migrateLocalPath,
      )
      const next = split(config)
      apply(delta(parts, next), $pluginInstances)
      unlinkSync(legacy)
      parts = next
    }
    const hasOneBot = Object.hasOwn(parts, 'plugin-' + legacyOneBot)

    const config = combine(hasOneBot ? structuredClone(parts) : parts)
    const rename = new Map<string, string>()
    if (hasOneBot && migrateOneBot(config)) rename.set(legacyOneBot, oneBotModule)
    if (migrateSandbox(config)) rename.set('sandbox', sandboxAdapterId)
    if (rename.size) {
      const renamed = mapping()
        .filter((entry) => rename.has(entry.id))
        .map((entry) => ({ ...entry, id: rename.get(entry.id)! }))
      const next = split(config)
      apply(delta(parts, next), renamed)
      return combine(next)
    }
    return config
  })
}
function mergeChanges(previous: any, desired: any, stored: any, observed: any): any {
  if (isDeepStrictEqual(previous, desired)) return stored
  if (isDeepStrictEqual(stored, desired) || isDeepStrictEqual(stored, observed)) return desired
  const record = (value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
  if (record(stored) && record(desired) && record(previous)) {
    const result = { ...stored }
    for (const field of new Set([...Object.keys(previous), ...Object.keys(desired)])) {
      const merged = mergeChanges(previous[field], desired[field], stored[field], observed?.[field])
      if (merged === undefined) delete result[field]
      else result[field] = merged
    }
    return result
  }
  throw Error('配置已被其他进程修改，请刷新后再保存')
}

export function writeSettings(next: Parts, previous: Parts, observed: Parts = previous) {
  const target = split(JSON.parse(JSON.stringify(next)))
  const baseline = split(JSON.parse(JSON.stringify(previous)))
  const expected = observed === previous ? baseline : split(observed)
  return transaction((dir, apply, read) => {
    const stored = read()
    if (!Object.hasOwn(stored, 'global')) {
      apply(delta(stored, target))
      return combine(target)
    }
    const changes: Parts = Object.create(null)
    for (const key of Object.keys(delta(baseline, target))) {
      const value = mergeChanges(baseline[key], target[key], stored[key], expected[key])
      if (isDeepStrictEqual(stored[key], value)) continue
      changes[key] = value ?? null
      if (value === undefined) delete stored[key]
      else stored[key] = value
    }
    apply(changes)
    return combine(stored)
  })
}
