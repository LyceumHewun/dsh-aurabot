import { existsSync, readFileSync } from 'node:fs'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { Schema } from '../../sdk/index.ts'
import { defineTool, int, str, type ToolContentBlock } from '../../../src/tools/index.ts'
import { registerImagePolicy } from '../../../src/core/message/media/preview.ts'
import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import { gifBufferToGrid, Semaphore, type GifGridOptions } from './engine.ts'
import { videoReader } from './video-input.ts'

export const name = '图片预处理功能'
export const botScoped = false
export const description = '为模型生成静态图预览、长截图分段、GIF 和视频分镜，保留原始消息。'
export const usage =
  '长宽比达到 3 倍且超过预览长边限制时，分段保留重叠区域。GIF 和视频按变化最多抽九帧。视频附件自动处理，B 站分享链接仅在模型调用工具时读取公开画面。视频需要 FFmpeg，每条消息最多处理三个视频的前 180 秒，仅分析画面。网络视频下载上限 60 MB，同时受框架下载限制。最近 8 个视频可在原会话按格放大，最多缓存 30 分钟。'

export const config = Schema.object({
  autoConvertInbound: Schema.boolean().default(true).title('将 GIF 动图转为关键帧网格'),
  splitLongImages: Schema.boolean().default(true).title('分段阅读过长图片'),
  processVideo: Schema.boolean().default(true).title('视频分镜与 B 站按需阅读'),
  maxSide: Schema.number()
    .min(512)
    .max(2048)
    .step(128)
    .default(2048)
    .title('静态预览长边上限（像素）'),
  maxSlices: Schema.number()
    .min(1)
    .max(8)
    .step(1)
    .default(6)
    .title('单张长图最多分段数（1 为整图缩放）'),
  maxFrames: Schema.number()
    .min(2)
    .max(9)
    .step(1)
    .default(9)
    .title('最多提取关键帧数（上限 3×3 九宫格）'),
  changeThreshold: Schema.number()
    .min(0.01)
    .max(0.5)
    .step(0.01)
    .default(0.06)
    .title('画面变化敏感阈值（越小越敏感，默认 0.06）'),
  maxSizeKb: Schema.number()
    .min(128)
    .max(1024)
    .step(32)
    .default(960)
    .title('GIF 网格图体积上限（KB，最大 1024）'),
  cellMaxSide: Schema.number()
    .min(160)
    .max(640)
    .step(32)
    .default(384)
    .title('单格最大边长（像素）'),
  format: Schema.union(['jpeg', 'webp']).default('jpeg').title('输出图片格式'),
  maxConcurrency: Schema.number().min(1).max(6).step(1).default(2).title('最大并发转码数'),
})

