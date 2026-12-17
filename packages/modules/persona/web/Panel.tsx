import styles from './panel.css'
import React from '../../../../client/core/ui/react.ts'
import { PersonaBindings } from './Bindings.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { API, get, post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { navIcon } from '../../../../client/core/ui/icons.ts'
import {
  Btn,
  Card,
  Empty,
  Row,
  Seg,
  Select,
  Switch,
  cx,
} from '../../../../client/core/ui/ui.ts'
import { DEFAULT_GROUP_POLICY } from '../../../../src/chat/policy/rules/group.ts'
import {
  isValidPersonaId,
  normalizePersonaList,
  parseImportedPersonaMarkdown,
} from '../../../../src/persona/frontmatter.ts'

const PSEC_HEAD = /^【([^】\n]{1,30})】\s*$/

const PSEC_SUGGEST = [
  '你的样子',
  '性格',
  '打字习惯',
  '情绪是活的',
  '你的生活',
  '和主人的关系',
  '绝对禁止',
]

const PSEC_COLORS = [
  '#4f9a8c',
  '#8a7bc0',
  '#c08a4a',
  '#5f8fc7',
  '#c47a90',
  '#6f9f68',
  '#5c6fae',
  '#b9775a',
  '#8d9450',
  '#a173b5',
]

let psecSeq = 0

const psec = (title, text) => ({ k: ++psecSeq, title, text })

const splitPersona = (body) => {
  const out = [psec(null, '')]
  let cur = out[0]
  let buf = []
  const flush = () => {
    cur.text = buf.join('\n').replace(/^\n+/, '').replace(/\s+$/, '')
    buf = []
  }
  for (const line of String(body || '')
    .replace(/\r\n/g, '\n')
    .split('\n')) {
    const m = PSEC_HEAD.exec(line.replace(/[​-‍﻿]/g, '').trim())
    if (m) {
      flush()
      cur = psec(m[1].trim(), '')
      out.push(cur)
    } else buf.push(line)
  }
  flush()
  return out
}

const joinPersona = (secs) =>
  secs
    .map((s) =>
      s.title === null
        ? s.text.trim()
        : '【' + (s.title.trim() || '未命名') + '】\n' + s.text.replace(/\s+$/, ''),
    )
    .filter(Boolean)
    .join('\n\n')

const autoRows = (text) => Math.min(22, Math.max(3, String(text || '').split('\n').length + 1))

function PersonaSection({
  sec,
  lead,
  first,
  last,
  onChange,
  onMove,
  onDelete,
  onPolish,
  pending,
  onPick,
  onFlip,
}) {
  const showing = pending ? (pending.view === 'new' ? pending.text : sec.text) : sec.text
  const color = lead ? 'var(--ab-sea)' : PSEC_COLORS[sec.k % PSEC_COLORS.length]
  return (
    <div
      className={cx('ab-psec', lead && 'lead', pending && 'cmp')}
      style={{ '--c': color } as React.CSSProperties}
    >
      <div className="ab-psec-head">
        {lead ? (
          <div className="ab-psec-fixed">
            开场<small>ta是谁，一两段话</small>
          </div>
        ) : (
          <input
            className="ab-psec-title"
            value={sec.title}
            placeholder="这一节叫什么"
            maxLength={30}
            onChange={(e) => onChange({ title: e.target.value.replace(/[【】\n]/g, '') })}
          />
        )}
        <span className="ab-psec-n">{showing.length + ' 字'}</span>
        <div className="ab-psec-act">
          {lead ? null : (
            <button
              type="button"
              className="ab-ibtn"
              title="往上移"
              disabled={first || !!pending}
              onClick={() => onMove(-1)}
            >
              {navIcon('M12 19V5M6 11l6-6 6 6')}
            </button>
          )}
          {lead ? null : (
            <button
              type="button"
              className="ab-ibtn"
              title="往下移"
              disabled={last || !!pending}
              onClick={() => onMove(1)}
            >
              {navIcon('M12 5v14M6 13l6 6 6-6')}
            </button>
          )}
          {lead ? null : (
            <button
              type="button"
              className="ab-ibtn danger"
              title="删掉这一节"
              disabled={!!pending}
              onClick={onDelete}
            >
              {navIcon('M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12')}
            </button>
          )}
        </div>
        {pending ? null : <AiButton onClick={onPolish} empty={!sec.text.trim()} />}
      </div>
      <textarea
        value={showing}
        rows={autoRows(showing)}
        readOnly={!!pending}
        placeholder={
          lead ? '你是「…」，一个真实存在的人，正在用手机和对面聊天。' : '- 一条一行，短句就好'
        }
        onChange={(e) => onChange({ text: e.target.value })}
      />
      {pending ? (
        <div className="ab-compare">
          <span className="ab-compare-tag">{pending.view === 'new' ? 'AI 润色版' : '原版'}</span>
          <span className="ab-muted ab-small">
            {pending.view === 'new'
              ? '和原版比：' +
                (pending.text.length - sec.text.length >= 0 ? '多 ' : '少 ') +
                Math.abs(pending.text.length - sec.text.length) +
                ' 字'
              : '还没改过的样子'}
          </span>
          <div className="ab-spacer" />
          <button type="button" className="ab-chip solid" onClick={onFlip}>
            {pending.view === 'new' ? '看原版' : '看润色版'}
          </button>
          <Btn small kind="primary" onClick={() => onPick(pending.view)}>
            {pending.view === 'new' ? '用润色版' : '保留原版'}
          </Btn>
        </div>
      ) : null}
    </div>
  )
}

