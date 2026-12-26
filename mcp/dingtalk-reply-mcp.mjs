#!/usr/bin/env node
/**
 * 单 Bot 隔离的零依赖钉钉受控回复 stdio MCP Server。
 * 仅暴露 dingtalk_submit_reply 与 dingtalk_skip_reply 两个工具，
 * 每次调用时动态读取 ~/.orca/dingtalk-gateway/runtime.json（0600），经 127.0.0.1 Bearer 鉴权回环提交到网关。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** MCP 协议版本与服务标识。 */
const SERVER_INFO = {
  name: 'dingtalk-gateway',
  version: '1.0.0'
}

/** 回环瞬态连接/运行态重建重试退避序列（毫秒）。 */
const LOOPBACK_RETRY_DELAYS_MS = [150, 300]

/** 支持的 MCP 协议版本默认值。 */
const DEFAULT_PROTOCOL_VERSION = '2024-11-05'

/** 仅暴露给绑定 Bot 的 3 个受控工具定义（绝不暴露任意未记录会话发送或 dws 执行能力）。 */
const TOOLS = [
  {
    name: 'dingtalk_submit_reply',
    description:
      '使用一次性 replyToken 向钉钉受控网关提交对原会话的回复（网关自动执行目标锁定、出站安全护栏、置信度降级与限流）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['replyToken', 'text', 'confidence'],
      properties: {
        replyToken: {
          type: 'string',
          description: '入站 Prompt 中下发的一次性 replyToken（5 分钟内有效，仅可消费一次）。'
        },
        text: {
          type: 'string',
          description: '拟发送给钉钉用户的回复正文（不得包含本机路径、内网地址或密钥）。'
        },
        confidence: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: '对本次回复准确性的置信度（0 到 1 之间的小数）。'
        },
        summary: {
          type: 'string',
          description: '可选的一句话回复摘要，用于审核面板展示。'
        }
      }
    }
  },
  {
    name: 'dingtalk_skip_reply',
    description: '使用一次性 replyToken 告知钉钉网关本条入站消息无需回复，并记录跳过原因。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['replyToken', 'reason'],
      properties: {
        replyToken: {
          type: 'string',
          description: '入站 Prompt 中下发的一次性 replyToken。'
        },
        reason: {
          type: 'string',
          description: '不回复该消息的原因说明。'
        }
      }
    }
  },
  {
    name: 'dingtalk_send_proactive_reply',
    description:
      '在主人明确授权后，向网关已记录/已授权的钉钉会话主动发信或补发历史消息（支持按 conversationId 或联系人/群名精确匹配；网关自动执行目标唯一性校验、出站安全护栏、限流与审计记录）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        conversationId: {
          type: 'string',
          description: '目标钉钉会话 ID（优先精确匹配；与 targetName 至少提供一个）。'
        },
        targetName: {
          type: 'string',
          description: '目标联系人或群聊名称（如「陈郅皓」，仅精确匹配网关已记录会话；同名冲突时将报错要求提供 conversationId）。'
        },
        text: {
          type: 'string',
          description: '拟发送给钉钉用户的正文（不得包含本机路径、内网地址或密钥，上限 10000 字）。'
        },
        reason: {
          type: 'string',
          description: '可选的主人授权说明或补发原因，写入网关审计日志便于追溯。'
        },
        quoteMessageId: {
          type: 'string',
          description: '可选的该会话内历史消息 ID，用于引用回复。'
        }
      }
    }
  }
]

/** 当前连接使用的输出帧模式：newline（标准 MCP stdio）或 content-length。 */
let outputFraming = 'newline'

/**
 * 获取本地网关运行态文件候选路径列表。
 * 显式设置 DINGTALK_GATEWAY_RUNTIME_FILE 时严格仅使用该路径（便于测试隔离）；
 * 否则优先 ~/.orca/dingtalk-gateway/runtime.json，并兼容 ORCA_USER_DATA_PATH 下的插件数据目录兜底。
 *
 * @returns {string[]} 候选 runtime.json 绝对路径列表。
 */
function resolveRuntimeFileCandidates() {
  const custom = (process.env.DINGTALK_GATEWAY_RUNTIME_FILE || '').trim()
  if (custom.length > 0) return [custom]
  const candidates = [path.join(os.homedir(), '.orca', 'dingtalk-gateway', 'runtime.json')]
  const userDataPath = (process.env.ORCA_USER_DATA_PATH || '').trim()
  if (userDataPath.length > 0) {
    const fallback = path.join(userDataPath, 'plugins-data', 'local.dingtalk-gateway', 'runtime.json')
    if (!candidates.includes(fallback)) {
      candidates.push(fallback)
    }
  }
  return candidates
}

