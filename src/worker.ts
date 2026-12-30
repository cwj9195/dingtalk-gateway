/**
 * Orca 钉钉网关插件 Worker 主入口。
 * 统筹 bridge 风格开箱直通流程、默认 dws 个人身份回复与置信度审核、以来源为中心的滑动历史、
 * 按来源绑定 Orca Bot 与单 Bot 隔离 MCP 检测/一键挂载、入站图片自动下载、
 * 本机 dws 自身身份与系统通话/历史回放防护、常驻 127.0.0.1 受控回环网关与三栏本机大屏收发台（SSE 实时推送）、
 * Dry-Run 本地安全演练接口，以及企业机器人/Stream 高级读写分离和终端审批双向回流。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import type { Disposable, JsonValue, OrcaWorkerApi } from 'orca/worker'
import { computeOverviewMetrics } from './analytics'
import { DecisionRelayController } from './decision-relay'
import {
  ConversationRateLimiter,
  evaluateOutboundGuardrails,
  ReplyTokenStore
} from './guardrails'
import {
  buildDiagnosticReport,
  cleanupMediaCache,
  createConfigBackup,
  DEFAULT_STORAGE_POLICY,
  MAX_CONFIG_BACKUPS,
  normalizeStoragePolicy,
  summarizeConfigBackups,
  type ConfigBackupRecord,
  type ExportedGatewayConfig
} from './maintenance'
import {
  buildDwsChildEnv,
  buildDwsListenArgs,
  computeBackoffMs,
  CrossSourceDeduplicator,
  DingTalkStreamClient,
  EchoSuppressor,
  isFatalDwsError,
  isSelfInboundMessage,
  isSystemOrCallNotification,
  MessageMerger,
  parseDwsNdjsonLine,
  resolveDwsBin,
  resolveDwsSelfIdentity,
  type DwsListenKind,
  type NormalizedInboundMessage
} from './inbound'
import {
  LoopbackGatewayServer,
  type LoopbackActionResponse,
  type ProactiveReplyPayload,
  type SkipReplyPayload,
  type SubmitReplyPayload
} from './loopback-server'
import { downloadInboundMedia, getDefaultMediaDir } from './media'
import {
  detectLocalDingTalkBots,
  queryDingTalkReadStatus,
  recallDingTalkMessage,
  sendDingTalkReply,
  sendDingTalkRichUserMessage
} from './outbound'
import { fetchRecentDingTalkChats, resolveGroupAvatarUrl, resolvePersonAvatarUrl } from './recent-sync'
import {
  buildSourceKey,
  clampConfidenceThreshold,
  DEFAULT_CHANNEL_CONFIG,
  DEFAULT_GATEWAY_SETTINGS,
  GATEWAY_VERSION,
  GROUP_AVATAR_REFRESH_MS,
  DEFAULT_MCP_SCRIPT_PATH,
  formatLatencySummary,
  maskSecretPreview,
  toStrictJson,
  type AuditAction,
  type AuditLogEntry,
  type BotMcpStatus,
  type DeliveredBy,
  type DetectedDingTalkBot,
  type DetectedOrcaBot,
  type DraftItem,
  type GatewayChannelConfig,
  type GatewaySettings,
  type GatewaySnapshot,
  type MessageReadStatus,
  type PendingDecision,
  type QualityConfig,
  type ReplyLatencyMetrics,
  type ReplyMode,
  type RoutingBinding,
  type SafetyPolicyConfig,
  type SecretStatus,
  type BotChatSummary,
  type SelfIdentity,
  type SessionMapping,
  type SourceConfigPatch,
  type SourceMediaAttachment,
  type SourceRecord,
  type StoragePolicyConfig,
  type ThemeAccent,
  type ThemeMode,
  type TransportEventItem,
  type TransportState,
  type TransportStatus,
  type WriteMode,
  type WritePrimaryMode
} from './protocol'
import {
  buildQualityPromptAugmentation,
  computeEditChangeRatio,
  DEFAULT_QUALITY_CONFIG,
  MAX_EDIT_RECORDS,
  MAX_FEEDBACK_RECORDS,
  normalizeQualityConfig,
  replayHistoryMessages
} from './quality'
import {
  DEFAULT_SAFETY_POLICY,
  normalizeSafetyPolicy,
  SafetyController
} from './safety'
import {
  attachOrcaBotMcp,
  checkOrcaBotMcpStatus,
  detachOrcaBotMcp,
  createBotDeliveryRunner,
  resolveDeliveryWorktreeSelector,
  defaultExecFileRunner,
  deliverMessageToOrcaBot,
  fetchLocalOrcaBots,
  isBotNotFoundError,
  listOrcaBotChats,
  matchRoutingBinding,
  resolveOrcaBotTarget,
  resolveOrcaCliBin,
  resolveRealNodePath,
  type RoutingTarget,
  type ExecFileRunner
} from './routing'
import { overlappingRules, parseRule } from './rules'
import { deliveryIdentity, draftReview, takeoverDeadline } from './review'
import { getDefaultSourcesFilePath, SourceStore } from './sources'

/** 持久化存储键名常量。 */
const STORAGE_KEYS = {
  channelConfig: 'gateway.channelConfig',
  bindings: 'gateway.bindings',
  sessions: 'gateway.sessions',
  drafts: 'gateway.drafts',
  takeovers: 'gateway.takeovers',
  decisions: 'gateway.decisions',
  decisionSeq: 'gateway.decisionSeq',
  auditLogs: 'gateway.auditLogs',
  defaultBotId: 'gateway.defaultBotId',
  maxTurnsPerChat: 'gateway.maxTurnsPerChat',
  aiTagOnManualReply: 'gateway.aiTagOnManualReply',
  themeAccent: 'gateway.themeAccent',
  themeMode: 'gateway.themeMode',
  safetyPolicy: 'gateway.safetyPolicy',
  qualityConfig: 'gateway.qualityConfig',
  storagePolicy: 'gateway.storagePolicy',
  configBackups: 'gateway.configBackups',
  transportTimeline: 'gateway.transportTimeline'
} as const

/** 加密密钥存储键名常量（存入 orca.secrets）。 */
const SECRET_KEYS = {
  robotCode: 'dingtalk.robotCode',
  clientId: 'dingtalk.clientId',
  clientSecret: 'dingtalk.clientSecret'
} as const

/** 审计日志最多保留条数。 */
const MAX_AUDIT_LOGS = 120

/** 草稿队列最多保留条数。 */
const MAX_DRAFTS = 100

/** 历史回放防轰炸宽限窗（120 秒）：早于 listenerStartedAt - 120_000 的历史消息一律忽略。 */
const STALE_REPLAY_GRACE_MS = 120_000

/** `/api/state` 自动发现 Orca Bot / MCP 状态的缓存 TTL（5 分钟）。 */
const BOT_DISCOVERY_CACHE_TTL_MS = 5 * 60_000

/** 强制刷新发现请求的最小节流冷却时间（2 秒），防止并发连点触发 CLI 子进程风暴。 */
const FORCE_DISCOVERY_COOLDOWN_MS = 2_000

/** 入站管道注入可选项（用于历史回放时间戳校验与本地 Dry-Run 演练）。 */
export interface IngestInboundOptions {
  /** dws 监听器连接就绪毫秒时间戳（用于 120s 历史回放防轰炸护栏）。 */
  readonly listenerStartedAt?: number
  /** 是否为本地演练（Dry-Run）模式（物理跳过真实钉钉外发）。 */
  readonly dryRun?: boolean
  /** 可选显式覆盖本次投递的目标 Bot 名称（演练模式使用）。 */
  readonly botNameOverride?: string
}

/** 单条合并入站消息的处理结果摘要。 */
export interface InboundHandleResult {
  /** 写入 SourceStore 的稳定来源键。 */
  readonly sourceKey: string
  /** 入站消息 ID。 */
  readonly messageId: string
  /** 会话 ID。 */
  readonly conversationId: string
  /** 命中的目标 Orca Bot 名称（无路由时为 undefined）。 */
  readonly botName?: string
  /** 签发的一次性 replyToken（未投递给 Bot 时为 undefined）。 */
  readonly replyToken?: string
  /** 是否成功投递给 Orca Bot。 */
  readonly delivered: boolean
  /** 最新会话映射（或 null）。 */
  readonly session: SessionMapping | null
  /** 投递失败时的错误说明。 */
  readonly error?: string
}

/** Worker 运行时外部依赖适配器（默认使用真实 Node 22 原生实现，测试可按需覆盖）。 */
export interface GatewayRuntimeAdapter {
  /** 拉起只读 dws 监听子进程。 */
  spawnDws(command: string, args: readonly string[], env: Record<string, string | undefined>): ChildProcess
  /** 查询群成员并生成拼图，测试可替换网络与命令行调用。 */
  resolveGroupAvatar: typeof resolveGroupAvatarUrl
  /** 解析本机 dws 可执行文件路径。 */
  resolveDwsBin(): string
  /** 解析本机 orca CLI 可执行文件路径。 */
  resolveOrcaCliBin(): string
  /** 执行一次性外部命令（dws 发信/媒体下载/机器人搜索、orca bot/orchestration）。 */
  execRunner: ExecFileRunner
  /** 可选自定义 fetch 实现。 */
  fetchImpl: typeof fetch
  /** 可选自定义 WebSocket 构造器。 */
  WebSocketCtor: typeof WebSocket
  /** 当前毫秒时间戳函数。 */
  now(): number
  /** 重连指数退避计算函数。 */
  backoffMs(attempt: number): number
  /** 是否在 activate 时直接启动常驻 127.0.0.1 回环服务（默认 true）。 */
  enableLoopbackServer: boolean
  /** 正式网关固定端口，单测传 0 隔离并发实例。 */
  loopbackPort: number
  /** 可选 runtime.json 路径（测试隔离用）。 */
  runtimeFilePath?: string
  /** 是否持久化 runtime.json 到磁盘（默认 true）。 */
  persistRuntimeFile: boolean
  /** 可选 sources.json 路径（测试隔离用）。 */
  sourcesFilePath?: string
  /** 是否持久化 sources.json 到磁盘（默认 true）。 */
  persistSourcesFile: boolean
  /** 可选入站媒体目录路径（默认 ~/.orca/dingtalk-gateway/media）。 */
  mediaDir?: string
  /** 审批回流防抖毫秒数（默认 800ms）。 */
  decisionDebounceMs: number
  /** MCP 脚本绝对路径。 */
  mcpScriptPath: string
  /** Node 可执行文件绝对路径（默认 process.execPath）。 */
  nodePath: string
  /** 可选外部浏览器打开函数（用于 command: dingtalkGateway.openConsole）。 */
  openExternalUrl?: (url: string) => Promise<boolean>
}

/** 单个受管 dws 监听通道内部状态。 */
interface ManagedDwsChannel {
  readonly kind: DwsListenKind
  status: TransportState
  child: ChildProcess | null
  retryTimer: ReturnType<typeof setTimeout> | null
  attempt: number
  lastError: string | null
  stdoutRemainder: string
  stderrRemainder: string
  /** 子进程拉起时间戳（毫秒）。 */
  startedAt: number
  /** 监听器连接就绪时间戳（毫秒），用于 120 秒历史回放防轰炸护栏。 */
  listenerStartedAt: number | null
}

/**
 * 在桌面端使用系统命令打开本机回环 URL（仅允许 http://127.0.0.1:...）。
 *
 * @param url 本机大屏收发台鉴权 URL。
 * @returns 是否成功拉起系统打开命令。
 */
async function defaultOpenLocalConsoleUrl(url: string): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return false
  if (process.platform === 'darwin') {
    const res = await defaultExecFileRunner('open', [url])
    return res.exitCode === 0
  }
  if (process.platform === 'linux') {
    const res = await defaultExecFileRunner('xdg-open', [url])
    return res.exitCode === 0
  }
  return false
}

/** 默认真实运行时适配器。 */
const DEFAULT_ADAPTER: GatewayRuntimeAdapter = {
  spawnDws: (command, args, env) =>
    spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true
    }),
  resolveGroupAvatar: resolveGroupAvatarUrl,
  resolveDwsBin: () => resolveDwsBin(),
  resolveOrcaCliBin: () => resolveOrcaCliBin(),
  execRunner: defaultExecFileRunner,
  fetchImpl: fetch,
  WebSocketCtor: WebSocket,
  now: () => Date.now(),
  backoffMs: computeBackoffMs,
  enableLoopbackServer: true,
  loopbackPort: 55128,
  persistRuntimeFile: true,
  persistSourcesFile: true,
  decisionDebounceMs: 800,
  mcpScriptPath: DEFAULT_MCP_SCRIPT_PATH,
  nodePath: resolveRealNodePath(),
  openExternalUrl: defaultOpenLocalConsoleUrl
}

/** 当前生效的运行时适配器。 */
let currentAdapter: GatewayRuntimeAdapter = DEFAULT_ADAPTER

/** 当前活跃的网关运行时实例（供 deactivate 优雅停机）。 */
let activeRuntime: DingTalkGatewayRuntime | null = null

/**
 * 覆盖 Worker 运行时适配器（仅用于单元测试注入 Mock 进程、Mock CLI 与 Mock 网络）。
 *
 * @param overrides 需要替换的适配器字段子集。
 */
export function setGatewayRuntimeAdapter(overrides: Partial<GatewayRuntimeAdapter>): void {
  currentAdapter = { ...DEFAULT_ADAPTER, loopbackPort: 0, ...overrides }
}

/**
 * 重置 Worker 运行时适配器为默认原生实现。
 */
export function resetGatewayRuntimeAdapter(): void {
  currentAdapter = DEFAULT_ADAPTER
}

/**
 * 获取当前活跃运行时实例（仅用于集成测试核验内部状态或端口）。
 *
 * @returns 当前 DingTalkGatewayRuntime 实例或 null。
 */
export function getActiveGatewayRuntime(): DingTalkGatewayRuntime | null {
  return activeRuntime
}

/**
 * 按换行符切分流式文本，逐行回调完整内容并返回尾部残片。
 *
 * @param previous 上一次剩余的未换行文本。
 * @param chunk 新到达的文本块。
 * @param onLine 完整行回调。
 * @returns 新的尾部残片。
 */
function consumeLines(previous: string, chunk: string, onLine: (line: string) => void): string {
  const parts = (previous + chunk).split(/\r?\n/)
  const remainder = parts.pop() ?? ''
  for (const line of parts) {
    onLine(line)
  }
  return remainder
}

/**
 * 优雅关闭单个子进程（先关闭 stdin 再发送 SIGTERM）。
 *
 * @param child 子进程句柄。
 */
function stopChildGracefully(child: ChildProcess | null): void {
  if (!child) return
  try {
    child.stdin?.end()
  } catch {
    // 忽略 stdin 已关闭异常
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 忽略进程已退出异常
  }
}

/**
 * 判断未知值是否为普通对象。
 *
 * @param value 待检查值。
 * @returns 为普通对象时返回 true。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将原始插件设置对象归一化为合法且带安全默认值的 GatewaySettings。
 *
 * @param raw 从 orca.settings.get() 读取的原始键值表。
 * @returns 标准化设置对象。
 */
function normalizeSettings(raw: Record<string, JsonValue> | null | undefined): GatewaySettings {
  const src = raw ?? {}
  const num = (key: keyof GatewaySettings, fallback: number, min: number, max: number): number => {
    const v = src[key]
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
    return Math.min(max, Math.max(min, v))
  }
  const bool = (key: keyof GatewaySettings, fallback: boolean): boolean => {
    const v = src[key]
    return typeof v === 'boolean' ? v : fallback
  }
  const writePrimaryMode: WritePrimaryMode =
    src.writePrimaryMode === 'bot_first' ? 'bot_first' : 'dws_user'
  const rawBotName = typeof src.defaultBotName === 'string' ? src.defaultBotName.trim() : ''
  const rawBotId = typeof src.defaultBotId === 'string' ? src.defaultBotId.trim() : ''

  return {
    takeoverOnSelf: bool('takeoverOnSelf', false),
    draftLifetimeMinutes: Math.round(num('draftLifetimeMinutes', DEFAULT_GATEWAY_SETTINGS.draftLifetimeMinutes, 1, 1440)),
    listeningEnabled: bool('listeningEnabled', DEFAULT_GATEWAY_SETTINGS.listeningEnabled),
    autoReplyMasterSwitch: bool(
      'autoReplyMasterSwitch',
      DEFAULT_GATEWAY_SETTINGS.autoReplyMasterSwitch
    ),
    defaultConfidenceThreshold: clampConfidenceThreshold(
      src.defaultConfidenceThreshold,
      DEFAULT_GATEWAY_SETTINGS.defaultConfidenceThreshold
    ),
    defaultBotName: rawBotName || DEFAULT_GATEWAY_SETTINGS.defaultBotName,
    ...(rawBotId ? { defaultBotId: rawBotId } : {}),
    writePrimaryMode,
    allowUserFallback: bool('allowUserFallback', DEFAULT_GATEWAY_SETTINGS.allowUserFallback),
    decisionRelayEnabled: bool(
      'decisionRelayEnabled',
      DEFAULT_GATEWAY_SETTINGS.decisionRelayEnabled
    ),
    rateLimitMaxPerMinute: Math.round(
      num('rateLimitMaxPerMinute', DEFAULT_GATEWAY_SETTINGS.rateLimitMaxPerMinute, 1, 60)
    ),
    mergeWindowMs: Math.round(
      num('mergeWindowMs', DEFAULT_GATEWAY_SETTINGS.mergeWindowMs, 0, 30_000)
    ),
    blockCodeBlocks: bool('blockCodeBlocks', DEFAULT_GATEWAY_SETTINGS.blockCodeBlocks),
    aiTagOnUserFallback: bool('aiTagOnUserFallback', DEFAULT_GATEWAY_SETTINGS.aiTagOnUserFallback),
    aiTagOnManualReply: bool('aiTagOnManualReply', Boolean(DEFAULT_GATEWAY_SETTINGS.aiTagOnManualReply)),
    maxTurnsPerChat: Math.round(
      num('maxTurnsPerChat', DEFAULT_GATEWAY_SETTINGS.maxTurnsPerChat, 0, 500)
    ),
    themeAccent: normalizeThemeAccent(src.themeAccent),
    themeMode: normalizeThemeMode(src.themeMode),
    deliveryWorktree: typeof src.deliveryWorktree === 'string' ? src.deliveryWorktree.trim() : ''
  }
}

/** 允许的全局主题色枚举集合。 */
const VALID_THEME_ACCENTS: ReadonlySet<ThemeAccent> = new Set([
  'blue',
  'teal',
  'indigo',
  'amber',
  'rose',
  'slate'
])

/** 允许的全局明暗外观模式集合。 */
const VALID_THEME_MODES: ReadonlySet<ThemeMode> = new Set(['system', 'light', 'dark'])

/**
 * 归一化全局主题色标识，非法值回退默认值。
 *
 * @param raw 原始值。
 * @returns 合法主题色标识。
 */
function normalizeThemeAccent(raw: unknown): ThemeAccent {
  return typeof raw === 'string' && VALID_THEME_ACCENTS.has(raw as ThemeAccent)
    ? (raw as ThemeAccent)
    : DEFAULT_GATEWAY_SETTINGS.themeAccent
}

/**
 * 归一化全局明暗模式标识，非法值回退默认值。
 *
 * @param raw 原始值。
 * @returns 合法明暗模式标识。
 */
function normalizeThemeMode(raw: unknown): ThemeMode {
  return typeof raw === 'string' && VALID_THEME_MODES.has(raw as ThemeMode)
    ? (raw as ThemeMode)
    : DEFAULT_GATEWAY_SETTINGS.themeMode
}

/**
 * 将存储的通道配置归一化为完整的 GatewayChannelConfig。
 *
 * @param raw 原始 JSON 值。
 * @returns 标准化通道配置。
 */
function normalizeChannelConfig(raw: JsonValue | null): GatewayChannelConfig {
  if (!isRecord(raw)) return { ...DEFAULT_CHANNEL_CONFIG }
  const readMode =
    raw.readMode === 'dws_only' || raw.readMode === 'stream_only' || raw.readMode === 'dual'
      ? raw.readMode
      : DEFAULT_CHANNEL_CONFIG.readMode
  const defaultWriteMode: WriteMode =
    raw.defaultWriteMode === 'dws_user' ||
    raw.defaultWriteMode === 'auto_bot' ||
    raw.defaultWriteMode === 'stream_webhook' ||
    raw.defaultWriteMode === 'dws_bot' ||
    raw.defaultWriteMode === 'user'
      ? raw.defaultWriteMode
      : DEFAULT_CHANNEL_CONFIG.defaultWriteMode
  const decisionTargetType = raw.decisionTargetType === 'direct' ? 'direct' : 'group'
  const approvers = Array.isArray(raw.approverOpenDingTalkIds)
    ? raw.approverOpenDingTalkIds
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : []

  return {
    readMode,
    defaultWriteMode,
    dwsProfile: typeof raw.dwsProfile === 'string' ? raw.dwsProfile.trim() : '',
    decisionTarget: typeof raw.decisionTarget === 'string' ? raw.decisionTarget.trim() : '',
    decisionTargetType,
    approverOpenDingTalkIds: Array.from(new Set(approvers))
  }
}

/**
 * 将对象安全转换为符合 Orca StorageApi 要求的 JsonValue。
 *
 * @param value 任意待归一化的数据。
 * @returns 严格纯 JSON 副本。
 */
function toJsonValue<T>(value: T): JsonValue {
  return toStrictJson(value) as JsonValue
}

/**
 * 根据主写入模式推导出默认出站写通道。
 *
 * @param primaryMode 主写入模式（dws_user / bot_first）。
 * @returns 对应的 WriteMode。
 */
function writeModeFromPrimary(primaryMode: WritePrimaryMode): WriteMode {
  return primaryMode === 'bot_first' ? 'auto_bot' : 'dws_user'
}

/**
 * 钉钉网关核心运行时控制器。
 */
export class DingTalkGatewayRuntime {
  private readonly orca: OrcaWorkerApi
  private readonly adapter: GatewayRuntimeAdapter
  /** 普通回复与草稿改写共用一个独立的发送方。 */
  private readonly botDelivery: ReturnType<typeof createBotDeliveryRunner>
  /** 新设备未检测到投递工作区时的配置提醒（空字符串表示就绪）。 */
  private deliverySetupHint = ''
  private readonly disposables: Disposable[] = []
  private readonly dwsChannels = new Map<DwsListenKind, ManagedDwsChannel>()
  private readonly deduplicator = new CrossSourceDeduplicator()
  private readonly echoSuppressor = new EchoSuppressor()
  private readonly rateLimiter = new ConversationRateLimiter()
  private readonly safetyController = new SafetyController()
  private readonly tokenStore = new ReplyTokenStore()
  private readonly sourceStore: SourceStore
  private readonly merger: MessageMerger
  private readonly decisionRelay: DecisionRelayController

  private streamClient: DingTalkStreamClient | null = null
  private streamState: TransportState = 'stopped'
  private loopbackServer: LoopbackGatewayServer | null = null
  private lastError: string | null = null

  private settings: GatewaySettings = { ...DEFAULT_GATEWAY_SETTINGS }
  private channelConfig: GatewayChannelConfig = { ...DEFAULT_CHANNEL_CONFIG }
  private safetyPolicy: SafetyPolicyConfig = { ...DEFAULT_SAFETY_POLICY }
  private qualityConfig: QualityConfig = { ...DEFAULT_QUALITY_CONFIG }
  private storagePolicy: StoragePolicyConfig = { ...DEFAULT_STORAGE_POLICY }
  private configBackups: ConfigBackupRecord[] = []
  private transportTimeline: TransportEventItem[] = []
  private bindings: RoutingBinding[] = []
  /** 防止两个入口同时持久化旧版本。 */
  private changingRules = false
  private sessions = new Map<string, SessionMapping>()
  private drafts: DraftItem[] = []
  /** 同一草稿跨侧栏和收发台共享发送锁，失败后允许重试。 */
  private readonly sendingDrafts = new Set<string>()
  private auditLogs: AuditLogEntry[] = []

  private cachedOrcaBots: DetectedOrcaBot[] = []
  private cachedDingTalkBots: DetectedDingTalkBot[] = []
  private botMcpStatus: Record<string, BotMcpStatus> = {}
  private selfIdentity: SelfIdentity | null = null
  private selfIdentityInFlight: Promise<SelfIdentity | null> | null = null
  private discoveryInFlight: Promise<{ orcaError?: string; dingError?: string }> | null = null
  private startListeningInFlight: Promise<void> | null = null
  private lastBotDiscoveryAt = 0
  private dwsListenerReadyAt: number | null = null

  private robotCode: string | null = null
  private clientId: string | null = null
  private clientSecret: string | null = null

  /** 独立于长期路由和最近两百个来源，历史裁剪不解除接管。 */
  private takeovers = new Map<string, number>()
  /** 媒体下载期间保留接管标记，防止提前恢复导致延迟投递。 */
  private readonly receiving = new Set<{ key: string; held: boolean }>()
  /** 串行写入完整接管表，防止并发更新互相覆盖。 */
  private takeoverPending = false
  /** 同一会话的主动发送只能有一个在途请求。 */
  private readonly composing = new Set<string>()
  /** 改写令牌仅保留在内存中，过期、跳过与完成后解除占用。 */
  private readonly rewrites = new Map<string, { token: string; until: number }>()
  /** 仅在下一个接管结束或草稿过期时刷新快照。 */
  private deadlineTimer?: ReturnType<typeof setTimeout>
  /** 合并侧栏自动补图和手动刷新的重复群请求。 */
  private readonly pendingGroupAvatars = new Map<string, string>()
  /** 仅在当前进程保留群图查询时间与已下载的缩略图顺序。 */
  private readonly groupAvatarChecks = new Map<string, {
    /** 本轮入队时间，单位为毫秒。 */
    at: number
    /** 已完整下载的有序缩略图地址签名。 */
    urls?: string
  }>()
  /** 同一时间只运行一个群头像队列。 */
  private loadingGroupAvatars = false
  private disposed = false
  private readonly onSignal = (): void => {
    void this.dispose()
  }

  /**
   * 构造钉钉网关运行时实例。
   *
   * @param orca Orca Worker API。
   * @param adapter 运行时底层适配器。
   */
  constructor(orca: OrcaWorkerApi, adapter: GatewayRuntimeAdapter) {
    this.orca = orca
    this.adapter = adapter
    this.botDelivery = createBotDeliveryRunner(adapter.execRunner, adapter.mcpScriptPath, () => ({
      deliveryWorktree: this.settings.deliveryWorktree,
      defaultBotName: this.settings.defaultBotName
    }))
    this.sourceStore = new SourceStore({
      filePath: adapter.sourcesFilePath ?? getDefaultSourcesFilePath(),
      persist: adapter.persistSourcesFile,
      onError: (msg) => {
        this.log(msg)
        this.recordAudit({ action: 'system_error', summary: msg })
      }
    })
    this.merger = new MessageMerger((merged) => {
      void this.handleMergedInboundMessage(merged)
    })
    this.decisionRelay = new DecisionRelayController({
      orca,
      isEnabled: () => this.settings.decisionRelayEnabled,
      getChannelConfig: () => this.channelConfig,
      debounceMs: adapter.decisionDebounceMs,
      now: () => this.adapter.now(),
      sendNotification: async ({ target, targetType, text, title }) => {
        if (this.settings.takeoverOnSelf) this.echoSuppressor.recordOutbound(target, text, this.adapter.now())
        /** 记录命令执行前后的回声时间，避免审批通知触发本人接管。 */
        const res = await sendDingTalkReply(
          {
            conversationId: target,
            eventType: targetType === 'direct' ? 'direct' : 'group',
            senderOpenDingTalkId: targetType === 'direct' ? target : undefined,
            text,
            title,
            writeMode: this.channelConfig.defaultWriteMode,
            allowUserFallback: this.settings.allowUserFallback,
            aiTagOnUserFallback: this.settings.aiTagOnUserFallback,
            idempotencySeed: `decision|${target}|${title}|${text}`
          },
          this.getOutboundDeps()
        )
        if (res.ok) {
          this.echoSuppressor.recordOutbound(target, text, this.adapter.now())
        }
        return res
      },
      recordAudit: (entry) => this.recordAudit(entry),
      onDecisionsChanged: () => {
        void this.persistDecisions()
        this.broadcastState()
      }
    })
  }

  /**
   * 写入不含敏感凭证的插件结构化日志（可通过 orca plugin logs 加实际插件 ID 查看）。
   *
   * @param message 日志正文。
   */
  private log(message: string): void {
    try {
      this.orca.log(`[dingtalk-gateway] ${message}`)
    } catch {
      // 忽略宿主日志句柄不可用异常
    }
  }

