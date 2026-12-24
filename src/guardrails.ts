/**
 * 出站安全护栏、一次性 replyToken 管理与每会话速率限制模块。
 * 负责剥离内部助手前缀、拦截敏感路径/内网地址/密钥/代码块、原子消费 replyToken 及按会话限流。
 */
import { randomBytes } from 'node:crypto'
import type { ReplyMode, WriteMode } from './protocol'

/** 默认一次性 replyToken 有效期（5 分钟）。 */
export const DEFAULT_REPLY_TOKEN_TTL_MS = 5 * 60 * 1000

/** 出站护栏评估选项。 */
export interface GuardrailOptions {
  /** 是否拦截 Markdown 代码块（```）。 */
  readonly blockCodeBlocks: boolean
}

/** 出站护栏评估结果。 */
export interface GuardrailResult {
  /** 剥离内部前缀后的待发文本。 */
  readonly sanitizedText: string
  /** 是否被剥离了内部系统前缀。 */
  readonly prefixStripped: boolean
  /** 是否命中任何出站拦截规则。 */
  readonly blocked: boolean
  /** 命中的具体拦截原因列表。 */
  readonly reasons: readonly string[]
}

/** 与一次性 replyToken 严格绑定的原始会话上下文。 */
export interface ReplyTokenContext {
  /** 保留投递时的平台，不受后续会话切换影响。 */
  readonly platform?: import('./protocol').SourceRecord['platform']
  /** 接管前已经交给助理的请求只能转待审，恢复后也不自动补发。 */
  manualReview?: boolean
  /** 仅允许写回候选的原稿 ID，不能进入自动发送分支。 */
  readonly rewriteId?: string
  /** 一次性随机 token 字符串。 */
  readonly token: string
  /** 关联稳定消息来源键（sourceKey）。 */
  readonly sourceKey?: string
  /** 严格锁定的原始钉钉会话 ID。 */
  readonly conversationId: string
  /** 原始会话名称。 */
  readonly chatName: string
  /** 原始事件类型。 */
  readonly eventType: 'direct' | 'at_me' | 'group'
  /** 原始发送人 openDingTalkId。 */
  readonly senderOpenDingTalkId: string
  /** 可选原始发送人企业 userId。 */
  readonly senderUserId?: string
  /** 原始发送人显示名。 */
  readonly senderName: string
  /** 原始钉钉消息 ID。 */
  readonly messageId: string
  /** 命中的路由绑定规则 ID。 */
  readonly bindingId: string
  /** 处理该消息的 Orca Bot 名称。 */
  readonly botName: string
  /** 原始入站文本摘要。 */
  readonly inboundText: string
  /** 可选的 Stream sessionWebhook。 */
  readonly sessionWebhook?: string
  /** sessionWebhook 过期毫秒时间戳。 */
  readonly sessionWebhookExpiredTime?: number
  /** 绑定规则或来源指定的写通道模式。 */
  readonly writeMode: WriteMode
  /** 本次消息生效的回复策略（可选，缺省按绑定规则或全局默认）。 */
  readonly replyMode?: ReplyMode
  /** 本次消息生效的置信度阈值（0.4–1.0，可选）。 */
  readonly confidenceThreshold?: number
  /** 是否为本地演练（Dry-Run）签发的 Token；为 true 时物理跳过真实钉钉外发。 */
  readonly dryRun?: boolean
  /** 命中的知识库条目标题（用于回复依据展示）。 */
  readonly knowledgeRefs?: readonly string[]
  /** 命中的路由规则名称（用于回复依据展示）。 */
  readonly ruleName?: string
  /** 网关收到入站消息的本机毫秒时间戳（用于分段耗时统计）。 */
  readonly inboundReceivedAt?: number
  /** 网关完成向 Orca Bot 投递（`orca orchestration send` 返回）的本机毫秒时间戳。 */
  botDeliveredAt?: number
  /** 签发时间戳（毫秒）。 */
  readonly issuedAt: number
  /** 过期时间戳（毫秒）。 */
  readonly expiresAt: number
}

/** 一次性 replyToken 消费校验结果。 */
export type ConsumeTokenResult =
  | { readonly ok: true; readonly context: ReplyTokenContext }
  | { readonly ok: false; readonly code: 'invalid_token' | 'expired_token' | 'already_used'; readonly message: string }

/** 需从出站文本开头自动剥离的内部助手/工具话术正则列表。 */
const LEADING_INTERNAL_PREFIX_PATTERNS: readonly RegExp[] = [
  /^\s*主人[，,：:\s]*本轮使用工具[：:][^\n]*(?:\r?\n)+/,
  /^\s*主人[，,：:\s]*\r?\n\s*本轮使用工具[：:][^\n]*(?:\r?\n)+/,
  /^\s*本轮使用工具[：:][^\n]*(?:\r?\n)+/,
  /^\s*主人[，,！!：:\s]+(?=\S)/
]

/** 敏感规则匹配项定义。 */
interface GuardrailPattern {
  readonly label: string
  readonly regex: RegExp
}

