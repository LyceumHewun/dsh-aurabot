import styles from './panel.css'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { accountName } from '../../../../client/core/ui/bot-account.ts'
import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { API, bustCache, get, getCached, post } from '../../../../client/core/api/api.ts'
import { pct, setPath } from '../../../../client/core/ui/format.ts'
import {
  Btn,
  Card,
  Empty,
  FaceMapCard,
  Range,
  Row,
  Select,
  cx,
  useField,
} from '../../../../client/core/ui/ui.ts'

const REACT_MOOD_BANDS = [
  ['85 以上', 1.6],
  ['70–84', 1.25],
  ['50–69', 1],
  ['35–49', 0.5],
  ['35 以下', 0.3],
]

const collectors = [
  { value: 'trusted', label: '权限 4 及以上' },
  { value: 'owner', label: '仅主人' },
  { value: 'all', label: '全部人' },
  { value: 'privateWhitelist', label: '私聊白名单的人' },
]

function Stickers({ st, draft, setDraft, toast }) {
  const f = useField(draft, setDraft)

  const [models, setModels] = useState(null)
  useEffect(() => {
    getCached('/models')
      .then((r) => setModels(r.list || []))
      .catch(() => setModels([]))
  }, [])
  const cm = (draft.stickers && draft.stickers.captionModel) || {}
  const cmKey = cm.provider && cm.model ? cm.provider + '::' + cm.model : ''
  const cmHit = cmKey && models ? models.find((m) => m.provider + '::' + m.model === cmKey) : null
  const pickCaptionModel = (v) => {
    const [p, ...rest] = String(v || '').split('::')
    setDraft(
      setPath(
        setPath(draft, 'stickers.captionModel.provider', v ? p : ''),
        'stickers.captionModel.model',
        v ? rest.join('::') : '',
      ),
    )
  }
  return (
    <div className="ab-grid ab-stickers-panel">
      <style>{styles}</style>
      <Card
        className="ab-sticker-preferences"
        title="表情包"
        right={f.sw('stickers.enabled')}
        desc="模型按角色和画面选择图库中的原图，也可以单独发一张表情。"
      >
        <Row
          label={draft.stickers.limitTagged ? '回复配表情的概率' : '自动配表情的概率'}
          hint={
            draft.stickers.limitTagged
              ? draft.stickers.keywordExemption
                ? '有正文且未命中关键词时按此概率；纯表情或命中关键词时保留。'
                : '每段回复按此概率决定是否配表情；0% 不配，100% 不限。'
              : '用于传统回复的自动配图。模型聊天根据画面选择具体素材，单独选择的表情会直接发送。'
          }
        >
          {f.percent('stickers.autoChance')}
        </Row>
        <Row
          label="回复里的表情也受概率限制"
          hint={
            draft.stickers.keywordExemption && draft.stickers.limitTagged
              ? '纯表情直接保留；带文字的回复按下方关键词判断，可能误放或漏判。'
              : '会删掉没抽中的表情，但不改正文，可能“说要发图却没发”。更在意聊天连贯时请关闭；表情制作不受影响。'
          }
        >
          {f.sw('stickers.limitTagged', { title: '回复里的表情也受概率限制' })}
        </Row>
        {draft.stickers.limitTagged ? (
          <Row
            label="纯表情或提到图片时保留（实验性）"
            hint="只发表情，或正文命中“图、表情、一张、看看”等词时保留；其余按概率。关键词匹配可能误判。"
          >
            {f.sw('stickers.keywordExemption', {
              title: '纯表情或提到图片时保留（实验性）',
            })}
          </Row>
        ) : null}
        <Row
          label="收到已识别的表情包时"
          hint="仅描述最省视觉用量。没有有效描述时仍提供原图。关闭偷表情后也能复用描述，普通照片和截图不受影响。"
        >
          <Select
            value={draft.stickers.receiveMode ?? 'description'}
            onChange={(v) => setDraft(setPath(draft, 'stickers.receiveMode', v))}
            options={[
              { value: 'description', label: '仅提供文字描述' },
              { value: 'both', label: '同时提供描述和原图' },
              { value: 'original', label: '始终提供原图' },
            ]}
          />
        </Row>
        <Row label="偷表情" hint="按下方设置自动收藏表情包，普通照片不收。">
          {f.sw('stickers.collect')}
        </Row>
        {draft.stickers.collect && (
          <div className="ab-sticker-sources">
            <Row label="从群里收藏">{f.sw('stickers.fromGroups')}</Row>
            <Row label="从私聊收藏">{f.sw('stickers.fromPrivate')}</Row>
          </div>
        )}
        {draft.stickers.collect ? (
          <Row
            label="收藏谁的表情包"
            hint="收藏范围同时受群聊和私聊开关限制。私聊白名单来自「会话限制」中相应平台和机器人的用户 ID。"
          >
            <div className="ab-sticker-mode">{f.choices('stickers.collectWho', collectors)}</div>
          </Row>
        ) : null}
        <Row label="每小时最多收（张）">{f.num('stickers.maxPerHour', { min: 0 })}</Row>
        <Row
          label="表情库最多存（张）"
          hint="平台收藏表情有数量上限，满了就收不进去了。超过这个数会自动清掉最少用的偷来的表情（你自己加的不会动）"
        >
          {f.num('stickers.maxLibrary', { min: 20, max: 2000 })}
        </Row>
        <Row
          label="收录时整理画面"
          hint="为每张图生成十字以内的画面描述，并识别主体、分类和标签。动图以关键帧识别，发送时使用原 GIF。"
        >
          {f.sw('stickers.caption')}
        </Row>
        <Row
          label="整理图库的视觉模型"
          hint="留空使用聊天模型，也可以为图片整理单独指定一个支持视觉的模型。"
        >
          <Select
            value={cmKey}
            options={[
              {
                value: '',
                label: '跟随聊天模型',
                desc: '和「模型」页选的一样',
              },
            ].concat(
              (models || []).map((m) => ({
                value: m.provider + '::' + m.model,
                label:
                  m.name +
                  (m.vision === true ? '（能看图）' : m.vision === false ? '（不看图）' : ''),
                desc: m.provider,
                group: m.provider,
              })),
            )}
            onChange={pickCaptionModel}
          />
          {models === null ? <span className="ab-muted ab-small">{' 正在查模型…'}</span> : null}
          {cmHit && cmHit.vision === false ? (
            <span className="ab-small sticker-warning">{' 这个模型看不了图，起名会被跳过'}</span>
          ) : null}
        </Row>
      </Card>
      <AccountLibrary st={st} toast={toast} />
      <Card
        title="贴表情"
        right={f.sw('stickers.react')}
        desc="默认开启。QQ 仅支持群消息。主动概率为 0% 时仍可按指令贴表情。"
      >
        <Row
          label="主动贴表情的概率"
          hint="默认 0%，与自动配表情独立。调高后，实际概率会随心情变化。"
        >
          <Range
            min={0}
            max={100}
            value={pct(draft.stickers.reactChance ?? 0)}
            onChange={(v) => setDraft(setPath(draft, 'stickers.reactChance', v / 100))}
            fmt={(v) => v + '%'}
          />
        </Row>
        <Row
          label="概率表"
          hint="实际概率 = 拖拽条的值 × 心情系数（心情越高越爱贴；超过 100% 就是必贴）"
        >
          {(() => {
            const base = Number(draft.stickers.reactChance ?? 0) || 0
            return (
              <table className="sticker-probabilities">
                <thead>
                  <tr>
                    <th scope="col">心情</th>
                    <th scope="col">系数</th>
                    <th scope="col">实际概率</th>
                  </tr>
                </thead>
                <tbody>
                  {REACT_MOOD_BANDS.map(([label, mult]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td>{mult}×</td>
                      <td>{Math.min(100, Math.round(base * Number(mult) * 1000) / 10)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          })()}
        </Row>
        <Row label="每小时上限" hint="每个会话单独算，免得在热闹的群里刷屏">
          {f.range('stickers.reactMaxPerHour', 0, 60, 1, (v) => v + ' 次')}
        </Row>
      </Card>
      <FaceMapCard sources={st?.faceMaps || []} />
    </div>
  )
}

function AccountLibrary({ st, toast }) {
  const [selected, setSelected] = useState('')
  const accounts = (st.connections || []).filter((row) => row.platform && row.id && row.selfId)
  const options = accounts.map((row) => ({
    value: new URLSearchParams({
      platform: row.platform,
      botId: row.id,
      selfId: row.selfId,
    }).toString(),
    label: row.platform + ' · ' + accountName(row, accounts),
  }))
  const scope = options.some((o) => o.value === selected)
    ? selected
    : (options[accounts.findIndex((row) => row.platform !== 'sandbox')] || options[0])?.value || ''
  return (
    <Card title="账号表情库">
      {options.length ? (
        <div className="ab-flex">
          <span>机器人账号</span>
          <Select
            ariaLabel="表情库所属机器人"
            value={scope}
            placeholder="请选择机器人"
            options={options}
            onChange={setSelected}
          />
        </div>
      ) : (
        <p className="ab-muted">接入机器人后即可管理它的表情。</p>
      )}
      {scope && <Library key={scope} scope={scope} toast={toast} />}
    </Card>
  )
}

function Library({ scope, toast }) {
  const scoped = (path) => path + (path.includes('?') ? '&' : '?') + scope
  const [favorites, setFavorites] = useState(false)
  const [items, setItems] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [stickerTotal, setStickerTotal] = useState(0)
  const [moreBusy, setMoreBusy] = useState(false)
  const fileRef = useRef(null)
  const load = () =>
    getCached(scoped('/stickers?limit=40&offset=0')).then((r) => {
      if (r.ok === false) {
        toast(r.message, 'err')
        setItems([])
        return
      }
      setFavorites(Boolean(r.favorites))
      setItems(r.items || [])
      setHasMore(Boolean(r.hasMore))
      setStickerTotal(Number(r.total) || 0)
    })
  const loadMore = async () => {
    if (moreBusy || !hasMore) return
    setMoreBusy(true)
    try {
      const r = await getCached(scoped('/stickers?limit=40&offset=' + (items || []).length))
      if (r.ok === false) return toast(r.message || '加载失败', 'err')
      setItems((prev) => [...(prev || []), ...(r.items || [])])
      setHasMore(Boolean(r.hasMore))
      setStickerTotal(Number(r.total) || 0)
    } finally {
      setMoreBusy(false)
    }
  }
  const removeStickers = (md5s) => {
    const gone = new Set(md5s)
    const removed = (items || []).filter((i) => gone.has(i.md5)).length
    if (!removed) return
    const nextLoaded = Math.max(0, (items || []).length - removed)
    const nextTotal = Math.max(0, stickerTotal - removed)
    setItems((prev) => (prev || []).filter((i) => !gone.has(i.md5)))
    setStickerTotal(nextTotal)
    setHasMore(nextTotal > nextLoaded)
  }
  const editSticker = (md5, patch) => {
    setItems((prev) => (prev || []).map((i) => (i.md5 === md5 ? { ...i, ...patch } : i)))
  }
  useEffect(() => {
    load()
  }, [])
  const [newName, setNewName] = useState('')

  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState([])
  const [dropRemote, setDropRemote] = useState(true)

  const [job, setJob] = useState(null)
  const [batch, setBatch] = useState(null)
  const [starting, setStarting] = useState(false)
  const importing = !!batch?.running
  useEffect(() => {
    let live = true
    let timer
    async function status() {
      try {
        const r = await get(scoped('/sticker/import-status'))
        if (!live) return
        if (!r || r.ok === false) {
          if (importing) timer = setTimeout(status, 2000)
          return
        }
        setBatch(r)
        if (!r.running && importing) {
          bustCache()
          load()
          toast(r.message, r.failed ? 'err' : 'ok')
        }
        if (!r.running) return
      } catch {
        if (!importing) return
      }
      if (live) timer = setTimeout(status, 700)
    }
    void status()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [importing, batch?.id, job?.running, items])
  const beginImport = async () => {
    setStarting(true)
    try {
      const r = await post(scoped('/sticker/import-favorites'), { background: true })
      if (r.ok === false) return toast(r.message, 'err')
      setBatch(r)
    } finally {
      setStarting(false)
    }
  }
  const shown = useRef(0)
  const jobRunning = Boolean(job && job.running)

  useEffect(() => {
    get(scoped('/sticker/caption-status')).then((r) => {
      if (r && r.running) {
        shown.current = r.done || 0
        setJob(r)
      }
    })
  }, [])
  useEffect(() => {
    if (!jobRunning) return undefined
    let live = true
    const timer = setInterval(async () => {
      const r = await get(scoped('/sticker/caption-status'))
      if (!live || !r || r.ok === false) return
      setJob(r)
      if (!r.running) {
        clearInterval(timer)
        bustCache()
        load()
        toast(r.message || '整理完了', r.failed ? 'err' : 'ok')
      } else if ((r.done || 0) - shown.current >= 5) {
        shown.current = r.done || 0
        bustCache()
        load()
      }
    }, 2000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [jobRunning])
  const startCaption = async (selection: { md5s?: string[]; batch?: string } = {}) => {
    setStarting(true)
    const r = await post(scoped('/sticker/caption-all'), selection).finally(() =>
      setStarting(false),
    )
    if (!r.ok) {
      toast(r.message || '没开始', 'err')
      return
    }
    toast(r.message || '开始了')
    if (!r.total) return
    setPicking(false)
    setPicked([])
    shown.current = 0
    setJob({
      running: true,
      total: r.total,
      done: 0,
      ok: 0,
      failed: 0,
      skipped: 0,
      last: '',
    })
  }
  const toggle = (md5) =>
    setPicked((cur) => (cur.includes(md5) ? cur.filter((x) => x !== md5) : [...cur, md5]))
  const allPicked = Boolean(items && items.length) && picked.length === items.length
  const dropPicked = async () => {
    if (!picked.length) return
    const n = picked.length
    const ask = dropRemote
      ? '删掉选中的 ' + n + ' 张表情？（平台收藏里也会一起删）'
      : '删掉选中的 ' + n + ' 张表情？（只删本地库，平台收藏保留）'
    if (!(await confirmAction(ask))) return
    const r = await post(scoped('/sticker/delete-batch'), {
      md5s: picked,
      remote: dropRemote,
    })
    toast(r.message || (r.ok ? '删掉了 ' + n + ' 张' : '没删成'), r.ok ? 'ok' : 'err')
    if (r.ok) {
      removeStickers(picked)
      setPicked([])
    }
  }

  const upload = async (files) => {
    const list = [...(files || [])]
    if (!list.length) return
    let ok = 0
    const errs = []
    for (const file of list) {
      if (file.size > 20 * 1024 * 1024) {
        errs.push(file.name + ' 超过 20MB')
        continue
      }
      try {
        const data = await new Promise((res, rej) => {
          const fr = new FileReader()
          fr.onload = () => res(fr.result)
          fr.onerror = () => rej(new Error('读不了这个文件'))
          fr.readAsDataURL(file)
        })
        const r = await post(scoped('/sticker/upload'), {
          data,
          name: list.length === 1 ? newName.trim().slice(0, 12) : '',
        })
        if (r.ok) ok++
        else errs.push(file.name + '：' + (r.reason || r.message || '没加成功'))
      } catch (e) {
        errs.push(file.name + '：' + e.message)
      }
    }
    setNewName('')
    toast(
      errs.length ? (ok ? `加好 ${ok} 张；` : '') + errs.join('；') : `加好了 ${ok} 张`,
      errs.length ? 'err' : 'ok',
    )
    load()
  }

  const bar = picking
    ? [
        <span key="n" className="ab-muted ab-small">
          {'已选 ' + picked.length + ' 张'}
        </span>,
        <Btn
          key="all"
          small
          kind="ghost"
          onClick={() => setPicked(allPicked ? [] : (items || []).map((i) => i.md5))}
        >
          {allPicked ? '全不选' : hasMore ? '全选已加载' : '全选'}
        </Btn>,
        <Btn
          key="inv"
          small
          kind="ghost"
          onClick={() =>
            setPicked((items || []).map((i) => i.md5).filter((md5) => !picked.includes(md5)))
          }
        >
          反选
        </Btn>,
        <Btn
          key="redo"
          small
          disabled={!picked.length || jobRunning || starting || importing}
          onClick={() => startCaption({ md5s: picked })}
        >
          重做所选
        </Btn>,
        <label
          key="qq"
          className="ab-small ab-muted"
          title="取消勾选就只删本地库，平台收藏里的表情留着"
        >
          <input
            type="checkbox"
            checked={dropRemote}
            onChange={(e) => setDropRemote(e.target.checked)}
          />
          {' 连平台收藏一起删'}
        </label>,
        <Btn key="del" small kind="danger" disabled={!picked.length} onClick={dropPicked}>
          删除所选
        </Btn>,
        <Btn
          key="end"
          small
          kind="ghost"
          onClick={() => {
            setPicking(false)
            setPicked([])
          }}
        >
          取消多选
        </Btn>,
      ]
    : [
        <input
          key="file"
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            upload(e.target.files)
            e.target.value = ''
          }}
        />,
        <input
          key="name"
          className="ab-input sm sticker-upload-name"
          placeholder="名字（可不填）"
          value={newName}
          data-empty={!newName || undefined}
          onChange={(e) => setNewName(e.target.value)}
        />,
        <Btn key="up" small onClick={() => fileRef.current && fileRef.current.click()}>
          ＋ 上传
        </Btn>,
        favorites &&
          (batch?.pending && !importing ? (
            <React.Fragment key="batch">
              <Btn
                small
                disabled={starting || jobRunning}
                onClick={() => startCaption({ batch: batch.id })}
              >
                将刚导入的表情包全部重做（{batch.pending}）
              </Btn>
              <Btn small kind="ghost" disabled={starting || jobRunning} onClick={beginImport}>
                再次导入
              </Btn>
            </React.Fragment>
          ) : (
            <Btn
              key="imp"
              small
              disabled={starting || importing || jobRunning}
              onClick={beginImport}
            >
              {importing ? '正在导入…' : '从平台收藏导入'}
            </Btn>
          )),
        <Btn
          key="ai"
          small
          kind="primary"
          disabled={jobRunning || starting || importing}
          title="后台补全缺少描述或分类的表情，可用于整理旧图库"
          onClick={() => startCaption()}
        >
          AI 补全标签
        </Btn>,
        <Btn
          key="pick"
          small
          kind="ghost"
          onClick={() => {
            setPicking(true)
            setPicked([])
          }}
        >
          多选
        </Btn>,
        <Btn
          key="reload"
          small
          kind="ghost"
          onClick={() => {
            bustCache()
            load()
          }}
        >
          刷新
        </Btn>,
      ]
  return (
    <Card
      title={
        '表情库' +
        (items
          ? '（' + items.length + (stickerTotal > items.length ? '/' + stickerTotal : '') + ' 张）'
          : '')
      }
      right={<div className="ab-flex">{bar}</div>}
    >
      {batch?.id && (
        <div className="sticker-import" role="status">
          {importing ? (
            <>
              <progress value={batch.total ? batch.done : undefined} max={batch.total || 1} />
              {batch.total
                ? `已处理 ${batch.done} / ${batch.total} · 新增 ${batch.added} · 已有 ${batch.existed} · 失败 ${batch.failed}`
                : '正在读取平台收藏…'}
            </>
          ) : (
            batch.message
          )}
        </div>
      )}
      {job ? (
        <div className="ab-flex sticker-job">
          {job.running ? (
            <i key="s" className="ab-spin" />
          ) : (
            <span key="k" className={job.failed ? 'sticker-warning' : 'sticker-done'}>
              ✓
            </span>
          )}
          <span key="t" className="ab-small">
            {job.running
              ? 'AI 起名中 ' +
                (job.done || 0) +
                ' / ' +
                (job.total || 0) +
                (job.model ? '（' + job.model + '）' : '') +
                (job.last ? '，刚起好「' + job.last + '」' : '')
              : job.message || '整理完了'}
          </span>
          {job.running ? (
            <div key="bar" className="ab-progress">
              <i
                style={{
                  width: Math.round(((job.done || 0) / Math.max(job.total || 1, 1)) * 100) + '%',
                }}
              />
            </div>
          ) : null}
          {job.running ? (
            <Btn
              key="stop"
              small
              kind="ghost"
              onClick={async () => {
                const r = await post(scoped('/sticker/caption-stop'), {})
                toast(r.message || '停了')
              }}
            >
              停
            </Btn>
          ) : (
            <Btn key="ok" small kind="ghost" onClick={() => setJob(null)}>
              知道了
            </Btn>
          )}
        </div>
      ) : null}
      {items === null ? (
        <Empty icon="⏳" text="加载中…" />
      ) : items.length === 0 ? (
        <Empty icon="🐳" text="表情库还是空的。可以上传图片，或开启偷表情并选择收藏来源。" />
      ) : (
        <div className={cx('ab-stickers', picking && 'picking')}>
          {items.map((it) => (
            <StickerCell
              key={it.md5}
              it={it}
              scoped={scoped}
              onChanged={load}
              onDeleted={(md5) => removeStickers([md5])}
              onEdited={editSticker}
              toast={toast}
              picking={picking}
              selected={picked.includes(it.md5)}
              onToggle={toggle}
              onPick={() => {
                setPicking(true)
                setPicked([it.md5])
              }}
            />
          ))}
        </div>
      )}
      {hasMore ? (
        <div className="ab-flex sticker-more">
          <Btn small kind="ghost" disabled={moreBusy} onClick={loadMore}>
            {moreBusy
              ? '加载中…'
              : `加载更多（已显示 ${items ? items.length : 0}/${stickerTotal}）`}
          </Btn>
        </div>
      ) : null}
    </Card>
  )
}

function StickerCell({
  it,
  scoped,
  onChanged,
  onDeleted,
  onEdited,
  toast,
  picking,
  selected,
  onToggle,
  onPick,
}) {
  const modal = useRef(null)
  const press = useRef(null)
  const held = useRef(false)
  const stop = () => clearTimeout(press.current)
  useEffect(() => stop, [])

  const [draft, setDraft] = useState(null)
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fields = {
    name: '名称',
    description: '画面描述',
    subject: '角色或主体',
    category: '用途或情绪',
    tags: '标签（空格分隔）',
  }
  const begin = () =>
    setDraft({
      name: it.name || '',
      description: it.description || '',
      subject: it.subject || '',
      category: it.category || '',
      tags: (it.tags || []).join(' '),
      expected: it.edited || it.revision || '',
    })
  useEffect(() => {
    if (!draft) return
    const dialog = modal.current
    dialog.showModal()
    return () => dialog.close()
  }, [!!draft])
  const close = () => {
    setDraft(null)
    setHint('')
    setError('')
  }
  async function save(ai: boolean) {
    if (busy || !draft) return
    setBusy(true)
    try {
      const body = ai
        ? { hint: hint.trim(), expected: draft.expected }
        : { ...draft, tags: draft.tags.split(/[\s,，、#]+/).filter(Boolean) }
      const r = await post(scoped('/sticker/rename'), { md5: it.md5, ...body })
      if (!r.ok) return setError(r.message || '无法修改表情')
      if (onEdited) onEdited(it.md5, r.item)
      else onChanged()
      close()
      toast('已更新这张表情', 'ok')
    } catch {
      setError('未能保存，请检查连接后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className={cx('ab-sticker', picking && 'pick', selected && 'on')}
        aria-pressed={picking ? selected : undefined}
        onPointerDown={(e) => {
          held.current = false
          if (picking || e.button !== 0) return
          press.current = setTimeout(() => {
            held.current = true
            onPick()
          }, 500)
        }}
        onPointerLeave={stop}
        onPointerUp={stop}
        onPointerCancel={stop}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (held.current) {
            held.current = false
            return
          }
          picking ? onToggle(it.md5) : begin()
        }}
      >
        <img
          src={API + scoped('/sticker/image?md5=' + it.md5)}
          draggable={false}
          alt={it.description || it.name || '表情'}
          loading="lazy"
        />
        {picking && <span className="ck">{selected ? '✓' : ''}</span>}
        <strong className="nm">{it.name || '未命名'}</strong>
      </button>
      {draft && (
        <dialog
          ref={modal}
          className="ab-dialog sticker-details"
          aria-label="编辑表情标注"
          onCancel={(e) => {
            e.preventDefault()
            if (!busy) close()
          }}
        >
          <div className="sticker-editor">
            <img src={API + scoped('/sticker/image?md5=' + it.md5)} alt={it.name || '表情'} />
            {error && (
              <p role="alert" className="sticker-warning">
                {error}
              </p>
            )}
            {Object.entries(fields).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  className="ab-input"
                  value={draft[key]}
                  disabled={busy}
                  maxLength={{ name: 12, description: 80, subject: 24, category: 12 }[key] || 60}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </label>
            ))}
            <div className="ab-flex">
              <Btn small disabled={busy} onClick={() => save(false)}>
                保存
              </Btn>
              <Btn small kind="ghost" disabled={busy} onClick={close}>
                取消
              </Btn>
            </div>
            <label>
              按已保存的标注纠正
              <textarea
                className="ab-input"
                rows={2}
                maxLength={300}
                placeholder="例如，抱着礼盒的是米雪儿"
                value={hint}
                disabled={busy}
                onChange={(e) => setHint(e.target.value)}
              />
            </label>
            <Btn small disabled={!hint.trim() || busy} onClick={() => save(true)}>
              {busy ? '处理中…' : 'AI 纠正这张'}
            </Btn>
            <button
              type="button"
              className="ab-btn sm danger"
              disabled={busy}
              onClick={async () => {
                if (!(await confirmAction('删掉这张表情？（平台收藏里也会删）'))) return
                setBusy(true)
                const r = await post(scoped('/sticker/delete'), { md5: it.md5 }).finally(() =>
                  setBusy(false),
                )
                if (!r.ok) return setError(r.message || '删除失败')
                close()
                if (onDeleted) onDeleted(it.md5)
                else onChanged()
              }}
            >
              删除表情
            </button>
          </div>
        </dialog>
      )}
    </>
  )
}

export { Stickers, StickerCell }
