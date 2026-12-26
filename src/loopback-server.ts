/**
 * 本地受控回环 HTTP 网关与本机大屏收发台服务（仅绑定 127.0.0.1）。
 * 安全边界：
 * 1) 仅绑定 127.0.0.1；校验所有请求的 Host 头严格匹配 ^127\.0\.0\.1(:\d+)?$（防 DNS Rebinding）；
 * 2) 区分 uiToken（浏览器会话）与 authToken（MCP 工具 Bearer），以 0600 写入 ~/.orca/dingtalk-gateway/runtime.json；
 * 3) GET /auth?token=<uiToken> 校验通过后签发 HttpOnly; SameSite=Strict; Path=/ Cookie 并 302 重定向到 /；
 * 4) 所有 /api/* 接口强制校验会话 Cookie，写请求（POST/PUT/PATCH/DELETE）额外校验同源 Origin / Referer；
 * 5) /mcp/* 与 /v1/* 接口严格校验 Bearer authToken；
 * 6) GET /api/media/:filename 严格校验单层安全文件名，严防路径穿越。
 */
import { pipeline } from 'node:stream/promises'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getDefaultMediaDir, getMediaMimeType, resolveSafeMediaFilePath } from './media'
import { renderWebConsoleHtml } from './web-console'

/** runtime.json 持久化结构（同时保存 MCP authToken 与浏览器 uiToken）。 */
export interface GatewayRuntimeFile {
  /** 回环 HTTP 服务监听端口。 */
  readonly port: number
  /** MCP 工具专用随机 Bearer 鉴权令牌。 */
  readonly authToken: string
  /** 本机大屏收发台专用一次性入口鉴权令牌。 */
  readonly uiToken: string
  /** 拥有该运行态文件的 Worker 进程 PID。 */
  readonly pid: number
  /** 最近更新时间戳（毫秒）。 */
  readonly updatedAt: number
}

/** 提交回复接口的请求载荷。 */
export interface SubmitReplyPayload {
  /** 一次性 replyToken。 */
  readonly replyToken: string
  /** 回复正文。 */
  readonly text: string
  /** 置信度（0~1）。 */
  readonly confidence: number
  /** 可选回复摘要。 */
  readonly summary?: string
}

/** 跳过回复接口的请求载荷。 */
export interface SkipReplyPayload {
  /** 一次性 replyToken。 */
  readonly replyToken: string
  /** 跳过原因。 */
  readonly reason: string
}

/** 受控主动发信/补发接口的请求载荷。 */
export interface ProactiveReplyPayload {
  /** 目标钉钉会话 ID（优先精确匹配；与 targetName 至少提供一个）。 */
  readonly conversationId?: string
  /** 目标联系人或群聊名称（仅精确匹配网关已记录会话）。 */
  readonly targetName?: string
  /** 拟发送正文。 */
  readonly text: string
  /** 可选的主人授权说明或补发原因。 */
  readonly reason?: string
  /** 可选的同会话历史消息 ID（用于引用回复）。 */
  readonly quoteMessageId?: string
}

/** 回环接口响应结构。 */
export interface LoopbackActionResponse {
  /** HTTP 状态码。 */
  readonly status: number
  /** JSON 响应体。 */
  readonly body: Record<string, unknown>
}

/** 回环服务 MCP 与 Web Console API 业务回调处理接口。 */
export interface LoopbackGatewayHandlers {
  /** 处理 Bot 提交回复（Bearer authToken）。 */
  onSubmitReply(payload: SubmitReplyPayload): Promise<LoopbackActionResponse>
  /** 处理 Bot 主动跳过回复（Bearer authToken）。 */
  onSkipReply(payload: SkipReplyPayload): Promise<LoopbackActionResponse>
  /** 可选：处理主人明确授权后的受控主动发信/补发请求（Bearer authToken）。 */
  onProactiveReply?(payload: ProactiveReplyPayload): Promise<LoopbackActionResponse>
  /** 可选：处理本机大屏收发台 /api/* 请求（已通过 Host + Cookie + 同源 Origin，或 /api/test/simulate-inbound 的 Bearer authToken 校验）。 */
  onWebApiRequest?(params: {
    readonly method: string
    readonly pathname: string
    readonly searchParams: URLSearchParams
    readonly body: Record<string, unknown>
  }): Promise<LoopbackActionResponse>
  /** 可选：为新建立的 SSE 连接提供初始全量快照载荷。 */
  getInitialSsePayload?(): Record<string, unknown>
}

