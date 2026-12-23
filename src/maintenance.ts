/**
 * 配置备份、导入导出、存储与缓存清理及一键脱敏诊断模块。
 * 绝不导出任何明文密钥或鉴权令牌；诊断报告自动脱敏本机路径与敏感标识。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BotMcpStatus,
  ConfigBackupSummary,
  DiagnosticCheckItem,
  DiagnosticReport,
  GatewayChannelConfig,
  GatewaySettings,
  QualityConfig,
  RoutingBinding,
  SafetyPolicyConfig,
  SafetyRuntimeState,
  SourceRecord,
  StoragePolicyConfig,
  TransportStatus
} from './protocol'

/** 默认存储与历史保留策略。 */
export const DEFAULT_STORAGE_POLICY: StoragePolicyConfig = {
  maxSources: 200,
  maxMessagesPerSource: 50,
  retentionDays: 0
}

/** 最多保留的配置自动备份份数。 */
export const MAX_CONFIG_BACKUPS = 20

/** 完整的脱敏配置导出/备份载荷（绝不包含任何明文密钥）。 */
export interface ExportedGatewayConfig {
  /** 导出格式版本。 */
  readonly formatVersion: 1
  /** 导出时间戳。 */
  readonly exportedAt: number
  /** 插件基础设置。 */
  readonly settings: Partial<GatewaySettings>
  /** 通道与审批配置。 */
  readonly channelConfig: GatewayChannelConfig
  /** 路由规则列表。 */
  readonly bindings: RoutingBinding[]
  /** 安全中心策略。 */
  readonly safetyPolicy: SafetyPolicyConfig
  /** 回复质量与知识库配置（仅导出配置项，不含隐私历史评价也可按需保留）。 */
  readonly qualityConfig: QualityConfig
  /** 历史与缓存存储策略。 */
  readonly storagePolicy: StoragePolicyConfig
}

/** 持久化在 orca.storage 中的单条配置快照备份记录。 */
export interface ConfigBackupRecord {
  /** 备份唯一 ID。 */
  readonly id: string
  /** 创建时间戳（毫秒）。 */
  readonly createdAt: number
  /** 触发原因（如「修改路由规则」「手动备份」）。 */
  readonly reason: string
  /** 完整脱敏配置载荷。 */
  readonly data: ExportedGatewayConfig
}

/**
 * 归一化历史存储与保留策略配置。
 *
 * @param raw 原始输入对象。
 * @param base 基础配置。
 * @returns 钳制到合法范围的 `StoragePolicyConfig`。
 */
export function normalizeStoragePolicy(
  raw: unknown,
  base: StoragePolicyConfig = DEFAULT_STORAGE_POLICY
): StoragePolicyConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const clamp = (v: unknown, fb: number, min: number, max: number) => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fb
  }
  return {
    maxSources: clamp(input.maxSources, base.maxSources, 50, 500),
    maxMessagesPerSource: clamp(input.maxMessagesPerSource, base.maxMessagesPerSource, 20, 200),
    retentionDays: clamp(input.retentionDays, base.retentionDays, 0, 365)
  }
}

/**
 * 创建一条新的配置快照备份记录。
 *
 * @param reason 触发原因。
 * @param data 当前完整脱敏配置。
 * @param now 当前时间戳。
 * @returns `ConfigBackupRecord`。
 */
export function createConfigBackup(
  reason: string,
  data: ExportedGatewayConfig,
  now = Date.now()
): ConfigBackupRecord {
  return {
    id: `bak-${randomBytes(4).toString('hex')}`,
    createdAt: now,
    reason: reason.trim().slice(0, 80) || '配置变更自动备份',
    data
  }
}

/**
 * 将完整备份列表转换为轻量级摘要列表（供快照推送，减少传输体积）。
 *
 * @param backups 完整备份列表。
 * @returns 摘要列表。
 */
