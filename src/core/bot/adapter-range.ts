export interface AdapterRange {
  mode: 'all' | 'allow' | 'exclude'
  channels: string[]
  private: boolean
}

export function normalizeRanges(raw: unknown): Record<string, AdapterRange> {
  const result: Record<string, AdapterRange> = {}
  if (!raw || typeof raw !== 'object') return result
  for (const [instance, value] of Object.entries(raw)) {
    if (Object.hasOwn(Object.prototype, instance) || !value || typeof value !== 'object') continue
    const channels = Array.isArray(value.channels) ? value.channels : []
    result[instance] = {
      mode: value.mode === 'allow' || value.mode === 'exclude' ? value.mode : 'all',
      channels: [...new Set<string>(channels.map((id: unknown) => String(id).trim()).filter(Boolean))],
      private: value.private !== false,
    }
  }
  return result
}

export function inRange(range: AdapterRange | undefined, type: string, id: string) {
  if (!range) return true
  if (type === 'private') return range.private !== false
  if (range.mode === 'all') return true
  return Boolean(id) && range.channels.includes(String(id)) === (range.mode === 'allow')
}

export function overlap(a?: AdapterRange, b?: AdapterRange) {
  if (a?.private !== false && b?.private !== false) return true
  if (a?.mode === 'allow') return a.channels.some(id => inRange(b, 'group', id))
  if (b?.mode === 'allow') return b.channels.some(id => inRange(a, 'group', id))
  return true
}
