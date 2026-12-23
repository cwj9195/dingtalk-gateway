/**
 * 自动回复安全中心模块。
 * 统一负责紧急停止、黑白名单、工作时间与节假日策略、敏感内容拦截、单联系人每小时频控、
 * 连续自动回复防死循环保护、连续异常自动降级以及发送前倒计时撤销队列。
 */
import type { SafetyPolicyConfig, SafetyRuntimeState, ScheduledSendItem } from './protocol'

/** 默认内置的敏感内容关键词（涵盖金额、承诺、账号与隐私常见表达）。 */
export const DEFAULT_SENSITIVE_KEYWORDS: readonly string[] = [
  '转账',
  '付款',
  '汇款',
  '打款',
  '银行卡',
  '密码',
  '验证码',
  '身份证',
  '报价',
  '合同金额',
  '我保证',
  '承诺赔偿',
  '违约金'
]

/** 默认自动回复安全策略配置（保持与旧版本行为完全兼容，所有强拦截项均默认不干扰现有通道）。 */
export const DEFAULT_SAFETY_POLICY: SafetyPolicyConfig = {
  emergencyStop: false,
  whitelistMode: false,
  whitelist: [],
  blacklist: [],
  workHoursEnabled: false,
  workDays: [1, 2, 3, 4, 5],
  workStart: '09:00',
  workEnd: '18:00',
  holidays: [],
  offHoursAction: 'draft_only',
  sensitiveCheckEnabled: false,
  sensitiveKeywords: [...DEFAULT_SENSITIVE_KEYWORDS],
  maxRepliesPerContactPerHour: 0,
  consecutiveAutoReplyLimit: 0,
  sendCountdownSeconds: 0,
  autoDegradeOnErrors: 0
}

/** 评估单条待发消息安全边界所需的上下文信息。 */
export interface SafetyEvaluationInput {
  /** 稳定来源键。 */
  readonly sourceKey: string
  /** 钉钉会话 ID。 */
  readonly conversationId: string
  /** 会话名称（单聊为联系人昵称，群聊为群名）。 */
  readonly chatName: string
  /** 发送人 openDingTalkId。 */
  readonly senderOpenDingTalkId: string
  /** 可选发送人企业 userId。 */
  readonly senderUserId?: string
  /** 发送人显示名。 */
  readonly senderName: string
  /** 原始入站文本。 */
  readonly inboundText: string
  /** 即将发出的回复正文。 */
  readonly replyText: string
  /** 当前毫秒时间戳。 */
  readonly now: number
  /** 是否为本地演练（演练不做真实外发，但可按需试算规则）。 */
  readonly dryRun?: boolean
}

/** 安全策略评估动作枚举。 */
export type SafetyDecisionAction = 'allow' | 'countdown' | 'draft' | 'notify'

/** 安全策略评估结果。 */
export interface SafetyEvaluationResult {
  /** 放行、进入倒计时、降级草稿或仅通知。 */
  readonly action: SafetyDecisionAction
  /** 触发拦截或降级时的中文说明。 */
  readonly reason?: string
  /** 是否属于风险/敏感内容拦截（用于在待处理页标记为风险拦截）。 */
  readonly riskBlocked?: boolean
  /** 倒计时秒数（仅 action === 'countdown' 时有效）。 */
  readonly countdownSeconds?: number
}

/**
 * 归一化字符串数组（去空白、去重、限制最大条目数）。
 *
 * @param raw 原始输入值。
 * @param maxItems 允许保留的最大条目数。
 * @returns 清理后的字符串数组。
 */
function normalizeStringList(raw: unknown, maxItems = 200): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : ''
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
    if (out.length >= maxItems) break
  }
  return out
}

/**
 * 归一化 HH:mm 时间字符串。
 *
 * @param raw 原始字符串。
 * @param fallback 非法时回退值。
 * @returns 合法的 HH:mm 字符串。
 */
function normalizeTimeOfDay(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed)
  if (!match) return fallback
  const h = Number(match[1])
  const m = Number(match[2])
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallback
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/**
 * 将未知持久化对象安全归一化为合法的 `SafetyPolicyConfig`。
 *
 * @param raw 原始配置对象或部分补丁。
 * @param base 基础配置（默认 `DEFAULT_SAFETY_POLICY`）。
 * @returns 归一化后的完整安全策略配置。
 */
