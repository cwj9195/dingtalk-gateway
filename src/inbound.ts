/**
 * 钉钉双源入站（dws NDJSON + 企业应用 Stream WebSocket）标准化、去重、回声抑制与连发合并模块。
 * 复用 macOS 系统 TMPDIR 回退与 ~/.local/bin/dws 路径解析，纯 Node 22 零第三方依赖。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { GATEWAY_VERSION, buildSourceKey, type SelfIdentity, type TransportState } from './protocol'
import { defaultExecFileRunner, type ExecFileRunner } from './routing'

/** dws 监听通道合法 --kind 参数类型。 */
export type DwsListenKind = 'all-direct' | 'at-me' | 'all-group'

/** 入站消息中解析出的图片/媒体资源元数据。 */
export interface InboundMediaMeta {
  /** 合并多条消息后仍引用资源原属的消息。 */
  readonly originalMessageId?: string
  /** 钉盘文件 ID 与消息媒体 ID 使用不同的下载参数。 */
  readonly driveFile?: boolean
  /** 钉钉媒体资源 ID（mediaId / downloadCode / resourceId）。 */
  readonly mediaId: string
  /** 媒体类型（当前优先处理图片）。 */
  readonly type: 'image' | 'file'
  /** 可选原始文件名。 */
  readonly fileName?: string
}

/** 标准化后的钉钉入站消息结构（兼容 dws 与企业应用 Stream 双源）。 */
export interface NormalizedInboundMessage {
  /** 消息来源通道。 */
  readonly source: 'dws' | 'stream'
  /** 标准化事件类型。 */
  readonly eventType: 'direct' | 'at_me' | 'group'
  /** 会话类型。 */
  readonly chatType: 'direct' | 'group'
  /** 钉钉会话 ID（群 openConversationId 或单聊 conversationId）。 */
  readonly conversationId: string
  /** 会话展示名称。 */
  readonly chatName: string
  /** 原始消息 ID（openMessageId / msgId）。 */
  readonly messageId: string
  /** 发送人 openDingTalkId（或兜底 senderId）。 */
  readonly senderOpenDingTalkId: string
  /** 可选发送人企业 userId / staffId。 */
  readonly senderUserId?: string
  /** 发送人昵称。 */
  readonly senderName: string
  /** 发送人类型（user / robot / bot）。 */
  readonly senderType: string
  /** 标准化纯文本正文。 */
  readonly text: string
  /** 接收/发送毫秒时间戳。 */
  readonly receivedAt: number
  /** 网关本机接收到该入站消息的毫秒时间戳（用于精确计算分段耗时，避免服务端时钟偏差）。 */
  readonly gatewayReceivedAt?: number
  /** 可选入站图片/媒体资源元数据列表。 */
  readonly mediaItems?: readonly InboundMediaMeta[]
  /** 可选钉钉 Stream 临时回复 sessionWebhook。 */
  readonly sessionWebhook?: string
  /** sessionWebhook 过期毫秒时间戳。 */
  readonly sessionWebhookExpiredTime?: number
}

/** 单行 dws NDJSON 解析结果。 */
export type ParsedDwsLine =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'error'; readonly message: string; readonly fatal: boolean }
  | { readonly kind: 'message'; readonly message: NormalizedInboundMessage }

/** 忽略的 dws 控制帧 type 集合。 */
const IGNORED_FRAME_TYPES = new Set([
  'heartbeat',
  'ping',
  'pong',
  'ready',
  'status',
  'transport',
  'connected',
  'connecting',
  'reconnecting',
  'disconnected',
  'ack',
  'keepalive'
])

/** 非文本消息类型到中文占位的映射表。 */
const NON_TEXT_MSG_TYPE_LABELS: Record<string, string> = {
  picture: '[图片]',
  image: '[图片]',
  photo: '[图片]',
  file: '[附件]',
  attachment: '[附件]',
  audio: '[语音]',
  voice: '[语音]',
  video: '[视频]',
  richText: '[富文本消息]',
  richtext: '[富文本消息]',
  markdown: '[Markdown 消息]',
  link: '[链接消息]',
  interactiveCard: '[互动卡片]',
  interactive_card: '[互动卡片]',
  card: '[互动卡片]',
  unknownMsgType: '[非文本消息]'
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
 * 按候选字段顺序从对象提取首个非空字符串。
 *
 * @param source 源对象。
 * @param keys 候选字段名列表。
 * @returns 首个非空值，未命中返回空字符串。
 */
function pickString(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const raw = source[key]
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length > 0) return trimmed
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      return String(raw)
    }
  }
  return ''
}

/**
 * 尝试将字符串解析为普通 JSON 对象。
 *
 * @param raw 原始字符串。
 * @returns 成功解析出的对象或 null。
 */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 将秒级/毫秒级数字或日期字符串归一化为毫秒时间戳。
 *
 * @param raw 原始时间值。
 * @param fallback 解析失败时的兜底毫秒时间戳。
 * @returns 毫秒时间戳。
 */
function normalizeTimestampMs(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric) && numeric > 0) {
        return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric
      }
    }
    const parsed = Date.parse(trimmed)
    if (!Number.isNaN(parsed) && parsed > 0) return parsed
  }
  return fallback
}

/**
 * 递归从字符串、富文本数组或嵌套对象中提取可读纯文本。
 *
 * @param value 待提取的内容节点。
 * @returns 提取出的纯文本。
 */
function extractTextValue(value: unknown): string {
  if (typeof value === 'string') {
    const nested = parseJsonObject(value)
    if (nested) {
      const extracted = extractTextValue(nested)
      if (extracted.length > 0) return extracted
    }
    return value.trim()
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextValue(item))
      .filter((part) => part.length > 0)
      .join(' ')
      .trim()
  }
  if (!isRecord(value)) return ''

  const direct = pickString(value, ['content', 'text', 'title', 'summary', 'markdown', 'body'])
  if (direct.length > 0) return direct

  if (value.richText !== undefined) return extractTextValue(value.richText)
  if (value.rich_text !== undefined) return extractTextValue(value.rich_text)
  if (value.text !== undefined && isRecord(value.text)) return extractTextValue(value.text)
  if (value.content !== undefined && (isRecord(value.content) || Array.isArray(value.content))) {
    return extractTextValue(value.content)
  }
  return ''
}

/**
 * 为图片、附件等非文本消息推导稳定的中文占位文本。
 *
 * @param merged 合并后的事件字段对象。
 * @param msgType 消息类型字段。
 * @returns 中文占位描述。
 */
