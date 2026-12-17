import { existsSync, renameSync } from 'node:fs'
import { followUpStatus, pendingSocialText } from './follow-up.ts'
import { isOn } from '../../../../../src/core/config/state/switch.ts'
import {
  ownerRoom,
  personRoom,
  ownerId as configOwner,
} from '../../../../../src/core/config/owners.ts'
import { isSharedRoom, roomKey, roomOf } from '../../../../../src/core/bot/room.ts'
import type { OwnerChannel } from '../../owners.ts'
import { dataDir, readJson, writeJson } from '../../../../../src/core/store/index.ts'
import { isSessionBackoff } from '../../../../../src/chat/session-backoff.ts'
import { followUpHint } from '../../../../../src/chat/memory-text.ts'
import {
  selfName,
  selfNames,
  personaDataDir,
  personaNow,
} from '../../../../../src/persona/personas.ts'
import {
  DEFAULT_PURPOSE_CONFIG,
  PURPOSE_NEEDS,
  NEED_LABELS,
  normalizePurposeConfig,
  createPurposeState,
  normalizePurposeState,
  ensurePurposeDay,
  ensurePurposeSchedule,
  planNextFire,
  evaluatePurposeTick,
  socialSkipReason,
  markPurposeDelivered,
  markPurposeSkip,
  applyPurposeOutcome,
  collectMaterials,
  analyzePersona,
  deriveDrives,
  formGoalHypotheses,
  applyPersonaOverrides,
  inQuietHours,
  minePurposeSeeds,
  selectPurpose,
  buildPurposePrompt,
  parsePurposeMemo,
  emotionProfile,
  summarizePurposeState,
  recordOwnerReplyHours,
  formatMaterialLine,
} from '../engine/index.ts'
import { normalizeEmotions, resolveEmotion } from '../../../../../src/persona/emotions.ts'

type PurposeConfigOptions = Partial<
  Record<'speakUp' | 'ext' | 'enabled' | 'owners' | 'ownerName', any>
>
type RunOnceOptions = Partial<Record<'reason' | 'config' | 'state' | 'force' | 'friend', any>>
type BrokerReviewOptions = Partial<Record<'to' | 'text' | 'moduleId' | 'itemId', any>>

import {
  MINUTE,
  MOOD_PREFIX,
  SILENCE,
  clip,
  clampInt,
  purposeConfig,
  cleanPurposeMessages,
} from './config.ts'
export { purposeConfig, cleanReply } from './config.ts'
import { createReminders } from './reminders.ts'

