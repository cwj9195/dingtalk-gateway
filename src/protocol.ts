/**
 * 钉钉网关插件的共享协议、配置模型与 panel ↔ worker 强类型契约。
 * Worker、Panel、本机大屏收发台及测试统一引用本文件，保证端到端类型安全与一致默认值。
 */

/** 对外报告的插件发行版本，与 orca-plugin.json 的 version 一致。 */
export const GATEWAY_VERSION = '1.0.0'

/** 侧栏群成员头像复查周期，同时限制连续打开面板的查询频率。 */
export const GROUP_AVATAR_REFRESH_MS = 10 * 60 * 1000

/** 入站读取模式：仅 dws、仅企业应用 Stream 或双源并行。 */
export type ReadMode = 'dws_only' | 'stream_only' | 'dual'

/** 主写入模式：默认 dws_user（个人身份开箱直通），高级选项 bot_first（企业机器人优先读写分离）。 */
export type WritePrimaryMode = 'dws_user' | 'bot_first'

/** 出站写通道策略：dws 个人身份直发、自动优先 Bot、仅 Stream Webhook、仅 dws Bot 或兼容别名 user。 */
export type WriteMode = 'dws_user' | 'auto_bot' | 'stream_webhook' | 'dws_bot' | 'user'

/** 路由规则匹配类型。 */
export type BindingMatchType = 'direct' | 'at_me' | 'group' | 'sender'

/** 路由规则与来源回复模式。 */
export type ReplyMode = 'auto_reply' | 'confidence_threshold' | 'draft_only' | 'notify_only'

/** 实际投递使用的出站身份通道标识（dry_run 表示演练模式，未触发真实钉钉外发）。 */
export type DeliveredBy = 'stream_webhook' | 'dws_bot' | 'dws_user' | 'dry_run'

/** 来源消息记录的回复处理状态。 */
export type MessageReplyStatus = 'pending' | 'auto_sent' | 'manual_sent' | 'discarded' | 'blocked'

/** 消息出站发送细分状态（发送中 / 已发送 / 发送失败 / 结果未知）。 */
export type DeliveryState = 'sending' | 'sent' | 'failed' | 'unknown'

/** 自动回复安全中心策略配置。 */
export interface SafetyPolicyConfig {
  /** 紧急停止总闸：开启后立即暂停一切自动外发，保留监听与待审草稿。 */
  emergencyStop: boolean
  /** 仅允许白名单联系人/会话自动发送。 */
  whitelistMode: boolean
  /** 自动回复白名单（支持 sourceKey / conversationId / openDingTalkId / userId / 昵称 / 群名）。 */
  whitelist: string[]
  /** 自动回复黑名单（命中后永远转为待审，不自动外发）。 */
  blacklist: string[]
  /** 是否启用工作时间与节假日限制。 */
  workHoursEnabled: boolean
  /** 允许自动回复的星期集合（0=周日 .. 6=周六）。 */
  workDays: number[]
  /** 工作日开始时间（HH:mm）。 */
  workStart: string
  /** 工作日结束时间（HH:mm）。 */
  workEnd: string
  /** 节假日列表（YYYY-MM-DD），命中按非工作时间处理。 */
  holidays: string[]
  /** 非工作时间处理方式：转待审草稿或仅提醒。 */
  offHoursAction: 'draft_only' | 'notify_only'
  /** 是否启用敏感内容保护（金额/承诺/账号/隐私）。 */
  sensitiveCheckEnabled: boolean
  /** 敏感内容关键词列表。 */
  sensitiveKeywords: string[]
  /** 单联系人每小时最大自动回复条数（0 表示不限制）。 */
  maxRepliesPerContactPerHour: number
  /** 连续自动回复保护阈值（防双机器人无限互聊，0 表示关闭）。 */
  consecutiveAutoReplyLimit: number
  /** 自动发送前倒计时秒数（0 表示立即发送；>0 可在倒计时内撤销）。 */
  sendCountdownSeconds: number
  /** 连续发生异常达到此次数后自动降级为仅生成草稿（0 表示关闭）。 */
  autoDegradeOnErrors: number
}

/** 正在倒计时等待自动发送的队列条目。 */
export interface ScheduledSendItem {
  /** 倒计时任务唯一 ID。 */
  id: string
  /** 关联来源键。 */
  sourceKey: string
  /** 钉钉会话 ID。 */
  conversationId: string
  /** 会话名称。 */
  chatName: string
  /** 发送人名称。 */
  senderName: string
  /** 执笔助理名称。 */
  botName: string
  /** 原始消息 ID。 */
  messageId: string
  /** 即将发送的正文。 */
  replyText: string
  /** 创建时间戳（毫秒）。 */
  createdAt: number
  /** 预计触发发送的时间戳（毫秒）。 */
  fireAt: number
  /** 是否为演练任务。 */
  dryRun?: boolean
}

/** 安全中心实时运行态快照。 */
export interface SafetyRuntimeState {
  /** 是否因连续异常进入自动降级状态。 */
  degraded: boolean
  /** 自动降级原因。 */
  degradedReason: string | null
  /** 当前连续异常次数。 */
  consecutiveErrors: number
  /** 正在倒计时的自动发送列表。 */
  scheduledSends: ScheduledSendItem[]
}

/** 回复风格预设枚举。 */
export type ReplyStyleMode = 'natural' | 'concise' | 'formal' | 'custom'

/** 常用回复话术条目。 */
export interface CannedReplyItem {
  /** 唯一 ID。 */
  id: string
  /** 话术标题。 */
  title: string
  /** 话术正文。 */
  content: string
  /** 标签列表。 */
  tags: string[]
  /** 最近更新时间戳（毫秒）。 */
  updatedAt: number
}

/** 知识库条目（用于按关键词匹配为 Bot 补充业务规则与 FAQ 依据）。 */
export interface KnowledgeEntry {
  /** 唯一 ID。 */
  id: string
  /** 知识标题。 */
  title: string
  /** 分类（如 产品资料 / 业务规则 / 常见问题）。 */
  category: string
  /** 触发匹配的关键词列表。 */
  keywords: string[]
  /** 知识正文内容。 */
  content: string
  /** 是否启用。 */
  enabled: boolean
  /** 最近更新时间戳（毫秒）。 */
  updatedAt: number
}

/** 联系人/会话背景与管理档案。 */
export interface ContactProfile {
  /** 关联来源键。 */
  sourceKey: string
  /** 给人工查看的备注。 */
  note: string
  /** 注入给 AI 助理的背景说明（角色、偏好、历史上下文）。 */
  background: string
  /** 标签列表。 */
  tags: string[]
  /** 所属分组名称。 */
  group: string
  /** 最近更新时间戳（毫秒）。 */
  updatedAt: number
}

/** 单条 AI 回复的点赞/点踩评价记录。 */
export interface ReplyFeedbackRecord {
  /** 记录唯一 ID。 */
  id: string
  /** 关联来源键。 */
  sourceKey: string
  /** 关联消息 ID。 */
  messageId: string
  /** 生成回复的 Bot 名称。 */
  botName: string
  /** 评价结果：点赞或点踩。 */
  rating: 'up' | 'down'
  /** 可选评价备注。 */
  comment?: string
  /** 评价时间戳（毫秒）。 */
  at: number
}