/**
 * 读取并校验本地网关 runtime.json（按候选路径顺序探测）。
 *
 * @returns {{ port: number, authToken: string, filePath: string }} 监听端口、Bearer 令牌与命中的文件路径。
 */
function loadGatewayRuntime() {
  const candidates = resolveRuntimeFileCandidates()
  let lastParseError = null

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue
    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.port === 'number' &&
        parsed.port > 0 &&
        typeof parsed.authToken === 'string' &&
        parsed.authToken.trim().length > 0
      ) {
        return { port: parsed.port, authToken: parsed.authToken, filePath }
      }
      lastParseError = new Error(`钉钉网关 runtime.json 内容损坏（${filePath}），请重启插件监听后重试。`)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      lastParseError = new Error(`读取钉钉网关 runtime.json 失败（${filePath}）：${msg}`)
    }
  }

  if (lastParseError) {
    throw lastParseError
  }
  throw new Error(
    `未找到钉钉网关运行态文件（${candidates[0]}），请确认 Orca 钉钉网关插件已启用且回环服务已启动。`
  )
}

/**
 * 异步等待指定毫秒数（用于瞬态故障退避重试）。
 *
 * @param {number} ms 等待毫秒数。
 * @returns {Promise<void>} 延时完成的 Promise。
 */
function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 通过 127.0.0.1 回环接口调用网关受控动作。
 * 遇到运行态瞬态重建或热重启导致的连接失败时自动重新读取 runtime.json 并短暂退避重试，
 * 已收到业务 HTTP 响应（含 4xx/5xx）时绝不重试，保证一次性 replyToken 语义安全。
 *
 * @param {string} endpoint 接口路径（如 /v1/reply/submit）。
 * @param {Record<string, unknown>} payload JSON 请求体。
 * @returns {Promise<{ ok: boolean, status: number, data: Record<string, unknown> }>} 回环调用结果。
 */
async function callLoopback(endpoint, payload) {
  let lastError = null

  for (let attempt = 0; attempt <= LOOPBACK_RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) {
      await sleepMs(LOOPBACK_RETRY_DELAYS_MS[attempt - 1])
    }

    let runtime
    try {
      runtime = loadGatewayRuntime()
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      continue
    }

    const url = `http://127.0.0.1:${runtime.port}${endpoint}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.authToken}`
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
      const text = await res.text()
      let data
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        data = { raw: text }
      }
      return { ok: res.ok && data.ok !== false, status: res.status, data }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      lastError = new Error(`连接钉钉网关回环服务失败（127.0.0.1:${runtime.port}）：${message}`)
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError ?? new Error('连接钉钉网关回环服务失败')
}

/**
 * 向 stdout 发送一条 JSON-RPC 2.0 响应消息。
 *
 * @param {Record<string, unknown>} message JSON-RPC 响应对象。
 */
