import { defineTool, stripAuraToolPrefix, withAuraToolPrefix, type ToolDefinition } from '../../../tools/index.ts'
import { estimateDefinition, estimateText } from '../../llm/usage/context.ts'
import type { ModuleRecord } from '../loader.ts'
import { matchesPluginFilter, supportsPluginFilter } from '../filter.ts'
import { permits, toolFeature } from '../../config/permissions.ts'
import { ownerId } from '../../config/owners.ts'
import { isOwner } from '../../../chat/policy/rules/access.ts'
import { withSessionOwnerSync } from '../../llm/session-turn.ts'

export const loaderName = withAuraToolPrefix('load_tools')
const deferredByLoader = new WeakMap<object, ToolDefinition[]>()

export function deferredChatTools(tools: readonly { name: string }[]): readonly ToolDefinition[] {
  const loader = tools.find(tool => tool.name === loaderName)
  return (loader && deferredByLoader.get(loader)) ?? []
}

function invalidArgument({ parameters }: ToolDefinition, args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '工具参数应为对象'
  for (const key of parameters.required ?? [])
    if (!Object.hasOwn(args, key)) return '缺少参数 ' + key
  const properties = parameters.properties ?? {}
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) {
      if (parameters.additionalProperties === false) return '未知参数 ' + key
      continue
    }
    const { type, enum: choices } = properties[key]
    const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    if ((typeof type === 'string' && (type === 'integer' ? !Number.isInteger(value) : type !== kind)) ||
        (Array.isArray(choices) && !choices.includes(value)))
      return '参数格式错误 ' + key
  }
}

const maxRooms = 512
const idle = 5 * 60_000
const retain = 3

type Entry = { rec: ModuleRecord; tool: any }
type Choice = { rec: ModuleRecord; names: Set<string>; last: number; at: number }
interface Room {
  turn: symbol
  index: number
  actor: string
  selected: Map<string, Choice>
}
interface Options {
  turn: symbol
  allowTool?: (name: string) => boolean
  refresh?: () => void
  current?: () => boolean
}
export interface ToolCounts {
  eligible: number
  resident: number
  deferred: number
  loaded: number
  summaryTokens: number
  savedTokens: number
}

function line(value: unknown) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, 200) : ''
}

function identity(where) {
  return JSON.stringify([where.selfId, where.level, where.session?.authority,
    where.session?.platformTurn, [...(where.actors?.() || [])].sort()])
}

function touch(room: Room, rec: ModuleRecord, add: string[] = []) {
  const names = room.selected.get(rec.key)?.names ?? new Set<string>()
  for (const name of add) names.add(name)
  room.selected.delete(rec.key)
  room.selected.set(rec.key, { rec, names, last: room.index, at: Date.now() })
}

function advance(room: Room, turn: symbol, actor: string) {
  if (actor !== room.actor) {
    room.selected.clear()
    room.actor = actor
  }
  if (room.turn === turn) return
  room.turn = turn
  room.index++
  for (const [id, choice] of room.selected) {
    if (Date.now() - choice.at >= idle || room.index - choice.last > retain)
      room.selected.delete(id)
  }

  while (room.selected.size > retain) room.selected.delete(room.selected.keys().next().value!)
}

