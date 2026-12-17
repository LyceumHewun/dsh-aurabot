import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveShare, downloadBili } from '../../packages/modules/gif-to-grid/bilibili.ts'
import { biliShareUrl } from '../../src/core/message/media/bili-link.ts'

const signal = new AbortController().signal
const id = 'BV1YmPjzFETR'
const bytes = Buffer.from('0000ftypisom')
const cdn = 'https://media.bilivideo.com/abcd.mp4'
const ok = (data) => Response.json({ code: 0, data })

test('B 站短链只展开到可信视频地址，保留分 P 和播放器中的视频编号', async () => {
  let count = 0
  const redirect = (location) => async (url, init) => {
    count++
    assert.equal(url, 'https://b23.tv/abc')
    assert.equal(init.redirect, 'manual')
    return Response.redirect(location)
  }
  assert.deepEqual(
    await resolveShare(
      'b23.tv/abc',
      signal,
      redirect('https://m.bilibili.com/video/' + id + '/?p=2&foo=1'),
    ),
    { id, part: 2 },
  )
  assert.equal(
    biliShareUrl('https://player.bilibili.com/player.html?bvid=' + id + '&p=2'),
    'https://www.bilibili.com/video/' + id + '?p=2',
  )
  assert.equal(
    biliShareUrl('https://www.bilibili.com/video/av123'),
    'https://www.bilibili.com/video/av123',
  )
  await assert.rejects(
    resolveShare('https://b23.tv/abc', signal, redirect('https://example.org/video/' + id)),
  )
  for (const invalid of [
    'file:///foo.mp4',
    'https://b23.tv.evil.invalid/abc',
    'https://bilibili.com@evil.invalid/video/' + id,
    'https://b23.tv:8080/abc',
    id + '?p=0',
  ])
    await assert.rejects(resolveShare(invalid, signal, redirect(cdn)))
  assert.equal(count, 2)
})

test('匹配分 P 的 cid，超限先切换清晰度，只有完整公开 MP4 能进入分镜', async () => {
  const qualities = []
  const request = async (input) => {
    const url = new URL(input)
    assert.equal(url.hostname, 'api.bilibili.com')
    if (url.pathname.endsWith('/view')) return ok({ pages: [{ cid: 10 }, { cid: 20 }] })
    assert.equal(url.searchParams.get('cid'), '20')
    const qn = url.searchParams.get('qn')
    qualities.push(qn)
    return ok({ durl: [{ url: cdn, size: qn === '32' ? 1000 : bytes.length }] })
  }
  const read = async (url, opts) => {
    assert.equal(url, cdn)
    assert.equal(opts.allowLocal, false)
    assert.equal(opts.maxBytes, 100)
    return bytes
  }
  assert.equal(await downloadBili({ id, part: 2 }, 100, signal, request, read), bytes)
  assert.deepEqual(qualities, ['32', '16'])
  await assert.rejects(downloadBili({ id, part: 3 }, 100, signal, request, read), /分 P/)
  for (const play of [
    { is_preview: 1, durl: [{ url: cdn }] },
    { durl: [{ url: cdn }, { url: cdn }] },
    { durl: [{ url: 'https://evil.invalid/video.mp4' }] },
    { durl: [{ url: cdn, size: 1000 }] },
  ]) {
    let requested = false
    await assert.rejects(
      downloadBili(
        { id, part: 1 },
        100,
        signal,
        async (url) => ok(url.includes('/view?') ? { cid: 10 } : play),
        async () => {
          requested = true
          return bytes
        },
      ),
    )
    assert.equal(requested, false)
  }
})