/** AI 原稿与人工最终发送正文的修改对比记录。 */
export interface ReplyEditRecord {
  /** 记录唯一 ID。 */
  id: string
  /** 关联来源键。 */
  sourceKey: string
  /** 关联消息 ID。 */
  messageId: string
  /** 关联草稿 ID。 */
  draftId?: string
  /** 会话名称。 */
  chatName: string
  /** 执笔 Bot 名称。 */
  botName: string
  /** AI 生成的原稿。 */
  originalText: string
  /** 人工最终发送的正文。 */
  finalText: string
  /** 字符级改动比例（0–1）。 */
  changedRatio: number
  /** 发送时间戳（毫秒）。 */
  at: number
}

/** 回复质量中心与知识库聚合配置。 */
export interface QualityConfig {
  /** 全局回复风格预设。 */
  replyStyle: ReplyStyleMode
  /** 自定义风格提示词（replyStyle === 'custom' 时生效）。 */
  customStylePrompt: string
  /** 常用回复话术列表。 */
  cannedReplies: CannedReplyItem[]
  /** 知识库条目列表。 */
  knowledgeBase: KnowledgeEntry[]
  /** 按 sourceKey 索引的联系人档案映射。 */
  contactProfiles: Record<string, ContactProfile>
  /** 回复点赞/点踩记录列表（按时间倒序）。 */
  feedbacks: ReplyFeedbackRecord[]
  /** AI 原稿与人工修改对比记录（按时间倒序）。 */
  editHistory: ReplyEditRecord[]
}

/** 单日消息趋势统计条目。 */
export interface DailyTrendPoint {
  /** 日期字符串（YYYY-MM-DD）。 */
  date: string
  /** 收到消息总数。 */
  total: number
  /** 自动回复数。 */
  autoSent: number
  /** 人工回复数。 */
  manualSent: number
  /** 待审或未处理数。 */
  pendingOrOther: number
}

/** 单个助理的运营表现统计。 */
export interface AssistantPerformanceStat {
  /** 助理名称。 */
  botName: string
  /** 处理消息总数。 */
  totalHandled: number
  /** 自动回复条数。 */
  autoSent: number
  /** 人工放行条数。 */
  manualSent: number
  /** 待审或拦截条数。 */
  pendingOrBlocked: number
  /** 平均端到端耗时（ms）。 */
  avgTotalMs: number
  /** 点赞数。 */
  thumbsUp: number
  /** 点踩数。 */
  thumbsDown: number
}

/** 监听通道状态变更与恢复时间线条目。 */
export interface TransportEventItem {
  /** 事件发生时间戳（毫秒）。 */
  at: number
  /** 通道名称（如 all-direct / at-me / all-group / stream / gateway）。 */
  channel: string
  /** 变更后的连接状态。 */
  state: TransportState
  /** 简明中文说明。 */
  message: string
}

/** 自动归因生成的回复质量优化建议。 */
export interface QualitySuggestionItem {
  /** 建议级别。 */
  level: 'warn' | 'info'
  /** 建议标题。 */
  title: string
  /** 建议详情与行动指引。 */
  detail: string
  /** 可选关联来源键（点击直达）。 */
  sourceKey?: string
  /** 可选跳转按钮文案。 */
  actionLabel?: string
  /** 可选跳转目标视图。 */
  actionTarget?: 'review' | 'audit' | 'bots' | 'rules' | 'settings'
}

/** 按本地收发文本估算的 Token 用量统计。 */
export interface TokenUsageStats {
  /** 估算输入 Token 数（入站消息与上下文）。 */
  estimatedInputTokens: number
  /** 估算输出 Token 数（AI 建议回复）。 */
  estimatedOutputTokens: number
  /** 估算总 Token 数。 */
  estimatedTotalTokens: number
  /** 按助理维度的估算统计。 */
  byBot: { botName: string; calls: number; estimatedTokens: number }[]
  /** 统计口径说明（如 Orca CLI 暂未暴露原始账单，按收发文本估算）。 */
  note: string
}

/** 单条己方发出消息的已读状态查询结果。 */
export interface MessageReadStatus {
  /** 已读人数。 */
  readCount: number
  /** 未读人数。 */
  unreadCount: number
  /** 最近查询时间戳（毫秒）。 */
  checkedAt: number
  /** 可读摘要（如「已读 1 / 1」或「1 人已读，2 人未读」）。 */
  summary: string
}

/** 概览页需要关注的风险或异常提醒条目。 */
export interface OverviewAlertItem {
  /** 提醒严重级别。 */
  level: 'warn' | 'error' | 'info'
  /** 简明标题。 */
  title: string
  /** 补充详情。 */
  detail: string
  /** 可选跳转按钮文案（默认前往待审核）。 */
  actionLabel?: string
  /** 可选跳转目标视图（区分待审核、操作记录、回复助理与安全策略）。 */
  actionTarget?: 'review' | 'audit' | 'bots' | 'rules' | 'settings'
}

/** 数据概览与运营分析聚合快照。 */
export interface OverviewMetrics {
  /** 统计生成时间戳。 */
  generatedAt: number
  /** 统计时间窗口天数（1=今天，7=近7天，30=近30天）。 */
  rangeDays: number
  /** 收到消息数。 */
  receivedCount: number
  /** 自动回复数。 */
  autoRepliedCount: number
  /** 人工处理数（人工审核发送 + 人工主动回复）。 */
  manualHandledCount: number
  /** 当前待审核草稿数。 */
  pendingDraftCount: number
  /** 风险拦截数（护栏或安全策略拦截）。 */
  riskBlockedCount: number
  /** 自动处理率（0–1）。 */
  autoHandleRate: number
  /** 平均端到端响应耗时（ms）。 */
  avgResponseMs: number
  /** 发送成功率（0–1）。 */
  sendSuccessRate: number
  /** AI 原稿直接采纳率（未修改直接发出的比例，0–1）。 */
  adoptionRate: number
  /** 人工修改率（发送前修改了 AI 原稿的比例，0–1）。 */
  editRate: number
  /** 点赞总数。 */
  thumbsUpCount: number
  /** 点踩总数。 */
  thumbsDownCount: number
  /** 最近 7 天趋势。 */
  dailyTrend: DailyTrendPoint[]
  /** 各助理表现列表。 */
  assistants: AssistantPerformanceStat[]
  /** 规则命中排行。 */
  ruleHits: { ruleName: string; count: number }[]
  /** 高频联系人/群聊排行。 */
  topSources: { sourceKey: string; chatName: string; count: number }[]
  /** 失败与拦截原因分布。 */
  failureReasons: { reason: string; count: number }[]
  /** 需要关注的异常提醒列表。 */
  alerts: OverviewAlertItem[]
  /** 自动归因的回复质量优化建议。 */
  qualitySuggestions?: QualitySuggestionItem[]
  /** 估算 Token 用量统计。 */
  usageStats?: TokenUsageStats
}

/** 历史消息与缓存保留策略配置。 */
export interface StoragePolicyConfig {
  /** 最多保留的消息来源数（50–500，默认 200）。 */
  maxSources: number
  /** 每个来源最多保留的历史消息条数（20–200，默认 50）。 */
  maxMessagesPerSource: number
  /** 历史消息保留天数（0 表示不按天自动清理，最大 365）。 */
  retentionDays: number
}

