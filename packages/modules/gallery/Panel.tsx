import React, { useEffect, useRef, useState } from '../../../client/core/ui/react.ts'
import { API, get } from '../../../client/core/api/api.ts'
import { Btn, Card, Select } from '../../../client/core/ui/ui.ts'

export function GalleryPanel({ toast }) {
  const [persona, setPersona] = useState('')
  const [category, setCategory] = useState('')
  const [data, setData] = useState(null)
  const [item, setItem] = useState(null)
  const [busy, setBusy] = useState(false)
  const dialog = useRef(null)
  const request = useRef(0)
  async function load(offset = 0) {
    const n = ++request.current
    setBusy(true)
    try {
      const result = await get(
        '/gallery/library?' + new URLSearchParams({ persona, category, offset: String(offset) }),
      )
      if (request.current !== n) return
      if (!result.ok) return toast(result.message, 'err')
      setData({ ...result, items: offset ? [...data.items, ...result.items] : result.items })
    } catch (e) {
      toast(e.message, 'err')
    } finally {
      if (request.current === n) setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    return () => {
      request.current++
    }
  }, [persona, category])
  useEffect(() => {
    if (!item) return
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [item])
  const url = (row) =>
    API +
    '/gallery/image?' +
    new URLSearchParams({ persona: data.id, id: row.id, category: row.category })
  return (
    <Card
      title="人格图库"
      right={
        <Btn small disabled={busy} onClick={() => load()}>
          刷新
        </Btn>
      }
    >
      {data && (
        <>
          <Select
            ariaLabel="图库所属人格"
            value={data.id}
            options={data.personas.map((p) => ({ value: p.id, label: p.name || p.id }))}
            onChange={(id) => {
              setCategory('')
              setPersona(id)
            }}
          />
          <div className="ab-flex" style={{ flexWrap: 'wrap', margin: '14px 0' }}>
            {[{ name: '', count: data.total }, ...data.categories].map((c) => (
              <Btn
                key={c.name}
                small
                kind={category === c.name ? 'primary' : 'ghost'}
                onClick={() => setCategory(c.name)}
              >
                {c.name || '全部'} · {c.count}
              </Btn>
            ))}
          </div>
          <div
            className="ab-stickers"
            style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(min(130px,100%),1fr))' }}
          >
            {data.items.map((row, i) => (
              <button
                key={row.category + '/' + row.id + '/' + i}
                type="button"
                className="ab-sticker"
                style={{ cursor: 'pointer', minWidth: 0 }}
                onClick={() => setItem(row)}
              >
                <img loading="lazy" src={url(row)} alt={row.name} />
                <span className="nm" style={{ overflowWrap: 'anywhere' }}>
                  {row.name}
                </span>
              </button>
            ))}
          </div>
          {!data.matched && !busy && <p className="ab-muted">这里还没有图片。</p>}
          {data.matched > data.items.length && (
            <Btn disabled={busy} onClick={() => load(data.items.length)}>
              加载更多（{data.items.length}/{data.matched}）
            </Btn>
          )}
          {item && (
            <dialog
              ref={dialog}
              className="ab-dialog"
              aria-label="图片详情"
              onCancel={() => setItem(null)}
              style={{
                width: 'min(620px,92vw)',
                maxHeight: '90dvh',
                overflow: 'auto',
                overflowWrap: 'anywhere',
              }}
            >
              <img
                src={url(item)}
                style={{ width: '100%', maxHeight: '56dvh', objectFit: 'contain' }}
                alt={item.name}
              />
              <h3>{item.name}</h3>
              <p>
                {item.category} · {item.width} × {item.height}
              </p>
              <p>{item.tags?.join(' · ')}</p>
              <p>{item.note}</p>
              <Btn onClick={() => setItem(null)}>关闭</Btn>
            </dialog>
          )}
        </>
      )}
      {busy && <p>正在读取图库…</p>}
    </Card>
  )
}
