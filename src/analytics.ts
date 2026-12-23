/**
 * 数据概览与运营分析计算引擎。
 * 基于来源历史、待审草稿、审计日志、质量评价与修改记录、安全运行态实时聚合统计指标。
 */
import type {
  AssistantPerformanceStat,
  AuditLogEntry,
  DailyTrendPoint,
  DraftItem,
  OverviewAlertItem,
  OverviewMetrics,
  QualityConfig,
  QualitySuggestionItem,
  SafetyPolicyConfig,
  SafetyRuntimeState,
  SourceRecord,
  TokenUsageStats
} from './protocol'

/**
 * 估算中英文混合文本的 Token 数（按约 1.5 字符/Token 经验值取整）。
 *
 * @param text 文本内容。
 * @returns 估算 Token 数。
 */
function estimateTokens(text: string | undefined): number {
  if (!text) return 0
  const trimmed = text.trim()
  if (!trimmed) return 0
  return Math.max(1, Math.ceil(trimmed.length / 1.5))
}

/**
 * 将原始拦截或失败原因归类为可读中文描述，区分系统投递异常与规则/安全拦截。
 *
 * @param rawReason 原始原因文本（可能包含底层错误码）。
 * @returns 归类后的原因类别、可读标签及排查建议。
 */
export function describeFailureReason(rawReason: string): {
  category: 'delivery' | 'policy'
  label: string
  suggestion: string
  actionLabel: string
  actionTarget: 'audit' | 'rules'
} {
  const text = rawReason.trim()
  const lower = text.toLowerCase()
  if (
    lower.includes('no_active_sender_termin') ||
    lower.includes('投递给 bot') ||
    lower.includes('投递失败') ||
    lower.includes('timeout') ||
    lower.includes('超时') ||
    lower.includes('econnrefused') ||
    lower.includes('enoent') ||
    lower.includes('dws') ||
    lower.includes('mcp') ||
    lower.includes('发送失败')
  ) {
    let label = '助理投递或发送异常'
    if (lower.includes('no_active_sender_termin')) label = '助理投递通道未就绪'
    else if (lower.includes('timeout') || lower.includes('超时')) label = '助理响应超时'
    else if (lower.includes('mcp')) label = '助理回复工具未就绪'
    else if (lower.includes('dws') || lower.includes('发送失败')) label = '钉钉发送通道异常'
    return {
      category: 'delivery',
      label,
      suggestion: '属于系统投递或连接异常，请前往「操作记录」核对错误明细，或检查「回复助理」状态与「设置 → 账号与连接」通道连接，无需调整敏感词或阈值。',
      actionLabel: '查看操作记录',
      actionTarget: 'audit'
    }
  }
  return {
    category: 'policy',
    label: text.length > 44 ? `${text.slice(0, 44)}…` : text,
    suggestion: '属于规则或安全策略拦截，可前往「回复规则 → 安全策略」检查置信度阈值、敏感词或工作时间配置是否过严。',
    actionLabel: '检查安全策略',
    actionTarget: 'rules'
  }
}

/** 计算概览指标所需的只读输入上下文。 */
export interface OverviewInput {
  /** 全部消息来源记录。 */
  readonly sources: readonly SourceRecord[]
  /** 当前待审草稿队列。 */
  readonly drafts: readonly DraftItem[]
  /** 审计日志列表。 */
  readonly auditLogs: readonly AuditLogEntry[]
  /** 回复质量配置（评价与修改记录）。 */
  readonly quality: QualityConfig
  /** 当前安全策略配置。 */
  readonly safetyPolicy: SafetyPolicyConfig
  /** 当前安全运行态。 */
  readonly safetyRuntime: SafetyRuntimeState
  /** 统计时间窗口天数（默认 1=今日，可选 7 或 30）。 */
  readonly rangeDays?: number
  /** 当前毫秒时间戳。 */
  readonly now?: number
}

/**
 * 将毫秒时间戳格式化为本地 YYYY-MM-DD 日期字符串。
 *
 * @param ts 毫秒时间戳。
 * @returns YYYY-MM-DD 字符串。
 */
