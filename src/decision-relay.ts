/**
 * 终端审批双向回流控制器（dsh-decision-dingtalk 同款机制）。
 * 监听 agent.status.changed，终端进入 blocked/waiting 时脱敏推送短码（D-101）到钉钉；
 * 支持 Orca 与钉钉双向竞态（谁先答算谁），并对钉钉回流严格校验授权裁决人白名单与终端实时状态。
 */
import type { OrcaWorkerApi, PluginEvents } from 'orca/worker'
import { sanitizeTerminalSnippet } from './guardrails'
import type { NormalizedInboundMessage } from './inbound'
import type { AuditAction, DeliveredBy, GatewayChannelConfig, PendingDecision } from './protocol'

/** 审批回流外发函数签名。 */
export type DecisionNotifySender = (params: {
  readonly target: string
  readonly targetType: 'group' | 'direct'
  readonly text: string
  readonly title: string
}) => Promise<{ ok: boolean; deliveredBy?: DeliveredBy; error?: string }>

/** 审批回流控制器外部回调与配置读取依赖。 */
export interface DecisionRelayDeps {
  /** Orca Worker API（用于调用 workspace.list / agents.list / terminal.read / terminal.sendText）。 */
  readonly orca: OrcaWorkerApi
  /** 获取当前是否开启审批回流。 */
  readonly isEnabled: () => boolean
  /** 获取当前通道与审批配置。 */
  readonly getChannelConfig: () => GatewayChannelConfig
  /** 向钉钉发送审批提示或回执的发送器。 */
  readonly sendNotification: DecisionNotifySender
  /** 记录审计日志。 */
  readonly recordAudit: (entry: {
    action: AuditAction
    summary: string
    conversationId?: string
    deliveredBy?: DeliveredBy
    detail?: string
  }) => void
  /** 当待裁决列表变更时通知 Worker 持久化并刷新面板/状态栏。 */
  readonly onDecisionsChanged: () => void
  /** 防抖毫秒数（默认 800ms，测试中可传 0）。 */
  readonly debounceMs?: number
  /** 当前时间戳函数（测试可注入）。 */
  readonly now?: () => number
}

/** 钉钉入站审批回复解析结果。 */
export interface ParsedDecisionCommand {
  /** 标准化短码（如 D-101）。 */
  readonly code: string
  /** 标准化后的最终终端输入文本。 */
  readonly mappedAnswer: string
  /** 原始用户输入答案。 */
  readonly rawAnswer: string
}

/** 处理钉钉入站审批命令的返回值。 */
export interface InboundDecisionResult {
  /** 该消息是否命中了审批指令格式（命中则不再路由给普通 Bot）。 */
  readonly handled: boolean
  /** 是否成功执行裁决。 */
  readonly resolved: boolean
  /** 原因或回执说明。 */
  readonly message?: string
}

/** 同意快捷词集合。 */
const APPROVE_SHORTCUTS = new Set(['y', 'yes', 'ok', '同意', '批准', '放行', '允许', '确认'])

/** 拒绝快捷词集合。 */
const REJECT_SHORTCUTS = new Set(['n', 'no', 'reject', 'deny', '拒绝', '取消', '不同意', '拦截'])

/**
 * 将审批快捷词归一化为终端交互输入，非快捷词保持自由文本原样返回。
 *
 * @param raw 原始用户输入答案。
 * @returns 发送给终端的最终文本。
 */
export function normalizeDecisionAnswer(raw: string): string {
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  if (APPROVE_SHORTCUTS.has(lower)) return 'y'
  if (REJECT_SHORTCUTS.has(lower)) return 'n'
  return trimmed
}

/**
 * 从钉钉入站文本中解析 `D-101 <answer>` 审批指令（自动剥离前置 @提及 文本）。
 *
 * @param text 入站消息纯文本。
 * @returns 解析出的审批指令；不匹配格式时返回 null。
 */
export function parseDecisionReplyText(text: string): ParsedDecisionCommand | null {
  const cleaned = text.replace(/^(?:@\S+\s+)+/, '').trim()
  const match = /^(D-\d+)\s+(.+)$/i.exec(cleaned)
  if (!match) return null
  const code = match[1].toUpperCase()
  const rawAnswer = match[2].trim()
  if (!rawAnswer) return null
  return {
    code,
    rawAnswer,
    mappedAnswer: normalizeDecisionAnswer(rawAnswer)
  }
}

/**
 * 终端审批双向回流控制器。
 */
export class DecisionRelayController {
  private readonly deps: DecisionRelayDeps
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private decisions: PendingDecision[] = []
  private nextSequence = 101

