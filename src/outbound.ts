/**
 * 钉钉出站执行器与本机机器人检测模块。
 * 默认写入模式为 dws_user（直接以 dws 个人身份回复，群聊自动 @ 原发送人，开箱即用）；
 * 保留企业机器人读写分离高级选项（auto_bot / stream_webhook / dws_bot），在 auto_bot 模式下仅当显式开启 allowUserFallback 才允许降级用户身份发信。
 */
import { createHash } from 'node:crypto'
import { buildDwsChildEnv } from './inbound'
import type { DeliveredBy, DetectedDingTalkBot, MessageReadStatus, WriteMode } from './protocol'
import { defaultExecFileRunner, type ExecFileRunner } from './routing'

/** 钉钉出站发送请求参数。 */
export interface OutboundReplyRequest {
  /** 目标钉钉会话 ID（群聊 openConversationId 或单聊会话 ID）。 */
  readonly conversationId: string
  /** 目标会话类型（direct / at_me / group）。 */
  readonly eventType: 'direct' | 'at_me' | 'group'
  /** 回复正文（Markdown / 纯文本）。 */
  readonly text: string
  /** 消息标题（省略时由正文首行推导）。 */
  readonly title?: string
  /** 原消息 ID（群聊 Bot 引用回复时使用）。 */
  readonly messageId?: string
  /** 目标或原发送人 openDingTalkId。 */
  readonly senderOpenDingTalkId?: string
  /** 可选目标或原发送人企业 userId。 */
  readonly senderUserId?: string
  /** 可选 Stream sessionWebhook。 */
  readonly sessionWebhook?: string
  /** sessionWebhook 过期毫秒时间戳。 */
  readonly sessionWebhookExpiredTime?: number
  /** 规则指定的写通道模式。 */
  readonly writeMode: WriteMode
  /** 全局是否允许降级为用户身份发信。 */
  readonly allowUserFallback: boolean
  /** 用户降级发信时是否附加 AI 角标。 */
  readonly aiTagOnUserFallback: boolean
  /** 幂等键种子（用于用户降级发信的 --idempotency-key）。 */
  readonly idempotencySeed?: string
  /** 可选引用回复的原消息 openMessageId（dws_user 引用回复时使用）。 */
  readonly quoteMessageId?: string
  /** 可选引用回复的原消息发送人 openDingTalkId（dws_user 引用回复时使用）。 */
  readonly quoteSenderOpenId?: string
}

/** 钉钉出站执行器依赖配置。 */
export interface OutboundExecutorDeps {
  /** 本机 dws 可执行路径。 */
  readonly dwsBin: string
  /** 可选 dws 多组织 profile。 */
  readonly dwsProfile?: string
  /** 加密存储的 robotCode。 */
  readonly robotCode?: string | null
  /** 加密存储的 clientId（AppKey）。 */
  readonly clientId?: string | null
  /** 加密存储的 clientSecret（AppSecret）。 */
  readonly clientSecret?: string | null
  /** 可选自定义 fetch 实现（测试注入）。 */
  readonly fetchImpl?: typeof fetch
  /** 可选自定义外部命令执行器（测试注入）。 */
  readonly execRunner?: ExecFileRunner
  /** 可选当前时间戳函数。 */
  readonly now?: () => number
}

/** 钉钉出站发送结果。 */
export interface OutboundReplyResult {
  /** 是否发送成功。 */
  readonly ok: boolean
  /** 实际使用的出站通道标识（成功时提供）。 */
  readonly deliveredBy?: DeliveredBy
  /** 钉钉返回的已发消息 ID（openMessageId / messageId，用于撤回或查已读）。 */
  readonly sentMessageId?: string
  /** 失败原因描述。 */
  readonly error?: string
}

/**
 * 从 dws 发信命令的 JSON 输出中提取已发送消息的 openMessageId / messageId。
 *
 * @param stdout dws 标准输出文本。
 * @returns 提取到的消息 ID，无则返回 undefined。
 */