export function normalizeSafetyPolicy(
  raw: unknown,
  base: SafetyPolicyConfig = DEFAULT_SAFETY_POLICY
): SafetyPolicyConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const workDaysRaw = Array.isArray(input.workDays) ? input.workDays : base.workDays
  const workDays = Array.from(
    new Set(
      workDaysRaw
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    )
  ).sort((a, b) => a - b)

  const clampInt = (v: unknown, fallback: number, min: number, max: number): number => {
    const num = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(num)) return fallback
    return Math.min(max, Math.max(min, Math.round(num)))
  }

  return {
    emergencyStop: typeof input.emergencyStop === 'boolean' ? input.emergencyStop : base.emergencyStop,
    whitelistMode: typeof input.whitelistMode === 'boolean' ? input.whitelistMode : base.whitelistMode,
    whitelist: input.whitelist !== undefined ? normalizeStringList(input.whitelist) : [...base.whitelist],
    blacklist: input.blacklist !== undefined ? normalizeStringList(input.blacklist) : [...base.blacklist],
    workHoursEnabled:
      typeof input.workHoursEnabled === 'boolean' ? input.workHoursEnabled : base.workHoursEnabled,
    workDays: workDays.length > 0 ? workDays : [1, 2, 3, 4, 5],
    workStart: normalizeTimeOfDay(input.workStart, base.workStart),
    workEnd: normalizeTimeOfDay(input.workEnd, base.workEnd),
    holidays:
      input.holidays !== undefined
        ? normalizeStringList(input.holidays, 120).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        : [...base.holidays],
    offHoursAction:
      input.offHoursAction === 'notify_only' || input.offHoursAction === 'draft_only'
        ? input.offHoursAction
        : base.offHoursAction,
    sensitiveCheckEnabled:
      typeof input.sensitiveCheckEnabled === 'boolean'
        ? input.sensitiveCheckEnabled
        : base.sensitiveCheckEnabled,
    sensitiveKeywords:
      input.sensitiveKeywords !== undefined
        ? normalizeStringList(input.sensitiveKeywords, 300)
        : [...base.sensitiveKeywords],
    maxRepliesPerContactPerHour: clampInt(
      input.maxRepliesPerContactPerHour,
      base.maxRepliesPerContactPerHour,
      0,
      200
    ),
    consecutiveAutoReplyLimit: clampInt(
      input.consecutiveAutoReplyLimit,
      base.consecutiveAutoReplyLimit,
      0,
      50
    ),
    sendCountdownSeconds: clampInt(input.sendCountdownSeconds, base.sendCountdownSeconds, 0, 60),
    autoDegradeOnErrors: clampInt(input.autoDegradeOnErrors, base.autoDegradeOnErrors, 0, 50)
  }
}

/**
 * 判断候选标识集合是否命中黑白名单。
 *
 * @param list 名单条目列表。
 * @param candidates 当前来源的候选标识（sourceKey、conversationId、senderOpenDingTalkId、senderUserId、senderName、chatName）。
 * @returns 命中的名单项；未命中返回 null。
 */
export function matchIdentityList(
  list: readonly string[],
  candidates: readonly (string | undefined)[]
): string | null {
  if (list.length === 0) return null
  const normalizedCandidates = candidates
    .map((c) => (c ?? '').trim().toLowerCase())
    .filter((c) => c.length > 0)
  for (const entry of list) {
    const target = entry.trim().toLowerCase()
    if (!target) continue
    if (normalizedCandidates.includes(target)) return entry
  }
  return null
}

/**
 * 判断指定时间戳是否处于配置的工作时间内（同时排除配置的节假日）。
 *
 * @param policy 安全策略配置。
 * @param now 毫秒时间戳。
 * @returns 若在工作时间内返回 `{ inWorkHours: true }`，否则附带非工作时间原因。
 */
export function checkWorkHours(
  policy: SafetyPolicyConfig,
  now: number
): { readonly inWorkHours: boolean; readonly reason?: string } {
  if (!policy.workHoursEnabled) return { inWorkHours: true }
  const date = new Date(now)
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const dateStr = `${yyyy}-${mm}-${dd}`
  if (policy.holidays.includes(dateStr)) {
    return { inWorkHours: false, reason: `当前日期 ${dateStr} 属于节假日` }
  }
  const day = date.getDay()
  if (!policy.workDays.includes(day)) {
    return { inWorkHours: false, reason: '当前不在设定的工作日内' }
  }
  const parseMin = (hhmm: string): number => {
    const [h, m] = hhmm.split(':').map(Number)
    return (h || 0) * 60 + (m || 0)
  }
  const currentMin = date.getHours() * 60 + date.getMinutes()
  const startMin = parseMin(policy.workStart)
  const endMin = parseMin(policy.workEnd)
  const inside =
    startMin <= endMin
      ? currentMin >= startMin && currentMin <= endMin
      : currentMin >= startMin || currentMin <= endMin
  if (!inside) {
    return {
      inWorkHours: false,
      reason: `当前时间不在工作时段（${policy.workStart}–${policy.workEnd}）内`
    }
  }
  return { inWorkHours: true }
}

