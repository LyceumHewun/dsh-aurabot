import { createHash, randomUUID } from 'node:crypto'
import { open, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roomKey } from '../../../src/core/bot/room.ts'
import { isSandboxAccount } from '../../../src/core/config/owners.ts'
import { elementBytes, type MediaResolver } from '../../../src/core/net/index.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import type { Element } from '../../../src/types/core/element.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import { defineTool, int, str, type ToolContentBlock } from '../../../src/tools/index.ts'
import type { GifGridOptions, Semaphore } from './engine.ts'
import { videoFrame, videoGrid } from './video.ts'
import { biliShareUrl } from '../../../src/core/message/media/bili-link.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { BiliError, downloadBili, resolveShare } from './bilibili.ts'

const ttl = 30 * 60_000
const limit = 60 * 1024 ** 2
type Clip = {
  id: string
  scope: string
  file: string
  owned: boolean
  expires: number
  buffer: Buffer
  hint: string
  indices: number[]
}
interface Draft {
  platform: string
  botId: string
  type: 'private' | 'group' | 'channel'
  userId: string
  channelId: string
  elements: Element[]
}

async function localVideo(source: string, media: string) {
  const path = source.startsWith('file:') ? fileURLToPath(source) : source
  if (!isAbsolute(path) || /^[/\\]{2}/.test(path)) throw Error('无效媒体路径')
  const file = await realpath(path)
  const sub = relative(await realpath(media), file)
  if (!sub || sub === '..' || sub.startsWith('..' + sep) || isAbsolute(sub))
    throw Error('视频超出媒体目录')
  const info = await stat(file)
  if (!info.isFile() || info.size > limit) throw Error('视频无效或过大')
  return file
}

const discard = (file: string) => rm(file, { force: true, maxRetries: 2 }).catch(() => {})