export function summarizeConfigBackups(
  backups: readonly ConfigBackupRecord[]
): ConfigBackupSummary[] {
  return backups.map((b) => ({
    id: b.id,
    createdAt: b.createdAt,
    reason: b.reason,
    bindingsCount: Array.isArray(b.data.bindings) ? b.data.bindings.length : 0
  }))
}

/**
 * 统计本地媒体缓存目录的文件数量与总字节数。
 *
 * @param mediaDir 媒体目录绝对路径。
 * @returns 文件数与总字节数。
 */
export function inspectMediaCache(mediaDir: string): {
  readonly filesCount: number
  readonly totalBytes: number
} {
  if (!mediaDir || !existsSync(mediaDir)) {
    return { filesCount: 0, totalBytes: 0 }
  }
  let filesCount = 0
  let totalBytes = 0
  try {
    for (const name of readdirSync(mediaDir)) {
      const fullPath = join(mediaDir, name)
      try {
        const st = statSync(fullPath)
        if (st.isFile()) {
          filesCount += 1
          totalBytes += st.size
        }
      } catch {
        // 忽略单个文件 stat 异常
      }
    }
  } catch {
    // 忽略目录读取异常
  }
  return { filesCount, totalBytes }
}

/**
 * 清理本地媒体缓存目录中超过指定天数的文件（olderThanDays = 0 表示清理全部缓存文件）。
 *
 * @param mediaDir 媒体目录绝对路径。
 * @param olderThanDays 仅清理早于此天数的文件；为 0 时清理全部。
 * @param now 当前毫秒时间戳。
 * @returns 已删除文件数与释放字节数。
 */
export function cleanupMediaCache(
  mediaDir: string,
  olderThanDays = 0,
  now = Date.now()
): { readonly deletedCount: number; readonly freedBytes: number } {
  if (!mediaDir || !existsSync(mediaDir)) {
    return { deletedCount: 0, freedBytes: 0 }
  }
  const cutoff = olderThanDays > 0 ? now - olderThanDays * 86_400_000 : Number.POSITIVE_INFINITY
  let deletedCount = 0
  let freedBytes = 0
  try {
    for (const name of readdirSync(mediaDir)) {
      const fullPath = join(mediaDir, name)
      try {
        const st = statSync(fullPath)
        if (!st.isFile()) continue
        if (olderThanDays === 0 || st.mtimeMs < cutoff) {
          unlinkSync(fullPath)
          deletedCount += 1
          freedBytes += st.size
        }
      } catch {
        // 忽略单个文件删除失败
      }
    }
  } catch {
    // 忽略目录读取异常
  }
  return { deletedCount, freedBytes }
}

/**
 * 对本机路径做脱敏替换，确保诊断报告不含用户主目录名或私密路径。
 *
 * @param text 原始字符串。
 * @returns 脱敏后字符串。
 */
function redactLocalPaths(text: string): string {
  return text
    .replace(/\/Users\/[^/\s]+/g, '/Users/<user>')
    .replace(/\/home\/[^/\s]+/g, '/home/<user>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<user>')
}

/**
 * 生成一键系统诊断与脱敏诊断报告。
 *
 * @param params 运行态诊断上下文。
 * @returns 脱敏后的 `DiagnosticReport`。
 */
