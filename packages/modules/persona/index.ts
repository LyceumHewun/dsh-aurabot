import { boundPersona } from '../../../src/persona/bindings.ts'
import {
  composePersonaBody,
  currentPersona,
  personaNow,
  personaScope,
  readPersonaSupplement,
} from '../../../src/persona/personas.ts'
import { createPersonaTeaching } from './teaching.ts'
import { lookMime, lookReferences } from '../../../src/persona/persona-look.ts'
import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import { defineTool, type ToolContentBlock } from '../../../src/tools/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

import type { PersonaService } from '../../../src/types/plugin/services.ts'
export type { PersonaService }

const DEFAULT_TOOL_REF_IMAGES = 3
const MAX_TOOL_REF_IMAGES = 5

export async function loadPersonaReferenceImages(opts: {
  personaId: string
  personaName: string
  limit?: number
  harness?: unknown
  ffmpegPath?: string
  references?: Array<{ id: string; note?: string; image: Buffer | null }>
  admitImage?: (buf: Buffer) => Promise<Record<string, unknown> | null>
}): Promise<{
  ok: boolean
  personaId: string
  personaName: string
  count: number
  labels: string[]
  images: Array<Record<string, unknown>>
  message: string
}> {
  const cap = Math.max(
    1,
    Math.min(MAX_TOOL_REF_IMAGES, Number(opts.limit) || DEFAULT_TOOL_REF_IMAGES),
  )
  let refs: Array<{ id: string; note?: string; image: Buffer | null }> = []
  try {
    refs = opts.references ?? lookReferences(opts.personaId)
  } catch {
    refs = []
  }
  const images: Array<Record<string, unknown>> = []
  const labels: string[] = []
  for (const item of refs) {
    if (images.length >= cap) break
    if (!item?.image || !Buffer.isBuffer(item.image) || !item.image.length) continue
    try {
      lookMime(item.image)
    } catch {
      continue
    }
    const block = opts.admitImage
      ? await opts.admitImage(item.image)
      : opts.harness
        ? await imageToolBlock(opts.harness, item.image, {
            ffmpegPath: opts.ffmpegPath,
            maxSide: 1400,
            maxBytes: 1024 * 1024,
          })
        : null
    if (!block) continue
    const idx = images.length + 1
    const name = `persona-ref-${idx}`
    images.push({ ...block, name })
    labels.push(item.note ? `${name}（${item.note}）` : name)
  }
  if (!images.length) {
    return {
      ok: true,
      personaId: opts.personaId,
      personaName: opts.personaName || opts.personaId,
      count: 0,
      labels: [],
      images: [],
      message: `当前人格「${opts.personaName || opts.personaId}」未配置可用的人设参考图。`,
    }
  }
  return {
    ok: true,
    personaId: opts.personaId,
    personaName: opts.personaName || opts.personaId,
    count: images.length,
    labels,
    images,
    message: `已加载当前人格「${opts.personaName || opts.personaId}」的 ${images.length} 张人设参考图（${labels.join('、')}），请直接结合画面与来图或外貌问题比对。`,
  }
}

