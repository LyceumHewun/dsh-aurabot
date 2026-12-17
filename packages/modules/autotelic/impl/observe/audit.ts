import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

type CreateAuditorOptions = Partial<
  Record<
    'dir' | 'chatOfSession' | 'isOwnedSession' | 'log' | 'now' | 'maxChars' | 'flushMs' | 'ownRoot',
    any
  >
>

export const AUTOTELIC_CHAT_PREFIX = 'system:autotelic'

export function isAutotelicChat(chatId) {
  return String(chatId || '').startsWith(AUTOTELIC_CHAT_PREFIX)
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const clip = (v, n) => {
  const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v))
  return s.length > n ? s.slice(0, n) + '…' : s
}

function isInsideRoot(p, root) {
  if (!p || !root) return false
  try {
    const norm = (x) =>
      resolve(String(x))
        .replace(/[\\/]+$/, '')
        .toLowerCase()
    const target = norm(p)
    const base = norm(root)
    return target === base || target.startsWith(base + sep) || target.startsWith(base + '/')
  } catch {
    return false
  }
}

function dayFile(dir, d) {
  const p = (n) => String(n).padStart(2, '0')
  return join(dir, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`)
}

export async function readAuditDay(dir, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return []
  try {
    const text = await readFile(join(dir, `${date}.jsonl`), 'utf8')
    const out = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const { hash, prevHash, ...rec } = JSON.parse(line)
        out.push(rec)
      } catch {}
    }
    return out
  } catch {
    return []
  }
}

export async function verifyAuditChain(dir) {
  const out = { ok: true, total: 0, brokenAt: null }
  let files = []
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort()
  } catch {
    return out
  }
  let prev = ''
  for (const f of files) {
    let text = ''
    try {
      text = await readFile(join(dir, f), 'utf8')
    } catch (error) {
      out.ok = false
      out.brokenAt = { file: f, line: 0, reason: `读不了：${error.message}` }
      return out
    }
    const lines = text.split('\n').filter((l) => l.trim())
    for (let i = 0; i < lines.length; i++) {
      let rec
      try {
        rec = JSON.parse(lines[i])
      } catch (error) {
        out.ok = false
        out.brokenAt = { file: f, line: i + 1, reason: `不是合法 JSON：${error.message}` }
        return out
      }
      out.total++
      const { hash, prevHash, ...body } = rec
      const want = sha256((rec.prevHash || '') + JSON.stringify(body))
      if (rec.prevHash !== prev) {
        out.ok = false
        out.brokenAt = { file: f, line: i + 1, reason: `断链：prevHash 接不上（这里前面少了记录）` }
        return out
      }
      if (hash !== want) {
        out.ok = false
        out.brokenAt = { file: f, line: i + 1, reason: '哈希对不上：这条记录被改过' }
        return out
      }
      prev = hash
    }
  }
  return out
}

export function createAuditor({
  dir,
  chatOfSession,
  isOwnedSession,
  log,
  now = () => new Date(),
  maxChars = 240,
  flushMs = 2000,
  ownRoot = '',
}: CreateAuditorOptions = {}) {
  const queue = []
  let timer = null
  let writing = false
  let prevHash = null

  const pending = new Map()

  async function recoverChainHead(file) {
    try {
      const text = await readFile(file, 'utf8')
      const lines = text.split('\n').filter((l) => l.trim())
      const last = lines.at(-1)
      if (last) {
        prevHash = JSON.parse(last).hash || ''
        return
      }
    } catch {}

    try {
      const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort()
      const newest = files.at(-1)
      if (newest && join(dir, newest) !== file) {
        const text = await readFile(join(dir, newest), 'utf8')
        const last = text
          .split('\n')
          .filter((l) => l.trim())
          .at(-1)
        if (last) {
          prevHash = JSON.parse(last).hash || prevHash || ''
          return
        }
      }
    } catch {}
    prevHash = prevHash || ''
  }

  function schedule() {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      flush().catch(() => {})
    }, flushMs)
    if (timer.unref) timer.unref()
  }

  function argsSummary(args) {
    if (args == null) return ''
    if (typeof args === 'string') return clip(args, maxChars)
    if (typeof args !== 'object') return clip(String(args), maxChars)
    try {
      const parts = Object.entries(args).map(([k, v]) => {
        const s = typeof v === 'string' ? v : JSON.stringify(v)
        return `${k}=${clip(s ?? '', 120)}`
      })
      return clip(parts.join(' '), maxChars)
    } catch {
      return clip(String(args), maxChars)
    }
  }

  function record(entry) {
    try {
      const sessionId = String(entry.sessionId || '')
      if (typeof isOwnedSession === 'function' && !isOwnedSession(sessionId)) return
      const chatId = String((typeof chatOfSession === 'function' && chatOfSession(sessionId)) || '')
      if (!isAutotelicChat(chatId)) return
      queue.push({ ...entry, chatId })
      schedule()
    } catch (error) {
      log?.debug?.('审计入队失败：', error.message)
    }
  }

  async function flush() {
    if (writing || !queue.length) return
    writing = true
    try {
      const batch = queue.splice(0, queue.length)
      const byDay = new Map()
      for (const e of batch) {
        const d = now()
        const file = dayFile(dir, d)
        const body = {
          kind: e.kind || 'tool/intent',
          at: d.toISOString(),
          sessionId: clip(e.sessionId, 64),
          chatId: e.chatId,
          tool: e.tool || '',
          args: argsSummary(e.args),
          outcome: e.outcome == null ? '' : clip(e.outcome, maxChars),
        }
        if (prevHash == null) await recoverChainHead(file)
        const rec = { ...body, prevHash: prevHash || '' }
        const line = JSON.stringify({
          ...rec,
          hash: sha256((rec.prevHash || '') + JSON.stringify(body)),
        })
        prevHash = JSON.parse(line).hash
        byDay.set(file, (byDay.get(file) || []).join ? byDay.get(file) : [])
        byDay.set(file, [...(byDay.get(file) || []), line])
      }
      for (const [file, lines] of byDay) {
        await mkdir(dir, { recursive: true })
        await appendFile(file, lines.join('\n') + '\n', 'utf8')
      }
    } catch (error) {
      log?.debug?.('审计落盘失败（不影响工具执行）：', error.message)
    } finally {
      writing = false
      if (queue.length) flush().catch(() => {})
    }
  }

  const DENY_TOOLS = new Set([
    'bash',
    'pwsh',
    'sh',
    'cmd',
    'zsh',
    'subagent',
    'subagent_fork',
    'spawn_agent',
    'spawn_teammate',
    'send_message',
    'aura-tool-send_message',
    'task_board_run',

    'mcp__browser__browser_navigate',
    'mcp__browser__browser_snapshot',
    'mcp__browser__browser_find',
    'mcp__browser__browser_click',
    'mcp__browser__browser_type',
    'mcp__browser__browser_evaluate',
    'mcp__browser__browser_run_code_unsafe',
    'mcp__grabit__media_download',
    'mcp__grabit__media_batch',
    'team_task_list',
    'team_task_get',
    'team_task_create',
    'team_task_update',
    'task_board_list',
    'task_board_get',
    'task_board_create',
    'task_board_run',
    'task_board_manage',
    'list_agents',
    'interrupt_agent',
    'workflow',
    'schedule_create',
    'schedule_update',
    'schedule_delete',
  ])

  const WRITE_TOOLS = new Set(['edit', 'write'])
  function writablePathOf(exec) {
    const a = exec?.arguments
    const p = typeof a === 'string' ? '' : a?.file_path || a?.path || a?.filePath || ''
    return String(p || '')
  }

  return {
    async preExecute(exec, next) {
      let chatId = ''
      try {
        const sessionId = exec?.agent?.session?.id || ''
        chatId =
          isOwnedSession?.(sessionId) === false
            ? ''
            : String((typeof chatOfSession === 'function' && chatOfSession(sessionId)) || '')
        const tool = String(exec?.name || '')
        if (isAutotelicChat(chatId) && DENY_TOOLS.has(tool)) {
          record({
            kind: 'tool/denied',
            sessionId,
            tool,
            args: exec?.arguments,
            outcome: '第二道门：这个工具不在她的动作菜单里',
          })
          return {
            kind: 'deny',
            reason:
              '这个动作不在你的动作菜单里（只读 + 写自己目录为止）。要更多能力走提案（proposals/），别绕。',
          }
        }

        if (isAutotelicChat(chatId) && WRITE_TOOLS.has(tool)) {
          const p = writablePathOf(exec)
          if (ownRoot && !isInsideRoot(p, ownRoot)) {
            record({
              kind: 'tool/denied',
              sessionId,
              tool,
              args: exec?.arguments,
              outcome: `写到了自己目录外（${clip(p, 120)}）`,
            })
            return {
              kind: 'deny',
              reason: '只能写你自己数据目录里的文件（notes/ 之类）。别的地方不要动。',
            }
          }
        }

        const entry = { kind: 'tool/call', sessionId, tool, args: exec?.arguments }
        record(entry)
        const last = queue.at(-1)
        if (last) {
          const callId = String(exec?.callId || '')
          if (callId) pending.set(`${sessionId}|#${callId}`, last)
          pending.set(`${sessionId}|${tool}`, last)
        }
      } catch {}
      return next()
    },

    onSessionEvent(session, event) {
      try {
        const type = String(event?.type || '')
        if (!type.startsWith('tool/')) return
        const d = event?.data || {}
        const sessionId = session?.id || ''

        const msg = d.message || {}
        const blocks = Array.isArray(msg.content) ? msg.content : []
        const body = blocks
          .map((b) => (typeof b?.text === 'string' ? b.text : ''))
          .filter(Boolean)
          .join('\n')
        const outcomeText = d.error
          ? `error: ${clip(typeof d.error === 'string' ? d.error : d.error.name || d.error.reason || JSON.stringify(d.error), maxChars)}`
          : body || (d.result != null ? clip(String(d.result), maxChars) : '')

        const callId = String(d.callId || msg.toolCallId || msg.source?.callId || '')
        const tool = String(d.name || d.toolName || d.tool || '')
        let target = null
        if (callId && pending.has(`${sessionId}|#${callId}`))
          target = pending.get(`${sessionId}|#${callId}`)
        if (!target && tool && pending.has(`${sessionId}|${tool}`))
          target = pending.get(`${sessionId}|${tool}`)
        if (!target) return
        if (outcomeText) target.outcome = outcomeText
        if (callId && pending.has(`${sessionId}|#${callId}`))
          pending.delete(`${sessionId}|#${callId}`)
        if (tool && pending.has(`${sessionId}|${tool}`)) pending.delete(`${sessionId}|${tool}`)
      } catch {}
    },

    note(entry) {
      try {
        const kind = String(entry?.kind || 'autotelic/note')
        queue.push({
          ...entry,
          kind: kind.startsWith('autotelic/') ? kind : 'autotelic/note',
          chatId: AUTOTELIC_CHAT_PREFIX,
        })
        schedule()
      } catch (error) {
        log?.debug?.('审计入队失败：', error.message)
      }
    },

    async status() {
      let today = 0
      try {
        const text = await readFile(dayFile(dir, now()), 'utf8')
        today = text.split('\n').filter((l) => l.trim()).length
      } catch {
        today = 0
      }
      const chain = await verifyAuditChain(dir)
      return { dir, today, chain }
    },

    flush,

    async dispose() {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      await flush()
    },
  }
}