/** 固定启用的敏感信息拦截规则。 */
const SENSITIVE_PATTERNS: readonly GuardrailPattern[] = [
  {
    label: '包含本机文件系统路径',
    regex:
      /(?:^|[\s(`'"［【（])(?:\/Users\/[^\s)'"`]+|\/home\/[^\s)'"`]+|\/private\/[^\s)'"`]+|\/var\/[^\s)'"`]+|\/etc\/[^\s)'"`]+|~\/\.orca(?:\/[^\s)'"`]*)?|~\/\.ssh(?:\/[^\s)'"`]*)?|~\/\.local(?:\/[^\s)'"`]*)?|[A-Za-z]:\\Users\\[^\s)'"`]+)/
  },
  {
    label: '包含回环或内网 IP 地址',
    regex:
      /(?:^|[^0-9A-Za-z._-])(?:127\.0\.0\.1|0\.0\.0\.0|localhost(?::\d+)?|::1|10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?=$|[^0-9A-Za-z._-])/i
  },
  {
    label: '包含疑似密钥或鉴权 Token',
    regex:
      /(?:\borcawh_[A-Za-z0-9_-]{6,}\b|\bsk-[A-Za-z0-9_-]{8,}\b|\bghp_[A-Za-z0-9]{10,}\b|\bxox[baprs]-[A-Za-z0-9-]{8,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----)/i
  }
]

/**
 * 剥离文本开头的内部助手称呼与工具声明前缀。
 *
 * @param raw 原始回复文本。
 * @returns 清理后的文本与是否发生剥离标记。
 */
export function stripInternalPrefixes(raw: string): { text: string; stripped: boolean } {
  let current = raw
  let stripped = false
  let changed = true
  while (changed) {
    changed = false
    for (const pattern of LEADING_INTERNAL_PREFIX_PATTERNS) {
      const next = current.replace(pattern, '')
      if (next !== current) {
        current = next
        stripped = true
        changed = true
      }
    }
  }
  return { text: current.trim(), stripped }
}

/**
 * 对即将发往钉钉的回复正文执行出站安全护栏检查。
 * 先剥离内部系统前缀，再检测本机路径、回环/私网 IP、密钥 Token 及可选代码块。
 *
 * @param text 待发送的原始文本。
 * @param options 护栏选项（是否拦截代码块）。
 * @returns 护栏检查结果（包含清理后文本、是否拦截及拦截原因列表）。
 */
export function evaluateOutboundGuardrails(
  text: string,
  options: GuardrailOptions
): GuardrailResult {
  const { text: sanitizedText, stripped } = stripInternalPrefixes(text)
  const reasons: string[] = []

  if (sanitizedText.length === 0) {
    reasons.push('回复正文为空')
  }

  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.regex.test(sanitizedText)) {
      reasons.push(rule.label)
    }
  }

  if (options.blockCodeBlocks && /```/.test(sanitizedText)) {
    reasons.push('包含代码块（已启用代码块拦截）')
  }

  return {
    sanitizedText,
    prefixStripped: stripped,
    blocked: reasons.length > 0,
    reasons
  }
}

/**
 * 对终端输出片段执行脱敏处理，替换本机路径、私网地址和密钥 Token，用于终端审批回流推送。
 *
 * @param lines 终端末尾若干行输出。
 * @param maxChars 最大输出字符数（默认 1200）。
 * @returns 脱敏且截断后的纯文本片段。
 */
export function sanitizeTerminalSnippet(lines: readonly string[], maxChars = 1200): string {
  const raw = lines.join('\n')
  const redacted = raw
    .replace(/\/Users\/[^\s)'"`]+/g, '<local-path>')
    .replace(/\/home\/[^\s)'"`]+/g, '<local-path>')
    .replace(/~\/\.(?:orca|ssh|local)(?:\/[^\s)'"`]*)?/g, '<local-path>')
    .replace(/[A-Za-z]:\\Users\\[^\s)'"`]+/g, '<local-path>')
    .replace(/\b(?:orcawh_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9]+|AKIA[0-9A-Z]{16})\b/g, '<redacted-secret>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer <redacted-token>')
    .replace(
      /\b(?:127\.0\.0\.1|0\.0\.0\.0|10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
      '<internal-ip>'
    )
    .trim()

  if (redacted.length <= maxChars) return redacted
  return `…\n${redacted.slice(-maxChars)}`
}

/**
 * 按钉钉会话维度的滑动 60 秒窗口限流器。
 */
export class ConversationRateLimiter {
  private readonly timestampsByConversation = new Map<string, number[]>()
  private readonly windowMs: number

  /**
   * 构造会话限流器。
   *
   * @param windowMs 限流统计窗口毫秒数（默认 60000 毫秒）。
   */
  constructor(windowMs = 60_000) {
    this.windowMs = windowMs
  }

  /**
   * 尝试为指定会话申请一次自动发送配额；若超限则拒绝且不写入记录。
   *
   * @param conversationId 钉钉会话 ID。
   * @param maxPerMinute 每分钟允许的最大自动回复数。
   * @param now 当前毫秒时间戳。
   * @returns 是否放行以及窗口内当前已用次数。
   */
  tryAcquire(
    conversationId: string,
    maxPerMinute: number,
    now = Date.now()
  ): { allowed: boolean; currentCount: number } {
    const limit = Math.max(1, Math.floor(maxPerMinute))
    const cutoff = now - this.windowMs
    const existing = this.timestampsByConversation.get(conversationId) ?? []
    const active = existing.filter((ts) => ts > cutoff)

    if (active.length >= limit) {
      this.timestampsByConversation.set(conversationId, active)
      return { allowed: false, currentCount: active.length }
    }

    active.push(now)
    this.timestampsByConversation.set(conversationId, active)
    return { allowed: true, currentCount: active.length }
  }

  /**
   * 清空所有会话的限流记录。
   */
  clear(): void {
    this.timestampsByConversation.clear()
  }
}

/**
 * 一次性 replyToken 存储器：负责签发、TTL 过期清理、原子单次消费与防重放。
 */
export class ReplyTokenStore {
  private readonly activeTokens = new Map<string, ReplyTokenContext>()
  private readonly consumedTokens = new Map<string, number>()
  private readonly ttlMs: number

  /**
   * 构造一次性 replyToken 存储器。
   *
   * @param ttlMs Token 默认存活时间（毫秒，默认 5 分钟）。
   */
  constructor(ttlMs = DEFAULT_REPLY_TOKEN_TTL_MS) {
    this.ttlMs = ttlMs
  }

  /**
   * 为一条已路由的入站钉钉消息签发一次性 replyToken，严格绑定原始会话与发送者上下文。
   *
   * @param params 需绑定的原始会话上下文字段。
   * @param now 当前毫秒时间戳。
   * @returns 签发后的完整 ReplyTokenContext。
   */
  issue(
    params: Omit<ReplyTokenContext, 'token' | 'issuedAt' | 'expiresAt'>,
    now = Date.now()
  ): ReplyTokenContext {
    this.prune(now)
    const token = `dtk_${randomBytes(18).toString('hex')}`
    const context: ReplyTokenContext = {
      ...params,
      token,
      issuedAt: now,
      expiresAt: now + this.ttlMs
    }
    this.activeTokens.set(token, context)
    return context
  }

  /**
   * 将当前来源在途的自动回复转为人工审核，其他会话不受影响。
   * @param sourceKey 被接管的来源键。
   */
  requireReview(sourceKey: string): void {
    for (const context of this.activeTokens.values()) {
      if (context.sourceKey === sourceKey && !context.dryRun) context.manualReview = true
    }
  }

  /**
   * 记录指定 replyToken 已完成向 Orca Bot 投递的本机毫秒时间戳，供后续回调精确计算 `gatewayInMs` 与 `botThinkMs`。
   *
   * @param token 已签发的 replyToken。
   * @param deliveredAt 投递完成的本机毫秒时间戳（默认 `Date.now()`）。
   */
  markDelivered(token: string, deliveredAt = Date.now()): void {
    const context = this.activeTokens.get(token.trim())
    if (!context) return
    context.botDeliveredAt = deliveredAt
  }

  /**
   * 原子校验并消费一个 replyToken：成功消费后立即失效，二次使用直接判定为防重放拒绝。
   *
   * @param token 调用方提交的 replyToken。
   * @param now 当前毫秒时间戳。
   * @returns 消费结果（成功返回绑定上下文，失败返回错误码与原因）。
   */
  consume(token: string, now = Date.now()): ConsumeTokenResult {
    this.prune(now)
    const trimmed = token.trim()
    if (trimmed.length === 0) {
      return { ok: false, code: 'invalid_token', message: '缺少有效的 replyToken' }
    }

    if (this.consumedTokens.has(trimmed)) {
      return {
        ok: false,
        code: 'already_used',
        message: '该 replyToken 已被消费，禁止重复提交'
      }
    }

    const context = this.activeTokens.get(trimmed)
    if (!context) {
      return {
        ok: false,
        code: 'invalid_token',
        message: 'replyToken 无效或已失效'
      }
    }

    this.activeTokens.delete(trimmed)
    if (now > context.expiresAt) {
      return {
        ok: false,
        code: 'expired_token',
        message: 'replyToken 已超过 5 分钟有效期'
      }
    }

    this.consumedTokens.set(trimmed, now + this.ttlMs)
    return { ok: true, context }
  }

  /**
   * 清理已过期的活跃与已消费 Token 记录。
   *
   * @param now 当前毫秒时间戳。
   */
  prune(now = Date.now()): void {
    for (const [token, ctx] of this.activeTokens.entries()) {
      if (now > ctx.expiresAt) {
        this.activeTokens.delete(token)
      }
    }
    for (const [token, retainUntil] of this.consumedTokens.entries()) {
      if (now > retainUntil) {
        this.consumedTokens.delete(token)
      }
    }
  }

  /**
   * 清空全部 Token 状态。
   */
  clear(): void {
    this.activeTokens.clear()
    this.consumedTokens.clear()
  }
}