/** 配置备份摘要条目。 */
export interface ConfigBackupSummary {
  /** 备份唯一 ID。 */
  id: string
  /** 备份创建时间戳（毫秒）。 */
  createdAt: number
  /** 备份触发原因说明。 */
  reason: string
  /** 备份中的路由规则条数。 */
  bindingsCount: number
}

/** 系统诊断单项检查结果。 */
export interface DiagnosticCheckItem {
  /** 检查项键。 */
  key: string
  /** 检查项名称。 */
  label: string
  /** 检查状态。 */
  status: 'ok' | 'warn' | 'error'
  /** 脱敏后的诊断说明。 */
  detail: string
}

/** 一键脱敏系统诊断报告。 */
export interface DiagnosticReport {
  /** 生成时间戳。 */
  generatedAt: number
  /** 插件版本号。 */
  version: string
  /** 各项检查结果。 */
  checks: DiagnosticCheckItem[]
  /** 存储空间统计。 */
  storage: {
    sourcesCount: number
    messagesCount: number
    mediaFilesCount: number
    mediaBytes: number
  }
  /** 已脱敏的纯文本诊断报告（可直接复制反馈）。 */
  summaryText: string
}

/** 历史消息离线回放测试的单条试算结果（不触发真实外发）。 */
export interface ReplayTestItem {
  /** 来源键。 */
  sourceKey: string
  /** 会话名称。 */
  chatName: string
  /** 消息 ID。 */
  messageId: string
  /** 入站文本摘要。 */
  textPreview: string
  /** 命中的助理名称。 */
  matchedBot: string
  /** 命中的规则名称。 */
  matchedRule: string
  /** 安全策略评估动作。 */
  safetyAction: 'allow' | 'countdown' | 'draft' | 'notify'
  /** 安全策略说明。 */
  safetyReason: string
  /** 命中的知识库标题列表。 */
  knowledgeRefs: string[]
}

/** 置信度阈值统一合法区间下限（40%）。 */
export const MIN_CONFIDENCE_THRESHOLD = 0.4

/** 置信度阈值统一合法区间上限（100%）。 */
export const MAX_CONFIDENCE_THRESHOLD = 1.0

/**
 * 将置信度阈值钳制到统一的合法范围（0.4–1.0，即 40%–100%）。
 *
 * @param value 原始阈值数值。
 * @param fallback 非法数值时的回退值（默认 0.85）。
 * @returns 保留两位小数的合法置信度阈值。
 */
export function clampConfidenceThreshold(value: unknown, fallback = 0.85): number {
  const num = typeof value === 'number' ? value : Number(value)
  const base = Number.isFinite(num) ? num : fallback
  const clamped = Math.min(MAX_CONFIDENCE_THRESHOLD, Math.max(MIN_CONFIDENCE_THRESHOLD, base))
  return Math.round(clamped * 100) / 100
}

/** 端到端消息处理与回复的分段耗时指标（单位：毫秒）。 */
export interface ReplyLatencyMetrics {
  /** 入站接收、合并、媒体下载与路由到 orca 投递完成耗时（ms）。 */
  gatewayInMs: number
  /** 投递给 Orca Bot 到 MCP 收到回调耗时（ms）。 */
  botThinkMs: number
  /** 网关执行出站发送（dws / 机器人 / dry_run）耗时（ms）。 */
  outboundSendMs: number
  /** 端到端总耗时（ms）。 */
  totalMs: number
}

/**
 * 将端到端分段耗时指标格式化为统一的可读中文摘要。
 *
 * @param latency 分段耗时指标对象。
 * @returns 形如「总计 Xms（入站 Ams · 思考 Bms · 发送 Cms）」的展示文本。
 */
export function formatLatencySummary(latency: ReplyLatencyMetrics): string {
  return `总计 ${latency.totalMs}ms（入站 ${latency.gatewayInMs}ms · 思考 ${latency.botThinkMs}ms · 发送 ${latency.outboundSendMs}ms）`
}

/** 全局主题色预设枚举。 */
export type ThemeAccent = 'blue' | 'teal' | 'indigo' | 'amber' | 'rose' | 'slate'

/** 全局明暗外观模式。 */
export type ThemeMode = 'system' | 'light' | 'dark'

/** Orca Bot 会话列表条目摘要（用于历史会话重新绑定）。 */
export interface BotChatSummary {
  /** Orca 会话唯一 ID。 */
  chatId: string
  /** 会话标题。 */
  title: string
  /** 最近活跃时间戳（毫秒）。 */
  lastActivityAt: number
  /** 是否为 Bot 主会话（home）。 */
  home?: boolean
}

/** 插件设置项（与 orca-plugin.json contributes.settings 保持一致）。 */
export interface GatewaySettings {
  /** 收到可识别的本人发言时短暂接管，默认关闭。 */
  takeoverOnSelf: boolean
  /** 草稿超过此分钟数后必须重新确认，取值 1 至 1440。 */
  draftLifetimeMinutes: number
  /** 是否启用钉钉入站监听（默认 false）。 */
  listeningEnabled: boolean
  /** 自动回复全局总开关（默认 false）。 */
  autoReplyMasterSwitch: boolean
  /** 默认自动发送置信度阈值（0.4–1.0，默认 0.85）。 */
  defaultConfidenceThreshold: number
  /** 全局默认交接的 Orca Bot 名称（默认「钉钉对外助理」）。 */
  defaultBotName: string
  /** 全局默认交接的 Orca Bot 不可变 ID（持久化在 orca.storage 键 `gateway.defaultBotId`，用于 Bot 改名后自动同步最新名称）。 */
  defaultBotId?: string
  /** 默认出站写入主模式（默认 dws_user；高级模式 bot_first）。 */
  writePrimaryMode: WritePrimaryMode
  /** bot_first / auto_bot 模式下是否允许降级为用户身份发信（默认 false）。 */
  allowUserFallback: boolean
  /** 是否启用终端审批回流（默认 false）。 */
  decisionRelayEnabled: boolean
  /** 单会话每分钟最大自动回复条数（默认 2）。 */
  rateLimitMaxPerMinute: number
  /** 短时间连发合并窗口毫秒数（默认 2500）。 */
  mergeWindowMs: number
  /** 出站护栏是否拦截代码块（默认 true）。 */
  blockCodeBlocks: boolean
  /** AI 自动回复（含待审草稿放行）以用户身份发信时是否附加 AI 角标（默认 false）。 */
  aiTagOnUserFallback: boolean
  /** 人工手动回复以用户身份发信时是否附加 AI 角标（默认 false，与 AI 自动回复独立控制）。 */
  aiTagOnManualReply?: boolean
  /** 单会话自动滚动轮换的最大轮次上限（默认 20；设为 0 表示不自动滚动；持久化在 orca.storage 键 `gateway.maxTurnsPerChat`，由面板、大屏收发台与 `/api/settings` 统一读写）。 */
  maxTurnsPerChat: number
  /** 全局消息中心主题色（默认 blue，持久化在 orca.storage）。 */
  themeAccent: ThemeAccent
  /** 全局明暗外观模式（默认 system，持久化在 orca.storage）。 */
  themeMode: ThemeMode
  /** 投递终端使用的工作区路径或 Orca 选择器；留空自动检测，新设备无法检测时提示配置。 */
  deliveryWorktree?: string
  /** 额外忽略的通知来源名称/关键词（逗号或换行分隔；内置工作汇报(日志)、钉钉运动等始终过滤）。 */
  ignoredNotificationSources?: string
}

