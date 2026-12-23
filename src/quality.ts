/**
 * 回复质量中心与知识库模块。
 * 负责回复风格预设、常用回复话术、知识库关键词匹配与上下文注入、
 * 联系人背景档案、AI 回复评价（点赞/点踩）、人工修改记录与历史消息离线回放测试。
 */
import { randomBytes } from 'node:crypto'
import type {
  CannedReplyItem,
  ContactProfile,
  KnowledgeEntry,
  QualityConfig,
  ReplyEditRecord,
  ReplyFeedbackRecord,
  ReplyStyleMode,
  ReplayTestItem,
  RoutingBinding,
  SafetyPolicyConfig,
  SourceRecord
} from './protocol'
import { SafetyController } from './safety'

/** 评价记录最大保留条数。 */
export const MAX_FEEDBACK_RECORDS = 300

/** 人工修改对比记录最大保留条数。 */
export const MAX_EDIT_RECORDS = 300

/** 回复风格对应的中文提示指令映射。 */
export const REPLY_STYLE_INSTRUCTIONS: Readonly<Record<Exclude<ReplyStyleMode, 'custom'>, string>> = {
  natural: '保持自然、礼貌、清晰的日常办公语气，直接回应对方问题。',
  concise: '尽量简短精炼，优先用 1–3 句话直奔结论，避免客套铺垫。',
  formal: '使用正式、严谨、专业的商务书面语，措辞克制准确。'
}

/** 默认回复质量与知识库配置。 */
export const DEFAULT_QUALITY_CONFIG: QualityConfig = {
  replyStyle: 'natural',
  customStylePrompt: '',
  cannedReplies: [],
  knowledgeBase: [],
  contactProfiles: {},
  feedbacks: [],
  editHistory: []
}

/**
 * 归一化标签/关键词数组。
 *
 * @param raw 原始数组或逗号分隔文本。
 * @param maxCount 最大数量。
 * @returns 去重后的字符串列表。
 */
function normalizeTerms(raw: unknown, maxCount = 50): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，、\n]/)
      : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const val = typeof item === 'string' ? item.trim() : ''
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
    if (out.length >= maxCount) break
  }
  return out
}

/**
 * 将未知持久化对象安全归一化为 `QualityConfig`。
 *
 * @param raw 原始配置对象。
 * @returns 合法的 `QualityConfig` 副本。
 */