/** 回环服务配置项。 */
export interface LoopbackServerOptions {
  /** Worker 指定监听端口，独立测试实例默认让系统分配。 */
  readonly port?: number
  /** 业务处理器。 */
  readonly handlers: LoopbackGatewayHandlers
  /** 可选 runtime.json 路径（默认 ~/.orca/dingtalk-gateway/runtime.json）。 */
  readonly runtimeFilePath?: string
  /** 可选入站媒体根目录（默认 ~/.orca/dingtalk-gateway/media）。 */
  readonly mediaDir?: string
  /** 是否将运行态写入磁盘（测试无文件模式可设为 false）。 */
  readonly persistRuntimeFile?: boolean
}

/** 单次 HTTP 请求体最大字节数（256 KiB）。 */
const MAX_BODY_BYTES = 256 * 1024

/** 严格允许的回环 Host 头正则（防 DNS Rebinding）。 */
const VALID_LOOPBACK_HOST_RE = /^127\.0\.0\.1(:\d+)?$/

/** 浏览器会话 Cookie 名称。 */
const SESSION_COOKIE_NAME = 'dg_session'

/** SSE 心跳保活周期（25 秒）。 */
const SSE_KEEPALIVE_MS = 25_000

/** runtime.json 轻量自愈巡检周期（30 秒）。 */
const RUNTIME_WATCHDOG_MS = 30_000

/** 写请求 HTTP 方法集合（需额外校验同源 Origin / Referer）。 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * 返回默认的 runtime.json 文件绝对路径（~/.orca/dingtalk-gateway/runtime.json）。
 *
 * @returns runtime.json 绝对路径。
 */
export function getDefaultRuntimeFilePath(): string {
  return join(homedir(), '.orca', 'dingtalk-gateway', 'runtime.json')
}

/**
 * 常量时间字符串相等性比较，防止时序侧信道泄露令牌。
 *
 * @param provided 调用方提供的令牌。
 * @param expected 预期合法令牌。
 * @returns 完全一致返回 true。
 */
function constantTimeEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false
  const encoder = new TextEncoder()
  const a = encoder.encode(provided)
  const b = encoder.encode(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * 使用常量时间比较校验 Bearer 令牌。
 *
 * @param authHeader 请求头 Authorization 值。
 * @param expectedToken 预期令牌。
 * @returns 校验通过返回 true。
 */
function verifyBearerToken(
  authHeader: string | string[] | undefined,
  expectedToken: string
): boolean {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader
  if (!raw || !raw.startsWith('Bearer ')) return false
  const provided = raw.slice('Bearer '.length).trim()
  return constantTimeEquals(provided, expectedToken)
}

/**
 * 校验 HTTP Host 头是否严格为 127.0.0.1（防 DNS Rebinding）。
 *
 * @param hostHeader 请求头 Host 值。
 * @returns 合法回环 Host 返回 true。
 */
export function isValidLoopbackHost(hostHeader: string | string[] | undefined): boolean {
  const raw = (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader ?? '').trim()
  return VALID_LOOPBACK_HOST_RE.test(raw)
}

/**
 * 从 Cookie 请求头解析出指定名称的 Cookie 值。
 *
 * @param cookieHeader 请求头 Cookie 字符串。
 * @param name 目标 Cookie 名。
 * @returns 匹配值，不存在返回空字符串。
 */
function parseCookieValue(cookieHeader: string | string[] | undefined, name: string): string {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader ?? ''
  if (!raw) return ''
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx <= 0) continue
    const key = part.slice(0, eqIdx).trim()
    if (key === name) {
      return part.slice(eqIdx + 1).trim()
    }
  }
  return ''
}

/**
 * 校验写请求的 Origin 或 Referer 头是否与当前本地回环服务严格同源。
 *
 * @param headers HTTP 请求头映射。
 * @param port 当前回环服务监听端口。
 * @returns 同源合法返回 true。
 */