  /**
   * 构造终端审批回流控制器。
   *
   * @param deps 控制器依赖项。
   */
  constructor(deps: DecisionRelayDeps) {
    this.deps = deps
  }

  /**
   * 从持久化存储恢复历史审批记录与短码序号。
   *
   * @param items 已保存的审批记录数组。
   * @param nextSeq 下一个短码序号（至少 101）。
   */
  hydrate(items: readonly PendingDecision[], nextSeq?: number): void {
    this.decisions = items.slice(0, 50).map((item) => ({ ...item }))
    let maxSeq = 100
    for (const item of this.decisions) {
      const match = /^D-(\d+)$/i.exec(item.code)
      if (match) {
        maxSeq = Math.max(maxSeq, Number(match[1]))
      }
    }
    this.nextSequence = Math.max(101, nextSeq ?? maxSeq + 1, maxSeq + 1)
  }

  /**
   * 获取当前审批列表只读副本。
   *
   * @returns 按创建时间倒序排列的审批记录列表。
   */
  getDecisions(): PendingDecision[] {
    return this.decisions.map((item) => ({ ...item }))
  }

  /**
   * 获取当前处于待裁决状态的条目数量。
   *
   * @returns 待裁决数量。
   */
  getPendingCount(): number {
    return this.decisions.filter((item) => item.status === 'pending').length
  }

  /**
   * 获取当前下一个短码序号（用于持久化）。
   *
   * @returns 下一个短码整数序号。
   */
  getNextSequence(): number {
    return this.nextSequence
  }

  /**
   * 响应 Orca 的 `agent.status.changed` 事件：
   * 1. 若终端恢复 working/done，立即将对应的 pending 裁决标记为 resolved_in_orca（双向竞态）；
   * 2. 若终端进入 blocked/waiting 且已启用回流，防抖后抓取脱敏输出并推送短码至钉钉。
   *
   * @param event Orca 推送的 agent.status.changed 载荷。
   */
  handleAgentStatusChanged(event: PluginEvents['agent.status.changed']): void {
    const terminalId = event.terminalId?.trim()
    if (!terminalId) return

    const now = (this.deps.now ?? Date.now)()

    if (event.state === 'working' || event.state === 'done') {
      const pendingTimer = this.debounceTimers.get(terminalId)
      if (pendingTimer) {
        clearTimeout(pendingTimer)
        this.debounceTimers.delete(terminalId)
      }

      let changed = false
      for (const item of this.decisions) {
        if (item.terminalId === terminalId && item.status === 'pending') {
          item.status = 'resolved_in_orca'
          item.resolvedAt = now
          item.resolvedBy = 'Orca 终端已自行继续'
          changed = true
          this.deps.recordAudit({
            action: 'decision_resolved',
            summary: `审批 ${item.code} 已在 Orca 侧完成（终端状态转为 ${event.state}）`,
            detail: `terminalId=${terminalId}`
          })
        }
      }
      if (changed) {
        this.deps.onDecisionsChanged()
      }
      return
    }

    if (event.state !== 'blocked' && event.state !== 'waiting') return
    if (!this.deps.isEnabled()) return
    const target = this.deps.getChannelConfig().decisionTarget.trim()
    if (!target) return

    // 若该终端已有 pending 裁决，避免重复推送刷屏
    if (this.decisions.some((item) => item.terminalId === terminalId && item.status === 'pending')) {
      return
    }

    const existingTimer = this.debounceTimers.get(terminalId)
    if (existingTimer) clearTimeout(existingTimer)

    const debounceMs = this.deps.debounceMs ?? 800
    if (debounceMs <= 0) {
      void this.captureAndPushDecision(event, terminalId)
      return
    }

    const timer = setTimeout(() => {
      this.debounceTimers.delete(terminalId)
      void this.captureAndPushDecision(event, terminalId)
    }, debounceMs)
    this.debounceTimers.set(terminalId, timer)
  }

