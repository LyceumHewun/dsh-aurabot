import { inRange, type AdapterRange } from '../core/bot/adapter-range.ts'
import { roomOf } from '../core/bot/room.ts'
import { isOwnerRoom, type Owner } from '../core/config/owners.ts'
import { listMembership, type InboundAccess } from './inbound/filter/global-access.ts'
export type SharingPolicy = {
  adapterRanges?: Record<string, AdapterRange>
  owners?: Owner[]
  inboundAccess?: InboundAccess
  memory?: { enabled?: boolean; sharing?: string; sharedGroups?: string[] }
  group?: { ownerBrief?: { enabled?: boolean; groups?: string[] } }
  debug?: boolean
}
export function authorizedGroup(
  cfg: SharingPolicy,
  platform: string,
  botId: string,
  channelId: string,
) {
  const selected = cfg.memory?.sharedGroups ?? cfg.group?.ownerBrief?.groups
  return (
    inRange(cfg.adapterRanges?.[botId], 'group', channelId) &&
    (!selected?.length || selected.includes(channelId)) &&
    listMembership(
      cfg.inboundAccess,
      { platform, id: botId },
      { type: 'group', channelId, userId: '' },
    ) === 'whitelisted'
  )
}

export function sharingMode(cfg: SharingPolicy) {
  if (cfg.memory?.sharing) return cfg.memory.sharing
  if (cfg.group?.ownerBrief?.enabled === true) return 'owner'
  return 'off'
}

export function receivesGroupMemory(cfg: SharingPolicy, chatId: string) {
  const room = roomOf(chatId)
  const mode = sharingMode(cfg)
  if (!room || mode === 'off' || cfg.debug || cfg.memory?.enabled === false) return false
  if (room.kind === 'private') return isOwnerRoom(cfg, chatId)
  return mode === 'groups' && authorizedGroup(cfg, room.platform, room.botId, room.id)
}