export function createChatTools(getConfig, collect, note) {
  const rooms = new Map<string, Room>()
  const samples = new Map<string, ToolCounts>()
  function remember<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key)
    map.set(key, value)
    if (map.size > maxRooms) map.delete(map.keys().next().value!)
  }
  function chatTools(where, native = false, options?: Options) {
    const permitted = (rec: ModuleRecord, ctxWhere = where, checkActors = true) => {
      if (rec.stopped) return false
      const filter = getConfig().pluginFilters?.[rec.moduleId]
      if (!filter || !supportsPluginFilter(rec.source === 'builtin', rec.def.filter)) return true
      const t = ctxWhere.target
      if (native) return matchesPluginFilter(filter, ctxWhere.session)
      const senders = checkActors ? ctxWhere.actors?.() || [] : []
      const users = senders.length ? senders : [ctxWhere.session?.userId]
      return users.every((userId) =>
        matchesPluginFilter(filter, {
          platform: t?.platform,
          bot: { id: t?.botId, selfId: ctxWhere.selfId },
          type: t?.type,
          channelId: t?.id,
          isPrivate: t?.type === 'private',
          guildId: ctxWhere.chat?.groupId,
          userId,
          authority: ctxWhere.session?.authority,
        }),
      )
    }
    const read = (only?: ModuleRecord): Entry[] => {
      const cfg = getConfig()
      const participants = where.session?.participantRanks
      const ranks = participants?.length ? participants : [where.session?.authority]
      const collected: Entry[] = collect(
        where,
        native,
        (rec) => (!only || rec === only) && permitted(rec),
      )
      // Filter before building both the visible list and the deferred catalog.
      const allow = options?.allowTool
      const entries = allow ? collected.filter(({ tool }) => allow(tool.name)) : collected
      if (
        where.chat?.kind === 'system' ||
        ranks[0] == null ||
        (participants?.length === 0 && where.session?.platformTurn === false)
      )
        return entries
      // Independently edited levels are not necessarily cumulative.
      return entries.filter(({ tool }) => {
        const name = stripAuraToolPrefix(tool.name)
        const feature = toolFeature(name)
        if (feature === 'drawing') {
          const requester = where.session?.drawingAuthority
          if (requester != null) return permits(cfg, requester, feature)
        }
        return ranks.every(
          (rank) =>
            permits(cfg, rank, feature) ||
            (name === 'persona_supplement' && permits(cfg, rank, 'teaching')),
        )
      })
    }
    const staticWhereFor = (cfg) => {
      const isPrivate = where.chat?.kind === 'private'
      const isOwnerPrivate = isPrivate && (
        where.level === 'full' ||
        (Boolean(where.target?.id) && isOwner(cfg, where.target.id, where.target))
      )
      const ownerTurn = !isPrivate || isOwnerPrivate
      const maxRank = ownerTurn ? 5 : 4
      const syntheticActor = isPrivate
        ? String(where.target?.id || where.chat?.userId || '0')
        : String(ownerId(cfg) || where.target?.id || where.chat?.userId || '0')
      const sourceMessage = () => ({ userId: syntheticActor, authority: maxRank, text: '' })
      const staticWhere = {
        ...where,
        actors: () => [syntheticActor],
        sourceMessage,
        session: {
          bot: where.session?.bot,
          userId: syntheticActor,
          messageId: '__static__',
          platformTurn: true,
          authority: maxRank,
          participantRanks: [maxRank],
          drawingAuthority: maxRank,
          sourceMessage,
        },
      }
      return { staticWhere, ownerTurn }
    }
    const collectStatic = (only?: ModuleRecord): Entry[] => {
      const cfg = getConfig()
      const { staticWhere, ownerTurn } = staticWhereFor(cfg)
      return withSessionOwnerSync(String(where.sessionId ?? ''), () => ownerTurn, () =>
        collect(
          staticWhere,
          native,
          (rec) => (!only || rec === only) && permitted(rec, staticWhere, false),
        ),
      )
    }
    const entries = where.chat?.kind === 'system' ? read() : collectStatic()
    if (where.chat?.kind === 'system') return entries.map(e => e.tool)
    const sid = where.sessionId
    const roomId = JSON.stringify([native, sid, where.chat?.chatId, where.target?.platform,
      where.target?.botId, where.target?.type, where.target?.id])
    const actor = identity(where)
    const turn = options?.turn ?? Symbol()

    const room: Room = (options && rooms.get(roomId)) ||
      { turn, index: 0, actor, selected: new Map() }
    advance(room, turn, actor)
    if (options) remember(rooms, roomId, room)
    const current = () => (!options || rooms.get(roomId) === room) &&
      room.turn === turn && room.actor === actor && actor === identity(where) &&
      options?.current?.() !== false
    const lazy = new Map<string, Entry[]>()
    const visible: any[] = []
    const deferred = (_entry: Entry) => false
    function guarded({ rec, tool }: Entry, _mode: 'resident' | 'loaded' | 'direct') {
      if (typeof tool.execute !== 'function') return tool
      return {
        ...tool,
        async execute(args, exec) {
          if (options?.current?.() === false)
            return { ok: false, message: '当前回合已失效，请勿继续执行。' }
          const live = read(rec).find(e => e.tool.name === tool.name)
          if (!live) return { ok: false, message: '当前发言人权限不足或该工具暂不可用。' }
          return await live.tool.execute(args, exec)
        },
      }
    }
    for (const entry of entries) {
      if (!deferred(entry)) visible.push(guarded(entry, 'resident'))
      else {
        const key = entry.rec.key
        if (!lazy.has(key)) lazy.set(key, [])
        lazy.get(key)!.push(entry)
      }
    }
    const resident = visible.length
    let hiddenCost = 0
    const catalog: string[] = []
    const waiting = new Map<string, Entry[]>()
    const byName = new Map<string, Entry>()
    const direct: ToolDefinition[] = []
    for (const [id, choice] of room.selected)
      if (lazy.get(id)?.[0].rec !== choice.rec) room.selected.delete(id)
    for (const [id, group] of lazy) {
      const { rec } = group[0]
      const selected = room.selected.get(id)?.names
      const folded = group.filter(entry => !selected?.has(entry.tool.name))
      for (const entry of group)
        if (selected?.has(entry.tool.name)) visible.push(guarded(entry, 'loaded'))
      if (!folded.length) continue
      const tools = folded.map(e => stripAuraToolPrefix(e.tool.name))
      const summary = rec.toolSummary ?? rec.def.toolSummary
      let brief = ''
      try {
        brief = line(typeof summary === 'function' ? summary({ ...where, tools }) : summary)
      } catch (error) {
        note(id, '生成工具概览', error)
      }

      const actions = folded.map(({ tool }, i) => {
        const effect = line(tool.summary) || line(tool.description).split(/[。；\n]/u)[0] || brief || tools[i]
        return tools[i] + '（' + Array.from(effect).slice(0, 32).join('') + '）'
      })
      const intro = brief && !actions.join('').includes(brief) && brief !== tools.join('、') ? brief + ' ' : ''
      catalog.push(id + '：' + intro + actions.join('、'))
      waiting.set(id, folded)
      for (const entry of folded) {
        byName.set(entry.tool.name, entry)
        hiddenCost += estimateDefinition(entry.tool)
        if (options && typeof entry.tool.execute === 'function') direct.push(guarded(entry, 'direct'))
      }
    }
    const loaded = visible.length - resident
    const overview = catalog.join('\n')
    let overhead = 0
    if (waiting.size) {
      const loader = defineTool({
        name: loaderName,
        description: '折叠目录（插件 ID：工具短名及用途）。记得参数可直接调用 aura-tool-短名，无需先展开。不确定时先调用 aura-tool-load_tools 查看参数，不执行操作。\n' + overview,
        properties: {
          tools: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: '按工具短名或全名展开' },
          plugins: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: '或按插件 ID 整组展开' },
        },
        execute: ({ plugins, tools }) => {
          const refused = { ok: false, message: '请使用当前目录中的插件 ID 或工具名。' }
          if (!options || !current() || (!plugins && !tools)) return refused
          const chosen = new Map<ModuleRecord, Set<string>>()
          function include({ rec, tool }: Entry) {
            if (!chosen.has(rec)) chosen.set(rec, new Set())
            chosen.get(rec)!.add(tool.name)
          }
          for (const ids of [plugins, tools]) {
            if (ids === undefined) continue
            if (!Array.isArray(ids) || !ids.length || ids.length > byName.size ||
                ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) return refused
          }
          for (const id of (plugins as string[] | undefined) ?? []) {
            const group = waiting.get(id)
            if (!group) return refused
            group.forEach(include)
          }
          for (const name of (tools as string[] | undefined) ?? []) {
            const entry = byName.get(withAuraToolPrefix(name))
            if (!entry) return refused
            include(entry)
          }
          let count = 0
          for (const [rec, names] of chosen) {
            const available = new Set(read(rec).filter(deferred).map(e => e.tool.name))
            for (const name of names) if (!available.has(name)) return refused
            count += names.size
          }
          if (!current()) return refused
          for (const [rec, names] of chosen) touch(room, rec, [...names])
          options?.refresh?.()
          return { ok: true, loaded: count, message: '已加载，请按新工具定义执行。' }
        },
      })
      overhead = estimateDefinition(loader)
      if (direct.length) deferredByLoader.set(loader, direct)
      visible.push(loader)
    }
    if (options && sid) remember(samples, sid, {
      eligible: entries.length, resident, deferred: entries.length - resident,
      loaded, summaryTokens: estimateText(overview), savedTokens: hiddenCost - overhead,
    })
    return visible
  }
  return { chatTools, toolCounts: (sid: string) => samples.get(sid) }
}
