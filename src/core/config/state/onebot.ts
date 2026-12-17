import { isObj, type RawConfig } from './shared.ts'

export const legacyOneBot = 'adapter-qq-onebot-v11'
export const oneBotModule = 'adapter-onebot'
export const notRainMeowOneBotModule = 'adapter-onebot-notrainmeow'

export function oneBotAccountId(instance: string, legacyInstances?: string[]) {
  if (instance.split('@')[0] === oneBotModule && legacyInstances?.includes(instance))
    return legacyOneBot + instance.slice(oneBotModule.length)
  return instance
}

export function migrateOneBot(config: RawConfig) {
  const modules = isObj(config.modules) ? config.modules : {}
  const ext = isObj(config.ext) ? config.ext : {}
  if (!Object.hasOwn(modules, legacyOneBot) && !Object.hasOwn(ext, legacyOneBot)) return false
  if (Object.hasOwn(modules, oneBotModule) || Object.hasOwn(ext, oneBotModule))
    throw Error('新旧 OneBot 配置同时存在，请核对后再迁移')
  const state = isObj(modules[legacyOneBot]) ? modules[legacyOneBot] : {}
  const settings = ext[legacyOneBot]
  const instances = new Set<string>()
  if (!state.baseDisabled) instances.add(oneBotModule)
  if (isObj(settings) && Array.isArray(settings.instances)) {
    for (const item of settings.instances) {
      const id = item?.id ?? item?.name
      if (typeof id === 'string' && id) instances.add(oneBotModule + '@' + id)
    }
  }
  const rename = (key: string) =>
    key.split('@')[0] === legacyOneBot ? oneBotModule + key.slice(legacyOneBot.length) : key
  if (Array.isArray(state.instanceBotIds))
    state.instanceBotIds = state.instanceBotIds
      .filter((key): key is string => typeof key === 'string')
      .map(rename)
  state.legacyOneBotInstances = [...instances]
  modules[oneBotModule] = state
  if (settings !== undefined) ext[oneBotModule] = settings
  delete modules[legacyOneBot]
  delete ext[legacyOneBot]
  config.modules = modules
  config.ext = ext
  const pending = isObj(config.chatModels) ? config.chatModels.pendingBots : undefined
  if (isObj(pending))
    for (const key of Object.keys(pending)) {
      if (rename(key) === key) continue
      pending[rename(key)] ??= pending[key]
      delete pending[key]
    }
  return true
}
