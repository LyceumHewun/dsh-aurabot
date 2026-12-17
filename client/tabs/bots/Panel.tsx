import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { SatoriAccount } from '../overview/satori-account.ts'
import { NotRainMeowSetup, QQScan, useQQScan } from './QQScan.tsx'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { get, post } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import { Btn, Card, Row, Select, cx } from '../../core/ui/ui.ts'
import { SchemaField, fieldVisible } from '../system/schema-field.ts'

import {
  AccountIdentity,
  accountNumber,
  adapterAccountName,
  adapterLabel,
  isAccountEnabled,
  platformHomepage,
  platformLabel,
  STATUS_DOT,
  STATUS_TEXT,
} from '../../core/ui/bot-account.ts'

interface Field {
  key: string
  type: string
  label?: string
  hint?: string
  hidden?: boolean
  required?: boolean
  default?: unknown
}
interface Adapter {
  id: string
  name: string
  platforms: string[]
  reusable: boolean
  fields: Field[]
  settings: Record<string, any>
}
interface Connection {
  instance: string
  platform: string
  id: string
  selfId: string
  status: string
  reason?: string
  adapterEnabled?: boolean
}

const defaults = (fields: Field[]) =>
  Object.fromEntries(fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]))

function useAdapters() {
  const [data, setData] = useState(
    null as {
      adapters: Adapter[]
      connections: Connection[]
      owners: any[]
    } | null,
  )
  const [error, setError] = useState('')
  const lastSnap = useRef('')
  const load = async (force = false) => {
    if (!force && document.hidden) return
    const r = await get('/panel/adapters')
    if (r.ok === false) return setError(String(r.message || '读不到适配器列表'))
    setError('')
    const next = {
      adapters: r.adapters || [],
      connections: r.connections || [],
      owners: r.owners || [],
    }
    const snap = JSON.stringify(next)
    if (force || snap !== lastSnap.current) {
      lastSnap.current = snap
      setData(next)
    }
  }
  useEffect(() => {
    load(true)
    const timer = setInterval(() => load(false), 4000)
    return () => clearInterval(timer)
  }, [])
  return { data, error, load: () => load(true) }
}

const docsUrl = 'https://aureth-labs.github.io/dsh-aurabot-qq-docs/'
const stepLabels: Record<string, string> = {
  '0': '选择平台',
  '1': '选择协议',
  '2': '连接方式与参数',
  notrainmeow: '内置 OneBot V11 协议实现接入',
  '3': '绑定人格',
  '4': '验证主人账号',
}