/** 网关持久化通道与审批配置（存储在 orca.storage）。 */
export interface GatewayChannelConfig {
  /** 入站读取模式。 */
  readMode: ReadMode
  /** 默认出站写通道模式（随 writePrimaryMode 联动：dws_user 或 auto_bot）。 */
  defaultWriteMode: WriteMode
  /** 可选 dws 多组织 profile 标识。 */
  dwsProfile: string
  /** 审批回流推送目标会话 ID（群 openConversationId 或单聊 openDingTalkId）。 */
  decisionTarget: string
  /** 审批回流目标会话类型（群聊或单聊）。 */
  decisionTargetType: 'group' | 'direct'
  /** 授权终端审批裁决人的 openDingTalkId 白名单（空列表默认拒绝所有钉钉裁决）。 */
  approverOpenDingTalkIds: string[]
}

/** 单条高级路由绑定规则（作为按来源绑定之外的可选细粒度路由覆盖）。 */
export interface RoutingBinding {
  /** 可读名称，旧记录回退到稳定 ID。 */
  name?: string
  /** 用户优先级，默认 0，同级沿用原有匹配精度。 */
  priority?: number
  /** 规则唯一 ID。 */
  id: string
  /** 是否启用本规则。 */
  enabled: boolean
  /** 目标 Orca Bot 名称（如「钉钉对外助理」）。 */
  botName: string
  /** 目标 Orca Bot 不可变 ID（首次命中时自动回填，用于在 Bot 改名后自动同步最新名称）。 */
  botId?: string
  /** 匹配类型：单聊 / 群内 @我 / 群聊 / 指定发送人。 */
  matchType: BindingMatchType
  /** 可选会话 ID 白名单（群 openConversationId 或单聊 conversationId）。 */
  allowedConversations: string[]
  /** 可选发送人白名单（openDingTalkId / userId / 昵称）。 */
  allowedSenders: string[]
  /** 命中后的回复策略。 */
  replyMode: ReplyMode
  /** 置信度阈值（0.4–1.0，用于 confidence_threshold 模式）。 */
  confidenceThreshold: number
  /** 该绑定规则独立选择的写通道。 */
  writeMode: WriteMode
}

/** 钉钉会话到 Orca Bot Chat 的持久化映射记录。 */
export interface SessionMapping {
  /** 钉钉会话 ID（或 sourceKey）。 */
  conversationId: string
  /** 绑定的 Orca Bot 名称。 */
  botName: string
  /** 绑定的 Orca Bot 不可变 ID（用于 Bot 改名后继续复用同一会话）。 */
  botId?: string
  /** 对应的 Orca Bot Chat ID。 */
  chatId: string
  /** 会话标题。 */
  title: string
  /** 当前 Orca 会话累计处理的消息轮次（新建会话为 1，旧数据缺省按 1 归一化）。 */
  turnCount?: number
  /** 最近更新时间戳（毫秒）。 */
  updatedAt: number
}

/** 入站图片/媒体本地下载附件记录。 */
export interface SourceMediaAttachment {
  /** 文件仅保存索引，用户点击后按原消息下载。旧记录默认图片。 */
  kind?: 'image' | 'file'
  /** 合并前实际带有附件的原始消息 ID。 */
  originalMessageId?: string
  /** 使用 dws 的 fileId 下载方式。 */
  driveFile?: boolean
  /** 原始钉钉 mediaId / resourceId。 */
  mediaId?: string
  /** 安全单层本地文件名（仅用于 /api/media/:filename 访问）。 */
  fileName: string
  /** 本机媒体目录内的绝对路径（供多模态 Bot 读取）。 */
  localPath: string
  /** 大屏收发台鉴权预览相对地址（/api/media/<fileName>）。 */
  url: string
  /** 是否下载失败（失败时仅作降级标注，不阻断主流程）。 */
  failed?: boolean
  /** 下载失败时的错误原因。 */
  error?: string
}

/** 来源滑动历史中的单条消息与 Bot 回复追踪记录。 */
export interface SourceMessageRecord {
  /** 仅新收到的非演练消息置为未读，历史记录缺省视作已读。 */
  unread?: boolean
  /** 人工追加的回复单独保存，避免覆盖自动回复与待审记录。 */
  manualReplies?: {
    text: string
    at: number
    via: DeliveredBy
    sentMessageId?: string
    quotedMessageId?: string
    recalledAt?: number
    readStatus?: MessageReadStatus
  }[]
  /** 事件发生时的决策说明，不随后续配置变化。 */
  decision?: string
  /** 记录唯一 ID。 */
  id: string
  /** 钉钉原始消息 ID。 */
  messageId: string
  /** 事件类型（direct / at_me / group）。 */
  eventType: 'direct' | 'at_me' | 'group'
  /** 发送人 openDingTalkId。 */
  senderOpenDingTalkId: string
  /** 可选发送人企业 userId。 */
  senderUserId?: string
  /** 发送人昵称。 */
  senderName: string
  /** 入站消息纯文本。 */
  text: string
  /** 接收时间戳（毫秒）。 */
  receivedAt: number
  /** 关联图片本地附件列表（可选）。 */
  media?: SourceMediaAttachment[]
  /** 处理该消息的目标 Orca Bot 名称。 */
  botName?: string
  /** Bot 建议回复文本。 */
  suggestedReply?: string
  /** 实际已发送文本（编辑后发送时可能不同于 suggestedReply）。 */
  sentReply?: string
  /** Bot 上报的置信度（0~1）。 */
  confidence?: number
  /** Bot 回复摘要。 */
  summary?: string
  /** 关联待审草稿 ID（若处于待审或被护栏拦截）。 */
  draftId?: string
  /** 当前回复状态（pending / auto_sent / manual_sent / discarded / blocked）。 */
  status?: MessageReplyStatus
  /** 状态说明或降级/拦截原因。 */
  reason?: string
  /** 实际投递使用的通道标识。 */
  deliveredBy?: DeliveredBy
  /** 是否为本地演练（Dry-Run）消息。 */
  dryRun?: boolean
  /** 端到端分段耗时指标（单位：ms，可选）。 */
  latency?: ReplyLatencyMetrics
  /** 是否被用户收藏。 */
  starred?: boolean
  /** 用户对该条 AI 回复的评价（点赞/点踩）。 */
  feedback?: 'up' | 'down'
  /** 命中的知识库条目标题（作为回复依据展示）。 */
  knowledgeRefs?: string[]
  /** 命中的路由规则名称（作为回复依据展示）。 */
  ruleName?: string
  /** 发送细分状态（发送中 / 已发送 / 失败 / 结果未知）。 */
  deliveryState?: DeliveryState
  /** 己方发出回复后钉钉返回的 openMessageId（用于撤回与查已读）。 */
  sentMessageId?: string
  /** 若该回复已被撤回，记录撤回时间戳（毫秒）。 */
  recalledAt?: number
  /** 已读回执查询结果。 */
  readStatus?: MessageReadStatus
  /** 最近状态更新时间戳（毫秒）。 */
  updatedAt: number
}

