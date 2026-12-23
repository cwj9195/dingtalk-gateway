import type { DraftItem, SourceRecord, WriteMode } from './protocol'

/**
 * 说明实际发送身份及允许降级的边界。
 * @param mode 规则选择的写入通道。
 * @param fallback 是否允许机器人失败后使用个人账号。
 * @returns 发送前身份提示。
 */
export function deliveryIdentity(mode: WriteMode, fallback: boolean): string {
  if (mode === 'dws_user' || mode === 'user') return '我的钉钉账号'
  return mode === 'auto_bot' && fallback ? '机器人优先，可能使用我的钉钉账号' : '钉钉机器人'
}

/**
 * 按本机时间计算接管结束点，今天结束时使用本地次日零点。
 * @param duration 接管选项，非白名单输入不改变当前策略。
 * @param now 当前毫秒时间。
 * @returns 时间戳，-1 表示手动恢复，0 表示立即恢复。
 */
export function takeoverDeadline(duration: string, now: number): number {
  switch (duration) {
    case 'resume': return 0
    case '15m': return now + 900_000
    case '1h': return now + 3_600_000
    case 'today': return new Date(now).setHours(24, 0, 0, 0)
    case 'manual': return -1
    default: throw new Error('请选择有效的接管时长')
  }
}

/**
 * 按原始入站而非 AI 完成时间检查后续消息，历史缺失时要求人工核对。
 * @param draft 被审核的草稿。
 * @param source 草稿所在会话的最新记录。
 * @param minutes 当前草稿有效分钟数。
 * @param now 当前毫秒时间。
 * @returns 风险说明与本次确认版本，正常草稿不附加字段。
 */
export function draftReview(draft: DraftItem, source: SourceRecord | undefined, minutes: number, now: number) {
  /** 同毫秒或乱序到达时按历史中的相对位置识别后续消息。 */
  const messages = source?.messages ?? []
  /** 历史被裁剪后无法证明上下文未变。 */
  const index = messages.findIndex((m) => m.messageId === draft.messageId)
  /** 只在本会话最新一条消息发生变化时撤销旧确认。 */
  const latest = messages.at(-1)
  /** 超时和新增消息独立判断，避免互相遮盖。 */
  const expired = now >= draft.createdAt + minutes * 60_000
  /** 不因历史缺失或过期自动删除人工编辑。 */
  const warnings: string[] = []
  if (index < 0) warnings.push('原消息不在最近记录中')
  else if (index < messages.length - 1) warnings.push('已有新消息')
  if (expired) warnings.push('草稿已过期')
  if (!warnings.length) return {}
  return {
    reviewWarning: warnings.join(' · '),
    reviewKey: JSON.stringify([draft.id, latest?.id, latest?.messageId, expired, index < 0, minutes])
  }
}
