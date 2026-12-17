import { listMembership, type InboundAccess } from './inbound/filter/global-access.ts'

type Account = { platform: string; botId: string; selfId: string }

export const proactiveDefaults = {
  enabled: true,
  minMaterials: 2,
  initialDelayMinutes: 15,
  maxCandidates: 6,
  idleMinutes: 40,
  minIntervalMinutes: 60,
  maxIntervalMinutes: 180,
  maxPerDay: 3,
  awakeFrom: 8,
  awakeTo: 23,
  nudge: true,
  allow: [] as string[],
  reminderEnabled: true,
  reminderLimit: 5,
  reminderRetry: true,
}

export function proactiveAccountKey(account: Pick<Account, "platform" | "botId">) {
  return JSON.stringify([account.platform, account.botId])
}

export function privateContacts(gate: InboundAccess | undefined, account: Account) {
  if (!gate) return []
  const bot = { platform: account.platform, id: account.botId }
  return [
    ...new Set(
      (gate.privateUsers || [])
        .filter(
          (rule) =>
            (rule.platform === account.platform || rule.platform === '*') &&
            (!rule.botId || rule.botId === account.botId) &&
            rule.id &&
            rule.id !== '*' &&
            listMembership(gate, bot, { type: 'private', channelId: rule.id, userId: rule.id }) ===
              'whitelisted',
        )
        .map((rule) => rule.id),
    ),
  ]
}

export function accountSettings(root, account: Account): typeof proactiveDefaults {
  const accounts = root.speakUp?.accounts
  const saved = accounts?.[proactiveAccountKey(account)] ??
    accounts?.[JSON.stringify([account.platform, account.botId, account.selfId])] ?? {}
  const allow = Array.isArray(saved.allow)
    ? privateContacts(root.inboundAccess, account).filter((id) => saved.allow.includes(id))
    : []
  const base = root.ext?.purpose || {}
  return {
    ...proactiveDefaults,
    minMaterials: base.minMaterials ?? proactiveDefaults.minMaterials,
    initialDelayMinutes: base.initialDelayMinutes ?? proactiveDefaults.initialDelayMinutes,
    maxCandidates: base.maxCandidates ?? proactiveDefaults.maxCandidates,
    ...saved,
    allow,
  }
}

export function normalizeProactiveAccounts(raw: unknown): Record<string, Record<string, unknown>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, Record<string, unknown>> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    let identity
    try {
      identity = JSON.parse(key)
    } catch {
      continue
    }
    if (
      !Array.isArray(identity) ||
      (identity.length !== 2 && identity.length !== 3) ||
      !identity.every((id) => typeof id === 'string' && id.trim())
    )
      continue
    const settings: Record<string, unknown> = {}
    for (const [field, defaultValue] of Object.entries(proactiveDefaults)) {
      const v = value[field]
      if (Array.isArray(defaultValue) && Array.isArray(v))
        settings[field] = [...new Set(v.filter((id) => typeof id === 'string' && id && id !== '*'))]
      if (typeof defaultValue === 'boolean' && typeof v === 'boolean') settings[field] = v
      if (typeof defaultValue === 'number' && typeof v === 'number' && Number.isFinite(v)) {
        const [min, max] = {
          minMaterials: [0, 20],
          initialDelayMinutes: [1, 720],
          maxCandidates: [3, 10],
          idleMinutes: [0, 1440],
          minIntervalMinutes: [5, 2880],
          maxIntervalMinutes: [5, 2880],
          maxPerDay: [0, 20],
          awakeFrom: [0, 23],
          awakeTo: [1, 24],
          reminderLimit: [1, 10],
        }[field]
        settings[field] = Math.min(max, Math.max(min, Math.round(v)))
      }
    }
    if (typeof settings.maxIntervalMinutes === 'number')
      settings.maxIntervalMinutes = Math.max(
        Number(settings.minIntervalMinutes ?? proactiveDefaults.minIntervalMinutes),
        settings.maxIntervalMinutes,
      )
    result[JSON.stringify(identity)] = settings
  }
  return result
}

export function accountPurposeConfig(root, account: Account) {
  const settings = accountSettings(root, account)
  return {
    ...root,
    speakUp: settings,
    ext: { ...root.ext, purpose: { ...root.ext?.purpose, ...settings } },
  }
}
