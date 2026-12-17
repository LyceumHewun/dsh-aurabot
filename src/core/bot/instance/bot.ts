import type { BotLike, SendOptions } from '../../../types/adapter/bot.ts'
import type { createSendEvents } from '../send-events.ts'
import { isElement, normalize } from '../../message/element/element.ts'
import {
  needsVoiceResolve,
  resolveVoice,
  type VoiceResolver,
} from '../../message/element/voice-element.ts'

import type { AdapterBot, ConnectedBot } from '../../../types/adapter/protocol.ts'
import { botUser, protocolMethods } from './protocol.ts'

export interface WrapAdapterBotOptions {
  instanceId?: string
  inRange?: (type: 'private' | 'channel', id: string) => boolean
  inboundEvents?: readonly string[]
  allowed: () => boolean
  log: (message: string) => void
  error?: (message: string) => void
  events?: ReturnType<typeof createSendEvents>
  transform?: (
    nodes: import('../../../types/core/element.ts').Element[],
    bot: BotLike,
  ) => Promise<import('../../../types/core/element.ts').Element[]>
  speak?: VoiceResolver
}

export function wrapAdapterBot(bot: AdapterBot, options: WrapAdapterBotOptions): ConnectedBot {
  const supports: BotLike['supports'] = (capability, type) => bot.supports(capability, type)

  const prepareElements = async (content: unknown): Promise<unknown> => {
    if (typeof content === 'string' && !/[<&]/.test(content)) return content
    if (
      typeof content !== 'string' &&
      !isElement(content) &&
      !(Array.isArray(content) && content.every(isElement))
    )
      return content
    let elements = normalize(content)
    if (options.transform) elements = await options.transform(elements, wrapped)
    return elements
  }

  const finalizeVoice = async (content: unknown): Promise<unknown> => {
    if (!options.speak || !supports('voice')) return content
    if (
      typeof content !== 'string' &&
      !isElement(content) &&
      !(Array.isArray(content) && content.every(isElement))
    )
      return content
    if (!needsVoiceResolve(content)) return content
    return resolveVoice(content, options.speak)
  }

  const prepare = async (content: unknown): Promise<unknown> =>
    finalizeVoice(await prepareElements(content))

  const send = async (
    method: 'sendMessage' | 'sendPrivateMessage',
    targetId: string,
    content: unknown,
    sendOptions?: SendOptions,
  ): Promise<unknown> => {
    const canSend = () => options.inRange?.(method === 'sendPrivateMessage' ? 'private' : 'channel', targetId) !== false
    if (!canSend()) return { ok: false, cancelled: true }
    if (!options.allowed()) {
      options.log(`总开关关着（${bot.platform} 适配器没真发）→ ${method} ${targetId}`)
      return { ok: false, simulated: true }
    }
    const prepared = await prepareElements(content)
    if (prepared === '' || (Array.isArray(prepared) && !prepared.length))
      return { ok: false, skipped: true }
    const transmit = async (
      nextElements?: import('../../../types/core/element.ts').Element[],
      changed?: boolean,
    ) => {
      if (!options.allowed() || !canSend()) return { ok: false, skipped: true }
      let payload: unknown =
        changed && nextElements
          ? typeof prepared === 'string' && nextElements.every((el) => el.type === 'text')
            ? nextElements.map((el) => String(el.attrs?.content ?? '')).join('')
            : nextElements
          : prepared
      payload = await finalizeVoice(payload)
      if (!options.allowed() || !canSend()) return { ok: false, skipped: true }
      return method === 'sendMessage'
        ? bot.sendMessage(targetId, payload, sendOptions)
        : bot.sendPrivateMessage(targetId, payload, sendOptions)
    }
    if (!options.events) return transmit()
    const elements =
      typeof prepared === 'string' ||
      isElement(prepared) ||
      (Array.isArray(prepared) && prepared.every(isElement))
        ? normalize(prepared)
        : []
    return options.events(
      wrapped,
      method === 'sendPrivateMessage' ? 'private' : 'channel',
      targetId,
      elements,
      transmit,
    )
  }

  const overrides = {
    get sid() {
      return `${bot.platform}:${bot.selfId}` as const
    },
    get userId() {
      return bot.selfId
    },
    get user() {
      return botUser(wrapped, bot)
    },
    get name() {
      return this.user.name
    },
    get nick() {
      return this.user.nick
    },
    get avatar() {
      return this.user.avatar
    },
    get isActive() {
      return bot.status === 'connecting' || bot.status === 'online'
    },
    ...(options.instanceId && { id: options.instanceId }),
    supports,
    supportsEvent: (event: string) => {
      if (['login-added', 'login-updated', 'login-removed'].includes(event)) return true
      return bot.supportsEvent?.(event) ?? options.inboundEvents?.includes(event)
    },
    sendMessage: (channelId: string, content: unknown, sendOptions?: SendOptions) =>
      send('sendMessage', channelId, content, sendOptions),
    sendPrivateMessage: (userId: string, content: unknown, sendOptions?: SendOptions) =>
      send('sendPrivateMessage', userId, content, sendOptions),
  }

  const protocol = protocolMethods(
    bot,
    () => wrapped,
    options.allowed,
    options.error ?? options.log,
    prepare,
  )
  const wrapped = new Proxy(bot, {
    get(target, prop) {
      if (typeof prop === 'string' && protocol.has(prop)) return protocol.get(prop)
      if (Object.hasOwn(overrides, prop))
        return (overrides as Record<string | symbol, unknown>)[prop]
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target)
    },
  }) as ConnectedBot
  return wrapped
}