  /**
   * 采集工作区名称与终端末尾 30 行脱敏输出，生成短码并推送到钉钉目标会话。
   *
   * @param event 原始状态变更事件。
   * @param terminalId 目标终端 ID。
   */
  private async captureAndPushDecision(
    event: PluginEvents['agent.status.changed'],
    terminalId: string
  ): Promise<void> {
    if (!this.deps.isEnabled()) return
    const config = this.deps.getChannelConfig()
    const target = config.decisionTarget.trim()
    if (!target) return
    if (this.decisions.some((item) => item.terminalId === terminalId && item.status === 'pending')) {
      return
    }

    let workspaceName = '默认工作区'
    try {
      const wsRes = await this.deps.orca.host.call('workspace.list', {})
      const targetWsId = event.workspaceListId ?? event.workspaceId
      const matched = wsRes.workspaces.find((ws) => ws.id === targetWsId)
      if (matched) {
        workspaceName = matched.branch ? `${matched.name} (${matched.branch})` : matched.name
      }
    } catch {
      // workspace.list 失败时保留默认名称
    }

    let snippet = '（未能读取终端输出）'
    try {
      const termRes = await this.deps.orca.host.call('terminal.read', {
        terminalId,
        maxLines: 30
      })
      const sanitized = sanitizeTerminalSnippet(termRes.lines)
      if (sanitized.length > 0) {
        snippet = sanitized
      }
    } catch {
      // terminal.read 不可用时保留占位文案
    }

    const code = `D-${this.nextSequence}`
    this.nextSequence += 1
    const now = (this.deps.now ?? Date.now)()
    const agentTitle = event.title?.trim() || 'Orca 终端 Agent'

    const record: PendingDecision = {
      code,
      terminalId,
      workspaceName,
      agentTitle,
      snippet,
      status: 'pending',
      createdAt: now
    }
    this.decisions = [record, ...this.decisions].slice(0, 50)
    this.deps.onDecisionsChanged()

    const promptText = [
      `【Orca 终端待审批 ${code}】`,
      `工作区：${workspaceName}`,
      `终端：${agentTitle}`,
      `状态：${event.state}`,
      '',
      '终端末尾输出（已脱敏）：',
      snippet,
      '',
      `请授权裁决人回复「${code} y」放行、「${code} n」拒绝，或「${code} 自定义文本」输入。`
    ].join('\n')

    const sendRes = await this.deps.sendNotification({
      target,
      targetType: config.decisionTargetType,
      title: `Orca 审批 ${code}`,
      text: promptText
    })

    this.deps.recordAudit({
      action: sendRes.ok ? 'decision_pushed' : 'system_error',
      summary: sendRes.ok
        ? `已推送终端审批 ${code}（${workspaceName} / ${agentTitle}）`
        : `推送终端审批 ${code} 失败：${sendRes.error ?? '未知错误'}`,
      conversationId: target,
      deliveredBy: sendRes.deliveredBy
    })
  }

  /**
   * 尝试将一条钉钉入站消息作为审批回流指令处理。
   * 严格执行：1) 授权裁决人白名单校验；2) pending 状态校验；3) agents.list 二次实时状态校验；4) terminal.sendText。
   *
   * @param message 标准钉钉入站消息。
   * @returns 审批指令处理结果。
   */
  async handleInboundMessage(message: NormalizedInboundMessage): Promise<InboundDecisionResult> {
    const parsed = parseDecisionReplyText(message.text)
    if (!parsed) {
      return { handled: false, resolved: false }
    }

    const config = this.deps.getChannelConfig()
    const whitelist = config.approverOpenDingTalkIds.map((id) => id.trim()).filter(Boolean)
    const senderCandidates = new Set(
      [message.senderOpenDingTalkId, message.senderUserId ?? '']
        .map((id) => id.trim())
        .filter(Boolean)
    )
    const isAuthorized = whitelist.length > 0 && whitelist.some((id) => senderCandidates.has(id))

    if (!isAuthorized) {
      const reason =
        whitelist.length === 0
          ? `拒绝 ${parsed.code}：未配置授权裁决人白名单（approverOpenDingTalkIds 为空）`
          : `拒绝 ${parsed.code}：发送人 ${message.senderName} (${message.senderOpenDingTalkId}) 不在授权裁决人白名单内`
      this.deps.recordAudit({
        action: 'decision_rejected',
        summary: reason,
        conversationId: message.conversationId
      })
      return { handled: true, resolved: false, message: reason }
    }

    const record = this.decisions.find((item) => item.code === parsed.code)
    if (!record) {
      const reason = `未找到审批编号 ${parsed.code}`
      this.deps.recordAudit({
        action: 'decision_rejected',
        summary: reason,
        conversationId: message.conversationId
      })
      return { handled: true, resolved: false, message: reason }
    }

    if (record.status !== 'pending') {
      const reason = `审批 ${parsed.code} 已结束（当前状态：${record.status}），忽略过期钉钉回流`
      this.deps.recordAudit({
        action: 'decision_rejected',
        summary: reason,
        conversationId: message.conversationId
      })
      await this.sendReceipt(config, `${parsed.code} 已在先处理完成（${record.status}），本次回复已忽略。`)
      return { handled: true, resolved: false, message: reason }
    }

    const stillBlocked = await this.verifyTerminalStillWaiting(record.terminalId)
    const now = (this.deps.now ?? Date.now)()
    if (!stillBlocked) {
      record.status = 'resolved_in_orca'
      record.resolvedAt = now
      record.resolvedBy = 'Orca 侧已先解除阻塞'
      this.deps.onDecisionsChanged()
      const reason = `审批 ${parsed.code} 对应的终端已不再等待输入，标记为 resolved_in_orca 并拒绝过期回流`
      this.deps.recordAudit({
        action: 'decision_rejected',
        summary: reason,
        conversationId: message.conversationId
      })
      await this.sendReceipt(config, `${parsed.code} 对应终端已在 Orca 中继续运行，本次钉钉回复已忽略。`)
      return { handled: true, resolved: false, message: reason }
    }

    await this.deps.orca.host.call('terminal.sendText', {
      terminalId: record.terminalId,
      text: parsed.mappedAnswer,
      enter: true
    })

    record.status = 'resolved_in_dingtalk'
    record.resolvedAt = now
    record.answer = parsed.mappedAnswer
    record.resolvedBy = `钉钉：${message.senderName}`
    this.deps.onDecisionsChanged()

    this.deps.recordAudit({
      action: 'decision_resolved',
      summary: `已通过钉钉完成审批 ${parsed.code}（输入：${parsed.mappedAnswer}，裁决人：${message.senderName}）`,
      conversationId: message.conversationId
    })

    await this.sendReceipt(
      config,
      `已执行 ${parsed.code}：向终端「${record.agentTitle}」发送「${parsed.mappedAnswer}」。`
    )
    return { handled: true, resolved: true, message: `已执行 ${parsed.code}` }
  }

