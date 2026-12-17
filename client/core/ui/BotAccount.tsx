import React from './react.ts'
export { platformHomepage } from './platform-links.ts'

export const STATUS_TEXT: Record<string, string> = {
  online: '在线',
  offline: '离线',
  connecting: '连接中',
  registered: '已注册',
  error: '连接出错',
  waiting: '等待连接',
  disabled: '已停用',
}
export const STATUS_DOT: Record<string, string> = {
  online: 'ok',
  connecting: 'warn',
  waiting: 'warn',
  error: 'err',
}

export function isAccountEnabled(row: {
  enabled?: boolean
  stage?: string
  adapterEnabled?: boolean
}) {
  return row.enabled !== false && row.stage !== 'disabled' && row.adapterEnabled !== false
}

const protocolLabels: Record<string, string> = {
  'adapter-onebot': 'OneBot v11',
  'adapter-onebot-notrainmeow': 'OneBot v11 · NotRainMeow',
  'adapter-qq-official': 'QQ 官方开放平台',
  'adapter-yunhu': '云湖',
  'adapter-iirose': '蔷薇花园',
  'adapter-bilibili': '哔哩哔哩私信',
  'adapter-satori': 'Satori 协议',
  'adapter-telegram': 'Telegram Bot API',
}

const platformLabels: Record<string, string> = {
  qq: 'QQ',
  telegram: 'Telegram',
  discord: 'Discord',
  satori: 'Satori',
  yunhu: '云湖',
  iirose: '蔷薇花园',
  bilibili: '哔哩哔哩',
}

export function platformLabel(id: string) {
  return platformLabels[id] || id
}

export function adapterLabel(adapter: { id: string; name: string }) {
  return protocolLabels[adapter.id] || adapter.name
}

type BotIdentity = { nickname?: string; selfId?: string; appId?: string }

export function accountNumber(row: BotIdentity | undefined) {
  return row?.appId || row?.selfId || ''
}

export function adapterAccountName(
  account: BotIdentity | undefined,
  configuredId: string | undefined,
  fallback: string,
) {
  const nickname = account?.nickname?.trim()
  const selfId = String(accountNumber(account) || configuredId || '').trim()
  if (nickname && selfId && nickname !== selfId) return nickname + '（' + selfId + '）'
  return nickname || selfId || fallback
}

export function adapterSidebarLabel(
  id: string,
  account: BotIdentity | undefined,
  configuredId: string | undefined,
  fallback: string,
) {
  const moduleName = id.split('/').pop() || id
  const shortName =
    moduleName === 'adapter-onebot-notrainmeow' ? 'onebot' : moduleName.replace(/^adapter-/, '')
  const bot =
    account?.nickname?.trim() ||
    accountNumber(account).trim() ||
    String(configuredId || '').trim() ||
    fallback
  return shortName + '· ' + bot
}

export function accountName(row, rows) {
  const name = row.nickname || accountNumber(row) || row.instanceId || row.id || row.platform
  const duplicate = rows.some(
    (other) =>
      other !== row &&
      other.platform === row.platform &&
      (other.nickname || accountNumber(other) || other.instanceId || other.id) === name,
  )
  if (!duplicate) return name
  const instance = String(row.instanceId || row.instance || row.id || '')
  const suffix = instance.split('@')[1] || instance
  return name + ' · ' + (/^[0-9a-f-]{36}$/i.test(suffix) ? suffix.slice(0, 8) : suffix)
}

export function AccountIdentity({ row, rows }) {
  const name = accountName(row, rows)
  return (
    <span className="ab-account-identity">
      <span className="ab-account-avatar" aria-hidden>
        {Array.from(String(name))[0]}
        {row.avatar && (
          <img
            key={row.avatar}
            src={row.avatar}
            alt=""
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.hidden = true
            }}
          />
        )}
      </span>
      <span className="ab-account-name">
        <b>{name}</b>
        <small>
          {[row.platform, accountNumber(row) || row.instanceId].filter(Boolean).join(' · ')}
        </small>
      </span>
    </span>
  )
}

export function ownerChoices(targets, accounts) {
  return targets.flatMap((target) => {
    const bot = accounts.find(
      (row) =>
        isAccountEnabled(row) &&
        row.status === 'online' &&
        row.platform === target.platform &&
        row.id === target.botId &&
        row.selfId,
    )
    if (!bot) return []
    const value = JSON.stringify({ ...target, selfId: bot.selfId })
    const identity = [accountName(bot, accounts), bot.platform, accountNumber(bot)]
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(' · ')
    return [
      {
        value,
        label: identity + ' → ' + target.id,
        optionLabel: accountName(bot, accounts),
        desc: bot.platform + ' · ' + accountNumber(bot) + ' → ' + target.id,
      },
    ]
  })
}
