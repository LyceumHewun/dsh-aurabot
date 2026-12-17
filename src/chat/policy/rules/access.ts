import { fullHost } from '../../../core/config/permissions.ts'
import { acceptsInbound } from '../../inbound/filter/global-access.ts'
import { scopeOfRoom } from '../../../core/bot/room.ts'
import { accountOwners, isOwnerOf, ownerId } from '../../../core/config/owners.ts'

const scopeOf = (where) => {
  if (where?.platform && where?.botId)
    return { platform: String(where.platform), botId: String(where.botId) }
  return where?.chatId ? scopeOfRoom(where.chatId) : null
}
export const LEVELS = ['full', 'social', 'chat']

export function checkAllowed(cfg, msg) {
  const scope = scopeOf(msg) ?? { platform: msg.platform || '', botId: msg.botId || '' }
  const allowed = acceptsInbound(
    cfg.inboundAccess,
    { platform: scope.platform, id: scope.botId },
    {
      type: msg.kind,
      channelId: String(msg.groupId || msg.channelId || ''),
      userId: String(msg.userId || ''),
    },
  )
  if (
    msg.kind !== 'private' &&
    cfg.group?.disabledGroups?.includes(String(msg.groupId || msg.channelId))
  )
    return { allowed: false, reason: '群响应已关闭' }
  return { allowed, reason: allowed ? '允许响应' : '会话限制' }
}

export function groupResponseMode(cfg, groupId, where?) {
  const id = String(groupId)
  if (!checkAllowed(cfg, { ...where, kind: 'group', groupId: id }).allowed) return 'off'
  return (cfg.group?.moduleOnlyGroups || []).map(String).includes(id) ? 'modules' : 'chat'
}
export const GROUP_RESPONSE_LABELS = {
  off: '不响应群消息',
  modules: '仅模块',
  chat: '允许 AI 聊天',
}

export function shouldObserveGroup(cfg, msg) {
  return (
    cfg.enabled === true &&
    !cfg.debug &&
    cfg.memory?.enabled === true &&
    msg.kind === 'group' &&
    !checkAllowed(cfg, msg).allowed &&
    Array.isArray(cfg.memory.passiveGroups) &&
    cfg.memory.passiveGroups.includes(String(msg.groupId))
  )
}

export const GROUP_OWNER_TOOLS = ['off', 'owner', 'members']

export function groupOwnerTools(cfg, chat) {
  if (!chat || chat.kind !== 'group') return 'off'
  const mode = cfg?.group?.ownerTools
  if (mode !== 'owner' && mode !== 'members') return 'off'
  const list = (cfg?.group?.ownerToolsGroups || []).map(String).filter(Boolean)
  if (list.length && !list.includes(String(chat.groupId || ''))) return 'off'
  return mode
}

export function levelFor(cfg, chat) {
  if (chat.kind === 'private' && isOwner(cfg, chat.userId, chat)) {
    if (!fullHost(cfg) && cfg.ownerLevel !== 'chat') return 'social'
    return LEVELS.includes(cfg.ownerLevel) ? cfg.ownerLevel : 'full'
  }

  if (chat.kind === 'group' && groupOwnerTools(cfg, chat) !== 'off' && fullHost(cfg)) return 'group-full'
  return 'social'
}

export function presetFor(level, cfg, _chat?) {
  if (level === 'group-full') return 'aurabot-group-owner'
  if (level !== 'full') return 'aurabot-social'
  return cfg && cfg.longTasks ? 'aurabot-private-long' : 'aurabot-private'
}

export function sessionPresetFor(level, cfg, chat?) {
  if (level === 'social' && fullHost(cfg) && cfg?.ownerLevel !== 'chat') {
    if (chat?.kind === 'private' || chat?.kind === 'group') return 'aurabot-group-owner'
  }
  return presetFor(level, cfg, chat)
}

export const HOST_SAFE_TOOLS = [
  /^ask_user_question$/,
  /^present$/,
  /^skill$/,
  /^todo_write$/,
  /^recall_memory$/,
  /^aura-tool-recall_memory$/,
  /^aura-tool-organize_memory$/,
  /^aura-tool-lookup_meme$/,
  /^aura-tool-(workspace_attachment|workspace_output|workspace_environment|read_forward)$/,
  /^aura-tool-persona_supplement$/,
  /^aura-tool-load_tools$/,
  /^aura-tool-gif_to_grid$/,
  /^unlag_refresh$/,
  /^mcp_probe$/,
  /^list_mcp_resource/,
  /^read_mcp_resource$/,
  /^web_search$/,
  /^mcp__Akasha/,
]

export function isHostTool(name: string): boolean {
  const tool = String(name || '')
  return Boolean(tool) && !tool.startsWith('aura-tool-') && !HOST_SAFE_TOOLS.some((re) => re.test(tool))
}

export function canUseHostTools(
  cfg,
  opts: {
    kind?: string
    groupId?: string
    userId?: string
    platform?: string
    botId?: string
    rank?: number
    peerRank?: number
    senders?: string[]
  },
): boolean {
  if (!fullHost(cfg)) return false
  const rank = Number(opts?.rank || 0)
  if (rank < 4) return false
  if (opts?.kind === 'private') {
    const ownerLevel = LEVELS.includes(cfg?.ownerLevel) ? cfg.ownerLevel : 'full'
    if (ownerLevel !== 'full') return false
    const uid = String(opts?.userId || '').trim()
    if (!uid) return false
    const senders = Array.isArray(opts?.senders) ? opts.senders.map(String).filter(Boolean) : []
    if (senders.length && !senders.every((s) => s === uid)) return false
    const scope = opts?.platform ? { platform: opts.platform, botId: opts.botId } : undefined
    const configuredAdmin = scope
      ? accountOwners(cfg, scope.platform, scope.botId || '').some(
          (row) => row.userId === uid && (row.role ?? 5) >= 4,
        )
      : false
    return isOwner(cfg, uid, scope) || configuredAdmin || Number(opts?.peerRank || 0) >= 4
  }
  if (opts?.kind === 'group')
    return groupOwnerTools(cfg, { kind: 'group', groupId: opts.groupId }) !== 'off'
  return false
}

export function isOwner(cfg, userId, where?) {
  if (String(userId || '') === '') return false
  const scope = scopeOf(where)
  if (!scope) return String(userId) === String(ownerId(cfg) || '')
  return isOwnerOf(cfg, String(userId), scope.platform, scope.botId)
}

