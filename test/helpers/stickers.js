import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { dataDir } from '../../src/core/store/index.ts'
import { isOwnerOf } from '../../src/core/config/owners.ts'
import { createHash } from 'node:crypto'

const BOT_ID = 'adapter-onebot'
const libraryDir = (platform, botId) => createHash('sha256').update(JSON.stringify([platform, botId])).digest('hex')

export function stickerBot(selfId = '20000002', extra = {}) {
  return { platform: 'qq', id: BOT_ID, selfId, status: 'online', supports: () => true, ...extra }
}

export function stickerCtx(config, bot = stickerBot()) {
  return {
    bots: {
      get: (id, platform) =>
        id === bot.id && (!platform || platform === bot.platform) ? bot : undefined,
      list: () => [bot],
    },
    services: {
      get: () => ({
        level: ({ id, platform, botId }) =>
          isOwnerOf(typeof config === 'function' ? config() : config, id, platform, botId) ? 4 : 1,
      }),
    },
    dataDir: (...parts) => {
      const dir = dataDir('modules-data', 'stickers')
      mkdirSync(dir, { recursive: true })
      return join(dir, ...parts)
    },
    get: () => undefined,
    on() {},
    effect() {},
  }
}

export const stickerHome = (root, bot = stickerBot()) =>
  join(root, 'modules-data', 'stickers', 'accounts', libraryDir(bot.platform, bot.id))

export const stickerTarget = (chat, bot = stickerBot()) => ({
  platform: bot.platform,
  botId: bot.id,
  type: chat.kind,
  id: chat.kind === 'group' ? String(chat.groupId) : String(chat.userId),
})
