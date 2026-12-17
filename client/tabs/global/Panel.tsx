import { SourceUpgrade } from '../../core/ui/FrameworkUpdate.tsx'
import { VersionDialog } from '../../core/ui/VersionDialog.tsx'
import {
  availableFeatures,
  features,
  normalizePermissions,
  rankNames,
} from '../../../src/core/config/permissions.ts'
import { GITHUB_MIRRORS, proxyOptions } from '../../../src/core/config/github-mirrors.ts'
import React from '../../core/ui/react.ts'
import { Schema, schemaToField } from '../../../src/core/config/shape/schema.ts'
import { SchemaField } from '../system/schema-field.ts'
import { GlobalModel } from '../../../packages/modules/llm/web/client.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get, post } from '../../core/api/api.ts'
import { getPath, setPath } from '../../core/ui/format.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { Btn, Card, Choices, MultiSelect, Row, cx, useField } from '../../core/ui/ui.ts'
import styles from './panel.css'
import { PocketLanPin } from './PocketLanPin.tsx'
import { RollbackProgress, useRollbackProgress } from '../../shell/V1Rollback.tsx'
const prefixField = schemaToField(
  Schema.array(Schema.object({ prefix: Schema.string().title('指令前缀（空白为无前缀）') }))
    .default([{ prefix: '' }, { prefix: '/' }])
    .role('table'),
  'commandPrefixes',
)