export function ConnectGuide({
  adapters,
  st,
  initialId = '',
  initialPlatform = '',
  initialSettings = {},
  assisted = false,
  autoCreate = false,
  onDone,
  onBusy = (_busy: boolean) => {},
  toast,
}) {
  const externalAdapters = adapters.filter((adapter) => adapter.id !== sandboxAdapterId)
  const normalizedInitialId =
    initialId === 'adapter-onebot-notrainmeow' ? 'adapter-onebot' : initialId
  const first: Adapter | undefined = externalAdapters.find((a) => a.id === normalizedInitialId)
  const firstPlatform = first?.platforms.length === 1 ? first.platforms[0] : ''
  const [step, setStep] = useState(first?.platforms.includes(initialPlatform) ? '2' : '0')
  const [platform, setPlatform] = useState(initialPlatform || firstPlatform)
  const [adapterId, setAdapterId] = useState(normalizedInitialId || '')
  const [created, setCreated] = useState('')
  const [ownerBound, setOwnerBound] = useState(false)
  const [settings, setSettings] = useState(
    first ? { ...defaults(first.fields), ...initialSettings } : {},
  )
  const cards = st.personas || []
  const [search, setSearch] = useState('')
  const [persona, setPersona] = useState(
    cards.find((card) => card.id === st.config.persona.current)?.id || cards[0]?.id || '',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.closest('dialog')?.scrollTo({ top: 0 })
  }, [step])
  const pending = useRef(false)
  const [requestId] = useState(() =>
    [...crypto.getRandomValues(new Uint8Array(16))]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join(''),
  )
  const platformIds = [...new Set<string>(externalAdapters.flatMap((a) => a.platforms))]
  const available = externalAdapters.filter(
    (a) => a.platforms.includes(platform) && a.id !== 'adapter-onebot-notrainmeow',
  )
  const adapter: Adapter | undefined = available.find((a) => a.id === adapterId)
  const fields =
    adapter?.fields.filter((f) => f.key !== 'platform' && fieldVisible(f, settings)) || []
  const [method, setMethod] = useState(
    'appId' in initialSettings || 'clientSecret' in initialSettings ? 'manual' : 'qr',
  )
  const [onebotMethod, setOnebotMethod] = useState(
    initialId === 'adapter-onebot-notrainmeow' ||
      (initialSettings as Record<string, any>).connectionMode === 'notrainmeow'
      ? 'auto'
      : Boolean((initialSettings as Record<string, any>).wsUrl)
        ? 'manual'
        : '',
  )
  const officialQQ = adapter?.id === 'adapter-qq-official' && platform === 'qq'
  const onebotQQ = adapter?.id === 'adapter-onebot' && platform === 'qq'
  const onebotAuto = onebotQQ && onebotMethod === 'auto'
  const onebotManual = onebotQQ && onebotMethod === 'manual'
  const visibleSteps = [
    '0',
    '1',
    '2',
    ...(onebotAuto ? ['notrainmeow'] : []),
    ...(cards.length === 1 ? [] : ['3']),
    '4',
  ]
  const progress = Math.max(1, visibleSteps.indexOf(step) + 1)
  const bilibili = adapter?.id === 'adapter-bilibili'
  const scanning = bilibili || (officialQQ && method === 'qr')
  const scanPath = bilibili ? '/panel/bilibili/scan' : '/panel/qq-official/scan'
  const scan = useQQScan(scanning && step === '2', requestId, scanPath)
  const stepValid: Record<string, boolean> = {
    '0': platformIds.includes(platform),
    '1': Boolean(adapter),
    '2': onebotQQ
      ? onebotAuto
        ? true
        : onebotManual &&
          /^\d+$/.test(String(settings.selfId || '').trim()) &&
          fields.every((f) => !f.required || String(settings[f.key] ?? '').trim())
      : scanning
        ? Boolean(scan.state.instance)
        : (adapterId !== 'adapter-satori' || Boolean(settings.loginPlatform && settings.selfId)) &&
          fields.every((f) => !f.required || String(settings[f.key] ?? '').trim()),
    notrainmeow: Boolean(created),
    '3': cards.some((card) => card.id === persona),
    '4': true,
  }
  const changeAdapter = (id: string) => {
    if (id !== adapterId) {
      setAdapterId(id)
      setCreated('')
      setOnebotMethod('')
      setSettings(defaults(adapters.find((a) => a.id === id)?.fields || []))
    }
  }
  const advance = async () => {
    if (pending.current || !stepValid[step]) return
    setError('')
    if (step === '0') {
      if (!adapter) changeAdapter(available[0]?.id || '')
      setStep('1')
      return
    }
    if (step === '1') {
      setStep('2')
      return
    }
    if (step === '2' && onebotAuto) {
      setStep('notrainmeow')
      return
    }
    pending.current = true
    setBusy(true)
    onBusy(true)
    try {
      const request = { adapterId, platform, requestId, newAccount: true }
      let instance = created
      if (step === '2') {
        if (scanning) instance = scan.state.instance
        else {
          const connected = await post('/panel/connect', {
            ...request,
            phase: 'connect',
            settings: onebotManual ? { ...settings, connectionMode: 'external' } : settings,
            revise: Boolean(created),
          })
          if (!connected.ok) {
            setError(connected.message || '无法保存连接参数')
            return
          }
          instance = connected.instance
        }
        setCreated(instance)
        if (cards.length !== 1) {
          setStep('3')
          return
        }
      }
      if (step === 'notrainmeow') {
        if (cards.length !== 1) {
          setStep('3')
          return
        }
      }
      const personaAdapterId =
        (instance && instance.split('@')[0]) ||
        adapterId
      const r = await post('/panel/connect', {
        ...request,
        adapterId: personaAdapterId,
        phase: 'persona',
        instanceKey: instance,
        persona,
      })
      if (!r.ok) {
        setError(r.message || '无法添加机器人')
        return
      }
      setCreated(r.instance)
      setStep('4')
      toast('已保存机器人的人格', 'ok')
    } finally {
      pending.current = false
      setBusy(false)
      onBusy(false)
    }
  }
  const submitted = useRef(false)
  useEffect(() => {
    if (
      !autoCreate ||
      submitted.current ||
      step !== '2' ||
      !visibleSteps.every((key) => stepValid[key])
    )
      return
    submitted.current = true
    void advance()
  }, [])
  const option = (id, title, selected, choose, href = '') => (
    <div
      key={id}
      className={cx('ab-guide-option', selected === id && 'is-selected')}
      onClick={() => choose(id)}
    >
      <label className="ab-guide-option-main" onClick={(event) => event.stopPropagation()}>
        <input
          type="radio"
          name={'ab-guide-' + step}
          value={id}
          checked={selected === id}
          onChange={() => choose(id)}
        />
        <span>{title}</span>
      </label>
      {href ? (
        <a
          className="ab-guide-option-link"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}
        >
          跳转到该平台
        </a>
      ) : null}
    </div>
  )
  return (
    <div className="ab-connect ab-guide">
      <div
        className="ab-guide-progress"
        aria-label={'第 ' + progress + ' 步，共 ' + visibleSteps.length + ' 步'}
      >
        {visibleSteps.map((key, idx) => (
          <i key={key} className={idx < progress ? 'filled' : ''} />
        ))}
      </div>
      <div key={step} className="ab-guide-step">
        <h3 ref={heading} tabIndex={-1}>
          <small>{progress + ' / ' + visibleSteps.length}</small>
          {stepLabels[step] || ''}
        </h3>
        {step === '0' && (
          <div className="ab-guide-fields">
            {platformIds.map((id) =>
              option(id, platformLabel(id), platform, setPlatform, platformHomepage(id)),
            )}
            {!platformIds.length && (
              <p className="ab-muted">请先在模块市场安装声明了平台的适配器。</p>
            )}
          </div>
        )}
        {step === '1' && (
          <div className="ab-guide-fields">
            {available.map((a) => option(a.id, adapterLabel(a), adapterId, changeAdapter))}
          </div>
        )}
        {step === '4' && (
          <PairNewBot
            instance={created}
            selfId={settings.selfId || ''}
            toast={toast}
            onBoundChange={setOwnerBound}
          />
        )}
        {step === '2' && (
          <div className="ab-schema-form">
            {officialQQ && (
              <div className="ab-guide-fields" role="radiogroup" aria-label="连接方式">
                {option('qr', '手机 QQ 扫码', method, setMethod)}
                {option('manual', '手动填写凭据', method, setMethod)}
              </div>
            )}
            {onebotQQ && (
              <div className="ab-guide-fields" role="radiogroup" aria-label="QQ 接入方式">
                {option('auto', '自动（内置协议实现，注入本机 QQ）', onebotMethod, setOnebotMethod)}
                {option(
                  'manual',
                  '手动（连接到已有的 OneBot V11 服务）',
                  onebotMethod,
                  setOnebotMethod,
                )}
                {onebotAuto && (
                  <p className="ab-muted">点击下方「下一步」后将自动下载并托管 OneBot 协议端。</p>
                )}
              </div>
            )}
            {scanning && (
              <QQScan
                provider={bilibili ? '哔哩哔哩' : 'QQ'}
                state={scan.state}
                retry={scan.retry}
              />
            )}
            {scanning && scan.state.instance && (
              <ConnectionProgress instance={scan.state.instance} enabled={st.config.enabled} />
            )}
            {!scanning &&
              (!onebotQQ || onebotManual) &&
              fields
                .filter((f) => !(onebotQQ && f.key === 'connectionMode'))
                .map((f) => (
                  <Row
                    key={f.key}
                    label={f.label || f.key}
                    hint={f.hint !== f.label ? f.hint : undefined}
                  >
                    <SchemaField
                      field={f}
                      siblings={settings}
                      value={settings[f.key]}
                      saved={false}
                      onChange={(v) =>
                        setSettings((prev) => ({
                          ...prev,
                          ...(adapterId === 'adapter-satori' && {
                            selfId: '',
                            loginPlatform: '',
                          }),
                          [f.key]: v,
                        }))
                      }
                    />
                  </Row>
                ))}
            {adapterId === 'adapter-satori' && (
              <SatoriAccount
                settings={settings}
                platform={platform}
                change={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              />
            )}
          </div>
        )}
        {step === 'notrainmeow' && (
          <div className="ab-guide-fields">
            <NotRainMeowSetup
              requestId={requestId}
              connectedInstance={created}
              onConnected={({ instance, uin }) => {
                setCreated(instance)
                if (uin) setSettings((prev) => ({ ...prev, selfId: uin }))
                toast('已注入 QQ 并接入机器人', 'ok')
              }}
              onCancelled={() => {
                setStep('2')
                toast('已取消初始化并清理临时文件', 'ok')
              }}
              onFallbackManual={() => {
                setOnebotMethod('manual')
                setStep('2')
              }}
            />
            {created && <ConnectionProgress instance={created} enabled={st.config.enabled} />}
          </div>
        )}
        {step === '3' && (
          <div className="ab-guide-fields">
            <ConnectionProgress instance={created} enabled={st.config.enabled} />
            {cards.length > 6 && (
              <input
                className="ab-input"
                type="search"
                placeholder="搜索人格名称或 ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                data-empty={(search ?? '') === '' || undefined}
              />
            )}
            <div style={{ maxHeight: 'min(42vh,24rem)', overflowY: 'auto' }}>
              {cards
                .filter((card) =>
                  (card.name + ' ' + card.id).toLowerCase().includes(search.trim().toLowerCase()),
                )
                .map((card) => option(card.id, card.name, persona, setPersona))}
            </div>
            <small className="ab-muted">{platformLabel(platform) + ' · ' + adapter?.name}</small>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="ab-note err">
          {error}
        </p>
      )}
      <div className="ab-guide-actions">
        <a href={docsUrl} target="_blank" rel="noreferrer">
          接入文档 ↗
        </a>
        {step !== '0' && (
          <Btn
            small
            disabled={busy}
            onClick={() => {
              setError('')
              if (step === 'notrainmeow') {
                void post('/panel/qq-notrainmeow/cancel', {})
                setStep('2')
                return
              }
              const idx = visibleSteps.indexOf(step)
              setStep(idx > 0 ? visibleSteps[idx - 1] : '0')
            }}
          >
            上一步
          </Btn>
        )}
        <Btn
          kind="primary"
          disabled={busy || !stepValid[step]}
          onClick={step === '4' ? () => onDone(created) : advance}
        >
          {busy
            ? '正在保存…'
            : step === '4'
              ? ownerBound
                ? '完成'
                : '完成（可稍后绑定）'
              : step === '3'
                ? '保存人格'
                : step === '2' && !scanning && !onebotAuto
                  ? '连接并继续'
                  : '下一步'}
        </Btn>
      </div>
    </div>
  )
}

