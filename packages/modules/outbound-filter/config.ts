import { defaultPatterns } from '../../../src/core/config/shape/outbound-patterns.ts'
import { Schema } from '../../sdk/index.ts'

export const name = '输出关键词审查'
export const description = '发送前检查消息正文和可见附件信息，命中正则时自动脱敏并继续发送。'
export const config = Schema.object({
  patterns: Schema.array(Schema.string().role('textarea', { rows: [1, 10] }))
    .role('regex')
    .title('正则表达式')
    .default(defaultPatterns)
    .description('每项一条，忽略大小写。命中规则的内容会替换为 [已脱敏]；无效规则会暂停发送，修正并保存后恢复。'),
})
