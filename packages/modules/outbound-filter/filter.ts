import { matchesPatterns, redactText, searchableText } from './inspect.ts'
import type { Element, Ctx } from '../../sdk/aurabot.d.ts'

const mask = '[已脱敏]'
const metadata = ['alt', 'title', 'name', 'filename', 'href', 'url', 'src']
const linkAttrs = ['href', 'url', 'src']
const textAttrs = ['alt', 'title', 'name', 'filename']

function isIgnoredUploadAttr(el: Element, key: string, value: unknown): boolean {
  const upload =
    ['src', 'url'].includes(key) &&
    ['image', 'audio', 'voice', 'video', 'file'].includes(el.type)
  if (!upload || typeof value !== 'string') return false
  return /^(?:file:|[a-z]:[\\/]|\/(?!\/)|\\\\)/i.test(value) || /^(?:data:|base64:\/\/)/i.test(value)
}

function matchesAny(fields: string[], patterns: readonly RegExp[]): boolean {
  return fields.some((field) => matchesPatterns(field, patterns))
}

function searchable(elements: Element[]) {
  const text: string[] = [],
    fields: string[] = []
  const visit = (el: Element) => {
    if (el.type === 'text') text.push(String(el.attrs.content || ''))
    if (el.type === 'br') text.push('\n')
    for (const key of metadata) {
      const value = el.attrs[key]
      if (isIgnoredUploadAttr(el, key, value)) continue
      if (typeof value === 'string') fields.push(value)
    }
    el.children?.forEach(visit)
  }
  elements.forEach(visit)
  return [text.join(''), ...fields].flatMap(searchableText)
}

function redactElements(elements: Element[], patterns: readonly RegExp[]) {
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i]
    const linkMatched = linkAttrs.some((key) => {
      const value = el.attrs[key]
      if (typeof value !== 'string' || isIgnoredUploadAttr(el, key, value)) return false
      return matchesAny(searchableText(value), patterns)
    })
    if (linkMatched) {
      elements[i] = { type: 'text', attrs: { content: mask } }
      continue
    }
    if (el.type === 'text') {
      const res = redactText(String(el.attrs.content || ''), patterns, mask)
      if (res.changed) el.attrs.content = res.text
    }
    for (const key of textAttrs) {
      const value = el.attrs[key]
      if (typeof value !== 'string') continue
      const res = redactText(value, patterns, mask)
      if (res.changed) el.attrs[key] = res.text
    }
    if (el.children?.length) redactElements(el.children, patterns)
  }
}

export function apply(ctx: Ctx) {
  let saved = ''
  let expressions: RegExp[] = []
  let invalid = false
  ctx.on('before-send', ({ elements, platform, botId }) => {
    const patterns = ctx.config.patterns ?? []
    const revision = JSON.stringify(patterns)
    if (saved !== revision) {
      saved = revision
      try {
        expressions = patterns.filter(Boolean).map((source) => new RegExp(source, 'iu'))
        invalid = false
      } catch {
        invalid = true
        ctx.logger.warn('出站正则格式无效，发送已暂停')
      }
    }
    if (invalid) return false
    if (!matchesAny(searchable(elements), expressions)) return
    redactElements(elements, expressions)
    if (matchesAny(searchable(elements), expressions)) {
      elements.splice(0, elements.length, { type: 'text', attrs: { content: mask } })
    }
    ctx.logger.warn('已脱敏含敏感内容的出站消息（' + platform + ' / ' + botId + '）')
  })
}
