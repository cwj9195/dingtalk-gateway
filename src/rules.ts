import { randomBytes } from 'node:crypto'
import type { RoutingBinding } from './protocol'

/**
 * 校验规则条件，拒绝将格式错误的名单当作不限范围。
 * @param list 会话或发送人的精确匹配值。
 * @returns 去重后的值。
 */
function conditions(list: unknown): string[] {
  if (!Array.isArray(list) || list.length > 200) throw new Error('名单最多 200 项')
  return [...new Set(list.map((entry: unknown) => {
    if (typeof entry !== 'string' || !entry.trim() || entry.length > 256) throw new Error('匹配条件为空或过长')
    return entry.trim()
  }))]
}

/**
 * 面板、消息中心及试算共用规则边界。旧规则没有优先级时沿用原有排序。
 * @param input 客户端提交的单条规则。
 * @returns 可参与匹配并写入存储的完整规则。
 */
export function parseRule(input: unknown): RoutingBinding {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('缺少规则')
  /** 所有字段先校验再组装，不直接合并客户端对象。 */
  const data = input as Record<string, unknown>
  /** 未填写名称时可使用自动生成的稳定 ID。 */
  const { id, name, enabled, botName, botId, matchType, replyMode, writeMode, confidenceThreshold, priority = 0 } = data
  if (typeof id !== 'string' || id.length > 128 || typeof enabled !== 'boolean') throw new Error('规则标识或启用状态无效')
  if (name !== undefined && (typeof name !== 'string' || name.length > 60)) throw new Error('规则名称最多 60 字')
  if (typeof botName !== 'string' || !botName.trim() || botName.length > 256) throw new Error('请选择助理')
  if (botId !== undefined && (typeof botId !== 'string' || botId.length > 128)) throw new Error('助理 ID 无效')
  if (matchType !== 'sender' && matchType !== 'group' && matchType !== 'at_me' && matchType !== 'direct') throw new Error('匹配类型无效')
  if (replyMode !== 'draft_only' && replyMode !== 'notify_only' && replyMode !== 'confidence_threshold' && replyMode !== 'auto_reply') throw new Error('回复方式无效')
  if (writeMode !== 'auto_bot' && writeMode !== 'dws_user' && writeMode !== 'user' && writeMode !== 'stream_webhook' && writeMode !== 'dws_bot') throw new Error('发送通道无效')
  if (typeof confidenceThreshold !== 'number' || !Number.isFinite(confidenceThreshold) || confidenceThreshold < 0.4 || confidenceThreshold > 1) throw new Error('阈值范围为 40%–100%')
  if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0 || priority > 100) throw new Error('优先级应为 0–100 的整数')
  /** 指定发送人必须有实际限制。 */
  const allowedSenders = conditions(data.allowedSenders)
  if (matchType === 'sender' && !allowedSenders.length) throw new Error('请填写至少一位发送人')
  const trimmedBotId = typeof botId === 'string' && botId.trim() ? botId.trim() : undefined
  return { id: id.trim() || 'bind-' + randomBytes(8).toString('hex'), ...(name?.trim() ? { name: name.trim() } : {}),
    priority, enabled, botName: botName.trim(), ...(trimmedBotId ? { botId: trimmedBotId } : {}), matchType, replyMode, writeMode, confidenceThreshold,
    allowedSenders, allowedConversations: conditions(data.allowedConversations) }
}

/**
 * 提示条件可交叠的规则，未启用项也可在编辑时预查启用影响。
 * @param rule 正在检查的规则。
 * @param others 当前规则列表。
 * @returns 可能同时命中的其他启用规则。
 */
export function overlappingRules(rule: RoutingBinding, others: readonly RoutingBinding[]): RoutingBinding[] {
  /**
   * 空名单代表不限。同一身份的不同别名需用实际会话试算。
   * @param a 当前条件值。
   * @param b 另一条规则的条件值。
   * @returns 两组条件是否存在相同值或任一不限。
   */
  const intersects = (a: string[], b: string[]): boolean => !a.length || !b.length || a.some(value => b.includes(value))
  return others.filter(other => other.enabled && other.id !== rule.id &&
    (other.matchType === 'sender' || rule.matchType === 'sender' ||
      (other.matchType === 'direct') === (rule.matchType === 'direct')) &&
    intersects(rule.allowedConversations, other.allowedConversations) && intersects(rule.allowedSenders, other.allowedSenders))
}