function formatLocalDate(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 计算今日零点的本地毫秒时间戳。
 *
 * @param now 当前时间戳。
 * @returns 当日 00:00:00.000 的时间戳。
 */
function startOfLocalDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * 聚合计算数据概览与运营分析指标。
 *
 * @param input 概览输入上下文。
 * @returns 完整的 `OverviewMetrics` 指标快照。
 */
export function computeOverviewMetrics(input: OverviewInput): OverviewMetrics {
  const now = input.now ?? Date.now()
  const rangeDays = input.rangeDays && input.rangeDays > 0 ? Math.min(30, Math.round(input.rangeDays)) : 1
  const todayStart = startOfLocalDay(now)
  const rangeStart = todayStart - (rangeDays - 1) * 86_400_000

  // 1) 初始化近 7 天趋势桶
  const trendMap = new Map<string, DailyTrendPoint>()
  for (let i = 6; i >= 0; i -= 1) {
    const dayTs = todayStart - i * 86_400_000
    const date = formatLocalDate(dayTs)
    trendMap.set(date, {
      date,
      total: 0,
      autoSent: 0,
      manualSent: 0,
      pendingOrOther: 0
    })
  }

  let receivedCount = 0
  let autoRepliedCount = 0
  let manualHandledCount = 0
  let riskBlockedCount = 0
  let responseSumMs = 0
  let responseSamples = 0
  let sendAttempts = 0
  let sendSuccesses = 0
  let estimatedInputTokens = 0
  let estimatedOutputTokens = 0
  const botTokenMap = new Map<string, { calls: number; estimatedTokens: number }>()

  const assistantMap = new Map<
    string,
    {
      totalHandled: number
      autoSent: number
      manualSent: number
      pendingOrBlocked: number
      latencySum: number
      latencyCount: number
      thumbsUp: number
      thumbsDown: number
    }
  >()
  const ruleHitMap = new Map<string, number>()
  const sourceCountMap = new Map<string, { chatName: string; count: number; pendingCount: number }>()
  const failureReasonMap = new Map<string, number>()

  const getAssistant = (botName: string) => {
    const key = botName.trim() || '未指定助理'
    let entry = assistantMap.get(key)
    if (!entry) {
      entry = {
        totalHandled: 0,
        autoSent: 0,
        manualSent: 0,
        pendingOrBlocked: 0,
        latencySum: 0,
        latencyCount: 0,
        thumbsUp: 0,
        thumbsDown: 0
      }
      assistantMap.set(key, entry)
    }
    return entry
  }

  for (const source of input.sources) {
    for (const msg of source.messages) {
      if (msg.dryRun) continue
      const ts = msg.receivedAt || msg.updatedAt || 0
      const dateStr = formatLocalDate(ts)
      const trendBucket = trendMap.get(dateStr)
      const manualRepliesCount = msg.manualReplies?.length ?? 0

      if (trendBucket) {
        trendBucket.total += 1
        if (msg.status === 'auto_sent') trendBucket.autoSent += 1
        else if (msg.status === 'manual_sent' || manualRepliesCount > 0) trendBucket.manualSent += 1
        else trendBucket.pendingOrOther += 1
      }

      if (ts < rangeStart) continue

      receivedCount += 1
      const srcStat = sourceCountMap.get(source.sourceKey) ?? {
        chatName: source.chatName,
        count: 0,
        pendingCount: 0
      }
      srcStat.count += 1

      if (msg.status === 'auto_sent') {
        autoRepliedCount += 1
        sendAttempts += 1
        sendSuccesses += 1
      } else if (msg.status === 'manual_sent') {
        manualHandledCount += 1
        sendAttempts += 1
        sendSuccesses += 1
      } else if (manualRepliesCount > 0) {
        manualHandledCount += manualRepliesCount
        sendAttempts += manualRepliesCount
        sendSuccesses += manualRepliesCount
      } else if (msg.status === 'blocked') {
        riskBlockedCount += 1
        srcStat.pendingCount += 1
      } else if (msg.status === 'pending') {
        srcStat.pendingCount += 1
      }

      if (msg.deliveryState === 'failed') {
        sendAttempts += 1
      }

      sourceCountMap.set(source.sourceKey, srcStat)

      if (msg.latency && Number.isFinite(msg.latency.totalMs) && msg.latency.totalMs >= 0) {
        responseSumMs += msg.latency.totalMs
        responseSamples += 1
      }

      if (msg.botName) {
        const stat = getAssistant(msg.botName)
        stat.totalHandled += 1
        if (msg.status === 'auto_sent') stat.autoSent += 1
        else if (msg.status === 'manual_sent') stat.manualSent += 1
        else if (msg.status === 'pending' || msg.status === 'blocked') stat.pendingOrBlocked += 1
        if (msg.latency && Number.isFinite(msg.latency.totalMs)) {
          stat.latencySum += msg.latency.totalMs
          stat.latencyCount += 1
        }
        const inTok = estimateTokens(msg.text) + 180
        const outTok = estimateTokens(msg.suggestedReply || msg.sentReply)
        estimatedInputTokens += inTok
        estimatedOutputTokens += outTok
        const bTok = botTokenMap.get(msg.botName) ?? { calls: 0, estimatedTokens: 0 }
        bTok.calls += 1
        bTok.estimatedTokens += inTok + outTok
        botTokenMap.set(msg.botName, bTok)
      }

      if (msg.ruleName) {
        ruleHitMap.set(msg.ruleName, (ruleHitMap.get(msg.ruleName) ?? 0) + 1)
      }

      if ((msg.status === 'blocked' || msg.deliveryState === 'failed') && msg.reason) {
        const key = msg.reason.slice(0, 48)
        failureReasonMap.set(key, (failureReasonMap.get(key) ?? 0) + 1)
      }
    }
  }

  // 2) 评价统计
  let thumbsUpCount = 0
  let thumbsDownCount = 0
  for (const fb of input.quality.feedbacks) {
    if (fb.at < rangeStart) continue
    if (fb.rating === 'up') {
      thumbsUpCount += 1
      if (fb.botName) getAssistant(fb.botName).thumbsUp += 1
    } else {
      thumbsDownCount += 1
      if (fb.botName) getAssistant(fb.botName).thumbsDown += 1
    }
  }

  // 3) 采纳率与修改率（合并自动发送与人工审核发送）
  const editsInRange = input.quality.editHistory.filter((e) => e.at >= rangeStart)
  const modifiedCount = editsInRange.filter((e) => e.changedRatio > 0).length
  const totalAiReviewed = autoRepliedCount + editsInRange.length
  const adoptionRate =
    totalAiReviewed > 0
      ? Math.round(((totalAiReviewed - modifiedCount) / totalAiReviewed) * 1000) / 1000
      : 1
  const editRate =
    editsInRange.length > 0
      ? Math.round((modifiedCount / editsInRange.length) * 1000) / 1000
      : 0

  // 4) 失败审计补充
  let failedAuditCount = 0
  for (const log of input.auditLogs) {
    if (log.at < rangeStart) continue
    if (log.action === 'system_error') {
      failedAuditCount += 1
      const key = log.summary.slice(0, 48)
      failureReasonMap.set(key, (failureReasonMap.get(key) ?? 0) + 1)
    }
  }

  const assistants: AssistantPerformanceStat[] = Array.from(assistantMap.entries())
    .map(([botName, s]) => ({
      botName,
      totalHandled: s.totalHandled,
      autoSent: s.autoSent,
      manualSent: s.manualSent,
      pendingOrBlocked: s.pendingOrBlocked,
      avgTotalMs: s.latencyCount > 0 ? Math.round(s.latencySum / s.latencyCount) : 0,
      thumbsUp: s.thumbsUp,
      thumbsDown: s.thumbsDown
    }))
    .sort((a, b) => b.totalHandled - a.totalHandled)

  const ruleHits = Array.from(ruleHitMap.entries())
    .map(([ruleName, count]) => ({ ruleName, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  const topSources = Array.from(sourceCountMap.entries())
    .map(([sourceKey, s]) => ({ sourceKey, chatName: s.chatName, count: s.count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  const failureReasons = Array.from(failureReasonMap.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  // 5) 异常提醒汇总
  const alerts: OverviewAlertItem[] = []
  if (input.safetyPolicy.emergencyStop) {
    alerts.push({
      level: 'error',
      title: '紧急停止已开启',
      detail: '所有自动外发已暂停，仅保留消息监听和待审草稿生成。',
      actionLabel: '前往安全策略',
      actionTarget: 'rules'
    })
  }
  if (input.safetyRuntime.degraded) {
    alerts.push({
      level: 'error',
      title: '安全中心已自动降级',
      detail: input.safetyRuntime.degradedReason ?? '连续发生多次异常，已自动切为仅生成草稿。',
      actionLabel: '前往安全策略',
      actionTarget: 'rules'
    })
  }
  if (failedAuditCount > 0) {
    alerts.push({
      level: 'warn',
      title: `时间窗内出现 ${failedAuditCount} 次历史投递或发送异常`,
      detail:
        input.drafts.length > 0
          ? `当前另有 ${input.drafts.length} 条待审核草稿；历史异常明细请前往「操作记录」核对。`
          : '属于历史投递或发送异常记录（当前无待审草稿），请前往「操作记录」核对明细。',
      actionLabel: '查看操作记录',
      actionTarget: 'audit'
    })
  }
  const highReviewSources = Array.from(sourceCountMap.values()).filter((s) => s.pendingCount >= 3)
  if (highReviewSources.length > 0) {
    alerts.push({
      level: 'warn',
      title: `${highReviewSources.length} 个会话频繁触发人工审核`,
      detail: highReviewSources
        .slice(0, 3)
        .map((s) => `${s.chatName}（${s.pendingCount} 次）`)
        .join('、'),
      actionLabel: '前往待审核',
      actionTarget: 'review'
    })
  }
  const slowAssistants = assistants.filter((a) => a.avgTotalMs >= 15_000)
  if (slowAssistants.length > 0) {
    alerts.push({
      level: 'info',
      title: `${slowAssistants.length} 个助理平均响应偏慢`,
      detail: slowAssistants
        .slice(0, 3)
        .map((a) => `${a.botName}（${(a.avgTotalMs / 1000).toFixed(1)}s）`)
        .join('、'),
      actionLabel: '查看回复助理',
      actionTarget: 'bots'
    })
  }

  // 6) 自动归因生成回复质量优化建议
  const qualitySuggestions: QualitySuggestionItem[] = []
  const editBySource = new Map<string, { chatName: string; total: number; modified: number; ratioSum: number }>()
  for (const e of editsInRange) {
    const entry = editBySource.get(e.sourceKey) ?? {
      chatName: e.chatName || e.sourceKey,
      total: 0,
      modified: 0,
      ratioSum: 0
    }
    entry.total += 1
    if (e.changedRatio > 0.15) entry.modified += 1
    entry.ratioSum += e.changedRatio
    editBySource.set(e.sourceKey, entry)
  }
  const highEditSources = Array.from(editBySource.entries())
    .filter(([, s]) => s.total >= 2 && s.modified / s.total >= 0.5)
    .sort((a, b) => b[1].modified - a[1].modified)
  for (const [sKey, s] of highEditSources.slice(0, 2)) {
    qualitySuggestions.push({
      level: 'warn',
      title: `会话「${s.chatName}」人工修改率偏高（${Math.round((s.modified / s.total) * 100)}%）`,
      detail: `最近 ${s.total} 次回复中有 ${s.modified} 次被大幅修改，建议在会话详情补充「AI 背景提示」或将常见口径沉淀到知识库。`,
      sourceKey: sKey
    })
  }
  const lowRatedBots = assistants.filter((a) => a.thumbsDown >= 2 && a.thumbsDown >= a.thumbsUp)
  for (const bot of lowRatedBots.slice(0, 2)) {
    qualitySuggestions.push({
      level: 'warn',
      title: `助理「${bot.botName}」待改进评价较多（👎 ${bot.thumbsDown}）`,
      detail: '建议前往「回复助理 → AI 回复风格」或「知识库」收紧回复口径，并复查修改对比优化提示词。',
      actionLabel: '调整回复风格',
      actionTarget: 'bots'
    })
  }
  if (failureReasons.length > 0 && failureReasons[0].count >= 3) {
    const desc = describeFailureReason(failureReasons[0].reason)
    qualitySuggestions.push({
      level: desc.category === 'delivery' ? 'warn' : 'info',
      title:
        desc.category === 'delivery'
          ? `高频投递/发送异常：${desc.label}（${failureReasons[0].count} 次）`
          : `高频审核/拦截原因：${desc.label}（${failureReasons[0].count} 次）`,
      detail: desc.suggestion,
      actionLabel: desc.actionLabel,
      actionTarget: desc.actionTarget
    })
  }
  if (qualitySuggestions.length === 0 && receivedCount > 0) {
    qualitySuggestions.push({
      level: 'info',
      title: '当前回复质量整体稳定',
      detail: `AI 原稿直接采纳率 ${Math.round(adoptionRate * 100)}%，暂无明显高修改率或频繁点踩场景。`
    })
  }

  const usageStats: TokenUsageStats = {
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens: estimatedInputTokens + estimatedOutputTokens,
    byBot: Array.from(botTokenMap.entries())
      .map(([botName, v]) => ({ botName, calls: v.calls, estimatedTokens: v.estimatedTokens }))
      .sort((a, b) => b.estimatedTokens - a.estimatedTokens),
    note: '基于本地收发文本与提示词上下文按经验比例估算（Orca CLI 暂未暴露原始 Token 账单）。'
  }

  return {
    generatedAt: now,
    rangeDays,
    receivedCount,
    autoRepliedCount,
    manualHandledCount,
    pendingDraftCount: input.drafts.length,
    riskBlockedCount,
    autoHandleRate:
      receivedCount > 0 ? Math.round((autoRepliedCount / receivedCount) * 1000) / 1000 : 0,
    avgResponseMs: responseSamples > 0 ? Math.round(responseSumMs / responseSamples) : 0,
    sendSuccessRate:
      sendAttempts > 0 ? Math.round((sendSuccesses / sendAttempts) * 1000) / 1000 : 1,
    adoptionRate,
    editRate,
    thumbsUpCount,
    thumbsDownCount,
    dailyTrend: Array.from(trendMap.values()),
    assistants,
    ruleHits,
    topSources,
    failureReasons,
    alerts,
    qualitySuggestions,
    usageStats
  }
}
