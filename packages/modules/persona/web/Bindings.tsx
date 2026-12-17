import React from '../../../../client/core/ui/react.ts'
import { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { accountName } from '../../../../client/core/ui/bot-account.ts'
import { Card, Select } from '../../../../client/core/ui/ui.ts'
import { post } from '../../../../client/core/api/api.ts'
import { bindingKey } from '../../../../src/persona/bindings.ts'

const targetLabel = (scope) => [scope.platform, scope.botId].join(' / ')

export function PersonaBindings({ st, toast, reload }) {
  const editor = useRef(null)
  useEffect(() => {
    if (window.matchMedia('(max-width: 760px)').matches) editor.current?.focus()
  }, [])
  const cards = st.personas || []
  const config = st.config.persona
  const bindings = config.bindings || []
  const [selected, select] = useState(config.current || cards[0]?.id || '')
  const [platform, setPlatform] = useState('')
  const [botId, setBot] = useState('')
  const [busy, setBusy] = useState(false)
  const connections = st.connections || []
  const platforms = [
    ...new Set<string>([...connections, ...bindings].map((row) => row.platform).filter(Boolean)),
  ]
  const chosenPlatform = platform || platforms[0] || ''
  const bots = connections.filter((row) => row.platform === chosenPlatform && row.id)
  const bind = async (scope, persona) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await post('/persona/bind', { ...scope, persona })
      if (!result.ok) return toast(result.message || '保存绑定失败', 'err')
      await reload()
      toast(persona ? '人格绑定已保存' : '已解除绑定', 'ok')
    } catch (error) {
      toast(error.message || '保存绑定失败', 'err')
    } finally {
      setBusy(false)
    }
  }
  const scope = { platform: chosenPlatform, botId }
  const fieldsReady = bots.some((row) => row.id === botId)
  return (
    <section ref={editor} tabIndex={-1} aria-label="配置机器人实例的人格卡" className="ab-grid">
      <Card
        title="配置机器人实例的人格卡"
        desc="一个适配器实例统一使用一张角色卡。要在不同群扮演不同角色，可以新建实例并分别设置频道范围。"
      >
        <form
          className="ab-binding-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (fieldsReady && selected) bind(scope, selected)
          }}
        >
          <label>
            平台
            <Select
              ariaLabel="平台"
              value={chosenPlatform}
              options={
                platforms.length
                  ? platforms.map((p) => ({ value: p, label: p }))
                  : [{ value: '', label: '请先接入机器人' }]
              }
              onChange={(value) => {
                setPlatform(value)
                setBot('')
              }}
            />
          </label>
          <label>
            机器人
            <Select
              ariaLabel="机器人"
              value={botId}
              options={[
                { value: '', label: '请选择实例' },
                ...bots.map((row) => ({ value: row.id, label: accountName(row, bots) })),
              ]}
              onChange={(value) => {
                setBot(value)
              }}
            />
          </label>
          <label>
            角色卡
            <Select
              ariaLabel="角色卡"
              value={selected}
              options={cards.map((card) => ({ value: card.id, label: card.name }))}
              onChange={select}
            />
          </label>
          <button
            type="submit"
            className="ab-btn primary"
            disabled={busy || !fieldsReady || !selected}
          >
            保存绑定
          </button>
        </form>
      </Card>
      {bindings.length > 0 && (
        <Card title="已绑定的实例">
          {bindings.map((row) => (
            <div key={bindingKey(row)} className="ab-list-row">
              <div className="ab-list-main">
                <b>{cards.find((card) => card.id === row.persona)?.name || row.persona}</b>
                <small>{targetLabel(row)}</small>
              </div>
              <button
                type="button"
                className="ab-btn sm"
                disabled={busy}
                onClick={() => bind(row, null)}
              >
                解除绑定
              </button>
            </div>
          ))}
        </Card>
      )}
    </section>
  )
}
