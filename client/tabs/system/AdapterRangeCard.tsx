import React, { useEffect, useState } from '../../core/ui/react.ts'
import { Card, Select, Switch } from '../../core/ui/ui.ts'
import { overlap, type AdapterRange } from '../../../src/core/bot/adapter-range.ts'

function parseChannels(value: string) {
  return [...new Set(value.split(/[\n,，]/).map(s => s.trim()).filter(Boolean))]
}

export function AdapterRangeCard({ instance, connections, ranges, onChange }) {
  const range: AdapterRange = ranges[instance] || { mode: 'all', channels: [], private: true }
  const [text, setText] = useState(range.channels.join('\n'))
  const normalized = range.channels.join('\n')
  useEffect(() => {
    setText(value => parseChannels(value).join('\n') === normalized ? value : normalized)
  }, [instance, normalized])
  const key = (row) => row.instanceId || row.instance || row.id
  const current = connections.find(row => key(row) === instance)
  const conflict = current?.selfId && connections.some(row => key(row) !== instance &&
    row.platform === current.platform && row.selfId === current.selfId && overlap(range, ranges[key(row)]))
  const update = (patch: Partial<AdapterRange>) => onChange(instance, { ...range, ...patch })
  return (
    <Card title="适配器范围过滤" desc="仅处理选定范围的消息和通知。主动发送同样受限，私聊单独控制。">
      <div className="ab-grid">
        <Select ariaLabel="频道过滤模式" value={range.mode} options={[
          { value: 'all', label: '不限频道' },
          { value: 'allow', label: '仅允许指定频道' },
          { value: 'exclude', label: '排除指定频道' },
        ]} onChange={(mode) => {
          if (mode === 'all' || mode === 'allow' || mode === 'exclude') update({ mode })
        }} />
        {range.mode !== 'all' && <label>频道 ID（QQ 请填群号，每行一个）
          <textarea className="ab-input" rows={3} style={{ height: 'auto', width: '100%' }}
            value={text} onChange={e => {
              const value = e.target.value
              setText(value)
              update({ channels: parseChannels(value) })
            }} />
        </label>}
        {range.mode === 'allow' && !range.channels.length && <small>允许列表为空，所有群聊和频道都将被过滤。</small>}
        <div>接收和发送私聊消息 <Switch title="允许私聊" on={range.private} onChange={v => update({ private: v })} /></div>
        {conflict && <small role="status">同一账号的其他实例也能接收部分相同消息，可能重复回复。请检查频道范围和私聊开关。</small>}
      </div>
    </Card>
  )
}
