/**
 * 以消息来源（Source）为中心的滑动历史与独立绑定存储模块。
 * 维护最多 200 个来源 × 每个来源最近 50 条消息记录，并以 0600 权限持久化到 ~/.orca/dingtalk-gateway/sources.json。
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  buildSourceKey,
  clampConfidenceThreshold,
  type DeliveredBy,
  type DeliveryState,
  type DraftItem,
  type MessageReadStatus,
  type MessageReplyStatus,
  type ReplyLatencyMetrics,
  type ReplyMode,
  type SessionMapping,
  type SourceConfigPatch,
  type SourceMediaAttachment,
  type SourceMessageRecord,
  type SourceRecord,
  type StoragePolicyConfig
} from './protocol'

/** 最多保留的消息来源数量上限。 */
export const MAX_SOURCES = 200

/** 每个来源最多保留的滑动历史消息条数上限。 */
export const MAX_MESSAGES_PER_SOURCE = 50

/** 来源存储器构造配置项。 */
export interface SourceStoreOptions {
  /** 持久化文件路径（默认 ~/.orca/dingtalk-gateway/sources.json）。 */
  readonly filePath?: string
  /** 是否持久化到磁盘（单测隔离时可设为 false）。 */
  readonly persist?: boolean
  /** 持久化失败时的错误日志回调（避免静默吞错）。 */
  readonly onError?: (message: string) => void
}

/** 写入入站消息时的参数结构。 */
export interface RecordInboundSourceParams {
  readonly chatType: 'direct' | 'group'
  readonly eventType: 'direct' | 'at_me' | 'group'
  readonly conversationId: string
  readonly chatName: string
  readonly messageId: string
  readonly senderOpenDingTalkId: string
  readonly senderUserId?: string
  readonly senderName: string
  readonly text: string
  readonly receivedAt: number
  readonly botName?: string
  readonly media?: SourceMediaAttachment[]
  readonly dryRun?: boolean
}

/** 更新消息回复状态的补丁载荷。 */
export interface SourceMessageUpdatePatch {
  readonly sourceKey: string
  readonly messageId?: string
  readonly draftId?: string
  readonly botName?: string
  readonly suggestedReply?: string
  readonly sentReply?: string
  readonly confidence?: number
  readonly summary?: string
  /** 与本次消息状态同步写入的决策记录。 */
  readonly decision?: string
  readonly nextDraftId?: string | null
  readonly status?: MessageReplyStatus
  readonly reason?: string
  readonly deliveredBy?: DeliveredBy
  readonly latency?: ReplyLatencyMetrics
  readonly knowledgeRefs?: readonly string[]
  readonly ruleName?: string
  readonly deliveryState?: DeliveryState
  readonly sentMessageId?: string
  readonly updatedAt: number
}

/**
 * 返回默认的 sources.json 文件绝对路径（~/.orca/dingtalk-gateway/sources.json）。
 *
 * @returns sources.json 绝对路径。
 */
export function getDefaultSourcesFilePath(): string {
  return join(homedir(), '.orca', 'dingtalk-gateway', 'sources.json')
}

/**
 * 判断未知值是否为普通对象。
 *
 * @param value 待判断值。
 * @returns 为普通对象时返回 true。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验并归一化回复模式字段。
 *
 * @param raw 原始值。
 * @returns 合法 ReplyMode 或 undefined。
 */
function normalizeReplyMode(raw: unknown): ReplyMode | undefined {
  if (
    raw === 'auto_reply' ||
    raw === 'confidence_threshold' ||
    raw === 'draft_only' ||
    raw === 'notify_only'
  ) {
    return raw
  }
  return undefined
}

/** 单个来源保留的历史 Orca 会话记录上限（支持重置或轮换后一键切回）。 */
const MAX_SESSION_HISTORY = 10

/**
 * 将非空会话映射归档进来源的历史会话列表（按 chatId 去重并置顶，最多保留 10 条）。
 *
 * @param source 目标来源记录。
 * @param session 需要归档的会话映射。
 */
function archiveSessionToHistory(source: SourceRecord, session: SessionMapping | null | undefined): void {
  if (!session || !session.chatId.trim()) return
  const existing = Array.isArray(source.sessionHistory) ? source.sessionHistory : []
  const filtered = existing.filter((item) => item.chatId !== session.chatId)
  source.sessionHistory = [{ ...session }, ...filtered].slice(0, MAX_SESSION_HISTORY)
}