import { createNudge } from './nudge.ts'
import { createBroker } from './broker.ts'
export function createPurpose({
  getConfig,
  hub,
  log,
  isMuted,
  mood,
  memory,
  personaText,
  use,
  socialRandom = Math.random,
  channel = undefined as OwnerChannel | undefined,
}) {
  const moodOf = () => {
    try {
      return mood?.() || null
    } catch {
      return null
    }
  }

  const emotionItems = () => normalizeEmotions(getConfig().mood?.emotions)
  const memoryOf = () => {
    try {
      return memory?.() || null
    } catch {
      return null
    }
  }

  const ownerId = (cfg) => channel?.target.id || configOwner(cfg)
  const chatIdOf = (cfg, friend?) =>
    channel ? roomKey(channel.target) : friend ? personRoom(cfg, friend) : ownerRoom(cfg)
  const lastPrivateAt = (cfg, friend) =>
    channel
      ? channel.recent().at(-1)?.at || 0
      : friend
        ? hub.lastPrivateAt(friend)
        : Math.max(hub.lastOwnerChatAt, hub.lastBotToOwner.at)

  const purposeDir = (...parts) => {
    const cfg = getConfig()
    const persona = personaNow(cfg)
    const base = (...path) => personaDataDir(cfg, persona, 'purpose', ...path)
    if (!channel) return base(...parts)
    const home = base('rooms', channel.namespace)
    if (channel.legacyNamespace && !existsSync(home)) {
      const old = base('rooms', channel.legacyNamespace)
      if (existsSync(old)) renameSync(old, home)
    }
    return base('rooms', channel.namespace, ...parts)
  }
  const stateFile = (friend?) =>
    purposeDir(...(!channel && friend ? ['friends', `${friend}.json`] : ['purpose-state.json']))
  const nudgeFile = () => purposeDir('nudge.json')

  const {
    addReminder,
    reschedule,
    addIntention,
    closeReminder,
    completeIntention,
    closeIntention,
    reminderList,
    intentionList,
    tickReminders,
    tickAppointments,
    claimCare,
  } = createReminders({
    getConfig,
    log,
    hub,
    purposeDir,
    channel,
    quiet: () => inQuietHours(Date.now(), purposeConfig(getConfig())),
    intentionSkip: (greeting, now) => {
      const config = purposeConfig(getConfig())
      const state = loadState(config, now)
      observeInbound(state, '')
      const reason = inQuietHours(now, config)
        ? 'quiet'
        : socialSkipReason(state, now, socialRandom, greeting)
      if (reason) markPurposeSkip(state, { now, reason })
      saveState(state)
      return reason
    },
    noteSocialDelivery: () => {
      const state = loadState(purposeConfig(getConfig()))
      state.lastSentAt = Date.now()
      saveState(state)
    },
    clean: (raw) => cleanPurposeMessages(raw, {}, getConfig()),
  })

  function loadState(
    config,
    now = Date.now(),
    friend = '',
    raw = readJson(stateFile(friend), null),
  ) {
    const state = normalizePurposeState(raw, now)
    if (state.lastOutcome === 'pending') {
      state.lastOutcome = 'interrupted'
      state.nextFireAt = 0
    }
    ensurePurposeDay(state, now)
    ensurePurposeSchedule(state, { now, config })
    return state
  }
  const saveState = (state, friend = '') => writeJson(stateFile(friend), state)

  async function memoryRecords(friend = '') {
    if (channel)
      return (await channel.facts()).map((fact) => ({
        id: fact.id,
        text: fact.text,
        importance: 65,
        lastSeenAt: fact.changed,
        createdAt: fact.changed,
      }))
    try {
      const items = memoryOf()?.list?.('') || []
      return items
        .filter(
          (m) =>
            m &&
            !m.invalidAt &&
            !m.followUp &&
            m.text &&
            !['hearsay', 'guess'].includes(m.status) &&
            (!friend || (m.scope !== 'group' && String(m.about) === friend)),
        )
        .map((m) => ({
          id: m.id,
          title: '',
          text: String(m.text),
          importance: Math.round((Number(m.importance) || 0) * 100),
          emotional: 0,
          lastSeenAt: m.saidAt || m.at,
          createdAt: m.at,
          pinned: false,
          anchor: false,
          isInitial: false,
        }))
    } catch {
      return []
    }
  }

  function conversations(cfg, now = Date.now(), friend = '') {
    const ownerKey = chatIdOf(cfg, friend)
    if (channel)
      return [
        {
          key: ownerKey,
          type: 'private',
          platform: channel.target.platform,
          recentMessages: channel.recent().map((row) => ({
            text: row.text,
            time: row.at,
            isSelf: row.role === 'assistant',
            isOwner: row.role === 'user',
            sender: row.speaker,
          })),
        },
      ]
    const per = new Map()
    const pick = (chatId) => {
      let c = per.get(chatId)
      if (!c) {
        c = {
          key: chatId,
          type: roomOf(chatId)?.kind ?? (chatId === ownerKey ? 'private' : 'group'),
          platform: roomOf(chatId)?.platform ?? '',
          recentMessages: [],
          activeTopics: [],
          pendingThoughts: [],
        }
        per.set(chatId, c)
      }
      return c
    }
    try {
      const days = hub.chatLogDays?.() || []
      for (const day of days.slice(-2)) {
        for (const e of hub.chatLogOf?.(day) || []) {
          if (!e?.chatId || e.forgottenAt) continue
          if (
            e.chatId !== ownerKey &&
            (friend || !(isSharedRoom(e.chatId) || String(e.chatId).startsWith('group:')))
          )
            continue
          pick(e.chatId).recentMessages.push({
            text: String(e.text || ''),
            time: Number(e.t) || 0,
            isSelf: e.who === 'bot',
            isOwner: e.chatId === ownerKey && e.who !== 'bot',
            sender: e.who === 'bot' ? selfName(cfg) : String(e.uid || '群友'),
          })
        }
      }
    } catch {}

    const windowStart = now - 72 * 60 * MINUTE
    return [...per.values()].filter((c) => c.recentMessages.some((m) => m.time >= windowStart))
  }

  const personaOf = (cfg) => {
    try {
      return analyzePersona(personaText?.() || '')
    } catch {
      return analyzePersona('')
    }
  }

  async function scoreMaterials(config, materials, now = Date.now()) {
    const sel = config.scoringModel
    if (channel || !sel || !Array.isArray(materials) || !materials.length) return materials
    const list = materials.slice(0, 28)
    const lines = list.map((m, i) => `${i + 1}. ${formatMaterialLine(m, now)}`)

    const emotionItemsList = emotionItems()
    const prompt = [
      `下面是 AI 伙伴「${selfName(getConfig())}」最近看到/经历的事情列表（已脱敏）。给每一条判断：`,
      `① 它最指向哪种内心需要（只能是：${PURPOSE_NEEDS.join('/')}）；`,
      `② 它让${selfName(getConfig())}产生什么情绪（只能是：${emotionItemsList.map((e) => e.key).join('/')}）。`,
      '只输出一个 JSON 数组，不要解释：[{"i":1,"need":"play","emotion":"curious"}, …]，i 对应条目序号。',
      '',
      ...lines,
    ].join('\n')
    try {
      const raw = await hub.runSystemTurn('purpose-score', 'QQ · 素材打分', prompt, {
        timeoutMs: 90000,
        noTools: true,
        key: 'score',
        model: sel,
      })
      const arr = parseScoreReply(raw)
      let hit = 0
      for (const item of Array.isArray(arr) ? arr : []) {
        const m = list[(Number(item?.i) || 1) - 1]
        if (!m || !PURPOSE_NEEDS.includes(item?.need)) continue
        hit += 1
        m.needAffinity = Object.fromEntries(PURPOSE_NEEDS.map((n) => [n, n === item.need ? 1 : 0]))

        const emotion = emotionItemsList.some((e) => e.key === item?.emotion)
          ? item.emotion
          : resolveEmotion(emotionItemsList, item?.emotion)
        if (emotion) {
          m.scoredEmotion = emotion

          const p = emotionProfile(emotion, emotionItemsList)
          m.cues = { positive: p.valence > 0.1, negative: p.valence < -0.1, arousal: p.arousal }
        }
      }
      log.info?.(
        `目的：素材打分完成（模型 ${sel.provider}/${sel.model}，命中 ${hit}/${list.length}）`,
      )
    } catch (error) {
      log.warn?.('目的：素材打分失败，回退关键词法：', error?.message)
    }
    return materials
  }

  function parseScoreReply(raw) {
    const s = String(raw ?? '').replace(/```(?:json)?/gi, '')
    const start = s.indexOf('[')
    const end = s.lastIndexOf(']')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(s.slice(start, end + 1))
    } catch {
      return null
    }
  }

  function rssEntries(friend = '') {
    if (friend || channel) return []
    try {
      const mod = typeof use === 'function' ? use('rss-reader') : null
      const list = typeof mod?.materials === 'function' ? mod.materials() : null
      if (!Array.isArray(list)) return []
      return list.slice(0, 10).map((m) => ({
        id: String(m?.id || ''),
        type: 'video',
        title: clip(String(m?.title || ''), 90),
        text: clip(String(m?.text || ''), 200),
        url: String(m?.url || ''),
        from: String(m?.from || ''),
        at: Number(m?.at) || Date.now(),
      }))
    } catch {
      return []
    }
  }

  async function prepare(cfg, config, state, now = Date.now(), friend = '') {
    const followUp = channel ? null : memoryOf()?.dueFollowUp?.(friend || ownerId(cfg), now) || null
    const materials = collectMaterials({
      now,
      config,
      ownerUin: friend || ownerId(cfg),
      roleName: selfName(cfg),
      roleAliases: selfNames(cfg),
      ownerKey: chatIdOf(cfg, friend),
      conversations: conversations(cfg, now, friend),
      feedEntries: rssEntries(friend),
      memoryRecords: await memoryRecords(friend),
      followUpRecords: followUp ? [followUp] : [],
    })
    await scoreMaterials(config, materials.items, now)
    const persona = friend ? null : personaOf(cfg)
    const lastMasterAt = lastPrivateAt(cfg, friend)
    const { drives } = deriveDrives({
      drives: state.drives,
      drivesAt: state.drivesAt,
      materials: materials.items,
      now,
      lastMasterAt,
      personaBias: persona?.bias,
      needFeedback: state.needFeedback,
      halfLifeHours: config.driveHalfLifeHours,
      connectFloor: persona?.overrides?.connectFloor,
    })
    const { goals, observations, needFeedback } = formGoalHypotheses({
      materials: materials.items.filter((m) => m.kind !== 'memory-follow-up'),
      goals: state.goals,
      observations: state.observations,
      drives,
      now,
      lastMasterAt,
      config,
      roleName: selfName(cfg),
      persona,
    })
    const seeds = minePurposeSeeds({
      materials: materials.items,
      now,
      roleName: selfName(cfg),
      config,
      drives,
      history: state.history,
      lastMasterAt,
    })
    return {
      materials,
      persona,
      lastMasterAt,
      drives,
      goals,
      observations,
      seeds,
      needFeedback,
      followUp,
    }
  }

  const friendName = (friend, fallback = '这位朋友') => {
    try {
      return (
        memoryOf()
          ?.profiles?.()
          .find((p) => p.qq === friend)?.name || fallback
      )
    } catch {
      return fallback
    }
  }

  function promptFor(cfg, config, selected, ctx, state, now = Date.now(), friend = '') {
    const name = friend
      ? (channel ? '这位朋友' : friendName(friend))
      : friendName(ownerId(cfg), '主人')
    const prompt =
      buildPurposePrompt({
        now,
        config,
        mode: 'auto',
        ownerUin: friend || ownerId(cfg),
        ownerName: name,
        contextBlocks: [],
        materials: ctx.materials.items,
        candidates: ctx.candidates,
        selected,
        pending: state.pending,
        history: state.history,
        stats: ctx.materials.stats,
        drives: ctx.drives,
        emotions: emotionItems(),
      }) +
      `\n6) 这一轮不能用任何工具：直接输出你要发的那句话即可（会自动转发给${name}）。不想说就整段只输出 ${SILENCE}。`
    const body = friend ? prompt.replaceAll('主人', name) : prompt
    return [
      `你是「${selfName(cfg)}」。`,
      body,
      selected?.kind === 'memory-follow-up' ? followUpHint(ctx.followUp) : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  async function runOnce({
    reason = '定时',
    config,
    state,
    force = false,
    friend = '',
  }: RunOnceOptions = {}) {
    if (channel && !channel.available()) return { outcome: 'unavailable' }
    if (channel?.busy()) return { outcome: 'skipped-busy' }
    const cooldown = !channel && (
      hub.proactiveCooldown?.(chatIdOf(getConfig(), friend), 'purpose') ||
      hub.systemSessionCooldown?.('purpose', { key: friend })
    )
    if (cooldown) return { outcome: 'skipped-cooldown', retryAt: cooldown.retryAt }

    const cfg = getConfig()
    const roomCooldown = friend || channel ? null : hub.chatCooldown?.(chatIdOf(cfg))
    if (roomCooldown) return { outcome: 'skipped-cooldown', retryAt: roomCooldown.retryAt }
    const now = Date.now()
    ensurePurposeDay(state, now)
    const ctx = await prepare(cfg, config, state, now, friend)
    state.drives = ctx.drives
    state.drivesAt = now
    state.goals = ctx.goals
    state.observations = ctx.observations

    recordOwnerReplyHours(state, ctx.materials.items, now)
    mergeNeedFeedback(state, ctx.needFeedback)

    const planner =
      channel &&
      !friend &&
      !channel.friend &&
      cfg.speakUp?.reminderEnabled &&
      use?.('upcoming-care')
    const upcoming = planner?.suggest?.(
      reminderList(now).filter((row) => row.owner === channel.target.id),
      now,
    )
    const careSeed = upcoming && {
      kind: 'care',
      need: 'connect',
      action: 'care',
      text: upcoming.careTopic,
      source: 'reminder',
      sourceId: upcoming.id,
      weight: 3,
      at: upcoming.createdAt || 0,
      evidence: upcoming.careTopic,
    }
    const hasEnough =
      Boolean(careSeed || ctx.followUp) ||
      (friend
        ? ctx.materials.items.length >= Math.max(1, config.minMaterials)
        : ctx.materials.items.length >= config.minMaterials ||
          state.pending.length > 0 ||
          ctx.persona.hasText)
    if (!hasEnough) {
      markPurposeSkip(state, {
        now,
        reason: 'materials',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: state.lastRunAt,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      log.info?.(`目的（${reason}）：素材太少，改约下一次`)
      return { outcome: 'skipped-materials' }
    }

    const select = (seeds, goals, pending) =>
      selectPurpose({
        seeds,
        goals,
        pending,
        history: state.history,
        config,
        drives: ctx.drives,
        now,
        lastMasterAt: ctx.lastMasterAt,
        emotions: emotionItems(),
      })
    const suggestion = careSeed && select([careSeed], [], [])
    const picked = suggestion?.purpose ? suggestion : select(ctx.seeds, ctx.goals, state.pending)
    state.lastMaterialCount = ctx.materials.items.length
    state.lastCandidateCount = picked.candidates.length
    if (!picked.purpose) {
      markPurposeSkip(state, {
        now,
        reason: 'no-candidate',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: state.lastRunAt,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      log.info?.(`目的（${reason}）：这轮没选出目的，改约下一次`)
      return { outcome: 'skipped-no-candidate' }
    }

    if (
      channel &&
      followUpStatus(
        channel.recent(),
        picked.purpose.evidence || picked.purpose.text,
        picked.purpose.at || 0,
        now,
      )
    ) {
      markPurposeSkip(state, {
        now,
        reason: 'topic-closed',
        nextFireAt: planNextFire({
          now,
          config,
          lastRunAt: state.lastRunAt,
          countToday: state.countToday,
          replyHours: state.replyHours,
          replyWeekday: state.replyWeekday,
        }),
      })
      saveState(state, friend)
      return { outcome: 'skipped-topic-closed' }
    }

    const care = upcoming && picked.purpose.sourceId === upcoming.id
    if (care && !claimCare(upcoming.id)) return { outcome: 'skipped-no-candidate' }
    const careInstruction = care
      ? '\n这是明天的安排，可以自然关心一句或保持沉默。正式提醒尚未到点，仍会按预约单独发送。'
      : ''
    const prompt =
      promptFor(
        cfg,
        config,
        picked.purpose,
        { ...ctx, candidates: picked.candidates },
        state,
        now,
        friend,
      ) + careInstruction

    const beforeAttempt = { ...state }
    markPurposeDelivered(state, { now, planned: picked.purpose })
    saveState(state, friend)

    const draftTurn = {}
    let raw = ''
    let genError = null
    const inChat = !channel && typeof hub.runTurnInChat === 'function'
    try {
      log.info?.(`目的（${reason}）：${picked.purpose.text}`)
      if (channel) {
        raw = await channel.generate(prompt, draftTurn)
      } else if (inChat) {
        const r = await hub.runTurnInChat(chatIdOf(cfg, friend), prompt, {
          noTools: true,
          timeoutMs: 180000,
          kind: 'purpose',
          suppressDelivery: true,
          userText: MOOD_PREFIX,
        })
        if (r && r.ok === false && r.reason === 'busy') {
          Object.assign(state, beforeAttempt)
          saveState(state, friend)
          log.info?.(`目的（${reason}）：主人在说话，这一轮让位`)
          return { outcome: 'skipped-busy' }
        }
        if (r && r.ok === false)
          throw Object.assign(new Error(r.error || '在私聊里生成失败'), { code: 'IN_CHAT_FAILED' })
        raw = String(r?.raw || '')
      } else {
        raw = await hub.runSystemTurn('purpose', 'QQ · 主动搭话（目的回合）', prompt, {
          timeoutMs: 180000,
          noTools: true,
          key: friend,
        })
      }
    } catch (error) {
      if (isSessionBackoff(error)) {
        Object.assign(state, beforeAttempt)
        saveState(state, friend)
        return { outcome: 'skipped-cooldown', retryAt: error.retryAt }
      }
      genError = error
      log.warn?.('目的：生成出错：', error?.message)
    }
    const memo = parsePurposeMemo(raw)
    const draft = cleanPurposeMessages(
      raw,
      { warn: (message) => log.warn?.(`目的：${message}`) },
      getConfig(),
    )
    let outcome
    const recent = channel?.recent() || []
    const text = pendingSocialText(
      recent,
      draft,
      0,
      Date.now(),
      channel || friend ? 0 : hub.lastOwnerChatAt,
    )
    observeInbound(state, friend)
    const finishedAt = Date.now()
    ensurePurposeDay(state, finishedAt)
    const skip = force
      ? ''
      : inQuietHours(finishedAt, config)
        ? 'quiet'
        : socialSkipReason(state, finishedAt, socialRandom)
    const topicClosed = Boolean(
      draft &&
        (!text ||
          (channel &&
            followUpStatus(
              recent,
              picked.purpose.evidence || picked.purpose.text,
              picked.purpose.at || 0,
              Date.now(),
            ))),
    )
    if (skip) markPurposeSkip(state, { now: finishedAt, reason: skip })
    if (skip || !text || topicClosed) {
      outcome = genError ? 'failed' : 'silent'
    } else {
      const live = getConfig()
      const careCancelled =
        care &&
        (!live.speakUp?.reminderEnabled ||
          use?.('upcoming-care') !== planner ||
          !reminderList().some((row) => row.id === upcoming.id && row.at > Date.now()))
      if (
        careCancelled ||
        !live.enabled ||
        live.debug ||
        (!channel && !friend && ownerId(cfg) !== ownerId(live))
      ) {
        Object.assign(state, beforeAttempt)
        saveState(state, friend)
        return { outcome: 'unavailable' }
      }
      if (channel) {
        const sent = await channel.send(text, false, 'purpose', draftTurn).catch((error) => {
          log.warn('主动投递失败', error.message)
          return false
        })
        outcome = sent ? 'sent' : 'delivery-failed'
      } else {
        try {
          const cred = friend ? null : engineCredential()

          const deliverOpts: Record<string, any> = { userText: MOOD_PREFIX, modelReply: true }
          if (cred) {
            deliverOpts.enginePolicy = cred
            deliverOpts.enginePolicyName = 'purpose'
          }
          const r = await hub.deliver(chatIdOf(cfg, friend), text, deliverOpts)

          outcome = r && typeof r === 'object' && String(r.sent || '').trim() ? 'sent' : 'silent'
        } catch (error) {
          outcome = 'delivery-failed'
          log.warn?.('目的：投递失败：', error?.message)
        }
      }
    }
    const following = picked.purpose.kind === 'memory-follow-up'
    if (following && outcome === 'sent') memoryOf()?.markFollowUpAsked?.(ctx.followUp.id)

    applyPurposeOutcome(state, {
      now: Date.now(),
      config,
      outcome,
      text,
      memo: following || care || topicClosed || skip ? null : memo,
      planned: picked.purpose,
    })
    if (!friend) reportMood(picked.purpose, outcome, memo, chatIdOf(cfg, friend))
    saveState(state, friend)
    log.info?.(`目的：回合结束 ${outcome}（今天第 ${state.countToday} 次）`)
    return { outcome, text, memo }
  }

  function mergeNeedFeedback(state, stats) {
    if (!stats || typeof stats !== 'object') return
    const cur =
      state.needFeedback && typeof state.needFeedback === 'object' ? state.needFeedback : {}
    for (const need of PURPOSE_NEEDS) {
      const s = stats[need]
      if (!s || typeof s !== 'object') continue
      const slot = cur[need] || (cur[need] = { positive: 0, negative: 0, neutral: 0 })
      slot.positive = clampInt((Number(slot.positive) || 0) + (Number(s.positive) || 0), 0, 0, 9999)
      slot.negative = clampInt((Number(slot.negative) || 0) + (Number(s.negative) || 0), 0, 0, 9999)
      slot.neutral = clampInt((Number(slot.neutral) || 0) + (Number(s.neutral) || 0), 0, 0, 9999)
    }
    state.needFeedback = cur
  }
  const { brokerReview } = createBroker({
    channel,
    moodOf,
    memoryOf,
    chatIdOf,
    getConfig,
    hub,
    log,
    mood,
    memory,
    personaText,
  })

  function reportMood(purpose, outcome, memo = null, chatId = '') {
    if (outcome !== 'sent') return
    const m = moodOf()
    if (!m) return
    const emotion = resolveEmotion(emotionItems(), purpose?.emotion)

    if (emotion && typeof m.feel === 'function') {
      try {
        m.feel(emotion, { weight: 0.45 })
      } catch {}
    }
    if (typeof m.nudge !== 'function') return
    const table = {
      happy: 5,
      warm: 5,
      calm: 0,
      down: -3,
      annoyed: -3,
      affectionate: 5,
      excited: 5,
      proud: 4,
      amused: 4,
      lonely: -3,
      bored: -2,
      worried: -2,
      envious: -2,
      content: 0,
    }
    const delta = table[emotion] || 0
    const feel = Math.max(-10, Math.min(10, Number(memo?.feelings?.moodDelta) || 0))
    const total = delta + feel
    if (!total) return
    try {
      m.nudge(total, `主动搭话：${String(purpose?.text || '').slice(0, 20)}`, chatId)
    } catch {}
  }

  function recentInbound(cfg, friend = '', limit = 2) {
    if (channel)
      return channel
        .recent()
        .filter((row) => row.role === 'user')
        .slice(-limit)
    const ownerKey = chatIdOf(cfg, friend)
    try {
      const rows = []
      for (const day of (hub.chatLogDays?.() || []).slice(-2)) {
        for (const e of hub.chatLogOf?.(day) || []) {
          if (!e || e.forgottenAt) continue
          if (String(e.chatId) !== ownerKey) continue
          if (e.who === 'bot') continue
          const text = String(e.text || '')
            .replace(/\s+/g, ' ')
            .trim()
          if (text) rows.push({ text, at: Number(e.t) || 0 })
        }
      }
      return rows.slice(-limit)
    } catch {
      return []
    }
  }

  const { maybeNudge } = createNudge({
    channel,
    chatIdOf,
    nudgeFile,
    recentInbound,
    socialRandom,
    getConfig,
    hub,
    log,
  })

  let enginePolicySource = null
  function setEnginePolicySource(p) {
    enginePolicySource = p || null
  }
  function engineCredential() {
    return enginePolicySource
  }

  function observeInbound(state, friend) {
    const at =
      channel || friend ? recentInbound(getConfig(), friend, 1).at(-1)?.at : hub.lastOwnerChatAt
    state.lastInboundAt = Math.max(state.lastInboundAt, Number(at) || 0)
  }

  async function tickOne(cfg, config, friend = '') {
    const now = Date.now()
    const saved = readJson(stateFile(friend), null)
    const state = loadState(config, now, friend, saved)
    observeInbound(state, friend)
    if (!friend && (await maybeNudge(cfg, config, state, now))) {
      saveState(state, friend)
      return true
    }
    if (channel ? channel.busy() : hub.systemSessionCooldown?.('purpose', { key: friend }))
      return false
    const env = {
      enabled: true,
      modeOk: true,
      dshReady: true,
      paused: false,
      ownerAllowed: true,
      busy: false,
      friendOk: true,
      budgetBlocked: false,
      socialRandom,
      ownerIdleMs: now - lastPrivateAt(cfg, friend),
    }
    const verdict = evaluatePurposeTick({ now, config, state, env })
    if (verdict.action !== 'run') {
      if (verdict.reason !== 'waiting')
        markPurposeSkip(state, {
          now,
          reason: verdict.reason,
          nextFireAt: verdict.nextFireAt || state.nextFireAt,
        })
      if (
        verdict.reason !== 'waiting' ||
        saved?.nextFireAt !== state.nextFireAt ||
        saved?.day !== state.day ||
        saved?.lastInboundAt !== state.lastInboundAt ||
        saved?.socialDay !== state.socialDay
      )
        saveState(state, friend)
      return false
    }
    await runOnce({ reason: friend ? '定时（白名单）' : '定时', config, state, friend })
    return true
  }

  async function tick() {
    if (channel && (!channel.available() || isMuted?.(roomKey(channel.target)))) return false
    if (!channel?.friend && (await tickReminders())) return true
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    if (!config.enabled || !ownerId(cfg)) return false
    const ownerConfig = applyPersonaOverrides(config, personaOf(cfg))
    if (channel)
      return channel.friend ? tickOne(cfg, config, channel.target.id) : tickOne(cfg, ownerConfig)
    if (
      !isMuted?.(chatIdOf(cfg)) &&
      !memoryOf()?.dislikes?.(ownerId(cfg)) &&
      (await tickOne(cfg, ownerConfig))
    )
      return true
    for (const qq of cfg.speakUp?.allow || []) {
      if (
        String(qq) === String(ownerId(cfg)) ||
        isMuted?.(chatIdOf(cfg, qq)) ||
        memoryOf()?.dislikes?.(qq)
      )
        continue
      if (await tickOne(cfg, config, String(qq))) return true
    }
  }

  async function fire(reason = '手动') {
    const cfg = getConfig()
    const config = applyPersonaOverrides(purposeConfig(cfg), personaOf(cfg))
    if (!config.enabled) return { outcome: 'disabled' }
    if (isMuted?.(chatIdOf(cfg))) return { outcome: 'muted' }
    if (!channel && memoryOf()?.dislikes?.(ownerId(cfg))) return { outcome: 'disliked' }
    if (!ownerId(cfg)) return { outcome: 'no-owner' }
    const state = loadState(config)
    return runOnce({ reason, config, state, force: true })
  }

  function state() {
    const normalized = loadState(purposeConfig(getConfig()))
    return {
      count: normalized.countToday,
      countToday: normalized.countToday,
      day: normalized.day,
      nextFireAt: normalized.nextFireAt,
      lastOutcome: normalized.lastOutcome,
      lastPurpose: normalized.lastPurpose,

      reminders: reminderList(),
      intentions: intentionList(),
    }
  }

  function status() {
    const config = purposeConfig(getConfig())
    return summarizePurposeState(loadState(config), { config, emotions: emotionItems() })
  }

  async function preview() {
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    const now = Date.now()
    const state = structuredClone(loadState(config, now))
    const ctx = await prepare(cfg, config, state, now)
    const lastMasterAt = ctx.lastMasterAt
    const picked = selectPurpose({
      seeds: ctx.seeds,
      goals: ctx.goals,
      pending: state.pending,
      history: state.history,
      config,
      drives: ctx.drives,
      now,
      lastMasterAt,
      emotions: emotionItems(),
    })
    const prompt = picked.purpose
      ? promptFor(
          cfg,
          config,
          picked.purpose,
          { ...ctx, candidates: picked.candidates },
          state,
          now,
        )
      : ''
    return {
      stats: ctx.materials.stats,
      materials: ctx.materials.items.map((m) => ({
        kind: m.kind,
        source: m.source,
        who: m.who,
        text: m.text,
        scoredEmotion: m.scoredEmotion || '',
      })),
      drives: ctx.drives,
      goals: ctx.goals.slice(0, 5).map((g) => ({
        owner: g.owner,
        domain: g.domain,
        intent: g.intent,
        confidence: g.confidence,
        risk: g.risk,
        status: g.status,
      })),
      candidates: picked.candidates.map((c) => ({
        owner: c.goalOwner,
        need: c.need,
        action: c.action,
        text: c.text,
        confidence: c.confidence,
        risk: c.risk,
      })),
      selected: picked.purpose && {
        text: picked.purpose.text,
        need: picked.purpose.need,
        action: pAction(picked.purpose),
        owner: picked.purpose.goalOwner,
        confidence: picked.purpose.confidence,
      },
      prompt,
    }
  }
  const pAction = (p) => p.action || ''

  function drivesRule() {
    const cfg = getConfig()
    if (cfg.enabled === false) return ''

    if (!isOn(cfg.ext?.purpose)) return ''
    const s = readJson(stateFile(), null)
    if (!s) return ''
    const drives = s.drives || {}
    const top = PURPOSE_NEEDS.map((need) => ({
      need,
      label: NEED_LABELS[need] || need,
      score: Number(drives[need]) || 0,
    }))
      .filter((x) => x.score >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
    if (!top.length) return ''
    return `（你最近心里比较想要：${top.map((t) => t.label).join('、')}。它会自然影响你想聊什么，不用说出来。）`
  }

  {
    const bootConfig = purposeConfig(getConfig())
    log.info?.(
      `目的：醒着窗口派生安静时段 ${bootConfig.quietStart} ~ ${bootConfig.quietEnd}（起止相同 = 不启用安静时段）`,
    )
  }

  return {
    tick,
    checkPlans: () => {
      if (channel?.friend || channel?.busy() || isMuted?.(chatIdOf(getConfig()))) return false
      return tickReminders()
    },
    tickAppointments: () => {
      if (channel?.friend || isMuted?.(chatIdOf(getConfig()))) return false
      return tickAppointments()
    },
    fire,
    state,
    status,
    preview,
    run: fire,
    drivesRule,
    brokerReview,
    setEnginePolicySource,
    addReminder,
    closeReminder,
    addIntention,
    completeIntention,
    reschedule,
    closeIntention,
    intentions: intentionList,
    reminders: reminderList,
  }
}