export function normalizeQualityConfig(raw: unknown): QualityConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const replyStyle: ReplyStyleMode =
    input.replyStyle === 'concise' ||
    input.replyStyle === 'formal' ||
    input.replyStyle === 'custom' ||
    input.replyStyle === 'natural'
      ? input.replyStyle
      : 'natural'
  const customStylePrompt =
    typeof input.customStylePrompt === 'string' ? input.customStylePrompt.trim().slice(0, 600) : ''

  const cannedReplies: CannedReplyItem[] = Array.isArray(input.cannedReplies)
    ? input.cannedReplies
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `canned-${randomBytes(4).toString('hex')}`,
          title: typeof x.title === 'string' ? x.title.trim().slice(0, 80) : '未命名话术',
          content: typeof x.content === 'string' ? x.content.trim().slice(0, 2000) : '',
          tags: normalizeTerms(x.tags, 10),
          updatedAt: typeof x.updatedAt === 'number' && Number.isFinite(x.updatedAt) ? x.updatedAt : Date.now()
        }))
        .filter((x) => x.content.length > 0)
        .slice(0, 200)
    : []

  const knowledgeBase: KnowledgeEntry[] = Array.isArray(input.knowledgeBase)
    ? input.knowledgeBase
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `kb-${randomBytes(4).toString('hex')}`,
          title: typeof x.title === 'string' ? x.title.trim().slice(0, 100) : '未命名知识',
          category: typeof x.category === 'string' && x.category.trim() ? x.category.trim().slice(0, 40) : '常见问题',
          keywords: normalizeTerms(x.keywords, 30),
          content: typeof x.content === 'string' ? x.content.trim().slice(0, 3000) : '',
          enabled: x.enabled !== false,
          updatedAt: typeof x.updatedAt === 'number' && Number.isFinite(x.updatedAt) ? x.updatedAt : Date.now()
        }))
        .filter((x) => x.title.length > 0 && x.content.length > 0)
        .slice(0, 200)
    : []

  const contactProfiles: Record<string, ContactProfile> = {}
  if (input.contactProfiles && typeof input.contactProfiles === 'object') {
    for (const [key, val] of Object.entries(input.contactProfiles as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue
      const item = val as Record<string, unknown>
      const sourceKey = (typeof item.sourceKey === 'string' && item.sourceKey.trim()) || key.trim()
      if (!sourceKey) continue
      contactProfiles[sourceKey] = {
        sourceKey,
        note: typeof item.note === 'string' ? item.note.trim().slice(0, 500) : '',
        background: typeof item.background === 'string' ? item.background.trim().slice(0, 800) : '',
        tags: normalizeTerms(item.tags, 20),
        group: typeof item.group === 'string' ? item.group.trim().slice(0, 60) : '',
        updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now()
      }
    }
  }

  const feedbacks: ReplyFeedbackRecord[] = Array.isArray(input.feedbacks)
    ? input.feedbacks
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `fb-${randomBytes(4).toString('hex')}`,
          sourceKey: typeof x.sourceKey === 'string' ? x.sourceKey : '',
          messageId: typeof x.messageId === 'string' ? x.messageId : '',
          botName: typeof x.botName === 'string' ? x.botName : '',
          rating: (x.rating === 'down' ? 'down' : 'up') as 'up' | 'down',
          ...(typeof x.comment === 'string' && x.comment.trim()
            ? { comment: x.comment.trim().slice(0, 300) }
            : {}),
          at: typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : Date.now()
        }))
        .filter((x) => x.sourceKey && x.messageId)
        .slice(0, MAX_FEEDBACK_RECORDS)
    : []

  const editHistory: ReplyEditRecord[] = Array.isArray(input.editHistory)
    ? input.editHistory
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x) => ({
          id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `ed-${randomBytes(4).toString('hex')}`,
          sourceKey: typeof x.sourceKey === 'string' ? x.sourceKey : '',
          messageId: typeof x.messageId === 'string' ? x.messageId : '',
          ...(typeof x.draftId === 'string' && x.draftId ? { draftId: x.draftId } : {}),
          chatName: typeof x.chatName === 'string' ? x.chatName : '',
          botName: typeof x.botName === 'string' ? x.botName : '',
          originalText: typeof x.originalText === 'string' ? x.originalText : '',
          finalText: typeof x.finalText === 'string' ? x.finalText : '',
          changedRatio:
            typeof x.changedRatio === 'number' && Number.isFinite(x.changedRatio)
              ? Math.min(1, Math.max(0, x.changedRatio))
              : 0,
          at: typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : Date.now()
        }))
        .filter((x) => x.sourceKey && x.messageId)
        .slice(0, MAX_EDIT_RECORDS)
    : []

  return {
    replyStyle,
    customStylePrompt,
    cannedReplies,
    knowledgeBase,
    contactProfiles,
    feedbacks,
    editHistory
  }
}

/**
 * 按入站消息文本匹配已启用的知识库条目（按命中关键词数降序，最多返回前 3 条）。
 *
 * @param text 入站消息文本。
 * @param entries 知识库条目列表。
 * @returns 命中的知识库条目列表。
 */