function inferNonTextPlaceholder(merged: Record<string, unknown>, msgType: string): string {
  const normalizedType = msgType.trim()
  const lowerType = normalizedType.toLowerCase()
  const contentObj = isRecord(merged.content) ? merged.content : null
  const fileName =
    pickString(merged, ['fileName', 'file_name', 'attachmentName', 'attachment_name']) ||
    (contentObj ? pickString(contentObj, ['fileName', 'file_name', 'name']) : '')

  if (lowerType === 'picture' || lowerType === 'image' || lowerType === 'photo') return '[图片]'
  if (lowerType === 'file' || lowerType === 'attachment') {
    return fileName.length > 0 ? `[附件] ${fileName}` : '[附件]'
  }

  const mapped = NON_TEXT_MSG_TYPE_LABELS[normalizedType] ?? NON_TEXT_MSG_TYPE_LABELS[lowerType]
  if (mapped) return mapped

  if (
    merged.pictureDownloadCode !== undefined ||
    merged.picture_download_code !== undefined ||
    merged.picUrl !== undefined
  ) {
    return '[图片]'
  }
  if (fileName.length > 0 || merged.fileId !== undefined || merged.file_id !== undefined) {
    return fileName.length > 0 ? `[附件] ${fileName}` : '[附件]'
  }
  return normalizedType.length > 0 && lowerType !== 'text'
    ? `[${normalizedType}消息]`
    : '[非文本消息]'
}

/** 从真实 dws v1.0.73 内联图片消息正文中提取 mediaId 的正则（兼容 `[图片消息](mediaId=$...)`）。 */
const INLINE_MEDIA_ID_RE = /mediaId=([^\s)\]]+)/g

/** 已知系统伪发送者名称集合（钉钉电话/系统通知/日志推送/运动推送等，严禁当作真实外部消息入站）。 */
const SYSTEM_PSEUDO_SENDERS = new Set([
  '钉钉电话',
  '钉钉语音通话',
  '钉钉视频通话',
  '系统通知',
  '系统消息',
  '工作汇报(日志)',
  '工作汇报（日志）',
  '钉钉运动'
])

/** 纯通话时长或系统通知伪消息正文特征正则列表。 */
const SYSTEM_CALL_TEXT_PATTERNS: readonly RegExp[] = [
  /^\[(?:语音通话|视频通话|钉钉电话|通话|电话)\]/,
  /^最近通话[：:]/,
  /^(?:通话时长|未接来电|未接语音通话|未接视频通话|已取消语音通话|已取消视频通话|对方已拒绝|对方无应答)/,
  /^\[日志\][:：]/,
  /landray\.dingtalkapps\.com\/[^\s]*viewReport_new\.html/i
]

/**
 * 从文本中提取所有内联 `mediaId=...` 资源 ID（适配 dws v1.0.73 图片消息正文格式）。
 *
 * @param text 消息正文或原始字符串字段。
 * @returns 去重后的 mediaId 字符串数组。
 */
export function extractInlineMediaIdsFromText(text: string): string[] {
  if (!text || !text.includes('mediaId=')) return []
  const ids: string[] = []
  const seen = new Set<string>()
  INLINE_MEDIA_ID_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_MEDIA_ID_RE.exec(text)) !== null) {
    const cleaned = match[1].replace(/^['"]+|['"]+$/g, '').trim()
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned)
      ids.push(cleaned)
    }
  }
  return ids
}

/**
 * 从入站事件载荷（顶层、content 对象、richText 数组、attachments/resources）及内联正文中提取图片和文件资源列表。
 *
 * @param merged 合并后的事件对象。
 * @param msgType 消息类型字符串。
 * @param extractedText 可选已提取的纯文本正文（用于扫描 dws 内联 `mediaId=...`）。
 * @returns 去重后的 InboundMediaMeta 数组。
 */
export function extractInboundMediaItems(
  merged: Record<string, unknown>,
  msgType: string,
  extractedText = ''
): InboundMediaMeta[] {
  const results: InboundMediaMeta[] = []
  const seen = new Set<string>()
  const lowerMsgType = msgType.trim().toLowerCase()

  /**
   * 按资源 ID 去重，区分钉盘文件与会话媒体。
   * @param rawId 消息携带的资源 ID。
   * @param type 展示类型。
   * @param fileName 原始文件名。
   * @param driveFile 是否为钉盘文件 ID。
   */
  const addMedia = (rawId: string, type: 'image' | 'file', fileName?: string, driveFile = false): void => {
    const id = rawId.trim()
    if (!id || seen.has(id)) return
    seen.add(id)
    results.push({ mediaId: id, type, ...(driveFile ? { driveFile } : {}), ...(fileName ? { fileName } : {}) })
  }

  const scanInlineText = (raw: string): void => {
    for (const id of extractInlineMediaIdsFromText(raw)) {
      addMedia(id, 'image')
    }
  }

  const scanNode = (node: unknown, hintImage: boolean): void => {
    if (typeof node === 'string') {
      scanInlineText(node)
      const nested = parseJsonObject(node)
      if (nested) scanNode(nested, hintImage)
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) scanNode(item, hintImage)
      return
    }
    if (!isRecord(node)) return

    const nodeType = pickString(node, ['type', 'msgType', 'msgtype', 'resourceType', 'resource_type']).toLowerCase()
    const isImageNode =
      hintImage ||
      nodeType === 'picture' ||
      nodeType === 'image' ||
      nodeType === 'photo' ||
      node.pictureDownloadCode !== undefined ||
      node.picture_download_code !== undefined ||
      node.picUrl !== undefined ||
      node.photoUrl !== undefined

    const fileName = pickString(node, ['fileName', 'file_name', 'name']) || undefined
    const mediaId = pickString(node, [
      'mediaId',
      'media_id',
      'pictureDownloadCode',
      'picture_download_code',
      'downloadCode',
      'download_code',
      'resourceId',
      'resource_id'
    ])
    if (mediaId && isImageNode) {
      addMedia(mediaId, 'image', fileName)
    } else if (mediaId && (nodeType === 'file' || lowerMsgType === 'file' || node.fileName || node.file_name)) {
      addMedia(mediaId, 'file', fileName)
    } else if (!isImageNode && (nodeType === 'file' || lowerMsgType === 'file' || node.fileName || node.file_name)) {
      addMedia(pickString(node, ['fileId', 'file_id']), 'file', fileName, true)
    }

    if (node.text !== undefined) scanNode(node.text, isImageNode)
    if (node.body !== undefined) scanNode(node.body, isImageNode)
    if (node.message !== undefined) scanNode(node.message, isImageNode)
    if (node.content !== undefined) scanNode(node.content, isImageNode)
    if (node.richText !== undefined) scanNode(node.richText, false)
    if (node.rich_text !== undefined) scanNode(node.rich_text, false)
    if (node.attachments !== undefined) scanNode(node.attachments, isImageNode)
    if (node.resources !== undefined) scanNode(node.resources, isImageNode)
    if (node.media !== undefined) scanNode(node.media, true)
    if (node.images !== undefined) scanNode(node.images, true)
  }

  const rootIsImage =
    lowerMsgType === 'picture' || lowerMsgType === 'image' || lowerMsgType === 'photo'
  scanNode(merged, rootIsImage)
  if (extractedText) {
    scanInlineText(extractedText)
  }
  return results
}