/**
 * 深度拷贝单条来源记录，避免外部引用意外修改内部状态。
 *
 * @param record 原始来源记录。
 * @returns 独立副本。
 */
function cloneSource(record: SourceRecord): SourceRecord {
  return {
    ...record,
    session: record.session ? { ...record.session } : null,
    ...(Array.isArray(record.sessionHistory) && record.sessionHistory.length > 0
      ? { sessionHistory: record.sessionHistory.map((item) => ({ ...item })) }
      : {}),
    messages: record.messages.map((msg) => {
      const copy: SourceMessageRecord = { ...msg }
      if (msg.manualReplies) {
        copy.manualReplies = msg.manualReplies.map((reply) => ({
          ...reply,
          ...(reply.readStatus ? { readStatus: { ...reply.readStatus } } : {})
        }))
      }
      if (msg.readStatus) {
        copy.readStatus = { ...msg.readStatus }
      }
      if (msg.media) {
        copy.media = msg.media.map((m) => ({ ...m }))
      } else {
        delete copy.media
      }
      if (msg.latency) {
        copy.latency = { ...msg.latency }
      } else {
        delete copy.latency
      }
      return copy
    })
  }
}

/**
 * 以来源为中心的滑动历史与独立配置管理器。
 */
export class SourceStore {
  private readonly filePath: string
  private readonly persist: boolean
  private readonly onError?: (message: string) => void
  private readonly sources = new Map<string, SourceRecord>()
  private maxSourcesLimit = MAX_SOURCES
  private maxMessagesPerSourceLimit = MAX_MESSAGES_PER_SOURCE
  private retentionDaysLimit = 0

  /**
   * 构造来源历史存储器。
   *
   * @param options 持久化路径、开关与错误日志回调配置。
   */
  constructor(options: SourceStoreOptions = {}) {
    this.filePath = options.filePath ?? getDefaultSourcesFilePath()
    this.persist = options.persist ?? true
    this.onError = options.onError
  }

  /**
   * 从磁盘加载已持久化的来源滑动历史（文件不存在或损坏时安全回退为空）。
   */
  load(): void {
    this.sources.clear()
    if (!this.persist || !existsSync(this.filePath)) return
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      const list = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed) && Array.isArray(parsed.sources)
          ? parsed.sources
          : []

