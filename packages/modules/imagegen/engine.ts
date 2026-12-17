import { createHttpAdapters, customSupportsReference } from './http.ts'
import { isArk } from './ark.ts'
import type { ImageProviders } from '../../../src/core/service/image-providers.ts'
export { customRequest, isSingleReferenceOnly, isUnsupportedReference } from './http.ts'
import { lstatSync, readFileSync } from 'node:fs'
import { paintingPath } from './paintings.ts'
import { generationReference } from '../../../src/core/message/media/generation-reference.ts'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'
import { drawFormat, gifError, gifSizeFor, gifFrameCount } from './format.ts'
import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import { canSeeImages } from '../../../src/core/llm/index.ts'
import { imageSizeFor, normalizeRequestedSize } from './shape.ts'

type FetchOpenAIModelsOptions = Partial<
  Record<'baseUrl' | 'apiKey' | 'fetchImpl' | 'timeoutMs', any>
>
type GenerateOptions = Partial<
  Record<'format' | 'shape' | 'image' | 'images' | 'size' | 'count' | 'onRetry', any>
>
type DrawToolMessageOptions = {
  visual?: boolean
  seeOwn?: boolean
  delivery?: 'sent' | 'simulated' | 'queued'
}
export { imageToolBlock }

export async function resolveDrawImage(image, { hub, chat }) {
  if (image === undefined || image === null || image === '') return null
  if (typeof image !== 'string')
    throw new Error('参考图只接受 msg 图片编号、last、quote 或画作文件名')
  const ref = image.trim()
  let buf
  if (/^(last|最近|最近一张|最近发的图|对方最近发的图)$/i.test(ref)) {
    buf = await hub.referenceImage(chat, 'last')
  } else if (/^msg:-?[1-9]\d*:[1-9]\d*$/.test(ref)) {
    buf = await hub.referenceImage(chat, ref)
  } else if (/^(quote|引用|引用消息里的图)$/i.test(ref)) {
    buf = await hub.referenceImage(chat, 'quote')
  } else {
    if (!ref || /[\\/:\0]/.test(ref))
      throw new Error('参考图只接受 msg 图片编号、last、quote 或画作文件名，不接受路径或网址')
    const path = paintingPath(ref)
    if (!path || !lstatSync(path).isFile()) throw new Error('找不到这张画作，请使用图库里的文件名')
    buf = readFileSync(path)
  }
  if (!Buffer.isBuffer(buf) || !String(mimeOf(buf)).startsWith('image/'))
    throw new Error('参考图不是可用的图片')
  return buf
}

