import type { Target, TargetType } from '../types/core/target.ts'

export interface PersonaTarget {
  platform: string
  botId?: string
  type?: TargetType | 'user'
  id?: string
}
export interface PersonaBinding extends PersonaTarget {
  persona: string
}

export function bindingKey(scope: PersonaTarget): string {
  return JSON.stringify([scope.platform, scope.botId || '', scope.type || '', scope.id || ''])
}

export function boundPersona(
  cfg: { persona?: { current?: string; bindings?: PersonaBinding[] } },
  target: Target,
  _senderId = target.type === 'private' ? target.id : '',
): string {
  const bindings = cfg.persona?.bindings || []
  const match = bindings.find((row) => !row.type && !row.id && row.platform === target.platform && row.botId && row.botId === target.botId)
  return match?.persona || cfg.persona?.current || ''
}