function AiButton({ onClick, empty }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="ab-aibtn"
      disabled={busy}
      title={empty ? '让 AI 按这一节的标题先写一版' : '让 AI 把这一节改得更具体、更像真人'}
      onClick={async () => {
        setBusy(true)
        try {
          await onClick()
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? (
        <i className="ab-spin" />
      ) : (
        navIcon(
          'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
        )
      )}
      <span>{busy ? '润色中' : empty ? 'AI 写一版' : 'AI 润色'}</span>
    </button>
  )
}

const personaDraftKey = (id) => 'aurabot.persona.draft.' + id

function PersonaImageSettings({ image, disabled, onSave }) {
  const [note, setNote] = useState(image.note || '')
  useEffect(() => {
    setNote(image.note || '')
  }, [image.id, image.note])
  return (
    <div style={{ marginTop: 12 }}>
      <label className="ab-flex" style={{ gap: 8, marginBottom: 10 }}>
        <input
          type="checkbox"
          checked={image.reference !== false}
          disabled={disabled}
          onChange={(e) => onSave({ reference: e.target.checked })}
        />
        <span>用于生图参考</span>
      </label>
      <label className="ab-muted ab-small">
        图片备注
        <input
          className="ab-input"
          style={{ width: '100%', marginTop: 6 }}
          value={note}
          maxLength={120}
          disabled={disabled}
          placeholder="如：工作服、常服、Q版形象"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div style={{ marginTop: 8 }}>
        <Btn
          small
          disabled={disabled || note === (image.note || '')}
          onClick={async () => {
            const result = await onSave({ note })
            if (result?.images)
              setNote(result.images.find((item) => item.id === image.id)?.note || '')
          }}
        >
          保存备注
        </Btn>
      </div>
    </div>
  )
}

function PersonaLook({ edit, patch, look, setLook, saved, st, draft, setDraft, toast }) {
  const [busy, setBusy] = useState('')
  const [models, setModels] = useState(null)
  const [modelError, setModelError] = useState('')
  const modelRequest = useRef(0)
  const userRevision = useRef(0)
  const fileRef = useRef(null)
  const replaceRef = useRef(null)
  const replaceId = useRef(null)
  const request = useRef(0)
  const latest = useRef(null)
  const model = draft.personaLook?.visionModel || { provider: '', model: '' }
  const modelKey = model.provider && model.model ? model.provider + '::' + model.model : ''
  const modelDirty =
    JSON.stringify(model) !==
    JSON.stringify(st.config.personaLook?.visionModel || { provider: '', model: '' })
  latest.current = { id: edit.id, appearance: edit.appearance, modelKey, imageHash: look.imageHash }
  const loadModels = async () => {
    const token = ++modelRequest.current
    setModels(null)
    setModelError('')
    const r = await get('/models')
    if (token !== modelRequest.current) return
    setModels(r.list || [])
    if (r.ok === false) setModelError(r.message || '模型列表读取失败')
  }
  useEffect(() => {
    loadModels()
    return () => {
      modelRequest.current++
      request.current++
    }
  }, [])
  const options = [
    { value: '', label: '跟随聊天模型' },
    ...(models || []).map((m) => ({
      value: m.provider + '::' + m.model,
      label: m.name + (m.vision === true ? '（能看图）' : m.vision === false ? '（不看图）' : ''),
      group: m.provider,
    })),
  ]
  if (modelKey && !options.some((m) => m.value === modelKey))
    options.push({ value: modelKey, label: modelKey + '（当前配置）' })
  const run = async (kind, action) => {
    const token = ++request.current
    setBusy(kind)
    try {
      return await action(() => token === request.current)
    } catch (e) {
      if (token === request.current) toast(e.message || '操作失败', 'err')
    } finally {
      if (token === request.current) setBusy('')
    }
  }
  const images = look.images || (look.hasImage ? [{ id: 'legacy', hash: look.imageHash }] : [])
  const maxImages = look.maxImages || 8
  const upload = (files, imageId?) => {
    if (!files.length || busy || !saved) return
    const replacing = imageId !== undefined
    run('upload', async (valid) => {
      if (!replacing && images.length + files.length > maxImages)
        throw new Error(`每个人格最多 ${maxImages} 张人设图，请减少选择数量`)
      if (files.some((file) => file.size > 5 * 1024 * 1024)) throw new Error('每张人设图最多 5MB')
      let completed = 0
      for (const file of files) {
        try {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = () => reject(new Error('图片读取失败'))
            reader.onabort = () => reject(new Error('图片读取已取消'))
            reader.readAsDataURL(file)
          })
          if (!valid()) return
          const r = await post('/persona/look/upload', {
            id: edit.id,
            data,
            ...(replacing ? { imageId } : { append: true }),
          })
          if (!valid()) return
          if (!r.ok) throw new Error(r.message)
          setLook(r.look)
          completed++
        } catch (error) {
          throw new Error(`${completed ? `已保存 ${completed} 张；` : ''}${error.message}`)
        }
      }
      toast(replacing ? '这张人设图已替换' : `已新增 ${completed} 张人设图`, 'ok')
    })
  }
  const describe = () =>
    run('describe', async (valid) => {
      const snapshot = { ...latest.current }
      const rev = userRevision.current
      const r = await post('/persona/look/describe', { id: edit.id })
      if (!valid()) return
      if (!r.ok) throw new Error(r.message)
      if (
        rev !== userRevision.current ||
        JSON.stringify(snapshot) !== JSON.stringify(latest.current) ||
        r.imageHash !== snapshot.imageHash
      ) {
        toast('图片、描述或模型已变化，本次解析结果未填入，请重新解析')
        return
      }
      patch({ appearance: r.text, appearanceSource: 'vision', appearanceDirty: true })
      toast('描述已填入，确认后点击「保存人格」', 'ok')
    })
  return (
    <div className="ab-persona-look">
      <strong>人设图与外貌</strong>
      <p className="ab-muted ab-small">
        人设图只供识图与画自己时参考，不直接进入聊天上下文；与左侧「面板头像」分别保存。上传和删图立即生效，外貌文字随「保存人格」保存。
      </p>
      {!saved ? <p className="ab-muted">请先保存新人格，再上传人设图。</p> : null}
      <p className="ab-muted ab-small">{`最多 ${maxImages} 张，每张 5MB。生成外貌描述时综合全部图片；生图仅使用已开启的参考图，并按服务支持的数量传入。`}</p>
      <p className="ab-muted ab-small">
        参考开关即时保存；备注点「保存备注」后生效，并随实际使用的图片加入生图提示。只支持单图时取已开启的第一张，不支持参考图时使用外貌文字，工具会说明实际使用情况。
      </p>
      <div className="ab-look-grid">
        {images.map((image, index) => (
          <div key={image.id || 'legacy'} className="ab-look-image">
            <img
              src={
                API +
                '/persona/look/image?id=' +
                encodeURIComponent(edit.id) +
                (image.id ? '&imageId=' + encodeURIComponent(image.id) : '') +
                '&v=' +
                encodeURIComponent(image.hash || '')
              }
              alt={`人设图 ${index + 1}`}
              style={{ display: 'block', width: '100%', height: 180, objectFit: 'contain' }}
            />
            <div
              className="ab-muted ab-small"
              style={{ marginTop: 10 }}
            >{`人设图 ${index + 1} · ${image.reference === false ? '未用于生图' : '已开启生图参考'}`}</div>
            <PersonaImageSettings
              key={image.id}
              image={image}
              disabled={!!busy || !saved}
              onSave={(settings) =>
                run('configure', async (valid) => {
                  const r = await post('/persona/look/configure', {
                    id: edit.id,
                    imageId: image.id,
                    ...settings,
                  })
                  if (!valid()) return
                  if (!r.ok) throw new Error(r.message)
                  setLook(r.look)
                  toast(settings.note !== undefined ? '图片备注已保存' : '生图参考选择已保存', 'ok')
                  return r.look
                })
              }
            />
            <div
              className="ab-flex ab-look-actions"
              style={{ gap: 10, paddingTop: 12, paddingBottom: 4, flexWrap: 'wrap' }}
            >
              <Btn
                small
                disabled={!!busy || !saved}
                onClick={() => {
                  replaceId.current = image.id
                  replaceRef.current?.click()
                }}
              >
                替换这张
              </Btn>
              <Btn
                small
                kind="danger"
                disabled={!!busy || !saved}
                onClick={() =>
                  run('delete', async (valid) => {
                    const r = await post('/persona/look/delete', { id: edit.id, imageId: image.id })
                    if (!valid()) return
                    if (!r.ok) throw new Error(r.message)
                    setLook(r.look)
                    toast('已删除这张人设图，其他图片和外貌文字保留', 'ok')
                  })
                }
              >
                删除这张
              </Btn>
            </div>
          </div>
        ))}
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/gif,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          e.target.value = ''
          upload(files)
        }}
      />
      <input
        ref={replaceRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []).slice(0, 1)
          e.target.value = ''
          upload(files, replaceId.current)
        }}
      />
      <div className="ab-flex" style={{ padding: '4px 0 18px', gap: 12, flexWrap: 'wrap' }}>
        <Btn
          small
          disabled={!saved || !!busy || images.length >= maxImages}
          onClick={() => fileRef.current?.click()}
        >
          {busy === 'upload' ? '上传中…' : '添加人设图'}
        </Btn>
        <span className="ab-muted ab-small">{`${images.length} / ${maxImages} 张 · ${images.filter((image) => image.reference !== false).length} 张已开启生图参考`}</span>
      </div>
      <Row label="外貌解析模型" hint="仅用于读取人设图，生成外貌描述。">
        <Select
          ariaLabel="外貌解析模型"
          value={modelKey}
          options={options}
          onChange={(value) => {
            userRevision.current++
            const [provider, ...rest] = String(value).split('::')
            setDraft((previous) =>
              setPath(previous, 'personaLook.visionModel', {
                provider: value ? provider : '',
                model: value ? rest.join('::') : '',
              }),
            )
          }}
        />
      </Row>
      <div className="ab-muted ab-small" style={{ margin: '0 0 14px', lineHeight: 1.7 }}>
        <div>点击「从人设图生成描述」时，才会把全部人设图发送给这个模型。需要支持看图的模型。</div>
        <div>
          这项选择只影响外貌解析，不会更换聊天模型或生图模型。所有人格共用此设置；更换后先点页面底部「保存设置」。
        </div>
      </div>
      {models === null ? <p className="ab-muted ab-small">正在读取模型列表…</p> : null}
      {modelError ? (
        <div className="ab-flex">
          <span className="ab-muted ab-small">{modelError}</span>
          <Btn small onClick={loadModels}>
            重试模型列表
          </Btn>
        </div>
      ) : null}
      <Row
        label="外貌描述"
        hint="最多 2000 字，可直接手写或修改生成结果。点击「保存人格」后，她在聊天和画自己时会采用这段外貌设定。"
      >
        <textarea
          className="ab-textarea"
          value={edit.appearance || ''}
          maxLength={2000}
          onChange={(e) => {
            userRevision.current++
            patch({ appearance: e.target.value, appearanceSource: 'manual', appearanceDirty: true })
          }}
        />
      </Row>
      <div className="ab-flex" style={{ padding: '14px 0 4px', gap: 12, flexWrap: 'wrap' }}>
        <Btn small disabled={!saved || !look.hasImage || !!busy || modelDirty} onClick={describe}>
          {busy === 'describe' ? '正在生成描述…' : '从人设图生成描述'}
        </Btn>
        <span className="ab-muted ab-small">
          {modelDirty
            ? '外貌解析模型已更换，请先点页面底部「保存设置」。'
            : look.stale
              ? '图片已更新，可重新生成描述，也可手动修改后保存人格。'
              : edit.appearanceDirty
                ? '描述尚未保存，请确认后点「保存人格」。'
                : '生成结果先填入文本框，确认后点「保存人格」才生效。'}
        </span>
      </div>
    </div>
  )
}