export function apply(ctx: PluginContext) {
  const concurrency = Math.max(1, Math.min(6, Number(ctx.config.maxConcurrency) || 2))
  const limiter = new Semaphore(concurrency)

  function buildOptions(overrides: Partial<GifGridOptions> = {}): GifGridOptions {
    const ffmpegSvc = ctx.get?.('ffmpeg') as
      | {
          run?: (
            args: string[],
            opts?: { timeoutMs?: number },
          ) => Promise<{ stdout: Buffer; stderr: Buffer }>
        }
      | undefined
    return {
      maxFrames: Number(ctx.config.maxFrames) || 9,
      changeThreshold: Number(ctx.config.changeThreshold) || 0.06,
      maxSizeKb: Number(ctx.config.maxSizeKb) || 960,
      cellMaxSide: Number(ctx.config.cellMaxSide) || 384,
      format: ctx.config.format === 'webp' ? 'webp' : 'jpeg',
      ffmpegPath: ctx.root.config.local?.ffmpegPath || '',
      ...(ffmpegSvc?.run ? { runFfmpeg: (args, opts) => ffmpegSvc.run!(args, opts) } : {}),
      ...overrides,
    }
  }

  async function convertBuffer(buf: Buffer, overrides: Partial<GifGridOptions> = {}) {
    return limiter.run(() => gifBufferToGrid(buf, buildOptions(overrides)))
  }

  const videoTools = videoReader(ctx, limiter, () => buildOptions({ timeoutMs: 12_000 }))
  if (ctx.harness) {
    const remove = registerImagePolicy(ctx.harness, () => ({
      slices:
        ctx.config.splitLongImages === false
          ? 1
          : Math.max(1, Math.min(8, Math.floor(Number(ctx.config.maxSlices) || 6))),
      side: Math.max(512, Math.min(2048, Math.floor(Number(ctx.config.maxSide) || 2048))),
      ffmpegPath: ctx.root.config.local?.ffmpegPath || '',
      grid:
        ctx.config.autoConvertInbound === false
          ? undefined
          : (data) => gifBufferToGrid(data, buildOptions()),
      run: (job) => limiter.run(job),
    }))
    ctx.on('dispose', remove)
  }

  ctx.toolSummary?.('查看 GIF 网格、按需阅读 B 站视频或放大视频分镜。')
  ctx.tool(
    (where) => {
      if (!['private', 'group', 'channel'].includes(where.target?.type || '')) return []
      const video = videoTools(where)
      if (ctx.config.autoConvertInbound === false || where.target.type === 'channel') return video
      return [
        ...video,
        defineTool({
          name: 'gif_to_grid',
          summary: '将 GIF 关键帧拼成静态网格图供查看。',
          description:
            '将指定本地路径或 http/https 链接的 GIF 动图按画面变化智能抽帧，拼成不超过 1MB 的静态网格大图（最多 3×3 九宫格），便于一次看懂整段动图变化。',
          properties: {
            source: str('GIF 图片的本地文件路径或 http/https 链接'),
            maxFrames: int('最多提取的关键帧数（2~9，默认按插件配置）'),
          },
          required: ['source'],
          slow: '正在把这张动图按动作变化拆成关键帧拼图…',
          render: (_args, value) => {
            const val = (value ?? {}) as {
              ok?: boolean
              message?: string
              image?: Record<string, unknown>
            }
            const blocks: ToolContentBlock[] = [
              {
                type: 'text',
                text:
                  val.ok === false
                    ? '✗ ' + (val.message || '转换失败')
                    : val.message || '✓ 已生成 GIF 关键帧网格图',
              },
            ]
            if (val.image && val.image.attachment) blocks.push({ ...val.image, type: 'image' })
            return blocks
          },
          execute: async ({ source, maxFrames }) => {
            const target = String(source || '').trim()
            if (!target) return { ok: false, message: '请提供 GIF 文件路径或链接' }
            let buf: Buffer
            if (/^https?:\/\//i.test(target)) {
              const resp = await fetch(target, { signal: AbortSignal.timeout(15_000) })
              if (!resp.ok) return { ok: false, message: `下载 GIF 失败（HTTP ${resp.status}）` }
              buf = Buffer.from(await resp.arrayBuffer())
            } else {
              if (!existsSync(target)) return { ok: false, message: '找不到指定的本地 GIF 文件' }
              buf = readFileSync(target)
            }
            const grid = await convertBuffer(buf, maxFrames ? { maxFrames: Number(maxFrames) } : {})
            const img = ctx.harness
              ? await imageToolBlock(ctx.harness, grid.buffer, {
                  ffmpegPath: ctx.root.config.local?.ffmpegPath,
                  maxSide: 1400,
                  maxBytes: 1024 * 1024,
                })
              : null
            return {
              ok: true,
              totalFrames: grid.totalFrames,
              selectedFrames: grid.selectedIndices.length,
              selectedIndices: grid.selectedIndices,
              layout: `${grid.cols}x${grid.rows}`,
              bytes: grid.bytes,
              ...(img ? { image: img } : {}),
              message: `已从 ${grid.totalFrames} 帧中按画面变化抽取 ${grid.selectedIndices.length} 个关键帧，拼成 ${grid.cols}×${grid.rows} 静态网格图（${Math.round(grid.bytes / 1024)} KB），请按从左到右、从上到下顺序阅读。`,
            }
          },
        }),
      ]
    },
    ['gif_to_grid', 'video_frame', 'read_bilibili_video'],
  )

  const api = { convertBuffer }
  ctx.provide('gif-to-grid', api)
  return api
}