/**
 * 扫描入站与待发正文是否命中敏感词列表。
 *
 * @param text 待检查文本。
 * @param keywords 敏感关键词列表。
 * @returns 命中的所有敏感词（去重）。
 */
export function findSensitiveKeywords(text: string, keywords: readonly string[]): string[] {
  if (!text || keywords.length === 0) return []
  const lower = text.toLowerCase()
  const hits: string[] = []
  for (const kw of keywords) {
    const trimmed = kw.trim()
    if (!trimmed) continue
    if (lower.includes(trimmed.toLowerCase())) {
      hits.push(trimmed)
    }
  }
  return hits
}

/**
 * 安全运行态控制器：维护单联系人小时频控、连续自动回复计数、连续异常自动降级以及倒计时发送队列。
 */
export class SafetyController {
  private readonly hourlyHistory = new Map<string, number[]>()
  private readonly consecutiveAutoReplies = new Map<string, number>()
  private consecutiveErrors = 0
  private degraded = false
  private degradedReason: string | null = null
  private readonly scheduled = new Map<
    string,
    {
      readonly item: ScheduledSendItem
      readonly timer: ReturnType<typeof setTimeout>
      readonly onCancel: () => Promise<void>
    }
  >()

  /**
   * 评估当前回复是否允许自动外发、进入倒计时或必须降级人工审核。
   *
   * @param policy 当前安全策略配置。
   * @param input 待评估消息上下文。
   * @returns 评估动作及说明。
   */
  evaluate(policy: SafetyPolicyConfig, input: SafetyEvaluationInput): SafetyEvaluationResult {
    if (policy.emergencyStop) {
      return {
        action: 'draft',
        reason: '紧急停止已开启，所有自动外发已暂停',
        riskBlocked: true
      }
    }

    if (this.degraded) {
      return {
        action: 'draft',
        reason: `安全中心已自动降级：${this.degradedReason ?? '连续发生异常'}`,
        riskBlocked: true
      }
    }

    const candidates = [
      input.sourceKey,
      input.conversationId,
      input.senderOpenDingTalkId,
      input.senderUserId,
      input.senderName,
      input.chatName
    ]

    const blackHit = matchIdentityList(policy.blacklist, candidates)
    if (blackHit) {
      return {
        action: 'draft',
        reason: `命中自动回复黑名单（${blackHit}），已转待审`,
        riskBlocked: true
      }
    }

    if (policy.whitelistMode) {
      const whiteHit = matchIdentityList(policy.whitelist, candidates)
      if (!whiteHit) {
        return {
          action: 'draft',
          reason: '白名单模式已开启且当前来源不在白名单内，已转待审'
        }
      }
    }

    const workCheck = checkWorkHours(policy, input.now)
    if (!workCheck.inWorkHours) {
      return {
        action: policy.offHoursAction === 'notify_only' ? 'notify' : 'draft',
        reason: `${workCheck.reason}，按非工作时间策略处理`
      }
    }

    if (policy.sensitiveCheckEnabled && policy.sensitiveKeywords.length > 0) {
      const hits = findSensitiveKeywords(
        `${input.inboundText}\n${input.replyText}`,
        policy.sensitiveKeywords
      )
      if (hits.length > 0) {
        return {
          action: 'draft',
          reason: `命中敏感内容保护（${hits.slice(0, 4).join('、')}），强制人工审核`,
          riskBlocked: true
        }
      }
    }

    if (policy.maxRepliesPerContactPerHour > 0) {
      const cutoff = input.now - 3_600_000
      const list = (this.hourlyHistory.get(input.sourceKey) ?? []).filter((ts) => ts > cutoff)
      this.hourlyHistory.set(input.sourceKey, list)
      if (list.length >= policy.maxRepliesPerContactPerHour) {
        return {
          action: 'draft',
          reason: `超过单联系人每小时自动回复上限（${policy.maxRepliesPerContactPerHour} 次/小时）`,
          riskBlocked: true
        }
      }
    }

    if (policy.consecutiveAutoReplyLimit > 0) {
      const count = this.consecutiveAutoReplies.get(input.sourceKey) ?? 0
      if (count >= policy.consecutiveAutoReplyLimit) {
        return {
          action: 'draft',
          reason: `触发连续自动回复保护（已连续自动回复 ${count} 次，防机器人互聊），请人工介入后继续`,
          riskBlocked: true
        }
      }
    }

    if (!input.dryRun && policy.sendCountdownSeconds > 0) {
      return {
        action: 'countdown',
        countdownSeconds: policy.sendCountdownSeconds,
        reason: `将在 ${policy.sendCountdownSeconds} 秒后自动发送（可随时撤销）`
      }
    }

    return { action: 'allow' }
  }