      for (const item of list) {
        if (!isRecord(item)) continue
        const sourceKey = typeof item.sourceKey === 'string' ? item.sourceKey.trim() : ''
        const conversationId =
          typeof item.conversationId === 'string' ? item.conversationId.trim() : ''
        if (!sourceKey || !conversationId) continue

        const chatType: 'direct' | 'group' = item.chatType === 'direct' ? 'direct' : 'group'
        const eventType: 'direct' | 'at_me' | 'group' =
          item.eventType === 'direct' || item.eventType === 'at_me' || item.eventType === 'group'
            ? item.eventType
            : chatType === 'direct'
              ? 'direct'
              : 'at_me'

        const rawMessages = Array.isArray(item.messages)
          ? (item.messages as SourceMessageRecord[])
              .filter((m): m is SourceMessageRecord => isRecord(m))
              .slice(-MAX_MESSAGES_PER_SOURCE)
          : []

        const parsedSenderUserId =
          typeof item.senderUserId === 'string' && item.senderUserId.trim()
            ? item.senderUserId
            : undefined
        const parsedBotOverride =
          typeof item.botNameOverride === 'string' && item.botNameOverride.trim()
            ? item.botNameOverride.trim()
            : undefined
        const parsedBotIdOverride =
          typeof item.botIdOverride === 'string' && item.botIdOverride.trim()
            ? item.botIdOverride.trim()
            : undefined
        const parsedReplyOverride = normalizeReplyMode(item.replyModeOverride)
        const parsedConfidenceOverride =
          typeof item.confidenceThresholdOverride === 'number' &&
          Number.isFinite(item.confidenceThresholdOverride)
            ? clampConfidenceThreshold(item.confidenceThresholdOverride)
            : undefined

        const record: SourceRecord = {
          sourceKey,
          chatType,
          eventType,
          conversationId,
          ...(typeof item.avatarUrl === 'string' && /^(https?:\/\/|data:image\/)/i.test(item.avatarUrl)
            ? { avatarUrl: item.avatarUrl } : {}),
          chatName: typeof item.chatName === 'string' && item.chatName.trim() ? item.chatName : '钉钉会话',
          senderOpenDingTalkId:
            typeof item.senderOpenDingTalkId === 'string' ? item.senderOpenDingTalkId : '',
          ...(parsedSenderUserId !== undefined ? { senderUserId: parsedSenderUserId } : {}),
          senderName: typeof item.senderName === 'string' ? item.senderName : '未知发送人',
          ...(parsedBotOverride !== undefined ? { botNameOverride: parsedBotOverride } : {}),
          ...(parsedBotIdOverride !== undefined ? { botIdOverride: parsedBotIdOverride } : {}),
          ...(parsedReplyOverride !== undefined ? { replyModeOverride: parsedReplyOverride } : {}),
          ...(parsedConfidenceOverride !== undefined
            ? { confidenceThresholdOverride: parsedConfidenceOverride }
            : {}),
          session: isRecord(item.session) && typeof item.session.chatId === 'string'
            ? {
                conversationId:
                  typeof item.session.conversationId === 'string'
                    ? item.session.conversationId
                    : conversationId,
                botName: typeof item.session.botName === 'string' ? item.session.botName : '',
                ...(typeof item.session.botId === 'string' && item.session.botId.trim()
                  ? { botId: item.session.botId.trim() }
                  : {}),
                chatId: item.session.chatId,
                title: typeof item.session.title === 'string' ? item.session.title : '',
                turnCount:
                  typeof item.session.turnCount === 'number' &&
                  Number.isFinite(item.session.turnCount) &&
                  item.session.turnCount >= 0
                    ? Math.floor(item.session.turnCount)
                    : 1,
                updatedAt: typeof item.session.updatedAt === 'number' ? item.session.updatedAt : 0
              }
            : null,
          ...(Array.isArray(item.sessionHistory)
            ? {
                sessionHistory: item.sessionHistory
                  .filter((h): h is Record<string, unknown> => isRecord(h) && typeof h.chatId === 'string' && h.chatId.trim().length > 0)
                  .slice(0, MAX_SESSION_HISTORY)
                  .map((h) => ({
                    conversationId:
                      typeof h.conversationId === 'string' ? h.conversationId : conversationId,
                    botName: typeof h.botName === 'string' ? h.botName : '',
                    chatId: (h.chatId as string).trim(),
                    title: typeof h.title === 'string' ? h.title : '',
                    turnCount:
                      typeof h.turnCount === 'number' && Number.isFinite(h.turnCount) && h.turnCount >= 0
                        ? Math.floor(h.turnCount)
                        : 1,
                    updatedAt: typeof h.updatedAt === 'number' ? h.updatedAt : 0
                  }))
              }
            : {}),
          lastMessagePreview:
            typeof item.lastMessagePreview === 'string' ? item.lastMessagePreview : '',
          lastActivityAt: typeof item.lastActivityAt === 'number' ? item.lastActivityAt : 0,
          pendingDraftCount: typeof item.pendingDraftCount === 'number' ? item.pendingDraftCount : 0,
          pinned: item.pinned === true,
          archived: item.archived === true,
          muted: item.muted === true,
          messages: rawMessages
        }
        this.sources.set(sourceKey, record)
      }
      this.enforceSourceLimit()
    } catch {
      // 文件损坏时忽略并重新初始化
      this.sources.clear()
    }
  }

  /**
   * 置顶优先，组内按最近活跃时间倒序返回来源副本。
   *
   * @returns SourceRecord 副本数组。
   */
  getAll(): SourceRecord[] {
    return Array.from(this.sources.values())
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastActivityAt - a.lastActivityAt)
      .map(cloneSource)
  }

  /**
   * 按 sourceKey 查询单个来源记录副本。
   *
   * @param sourceKey 稳定来源键。
   * @returns 找到时返回副本，否则返回 null。
   */
  get(sourceKey: string): SourceRecord | null {
    const found = this.sources.get(sourceKey)
    return found ? cloneSource(found) : null
  }

  /**
   * 写入一条标准化入站消息并更新对应来源的滑动历史窗口（最多 200 来源 × 50 消息）。
   *
   * @param params 入站消息参数。
   * @returns 更新后的来源记录副本。
   */
  recordInbound(params: RecordInboundSourceParams): SourceRecord {
    const sourceKey = buildSourceKey({
      chatType: params.chatType,
      conversationId: params.conversationId,
      senderOpenDingTalkId: params.senderOpenDingTalkId
    })

    let source = this.sources.get(sourceKey)
    if (!source) {
      source = {
        sourceKey,
        chatType: params.chatType,
        eventType: params.eventType,
        conversationId: params.conversationId,
        chatName: params.chatName || params.senderName || '钉钉会话',
        senderOpenDingTalkId: params.senderOpenDingTalkId,
        ...(params.senderUserId !== undefined ? { senderUserId: params.senderUserId } : {}),
        senderName: params.senderName,
        session: null,
        lastMessagePreview: '',
        lastActivityAt: params.receivedAt,
        pendingDraftCount: 0,
        messages: []
      }
      this.sources.set(sourceKey, source)
    }

    source.eventType = params.eventType
    source.conversationId = params.conversationId
    if (params.chatName.trim()) source.chatName = params.chatName
    if (params.senderOpenDingTalkId.trim()) {
      source.senderOpenDingTalkId = params.senderOpenDingTalkId
    }
    if (params.senderUserId) source.senderUserId = params.senderUserId
    if (params.senderName.trim()) source.senderName = params.senderName
    source.lastMessagePreview = params.text.replace(/\s+/g, ' ').trim().slice(0, 140)
    source.lastActivityAt = Math.max(source.lastActivityAt, params.receivedAt)

    const existingIdx = source.messages.findIndex((m) => m.messageId === params.messageId)
    const msgRecord: SourceMessageRecord = {
      id: existingIdx >= 0 ? source.messages[existingIdx].id : `smsg-${randomBytes(4).toString('hex')}`,
      messageId: params.messageId,
      eventType: params.eventType,
      senderOpenDingTalkId: params.senderOpenDingTalkId,
      ...(params.senderUserId !== undefined ? { senderUserId: params.senderUserId } : {}),
      senderName: params.senderName,
      text: params.text,
      receivedAt: params.receivedAt,
      ...(params.media && params.media.length > 0
        ? { media: params.media.map((m) => ({ ...m })) }
        : {}),
      ...(params.botName !== undefined ? { botName: params.botName } : {}),
      ...(params.dryRun ? { dryRun: true } : {}),
      updatedAt: params.receivedAt
    }

    if (existingIdx >= 0) {
      source.messages[existingIdx] = { ...source.messages[existingIdx], ...msgRecord }
    } else {
      if (!params.dryRun) {
        msgRecord.unread = true
        source.archived = false
      }
      source.messages.push(msgRecord)
      if (source.messages.length > this.maxMessagesPerSourceLimit) {
        source.messages.splice(0, source.messages.length - this.maxMessagesPerSourceLimit)
      }
    }

    this.enforceSourceLimit()
    this.save()
    return cloneSource(source)
  }

  /**
   * 更新动态存储上限与保留天数，并立即执行一次历史裁剪。
   *
   * @param policy 新的存储策略配置。
   * @param now 当前毫秒时间戳。
   * @returns 裁剪掉的历史消息总数。
   */
  applyStoragePolicy(policy: StoragePolicyConfig, now = Date.now()): number {
    this.maxSourcesLimit = Math.min(500, Math.max(50, Math.round(policy.maxSources)))
    this.maxMessagesPerSourceLimit = Math.min(
      200,
      Math.max(20, Math.round(policy.maxMessagesPerSource))
    )
    this.retentionDaysLimit = Math.min(365, Math.max(0, Math.round(policy.retentionDays)))
    let removedMessages = 0
    const cutoff =
      this.retentionDaysLimit > 0 ? now - this.retentionDaysLimit * 86_400_000 : 0
    for (const source of this.sources.values()) {
      const before = source.messages.length
      if (cutoff > 0) {
        source.messages = source.messages.filter(
          (m) => m.starred || (m.receivedAt || m.updatedAt || now) >= cutoff
        )
      }
      if (source.messages.length > this.maxMessagesPerSourceLimit) {
        source.messages.splice(0, source.messages.length - this.maxMessagesPerSourceLimit)
      }
      removedMessages += before - source.messages.length
    }
    this.enforceSourceLimit()
    this.save()
    return removedMessages
  }

  /**
   * 收藏或取消收藏指定来源中的某条消息。
   *
   * @param sourceKey 来源键。
   * @param messageId 消息 ID 或记录 ID。
   * @param starred 显式指定目标收藏状态（省略时自动翻转）。
   * @returns 更新后的收藏状态；未找到返回 null。
   */
  toggleStarMessage(sourceKey: string, messageId: string, starred?: boolean): boolean | null {
    const source = this.sources.get(sourceKey)
    if (!source) return null
    const msg = source.messages.find((m) => m.messageId === messageId || m.id === messageId)
    if (!msg) return null
    msg.starred = typeof starred === 'boolean' ? starred : !msg.starred
    this.save()
    return msg.starred
  }

  /**
   * 标记指定消息的用户评价（点赞或点踩）。
   *
   * @param sourceKey 来源键。
   * @param messageId 消息 ID 或记录 ID。
   * @param rating 评价结果。
   * @returns 更新成功返回 true。
   */
  setMessageFeedback(sourceKey: string, messageId: string, rating: 'up' | 'down'): boolean {
    const source = this.sources.get(sourceKey)
    if (!source) return false
    const msg = source.messages.find((m) => m.messageId === messageId || m.id === messageId)
    if (!msg) return false
    msg.feedback = rating
    this.save()
    return true
  }

  /**
   * @param key 稳定会话键。
   * @returns 是否只保留消息、不弹出桌面通知。
   */
  isMuted(key: string): boolean {
    return this.sources.get(key)?.muted === true
  }

  /**
   * 本地整理不改变活动时间、投递策略或钉钉端已读状态。
   * @param key 会话键。
   * @param action 目标状态，重复请求保持幂等。
   * @param ids 用户实际看到的记录 ID，避免并发新消息被误读。
   */
  organize(key: string, action: string, ids: readonly string[] = []): void {
    /** 只处理已有来源。 */
    const source = this.sources.get(key)
    if (!source) throw new Error('会话不存在')
    switch (action) {
      case 'read':
      case 'unread':
        for (const m of source.messages) {
          if (!m.dryRun && ids.includes(m.id)) m.unread = action === 'unread'
        }
        break
      case 'pin':
      case 'unpin':
        if (action === 'pin' && !source.pinned &&
            Array.from(this.sources.values()).filter(item => item.pinned).length >= MAX_SOURCES - 1) {
          throw new Error('请为新会话保留一个位置')
        }
        source.pinned = action === 'pin'
        break
      case 'mute':
      case 'unmute':
        source.muted = action === 'mute'
        break
      case 'archive':
      case 'restore':
        if (action === 'archive' && source.messages.some(m => m.unread && !ids.includes(m.id))) {
          throw new Error('会话有新消息，请查看后再归档')
        }
        source.archived = action === 'archive'
        break
      default: throw new Error('无效的会话操作')
    }
    this.save()
  }

  /**
   * 在原消息下追加人工回复，期间即使收到新消息也不转移目标。
   * @param key 原会话键。
   * @param id 历史记录 ID。
   * @param reply 实际发送内容、时间与通道。
   */
  appendManual(
    key: string,
    id: string,
    reply: { text: string; at: number; via: DeliveredBy; sentMessageId?: string; quotedMessageId?: string }
  ): void {
    /** 按发送时锁定的记录定位，已裁剪时不回写其他消息。 */
    const source = this.sources.get(key)
    /** 保留此前的 AI 结果及人工回复。 */
    const message = source?.messages.find(item => item.id === id)
    if (!source || !message) return
    message.manualReplies = [...(message.manualReplies ?? []), reply].slice(-50)
    source.lastActivityAt = Math.max(source.lastActivityAt, reply.at)
    this.save()
  }

  /**
   * 标记某条已发回复（或指定索引的人工追加回复）已撤回。
   *
   * @param sourceKey 来源键。
   * @param recordId 消息记录 ID。
   * @param recalledAt 撤回时间戳。
   * @param manualIndex 可选人工回复索引。
   * @returns 更新后的来源副本或 null。
   */
  markMessageRecalled(
    sourceKey: string,
    recordId: string,
    recalledAt: number,
    manualIndex?: number
  ): SourceRecord | null {
    const source = this.sources.get(sourceKey)
    const msg = source?.messages.find((item) => item.id === recordId || item.messageId === recordId)
    if (!source || !msg) return null
    if (typeof manualIndex === 'number' && msg.manualReplies?.[manualIndex]) {
      msg.manualReplies[manualIndex] = { ...msg.manualReplies[manualIndex], recalledAt }
    } else {
      msg.recalledAt = recalledAt
    }
    this.save()
    return cloneSource(source)
  }

  /**
   * 写入某条已发回复（或指定索引的人工追加回复）的已读状态查询结果。
   *
   * @param sourceKey 来源键。
   * @param recordId 消息记录 ID。
   * @param readStatus 已读状态对象。
   * @param manualIndex 可选人工回复索引。
   * @returns 更新后的来源副本或 null。
   */
  setMessageReadStatus(
    sourceKey: string,
    recordId: string,
    readStatus: MessageReadStatus,
    manualIndex?: number
  ): SourceRecord | null {
    const source = this.sources.get(sourceKey)
    const msg = source?.messages.find((item) => item.id === recordId || item.messageId === recordId)
    if (!source || !msg) return null
    if (typeof manualIndex === 'number' && msg.manualReplies?.[manualIndex]) {
      msg.manualReplies[manualIndex] = {
        ...msg.manualReplies[manualIndex],
        readStatus: { ...readStatus }
      }
    } else {
      msg.readStatus = { ...readStatus }
    }
    this.save()
    return cloneSource(source)
  }

  /**
   * 更新指定来源内某条消息的 Bot 建议回复、置信度、状态（pending/auto_sent/manual_sent/discarded/blocked）与通道信息。
   *
   * @param patch 消息状态补丁。
   * @param persist 批量忽略时延迟到同步待审计数后统一写入。
   * @returns 更新后的来源记录副本；未找到来源时返回 null。
   */
  updateMessageStatus(patch: SourceMessageUpdatePatch, persist = true): SourceRecord | null {
    const source = this.sources.get(patch.sourceKey)
    if (!source) return null

    let idx = -1
    if (patch.draftId) {
      idx = source.messages.findIndex((m) => m.draftId === patch.draftId)
    }
    if (idx < 0 && patch.messageId) {
      for (let i = source.messages.length - 1; i >= 0; i -= 1) {
        if (source.messages[i].messageId === patch.messageId) {
          idx = i
          break
        }
      }
    }
    if (idx < 0 && !patch.messageId && !patch.draftId && source.messages.length > 0) {
      idx = source.messages.length - 1
    }

    if (idx >= 0) {
      const prev = source.messages[idx]
      const updatedMsg: SourceMessageRecord = {
        ...prev,
        ...(patch.botName !== undefined ? { botName: patch.botName } : {}),
        ...(patch.suggestedReply !== undefined ? { suggestedReply: patch.suggestedReply } : {}),
        ...(patch.sentReply !== undefined ? { sentReply: patch.sentReply } : {}),
        ...(patch.confidence !== undefined ? { confidence: patch.confidence } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        ...(patch.nextDraftId !== undefined && patch.nextDraftId !== null
          ? { draftId: patch.nextDraftId }
          : {}),
        ...(patch.decision !== undefined ? { decision: patch.decision } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.reason !== undefined ? { reason: patch.reason } : {}),
        ...(patch.deliveredBy !== undefined ? { deliveredBy: patch.deliveredBy } : {}),
        ...(patch.latency !== undefined ? { latency: { ...patch.latency } } : {}),
        ...(patch.knowledgeRefs !== undefined && patch.knowledgeRefs.length > 0
          ? { knowledgeRefs: [...patch.knowledgeRefs] }
          : {}),
        ...(patch.ruleName !== undefined ? { ruleName: patch.ruleName } : {}),
        ...(patch.deliveryState !== undefined ? { deliveryState: patch.deliveryState } : {}),
        ...(patch.sentMessageId !== undefined ? { sentMessageId: patch.sentMessageId } : {}),
        updatedAt: patch.updatedAt
      }
      if (patch.nextDraftId === null) {
        delete updatedMsg.draftId
      }
      source.messages[idx] = updatedMsg
    }

    source.lastActivityAt = Math.max(source.lastActivityAt, patch.updatedAt)
    if (persist) this.save()
    return cloneSource(source)
  }

  /**
   * 更新按来源独立配置（绑定 Bot、回复模式、置信度阈值覆盖）。
   * 若切换了绑定 Bot 且与当前映射会话不一致，自动清空旧会话映射。
   *
   * @param patch 来源配置补丁。
   * @returns 更新后的来源记录副本；来源不存在返回 null。
   */
  updateSourceConfig(patch: SourceConfigPatch): SourceRecord | null {
    const source = this.sources.get(patch.sourceKey)
    if (!source) return null

    if (patch.botNameOverride !== undefined) {
      const nextBot = typeof patch.botNameOverride === 'string' ? patch.botNameOverride.trim() : ''
      const prevBot = source.botNameOverride ?? ''
      if (nextBot) {
        source.botNameOverride = nextBot
      } else {
        delete source.botNameOverride
        delete source.botIdOverride
      }
      if (nextBot !== prevBot && source.session && nextBot && source.session.botName !== nextBot) {
        source.session = null
      }
    }

    if (patch.botIdOverride !== undefined) {
      const nextBotId = typeof patch.botIdOverride === 'string' ? patch.botIdOverride.trim() : ''
      if (nextBotId && source.botNameOverride) {
        source.botIdOverride = nextBotId
      } else {
        delete source.botIdOverride
      }
    }

    if (patch.replyModeOverride !== undefined) {
      const nextMode =
        patch.replyModeOverride === null ? undefined : normalizeReplyMode(patch.replyModeOverride)
      if (nextMode !== undefined) {
        source.replyModeOverride = nextMode
      } else {
        delete source.replyModeOverride
      }
    }

    if (patch.confidenceThresholdOverride !== undefined) {
      if (patch.confidenceThresholdOverride === null) {
        delete source.confidenceThresholdOverride
      } else {
        source.confidenceThresholdOverride = clampConfidenceThreshold(
          patch.confidenceThresholdOverride
        )
      }
    }

    this.save()
    return cloneSource(source)
  }

  /**
   * 按最新 Orca Bot 发现结果批量同步各来源的 `botNameOverride` / `botIdOverride` 及会话映射中的 Bot 名称与 ID。
   * 仅在存在实际变更时写盘。
   *
   * @param resolveTarget 根据当前名称与可选 ID 解析最新 Bot 身份的回调。
   * @returns 发生变更的来源数量。
   */
  syncBotIdentities(
    resolveTarget: (
      botName: string,
      botId?: string
    ) => { readonly botName: string; readonly botId?: string; readonly nameChanged: boolean; readonly idChanged: boolean }
  ): number {
    let changedCount = 0
    for (const source of this.sources.values()) {
      let sourceChanged = false
      if (source.botNameOverride) {
        const res = resolveTarget(source.botNameOverride, source.botIdOverride)
        if (res.nameChanged && res.botName) {
          source.botNameOverride = res.botName
          sourceChanged = true
        }
        if (res.idChanged && res.botId) {
          source.botIdOverride = res.botId
          sourceChanged = true
        }
      }
      if (source.session && source.session.botName) {
        const res = resolveTarget(source.session.botName, source.session.botId)
        if (res.nameChanged && res.botName) {
          source.session = { ...source.session, botName: res.botName }
          sourceChanged = true
        }
        if (res.idChanged && res.botId) {
          source.session = { ...source.session, botId: res.botId }
          sourceChanged = true
        }
      }
      if (sourceChanged) {
        changedCount += 1
      }
    }
    if (changedCount > 0) {
      this.save()
    }
    return changedCount
  }

  /**
   * 设置或更新指定来源当前映射的 Orca (botName, chatId) 会话，并将旧会话归档至 sessionHistory。
   *
   * @param sourceKey 来源键。
   * @param session 最新会话映射（或 null）。
   */
  setSourceSession(sourceKey: string, session: SessionMapping | null): void {
    const source = this.sources.get(sourceKey)
    if (!source) return
    if (source.session && (!session || source.session.chatId !== session.chatId)) {
      archiveSessionToHistory(source, source.session)
    }
    source.session = session ? { ...session } : null
    if (session) {
      archiveSessionToHistory(source, session)
    }
    this.save()
  }

  /**
   * 更新会话头像，允许远端地址和本地图片数据。
   *
   * @param sourceKey 来源键。
   * @param avatarUrl 真实头像地址。
   * @returns 头像是否发生变化。
   */
  setAvatarUrl(sourceKey: string, avatarUrl: string): boolean {
    const source = this.sources.get(sourceKey)
    const url = avatarUrl.trim()
    if (!source || !/^(https?:\/\/|data:image\/)/i.test(url) || source.avatarUrl === url) return false
    source.avatarUrl = url
    return true
  }

  /**
   * 将指定来源重新绑定到指定的历史或已有 Orca 会话（chatId）。
   * 原有会话会被自动归档进 sessionHistory，方便随时再次切回。
   *
   * @param sourceKey 来源键。
   * @param session 目标会话映射。
   * @returns 更新后的来源副本或 null。
   */
  rebindSourceSession(sourceKey: string, session: SessionMapping): SourceRecord | null {
    const source = this.sources.get(sourceKey)
    if (!source) return null
    if (source.session && source.session.chatId !== session.chatId) {
      archiveSessionToHistory(source, source.session)
    }
    source.session = { ...session }
    archiveSessionToHistory(source, session)
    this.save()
    return cloneSource(source)
  }

  /**
   * 重置指定来源的 Orca 会话映射（下次投递将自动走 --chat new），同时保留旧会话至历史列表。
   *
   * @param sourceKey 来源键。
   * @returns 找到并重置返回更新后的来源副本，否则返回 null。
   */
  resetSourceSession(sourceKey: string): SourceRecord | null {
    const source = this.sources.get(sourceKey)
    if (!source) return null
    if (source.session) {
      archiveSessionToHistory(source, source.session)
    }
    source.session = null
    this.save()
    return cloneSource(source)
  }

  /**
   * 按钉钉会话 ID 重置所有匹配的来源会话映射，并将原会话归档至历史列表。
   *
   * @param conversationId 钉钉会话 ID。
   * @returns 被清空会话映射的来源副本数组。
   */
  resetSessionsByConversationId(conversationId: string): SourceRecord[] {
    const target = conversationId.trim()
    if (!target) return []
    const resetList: SourceRecord[] = []
    for (const source of this.sources.values()) {
      if (source.conversationId === target || source.session?.conversationId === target) {
        if (source.session) {
          archiveSessionToHistory(source, source.session)
        }
        source.session = null
        resetList.push(cloneSource(source))
      }
    }
    if (resetList.length > 0) {
      this.save()
    }
    return resetList
  }

  /**
   * 按当前活跃待审草稿列表刷新各来源的 pendingDraftCount。
   *
   * @param drafts 当前活跃待审草稿队列。
   * @param pendingChanges 是否还有待落盘的批量历史修改。
   */
  syncPendingDraftCounts(drafts: readonly DraftItem[], pendingChanges = false): void {
    const counts = new Map<string, number>()
    for (const draft of drafts) {
      const key =
        draft.sourceKey ||
        buildSourceKey({
          chatType: draft.eventType === 'direct' ? 'direct' : 'group',
          conversationId: draft.conversationId,
          senderOpenDingTalkId: draft.senderOpenDingTalkId
        })
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    /** 即便计数未变化也不能丢掉已更新的历史记录。 */
    let changed = pendingChanges
    for (const [key, source] of this.sources.entries()) {
      const nextCount = counts.get(key) ?? 0
      if (source.pendingDraftCount !== nextCount) {
        source.pendingDraftCount = nextCount
        changed = true
      }
    }
    if (changed) {
      this.save()
    }
  }

  /**
   * 裁剪超限来源，优先保留置顶项，再按最近活跃时间保留。
   */
  private enforceSourceLimit(): void {
    if (this.sources.size <= this.maxSourcesLimit) return
    /** 不让低频置顶会话因新来源进入而被裁剪。 */
    const sorted = Array.from(this.sources.values()).sort(
      (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastActivityAt - a.lastActivityAt
    )
    const keepKeys = new Set(sorted.slice(0, this.maxSourcesLimit).map((s) => s.sourceKey))
    for (const key of this.sources.keys()) {
      if (!keepKeys.has(key)) {
        this.sources.delete(key)
      }
    }
  }

  /**
   * 以 0600 权限原子持久化来源滑动历史到磁盘。
   */
  save(): void {
    if (!this.persist) return
    try {
      const dir = dirname(this.filePath)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const payload = {
        version: 1,
        updatedAt: Date.now(),
        sources: this.getAll()
      }
      writeFileSync(this.filePath, JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        mode: 0o600
      })
      try {
        chmodSync(this.filePath, 0o600)
      } catch {
        // 部分文件系统忽略 chmod
      }
    } catch (error) {
      // 持久化异常不阻断主收发链路，但必须通过回调记录日志便于排查
      this.onError?.(
        `持久化 sources.json (${this.filePath}) 失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /**
   * 删除单个来源记录。
   * @param key 来源键。
   * @returns 是否确实删除了一条记录。
   */
  remove(key: string): boolean {
    return this.sources.delete(key)
  }

  /**
   * 清空内存中的全部来源记录。
   */
  clear(): void {
    this.sources.clear()
  }
}
