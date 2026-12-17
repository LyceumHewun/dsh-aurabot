import { fullHost, permits } from '../../../../src/core/config/permissions.ts'
import { groupOwnerTools, isOwner } from '../../../../src/chat/policy/rules/access.ts'
import { roomOf } from '../../../../src/core/bot/room.ts'
import { sessionKey } from '../context/context.ts'

// Both the advertised list and the dispatch hook use this predicate. Deferred tools
// and calls remembered from an older turn must obey the same policy.
export function mainTool(name: string) {
  return name.startsWith('aura-tool-') &&
    !/^aura-tool-(?:device_control|autotelic_run_python|autotelic_write_module|edit_local_text|import_workspace_file|browser_.+)$/.test(name)
}

export function access(cfg, chatId: string, user: string, rank: number) {
  const room = roomOf(chatId)
  if (!room || !cfg.enabled || !permits(cfg, rank, 'chat') ||
      !permits(cfg, rank, 'tools') || (room.kind === 'private' && cfg.ownerLevel === 'chat' &&
        isOwner(cfg, user, { chatId }))) return
  const mode = groupOwnerTools(cfg, { kind: 'group', groupId: room.id })
  const owner = rank === 5 && isOwner(cfg, user, { chatId })
  const admin = rank === 4 && cfg.delegateAdminHost !== false &&
    (['localRead', 'localSend', 'localWrite', 'web'] as const).every(k => permits(cfg, rank, k))
  const allowed = room.kind === 'private' ? cfg.ownerLevel === 'full' : mode !== 'off'
  if (allowed && fullHost(cfg) && (owner || admin)) return 'host'
  if (cfg.files?.enabled && permits(cfg, rank, 'outputs')) return 'workspace'
}

type Guard = { chatId: string; allow: (name: string) => boolean; prepare: (agent: any) => boolean }
const children = new Map<string, Guard>()
export const childGuard = (id: string) => children.get(sessionKey(id))
export function guardChild(id: string, guard: Guard) {
  const key = sessionKey(id)
  children.set(key, guard)
  return () => {
    if (children.get(key) === guard) children.delete(key)
  }
}
export const workerTool = (name: string) =>
  /^(?:pwsh|bash|read|read_image|write|edit|apply_patch|glob|grep|list_directory|list_files|search_files|web_search|web_fetch|aura-tool-browser_\w+)$/.test(name)
