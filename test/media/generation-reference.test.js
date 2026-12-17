import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generationReference } from '../../src/core/message/media/generation-reference.ts'
import { findFfmpeg } from '../../src/core/message/media/resize.ts'
import { imageSize, mimeOf } from '../../src/core/message/media/inspect.ts'
import { createImageGen } from '../../packages/modules/imagegen/engine.ts'
import { videoService } from '../../packages/modules/video/service.ts'
const bin = findFfmpeg()
test(
  '同一 GIF 的图片与视频生成均用原始首帧，静态参考图顺序、字节和源附件不变',
  { skip: !bin },
  async () => {
    const gif = execFileSync(bin, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=48x32:r=1:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=48x32:r=1:d=1',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0',
      '-f',
      'gif',
      'pipe:1',
    ])
    const copy = Buffer.from(gif)
    const png = await generationReference(gif)
    assert.equal(mimeOf(png), 'image/png')
    assert.deepEqual(imageSize(png), { width: 48, height: 32 })
    const pixel = execFileSync(
      bin,
      ['-v', 'error', '-i', 'pipe:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
      { input: png },
    )
    assert.ok(pixel[2] > 150 && pixel[0] < 20)
    const still = Buffer.concat([png, Buffer.from('preserve')])
    const config = {
      imageGen: {
        enabled: true,
        provider: 'openai',
        model: 'test',
        baseUrl: 'https://example.invalid',
      },
      video: { provider: 'local' },
    }
    let calls = 0
    const image = createImageGen({
      getConfig: () => config,
      log: { info() {} },
      fetchImpl: async (_, opts) => {
        calls++
        const files = opts.body.getAll('image[]')
        assert.equal(files.length, 2)
        assert.deepEqual(Buffer.from(await files[0].arrayBuffer()), still)
        assert.deepEqual(Buffer.from(await files[1].arrayBuffer()), png)
        return Response.json({ data: [{ b64_json: png.toString('base64') }] })
      },
    })
    await image.generate('test', { images: [still, gif] })
    await assert.rejects(image.generate('test', { image: Buffer.from('GIF89aBADBADBAD') }), /首帧/)
    assert.equal(calls, 1)
    let frame
    const local = {
      active: () => true,
      call: async (_, args) => {
        frame = args.image
        throw Error('mock end')
      },
    }
    const video = videoService({ get: () => local, on() {}, provide() {}, root: { config } })
    await assert.rejects(video.generate('test', { firstFrame: gif }), /mock end/)
    assert.equal(frame, 'data:image/png;base64,' + png.toString('base64'))
    assert.deepEqual(gif, copy)
  },
)