  /**
   * 初始化 Worker：加载存储/设置/密钥/来源滑动历史，启动常驻 127.0.0.1 回环服务，
   * 注册命令/事件/面板处理器，自动解析自身身份与 Bot/MCP 列表，并在 listeningEnabled 为 true 时启动入站通道。
   */
  async start(): Promise<void> {
    await this.loadPersistedState()
    /** 接管记录加载失败时不启动自动发送。 */
    const stored = await this.orca.storage.get(STORAGE_KEYS.takeovers)
    if (isRecord(stored)) {
      for (const [key, until] of Object.entries(stored)) {
        if (typeof until === 'number' && (until === -1 || until > this.adapter.now())) this.takeovers.set(key, until)
      }
    }
    this.scheduleDeadline()
    this.registerCommands()
    this.registerPanelHandlers()
    this.registerEventListeners()

    process.on('SIGTERM', this.onSignal)
    process.on('SIGINT', this.onSignal)

    if (this.adapter.enableLoopbackServer) {
      await this.ensureLoopbackServerStarted()
    }

    this.log(
      `启动完成 v${GATEWAY_VERSION} | node=${this.adapter.nodePath} | orca=${this.adapter.resolveOrcaCliBin()} | dws=${this.adapter.resolveDwsBin()} | loopbackPort=${this.getLoopbackPort() ?? 'disabled'} | listening=${this.settings.listeningEnabled} | defaultBot=${this.settings.defaultBotName} | maxTurnsPerChat=${this.settings.maxTurnsPerChat}`
    )

    if (this.settings.listeningEnabled) {
      await this.startListening()
    } else {
      await this.updateStatusBar()
    }

    // 启动后立即异步发现本机自身身份、Orca Bot 列表、各 Bot MCP 状态与钉钉机器人（绝不阻塞激活）
    void this.refreshDiscovery({ force: true, includeDingTalk: true })
    void this.refreshDeliverySetupHint()
  }

  /** 校验投递工作区是否可用；新设备自动检测失败时生成可操作的配置提醒。 */
  private async refreshDeliverySetupHint(): Promise<void> {
    try {
      await resolveDeliveryWorktreeSelector(this.adapter.execRunner, this.adapter.resolveOrcaCliBin(), {
        deliveryWorktree: this.settings.deliveryWorktree,
        defaultBotName: this.settings.defaultBotName
      })
      this.deliverySetupHint = ''
    } catch (error) {
      this.deliverySetupHint = error instanceof Error ? error.message : String(error)
      this.log(`投递工作区未就绪：${this.deliverySetupHint}`)
      this.broadcastState()
    }
  }

  /**
   * 优雅停机：释放全部订阅、定时器、dws 子进程、Stream WebSocket 与本地回环 HTTP 服务，并按 PID 清理 runtime.json。
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.deadlineTimer)
    this.safetyController.dispose()

    process.off('SIGTERM', this.onSignal)
    process.off('SIGINT', this.onSignal)

    for (const disposable of this.disposables) {
      try {
        disposable.dispose()
      } catch {
        // 忽略释放过程中的单个错误
      }
    }
    this.disposables.length = 0

    this.decisionRelay.dispose()
    this.merger.clear()
    await this.stopListening()
    await this.stopLoopbackServer()
    await this.botDelivery.dispose()
    this.tokenStore.clear()
  }

  /**
   * 获取当前本地回环服务端口（用于测试与状态展示）。
   *
   * @returns 监听端口号或 null。
   */
  getLoopbackPort(): number | null {
    return this.loopbackServer?.getPort() ?? null
  }

  /**
   * 获取当前本地回环服务 MCP Bearer 令牌（仅用于集成测试）。
   *
   * @returns Bearer 令牌字符串。
   */
  getLoopbackAuthToken(): string {
    return this.loopbackServer?.getAuthToken() ?? ''
  }

  /**
   * 获取当前本地回环服务浏览器入口 uiToken（仅用于集成测试）。
   *
   * @returns uiToken 字符串。
   */
  getLoopbackUiToken(): string {
    return this.loopbackServer?.getUiToken() ?? ''
  }

  /**
   * 获取本机大屏收发台鉴权直达 URL。
   *
   * @returns 带一次性 uiToken 的本地回环 URL 或 null。
   */
  getConsoleUrl(): string | null {
    return this.loopbackServer?.getConsoleAuthUrl() ?? null
  }

  /**
   * 解析并缓存本机 `dws` 当前登录用户身份（userId / userName / openDingTalkId），用于精确拦截本人发出的消息。
   *
   * @param force 是否强制重新调用 dws 查询（默认 false，已有缓存时直接复用）。
   * @returns 解析出的 SelfIdentity 或 null。
   */
  async resolveSelfIdentity(force = false): Promise<SelfIdentity | null> {
    if (this.disposed) return this.selfIdentity
    if (!force && this.selfIdentity && this.selfIdentity.openDingTalkId) {
      return this.selfIdentity
    }
    if (this.selfIdentityInFlight) {
      return this.selfIdentityInFlight
    }

    let task: Promise<SelfIdentity | null> | null = null
    task = (async (): Promise<SelfIdentity | null> => {
      try {
        const res = await resolveDwsSelfIdentity({
          dwsBin: this.adapter.resolveDwsBin(),
          dwsProfile: this.channelConfig.dwsProfile,
          execRunner: this.adapter.execRunner
        })
        if (this.disposed) return this.selfIdentity
        if (res.identity) {
          this.selfIdentity = res.identity
          this.log(
            `已解析本机 dws 登录身份：userName=${res.identity.userName || '-'}, userId=${res.identity.userId || '-'}, openDingTalkId=${res.identity.openDingTalkId ? maskSecretPreview(res.identity.openDingTalkId) : '(未匹配)'}`
          )
          if (res.error) {
            this.log(`查询本机 openDingTalkId 部分失败：${res.error}`)
          }
          this.broadcastState()
        } else if (res.error) {
          this.log(`解析本机 dws 登录身份失败：${res.error}`)
        }
        return this.selfIdentity
      } catch (error) {
        this.log(
          `解析本机 dws 登录身份异常：${error instanceof Error ? error.message : String(error)}`
        )
        return this.selfIdentity
      } finally {
        if (this.selfIdentityInFlight === task) {
          this.selfIdentityInFlight = null
        }
      }
    })()

    this.selfIdentityInFlight = task
    return task
  }

