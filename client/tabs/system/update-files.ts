import { post } from '../../core/api/api.ts'

export async function updateFiles(path, items, toast, progress) {
  const errors = []
  for (const [i, item] of items.entries()) {
    progress(`正在更新 ${i + 1}/${items.length}`)
    try {
      const result = await post(path, {
        id: item.id,
        sha256: item.sha256,
        from: item.installedSha256,
      })
      if (!result.ok) throw Error(result.message || '更新失败')
    } catch (e) {
      errors.push(item.name + ' ' + e.message)
    }
  }
  toast(
    `已更新 ${items.length - errors.length}/${items.length}` +
      (errors.length ? ' · ' + errors.join('、') : ''),
    errors.length ? 'err' : 'ok',
  )
}