/** 以消息来源（单聊发送人或群聊）为中心的滑动历史与独立配置记录。 */
export interface SourceRecord {
  /** 会话原图、个人头像或群成员拼图的数据地址。 */
  avatarUrl?: string
  /** 在最近会话之前展示，不改变真实活动时间。 */
  pinned?: boolean
  /** 从常规列表收起，真实新入站会自动恢复。 */
  archived?: boolean
  /** 仅抑制本机网关桌面提醒。 */
  muted?: boolean
  /** Worker 根据最近消息计算的当前规则，只随快照提供。 */
  policy?: {
    /** 叠加覆盖后的回复方式，用于消息中心筛选。 */
    mode?: ReplyMode
    /** 当前允许主动回复的上下文版本。 */
    manualKey: string
    /** 目标身份提示。 */
    manualLabel: string
    /** 由生效策略确定的发送通道。 */
    manualMode: WriteMode
    /** 接管截止时间戳，-1 为手动恢复，0 为未接管。 */
    until: number
    /** 实际匹配的助理，未命中时为空。 */
    bot: string
    /** 自动回复的最终状态和阻断依据。 */
    status: string
    /** 各配置取值和来源，按最近消息匹配。 */
    lines: string[]
  }
  /** 稳定来源键：单聊 `direct:<openId|conversationId>`，群聊 `group:<conversationId>`。 */
  sourceKey: string
  /** 会话类型（direct / group）。 */
  chatType: 'direct' | 'group'
  /** 最近事件类型（direct / at_me / group）。 */
  eventType: 'direct' | 'at_me' | 'group'
  /** 钉钉会话 ID。 */
  conversationId: string
  /** 来源展示名称（单聊为发送人昵称，群聊为群名）。 */
  chatName: string
  /** 最近发送人或单聊发送人 openDingTalkId。 */
  senderOpenDingTalkId: string
  /** 可选企业 userId。 */
  senderUserId?: string
  /** 最近发送人昵称。 */
  senderName: string
  /** 按来源覆盖绑定的 Orca Bot 名称（为空时回退全局 defaultBotName）。 */
  botNameOverride?: string
  /** 按来源覆盖绑定的 Orca Bot 不可变 ID（用于 Bot 改名后自动同步最新名称）。 */
  botIdOverride?: string
  /** 按来源覆盖的回复模式（为空时回退默认 confidence_threshold）。 */
  replyModeOverride?: ReplyMode
  /** 按来源覆盖的置信度阈值（0.4–1.0，为空时回退全局阈值）。 */
  confidenceThresholdOverride?: number
  /** 当前映射的 Orca (botName, chatId) 会话信息。 */
  session: SessionMapping | null
  /** 该来源历史上绑定过的 Orca 会话列表（用于重置或轮换后一键切回，最多保留 10 条）。 */
  sessionHistory?: SessionMapping[]
  /** 最后一条消息预览文本。 */
  lastMessagePreview: string
  /** 最近活跃时间戳（毫秒）。 */
  lastActivityAt: number
  /** 当前待审草稿条数。 */
  pendingDraftCount: number
  /** 滑动历史消息列表（最多保留最近 50 条，按时间升序）。 */
  messages: SourceMessageRecord[]
}

/** 按来源更新独立配置的请求载荷。 */
export interface SourceConfigPatch {
  /** 目标来源键。 */
  sourceKey: string
  /** 覆盖绑定的 Bot 名称（传空字符串或 null 表示恢复跟随全局默认）。 */
  botNameOverride?: string | null
  /** 覆盖绑定的 Bot 不可变 ID（传空字符串或 null 表示清空）。 */
  botIdOverride?: string | null
  /** 覆盖的回复模式（传 null 表示恢复默认）。 */
  replyModeOverride?: ReplyMode | null
  /** 覆盖的置信度阈值 0.4–1.0（传 null 表示恢复默认）。 */
  confidenceThresholdOverride?: number | null
}

/** 待审草稿队列条目。 */
export interface DraftItem {
  /** 改写候选不会自动覆盖编辑稿，必须人工采用。 */
  candidate?: string
  /** 本轮改写等待截止时间，仅快照提供。 */
  rewritingUntil?: number
  /** 助理跳过或生成失败时的反馈。 */
  rewriteError?: string
  /** 草稿需要再次核对时由 Worker 生成的说明。 */
  reviewWarning?: string
  /** 本次确认绑定的有效期与最新消息版本，变化后旧确认失效。 */
  reviewKey?: string
  /** 入站时已执行的判断记录。 */
  decision?: string
  /** 仅快照提供的发送身份说明，含演练和允许个人账号降级的情况。 */
  deliveryLabel?: string
  /** 当前 Worker 是否正在提交此草稿，不持久化。 */
  sending?: boolean
  /** 跨端同步的未发送编辑正文（Orca 侧栏与消息中心共享）。 */
  editedText?: string
  /** 跨端编辑正文最后更新时间戳。 */
  editedAt?: number
  /** 命中的知识库条目标题列表（回复依据）。 */
  knowledgeRefs?: string[]
  /** 命中的路由规则名称（回复依据）。 */
  ruleName?: string
  /** 草稿唯一 ID。 */
  id: string
  /** 关联消息来源键（sourceKey）。 */
  sourceKey?: string
  /** 命中的绑定规则 ID（直通模式为 bridge-default 或 source-override）。 */
  bindingId: string
  /** 生成回复的 Bot 名称。 */
  botName: string
  /** 来源钉钉会话 ID（已锁定，不可篡改）。 */
  conversationId: string
  /** 来源会话名称。 */
  chatName: string
  /** 来源事件类型。 */
  eventType: 'direct' | 'at_me' | 'group'
  /** 原始消息 ID（用于群聊引用回复）。 */
  messageId: string
  /** 发送人 openDingTalkId。 */
  senderOpenDingTalkId: string
  /** 可选发送人企业 userId。 */
  senderUserId?: string
  /** 发送人显示名。 */
  senderName: string
  /** 原入站消息摘要。 */
  inboundText: string
  /** 待审回复正文（可由用户在面板或大屏收发台编辑）。 */
  replyText: string
  /** Bot 上报的置信度（0-1）。 */
  confidence: number
  /** 可选回复摘要。 */
  summary?: string
  /** 进入草稿队列的精确降级或拦截原因。 */
  reason: string
  /** 是否因出站护栏拦截进入草稿。 */
  blocked?: boolean
  /** 可选的钉钉 Stream sessionWebhook（若未过期可用于 Bot 直发）。 */
  sessionWebhook?: string
  /** sessionWebhook 过期毫秒时间戳。 */
  sessionWebhookExpiredTime?: number
  /** 该规则或来源配置的写通道模式。 */
  writeMode: WriteMode
  /** 是否为本地演练（Dry-Run）草稿（审核放行时绝不触发真实钉钉外发）。 */
  dryRun?: boolean
  /** 入站消息被网关接收的本机毫秒时间戳（用于人工放行时计算 totalMs）。 */
  inboundReceivedAt?: number
  /** 草稿生成阶段的端到端分段耗时指标（可选）。 */
  latency?: ReplyLatencyMetrics
  /** 草稿创建时间戳（毫秒）。 */
  createdAt: number
}

