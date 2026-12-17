import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'minato'
import { importLegacyTables } from '../../store/migrations/sqlite.ts'
import { beijingDayKey } from './day.ts'
import { legacyAccount, profileKey } from './account.ts'
import type { UsageRow, SessionCursor } from './usage.ts'

declare module 'minato' {
  interface Tables {
    usage_entry: Required<UsageRow>
    usage_cursor: { id: string; at: number; value: SessionCursor }
    usage_meta: { key: string; value: number }
  }
}
export const count = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0

function records(db: Database, cycles = new Map<string, number>()) {
  return {
    async put(row: UsageRow, mayReplace = false) {
      let account = row.account ?? legacyAccount(row.chat)
      if (mayReplace && row.id && cycles.size) {
        const [prior] = await db.get('usage_entry', { id: row.id }, ['chat', 'account', 'cycle'])
        if (prior) {
          account = prior.account ?? legacyAccount(prior.chat)
          if ((prior.cycle || 0) !== (cycles.get(profileKey(account)) ?? cycles.get(account) ?? 0)) return
        }
      }
      await db.upsert('usage_entry', [
        {
          id: row.id || randomUUID(),
          at: row.at,
          module: row.module || '',
          chat: row.chat || '',
          provider: row.provider || '',
          model: row.model || '',
          in: count(row.in),
          out: count(row.out),
          cached: count(row.cached),
          written: count(row.written),
          runs: count(row.runs) || 1,
          task: row.task || '',
          parts: row.parts ?? null,
          account,
          cycle: cycles.get(account) || 0,
        },
      ])
    },
    async module(id: string) {
      return (await db.get('usage_entry', { id }, ['module']))[0]?.module
    },
    async cursor(id: string) {
      return (await db.get('usage_cursor', { id }))[0]?.value
    },
    save: (id: string, value: SessionCursor) =>
      db.upsert('usage_cursor', [{ id, at: value.at, value }]),
  }
}
export async function openUsage(db: Database, dir: string) {
  db.extend(
    'usage_entry',
    {
      id: 'string',
      at: 'double',
      module: 'string',
      chat: 'text',
      provider: 'string',
      model: 'string',
      in: 'double',
      out: 'double',
      cached: 'double',
      written: 'double',
      runs: 'double',
      task: 'text',
      parts: { type: 'json', nullable: true },
      account: { type: 'text', nullable: true },
      cycle: { type: 'double', nullable: true },
    },
    { primary: 'id', indexes: ['at'] },
  )
  db.extend('usage_cursor', { id: 'string', at: 'double', value: 'json' }, { primary: 'id' })
  db.extend('usage_meta', { key: 'string', value: 'double' }, { primary: 'key' })
  await db.prepared()
  await importLegacyTables(db, join(dir, 'usage.sqlite'), 'llm-usage-v1', {
    entries: (row, tx) => records(tx).put({ ...row, in: row.input, out: row.output } as UsageRow),
    cursors: (row, tx) => records(tx).save(row.id, JSON.parse(row.value)),
    metadata: (row, tx) => tx.create('usage_meta', { key: row.key, value: row.value }),
  })
  await db.withTransaction(async (tx) => {
    const legacy = join(dir, 'usage.json')
    if (!(await tx.get('usage_meta', { key: 'imported-json' })).length && existsSync(legacy)) {
      const raw = JSON.parse(readFileSync(legacy, 'utf8'))
      for (const [day, group] of Object.entries(raw.days || {})) {
        const at = Date.parse(day + 'T00:00:01+08:00')
        if (!Number.isFinite(at) || beijingDayKey(at) !== day) continue
        if (Array.isArray(group)) {
          for (const row of group)
            if (row && Number.isSafeInteger(row.at)) await records(tx).put(row)
        } else if (group && typeof group === 'object') {
          for (const [module, sum] of Object.entries(group)) {
            if (!sum || typeof sum !== 'object') continue
            await records(tx).put({
              at,
              module,
              in: sum.in,
              out: sum.out,
              cached: sum.hit,
              runs: sum.calls,
              chat: '',
              provider: '',
              model: '',
            })
          }
        }
      }
      for (const [id, value] of Object.entries(raw.sessions || {}) as Array<
        [string, SessionCursor]
      >) {
        if (Number.isSafeInteger(value?.seq) && Number.isSafeInteger(value.at))
          await records(tx).save(id, value)
      }
      if (Number.isSafeInteger(raw.startedAt))
        await tx.upsert('usage_meta', [{ key: 'started', value: raw.startedAt }])
      await tx.create('usage_meta', { key: 'imported-json', value: 1 })
    }
    if (!(await tx.get('usage_meta', { key: 'started' })).length)
      await tx.create('usage_meta', { key: 'started', value: Date.now() })
  })
  let pruned = 0
  const cycles = new Map<string, number>()
  const prefix = 'reset:'
  for (const { key, value } of await db.get('usage_meta', {})) {
    if (key.startsWith(prefix)) cycles.set(key.slice(prefix.length), value)
  }
  let startedAt = (await db.get('usage_meta', { key: 'started' }))[0].value
  return {
    ...records(db, cycles),
    transaction: (fn: (store: ReturnType<typeof records>) => Promise<void>) =>
      db.withTransaction((tx) => fn(records(tx, cycles))),
    get startedAt() {
      return startedAt
    },
    async reset(keys: Set<string>) {
      const at = Date.now()
      const updates = [...keys].map((key) => ({
        key: prefix + key,
        value: Math.max(at, (cycles.get(key) || 0) + 1),
      }))
      if (keys.has('')) updates.push({ key: 'started', value: at })
      await db.withTransaction(async (tx) => {
        await tx.upsert('usage_meta', updates)
      })
      for (const { key, value } of updates) {
        if (key === 'started') startedAt = value
        else cycles.set(key.slice(prefix.length), value)
      }
      return true
    },
    async rows(a: number, b: number) {
      const rows = await db.get('usage_entry', { at: { $gte: a, $lte: b } })
      if (!cycles.size) return rows
      return rows.filter((row) => {
        const key = row.account ?? legacyAccount(row.chat)
        return (row.cycle || 0) === (cycles.get(profileKey(key)) ?? cycles.get(key) ?? 0)
      })
    },
    async prune(cut: number) {
      if (cut <= pruned) return
      await db.withTransaction(async (tx) => {
        await tx.remove('usage_entry', { at: { $lt: cut } })
        await tx.remove('usage_cursor', { at: { $lt: cut } })
      })
      pruned = cut
    },
  }
}