  /**
   * 校验并按需自愈本地回环运行态文件 runtime.json，确保每次签发 replyToken 或启动监听后 MCP 可稳定连接。
   *
   * @param context 触发自愈检查的上下文说明（用于日志定位）。
   */
  private syncRuntimeFileIfNeeded(context: string): void {
    if (!this.loopbackServer || this.disposed) return
    try {
      const repaired = this.loopbackServer.ensureRuntimeFileSynced()
      if (repaired) {
        this.log(
          `检测到 runtime.json 缺失或漂移，已自动原子重建（context=${context}, port=${this.getLoopbackPort()}）`
        )
      }
    } catch (error) {
      this.log(
        `同步 runtime.json 失败（context=${context}）：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /**
   * 刷新本机 Orca Bot 列表、逐个 Bot 的 `dingtalk-gateway` 单 Bot MCP 挂载状态及可选钉钉机器人列表。
   * 支持 5 分钟 TTL 缓存、2 秒强制刷新冷却与全量并发单飞合并，彻底杜绝高频 CLI 子进程风暴。
   *
   * @param options 刷新选项（force 忽略 5 分钟 TTL，includeDingTalk 是否同时检测钉钉机器人）。
   * @returns 刷新过程中的可选错误摘要。
   */
  async refreshDiscovery(options: {
    readonly force?: boolean
    readonly includeDingTalk?: boolean
  } = {}): Promise<{ orcaError?: string; dingError?: string }> {
    if (this.disposed) return {}
    const now = this.adapter.now()
    const hasCachedData =
      this.cachedOrcaBots.length > 0 || Object.keys(this.botMcpStatus).length > 0

    // 无论是否 force，若当前已有发现任务在执行，一律复用单飞 Promise，杜绝并发 CLI 轰炸
    if (this.discoveryInFlight) {
      return this.discoveryInFlight
    }

    const ttlMs = options.force ? FORCE_DISCOVERY_COOLDOWN_MS : BOT_DISCOVERY_CACHE_TTL_MS
    const cacheValid =
      this.lastBotDiscoveryAt > 0 && now - this.lastBotDiscoveryAt < ttlMs && hasCachedData
    if (cacheValid) {
      return {}
    }

    let run: Promise<{ orcaError?: string; dingError?: string }> | null = null
    run = (async (): Promise<{ orcaError?: string; dingError?: string }> => {
      let orcaError: string | undefined
      let dingError: string | undefined
      try {
        if (!this.selfIdentity || !this.selfIdentity.openDingTalkId) {
          await this.resolveSelfIdentity(false)
        }
        if (this.disposed) return {}

        const orcaBin = this.adapter.resolveOrcaCliBin()
        const orcaRes = await fetchLocalOrcaBots(orcaBin, this.adapter.execRunner)
        if (this.disposed) return {}
        if (!orcaRes.error) {
          this.cachedOrcaBots = orcaRes.bots
          this.log(`已发现 ${orcaRes.bots.length} 个 Orca Bot（cli=${orcaBin}）`)
        } else {
          orcaError = orcaRes.error
          this.log(`拉取 Orca Bot 列表失败（cli=${orcaBin}）：${orcaRes.error}`)
        }

        const botNames = new Set<string>(this.cachedOrcaBots.map((b) => b.name))
        if (this.settings.defaultBotName.trim()) {
          botNames.add(this.settings.defaultBotName.trim())
        }

        const mcpStatuses = await Promise.all(
          Array.from(botNames).map((botName) =>
            checkOrcaBotMcpStatus({
              orcaBin,
              botName,
              execRunner: this.adapter.execRunner,
              now: this.adapter.now()
            })
          )
        )
        if (this.disposed) return {}

        let mountedCount = 0
        for (const st of mcpStatuses) {
          if (st.botName) {
            this.botMcpStatus[st.botName] = st
            if (st.mounted) mountedCount += 1
          }
        }
        this.log(
          `已完成 ${mcpStatuses.length} 个 Bot 的 MCP 状态检测（已挂载 dingtalk-gateway：${mountedCount} 个）`
        )

        await this.syncBoundBotsWithDiscovery()

        if (options.includeDingTalk !== false) {
          const dingRes = await detectLocalDingTalkBots({
            dwsBin: this.adapter.resolveDwsBin(),
            dwsProfile: this.channelConfig.dwsProfile,
            execRunner: this.adapter.execRunner
          })
          if (this.disposed) return {}
          if (!dingRes.error) {
            this.cachedDingTalkBots = dingRes.bots
            this.log(`已发现 ${dingRes.bots.length} 个本机钉钉机器人`)
          } else {
            dingError = dingRes.error
            this.log(`检测本机钉钉机器人失败：${dingRes.error}`)
          }
        }

        this.lastBotDiscoveryAt = this.adapter.now()
        this.broadcastState()
        return { orcaError, dingError }
      } catch (error) {
        this.log(`Bot 自动发现异常：${error instanceof Error ? error.message : String(error)}`)
        return { orcaError, dingError }
      } finally {
        if (this.discoveryInFlight === run) {
          this.discoveryInFlight = null
        }
      }
    })()

    this.discoveryInFlight = run
    return run
  }

  /**
   * 直接向入站管道注入一条标准化消息（供 dws/Stream 入站管道与测试驱动使用）。
   * 依次执行历史回放防轰炸（120s 宽限窗）、系统/通话过滤、自身身份过滤、机器人/回声抑制、去重与审批回流检查。
   *
   * @param message 标准入站消息。
   * @param options 可选监听就绪时间与 Dry-Run 演练参数。
   */
  async ingestInboundMessage(
    message: NormalizedInboundMessage,
    options: IngestInboundOptions = {}
  ): Promise<void> {
    if (this.disposed) return

    if (!options.dryRun) {
      // 1) 历史回放防轰炸护栏：早于 listenerStartedAt - 120_000 的历史消息直接忽略并记审计，绝不唤醒 Bot
      const effectiveListenerStartedAt =
        options.listenerStartedAt ?? (message.source === 'dws' ? this.dwsListenerReadyAt : null)
      if (
        effectiveListenerStartedAt !== null &&
        message.receivedAt < effectiveListenerStartedAt - STALE_REPLAY_GRACE_MS
      ) {
        this.log(
          `忽略历史回放消息 [${message.eventType}] ${message.chatName} / ${message.senderName} (receivedAt=${message.receivedAt}, listenerStartedAt=${effectiveListenerStartedAt})`
        )
        this.recordAudit({
          action: 'stale_replay_ignored',
          summary: `已忽略历史回放消息 [${message.eventType}] ${message.chatName} / ${message.senderName}`,
          conversationId: message.conversationId,
          detail: message.text.slice(0, 120)
        })
        this.broadcastState()
        return
      }

      // 2) 系统伪会话与通话状态通知过滤（如 钉钉电话、[语音通话] 通话时长等）
      if (isSystemOrCallNotification(message)) {
        this.log(`忽略系统/通话通知：${message.senderName} (${message.text.slice(0, 40)})`)
        return
      }

      // 3) 若自身身份仍在解析中则等待就绪，严格拦截当前登录用户本人发出的消息
      if (this.selfIdentityInFlight) {
        await this.selfIdentityInFlight
      }
      if (isSelfInboundMessage(message, this.selfIdentity)) {
        if (this.settings.takeoverOnSelf && message.source === 'dws' && this.selfIdentity &&
            message.receivedAt >= (effectiveListenerStartedAt ?? 0) &&
            this.adapter.now() - message.receivedAt <= 120_000 &&
            [this.selfIdentity.userId, this.selfIdentity.openDingTalkId].some(id =>
              id && (id === message.senderOpenDingTalkId || id === message.senderUserId)) &&
            !this.echoSuppressor.shouldSuppress({ ...message, text: message.text.replace(/^<@[^>]+>\s*/, '') }, new Set(), this.adapter.now()) &&
            !this.echoSuppressor.shouldSuppress(message, new Set(), this.adapter.now()) &&
            !this.deduplicator.isDuplicate(message, this.adapter.now())) {
          /** 私聊本人发言的发送者不是对端，必须按唯一会话 ID 反查。 */
          const matches = this.sourceStore.getAll().filter(s => s.conversationId === message.conversationId &&
            s.chatType === message.chatType && !s.messages.at(-1)?.dryRun)
          if (matches.length === 1) await this.takeoverAfterSelf(matches[0].sourceKey)
        }
        this.log(
          `忽略本人发出消息：${message.senderName} (userId=${message.senderUserId ?? ''})`
        )
        return
      }

      // 4) 机器人身份、robotCode 与出站回声环缓冲抑制
      const selfIds = new Set<string>()
      if (this.robotCode) selfIds.add(this.robotCode)
      if (this.selfIdentity?.openDingTalkId) selfIds.add(this.selfIdentity.openDingTalkId)
      if (this.selfIdentity?.userId) selfIds.add(this.selfIdentity.userId)

      if (this.echoSuppressor.shouldSuppress(message, selfIds, this.adapter.now())) {
        this.log(`抑制机器人或回声消息：${message.chatName} / ${message.senderName}`)
        return
      }

      // 5) 跨源去重（messageId + 15s 内容指纹）
      if (this.deduplicator.isDuplicate(message, this.adapter.now())) {
        return
      }

      // 6) 优先检查是否为终端审批回流指令（D-101 ...），命中后由审批控制器独占处理
      const decisionResult = await this.decisionRelay.handleInboundMessage(message)
      if (decisionResult.handled) {
        this.broadcastState()
        return
      }
    }

    const gatewayReceivedAt = message.gatewayReceivedAt ?? this.adapter.now()
    const trackedMessage: NormalizedInboundMessage = {
      ...message,
      gatewayReceivedAt
    }

    if (options.dryRun || this.takeoverUntil(buildSourceKey(message)) || this.settings.mergeWindowMs <= 0) {
      await this.handleMergedInboundMessage(trackedMessage, {
        dryRun: options.dryRun,
        botNameOverride: options.botNameOverride
      })
      return
    }
    this.merger.push(trackedMessage, this.settings.mergeWindowMs)
  }

  /**
   * 每批最多处理两个群，按批次保存并推送，避免等待全部群查询完成。
   * @param sources 当前会话快照，原生群图标优先，已生成的拼图定期复查。
   */
  private async loadGroupAvatars(sources: readonly SourceRecord[]): Promise<void> {
    /** 同次调度使用统一起点，避免排队靠后的群错过下一轮。 */
    const now = this.adapter.now()
    /** 只跟踪仍在当前会话列表中的群。 */
    const active = new Set<string>()
    for (const source of sources) {
      if (source.chatType !== 'group' || !source.conversationId ||
          (source.avatarUrl && !source.avatarUrl.startsWith('data:image/svg+xml,'))) continue
      active.add(source.sourceKey)
      /** 重新打开面板或切回前台时复用未到期的查询。 */
      const last = this.groupAvatarChecks.get(source.sourceKey)
      if (last && now >= last.at && now - last.at < GROUP_AVATAR_REFRESH_MS) continue
      this.groupAvatarChecks.set(source.sourceKey, { at: now, urls: source.avatarUrl ? last?.urls : undefined })
      this.pendingGroupAvatars.set(source.sourceKey, source.conversationId)
    }
    for (const key of this.groupAvatarChecks.keys()) {
      if (!active.has(key)) this.groupAvatarChecks.delete(key)
    }
    if (this.loadingGroupAvatars) return
    this.loadingGroupAvatars = true
    try {
      while (!this.disposed && this.pendingGroupAvatars.size) {
        /** 保持会话顺序，查询期间保留键用于去重。 */
        const batch = Array.from(this.pendingGroupAvatars).slice(0, 2)
        /** 只接受发起查询时所用组织的结果。 */
        const dwsProfile = this.channelConfig.dwsProfile
        /** 同批下载完成后再写入，防止覆盖期间同步到的原生群图标。 */
        const images = await Promise.all(batch.map(([key, conversationId]) =>
          this.adapter.resolveGroupAvatar({
            dwsBin: this.adapter.resolveDwsBin(), dwsProfile, conversationId,
            previousUrls: this.groupAvatarChecks.get(key)?.urls
          })
        ))
        if (this.disposed || dwsProfile !== this.channelConfig.dwsProfile) return
        /** 没有新增拼图时跳过磁盘写入和快照广播。 */
        let changed = false
        for (const [index, [key, conversationId]] of batch.entries()) {
          this.pendingGroupAvatars.delete(key)
          /** 重新确认会话仍存在且没有被替换。 */
          const current = this.sourceStore.get(key)
          /** 未变化或失败时保留原图。 */
          const result = images[index]
          /** 队列执行期间已移除的群不再更新。 */
          const check = this.groupAvatarChecks.get(key)
          if (result && check && current?.conversationId === conversationId &&
              (!current.avatarUrl || current.avatarUrl.startsWith('data:image/svg+xml,'))) {
            if (current.avatarUrl && !result.urls) continue
            check.urls = result.urls
            if (this.sourceStore.setAvatarUrl(key, result.image)) changed = true
          }
        }
        if (changed) {
          this.sourceStore.save()
          this.broadcastState()
        }
      }
    } finally {
      this.pendingGroupAvatars.clear()
      this.loadingGroupAvatars = false
    }
  }

  /**
   * 构建面向侧边栏面板与本机大屏收发台的完整实时快照（不含明文密钥）。
   *
   * @returns GatewaySnapshot 快照对象。
   */
  getSnapshot(): GatewaySnapshot {
    const dwsStatusMap: Record<string, TransportState> = {}
    for (const [kind, ch] of this.dwsChannels.entries()) {
      dwsStatusMap[kind] = ch.status
    }

    const overall = this.computeOverallTransportState(dwsStatusMap)
    const secrets: SecretStatus = {
      hasRobotCode: Boolean(this.robotCode && this.robotCode.trim().length > 0),
      robotCodePreview: maskSecretPreview(this.robotCode),
      hasClientId: Boolean(this.clientId && this.clientId.trim().length > 0),
      clientIdPreview: maskSecretPreview(this.clientId),
      hasClientSecret: Boolean(this.clientSecret && this.clientSecret.trim().length > 0)
    }

    const transport: TransportStatus = {
      overall,
      dwsChannels: dwsStatusMap,
      streamState: this.streamState,
      loopbackPort: this.loopbackServer?.getPort() ?? null,
      lastError: this.lastError
    }

    const mcpCopy: Record<string, BotMcpStatus> = {}
    for (const [key, val] of Object.entries(this.botMcpStatus)) {
      mcpCopy[key] = { ...val }
    }

    /** 来源只复制一次，草稿与生效策略共用同一批记录。 */
    const sources = this.sourceStore.getAll()
    /** 快照索引避免为每个待审项重复复制五十条历史。 */
    const byKey = new Map(sources.map((source) => [source.sourceKey, source]))
    for (const source of sources) source.policy = this.describePolicy(source, this.latestTarget(source))
    return toStrictJson<GatewaySnapshot>({
      settings: { ...this.settings },
      channelConfig: {
        ...this.channelConfig,
        approverOpenDingTalkIds: [...this.channelConfig.approverOpenDingTalkIds]
      },
      secrets,
      transport,
      bindings: this.bindings.map((item) => ({
        ...item,
        allowedConversations: [...item.allowedConversations],
        allowedSenders: [...item.allowedSenders]
      })),
      sessions: Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt),
      sources,
      drafts: this.drafts.map((item) => ({
        ...item,
        sending: this.sendingDrafts.has(item.id),
        rewritingUntil: this.rewrites.get(item.id)?.until ?? 0,
        deliveryLabel: item.dryRun ? '演练 · 不会外发' : deliveryIdentity(item.writeMode, this.settings.allowUserFallback),
        ...draftReview(item, byKey.get(item.sourceKey ?? ''), this.settings.draftLifetimeMinutes, this.adapter.now())
      })),
      decisions: this.decisionRelay.getDecisions(),
      auditLogs: this.auditLogs.map((item) => ({ ...item })),
      mcpScriptPath: this.adapter.mcpScriptPath,
      nodePath: this.adapter.nodePath,
      selfIdentity: this.selfIdentity ? { ...this.selfIdentity } : null,
      consoleUrl: this.getConsoleUrl(),
      botMcpStatus: mcpCopy,
      safetyPolicy: {
        ...this.safetyPolicy,
        whitelist: [...this.safetyPolicy.whitelist],
        blacklist: [...this.safetyPolicy.blacklist],
        workDays: [...this.safetyPolicy.workDays],
        holidays: [...this.safetyPolicy.holidays],
        sensitiveKeywords: [...this.safetyPolicy.sensitiveKeywords]
      },
      safetyRuntime: this.safetyController.getRuntimeState(),
      qualityConfig: {
        ...this.qualityConfig,
        cannedReplies: this.qualityConfig.cannedReplies.map((c) => ({ ...c, tags: [...c.tags] })),
        knowledgeBase: this.qualityConfig.knowledgeBase.map((k) => ({ ...k, keywords: [...k.keywords] })),
        contactProfiles: Object.fromEntries(
          Object.entries(this.qualityConfig.contactProfiles).map(([k, v]) => [
            k,
            { ...v, tags: [...v.tags] }
          ])
        ),
        feedbacks: this.qualityConfig.feedbacks.slice(0, 100).map((f) => ({ ...f })),
        editHistory: this.qualityConfig.editHistory.slice(0, 100).map((e) => ({ ...e }))
      },
      overview: computeOverviewMetrics({
        sources,
        drafts: this.drafts,
        auditLogs: this.auditLogs,
        quality: this.qualityConfig,
        safetyPolicy: this.safetyPolicy,
        safetyRuntime: this.safetyController.getRuntimeState(),
        rangeDays: 1,
        now: this.adapter.now()
      }),
      storagePolicy: { ...this.storagePolicy },
      configBackups: summarizeConfigBackups(this.configBackups),
      transportTimeline: this.transportTimeline.slice(0, 60).map((e) => ({ ...e })),
      ...(this.deliverySetupHint ? { deliverySetupHint: this.deliverySetupHint } : {})
    })
  }

  /**
   * 构造大屏收发台与 SSE 共享的完整载荷（快照 + 已缓存 Bot 列表）。
   *
   * @returns 含 snapshot / orcaBots / dingtalkBots 的状态对象。
   */
  private getWebConsoleStatePayload(): Record<string, unknown> {
    return {
      ok: true,
      snapshot: this.getSnapshot(),
      orcaBots: this.cachedOrcaBots.map((b) => ({ ...b })),
      dingtalkBots: this.cachedDingTalkBots.map((b) => ({ ...b }))
    }
  }

  /**
   * 启动常驻 127.0.0.1 固定端口 回环服务（幂等，若已启动直接复用）。
   */
  private async ensureLoopbackServerStarted(): Promise<void> {
    if (this.disposed || this.loopbackServer) return
    /** 网页和 MCP 共用同一个本机监听地址。 */
    const server = new LoopbackGatewayServer({
      port: this.adapter.loopbackPort,
      runtimeFilePath: this.adapter.runtimeFilePath,
      mediaDir: this.adapter.mediaDir ?? getDefaultMediaDir(),
      persistRuntimeFile: this.adapter.persistRuntimeFile,
      handlers: {
        onSubmitReply: (payload) => this.handleLoopbackSubmitReply(payload),
        onSkipReply: (payload) => this.handleLoopbackSkipReply(payload),
        onProactiveReply: (payload) => this.handleLoopbackProactiveReply(payload),
        onWebApiRequest: (req) => this.handleWebApiRequest(req),
        getInitialSsePayload: () => this.getWebConsoleStatePayload()
      }
    })
    try {
      await server.start()
      this.loopbackServer = server
    } catch (error) {
      this.lastError = `启动本地回环服务失败：${error instanceof Error ? error.message : String(error)}`
      this.recordAudit({ action: 'system_error', summary: this.lastError })
    }
  }

  /**
   * 优雅关闭本地回环服务并按 PID 清理 runtime.json。
   */
  private async stopLoopbackServer(): Promise<void> {
    if (!this.loopbackServer) return
    const active = this.loopbackServer
    this.loopbackServer = null
    await active.stop()
  }

  /**
   * 从 orca.settings、orca.storage、orca.secrets 与 sources.json 加载全部持久化状态。
   */
  private async loadPersistedState(): Promise<void> {
    try {
      const rawSettings = await this.orca.settings.get()
      this.settings = normalizeSettings(rawSettings)
    } catch {
      this.settings = { ...DEFAULT_GATEWAY_SETTINGS }
    }

    try {
      const [
        rawChannel,
        rawBindings,
        rawSessions,
        rawDrafts,
        rawDecisions,
        rawSeq,
        rawAudit,
        rawMaxTurns,
        rawSafetyPolicy,
        rawQualityConfig,
        rawStoragePolicy,
        rawConfigBackups,
        rawThemeAccent,
        rawThemeMode,
        rawTransportTimeline,
        rawAiTagOnManualReply,
        rawDefaultBotId
      ] = await Promise.all([
        this.orca.storage.get(STORAGE_KEYS.channelConfig),
        this.orca.storage.get(STORAGE_KEYS.bindings),
        this.orca.storage.get(STORAGE_KEYS.sessions),
        this.orca.storage.get(STORAGE_KEYS.drafts),
        this.orca.storage.get(STORAGE_KEYS.decisions),
        this.orca.storage.get(STORAGE_KEYS.decisionSeq),
        this.orca.storage.get(STORAGE_KEYS.auditLogs),
        this.orca.storage.get(STORAGE_KEYS.maxTurnsPerChat),
        this.orca.storage.get(STORAGE_KEYS.safetyPolicy),
        this.orca.storage.get(STORAGE_KEYS.qualityConfig),
        this.orca.storage.get(STORAGE_KEYS.storagePolicy),
        this.orca.storage.get(STORAGE_KEYS.configBackups),
        this.orca.storage.get(STORAGE_KEYS.themeAccent),
        this.orca.storage.get(STORAGE_KEYS.themeMode),
        this.orca.storage.get(STORAGE_KEYS.transportTimeline),
        this.orca.storage.get(STORAGE_KEYS.aiTagOnManualReply),
        this.orca.storage.get(STORAGE_KEYS.defaultBotId)
      ])

      if (typeof rawDefaultBotId === 'string' && rawDefaultBotId.trim()) {
        this.settings.defaultBotId = rawDefaultBotId.trim()
      }

      if (typeof rawMaxTurns === 'number' && Number.isFinite(rawMaxTurns)) {
        this.settings.maxTurnsPerChat = Math.round(Math.min(500, Math.max(0, rawMaxTurns)))
      }
      if (typeof rawAiTagOnManualReply === 'boolean') {
        this.settings.aiTagOnManualReply = rawAiTagOnManualReply
      }
      if (typeof rawThemeAccent === 'string') {
        this.settings.themeAccent = normalizeThemeAccent(rawThemeAccent)
      }
      if (typeof rawThemeMode === 'string') {
        this.settings.themeMode = normalizeThemeMode(rawThemeMode)
      }
      this.transportTimeline = Array.isArray(rawTransportTimeline)
        ? (rawTransportTimeline as unknown as TransportEventItem[]).slice(0, 60)
        : []

      this.safetyPolicy = normalizeSafetyPolicy(rawSafetyPolicy)
      this.qualityConfig = normalizeQualityConfig(rawQualityConfig)
      this.storagePolicy = normalizeStoragePolicy(rawStoragePolicy)
      this.configBackups = Array.isArray(rawConfigBackups)
        ? (rawConfigBackups as unknown as ConfigBackupRecord[]).slice(0, MAX_CONFIG_BACKUPS)
        : []

      this.channelConfig = normalizeChannelConfig(rawChannel)
      if (!rawChannel) {
        this.channelConfig.defaultWriteMode = writeModeFromPrimary(this.settings.writePrimaryMode)
      }
      this.bindings = Array.isArray(rawBindings)
        ? (rawBindings as unknown as RoutingBinding[])
        : []
      this.sessions.clear()
      if (Array.isArray(rawSessions)) {
        for (const item of rawSessions as unknown as SessionMapping[]) {
          if (item && typeof item.conversationId === 'string' && item.conversationId.trim()) {
            const turnCount =
              typeof item.turnCount === 'number' &&
              Number.isFinite(item.turnCount) &&
              item.turnCount >= 0
                ? Math.floor(item.turnCount)
                : 1
            this.sessions.set(item.conversationId, { ...item, turnCount })
          }
        }
      }
      this.drafts = Array.isArray(rawDrafts)
        ? (rawDrafts as unknown as DraftItem[]).slice(0, MAX_DRAFTS)
        : []
      const hydratedDecisions = Array.isArray(rawDecisions)
        ? (rawDecisions as unknown as PendingDecision[])
        : []
      this.decisionRelay.hydrate(
        hydratedDecisions,
        typeof rawSeq === 'number' ? rawSeq : undefined
      )
      this.auditLogs = Array.isArray(rawAudit)
        ? (rawAudit as unknown as AuditLogEntry[]).slice(0, MAX_AUDIT_LOGS)
        : []
    } catch (error) {
      this.orca.log(
        `加载持久化存储失败：${error instanceof Error ? error.message : String(error)}`
      )
    }

    this.sourceStore.load()
    this.sourceStore.applyStoragePolicy(this.storagePolicy, this.adapter.now())
    this.sourceStore.syncPendingDraftCounts(this.drafts)

    try {
      const [robotCode, clientId, clientSecret] = await Promise.all([
        this.orca.secrets.get(SECRET_KEYS.robotCode),
        this.orca.secrets.get(SECRET_KEYS.clientId),
        this.orca.secrets.get(SECRET_KEYS.clientSecret)
      ])
      this.robotCode = robotCode?.trim() || null
      this.clientId = clientId?.trim() || null
      this.clientSecret = clientSecret?.trim() || null
    } catch (error) {
      this.orca.log(`加载加密凭证失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 注册全部 5 个命令面板与状态栏命令（含新增的 dingtalkGateway.openConsole）。
   */
  private registerCommands(): void {
    this.disposables.push(
      this.orca.commands.register('dingtalkGateway.openConsole', async () => {
        if (this.adapter.enableLoopbackServer && !this.loopbackServer) {
          await this.ensureLoopbackServerStarted()
        }
        const url = this.getConsoleUrl()
        if (!url) {
          return '钉钉网关网页版未启动'
        }
        const opened = this.adapter.openExternalUrl ? await this.adapter.openExternalUrl(url) : false
        return opened
          ? `已在默认浏览器打开钉钉网关（端口 ${this.getLoopbackPort()}）`
          : `钉钉网关已就绪：${url}`
      }),
      this.orca.commands.register('dingtalkGateway.toggleListening', async () => {
        const next = !this.settings.listeningEnabled
        await this.applySettingsPatch({ listeningEnabled: next })
        return next ? '钉钉网关监听已恢复' : '钉钉网关监听已暂停'
      }),
      this.orca.commands.register('dingtalkGateway.toggleAutoReply', async () => {
        const next = !this.settings.autoReplyMasterSwitch
        await this.applySettingsPatch({ autoReplyMasterSwitch: next })
        return next ? '自动回复总开关已开启' : '自动回复总开关已关闭（回复将进入待审草稿）'
      }),
      this.orca.commands.register('dingtalkGateway.reconnect', async () => {
        if (!this.settings.listeningEnabled) {
          return '当前未启用监听，请先开启 listeningEnabled'
        }
        await this.stopListening()
        await this.startListening()
        return '钉钉网关已重新连接'
      }),
      this.orca.commands.register('dingtalkGateway.showStatus', async () => {
        const snap = this.getSnapshot()
        const body = `监听：${snap.settings.listeningEnabled ? '开启' : '暂停'} | 自动回复：${snap.settings.autoReplyMasterSwitch ? '开启' : '关闭'} | 阈值：${Math.round(snap.settings.defaultConfidenceThreshold * 100)}% | 待审草稿：${snap.drafts.length} | 待审批：${this.decisionRelay.getPendingCount()}`
        await this.orca.host.call('notifications.show', {
          title: '钉钉网关运行状态',
          body
        })
        return body
      })
    )
  }

  /**
   * 注册侧边栏面板全部强类型 RPC 处理器；所有返回值均统一经 `toStrictJson(...)` 归一化，确保严格满足 Orca IPC 纯 JSON 校验。
   */
  private registerPanelHandlers(): void {
    this.disposables.push(
      this.orca.panels.handle('gateway.getSnapshot', () => toStrictJson(this.getSnapshot())),
      this.orca.panels.handle('gateway.getConsoleUrl', async () => {
        if (this.adapter.enableLoopbackServer && !this.loopbackServer) {
          await this.ensureLoopbackServerStarted()
        }
        return toStrictJson({ url: this.getConsoleUrl(), port: this.getLoopbackPort() })
      }),
      this.orca.panels.handle('gateway.toggleListening', async (input) => {
        const next =
          typeof input?.enabled === 'boolean' ? input.enabled : !this.settings.listeningEnabled
        await this.applySettingsPatch({ listeningEnabled: next })
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.toggleAutoReply', async (input) => {
        const next =
          typeof input?.enabled === 'boolean'
            ? input.enabled
            : !this.settings.autoReplyMasterSwitch
        await this.applySettingsPatch({ autoReplyMasterSwitch: next })
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.reconnect', async () => {
        if (this.settings.listeningEnabled) {
          await this.stopListening()
          await this.startListening()
        }
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.syncRecent', async (input) => {
        const hours = typeof (input as Record<string, unknown> | undefined)?.hours === 'number'
          ? Number((input as Record<string, unknown>).hours)
          : 72
        try {
          /** 打开侧栏时只补已有头像，避免导入额外会话。 */
          const chats = isRecord(input) && (input.avatarsOnly === true || input.groupsOnly === true) ? [] : await fetchRecentDingTalkChats({
            dwsBin: this.adapter.resolveDwsBin(),
            dwsProfile: this.channelConfig.dwsProfile,
            hours
          })
          let added = 0
          let avatarUpdated = false
          for (const chat of chats) {
            const eventType = chat.isGroup ? 'group' : 'direct'
            /** 与实时入站共用来源键，防止导入重复会话。 */
            const sourceKey = buildSourceKey({ chatType: eventType, conversationId: chat.conversationId, senderOpenDingTalkId: chat.peerOpenId })
            const existed = this.sourceStore.get(sourceKey)
            if (!existed) {
              this.sourceStore.recordInbound({
                chatType: eventType,
                conversationId: chat.conversationId,
                eventType,
                chatName: chat.chatName,
                senderName: chat.chatName,
                senderOpenDingTalkId: chat.peerOpenId ?? '',
                messageId: `sync-${chat.conversationId}-${chat.lastMessageAt}`,
                text: chat.lastMessageText,
                receivedAt: chat.lastMessageAt
              })
              added += 1
            }
            if (chat.avatarUrl && this.sourceStore.setAvatarUrl(sourceKey, chat.avatarUrl)) {
              avatarUpdated = true
            }
          }
          /** 复用一次来源快照，群图后台更新，不阻塞单聊。 */
          const sources = this.sourceStore.getAll()
          void this.loadGroupAvatars(sources).catch(() => {
            // 辅助图片失败不影响消息同步，保留文字头像。
          })
          // 定时复查仅由广播推送变化，不重复传输整个快照或检索单聊。
          if (isRecord(input) && input.groupsOnly === true) return { ok: true }
          /** 限制单次人员检索数量。 */
          const needAvatar = sources
            .filter((s) => s.eventType === 'direct' && !s.avatarUrl && s.chatName)
            .slice(0, 12)
          for (const s of needAvatar) {
            /** 仅写回当前联系人对应的头像。 */
            const url = await resolvePersonAvatarUrl({
              dwsBin: this.adapter.resolveDwsBin(),
              name: s.chatName,
              openDingTalkId: s.senderOpenDingTalkId,
              dwsProfile: this.channelConfig.dwsProfile
            })
            if (url && this.sourceStore.setAvatarUrl(s.sourceKey, url)) avatarUpdated = true
          }
          if (added > 0 || avatarUpdated) {
            this.sourceStore.save()
            this.broadcastState()
          }
          return toStrictJson({ ok: true, total: chats.length, added, snapshot: this.getSnapshot() })
        } catch (err) {
          return toStrictJson({
            ok: false,
            error: err instanceof Error ? err.message : '同步近期会话失败',
            snapshot: this.getSnapshot()
          })
        }
      }),
      this.orca.panels.handle('gateway.manualReply', async (input) => {
        try {
          await this.sendManual((input ?? {}) as Record<string, unknown>)
          return toStrictJson({ ok: true, snapshot: this.getSnapshot() })
        } catch (err) {
          return toStrictJson({
            ok: false,
            error: err instanceof Error ? err.message : '发送失败',
            snapshot: this.getSnapshot()
          })
        }
      }),
      this.orca.panels.handle('gateway.updateSettings', async (input) => {
        await this.applySettingsPatch(input ?? {})
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.saveSecrets', async (input) => {
        await this.saveSecrets(input ?? {})
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.saveChannelConfig', async (input) => {
        await this.saveChannelConfig(input ?? {})
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.detectDingTalkBots', async (input) => {
        const res = await detectLocalDingTalkBots(
          {
            dwsBin: this.adapter.resolveDwsBin(),
            dwsProfile: this.channelConfig.dwsProfile,
            execRunner: this.adapter.execRunner
          },
          input?.query
        )
        if (!res.error) this.cachedDingTalkBots = res.bots
        return toStrictJson(res)
      }),
      this.orca.panels.handle('gateway.listOrcaBots', async () => {
        const res = await fetchLocalOrcaBots(this.adapter.resolveOrcaCliBin(), this.adapter.execRunner)
        if (!res.error) this.cachedOrcaBots = res.bots
        return toStrictJson(res)
      }),
      this.orca.panels.handle('gateway.checkBotMcp', async (input) => {
        const status = await this.checkBotMcp(input.botName)
        return toStrictJson({ status, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.attachBotMcp', async (input) => {
        const res = await this.attachBotMcp(input.botName)
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.updateSourceConfig', async (input) => {
        await this.updateSourceConfig(input)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.resetSourceSession', async (input) => {
        await this.resetSessionMapping(input ?? {})
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.listSourceSessions', async (input) => {
        return toStrictJson(await this.listSourceSessions(input ?? { sourceKey: '' }))
      }),
      this.orca.panels.handle('gateway.rebindSourceSession', async (input) => {
        const res = await this.rebindSessionMapping(input ?? { sourceKey: '', chatId: '' })
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.saveBinding', async (input) => {
        await this.changeRule(parseRule(input.binding))
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.deleteBinding', async (input) => {
        await this.changeRule(input.id)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.organize', (input) => {
        this.sourceStore.organize(input.sourceKey, input.action, input.messageIds)
        this.broadcastState()
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.takeover', async (input) => {
        await this.setTakeover(input.sourceKey, input.duration)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.sendDraft', async (input) => {
        /** 携带用户核对时的消息版本。 */
        const res = await this.approveAndSendDraft(input.id, input.text, input.reviewKey)
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.discardDraft', async (input) => {
        await this.discardDrafts([input.id], input.reason)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.editDraft', async (input) => {
        await this.syncDraftEdit(input.id, input.text)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.toggleEmergencyStop', async (input) => {
        const enabled =
          typeof input?.enabled === 'boolean' ? input.enabled : !this.safetyPolicy.emergencyStop
        await this.setEmergencyStop(enabled)
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.clearDegraded', () => {
        this.safetyController.clearDegraded()
        this.broadcastState()
        return toStrictJson(this.getSnapshot())
      }),
      this.orca.panels.handle('gateway.cancelScheduledSend', async (input) => {
        const ok = await this.safetyController.cancelScheduled(input.id)
        this.broadcastState()
        return toStrictJson({ ok, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.recallMessage', async (input) => {
        const res = await this.recallSourceMessage(input ?? { sourceKey: '', recordId: '' })
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.queryReadStatus', async (input) => {
        const res = await this.querySourceReadStatus(input ?? { sourceKey: '', recordId: '' })
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.resolveDecision', async (input) => {
        const res = await this.decisionRelay.resolveFromPanel(input.code, input.answer)
        this.broadcastState()
        return toStrictJson({ ...res, snapshot: this.getSnapshot() })
      }),
      this.orca.panels.handle('gateway.clearAudit', async () => {
        await this.clearAuditLogs()
        return toStrictJson(this.getSnapshot())
      })
    )
  }

  /**
   * 响应本机大屏收发台的 /api/* 请求（已由 LoopbackGatewayServer 完成 Host + Cookie + 同源 Origin 校验）。
   *
   * @param req 解析后的 HTTP 方法、路径与 JSON 请求体。
   * @returns LoopbackActionResponse JSON 响应。
   */
  private async handleWebApiRequest(req: {
    readonly method: string
    readonly pathname: string
    readonly searchParams: URLSearchParams
    readonly body: Record<string, unknown>
  }): Promise<LoopbackActionResponse> {
    const { method, pathname, searchParams, body } = req

    if (method === 'GET' && pathname === '/api/state') {
      const forceRefresh =
        searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true'
      if (forceRefresh || this.lastBotDiscoveryAt === 0) {
        await this.refreshDiscovery({ force: forceRefresh, includeDingTalk: forceRefresh })
      } else if (this.adapter.now() - this.lastBotDiscoveryAt >= BOT_DISCOVERY_CACHE_TTL_MS) {
        // Stale-while-revalidate：已有缓存时立即返回快照，后台异步刷新并通过 SSE 推送
        void this.refreshDiscovery({ force: false, includeDingTalk: false })
      }
      return { status: 200, body: this.getWebConsoleStatePayload() }
    }

    if (method === 'GET' && pathname === '/api/overview') {
      const days = Number(searchParams.get('days') ?? '1')
      const overview = computeOverviewMetrics({
        sources: this.sourceStore.getAll(),
        drafts: this.drafts,
        auditLogs: this.auditLogs,
        quality: this.qualityConfig,
        safetyPolicy: this.safetyPolicy,
        safetyRuntime: this.safetyController.getRuntimeState(),
        rangeDays: Number.isFinite(days) && days > 0 ? days : 1,
        now: this.adapter.now()
      })
      return { status: 200, body: { ok: true, overview } }
    }

    if (method === 'GET' && pathname === '/api/config/export') {
      return {
        status: 200,
        body: { ok: true, config: this.buildExportedConfig() }
      }
    }

    if (method === 'GET' && pathname === '/api/diagnostics') {
      const report = buildDiagnosticReport({
        version: GATEWAY_VERSION,
        settings: this.settings,
        transport: this.getSnapshot().transport,
        nodePath: this.adapter.nodePath,
        hasSelfIdentity: Boolean(this.selfIdentity),
        botMcpStatus: this.botMcpStatus,
        safetyPolicy: this.safetyPolicy,
        safetyRuntime: this.safetyController.getRuntimeState(),
        sources: this.sourceStore.getAll(),
        mediaDir: this.adapter.mediaDir ?? getDefaultMediaDir(),
        now: this.adapter.now()
      })
      return { status: 200, body: { ok: true, report } }
    }

    if (method !== 'POST') {
      return { status: 405, body: { ok: false, error: 'method_not_allowed' } }
    }

    if (pathname === '/api/test/simulate-inbound') {
      return this.handleSimulateInboundRequest(body)
    }

    if (pathname === '/api/listening') {
      const next =
        typeof body.enabled === 'boolean' ? body.enabled : !this.settings.listeningEnabled
      await this.applySettingsPatch({ listeningEnabled: next })
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/auto-reply') {
      const next =
        typeof body.enabled === 'boolean' ? body.enabled : !this.settings.autoReplyMasterSwitch
      await this.applySettingsPatch({ autoReplyMasterSwitch: next })
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/reconnect') {
      if (this.settings.listeningEnabled) {
        await this.stopListening()
        await this.startListening()
      }
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/settings') {
      await this.applySettingsPatch(body as Partial<GatewaySettings>)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/channel-config') {
      await this.saveChannelConfig(body as Partial<GatewayChannelConfig>)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/secrets') {
      await this.saveSecrets({
        robotCode: typeof body.robotCode === 'string' ? body.robotCode : undefined,
        clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
        clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined
      })
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/rules/preview' || pathname === '/api/rules/save' || pathname === '/api/rules/delete') {
      try {
        if (pathname === '/api/rules/preview') return { status: 200, body: this.previewRule(body) }
        if (typeof body.version !== 'string') throw new Error('缺少规则版本')
        await this.changeRule(pathname === '/api/rules/delete' ? String(body.id ?? '') : parseRule(body.rule), body.version)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '规则处理失败', snapshot: this.getSnapshot() } }
      }
    }

    if (pathname === '/api/bots/refresh') {
      const { orcaError, dingError } = await this.refreshDiscovery({
        force: true,
        includeDingTalk: body.includeDingTalk !== false
      })
      return {
        status: 200,
        body: {
          ok: true,
          snapshot: this.getSnapshot(),
          orcaBots: this.cachedOrcaBots,
          dingtalkBots: this.cachedDingTalkBots,
          orcaError,
          dingError
        }
      }
    }

    if (pathname === '/api/bots/mcp-status') {
      const botName = typeof body.botName === 'string' ? body.botName.trim() : ''
      if (!botName) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少 botName' } }
      }
      const status = await this.checkBotMcp(botName)
      return { status: 200, body: { ok: true, status, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/bots/mcp-attach') {
      const botName = typeof body.botName === 'string' ? body.botName.trim() : ''
      if (!botName) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少 botName' } }
      }
      const res = await this.attachBotMcp(botName)
      return {
        status: res.ok ? 200 : 500,
        body: { ...res, snapshot: this.getSnapshot() }
      }
    }

    if (pathname === '/api/bots/mcp-detach') {
      const botName = typeof body.botName === 'string' ? body.botName.trim() : ''
      if (!botName) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少 botName' } }
      }
      const res = await this.detachBotMcp(botName)
      return {
        status: res.ok ? 200 : 500,
        body: { ...res, snapshot: this.getSnapshot() }
      }
    }

    if (pathname === '/api/sources/organize') {
      try {
        this.sourceStore.organize(String(body.sourceKey), String(body.action),
          Array.isArray(body.messageIds) ? body.messageIds.filter((id): id is string => typeof id === 'string') : [])
        this.broadcastState()
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 409, body: { ok: false, error: error instanceof Error ? error.message : '操作失败', snapshot: this.getSnapshot() } }
      }
    }
    if (pathname === '/api/sources/attachment') {
      /** 只接受本机历史中实际存在的资源，拒绝客户端指定路径。 */
      const source = this.sourceStore.get(String(body.sourceKey))
      /** 下载时仍按原消息和原会话定位，不使用最新一条的身份。 */
      const message = source?.messages.find(item => item.id === body.id)
      /** 未记录资源 ID 或演练附件不触发 dws。 */
      const file = message?.media?.find(item => item.kind === 'file' && item.mediaId === body.mediaId)
      if (!source || !message || message.dryRun || !file?.mediaId) {
        return { status: 404, body: { ok: false, error: '附件已不可用' } }
      }
      /** 返回受本机 Cookie 保护的地址，不打开外部链接。 */
      const result = await downloadInboundMedia({
        dwsBin: this.adapter.resolveDwsBin(), dwsProfile: this.channelConfig.dwsProfile,
        attachmentType: file.driveFile ? 'fileId' : 'mediaId',
        mediaId: file.mediaId, messageId: file.originalMessageId || message.messageId, conversationId: source.conversationId,
        mediaDir: this.adapter.mediaDir ?? getDefaultMediaDir(), execRunner: this.adapter.execRunner
      })
      return result.failed ? { status: 400, body: { ok: false, error: result.error || '附件下载失败' } }
        : { status: 200, body: { ok: true, url: result.url } }
    }

    if (pathname === '/api/sources/takeover') {
      try {
        await this.setTakeover(String(body.sourceKey ?? ''), String(body.duration ?? ''))
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '接管操作失败' } }
      }
    }
    if (pathname === '/api/sources/config') {
      const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
      if (!sourceKey) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少 sourceKey' } }
      }
      const patch: SourceConfigPatch = {
        sourceKey,
        ...(body.botNameOverride !== undefined
          ? {
              botNameOverride:
                body.botNameOverride === null ? null : String(body.botNameOverride)
            }
          : {}),
        ...(body.replyModeOverride !== undefined
          ? {
              replyModeOverride:
                body.replyModeOverride === null ? null : (body.replyModeOverride as ReplyMode)
            }
          : {}),
        ...(body.confidenceThresholdOverride !== undefined
          ? {
              confidenceThresholdOverride:
                body.confidenceThresholdOverride === null
                  ? null
                  : Number(body.confidenceThresholdOverride)
            }
          : {})
      }
      const updated = await this.updateSourceConfig(patch)
      if (!updated) {
        return { status: 404, body: { ok: false, error: 'source_not_found', message: '未找到指定来源' } }
      }
      return { status: 200, body: { ok: true, source: updated, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/sources/reset-session' || pathname === '/api/sessions/reset') {
      const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
      const conversationId =
        typeof body.conversationId === 'string' ? body.conversationId.trim() : ''
      if (!sourceKey && !conversationId) {
        return {
          status: 400,
          body: { ok: false, error: 'invalid_params', message: '缺少 sourceKey 或 conversationId' }
        }
      }
      const res = await this.resetSessionMapping({
        ...(sourceKey ? { sourceKey } : {}),
        ...(conversationId ? { conversationId } : {})
      })
      if (!res.cleared) {
        return {
          status: 404,
          body: { ok: false, error: 'source_not_found', message: '未找到指定来源或会话映射' }
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          source: res.source,
          conversationId: res.conversationId ?? null,
          snapshot: this.getSnapshot()
        }
      }
    }

    if (pathname === '/api/sources/sessions') {
      const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
      const botName = typeof body.botName === 'string' ? body.botName.trim() : undefined
      if (!sourceKey) {
        return {
          status: 400,
          body: { ok: false, error: 'invalid_params', message: '缺少 sourceKey' }
        }
      }
      const res = await this.listSourceSessions({
        sourceKey,
        ...(botName ? { botName } : {})
      })
      return { status: 200, body: { ok: true, ...res } }
    }

    if (pathname === '/api/sources/rebind') {
      const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
      const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : ''
      const botName = typeof body.botName === 'string' ? body.botName.trim() : undefined
      const title = typeof body.title === 'string' ? body.title.trim() : undefined
      const turnCount =
        typeof body.turnCount === 'number' && Number.isFinite(body.turnCount)
          ? Math.max(0, Math.floor(body.turnCount))
          : undefined
      if (!sourceKey || !chatId) {
        return {
          status: 400,
          body: { ok: false, error: 'invalid_params', message: '缺少 sourceKey 或 chatId' }
        }
      }
      const res = await this.rebindSessionMapping({
        sourceKey,
        chatId,
        ...(botName ? { botName } : {}),
        ...(title ? { title } : {}),
        ...(turnCount !== undefined ? { turnCount } : {})
      })
      if (!res.ok) {
        return {
          status: 404,
          body: { ok: false, error: res.error ?? 'rebind_failed', snapshot: this.getSnapshot() }
        }
      }
      return {
        status: 200,
        body: { ok: true, source: res.source, snapshot: this.getSnapshot() }
      }
    }

    if (pathname === '/api/drafts/rewrite' || pathname === '/api/sources/reply') {
      try {
        if (pathname === '/api/drafts/rewrite') await this.requestRewrite(body)
        else await this.sendManual(body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 409, body: { ok: false, error: error instanceof Error ? error.message : '操作失败', snapshot: this.getSnapshot() } }
      }
    }

    if (pathname === '/api/sources/recall') {
      const res = await this.recallSourceMessage({
        sourceKey: typeof body.sourceKey === 'string' ? body.sourceKey : '',
        recordId: typeof body.recordId === 'string' ? body.recordId : '',
        ...(typeof body.manualIndex === 'number' ? { manualIndex: body.manualIndex } : {})
      })
      return { status: res.ok ? 200 : 400, body: { ...res, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/sources/read-status') {
      const res = await this.querySourceReadStatus({
        sourceKey: typeof body.sourceKey === 'string' ? body.sourceKey : '',
        recordId: typeof body.recordId === 'string' ? body.recordId : '',
        ...(typeof body.manualIndex === 'number' ? { manualIndex: body.manualIndex } : {})
      })
      return { status: res.ok ? 200 : 400, body: { ...res, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/drafts/send') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      const text = typeof body.text === 'string' ? body.text : undefined
      if (!id) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少草稿 id' } }
      }
      /** 旧客户端不提交版本时仍可发送正常草稿。 */
      const res = await this.approveAndSendDraft(id, text, typeof body.reviewKey === 'string' ? body.reviewKey : undefined)
      return { status: res.ok ? 200 : 400, body: { ...res, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/drafts/discard-many') {
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > MAX_DRAFTS ||
          !body.ids.every(id => typeof id === 'string' && id)) {
        return { status: 400, body: { ok: false, error: '请选择待审草稿' } }
      }
      try {
        await this.discardDrafts(body.ids, '批量人工忽略')
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 409, body: { ok: false, error: error instanceof Error ? error.message : '批量处理失败', snapshot: this.getSnapshot() } }
      }
    }

    if (pathname === '/api/drafts/discard') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      const reason = typeof body.reason === 'string' ? body.reason : undefined
      if (!id) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少草稿 id' } }
      }
      if (this.sendingDrafts.has(id) || !this.drafts.some((item) => item.id === id)) {
        return { status: 409, body: { ok: false, error: '草稿正在发送或已处理' } }
      }
      await this.discardDrafts([id], reason)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/decisions/resolve') {
      const code = typeof body.code === 'string' ? body.code.trim() : ''
      const answer = typeof body.answer === 'string' ? body.answer : ''
      if (!code || !answer.trim()) {
        return { status: 400, body: { ok: false, error: 'invalid_params', message: '缺少 code 或 answer' } }
      }
      const res = await this.decisionRelay.resolveFromPanel(code, answer)
      this.broadcastState()
      return { status: res.ok ? 200 : 400, body: { ...res, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/audit/clear') {
      await this.clearAuditLogs()
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/safety/policy') {
      await this.updateSafetyPolicy(body)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/safety/emergency-stop') {
      const enabled =
        typeof body.enabled === 'boolean' ? body.enabled : !this.safetyPolicy.emergencyStop
      await this.setEmergencyStop(enabled)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/safety/clear-degraded') {
      this.safetyController.clearDegraded()
      this.recordAudit({ action: 'inbound_routed', summary: '手动解除安全中心异常降级状态' })
      this.broadcastState()
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/safety/cancel-scheduled') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      if (!id) return { status: 400, body: { ok: false, error: '缺少倒计时任务 id' } }
      const ok = await this.safetyController.cancelScheduled(id)
      this.broadcastState()
      return { status: ok ? 200 : 404, body: { ok, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/quality/style') {
      await this.updateReplyStyle(body)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/quality/canned/save') {
      try {
        await this.saveCannedReply(body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '保存话术失败' } }
      }
    }

    if (pathname === '/api/quality/canned/delete') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      await this.deleteCannedReply(id)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/quality/kb/save') {
      try {
        await this.saveKnowledgeEntry(body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '保存知识库失败' } }
      }
    }

    if (pathname === '/api/quality/kb/delete') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      await this.deleteKnowledgeEntry(id)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/quality/contact') {
      try {
        await this.saveContactProfile(body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '保存联系人档案失败' } }
      }
    }

    if (pathname === '/api/quality/feedback') {
      try {
        await this.recordReplyFeedback(body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '保存评价失败' } }
      }
    }

    if (pathname === '/api/quality/replay') {
      const limit = typeof body.limit === 'number' ? body.limit : 15
      const results = replayHistoryMessages({
        sources: this.sourceStore.getAll(),
        resolveRoute: (source, msg) =>
          this.resolveEffectiveRouting(
            {
              eventType: msg.eventType,
              chatType: source.chatType,
              conversationId: source.conversationId,
              chatName: source.chatName,
              senderOpenDingTalkId: msg.senderOpenDingTalkId,
              senderUserId: msg.senderUserId,
              senderName: msg.senderName
            },
            source
          ),
        safetyPolicy: this.safetyPolicy,
        quality: this.qualityConfig,
        limit,
        now: this.adapter.now()
      })
      return { status: 200, body: { ok: true, results } }
    }

    if (pathname === '/api/messages/star') {
      const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
      const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : ''
      const starred = typeof body.starred === 'boolean' ? body.starred : undefined
      if (!sourceKey || !messageId) {
        return { status: 400, body: { ok: false, error: '缺少 sourceKey 或 messageId' } }
      }
      const next = this.sourceStore.toggleStarMessage(sourceKey, messageId, starred)
      if (next === null) return { status: 404, body: { ok: false, error: '消息不存在' } }
      this.broadcastState()
      return { status: 200, body: { ok: true, starred: next, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/drafts/edit') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      const text = typeof body.text === 'string' ? body.text : ''
      if (!id) return { status: 400, body: { ok: false, error: '缺少草稿 id' } }
      await this.syncDraftEdit(id, text)
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/storage/policy') {
      const removedMessages = await this.updateStoragePolicy(body)
      return { status: 200, body: { ok: true, removedMessages, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/storage/clear-media') {
      const olderThanDays = typeof body.olderThanDays === 'number' ? Math.max(0, Math.floor(body.olderThanDays)) : 0
      const res = cleanupMediaCache(
        this.adapter.mediaDir ?? getDefaultMediaDir(),
        olderThanDays,
        this.adapter.now()
      )
      this.recordAudit({
        action: 'inbound_routed',
        summary: `清理本地媒体缓存：删除 ${res.deletedCount} 个文件，释放 ${(res.freedBytes / 1024).toFixed(1)} KB`
      })
      this.broadcastState()
      return { status: 200, body: { ok: true, ...res, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/config/backup') {
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : '手动配置备份'
      await this.recordConfigBackup(reason)
      this.broadcastState()
      return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
    }

    if (pathname === '/api/config/restore') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      const rulesOnly = body.rulesOnly === true
      try {
        await this.restoreConfigBackup(id, rulesOnly)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '恢复备份失败' } }
      }
    }

    if (pathname === '/api/config/import') {
      try {
        await this.importGatewayConfig(body.config ?? body)
        return { status: 200, body: { ok: true, snapshot: this.getSnapshot() } }
      } catch (error) {
        return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : '导入配置失败' } }
      }
    }

    return { status: 404, body: { ok: false, error: 'not_found' } }
  }

  /**
   * 处理 `POST /api/test/simulate-inbound` 本地演练接口。
   * 服务端强制 `dryRun: true`（物理绝不触发真实钉钉外发），完整走过 SourceStore → 路由 → `orca orchestration send` → 签发带 `dryRun: true` 标记的一次性 `replyToken`。
   *
   * @param body HTTP JSON 请求体。
   * @returns 演练结果与最新快照。
   */
  private async handleSimulateInboundRequest(
    body: Record<string, unknown>
  ): Promise<LoopbackActionResponse> {
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) {
      return {
        status: 400,
        body: { ok: false, error: 'invalid_params', message: '演练消息正文 text 不能为空' }
      }
    }

    const senderName =
      typeof body.senderName === 'string' && body.senderName.trim().length > 0
        ? body.senderName.trim()
        : '演练测试用户'
    const eventType: 'direct' | 'at_me' = body.eventType === 'at_me' ? 'at_me' : 'direct'
    const chatType: 'direct' | 'group' = eventType === 'direct' ? 'direct' : 'group'
    const senderOpenDingTalkId =
      typeof body.senderOpenDingTalkId === 'string' && body.senderOpenDingTalkId.trim().length > 0
        ? body.senderOpenDingTalkId.trim()
        : `dryrun_sender_${randomBytes(4).toString('hex')}`
    const conversationId =
      typeof body.conversationId === 'string' && body.conversationId.trim().length > 0
        ? body.conversationId.trim()
        : eventType === 'direct'
          ? `dryrun_direct_${senderOpenDingTalkId}`
          : `dryrun_group_${randomBytes(4).toString('hex')}`
    const botNameOverride =
      typeof body.botName === 'string' && body.botName.trim().length > 0
        ? body.botName.trim()
        : undefined
    const now = this.adapter.now()
    const messageId = `sim_${now}_${randomBytes(4).toString('hex')}`

    const simMessage: NormalizedInboundMessage = {
      source: 'dws',
      eventType,
      chatType,
      conversationId,
      chatName: eventType === 'direct' ? senderName : 'Dry-Run 演练群',
      messageId,
      senderOpenDingTalkId,
      senderName,
      senderType: 'user',
      text,
      receivedAt: now,
      gatewayReceivedAt: now
    }

    this.log(
      `收到 Dry-Run 演练请求：sender=${senderName}, eventType=${eventType}, targetBot=${botNameOverride ?? this.settings.defaultBotName}`
    )

    const result = await this.handleMergedInboundMessage(simMessage, {
      dryRun: true,
      botNameOverride
    })

    return {
      status: 200,
      body: {
        ok: true,
        dryRun: true,
        sourceKey: result.sourceKey,
        messageId: result.messageId,
        conversationId: result.conversationId,
        botName: result.botName ?? null,
        replyToken: result.replyToken ?? null,
        delivered: result.delivered,
        session: result.session,
        deliveryError: result.error,
        snapshot: this.getSnapshot()
      }
    }
  }

  /**
   * 订阅 Orca 设置变更与 agent.status.changed 事件。
   */
  private registerEventListeners(): void {
    this.disposables.push(
      this.orca.events.on('agent.status.changed', (payload) => {
        this.decisionRelay.handleAgentStatusChanged(payload)
      }),
      this.orca.settings.onDidChange(() => {
        void this.syncSettingsFromHost()
      })
    )
  }

  /**
   * 批量写入插件设置并触发相应的启停、默认写通道联动或状态广播。
   *
   * @param patch 需要修改的设置字段子集。
   */
  private async applySettingsPatch(patch: Partial<GatewaySettings>): Promise<void> {
    if (patch.draftLifetimeMinutes !== undefined &&
        (!Number.isInteger(patch.draftLifetimeMinutes) || patch.draftLifetimeMinutes < 1 || patch.draftLifetimeMinutes > 1440)) {
      throw new Error('有效期应为 1 至 1440 的整数分钟')
    }
    const prevListening = this.settings.listeningEnabled
    const prevDefaultBotName = this.settings.defaultBotName
    const sanitizedPatch: Partial<GatewaySettings> = { ...patch }
    if (sanitizedPatch.defaultConfidenceThreshold !== undefined) {
      sanitizedPatch.defaultConfidenceThreshold = clampConfidenceThreshold(
        sanitizedPatch.defaultConfidenceThreshold,
        this.settings.defaultConfidenceThreshold
      )
    }
    if (
      sanitizedPatch.defaultBotName !== undefined &&
      sanitizedPatch.defaultBotId === undefined
    ) {
      const nextBotName = String(sanitizedPatch.defaultBotName).trim()
      if (nextBotName && nextBotName !== prevDefaultBotName) {
        const matched = this.cachedOrcaBots.find((b) => b.name === nextBotName)
        sanitizedPatch.defaultBotId = matched?.id ?? ''
      }
    }

    this.settings = normalizeSettings(
      toJsonValue({ ...this.settings, ...sanitizedPatch }) as Record<string, JsonValue>
    )

    for (const [key, value] of Object.entries(sanitizedPatch)) {
      if (value !== undefined) {
        if (key === 'defaultBotId') {
          await this.orca.storage.set(
            STORAGE_KEYS.defaultBotId,
            this.settings.defaultBotId ?? ''
          )
        } else if (key === 'maxTurnsPerChat') {
          await this.orca.storage.set(STORAGE_KEYS.maxTurnsPerChat, this.settings.maxTurnsPerChat)
        } else if (key === 'aiTagOnManualReply') {
          await this.orca.storage.set(
            STORAGE_KEYS.aiTagOnManualReply,
            Boolean(this.settings.aiTagOnManualReply)
          )
        } else if (key === 'themeAccent') {
          await this.orca.storage.set(STORAGE_KEYS.themeAccent, this.settings.themeAccent)
        } else if (key === 'themeMode') {
          await this.orca.storage.set(STORAGE_KEYS.themeMode, this.settings.themeMode)
        } else {
          await this.orca.settings.set(key, value as JsonValue)
        }
      }
    }

    if (sanitizedPatch.writePrimaryMode !== undefined) {
      this.channelConfig.defaultWriteMode = writeModeFromPrimary(this.settings.writePrimaryMode)
      await this.orca.storage.set(STORAGE_KEYS.channelConfig, toJsonValue(this.channelConfig))
    }

    if (!prevListening && this.settings.listeningEnabled) {
      await this.startListening()
    } else if (prevListening && !this.settings.listeningEnabled) {
      await this.stopListening()
    }
    if (sanitizedPatch.deliveryWorktree !== undefined || sanitizedPatch.defaultBotName !== undefined) {
      await this.refreshDeliverySetupHint()
    }
    this.broadcastState()
  }

  /**
   * 加密保存 robotCode / clientId / clientSecret 至 orca.secrets。
   *
   * @param input 密钥更新载荷。
   */
  private async saveSecrets(input: {
    robotCode?: string
    clientId?: string
    clientSecret?: string
  }): Promise<void> {
    if (input.robotCode !== undefined) {
      const val = input.robotCode.trim()
      if (val) {
        await this.orca.secrets.set(SECRET_KEYS.robotCode, val)
        this.robotCode = val
      } else {
        await this.orca.secrets.delete(SECRET_KEYS.robotCode)
        this.robotCode = null
      }
    }
    if (input.clientId !== undefined) {
      const val = input.clientId.trim()
      if (val) {
        await this.orca.secrets.set(SECRET_KEYS.clientId, val)
        this.clientId = val
      } else {
        await this.orca.secrets.delete(SECRET_KEYS.clientId)
        this.clientId = null
      }
    }
    if (input.clientSecret !== undefined) {
      const val = input.clientSecret.trim()
      if (val) {
        await this.orca.secrets.set(SECRET_KEYS.clientSecret, val)
        this.clientSecret = val
      } else {
        await this.orca.secrets.delete(SECRET_KEYS.clientSecret)
        this.clientSecret = null
      }
    }
    if (this.settings.listeningEnabled) {
      await this.reconcileTransports()
    }
    this.broadcastState()
  }

  /**
   * 保存通道与审批配置至 orca.storage。
   *
   * @param input 通道配置补丁。
   */
  private async saveChannelConfig(input: Partial<GatewayChannelConfig>): Promise<void> {
    this.channelConfig = normalizeChannelConfig(
      toJsonValue({ ...this.channelConfig, ...input })
    )
    await this.orca.storage.set(STORAGE_KEYS.channelConfig, toJsonValue(this.channelConfig))
    if (this.settings.listeningEnabled) {
      await this.reconcileTransports()
    }
    this.broadcastState()
  }

  /**
   * 检测指定 Orca Bot 的单 Bot 隔离 MCP 挂载状态并缓存。
   *
   * @param botName 目标 Orca Bot 名称。
   * @returns 检测状态结果。
   */
  private async checkBotMcp(botName: string): Promise<BotMcpStatus> {
    const status = await checkOrcaBotMcpStatus({
      orcaBin: this.adapter.resolveOrcaCliBin(),
      botName,
      execRunner: this.adapter.execRunner,
      now: this.adapter.now()
    })
    if (status.botName) {
      this.botMcpStatus[status.botName] = status
    }
    this.broadcastState()
    return status
  }

  /**
   * 为指定 Orca Bot 一键挂载 `dingtalk-gateway` 隔离 MCP（使用绝对 node 路径）。
   *
   * @param botName 目标 Orca Bot 名称。
   * @returns 挂载结果与最新状态。
   */
  private async attachBotMcp(
    botName: string
  ): Promise<{ ok: boolean; status: BotMcpStatus; error?: string }> {
    const res = await attachOrcaBotMcp({
      orcaBin: this.adapter.resolveOrcaCliBin(),
      botName,
      mcpScriptPath: this.adapter.mcpScriptPath,
      nodePath: this.adapter.nodePath,
      execRunner: this.adapter.execRunner,
      now: this.adapter.now()
    })
    if (res.status.botName) {
      this.botMcpStatus[res.status.botName] = res.status
    }
    this.recordAudit({
      action: res.ok ? 'inbound_routed' : 'system_error',
      summary: res.ok
        ? `已为 Bot「${botName}」挂载单 Bot 隔离 MCP (dingtalk-gateway)`
        : `为 Bot「${botName}」挂载 MCP 失败：${res.error ?? '未知错误'}`,
      botName
    })
    this.broadcastState()
    return res
  }

  /**
   * 从指定 Orca Bot 解除挂载 `dingtalk-gateway` 隔离 MCP。
   *
   * @param botName 目标 Orca Bot 名称。
   * @returns 解除挂载结果与最新状态。
   */
  private async detachBotMcp(
    botName: string
  ): Promise<{ ok: boolean; status: BotMcpStatus; error?: string }> {
    const res = await detachOrcaBotMcp({
      orcaBin: this.adapter.resolveOrcaCliBin(),
      botName,
      execRunner: this.adapter.execRunner,
      now: this.adapter.now()
    })
    if (res.status.botName) {
      this.botMcpStatus[res.status.botName] = res.status
    }
    this.recordAudit({
      action: res.ok ? 'inbound_routed' : 'system_error',
      summary: res.ok
        ? `已为 Bot「${botName}」卸载单 Bot 隔离 MCP (dingtalk-gateway)`
        : `为 Bot「${botName}」卸载 MCP 失败：${res.error ?? '未知错误'}`,
      botName
    })
    this.broadcastState()
    return res
  }

  /**
   * 更新按来源独立配置（绑定 Bot、回复模式、置信度阈值覆盖），若切换 Bot 则同步清理会话映射。
   *
   * @param patch 来源配置补丁。
   * @returns 更新后的来源记录或 null。
   */
  private async updateSourceConfig(patch: SourceConfigPatch) {
    const before = this.sourceStore.get(patch.sourceKey)
    const enrichedPatch: SourceConfigPatch = { ...patch }
    if (enrichedPatch.botNameOverride !== undefined && enrichedPatch.botIdOverride === undefined) {
      const nextBotName =
        typeof enrichedPatch.botNameOverride === 'string'
          ? enrichedPatch.botNameOverride.trim()
          : ''
      if (!nextBotName) {
        enrichedPatch.botIdOverride = null
      } else if (nextBotName !== (before?.botNameOverride ?? '')) {
        const matched = this.cachedOrcaBots.find((b) => b.name === nextBotName)
        enrichedPatch.botIdOverride = matched?.id ?? null
      }
    }
    const updated = this.sourceStore.updateSourceConfig(enrichedPatch)
    if (!updated) return null

    if (before && updated.session === null && before.session !== null) {
      this.sessions.delete(updated.conversationId)
      await this.orca.storage.set(
        STORAGE_KEYS.sessions,
        toJsonValue(Array.from(this.sessions.values()))
      )
    }
    this.broadcastState()
    return updated
  }

  /**
   * 重置单条来源或指定 conversationId 的 Orca 会话映射（下次投递自动使用 --chat new 并从第 1 轮重新计数）。
   * 同时清理 `SourceStore` 与 `this.sessions` 并持久化，保证内存态与双存储一致。
   *
   * @param params 支持按 `sourceKey` 和/或 `conversationId` 指定要清理的映射。
   * @returns 清理结果（是否命中、更新后的来源记录与被清理的 conversationId）。
   */
  private async resetSessionMapping(params: {
    readonly sourceKey?: string
    readonly conversationId?: string
  }): Promise<{ cleared: boolean; source: SourceRecord | null; conversationId?: string }> {
    const sourceKey = (params.sourceKey ?? '').trim()
    const explicitConvId = (params.conversationId ?? '').trim()

    let cleared = false
    let updatedSource: SourceRecord | null = null
    let resolvedConvId = explicitConvId || undefined

    if (sourceKey) {
      const before = this.sourceStore.get(sourceKey)
      if (before) {
        const prevConvId = before.session?.conversationId
        updatedSource = this.sourceStore.resetSourceSession(sourceKey)
        const targetConvIds = new Set<string>()
        if (updatedSource?.conversationId) targetConvIds.add(updatedSource.conversationId)
        if (prevConvId) targetConvIds.add(prevConvId)
        if (explicitConvId) targetConvIds.add(explicitConvId)
        targetConvIds.add(sourceKey)
        for (const id of targetConvIds) {
          this.sessions.delete(id)
        }
        resolvedConvId = resolvedConvId ?? updatedSource?.conversationId ?? prevConvId
        cleared = true
      } else if (this.sessions.has(sourceKey)) {
        this.sessions.delete(sourceKey)
        this.sourceStore.resetSessionsByConversationId(sourceKey)
        resolvedConvId = resolvedConvId ?? sourceKey
        cleared = true
      }
    }

    if (explicitConvId) {
      const hadInSessions = this.sessions.delete(explicitConvId)
      const resetSources = this.sourceStore.resetSessionsByConversationId(explicitConvId)
      if (!updatedSource && resetSources.length > 0) {
        updatedSource = resetSources[0]
      }
      if (hadInSessions || resetSources.length > 0) {
        cleared = true
      }
    }

    if (!cleared) {
      return { cleared: false, source: null }
    }

    await this.orca.storage.set(
      STORAGE_KEYS.sessions,
      toJsonValue(Array.from(this.sessions.values()))
    )
    const label = updatedSource?.chatName || resolvedConvId || sourceKey
    this.log(
      `已重置会话映射（sourceKey=${sourceKey || '-'}, conversationId=${resolvedConvId ?? '-'}）`
    )
    this.recordAudit({
      action: 'inbound_routed',
      summary: `已重置来源「${label}」的 Orca 会话映射`,
      ...(resolvedConvId !== undefined ? { conversationId: resolvedConvId } : {})
    })
    this.broadcastState()
    return {
      cleared: true,
      source: updatedSource,
      ...(resolvedConvId !== undefined ? { conversationId: resolvedConvId } : {})
    }
  }

  /**
   * 查询指定来源当前绑定的 Orca 会话、本地归档的历史会话，以及目标 Bot 在 Orca 中未关闭的会话列表。
   *
   * @param params 来源键与可选覆盖查询的 Bot 名称。
   * @returns 当前会话、本地历史、Bot 未关闭会话列表与可选错误提示。
   */
  private async listSourceSessions(params: {
    readonly sourceKey: string
    readonly botName?: string
  }): Promise<{
    current: SessionMapping | null
    history: SessionMapping[]
    botChats: BotChatSummary[]
    botName: string
    error?: string
  }> {
    const sourceKey = (params.sourceKey ?? '').trim()
    const source = sourceKey ? this.sourceStore.get(sourceKey) : null
    const botName =
      (params.botName ?? '').trim() ||
      source?.botNameOverride?.trim() ||
      source?.session?.botName?.trim() ||
      this.settings.defaultBotName

    const botChatsRes = await listOrcaBotChats({
      orcaBin: this.adapter.resolveOrcaCliBin(),
      botName,
      execRunner: this.adapter.execRunner
    })

    return {
      current: source?.session ? { ...source.session } : null,
      history: Array.isArray(source?.sessionHistory)
        ? source.sessionHistory.map((item) => ({ ...item }))
        : [],
      botChats: botChatsRes.chats,
      botName,
      ...(botChatsRes.error ? { error: botChatsRes.error } : {})
    }
  }

  /**
   * 将指定来源重新绑定到历史或指定的 Orca 会话（chatId），同步更新内存、SourceStore 与持久化映射。
   *
   * @param params 来源键、目标 chatId 及可选 Bot 名称、标题、轮次。
   * @returns 重新绑定结果与更新后的来源副本。
   */
  private async rebindSessionMapping(params: {
    readonly sourceKey: string
    readonly chatId: string
    readonly botName?: string
    readonly title?: string
    readonly turnCount?: number
  }): Promise<{ ok: boolean; source: SourceRecord | null; error?: string }> {
    const sourceKey = (params.sourceKey ?? '').trim()
    const chatId = (params.chatId ?? '').trim()
    if (!sourceKey || !chatId) {
      return { ok: false, source: null, error: '缺少来源键或目标会话 ID' }
    }

    const source = this.sourceStore.get(sourceKey)
    if (!source) {
      return { ok: false, source: null, error: '未找到指定来源' }
    }

    const matchedHistory = (source.sessionHistory ?? []).find((item) => item.chatId === chatId)
    const botName =
      (params.botName ?? '').trim() ||
      matchedHistory?.botName?.trim() ||
      source.botNameOverride?.trim() ||
      source.session?.botName?.trim() ||
      this.settings.defaultBotName
    const title =
      (params.title ?? '').trim() ||
      matchedHistory?.title?.trim() ||
      `钉钉 · ${source.chatName || source.senderName}`
    const turnCount =
      typeof params.turnCount === 'number' && Number.isFinite(params.turnCount) && params.turnCount >= 0
        ? Math.floor(params.turnCount)
        : matchedHistory?.turnCount ?? 1

    const nextSession: SessionMapping = {
      conversationId: source.conversationId,
      botName,
      chatId,
      title,
      turnCount,
      updatedAt: this.adapter.now()
    }

    const updatedSource = this.sourceStore.rebindSourceSession(sourceKey, nextSession)
    this.sessions.set(source.conversationId, nextSession)
    await this.orca.storage.set(
      STORAGE_KEYS.sessions,
      toJsonValue(Array.from(this.sessions.values()))
    )

    this.log(
      `已重新绑定来源「${source.chatName}」至 Orca 会话（bot=${botName}, chatId=${chatId}, turn=${turnCount}）`
    )
    this.recordAudit({
      action: 'inbound_routed',
      summary: `已将来源「${source.chatName}」重新绑定至会话「${title}」`,
      conversationId: source.conversationId,
      botName
    })
    this.broadcastState()
    return { ok: true, source: updatedSource }
  }

  /**
   * 丢弃未发送的草稿并同步来源，拒绝与正在执行的外发竞争。
   *
   * @param ids 用户明确选择的草稿 ID。
   * @param reason 忽略原因。
   */
  private async discardDrafts(ids: string[], reason?: string): Promise<void> {
    /** 先检查整批，任何一项已处理或在发送均拒绝全部。 */
    const selected = new Set(ids)
    /** 保留明确选中的对象，不按列表位置应用操作。 */
    const targets = this.drafts.filter(item => selected.has(item.id))
    if (!selected.size || targets.length !== selected.size || targets.some(item => this.sendingDrafts.has(item.id))) {
      throw new Error('所选草稿已变化或正在发送，请重新核对')
    }
    /** 一次写入整个队列，失败时保留用户编辑及其他在途操作。 */
    const previous = this.drafts
    this.drafts = previous.filter(item => !selected.has(item.id))
    try {
      await this.orca.storage.set(STORAGE_KEYS.drafts, toJsonValue(this.drafts))
    } catch (error) {
      this.drafts = [...this.drafts, ...targets].sort((a,b) => b.createdAt - a.createdAt)
      this.broadcastState()
      throw error
    }
    for (const target of targets) {
      this.rewrites.delete(target.id)
      /** 兼容尚未记录来源键的旧草稿。 */
      const sourceKey =
        target.sourceKey ||
        buildSourceKey({
          chatType: target.eventType === 'direct' ? 'direct' : 'group',
          conversationId: target.conversationId,
          senderOpenDingTalkId: target.senderOpenDingTalkId
        })
      this.sourceStore.updateMessageStatus({
        sourceKey,
        messageId: target.messageId,
        draftId: target.id,
        nextDraftId: null,
        status: 'discarded',
        reason: reason || '已人工忽略',
        updatedAt: this.adapter.now()
      }, false)
      this.recordAudit({
        action: 'reply_skipped',
        summary: `已丢弃待审草稿（${target.chatName} / ${target.senderName}）`,
        conversationId: target.conversationId,
        botName: target.botName,
        detail: reason
      })
    }
    this.sourceStore.syncPendingDraftCounts(this.drafts, true)
    this.broadcastState()
  }

  /**
   * 清空全部审计日志。
   */
  private async clearAuditLogs(): Promise<void> {
    this.auditLogs = []
    await this.orca.storage.set(STORAGE_KEYS.auditLogs, toJsonValue(this.auditLogs))
    this.broadcastState()
  }

  /**
   * 从宿主同步用户在 Settings 界面修改的设置。
   */
  private async syncSettingsFromHost(): Promise<void> {
    const prevListening = this.settings.listeningEnabled
    const prevDefaultBotName = this.settings.defaultBotName
    const prevDefaultBotId = this.settings.defaultBotId
    const prevMaxTurns = this.settings.maxTurnsPerChat
    const prevAiTagOnManualReply = Boolean(this.settings.aiTagOnManualReply)
    const prevThemeAccent = this.settings.themeAccent
    const prevThemeMode = this.settings.themeMode
    const raw = await this.orca.settings.get()
    this.settings = normalizeSettings(raw)
    if (typeof raw?.defaultBotId !== 'string' || !raw.defaultBotId.trim()) {
      if (this.settings.defaultBotName !== prevDefaultBotName) {
        const matched = this.cachedOrcaBots.find((b) => b.name === this.settings.defaultBotName)
        if (matched?.id) {
          this.settings.defaultBotId = matched.id
          await this.orca.storage.set(STORAGE_KEYS.defaultBotId, matched.id)
        } else {
          delete this.settings.defaultBotId
          await this.orca.storage.set(STORAGE_KEYS.defaultBotId, '')
        }
      } else if (prevDefaultBotId) {
        this.settings.defaultBotId = prevDefaultBotId
      }
    }
    if (typeof raw?.maxTurnsPerChat !== 'number' || !Number.isFinite(raw.maxTurnsPerChat)) {
      this.settings.maxTurnsPerChat = prevMaxTurns
    }
    if (typeof raw?.aiTagOnManualReply !== 'boolean') {
      this.settings.aiTagOnManualReply = prevAiTagOnManualReply
    }
    if (typeof raw?.themeAccent !== 'string') {
      this.settings.themeAccent = prevThemeAccent
    }
    if (typeof raw?.themeMode !== 'string') {
      this.settings.themeMode = prevThemeMode
    }

    if (!prevListening && this.settings.listeningEnabled) {
      await this.startListening()
    } else if (prevListening && !this.settings.listeningEnabled) {
      await this.stopListening()
    }
    this.broadcastState()
  }

  /**
   * 启动入站监听通道（dws / Stream）；带单飞并发合并锁，确保回环服务与 runtime.json 就绪并按需复用本机 dws 登录身份。
   */
  private async startListening(): Promise<void> {
    if (this.disposed) return
    if (this.startListeningInFlight) {
      return this.startListeningInFlight
    }

    let task: Promise<void> | null = null
    task = (async (): Promise<void> => {
      try {
        this.lastError = null
        this.dwsListenerReadyAt = null

        if (this.adapter.enableLoopbackServer) {
          if (!this.loopbackServer) {
            await this.ensureLoopbackServerStarted()
          } else {
            this.syncRuntimeFileIfNeeded('startListening')
          }
        }

        // 已有完整本机身份时直接复用缓存，避免每次重连额外串行耗时 ~800ms
        await this.resolveSelfIdentity(false)
        if (this.disposed) return

        await this.reconcileTransports()
        this.broadcastState()
      } finally {
        if (this.startListeningInFlight === task) {
          this.startListeningInFlight = null
        }
      }
    })()

    this.startListeningInFlight = task
    return task
  }

  /**
   * 停止全部入站监听子进程与 Stream WebSocket（保持本地常驻回环控制台继续可用）。
   */
  private async stopListening(): Promise<void> {
    for (const ch of this.dwsChannels.values()) {
      if (ch.retryTimer) {
        clearTimeout(ch.retryTimer)
        ch.retryTimer = null
      }
      stopChildGracefully(ch.child)
      ch.child = null
      ch.status = 'stopped'
    }
    this.dwsChannels.clear()

    if (this.streamClient) {
      this.streamClient.stop()
      this.streamClient = null
    }
    this.streamState = 'stopped'
    this.merger.clear()
    await this.updateStatusBar()
  }

  /**
   * 按当前 readMode 与路由规则，动态对齐运行中的 dws 子进程集合与 Stream 客户端。
   */
  private async reconcileTransports(): Promise<void> {
    if (!this.settings.listeningEnabled || this.disposed) return

    const wantDws =
      this.channelConfig.readMode === 'dws_only' || this.channelConfig.readMode === 'dual'
    const wantStream =
      this.channelConfig.readMode === 'stream_only' || this.channelConfig.readMode === 'dual'

    const desiredKinds = new Set<DwsListenKind>()
    if (wantDws) {
      desiredKinds.add('all-direct')
      desiredKinds.add('at-me')
      const hasGroupBinding = this.bindings.some((b) => b.enabled && b.matchType === 'group')
      if (hasGroupBinding) {
        desiredKinds.add('all-group')
      }
    }

    for (const [kind, ch] of this.dwsChannels.entries()) {
      if (!desiredKinds.has(kind)) {
        if (ch.retryTimer) clearTimeout(ch.retryTimer)
        stopChildGracefully(ch.child)
        this.dwsChannels.delete(kind)
      }
    }

    for (const kind of desiredKinds) {
      if (!this.dwsChannels.has(kind)) {
        this.startDwsChannel(kind, 0)
      }
    }

    if (wantStream && this.clientId && this.clientSecret) {
      if (!this.streamClient) {
        this.streamClient = new DingTalkStreamClient({
          clientId: this.clientId,
          clientSecret: this.clientSecret,
          fetchImpl: this.adapter.fetchImpl,
          WebSocketCtor: this.adapter.WebSocketCtor,
          backoffMs: this.adapter.backoffMs,
          onMessage: (msg) => {
            void this.ingestInboundMessage(msg)
          },
          onStateChange: (state, err) => {
            this.streamState = state
            if (err) this.lastError = err
            this.recordTransportEvent('stream', state, err ? `Stream 状态变更：${err}` : `Stream 状态变更为 ${state}`)
            this.broadcastState()
          }
        })
        this.streamClient.start()
      }
    } else {
      if (this.streamClient) {
        this.streamClient.stop()
        this.streamClient = null
      }
      this.streamState = wantStream ? 'error' : 'stopped'
      if (wantStream && (!this.clientId || !this.clientSecret)) {
        this.lastError = '已选择 Stream 入站模式，但未配置 clientId / clientSecret'
      }
    }

    await this.updateStatusBar()
  }

  /**
   * 拉起单个 dws IM 实时监听子进程，并绑定 stdout/stderr 解析与指数退避重连。
   *
   * @param kind dws 监听通道类型。
   * @param attempt 当前重连次数。
   */
  private startDwsChannel(kind: DwsListenKind, attempt: number): void {
    if (this.disposed || !this.settings.listeningEnabled) return

    // 拉起新子进程前先清理同 kind 的旧定时器与旧子进程，防止孤儿进程泄漏
    const previous = this.dwsChannels.get(kind)
    if (previous) {
      if (previous.retryTimer) {
        clearTimeout(previous.retryTimer)
        previous.retryTimer = null
      }
      if (previous.child) {
        stopChildGracefully(previous.child)
        previous.child = null
      }
    }

    const now = this.adapter.now()
    const channel: ManagedDwsChannel = {
      kind,
      status: 'connecting',
      child: null,
      retryTimer: null,
      attempt,
      lastError: null,
      stdoutRemainder: '',
      stderrRemainder: '',
      startedAt: now,
      listenerStartedAt: null
    }
    this.dwsChannels.set(kind, channel)

    const dwsBin = this.adapter.resolveDwsBin()
    const args = buildDwsListenArgs(kind, this.channelConfig.dwsProfile)
    const env = buildDwsChildEnv()

    this.log(`拉起 dws 监听通道 [${kind}] (attempt=${attempt}, bin=${dwsBin})`)

    let child: ChildProcess
    try {
      child = this.adapter.spawnDws(dwsBin, args, env)
    } catch (error) {
      channel.status = 'error'
      channel.lastError = error instanceof Error ? error.message : String(error)
      this.lastError = channel.lastError
      this.recordTransportEvent(kind, 'error', `拉起失败：${channel.lastError}`)
      this.log(`拉起 dws 通道 [${kind}] 失败：${channel.lastError}`)
      this.broadcastState()
      return
    }
    channel.child = child

    let fatalError: string | null = null

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      channel.stdoutRemainder = consumeLines(channel.stdoutRemainder, chunk, (line) => {
        const parsed = parseDwsNdjsonLine(line, kind, this.adapter.now())
        if (parsed.kind === 'ignore') return
        if (parsed.kind === 'error') {
          channel.lastError = parsed.message
          this.lastError = parsed.message
          if (parsed.fatal) fatalError = parsed.message
          this.log(`dws 通道 [${kind}] 返回错误（fatal=${parsed.fatal}）：${parsed.message}`)
          this.broadcastState()
          return
        }
        channel.status = 'connected'
        channel.attempt = 0
        if (channel.listenerStartedAt === null) {
          channel.listenerStartedAt = channel.startedAt
        }
        void this.ingestInboundMessage(parsed.message, {
          listenerStartedAt: channel.listenerStartedAt
        })
      })
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      channel.stderrRemainder = consumeLines(channel.stderrRemainder, chunk, (line) => {
        const trimmed = line.trim()
        if (!trimmed) return
        if (trimmed.startsWith('[event] ready') || trimmed.includes('source state: connected')) {
          const wasConnected = channel.status === 'connected'
          const isInitialReady = channel.listenerStartedAt === null
          channel.status = 'connected'
          channel.attempt = 0
          channel.lastError = null
          if (isInitialReady) {
            channel.listenerStartedAt = this.adapter.now()
            this.dwsListenerReadyAt = channel.listenerStartedAt
          }
          // dws event _bus 在无消息时会进入 idle，新消息到来时再次打印 source state: connected；
          // 仅在首次就绪或从重连态恢复时记录日志并广播，避免每条消息误报重连与覆盖 listenerStartedAt
          if (!wasConnected || isInitialReady) {
            this.recordTransportEvent(
              kind,
              'connected',
              isInitialReady ? `通道 [${kind}] 首次连接就绪` : `通道 [${kind}] 异常后已恢复连接`
            )
            this.log(
              `dws 通道 [${kind}] 连接就绪（listenerStartedAt=${channel.listenerStartedAt}）`
            )
            this.broadcastState()
          }
          return
        }
        if (isFatalDwsError(trimmed)) {
          fatalError = trimmed
          channel.lastError = trimmed
          this.lastError = trimmed
          this.log(`dws 通道 [${kind}] 致命错误：${trimmed}`)
          this.broadcastState()
        }
      })
    })

