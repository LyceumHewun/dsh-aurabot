export const usage =
  '每项填写一个需要审查的正则表达式，保存后生效。命中规则的内容会自动脱敏为 [已脱敏] 后继续发送；无效的表达式需要修正后才能恢复发送。'
export { config, description, name } from './config.ts'
export { apply } from './filter.ts'