export function buildDiagnosticReport(params: {
  readonly version: string
  readonly settings: GatewaySettings
  readonly transport: TransportStatus
  readonly nodePath: string
  readonly hasSelfIdentity: boolean
  readonly botMcpStatus: Record<string, BotMcpStatus>
  readonly safetyPolicy: SafetyPolicyConfig
  readonly safetyRuntime: SafetyRuntimeState
  readonly sources: readonly SourceRecord[]
  readonly mediaDir: string
  readonly now?: number
}): DiagnosticReport {
  const now = params.now ?? Date.now()
  const checks: DiagnosticCheckItem[] = []

  checks.push({
    key: 'loopback',
    label: '本地回环控制台',
    status: params.transport.loopbackPort ? 'ok' : 'error',
    detail: params.transport.loopbackPort
      ? `正常监听 127.0.0.1:${params.transport.loopbackPort}`
      : '回环服务未启动'
  })

  const dwsEntries = Object.entries(params.transport.dwsChannels)
  const connectedCount = dwsEntries.filter(([, s]) => s === 'connected').length
  checks.push({
    key: 'inbound',
    label: '钉钉入站监听',
    status: !params.settings.listeningEnabled
      ? 'warn'
      : params.transport.overall === 'connected'
        ? 'ok'
        : params.transport.overall === 'error'
          ? 'error'
          : 'warn',
    detail: !params.settings.listeningEnabled
      ? '入站监听当前处于暂停状态'
      : `整体状态=${params.transport.overall}（dws 已连接 ${connectedCount}/${dwsEntries.length}）`
  })

  checks.push({
    key: 'self_identity',
    label: '本人身份防自循环',
    status: params.hasSelfIdentity ? 'ok' : 'warn',
    detail: params.hasSelfIdentity
      ? '已识别本机登录身份，可自动过滤自身消息'
      : '尚未识别本机登录身份，请检查 dws 登录状态'
  })

  const defaultBotMcp = params.botMcpStatus[params.settings.defaultBotName]
  checks.push({
    key: 'default_bot_mcp',
    label: `默认助理 MCP（${params.settings.defaultBotName}）`,
    status: defaultBotMcp?.mounted ? 'ok' : 'warn',
    detail: defaultBotMcp?.mounted
      ? '已挂载 dingtalk-gateway MCP 工具'
      : defaultBotMcp?.error ?? '未检测到挂载状态，请在助理页执行检测或一键挂载'
  })

  checks.push({
    key: 'node_runtime',
    label: '独立 Node 运行时',
    status: params.nodePath && !params.nodePath.includes('Orca Helper') ? 'ok' : 'warn',
    detail: redactLocalPaths(params.nodePath || '未检测到有效 Node 路径')
  })

  checks.push({
    key: 'safety',
    label: '自动回复安全中心',
    status:
      params.safetyPolicy.emergencyStop || params.safetyRuntime.degraded ? 'warn' : 'ok',
    detail: params.safetyPolicy.emergencyStop
      ? '紧急停止已开启（仅生成草稿）'
      : params.safetyRuntime.degraded
        ? `处于异常降级状态：${params.safetyRuntime.degradedReason ?? '未知'}`
        : `自动回复总开关=${params.settings.autoReplyMasterSwitch ? '开' : '关'}，白名单模式=${params.safetyPolicy.whitelistMode ? '开' : '关'}，敏感词保护=${params.safetyPolicy.sensitiveCheckEnabled ? '开' : '关'}`
  })

  const mediaStats = inspectMediaCache(params.mediaDir)
  const messagesCount = params.sources.reduce((sum, s) => sum + s.messages.length, 0)

  const lines = [
    `=== Orca 钉钉网关脱敏诊断报告 (v${params.version}) ===`,
    `生成时间: ${new Date(now).toISOString()}`,
    `存储概览: 来源 ${params.sources.length} 个 / 历史消息 ${messagesCount} 条 / 媒体缓存 ${mediaStats.filesCount} 个 (${(mediaStats.totalBytes / 1024).toFixed(1)} KB)`,
    '',
    '检查明细:'
  ]
  for (const item of checks) {
    const tag = item.status === 'ok' ? '[OK]' : item.status === 'warn' ? '[WARN]' : '[ERR]'
    lines.push(`${tag} ${item.label}: ${item.detail}`)
  }

  return {
    generatedAt: now,
    version: params.version,
    checks,
    storage: {
      sourcesCount: params.sources.length,
      messagesCount,
      mediaFilesCount: mediaStats.filesCount,
      mediaBytes: mediaStats.totalBytes
    },
    summaryText: lines.join('\n')
  }
}