/**
 * 判断错误文本是否属于致命鉴权、参数或缺失二进制错误。
 *
 * @param text 错误文本。
 * @returns 为致命错误时返回 true。
 */
export function isFatalDwsError(text: string): boolean {
  const lower = text.toLowerCase()
  return (
    lower.includes('not logged in') ||
    lower.includes('unauthorized') ||
    lower.includes('token expired') ||
    lower.includes('invalid token') ||
    lower.includes('forbidden') ||
    lower.includes('permission denied') ||
    lower.includes('enoent') ||
    lower.includes('unknown flag') ||
    text.includes('未登录') ||
    text.includes('登录已过期') ||
    text.includes('无权限') ||
    text.includes('权限不足')
  )
}

/**
 * 判断发送人类型是否为机器人身份。
 *
 * @param senderType 发送人类型字段。
 * @returns 为 robot/bot 时返回 true。
 */
export function isBotSenderType(senderType: string): boolean {
  const lower = senderType.trim().toLowerCase()
  return lower === 'robot' || lower === 'bot'
}

/**
 * 解析 `dws auth status -f json` 的输出，提取当前登录用户的 userId、userName 与 corpId。
 *
 * @param stdout CLI 标准输出文本。
 * @returns 登录用户基础身份；未登录或字段缺失返回 null。
 */
export function parseDwsAuthStatusOutput(
  stdout: string
): { userId: string; userName: string; corpId?: string } | null {
  try {
    const parsed: unknown = JSON.parse(stdout.trim())
    if (!isRecord(parsed)) return null
    const container = isRecord(parsed.result)
      ? parsed.result
      : isRecord(parsed.data)
        ? parsed.data
        : parsed
    if (container.authenticated === false) return null
    const userId = pickString(container, ['user_id', 'userId', 'staffId', 'staff_id'])
    const userName = pickString(container, ['user_name', 'userName', 'name', 'nick'])
    const corpId = pickString(container, ['corp_id', 'corpId']) || undefined
    if (!userId && !userName) return null
    return { userId, userName, corpId }
  } catch {
    return null
  }
}

/**
 * 解析 `dws contact user search --query <name> -f json` 的输出，按 `userId === targetUserId` 精确匹配提取 openDingTalkId。
 *
 * @param stdout CLI 标准输出文本。
 * @param targetUserId 期望精确匹配的企业 userId。
 * @returns 匹配到的 openDingTalkId；未命中返回空字符串。
 */
export function parseDwsUserSearchOutput(stdout: string, targetUserId: string): string {
  const wantId = targetUserId.trim()
  if (!wantId) return ''
  try {
    const parsed: unknown = JSON.parse(stdout.trim())
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.result)
        ? parsed.result
        : isRecord(parsed) && Array.isArray(parsed.items)
          ? parsed.items
          : isRecord(parsed) && Array.isArray(parsed.users)
            ? parsed.users
            : isRecord(parsed) && isRecord(parsed.data) && Array.isArray(parsed.data.items)
              ? parsed.data.items
              : isRecord(parsed) && Array.isArray(parsed.data)
                ? parsed.data
                : []
    for (const item of list) {
      if (!isRecord(item)) continue
      const itemUserId = pickString(item, ['userId', 'user_id', 'staffId', 'staff_id'])
      if (itemUserId === wantId) {
        const openId = pickString(item, ['openDingTalkId', 'open_dingtalk_id'])
        if (openId) return openId
      }
    }
    return ''
  } catch {
    return ''
  }
}

/**
 * 自动解析当前本机 `dws` 登录用户完整身份（userId / userName / openDingTalkId / corpId）。
 * 先执行 `dws auth status -f json`，再用 `dws contact user search --query <user_name> -f json` 精确匹配 userId。
 *
 * @param params dws 路径、可选 profile 与命令执行器。
 * @returns 解析结果（含 identity 与可选 error 原因）。
 */
export async function resolveDwsSelfIdentity(params: {
  readonly dwsBin: string
  readonly dwsProfile?: string
  readonly execRunner?: ExecFileRunner
}): Promise<{ identity: SelfIdentity | null; error?: string }> {
  const runner = params.execRunner ?? defaultExecFileRunner
  const env = buildDwsChildEnv()
  const profile = (params.dwsProfile ?? '').trim()

  const statusArgs = ['auth', 'status', '-f', 'json']
  if (profile) statusArgs.push('--profile', profile)

  const statusRes = await runner(params.dwsBin, statusArgs, env)
  if (statusRes.exitCode !== 0) {
    return {
      identity: null,
      error: (statusRes.stderr || statusRes.stdout || '执行 dws auth status 失败').trim()
    }
  }

  const base = parseDwsAuthStatusOutput(statusRes.stdout)
  if (!base) {
    return { identity: null, error: 'dws auth status 未返回有效登录身份' }
  }

  let openDingTalkId = ''
  let searchError: string | undefined
  if (base.userName && base.userId) {
    const searchArgs = ['contact', 'user', 'search', '--query', base.userName, '-f', 'json']
    if (profile) searchArgs.push('--profile', profile)
    const searchRes = await runner(params.dwsBin, searchArgs, env)
    if (searchRes.exitCode === 0) {
      openDingTalkId = parseDwsUserSearchOutput(searchRes.stdout, base.userId)
    } else {
      searchError = (searchRes.stderr || searchRes.stdout || '执行 dws contact user search 失败').trim()
    }
  }

  return {
    identity: {
      userId: base.userId,
      userName: base.userName,
      openDingTalkId,
      ...(base.corpId ? { corpId: base.corpId } : {})
    },
    ...(searchError ? { error: searchError } : {})
  }
}

/**
 * 判断一条入站消息是否由当前登录用户本人发出（防止将本人发出的消息误判为外部入站）。
 * 优先按 `selfUserId` 与 `selfOpenDingTalkId` 精确匹配；在消息缺少有效发送者 ID 或尚未解析出 openDingTalkId 时回退按 `selfUserName` 匹配。
 *
 * @param message 标准化入站消息。
 * @param selfIdentity 本机 dws 登录用户身份。
 * @returns 为本人发出的消息时返回 true。
 */