function OwnersField({ draft, setDraft, go }) {
  const rows = draft.owners || []
  return (
    <div className="ab-grid">
      {rows.map((row, i) => (
        <div key={i} className="ab-flex">
          <span>
            {[row.platform, row.botId, row.userId, row.role === 4 ? '管理员' : '拥有者']
              .filter(Boolean)
              .join(' · ')}
          </span>
          <Btn
            small
            onClick={() =>
              setDraft(
                setPath(
                  draft,
                  'owners',
                  rows.filter((_, j) => j !== i),
                ),
              )
            }
          >
            移除
          </Btn>
        </div>
      ))}
      <Btn small onClick={() => go('bots')}>
        通过机器人私聊验证绑定
      </Btn>
    </div>
  )
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function HistoryRollback({ toast }) {
  const [snapshots, setSnapshots] = useState(null as any[] | null)
  const [pending, setPending] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [busyId, setBusyId] = useState('')

  const load = async () => {
    try {
      const r = await get('/data/history')
      if (r.ok === false) return
      setSnapshots(Array.isArray(r.snapshots) ? r.snapshots : [])
      setPending(Boolean(r.pending))
      setRestarting(Boolean(r.restarting))
    } catch {
      setSnapshots([])
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const restore = async (snap) => {
    const atText = new Date(snap.createdAt).toLocaleString('zh-CN')
    const ok = await confirmAction(
      `确定回滚到「${snap.label}（${atText}）」吗？\n\n系统会先将你当前正在使用的全部数据自动备份为一条新历史节点，再导入所选快照；原有历史快照不会被删除或修改。`,
    )
    if (!ok) return
    setBusyId(snap.id)
    try {
      const r = await post('/data/rollback', { snapshotId: snap.id })
      if (!r.ok) return toast(r.message || '回滚失败', 'err')
      setPending(Boolean(r.pending))
      if (r.restarting) {
        sessionStorage.setItem('aurabot.reset-boot', r.bootId)
        setRestarting(true)
        window.dispatchEvent(new Event('aurabot:reset'))
      }
      toast(
        r.restarting
          ? '已备份当前数据，正在回滚并重新加载 AuraBot'
          : '已预约历史回滚，等待宿主重新加载插件',
        'ok',
      )
    } catch {
      toast('历史回滚请求失败，请刷新后重试', 'err')
    } finally {
      setBusyId('')
    }
  }

  const cancel = async () => {
    setBusyId('__cancel__')
    try {
      const r = await post('/data/rollback', { cancel: true })
      if (!r.ok) return toast(r.message || '取消失败', 'err')
      setPending(false)
      toast('已取消历史回滚', 'ok')
    } finally {
      setBusyId('')
    }
  }

  return (
    <Card
      title="历史回滚"
      desc="检测重置前或回滚前自动保留的本地历史快照。恢复某个节点时，系统会先自动备份当前正在使用的数据，原历史快照永不被改动或删除。"
      right={
        <Btn small kind="ghost" disabled={Boolean(busyId) || restarting} onClick={load}>
          刷新列表
        </Btn>
      }
    >
      {restarting ? (
        <p role="status">正在回滚并重新加载 AuraBot…</p>
      ) : pending ? (
        <Row label="有一条待执行的历史回滚任务">
          <Btn small disabled={Boolean(busyId)} onClick={cancel}>
            取消回滚
          </Btn>
        </Row>
      ) : snapshots === null ? (
        <p className="ab-muted ab-small">正在扫描历史快照…</p>
      ) : snapshots.length === 0 ? (
        <p className="ab-muted ab-small">
          暂未检测到历史快照。执行“重置全部数据（勾选保留备份）”或历史回滚后，快照会出现在这里。
        </p>
      ) : (
        <div className="ab-grid">
          {snapshots.map((snap) => (
            <Row
              key={snap.id}
              label={`${snap.label} · ${new Date(snap.createdAt).toLocaleString('zh-CN')}`}
              hint={`${snap.files} 个文件 · ${formatBytes(snap.sizeBytes)} · ${snap.id}`}
            >
              <Btn small disabled={Boolean(busyId)} onClick={() => restore(snap)}>
                {busyId === snap.id ? '正在准备回滚…' : '恢复到此节点'}
              </Btn>
            </Row>
          ))}
        </div>
      )}
    </Card>
  )
}

function ResetData({ toast, disabled }) {
  const [legacy, setLegacy] = useState(false)
  useEffect(() => {
    get('/panel/v1/detected')
      .then((r) => setLegacy(!!r?.detected))
      .catch(() => {})
  }, [])
  const openLegacy = async () => {
    try {
      const result = await post('/panel/v1/open-folder', {})
      if (!result?.ok) toast(result?.message || '打开数据文件夹失败', 'err')
    } catch {
      toast('打开数据文件夹失败', 'err')
    }
  }
  const [pending, setPending] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [backup, setBackup] = useState(true)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    get('/data/reset')
      .then((r) => setPending(Boolean(r.pending)))
      .catch(() => toast('读取数据重置状态失败', 'err'))
  }, [])
  const submit = async (cancel) => {
    setBusy(true)
    try {
      const r = await post(
        '/data/reset',
        cancel ? { cancel: true } : { backup, confirmation: pending ? '重置全部数据' : text },
      )
      if (!r.ok) return toast(r.message, 'err')
      setPending(r.pending)
      setConfirming(false)
      setText('')
      if (r.restarting) {
        sessionStorage.setItem('aurabot.reset-boot', r.bootId)
        setRestarting(true)
        window.dispatchEvent(new Event('aurabot:reset'))
      }
      toast(
        r.restarting
          ? '正在重置并重新加载 AuraBot'
          : r.pending
            ? '已预约重置，等待宿主重新加载插件'
            : '已取消重置',
        'ok',
      )
    } catch {
      toast('重置请求失败，请刷新后查看状态', 'err')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card
      title="重置全部数据"
      desc="先归档 AuraBot 创建的所有 Harness 会话，再清除账号、配置、市场插件和聊天记录，最后重新加载 AuraBot。"
    >
      {restarting ? (
        <p role="status">正在重新加载，完成后将返回概览…</p>
      ) : pending ? (
        <Row label="有一条待执行的重置请求">
          <Btn disabled={busy} onClick={() => submit(false)}>
            重置并重新加载
          </Btn>
          <Btn disabled={busy} onClick={() => submit(true)}>
            取消重置
          </Btn>
        </Row>
      ) : confirming ? (
        <Row label="输入「重置全部数据」以确认">
          <label>
            <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
            保留重置前的数据备份
          </label>
          <input
            className="ab-input"
            autoFocus
            aria-label="重置确认文字"
            value={text}
            onChange={(e) => setText(e.target.value)}
            data-empty={(text ?? '') === '' || undefined}
          />
          <Btn
            kind="ghost"
            onClick={() => {
              setConfirming(false)
              setText('')
            }}
          >
            取消
          </Btn>
          <Btn
            kind="danger"
            disabled={disabled || busy || text !== '重置全部数据'}
            onClick={() => submit(false)}
          >
            {busy ? '正在归档会话…' : '确认重置'}
          </Btn>
        </Row>
      ) : (
        <Btn kind="danger" disabled={disabled} onClick={() => setConfirming(true)}>
          重置全部数据
        </Btn>
      )}
      {legacy && (
        <Row
          label="检测到 V1 数据"
          hint="当前 V2 数据保存在 v2 文件夹。重置只影响 V2。若无需回退，可先备份，再手动删除确认属于 V1 的文件。请保留 v2 文件夹、独立备份和其他不确定的文件。"
        >
          <Btn disabled={disabled || busy} onClick={openLegacy}>
            打开数据文件夹
          </Btn>
        </Row>
      )}
    </Card>
  )
}

function MaintenanceActions({ toast }) {
  const [task, setTask] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [verified, setVerified] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const locked = submitting || task?.busy || task?.restart
  useEffect(() => {
    let live = true
    get('/panel/v1/rollback').then(({ rollback }) => {
      if (live && rollback) setTask({ ...rollback, busy: rollback.busy || rollback.pendingReload })
    })
    return () => {
      live = false
    }
  }, [])
  useRollbackProgress(!!task?.busy, setTask)
  const submit = async () => {
    if (!confirming || !verified || locked) return
    setSubmitting(true)
    try {
      const r = await post('/panel/v1/rollback', { confirm: true, verify: 'rollback' })
      if (!r.ok || !r.rollback) {
        setTask({ message: r.message || '未能启动回退，请检查插件状态。' })
        return
      }
      setTask(r.rollback)
      setConfirming(false)
      setVerified(false)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <div className="ab-maintenance">
      <ResetData toast={toast} disabled={!!locked} />
      <Card
        title="回退到 V1 版本"
        desc="如果升级后无法正常使用，可安装 V1 最新正式版。保留两个版本各自的数据，V2 新增的记忆和设置不会同步到 V1。"
      >
        {task && <RollbackProgress task={task} />}
        {!task?.busy && !task?.restart && (
          <>
            {confirming ? (
              <div className="ab-grid">
                <p className="ab-note warn">
                  请先备份重要数据。回退会重载插件并打开 V1 概览。若原 V1
                  数据已清除，回退无法恢复这些数据。
                </p>
                <label className="ab-flex">
                  <input
                    type="checkbox"
                    checked={verified}
                    disabled={submitting}
                    onChange={(e) => setVerified(e.target.checked)}
                  />
                  我已了解数据范围，确认安装 V1 最新正式版
                </label>
                <div className="ab-flex">
                  <Btn
                    kind="ghost"
                    disabled={submitting}
                    onClick={() => {
                      setConfirming(false)
                      setVerified(false)
                    }}
                  >
                    取消
                  </Btn>
                  <Btn kind="danger" disabled={submitting || !verified} onClick={submit}>
                    确认回退
                  </Btn>
                </div>
              </div>
            ) : (
              <Btn onClick={() => setConfirming(true)}>回退到 V1 版本</Btn>
            )}
          </>
        )}
      </Card>
    </div>
  )
}

function GlobalAccess({ st, draft, setDraft, toast, save, go, reloadAccounts }) {
  const [versions, setVersions] = useState(false)
  const [network, setNetwork] = useState(null)
  const [lan, setLan] = useState(null)
  const [check, setCheck] = useState(0)
  const [pocketCheck, setPocketCheck] = useState(0)
  function recheck() {
    setCheck((n) => n + 1)
    setPocketCheck((n) => n + 1)
  }
  useEffect(() => {
    get('/panel/console-addresses').then(setNetwork)
  }, [])
  useEffect(() => {
    let current = true
    setLan(null)
    get('/panel/lan-console').then((result) => {
      if (current) setLan(result)
    })
    return () => {
      current = false
    }
  }, [check])
  const f = useField(draft, setDraft)
  const lanUrls: string[] = lan?.entry?.urls ?? []
  const currentLanUrl = lanUrls.find((url) => new URL(url).origin === location.origin)
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <GlobalModel st={st} draft={draft} setDraft={setDraft} toast={toast} save={save} go={go} />
      <Card
        title="局域网访问"
        desc="AuraBot 插件服务固定监听本机 127.0.0.1。要从同一局域网打开 DSH 控制台，可在这里安装并启用 DSH Pocket。"
      >
        <Row label="DSH 监听地址">
          {network?.host ? network.host + ':' + network.port : '尚未读取到监听地址'}
        </Row>
        <Row label="局域网控制台">
          <div className="ab-flex">
            {lan?.entry ? (
              <>
                <span>
                  局域网入口已连通（{lan.entry.provider}）
                  {
                    {
                      'pocket-pin': '，首次访问需要 Pocket 局域网密码',
                      'pocket-no-pin': '，Pocket 未启用局域网密码',
                    }[lan.entry.access]
                  }
                </span>
                {(currentLanUrl ? [currentLanUrl] : lanUrls).map((url) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    {new URL(url).host}
                  </a>
                ))}
              </>
            ) : (
              <span>{!lan ? '正在检测局域网入口…' : '尚未验证到可用的局域网入口'}</span>
            )}
            <Btn small kind="ghost" disabled={!lan} onClick={recheck}>
              重新检测
            </Btn>
          </div>
        </Row>
        <PocketLanPin
          key={pocketCheck}
          onUpdated={recheck}
          onClosed={() => setCheck((n) => n + 1)}
        />
      </Card>
      <Card title="GitHub 下载镜像">
        <Row
          label="并行使用镜像"
          hint="开启后，框架更新和插件市场通过所选镜像获取 GitHub 文件，不再同时直连 GitHub。模型下载也会使用这些镜像。"
        >
          {f.sw('github.proxyEnabled')}
        </Row>
        {draft.github?.proxyEnabled && (
          <Row label="镜像线路">
            <MultiSelect
              ariaLabel="镜像线路"
              value={draft.github.proxies}
              options={GITHUB_MIRRORS.map(({ id, label }) => ({ value: id, label }))}
              onChange={(values) =>
                setDraft(
                  setPath(draft, 'github.proxies', proxyOptions({ proxies: values }).proxies),
                )
              }
            />
          </Row>
        )}
      </Card>
      <Card title="主人" desc="绑定平台机器人与主人账号。">
        <Row label="主人">
          <OwnersField draft={draft} setDraft={setDraft} go={go} />
        </Row>
      </Card>
      <Card title="指令">
        <Row label="指令前缀" className="ab-tour-setting">
          <SchemaField
            field={prefixField}
            value={draft.commandPrefixes.map((prefix) => ({ prefix: prefix ?? '' }))}
            onChange={(rows) =>
              setDraft(
                setPath(
                  draft,
                  'commandPrefixes',
                  Array.isArray(rows)
                    ? rows.map((row) => row.prefix || null)
                    : draft.commandPrefixes,
                ),
              )
            }
          />
        </Row>
        <Row
          label="指令处理后继续执行中间件"
          hint="默认在指令回复后结束。开启后，后续中间件和模型仍可处理同一条消息。"
        >
          {f.sw('middlewareAfterCommand')}
        </Row>
      </Card>
      <Card
        title="分级权限"
        desc="仅主人控制台可编辑。各级独立保存，仍受插件开关、指令权限和会话范围限制。"
      >
        {rankNames.map((name, rank) => {
          const label = rank + ' 级 · ' + name
          const key = 'level' + rank
          return (
            <Row
              key={key}
              label={label}
              hint={
                [
                  '黑名单固定禁止访问。',
                  '普通用户默认为一级，可聊天、搜索和处理自己的附件。',
                  '可使用绘图、生成视频和翻唱。插件可额外限制使用范围。',
                  '可编辑、删除表情包。默认从四级及以上用户收集表情。',
                  '可授予 1～3 级。未授权目录和原件修改须主人逐次审批，本机委派须另行授权。',
                  '每个机器人仅绑定一名主人，可授予 1～4 级。完整本机工具还需要网页和三项文件权限。',
                ][rank]
              }
            >
              <MultiSelect
                ariaLabel={label}
                disabled={rank === 0 || !network?.canEditPermissions}
                value={normalizePermissions(draft.permissions)[key]}
                options={availableFeatures(rank).map((value) => ({
                  value,
                  label: features[value],
                }))}
                onChange={(values) =>
                  setDraft(
                    setPath(
                      draft,
                      'permissions',
                      normalizePermissions({
                        ...draft.permissions,
                        [key]: values,
                      }),
                    ),
                  )
                }
              />
            </Row>
          )
        })}
        {network && !network.canEditPermissions && (
          <div className="ab-muted">当前控制台身份只可查看权限。</div>
        )}
        {network?.canEditPermissions && (
          <Row
            label="4 级受托目录"
            hint="主人可在聊天中指定用户并授予 4 级。目录需要单独授权，允许指定管理员免审批导入目录内的文件副本。修改原件仍需审批。"
          >
            <div className="ab-grid" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {!draft.delegatedFiles?.length && <span className="ab-muted">暂无受托目录</span>}
              {(draft.delegatedFiles || []).map((entry, index) => (
                <div className="ab-flex" key={JSON.stringify(entry)}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <b>{entry.directory}</b>
                    <div className="ab-muted">
                      {[
                        entry.platform,
                        entry.botId,
                        entry.userId,
                        entry.send ? '可私发本人' : '仅导入',
                      ].join(' · ')}
                    </div>
                  </div>
                  <Btn
                    small
                    onClick={() =>
                      setDraft(
                        setPath(
                          draft,
                          'delegatedFiles',
                          draft.delegatedFiles.filter((_, i) => i !== index),
                        ),
                      )
                    }
                  >
                    移除
                  </Btn>
                </div>
              ))}
            </div>
          </Row>
        )}
      </Card>
      <Card title="主人授权">
        <Row label="主人私聊的权限" hint="仅作用于主人私聊。群聊权限在「聊天」中配置。">
          <div style={{ display: 'grid', justifyItems: 'end', maxWidth: '100%' }}>
            <Choices
              value={draft.ownerLevel}
              onChange={(v) => setDraft(setPath(draft, 'ownerLevel', v))}
              options={[
                { value: 'full', label: '完整', desc: '允许委派文件操作、命令和网页查询' },
                {
                  value: 'social',
                  label: '受限',
                  desc: '只有发表情、发动态这类平台工具，碰不到电脑',
                },
                { value: 'chat', label: '纯聊天', desc: '什么工具都没有，只聊天' },
              ]}
            />
            <div className="ab-muted ab-small" style={{ marginTop: 8 }}>
              切换后开启新会话。旧会话可从侧栏查看。
            </div>
          </div>
        </Row>
      </Card>
      <Card title="待办通知">
        <Row label="上报给主人" hint="会话等待授权或选择时，私聊提醒主人。">
          {f.sw('notice.enabled')}
        </Row>
        <Row label="要授权时提醒" hint="工具卡住、等你点批准的时候。">
          {f.sw('notice.approval')}
        </Row>
        <Row label="要选选项时提醒" hint="需要你选东西的时候。">
          {f.sw('notice.question')}
        </Row>
        <Row label="合并等待（秒）" hint="连着来几件事时先攒一会儿再提醒，免得刷屏。默认 8。">
          <input
            className={cx('ab-input', 'sm')}
            defaultValue={getPath(draft, 'notice.windowSec') ?? ''}
            placeholder="8"
            inputMode="numeric"
            onChange={(e) => setDraft(setPath(draft, 'notice.windowSec', e.target.value))}
          />
        </Row>
        <Row
          label="在聊天里批准"
          hint="Harness 请求可回复「确认」或「取消」。4 级文件申请仅接受主人私聊，批准时按提示填写操作码和完整路径。超时拒绝。"
        >
          {f.sw('approvalViaChat')}
        </Row>
        <Row label="等多久算超时（秒）" hint="在聊天里等你回复的时长，默认 300（5 分钟）。">
          {f.num('approvalTimeoutSec', { min: 30, max: 1800 })}
        </Row>
      </Card>
      <Card
        title="任务执行"
        desc="聊天中的命令、文件编辑和浏览器操作自动委派给独立子会话。主会话可以继续聊天、查询进度和验收结果。需要宿主支持本地子智能体。"
      >
        <Row label="单次执行上限（分钟）" hint="默认 180 分钟，超时会中止任务并通知原会话。">
          {f.num('delegatedTaskMinutes', { min: 1, max: 1440 })}
        </Row>
        <Row label="允许四级管理员委派本机命令" hint="默认关闭。开启后，具备全部本机文件和网页权限的管理员可通过子会话执行终端命令，能访问工作区之外的文件。群聊还须开放本机工具。">
          {f.sw('delegateAdminHost')}
        </Row>
        <Row
          label="允许插件无人值守委派"
          hint="仅影响插件主动发起的任务。默认需要主人最近 5 分钟内说过话。开启后，获授权的插件也可以在无人操作时委派本机任务。"
        >
          <Choices
            value={draft.subagentBackground ? 'on' : 'off'}
            onChange={(v) => setDraft(setPath(draft, 'subagentBackground', v === 'on'))}
            options={[
              { value: 'off', label: '关', desc: '限主人近期活跃时（默认）' },
              { value: 'on', label: '开', desc: '主人不在线时也可委派' },
            ]}
          />
        </Row>
      </Card>
      <HistoryRollback toast={toast} />
      {st.sourceCheckout ? (
        <>
          <ResetData toast={toast} disabled={false} />
          <Card
            title="V2 框架版本"
            desc="本地源码跟随 GitHub v2 分支。更新会安装锁定的依赖并重新构建。完成后运行 pnpm dev 启动。"
          >
            <SourceUpgrade toast={toast} />
          </Card>
        </>
      ) : (
        <>
          <MaintenanceActions toast={toast} />
          <Card
            title="V2 框架版本"
            desc="从 GitHub Releases 选择可用版本。V2 正式版和 Candy 均保留，Beta 只保留最新版。重装不包含发版后的提交。要获取最新改动，请在「概览」检查开发版更新。请先备份。"
          >
            <Btn onClick={() => setVersions(true)}>选择版本</Btn>
          </Card>
        </>
      )}
      {!st.sourceCheckout && versions && (
        <VersionDialog
          name="AuraBot"
          current={st.version}
          onClose={() => setVersions(false)}
          onInstalled={toast}
        />
      )}
    </div>
  )
}

export { GlobalAccess }
