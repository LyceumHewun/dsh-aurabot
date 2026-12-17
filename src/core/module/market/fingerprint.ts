import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function fileDigest(file: string) {
  try {
    const stat = lstatSync(file)
    if (stat.isFile() && stat.size <= 64 * 1024 * 1024)
      return createHash('sha256').update(readFileSync(file)).digest('hex')
  } catch {}
  return ''
}

export function treeDigest(entries: Iterable<[string, Buffer]>) {
  const rows = Array.from(entries, ([name, bytes]) =>
    JSON.stringify([name, createHash('sha256').update(bytes).digest('hex')]),
  )
  return createHash('sha256').update(rows.sort().join('\n')).digest('hex')
}

export function directoryDigest(root: string, metadata: string) {
  let total = 0
  function* walk(dir: string, prefix = ''): Generator<[string, Buffer]> {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name
      if (name === metadata) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) yield* walk(path, name + '/')
      else {
        if (!entry.isFile() || (total += lstatSync(path).size) > 64 * 1024 * 1024)
          throw Error('无法验证插件目录')
        yield [name, readFileSync(path)]
      }
    }
  }
  try {
    if (lstatSync(root).isDirectory()) return treeDigest(walk(root))
  } catch {}
  return ''
}