/** 终端审批回流状态。 */
export type DecisionStatus = 'pending' | 'resolved_in_orca' | 'resolved_in_dingtalk' | 'expired'

/** 单条终端审批回流记录。 */
export interface PendingDecision {
  /** 短码（如 D-101）。 */
  code: string
  /** 目标 Orca 终端 ID。 */
  terminalId: string
  /** 所属工作区名称。 */
  workspaceName: string
  /** 终端标题或 Agent 名称。 */
  agentTitle: string
  /** 脱敏后的终端末尾输出片段。 */
  snippet: string
  /** 当前裁决状态。 */
  status: DecisionStatus
  /** 创建时间戳（毫秒）。 */
  createdAt: number
  /** 裁决完成时间戳（毫秒）。 */
  resolvedAt?: number
  /** 最终执行的回复内容。 */
  answer?: string
  /** 裁决来源说明（如 Orca 面板 / 钉钉用户）。 */
  resolvedBy?: string
}

/** 审计日志条目类型。 */
export type AuditAction =
  | 'inbound_received'
  | 'inbound_routed'
  | 'outbound_sent'
  | 'draft_queued'
  | 'guardrail_blocked'
  | 'reply_skipped'
  | 'stale_replay_ignored'
  | 'decision_pushed'
  | 'decision_resolved'
  | 'decision_rejected'
  | 'system_error'

/** 单条收发与拦截审计日志。 */
export interface AuditLogEntry {
  /** 日志唯一 ID。 */
  id: string
  /** 记录时间戳（毫秒）。 */
  at: number
  /** 动作类型。 */
  action: AuditAction
  /** 简明中文摘要。 */
  summary: string
  /** 关联会话 ID（可选）。 */
  conversationId?: string
  /** 关联 Bot 名称（可选）。 */
  botName?: string
  /** 实际使用的出站通道（可选）。 */
  deliveredBy?: DeliveredBy
  /** 端到端分段耗时指标（单位：ms，可选）。 */
  latency?: ReplyLatencyMetrics
  /** 附加详情（已脱敏，不含密钥）。 */
  detail?: string
}

/** 通道连接状态枚举。 */
export type TransportState = 'stopped' | 'connecting' | 'connected' | 'degraded' | 'error'

/** 通道实时连接状态快照。 */
export interface TransportStatus {
  /** 整体网关监听状态。 */
  overall: TransportState
  /** dws 各通道状态映射（如 all-direct / at-me / all-group）。 */
  dwsChannels: Record<string, TransportState>
  /** 企业应用 Stream WebSocket 连接状态。 */
  streamState: TransportState
  /** 本地受控回环服务端口（未启动时为 null）。 */
  loopbackPort: number | null
  /** 最近一次错误消息（无错误时为 null）。 */
  lastError: string | null
}

/** 已检测到的本机钉钉机器人摘要。 */
export interface DetectedDingTalkBot {
  /** 机器人 robotCode。 */
  robotCode: string
  /** 机器人名称。 */
  name: string
  /** 简要说明（可选）。 */
  description?: string
}

/** 已检测到的本机 Orca Bot 摘要。 */
export interface DetectedOrcaBot {
  /** Bot 不可变唯一 ID（来自 orca bot list 或本地 bot.json）。 */
  id?: string
  /** Bot 名称。 */
  name: string
  /** 底层 Agent 类型（如 codex / claude）。 */
  agent: string
  /** 是否暂停。 */
  paused: boolean
  /** 职责简介。 */
  specialty: string
}

/** 指定 Orca Bot 的单 Bot 隔离 MCP 挂载状态检测结果。 */
export interface BotMcpStatus {
  /** 目标 Bot 名称。 */
  botName: string
  /** 是否已挂载 dingtalk-gateway MCP Server。 */
  mounted: boolean
  /** 检测时间戳（毫秒）。 */
  checkedAt: number
  /** 已挂载工具状态摘要（可选）。 */
  detail?: string
  /** 检测或挂载失败时的错误信息。 */
  error?: string
}

/** 当前本机 dws 登录用户身份（用于精确过滤自身发出的消息，防止自循环）。 */
export interface SelfIdentity {
  /** 企业内用户 userId / staffId。 */
  userId: string
  /** 用户展示姓名。 */
  userName: string
  /** 钉钉跨会话 openDingTalkId。 */
  openDingTalkId: string
  /** 可选所属组织 corpId。 */
  corpId?: string
}

/** 密钥配置状态（仅暴露是否已配置与脱敏预览，绝不向面板回传明文密钥）。 */
export interface SecretStatus {
  /** 是否已配置 robotCode。 */
  hasRobotCode: boolean
  /** 脱敏后的 robotCode 预览（如 ding…1234）。 */
  robotCodePreview: string
  /** 是否已配置 clientId。 */
  hasClientId: boolean
  /** 脱敏后的 clientId 预览。 */
  clientIdPreview: string
  /** 是否已配置 clientSecret。 */
  hasClientSecret: boolean
}

/** Worker 推送给侧边栏面板与大屏收发台的完整实时快照。 */
export interface GatewaySnapshot {
  /** 当前插件设置。 */
  settings: GatewaySettings
  /** 通道与审批配置。 */
  channelConfig: GatewayChannelConfig
  /** 密钥配置状态（不含明文）。 */
  secrets: SecretStatus
  /** 实时传输状态。 */
  transport: TransportStatus
  /** 路由绑定规则列表（高级选项）。 */
  bindings: RoutingBinding[]
  /** 活跃会话映射列表。 */
  sessions: SessionMapping[]
  /** 以来源为中心的滑动历史与独立绑定列表（按最近活跃倒序）。 */
  sources: SourceRecord[]
  /** 待审草稿队列。 */
  drafts: DraftItem[]
  /** 终端审批回流列表。 */
  decisions: PendingDecision[]
  /** 最近审计日志列表（按时间倒序）。 */
  auditLogs: AuditLogEntry[]
  /** 专属 Bot MCP 挂载脚本绝对路径。 */
  mcpScriptPath: string
  /** 当前真实 Node 可执行文件绝对路径（排除 Electron Orca Helper）。 */
  nodePath: string
  /** 本机 dws 登录用户自身身份（用于核验自身消息过滤已生效）。 */
  selfIdentity: SelfIdentity | null
  /** 本机大屏收发台鉴权直达 URL（未启动回环服务时为 null）。 */
  consoleUrl: string | null
  /** 已缓存的各 Orca Bot MCP 挂载状态映射。 */
  botMcpStatus: Record<string, BotMcpStatus>
  /** 自动回复安全中心策略配置。 */
  safetyPolicy?: SafetyPolicyConfig
  /** 安全中心实时运行态（异常降级与倒计时队列）。 */
  safetyRuntime?: SafetyRuntimeState
  /** 监听通道异常与恢复时间线（按时间倒序，最多 60 条）。 */
  transportTimeline?: TransportEventItem[]
  /** 回复质量中心与知识库配置。 */
  qualityConfig?: QualityConfig
  /** 数据概览与运营分析指标。 */
  overview?: OverviewMetrics
  /** 历史消息与存储保留策略。 */
  storagePolicy?: StoragePolicyConfig
  /** 配置自动备份与规则历史摘要列表。 */
  configBackups?: ConfigBackupSummary[]
  /** 新设备未检测到投递工作区时的配置提醒（空字符串表示无需提醒）。 */
  deliverySetupHint?: string
}