function Persona({ st, toast, reload, reloadAccounts: refreshConfig = reload, draft, setDraft }) {
  const [list, setList] = useState(() => (Array.isArray(st.personas) ? st.personas : []))
  const [showBindings, setShowBindings] = useState(false)
  const [current, setCurrent] = useState(st.config.persona.current)
  const [switching, setSwitching] = useState(false)
  useEffect(() => {
    if (Array.isArray(st.personas) && st.personas.length) {
      setList(st.personas)
    }
  }, [st.personas])
  useEffect(() => {
    if (st.config?.persona?.current) setCurrent(st.config.persona.current)
  }, [st.config?.persona?.current])
  const chooseDefault = async (id) => {
    if (switching || id === current) return
    setSwitching(true)
    try {
      const result = await post('/persona/use', { id })
      if (!result.ok) return toast(result.message || '默认人格切换失败', 'err')
      setCurrent(result.current)
      await refreshConfig()
      toast('已切换默认人格', 'ok')
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setSwitching(false)
    }
  }

  const [sel, setSel] = useState(() => {
    try {
      return localStorage.getItem('aurabot.persona.sel') || st.config.persona.current
    } catch (e) {
      return st.config.persona.current
    }
  })
  const [edit, setEdit] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState({})
  const [whole, setWhole] = useState(() => {
    try {
      return localStorage.getItem('aurabot.persona.whole') === '1'
    } catch (e) {
      return false
    }
  })

  const [restore, setRestore] = useState(null)
  const [look, setLook] = useState({})
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [importError, setImportError] = useState('')
  const loadSeq = useRef(0)
  const revision = useRef(0)
  const skipLoadRef = useRef(false)
  const importInputRef = useRef(null)
  const editRef = useRef(edit)
  editRef.current = edit
  useEffect(
    () => () => {
      loadSeq.current++
      revision.current++
    },
    [],
  )
  useEffect(() => {
    if (String(sel || '').startsWith('__draft__:')) return
    try {
      localStorage.setItem('aurabot.persona.sel', sel)
    } catch (e) {}
  }, [sel])
  const load = async (id) => {
    const targetId = String(id || '').trim()
    if (!targetId) return
    const token = ++loadSeq.current
    setLoadError('')
    setImportError('')
    const r = await get('/persona/get?id=' + encodeURIComponent(targetId))
    if (token !== loadSeq.current) return
    if (!r.ok) {
      const latest = await get('/personas').catch(() => null)
      if (token !== loadSeq.current) return
      if (latest?.ok && Array.isArray(latest.list) && latest.list.length) {
        setList(latest.list)
        if (latest.current) setCurrent(latest.current)
        if (!latest.list.some((p) => p.id === targetId)) {
          const fallbackId = latest.list.some((p) => p.id === latest.current)
            ? latest.current
            : latest.list[0].id
          if (fallbackId && fallbackId !== targetId) {
            setSel(fallbackId)
            return
          }
        }
      }
      setLoadError(r.message || '人格读取失败')
      return
    }
    const server = {
      id: r.persona.id,
      name: r.persona.name,
      description: r.persona.description || '',
      tags: (r.persona.tags || []).join('，'),
      wakeWords: (r.persona.wakeWords || []).join('，'),
      interests: (r.persona.interests || []).join('\n'),
      referenceImages: Array.isArray(r.persona.referenceImages) ? r.persona.referenceImages : [],
      minRecentMessages: r.persona.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
      activeWindowSec: r.persona.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
      secs: splitPersona(r.persona.body),
      supplement: r.persona.supplement || '',
      appearance: r.look?.appearance || '',
      appearanceSource: r.look?.source || 'manual',
      appearanceDirty: false,
      isNew: false,
    }
    let localDraft = null
    try {
      const raw = localStorage.getItem(personaDraftKey(id))
      if (raw) {
        const d = JSON.parse(raw)
        if (
          d &&
          d.id === id &&
          typeof d.body === 'string' &&
          (d.body !== r.persona.body ||
            d.name !== server.name ||
            (d.description !== undefined && d.description !== server.description) ||
            d.tags !== server.tags ||
            (d.wakeWords !== undefined && d.wakeWords !== server.wakeWords) ||
            (d.interests !== undefined && d.interests !== server.interests) ||
            (d.minRecentMessages !== undefined &&
              d.minRecentMessages !== server.minRecentMessages) ||
            (d.activeWindowSec !== undefined && d.activeWindowSec !== server.activeWindowSec) ||
            (typeof d.supplement === 'string' && d.supplement !== server.supplement) ||
            (typeof d.appearance === 'string' && d.appearance !== server.appearance))
        )
          localDraft = d
      }
    } catch (e) {}
    revision.current++
    setEdit(server)
    setLook(r.look || {})
    setDirty(false)
    setRestore(localDraft)
    setPending({})
  }
  useEffect(() => {
    if (skipLoadRef.current || String(sel || '').startsWith('__draft__:')) {
      skipLoadRef.current = false
      return
    }
    load(sel)
    return () => {
      loadSeq.current++
    }
  }, [sel])

  useEffect(() => {
    if (!edit || !dirty || edit.isNew) return
    try {
      localStorage.setItem(
        personaDraftKey(edit.id),
        JSON.stringify({
          id: edit.id,
          name: edit.name,
          tags: edit.tags,
          wakeWords: edit.wakeWords,
          interests: edit.interests,
          minRecentMessages: edit.minRecentMessages,
          activeWindowSec: edit.activeWindowSec,
          description: edit.description,
          body: joinPersona(edit.secs),
          supplement: edit.supplement || '',
          appearance: edit.appearance,
          appearanceSource: edit.appearanceSource,
          at: Date.now(),
        }),
      )
    } catch (e) {}
  }, [edit, dirty])
  const restoreDraft = () => {
    if (!restore) return
    revision.current++
    setEdit({
      ...edit,
      name: restore.name ?? edit.name,
      description: restore.description ?? edit.description,
      tags: restore.tags ?? edit.tags,
      wakeWords: restore.wakeWords ?? edit.wakeWords,
      interests: restore.interests ?? edit.interests,
      minRecentMessages: restore.minRecentMessages ?? edit.minRecentMessages,
      activeWindowSec: restore.activeWindowSec ?? edit.activeWindowSec,
      secs: splitPersona(restore.body),
      supplement: restore.supplement ?? edit.supplement ?? '',
      appearance: restore.appearance ?? edit.appearance,
      appearanceSource: restore.appearanceSource || 'manual',
      appearanceDirty: typeof restore.appearance === 'string',
    })
    setDirty(true)
    setRestore(null)
    toast('已恢复上次的改动（还没保存，确认后点「保存人格」）', 'ok')
  }
  const discardDraft = () => {
    try {
      localStorage.removeItem(personaDraftKey(edit.id))
    } catch (e) {}
    setRestore(null)
    toast('已丢弃上次没保存的改动')
  }
  const refresh = async () => {
    const r = await get('/personas')
    if (r.ok && Array.isArray(r.list)) {
      const nextList = r.list
      setList(nextList)
      if (r.current) setCurrent(r.current)
      if (nextList.length && !String(sel || '').startsWith('__draft__:')) {
        const exists = nextList.some((p) => p.id === sel)
        if (!exists) {
          const fallbackId = nextList.some((p) => p.id === r.current) ? r.current : nextList[0].id
          if (fallbackId) setSel(fallbackId)
        }
      }
      return r
    }
    return r
  }
  useEffect(() => {
    refresh().catch(() => {})
  }, [])
  const retryLoad = async () => {
    const r = await refresh().catch(() => null)
    const nextList = Array.isArray(r?.list) ? r.list : list
    const fallbackId = nextList.some((p) => p.id === sel)
      ? sel
      : nextList.some((p) => p.id === (r?.current || current))
        ? r?.current || current
        : nextList[0]?.id || sel
    if (fallbackId && fallbackId !== sel) {
      setSel(fallbackId)
    } else if (fallbackId) {
      await load(fallbackId)
    }
  }
  const body = edit ? joinPersona(edit.secs) : ''
  const waiting = Object.keys(pending).length
  const trimmedEditId = String(edit?.id || '').trim()
  const idInvalid = Boolean(edit?.isNew && !isValidPersonaId(trimmedEditId))
  const idConflict = Boolean(
    edit?.isNew && trimmedEditId && list.some((p) => p.id === trimmedEditId),
  )
  const save = async () => {
    if (saving) return
    if (edit.isNew) {
      if (!isValidPersonaId(trimmedEditId)) {
        toast('人格 ID 只能使用 1~40 位英文字母、数字、- 或 _', 'err')
        return
      }
      if (list.some((p) => p.id === trimmedEditId)) {
        toast('人格 ID「' + trimmedEditId + '」已存在，请修改后再保存', 'err')
        return
      }
    }
    const rev = revision.current
    const id = edit.isNew ? trimmedEditId : edit.id
    setSaving(true)
    const r = await post('/persona/save', {
      id,
      ...(edit.isNew ? { createOnly: true, sourceHeader: edit.sourceHeader } : {}),
      name: edit.name,
      description: edit.description,
      tags: edit.tags.split(/[,，\s]+/).filter(Boolean),
      wakeWords: normalizePersonaList(edit.wakeWords),
      interests: normalizePersonaList(edit.interests),
      ...(Array.isArray(edit.referenceImages) ? { referenceImages: edit.referenceImages } : {}),
      ...(edit.importedFrom && edit.referenceImages?.length ? { importReferenceImages: true } : {}),
      minRecentMessages: edit.minRecentMessages,
      activeWindowSec: edit.activeWindowSec,
      body,
      supplement: edit.supplement || '',
      ...(edit.appearanceDirty
        ? { appearance: edit.appearance || '', appearanceSource: edit.appearanceSource }
        : {}),
    })
    setSaving(false)
    toast(r.message || (r.ok ? '保存好了' : '没保存成功'), r.ok ? 'ok' : 'err')
    if (r.ok) {
      const savedId = r.persona?.id || id
      if (revision.current === rev) {
        setDirty(false)
        setRestore(null)
        setEdit((previous) => ({
          ...previous,
          id: savedId,
          isNew: false,
          importedFrom: undefined,
          sourceHeader: undefined,
          wakeWords: (r.persona?.wakeWords || []).join('，'),
          interests: (r.persona?.interests || []).join('\n'),
          referenceImages: Array.isArray(r.persona?.referenceImages)
            ? r.persona.referenceImages
            : previous.referenceImages || [],
          minRecentMessages: r.persona?.minRecentMessages ?? previous.minRecentMessages,
          activeWindowSec: r.persona?.activeWindowSec ?? previous.activeWindowSec,
          supplement: r.persona?.supplement ?? previous.supplement ?? '',
          appearanceDirty: false,
        }))
        if (String(sel) !== savedId) {
          skipLoadRef.current = true
          setSel(savedId)
        }
        setLook((previous) => {
          if (!r.look) return previous
          if (r.lookImport?.imported || !previous?.hasImage) return r.look
          return previous.imageHash === r.look.imageHash
            ? { ...previous, stale: r.look.stale }
            : previous
        })
        try {
          localStorage.removeItem(personaDraftKey(savedId))
        } catch (e) {}
      }
      refresh()
    }
  }
  const readFileAsText = (file) => {
    if (typeof file?.text === 'function') return file.text()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('文件读取失败'))
      reader.readAsText(file)
    })
  }
  const handleImportMarkdown = async (event) => {
    const file = event?.target?.files?.[0]
    if (event?.target) event.target.value = ''
    if (!file) return
    let rawText = ''
    try {
      rawText = await readFileAsText(file)
    } catch (error) {
      const msg = '导入失败：' + (error?.message || '无法读取文件')
      setImportError(msg)
      toast(msg, 'err')
      return
    }
    const parsed = parseImportedPersonaMarkdown(file.name || '', rawText)
    if (!parsed.ok || 'error' in parsed) {
      const errMsg = 'error' in parsed ? parsed.error : '导入失败'
      setImportError(errMsg)
      toast(errMsg, 'err')
      return
    }
    setImportError('')
    setShowBindings(false)
    loadSeq.current++
    revision.current++
    skipLoadRef.current = true
    setEdit({
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      tags: parsed.tags.join('，'),
      wakeWords: parsed.wakeWords.join('，'),
      interests: (parsed.interests || []).join('\n'),
      referenceImages: parsed.referenceImages || [],
      minRecentMessages: parsed.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
      activeWindowSec: parsed.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
      appearance: '',
      appearanceSource: 'manual',
      appearanceDirty: false,
      secs: splitPersona(parsed.body),
      supplement: '',
      isNew: true,
      importedFrom: file.name || 'Markdown',
      sourceHeader: parsed.sourceHeader,
    })
    setLook({})
    setRestore(null)
    setSel('__draft__:' + Date.now())
    setDirty(true)
    setPending({})
    if (list.some((p) => p.id === parsed.id)) {
      toast('已导入内容，但人格 ID「' + parsed.id + '」已存在，请修改人格 ID 后再保存', 'err')
    } else {
      toast('已导入 Markdown 到编辑器，确认后点「保存人格」', 'ok')
    }
  }
  const patch = (p) => {
    revision.current++
    setEdit((previous) => ({ ...previous, ...p }))
    setDirty(true)
  }
  const setSecs = (secs) => patch({ secs })
  const updSec = (k, p) => setSecs(edit.secs.map((s) => (s.k === k ? { ...s, ...p } : s)))
  const moveSec = (i, d) => {
    const n = edit.secs.slice()
    const [x] = n.splice(i, 1)
    n.splice(i + d, 0, x)
    setSecs(n)
  }
  const delSec = async (s) => {
    if (s.text.trim() && !(await confirmAction('删掉「' + (s.title || '未命名') + '」这一节？')))
      return
    setSecs(edit.secs.filter((x) => x.k !== s.k))
  }
  const addSec = (title) => setSecs([...edit.secs, psec(title, '')])
  const polish = async (s) => {
    const r = await post('/persona/polish', {
      name: edit.name,
      title: s.title === null ? '' : s.title,
      text: s.text,
      others: edit.secs
        .filter((x) => x.k !== s.k)
        .map((x) => (x.title === null ? '开场' : x.title)),
    })
    if (!r.ok) {
      toast(r.message || '润色没成功', 'err')
      return
    }
    if (!s.text.trim()) {
      updSec(s.k, { text: r.text })
      toast('写好了，不满意就接着改', 'ok')
      return
    }
    setPending({ ...pending, [s.k]: { text: r.text, view: 'new' } })
  }
  const pick = (s, view) => {
    const next = { ...pending }
    delete next[s.k]
    setPending(next)
    if (view === 'new') updSec(s.k, { text: pending[s.k].text })
  }
  const flip = (s) =>
    setPending({
      ...pending,
      [s.k]: { ...pending[s.k], view: pending[s.k].view === 'new' ? 'old' : 'new' },
    })
  const setMode = (w) => {
    if (w && waiting) {
      toast('先把 AI 润色的那几节选定一版', 'err')
      return
    }
    setWhole(w)
    try {
      localStorage.setItem('aurabot.persona.whole', w ? '1' : '0')
    } catch (e) {}
  }
  const titles = edit ? edit.secs.map((s) => s.title) : []
  const personaLabel = (p) =>
    list.some((other) => other.id !== p.id && other.name === p.name) ? `${p.name}（${p.id}）` : p.name
  const suggest = PSEC_SUGGEST.filter((t) => !titles.includes(t))
  return (
    <div className="ab-persona">
      <style>{styles}</style>
      <div className="ab-plist">
        <label className="ab-label">
          <b>默认人格</b>
          <Select
            ariaLabel="默认人格"
            value={current}
            disabled={switching}
            width="100%"
            options={list.map((p) => ({ value: p.id, label: personaLabel(p) }))}
            onChange={chooseDefault}
          />
        </label>
        <button
          type="button"
          className={cx('ab-pitem', showBindings && 'on')}
          aria-pressed={showBindings}
          onClick={() => setShowBindings(true)}
        >
          配置机器人实例的人格卡
        </button>
        {list.map((p) => (
          <button
            key={p.id}
            type="button"
            className={cx('ab-pitem', !showBindings && sel === p.id && 'on')}
            onClick={() => {
              setShowBindings(false)
              if (p.id === sel) return
              loadSeq.current++
              revision.current++
              setEdit(null)
              setSel(p.id)
            }}
          >
            <div className="nm">
              {personaLabel(p)}
              {p.id === current ? <span className="ab-badge">默认</span> : null}
            </div>
            <div className="tg">{(p.tags || []).join(' · ') || p.id + ' · ' + p.chars + ' 字'}</div>
          </button>
        ))}
        <Btn
          kind="ghost"
          onClick={() => {
            setShowBindings(false)
            setImportError('')
            const id = 'persona-' + Date.now().toString(36)
            loadSeq.current++
            revision.current++
            skipLoadRef.current = true
            setEdit({
              id,
              name: '新人格',
              description: '',
              tags: '',
              wakeWords: '',
              interests: '',
              minRecentMessages: DEFAULT_GROUP_POLICY.minRecentMessages,
              activeWindowSec: DEFAULT_GROUP_POLICY.activeWindowSec,
              appearance: '',
              appearanceSource: 'manual',
              appearanceDirty: false,
              secs: splitPersona('你是……\n\n【打字习惯】\n- 短句、口语，一次只说一两句。'),
              supplement: '',
              isNew: true,
            })
            setLook({})
            setRestore(null)
            setSel('__draft__:' + Date.now())
            setDirty(true)
            setPending({})
          }}
        >
          ＋ 新建人格
        </Btn>
        <Btn kind="ghost" onClick={() => importInputRef.current?.click?.()}>
          导入 Markdown
        </Btn>
        <Btn
          kind="ghost"
          onClick={() => post('/personas/open').then((r) => toast(r.message, r.ok ? 'ok' : 'err'))}
        >
          打开人格卡文件夹目录
        </Btn>
        <input
          ref={importInputRef}
          type="file"
          accept=".md,.markdown,text/markdown"
          aria-label="导入 Markdown 人格卡"
          style={{ display: 'none' }}
          onChange={handleImportMarkdown}
        />
      </div>
      {showBindings ? (
        <PersonaBindings
          key="bindings"
          st={{ ...st, personas: list }}
          toast={toast}
          reload={refreshConfig}
        />
      ) : edit ? (
        <Card
          title="编辑人格"
          desc="正文支持 ${date}、${time}、${timezone} 和 ${weekday}，每轮对话按宿主本地时间展开。编辑后请保存，离开页面会保留草稿。"
          right={
            <div className="ab-flex">
              {!edit.isNew && edit.id !== current ? (
                <Btn
                  small
                  kind="danger"
                  onClick={async () => {
                    if (!(await confirmAction('确认删除这个人格？机器人的记忆和会话记录都会保留。'))) return
                    const r = await post('/persona/delete', { id: edit.id })
                    if (r.ok) {
                      try {
                        localStorage.removeItem(personaDraftKey(edit.id))
                      } catch (e) {}
                      setList(r.list)
                      setSel(current)
                    } else toast(r.message)
                  }}
                >
                  删除
                </Btn>
              ) : null}
            </div>
          }
        >
          {importError ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              {importError}
            </div>
          ) : null}
          {edit.importedFrom ? (
            <div className="ab-note ab-persona-import-msg" role="status">
              {'已从「' + edit.importedFrom + '」导入为新人格，确认信息无误后点击「保存人格」。'}
            </div>
          ) : null}
          {idConflict ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              {'人格 ID「' + trimmedEditId + '」已存在，请修改人格 ID 后再保存，不会覆盖现有人格。'}
            </div>
          ) : idInvalid ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              人格 ID 只能使用 1~40 位英文字母、数字、- 或 _，且不能为系统保留名。
            </div>
          ) : null}
          {restore ? (
            <div
              className="ab-flex"
              style={{
                marginTop: 12,
                padding: '8px 10px',
                border: '1px solid #4a4a55',
                borderRadius: 8,
                background: 'rgba(255,255,255,.04)',
              }}
            >
              <span className="ab-small">
                {'发现上次没保存的人格改动（' +
                  String(restore.body || '').length +
                  ' 字' +
                  (restore.at ? '，' + new Date(restore.at).toLocaleString() : '') +
                  '）。要恢复吗？'}
              </span>
              <div className="ab-spacer" />
              <Btn small kind="primary" onClick={restoreDraft}>
                恢复
              </Btn>
              <Btn small kind="ghost" onClick={discardDraft}>
                丢弃
              </Btn>
            </div>
          ) : null}
          {edit.isNew ? (
            <Row label="人格 ID" hint="新建或导入的人格 ID，仅支持英文字母、数字、- 和 _">
              <input
                className="ab-input"
                aria-label="人格 ID"
                value={edit.id}
                onChange={(e) => patch({ id: e.target.value })}
              />
            </Row>
          ) : null}
          <Row label="名字">
            <input
              className="ab-input"
              value={edit.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Row>
          <Row label="人格简介">
            <input
              className="ab-input"
              maxLength={240}
              value={edit.description || ''}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </Row>
          <Row label="标签" hint="用逗号隔开">
            <input
              className="ab-input"
              value={edit.tags}
              onChange={(e) => patch({ tags: e.target.value })}
            />
          </Row>
          <Row
            label="唤醒词"
            hint="用逗号隔开，群聊里叫到这些词会唤醒当前人格；留空则仅通过 @ 或引用唤醒"
          >
            <input
              className="ab-input"
              placeholder="例如：大肥鱼，肥鱼，鱼鱼"
              value={edit.wakeWords || ''}
              onChange={(e) => patch({ wakeWords: e.target.value })}
            />
          </Row>
          <Row
            label="ta感兴趣的话题"
            hint="每行一个。回复时会读到这些兴趣，用作人格表达的素材。"
          >
            <textarea
              className="ab-textarea"
              aria-label="ta感兴趣的话题"
              rows={3}
              placeholder={'白米饭\n游戏\n追剧'}
              value={edit.interests || ''}
              onChange={(e) => patch({ interests: e.target.value })}
            />
          </Row>
          <Row label="一般闲聊的查看频率" hint="最近这段时间里，群聊达到所设消息数时，可以看看是否有话可接">
            <span className="ab-quantity">
              <input
                className="ab-input sm"
                type="number"
                min={0}
                aria-label="群冷清最少消息数"
                value={edit.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages}
                onChange={(e) =>
                  patch({ minRecentMessages: Math.max(0, Math.round(Number(e.target.value) || 0)) })
                }
              />
              条
            </span>
            <span aria-hidden>/</span>
            <span className="ab-quantity">
              <input
                className="ab-input sm"
                type="number"
                min={30}
                aria-label="群活跃度统计窗口秒数"
                value={edit.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec}
                onChange={(e) =>
                  patch({ activeWindowSec: Math.max(30, Math.round(Number(e.target.value) || 30)) })
                }
              />
              秒
            </span>
          </Row>
          <PersonaLook
            key={edit.id}
            edit={edit}
            patch={patch}
            look={look}
            setLook={setLook}
            saved={!edit.isNew && list.some((p) => p.id === edit.id)}
            st={st}
            draft={draft}
            setDraft={setDraft}
            toast={toast}
          />
          <div className="ab-flex" style={{ marginTop: 14 }}>
            <Seg
              value={whole ? 'whole' : 'secs'}
              onChange={(v) => setMode(v === 'whole')}
              options={[
                { value: 'secs', label: '分节' },
                { value: 'whole', label: '整段' },
              ]}
            />
            <div className="ab-spacer" />
            <span className="ab-muted ab-small">
              {edit.secs.length - 1 + ' 节 · ' + body.length + ' 字'}
            </span>
          </div>
          {whole ? (
            <textarea
              className="ab-textarea"
              style={{ minHeight: 380, marginTop: 12 }}
              value={body}
              onChange={(e) => setSecs(splitPersona(e.target.value))}
            />
          ) : (
            <div className="ab-psecs">
              {edit.secs.map((s, i) => (
                <PersonaSection
                  key={s.k}
                  sec={s}
                  lead={s.title === null}
                  first={i <= 1}
                  last={i === edit.secs.length - 1}
                  pending={pending[s.k]}
                  onChange={(p) => updSec(s.k, p)}
                  onMove={(d) => moveSec(i, d)}
                  onDelete={() => delSec(s)}
                  onPolish={() => polish(s)}
                  onPick={(v) => pick(s, v)}
                  onFlip={() => flip(s)}
                />
              ))}
              <div className="ab-psec-add">
                <span className="ab-muted ab-small">加一节：</span>
                {suggest.map((t) => (
                  <button key={t} type="button" className="ab-chip" onClick={() => addSec(t)}>
                    {t}
                  </button>
                ))}
                <button type="button" className="ab-chip solid" onClick={() => addSec('')}>
                  ＋ 自己起名
                </button>
              </div>
            </div>
          )}
          <div
            style={{
              marginTop: 18,
              paddingTop: 14,
              borderTop: '1px solid var(--ab-border, rgba(127, 127, 127, 0.2))',
            }}
          >
            <div className="ab-flex" style={{ alignItems: 'baseline', marginBottom: 6 }}>
              <strong style={{ fontSize: 14 }}>人格补全</strong>
              <div className="ab-spacer" />
              <span className="ab-muted ab-small">
                {(edit.supplement || '').length + ' / 12000 字'}
              </span>
            </div>
            <p className="ab-muted ab-small" style={{ margin: '0 0 8px' }}>
              这里编辑整张人格卡通用的补全。主人或权限等级 ≥ 4 的发言者也能在聊天中直接教学。
              明确说「只在这个群」的约定随当前群生效。
            </p>
            <textarea
              className="ab-textarea"
              style={{ minHeight: 140 }}
              placeholder="例如：熟人拿我开玩笑时，我可以笑着回敬一句。"
              value={edit.supplement || ''}
              onChange={(e) => patch({ supplement: e.target.value })}
            />
          </div>
          <div className="ab-flex" style={{ marginTop: 14 }}>
            {waiting ? (
              <span className="ab-muted ab-small">
                {'还有 ' + waiting + ' 节 AI 润色没选定，选好再保存'}
              </span>
            ) : null}
            <div className="ab-spacer" />
            <Btn
              kind="primary"
              disabled={!dirty || !!waiting || saving || idConflict || idInvalid}
              onClick={save}
            >
              {saving ? '保存中…' : dirty ? '保存人格' : '已保存'}
            </Btn>
          </div>
        </Card>
      ) : (
        <Card>
          {loadError ? (
            <div>
              <p className="ab-muted">{loadError}</p>
              <Btn onClick={retryLoad}>重试加载人格</Btn>
            </div>
          ) : (
            <Empty icon="⏳" text="加载中…" />
          )}
        </Card>
      )}
    </div>
  )
}

