const base64Token = /(?:base64:\/\/|data:[^;\s,]+;base64,)?([A-Za-z0-9+/_-]{4,}={0,2})/g
const utf8 = new TextDecoder('utf-8', { fatal: true })

function decodeBase64Token(token: string): string | null {
  if (token.length > 16384) return null
  const canonical = token.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  try {
    const binary = atob(canonical)
    if (btoa(binary).replace(/=+$/, '') !== canonical) return null
    const text = utf8.decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
    if (!text || /[\u0000-\u0008\u000e-\u001f]/u.test(text)) return null
    return text
  } catch {
    return null
  }
}

export function matchesPatterns(field: string, patterns: readonly RegExp[]): boolean {
  const normalized = field.normalize('NFKC')
  return patterns.some((pattern) => pattern.test(field) || pattern.test(normalized))
}

export function searchableText(input: string): string[] {
  const fields = [input]
  for (const [, token] of input.matchAll(base64Token)) {
    const text = decodeBase64Token(token)
    if (text) fields.push(text)
  }
  return fields
}

function replacePattern(text: string, pattern: RegExp, mask: string): { text: string; changed: boolean } {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const global = new RegExp(pattern.source, flags)
  let changed = false
  const replace = (source: string) =>
    source.replace(global, (match) => {
      if (!match) return match
      changed = true
      return mask
    })
  const direct = replace(text)
  const current = changed ? direct : text
  const normalized = current.normalize('NFKC')
  if (normalized !== current && pattern.test(normalized)) {
    const fromNormalized = replace(normalized)
    return { text: fromNormalized, changed: true }
  }
  return { text: current, changed }
}

export function redactText(
  input: string,
  patterns: readonly RegExp[],
  mask = '[已脱敏]',
): { text: string; changed: boolean } {
  let changed = false
  let out = input.replace(base64Token, (full, token: string) => {
    const decoded = decodeBase64Token(token)
    if (!decoded || !matchesPatterns(decoded, patterns)) return full
    changed = true
    return mask
  })
  for (const pattern of patterns) {
    const next = replacePattern(out, pattern, mask)
    if (next.changed) {
      out = next.text
      changed = true
    }
  }
  return { text: out, changed }
}