    child.on('error', (error) => {
      const msg = error.message || String(error)
      channel.lastError = msg
      this.lastError = msg
      if (isFatalDwsError(msg)) fatalError = msg
      channel.status = 'error'
      this.log(`dws 通道 [${kind}] 子进程错误：${msg}`)
      this.broadcastState()
    })

    child.on('exit', (code, signal) => {
      if (this.dwsChannels.get(kind) !== channel) return
      channel.child = null
      if (this.disposed || !this.settings.listeningEnabled) {
        channel.status = 'stopped'
        return
      }
      if (fatalError) {
        channel.status = 'error'
        this.lastError = fatalError
        this.log(`dws 通道 [${kind}] 遇到致命错误停止重连：${fatalError}`)
        this.recordAudit({
          action: 'system_error',
          summary: `dws 通道 [${kind}] 遇到致命错误停止重连：${fatalError}`
        })
        this.broadcastState()
        return
      }

      const nextAttempt = channel.attempt + 1
      const delayMs = this.adapter.backoffMs(nextAttempt)
      channel.status = 'degraded'
      channel.lastError = `进程退出（code=${code ?? 'null'}, signal=${signal ?? ''}），${delayMs}ms 后重连`
      this.log(`dws 通道 [${kind}] 异常退出，${delayMs}ms 后重连（code=${code ?? 'null'}）`)
      this.broadcastState()

      channel.retryTimer = setTimeout(() => {
        channel.retryTimer = null
        if (this.dwsChannels.get(kind) === channel && this.settings.listeningEnabled) {
          this.startDwsChannel(kind, nextAttempt)
        }
      }, delayMs)
    })
  }

  /**
   * 下载入站图片并索引普通附件，失败不阻断主流程。
   *
   * @param message 标准入站消息。
   * @returns 本地附件记录数组。
   */
  private async downloadMessageMedia(
    message: NormalizedInboundMessage
  ): Promise<SourceMediaAttachment[]> {
    const items = message.mediaItems ?? []
    if (items.length === 0) return []
    const attachments: SourceMediaAttachment[] = []
    for (const item of items) {
      if (!item.mediaId) continue
      if (item.type === 'file') {
        attachments.push({ kind: 'file', mediaId: item.mediaId, fileName: item.fileName || '附件',
          originalMessageId: item.originalMessageId || message.messageId, driveFile: !!item.driveFile, url: '', localPath: '' })
        continue
      }
      const att = await downloadInboundMedia({
        dwsBin: this.adapter.resolveDwsBin(),
        dwsProfile: this.channelConfig.dwsProfile,
        mediaId: item.mediaId,
        messageId: item.originalMessageId || message.messageId,
        conversationId: message.conversationId,
        mediaDir: this.adapter.mediaDir ?? getDefaultMediaDir(),
        execRunner: this.adapter.execRunner
      })
      attachments.push(att)
    }
    return attachments
  }

  /**
   * 先持久化再替换运行中的规则，拒绝并发写入与过时的编辑。
   * @param rule 保存的完整规则，或要删除的稳定 ID。
   * @param expected 消息中心打开编辑器时看到的版本。
   */
  private async changeRule(rule: RoutingBinding | string, expected?: string): Promise<void> {
    if (this.changingRules || (expected !== undefined && expected !== JSON.stringify(this.bindings))) {
      throw new Error('规则已变化或正在保存，请重新打开编辑器核对')
    }
    /** 原位置更新保留同优先级下的稳定顺序。 */
    const next = [...this.bindings]
    /** 删除和更新按稳定 ID 定位，不能依赖界面排序。 */
    const index = next.findIndex(item => item.id === (typeof rule === 'string' ? rule : rule.id))
    if (typeof rule === 'string') {
      if (index < 0) throw new Error('规则已不存在')
      next.splice(index, 1)
    } else {
      const prevRule = index >= 0 ? next[index] : undefined
      let nextBotId = rule.botId
      if (rule.botName !== prevRule?.botName || !nextBotId) {
        const matched = this.cachedOrcaBots.find((b) => b.name === rule.botName)
        nextBotId = matched?.id ?? (rule.botName === prevRule?.botName ? prevRule?.botId : undefined)
      }
      const normalizedRule: RoutingBinding = {
        ...rule,
        ...(nextBotId ? { botId: nextBotId } : {})
      }
      if (!nextBotId) delete normalizedRule.botId
      if (index < 0) next.push(normalizedRule)
      else next[index] = normalizedRule
    }
    this.changingRules = true
    try {
      await this.recordConfigBackup(
        typeof rule === 'string' ? `删除路由规则 ${rule}` : `保存路由规则 ${rule.name || rule.id}`
      )
      await this.orca.storage.set(STORAGE_KEYS.bindings, toJsonValue(next))
      this.bindings = next
      if (this.settings.listeningEnabled) await this.reconcileTransports()
    } finally {
      this.changingRules = false
      this.broadcastState()
    }
  }

  /**
   * 用最近会话或临时输入试算。不会修改存储、开启监听、调用助理或生成回复。
   * @param body 可选编辑稿、会话键或自定义事件条件。
   * @returns 潜在冲突、实际命中项及叠加会话覆盖后的策略。
   */
  private previewRule(body: Record<string, unknown>): Record<string, unknown> {
    /** 每次都在临时副本替换，编辑器关闭后不留测试数据。 */
    const rules = [...this.bindings]
    /** 试算时视为启用，便于先验证停用中的规则。 */
    const candidate = body.rule ? { ...parseRule(body.rule), enabled: true } : null
    if (candidate) {
      /** 原位置保留同分先后顺序。 */
      const index = rules.findIndex(item => item.id === candidate.id)
      if (index < 0) rules.push(candidate)
      else rules[index] = candidate
    }
    /** 只有指定真实来源才使用实际会话覆盖和接管状态。 */
    const source = typeof body.sourceKey === 'string' && body.sourceKey ? this.sourceStore.get(body.sourceKey) : null
    if (body.sourceKey && !source) throw new Error('最近会话已变化，请重新选择')
    /** 手填模式只模拟事件的路由字段。 */
    const eventType = body.eventType
    if (!source && eventType !== 'direct' && eventType !== 'at_me' && eventType !== 'group') throw new Error('请选择测试事件')
    /** 名称和 ID 复用同一组精确匹配规则。 */
    const target: RoutingTarget = source ? this.latestTarget(source) : {
      chatType: eventType === 'direct' ? 'direct' : 'group',
      eventType: eventType === 'direct' || eventType === 'at_me' ? eventType : 'group',
      conversationId: String(body.conversation ?? '').trim(), chatName: String(body.conversation ?? '').trim(),
      senderOpenDingTalkId: String(body.sender ?? '').trim(), senderName: String(body.sender ?? '').trim()
    }
    /** 试算直接调用实际路由，不构造入站消息。 */
    const winner = matchRoutingBinding(target, rules)
    /** 同时显示命中但未胜出的规则。 */
    const matches = rules.filter(rule => matchRoutingBinding(target, [rule]))
    /** 叠加来源覆盖、全局开关和接管状态。 */
    const policy = this.describePolicy(source, target, winner)
    return { ok: true, winner: winner?.name || winner?.id || '', matches: matches.map(rule => rule.name || rule.id),
      conflicts: candidate ? overlappingRules(candidate, rules).map(rule => rule.name || rule.id) : [],
      status: policy.status, lines: policy.lines,
      needsGroup: target.eventType === 'group' && !rules.some(rule => rule.enabled && rule.matchType === 'group') }
  }

  /**
   * 将改写请求交给原助理，独立会话避免改变正常会话的上下文。
   * @param body 待审 ID、当前正文和可选修改要求。
   */
  private async requestRewrite(body: Record<string, unknown>): Promise<void> {
    /** 只允许改写仍在队列中的原稿，不能由浏览器指定 Bot。 */
    const draft = this.drafts.find(item => item.id === body.id)
    if (!draft || this.sendingDrafts.has(draft.id)) throw new Error('草稿已处理或正在发送')
    if ((this.rewrites.get(draft.id)?.until ?? 0) > this.adapter.now()) throw new Error('正在改写，请等待助理返回')
    /** 保留当前人工编辑作为改写依据。 */
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    /** 限制自由输入，避免超长内容挤占上下文。 */
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : ''
    if (!text || text.length > 10000 || instruction.length > 500) throw new Error('请检查正文与修改要求长度')
    /** 改写不伪造新入站记录，不继承自动发送权限。 */
    const message: NormalizedInboundMessage = {
      source: 'dws', eventType: draft.eventType, chatType: draft.eventType === 'direct' ? 'direct' : 'group',
      conversationId: draft.conversationId, chatName: draft.chatName, messageId: draft.messageId,
      senderOpenDingTalkId: draft.senderOpenDingTalkId, senderUserId: draft.senderUserId,
      senderName: draft.senderName, senderType: 'user', receivedAt: this.adapter.now(),
      text: JSON.stringify({ 原消息: draft.inboundText, 当前草稿: text, 修改要求: instruction || '换一种自然、准确的表达' })
    }
    /** 使用原稿身份及原始来源，禁止客户端变更投递目标。 */
    const binding = this.resolveEffectiveRouting(message, null, draft.botName)
    if (!binding) throw new Error('原助理不可用')
    /** 改写专用令牌仅能提交候选或放弃。 */
    const tokenContext = this.tokenStore.issue({
      rewriteId: draft.id, sourceKey: draft.sourceKey, conversationId: draft.conversationId,
      chatName: draft.chatName, eventType: draft.eventType, senderOpenDingTalkId: draft.senderOpenDingTalkId,
      senderName: draft.senderName, messageId: draft.messageId, bindingId: draft.bindingId,
      botName: draft.botName, inboundText: draft.inboundText, writeMode: draft.writeMode,
      replyMode: 'draft_only', dryRun: draft.dryRun
    }, this.adapter.now())
    this.rewrites.set(draft.id, { token: tokenContext.token, until: tokenContext.expiresAt })
    delete draft.rewriteError
    this.broadcastState()
    try {
      /** CLI 投递成功只表示受理，实际结果由 MCP 异步回写。 */
      const result = await deliverMessageToOrcaBot({
        message, binding: { ...binding, replyMode: 'draft_only' }, tokenContext, existingSession: null,
        orcaBin: this.adapter.resolveOrcaCliBin(), execRunner: this.botDelivery.run, now: this.adapter.now()
      })
      if (!result.ok) throw new Error(result.error || '请求改写失败')
    } catch (error) {
      if (this.rewrites.get(draft.id)?.token === tokenContext.token) this.rewrites.delete(draft.id)
      this.broadcastState()
      throw error
    }
  }

  /**
   * 只保存候选，绝不进入正常提交的自动发送流程。
   * @param id 原稿 ID。
   * @param token 本次改写任务的身份。
   * @param text 助理输出，缺省表示跳过。
   * @returns MCP 回执，过期或已处理的任务不复活原稿。
   */
  private async finishRewrite(id: string, token: string, text?: string): Promise<LoopbackActionResponse> {
    /** 拒绝旧请求覆盖下一次改写。 */
    const draft = this.drafts.find(item => item.id === id)
    if (!draft || this.rewrites.get(id)?.token !== token) {
      return { status: 409, body: { ok: false, error: '改写任务已结束' } }
    }
    this.rewrites.delete(id)
    /** 拦截内容不作为可直接采用的候选。 */
    const check = evaluateOutboundGuardrails(text ?? '', { blockCodeBlocks: this.settings.blockCodeBlocks })
    if (!text || check.blocked || !check.sanitizedText) {
      draft.rewriteError = text ? '改写未通过护栏，请重新生成' : '助理已跳过改写'
    } else {
      draft.candidate = check.sanitizedText
      delete draft.rewriteError
    }
    await this.orca.storage.set(STORAGE_KEYS.drafts, toJsonValue(this.drafts))
    this.broadcastState()
    return { status: 200, body: { ok: true, status: draft.rewriteError ? 'skipped' : 'drafted', draftId: id } }
  }

  /**
   * 发送用户亲自撰写的回复，所有收件人与通道数据从本地会话重建。
   * @param body 来源、已核对的目标版本和正文。
   */
  private async sendManual(body: Record<string, unknown>): Promise<void> {
    /** 禁止任意地址发送和跨会话复用旧确认。 */
    const source = this.sourceStore.get(String(body.sourceKey ?? ''))
    /** 群聊仅回复最近发送人。 */
    const last = source?.messages.at(-1)
    /** 空正文且无图片不外发。 */
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    const rawImages = Array.isArray(body.images) ? body.images.slice(0, 4) : []
    const images = rawImages
      .filter((item): item is { name: string; dataUrl: string } =>
        Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).dataUrl === 'string'))
      .map((item) => ({ name: typeof item.name === 'string' ? item.name : 'image.png', dataUrl: item.dataUrl }))
    const format: 'text' | 'markdown' = body.format === 'markdown' ? 'markdown' : 'text'
    if (!source || !last || (!text && images.length === 0) || text.length > 10000) throw new Error('请检查会话与回复正文或图片')
    /** 与快照共用发送身份和上下文版本。 */
    const policy = this.describePolicy(source, this.latestTarget(source))
    if (!policy.manualKey || policy.manualKey !== body.manualKey || this.composing.has(source.sourceKey) ||
        this.merger.hasPending(source.sourceKey) || [...this.receiving].some(item => item.key === source.sourceKey)) {
      throw new Error('会话状态已变化或正在发送，请核对最新消息')
    }
    this.composing.add(source.sourceKey)
    try {
      if (!last.dryRun) {
        this.tokenStore.requireReview(source.sourceKey)
        if (this.settings.takeoverOnSelf) this.echoSuppressor.recordOutbound(source.conversationId, text, this.adapter.now())
      }
      const quoteMsgId = typeof body.quoteMessageId === 'string' ? body.quoteMessageId.trim() : ''
      const quotedRecord = quoteMsgId
        ? source.messages.find((item) => item.messageId === quoteMsgId || item.id === quoteMsgId)
        : undefined
      const displayText = text || `[发送了 ${images.length} 张图片]`
      /** 演练强制走本地路径，忽略任何客户端传入的目标和身份。 */
      const result = last.dryRun ? { ok: true as const, deliveredBy: 'dry_run' as const, sentMessageId: undefined as string | undefined } :
        (images.length > 0 || format === 'markdown')
          ? await sendDingTalkRichUserMessage({
              conversationId: source.conversationId,
              eventType: last.eventType,
              senderOpenDingTalkId: last.senderOpenDingTalkId,
              text,
              images,
              format,
              aiTag: Boolean(this.settings.aiTagOnManualReply),
              idempotencySeed: 'manual|' + policy.manualKey + '|' + displayText + '|' + images.length,
              dwsBin: this.settings.dwsBin || 'dws',
              dwsProfile: this.channelConfig.dwsProfile
            })
          : await sendDingTalkReply({
              conversationId: source.conversationId, eventType: last.eventType, messageId: last.messageId,
              senderOpenDingTalkId: last.senderOpenDingTalkId, senderUserId: last.senderUserId, text,
              writeMode: policy.manualMode, allowUserFallback: this.settings.allowUserFallback,
              aiTagOnUserFallback: Boolean(this.settings.aiTagOnManualReply), idempotencySeed: 'manual|' + policy.manualKey + '|' + text,
              ...(quotedRecord && quotedRecord.messageId && quotedRecord.senderOpenDingTalkId
                ? { quoteMessageId: quotedRecord.messageId, quoteSenderOpenId: quotedRecord.senderOpenDingTalkId }
                : {})
            }, this.getOutboundDeps())
      if (!result.ok || !result.deliveredBy) throw new Error(result.error || '发送失败')
      if (!last.dryRun) this.echoSuppressor.recordOutbound(source.conversationId, displayText, this.adapter.now())
      this.sourceStore.appendManual(source.sourceKey, last.id, {
        text: images.length > 0 ? (text ? `${text}\n[附带 ${images.length} 张图片]` : `[发送了 ${images.length} 张图片]`) : text,
        via: result.deliveredBy,
        at: this.adapter.now(),
        ...(result.sentMessageId ? { sentMessageId: result.sentMessageId } : {}),
        ...(quotedRecord?.messageId ? { quotedMessageId: quotedRecord.messageId } : {})
      })
      this.recordAudit({
        action: 'outbound_sent',
        summary: last.dryRun
          ? '人工回复演练完成'
          : quotedRecord
            ? '人工引用回复已发送'
            : '人工回复已发送',
        conversationId: source.conversationId
      })
      if (!last.dryRun && this.settings.takeoverOnSelf) await this.takeoverAfterSelf(source.sourceKey)
    } finally {
      this.composing.delete(source.sourceKey)
      this.broadcastState()
    }
  }

  /**
   * 记录监听通道异常与恢复时间线事件（持久化最近 60 条）。
   *
   * @param channel 通道标识。
   * @param state 变更后的状态。
   * @param message 简明中文描述。
   */
  private recordTransportEvent(channel: string, state: TransportState, message: string): void {
    const entry: TransportEventItem = {
      at: this.adapter.now(),
      channel,
      state,
      message
    }
    this.transportTimeline = [entry, ...this.transportTimeline].slice(0, 60)
    void this.orca.storage.set(STORAGE_KEYS.transportTimeline, toJsonValue(this.transportTimeline))
  }

  /**
   * 撤回本网关已发出的钉钉消息（演练消息本地标记，不调用真实 dws）。
   *
   * @param params 来源键、消息记录 ID 及可选人工追加回复索引。
   * @returns 撤回结果。
   */
  private async recallSourceMessage(params: {
    readonly sourceKey: string
    readonly recordId: string
    readonly manualIndex?: number
  }): Promise<{ ok: boolean; error?: string }> {
    const sourceKey = (params.sourceKey ?? '').trim()
    const recordId = (params.recordId ?? '').trim()
    const source = this.sourceStore.get(sourceKey)
    const msg = source?.messages.find((item) => item.id === recordId || item.messageId === recordId)
    if (!source || !msg) {
      return { ok: false, error: '未找到目标消息记录' }
    }
    const targetManual =
      typeof params.manualIndex === 'number' ? msg.manualReplies?.[params.manualIndex] : undefined
    const sentMessageId = targetManual ? targetManual.sentMessageId : msg.sentMessageId
    const isDryRun = msg.dryRun === true || targetManual?.via === 'dry_run' || msg.deliveredBy === 'dry_run'

    if (!isDryRun) {
      if (!sentMessageId) {
        return { ok: false, error: '该条历史回复未记录钉钉消息 ID，无法撤回' }
      }
      const res = await recallDingTalkMessage({
        conversationId: source.conversationId,
        messageId: sentMessageId,
        dwsBin: this.adapter.resolveDwsBin(),
        dwsProfile: this.channelConfig.dwsProfile,
        execRunner: this.adapter.execRunner
      })
      if (!res.ok) return res
    }

    this.sourceStore.markMessageRecalled(sourceKey, msg.id, this.adapter.now(), params.manualIndex)
    this.recordAudit({
      action: 'outbound_sent',
      summary: `已撤回发往「${source.chatName}」的消息`,
      conversationId: source.conversationId
    })
    this.broadcastState()
    return { ok: true }
  }

  /**
   * 查询本网关已发出钉钉消息的已读/未读状态，并写回本地来源历史。
   *
   * @param params 来源键、消息记录 ID 及可选人工追加回复索引。
   * @returns 查询结果与结构化已读状态。
   */
  private async querySourceReadStatus(params: {
    readonly sourceKey: string
    readonly recordId: string
    readonly manualIndex?: number
  }): Promise<{ ok: boolean; readStatus?: MessageReadStatus; error?: string }> {
    const sourceKey = (params.sourceKey ?? '').trim()
    const recordId = (params.recordId ?? '').trim()
    const source = this.sourceStore.get(sourceKey)
    const msg = source?.messages.find((item) => item.id === recordId || item.messageId === recordId)
    if (!source || !msg) {
      return { ok: false, error: '未找到目标消息记录' }
    }
    const targetManual =
      typeof params.manualIndex === 'number' ? msg.manualReplies?.[params.manualIndex] : undefined
    const sentMessageId = targetManual ? targetManual.sentMessageId : msg.sentMessageId
    const isDryRun = msg.dryRun === true || targetManual?.via === 'dry_run' || msg.deliveredBy === 'dry_run'

    if (isDryRun) {
      const mockStatus: MessageReadStatus = {
        readCount: 1,
        unreadCount: 0,
        checkedAt: this.adapter.now(),
        summary: '演练消息（已模拟已读 1/1）'
      }
      this.sourceStore.setMessageReadStatus(sourceKey, msg.id, mockStatus, params.manualIndex)
      this.broadcastState()
      return { ok: true, readStatus: mockStatus }
    }

    if (!sentMessageId) {
      return { ok: false, error: '该条回复未记录钉钉消息 ID，无法查询已读状态' }
    }
    const res = await queryDingTalkReadStatus({
      conversationId: source.conversationId,
      messageId: sentMessageId,
      dwsBin: this.adapter.resolveDwsBin(),
      dwsProfile: this.channelConfig.dwsProfile,
      execRunner: this.adapter.execRunner,
      now: this.adapter.now
    })
    if (!res.ok || !res.readStatus) {
      return { ok: false, error: res.error ?? '查询已读状态失败' }
    }
    this.sourceStore.setMessageReadStatus(sourceKey, msg.id, res.readStatus, params.manualIndex)
    this.broadcastState()
    return { ok: true, readStatus: res.readStatus }
  }

  /**
   * 实时校验接管状态，休眠唤醒后不依赖定时器的及时性。
   * @param key 稳定来源键。
   * @returns 有效截止值，未接管返回 0。
   */
  private takeoverUntil(key: string): number {
    /** 绝对时间允许进程重启后按原定时刻恢复。 */
    const until = this.takeovers.get(key) ?? 0
    return until === -1 || until > this.adapter.now() ? until : 0
  }

  /**
   * 本人发言只延长短接管，绝不覆盖人工设置的更长期限。
   * @param key 经会话 ID 确认的唯一来源。
   */
  private async takeoverAfterSelf(key: string): Promise<void> {
    /** 无限期或更晚截止的会话保持原状态。 */
    const until = this.takeoverUntil(key)
    if (until === -1 || until >= this.adapter.now() + 900_000) return
    try {
      await this.setTakeover(key, '15m')
    } catch (error) {
      this.recordAudit({ action: 'system_error', summary: '本人发言接管失败：' + String(error) })
    }
  }

  /**
   * 接管立即生效，只有持久化成功才允许提前恢复。
   * @param sourceKey 要控制的会话。
   * @param duration 限时接管、手动恢复或立即恢复。
   */
  private async setTakeover(sourceKey: string, duration: string): Promise<void> {
    if (!this.sourceStore.get(sourceKey)) throw new Error('会话不存在')
    if (this.takeoverPending) throw new Error('正在更新接管状态，请稍后重试')
    /** 通过副本写入，恢复请求持久化前仍沿用旧的拦截。 */
    const next = new Map(this.takeovers)
    /** 按 Worker 本地时间解释今天和时长。 */
    const until = takeoverDeadline(duration, this.adapter.now())
    this.takeoverPending = true
    if (until) {
      next.set(sourceKey, until)
      this.takeovers.set(sourceKey, until)
      this.tokenStore.requireReview(sourceKey)
      for (const item of this.receiving) if (item.key === sourceKey) item.held = true
      this.merger.flushSource(sourceKey)
    } else next.delete(sourceKey)
    try {
      await this.orca.storage.set(STORAGE_KEYS.takeovers, Object.fromEntries(next))
      this.takeovers = next
    } catch {
      throw new Error('保存失败，保留本次接管保护，请重试。重启后以已保存设置为准')
    } finally {
      this.takeoverPending = false
      this.broadcastState()
    }
  }

  /** 无需轮询，按最近一次可见状态变化安排刷新。 */
  private scheduleDeadline(): void {
    clearTimeout(this.deadlineTimer)
    if (this.disposed) return
    /** 截止时间相对 Worker 时钟计算，已失效条目不再调度。 */
    const now = this.adapter.now()
    /** 取所有接管与草稿中的最近期限。 */
    let deadline = Infinity
    for (const [key, until] of this.takeovers) {
      if (until === -1) continue
      if (until <= now) this.takeovers.delete(key)
      else deadline = Math.min(deadline, until)
    }
    for (const [id, job] of this.rewrites) {
      if (job.until <= now) this.rewrites.delete(id)
      else deadline = Math.min(deadline, job.until)
    }
    for (const draft of this.drafts) {
      /** 修改有效期后按草稿原生成时刻重新计算。 */
      const expires = draft.createdAt + this.settings.draftLifetimeMinutes * 60_000
      if (expires > now) deadline = Math.min(deadline, expires)
    }
    if (Number.isFinite(deadline)) this.deadlineTimer = setTimeout(() => this.broadcastState(), deadline - now)
  }

  /**
   * @param source 最近会话。
   * @returns 最近消息的发送人和事件，避免沿用前一位群成员的 userId。
   */
  private latestTarget(source: SourceRecord): RoutingTarget {
    /** 历史缺失时沿用来源摘要。 */
    const last = source.messages.at(-1)
    return last ? { ...source, senderUserId: last.senderUserId, senderName: last.senderName,
      senderOpenDingTalkId: last.senderOpenDingTalkId, eventType: last.eventType } : source
  }

  /**
   * 基于最新 `cachedOrcaBots` 与 `botMcpStatus` 同步全局默认助理、高级路由规则、来源覆盖与会话映射中的 Bot 名称及不可变 ID：
   * - 优先按不可变 `botId` 追随 Bot 改名后的最新名称；
   * - 首次按名称命中时自动回填不可变 `botId`，兼容旧配置；
   * - 全局默认助理名称失效或缺失时，允许按已挂载 `dingtalk-gateway` MCP 的 Bot 兜底恢复。
   */
  private async syncBoundBotsWithDiscovery(): Promise<void> {
    if (this.cachedOrcaBots.length === 0) return

    // 1) 同步全局默认助理（允许 MCP 兜底）
    const prevDefaultName = this.settings.defaultBotName
    const defaultRes = resolveOrcaBotTarget({
      configuredName: this.settings.defaultBotName,
      configuredId: this.settings.defaultBotId,
      bots: this.cachedOrcaBots,
      botMcpStatus: this.botMcpStatus,
      allowMcpFallback: true
    })
    if (defaultRes.idChanged && defaultRes.botId) {
      this.settings.defaultBotId = defaultRes.botId
      await this.orca.storage.set(STORAGE_KEYS.defaultBotId, defaultRes.botId)
    }
    if (defaultRes.nameChanged && defaultRes.botName) {
      this.settings.defaultBotName = defaultRes.botName
      await this.orca.settings.set('defaultBotName', defaultRes.botName)
    }
    if (defaultRes.nameChanged && defaultRes.botName) {
      const reasonLabel =
        defaultRes.matchedBy === 'bot_id'
          ? '按 Bot ID 自动同步改名'
          : '按已挂载 MCP 助理兜底同步'
      const summary = `默认助理已自动同步为「${defaultRes.botName}」（原「${prevDefaultName}」，${reasonLabel}）`
      this.log(summary)
      this.recordAudit({
        action: 'inbound_routed',
        summary,
        botName: defaultRes.botName
      })
    }

    // 2) 同步高级路由规则（仅按 botId 追随改名或按名称首次回填 botId，不跨 Bot 兜底）
    let bindingsChanged = false
    const nextBindings = this.bindings.map((rule) => {
      const res = resolveOrcaBotTarget({
        configuredName: rule.botName,
        configuredId: rule.botId,
        bots: this.cachedOrcaBots,
        allowMcpFallback: false
      })
      if (!res.nameChanged && !res.idChanged) return rule
      bindingsChanged = true
      if (res.nameChanged) {
        this.log(
          `路由规则「${rule.name || rule.id}」目标助理已按 Bot ID 同步为「${res.botName}」（原「${rule.botName}」）`
        )
      }
      return {
        ...rule,
        botName: res.botName,
        ...(res.botId ? { botId: res.botId } : {})
      }
    })
    if (bindingsChanged) {
      this.bindings = nextBindings
      await this.orca.storage.set(STORAGE_KEYS.bindings, toJsonValue(this.bindings))
    }

    // 3) 同步来源覆盖与来源会话映射
    this.sourceStore.syncBotIdentities((botName, botId) =>
      resolveOrcaBotTarget({
        configuredName: botName,
        configuredId: botId,
        bots: this.cachedOrcaBots,
        allowMcpFallback: false
      })
    )

    // 4) 同步内存与持久化会话映射
    let sessionsChanged = false
    for (const [convId, session] of this.sessions.entries()) {
      const res = resolveOrcaBotTarget({
        configuredName: session.botName,
        configuredId: session.botId,
        bots: this.cachedOrcaBots,
        allowMcpFallback: false
      })
      if (res.nameChanged || res.idChanged) {
        this.sessions.set(convId, {
          ...session,
          botName: res.botName,
          ...(res.botId ? { botId: res.botId } : {})
        })
        sessionsChanged = true
      }
    }
    if (sessionsChanged) {
      await this.orca.storage.set(
        STORAGE_KEYS.sessions,
        toJsonValue(Array.from(this.sessions.values()))
      )
    }
  }

  /**
   * 展示生效策略，允许试算临时规则或无真实会话的事件。
   * @param source 最近会话，手动试算时为空。
   * @param target 实际参与匹配的目标。
   * @param rule 已选出的规则，null 表示没有命中。
   * @returns 有效策略及取值来源。
   */
  private describePolicy(source: SourceRecord | null, target: RoutingTarget, rule = matchRoutingBinding(target, this.bindings)): NonNullable<SourceRecord['policy']> {
    /** 手填试算永不生成可发送的人工回复版本。 */
    const latest = source?.messages.at(-1)
    /** 不将无路由群聊展示为已自动接管。 */
    const binding = this.resolveEffectiveRouting(target, source, undefined, rule)
    /** 接管优先于常规自动回复策略。 */
    const until = source ? this.takeoverUntil(source.sourceKey) : 0
    /** 未覆盖字段继承规则或网关默认。 */
    const origin = rule ? '规则 ' + (rule.name || rule.id) : '全局默认'
    /** 模式名称与实际判断保持一致。 */
    const modes = { auto_reply: '自动直发', draft_only: '由我审核', notify_only: '仅通知', confidence_threshold: '按置信度' }
    /** 显示阻止自动发送的原因，不承诺一定发出。 */
    const status = until ? '人工接管中' : !binding ? '未命中路由'
      : !this.settings.listeningEnabled ? '监听已暂停'
      : binding.replyMode === 'notify_only' ? '仅通知'
      : !this.settings.autoReplyMasterSwitch ? '全局自动回复已关闭'
      : binding.replyMode === 'draft_only' ? '由我审核' : '允许自动回复'
    /** 独立回复不复用已过期或未保存的临时 webhook。 */
    const manualMode = binding?.writeMode ?? writeModeFromPrimary(this.settings.writePrimaryMode)
    /** 目标、发送身份或消息变化后必须由用户重新确认。 */
    const manualLabel = latest?.dryRun ? '演练 · 不会外发' : deliveryIdentity(manualMode, this.settings.allowUserFallback)
    return { until, status, manualMode, manualLabel, ...(binding ? { mode: binding.replyMode } : {}),
      manualKey: source && latest && !source.pendingDraftCount && (latest.dryRun || manualMode !== 'stream_webhook')
        ? createHash('sha256').update(JSON.stringify([source.sourceKey, latest.id, latest.messageId, latest.manualReplies?.at(-1)?.at,
          latest.status, latest.senderOpenDingTalkId, latest.senderUserId, source.conversationId,
          manualMode, manualLabel, this.channelConfig.dwsProfile, this.selfIdentity?.userId, this.robotCode])).digest('hex') : '',
      bot: binding?.botName ?? '', lines: binding ? [
      '助理 · ' + binding.botName + '（' + (source?.botNameOverride ? '会话指定' : origin) + '）',
      '方式 · ' + modes[binding.replyMode] + '（' + (source?.replyModeOverride ? '会话指定' : rule ? origin : '默认策略') + '）',
      binding.replyMode === 'confidence_threshold'
        ? '阈值 · ' + Math.round(binding.confidenceThreshold * 100) + '%（' + (source?.confidenceThresholdOverride != null ? '会话指定' : origin) + '）'
        : '当前模式不检查置信度',
      '身份 · ' + deliveryIdentity(binding.writeMode, this.settings.allowUserFallback) + '（' + origin + '）'
    ] : ['未分配助理'] }
  }

  /**
   * 解析入站消息最终生效的路由目标：
   * 优先按来源覆盖（botNameOverride / replyModeOverride / confidenceThresholdOverride），
   * 其次高级 RoutingBinding 规则，最后采用 bridge 默认直通（direct / at_me → defaultBotName + confidence_threshold + writePrimaryMode）。
   *
   * @param message 标准入站消息。
   * @param source 已存来源及覆盖项。
   * @param explicitBotName 演练时指定的目标。
   * @param matchedRule 已匹配的规则，缺省时按消息计算。
   * @returns 生效的 RoutingBinding 或 null（不触发 Bot）。
   */
  private resolveEffectiveRouting(
    message: RoutingTarget,
    source: SourceRecord | null,
    explicitBotName?: string,
    matchedRule = matchRoutingBinding(message, this.bindings)
  ): RoutingBinding | null {

    const configuredBotName = (
      explicitBotName ||
      source?.botNameOverride ||
      matchedRule?.botName ||
      this.settings.defaultBotName ||
      ''
    ).trim()

    const configuredBotId = explicitBotName
      ? undefined
      : source?.botNameOverride
        ? source.botIdOverride
        : matchedRule?.botName
          ? matchedRule.botId
          : this.settings.defaultBotId

    const usingDefaultBot =
      !explicitBotName && !source?.botNameOverride && !matchedRule?.botName

    const resolvedTarget = resolveOrcaBotTarget({
      configuredName: configuredBotName,
      configuredId: configuredBotId,
      bots: this.cachedOrcaBots,
      botMcpStatus: this.botMcpStatus,
      allowMcpFallback: usingDefaultBot
    })
    const resolvedBotName = resolvedTarget.botName.trim()

    if (!resolvedBotName) return null

    const shouldRoute =
      Boolean(explicitBotName) ||
      Boolean(source?.botNameOverride) ||
      Boolean(matchedRule) ||
      message.eventType === 'direct' ||
      message.eventType === 'at_me'

    if (!shouldRoute) return null

    const replyMode: ReplyMode =
      source?.replyModeOverride ?? matchedRule?.replyMode ?? 'confidence_threshold'
    const confidenceThreshold = clampConfidenceThreshold(
      source?.confidenceThresholdOverride ??
        matchedRule?.confidenceThreshold ??
        this.settings.defaultConfidenceThreshold,
      this.settings.defaultConfidenceThreshold
    )
    const writeMode: WriteMode =
      matchedRule?.writeMode ?? writeModeFromPrimary(this.settings.writePrimaryMode)

    return {
      id: explicitBotName
        ? 'simulate-override'
        : source?.botNameOverride
          ? 'source-override'
          : matchedRule?.id ?? 'bridge-default',
      enabled: true,
      botName: resolvedBotName,
      ...(resolvedTarget.botId ? { botId: resolvedTarget.botId } : {}),
      matchType: matchedRule?.matchType ?? (message.eventType === 'direct' ? 'direct' : 'at_me'),
      allowedConversations: matchedRule?.allowedConversations ?? [],
      allowedSenders: matchedRule?.allowedSenders ?? [],
      replyMode,
      confidenceThreshold,
      writeMode
    }
  }

  /**
   * 处理合并窗口到期后的入站消息：下载图片、写入来源滑动历史（落盘 sources.json 并推送 SSE）、
   * 执行路由与一次性 replyToken 签发并投递给 Orca Bot。
   *
   * @param message 合并后的标准入站消息。
   * @param options 可选 Dry-Run 演练与显式目标 Bot 覆盖。
   * @returns 投递处理结果摘要。
   */
  private async handleMergedInboundMessage(
    message: NormalizedInboundMessage,
    options: { readonly dryRun?: boolean; readonly botNameOverride?: string } = {}
  ): Promise<InboundHandleResult> {
    const isDryRun = options.dryRun === true
    const inboundReceivedAt = message.gatewayReceivedAt ?? this.adapter.now()
    const sourceKey = buildSourceKey({
      chatType: message.chatType,
      conversationId: message.conversationId,
      senderOpenDingTalkId: message.senderOpenDingTalkId
    })

    /** 接管中的消息即使下载期间恢复也不能再投递。 */
    const receipt = { key: sourceKey, held: Boolean(this.takeoverUntil(sourceKey)) }
    if (!isDryRun) this.receiving.add(receipt)
    /** 下载成功或失败均结束该条消息的等待状态。 */
    let mediaAttachments: SourceMediaAttachment[] = []
    try {
      if (!isDryRun) mediaAttachments = await this.downloadMessageMedia(message)
    } finally {
      this.receiving.delete(receipt)
    }
    /** 按媒体下载完成时的最新配置分配助理。 */
    const binding = this.resolveEffectiveRouting(message, this.sourceStore.get(sourceKey), options.botNameOverride)

    /** 下载期间开启的接管也必须生效。 */
    const manual = !isDryRun && receipt.held
    this.sourceStore.recordInbound({
      chatType: message.chatType,
      eventType: message.eventType,
      conversationId: message.conversationId,
      chatName: message.chatName,
      messageId: message.messageId,
      senderOpenDingTalkId: message.senderOpenDingTalkId,
      senderUserId: message.senderUserId,
      senderName: message.senderName,
      text: message.text,
      receivedAt: message.receivedAt,
      botName: binding?.botName,
      media: mediaAttachments,
      dryRun: isDryRun
    })

    this.recordAudit({
      action: 'inbound_received',
      summary: `${isDryRun ? '[Dry-Run] ' : ''}收到钉钉消息 [${message.eventType}] ${message.chatName} / ${message.senderName}`,
      conversationId: message.conversationId,
      botName: binding?.botName,
      detail: message.text.slice(0, 120)
    })
    if (manual || !binding || (!isDryRun && binding.replyMode === 'notify_only')) {
      this.sourceStore.updateMessageStatus({
        sourceKey, messageId: message.messageId, updatedAt: this.adapter.now(),
        decision: manual ? '人工接管 · 仅通知，不调用助理' : binding ? '仅通知策略 · 不调用助理' : '未命中路由'
      })
    }
    // 先立即向大屏 SSE 与侧边栏推送新入站来源，避免等待 Bot 投递期间界面空白
    this.broadcastState()

    if (!binding && !manual) {
      this.log(`入站消息未命中路由规则且无默认 Bot：sourceKey=${sourceKey}`)
      return {
        sourceKey,
        messageId: message.messageId,
        conversationId: message.conversationId,
        delivered: false,
        session: null
      }
    }

    if (manual || !binding || (binding.replyMode === 'notify_only' && !isDryRun)) {
      this.log(`来源 ${sourceKey} 已暂停自动处理，仅桌面提醒不唤醒 Bot`)
      try {
        if (!this.sourceStore.isMuted(sourceKey)) await this.orca.host.call('notifications.show', {
          title: `钉钉消息 · ${message.chatName}`,
          body: `${message.senderName}: ${message.text.slice(0, 100)}`
        })
      } catch {
        // 忽略桌面通知异常
      }
      this.broadcastState()
      return {
        sourceKey,
        messageId: message.messageId,
        conversationId: message.conversationId,
        botName: binding?.botName,
        delivered: false,
        session: null
      }
    }

    // 投递给 Bot 前同步校验并按需自愈 runtime.json，确保 MCP 回调 100% 能连上当前存活回环服务
    this.syncRuntimeFileIfNeeded('issueReplyToken')

    const qualityAug = buildQualityPromptAugmentation({
      sourceKey,
      inboundText: message.text,
      quality: this.qualityConfig
    })
    let activeBinding = binding
    const ruleName = activeBinding.name || activeBinding.id

    const issueTokenForBinding = (targetBinding: RoutingBinding) =>
      this.tokenStore.issue(
        {
          sourceKey,
          conversationId: message.conversationId,
          chatName: message.chatName,
          eventType: message.eventType,
          senderOpenDingTalkId: message.senderOpenDingTalkId,
          senderUserId: message.senderUserId,
          senderName: message.senderName,
          messageId: message.messageId,
          bindingId: targetBinding.id,
          botName: targetBinding.botName,
          inboundText: message.text.slice(0, 300),
          sessionWebhook: message.sessionWebhook,
          sessionWebhookExpiredTime: message.sessionWebhookExpiredTime,
          writeMode: targetBinding.writeMode,
          replyMode: targetBinding.replyMode,
          confidenceThreshold: targetBinding.confidenceThreshold,
          dryRun: isDryRun,
          knowledgeRefs: qualityAug.knowledgeRefs,
          ruleName,
          inboundReceivedAt
        },
        this.adapter.now()
      )

    const resolveExistingSession = (targetBinding: RoutingBinding): SessionMapping | null => {
      const latestSource = this.sourceStore.get(sourceKey)
      const stored = this.sessions.get(message.conversationId) ?? null
      const matchesTarget = (sess: SessionMapping | null | undefined): sess is SessionMapping =>
        Boolean(
          sess &&
            ((targetBinding.botId && sess.botId && sess.botId === targetBinding.botId) ||
              sess.botName === targetBinding.botName)
        )
      if (matchesTarget(latestSource?.session)) return latestSource.session
      if (matchesTarget(stored)) return stored
      return null
    }

    let tokenContext = issueTokenForBinding(activeBinding)
    let existingSession = resolveExistingSession(activeBinding)

    const orcaBin = this.adapter.resolveOrcaCliBin()
    let delivery = await deliverMessageToOrcaBot({
      message,
      binding: activeBinding,
      tokenContext,
      existingSession,
      mediaAttachments,
      maxTurnsPerChat: this.settings.maxTurnsPerChat,
      extraContextSection: qualityAug.promptSection,
      orcaBin,
      execRunner: this.botDelivery.run,
      now: this.adapter.now()
    })

    // 若投递因目标 Bot 不存在失败（例如 Bot 在缓存期内刚被改名），实时刷新 Bot 列表与 MCP 状态并尝试自动同步后重试一次
    if (!delivery.ok && delivery.error && isBotNotFoundError(delivery.error)) {
      const orcaRes = await fetchLocalOrcaBots(orcaBin, this.adapter.execRunner)
      if (!orcaRes.error && orcaRes.bots.length > 0) {
        this.cachedOrcaBots = orcaRes.bots
        const mcpStatuses = await Promise.all(
          orcaRes.bots.map((bot) =>
            checkOrcaBotMcpStatus({
              orcaBin,
              botName: bot.name,
              execRunner: this.adapter.execRunner,
              now: this.adapter.now()
            })
          )
        )
        for (const st of mcpStatuses) {
          if (st.botName) this.botMcpStatus[st.botName] = st
        }
        await this.syncBoundBotsWithDiscovery()
        const refreshedBinding = this.resolveEffectiveRouting(
          message,
          this.sourceStore.get(sourceKey),
          options.botNameOverride
        )
        if (refreshedBinding && refreshedBinding.botName !== activeBinding.botName) {
          this.log(
            `目标 Bot「${activeBinding.botName}」已失效，已自动同步为「${refreshedBinding.botName}」并重试投递`
          )
          activeBinding = refreshedBinding
          tokenContext = issueTokenForBinding(activeBinding)
          existingSession = resolveExistingSession(activeBinding)
          this.sourceStore.updateMessageStatus({
            sourceKey,
            messageId: message.messageId,
            updatedAt: this.adapter.now(),
            botName: activeBinding.botName
          })
          delivery = await deliverMessageToOrcaBot({
            message,
            binding: activeBinding,
            tokenContext,
            existingSession,
            mediaAttachments,
            maxTurnsPerChat: this.settings.maxTurnsPerChat,
            extraContextSection: qualityAug.promptSection,
            orcaBin,
            execRunner: this.botDelivery.run,
            now: this.adapter.now()
          })
        }
      }
    }

    if (!delivery.ok) {
      if (!isDryRun) {
        const triggered = this.safetyController.recordError(
          this.safetyPolicy,
          delivery.error ?? '助理投递失败'
        )
        if (triggered) {
          this.recordAudit({
            action: 'guardrail_blocked',
            summary: '连续发生异常，安全中心已自动降级为仅生成草稿',
            conversationId: message.conversationId,
            botName: activeBinding.botName
          })
        }
      }
      this.sourceStore.updateMessageStatus({
        sourceKey,
        messageId: message.messageId,
        updatedAt: this.adapter.now(),
        botName: activeBinding.botName,
        knowledgeRefs: qualityAug.knowledgeRefs,
        ruleName,
        deliveryState: 'failed',
        decision: '助理投递失败，未自动回复'
      })
      this.log(
        `投递给 Bot「${activeBinding.botName}」失败（cli=${orcaBin}, dryRun=${isDryRun}）：${delivery.error ?? '未知错误'}`
      )
      this.recordAudit({
        action: 'system_error',
        summary: `${isDryRun ? '[Dry-Run] ' : ''}投递给 Bot「${activeBinding.botName}」失败：${delivery.error ?? '未知错误'}`,
        conversationId: message.conversationId,
        botName: activeBinding.botName
      })
      this.broadcastState()
      return {
        sourceKey,
        messageId: message.messageId,
        conversationId: message.conversationId,
        botName: activeBinding.botName,
        replyToken: tokenContext.token,
        delivered: false,
        session: null,
        error: delivery.error
      }
    }

    // 首次成功投递时自动回填不可变 botId，兼容旧配置
    if (activeBinding.botId) {
      if (activeBinding.id === 'bridge-default' && this.settings.defaultBotId !== activeBinding.botId) {
        this.settings.defaultBotId = activeBinding.botId
        await this.orca.storage.set(STORAGE_KEYS.defaultBotId, activeBinding.botId)
      } else if (activeBinding.id === 'source-override') {
        const curSrc = this.sourceStore.get(sourceKey)
        if (curSrc?.botNameOverride && curSrc.botIdOverride !== activeBinding.botId) {
          this.sourceStore.updateSourceConfig({
            sourceKey,
            botIdOverride: activeBinding.botId
          })
        }
      }
    }

    const botDeliveredAt = this.adapter.now()
    this.tokenStore.markDelivered(tokenContext.token, botDeliveredAt)
    const gatewayInMs = Math.max(0, Math.round(botDeliveredAt - inboundReceivedAt))

    if (delivery.session) {
      this.sessions.set(delivery.session.conversationId, delivery.session)
      this.sourceStore.setSourceSession(sourceKey, delivery.session)
      await this.orca.storage.set(
        STORAGE_KEYS.sessions,
        toJsonValue(Array.from(this.sessions.values()))
      )
    }

    if (delivery.rotated && delivery.rotationReason === 'max_turns') {
      this.log(
        `会话轮次已达上限（${existingSession?.turnCount ?? this.settings.maxTurnsPerChat}/${this.settings.maxTurnsPerChat}），已自动轮换新建 Orca 会话（sourceKey=${sourceKey}, oldChatId=${existingSession?.chatId ?? '-'}, newChatId=${delivery.session?.chatId ?? 'new'}）`
      )
    }

    this.log(
      `入站消息已路由至 Bot「${activeBinding.botName}」（sourceKey=${sourceKey}, chatId=${delivery.session?.chatId ?? 'new'}, turn=${delivery.session?.turnCount ?? 1}/${this.settings.maxTurnsPerChat}, gatewayInMs=${gatewayInMs}, dryRun=${isDryRun}）`
    )
    const routeSummary =
      delivery.rotationReason === 'max_turns'
        ? `${isDryRun ? '[Dry-Run] ' : ''}已路由至 Bot「${activeBinding.botName}」（达到轮次上限 ${this.settings.maxTurnsPerChat}，自动轮换新会话）`
        : delivery.rotated
          ? `${isDryRun ? '[Dry-Run] ' : ''}已路由至 Bot「${activeBinding.botName}」（旧会话已失效，自动新建会话）`
          : `${isDryRun ? '[Dry-Run] ' : ''}已路由至 Bot「${activeBinding.botName}」`
    this.recordAudit({
      action: 'inbound_routed',
      summary: routeSummary,
      conversationId: message.conversationId,
      botName: activeBinding.botName
    })
    this.broadcastState()
    return {
      sourceKey,
      messageId: message.messageId,
      conversationId: message.conversationId,
      botName: activeBinding.botName,
      replyToken: tokenContext.token,
      delivered: true,
      session: delivery.session ?? null
    }
  }

  /**
   * 处理本地受控回环网关收到的 `dingtalk_submit_reply` 请求。
   * 强制执行一次性 replyToken 消费、目标锁定、出站硬护栏、总开关、置信度阈值（40%–100%）、限流、
   * 来源历史状态更新、待审桌面通知与默认 dws_user / 高级 bot_first 发信。
   *
   * @param payload Bot 提交的回复载荷。
   * @returns 回环 HTTP 响应（包含 sent / drafted / rejected 状态）。
   */
  private async handleLoopbackSubmitReply(
    payload: SubmitReplyPayload
  ): Promise<LoopbackActionResponse> {
    const submitReceivedAt = this.adapter.now()
    const consumed = this.tokenStore.consume(payload.replyToken, submitReceivedAt)
    if (!consumed.ok) {
      return {
        status: consumed.code === 'already_used' ? 409 : 400,
        body: { ok: false, error: consumed.code, message: consumed.message }
      }
    }

    /** 改写令牌必须在进入普通回复路径前分流。 */
    const ctx = consumed.context
    if (ctx.rewriteId) return this.finishRewrite(ctx.rewriteId, ctx.token, payload.text)
    /** 分段耗时使用首次收件时间。 */
    const inboundAt = ctx.inboundReceivedAt ?? ctx.issuedAt
    const deliveredAt = ctx.botDeliveredAt ?? ctx.issuedAt
    const gatewayInMs = Math.max(0, Math.round(deliveredAt - inboundAt))
    const botThinkMs = Math.max(0, Math.round(submitReceivedAt - deliveredAt))
    const buildLatency = (outboundSendMs: number, finishedAt: number): ReplyLatencyMetrics => ({
      gatewayInMs,
      botThinkMs,
      outboundSendMs: Math.max(0, Math.round(outboundSendMs)),
      totalMs: Math.max(0, Math.round(finishedAt - inboundAt))
    })

    const sourceKey =
      ctx.sourceKey ||
      buildSourceKey({
        chatType: ctx.eventType === 'direct' ? 'direct' : 'group',
        conversationId: ctx.conversationId,
        senderOpenDingTalkId: ctx.senderOpenDingTalkId
      })
    const binding = this.bindings.find((item) => item.id === ctx.bindingId) ?? null
    const guardrail = evaluateOutboundGuardrails(payload.text, {
      blockCodeBlocks: this.settings.blockCodeBlocks
    })

    /** 按实际通过的检查记录决策，遇到拦截即停止追加。 */
    const steps = [ctx.dryRun ? '演练' : ctx.botName]
    /** 保存待审原因及当时的策略路径，返回提交结果。参数依次为原因、审计类型、护栏状态和发送耗时。 */
    const enqueueDraft = async (
      reason: string,
      action: AuditAction,
      blocked = false,
      outboundSendMs = 0
    ): Promise<LoopbackActionResponse> => {
      const finishedAt = this.adapter.now()
      const latency = buildLatency(outboundSendMs, finishedAt)
      const draftText = guardrail.sanitizedText || payload.text.trim()
      const draft: DraftItem = toStrictJson<DraftItem>({
        id: `draft-${randomBytes(4).toString('hex')}`,
        sourceKey,
        bindingId: ctx.bindingId,
        botName: ctx.botName,
        conversationId: ctx.conversationId,
        chatName: ctx.chatName,
        eventType: ctx.eventType,
        messageId: ctx.messageId,
        senderOpenDingTalkId: ctx.senderOpenDingTalkId,
        ...(ctx.senderUserId !== undefined ? { senderUserId: ctx.senderUserId } : {}),
        senderName: ctx.senderName,
        inboundText: ctx.inboundText,
        replyText: draftText,
        confidence: payload.confidence,
        ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
        reason,
        decision: [...steps, reason].join(' · '),
        blocked,
        ...(ctx.sessionWebhook !== undefined ? { sessionWebhook: ctx.sessionWebhook } : {}),
        ...(ctx.sessionWebhookExpiredTime !== undefined
          ? { sessionWebhookExpiredTime: ctx.sessionWebhookExpiredTime }
          : {}),
        writeMode: ctx.writeMode,
        ...(ctx.dryRun ? { dryRun: true } : {}),
        ...(ctx.knowledgeRefs && ctx.knowledgeRefs.length > 0
          ? { knowledgeRefs: [...ctx.knowledgeRefs] }
          : {}),
        ...(ctx.ruleName ? { ruleName: ctx.ruleName } : {}),
        inboundReceivedAt: inboundAt,
        latency,
        createdAt: finishedAt
      })
      this.drafts = [draft, ...this.drafts].slice(0, MAX_DRAFTS)
      await this.orca.storage.set(STORAGE_KEYS.drafts, toJsonValue(this.drafts))

      this.sourceStore.updateMessageStatus({
        sourceKey,
        messageId: ctx.messageId,
        botName: ctx.botName,
        suggestedReply: draftText,
        confidence: payload.confidence,
        summary: payload.summary,
        nextDraftId: draft.id,
        decision: draft.decision,
        status: blocked ? 'blocked' : 'pending',
        reason,
        latency,
        knowledgeRefs: ctx.knowledgeRefs,
        ruleName: ctx.ruleName,
        updatedAt: finishedAt
      })
      this.sourceStore.syncPendingDraftCounts(this.drafts)

      this.log(
        `${ctx.dryRun ? '[Dry-Run] ' : ''}Bot「${ctx.botName}」回复已入草稿（reason=${reason}, conv=${ctx.conversationId}, gatewayInMs=${latency.gatewayInMs}, botThinkMs=${latency.botThinkMs}, outboundSendMs=${latency.outboundSendMs}, totalMs=${latency.totalMs}）`
      )
      this.recordAudit({
        action,
        summary: `回复已降级进入待审草稿（${ctx.chatName}）：${reason}`,
        conversationId: ctx.conversationId,
        botName: ctx.botName,
        latency,
        detail: formatLatencySummary(latency)
      })

      try {
        if (!this.sourceStore.isMuted(sourceKey)) await this.orca.host.call('notifications.show', {
          title: `钉钉待审回复 · ${ctx.chatName}`,
          body: `${reason}｜${draftText.slice(0, 80)}`
        })
      } catch {
        // 忽略桌面通知异常
      }

      this.broadcastState()
      return {
        status: 200,
        body: {
          ok: true,
          status: 'drafted',
          draftId: draft.id,
          conversationId: ctx.conversationId,
          reason,
          latency
        }
      }
    }

    if (guardrail.blocked) {
      return enqueueDraft(`出站护栏拦截：${guardrail.reasons.join('；')}`, 'guardrail_blocked', true)
    }

    steps.push('护栏通过')
    if (!ctx.dryRun && (ctx.manualReview || this.takeoverUntil(sourceKey))) {
      return enqueueDraft('人工接管，需手动审核', 'draft_queued')
    }
    if (!this.settings.autoReplyMasterSwitch) {
      return enqueueDraft('全局自动回复总开关已关闭', 'draft_queued')
    }

    steps.push('全局自动回复已开启')
    /** 使用投递时确定的回复模式。 */
    const replyMode: ReplyMode =
      ctx.replyMode ?? binding?.replyMode ?? 'confidence_threshold'
    if (replyMode === 'draft_only' || replyMode === 'notify_only') {
      return enqueueDraft('当前策略要求人工审核', 'draft_queued')
    }

    if (replyMode === 'confidence_threshold') {
      const threshold = clampConfidenceThreshold(
        ctx.confidenceThreshold ??
          binding?.confidenceThreshold ??
          this.settings.defaultConfidenceThreshold,
        this.settings.defaultConfidenceThreshold
      )
      if (payload.confidence < threshold) {
        return enqueueDraft(
          `置信度 ${Math.round(payload.confidence * 100)}% 低于阈值 ${Math.round(threshold * 100)}%`,
          'draft_queued'
        )
      }
      steps.push('置信度 ' + Math.round(payload.confidence * 100) + '% ≥ 阈值 ' + Math.round(threshold * 100) + '%')
    } else steps.push('自动直发，无需阈值')

    const rateCheck = this.rateLimiter.tryAcquire(
      ctx.conversationId,
      this.settings.rateLimitMaxPerMinute,
      submitReceivedAt
    )
    if (!rateCheck.allowed) {
      return enqueueDraft(
        `触发单会话每分钟限流（上限 ${this.settings.rateLimitMaxPerMinute} 条/分钟）`,
        'draft_queued'
      )
    }

    // 自动回复安全中心评估（紧急停止 / 异常降级 / 黑白名单 / 工作时间 / 敏感词 / 小时频控 / 连续回复保护 / 发送倒计时）
    if (!ctx.dryRun) {
      const safetyCheck = this.safetyController.evaluate(this.safetyPolicy, {
        sourceKey,
        conversationId: ctx.conversationId,
        chatName: ctx.chatName,
        senderOpenDingTalkId: ctx.senderOpenDingTalkId,
        senderUserId: ctx.senderUserId,
        senderName: ctx.senderName,
        inboundText: ctx.inboundText,
        replyText: guardrail.sanitizedText,
        now: submitReceivedAt,
        dryRun: ctx.dryRun
      })
      if (safetyCheck.action === 'draft' || safetyCheck.action === 'notify') {
        return enqueueDraft(
          safetyCheck.reason ?? '命中安全策略限制，已转为人工审核',
          safetyCheck.riskBlocked ? 'guardrail_blocked' : 'draft_queued',
          Boolean(safetyCheck.riskBlocked)
        )
      }
      if (safetyCheck.action === 'countdown' && safetyCheck.countdownSeconds) {
        const scheduledId = `sched-${randomBytes(4).toString('hex')}`
        const delayMs = safetyCheck.countdownSeconds * 1000
        const fireAt = submitReceivedAt + delayMs
        this.sourceStore.updateMessageStatus({
          sourceKey,
          messageId: ctx.messageId,
          botName: ctx.botName,
          suggestedReply: guardrail.sanitizedText,
          confidence: payload.confidence,
          summary: payload.summary,
          status: 'pending',
          deliveryState: 'sending',
          decision: [...steps, `倒计时 ${safetyCheck.countdownSeconds}s 后自动发送`].join(' · '),
          knowledgeRefs: ctx.knowledgeRefs,
          ruleName: ctx.ruleName,
          updatedAt: submitReceivedAt
        })
        this.safetyController.scheduleSend(
          {
            id: scheduledId,
            sourceKey,
            conversationId: ctx.conversationId,
            chatName: ctx.chatName,
            senderName: ctx.senderName,
            botName: ctx.botName,
            messageId: ctx.messageId,
            replyText: guardrail.sanitizedText,
            createdAt: submitReceivedAt,
            fireAt,
            dryRun: ctx.dryRun
          },
          delayMs,
          async () => {
            if (this.disposed) return
            if (this.safetyPolicy.emergencyStop || !this.settings.autoReplyMasterSwitch) {
              await enqueueDraft('倒计时期间已暂停自动发送，已转为待审草稿', 'draft_queued')
              return
            }
            const t0 = this.adapter.now()
            if (this.settings.takeoverOnSelf) {
              this.echoSuppressor.recordOutbound(ctx.conversationId, guardrail.sanitizedText, t0)
            }
            const res = await sendDingTalkReply(
              {
                conversationId: ctx.conversationId,
                eventType: ctx.eventType,
                text: guardrail.sanitizedText,
                messageId: ctx.messageId,
                senderOpenDingTalkId: ctx.senderOpenDingTalkId,
                senderUserId: ctx.senderUserId,
                sessionWebhook: ctx.sessionWebhook,
                sessionWebhookExpiredTime: ctx.sessionWebhookExpiredTime,
                writeMode: ctx.writeMode,
                allowUserFallback: this.settings.allowUserFallback,
                aiTagOnUserFallback: this.settings.aiTagOnUserFallback,
                idempotencySeed: `reply|${ctx.token}|${ctx.conversationId}`
              },
              this.getOutboundDeps()
            )
            const t1 = this.adapter.now()
            const sendMs = Math.max(0, Math.round(t1 - t0))
            if (!res.ok) {
              this.safetyController.recordError(this.safetyPolicy, res.error ?? '倒计时自动发送失败')
              await enqueueDraft(
                `倒计时自动发送失败，已转入草稿：${res.error ?? '未知错误'}`,
                'draft_queued',
                false,
                sendMs
              )
              return
            }
            this.safetyController.recordAutoReplySent(sourceKey, t1)
            this.echoSuppressor.recordOutbound(ctx.conversationId, guardrail.sanitizedText, t1)
            const lat = buildLatency(sendMs, t1)
            this.sourceStore.updateMessageStatus({
              sourceKey,
              messageId: ctx.messageId,
              botName: ctx.botName,
              suggestedReply: guardrail.sanitizedText,
              sentReply: guardrail.sanitizedText,
              confidence: payload.confidence,
              summary: payload.summary,
              nextDraftId: null,
              status: 'auto_sent',
              deliveryState: 'sent',
              decision: [...steps, '倒计时完成', '自动发送成功'].join(' · '),
              deliveredBy: res.deliveredBy,
              ...(res.sentMessageId ? { sentMessageId: res.sentMessageId } : {}),
              latency: lat,
              knowledgeRefs: ctx.knowledgeRefs,
              ruleName: ctx.ruleName,
              updatedAt: t1
            })
            this.recordAudit({
              action: 'outbound_sent',
              summary: `倒计时结束已自动回复 ${ctx.chatName} / ${ctx.senderName}（通道：${res.deliveredBy}）`,
              conversationId: ctx.conversationId,
              botName: ctx.botName,
              deliveredBy: res.deliveredBy,
              latency: lat,
              detail: formatLatencySummary(lat)
            })
            this.broadcastState()
          },
          async () => {
            await enqueueDraft('发送倒计时被人工撤销，已转入待审草稿', 'draft_queued')
          }
        )
        this.broadcastState()
        return {
          status: 200,
          body: {
            ok: true,
            status: 'scheduled',
            scheduledId,
            fireAt,
            conversationId: ctx.conversationId
          }
        }
      }
    }

    const outboundStartAt = this.adapter.now()
    if (!ctx.dryRun && this.settings.takeoverOnSelf) this.echoSuppressor.recordOutbound(ctx.conversationId, guardrail.sanitizedText, outboundStartAt)
    /** 命令返回前也可能收到网关本人回声。 */
    const sendRes = ctx.dryRun
      ? { ok: true as const, deliveredBy: 'dry_run' as const }
      : await sendDingTalkReply(
          {
            conversationId: ctx.conversationId,
            eventType: ctx.eventType,
            text: guardrail.sanitizedText,
            messageId: ctx.messageId,
            senderOpenDingTalkId: ctx.senderOpenDingTalkId,
            senderUserId: ctx.senderUserId,
            sessionWebhook: ctx.sessionWebhook,
            sessionWebhookExpiredTime: ctx.sessionWebhookExpiredTime,
            writeMode: ctx.writeMode,
            allowUserFallback: this.settings.allowUserFallback,
            aiTagOnUserFallback: this.settings.aiTagOnUserFallback,
            idempotencySeed: `reply|${ctx.token}|${ctx.conversationId}`
          },
          this.getOutboundDeps()
        )
    const outboundFinishedAt = this.adapter.now()
    const outboundSendMs = Math.max(0, Math.round(outboundFinishedAt - outboundStartAt))

    if (!sendRes.ok) {
      if (!ctx.dryRun) {
        const degraded = this.safetyController.recordError(
          this.safetyPolicy,
          sendRes.error ?? '自动发送失败'
        )
        if (degraded) {
          this.recordAudit({
            action: 'guardrail_blocked',
            summary: '连续发送失败，安全中心已自动降级为仅生成草稿',
            conversationId: ctx.conversationId,
            botName: ctx.botName
          })
        }
      }
      this.sourceStore.updateMessageStatus({
        sourceKey,
        messageId: ctx.messageId,
        deliveryState: 'failed',
        updatedAt: outboundFinishedAt
      })
      this.log(
        `自动发送失败并转草稿（bot=${ctx.botName}, conv=${ctx.conversationId}）：${sendRes.error ?? '未知错误'}`
      )
      return enqueueDraft(
        `自动发送失败，已转入草稿：${sendRes.error ?? '未知错误'}`,
        'draft_queued',
        false,
        outboundSendMs
      )
    }

    const latency = buildLatency(outboundSendMs, outboundFinishedAt)
    if (!ctx.dryRun) {
      this.safetyController.recordAutoReplySent(sourceKey, outboundFinishedAt)
      this.echoSuppressor.recordOutbound(
        ctx.conversationId,
        guardrail.sanitizedText,
        outboundFinishedAt
      )
    }
    this.sourceStore.updateMessageStatus({
      sourceKey,
      messageId: ctx.messageId,
      botName: ctx.botName,
      suggestedReply: guardrail.sanitizedText,
      sentReply: guardrail.sanitizedText,
      confidence: payload.confidence,
      summary: payload.summary,
      nextDraftId: null,
      status: 'auto_sent',
      deliveryState: 'sent',
      decision: [...steps, '频率检查通过', ctx.dryRun ? '演练完成' : '自动发送成功'].join(' · '),
      deliveredBy: sendRes.deliveredBy,
      ...('sentMessageId' in sendRes && sendRes.sentMessageId ? { sentMessageId: sendRes.sentMessageId } : {}),
      latency,
      knowledgeRefs: ctx.knowledgeRefs,
      ruleName: ctx.ruleName,
      updatedAt: outboundFinishedAt
    })
    this.log(
      `${ctx.dryRun ? '[Dry-Run] ' : ''}Bot「${ctx.botName}」回复已放行（deliveredBy=${sendRes.deliveredBy}, conv=${ctx.conversationId}, gatewayInMs=${latency.gatewayInMs}, botThinkMs=${latency.botThinkMs}, outboundSendMs=${latency.outboundSendMs}, totalMs=${latency.totalMs}）`
    )
    this.recordAudit({
      action: 'outbound_sent',
      summary: ctx.dryRun
        ? `[Dry-Run] 演练回复已放行（未外发钉钉）${ctx.chatName} / ${ctx.senderName}（通道：dry_run）`
        : `已自动回复 ${ctx.chatName} / ${ctx.senderName}（通道：${sendRes.deliveredBy}）`,
      conversationId: ctx.conversationId,
      botName: ctx.botName,
      deliveredBy: sendRes.deliveredBy,
      latency,
      detail: formatLatencySummary(latency)
    })
    this.broadcastState()
    return {
      status: 200,
      body: {
        ok: true,
        status: 'sent',
        ...(ctx.dryRun ? { dryRun: true } : {}),
        conversationId: ctx.conversationId,
        deliveredBy: sendRes.deliveredBy,
        latency
      }
    }
  }

  /**
   * 处理本地受控回环网关收到的 `dingtalk_skip_reply` 请求。
   *
   * @param payload Bot 跳过回复载荷。
   * @returns 回环 HTTP 响应。
   */
  private async handleLoopbackSkipReply(
    payload: SkipReplyPayload
  ): Promise<LoopbackActionResponse> {
    const now = this.adapter.now()
    const consumed = this.tokenStore.consume(payload.replyToken, now)
    if (!consumed.ok) {
      return {
        status: consumed.code === 'already_used' ? 409 : 400,
        body: { ok: false, error: consumed.code, message: consumed.message }
      }
    }

    /** 改写令牌必须在进入普通回复路径前分流。 */
    const ctx = consumed.context
    if (ctx.rewriteId) return this.finishRewrite(ctx.rewriteId, ctx.token)
    /** 分段耗时使用首次收件时间。 */
    const inboundAt = ctx.inboundReceivedAt ?? ctx.issuedAt
    const deliveredAt = ctx.botDeliveredAt ?? ctx.issuedAt
    const latency: ReplyLatencyMetrics = {
      gatewayInMs: Math.max(0, Math.round(deliveredAt - inboundAt)),
      botThinkMs: Math.max(0, Math.round(now - deliveredAt)),
      outboundSendMs: 0,
      totalMs: Math.max(0, Math.round(now - inboundAt))
    }
    const sourceKey =
      ctx.sourceKey ||
      buildSourceKey({
        chatType: ctx.eventType === 'direct' ? 'direct' : 'group',
        conversationId: ctx.conversationId,
        senderOpenDingTalkId: ctx.senderOpenDingTalkId
      })
    this.sourceStore.updateMessageStatus({
      sourceKey,
      messageId: ctx.messageId,
      botName: ctx.botName,
      status: 'discarded',
      reason: payload.reason.trim(),
      latency,
      updatedAt: now
    })
    this.log(
      `${ctx.dryRun ? '[Dry-Run] ' : ''}Bot「${ctx.botName}」跳过回复（conv=${ctx.conversationId}, reason=${payload.reason.trim()}, gatewayInMs=${latency.gatewayInMs}, botThinkMs=${latency.botThinkMs}, outboundSendMs=${latency.outboundSendMs}, totalMs=${latency.totalMs}）`
    )
    this.recordAudit({
      action: 'reply_skipped',
      summary: `Bot「${ctx.botName}」选择不回复 ${ctx.chatName}：${payload.reason.trim()}`,
      conversationId: ctx.conversationId,
      botName: ctx.botName,
      latency,
      detail: formatLatencySummary(latency)
    })
    this.broadcastState()
    return {
      status: 200,
      body: { ok: true, status: 'skipped', conversationId: ctx.conversationId, latency }
    }
  }

  /**
   * 处理 MCP 受控主动发信/补发请求（`POST /v1/reply/proactive`）。
   * 仅允许发往网关已记录/已授权的会话：支持按 `conversationId` 或联系人/群名精确匹配；
   * 若未找到或命中多个同名会话一律明确报错绝不乱发；复用出站安全护栏、紧急停止、黑名单、限流与审计记录。
   *
   * @param payload 受控主动发信请求载荷。
   * @returns 回环 HTTP 响应。
   */
  private async handleLoopbackProactiveReply(
    payload: ProactiveReplyPayload
  ): Promise<LoopbackActionResponse> {
    const now = this.adapter.now()
    const conversationId = (payload.conversationId ?? '').trim()
    const targetName = (payload.targetName ?? '').trim()
    const rawText = payload.text ?? ''
    const reason = (payload.reason ?? '').trim()

    if (!rawText.trim() || rawText.length > 10_000 || (!conversationId && !targetName)) {
      return {
        status: 400,
        body: {
          ok: false,
          error: 'invalid_params',
          message: 'text 为必填非空字符串（上限 10000 字），且 conversationId 与 targetName 至少提供一个'
        }
      }
    }

    // 1) 紧急停止检查
    if (this.safetyPolicy.emergencyStop) {
      this.recordAudit({
        action: 'guardrail_blocked',
        summary: `受控主动发信被拦截：紧急停止已激活（target=${conversationId || targetName}）`,
        ...(conversationId ? { conversationId } : {})
      })
      this.broadcastState()
      return {
        status: 403,
        body: {
          ok: false,
          error: 'emergency_stop',
          message: '安全中心已开启紧急停止，禁止所有外发操作'
        }
      }
    }

    // 2) 仅在网关已记录会话中精确解析唯一目标
    const allSources = this.sourceStore.getAll()
    let matches: SourceRecord[] = []
    if (conversationId) {
      matches = allSources.filter((item) => item.conversationId === conversationId)
      if (targetName) {
        matches = matches.filter(
          (item) => item.chatName === targetName || item.senderName === targetName
        )
      }
    } else {
      matches = allSources.filter(
        (item) => item.chatName === targetName || item.senderName === targetName
      )
    }

    if (matches.length === 0) {
      return {
        status: 404,
        body: {
          ok: false,
          error: 'target_not_found',
          message: `未在网关已记录会话中找到目标「${conversationId || targetName}」，仅允许向已记录/已授权会话主动发信`
        }
      }
    }

    if (matches.length > 1) {
      return {
        status: 409,
        body: {
          ok: false,
          error: 'ambiguous_target',
          message: `匹配到 ${matches.length} 个同名会话，请改用精确 conversationId 指定唯一目标`,
          candidates: matches.map((item) => ({
            sourceKey: item.sourceKey,
            conversationId: item.conversationId,
            chatType: item.chatType,
            chatName: item.chatName,
            senderName: item.senderName
          }))
        }
      }
    }

    const source = matches[0]
    const last = source.messages.at(-1)
    if (!source.conversationId) {
      return {
        status: 400,
        body: {
          ok: false,
          error: 'invalid_target',
          message: '目标会话缺少有效 conversationId，无法发送'
        }
      }
    }

    // 3) 黑名单检查（复用安全策略黑名单，绝不向被拉黑目标外发）
    const blacklistSet = new Set(
      this.safetyPolicy.blacklist.map((entry) => entry.trim()).filter(Boolean)
    )
    const targetTokens = [
      source.conversationId,
      source.senderOpenDingTalkId,
      source.senderUserId ?? '',
      source.chatName,
      source.senderName
    ].filter(Boolean)
    if (targetTokens.some((tok) => blacklistSet.has(tok))) {
      this.recordAudit({
        action: 'guardrail_blocked',
        summary: `受控主动发信被拦截：目标「${source.chatName}」位于安全中心黑名单中`,
        conversationId: source.conversationId
      })
      this.broadcastState()
      return {
        status: 403,
        body: {
          ok: false,
          error: 'safety_blocked',
          message: `目标会话「${source.chatName}」位于安全中心黑名单中，已禁止外发`
        }
      }
    }

    // 4) 复用出站安全护栏（拦截本机路径、内网地址、密钥、代码块等）
    const guardrail = evaluateOutboundGuardrails(rawText, {
      blockCodeBlocks: this.settings.blockCodeBlocks
    })
    if (guardrail.blocked) {
      const blockReason = guardrail.reasons.join('；')
      this.log(`受控主动发信被护栏拦截（${source.chatName}）：${blockReason}`)
      this.recordAudit({
        action: 'guardrail_blocked',
        summary: `受控主动发信被护栏拦截（${source.chatName}）：${blockReason}`,
        conversationId: source.conversationId
      })
      this.broadcastState()
      return {
        status: 403,
        body: {
          ok: false,
          error: 'guardrail_blocked',
          message: `出站安全护栏拦截：${blockReason}`,
          reasons: guardrail.reasons
        }
      }
    }

    const finalText = guardrail.sanitizedText || rawText.trim()
    if (!finalText) {
      return {
        status: 400,
        body: { ok: false, error: 'empty_text', message: '过滤后发送正文为空' }
      }
    }

    // 5) 复用单会话限流器
    const rateCheck = this.rateLimiter.tryAcquire(
      source.conversationId,
      this.settings.rateLimitMaxPerMinute,
      now
    )
    if (!rateCheck.allowed) {
      const rateMsg = `触发单会话每分钟限流（上限 ${this.settings.rateLimitMaxPerMinute} 条/分钟）`
      this.log(`受控主动发信触发限流（${source.chatName}）：${rateMsg}`)
      this.recordAudit({
        action: 'guardrail_blocked',
        summary: `受控主动发信触发限流（${source.chatName}）：${rateMsg}`,
        conversationId: source.conversationId
      })
      this.broadcastState()
      return {
        status: 429,
        body: {
          ok: false,
          error: 'rate_limited',
          message: rateMsg
        }
      }
    }

    // 6) 解析引用消息（仅允许引用同一会话内已记录的历史消息）
    const quoteMsgId = (payload.quoteMessageId ?? '').trim()
    const quotedRecord = quoteMsgId
      ? source.messages.find((item) => item.messageId === quoteMsgId || item.id === quoteMsgId)
      : undefined
    if (quoteMsgId && !quotedRecord) {
      return {
        status: 400,
        body: {
          ok: false,
          error: 'quote_not_found',
          message: `未在会话「${source.chatName}」中找到指定的引用消息 ID：${quoteMsgId}`
        }
      }
    }

    // 7) 确定受控写通道并执行外发（演练会话仅走 dry_run）
    const policy = this.describePolicy(source, this.latestTarget(source))
    const writeMode: WriteMode =
      policy.manualMode === 'stream_webhook'
        ? writeModeFromPrimary(this.settings.writePrimaryMode)
        : policy.manualMode
    const isDryRun = Boolean(last?.dryRun)

    const sendStartedAt = this.adapter.now()
    const sendRes = isDryRun
      ? { ok: true as const, deliveredBy: 'dry_run' as const, sentMessageId: undefined as string | undefined }
      : await sendDingTalkReply(
          {
            conversationId: source.conversationId,
            eventType: last?.eventType ?? source.eventType,
            messageId: quotedRecord?.messageId ?? last?.messageId ?? `proactive-${now}`,
            senderOpenDingTalkId: last?.senderOpenDingTalkId ?? source.senderOpenDingTalkId,
            senderUserId: last?.senderUserId ?? source.senderUserId,
            text: finalText,
            writeMode,
            allowUserFallback: this.settings.allowUserFallback,
            aiTagOnUserFallback: this.settings.aiTagOnUserFallback,
            idempotencySeed: `proactive|${source.conversationId}|${now}|${finalText}`,
            ...(quotedRecord?.messageId && quotedRecord?.senderOpenDingTalkId
              ? {
                  quoteMessageId: quotedRecord.messageId,
                  quoteSenderOpenId: quotedRecord.senderOpenDingTalkId
                }
              : {})
          },
          this.getOutboundDeps()
        )
    const finishedAt = this.adapter.now()

    if (!sendRes.ok || !sendRes.deliveredBy) {
      const errMsg = sendRes.error ?? '受控主动发信失败'
      this.log(`受控主动发信失败（${source.chatName}）：${errMsg}`)
      this.recordAudit({
        action: 'system_error',
        summary: `受控主动发信失败（${source.chatName}）：${errMsg}`,
        conversationId: source.conversationId
      })
      this.broadcastState()
      return {
        status: 502,
        body: {
          ok: false,
          error: 'outbound_failed',
          message: errMsg
        }
      }
    }

    if (!isDryRun) {
      this.echoSuppressor.recordOutbound(source.conversationId, finalText, finishedAt)
    }

    if (last) {
      this.sourceStore.appendManual(source.sourceKey, last.id, {
        text: finalText,
        via: sendRes.deliveredBy,
        at: finishedAt,
        ...(sendRes.sentMessageId ? { sentMessageId: sendRes.sentMessageId } : {}),
        ...(quotedRecord?.messageId ? { quotedMessageId: quotedRecord.messageId } : {})
      })
    }

    const summaryText =
      `${isDryRun ? '[Dry-Run] ' : ''}受控主动发信已发送（${source.chatName}，通道：${sendRes.deliveredBy}` +
      `${reason ? `，原因：${reason}` : ''}）`
    this.log(`${summaryText} | sendMs=${Math.max(0, Math.round(finishedAt - sendStartedAt))}`)
    this.recordAudit({
      action: 'outbound_sent',
      summary: summaryText,
      conversationId: source.conversationId,
      detail: finalText.slice(0, 120)
    })
    this.broadcastState()

    return {
      status: 200,
      body: {
        ok: true,
        status: 'sent',
        sourceKey: source.sourceKey,
        conversationId: source.conversationId,
        chatName: source.chatName,
        deliveredBy: sendRes.deliveredBy,
        ...(sendRes.sentMessageId ? { sentMessageId: sendRes.sentMessageId } : {})
      }
    }
  }

  /**
   * 按草稿 ID 串行保护两端的人工发送，拒绝重复提交，异常后解除占用。
   *
   * @param draftId 草稿 ID。
   * @param editedText 可选的用户编辑后正文。
   * @param reviewKey 用户重新核对时看到的最新消息版本。
   * @returns 发送结果。
   */
  private async approveAndSendDraft(
    draftId: string,
    editedText?: string,
    reviewKey?: string
  ): Promise<{ ok: boolean; error?: string; deliveredBy?: DeliveredBy }> {
    const draft = this.drafts.find((item) => item.id === draftId)
    if (!draft) return { ok: false, error: '草稿不存在或已被处理' }

    if (draft.sourceKey && (this.merger.hasPending(draft.sourceKey) ||
        [...this.receiving].some(item => item.key === draft.sourceKey))) {
      return { ok: false, error: '正在接收新消息，请稍后核对会话再发送' }
    }
    /** 外发前按最新消息及当前时钟重新检查，拒绝过时确认。 */
    const review = draftReview(draft, this.sourceStore.get(draft.sourceKey ?? '') ?? undefined, this.settings.draftLifetimeMinutes, this.adapter.now())
    if (review.reviewKey && review.reviewKey !== reviewKey) {
      return { ok: false, error: review.reviewWarning + '，请核对最新上下文后重新确认' }
    }
    /** 保留旧客户端缺省正文的行为，显式空串不得回退到原稿。 */
    const rawText = (editedText ?? draft.replyText).trim()
    if (!rawText) return { ok: false, error: '回复正文不能为空' }

    if (this.sendingDrafts.has(draftId)) return { ok: false, error: '该草稿正在发送，请勿重复提交' }
    this.sendingDrafts.add(draftId)
    try {
      this.broadcastState()
      return await this.deliverDraft(draft, rawText)
    } finally {
      this.sendingDrafts.delete(draftId)
      this.broadcastState()
    }
  }

  /**
   * 使用已锁定的草稿目标发送并记录结果，演练只更新本地记录。
   * @param draft 已取得发送锁的待审草稿。
   * @param rawText 审核人确认的非空正文。
   * @returns 投递结果与实际通道，发送失败时保留草稿。
   */
  private async deliverDraft(
    draft: DraftItem,
    rawText: string
  ): Promise<{ ok: boolean; error?: string; deliveredBy?: DeliveredBy }> {
    const outboundStartAt = this.adapter.now()
    if (!draft.dryRun && this.settings.takeoverOnSelf) this.echoSuppressor.recordOutbound(draft.conversationId, rawText, outboundStartAt)
    /** 演练永远不调用出站命令。 */
    const sendRes = draft.dryRun
      ? { ok: true as const, deliveredBy: 'dry_run' as const }
      : await sendDingTalkReply(
          {
            conversationId: draft.conversationId,
            eventType: draft.eventType,
            text: rawText,
            messageId: draft.messageId,
            senderOpenDingTalkId: draft.senderOpenDingTalkId,
            senderUserId: draft.senderUserId,
            sessionWebhook: draft.sessionWebhook,
            sessionWebhookExpiredTime: draft.sessionWebhookExpiredTime,
            writeMode: draft.writeMode,
            allowUserFallback: this.settings.allowUserFallback,
            aiTagOnUserFallback: this.settings.aiTagOnUserFallback,
            idempotencySeed: `draft|${draft.id}|${rawText}`
          },
          this.getOutboundDeps()
        )
    const outboundFinishedAt = this.adapter.now()
    const outboundSendMs = Math.max(0, Math.round(outboundFinishedAt - outboundStartAt))

    if (!sendRes.ok) {
      this.log(`草稿发送失败（${draft.chatName}）：${sendRes.error ?? '未知错误'}`)
      this.recordAudit({
        action: 'system_error',
        summary: `草稿发送失败（${draft.chatName}）：${sendRes.error ?? '未知错误'}`,
        conversationId: draft.conversationId,
        botName: draft.botName
      })
      return { ok: false, error: sendRes.error }
    }

    const latency: ReplyLatencyMetrics = {
      gatewayInMs: draft.latency?.gatewayInMs ?? 0,
      botThinkMs: draft.latency?.botThinkMs ?? 0,
      outboundSendMs,
      totalMs: Math.max(
        0,
        Math.round(outboundFinishedAt - (draft.inboundReceivedAt ?? draft.createdAt))
      )
    }

    if (!draft.dryRun) {
      this.safetyController.recordManualIntervention(
        draft.sourceKey ||
          buildSourceKey({
            chatType: draft.eventType === 'direct' ? 'direct' : 'group',
            conversationId: draft.conversationId,
            senderOpenDingTalkId: draft.senderOpenDingTalkId
          })
      )
      this.echoSuppressor.recordOutbound(draft.conversationId, rawText, outboundFinishedAt)
    }
    this.rewrites.delete(draft.id)
    this.drafts = this.drafts.filter((item) => item.id !== draft.id)
    await this.orca.storage.set(STORAGE_KEYS.drafts, toJsonValue(this.drafts))

    const sourceKey =
      draft.sourceKey ||
      buildSourceKey({
        chatType: draft.eventType === 'direct' ? 'direct' : 'group',
        conversationId: draft.conversationId,
        senderOpenDingTalkId: draft.senderOpenDingTalkId
      })
    this.sourceStore.updateMessageStatus({
      sourceKey,
      messageId: draft.messageId,
      draftId: draft.id,
      sentReply: rawText,
      nextDraftId: null,
      status: 'manual_sent',
      deliveryState: 'sent',
      deliveredBy: sendRes.deliveredBy,
      ...('sentMessageId' in sendRes && sendRes.sentMessageId ? { sentMessageId: sendRes.sentMessageId } : {}),
      latency,
      updatedAt: outboundFinishedAt
    })
    this.sourceStore.syncPendingDraftCounts(this.drafts)

    // 记录 AI 原稿与人工最终发送正文的差异，供质量中心与概览采纳率分析
    if (!draft.dryRun && draft.replyText.trim()) {
      const changedRatio = computeEditChangeRatio(draft.replyText, rawText)
      this.qualityConfig = {
        ...this.qualityConfig,
        editHistory: [
          {
            id: `ed-${randomBytes(4).toString('hex')}`,
            sourceKey,
            messageId: draft.messageId,
            draftId: draft.id,
            chatName: draft.chatName,
            botName: draft.botName,
            originalText: draft.replyText,
            finalText: rawText,
            changedRatio,
            at: outboundFinishedAt
          },
          ...this.qualityConfig.editHistory
        ].slice(0, MAX_EDIT_RECORDS)
      }
      void this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    }

    this.log(
      `${draft.dryRun ? '[Dry-Run] ' : ''}Bot「${draft.botName}」人工放行草稿（deliveredBy=${sendRes.deliveredBy}, conv=${draft.conversationId}, gatewayInMs=${latency.gatewayInMs}, botThinkMs=${latency.botThinkMs}, outboundSendMs=${latency.outboundSendMs}, totalMs=${latency.totalMs}）`
    )
    this.recordAudit({
      action: 'outbound_sent',
      summary: draft.dryRun
        ? `[Dry-Run] 人工审核放行演练草稿（未外发钉钉）${draft.chatName} / ${draft.senderName}（通道：dry_run）`
        : `已人工审核发送至 ${draft.chatName} / ${draft.senderName}（通道：${sendRes.deliveredBy}）`,
      conversationId: draft.conversationId,
      botName: draft.botName,
      deliveredBy: sendRes.deliveredBy,
      latency,
      detail: formatLatencySummary(latency)
    })
    return { ok: true, deliveredBy: sendRes.deliveredBy }
  }

  /**
   * 构造出站执行器所需的底层依赖集合。
   *
   * @returns OutboundExecutorDeps 对象。
   */
  private getOutboundDeps() {
    return {
      dwsBin: this.adapter.resolveDwsBin(),
      dwsProfile: this.channelConfig.dwsProfile,
      robotCode: this.robotCode,
      clientId: this.clientId,
      clientSecret: this.clientSecret,
      fetchImpl: this.adapter.fetchImpl,
      execRunner: this.adapter.execRunner,
      now: () => this.adapter.now()
    }
  }

  /**
   * 记录一条审计日志并异步持久化到 orca.storage。
   *
   * @param entry 审计日志内容（不含 id 和时间戳）。
   */
  private recordAudit(entry: Omit<AuditLogEntry, 'id' | 'at'>): void {
    const log: AuditLogEntry = toStrictJson<AuditLogEntry>({
      id: `aud-${randomBytes(4).toString('hex')}`,
      at: this.adapter.now(),
      ...entry
    })
    this.auditLogs = [log, ...this.auditLogs].slice(0, MAX_AUDIT_LOGS)
    void this.orca.storage.set(STORAGE_KEYS.auditLogs, toJsonValue(this.auditLogs))
  }

  /**
   * 持久化终端审批列表与序号计数器。
   */
  private async persistDecisions(): Promise<void> {
    await Promise.all([
      this.orca.storage.set(
        STORAGE_KEYS.decisions,
        toJsonValue(this.decisionRelay.getDecisions())
      ),
      this.orca.storage.set(STORAGE_KEYS.decisionSeq, this.decisionRelay.getNextSequence())
    ])
  }

  /**
   * 聚合 dws 与 Stream 各通道状态为整体运行状态。
   *
   * @param dwsMap 各 dws 通道状态映射。
   * @returns 聚合后的整体状态。
   */
  private computeOverallTransportState(
    dwsMap: Record<string, TransportState>
  ): TransportState {
    if (!this.settings.listeningEnabled) return 'stopped'
    const states: TransportState[] = Object.values(dwsMap)
    if (this.channelConfig.readMode !== 'dws_only') {
      states.push(this.streamState)
    }
    if (states.length === 0) return 'stopped'
    if (states.some((s) => s === 'connected')) {
      return states.some((s) => s === 'error' || s === 'degraded') ? 'degraded' : 'connected'
    }
    if (states.some((s) => s === 'connecting')) return 'connecting'
    if (states.some((s) => s === 'degraded')) return 'degraded'
    if (states.some((s) => s === 'error')) return 'error'
    return 'stopped'
  }

  /**
   * 展示全局监听、自动回复及待办状态，点击只打开收发台。
   */
  private async updateStatusBar(): Promise<void> {
    const snap = this.getSnapshot()
    const draftCount = snap.drafts.length
    const decisionCount = this.decisionRelay.getPendingCount()

    const stateLabel: Record<TransportState, string> = {
      stopped: '已暂停',
      connecting: '连接中',
      connected: '监听中',
      degraded: '重连中',
      error: '异常'
    }
    const toneMap: Record<TransportState, 'neutral' | 'accent' | 'success' | 'warning' | 'danger'> = {
      stopped: 'neutral',
      connecting: 'accent',
      connected: 'success',
      degraded: 'warning',
      error: 'danger'
    }

    /** 直接展示总闸状态，避免把监听中误读为允许自动外发。 */
    const parts = [`钉钉 ${stateLabel[snap.transport.overall]}`, snap.settings.autoReplyMasterSwitch ? '自动回复开' : '自动回复关']
    if (draftCount > 0) parts.push(`待审 ${draftCount}`)
    if (decisionCount > 0) parts.push(`审批 ${decisionCount}`)

    const tone =
      decisionCount > 0 || draftCount > 0
        ? snap.transport.overall === 'error'
          ? 'danger'
          : 'warning'
        : toneMap[snap.transport.overall]

    try {
      await this.orca.host.call('statusBar.update', {
        id: 'dingtalk-gateway-status',
        text: parts.join(' · '),
        icon: 'bot',
        tone,
        tooltip: `钉钉网关（${stateLabel[snap.transport.overall]}｜自动回复：${snap.settings.autoReplyMasterSwitch ? '开' : '关'}｜点击打开网页版）`
      })
    } catch {
      // 忽略宿主尚未就绪时的状态栏更新错误
    }
  }

  /**
   * 更新自动回复安全中心策略并持久化。
   *
   * @param patch 部分或完整的安全策略补丁。
   */
  private async updateSafetyPolicy(patch: Record<string, unknown>): Promise<void> {
    const next = normalizeSafetyPolicy(patch, this.safetyPolicy)
    const turnedOnEmergency = next.emergencyStop && !this.safetyPolicy.emergencyStop
    await this.recordConfigBackup('更新自动回复安全策略')
    this.safetyPolicy = next
    await this.orca.storage.set(STORAGE_KEYS.safetyPolicy, toJsonValue(this.safetyPolicy))
    if (turnedOnEmergency) {
      await this.safetyController.cancelAllScheduled()
    }
    this.recordAudit({
      action: 'inbound_routed',
      summary: `已更新安全策略（紧急停止=${next.emergencyStop ? '开' : '关'}，白名单=${next.whitelistMode ? '开' : '关'}，敏感词=${next.sensitiveCheckEnabled ? '开' : '关'}）`
    })
    this.broadcastState()
  }

  /**
   * 开关一键紧急停止总闸；开启时立即撤销全部倒计时中的自动发送任务。
   *
   * @param enabled 目标紧急停止状态。
   */
  private async setEmergencyStop(enabled: boolean): Promise<void> {
    this.safetyPolicy = { ...this.safetyPolicy, emergencyStop: enabled }
    await this.orca.storage.set(STORAGE_KEYS.safetyPolicy, toJsonValue(this.safetyPolicy))
    if (enabled) {
      const canceled = await this.safetyController.cancelAllScheduled()
      this.recordAudit({
        action: 'guardrail_blocked',
        summary: `已开启紧急停止，暂停全部自动外发${canceled > 0 ? `并撤销 ${canceled} 条倒计时任务` : ''}`
      })
    } else {
      this.recordAudit({
        action: 'inbound_routed',
        summary: '已解除紧急停止，恢复按规则与安全策略运行'
      })
    }
    this.broadcastState()
  }

  /**
   * 更新全局回复风格预设与自定义风格提示词。
   *
   * @param body 包含 replyStyle 与 customStylePrompt 的载荷。
   */
  private async updateReplyStyle(body: Record<string, unknown>): Promise<void> {
    this.qualityConfig = normalizeQualityConfig({
      ...this.qualityConfig,
      replyStyle: body.replyStyle ?? this.qualityConfig.replyStyle,
      customStylePrompt:
        typeof body.customStylePrompt === 'string'
          ? body.customStylePrompt
          : this.qualityConfig.customStylePrompt
    })
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 新增或更新一条常用回复话术。
   *
   * @param body 话术载荷。
   */
  private async saveCannedReply(body: Record<string, unknown>): Promise<void> {
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!content) throw new Error('话术正文不能为空')
    const id =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim()
        : `canned-${randomBytes(4).toString('hex')}`
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : content.slice(0, 20)
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10)
      : typeof body.tags === 'string'
        ? body.tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean).slice(0, 10)
        : []
    const item = { id, title, content: content.slice(0, 2000), tags, updatedAt: this.adapter.now() }
    const list = this.qualityConfig.cannedReplies.filter((x) => x.id !== id)
    this.qualityConfig = { ...this.qualityConfig, cannedReplies: [item, ...list].slice(0, 200) }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 删除指定 ID 的常用回复话术。
   *
   * @param id 话术 ID。
   */
  private async deleteCannedReply(id: string): Promise<void> {
    if (!id) return
    this.qualityConfig = {
      ...this.qualityConfig,
      cannedReplies: this.qualityConfig.cannedReplies.filter((x) => x.id !== id)
    }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 新增或更新一条知识库条目。
   *
   * @param body 知识库条目载荷。
   */
  private async saveKnowledgeEntry(body: Record<string, unknown>): Promise<void> {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!title || !content) throw new Error('知识标题与正文均不能为空')
    const id =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim()
        : `kb-${randomBytes(4).toString('hex')}`
    const category =
      typeof body.category === 'string' && body.category.trim()
        ? body.category.trim().slice(0, 40)
        : '常见问题'
    const keywords = Array.isArray(body.keywords)
      ? body.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 30)
      : typeof body.keywords === 'string'
        ? body.keywords.split(/[,，、\n]/).map((k) => k.trim()).filter(Boolean).slice(0, 30)
        : []
    const entry = {
      id,
      title: title.slice(0, 100),
      category,
      keywords,
      content: content.slice(0, 3000),
      enabled: body.enabled !== false,
      updatedAt: this.adapter.now()
    }
    const list = this.qualityConfig.knowledgeBase.filter((x) => x.id !== id)
    this.qualityConfig = { ...this.qualityConfig, knowledgeBase: [entry, ...list].slice(0, 200) }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 删除指定 ID 的知识库条目。
   *
   * @param id 知识条目 ID。
   */
  private async deleteKnowledgeEntry(id: string): Promise<void> {
    if (!id) return
    this.qualityConfig = {
      ...this.qualityConfig,
      knowledgeBase: this.qualityConfig.knowledgeBase.filter((x) => x.id !== id)
    }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 保存联系人/会话备注、背景提示、标签与分组档案。
   *
   * @param body 联系人档案载荷。
   */
  private async saveContactProfile(body: Record<string, unknown>): Promise<void> {
    const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
    if (!sourceKey) throw new Error('缺少 sourceKey')
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
      : typeof body.tags === 'string'
        ? body.tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean).slice(0, 20)
        : []
    const profile = {
      sourceKey,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '',
      background: typeof body.background === 'string' ? body.background.trim().slice(0, 800) : '',
      tags,
      group: typeof body.group === 'string' ? body.group.trim().slice(0, 60) : '',
      updatedAt: this.adapter.now()
    }
    this.qualityConfig = {
      ...this.qualityConfig,
      contactProfiles: { ...this.qualityConfig.contactProfiles, [sourceKey]: profile }
    }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 记录用户对单条 AI 回复的点赞或点踩评价。
   *
   * @param body 评价载荷（sourceKey / messageId / rating / comment）。
   */
  private async recordReplyFeedback(body: Record<string, unknown>): Promise<void> {
    const sourceKey = typeof body.sourceKey === 'string' ? body.sourceKey.trim() : ''
    const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : ''
    const rating: 'up' | 'down' | null =
      body.rating === 'down' ? 'down' : body.rating === 'up' ? 'up' : null
    if (!sourceKey || !messageId || !rating) throw new Error('缺少有效的评价参数')
    const source = this.sourceStore.get(sourceKey)
    const msg = source?.messages.find((m) => m.messageId === messageId || m.id === messageId)
    const botName = msg?.botName ?? (typeof body.botName === 'string' ? body.botName : '')
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 300) : undefined
    this.sourceStore.setMessageFeedback(sourceKey, messageId, rating)
    const filtered = this.qualityConfig.feedbacks.filter(
      (f) => !(f.sourceKey === sourceKey && f.messageId === messageId)
    )
    this.qualityConfig = {
      ...this.qualityConfig,
      feedbacks: [
        {
          id: `fb-${randomBytes(4).toString('hex')}`,
          sourceKey,
          messageId,
          botName,
          rating,
          ...(comment ? { comment } : {}),
          at: this.adapter.now()
        },
        ...filtered
      ].slice(0, MAX_FEEDBACK_RECORDS)
    }
    await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    this.broadcastState()
  }

  /**
   * 跨端同步未发送草稿的编辑正文（Orca 侧栏与消息中心共享）。
   *
   * @param draftId 草稿 ID。
   * @param text 当前编辑中的草稿正文。
   */
  private async syncDraftEdit(draftId: string, text: string): Promise<void> {
    const draft = this.drafts.find((item) => item.id === draftId)
    if (!draft) return
    draft.editedText = text
    draft.editedAt = this.adapter.now()
    await this.orca.storage.set(STORAGE_KEYS.drafts, toJsonValue(this.drafts))
    this.broadcastState()
  }

  /**
   * 更新历史消息与存储保留策略并立即应用裁剪。
   *
   * @param patch 存储策略补丁。
   * @returns 裁剪掉的历史消息条数。
   */
  private async updateStoragePolicy(patch: Record<string, unknown>): Promise<number> {
    this.storagePolicy = normalizeStoragePolicy(patch, this.storagePolicy)
    await this.orca.storage.set(STORAGE_KEYS.storagePolicy, toJsonValue(this.storagePolicy))
    const removed = this.sourceStore.applyStoragePolicy(this.storagePolicy, this.adapter.now())
    this.recordAudit({
      action: 'inbound_routed',
      summary: `已更新存储策略（来源上限=${this.storagePolicy.maxSources}，单会话上限=${this.storagePolicy.maxMessagesPerSource}，保留天数=${this.storagePolicy.retentionDays}）`
    })
    this.broadcastState()
    return removed
  }

  /**
   * 构造脱敏的配置导出/备份对象（严格不包含任何明文密钥或鉴权令牌）。
   *
   * @returns `ExportedGatewayConfig`。
   */
  private buildExportedConfig(): ExportedGatewayConfig {
    return {
      formatVersion: 1,
      exportedAt: this.adapter.now(),
      settings: { ...this.settings },
      channelConfig: {
        ...this.channelConfig,
        approverOpenDingTalkIds: [...this.channelConfig.approverOpenDingTalkIds]
      },
      bindings: this.bindings.map((b) => ({
        ...b,
        allowedConversations: [...b.allowedConversations],
        allowedSenders: [...b.allowedSenders]
      })),
      safetyPolicy: {
        ...this.safetyPolicy,
        whitelist: [...this.safetyPolicy.whitelist],
        blacklist: [...this.safetyPolicy.blacklist],
        workDays: [...this.safetyPolicy.workDays],
        holidays: [...this.safetyPolicy.holidays],
        sensitiveKeywords: [...this.safetyPolicy.sensitiveKeywords]
      },
      qualityConfig: normalizeQualityConfig(this.qualityConfig),
      storagePolicy: { ...this.storagePolicy }
    }
  }

  /**
   * 创建并持久化一份自动配置快照备份（用于配置恢复与路由规则历史回滚）。
   *
   * @param reason 触发备份的原因说明。
   */
  private async recordConfigBackup(reason: string): Promise<void> {
    const backup = createConfigBackup(reason, this.buildExportedConfig(), this.adapter.now())
    this.configBackups = [backup, ...this.configBackups].slice(0, MAX_CONFIG_BACKUPS)
    await this.orca.storage.set(STORAGE_KEYS.configBackups, toJsonValue(this.configBackups))
  }

  /**
   * 从指定备份 ID 恢复完整配置或仅回滚路由规则。
   *
   * @param backupId 目标备份 ID。
   * @param rulesOnly 为 true 时仅回滚路由规则，不改动其他设置。
   */
  private async restoreConfigBackup(backupId: string, rulesOnly = false): Promise<void> {
    const target = this.configBackups.find((b) => b.id === backupId)
    if (!target) throw new Error('未找到指定的配置备份')
    await this.recordConfigBackup(rulesOnly ? `回滚路由规则前自动备份` : `恢复备份 ${backupId} 前自动备份`)
    if (rulesOnly) {
      const nextRules = Array.isArray(target.data.bindings)
        ? target.data.bindings.map((r) => parseRule(r))
        : []
      this.bindings = nextRules
      await this.orca.storage.set(STORAGE_KEYS.bindings, toJsonValue(this.bindings))
      if (this.settings.listeningEnabled) await this.reconcileTransports()
      this.recordAudit({
        action: 'inbound_routed',
        summary: `已回滚路由规则至备份 ${backupId}（共 ${nextRules.length} 条）`
      })
      this.broadcastState()
      return
    }
    await this.importGatewayConfig(target.data, false)
  }

  /**
   * 校验并导入脱敏配置快照（导入前自动创建回滚点）。
   *
   * @param raw 外部导入的 JSON 对象。
   * @param autoBackup 是否在导入前自动创建备份。
   */
  private async importGatewayConfig(raw: unknown, autoBackup = true): Promise<void> {
    if (!isRecord(raw)) throw new Error('导入的配置内容必须为 JSON 对象')
    if (autoBackup) {
      await this.recordConfigBackup('导入配置前自动备份')
    }
    if (isRecord(raw.channelConfig)) {
      this.channelConfig = normalizeChannelConfig(toJsonValue(raw.channelConfig))
      await this.orca.storage.set(STORAGE_KEYS.channelConfig, toJsonValue(this.channelConfig))
    }
    if (Array.isArray(raw.bindings)) {
      this.bindings = raw.bindings.map((r) => parseRule(r))
      await this.orca.storage.set(STORAGE_KEYS.bindings, toJsonValue(this.bindings))
    }
    if (isRecord(raw.safetyPolicy)) {
      this.safetyPolicy = normalizeSafetyPolicy(raw.safetyPolicy)
      await this.orca.storage.set(STORAGE_KEYS.safetyPolicy, toJsonValue(this.safetyPolicy))
    }
    if (isRecord(raw.qualityConfig)) {
      this.qualityConfig = normalizeQualityConfig(raw.qualityConfig)
      await this.orca.storage.set(STORAGE_KEYS.qualityConfig, toJsonValue(this.qualityConfig))
    }
    if (isRecord(raw.storagePolicy)) {
      this.storagePolicy = normalizeStoragePolicy(raw.storagePolicy)
      await this.orca.storage.set(STORAGE_KEYS.storagePolicy, toJsonValue(this.storagePolicy))
      this.sourceStore.applyStoragePolicy(this.storagePolicy, this.adapter.now())
    }
    if (isRecord(raw.settings)) {
      await this.applySettingsPatch(raw.settings as Partial<GatewaySettings>)
    } else {
      if (this.settings.listeningEnabled) await this.reconcileTransports()
      this.broadcastState()
    }
    this.recordAudit({
      action: 'inbound_routed',
      summary: `已导入并应用配置快照（路由规则 ${this.bindings.length} 条）`
    })
  }

  /**
   * 同步更新状态栏、向全部打开的侧边栏面板推送最新快照，并向所有 SSE 大屏收发台客户端广播实时更新。
   */
  private broadcastState(): void {
    this.scheduleDeadline()
    void this.updateStatusBar()
    if (this.disposed) return

    const snap = toStrictJson(this.getSnapshot())
    try {
      // 超过面板事件上限时只通知拉取，完整内容仍通过请求和 SSE 返回。
      if (new TextEncoder().encode(JSON.stringify(snap)).length > 250 * 1024) {
        this.orca.panels.post('gateway.snapshotChanged', null)
      } else {
        this.orca.panels.post('gateway.snapshot', snap)
      }
    } catch {
      // 忽略面板关闭时的推送错误
    }
    try {
      this.loopbackServer?.broadcastSse('snapshot', {
        snapshot: snap,
        orcaBots: this.cachedOrcaBots,
        dingtalkBots: this.cachedDingTalkBots
      })
    } catch {
      // 忽略 SSE 广播异常
    }
  }
}

/**
 * Orca Worker 默认激活入口。
 *
 * @param orca Orca 宿主传入的 Worker API。
 */
export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (activeRuntime) {
    await activeRuntime.dispose()
    activeRuntime = null
  }
  const runtime = new DingTalkGatewayRuntime(orca, currentAdapter)
  activeRuntime = runtime
  await runtime.start()
}

/**
 * Orca Worker 停机清理入口。
 */
export async function deactivate(): Promise<void> {
  if (!activeRuntime) return
  const runtime = activeRuntime
  activeRuntime = null
  await runtime.dispose()
}