/** 插件默认设置（bridge 风格开箱即用 + 安全自动回复总闸）。 */
export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = {
  takeoverOnSelf: false,
  draftLifetimeMinutes: 30,
  listeningEnabled: false,
  autoReplyMasterSwitch: false,
  defaultConfidenceThreshold: 0.85,
  defaultBotName: '钉钉对外助理',
  writePrimaryMode: 'dws_user',
  allowUserFallback: false,
  decisionRelayEnabled: false,
  rateLimitMaxPerMinute: 2,
  mergeWindowMs: 600,
  blockCodeBlocks: true,
  aiTagOnUserFallback: false,
  aiTagOnManualReply: false,
  maxTurnsPerChat: 20,
  themeAccent: 'blue',
  themeMode: 'system',
  deliveryWorktree: '',
  ignoredNotificationSources: ''
}

/** 通道与审批配置默认值（默认 dws_user 写入，无需先配企业机器人）。 */
export const DEFAULT_CHANNEL_CONFIG: GatewayChannelConfig = {
  readMode: 'dws_only',
  defaultWriteMode: 'dws_user',
  dwsProfile: '',
  decisionTarget: '',
  decisionTargetType: 'group',
  approverOpenDingTalkIds: []
}

/** 钉钉网关开源项目 GitHub 仓库地址（用于面板与中控台外链及 Star 引导）。 */
export const GITHUB_REPO_URL = 'https://github.com/cwj9195/dingtalk-gateway'

/** 专属 MCP Server 的默认绝对路径（随插件安装目录自动解析，用于面板展示与一键挂载）。 */
export const DEFAULT_MCP_SCRIPT_PATH = (() => {
  const pathname = decodeURIComponent(new URL('../mcp/dingtalk-reply-mcp.mjs', import.meta.url).pathname)
  return /^\/[A-Za-z]:/.test(pathname) ? pathname.slice(1) : pathname
})()

/**
 * 构造针对指定 Orca Bot 的专属 MCP 挂载命令（优先使用绝对 node 路径）。
 *
 * @param botName 目标 Orca Bot 名称。
 * @param mcpScriptPath MCP 脚本绝对路径。
 * @param nodePath Node 可执行文件绝对路径（默认 'node'）。
 * @returns 可直接复制到终端执行的 orca bot tools add 命令。
 */
export function buildBotMcpAttachCommand(
  botName: string,
  mcpScriptPath: string = DEFAULT_MCP_SCRIPT_PATH,
  nodePath = 'node'
): string {
  const safeName = botName.trim() || '钉钉对外助理'
  const safeNode = nodePath.trim() || 'node'
  return `orca bot tools add "${safeNode} ${mcpScriptPath}" --name dingtalk-gateway --bot "${safeName}"`
}

/**
 * 计算稳定的消息来源键（sourceKey）。
 * 单聊按发送人 openDingTalkId（缺省回退 conversationId）稳定聚合，群聊按 conversationId 聚合。
 *
 * @param params 会话类型、会话 ID 与发送人 ID。
 * @returns 稳定的 sourceKey 字符串。
 */
export function buildSourceKey(params: {
  readonly chatType: 'direct' | 'group'
  readonly conversationId: string
  readonly senderOpenDingTalkId?: string
}): string {
  if (params.chatType === 'direct') {
    const sender = (params.senderOpenDingTalkId ?? '').trim()
    const conv = params.conversationId.trim()
    return `direct:${sender || conv || 'unknown'}`
  }
  const conv = params.conversationId.trim() || (params.senderOpenDingTalkId ?? '').trim() || 'unknown'
  return `group:${conv}`
}

/**
 * 内部递归辅助函数：将任意 JavaScript 值归一化为严格纯 JSON 值，并利用祖先集合防御循环引用。
 *
 * @param value 待归一化值。
 * @param ancestors 当前递归栈中的祖先对象集合。
 * @returns 严格纯 JSON 值（仅含 string / finite number / boolean / null / 纯数组 / 纯对象）。
 */
function normalizeStrictJsonNode(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null || value === undefined) return null

  const valueType = typeof value
  if (valueType === 'boolean' || valueType === 'string') return value
  if (valueType === 'number') return Number.isFinite(value as number) ? value : null
  if (valueType === 'bigint') return (value as bigint).toString()
  if (valueType === 'function' || valueType === 'symbol') return null

  const obj = value as object
  if (ancestors.has(obj)) return null

  if (obj instanceof Date) {
    return Number.isFinite(obj.getTime()) ? obj.toISOString() : null
  }
  if (obj instanceof RegExp) {
    return obj.toString()
  }
  if (obj instanceof Number || obj instanceof String || obj instanceof Boolean) {
    return normalizeStrictJsonNode(obj.valueOf(), ancestors)
  }
  if (obj instanceof ArrayBuffer) {
    return Array.from(new Uint8Array(obj))
  }
  if (ArrayBuffer.isView(obj)) {
    return Array.from(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))
  }
  if (obj instanceof Error) {
    return {
      name: String(obj.name || 'Error'),
      message: String(obj.message || '')
    }
  }

  ancestors.add(obj)
  try {
    if (Array.isArray(obj)) {
      const out: unknown[] = new Array(obj.length)
      for (let i = 0; i < obj.length; i += 1) {
        const item = obj[i]
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          out[i] = null
        } else {
          out[i] = normalizeStrictJsonNode(item, ancestors)
        }
      }
      return out
    }

    if (obj instanceof Map) {
      const out: Record<string, unknown> = {}
      for (const [k, v] of obj.entries()) {
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
        const key = String(k)
        const normalized = normalizeStrictJsonNode(v, ancestors)
        if (key === '__proto__') {
          Object.defineProperty(out, key, {
            value: normalized,
            enumerable: true,
            writable: true,
            configurable: true
          })
        } else {
          out[key] = normalized
        }
      }
      return out
    }

    if (obj instanceof Set) {
      const out: unknown[] = []
      for (const item of obj.values()) {
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          out.push(null)
        } else {
          out.push(normalizeStrictJsonNode(item, ancestors))
        }
      }
      return out
    }

    const maybeToJson = (obj as { toJSON?: unknown }).toJSON
    if (typeof maybeToJson === 'function') {
      const converted = maybeToJson.call(obj)
      if (converted !== obj) {
        return normalizeStrictJsonNode(converted, ancestors)
      }
    }

    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue
      const normalized = normalizeStrictJsonNode(val, ancestors)
      if (key === '__proto__') {
        Object.defineProperty(out, key, {
          value: normalized,
          enumerable: true,
          writable: true,
          configurable: true
        })
      } else {
        out[key] = normalized
      }
    }
    return out
  } finally {
    ancestors.delete(obj)
  }
}