export const name = '人格'
export const usage = '选择或编辑人格卡，设置机器人在对话中使用的名字和人格内容。'
export const botScoped = false
export function apply(ctx: PluginContext) {
  ctx.reminder?.add(
    '【人设参考图】严禁调用文件读取、搜索或终端工具去查看你自己的人格设定文件或本地人设图；仅当你确实需要核对自己的外貌设定（例如对方发图询问画里是不是你或询问外貌细节）时，才按需调用 aura-tool-persona_view_reference_images（未提供时先加载 persona） 读取当前人格参考图，普通闲聊和表情包不要调用。',
  )
  const teach = createPersonaTeaching(ctx)
  ctx.reminder?.add((where) => {
    if (!['group', 'private'].includes(where.target?.type)) return ''
    const id = personaScope.getStore() || boundPersona(ctx.root.config, where.target)
    const group = where.target.type === 'group' ? readPersonaSupplement(String(id), where.target) : ''
    return [
      group && '【本群人格补全】\n' + group,
      '【现场教学】只有当主人或权限 ≥ 4 的发言者明确教你【机器人自己】今后怎么接话、用什么语气/口吻或回复规则（如语音标点、插话引用、说话方式）时，才调用 aura-tool-persona_supplement 的 teach 并传该原话的 message id。要记住某个人（自己或他人）的身份、外貌、喜好、经历或具体约定，一律用 aura-tool-remember，禁止写进人格补全。普通聊天直接作答。',
    ].filter(Boolean).join('\n')
  })

  const service: PersonaService = {
    current(target) {
      const config = ctx.root.config
      const card = currentPersona(target ? boundPersona(config, target) : personaNow(config))
      return card
        ? { id: card.id, name: card.name, body: composePersonaBody(card, target) }
        : { id: '', name: 'AuraBot', body: '' }
    },
  }
  ctx.toolSummary?.('查看当前人格的外貌参考图。')
  ctx.tool(
    (where) => {
      if (!['private', 'group'].includes(where.target?.type || '')) return []
      return [
        defineTool({
          name: 'persona_supplement',
          always: true,
          description:
            '读取当前人格补全，或从主人、权限 ≥ 4 发言者的本轮原话中记下、修订、删除机器人自身的行为规范、说话口吻和回复习惯（不要记录用户或他人的事实、外貌、偏好、人设资料，那些请用 aura-tool-remember）。教学仅传原消息 ID，由工具定位来源和适用范围。',
          properties: {
            action: { type: 'string', enum: ['get', 'teach'], description: 'get 查看；teach 处理一条明确的现场教学。' },
            messageId: { type: 'string', description: 'teach 必填。使用提出教学要求的真实发言的 message id。' },
          },
          required: ['action'],
          execute: async ({ action, messageId }) => {
            const active = currentPersona(boundPersona(ctx.root.config, where.target))
            if (!active) return { ok: false, message: '未找到当前人格卡' }
            if (action === 'teach') {
              return teach(
                where.target,
                where.sourceMessage ? where : where.session,
                String(messageId || ''),
                where.selfId || where.session?.selfId,
              )
            }
            if (action !== 'get') return { ok: false, message: '仅支持 get 或 teach。' }
            const supplement = readPersonaSupplement(active.id)
            const group = where.target.type === 'group' ? readPersonaSupplement(active.id, where.target) : ''
            return {
              ok: true, personaId: active.id, supplement, group,
              message: [supplement, group && '本群补全：' + group].filter(Boolean).join('\n') || '当前尚无补全。',
            }
          },
        }),
        defineTool({
          name: 'persona_view_reference_images',
          summary: '查看当前人格的外貌参考图。',
          description:
            '按需读取当前人格卡配置的人设参考图（如三视图或角色立绘）。仅在对方发图问「画里是不是你」或需要确认自己外貌细节时调用；普通聊天、普通表情包禁止调用以节省上下文。',
          properties: {
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_TOOL_REF_IMAGES,
              description: '最多返回几张人设参考图（默认 3，最多 5）',
            },
          },
          render: (_args, value) => {
            const val = (value ?? {}) as {
              ok?: boolean
              message?: string
              images?: Array<Record<string, unknown>>
            }
            const blocks: ToolContentBlock[] = [
              {
                type: 'text',
                text:
                  val.ok === false
                    ? '✗ ' + (val.message || '读取人设参考图失败')
                    : val.message || '✓ 已读取人设参考图',
              },
            ]
            if (Array.isArray(val.images)) {
              for (const img of val.images) {
                if (img && img.attachment) blocks.push({ ...img, type: 'image' })
              }
            }
            return blocks
          },
          execute: async ({ limit }) => {
            const config = ctx.root.config
            const personaId = where.target ? boundPersona(config, where.target) : personaNow(config)
            const active = currentPersona(personaId)
            if (!active) return { ok: false, message: '未找到当前可用的人格卡' }
            return loadPersonaReferenceImages({
              personaId: active.id,
              personaName: active.name || active.id,
              limit: Number(limit) || DEFAULT_TOOL_REF_IMAGES,
              harness: ctx.harness,
              ffmpegPath: config.local?.ffmpegPath || '',
            })
          },
        }),
      ]
    },
    ['persona_supplement', 'persona_view_reference_images'],
  )
  ctx.provide('persona', service)
  return service
}
