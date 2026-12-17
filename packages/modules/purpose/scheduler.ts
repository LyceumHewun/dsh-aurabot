import {
  accountPurposeConfig,
  accountSettings,
  proactiveAccountKey,
} from '../../../src/chat/proactive-settings.ts'
import { targetOfRoom } from '../../../src/core/bot/room.ts'
import { targetKey, type Target } from '../../../src/core/pipeline/target.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { personaScope } from '../../../src/persona/personas.ts'
import { createPurpose } from './impl/module/index.ts'
import { openOwnerChannel, ownerTargets, scheduledTargets } from './owners.ts'

type Engine = ReturnType<typeof createPurpose>
type Dependencies = Parameters<typeof createPurpose>[0]

export function createPurposeScheduler(ctx: PluginContext, deps: Dependencies) {
  function bindEngine(engine: Engine, persona: string) {
    const scope =
      <Args extends unknown[], R>(fn: (...args: Args) => R) =>
      (...args: Args) =>
        personaScope.run(persona, fn, ...args)
    return {
      tick: scope(engine.tick),
      tickAppointments: scope(engine.tickAppointments),
      fire: scope(engine.fire),
      brokerReview: scope(engine.brokerReview),
      status: scope(engine.status),
      state: scope(engine.state),
      preview: scope(engine.preview),
      reminders: scope(engine.reminders),
      addReminder: scope(engine.addReminder),
      intentions: scope(engine.intentions),
      addIntention: scope(engine.addIntention),
      checkPlans: scope(engine.checkPlans),
      reschedule: scope(engine.reschedule),
      completeIntention: scope(engine.completeIntention),
      closeIntention: scope(engine.closeIntention),
      closeReminder: scope(engine.closeReminder),
      drivesRule: scope(engine.drivesRule),
      setEnginePolicySource: engine.setEnginePolicySource,
    }
  }
  const engines = new Map<
    string,
    {
      engine: ReturnType<typeof bindEngine>
      persona: string
      self: string
      engineBot: BotLike
      friend: boolean
    }
  >()
  let policySource: unknown
  let working = false,
    cursor = 0
  const wakes = new Map<string, { at: number; cancel: () => void }>()
  function disarm(key: string) {
    wakes.get(key)?.cancel()
    wakes.delete(key)
  }
  function arm(key: string) {
    const entry = engines.get(key)
    if (!entry || entry.friend || !ctx.scheduler?.at || !ctx.scope.isActive) return
    const next = Math.min(...entry.engine.intentions().map(row => row.nextAt))
    if (wakes.get(key)?.at === next) return
    disarm(key)
    if (!Number.isFinite(next) || next <= Date.now()) return
    const cancel = ctx.scheduler.at('复查私聊计划', next, async () => {
      if (engines.get(key) !== entry || wakes.get(key)?.cancel !== cancel) return
      wakes.delete(key)
      try {
        await entry.engine.checkPlans()
      } finally {
        if (engines.get(key) === entry) arm(key)
      }
    })
    wakes.set(key, { at: next, cancel })
  }
  ctx.on('dispose', () => {
    for (const key of wakes.keys()) disarm(key)
    engines.clear()
  })

  function entries() {
    if (!ctx.scope.isActive) return []
    const owners = scheduledTargets(ctx)
    const masterKeys = new Set(ownerTargets(ctx).map(targetKey))
    const keys = new Set(owners.map(targetKey))
    for (const key of engines.keys()) if (!keys.has(key)) {
      disarm(key)
      engines.delete(key)
    }
    return owners.map((target) => {
      const bot = ctx.bots.get(target.botId, target.platform)
      const key = targetKey(target)
      const persona = boundPersona(ctx.root.config, target)
      let entry = engines.get(key)
      if (
        !entry ||
        entry.self !== bot.selfId ||
        entry.engineBot !== bot ||
        entry.friend !== !masterKeys.has(key) ||
        entry.persona !== persona
      ) {
        const channel = openOwnerChannel(
          ctx,
          target,
          bot,
          () => ctx.scope.isActive && engines.get(key) === entry,
        )
        const engine = bindEngine(
          createPurpose({
            ...deps,
            getConfig: () =>
              accountPurposeConfig(deps.getConfig(), { ...target, selfId: bot.selfId }),
            channel,
          }),
          persona,
        )
        engine.setEnginePolicySource(policySource)
        entry = { self: bot.selfId, friend: !masterKeys.has(key), engineBot: bot, engine, persona }
        disarm(key)
        engines.set(key, entry)
        arm(key)
      }
      return { target, engine: entry.engine }
    })
  }

  function select(target?: Target) {
    if (
      target &&
      'selfId' in target &&
      ctx.bots.get(target.botId, target.platform)?.selfId !== target.selfId
    )
      return
    const all = entries()
    if (target) return all.find((row) => targetKey(row.target) === targetKey(target))?.engine
    return all.length === 1 ? all[0].engine : undefined
  }

  async function tickAppointments() {
    if (!ctx.scope.isActive || !ctx.root.config.enabled || ctx.root.config.debug) return
    await Promise.all(entries().map(({ engine }) => engine.tickAppointments()))
  }

  async function tick() {
    if (!ctx.scope.isActive || working || !ctx.root.config.enabled || ctx.root.config.debug) return
    working = true
    try {
      const configured = ctx.root.config.speakUp?.accounts || {}
      const all = entries().filter(
        ({ target }) =>
          Object.hasOwn(configured, proactiveAccountKey(target)) ||
          Object.hasOwn(configured, JSON.stringify([
            target.platform, target.botId, ctx.bots.get(target.botId, target.platform).selfId,
          ])) ||
          ctx.root.config.owners.some(
            (owner) => owner.platform === target.platform && owner.botId === target.botId,
          ) ||
          (ctx.chat.connections().filter((row) => row.platform === target.platform).length <= 1 &&
            ctx.bots.list().filter((bot) => bot.platform === target.platform).length === 1),
      )
      for (let n = 0; n < all.length && ctx.scope.isActive; n++) {
        const i = (cursor + n) % all.length
        const handled = await all[i].engine.tick()
        arm(targetKey(all[i].target))
        if (handled) {
          cursor = i + 1
          return true
        }
      }
    } finally {
      working = false
    }
  }

  async function fire(reason = '手动', target?: Target) {
    if (!ctx.scope.isActive || !ctx.root.config.enabled || ctx.root.config.debug)
      return { outcome: 'disabled' }
    if (working) return { outcome: 'skipped-busy' }
    const all = entries()
    const row =
      target &&
      ownerTargets(ctx).some((owner) => targetKey(owner) === targetKey(target)) &&
      all.find(
        (entry) =>
          targetKey(entry.target) === targetKey(target) &&
          (!('selfId' in target) ||
            ctx.bots.get(target.botId, target.platform)?.selfId === target.selfId),
      )
    if (!row) return { outcome: all.length ? 'select-owner' : 'no-owner' }
    working = true
    try {
      return await row.engine.fire(reason)
    } finally {
      working = false
    }
  }
  return {
    select,
    refreshPlan: (target: Target) => arm(targetKey(target)),
    tick,
    tickAppointments,
    fire,
    run: fire,
    setEnginePolicySource(policy: unknown) {
      policySource = policy
      for (const { engine } of engines.values()) engine.setEnginePolicySource(policy)
    },
    brokerReview(input: Parameters<Engine['brokerReview']>[0]) {
      const target = targetOfRoom(input.to)
      const owner =
        target?.type === 'private' &&
        ctx.root.config.owners.some(
          (row) =>
            row.platform === target.platform &&
            (!row.botId || row.botId === target.botId) &&
            row.userId === target.id,
        )
      if (!owner) return { ok: true, send: true, text: input.text, reviewed: false }
      return select(target)?.brokerReview(input) ?? { ok: true, send: false, reviewed: false }
    },
    status: (target?: Target) => select(target)?.status(),
    state: (target?: Target) => select(target)?.state(),
    preview: (target?: Target) => select(target)?.preview(),
    targets: () => ownerTargets(ctx),
    settings(target: Target) {
      const selfId = target && ctx.bots.get(target.botId, target.platform)?.selfId
      if (!selfId || ('selfId' in target && target.selfId !== selfId)) return
      return accountSettings(ctx.root.config, { ...target, selfId })
    },
    closeIntention(id: string, target: Target) {
      const result = select(target)?.closeIntention(id)
      arm(targetKey(target))
      return result ?? { ok: false, message: '该主人私聊连接已失效' }
    },
    closeReminder(id: string, target: Target) {
      return select(target)?.closeReminder(id) ?? { ok: false, message: '该主人私聊连接已失效' }
    },
  }
}