export function matchKnowledgeEntries(
  text: string,
  entries: readonly KnowledgeEntry[]
): KnowledgeEntry[] {
  const lower = text.trim().toLowerCase()
  if (!lower || entries.length === 0) return []
  const scored: { entry: KnowledgeEntry; score: number }[] = []
  for (const entry of entries) {
    if (!entry.enabled) continue
    let score = 0
    if (entry.title && lower.includes(entry.title.toLowerCase())) {
      score += 2
    }
    for (const kw of entry.keywords) {
      if (kw && lower.includes(kw.toLowerCase())) {
        score += 1
      }
    }
    if (score > 0) {
      scored.push({ entry, score })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, 3).map((item) => item.entry)
}

/**
 * 生成注入给 Orca Bot 的回复风格、联系人背景与知识库参考片段。
 *
 * @param params 入站文本、来源键与质量配置。
 * @returns 附加提示文本与命中的知识库标题列表（供回复依据展示）。
 */
export function buildQualityPromptAugmentation(params: {
  readonly sourceKey: string
  readonly inboundText: string
  readonly quality: QualityConfig
}): { readonly promptSection: string; readonly knowledgeRefs: string[] } {
  const sections: string[] = []
  const styleText =
    params.quality.replyStyle === 'custom'
      ? params.quality.customStylePrompt.trim()
      : REPLY_STYLE_INSTRUCTIONS[params.quality.replyStyle]
  if (styleText) {
    sections.push(`- 回复风格要求：${styleText}`)
  }

  const profile = params.quality.contactProfiles[params.sourceKey]
  if (profile) {
    const parts: string[] = []
    if (profile.group) parts.push(`分组=${profile.group}`)
    if (profile.tags.length > 0) parts.push(`标签=${profile.tags.join('/')}`)
    if (profile.background) parts.push(`背景=${profile.background}`)
    if (parts.length > 0) {
      sections.push(`- 联系人背景：${parts.join('；')}`)
    }
  }

  const matchedKb = matchKnowledgeEntries(params.inboundText, params.quality.knowledgeBase)
  const knowledgeRefs = matchedKb.map((k) => k.title)
  if (matchedKb.length > 0) {
    const kbLines = matchedKb.map(
      (k, idx) => `  ${idx + 1}. [${k.category}] ${k.title}：${k.content.slice(0, 400)}`
    )
    sections.push(`- 参考知识库（优先依据以下事实回复）：\n${kbLines.join('\n')}`)
  }

  return {
    promptSection: sections.length > 0 ? sections.join('\n') : '',
    knowledgeRefs
  }
}

/**
 * 计算 AI 原稿与人工最终发送正文之间的近似改动比例（0 表示完全未改，1 表示完全重写）。
 *
 * @param originalText AI 原稿。
 * @param finalText 人工最终发送文本。
 * @returns 0 到 1 之间保留两位小数的改动比例。
 */
export function computeEditChangeRatio(originalText: string, finalText: string): number {
  const a = originalText.trim()
  const b = finalText.trim()
  if (a === b) return 0
  if (!a || !b) return 1
  const maxLen = Math.max(a.length, b.length)
  // 使用字符频次 L1 差异 + 前后缀公共长度做轻量级 O(n) 改动估算，避免长文本 DP 耗时
  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1
  let suffix = 0
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1
  }
  const unchanged = prefix + suffix
  const ratio = Math.min(1, Math.max(0, (maxLen - unchanged) / maxLen))
  return Math.round(ratio * 100) / 100
}

/**
 * 历史消息离线回放测试：使用当前路由规则、安全策略与知识库对历史入站消息做无副作用试算。
 *
 * @param params 来源列表、路由解析函数、安全策略、质量配置与最大回放条数。
 * @returns 回放试算结果列表。
 */
export function replayHistoryMessages(params: {
  readonly sources: readonly SourceRecord[]
  readonly resolveRoute: (
    source: SourceRecord,
    msg: SourceRecord['messages'][number]
  ) => RoutingBinding | null
  readonly safetyPolicy: SafetyPolicyConfig
  readonly quality: QualityConfig
  readonly limit?: number
  readonly now?: number
}): ReplayTestItem[] {
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 15)))
  const now = params.now ?? Date.now()
  const tempSafety = new SafetyController()
  const candidates: { source: SourceRecord; msg: SourceRecord['messages'][number] }[] = []

  for (const source of params.sources) {
    for (const msg of source.messages) {
      if (!msg.text.trim()) continue
      candidates.push({ source, msg })
    }
  }
  candidates.sort((a, b) => b.msg.receivedAt - a.msg.receivedAt)

  const results: ReplayTestItem[] = []
  for (const { source, msg } of candidates.slice(0, limit)) {
    const binding = params.resolveRoute(source, msg)
    const kbHits = matchKnowledgeEntries(msg.text, params.quality.knowledgeBase).map((k) => k.title)
    const safety = tempSafety.evaluate(params.safetyPolicy, {
      sourceKey: source.sourceKey,
      conversationId: source.conversationId,
      chatName: source.chatName,
      senderOpenDingTalkId: msg.senderOpenDingTalkId,
      senderUserId: msg.senderUserId,
      senderName: msg.senderName,
      inboundText: msg.text,
      replyText: msg.suggestedReply ?? msg.sentReply ?? '',
      now,
      dryRun: false
    })
    results.push({
      sourceKey: source.sourceKey,
      chatName: source.chatName,
      messageId: msg.messageId,
      textPreview: msg.text.slice(0, 80),
      matchedBot: binding?.botName ?? '未命中',
      matchedRule: binding?.name ?? binding?.id ?? '未命中',
      safetyAction: safety.action,
      safetyReason: safety.reason ?? '允许自动发送',
      knowledgeRefs: kbHits
    })
  }
  return results
}