/**
 * 将任意值递归归一化为符合 Orca 插件 IPC 严格 JSON 校验要求的纯 JSON 副本：
 * - 顶层 `undefined` 默认归一化为 `null`（可通过 `undefinedFallback` 按接口契约指定替代纯 JSON 值，如 `{ ok: true }`）；
 * - 递归剔除对象中值为 `undefined` / 函数 / Symbol 的键，且剥离类实例与非纯对象原型链；
 * - 数组（含稀疏空洞）中的 `undefined` / 函数 / Symbol 转为 `null`，非有限数字（`NaN` / `Infinity` / `-Infinity`）转为 `null`；
 * - 将 `Date` / `Map` / `Set` / `BigInt` / `RegExp` / `Error` / 二进制视图等全部转为纯 JSON 表达，绝不残留非纯对象实例。
 *
 * @param value 待归一化的值。
 * @param undefinedFallback 顶层值为 `undefined` 时的替代纯 JSON 值（默认 `null`）。
 * @returns 严格纯 JSON 副本。
 */
export function toStrictJson<T>(value: T, undefinedFallback: unknown = null): T {
  const ancestors = new WeakSet<object>()
  if (value === undefined) {
    return normalizeStrictJsonNode(undefinedFallback, ancestors) as T
  }
  return normalizeStrictJsonNode(value, ancestors) as T
}

/**
 * 对敏感凭证字符串生成脱敏预览，仅保留前后极短片段。
 *
 * @param raw 原始凭证值。
 * @returns 脱敏展示文本；空值返回空字符串。
 */
export function maskSecretPreview(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (trimmed.length === 0) return ''
  if (trimmed.length <= 6) return '••••••'
  return `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}`
}

declare module 'orca' {
  interface PluginRequests {
    'gateway.getSnapshot': {
      output: GatewaySnapshot
    }
    'gateway.getConsoleUrl': {
      output: { url: string | null; port: number | null }
    }
    'gateway.toggleListening': {
      input: { enabled?: boolean } | undefined
      output: GatewaySnapshot
    }
    'gateway.toggleAutoReply': {
      input: { enabled?: boolean } | undefined
      output: GatewaySnapshot
    }
    'gateway.reconnect': {
      output: GatewaySnapshot
    }
    'gateway.updateSettings': {
      input: Partial<GatewaySettings>
      output: GatewaySnapshot
    }
    'gateway.saveSecrets': {
      input: {
        robotCode?: string
        clientId?: string
        clientSecret?: string
      }
      output: GatewaySnapshot
    }
    'gateway.saveChannelConfig': {
      input: Partial<GatewayChannelConfig>
      output: GatewaySnapshot
    }
    'gateway.detectDingTalkBots': {
      input: { query?: string } | undefined
      output: { bots: DetectedDingTalkBot[]; error?: string }
    }
    'gateway.listOrcaBots': {
      output: { bots: DetectedOrcaBot[]; error?: string }
    }
    'gateway.checkBotMcp': {
      input: { botName: string }
      output: { status: BotMcpStatus; snapshot: GatewaySnapshot }
    }
    'gateway.attachBotMcp': {
      input: { botName: string }
      output: { ok: boolean; status: BotMcpStatus; error?: string; snapshot: GatewaySnapshot }
    }
    'gateway.updateSourceConfig': {
      input: SourceConfigPatch
      output: GatewaySnapshot
    }
    'gateway.resetSourceSession': {
      input: { sourceKey?: string; conversationId?: string }
      output: GatewaySnapshot
    }
    /** 查询指定来源当前会话、本地历史会话与目标 Bot 未关闭的 Orca 会话列表。 */
    'gateway.listSourceSessions': {
      input: { sourceKey: string; botName?: string }
      output: {
        current: SessionMapping | null
        history: SessionMapping[]
        botChats: BotChatSummary[]
        botName: string
        error?: string
      }
    }
    /** 将指定来源重新绑定回历史或指定的 Orca 会话（chatId）。 */
    'gateway.rebindSourceSession': {
      input: {
        sourceKey: string
        chatId: string
        botName?: string
        title?: string
        turnCount?: number
      }
      output: { ok: boolean; source: SourceRecord | null; error?: string; snapshot: GatewaySnapshot }
    }
    'gateway.saveBinding': {
      input: { binding: RoutingBinding }
      output: GatewaySnapshot
    }
    'gateway.deleteBinding': {
      input: { id: string }
      output: GatewaySnapshot
    }
    /** 操作单条会话的本地整理状态。 */
    'gateway.organize': {
      /** 来源和显式目标，已读操作仅处理指定消息。 */
      input: { sourceKey: string; action: string; messageIds?: string[] }
      /** 更新后的会话快照。 */
      output: GatewaySnapshot
    }
    /** 临时接管单一来源或恢复原策略。 */
    'gateway.takeover': {
      /** 稳定来源键和期限选项。 */
      input: { sourceKey: string; duration: string }
      /** 操作后的实时策略快照。 */
      output: GatewaySnapshot
    }
    'gateway.sendDraft': {
      /** 用户核对的正文与最新上下文版本。 */
      input: { id: string; text?: string; reviewKey?: string }
      output: { ok: boolean; error?: string; deliveredBy?: DeliveredBy; snapshot: GatewaySnapshot }
    }
    'gateway.discardDraft': {
      input: { id: string; reason?: string }
      output: GatewaySnapshot
    }
    /** 跨端同步未发送草稿正文（Orca 侧栏与消息中心共享）。 */
    'gateway.editDraft': {
      input: { id: string; text: string }
      output: GatewaySnapshot
    }
    /** 一键开启或解除紧急停止（暂停所有自动外发）。 */
    'gateway.toggleEmergencyStop': {
      input: { enabled?: boolean } | undefined
      output: GatewaySnapshot
    }
    /** 解除安全中心异常自动降级状态。 */
    'gateway.clearDegraded': {
      output: GatewaySnapshot
    }
    /** 撤销正在倒计时的自动发送任务并转为待审草稿。 */
    'gateway.cancelScheduledSend': {
      input: { id: string }
      output: { ok: boolean; snapshot: GatewaySnapshot }
    }
    /** 撤回本网关已发出的钉钉消息（依赖 sentMessageId）。 */
    'gateway.recallMessage': {
      input: { sourceKey: string; recordId: string; manualIndex?: number }
      output: { ok: boolean; error?: string; snapshot: GatewaySnapshot }
    }
    /** 查询本网关已发出钉钉消息的已读/未读状态。 */
    'gateway.queryReadStatus': {
      input: { sourceKey: string; recordId: string; manualIndex?: number }
      output: { ok: boolean; readStatus?: MessageReadStatus; error?: string; snapshot: GatewaySnapshot }
    }
    'gateway.resolveDecision': {
      input: { code: string; answer: string }
      output: { ok: boolean; error?: string; snapshot: GatewaySnapshot }
    }
    'gateway.clearAudit': {
      output: GatewaySnapshot
    }
  }

  interface PluginPanelEvents {
    'gateway.snapshot': GatewaySnapshot
    /** 大快照超出事件上限时通知面板主动读取。 */
    'gateway.snapshotChanged': null
  }
}
