import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pluginDataDir } from '../../../src/core/store/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { qrSessions } from '../../qr-sessions.ts'
import { startBiliQr, biliQrFailureMessage } from './qr.ts'
import { accountFile, writeSession } from './session.ts'
import { createBilibiliService } from './service.ts'

export function createPlatformAccountBackend(ctx: PluginContext) {
  const service = createBilibiliService(ctx)
  const { forget, ...provider } = service
  const scans = qrSessions(startBiliQr, biliQrFailureMessage)
  function startScan(requestId: string) {
    return scans.start(requestId, async (key) => {
      const login = scans.credentials(key, requestId)
      if (!login) return { ok: false, message: '扫码授权已过期' }
      writeSession(accountFile(login.appId), login.clientSecret)
      return { ok: true, instance: login.appId }
    })
  }
  ctx.on('dispose', () => scans.dispose())
  // Reuse existing browser profiles in place, without copying a live Chromium directory.
  const legacy = join(pluginDataDir('platform-accounts'), 'profiles')
  const profiles = ctx.dataDir('profiles')
  const profileRoot = existsSync(legacy) && !existsSync(profiles) ? legacy : profiles
  return { provider, forget, startScan, status: scans.status, cancel: scans.cancel, profileRoot }
}