export function isSameOriginWriteRequest(
  headers: Record<string, string | string[] | undefined>,
  port: number | null
): boolean {
  if (port === null) return false
  const expectedOrigin = `http://127.0.0.1:${port}`

  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin
  if (rawOrigin && rawOrigin.trim().length > 0) {
    return rawOrigin.trim() === expectedOrigin
  }

  const rawReferer = Array.isArray(headers.referer) ? headers.referer[0] : headers.referer
  if (rawReferer && rawReferer.trim().length > 0) {
    try {
      const parsed = new URL(rawReferer.trim())
      return parsed.origin === expectedOrigin
    } catch {
      return false
    }
  }
  return false
}

/**
 * 读取 HTTP 入站请求体并解析为 JSON 对象。
 *
 * @param req HTTP 请求流。
 * @returns 解析出的普通对象，超限或非 JSON 时抛出异常。
 */
function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = ''
    let totalBytes = 0
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      totalBytes += chunk.length
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('请求体超过大小限制'))
        return
      }
      raw += chunk
    })
    req.on('end', () => {
      try {
        const parsed: unknown = raw.trim().length > 0 ? JSON.parse(raw) : {}
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('请求体必须为 JSON 对象'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(new Error('请求体 JSON 格式非法'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

/**
 * 向 HTTP 响应写入 JSON 内容并结束响应。
 *
 * @param res HTTP 响应对象。
 * @param status HTTP 状态码。
 * @param body 响应 JSON 对象。
 */
function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * 向 HTTP 响应写入 HTML 页面并附带严格防嵌入与无外部资源安全头。
 *
 * @param res HTTP 响应对象。
 * @param status HTTP 状态码。
 * @param html HTML 内容。
 */
function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'"
  )
  res.end(html)
}

/**
 * 仅监听 127.0.0.1 的本地受控回环 HTTP 网关与三栏本机大屏收发台服务。
 */
export class LoopbackGatewayServer {
  private readonly options: LoopbackServerOptions
  private readonly runtimeFilePath: string
  private readonly mediaDir: string
  private readonly persistRuntimeFile: boolean
  private readonly sseClients = new Set<ServerResponse>()
  private readonly validSessionCookies = new Set<string>()
  private sseKeepaliveTimer: ReturnType<typeof setInterval> | null = null
  private runtimeWatchdogTimer: ReturnType<typeof setInterval> | null = null
  private server: Server | null = null
  private authToken = ''
  private uiToken = ''
  private port: number | null = null

  /**
   * 构造本地受控回环服务实例。
   *
   * @param options 回环服务配置项。
   */
  constructor(options: LoopbackServerOptions) {
    this.options = options
    this.runtimeFilePath = options.runtimeFilePath ?? getDefaultRuntimeFilePath()
    this.mediaDir = options.mediaDir ?? getDefaultMediaDir()
    this.persistRuntimeFile = options.persistRuntimeFile ?? true
  }

  /**
   * 获取当前监听端口（未启动时返回 null）。
   *
   * @returns 端口号或 null。
   */
  getPort(): number | null {
    return this.port
  }

  /**
   * 获取当前 MCP Bearer 鉴权令牌（仅限本进程内部和测试使用）。
   *
   * @returns Bearer authToken 字符串。
   */
  getAuthToken(): string {
    return this.authToken
  }

  /**
   * 获取当前浏览器大屏收发台入口令牌（仅限本进程内部和测试使用）。
   *
   * @returns uiToken 字符串。
   */
  getUiToken(): string {
    return this.uiToken
  }

  /**
   * 返回带一次性鉴权参数的大屏收发台直达 URL（访问后自动写 Cookie 并 302 去除 URL 中的 token）。
   *
   * @returns 大屏收发台 URL，未启动时返回 null。
   */
  getConsoleAuthUrl(): string | null {
    if (this.port === null || !this.uiToken) return null
    return `http://127.0.0.1:${this.port}/auth?token=${encodeURIComponent(this.uiToken)}`
  }

  /**
   * 向全部已建立的 SSE 大屏客户端推送实时事件。
   *
   * @param event SSE 事件名称（如 snapshot / draft_update）。
   * @param data 可 JSON 序列化的事件载荷。
   */
  broadcastSse(event: string, data: Record<string, unknown>): void {
    if (this.sseClients.size === 0) return
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of Array.from(this.sseClients)) {
      if (client.writableEnded) {
        this.sseClients.delete(client)
        continue
      }
      try {
        client.write(frame)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  /**
   * 启动本地 127.0.0.1 监听并按 0600 权限写入 runtime.json（含 authToken 与 uiToken）。
   *
   * @returns 启动后的运行态元信息。
   */
  async start(): Promise<GatewayRuntimeFile> {
    if (this.server && this.port !== null) {
      return {
        port: this.port,
        authToken: this.authToken,
        uiToken: this.uiToken,
        pid: process.pid,
        updatedAt: Date.now()
      }
    }

    this.authToken = randomBytes(32).toString('hex')
    this.uiToken = randomBytes(32).toString('hex')
    this.validSessionCookies.clear()

    const server = createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.on('error', reject)
      server.listen(this.options.port ?? 0, '127.0.0.1', () => {
        resolve()
      })
    })
    server.unref()

    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('回环服务未能获取有效监听端口')
    }

    this.server = server
    this.port = addr.port

    this.sseKeepaliveTimer = setInterval(() => {
      for (const client of Array.from(this.sseClients)) {
        if (client.writableEnded) {
          this.sseClients.delete(client)
          continue
        }
        try {
          client.write(': keepalive\n\n')
        } catch {
          this.sseClients.delete(client)
        }
      }
    }, SSE_KEEPALIVE_MS)
    ;(this.sseKeepaliveTimer as unknown as { unref?: () => void }).unref?.()

    const runtimeData = this.buildRuntimeData()

    if (this.persistRuntimeFile) {
      this.writeRuntimeFileAtomically(runtimeData)
      this.runtimeWatchdogTimer = setInterval(() => {
        try {
          this.ensureRuntimeFileSynced()
        } catch {
          // 巡检自愈失败不中断主循环，下个周期继续尝试
        }
      }, RUNTIME_WATCHDOG_MS)
      ;(this.runtimeWatchdogTimer as unknown as { unref?: () => void }).unref?.()
    }

    return runtimeData
  }

  /**
   * 构造当前回环实例对应的 runtime.json 数据结构。
   *
   * @returns 运行态元信息对象。
   */
  private buildRuntimeData(): GatewayRuntimeFile {
    return {
      port: this.port ?? 0,
      authToken: this.authToken,
      uiToken: this.uiToken,
      pid: process.pid,
      updatedAt: Date.now()
    }
  }

  /**
   * 以同目录临时文件 + rename 的原子方式写入 0600 权限的 runtime.json，避免并发读到半截 JSON。
   *
   * @param runtimeData 待持久化的运行态数据。
   */
  private writeRuntimeFileAtomically(runtimeData: GatewayRuntimeFile): void {
    const dir = dirname(this.runtimeFilePath)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmpPath = join(dir, `.runtime.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
    try {
      writeFileSync(tmpPath, JSON.stringify(runtimeData, null, 2), {
        encoding: 'utf8',
        mode: 0o600
      })
      try {
        chmodSync(tmpPath, 0o600)
      } catch {
        // 部分文件系统忽略 chmod
      }
      renameSync(tmpPath, this.runtimeFilePath)
      try {
        chmodSync(this.runtimeFilePath, 0o600)
      } catch {
        // 部分文件系统忽略 chmod
      }
    } catch (error) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath)
      } catch {
        // 忽略清理临时文件异常
      }
      throw error
    }
  }

  /**
   * 校验磁盘上的 runtime.json 是否存在且与当前存活回环实例（pid / port / authToken）一致；
   * 若缺失、损坏或被其他短命实例覆写，立即原子重建恢复。
   *
   * @returns 若触发了自愈重建返回 true，已同步或未启用持久化返回 false。
   */
  ensureRuntimeFileSynced(): boolean {
    if (!this.persistRuntimeFile || !this.server || this.port === null || !this.authToken) {
      return false
    }
    try {
      if (existsSync(this.runtimeFilePath)) {
        const raw = readFileSync(this.runtimeFilePath, 'utf8')
        const parsed: unknown = JSON.parse(raw)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          (parsed as { pid?: unknown }).pid === process.pid &&
          (parsed as { port?: unknown }).port === this.port &&
          (parsed as { authToken?: unknown }).authToken === this.authToken &&
          (parsed as { uiToken?: unknown }).uiToken === this.uiToken
        ) {
          return false
        }
      }
    } catch {
      // 文件缺失或内容损坏时继续执行原子重建
    }
    this.writeRuntimeFileAtomically(this.buildRuntimeData())
    return true
  }

  /**
   * 优雅停止回环服务、关闭全部 SSE 连接；仅当 runtime.json 中 pid、port 与 authToken 均与当前实例一致时才删除文件，
   * 防止同进程热重载时旧实例误删新实例的运行态文件。
   */
  async stop(): Promise<void> {
    if (this.sseKeepaliveTimer) {
      clearInterval(this.sseKeepaliveTimer)
      this.sseKeepaliveTimer = null
    }
    if (this.runtimeWatchdogTimer) {
      clearInterval(this.runtimeWatchdogTimer)
      this.runtimeWatchdogTimer = null
    }
    for (const client of Array.from(this.sseClients)) {
      try {
        client.end()
      } catch {
        // 忽略已断开连接
      }
    }
    this.sseClients.clear()
    this.validSessionCookies.clear()

    const activeServer = this.server
    const activePort = this.port
    const activeAuthToken = this.authToken
    this.server = null
    this.port = null

    if (activeServer) {
      await new Promise<void>((resolve) => {
        activeServer.close(() => resolve())
      })
    }

    if (this.persistRuntimeFile && activePort !== null && existsSync(this.runtimeFilePath)) {
      try {
        const raw = readFileSync(this.runtimeFilePath, 'utf8')
        const parsed: unknown = JSON.parse(raw)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          (parsed as { pid?: unknown }).pid === process.pid &&
          (parsed as { port?: unknown }).port === activePort &&
          (parsed as { authToken?: unknown }).authToken === activeAuthToken
        ) {
          unlinkSync(this.runtimeFilePath)
        }
      } catch {
        // 文件损坏或已被其他进程替换时不强删
      }
    }
  }

  /**
   * 校验当前请求是否携带有效的浏览器会话 Cookie。
   *
   * @param req HTTP 入站请求。
   * @returns 校验通过返回 true。
   */
  private hasValidSessionCookie(req: IncomingMessage): boolean {
    const provided = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME)
    if (!provided) return false
    for (const candidate of this.validSessionCookies) {
      if (constantTimeEquals(provided, candidate)) return true
    }
    return false
  }

  /**
   * 统一分发 HTTP 请求：先校验回环 Host，再按路径分流至 MCP Bearer 接口、Cookie 鉴权入口或大屏 API/SSE/媒体接口。
   *
   * @param req HTTP 入站请求。
   * @param res HTTP 出站响应。
   */
  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isValidLoopbackHost(req.headers.host)) {
      sendJson(res, 403, {
        ok: false,
        error: 'invalid_host',
        message: '拒绝非 127.0.0.1 的 Host 请求头（DNS Rebinding 防护）'
      })
      return
    }

    const method = (req.method ?? 'GET').toUpperCase()
    let parsedUrl: URL
    try {
      parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${this.port ?? 80}`)
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_url' })
      return
    }
    const pathname = parsedUrl.pathname

    // 1) MCP 受控回环接口（同时兼容 /v1/* 与 /mcp/*，严格校验 Bearer authToken）
    if (pathname.startsWith('/v1/') || pathname.startsWith('/mcp/')) {
      await this.handleMcpRequest(req, res, method, pathname)
      return
    }

    // 2) 大屏收发台一次性 Token 登录入口：校验 uiToken -> 下发 HttpOnly Cookie -> 302 跳转至 /
    if (method === 'GET' && pathname === '/auth') {
      const providedToken = parsedUrl.searchParams.get('token') ?? ''
      if (!constantTimeEquals(providedToken, this.uiToken)) {
        sendHtml(
          res,
          401,
          '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;background:#0f141c;color:#e6edf7;padding:32px;"><h2>鉴权失败</h2><p>无效或已过期的入口令牌，请重新从 Orca 钉钉网关面板点击「打开大屏收发台」。</p></body></html>'
        )
        return
      }
      const sessionId = randomBytes(24).toString('hex')
      this.validSessionCookies.add(sessionId)
      if (this.validSessionCookies.size > 32) {
        const oldest = this.validSessionCookies.values().next().value
        if (oldest) this.validSessionCookies.delete(oldest)
      }
      res.writeHead(302, {
        'Set-Cookie': `${SESSION_COOKIE_NAME}=${sessionId}; HttpOnly; SameSite=Strict; Path=/`,
        Location: '/',
        'Cache-Control': 'no-store'
      })
      res.end()
      return
    }

    // 3) 大屏收发台首页
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      if (!this.hasValidSessionCookie(req)) {
        sendHtml(
          res,
          401,
          '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;background:#0f141c;color:#e6edf7;padding:32px;"><h2>未登录会话</h2><p>请从 Orca 钉钉网关侧边栏点击「打开大屏收发台」自动鉴权进入。</p></body></html>'
        )
        return
      }
      sendHtml(res, 200, renderWebConsoleHtml())
      return
    }

    // 4) 大屏收发台 /api/* 鉴权接口（强制 Cookie + 写请求同源 Origin/Referer；/api/test/simulate-inbound 另允许有效 MCP Bearer authToken）
    if (pathname.startsWith('/api/')) {
      const allowBearerOnSimulate =
        method === 'POST' &&
        pathname === '/api/test/simulate-inbound' &&
        verifyBearerToken(req.headers.authorization, this.authToken)

      if (!allowBearerOnSimulate) {
        if (!this.hasValidSessionCookie(req)) {
          sendJson(res, 401, {
            ok: false,
            error: 'unauthorized',
            message: '缺少有效的浏览器会话 Cookie'
          })
          return
        }
        if (MUTATING_METHODS.has(method) && !isSameOriginWriteRequest(req.headers, this.port)) {
          sendJson(res, 403, {
            ok: false,
            error: 'invalid_origin',
            message: '写请求必须携带与回环服务严格同源的 Origin 或 Referer 头'
          })
          return
        }
      }

      if (method === 'GET' && pathname === '/api/events') {
        this.handleSseConnection(req, res)
        return
      }

      if (method === 'GET' && pathname.startsWith('/api/media/')) {
        this.handleMediaDownload(res, pathname.slice('/api/media/'.length))
        return
      }

      if (!this.options.handlers.onWebApiRequest) {
        sendJson(res, 404, { ok: false, error: 'not_found' })
        return
      }

      let body: Record<string, unknown> = {}
      if (MUTATING_METHODS.has(method)) {
        try {
          body = await readJsonBody(req)
        } catch (error) {
          sendJson(res, 400, {
            ok: false,
            error: 'invalid_json',
            message: error instanceof Error ? error.message : String(error)
          })
          return
        }
      }

      try {
        const result = await this.options.handlers.onWebApiRequest({
          method,
          pathname,
          searchParams: parsedUrl.searchParams,
          body
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendJson(res, 500, {
          ok: false,
          error: 'internal_error',
          message: error instanceof Error ? error.message : String(error)
        })
      }
      return
    }

    sendJson(res, 404, { ok: false, error: 'not_found' })
  }

  /**
   * 处理 MCP 专用 Bearer authToken 接口（/v1/* 与 /mcp/*）。
   *
   * @param req HTTP 请求。
   * @param res HTTP 响应。
   * @param method 大写 HTTP 方法。
   * @param pathname 请求路径。
   */
  private async handleMcpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string
  ): Promise<void> {
    if (!verifyBearerToken(req.headers.authorization, this.authToken)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized', message: 'Bearer 鉴权失败' })
      return
    }

    const subPath = pathname.startsWith('/mcp/')
      ? pathname.slice('/mcp'.length)
      : pathname.slice('/v1'.length)

    if (method === 'GET' && subPath === '/health') {
      sendJson(res, 200, { ok: true, pid: process.pid, port: this.port })
      return
    }

    if (method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
      return
    }

    let body: Record<string, unknown>
    try {
      body = await readJsonBody(req)
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid_json',
        message: error instanceof Error ? error.message : String(error)
      })
      return
    }

    try {
      if (subPath === '/reply/submit') {
        const replyToken = typeof body.replyToken === 'string' ? body.replyToken : ''
        const text = typeof body.text === 'string' ? body.text : ''
        const confidence = typeof body.confidence === 'number' ? body.confidence : Number.NaN
        const summary = typeof body.summary === 'string' ? body.summary : undefined
        if (!replyToken || !text || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
          sendJson(res, 400, {
            ok: false,
            error: 'invalid_params',
            message: 'replyToken、text 为必填，confidence 必须为 0~1 之间的数字'
          })
          return
        }
        const result = await this.options.handlers.onSubmitReply({
          replyToken,
          text,
          confidence,
          summary
        })
        sendJson(res, result.status, result.body)
        return
      }

      if (subPath === '/reply/skip') {
        const replyToken = typeof body.replyToken === 'string' ? body.replyToken : ''
        const reason = typeof body.reason === 'string' ? body.reason : ''
        if (!replyToken || !reason.trim()) {
          sendJson(res, 400, {
            ok: false,
            error: 'invalid_params',
            message: 'replyToken 与 reason 均为必填字符串'
          })
          return
        }
        const result = await this.options.handlers.onSkipReply({ replyToken, reason })
        sendJson(res, result.status, result.body)
        return
      }

      if (subPath === '/reply/proactive') {
        if (!this.options.handlers.onProactiveReply) {
          sendJson(res, 404, { ok: false, error: 'not_found' })
          return
        }
        const conversationId =
          typeof body.conversationId === 'string' && body.conversationId.trim()
            ? body.conversationId.trim()
            : undefined
        const targetName =
          typeof body.targetName === 'string' && body.targetName.trim()
            ? body.targetName.trim()
            : undefined
        const text = typeof body.text === 'string' ? body.text : ''
        const reason =
          typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : undefined
        const quoteMessageId =
          typeof body.quoteMessageId === 'string' && body.quoteMessageId.trim()
            ? body.quoteMessageId.trim()
            : undefined
        if (!text.trim() || text.length > 10_000 || (!conversationId && !targetName)) {
          sendJson(res, 400, {
            ok: false,
            error: 'invalid_params',
            message: 'text 必填且不超过 10000 字，conversationId 与 targetName 至少提供一个'
          })
          return
        }
        const result = await this.options.handlers.onProactiveReply({
          ...(conversationId ? { conversationId } : {}),
          ...(targetName ? { targetName } : {}),
          text,
          ...(reason ? { reason } : {}),
          ...(quoteMessageId ? { quoteMessageId } : {})
        })
        sendJson(res, result.status, result.body)
        return
      }

      sendJson(res, 404, { ok: false, error: 'not_found' })
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: 'internal_error',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /**
   * 建立实时 SSE 推送流，并在连接建立时立即下发一次初始快照。
   *
   * @param req HTTP 入站请求。
   * @param res HTTP 响应流。
   */
  private handleSseConnection(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    res.flushHeaders?.()
    this.sseClients.add(res)

    const initial = this.options.handlers.getInitialSsePayload?.()
    if (initial) {
      res.write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`)
    } else {
      res.write(': connected\n\n')
    }

    req.on('close', () => {
      this.sseClients.delete(res)
    })
  }

  /**
   * 响应 GET /api/media/:filename：严格校验单层安全文件名后输出本地图片二进制内容。
   *
   * @param res HTTP 响应对象。
   * @param rawFilename URL 中提取的文件名段。
   */
  private handleMediaDownload(res: ServerResponse, rawFilename: string): void {
    const safePath = resolveSafeMediaFilePath(this.mediaDir, rawFilename)
    if (!safePath) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid_filename',
        message: '非法文件名（仅允许单层安全文件名，禁止路径穿越）'
      })
      return
    }
    if (!existsSync(safePath)) {
      sendJson(res, 404, { ok: false, error: 'not_found', message: '媒体文件不存在' })
      return
    }
    try {
      const stat = statSync(safePath)
      if (!stat.isFile()) {
        sendJson(res, 404, { ok: false, error: 'not_found' })
        return
      }
      /** 图片允许预览，其余附件仅下载，不在消息中心同源上下文执行。 */
      const mime = getMediaMimeType(safePath)
      if (!mime.startsWith('image/')) res.setHeader('Content-Disposition', 'attachment')
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(stat.size),
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff'
      })
      // pipeline 在断开时销毁双方，避免把整个文件加载到 Worker 内存。
      void pipeline(createReadStream(safePath), res).catch(() => { /* 流已由 Node 关闭 */ })
    } catch {
      sendJson(res, 500, { ok: false, error: 'read_failed' })
    }
  }
}