export function extractSentMessageId(stdout: string): string | undefined {
  const trimmed = stdout.trim()
  if (!trimmed) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const candidates: Record<string, unknown>[] = []
    if (isRecord(parsed)) {
      candidates.push(parsed)
      if (isRecord(parsed.result)) candidates.push(parsed.result)
      if (isRecord(parsed.data)) candidates.push(parsed.data)
    }
    for (const obj of candidates) {
      for (const key of ['openMessageId', 'openMsgId', 'messageId', 'msgId', 'processQueryKey']) {
        const val = obj[key]
        if (typeof val === 'string' && val.trim().length > 0) {
          return val.trim()
        }
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * 判断未知值是否为普通键值对象。
 *
 * @param value 待判断值。
 * @returns 为非数组普通对象时返回 true。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 从回复正文推导出简短稳定的 Markdown 标题。
 *
 * @param text 回复正文。
 * @param explicitTitle 显式指定的标题。
 * @returns 清理后的标题（最多 32 字符）。
 */
function deriveTitle(text: string, explicitTitle?: string): string {
  const candidate = (explicitTitle ?? '').trim() || text.split(/\r?\n/)[0]?.trim() || '回复通知'
  const cleaned = candidate.replace(/^[#>*\-\s]+/, '').trim()
  return (cleaned || '回复通知').slice(0, 32)
}

/**
 * 生成确定性的 24 小时幂等键（用于 dws chat message send --idempotency-key）。
 *
 * @param seed 幂等种子字符串。
 * @returns 前缀为 orca-dg- 的定长哈希幂等键。
 */
export function buildDeterministicIdempotencyKey(seed: string): string {
  return `orca-dg-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`
}

/**
 * 判断 sessionWebhook 是否为合法的钉钉 HTTPS 地址且尚未过期（预留 10 秒安全余量）。
 * 仅允许 `https://` 协议且主机名属于 `dingtalk.com` 或 `*.dingtalk.com`，防止异常 URL 触发非预期外发请求。
 *
 * @param webhook sessionWebhook URL。
 * @param expiredTime 过期毫秒时间戳。
 * @param now 当前毫秒时间戳。
 * @returns 可用时返回 true。
 */
export function isSessionWebhookUsable(
  webhook: string | undefined,
  expiredTime: number | undefined,
  now: number
): webhook is string {
  if (!webhook) return false
  const trimmed = webhook.trim()
  if (trimmed.length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  const hostname = parsed.hostname.toLowerCase()
  if (parsed.protocol !== 'https:' || (hostname !== 'dingtalk.com' && !hostname.endsWith('.dingtalk.com'))) {
    return false
  }
  if (expiredTime !== undefined && now >= expiredTime - 10_000) return false
  return true
}

/**
 * 构造 `dws chat message send-by-bot` 的命令行参数数组。
 *
 * @param req 出站请求参数。
 * @param deps 凭证与配置依赖。
 * @returns 参数数组；缺少必填定位参数时返回 null 及错误说明。
 */
export function buildDwsBotSendArgs(
  req: OutboundReplyRequest,
  deps: Pick<OutboundExecutorDeps, 'robotCode' | 'clientId' | 'clientSecret' | 'dwsProfile'>
): { args: string[]; error?: undefined } | { args: null; error: string } {
  const robotCode = (deps.robotCode ?? '').trim()
  if (!robotCode) {
    return { args: null, error: '未配置钉钉机器人 robotCode' }
  }

  const args = ['chat', 'message', 'send-by-bot', '--robot-code', robotCode]
  const title = deriveTitle(req.text, req.title)

  if (req.eventType === 'direct') {
    const openId = (req.senderOpenDingTalkId ?? '').trim()
    const userId = (req.senderUserId ?? '').trim()
    if (openId) {
      args.push('--open-dingtalk-ids', openId)
    } else if (userId) {
      args.push('--users', userId)
    } else {
      return { args: null, error: '单聊 Bot 发送缺少接收人 openDingTalkId 或 userId' }
    }
    args.push('--title', title, '--text', req.text)
  } else {
    if (!req.conversationId.trim()) {
      return { args: null, error: '群聊 Bot 发送缺少 conversationId' }
    }
    args.push('--conversation-id', req.conversationId.trim())
    const refMsg = (req.messageId ?? '').trim()
    const refSender = (req.senderOpenDingTalkId ?? '').trim()
    if (refMsg && refSender) {
      args.push('--reply', refMsg, '--ref-sender', refSender)
    } else {
      args.push('--title', title)
    }
    args.push('--text', req.text)
  }

  const clientId = (deps.clientId ?? '').trim()
  const clientSecret = (deps.clientSecret ?? '').trim()
  if (clientId && clientSecret) {
    args.push('--client-id', clientId, '--client-secret', clientSecret)
  }
  const profile = (deps.dwsProfile ?? '').trim()
  if (profile) {
    args.push('--profile', profile)
  }

  return { args }
}

/**
 * 构造用户身份降级发信 `dws chat message send` 的命令行参数数组。
 *
 * @param req 出站请求参数。
 * @param dwsProfile 可选多组织 profile。
 * @returns 参数数组或错误信息。
 */
export function buildDwsUserSendArgs(
  req: OutboundReplyRequest,
  dwsProfile?: string
): { args: string[]; error?: undefined } | { args: null; error: string } {
  const seed =
    req.idempotencySeed ||
    `${req.conversationId}|${req.messageId ?? ''}|${req.quoteMessageId ?? ''}|${req.senderOpenDingTalkId ?? ''}|${req.text}`
  const idempotencyKey = buildDeterministicIdempotencyKey(seed)
  const aiTagFlag = `--ai-tag=${req.aiTagOnUserFallback ? 'true' : 'false'}`

  const quoteMsgId = (req.quoteMessageId ?? '').trim()
  const quoteSender = (req.quoteSenderOpenId ?? '').trim()
  const convId = req.conversationId.trim()

  // 当显式指定引用消息 ID + 原发送人 + 会话 ID 时，使用 dws chat message reply
  if (quoteMsgId && quoteSender && convId) {
    const args = [
      'chat',
      'message',
      'reply',
      aiTagFlag,
      '--uuid',
      idempotencyKey,
      '--group',
      convId,
      '--ref-msg-id',
      quoteMsgId,
      '--ref-sender',
      quoteSender
    ]
    let content = req.text
    if (req.eventType !== 'direct') {
      const atOpenId = (req.senderOpenDingTalkId ?? '').trim()
      if (atOpenId) {
        args.push('--at-open-dingtalk-ids', atOpenId)
        const placeholder = `<@${atOpenId}>`
        if (!content.includes(placeholder)) {
          content = `${placeholder} ${content}`
        }
      }
    }
    args.push('--content', content)
    const profile = (dwsProfile ?? '').trim()
    if (profile) {
      args.push('--profile', profile)
    }
    return { args }
  }

  const args = ['chat', 'message', 'send', aiTagFlag, '--idempotency-key', idempotencyKey]
  let content = req.text

  if (req.eventType === 'direct') {
    const openId = (req.senderOpenDingTalkId ?? '').trim()
    const userId = (req.senderUserId ?? '').trim()
    if (openId) {
      args.push('--open-dingtalk-id', openId)
    } else if (userId) {
      args.push('--user', userId)
    } else {
      return { args: null, error: '单聊用户降级发送缺少 openDingTalkId 或 userId' }
    }
  } else {
    if (!convId) {
      return { args: null, error: '群聊用户降级发送缺少 conversationId' }
    }
    args.push('--conversation-id', convId)
    const atOpenId = (req.senderOpenDingTalkId ?? '').trim()
    if (atOpenId) {
      args.push('--at-open-dingtalk-ids', atOpenId)
      const placeholder = `<@${atOpenId}>`
      if (!content.includes(placeholder)) {
        content = `${placeholder} ${content}`
      }
    }
  }

  args.push('--content', content)
  const profile = (dwsProfile ?? '').trim()
  if (profile) {
    args.push('--profile', profile)
  }
  return { args }
}

/**
 * 执行钉钉出站回复：按读写分离策略依次尝试允许的写通道。
 *
 * @param req 出站回复请求。
 * @param deps 底层依赖（dws 路径、密钥、fetch、execRunner）。
 * @returns 投递结果及实际使用的通道 deliveredBy。
 */
export async function sendDingTalkReply(
  req: OutboundReplyRequest,
  deps: OutboundExecutorDeps
): Promise<OutboundReplyResult> {
  const now = (deps.now ?? Date.now)()
  const fetchImpl = deps.fetchImpl ?? fetch
  const execRunner = deps.execRunner ?? defaultExecFileRunner

  const tryStreamWebhook = async (): Promise<OutboundReplyResult | null> => {
    if (!isSessionWebhookUsable(req.sessionWebhook, req.sessionWebhookExpiredTime, now)) {
      return null
    }
    const title = deriveTitle(req.text, req.title)
    try {
      const response = await fetchImpl(req.sessionWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title, text: req.text }
        })
      })
      if (!response.ok) {
        return { ok: false, error: `sessionWebhook 投递失败：HTTP ${response.status}` }
      }
      return { ok: true, deliveredBy: 'stream_webhook' }
    } catch (error) {
      return {
        ok: false,
        error: `sessionWebhook 请求异常：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  const tryDwsBot = async (): Promise<OutboundReplyResult | null> => {
    const built = buildDwsBotSendArgs(req, deps)
    if (!built.args) {
      return req.writeMode === 'dws_bot' ? { ok: false, error: built.error } : null
    }
    const res = await execRunner(deps.dwsBin, built.args, buildDwsChildEnv())
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: `dws Bot 发送失败：${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
      }
    }
    const sentMessageId = extractSentMessageId(res.stdout)
    return { ok: true, deliveredBy: 'dws_bot', ...(sentMessageId ? { sentMessageId } : {}) }
  }

  const tryDwsUser = async (): Promise<OutboundReplyResult> => {
    const userAllowed =
      req.allowUserFallback || req.writeMode === 'dws_user' || req.writeMode === 'user'
    if (!userAllowed) {
      return {
        ok: false,
        error: '未启用用户身份降级发信（allowUserFallback=false），且无可用 Bot 写通道'
      }
    }
    const built = buildDwsUserSendArgs(req, deps.dwsProfile)
    if (!built.args) {
      return { ok: false, error: built.error }
    }
    const res = await execRunner(deps.dwsBin, built.args, buildDwsChildEnv())
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: `dws 个人身份发送失败：${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
      }
    }
    const sentMessageId = extractSentMessageId(res.stdout)
    return { ok: true, deliveredBy: 'dws_user', ...(sentMessageId ? { sentMessageId } : {}) }
  }

  if (req.writeMode === 'stream_webhook') {
    const res = await tryStreamWebhook()
    return res ?? { ok: false, error: '当前消息缺少未过期的 Stream sessionWebhook' }
  }

  if (req.writeMode === 'dws_bot') {
    const res = await tryDwsBot()
    return res ?? { ok: false, error: '未配置可用的钉钉机器人 robotCode' }
  }

  if (req.writeMode === 'dws_user' || req.writeMode === 'user') {
    return tryDwsUser()
  }

  // auto_bot：优先未过期 sessionWebhook -> 其次 dws Bot -> 仅在开启 allowUserFallback 时降级 dws_user
  const webhookRes = await tryStreamWebhook()
  if (webhookRes?.ok) return webhookRes

  const botRes = await tryDwsBot()
  if (botRes?.ok) return botRes

  if (req.allowUserFallback) {
    return tryDwsUser()
  }

  const reason =
    botRes?.error ||
    webhookRes?.error ||
    '未配置 robotCode 且无可用 sessionWebhook，同时已禁止用户身份降级（allowUserFallback=false）'
  return { ok: false, error: reason }
}

/**
 * 解析 `dws chat bot search -f json` 的输出为本机可用钉钉机器人列表。
 *
 * @param stdout dws 标准输出文本。
 * @returns 机器人摘要列表。
 */
export function parseDwsBotSearchOutput(stdout: string): DetectedDingTalkBot[] {
  const parsed: unknown = JSON.parse(stdout.trim())
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.robotList)
      ? parsed.robotList
      : isRecord(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : isRecord(parsed) && Array.isArray(parsed.list)
          ? parsed.list
          : isRecord(parsed) && Array.isArray(parsed.robots)
            ? parsed.robots
            : isRecord(parsed) && isRecord(parsed.data) && Array.isArray(parsed.data.robotList)
              ? parsed.data.robotList
              : isRecord(parsed) && isRecord(parsed.data) && Array.isArray(parsed.data.items)
                ? parsed.data.items
                : isRecord(parsed) &&
                    isRecord(parsed.result) &&
                    Array.isArray(parsed.result.robotList)
                  ? parsed.result.robotList
                  : isRecord(parsed) &&
                      isRecord(parsed.result) &&
                      Array.isArray(parsed.result.items)
                    ? parsed.result.items
                    : []

  const bots: DetectedDingTalkBot[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (!isRecord(item)) continue
    const robotCode = String(
      item.robotCode ?? item.robot_code ?? item.code ?? item.appKey ?? ''
    ).trim()
    if (!robotCode || seen.has(robotCode)) continue
    seen.add(robotCode)
    const name = String(item.name ?? item.robotName ?? item.robot_name ?? robotCode).trim()
    const description =
      typeof item.brief === 'string'
        ? item.brief
        : typeof item.description === 'string'
          ? item.description
          : undefined
    bots.push({
      robotCode,
      name,
      ...(description !== undefined ? { description } : {})
    })
  }
  return bots
}

/**
 * 调用本机 `dws chat bot search --page 1 --size 50 -f json` 检测当前用户可用钉钉机器人。
 *
 * @param deps 包含 dwsBin、dwsProfile 与可选 execRunner 的依赖项。
 * @param query 可选按名称模糊筛选关键字。
 * @returns 检测到的机器人列表及可选错误说明。
 */
export async function detectLocalDingTalkBots(
  deps: Pick<OutboundExecutorDeps, 'dwsBin' | 'dwsProfile' | 'execRunner'>,
  query?: string
): Promise<{ bots: DetectedDingTalkBot[]; error?: string }> {
  const runner = deps.execRunner ?? defaultExecFileRunner
  const args = ['chat', 'bot', 'search', '--page', '1', '--size', '50', '-f', 'json']
  const trimmedQuery = (query ?? '').trim()
  if (trimmedQuery) {
    args.push('--name', trimmedQuery)
  }
  const profile = (deps.dwsProfile ?? '').trim()
  if (profile) {
    args.push('--profile', profile)
  }

  const res = await runner(deps.dwsBin, args, buildDwsChildEnv())
  if (res.exitCode !== 0) {
    return {
      bots: [],
      error: (res.stderr || res.stdout || '执行 dws chat bot search 失败').trim()
    }
  }
  try {
    return { bots: parseDwsBotSearchOutput(res.stdout) }
  } catch (error) {
    return {
      bots: [],
      error: `解析 dws 机器人列表失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/**
 * 调用本机 `dws chat message recall` 撤回当前用户已发出的钉钉消息。
 *
 * @param params 会话 ID、已发消息 ID 及 dws 执行依赖。
 * @returns 撤回结果。
 */
export async function recallDingTalkMessage(params: {
  readonly conversationId: string
  readonly messageId: string
  readonly dwsBin: string
  readonly dwsProfile?: string
  readonly execRunner?: ExecFileRunner
}): Promise<{ ok: boolean; error?: string }> {
  const convId = params.conversationId.trim()
  const msgId = params.messageId.trim()
  if (!convId || !msgId) {
    return { ok: false, error: '缺少 conversationId 或 messageId，无法撤回' }
  }
  const runner = params.execRunner ?? defaultExecFileRunner
  const args = [
    'chat',
    'message',
    'recall',
    '--conversation-id',
    convId,
    '--message-id',
    msgId,
    '-f',
    'json',
    '--yes'
  ]
  const profile = (params.dwsProfile ?? '').trim()
  if (profile) args.push('--profile', profile)
  const res = await runner(params.dwsBin, args, buildDwsChildEnv())
  if (res.exitCode !== 0) {
    return {
      ok: false,
      error: `撤回消息失败：${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
    }
  }
  return { ok: true }
}

/**
 * 解析 `dws chat message read-status -f json` 的输出为结构化已读状态。
 *
 * @param stdout dws 标准输出文本。
 * @param now 当前时间戳（毫秒）。
 * @returns 结构化已读状态。
 */
export function parseReadStatusOutput(stdout: string, now = Date.now()): MessageReadStatus {
  const parsed: unknown = JSON.parse(stdout.trim())
  const container =
    isRecord(parsed) && isRecord(parsed.result)
      ? parsed.result
      : isRecord(parsed) && isRecord(parsed.data)
        ? parsed.data
        : isRecord(parsed)
          ? parsed
          : null

  let readCount = 0
  let unreadCount = 0

  if (container) {
    const readList = Array.isArray(container.readUserIds)
      ? container.readUserIds
      : Array.isArray(container.readUsers)
        ? container.readUsers
        : Array.isArray(container.readList)
          ? container.readList
          : null
    const unreadList = Array.isArray(container.unreadUserIds)
      ? container.unreadUserIds
      : Array.isArray(container.unreadUsers)
        ? container.unreadUsers
        : Array.isArray(container.unreadList)
          ? container.unreadList
          : null

    if (readList || unreadList) {
      readCount = readList ? readList.length : 0
      unreadCount = unreadList ? unreadList.length : 0
    } else if (Array.isArray(container.items) || Array.isArray(container.users) || Array.isArray(container.statuses)) {
      const items = (container.items ?? container.users ?? container.statuses) as unknown[]
      for (const item of items) {
        if (!isRecord(item)) continue
        const isRead =
          item.read === true ||
          item.isRead === true ||
          String(item.status ?? item.readStatus ?? '').toLowerCase() === 'read'
        if (isRead) readCount += 1
        else unreadCount += 1
      }
    } else {
      if (typeof container.readCount === 'number') readCount = Math.max(0, Math.floor(container.readCount))
      if (typeof container.unreadCount === 'number') unreadCount = Math.max(0, Math.floor(container.unreadCount))
    }
  }

  const total = readCount + unreadCount
  const summary =
    total === 0
      ? '暂无已读状态数据'
      : unreadCount === 0
        ? `全部已读（${readCount}/${total}）`
        : readCount === 0
          ? `未读（0/${total}）`
          : `已读 ${readCount} / ${total}`

  return { readCount, unreadCount, checkedAt: now, summary }
}

/**
 * 调用本机 `dws chat message read-status` 查询指定己方消息的已读/未读状态。
 *
 * @param params 会话 ID、已发消息 ID 及 dws 执行依赖。
 * @returns 已读状态结果。
 */
export async function queryDingTalkReadStatus(params: {
  readonly conversationId: string
  readonly messageId: string
  readonly dwsBin: string
  readonly dwsProfile?: string
  readonly execRunner?: ExecFileRunner
  readonly now?: () => number
}): Promise<{ ok: boolean; readStatus?: MessageReadStatus; error?: string }> {
  const convId = params.conversationId.trim()
  const msgId = params.messageId.trim()
  if (!convId || !msgId) {
    return { ok: false, error: '缺少 conversationId 或 messageId，无法查询已读状态' }
  }
  const runner = params.execRunner ?? defaultExecFileRunner
  const args = [
    'chat',
    'message',
    'read-status',
    '--conversation-id',
    convId,
    '--message-id',
    msgId,
    '-f',
    'json',
    '--yes'
  ]
  const profile = (params.dwsProfile ?? '').trim()
  if (profile) args.push('--profile', profile)
  const res = await runner(params.dwsBin, args, buildDwsChildEnv())
  if (res.exitCode !== 0) {
    return {
      ok: false,
      error: `查询已读状态失败：${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
    }
  }
  try {
    return { ok: true, readStatus: parseReadStatusOutput(res.stdout, (params.now ?? Date.now)()) }
  } catch (error) {
    return {
      ok: false,
      error: `解析已读状态失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/** 富文本/图片发送的附件图片项（前端 Data URL 载荷）。 */
export interface RichImagePayload {
  /** 图片文件名（用于推导扩展名与 alt）。 */
  name: string
  /** Base64 Data URL（`data:image/png;base64,...`）。 */
  dataUrl: string
}

/**
 * 通过 `dws chat +messages-send --as user --markdown - --body-stdin` 发送 Markdown 或图文混发消息。
 * 若附带图片，会写入隔离临时目录并以相对路径引用，发送完毕自动清理临时目录。
 *
 * @param params 发送目标、正文、图片列表与 dws 配置。
 * @returns 发送结果（含 `sentMessageId`）。
 */
export async function sendDingTalkRichUserMessage(params: {
  conversationId: string
  eventType: InboundEventType
  senderOpenDingTalkId?: string
  text: string
  images?: RichImagePayload[]
  format?: 'text' | 'markdown'
  aiTag?: boolean
  idempotencySeed: string
  dwsBin: string
  dwsProfile?: string
}): Promise<OutboundSendResult> {
  const images = (params.images ?? []).slice(0, 4)
  const useMarkdown = params.format === 'markdown' || images.length > 0
  const targetArgs =
    params.eventType === 'direct' && params.senderOpenDingTalkId
      ? ['--users', params.senderOpenDingTalkId]
      : ['--conversation-id', params.conversationId]

  const fsMod = await import('node:fs')
  const osMod = await import('node:os')
  const pathMod = await import('node:path')
  const cryptoMod = await import('node:crypto')
  const { spawn } = await import('node:child_process')

  let uploadDir: string | undefined
  let stdinBody = params.text
  try {
    if (images.length > 0) {
      uploadDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'dingtalk-gw-img-'))
      const imgLines: string[] = []
      for (let i = 0; i < images.length; i++) {
        const img = images[i]
        const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(img.dataUrl || '')
        if (!match) throw new Error(`第 ${i + 1} 张图片格式不受支持`)
        const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()
        const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
        if (buf.length > 8 * 1024 * 1024) throw new Error(`第 ${i + 1} 张图片超过 8MB 上限`)
        const fileName = `img-${i + 1}.${ext}`
        fsMod.writeFileSync(pathMod.join(uploadDir, fileName), buf)
        const alt = (img.name || `image-${i + 1}`).replace(/[\[\]()]/g, '').slice(0, 40)
        imgLines.push(`![${alt}](./${fileName})`)
      }
      stdinBody = [params.text.trim(), ...imgLines].filter(Boolean).join('\n\n')
    }

    const idemKey = cryptoMod.createHash('sha256').update(params.idempotencySeed).digest('hex').slice(0, 32)
    const args = [
      'chat',
      '+messages-send',
      '--as',
      'user',
      ...targetArgs,
      useMarkdown ? '--markdown' : '--text',
      '-',
      '--body-stdin',
      '--idempotency-key',
      idemKey,
      `--ai-tag=${params.aiTag ? 'true' : 'false'}`,
      '--yes',
      '-f',
      'json'
    ]
    const profile = (params.dwsProfile ?? '').trim()
    if (profile) args.unshift('--profile', profile)

    const result = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(params.dwsBin, args, {
        cwd: uploadDir,
        env: buildDwsChildEnv(),
        stdio: ['pipe', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolve({ exitCode: 124, stdout, stderr: stderr || '发送超时' })
      }, 45_000)
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      child.on('error', (err: Error) => {
        clearTimeout(timer)
        resolve({ exitCode: 1, stdout, stderr: err.message })
      })
      child.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve({ exitCode: code ?? 1, stdout, stderr })
      })
      child.stdin.end(stdinBody, 'utf8')
    })

    if (result.exitCode !== 0) {
      return {
        ok: false,
        error: `富文本/图片发送失败：${(result.stderr || result.stdout || `exit ${result.exitCode}`).trim()}`
      }
    }
    let sentMessageId: string | undefined
    try {
      const parsed = JSON.parse(result.stdout.trim()) as Record<string, unknown>
      const id = parsed?.openMessageId ?? parsed?.messageId ?? (parsed?.result as Record<string, unknown> | undefined)?.openMessageId
      if (typeof id === 'string' && id.trim()) sentMessageId = id.trim()
    } catch {
      // 忽略非 JSON 输出
    }
    return {
      ok: true,
      deliveredBy: 'dws_user',
      ...(sentMessageId ? { sentMessageId } : {})
    }
  } finally {
    if (uploadDir) {
      try { fsMod.rmSync(uploadDir, { recursive: true, force: true }) } catch {}
    }
  }
}
