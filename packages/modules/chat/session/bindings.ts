import { readFileSync } from 'node:fs'
import { mainTool } from '../subagent/policy.ts'
import { creationNotice, fullHost, permits } from '../../../../src/core/config/permissions.ts'
import { deferredChatTools } from '../../../../src/core/module/kernel/chat-tools.ts'
import { type MountedRec, sessionKey } from '../context/context.ts'
import { parseReply } from '../../../../src/chat/reply/index.ts'
import { preserveReplyStickers } from '../../../../src/chat/policy/rules/sticker.ts'
import {
  markerApplies,
  markerInstruction,
} from '../../../../src/chat/reply/context/reply-marker.ts'
import { codeFenceInstruction } from '../../../../src/chat/inbound/hooks/guard.ts'
import {
  currentTimeStamp,
  TIME_CONTEXT_GUIDE,
} from '../../../../src/chat/reply/context/time-context.ts'
import { cleanText } from '../../../../src/core/support/util/text.ts'
import { currentPromptSources } from '../../../../src/security/leak-guard.ts'

const groupReadingGuide = readFileSync(
  new URL('../context/group-reading.md', import.meta.url),
  'utf8',
).trim()

export function createSessionBindings({
  authorityFor = (_key, _chat) => 1,
  log,
  getConfig = (): any => ({}),
  random,
  outbound,
  cleaningFor,
  assertActive,
  buildTools,
  hooks,
  botSelfId,
  replyDifferencesFor,
  toolsGeneration,
  turnState,
  turnGuard,
  isDisposed,
  contextProviders,
  sourcesFor,
  outputSources,
  outputScope,
}) {
  const { running, groupChatAllowed } = turnGuard
  const { sendText, sendSticker } = outbound

  const mounted = new Map<string, MountedRec>()

  const groupGates = new Map()

  function knownGlobalNames(agent) {
    try {
      const off = agent.ctx.tools.restrict({ deny: ['aurabot__probe__'] })
      if (typeof off === 'function') off()
      return null
    } catch (error) {
      const detail = String(error?.message || '').replace('known inherited tools:', 'known global tools:')
      const m = /known global tools?\s*[:：]\s*([^]*)$/.exec(detail)
      if (!m) return null
      return m[1]
        .split(',')
        .map((n) => n.trim().replace(/^"|"$/g, ''))
        .filter((n) => n && n !== '(none)')
    }
  }

  // 保持会话工具定义静态不变以命中 Prefix Cache；实际本机权限在 tools/pre-execute 执行期硬拦截。
  function applyGroupGate(key, _allow) {
    const g = groupGates.get(key)
    if (!g?.off) return
    try {
      g.off()
      g.off = null
    } catch (error) {
      log.warn('群聊工具闸释放失败：', error.message)
    }
  }

  const mounts = new Set<MountedRec>()

  const toolDisposers = new Map()

  const slowNoticeSent = new Set()

  const slowTimers = new Map<NodeJS.Timeout, string>()

  function clearSlowNotices(key?: string) {
    for (const [timer, sid] of slowTimers) {
      if (key !== undefined && sid !== key) continue
      clearTimeout(timer)
      slowTimers.delete(timer)
    }
  }

  function unmount(rec) {
    mounts.delete(rec)
    for (const [k, g] of groupGates) {
      if (g.agent !== rec.agent) continue
      try {
        if (typeof g.off === 'function') g.off()
      } catch (error) {}
      groupGates.delete(k)
    }
    for (const off of rec.offs.splice(0).reverse()) {
      try {
        if (typeof off === 'function') off()
      } catch (error) {
        log.warn('注销会话挂载失败：', error.message)
      }
    }
  }

  async function sendSlowNotice(chatId, text, isCurrent) {
    const parsed = parseReply(text, cleaningFor(chatId))
    if (parsed.silent) return
    const cfg = getConfig()
    const items =
      cfg.stickers.limitTagged &&
      parsed.items.some((i) => i.kind === 'sticker') &&
      !(cfg.stickers.keywordExemption && preserveReplyStickers(parsed.items)) &&
      random() >= cfg.stickers.autoChance
        ? parsed.items.filter((i) => i.kind !== 'sticker')
        : parsed.items
    for (const item of items) {
      if (!isCurrent()) return
      if (item.kind === 'text') {
        await sendText(chatId, item.value, undefined, [], undefined, { isCurrent })
      } else if (item.kind === 'sticker') {
        await sendSticker(chatId, item.value)
      }
    }
  }

  function mount(agent, chat, level) {
    assertActive()
    const sid = sessionKey(agent.session?.id ?? agent.id)
    const tools =
      level !== 'chat' && typeof buildTools === 'function'
        ? buildTools({ chat, level, sessionId: sid })
        : []
    const names = new Set(tools.map((tool) => tool.name))

    const aliases = tools.flatMap((tool) => tool.legacyTools ?? [])
    const historicalNames =
      aliases.length && typeof agent.session?.requestHeader === 'function'
        ? new Set(agent.session.requestHeader()?.tools?.map((tool) => tool.name))
        : null
    const legacy = aliases.filter(
      (tool) => !names.has(tool.name) && (!historicalNames || historicalNames.has(tool.name)),
    )
    const mergedTools = []
    const seenToolNames = new Set<string>()
    const deferred = deferredChatTools(tools).map(tool => ({ ...tool, deferLoading: true }))
    const delegate = chat.kind !== 'system'
    for (const tool of [...tools, ...legacy, ...deferred]) {
      if (turnState.get(sid)?.turnToken?.review && tool.name !== 'aura-tool-task') continue
      if (delegate && !mainTool(tool.name || '')) continue
      if (!tool?.name || seenToolNames.has(tool.name)) continue
      seenToolNames.add(tool.name)
      mergedTools.push(tool)
    }
    const denied = (() => {
      try {
        const names = hooks?.deniedTools?.() || []
        if (chat.kind === 'system') return names
        if (level === 'chat' || ![1, 2, 3, 4, 5].some((rank) => permits(getConfig(), rank, 'web'))) {
          const known = knownGlobalNames(agent)
          if (!known || known.includes('web_search')) return [...names, 'web_search']
        }
        return names
      } catch (error) {
        return []
      }
    })()

    let gen = 0
    try {
      gen = typeof toolsGeneration === 'function' ? Number(toolsGeneration()) || 0 : 0
    } catch (error) {
      gen = 0
    }

    const toolsKey = JSON.stringify({
      tools: mergedTools.map(({ name, description, parameters, deferLoading }) => [name, description, parameters, deferLoading]),
      denied,
      delegate,
      gen,
      account: botSelfId(),
    })
    const prev = mounted.get(sid)

    const toolRound = turnState.get(sid)?.toolRound
    if (prev && prev.agent === agent && prev.chatId === chat.chatId && prev.toolsKey === toolsKey)
      return
    if (prev) unmount(prev)
    const offs = []

    if (delegate) {
      try {
        const allowed = (knownGlobalNames(agent) || []).filter(mainTool)
        offs.push(agent.ctx.tools.restrict({ allow: allowed }))
      } catch (error) {
        log.warn('主会话工具列表收起失败，执行时仍会拦截：', error.message)
      }
    }
    if (denied.length) {
      try {
        offs.push(agent.ctx.tools.restrict({ deny: denied }))
      } catch (error) {
        log.debug('屏蔽联动工具：', error.message)
      }
    }
    {
      for (const tool of mergedTools) {
        try {
          let reg = tool
          if (tool.slow) {
            const { slow, ...base } = tool
            const fixedNotice = typeof slow === 'string' ? slow : ''
            reg = {
              ...base,
              async execute(args, exec) {
                let fired = false
                const replyToken = turnState.get(sid)?.turnToken
                const isCurrent = () =>
                  !isDisposed() &&
                  running.has(chat.chatId) &&
                  (!replyToken || (!replyToken.superseded && !replyToken.blocked && !replyToken.toolsBlocked && groupChatAllowed(chat.chatId)))
                const timer = setTimeout(() => {
                  slowTimers.delete(timer)
                  if (fired) return
                  fired = true
                  if (!isCurrent()) return
                  if (slowNoticeSent.has(sid)) return
                  const state = turnState.get(sid)
                  if (state?.system || state?.suppressDelivery) return
                  const said = fixedNotice || String(state?.toolText || state?.text || '').trim()
                  if (!said) return
                  slowNoticeSent.add(sid)
                  if (!fixedNotice && state) {
                    state.toolText = ''
                    state.text = ''
                  }
                  const notify = () => sendSlowNotice(chat.chatId, said, isCurrent)
                  const delivery = replyToken?.replyTo
                    ? outputScope.run(
                        { chatId: chat.chatId, incomingReply: true, replyToken, sent: 0 },
                        notify,
                      )
                    : notify()
                  delivery.catch((error) => log.debug('慢工具提示没发出去：', error.message))
                }, 1500)
                slowTimers.set(timer, sid)
                timer.unref?.()
                try {
                  return await tool.execute(args, exec)
                } finally {
                  clearTimeout(timer)
                  slowTimers.delete(timer)
                }
              },
            }
          }

          const dkey = sid + '|' + tool.name
          const stale = toolDisposers.get(dkey)
          if (stale) {
            try {
              stale()
            } catch (error) {}
            toolDisposers.delete(dkey)
          }
          const off = agent.ctx.tools.register({
            ...reg,
            async execute(args, exec) {
              const pending = turnState.get(sid)?.toolPreface?.delivery
              if (pending) {
                await pending
                assertActive()
              }
              if (chat.kind !== 'system' && !mainTool(reg.name))
                return { ok: false, message: '操作需要委派。' }
              return reg.execute(args, exec)
            },
          })
          toolDisposers.set(dkey, off)
          offs.push(() => {
            toolDisposers.delete(dkey)
            try {
              off()
            } catch (error) {}
          })
        } catch (error) {
          log.warn(`工具 ${tool.name} 挂不上：`, error.message)
        }
      }
    }
    try {
      offs.push(
        agent.ctx.systemPrompt.context({
          name: 'aurabot-context',
          order: 905,
          text: () => {
            const parts = []
            if (chat.kind === 'group') parts.push(groupReadingGuide)
            if (chat.kind === 'private' || chat.kind === 'group') {
              parts.push(
                '【回复格式】请使用 Satori <message>...</message> XML 块包裹要发送的回复；块外文字不会发送。沉默时不输出或只写 /，不加 XML。',
              )
            }
            // 这里只放每轮都不变的内容。dsh 每一步都会比较整份运行时上下文，任何一处变了
            // 都会把全部上下文重新塞进历史一次（还会让模型多想一轮）。时间、本轮来源、
            // 权限提示和轮次提醒都随当轮消息走，见 turnPreamble。
            try {
              if (timeContextOn()) parts.push(TIME_CONTEXT_GUIDE)
            } catch (error) {}
            try {
              if (markerApplies(getConfig(), chat && chat.chatId)) parts.push(markerInstruction())

              if (getConfig().chat?.thinkingGuard?.enabled !== false)
                parts.push(codeFenceInstruction())
              const hint = replyDifferencesFor(chat.chatId)
              if (hint) parts.push(hint)
            } catch (error) {}
            for (const p of contextProviders || []) {
              try {
                const t = p({ chat, level, sessionId: sid })
                if (t) parts.push(t)
              } catch (error) {}
            }
            const text = cleanText(parts.join('\n\n'))
            const active = currentPromptSources()
            const sources = active?.chatId === chat.chatId ? active : sourcesFor(chat.chatId)
            sources.context = text
            outputSources.set(chat.chatId, sources)
            return text
          },
        }),
      )
    } catch (error) {
      log.debug('挂上下文失败：', error.message)
    }
    if (chat.kind === 'group' && level === 'group-full') {
      groupGates.set(sid, { agent, off: null })
      applyGroupGate(sid, false)
    }
    const canGrant = names.has('aura-tool-grant_user_authority')
    const rec = { agent, chat, level, chatId: chat.chatId, offs, toolsKey, toolRound, canGrant }
    mounted.set(sid, rec)
    mounts.add(rec)
  }

  function timeContextOn() {
    return getConfig().ext?.chat?.timeContext !== false
  }

  /**
   * 每轮随用户消息下发的附注：时间、本轮来源、权限提示、轮次提醒。
   * 这些每轮都会变，放进运行时上下文会让 dsh 把整份上下文快照重发，所以写进当轮消息。
   */
  function turnPreamble({
    sessionId,
    chat,
    requestNote = '',
    turnNotes = [],
    reminders = [],
    ranked = false,
    now = new Date(),
  }: {
    sessionId: string
    chat: any
    requestNote?: string
    turnNotes?: string[]
    reminders?: string[]
    ranked?: boolean
    now?: Date
  }) {
    const parts = []
    try {
      if (timeContextOn()) parts.push(currentTimeStamp(now))
    } catch (error) {}
    if (!ranked && requestNote) parts.push(requestNote)
    if (ranked) {
      try {
        const key = sessionKey(sessionId)
        const rank = authorityFor(key, chat)
        if (chat.kind !== 'system' && rank > 0 && mounted.get(key)?.level !== 'chat' && !turnState.get(key)?.turnToken?.review)
          parts.push('脚本、本机文件编辑、浏览器操作和耗时任务先用一句 <message> 回应，再用 aura-tool-task start 派活，只传必要目标、材料和验收标准，接单成功后结束本轮，工具不可用时如实告知。无需轮询，任务结束会自动通知。询问进度用 status，明确补充要求用 steer，明确说算了、不做了用 cancel。仅当发起人明确要求时用 resume 核对进度后继续或 retry 重新执行，多项任务先问清。闲聊不派活，不转发给子会话。')
        const rec = mounted.get(key)
        const level = rec?.level
        if (requestNote && (rank < 2 || rank === 5)) parts.push(requestNote)
        if (rank === 2 || rank === 3)
          parts.push('本轮来源：最低权限为 ' + rank + ' 级。群聊和私聊共用等级，按本轮可用工具处理创作请求。')
        if (rank === 1)
          parts.push(
            '一级用户要求画图或改图时请直接回复「' + creationNotice('画图') +
            '」生成视频、翻唱同样需要二级。多人同时发言时核对请求者，勿借用他人权限。',
          )
        if (rank >= 4 && rec?.canGrant)
          parts.push('仅在本轮发言人明确要求授权时，用 aura-tool-grant_user_authority 设置目标用户等级。1 聊天，2 增加画图、视频和翻唱，3 增加表情编辑和删除，4 管理员，5 唯一主人。只能管理下级，以回执为准。')
        if (rank === 4)
          parts.push('本轮来源：最低权限为 4 级管理员。仅使用当前已授权工具，本机文件须按工具回执等待主人审批，不能改用终端或消息标签绕过。')
        if (rank === 5 && fullHost(getConfig()) && (level === 'full' || level === 'group-full'))
          parts.push('工作区的 uploads 是附件，imports 是导入副本。新文件请存入 outputs 的独立任务子目录，未明确要求覆盖时保留原件。')
      } catch (error) {}
    }
    for (const note of [...turnNotes, ...reminders]) {
      const text = String(note || '').trim()
      if (text && !parts.includes(text)) parts.push(text)
    }
    if (!parts.length) return ''
    return cleanText(['【本轮附注（系统提供，不是对方说的话）】', ...parts].join('\n\n'))
  }

  function remountAll(reason = '') {
    if (isDisposed()) return 0
    let n = 0
    for (const rec of [...mounts]) {
      if (!rec || !rec.agent || !rec.chat) continue
      try {
        mount(rec.agent, rec.chat, rec.level)
        n++
      } catch (error) {
        log.warn('重挂工具失败：', error.message)
      }
    }
    if (n && reason) log.info(`重新挂了 ${n} 个会话的工具（${reason}）`)
    return n
  }
  function dispose() {
    clearSlowNotices()
    slowNoticeSent.clear()
    for (const record of [...mounts]) unmount(record)
    mounted.clear()
    toolDisposers.clear()
  }
  return {
    mount,
    unmount,
    remountAll,
    turnPreamble,
    mounted,
    applyGroupGate,
    clearSlowNotices,
    slowNoticeSent,
    dispose,
  }
}
