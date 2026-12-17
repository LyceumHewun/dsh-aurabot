import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { BUILTINS } from '../../packages/index.ts'
import { apply } from '../../packages/modules/gif-to-grid/index.ts'
import {
  computeGridLayout,
  gifBufferToGrid,
  selectMotionKeyframes,
} from '../../packages/modules/gif-to-grid/engine.ts'
import { findFfmpeg } from '../../src/core/runtime/executable.ts'

test('gif-to-grid：静止长段自动合并为 1 帧，高变化动作按时间顺序保留', () => {
  assert.ok(
    BUILTINS.some((item) => item.id === 'gif-to-grid'),
    'gif-to-grid 应注册为内置插件',
  )
  const px = 64 * 64
  const still = Buffer.alloc(30 * px, 120)
  const resStill = selectMotionKeyframes(still, {
    maxFrames: 9,
    changeThreshold: 0.06,
    framePixels: px,
  })
  assert.equal(resStill.totalFrames, 30)
  assert.deepEqual(resStill.indices, [0], '30 帧几乎静止时应只保留 1 帧代表图')

  const dynamic = Buffer.alloc(20 * px, 20)
  for (let i = 0; i < 20; i++) {
    const val = i < 5 ? 20 : i < 10 ? 110 : i < 15 ? 220 : 60
    dynamic.fill(val, i * px, (i + 1) * px)
  }
  const resDyn = selectMotionKeyframes(dynamic, {
    maxFrames: 9,
    changeThreshold: 0.06,
    framePixels: px,
  })
  assert.ok(
    resDyn.indices.length >= 4 && resDyn.indices.length <= 9,
    `应按动作变化抽帧（实际 ${resDyn.indices.length}）`,
  )
  for (let i = 1; i < resDyn.indices.length; i++) {
    assert.ok(resDyn.indices[i] > resDyn.indices[i - 1], '抽帧顺序必须严格按时间递增')
  }
  assert.deepEqual(computeGridLayout(1), { cols: 1, rows: 1 })
  assert.deepEqual(computeGridLayout(2), { cols: 2, rows: 1 })
  assert.deepEqual(computeGridLayout(4), { cols: 2, rows: 2 })
  assert.deepEqual(computeGridLayout(6), { cols: 3, rows: 2 })
  assert.deepEqual(computeGridLayout(9), { cols: 3, rows: 3 })
})

for (const legacy of [false, true]) {
  test('GIF 抽帧与拼图共用同步模式：' + (legacy ? '旧版只回退一次' : '新版不传 vsync'), async () => {
    const calls = []
    const grid = await gifBufferToGrid(Buffer.from('GIF89a'), {
      runFfmpeg: async args => {
        const modern = args.includes('-fps_mode')
        calls.push(modern ? 'new' : 'old')
        assert.notEqual(modern, args.includes('-vsync'))
        const i = args.indexOf(modern ? '-fps_mode' : '-vsync')
        assert.ok(i > args.indexOf('-i'))
        assert.equal(args[i + 1], modern ? 'passthrough' : '0')
        if (legacy && modern) throw Object.assign(new Error('exit 1'), {
          stderr: Buffer.from("Unrecognized option 'fps_mode'.\nError splitting the argument list: Option not found"),
        })
        if (!legacy && !modern) throw Error("Unrecognized option 'vsync'.")
        if (args.at(-1) === 'pipe:1') {
          const stdout = Buffer.concat([Buffer.alloc(4096), Buffer.alloc(4096, 255)])
          return { stdout, stderr: Buffer.alloc(0) }
        }
        assert.match(args[args.indexOf('-vf') + 1], /tile=2x1/)
        writeFileSync(args.at(-1), Buffer.from([0xff, 0xd8]))
        return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
      },
    })
    assert.deepEqual(grid.selectedIndices, [0, 1])
    assert.deepEqual(calls, legacy ? ['new', 'old', 'old'] : ['new', 'new'])
  })
}

test('GIF 解码失败不能误判为旧版 FFmpeg 并重复执行', async () => {
  let calls = 0
  const error = Error('ffmpeg -fps_mode passthrough: Invalid data found when processing input')
  await assert.rejects(gifBufferToGrid(Buffer.from('GIF89a'), {
    runFfmpeg: async () => { calls++; throw error },
  }), error)
  assert.equal(calls, 1)
})

test('gif-to-grid：真实 ffmpeg 将多帧 GIF 转为 ≤1MB 静态宫格 JPEG，并注册 aura-tool-gif_to_grid', async (t) => {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return t.skip('需要本地 ffmpeg')
  const gen = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1.2:size=160x120:rate=8',
      '-f',
      'gif',
      'pipe:1',
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  )
  assert.equal(gen.status, 0, gen.stderr?.toString('utf8'))
  const gifBuf = gen.stdout
  assert.equal(gifBuf.subarray(0, 3).toString('ascii'), 'GIF')

  const grid = await gifBufferToGrid(gifBuf, {
    ffmpegPath: ffmpeg,
    maxFrames: 6,
    maxBytes: 1024 * 1024,
    changeThreshold: 0.03,
    format: 'jpeg',
  })
  assert.equal(grid.mediaType, 'image/jpeg')
  assert.ok(grid.bytes > 0 && grid.bytes <= 1024 * 1024, `输出应 ≤1MB（实际 ${grid.bytes}）`)
  assert.ok(grid.selectedIndices.length >= 2 && grid.selectedIndices.length <= 6)
  assert.equal(grid.buffer[0], 0xff)
  assert.equal(grid.buffer[1], 0xd8)

  let buildTool
  apply({
    config: {
      enabled: true,
      autoConvertInbound: true,
      maxFrames: 9,
      maxBytesKB: 950,
      changeThreshold: 0.06,
      outputFormat: 'jpeg',
      maxConcurrency: 2,
      timeoutMs: 25000,
    },
    get: (name) => (name === 'ffmpeg' ? { path: () => ffmpeg } : undefined),
    provide() {},
    on() {},
    tool: (fn) => {
      buildTool = fn
    },
    logger: { info() {}, warn() {}, debug() {} },
  })
  const tools = buildTool({ target: { type: 'private' } })
  assert.deepEqual(
    tools.map((item) => item.name),
    ['aura-tool-gif_to_grid'],
  )
})