export function videoReader(
  ctx: PluginContext,
  limiter: Semaphore,
  options: () => GifGridOptions,
  {
    media = () => dataDir('media'),
    download = elementBytes,
    now = Date.now,
    readBili = downloadBili,
    resolve = resolveShare,
  } = {},
) {
  const clips = new Map<string, Clip>()
  const jobs = new Map<string, Promise<Clip>>()
  let disposed = false
  const enabled = () => !disposed && ctx.config.processVideo !== false
  function remove(key: string, clip: Clip) {
    clips.delete(key)
    if (clip.owned) return discard(clip.file)
  }
  function prune() {
    for (const [key, clip] of clips) if (!enabled() || clip.expires <= now()) void remove(key, clip)
  }
  ctx.setInterval?.(prune, 60_000, '清理视频分镜缓存')
  ctx.on('dispose', async () => {
    disposed = true
    await Promise.all([...clips].map(([key, clip]) => remove(key, clip)))
  })

  async function prepare(
    scope: string,
    source: string,
    current: () => boolean,
    load?: () => Promise<Buffer>,
  ) {
    prune()
    const key = createHash('sha256')
      .update(JSON.stringify([scope, Boolean(load), source]))
      .digest('hex')
    const hit = clips.get(key) || jobs.get(key)
    if (hit) return hit
    if (jobs.size >= 6) throw Error('视频处理繁忙')
    const job = limiter.run(async () => {
      if (!current()) throw Error('会话不可用')
      const id = randomUUID()
      const owned = Boolean(load)
      const file = owned
        ? join(tmpdir(), 'aurabot-' + id + '.video')
        : await localVideo(source, media())
      let created = false
      try {
        if (load) {
          const bytes = await load()
          const handle = await open(file, 'wx', 0o600)
          created = true
          try {
            await handle.writeFile(bytes)
          } finally {
            await handle.close()
          }
        }
        if (!current()) throw Error('会话不可用')
        const { buffer, indices, n, truncated } = await videoGrid(file, options())
        if (!current()) throw Error('会话不可用')
        const hint =
          '视频分镜' +
          (truncated ? '（仅前 180 秒）' : '') +
          '，' +
          n +
          '×' +
          n +
          '，从左到右逐行读，空格忽略。各格时间（秒）' +
          indices.map((i) => i / 2).join('、') +
          '。可用 video_frame 放大，videoId=' +
          id +
          '，格号从 1 开始。仅画面，无音轨。'
        const clip = { id, scope, file, owned, expires: now() + ttl, buffer, hint, indices }
        if (clips.size >= 8) {
          const oldest = clips.entries().next().value!
          void remove(...oldest)
        }
        clips.set(key, clip)
        return clip
      } catch (e) {
        if (created) await discard(file)
        throw e
      }
    })
    jobs.set(key, job)
    try {
      return await job
    } finally {
      jobs.delete(key)
    }
  }

  ctx.on('before-parse', async (draft: Draft) => {
    if (!enabled() || !draft.elements.some((el) => el.type === 'video')) return
    const bot = ctx.bots.get(draft.botId, draft.platform)
    if (!bot || !bot.selfId || bot.selfId === draft.userId) return
    const self = bot.selfId
    const current = () =>
      enabled() &&
      ctx.bots.get(draft.botId, draft.platform) === bot &&
      bot.selfId === self &&
      !ctx.root.config.debug &&
      (ctx.root.config.enabled || isSandboxAccount(draft.platform, draft.botId)) &&
      ctx.chat.canReadMedia(bot, draft)
    if (!current()) return
    const scope = JSON.stringify([
      roomKey({
        platform: draft.platform,
        botId: draft.botId,
        type: draft.type,
        id: draft.type === 'private' ? draft.userId : draft.channelId,
      }),
      self,
    ])
    const videos = draft.elements.filter((el) => el.type === 'video')
    await Promise.all(
      videos.slice(0, 3).map(async (el) => {
        const source = String(
          el.attrs.url || el.attrs.src || el.attrs.file || el.attrs.path || '',
        ).trim()
        if (biliShareUrl(source)) return
        let preview: Element
        try {
          if (!source) throw Error('视频缺少可用地址')
          if (Number(el.attrs.size) > limit) throw Error('视频过大')
          const load = /^https?:\/\//i.test(source)
            ? () =>
                download(
                  { type: 'video', attrs: { url: source } },
                  { readAsset: (bot as MediaResolver).readAsset?.bind(bot) },
                  {
                    cache: false,
                    maxBytes: limit,
                    timeoutMs: 10_000,
                    signal: ctx.signal,
                    allowLocal: false,
                  },
                )
            : undefined
          const clip = await prepare(scope, source, current, load)
          preview = {
            type: 'videoGrid',
            attrs: { hint: clip.hint },
            children: [
              {
                type: 'image',
                attrs: { url: 'data:image/jpeg;base64,' + clip.buffer.toString('base64') },
              },
            ],
          }
        } catch (error) {
          const message = String(error.message || '')
          const hint = /过大|超出.*限制|超过/.test(message)
            ? '视频过大，未生成分镜'
            : /未找到 FFmpeg/.test(message)
              ? '未安装 FFmpeg，未生成分镜'
              : /超时|timeout|timed out/i.test(message)
                ? '视频处理超时，未生成分镜'
                : '视频读取或抽帧失败，未看到画面'
          ctx.logger.debug(hint)
          preview = { type: 'videoGrid', attrs: { hint } }
        }
        if (current())
          el.children = [...(el.children || []).filter((c) => c.type !== 'videoGrid'), preview]
      }),
    )
  })

  function render(_args: unknown, value: unknown) {
    const result = value as { message: string; image?: Record<string, unknown> }
    const blocks: ToolContentBlock[] = [{ type: 'text', text: result.message }]
    if (result.image?.attachment) blocks.push({ ...result.image, type: 'image' })
    return blocks
  }

  return (where) => {
    if (!enabled() || !where.target?.botId || !where.selfId) return []
    const scope = JSON.stringify([roomKey(where.target), where.selfId])
    return [
      defineTool({
        name: 'video_frame',
        summary: '按格号放大当前聊天中收到的视频分镜。',
        description: '根据本会话视频分镜中的 videoId 和格号查看单帧细节，约 30 分钟内有效。',
        properties: { videoId: str('分镜中的 videoId'), frame: int('从 1 开始的格号，按行阅读') },
        required: ['videoId', 'frame'],
        execute: async ({ videoId, frame }) => {
          prune()
          const clip = [...clips.values()].find((c) => c.id === videoId && c.scope === scope)
          if (!clip || !Number.isInteger(frame) || clip.indices[Number(frame) - 1] === undefined)
            return { ok: false, message: '分镜已失效或格号无效，请核对或重发视频。' }
          const index = clip.indices[Number(frame) - 1]
          try {
            const bytes = await limiter.run(() => videoFrame(clip.file, index, options()))
            const image = await imageToolBlock(ctx.harness, bytes, {
              ffmpegPath: ctx.root.config.local?.ffmpegPath,
              maxSide: 1600,
              maxBytes: 1024 ** 2,
            })
            if (!image || !enabled()) throw Error()
            return { ok: true, image, message: '第 ' + frame + ' 格，约 ' + index / 2 + ' 秒' }
          } catch {
            return { ok: false, message: '无法放大该帧，请重发视频。' }
          }
        },
        render,
      }),
      defineTool({
        name: 'read_bilibili_video',
        summary: '按需看 B 站链接、短链或 BV 号的画面，单纯分享时不调用。',
        description:
          '需要看 B 站视频内容时调用。仅分享链接或询问网址时无需调用。返回当前分 P 的静态分镜，不向聊天发送视频。可再用 video_frame 放大指定格，不能据此推断台词。',
        properties: {
          source: str('单个 B 站视频链接、b23.tv 短链、播放器链接或 BV 号。保留分 P 参数 p。'),
        },
        required: ['source'],
        execute: async ({ source }) => {
          const target = where.target
          const current = () =>
            enabled() &&
            !ctx.root.config.debug &&
            (ctx.root.config.enabled || isSandboxAccount(target.platform, target.botId)) &&
            ctx.bots.get(target.botId, target.platform)?.selfId === where.selfId
          if (!current()) return { ok: false, message: '当前会话无法读取视频。' }
          try {
            const timeout = AbortSignal.timeout(45_000)
            const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout
            const video = await resolve(String(source || ''), signal)
            const maxBytes = Math.min(limit, fileLimitBytes(ctx.root.config))
            const key = 'bilibili:' + video.id + ':' + video.part
            const clip = await prepare(scope, key, current, () => readBili(video, maxBytes, signal))
            if (!current()) throw Error()
            const image = await imageToolBlock(ctx.harness, clip.buffer, {
              ffmpegPath: ctx.root.config.local?.ffmpegPath,
              maxSide: 1920,
              maxBytes: 2 * 1024 ** 2,
            })
            if (!image || !current()) throw Error()
            return {
              ok: true,
              image,
              videoId: clip.id,
              message: video.id + ' 第 ' + video.part + ' P，' + clip.hint,
            }
          } catch (error) {
            const message =
              error instanceof BiliError
                ? error.message
                : /未找到 FFmpeg/.test(error.message)
                  ? '需要先安装 FFmpeg 才能查看视频。'
                  : /太大|超过/.test(error.message)
                    ? '视频超过下载限制。'
                    : '未能下载视频或生成分镜，请勿假定已看到画面。'
            return { ok: false, message }
          }
        },
        render,
      }),
    ]
  }
}