  /**
   * 在 Orca 面板内直接裁决一条待审批项。
   *
   * @param code 短码（如 D-101）。
   * @param rawAnswer 面板输入的答案或快捷动作（y / n / 自定义文本）。
   * @returns 执行结果与错误原因。
   */
  async resolveFromPanel(code: string, rawAnswer: string): Promise<{ ok: boolean; error?: string }> {
    const normalizedCode = code.trim().toUpperCase()
    const record = this.decisions.find((item) => item.code === normalizedCode)
    if (!record) return { ok: false, error: `未找到审批项 ${normalizedCode}` }
    if (record.status !== 'pending') {
      return { ok: false, error: `审批项 ${normalizedCode} 已结束（${record.status}）` }
    }

    const answer = normalizeDecisionAnswer(rawAnswer)
    if (!answer) return { ok: false, error: '审批回复内容不能为空' }

    const stillBlocked = await this.verifyTerminalStillWaiting(record.terminalId)
    const now = (this.deps.now ?? Date.now)()
    if (!stillBlocked) {
      record.status = 'resolved_in_orca'
      record.resolvedAt = now
      record.resolvedBy = 'Orca 终端已不再等待'
      this.deps.onDecisionsChanged()
      return { ok: false, error: `终端 ${record.terminalId} 已不再处于 blocked/waiting 状态` }
    }

    await this.deps.orca.host.call('terminal.sendText', {
      terminalId: record.terminalId,
      text: answer,
      enter: true
    })

    record.status = 'resolved_in_orca'
    record.resolvedAt = now
    record.answer = answer
    record.resolvedBy = 'Orca 面板'
    this.deps.onDecisionsChanged()

    this.deps.recordAudit({
      action: 'decision_resolved',
      summary: `已在 Orca 面板完成审批 ${record.code}（输入：${answer}）`,
      detail: `terminalId=${record.terminalId}`
    })
    return { ok: true }
  }

  /**
   * 通过 `agents.list` 二次校验目标终端当前仍处于 blocked 或 waiting 状态。
   *
   * @param terminalId 目标终端 ID。
   * @returns 确认仍处于等待输入状态时返回 true。
   */
  private async verifyTerminalStillWaiting(terminalId: string): Promise<boolean> {
    try {
      const res = await this.deps.orca.host.call('agents.list', {})
      const agent = res.agents.find((item) => item.terminalId === terminalId)
      if (!agent) return false
      return agent.state === 'blocked' || agent.state === 'waiting'
    } catch {
      return false
    }
  }

  /**
   * 向配置的钉钉审批目标会话发送状态回执。
   *
   * @param config 通道配置。
   * @param text 回执文本。
   */
  private async sendReceipt(config: GatewayChannelConfig, text: string): Promise<void> {
    const target = config.decisionTarget.trim()
    if (!target) return
    await this.deps.sendNotification({
      target,
      targetType: config.decisionTargetType,
      title: 'Orca 审批回执',
      text
    })
  }

  /**
   * 清理所有未触发的防抖定时器（用于 deactivate）。
   */
  dispose(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer)
    }
    this.debounceTimers.clear()
  }
}