  /**
   * 在自动发送成功后记录频控与连续自动回复计数，并重置连续错误计数。
   *
   * @param sourceKey 来源键。
   * @param now 当前毫秒时间戳。
   */
  recordAutoReplySent(sourceKey: string, now = Date.now()): void {
    const cutoff = now - 3_600_000
    const list = (this.hourlyHistory.get(sourceKey) ?? []).filter((ts) => ts > cutoff)
    list.push(now)
    this.hourlyHistory.set(sourceKey, list)
    this.consecutiveAutoReplies.set(sourceKey, (this.consecutiveAutoReplies.get(sourceKey) ?? 0) + 1)
    this.consecutiveErrors = 0
  }

  /**
   * 人工发送或审核放行后重置该来源的连续自动回复计数。
   *
   * @param sourceKey 来源键。
   */
  recordManualIntervention(sourceKey: string): void {
    this.consecutiveAutoReplies.delete(sourceKey)
  }

  /**
   * 记录一次自动发送或投递异常；若达到阈值则自动触发安全降级。
   *
   * @param policy 当前安全策略。
   * @param errorMessage 错误摘要。
   * @returns 本次是否刚刚触发自动降级。
   */
  recordError(policy: SafetyPolicyConfig, errorMessage: string): boolean {
    this.consecutiveErrors += 1
    if (
      policy.autoDegradeOnErrors > 0 &&
      !this.degraded &&
      this.consecutiveErrors >= policy.autoDegradeOnErrors
    ) {
      this.degraded = true
      this.degradedReason = `连续异常 ${this.consecutiveErrors} 次（最近：${errorMessage.slice(0, 80)}）`
      return true
    }
    return false
  }

  /**
   * 手动解除异常自动降级状态并清零连续错误计数。
   */
  clearDegraded(): void {
    this.degraded = false
    this.degradedReason = null
    this.consecutiveErrors = 0
  }

  /**
   * 将一条自动回复加入倒计时撤销队列。
   *
   * @param item 倒计时条目信息。
   * @param delayMs 延迟毫秒数。
   * @param onFire 倒计时结束时执行的发送回调。
   * @param onCancel 人工撤销时执行的转草稿回调。
   */
  scheduleSend(
    item: ScheduledSendItem,
    delayMs: number,
    onFire: () => Promise<void>,
    onCancel: () => Promise<void>
  ): void {
    const timer = setTimeout(() => {
      if (!this.scheduled.has(item.id)) return
      this.scheduled.delete(item.id)
      void onFire()
    }, Math.max(50, delayMs))
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
    this.scheduled.set(item.id, { item, timer, onCancel })
  }

  /**
   * 撤销一条正在倒计时的自动发送任务，并触发其转待审草稿回调。
   *
   * @param id 倒计时任务 ID。
   * @returns 若成功找到并撤销返回 true。
   */
  async cancelScheduled(id: string): Promise<boolean> {
    const entry = this.scheduled.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.scheduled.delete(id)
    await entry.onCancel()
    return true
  }

  /**
   * 撤销全部正在倒计时的发送任务（例如触发紧急停止时）。
   *
   * @returns 撤销的任务数。
   */
  async cancelAllScheduled(): Promise<number> {
    const ids = Array.from(this.scheduled.keys())
    let count = 0
    for (const id of ids) {
      if (await this.cancelScheduled(id)) count += 1
    }
    return count
  }

  /**
   * 返回可序列化的安全运行态快照。
   *
   * @returns `SafetyRuntimeState` 快照对象。
   */
  getRuntimeState(): SafetyRuntimeState {
    return {
      degraded: this.degraded,
      degradedReason: this.degradedReason,
      consecutiveErrors: this.consecutiveErrors,
      scheduledSends: Array.from(this.scheduled.values()).map((entry) => ({ ...entry.item }))
    }
  }

  /**
   * 释放所有倒计时定时器并清空内存状态（用于插件停机）。
   */
  dispose(): void {
    for (const entry of this.scheduled.values()) {
      clearTimeout(entry.timer)
    }
    this.scheduled.clear()
    this.hourlyHistory.clear()
    this.consecutiveAutoReplies.clear()
  }
}