function NoticeWorkspaces({ toast }) {
  const [info, setInfo] = useState(null)
  const load = async () => {
    try {
      setInfo(await get('/notice/state'))
    } catch (e) {
      setInfo({ ok: false, workspaces: [] })
    }
  }
  useEffect(() => {
    load()
  }, [])
  const toggle = async (kind, workspace, value) => {
    try {
      await post('/notice/toggle', { kind, workspace, value })
      await load()
    } catch (e) {
      toast(e.message, 'err')
    }
  }
  const list = info?.workspaces || []
  const rows = list.map((w) => (
    <Row key={w.path} label={w.name} hint={w.path + (w.sessions ? ` · ${w.sessions} 个会话` : '')}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <span className="ab-small ab-muted">审批</span>
        <Switch on={w.approval} onChange={(v) => toggle('approval', w.path, v)} />
        <span className="ab-small ab-muted">提问</span>
        <Switch on={w.question} onChange={(v) => toggle('question', w.path, v)} />
      </div>
    </Row>
  ))
  return (
    <Card
      title="按工作区上报"
      desc="哪个工作区的活卡在授权或提问上，就把那条消息私聊发给主人。只通知，不代答；改动立即生效。"
    >
      {list.length === 0 ? (
        <div className="ab-muted ab-small">
          {info ? '这个 DSH 里还没登记过工作区。' : '读取中…'}
        </div>
      ) : (
        rows
      )}
    </Card>
  )
}

export {
  PSEC_HEAD,
  PSEC_SUGGEST,
  PSEC_COLORS,
  psecSeq,
  psec,
  splitPersona,
  joinPersona,
  autoRows,
  PersonaSection,
  AiButton,
  personaDraftKey,
  PersonaImageSettings,
  PersonaLook,
  Persona,
  NoticeWorkspaces,
}