function ConnectionProgress({ instance, enabled }) {
  const { data, error, load } = useAdapters()
  const [retrying, setRetrying] = useState(false)
  const [message, setMessage] = useState('')
  const row = data?.connections.find((bot) => bot.instance === instance)
  const lampState = !enabled
    ? 'error'
    : error || row?.status === 'error' || row?.status === 'offline'
      ? 'error'
      : row?.status === 'online'
        ? 'online'
        : 'connecting'
  const displayName =
    row?.nickname ||
    accountNumber(row) ||
    (row?.status === 'online' ? row.id : '正在获取机器人信息…')
  const displayId = row?.selfId || row?.appId || row?.id || '等待获取账号 ID'
  const statusText = !enabled
    ? '已保存，开启机器人总开关后连接'
    : error ||
      (row?.status === 'online'
        ? '机器人已上线'
        : retrying
          ? '正在重试连接…'
          : message || row?.reason || '正在连接机器人…')
  async function reconnect() {
    setRetrying(true)
    try {
      const result = await post('/bots/reconnect', { instance })
      setMessage(result.ok ? '' : result.message)
      await load()
    } finally {
      setRetrying(false)
    }
  }
  return (
    <div className="ab-connect-status-card" data-state={lampState}>
      <span className="ab-bot-list-avatar ab-connect-avatar" aria-hidden="true">
        <b>{Array.from(String(displayName))[0] || '🤖'}</b>
        {row?.avatar ? (
          <img
            key={row.avatar}
            src={row.avatar}
            alt=""
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.hidden = true
            }}
          />
        ) : null}
        <i className="ab-conn-lamp" data-state={lampState} />
      </span>
      <div className="ab-connect-meta">
        <div className="ab-connect-name-line">
          <b>{displayName}</b>
          <span className="ab-connect-id">{displayId}</span>
        </div>
        <p className="ab-connect-state-text" role="status" title={statusText}>
          <i className="ab-conn-lamp-dot" data-state={lampState} aria-hidden="true" />
          <span>{statusText}</span>
        </p>
      </div>
      <div className="ab-connect-action">
        {enabled && (row?.status === 'error' || row?.status === 'offline') ? (
          <Btn small disabled={retrying} onClick={reconnect}>
            重试连接
          </Btn>
        ) : null}
      </div>
    </div>
  )
}