function writeResponse(message) {
  const json = JSON.stringify(message)
  if (outputFraming === 'content-length') {
    const byteLength = Buffer.byteLength(json, 'utf8')
    process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`)
    return
  }
  process.stdout.write(`${json}\n`)
}

/**
 * 执行 MCP `tools/call` 工具调用。
 *
 * @param {string} name 工具名称。
 * @param {Record<string, unknown>} args 工具参数。
 * @returns {Promise<{ content: Array<{ type: 'text', text: string }>, isError?: boolean }>} MCP 工具响应载荷。
 */
async function handleToolCall(name, args) {
  if (name === 'dingtalk_submit_reply') {
    const replyToken = typeof args.replyToken === 'string' ? args.replyToken : ''
    const text = typeof args.text === 'string' ? args.text : ''
    const confidence = typeof args.confidence === 'number' ? args.confidence : Number.NaN
    const summary = typeof args.summary === 'string' ? args.summary : undefined

    if (!replyToken || !text || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'invalid_params',
              message: 'replyToken、text 为必填，confidence 必须在 0~1 之间'
            })
          }
        ]
      }
    }

    const result = await callLoopback('/v1/reply/submit', {
      replyToken,
      text,
      confidence,
      ...(summary !== undefined ? { summary } : {})
    })
    return {
      isError: !result.ok,
      content: [{ type: 'text', text: JSON.stringify(result.data) }]
    }
  }

  if (name === 'dingtalk_skip_reply') {
    const replyToken = typeof args.replyToken === 'string' ? args.replyToken : ''
    const reason = typeof args.reason === 'string' ? args.reason : ''
    if (!replyToken || !reason.trim()) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'invalid_params',
              message: 'replyToken 与 reason 为必填字符串'
            })
          }
        ]
      }
    }

    const result = await callLoopback('/v1/reply/skip', { replyToken, reason })
    return {
      isError: !result.ok,
      content: [{ type: 'text', text: JSON.stringify(result.data) }]
    }
  }

  if (name === 'dingtalk_send_proactive_reply') {
    const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : ''
    const targetName = typeof args.targetName === 'string' ? args.targetName.trim() : ''
    const text = typeof args.text === 'string' ? args.text : ''
    const reason = typeof args.reason === 'string' ? args.reason.trim() : undefined
    const quoteMessageId = typeof args.quoteMessageId === 'string' ? args.quoteMessageId.trim() : undefined

    if (!text.trim() || (!conversationId && !targetName)) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'invalid_params',
              message: 'text 为必填非空字符串，且 conversationId 与 targetName 至少提供一个'
            })
          }
        ]
      }
    }

    const result = await callLoopback('/v1/reply/proactive', {
      ...(conversationId ? { conversationId } : {}),
      ...(targetName ? { targetName } : {}),
      text,
      ...(reason ? { reason } : {}),
      ...(quoteMessageId ? { quoteMessageId } : {})
    })
    return {
      isError: !result.ok,
      content: [{ type: 'text', text: JSON.stringify(result.data) }]
    }
  }

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          error: 'unknown_tool',
          message: `未知工具：${name}（本 MCP 仅暴露 dingtalk_submit_reply、dingtalk_skip_reply 与 dingtalk_send_proactive_reply）`
        })
      }
    ]
  }
}

/**
 * 分发单条 JSON-RPC 2.0 请求。
 *
 * @param {Record<string, unknown>} req 解析后的 JSON-RPC 对象。
 */
async function handleJsonRpcMessage(req) {
  const id = req.id
  const method = typeof req.method === 'string' ? req.method : ''
  const params =
    req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {}

  // Notification（无 id）无需返回响应
  if (id === undefined) {
    return
  }

  try {
    if (method === 'initialize') {
      const requestedVersion =
        typeof params.protocolVersion === 'string' && params.protocolVersion.trim().length > 0
          ? params.protocolVersion.trim()
          : DEFAULT_PROTOCOL_VERSION
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: SERVER_INFO
        }
      })
      return
    }

    if (method === 'ping') {
      writeResponse({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list') {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS }
      })
      return
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : ''
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? params.arguments
          : {}
      const result = await handleToolCall(toolName, toolArgs)
      writeResponse({ jsonrpc: '2.0', id, result })
      return
    }

    writeResponse({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (method === 'tools/call') {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }]
        }
      })
      return
    }
    writeResponse({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message
      }
    })
  }
}

/**
 * 启动 stdio 流解析循环，兼容标准换行分隔 JSON-RPC 与 Content-Length 帧格式。
 */
function startStdioServer() {
  let buffer = Buffer.alloc(0)

  const processBuffer = () => {
    while (buffer.length > 0) {
      const textPreview = buffer.toString('utf8', 0, Math.min(buffer.length, 64))
      if (/^Content-Length:/i.test(textPreview)) {
        outputFraming = 'content-length'
        const headerEnd = buffer.indexOf('\r\n\r\n')
        if (headerEnd === -1) return
        const headerText = buffer.subarray(0, headerEnd).toString('utf8')
        const match = /Content-Length:\s*(\d+)/i.exec(headerText)
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4)
          continue
        }
        const length = Number(match[1])
        const bodyStart = headerEnd + 4
        if (buffer.length < bodyStart + length) return
        const bodyRaw = buffer.subarray(bodyStart, bodyStart + length).toString('utf8')
        buffer = buffer.subarray(bodyStart + length)
        dispatchRawJson(bodyRaw)
        continue
      }

      const newlineIdx = buffer.indexOf(0x0a)
      if (newlineIdx === -1) return
      const line = buffer.subarray(0, newlineIdx).toString('utf8').trim()
      buffer = buffer.subarray(newlineIdx + 1)
      if (!line) continue
      dispatchRawJson(line)
    }
  }

  /**
   * 解析单条 JSON 文本并交给 JSON-RPC 处理器。
   *
   * @param {string} raw JSON 字符串。
   */
  const dispatchRawJson = (raw) => {
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      })
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' }
      })
      return
    }
    void handleJsonRpcMessage(parsed)
  }

  process.stdin.on('data', (chunk) => {
    const chunkBuf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
    buffer = Buffer.concat([buffer, chunkBuf])
    processBuffer()
  })

  process.stdin.on('end', () => {
    process.exit(0)
  })
}

startStdioServer()
