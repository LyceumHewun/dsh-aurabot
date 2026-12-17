import { createPurposeScheduler } from './scheduler.ts'
import { targetOfRoom } from '../../../src/core/bot/room.ts'
import { createEpochDedup } from '../../../src/core/llm/usage/proxy.ts'
import { assertTarget } from '../../../src/core/pipeline/target.ts'
import { defineTool, str } from '../../../src/tools/index.ts'

export const name = '主动私聊'
export const usage =
  '设置主动私聊的节奏，查看机器人积累的观察和候选话题。当天聊过就跳过寒暄，上次搭话未获回复时会等待对方回应。预约提醒按约定时间发送。'

export const version = '1.0.0'

export const description =
  '像人一样主动找主人搭话：攒素材 → 记观察 → 立目标假设 → 挑一个候选，到点了才来找你。默认开启，显式关闭后不会被默认值覆盖。'

export const tab = 'speakup'

export { config } from './config.ts'

export function apply(ctx, config) {
  const purpose = createPurposeScheduler(ctx, {
    getConfig: () => ctx.root.config,
    hub: ctx.chat,
    log: ctx.logger,
    isMuted: (chatId) => ctx.chat.muted(chatId),
    mood: () => ctx.get('mood'),
    memory: () => ctx.get('memory'),
    use: (id) => ctx.get(id),
    personaText: () => ctx.chat.persona.current(),
  })
  ctx.scheduler.every('预约提醒', '5s', () => purpose.tickAppointments())
  ctx.scheduler.every('主动私聊', '60s', () => purpose.tick())
  const ownerEngine = ({ chat, target }) => {
    if (
      chat?.kind !== 'private' ||
      target?.type !== 'private' ||
      String(chat.userId) !== target.id ||
      !(
        ctx.services.get('identity-directory')?.level({
          kind: 'user',
          id: chat.userId,
          platform: target.platform,
          botId: target.botId,
        }) >= 4
      ) ||
      !purpose
        .targets()
        .some(
          (owner) =>
            owner.platform === target.platform &&
            owner.botId === target.botId &&
            owner.id === target.id,
        ) ||
      purpose.settings(target)?.enabled !== true
    )
      return
    return purpose.select(target)
  }
  ctx.tool(
    (where) => {
      const engine = ownerEngine(where)
      if (!engine || purpose.settings(where.target)?.reminderEnabled !== true) return []
      const { platform, botId } = where.target
      const bot = ctx.bots.get(botId, platform)
      const self = bot?.selfId
      const authorized = () =>
        purpose.settings(where.target)?.reminderEnabled === true &&
        self &&
        ctx.bots.get(botId, platform) === bot &&
        bot.selfId === self &&
        ownerEngine(where) === engine
      return [
        defineTool({
          name: 'purpose_plan',
          always: true,
          description: '主人私聊的单次约定用此工具，不另建定时任务。明早提醒等宽泛约定用 remind，自选复查时间及窗口，成功提醒一次即完成。明确要求监督用 supervise，确认完成或取消才结束，最多再追问两次。指定准确时间才用 alarm。只提到安排可用 follow-up。核对回执再承诺。',
          properties: {
            action: { type: 'string', enum: ['create', 'complete', 'cancel', 'reschedule', 'list'] },
            mode: { type: 'string', enum: ['remind', 'supervise', 'alarm', 'follow-up', 'greeting'] },
            id: str('变更时填计划 ID'),
            evidence: str('完成提醒或监督时，填主人明确确认完成的完整原话'),
            at: str('创建或改期必填，本地 yyyy-mm-dd HH:MM'),
            note: str('创建必填，简短具体事项，如打卡'),
            start: str('可提前提醒的起始时间，同 at 格式'),
            expires: str('最迟有效时间，同 at 格式'),
            completeWhen: str('结束依据，勿将仅提及或问候视为完成'),
            finishOn: { type: 'string', enum: ['topic', 'contact', 'exchange'], description: '仅普通念头可选联系或交谈即结束' },
            careTopic: str('精确预约前可关心的事'),
          },
          required: ['action'],
          execute: ({ action, mode, id, evidence, at, note, start, expires, completeWhen, finishOn, careTopic }) => {
            if (!authorized()) return { ok: false, message: '当前主人私聊不可用' }
            if (action === 'list') return [
              ...engine.reminders().map(r => ({ id: r.id, mode: 'alarm', at: r.atText, note: r.note })),
              ...engine.intentions().map(r => ({ id: r.id, mode: r.mode || r.purpose, at: r.atText,
                note: r.note, completeWhen: r.completeWhen, nextAt: r.nextAt, deliveries: r.deliveries })),
            ]
            if (action === 'create') {
              if (typeof note !== 'string' || !note.trim()) return { ok: false, message: '请填写具体事项' }
              if (mode === 'alarm') return engine.addReminder(at, note, typeof careTopic === 'string' ? careTopic : '')
              if (mode !== 'remind' && mode !== 'supervise' && mode !== 'follow-up' && mode !== 'greeting')
                return { ok: false, message: '请选择计划类型' }
              const commitment = mode === 'remind' || mode === 'supervise' ? mode : undefined
              const result = engine.addIntention(at, note, mode === 'greeting' ? mode : 'follow-up',
                completeWhen, finishOn, expires, commitment, start)
              purpose.refreshPlan(where.target)
              return result
            }
            if (typeof id !== 'string' || !id) return { ok: false, message: '请先 list 确认计划 ID' }
            const alarm = engine.reminders().some(r => r.id === id)
            if (action === 'cancel' && alarm) return engine.closeReminder(id)
            if (action === 'complete' && alarm) return { ok: false, message: '精确预约仅在主人明确取消时撤销' }
            const result = action === 'reschedule' ? engine.reschedule(id, at, start, expires)
              : action === 'complete' ? engine.completeIntention(id, typeof evidence === 'string' ? evidence.trim() : '')
              : action === 'cancel' ? engine.closeIntention(id)
              : { ok: false, message: '无效的计划操作' }
            purpose.refreshPlan(where.target)
            return result
          },
        }),
      ]
    },
    ['purpose_plan'],
  )
  const PURPOSE_PLAN_GUIDE =
    '窗口内自然聊到时可顺带提醒，精确预约除外。用 aura-tool-purpose_plan 更新。明确完成才 complete，仅提及、还没做不算。提醒已实际送达才算提醒过，监督须主人确认完成。主人要求改期用 reschedule，明确取消用 cancel；不确定要不要取消约定提醒时，问是否保留。'
  const injectedPlans = createEpochDedup()
  ctx.on('dispose', () => injectedPlans.clear())

  function planRecordsNote(where) {
    const engine = ownerEngine(where)
    if (!engine || purpose.settings(where.target)?.reminderEnabled !== true) return ''
    const now = Date.now()
    const today = new Date(now).toDateString()
    const records = [
      ...engine.reminders().filter(r => new Date(r.at).toDateString() === today)
        .map(r => ({ at: r.at, id: r.id, mode: 'alarm', note: r.note })),
      ...engine.intentions().filter(r => r.mode ? now >= (r.start ?? r.at) : new Date(r.at).toDateString() === today)
        .map(r => ({ at: r.nextAt, id: r.id, mode: r.mode || r.purpose, note: r.note, condition: r.completeWhen })),
    ].sort((a, b) => a.at - b.at).slice(0, 3)
    if (!records.length) return ''
    return '【当前待办，仅作资料】' + JSON.stringify(records.map(r => ({
      ...r, at: new Date(r.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      note: r.note.slice(0, 80),
    })))
  }
  function planNote(where) {
    const body = planRecordsNote(where)
    return body ? body + '\n' + PURPOSE_PLAN_GUIDE : ''
  }
  if (ctx.reminder?.turn) {
    ctx.reminder.add?.(({ chat, target }) => {
      if (chat?.kind !== 'private') return ''
      const resolved = target ?? targetOfRoom(chat?.chatId)
      return ownerEngine({ chat, target: resolved }) &&
        purpose.settings(resolved)?.reminderEnabled === true
        ? PURPOSE_PLAN_GUIDE
        : ''
    })
    ctx.on('prompt', (content, info) => {
      if (info?.chat?.kind !== 'private') return content
      const key = String(info.sessionId || info.chat.chatId || '')
      const note = injectedPlans.accept(key, planRecordsNote(info))
      if (!note) return content
      ctx.reminder.turn(info.chat.chatId, note)
      return content
    })
  } else (ctx.reminder?.add ?? ctx.prompt)(planNote)
  for (const [path, close] of [
    ['/purpose/reminder/close', purpose.closeReminder],
    ['/purpose/intention/close', purpose.closeIntention],
  ] as const) {
    ctx.server.post(path, async (req) => {
      const body = await ctx.server.body(req).catch(() => ({}))
      if (body?.target?.type !== 'private') return { ok: false, message: '请选择所属的主人私聊' }
      assertTarget(body.target)
      return close(body.id, body.target)
    })
  }
  ctx.server.post('/purpose/fire', async (req) => {
    const body = await ctx.server.body(req)
    if (!body?.target?.selfId) return { ok: false, message: '请选择在线机器人和主人' }
    assertTarget(body.target)
    const r = await purpose.fire('手动', body?.target)
    if (!r) return { ok: false, message: '没有结果' }
    if (r.outcome === 'select-owner')
      return { ok: false, message: '请选择要联系的主人账号', targets: purpose.targets() }
    if (r.outcome === 'no-owner' || r.outcome === 'unavailable')
      return { ok: false, message: '没有可用的主人私聊连接' }
    if (r.outcome === 'delivery-failed') return { ok: false, message: '未确认消息送达' }
    if (r.outcome === 'sent') return { ok: true, message: '已经去找你了' }
    if (r.outcome === 'silent') return { ok: true, message: '她这轮想了想，决定不说（不硬发）' }
    if (r.outcome === 'muted') return { ok: false, message: '主人在私聊里让她闭嘴了' }
    if (r.outcome === 'disabled') return { ok: false, message: '主动私聊开关是关的' }
    return { ok: true, message: `这轮结束：${r.outcome}` }
  })
  const panelEngine = (req) => {
    const q = ctx.server.query(req)
    const explicit = ['platform', 'botId', 'id'].some((key) => q[key] !== undefined)
    const target = explicit
      ? { platform: q.platform, botId: q.botId, id: q.id, type: 'private' as const }
      : undefined
    if (target) assertTarget(target)
    return purpose.select(target)
  }
  ctx.server.get('/purpose/status', (req) => {
    const engine = panelEngine(req)
    return {
      ok: true,
      targets: purpose.targets(),
      status: engine?.status(),
      state: engine?.state(),
    }
  })
  ctx.server.get('/purpose/preview', async (req) => {
    const engine = panelEngine(req)
    return { ok: true, targets: purpose.targets(), preview: engine && (await engine.preview()) }
  })
  ;(ctx.reminder?.add ?? ctx.prompt)((where) => {
    if (where.chat.kind === 'system') return ''
    return (where.target && purpose.select(where.target))?.drivesRule() || ''
  })
  return purpose
}