function PairNewBot({ instance, selfId, toast, onBoundChange = undefined }) {
  const { data, error, load } = useAdapters()
  const row = data?.connections.find((bot) => bot.instance === instance)
  useEffect(() => {
    if (!row || row.status !== 'online') onBoundChange?.(false)
  }, [row?.status])
  if (row?.status === 'online' && selfId && String(selfId) !== row.selfId)
    return (
      <p role="alert">{`实际登录的是 ${row.selfId}，与填写的 ${selfId} 不符。请返回修改账号或网关地址。`}</p>
    )
  if (!row || row.status !== 'online')
    return (
      <p role="status">
        {error || row?.reason || '正在核对登录账号。可以返回修改连接参数，或稍后绑定。'}
      </p>
    )
  return (
    <BindOwner
      key={row.selfId}
      auto
      row={row}
      owners={data.owners}
      toast={toast}
      reload={load}
      onBoundChange={onBoundChange}
    />
  )
}

function BindOwner({ row, owners, toast, reload, auto = false, onBoundChange = undefined }) {
  const [ticket, setTicket] = useState(null)
  const [busy, setBusy] = useState(false)
  const [copyWindow, setCopyWindow] = useState(false)
  const copyTimer = useRef(null as ReturnType<typeof setTimeout> | null)
  const current = owners.filter(
    (o) => o.platform === row.platform && (o.botId === row.id || (!row.instanceScoped && !o.botId)),
  )
  const hasOwner = current.some((o) => (o.role ?? 5) === 5)
  useEffect(() => {
    onBoundChange?.(hasOwner)
  }, [hasOwner])
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    },
    [],
  )
  const bind = async () => {
    setBusy(true)
    try {
      const result = await post('/panel/connect/owner', {
        instance: row.instance,
        platform: row.platform,
        botId: row.id,
        selfId: row.selfId,
      })
      if (!result.ok) {
        toast(result.message, 'err')
        return
      }
      setTicket({ ...result, count: current.length })
      if (copyTimer.current) clearTimeout(copyTimer.current)
      setCopyWindow(true)
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null
        setCopyWindow(false)
      }, 6000)
      await reload()
    } finally {
      setBusy(false)
    }
  }
  const issued = useRef(false)
  useEffect(() => {
    if (auto && !issued.current && !hasOwner) {
      issued.current = true
      void bind()
    }
  }, [auto, hasOwner])
  const activeTicket = ticket && ticket.count === current.length && ticket.expires > Date.now()
  return (
    <div className="ab-grid">
      <b>{row.platform + ' · ' + adapterAccountName(row, '', row.id)}</b>
      {current.map((o) => (
        <small key={o.userId}>{(o.role === 4 ? '管理员' : '拥有者') + ' · ' + o.userId}</small>
      ))}
      {activeTicket && (
        <div className="ab-note" role="status">
          机器人已上线，请将此验证码私聊发送给机器人以绑定主人（五分钟有效）
          <code style={{ display: 'block', userSelect: 'all' }}>{ticket.code}</code>
        </div>
      )}
      {hasOwner ? (
        <small>主人可以在已放行的会话中授权管理员、管理名单。</small>
      ) : activeTicket && copyWindow ? (
        <Btn
          small
          kind="primary"
          onClick={() => copy(ticket.code, toast, '验证码已复制，请私聊发送给机器人')}
        >
          一键复制
        </Btn>
      ) : (
        <Btn small disabled={busy} onClick={bind}>
          {activeTicket ? '重新生成验证码' : '生成绑定验证码'}
        </Btn>
      )}
    </div>
  )
}

