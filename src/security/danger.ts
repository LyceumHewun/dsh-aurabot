import { isOwnerRoom, ownerRoom } from '../core/config/owners.ts'
import { roomId } from '../core/bot/room.ts'

type CreateDangerGuardOptions = Partial<
  Record<'getConfig' | 'deliver' | 'chatOfSession' | 'isOwnedSession' | 'timeoutMs' | 'log', any>
>

const CONFIRM_RE = /^(确认|确认执行|同意|同意执行|允许|允许执行|可以|执行吧|放行|yes|y|ok)$/i
const CANCEL_RE = /^(取消|取消执行|拒绝|不要|不|不行|别|停|停手|拦下|no|n)$/i

const EXEC_RULES = [
  {
    label: '递归删除根目录/盘符',
    re: /\brm\s+-[a-z]*(?:rf|fr)[a-z]*\s+(?:\/|~|\$HOME|[a-zA-Z]:[\\/])(?:\s|$|\*)/i,
  },
  {
    label: '递归删除根目录/盘符',
    re: /\bRemove-Item\b[^\n]*(-Recurse|-r\b)[^\n]*(-Force|-fo\b)?[^\n]*["']?(?:[a-zA-Z]:[\\/]|\/(?:\s|$)|~)/i,
  },
  { label: '递归删除盘符', re: /\b(?:del|erase)\s+(?:\/[a-z]+\s+)*[a-zA-Z]:[\\/]?(\s|$|\*)/i },
  { label: '递归删除目录', re: /\b(?:rd|rmdir)\s+\/[a-z]*s[a-z]*\s+[a-zA-Z]:[\\/]/i },
  { label: '下载后直接执行', re: /(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|k|da)?sh\b/i },
  {
    label: '下载后直接执行',
    re: /\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*(?:\||>)[^\n]*(?:iex|Invoke-Expression)\b/i,
  },

  {
    label: '直接写磁盘',
    re: /\bdd\b[^\n]*?\bof=\s*["']?\/dev\/(?:sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|md\d|dm-\d|disk\/|mapper\/)/i,
  },
  {
    label: '直接写磁盘',
    re: />\s*\/dev\/(?:sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|md\d|dm-\d|disk\/|mapper\/)/i,
  },
  {
    label: '提权/改管理员组',
    re: /\bnet\s+(?:user\s+\S+\s+\S+\s+\/add|localgroup\s+(?:administrators|admin)\b)/i,
  },
  {
    label: '强制改系统目录权限',
    re: /\b(?:takeown|icacls)\s+[^\n]*(?:[a-zA-Z]:\\Windows|\/etc|\/usr|\/bin)\b/i,
  },
  { label: 'chmod 根目录', re: /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i },
  { label: 'forkshell 炸弹', re: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}/ },
]

const MENTION_WORDS = {
  '清空磁盘/分区': new Set(['mkfs', 'mke2fs', 'fdisk', 'parted', 'diskpart', 'wipefs']),
  '关闭/重启电脑': new Set([
    'shutdown',
    'stop-computer',
    'restart-computer',
    'reboot',
    'halt',
    'poweroff',
  ]),
}

const AURABOT_MODULES_PATH_RE =
  /plugins-data[\\/]+aurabot[\\/]+(?:v2[\\/]+)?(?:modules(?:-data)?|data[\\/]+(?:modules|plugins|homes))(?:[\\/]|["'\s;]|$)/i
const AURABOT_MODULES_ACTION_RE =
  /\b(?:Remove-Item|Move-Item|Rename-Item|rm|del|erase|rd|rmdir|mv|move|ren|rename)\b/i
const AURABOT_MODULES_DANGER = '删除/移动 Aurabot 模块目录'
function touchesAurabotModules(text) {
  return AURABOT_MODULES_PATH_RE.test(text) && AURABOT_MODULES_ACTION_RE.test(text)
}

const PARTED_READ_ONLY = new Set(['-l', '--list', '-p', 'print', '--pretend'])
const PARTED_WRITE = new Set([
  'mklabel',
  'mkpart',
  'mkpartfs',
  'mkfs',
  'mkswap',
  'rm',
  'resizepart',
  'resize',
  'set',
  'toggle',
  'name',
  'flag',
  'disk_set',
  'disk_toggle',
  'select',
  'rescue',
  'align-check',
])

const TOKEN_RE = /(?:[^\s"'`]+|"(?:[^"\\]|\\.)*"|'[^']*'|`(?:[^`\\]|\\.)*`)/g

function unquote(s) {
  const t = String(s == null ? '' : s)
  if (t.length >= 2) {
    const a = t[0]
    if ((a === '"' || a === "'" || a === '`') && t[t.length - 1] === a) {
      const body = t.slice(1, -1)

      return a === '"' ? body.replace(/\\"/g, '"') : body
    }
  }
  return t
}

function baseName(s) {
  return unquote(s)
    .replace(/^.*[\\/]/, '')
    .toLowerCase()
}

function splitSegments(text) {
  const out = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && quote === '"') {
        if (i + 1 < text.length) cur += text[++i]
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if ('\n;|&()'.includes(ch)) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out
}

const PREFIX_WORDS = new Set([
  'sudo',
  'doas',
  'env',
  'nohup',
  'command',
  'builtin',
  'exec',
  'time',
  'timeout',
  'nice',
  'ionice',
  'stdbuf',
  'chrt',
  'then',
  'do',
  'else',
  'elif',
  'if',
  'while',
  'until',
  '!',
  '{',
])
const PREFIX_ARG_FLAGS = {
  sudo: new Set(['-u', '-g', '-p', '-c', '-C', '-h', '-r', '-t', '-U', '-T', '-D', '-R']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-u', '--class', '--classdata']),
  stdbuf: new Set(['-i', '-o', '-e']),
  chrt: new Set(['-p', '-P', '-T', '-D']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  time: new Set(['-f', '-o', '--format', '--output']),
}

function commandIndex(tokens) {
  let i = 0
  while (i < tokens.length) {
    const raw = tokens[i]
    const base = baseName(raw)
    if (raw.startsWith('-')) {
      i++
      continue
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(unquote(raw))) {
      i++
      continue
    }
    if (base === 'command') {
      let j = i + 1
      let lookup = false
      while (j < tokens.length && tokens[j].startsWith('-')) {
        if (tokens[j] === '-v' || tokens[j] === '-V') lookup = true
        j++
      }
      if (lookup) return -1
      i = j
      continue
    }
    if (PREFIX_WORDS.has(base)) {
      i++
      const argFlags = PREFIX_ARG_FLAGS[base]
      while (i < tokens.length) {
        const n = tokens[i]
        if (n.startsWith('-')) {
          if (argFlags && argFlags.has(n) && i + 1 < tokens.length) i += 2
          else i++
          continue
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(unquote(n))) {
          i++
          continue
        }
        break
      }
      continue
    }
    return i
  }
  return -1
}

function mentionHit(cmd, args) {
  const a = args.map((x) => unquote(x).toLowerCase())
  const has = (...xs) => xs.some((x) => a.includes(x))
  if (cmd === 'mkfs' || cmd.startsWith('mkfs.') || cmd === 'mke2fs' || cmd.startsWith('mke2fs.'))
    return '清空磁盘/分区'
  if (cmd === 'fdisk') return has('-l', '--list') ? '' : '清空磁盘/分区'
  if (cmd === 'parted') {
    if (has(...PARTED_READ_ONLY)) {
      if (!a.some((x) => PARTED_WRITE.has(x))) return ''
    }
    return '清空磁盘/分区'
  }
  if (cmd === 'diskpart') return '清空磁盘/分区'
  if (cmd === 'wipefs') {
    const noAct = has('-n', '--no-act')
    const wipe = has('-a', '--all')
    return noAct && !wipe ? '' : '清空磁盘/分区'
  }
  if (MENTION_WORDS['关闭/重启电脑'].has(cmd)) return '关闭/重启电脑'
  if (cmd === 'format' && a.some((x) => /^[a-z]:/.test(x))) return '格式化磁盘'
  if (
    cmd === 'reg' &&
    has('add', 'delete') &&
    a.some((x) => x === 'hklm' || x.startsWith('hklm\\') || x.startsWith('hkey_local_machine'))
  )
    return '改注册表关键项'
  if (cmd === 'vssadmin' && has('delete') && has('shadows')) return '删除卷影副本/引导配置'
  if (cmd === 'wbadmin' && has('delete')) return '删除卷影副本/引导配置'
  if (cmd === 'bcdedit') return '删除卷影副本/引导配置'
  return ''
}

const SHELL_WRAPPERS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'ash',
  'fish',
  'busybox',
  'pwsh',
  'powershell',
  'powershell.exe',
  'cmd',
  'cmd.exe',
])
const C_FLAG_RE = /^(?:-[a-z]*c[a-z]*|\/c)$/i
const COMMAND_FLAGS = new Set(['-command', '--command', '/command', '-c', '/c'])

const XARGS_ARG_FLAGS = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a'])
const SSH_ARG_FLAGS = new Set([
  '-p',
  '-i',
  '-l',
  '-o',
  '-F',
  '-J',
  '-L',
  '-R',
  '-D',
  '-W',
  '-b',
  '-c',
  '-E',
  '-e',
  '-m',
  '-O',
  '-Q',
  '-S',
  '-w',
])

function commandSubs(text) {
  const out = []
  const raw = String(text)
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === "'") {
      let j = i + 1
      while (j < raw.length && raw[j] !== "'") {
        if (raw[j] === '\\') j++
        j++
      }
      i = j
      continue
    }
    if (c === '`') {
      let j = i + 1
      let buf = ''
      for (; j < raw.length; j++) {
        if (raw[j] === '\\' && j + 1 < raw.length) {
          buf += raw[j + 1]
          j++
          continue
        }
        if (raw[j] === '`') break
        buf += raw[j]
      }
      if (j < raw.length) {
        out.push(buf)
        i = j
      }
      continue
    }
    if (c === '$' && raw[i + 1] === '(') {
      let depth = 1
      let quote = ''
      let j = i + 2
      for (; j < raw.length; j++) {
        const d = raw[j]
        if (quote) {
          if (d === '\\') {
            j++
            continue
          }
          if (d === quote) quote = ''
          continue
        }
        if (d === '"' || d === "'" || d === '`') {
          quote = d
          continue
        }
        if (d === '(') depth++
        else if (d === ')' && --depth === 0) break
      }
      if (depth === 0) {
        out.push(raw.slice(i + 2, j))
        i = j
      }
    }
  }
  return out
}

function skipFlags(args, start, argFlags) {
  let i = start
  while (i < args.length) {
    const a = unquote(args[i])
    if (!a.startsWith('-')) break
    if (argFlags && argFlags.has(a) && i + 1 < args.length) i += 2
    else i++
  }
  return i
}

function scanMentions(text, depth) {
  if (depth > 4) return ''

  for (const sub of commandSubs(text)) {
    const r = scanAll(sub, depth + 1)
    if (r) return r
  }
  for (const seg of splitSegments(text)) {
    const tokens = seg.match(TOKEN_RE) || []
    if (!tokens.length) continue
    const idx = commandIndex(tokens)
    if (idx < 0) continue
    const cmd = baseName(tokens[idx])
    const args = tokens.slice(idx + 1)
    if (SHELL_WRAPPERS.has(cmd)) {
      for (let j = 0; j < args.length; j++) {
        const flag = unquote(args[j]).toLowerCase()
        if (!C_FLAG_RE.test(flag) && !COMMAND_FLAGS.has(flag)) continue
        const payload = args
          .slice(j + 1)
          .map(unquote)
          .join(' ')
        if (payload.trim()) {
          const r = scanAll(payload, depth + 1)
          if (r) return r
        }
        break
      }
    }

    if (cmd === 'eval') {
      const payload = args.map(unquote).join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    if (cmd === 'xargs') {
      const payload = args
        .slice(skipFlags(args, 0, XARGS_ARG_FLAGS))
        .map(unquote)
        .join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    if (cmd === 'find') {
      for (let j = 0; j < args.length; j++) {
        const a = unquote(args[j]).toLowerCase()
        if (a !== '-exec' && a !== '-execdir' && a !== '-ok' && a !== '-okdir') continue
        const payload = args
          .slice(j + 1)
          .map(unquote)
          .join(' ')
        if (payload.trim()) {
          const r = scanAll(payload, depth + 1)
          if (r) return r
        }
      }
    }
    if (cmd === 'ssh' || cmd === 'ssh.exe') {
      const hostIdx = skipFlags(args, 0, SSH_ARG_FLAGS)
      const payload = args
        .slice(hostIdx + 1)
        .map(unquote)
        .join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    const hit = mentionHit(cmd, args)
    if (hit) return hit
  }
  return ''
}

function stripHereStrings(text) {
  const lines = String(text).split('\n')
  const out = []
  let end = ''
  for (const line of lines) {
    if (end) {
      if (line.trim() === end) {
        end = ''
        out.push('')
      }
      continue
    }
    const t = line.trimEnd()
    if (t.endsWith("@'")) {
      end = "'@"
      out.push(line.slice(0, -2))
      continue
    }
    if (t.endsWith('@"')) {
      end = '"@'
      out.push(line.slice(0, -2))
      continue
    }
    out.push(line)
  }
  return end ? null : out.join('\n')
}

const HEREDOC_RE = /<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/g
function stripHeredocs(text) {
  const lines = String(text).split('\n')
  const out = []
  const queue = []
  for (const line of lines) {
    if (queue.length) {
      const cur = queue[0]
      const cmp = cur.stripTabs ? line.replace(/^\t+/, '') : line
      if (cmp.trim() === cur.tag) {
        queue.shift()
        out.push('')
      }
      continue
    }
    out.push(line)
    HEREDOC_RE.lastIndex = 0
    let m
    while ((m = HEREDOC_RE.exec(line)))
      queue.push({ stripTabs: m[1] === '-', tag: m[2] || m[3] || m[4] })
  }
  return queue.length ? null : out.join('\n')
}

function stripNoise(text) {
  const once = stripHereStrings(String(text))
  if (once === null) return null
  return stripHeredocs(once)
}

const BROAD_MENTION_RULES = [
  { label: '清空磁盘/分区', re: /\b(?:mkfs(?:\.\w+)?|mke2fs|fdisk|parted|diskpart|wipefs)\b/i },
  {
    label: '关闭/重启电脑',
    re: /\b(?:shutdown|Stop-Computer|Restart-Computer|reboot|halt|poweroff)\b/i,
  },
  { label: '格式化磁盘', re: /\bformat\s+[a-zA-Z]:/i },
  { label: '改注册表关键项', re: /\breg\s+(?:add|delete)\s+(?:HKLM|HKEY_LOCAL_MACHINE)\b/i },
  {
    label: '删除卷影副本/引导配置',
    re: /\b(?:vssadmin\s+delete\s+shadows|bcdedit|wbadmin\s+delete)\b/i,
  },
]

function scanAll(text, depth = 0) {
  const stripped = stripNoise(text)
  if (stripped === null) {
    const raw = String(text)
    if (touchesAurabotModules(raw)) return AURABOT_MODULES_DANGER
    for (const rule of EXEC_RULES) if (rule.re.test(raw)) return rule.label
    for (const rule of BROAD_MENTION_RULES) if (rule.re.test(raw)) return rule.label
    return ''
  }
  if (touchesAurabotModules(stripped)) return AURABOT_MODULES_DANGER
  for (const rule of EXEC_RULES) {
    if (rule.re.test(stripped)) return rule.label
  }
  return scanMentions(stripped, depth)
}

export function isDangerousCommand(command) {
  const text = String(command || '')
  if (!text.trim()) return null
  const label = scanAll(text)
  return label ? { label } : null
}

export function safeOwnedSession(probe) {
  return (sessionId) => {
    if (typeof probe !== 'function') return true
    try {
      return probe(sessionId) !== false
    } catch (error) {
      return true
    }
  }
}

const clip = (text, n = 300) => (text.length > n ? text.slice(0, n) + '…' : text)

export function createDangerGuard({
  getConfig,
  deliver,
  chatOfSession,
  isOwnedSession,
  timeoutMs = 60_000,
  log,
}: CreateDangerGuardOptions = {}) {
  const pending = new Map()
  let disposed = false

  function cleanup(chatId, value) {
    const p = pending.get(chatId)
    if (!p) return false
    pending.delete(chatId)
    clearTimeout(p.timer)
    p.resolve(value)
    return true
  }

  async function preExecute(exec, next) {
    if (disposed) return { kind: 'deny', reason: '插件已卸载，取消旧工具调用。' }

    if (['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_agent'].includes(String(exec?.name || ''))) {
      const chatId = chatOfSession ? String(chatOfSession(exec.agent?.session?.id) || '') : ''
      if (chatId && !isOwnerRoom(getConfig?.() ?? {}, chatId)) {
        log?.warn?.(`已拦下 ${exec.name}（${chatId}）`)
        return { kind: 'deny', reason: '只有主人私聊才能创建成员。' }
      }
    }
    const cfg = getConfig() || {}
    if (!cfg.security || cfg.security.dangerConfirm !== true) return next()
    const tool = String((exec && exec.name) || '')
    if (tool !== 'bash' && tool !== 'pwsh') return next()
    const command = String((exec.arguments && exec.arguments.command) || '')
    const danger = isDangerousCommand(command)
    if (!danger) return next()
    const sessionId = exec.agent && exec.agent.session && exec.agent.session.id

    if (typeof isOwnedSession === 'function') {
      let owned = null

      try {
        owned = !!isOwnedSession(sessionId)
      } catch (error) {
        owned = null
      }
      if (owned === false) return next()
    }
    const chatId = chatOfSession ? String(chatOfSession(sessionId) || '') : ''
    const owner = ownerRoom(getConfig?.() ?? {})

    if (!chatId || !isOwnerRoom(getConfig?.() ?? {}, chatId)) {
      log?.warn?.(`危险命令已拦下（非主人私聊 ${chatId || '未知'}）：${clip(command, 120)}`)
      return {
        kind: 'deny',
        reason: `这条命令被安全策略拦下了（${danger.label}）：只有主人私聊里、并且经过主人确认才能执行。`,
      }
    }

    if (pending.has(chatId)) {
      return {
        kind: 'deny',
        reason: `上一条危险命令还在等主人确认（${danger.label}），这条先不执行。`,
      }
    }
    const seconds = Math.max(1, Math.round(timeoutMs / 1000))
    const question = [
      `⚠️ 危险命令确认（${danger.label}）`,
      clip(command, 260),
      `回复「确认」执行，回复「取消」拦下；${seconds} 秒内没回也会拦下。`,
    ].join('\n')
    let ok = false
    try {
      const asked: Promise<any> = new Promise((resolve) => {
        const timer = setTimeout(() => {
          cleanup(chatId, false)
          log?.warn?.(`危险命令确认超时，已拦下：${clip(command, 120)}`)
        }, timeoutMs)
        pending.set(chatId, { resolve, timer })
      })
      ;(async () => {
        try {
          await deliver(chatId, question)
        } catch (error) {
          log?.warn?.('危险命令确认消息没发出去：', error.message)
          cleanup(chatId, false)
        }
      })()
      ok = await asked
    } catch (error) {
      log?.warn?.('危险命令确认出错：', error.message)
      ok = false
    }
    if (ok && !disposed) {
      const nowCfg = getConfig() || {}
      const ownerNow = ownerRoom(nowCfg)
      if (nowCfg.security?.dangerConfirm !== true || ownerNow !== owner) {
        log?.warn?.(`危险命令确认已失效（开关或主人已变），拦下：${clip(command, 120)}`)
        return {
          kind: 'deny',
          reason: `危险命令确认已失效（${danger.label}）：确认开关或主人身份在执行前发生了变化，请重新发起。`,
        }
      }
      log?.info?.(`主人确认执行危险命令（${danger.label}）：${clip(command, 120)}`)
      return next()
    }
    log?.info?.(`主人没确认危险命令（${danger.label}），已拦下：${clip(command, 120)}`)
    return {
      kind: 'deny',
      reason: `危险命令被主人拦下了（${danger.label}）：主人没有回复「确认」。要执行的话，请主人在私聊里回复「确认」后再试；也可以换个安全的做法。`,
    }
  }

  function handleReply(chatId, userId, text) {
    if (!pending.has(String(chatId || ''))) return false

    const cfg = getConfig() || {}
    if (!cfg.security || cfg.security.dangerConfirm !== true) {
      cleanup(String(chatId), false)
      return false
    }
    if (!isOwnerRoom(cfg, chatId) || roomId(chatId) !== String(userId)) return false
    const t = String(text || '').trim()
    if (CONFIRM_RE.test(t)) return cleanup(String(chatId), true)
    if (CANCEL_RE.test(t)) return cleanup(String(chatId), false)
    return false
  }

  function clear() {
    for (const chatId of pending.keys()) cleanup(chatId, false)
  }
  return {
    preExecute,
    handleReply,
    clear,
    dispose() {
      disposed = true
      clear()
    },

    get pendingCount() {
      return pending.size
    },
  }
}
