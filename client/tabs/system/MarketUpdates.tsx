import React, { useRef, useState } from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'

export function MarketUpdates({ items, progress, onClose, onUpdated }) {
  const modal = useRef(null)
  const submitted = useRef(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState(null)
  React.useLayoutEffect(() => {
    const dialog = modal.current
    dialog.showModal()
    return () => dialog.close()
  }, [])

  async function update() {
    if (submitted.current) return
    submitted.current = true
    setRunning(true)
    try {
      const response = await post('/modules/community/update-many', {
        items: items.map(({ id, installed, version, artifact }) => ({ id, from: installed, to: version, sha256: artifact?.sha256 })),
      })
      setResult(response)
      await onUpdated()
    } finally {
      setRunning(false)
    }
  }

  const results = new Map<string, { ok: boolean; message?: string }>(
    (result?.results || []).map((row) => [row.id, row]),
  )
  return (
    <dialog
      ref={modal}
      aria-labelledby="market-update-title"
      className="ab-dialog ab-market-updates"
      onCancel={(event) => {
        event.preventDefault()
        if (!running) onClose()
      }}
    >
      <h3 id="market-update-title">{result ? '更新结果' : '请确认下面的更新列表'}</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">插件</th>
            <th scope="col">旧版本</th>
            <th aria-label="更新至"></th>
            <th scope="col">新版本</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const row = results.get(item.id)
            return (
              <tr key={item.id}>
                <th scope="row">
                  {item.name}
                  <small>{item.id}</small>
                  {row && (
                    <small className={row.ok ? '' : 'ab-update-error'}>
                      {row.ok ? '已更新' : row.message}
                    </small>
                  )}
                </th>
                <td>{item.installed}</td>
                <td aria-hidden="true">→</td>
                <td>{item.version}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div role="status">
        {result?.message ||
          (running && (progress ? '正在更新「' + progress.name + '」…' : '正在更新…'))}
      </div>
      <div className="ab-dialog-actions">
        <button type="button" autoFocus className="ab-btn" disabled={running} onClick={onClose}>
          {result ? '关闭' : '取消'}
        </button>
        {!result && (
          <button type="button" className="ab-btn primary" disabled={running} onClick={update}>
            {running ? '更新中…' : '确认更新（' + items.length + '）'}
          </button>
        )}
      </div>
    </dialog>
  )
}