export function AccountCards({ rows, go, right, toast, reload, onAdd }) {
  const [pending, setPending] = useState('')
  const restart = async (row) => {
    if (
      !(await confirmAction(
        '重新开始「' +
          (row.nickname || accountNumber(row) || row.id) +
          '」的所有会话？该账号的旧会话会归档。',
      ))
    )
      return
    setPending(row.platform + '/' + row.id)
    try {
      const result = await post('/sessions/reset', {
        platform: row.platform,
        botId: row.id,
        selfId: row.selfId,
      })
      toast(result.message, result.ok ? 'ok' : 'err')
      if (result.ok) await reload()
    } finally {
      setPending('')
    }
  }
  return (
    <section className="ab-accounts" aria-label="机器人账号">
      <header>
        <h2>机器人账号</h2>
        {right}
      </header>
      <div className="ab-account-grid">
        {rows.map((row) => {
          const status = row.status
          return (
            <div
              className="ab-account-card"
              key={JSON.stringify([row.instanceId, row.platform, row.id])}
            >
              <button
                type="button"
                className="ab-account"
                title={row.instanceId === sandboxAdapterId ? '打开聊天沙盒' : '查看机器人配置'}
                onClick={() =>
                  go(
                    row.instanceId === sandboxAdapterId
                      ? 'page:/sandbox'
                      : row.instanceId
                        ? 'ext:' + row.instanceId
                        : 'bots',
                  )
                }
              >
                <AccountIdentity row={row} rows={rows} />
                <span className="ab-account-status">
                  <i className={cx('ab-dot', STATUS_DOT[status])} />
                  {row.instanceId === sandboxAdapterId ? '沙盒' : STATUS_TEXT[status] || status}
                </span>
              </button>
              <Btn
                small
                disabled={Boolean(pending) || !row.id || !row.platform}
                onClick={() => restart(row)}
              >
                {pending === row.platform + '/' + row.id ? '处理中…' : '重新开始会话'}
              </Btn>
            </div>
          )
        })}
        <button type="button" className="ab-account-add" onClick={onAdd}>
          <span aria-hidden="true">＋</span>
          <span>
            <b>添加机器人</b>
            <small>连接平台账号，绑定人格和主人</small>
          </span>
        </button>
      </div>
    </section>
  )
}