export async function fetchOpenAIModels({
  baseUrl,
  apiKey,
  fetchImpl,
  timeoutMs = 20000,
}: FetchOpenAIModelsOptions = {}) {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '')
  if (!base) throw new Error('请先填服务地址（一般以 /v1 结尾）')
  if (!/^https?:\/\//i.test(base)) throw new Error('服务地址要以 http:// 或 https:// 开头')
  const doFetch: typeof fetch =
    fetchImpl || ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
  let r
  try {
    r = await doFetch(`${base}/models`, {
      method: 'GET',
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const detail =
      error?.name === 'TimeoutError'
        ? '连接超时'
        : error?.cause?.code || error?.message || '连接失败'
    throw new Error(`连接不上服务地址：${detail}`)
  }
  const raw = await r.text().catch(() => '')
  let j = null
  try {
    j = JSON.parse(raw)
  } catch {}
  if (!r.ok) {
    if (r.status === 401 || r.status === 403)
      throw new Error(`API Key 没填或不对（HTTP ${r.status}）`)
    if (r.status === 404)
      throw new Error('这个地址没有 /models 接口（HTTP 404），确认服务地址一般以 /v1 结尾')
    const reason = j?.error?.message || j?.message
    throw new Error(
      `获取模型列表失败：HTTP ${r.status}${reason ? '：' + String(reason).slice(0, 200) : ''}`,
    )
  }
  const items = Array.isArray(j)
    ? j
    : Array.isArray(j?.data)
      ? j.data
      : Array.isArray(j?.models)
        ? j.models
        : null
  if (!items) throw new Error('接口返回的不是模型列表')
  const models = [
    ...new Set(
      items
        .map((it) => (typeof it === 'string' ? it : it?.id || it?.model || it?.name))
        .map((s) => String(s || '').trim())
        .filter(Boolean),
    ),
  ]
  if (!models.length) throw new Error('接口没有返回任何模型')
  return models
}

export function createImageGen({
  getConfig,
  log,
  local,
  dsh,
  fetchImpl,
  upstream,
  providers,
}: {
  getConfig: () => any
  log: any
  local?: any
  dsh?: any
  fetchImpl?: any
  upstream?: any
  providers?: ImageProviders
}) {
  const fetch: (input: any, init?: any) => Promise<any> =
    fetchImpl || ((...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args))
  const { viaImages, viaCustom } = createHttpAdapters(fetch, log)
  const selected = (c) => String(c.provider).startsWith('plugin:')
  const legacy = (c) => !selected(c) && !isArk(c)
  async function generate(
    prompt,
    { format, shape, image, images, size, count, onRetry }: GenerateOptions = {},
  ) {
    const cfg = getConfig()
    const config = cfg.imageGen
    const gif = drawFormat(format) === 'gif'
    const many = Math.max(1, Math.min(10, Math.round(Number(count ?? 1) || 1)))
    if (gif && !config.allowGif)
      throw gifError('GIF 动图还没开启，请主人在生图设置中打开「允许按需生成 GIF」')
    if (
      gif &&
      (config.provider !== 'openai' ||
        isArk(config) ||
        local?.active('image') ||
        upstream?.ready?.())
    )
      throw gifError('当前生图接法暂不支持按需 GIF，请使用支持 GIF 的 OpenAI 格式接口')
    if (many > 1) throw new Error('当前生图接口每次生成一张图片')
    const requestedSize = size == null || size === '' ? '' : normalizeRequestedSize(size)
    if (size != null && size !== '' && !requestedSize)
      throw new Error('图片尺寸格式不对，应为 1024x1024 或 2048x2048 这类格式')
    const c = { ...config, size: requestedSize || imageSizeFor(shape, config) }
    c.gif = gif
    if (gif && !requestedSize) c.size = gifSizeFor(shape, config)
    const sources = images ?? (image ? [image] : [])
    const refLimit = 8
    if (
      !Array.isArray(sources) ||
      sources.length > refLimit ||
      sources.some((buf) => !Buffer.isBuffer(buf) || !String(mimeOf(buf)).startsWith('image/'))
    )
      throw new Error(`参考图须为最多 ${refLimit} 张可用图片`)
    if (image != null && (!Buffer.isBuffer(image) || !String(mimeOf(image)).startsWith('image/')))
      throw new Error('参考图不是可用的图片')
    if (sources.length && c.img2img === false) throw new Error('参考图功能已关闭')
    const refs: Buffer[] = []
    for (const source of sources)
      refs.push(await generationReference(source, cfg.local?.ffmpegPath, refs.length + 1))
    image = refs[0] || null

    if (legacy(c) && !local?.active('image') && upstream && !image && !gif) {
      const full = [c.stylePrompt, prompt].filter(Boolean).join('，')
      const handled = await upstream(full, { shape, size: c.size })
      if (handled != null) {
        if (!Buffer.isBuffer(handled) || !handled.length) throw new Error('生图接口没有返回图片')
        if (!String(mimeOf(handled)).startsWith('image/')) throw new Error('生图接口返回的不是图片')
        log.info(
          `画好了一张图（${Math.round(handled.length / 1024)}KB，外部生图模块）：${prompt.slice(0, 40)}`,
        )
        return handled
      }
    }

    if (legacy(c) && local?.active('image')) {
      const { toImageBuffer } = await import('../../../src/local/index.ts')
      const t = Date.now()
      const buf = await toImageBuffer(
        await local.call('image', {
          prompt: [c.stylePrompt, prompt].filter(Boolean).join('，'),
          size: c.size,
          ...(refs.length > 1
            ? { images: refs.map((buf) => buf.toString('base64')) }
            : image
              ? { image: image.toString('base64') }
              : {}),
        }),
      )
      log.info(
        `本地画好了一张图（${Math.round(buf.length / 1024)}KB，${Math.round((Date.now() - t) / 1000)}s）：${prompt.slice(0, 40)}`,
      )
      return buf
    }
    if (!c.enabled) throw new Error('生图还没开启')
    const full = [c.stylePrompt, prompt].filter(Boolean).join('，')
    const t = Date.now()
    let buf
    try {
      if (selected(c)) {
        const provider = providers?.get(c.provider)
        if (!provider) throw Error('所选生图插件未连接，请检查插件状态')
        if (refs.length > (provider.referenceLimit ?? 0))
          throw Error('当前生图插件不支持该数量的参考图')
        const bytes = await provider.generate({
          prompt: full,
          size: c.size,
          references: refs.map((b) => new Uint8Array(b)),
          signal: AbortSignal.timeout(180000),
        })
        if (!(bytes instanceof Uint8Array)) throw Error('生图插件未返回图片数据')
        buf = Buffer.from(bytes)
      } else if (c.provider === 'custom') buf = await viaCustom(c, full, image, refs)
      else if (c.provider === 'openai' || c.provider === 'ark')
        buf = await viaImages(c, full, image, refs)
      else throw Error('请在生图设置中选择 OpenAI 格式、火山方舟或自定义接口')
    } catch (error) {
      if (selected(c) || gif || many > 1 || !c.fallbackEnabled || !error.imageRequestFailed)
        throw error
      let last = error
      for (const endpoint of c.fallbacks || []) {
        if (!['openai', 'ark'].includes(endpoint.provider) || !endpoint.model || !endpoint.baseUrl)
          continue
        if (onRetry) await onRetry({ error: last })
        try {
          buf = await viaImages({ ...c, ...endpoint }, full, image, refs)
          break
        } catch (next) {
          last = next
          if (!next.imageRequestFailed) throw next
        }
      }
      if (!buf) throw last
    }
    if (gif && gifFrameCount(buf) < 2) {
      const kind =
        {
          'image/png': 'PNG 静态图',
          'image/jpeg': 'JPEG 静态图',
          'image/webp': 'WebP 图片',
          'image/gif': '单帧或损坏的 GIF',
        }[mimeOf(buf)] || '无法识别的内容'
      throw gifError(
        `接口没有返回有效的多帧 GIF 动图，实际返回${kind}；已停止发送，请检查接口或模型的 GIF 支持`,
      )
    }
    if (!buf || !buf.length) throw new Error('生图接口没有返回图片')
    if (!String(mimeOf(buf)).startsWith('image/')) throw new Error('生图接口返回的不是图片')
    log.info(
      `画好了一张图（${Math.round(buf.length / 1024)}KB，${Math.round((Date.now() - t) / 1000)}s）：${prompt.slice(0, 40)}`,
    )
    return buf
  }

  const notReadyReason = () => {
    const c = getConfig().imageGen
    if (legacy(c)) {
      if (local?.active('image')) return ''
      try {
        if (upstream?.ready?.()) return ''
      } catch {}
    }
    if (!c.enabled) return '生图还没开启：面板「生图」页右上角开关打开并保存'
    if (selected(c)) return providers?.get(c.provider) ? '' : '所选生图插件未连接，请检查插件状态'
    if (c.provider === 'custom')
      return c.custom?.url ? '' : '自定义生图接口地址还没填（面板「生图」页）'
    if (!['openai', 'ark'].includes(c.provider)) return '请在生图设置中选择可用的生图服务'
    return c.baseUrl && c.model ? '' : '还没填生图服务地址或模型（面板「生图」页）'
  }
  const enabled = () => !notReadyReason()
  const canSee = async () => Boolean(dsh && (await canSeeImages(dsh, getConfig())) === true)
  const toolImage = async (buf) =>
    dsh ? imageToolBlock(dsh, buf, { ffmpegPath: getConfig().local?.ffmpegPath, log }) : null
  async function referenceLimit() {
    const c = getConfig().imageGen
    if (c.img2img === false) return 0
    if (legacy(c) && local?.active('image')) {
      if (typeof local.referenceLimit === 'function') return local.referenceLimit()
      return typeof local.supportsImage !== 'function' || (await local.supportsImage()) ? 1 : 0
    }
    if (!c.enabled) return 0
    if (selected(c)) return providers?.get(c.provider)?.referenceLimit ?? 0
    if (!['openai', 'custom', 'ark'].includes(c.provider)) return 0
    if (c.provider === 'custom')
      return customSupportsReference(c.custom || {}, '{images}')
        ? 8
        : customSupportsReference(c.custom || {})
          ? 1
          : 0
    if (!c.baseUrl || !c.model) return 0
    if (/^dall-e-3$/i.test(c.model || '')) return 0
    if (/^dall-e-2$/i.test(c.model || '')) return 1
    return 8
  }
  const supportsReference = async () => (await referenceLimit()) > 0

  return { generate, canSee, toolImage, enabled, notReadyReason, supportsReference, referenceLimit }
}

export function drawToolMessage({
  visual = false,
  seeOwn = true,
  delivery = 'sent',
}: DrawToolMessageOptions = {}) {
  const result =
    delivery === 'simulated'
      ? '画好了。当前为模拟发送，图片未实际发送'
      : delivery === 'queued'
        ? '画好了，图片已加入待发送队列'
        : '画好发出去了'
  if (!visual) return result + '，但这次没能把图片交给你看；别描述画面里有什么'
  if (!seeOwn) return result + '。这次没把图给你看，别描述画面里有什么'
  return result
}

export function drawResultBlocks(_args, value) {
  const text =
    value && value.ok === false
      ? '✗ ' + (value.message || '没成功')
      : (value && value.message) || '✓'
  const blocks = [{ type: 'text', text }]
  const img = value && value.image
  if (img && img.attachment) blocks.push({ ...img, type: 'image' })
  return blocks
}
