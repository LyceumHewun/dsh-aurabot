import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyVoice } from '../../packages/modules/voice/index.ts'
import { createHub } from '../helpers/hub.js'
import { hostCtx } from '../helpers/chat-facade.js'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

function setupVoicePlugin(t, { voice = {}, moodVoice = 1, supportsVoice = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-voice-prompt-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    enabled: true,
    workspaceDir: dir,
    voice: { enabled: true, autoChance: 1, autoMaxChars: 80, ...voice },
  })
  const prompts = []
  const turns = []
  const base = hostCtx({
    bots: {
      get: () => ({ id: 'adapter-onebot', platform: 'qq', supports: () => supportsVoice }),
      list: () => [],
    },
  })
  applyVoice(
    {
      ...base,
      root: { config: cfg },
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      python: { active: () => false },
      server: { get() {}, post() {} },
      provide() {},
      lazy: (name) => (name === 'mood' ? { effects: () => ({ voice: moodVoice }) } : null),
      on: (name, fn) => {
        if (name === 'prompt') prompts.push(fn)
      },
      reminder: {
        turn: (chatId, text) => turns.push({ chatId, text }),
      },
    },
    cfg.voice,
  )
  t.after(() => {
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return { cfg, runPrompt: prompts[0], turns }
}

test('voice prompt 钩子按 autoChance 在当轮附注提示使用 <voice>，不改静态前缀', async (t) => {
  const s = setupVoicePlugin(t, { voice: { enabled: true, autoChance: 1, autoMaxChars: 60 } })
  const original = [{ type: 'text', text: '今天吃什么' }]
  const chat = { kind: 'private', chatId: 'private:1#qq/adapter-onebot' }
  const target = { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: '1' }

  const out = await s.runPrompt(original, { chat, target })
  assert.deepEqual(out, original)
  assert.equal(s.turns.length, 1)
  assert.equal(s.turns[0].chatId, chat.chatId)
  assert.match(s.turns[0].text, /【本轮语音建议】.*不超过 60 字.*<voice>/)

  // system 会话、autoChance=0、enabled=false 均不注入
  await s.runPrompt(original, { chat: { kind: 'system', chatId: 'system:1' }, target })
  s.cfg.voice.autoChance = 0
  await s.runPrompt(original, { chat, target })
  s.cfg.voice.autoChance = 1
  s.cfg.voice.enabled = false
  await s.runPrompt(original, { chat, target })
  assert.equal(s.turns.length, 1)

  const unsupported = setupVoicePlugin(t, { supportsVoice: false })
  await unsupported.runPrompt(original, { chat, target })
  assert.equal(unsupported.turns.length, 0)
})

test('autoChance 设为 100% 时，未写 <voice> 的普通 <message> 不再被事后强转语音', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-no-auto-voice-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const file = join(dir, 'voice.wav')
  writeFileSync(file, 'wav')
  const calls = []
  const spoken = []
  const cfg = normalize({
    enabled: true,
    workspaceDir: dir,
    voice: { enabled: true, autoChance: 1, autoMaxChars: 200 },
    stickers: { enabled: false },
  })
  const hub = createHub({
    dsh: {},
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call(action, params) {
        calls.push({ action, params })
        return { message_id: calls.length }
      },
    },
    stickers: {
      match: () => null,
      segmentFor: () => null,
      pickForReply: () => null,
      markUsed: () => {},
    },
    moodEffects: () => ({ voice: 1, sticker: 1, delay: 0 }),
    tts: {
      async speak(text) {
        spoken.push(text)
        return { file, engine: 'test' }
      },
    },
  })
  t.after(() => {
    hub.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })

  await hub.deliver('private:1#qq/adapter-onebot', '<message>画个图算什么大事</message>', {
    modelReply: true,
  })
  assert.equal(spoken.length, 0)
  const sentTypes = calls.flatMap((c) => c.params?.message?.map((s) => s.type) || [])
  assert.deepEqual(sentTypes, ['text'])
})