function BotList({ rows, owners, toast, reload, go }) {
  const reconnect = async (instance?: string) => {
    const r = await post('/bots/reconnect', instance ? { instance } : {})
    toast(r.message, r.ok ? 'ok' : 'err')
    reload()
  }
  if (!rows.length) return <div className="ab-muted ab-small">还没有机器人。</div>
  return (
    <div className="ab-list ab-bot-list">
      {rows.map((row) => {
        const displayName = row.nickname || accountNumber(row) || row.instance || '未登录'
        const presence =
          row.status === 'online'
            ? 'online'
            : row.status === 'connecting' || row.status === 'waiting'
              ? 'connecting'
              : 'offline'
        return (
          <div key={row.instance + ':' + row.platform + ':' + row.id} className="ab-list-row">
            <span className="ab-account-avatar ab-bot-list-avatar" aria-hidden>
              <b>{Array.from(String(displayName))[0]}</b>
              {row.avatar ? (
                <img
                  key={row.avatar}
                  src={row.avatar}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    e.currentTarget.hidden = true
                  }}
                />
              ) : null}
              <i className={cx('ab-dot', STATUS_DOT[row.status])} data-presence={presence} />
            </span>
            <div className="ab-list-main">
              <b>{displayName}</b>
              <span className="ab-muted ab-small">
                {[row.platform, accountNumber(row) || '未登录', !row.appId && row.instance]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {row.reason ? (
                <span className="ab-small" style={{ color: 'var(--ab-err)' }}>
                  {row.reason}
                </span>
              ) : null}
            </div>
            <span className="ab-small">{STATUS_TEXT[row.status] || row.status}</span>
            {row.status === 'online' && row.instance !== sandboxAdapterId ? (
              <BindOwner row={row} owners={owners} toast={toast} reload={reload} />
            ) : null}
            <Btn
              small
              kind="danger"
              onClick={async () => {
                if (!(await confirmAction('删除机器人 ' + row.instance + ' 并断开该连接？'))) return
                const result = await post('/panel/connect/remove', {
                  instance: row.instance,
                })
                toast(result.ok ? '机器人已移除' : result.message, result.ok ? 'ok' : 'err')
                if (result.ok) await reload()
              }}
            >
              删除机器人
            </Btn>
            {row.status !== 'online' && row.instance && (
              <Btn small onClick={() => go('ext:' + row.instance)}>
                编辑连接参数
              </Btn>
            )}
            {row.status !== 'online' && row.instance ? (
              <Btn small kind="ghost" onClick={() => reconnect(row.instance)}>
                重连
              </Btn>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

function AddBotDialog({ data, st, go, toast, reload, close, welcome = false, error = null }) {
  const dialog = useRef(null)
  const completed = useRef(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="ab-add-bot"
      ref={dialog}
      aria-labelledby="ab-add-bot-title"
      onClose={() => close(completed.current)}
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
      onClick={(e) => {
        if (!busy && e.target === dialog.current) {
          const r = dialog.current.getBoundingClientRect()
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            dialog.current.close()
        }
      }}
    >
      <style>{styles}</style>
      <header>
        <h2 id="ab-add-bot-title">{welcome ? '接入机器人' : '添加机器人'}</h2>
        <Btn small kind="ghost" disabled={busy} onClick={() => dialog.current.close()}>
          {welcome ? '跳过引导' : '关闭'}
        </Btn>
      </header>
      {!data ? (
        <p role={error ? 'alert' : 'status'}>{error || '正在读取适配器配置…'}</p>
      ) : (
        <ConnectGuide
          adapters={data.adapters}
          st={st}
          toast={toast}
          onBusy={setBusy}
          onDone={async (instance) => {
            completed.current = true
            await reload()
            dialog.current?.close()
            if (!welcome) go('ext:' + instance)
          }}
        />
      )}
    </dialog>
  )
}

export function WelcomeGuide({ st, go, toast, reloadAccounts, close }) {
  const { data, error } = useAdapters()
  return (
    <AddBotDialog
      data={data}
      error={error}
      st={st}
      go={go}
      toast={toast}
      reload={reloadAccounts}
      close={close}
      welcome
    />
  )
}

export function NewBot({ st, go, toast, reloadAccounts, adapterId }) {
  const { data, error } = useAdapters()
  return (
    <Card title="添加机器人">
      {data ? (
        <ConnectGuide
          key={adapterId}
          initialId={adapterId}
          adapters={data.adapters}
          st={st}
          toast={toast}
          onDone={async (instance) => {
            await reloadAccounts()
            go('ext:' + instance)
          }}
        />
      ) : (
        error || '正在读取适配器配置…'
      )}
    </Card>
  )
}

export function Bots({ toast, st, go, reloadAccounts }) {
  const [adding, setAdding] = useState(false)
  const { data, error, load } = useAdapters()
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <Card
        title="机器人账号"
        desc={
          <span>
            {'按平台添加机器人，每个账号可独立设置主人与人格。 '}
            <a href={docsUrl} target="_blank" rel="noreferrer">
              查看接入文档 ↗
            </a>
          </span>
        }
        right={
          <Btn kind="primary" disabled={!data} onClick={() => setAdding(true)}>
            添加机器人
          </Btn>
        }
      >
        {error ? (
          <div className="ab-note err">{error}</div>
        ) : !data ? (
          <i className="ab-spin" />
        ) : (
          <BotList
            go={go}
            rows={data.connections.filter(
              (row) => isAccountEnabled(row) && row.instance !== sandboxAdapterId,
            )}
            owners={data.owners}
            toast={toast}
            reload={async () => {
              await load()
              await reloadAccounts()
            }}
          />
        )}
      </Card>
      {adding && data ? (
        <AddBotDialog
          data={data}
          st={st}
          go={go}
          toast={toast}
          reload={async () => {
            await reloadAccounts()
            await load()
          }}
          close={() => setAdding(false)}
        />
      ) : null}
    </div>
  )
}