export function isSelfInboundMessage(
  message: NormalizedInboundMessage,
  selfIdentity: SelfIdentity | null
): boolean {
  if (!selfIdentity) return false
  const selfUserId = selfIdentity.userId.trim()
  const selfOpenId = selfIdentity.openDingTalkId.trim()
  const selfUserName = selfIdentity.userName.trim()

  const msgOpenId = message.senderOpenDingTalkId.trim()
  const msgUserId = (message.senderUserId ?? '').trim()
  const msgSenderName = message.senderName.trim()

  if (selfOpenId && msgOpenId === selfOpenId) return true
  if (selfUserId && (msgUserId === selfUserId || msgOpenId === selfUserId)) return true

  const hasReliableSenderId =
    Boolean(msgUserId) || (Boolean(msgOpenId) && msgOpenId !== msgSenderName)
  const missingComparableId = !hasReliableSenderId || (!selfOpenId && !msgUserId)
  if (missingComparableId && selfUserName && msgSenderName === selfUserName) {
    return true
  }
  return false
}

/** 解析用户配置的额外忽略来源（逗号、中文逗号或换行分隔）。 */
export function parseIgnoredNotificationSources(raw: string | undefined | null): string[] {
  return String(raw || '')
    .split(/[,，\n\r;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 判断来源名称是否命中内置系统通知或用户自定义忽略名单。 */
export function isIgnoredNotificationSource(
  source: {
    readonly senderName?: string
    readonly chatName?: string
    readonly text?: string
    readonly lastMessagePreview?: string
    readonly senderType?: string
  },
  extraNames: readonly string[] = []
): boolean {
  const lowerSenderType = (source.senderType || '').trim().toLowerCase()
  if (lowerSenderType === 'system' || lowerSenderType === 'sys' || lowerSenderType === 'official') {
    return true
  }
  const normalize = (value: string) => value.trim().replace(/（/g, '(').replace(/）/g, ')')
  const senderName = normalize(source.senderName || '')
  const chatName = normalize(source.chatName || '')
  const names = [senderName, chatName].filter(Boolean)
  if (
    names.some((name) =>
      SYSTEM_PSEUDO_SENDERS.has(name) ||
      name.startsWith('钉钉电话') ||
      extraNames.some((keyword) => keyword && name.includes(keyword))
    )
  ) {
    return true
  }
  const text = (source.text || source.lastMessagePreview || '').trim()
  return SYSTEM_CALL_TEXT_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * 判断一条入站消息是否属于钉钉系统伪发送者（如「钉钉电话」「工作汇报(日志)」「钉钉运动」）
 * 或纯语音/视频通话状态通知。
 *
 * @param message 标准化入站消息。
 * @param extraNames 用户自定义额外忽略来源关键词。
 * @returns 为系统或通话伪通知时返回 true。
 */
export function isSystemOrCallNotification(
  message: NormalizedInboundMessage,
  extraNames: readonly string[] = []
): boolean {
  return isIgnoredNotificationSource(message, extraNames)
}

/**
 * 解析本机 dws 可执行文件路径：优先 DWS_BIN / DWS_PATH，其次 ~/.local/bin/dws，最后回退 PATH 中的 dws。
 *
 * @param env 环境变量对象（默认 process.env）。
 * @returns 可用于 spawn / execFile 的 dws 路径或命令名。
 */
export function resolveDwsBin(env: Record<string, string | undefined> = process.env): string {
  const fromEnv = (env.DWS_BIN || env.DWS_PATH || '').trim()
  if (fromEnv.length > 0) return fromEnv
  const homeBin = join(homedir(), '.local', 'bin', 'dws')
  if (existsSync(homeBin)) return homeBin
  return 'dws'
}

/**
 * 构造传给 dws 子进程的环境变量。
 * 在 macOS 下若当前 TMPDIR 缺失系统级 dws-event bus socket，自动回退到 DARWIN_USER_TEMP_DIR 或 /tmp。
 *
 * @param env 原始环境变量对象（默认 process.env）。
 * @returns 适配后的环境变量副本。
 */
export function buildDwsChildEnv(
  env: Record<string, string | undefined> = process.env
): Record<string, string | undefined> {
  const nextEnv: Record<string, string | undefined> = { ...env }
  if (process.platform !== 'darwin' || typeof process.getuid !== 'function') {
    return nextEnv
  }
  const busDirName = `dws-event-${process.getuid()}`
  const currentTmp = (nextEnv.TMPDIR || '').trim()
  if (currentTmp && existsSync(join(currentTmp, busDirName))) {
    return nextEnv
  }
  try {
    const systemTmp = execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (systemTmp && existsSync(join(systemTmp, busDirName))) {
      nextEnv.TMPDIR = systemTmp
      delete nextEnv.TMP
      delete nextEnv.TEMP
      return nextEnv
    }
  } catch {
    // getconf 不可用时继续回退检查 /tmp
  }
  if (existsSync(join('/tmp', busDirName))) {
    nextEnv.TMPDIR = '/tmp'
    delete nextEnv.TMP
    delete nextEnv.TEMP
  }
  return nextEnv
}

/**
 * 构造 dws IM 实时监听参数数组。
 *
 * @param kind 监听通道类型（all-direct / at-me / all-group）。
 * @param profile 可选 dws 多组织 profile 标识。
 * @returns 传给 spawn 的参数数组。
 */
export function buildDwsListenArgs(kind: DwsListenKind, profile = ''): string[] {
  const args = ['event', '+listen-im', '--kind', kind, '-f', 'ndjson']
  const trimmed = profile.trim()
  if (trimmed.length > 0) {
    args.push('--profile', trimmed)
  }
  return args
}

/**
 * 计算子进程或 WebSocket 异常断开后的指数退避等待毫秒数（1s 起步，上限 60s）。
 *
 * @param attempt 重连次数（从 1 开始）。
 * @returns 等待毫秒数。
 */
export function computeBackoffMs(attempt: number): number {
  const exponent = Math.min(Math.max(0, attempt - 1), 6)
  return Math.min(60_000, 1000 * 2 ** exponent)
}

/**
 * 推断 dws 事件对应的标准化 eventType。
 *
 * @param merged 合并后的事件字段对象。
 * @param fallbackKind 启动该 dws 进程时使用的 --kind。
 * @returns 标准化 eventType（direct / at_me / group）。
 */
function inferDwsEventType(
  merged: Record<string, unknown>,
  fallbackKind: DwsListenKind
): 'direct' | 'at_me' | 'group' {
  const rawEventType = pickString(merged, [
    'eventType',
    'event_type',
    'ruleType',
    'rule_type'
  ]).toLowerCase()
  if (
    rawEventType.includes('_at') ||
    rawEventType === 'at' ||
    rawEventType === 'at-me' ||
    rawEventType === 'at_me'
  ) {
    return 'at_me'
  }
  if (
    rawEventType.includes('o2o') ||
    rawEventType.includes('single') ||
    rawEventType.includes('direct')
  ) {
    return 'direct'
  }
  if (rawEventType.includes('group')) {
    return fallbackKind === 'at-me' || merged.isAtMe === true || merged.is_at_me === true
      ? 'at_me'
      : 'group'
  }

  const conversationType = pickString(merged, [
    'conversationType',
    'conversation_type',
    'chatType',
    'chat_type'
  ]).toLowerCase()
  if (
    conversationType === '1' ||
    conversationType === 'single' ||
    conversationType === 'o2o' ||
    conversationType === 'direct'
  ) {
    return 'direct'
  }
  if (fallbackKind === 'all-direct') return 'direct'
  if (fallbackKind === 'at-me' || merged.isAtMe === true || merged.is_at_me === true) return 'at_me'
  return 'group'
}

/**
 * 解析单行 dws stdout NDJSON 并标准化为统一入站消息。
 *
 * @param line 单行 stdout 文本。
 * @param fallbackKind 当前 dws 子进程使用的 --kind 参数。
 * @param now 兜底毫秒时间戳。
 * @returns 解析结果（忽略 / 错误 / 标准入站消息）。
 */
export function parseDwsNdjsonLine(
  line: string,
  fallbackKind: DwsListenKind,
  now = Date.now()
): ParsedDwsLine {
  const trimmed = line.trim()
  if (trimmed.length === 0 || !trimmed.startsWith('{')) return { kind: 'ignore' }

  let root: unknown
  try {
    root = JSON.parse(trimmed)
  } catch {
    return { kind: 'ignore' }
  }
  if (!isRecord(root)) return { kind: 'ignore' }

  if (isRecord(root.error)) {
    const errMsg = pickString(root.error, ['message', 'cause', 'hint', 'reason']) || 'dws 返回未知错误'
    const category = pickString(root.error, ['category']).toLowerCase()
    const fatal =
      category === 'auth' ||
      category === 'validation' ||
      category === 'permission' ||
      isFatalDwsError(errMsg)
    return { kind: 'error', message: errMsg, fatal }
  }

  if (root.projection_error !== undefined || root.projectionError !== undefined) {
    return { kind: 'ignore' }
  }
  if (root.observed === true && root.state !== undefined) {
    return { kind: 'ignore' }
  }
  const frameType = pickString(root, ['type']).toLowerCase()
  if (frameType.length > 0 && IGNORED_FRAME_TYPES.has(frameType)) {
    return { kind: 'ignore' }
  }

  const merged: Record<string, unknown> = { ...root }
  if (isRecord(root.event)) Object.assign(merged, root.event)
  const dataObj =
    typeof root.data === 'string'
      ? parseJsonObject(root.data)
      : isRecord(root.data)
        ? root.data
        : null
  if (dataObj) Object.assign(merged, dataObj)
  if (isRecord(root.payload)) {
    Object.assign(merged, root.payload)
    if (isRecord(root.payload.body)) Object.assign(merged, root.payload.body)
  }

  const rawEventType = pickString(merged, ['eventType', 'event_type']).toLowerCase()
  if (
    rawEventType.length > 0 &&
    (rawEventType.includes('_read_') ||
      rawEventType.includes('_recall_') ||
      rawEventType.includes('_reaction_'))
  ) {
    return { kind: 'ignore' }
  }

  const senderObj = isRecord(merged.sender) ? merged.sender : null
  const conversationObj = isRecord(merged.conversation) ? merged.conversation : null

  const senderType =
    pickString(merged, ['senderType', 'sender_type']) ||
    (senderObj ? pickString(senderObj, ['type', 'senderType', 'sender_type']) : '') ||
    'user'

  const senderOpenDingTalkId =
    pickString(merged, [
      'senderOpenDingTalkId',
      'sender_open_dingtalk_id',
      'senderId',
      'sender_id',
      'senderStaffId',
      'sender_staff_id',
      'senderUserId',
      'sender_user_id'
    ]) || (senderObj ? pickString(senderObj, ['openDingTalkId', 'id', 'staffId', 'userId']) : '')

  const senderUserId =
    pickString(merged, ['senderStaffId', 'sender_staff_id', 'senderUserId', 'sender_user_id']) ||
    (senderObj ? pickString(senderObj, ['staffId', 'userId']) : '') ||
    undefined

  const senderName =
    pickString(merged, [
      'senderNick',
      'sender_nick',
      'senderName',
      'sender_name',
      'nick',
      'sender'
    ]) ||
    (senderObj ? pickString(senderObj, ['nick', 'name', 'displayName']) : '') ||
    senderOpenDingTalkId ||
    '未知发送人'

  const conversationId =
    pickString(merged, [
      'openConversationId',
      'open_conversation_id',
      'conversationId',
      'conversation_id',
      'chatId',
      'chat_id'
    ]) ||
    (conversationObj
      ? pickString(conversationObj, ['openConversationId', 'conversationId', 'id'])
      : '')

  const msgType =
    pickString(merged, ['msgtype', 'msgType', 'msg_type', 'messageType', 'message_type']) || 'text'

  let extractedText = ''
  for (const candidate of [merged.text, merged.content, merged.body, merged.message]) {
    const candidateText = extractTextValue(candidate)
    if (candidateText.length > 0) {
      extractedText = candidateText
      break
    }
  }

  const rawMsgId = pickString(merged, [
    'openMessageId',
    'open_message_id',
    'messageId',
    'message_id',
    'msgId',
    'msg_id',
    'eventId',
    'event_id'
  ])

  const mediaItems = extractInboundMediaItems(merged, msgType, extractedText)
  const hasNonTextMedia =
    mediaItems.length > 0 ||
    msgType.toLowerCase() !== 'text' ||
    merged.pictureDownloadCode !== undefined ||
    merged.picture_download_code !== undefined ||
    merged.fileName !== undefined ||
    merged.file_name !== undefined ||
    merged.fileId !== undefined ||
    merged.file_id !== undefined ||
    (Array.isArray(merged.attachments) && merged.attachments.length > 0)

  if (
    rawMsgId.length === 0 &&
    conversationId.length === 0 &&
    extractedText.length === 0 &&
    !hasNonTextMedia
  ) {
    return { kind: 'ignore' }
  }

  const text = extractedText.length > 0 ? extractedText : inferNonTextPlaceholder(merged, msgType)
  const eventType = inferDwsEventType(merged, fallbackKind)
  const chatType = eventType === 'direct' ? 'direct' : 'group'
  const chatName =
    pickString(merged, [
      'conversationTitle',
      'conversation_title',
      'chatTitle',
      'chat_title',
      'chatName',
      'chat_name',
      'groupName',
      'group_name',
      'conversationName'
    ]) ||
    (conversationObj ? pickString(conversationObj, ['title', 'name']) : '') ||
    (chatType === 'direct' ? senderName : '钉钉群聊')

  const receivedAt = normalizeTimestampMs(
    merged.createAt ??
      merged.createdAt ??
      merged.create_at ??
      merged.created_at ??
      merged.sentAt ??
      merged.sent_at ??
      merged.timestamp ??
      merged.event_born_time ??
      merged.received_at_unix_ms ??
      merged.receivedAt,
    now
  )

  const messageId =
    rawMsgId.length > 0
      ? rawMsgId
      : `${eventType}:${conversationId || 'unknown'}:${senderOpenDingTalkId || senderName}:${receivedAt}`

  const sessionWebhook =
    pickString(merged, ['sessionWebhook', 'session_webhook']) || undefined
  const sessionWebhookExpiredTime =
    merged.sessionWebhookExpiredTime !== undefined || merged.session_webhook_expired_time !== undefined
      ? normalizeTimestampMs(
          merged.sessionWebhookExpiredTime ?? merged.session_webhook_expired_time,
          now + 60 * 60 * 1000
        )
      : undefined

  return {
    kind: 'message',
    message: {
      source: 'dws',
      eventType,
      chatType,
      conversationId: conversationId || senderOpenDingTalkId,
      chatName,
      messageId,
      senderOpenDingTalkId,
      senderUserId,
      senderName,
      senderType,
      text,
      receivedAt,
      ...(mediaItems.length > 0 ? { mediaItems } : {}),
      sessionWebhook,
      sessionWebhookExpiredTime
    }
  }
}

/**
 * 将钉钉企业应用 Stream `/v1.0/im/bot/messages/get` 推送数据标准化为统一入站消息。
 *
 * @param rawPayload Stream 帧中的 data 字段（JSON 字符串或对象）。
 * @param now 兜底毫秒时间戳。
 * @returns 标准化后的入站消息；若无法识别则返回 null。
 */
export function normalizeStreamBotMessage(
  rawPayload: unknown,
  now = Date.now()
): NormalizedInboundMessage | null {
  const payload =
    typeof rawPayload === 'string'
      ? parseJsonObject(rawPayload)
      : isRecord(rawPayload)
        ? rawPayload
        : null
  if (!payload) return null

  const conversationType = pickString(payload, ['conversationType']).toLowerCase()
  const isDirect = conversationType === '1' || conversationType === 'single'
  const eventType: 'direct' | 'at_me' = isDirect ? 'direct' : 'at_me'
  const chatType: 'direct' | 'group' = isDirect ? 'direct' : 'group'

  const conversationId = pickString(payload, ['conversationId', 'openConversationId'])
  const messageId = pickString(payload, ['msgId', 'messageId', 'openMessageId'])
  const senderOpenDingTalkId = pickString(payload, [
    'senderId',
    'senderOpenDingTalkId',
    'senderStaffId'
  ])
  const senderUserId = pickString(payload, ['senderStaffId', 'senderUserId']) || undefined
  const senderName = pickString(payload, ['senderNick', 'senderName']) || senderOpenDingTalkId || '未知发送人'
  const chatName =
    pickString(payload, ['conversationTitle', 'chatTitle']) ||
    (isDirect ? senderName : '钉钉群聊')
  const msgType = pickString(payload, ['msgtype', 'msgType']) || 'text'

  let text = ''
  for (const candidate of [payload.text, payload.content]) {
    const extracted = extractTextValue(candidate)
    if (extracted.length > 0) {
      text = extracted
      break
    }
  }
  if (text.length === 0) {
    text = inferNonTextPlaceholder(payload, msgType)
  }

  if (!conversationId && !senderOpenDingTalkId) return null

  const receivedAt = normalizeTimestampMs(payload.createAt ?? payload.createdAt, now)
  const mediaItems = extractInboundMediaItems(payload, msgType, text)
  const sessionWebhook = pickString(payload, ['sessionWebhook']) || undefined
  const sessionWebhookExpiredTime =
    payload.sessionWebhookExpiredTime !== undefined
      ? normalizeTimestampMs(payload.sessionWebhookExpiredTime, now + 60 * 60 * 1000)
      : undefined

  return {
    source: 'stream',
    eventType,
    chatType,
    conversationId: conversationId || senderOpenDingTalkId,
    chatName,
    messageId: messageId || `stream:${conversationId}:${senderOpenDingTalkId}:${receivedAt}`,
    senderOpenDingTalkId,
    senderUserId,
    senderName,
    senderType: 'user',
    text,
    receivedAt,
    ...(mediaItems.length > 0 ? { mediaItems } : {}),
    sessionWebhook,
    sessionWebhookExpiredTime
  }
}

/**
 * 归一化文本以生成跨源去重与回声抑制使用的稳定哈希。
 *
 * @param text 原始消息文本。
 * @returns SHA-256 十六进制摘要。
 */
export function hashNormalizedText(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ')
  return createHash('sha256').update(normalized).digest('hex')
}

/**
 * 跨源去重器：同时按 messageId 与短时间内容指纹（conversationId + sender + textHash）拦截重复投递。
 */
export class CrossSourceDeduplicator {
  private readonly seenMessageIds = new Map<string, number>()
  private readonly seenFingerprints = new Map<string, number>()
  private readonly maxEntries: number
  private readonly fingerprintWindowMs: number

  /**
   * 构造跨源去重器。
   *
   * @param maxEntries 最多保留的历史记录数（默认 3000）。
   * @param fingerprintWindowMs 内容指纹去重窗口毫秒数（默认 15000 毫秒）。
   */
  constructor(maxEntries = 3000, fingerprintWindowMs = 15_000) {
    this.maxEntries = maxEntries
    this.fingerprintWindowMs = fingerprintWindowMs
  }

  /**
   * 检查消息是否重复；若未见过则登记并返回 false，重复则返回 true。
   *
   * @param message 标准入站消息。
   * @param now 当前毫秒时间戳。
   * @returns 重复返回 true，新消息返回 false。
   */
  isDuplicate(message: NormalizedInboundMessage, now = Date.now()): boolean {
    if (message.messageId && this.seenMessageIds.has(message.messageId)) {
      return true
    }

    const fingerprint = `${message.conversationId}|${message.senderOpenDingTalkId}|${hashNormalizedText(message.text)}`
    const seenAt = this.seenFingerprints.get(fingerprint)
    if (seenAt !== undefined && now - seenAt <= this.fingerprintWindowMs) {
      if (message.messageId) {
        this.seenMessageIds.set(message.messageId, now)
      }
      return true
    }

    if (message.messageId) {
      this.seenMessageIds.set(message.messageId, now)
      if (this.seenMessageIds.size > this.maxEntries) {
        const oldestKey = this.seenMessageIds.keys().next().value
        if (oldestKey !== undefined) this.seenMessageIds.delete(oldestKey)
      }
    }

    this.seenFingerprints.set(fingerprint, now)
    if (this.seenFingerprints.size > this.maxEntries) {
      const oldestKey = this.seenFingerprints.keys().next().value
      if (oldestKey !== undefined) this.seenFingerprints.delete(oldestKey)
    }

    return false
  }

  /**
   * 清空去重缓存。
   */
  clear(): void {
    this.seenMessageIds.clear()
    this.seenFingerprints.clear()
  }
}

/**
 * 回声与自循环抑制器：维护最近出站文本哈希环缓冲，并过滤机器人/自身发送者。
 */
export class EchoSuppressor {
  private readonly recentOutbound: Array<{
    readonly conversationId: string
    readonly textHash: string
    readonly sentAt: number
  }> = []
  private readonly maxItems: number
  private readonly ttlMs: number

  /**
   * 构造回声抑制器。
   *
   * @param maxItems 环缓冲最大保留条数（默认 128）。
   * @param ttlMs 出站回声匹配有效窗口毫秒数（默认 120000 毫秒）。
   */
  constructor(maxItems = 128, ttlMs = 120_000) {
    this.maxItems = maxItems
    this.ttlMs = ttlMs
  }

  /**
   * 记录一条刚刚发往钉钉的出站消息，用于抑制随后从 dws 读回的自身回声。
   *
   * @param conversationId 目标会话 ID。
   * @param text 实际发出的文本内容。
   * @param now 当前毫秒时间戳。
   */
  recordOutbound(conversationId: string, text: string, now = Date.now()): void {
    const textHash = hashNormalizedText(text)
    this.recentOutbound.push({ conversationId, textHash, sentAt: now })
    if (this.recentOutbound.length > this.maxItems) {
      this.recentOutbound.shift()
    }
  }

  /**
   * 判断入站消息是否为机器人消息或最近自身发出的回声。
   *
   * @param message 标准入站消息。
   * @param selfSenderIds 可选的自身发送者 ID 集合（如 robotCode / 自身 openDingTalkId）。
   * @param now 当前毫秒时间戳。
   * @returns 命中回声或机器人自循环时返回 true。
   */
  shouldSuppress(
    message: NormalizedInboundMessage,
    selfSenderIds: ReadonlySet<string> = new Set(),
    now = Date.now()
  ): boolean {
    if (isBotSenderType(message.senderType)) return true
    if (
      (message.senderOpenDingTalkId.length > 0 && selfSenderIds.has(message.senderOpenDingTalkId)) ||
      (message.senderUserId && selfSenderIds.has(message.senderUserId))
    ) {
      return true
    }

    const incomingHash = hashNormalizedText(message.text)
    for (let i = this.recentOutbound.length - 1; i >= 0; i -= 1) {
      const entry = this.recentOutbound[i]
      if (now - entry.sentAt > this.ttlMs) continue
      if (
        entry.textHash === incomingHash &&
        (entry.conversationId === message.conversationId ||
          entry.conversationId === message.senderOpenDingTalkId)
      ) {
        return true
      }
    }
    return false
  }

  /**
   * 清空环缓冲。
   */
  clear(): void {
    this.recentOutbound.length = 0
  }
}

/**
 * 短时间连发消息合并器：按 conversationId + sender 维度在 mergeWindowMs 内缓冲并合并文本。
 */
export class MessageMerger {
  private readonly pending = new Map<
    string,
    {
      messages: NormalizedInboundMessage[]
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private readonly onFlush: (merged: NormalizedInboundMessage) => void

  /**
   * 构造消息合并器。
   *
   * @param onFlush 窗口到期合并完成后的回调函数。
   */
  constructor(onFlush: (merged: NormalizedInboundMessage) => void) {
    this.onFlush = onFlush
  }

  /**
   * 推入一条入站消息：若 mergeWindowMs <= 0 立即触发回调，否则延迟合并。
   *
   * @param message 标准入站消息。
   * @param mergeWindowMs 合并窗口毫秒数。
   */
  push(message: NormalizedInboundMessage, mergeWindowMs: number): void {
    if (mergeWindowMs <= 0) {
      this.onFlush(message)
      return
    }
    const key = `${message.conversationId}|${message.senderOpenDingTalkId}`
    const existing = this.pending.get(key)
    if (existing) {
      clearTimeout(existing.timer)
      existing.messages.push(message)
      existing.timer = setTimeout(() => this.flushKey(key), mergeWindowMs)
      return
    }

    const timer = setTimeout(() => this.flushKey(key), mergeWindowMs)
    this.pending.set(key, { messages: [message], timer })
  }

  /**
   * 接管时立即结算该会话内所有发送人的合并窗口。
   * @param sourceKey 已经进入接管保护的来源。
   */
  flushSource(sourceKey: string): void {
    for (const [key, bucket] of this.pending) {
      if (buildSourceKey(bucket.messages[0]) === sourceKey) this.flushKey(key)
    }
  }

  /**
   * @param sourceKey 待审核的会话。
   * @returns 是否还有新入站尚未出现在可审核历史中。
   */
  hasPending(sourceKey: string): boolean {
    for (const bucket of this.pending.values()) {
      if (buildSourceKey(bucket.messages[0]) === sourceKey) return true
    }
    return false
  }

  /**
   * 立即刷新指定键的待合并消息并合并正文。
   *
   * @param key 内部聚合键。
   */
  private flushKey(key: string): void {
    const bucket = this.pending.get(key)
    if (!bucket) return
    this.pending.delete(key)
    clearTimeout(bucket.timer)

    const items = bucket.messages
    if (items.length === 0) return
    const latest = items[items.length - 1]
    const firstGatewayReceivedAt = items.find(
      (item) => typeof item.gatewayReceivedAt === 'number'
    )?.gatewayReceivedAt
    const mergedText = items.map((item) => item.text).join('\n')
    const webhookItem = [...items].reverse().find((item) => item.sessionWebhook)
    const mergedMedia: InboundMediaMeta[] = []
    const seenMediaIds = new Set<string>()
    for (const item of items) {
      for (const media of item.mediaItems ?? []) {
        if (!seenMediaIds.has(media.mediaId)) {
          seenMediaIds.add(media.mediaId)
          mergedMedia.push({ ...media, originalMessageId: media.originalMessageId || item.messageId })
        }
      }
    }
    this.onFlush({
      ...latest,
      ...(firstGatewayReceivedAt !== undefined ? { gatewayReceivedAt: firstGatewayReceivedAt } : {}),
      text: mergedText,
      ...(mergedMedia.length > 0 ? { mediaItems: mergedMedia } : {}),
      sessionWebhook: webhookItem?.sessionWebhook ?? latest.sessionWebhook,
      sessionWebhookExpiredTime:
        webhookItem?.sessionWebhookExpiredTime ?? latest.sessionWebhookExpiredTime
    })
  }

  /**
   * 清空全部待合并定时器（用于停机清理）。
   */
  clear(): void {
    for (const bucket of this.pending.values()) {
      clearTimeout(bucket.timer)
    }
    this.pending.clear()
  }
}

/** 钉钉企业应用 Stream WebSocket 客户端配置项。 */
export interface DingTalkStreamClientOptions {
  /** 钉钉应用 clientId（AppKey）。 */
  readonly clientId: string
  /** 钉钉应用 clientSecret（AppSecret）。 */
  readonly clientSecret: string
  /** 收到标准化消息时的回调。 */
  readonly onMessage: (message: NormalizedInboundMessage) => void
  /** 连接状态变化回调。 */
  readonly onStateChange: (state: TransportState, error?: string | null) => void
  /** 可选自定义 fetch 实现（用于单元测试注入）。 */
  readonly fetchImpl?: typeof fetch
  /** 可选自定义 WebSocket 构造器（用于单元测试注入）。 */
  readonly WebSocketCtor?: typeof WebSocket
  /** 可选重连退避计算函数。 */
  readonly backoffMs?: (attempt: number) => number
}

/**
 * 零依赖钉钉企业应用 Stream WebSocket 客户端（基于 Node 22 内置 fetch + WebSocket）。
 * 订阅 `/v1.0/im/bot/messages/get`，自动回传 ACK 帧并捕获 sessionWebhook。
 */
export class DingTalkStreamClient {
  private readonly options: DingTalkStreamClientOptions
  private socket: WebSocket | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private attempt = 0

  /**
   * 构造钉钉 Stream WebSocket 客户端。
   *
   * @param options 客户端连接与回调选项。
   */
  constructor(options: DingTalkStreamClientOptions) {
    this.options = options
  }

  /**
   * 启动 Stream 网关握手与 WebSocket 连接。
   */
  start(): void {
    this.stopped = false
    void this.connectOnce()
  }

  /**
   * 优雅关闭 WebSocket 连接与重连定时器。
   */
  stop(): void {
    this.stopped = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.socket) {
      try {
        this.socket.close()
      } catch {
        // 忽略已关闭连接
      }
      this.socket = null
    }
    this.options.onStateChange('stopped', null)
  }

  /**
   * 执行单次 Stream 网关建连流程：先调用 open 接口换取 endpoint + ticket，再连接 WebSocket。
   */
  private async connectOnce(): Promise<void> {
    if (this.stopped) return
    this.options.onStateChange('connecting', null)

    const fetchImpl = this.options.fetchImpl ?? fetch
    const WebSocketCtor = this.options.WebSocketCtor ?? WebSocket

    try {
      const response = await fetchImpl('https://api.dingtalk.com/v1.0/gateway/connections/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: this.options.clientId,
          clientSecret: this.options.clientSecret,
          subscriptions: [{ type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }],
          ua: `orca-dingtalk-gateway/${GATEWAY_VERSION}`
        })
      })

      if (!response.ok) {
        throw new Error(`Stream 建连失败：HTTP ${response.status}`)
      }
      const data: unknown = await response.json()
      if (!isRecord(data)) {
        throw new Error('Stream 建连响应格式非法')
      }
      const endpoint = pickString(data, ['endpoint'])
      const ticket = pickString(data, ['ticket'])
      if (!endpoint || !ticket) {
        throw new Error('Stream 建连响应缺少 endpoint 或 ticket')
      }

      if (this.stopped) return
      const separator = endpoint.includes('?') ? '&' : '?'
      const wsUrl = `${endpoint}${separator}ticket=${encodeURIComponent(ticket)}`
      const ws = new WebSocketCtor(wsUrl)
      this.socket = ws

      ws.addEventListener('open', () => {
        if (this.stopped) {
          ws.close()
          return
        }
        this.attempt = 0
        this.options.onStateChange('connected', null)
      })

      ws.addEventListener('message', (event) => {
        this.handleFrame(ws, typeof event.data === 'string' ? event.data : String(event.data))
      })

      ws.addEventListener('error', () => {
        if (!this.stopped) {
          this.options.onStateChange('degraded', 'Stream WebSocket 传输异常')
        }
      })

      ws.addEventListener('close', () => {
        if (this.socket === ws) {
          this.socket = null
        }
        if (this.stopped) return
        this.scheduleReconnect('Stream WebSocket 连接已断开')
      })
    } catch (error) {
      if (this.stopped) return
      const msg = error instanceof Error ? error.message : String(error)
      this.scheduleReconnect(msg)
    }
  }

  /**
   * 处理单条 Stream WebSocket 帧：自动回复心跳/消息 ACK 并派发标准化入站消息。
   *
   * @param ws 当前活跃 WebSocket 实例。
   * @param raw 原始文本帧。
   */
  private handleFrame(ws: WebSocket, raw: string): void {
    let frame: unknown
    try {
      frame = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(frame)) return

    const headers = isRecord(frame.headers) ? frame.headers : {}
    const messageId = pickString(headers, ['messageId'])
    const topic = pickString(headers, ['topic'])
    const frameType = pickString(frame, ['type']).toUpperCase()

    if (messageId) {
      const ackPayload =
        frameType === 'SYSTEM' && topic === 'ping'
          ? {
              code: 200,
              headers: { contentType: 'application/json', messageId },
              message: 'OK',
              data: typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data ?? {})
            }
          : {
              code: 200,
              headers: { contentType: 'application/json', messageId },
              message: 'OK',
              data: JSON.stringify({ response: null })
            }
      try {
        ws.send(JSON.stringify(ackPayload))
      } catch {
        // 发送 ACK 失败时等待 close 触发重连
      }
    }

    if (frameType === 'CALLBACK' && topic === '/v1.0/im/bot/messages/get') {
      const normalized = normalizeStreamBotMessage(frame.data)
      if (normalized) {
        this.options.onMessage(normalized)
      }
    }
  }

  /**
   * 安排下一次指数退避重连。
   *
   * @param reason 触发重连的原因描述。
   */
  private scheduleReconnect(reason: string): void {
    this.attempt += 1
    const delayMs = (this.options.backoffMs ?? computeBackoffMs)(this.attempt)
    this.options.onStateChange('degraded', reason)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.connectOnce()
    }, delayMs)
  }
}
