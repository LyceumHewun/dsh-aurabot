import { combineBatch, type Batch, type RejectionRecord } from '../session/rejection.ts'
import { sessionKey } from '../context/context.ts'
import { existsSync, readFileSync, statSync } from 'node:fs'
import {
  isPrivateRoom,
  isSharedRoom,
  roomKey,
  scopeOfRoom,
  userOf,
} from '../../../../src/core/bot/room.ts'
import { dataDir, writeJson } from '../../../../src/core/store/index.ts'
import { dataOwner, personaDataRoots, personaNow } from '../../../../src/persona/personas.ts'
import { rememberSessions, type HarnessBinding } from '../session/ownership.ts'

export interface CreateSessionStoreOptions {
  getConfig: () => Record<string, any>
  scope?: { platform: string; botId: string }
}

interface SessionMap {
  chats: Record<string, any>
  bindings?: Record<string, HarnessBinding>
  memoryCutoffs?: Record<string, number>
  accountRooms?: boolean
  rejected?: Record<string, RejectionRecord>
  archiveAccounts?: Record<string, string>
}

function readMap(file: string): SessionMap {
  if (!existsSync(file)) return { chats: {} }

  const state = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  if (!state?.chats || typeof state.chats !== 'object' || Array.isArray(state.chats))
    throw Error('会话映射格式不正确：' + file)
  return state
}

function importSessions(cfg, file: string, state: SessionMap) {
  const seen = new Map<string, number>()
  const merge = (source: SessionMap, id: string, modified: number) => {
    for (const [key, binding] of Object.entries(source.bindings || {}))
      (state.bindings ??= {})[key] ??= binding
    for (const [chatId, entry] of Object.entries(source.chats)) {
      rememberSessions(state, chatId, entry)
      const at = Number(entry.updatedAt || entry.createdAt) || modified
      if ((seen.get(chatId) ?? -1) >= at) continue
      seen.set(chatId, at)
      state.chats[chatId] = { ...entry, personaId: entry.personaId || id }
    }
    for (const [key, at] of Object.entries(source.memoryCutoffs || {})) {
      const cutoffs = (state.memoryCutoffs ??= {})
      cutoffs[key] = Math.max(Number(cutoffs[key]) || 0, at)
    }
  }
  merge(
    state,
    dataOwner(cfg) || cfg?.persona?.current || '',
    existsSync(file) ? statSync(file).mtimeMs : 0,
  )
  for (const { id } of personaDataRoots(cfg).slice(1)) {
    const legacy = dataDir('persona-data', id, 'sessions.json')
    if (existsSync(legacy)) merge(readMap(legacy), id, statSync(legacy).mtimeMs)
  }
  state.accountRooms = true
  if (existsSync(file) || Object.keys(state.chats).length || state.bindings || state.memoryCutoffs)
    writeJson(file, state)
}

const cutoffCache = new Map<string, Record<string, number>>()

export function createSessionStore({ getConfig, scope }: CreateSessionStoreOptions) {
  const pnow = () => personaNow(getConfig())
  const mapFile = () => dataDir('sessions.json')
  let checked = ''
  const map = () => {
    const file = mapFile()
    const state = readMap(file)
    if (checked !== file && !state.accountRooms) importSessions(getConfig(), file, state)
    checked = file
    return state
  }
  const saveMap = (m: SessionMap) => {
    const file = mapFile()
    writeJson(file, { ...m, accountRooms: true })
    cutoffCache.set(file, m.memoryCutoffs || {})
  }
  const chatDir = () => dataDir('chatlog')
  const sessionAccounts = new Map<string, string>()
  const sessionPersona = new Map<string, string>()

  const memoryCutoffs = () => {
    const file = mapFile()
    if (!cutoffCache.has(file)) cutoffCache.set(file, map().memoryCutoffs || {})
    return cutoffCache.get(file)!
  }
  function memoryResetAt(qq, account = scope) {
    if (!qq) return 0
    const cutoffs = memoryCutoffs()
    const key = account ? roomKey({ ...account, type: 'private', id: qq }) : qq

    return Math.max(Number(cutoffs[key]) || 0, Number(cutoffs[qq]) || 0)
  }
  function chatMemoryCutoff(chatId, uid) {
    const qq = isPrivateRoom(chatId) ? userOf(chatId) : isSharedRoom(chatId) ? uid : ''
    return memoryResetAt(qq, scopeOfRoom(chatId) || scope)
  }
  function isBeforeMemoryReset(chatId, uid, at) {
    const cutoff = chatMemoryCutoff(chatId, uid)
    return cutoff > 0 && (Number(at) || 0) <= cutoff
  }
  function historyVisible(chatId, uid, time) {
    const at = Number(time) || 0
    return !isBeforeMemoryReset(chatId, uid, at < 1e12 ? at * 1000 : at)
  }
  // 每个 hub 只管理本实例的聊天；写入时重读整个映射，避免覆盖其它机器人的改动。
  // 首次连接时记录外置旧档案命名空间；换号后仍沿用。新实例由 UUID 隔离。
  let namespace = ''
  function archiveNamespace(selfId?: string) {
    if (namespace) return namespace
    if (!scope?.botId || !selfId) return 'account:' + (selfId || '')
    const key = JSON.stringify([scope.platform, scope.botId])
    if (/@[0-9a-f-]{36}$/.test(scope.botId)) return namespace = 'instance:' + key
    const state = map()
    if (!state.archiveAccounts?.[key]) {
      ;(state.archiveAccounts ??= {})[key] = selfId
      saveMap(state)
    }
    return namespace = 'account:' + state.archiveAccounts[key]
  }
  let rejected: Map<string, RejectionRecord> | undefined
  const empty: RejectionRecord = { failures: 0, ids: [], evidence: [] }
  function rejection(chatId: string) {
    rejected ??= new Map(Object.entries(map().rejected || {}))
    return rejected.get(chatId) ?? empty
  }
  function excluded(chatId: string, id: unknown) {
    return !!id && rejection(chatId).ids.includes(String(id))
  }
  function rejectInput(chatId: string, key: string, batch: Batch) {
    const state = map()
    const entry = state.chats[chatId]
    if (!entry || sessionKey(entry.sessionId) !== key) return
    const previous = rejection(chatId)
    const next = { ...combineBatch(previous, batch), failures: previous.failures + 1 }
    ;(state.rejected ??= {})[chatId] = next
    // 使被拒绝的宿主会话失效。保留其他会话、排队中的消息和已计费用量。
    delete state.chats[chatId]
    if (state.bindings) delete state.bindings[key]
    saveMap(state)
    rejected!.set(chatId, next)
    return { sessionId: entry.sessionId, failures: next.failures }
  }
  function accepted(chatId: string, key: string) {
    const record = rejection(chatId)
    if (!record.failures) return
    const state = map()
    if (sessionKey(state.chats[chatId]?.sessionId) !== key) return
    const next = { ...record, failures: 0 }
    ;(state.rejected ??= {})[chatId] = next
    saveMap(state)
    rejected!.set(chatId, next)
  }
  function filterHistory(chatId, messages) {
    return messages.filter(
      (message) => message && !excluded(chatId, message.id) && historyVisible(chatId, message.userId, message.createdAt),
    )
  }

  return {
    pnow, archiveNamespace, rejection, excluded, rejectInput, accepted,
    mapFile,
    map,
    saveMap,
    chatDir,
    sessionAccounts,
    sessionPersona,
    memoryCutoffs,
    memoryResetAt,
    chatMemoryCutoff,
    isBeforeMemoryReset,
    historyVisible,
    filterHistory,
  }
}
