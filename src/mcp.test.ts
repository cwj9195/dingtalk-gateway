/**
 * 单 Bot 隔离 MCP Server（`mcp/dingtalk-reply-mcp.mjs`）stdio JSON-RPC 2.0 契约测试。
 * 启动真实 Node 子进程并通过隔离的 DINGTALK_GATEWAY_RUNTIME_FILE 连接本地测试回环网关，
 * 验证仅暴露 3 个受控工具、submit/skip/proactive 正常往返、防重放拒绝与缺失 runtime.json 的清晰报错。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { GATEWAY_VERSION } from './protocol'
import { ReplyTokenStore } from './guardrails'
import { LoopbackGatewayServer } from './loopback-server'

/** MCP Server 脚本绝对路径。 */
const MCP_SCRIPT = resolve('mcp/dingtalk-reply-mcp.mjs')

/**
 * 启动一个 stdio MCP 子进程并提供按行发送与接收 JSON-RPC 响应的测试助手。
 *
 * @param runtimeFilePath 测试隔离用的 runtime.json 路径。
 * @returns 子进程与 JSON-RPC 调用方法。
 */
function spawnMcpClient(runtimeFilePath: string): {
  child: ChildProcess
  call: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  close: () => Promise<void>
} {
  const child = spawn('node', [MCP_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DINGTALK_GATEWAY_RUNTIME_FILE: runtimeFilePath
    }
  })

  let nextId = 1
  let buffer = ''
  const pending = new Map<number, (msg: Record<string, unknown>) => void>()

  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const id = typeof parsed.id === 'number' ? parsed.id : -1
      const resolver = pending.get(id)
      if (resolver) {
        pending.delete(id)
        resolver(parsed)
      }
    }
  })

  const call = (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = nextId
    nextId += 1
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectCall(new Error(`MCP 请求超时：${method}`))
      }, 5000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        resolveCall(msg)
      })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })
      child.stdin?.write(`${payload}\n`)
    })
  }

  const close = async (): Promise<void> => {
    try {
      child.stdin?.end()
    } catch {
      // 忽略
    }
    child.kill('SIGTERM')
    await new Promise((r) => setTimeout(r, 30))
  }

  return { child, call, close }
}

describe('mcp/dingtalk-reply-mcp.mjs stdio JSON-RPC 契约', () => {
  test('仅暴露 dingtalk_submit_reply、dingtalk_skip_reply 与 dingtalk_send_proactive_reply，且完整透传回环鉴权与防重放', async () => {
    const runtimeFile = join(tmpdir(), `mcp-contract-${process.pid}-${Date.now()}-runtime.json`)
    const tokenStore = new ReplyTokenStore()
    const token1 = tokenStore.issue({
      conversationId: 'cid_mcp_1',
      chatName: 'MCP 测试群',
      eventType: 'at_me',
      senderOpenDingTalkId: 'open_u1',
      senderName: '测试用户',
      messageId: 'm1',
      bindingId: 'b1',
      botName: '钉钉对外助理',
      inboundText: '你好',
      writeMode: 'dws_bot'
    })
    const token2 = tokenStore.issue({
      conversationId: 'cid_mcp_2',
      chatName: 'MCP 跳过群',
      eventType: 'direct',
      senderOpenDingTalkId: 'open_u2',
      senderName: '测试用户2',
      messageId: 'm2',
      bindingId: 'b1',
      botName: '钉钉对外助理',
      inboundText: '广告消息',
      writeMode: 'dws_bot'
    })

    const server = new LoopbackGatewayServer({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      handlers: {
        onSubmitReply: async (payload) => {
          const consumed = tokenStore.consume(payload.replyToken)
          if (!consumed.ok) {
            return {
              status: consumed.code === 'already_used' ? 409 : 400,
              body: { ok: false, error: consumed.code, message: consumed.message }
            }
          }
          return {
            status: 200,
            body: {
              ok: true,
              status: 'drafted',
              conversationId: consumed.context.conversationId,
              confidence: payload.confidence
            }
          }
        },
        onSkipReply: async (payload) => {
          const consumed = tokenStore.consume(payload.replyToken)
          if (!consumed.ok) {
            return {
              status: 400,
              body: { ok: false, error: consumed.code }
            }
          }
          return {
            status: 200,
            body: {
              ok: true,
              status: 'skipped',
              conversationId: consumed.context.conversationId,
              reason: payload.reason
            }
          }
        },
        onProactiveReply: async (payload) => ({
          status: 200,
          body: {
            ok: true,
            status: 'sent',
            conversationId: payload.conversationId ?? 'cid_by_name',
            targetName: payload.targetName,
            text: payload.text,
            reason: payload.reason
          }
        })
      }
    })

    await server.start()
    const client = spawnMcpClient(runtimeFile)

    try {
      // 1) initialize
      const initRes = await client.call('initialize', { protocolVersion: '2024-11-05' })
      /** 校验发行清单、Worker 和独立 MCP 进程报告同一个版本。 */
      const initResult = initRes.result as { serverInfo: { name: string; version: string } }
      assert.equal(initResult.serverInfo.version, GATEWAY_VERSION)
      assert.equal(JSON.parse(readFileSync(resolve('orca-plugin.json'), 'utf8')).version, GATEWAY_VERSION)
      assert.equal(initResult.serverInfo.name, 'dingtalk-gateway')

      // 2) tools/list 严格仅包含 3 个受控工具
      const listRes = await client.call('tools/list')
      const tools = (listRes.result as { tools: Array<{ name: string }> }).tools
      assert.deepEqual(
        tools.map((t) => t.name),
        ['dingtalk_submit_reply', 'dingtalk_skip_reply', 'dingtalk_send_proactive_reply']
      )

      // 3) dingtalk_submit_reply 首次调用成功
      const submitRes = await client.call('tools/call', {
        name: 'dingtalk_submit_reply',
        arguments: {
          replyToken: token1.token,
          text: '已收到，马上跟进。',
          confidence: 0.91,
          summary: '确认跟进'
        }
      })
      const submitResult = submitRes.result as {
        isError: boolean
        content: Array<{ type: string; text: string }>
      }
      assert.equal(submitResult.isError, false)
      const submitBody = JSON.parse(submitResult.content[0].text) as Record<string, unknown>
      assert.equal(submitBody.ok, true)
      assert.equal(submitBody.conversationId, 'cid_mcp_1')

      // 4) 同一 token 二次提交返回 isError=true + already_used
      const replayRes = await client.call('tools/call', {
        name: 'dingtalk_submit_reply',
        arguments: {
          replyToken: token1.token,
          text: '重放提交',
          confidence: 0.99
        }
      })
      const replayResult = replayRes.result as {
        isError: boolean
        content: Array<{ text: string }>
      }
      assert.equal(replayResult.isError, true)
      assert.ok(replayResult.content[0].text.includes('already_used'))

      // 5) dingtalk_skip_reply 正常消费
      const skipRes = await client.call('tools/call', {
        name: 'dingtalk_skip_reply',
        arguments: {
          replyToken: token2.token,
          reason: '群内寒暄无需回复'
        }
      })
      const skipResult = skipRes.result as {
        isError: boolean
        content: Array<{ text: string }>
      }
      assert.equal(skipResult.isError, false)
      const skipBody = JSON.parse(skipResult.content[0].text) as Record<string, unknown>
      assert.equal(skipBody.status, 'skipped')
      assert.equal(skipBody.conversationId, 'cid_mcp_2')

      // 5.1) dingtalk_send_proactive_reply 缺少目标标识时报错
      const badProactiveRes = await client.call('tools/call', {
        name: 'dingtalk_send_proactive_reply',
        arguments: { text: '缺少目标' }
      })
      const badProactive = badProactiveRes.result as { isError: boolean; content: Array<{ text: string }> }
      assert.equal(badProactive.isError, true)
      assert.ok(badProactive.content[0].text.includes('invalid_params'))

      // 5.2) dingtalk_send_proactive_reply 正常透传回环
      const proactiveRes = await client.call('tools/call', {
        name: 'dingtalk_send_proactive_reply',
        arguments: {
          targetName: '陈郅皓',
          text: '主人授权补发：网点管理 OSS 使用的是 base 服务。',
          reason: '主人明确授权补发历史消息'
        }
      })
      const proactiveResult = proactiveRes.result as { isError: boolean; content: Array<{ text: string }> }
      assert.equal(proactiveResult.isError, false)
      const proactiveBody = JSON.parse(proactiveResult.content[0].text) as Record<string, unknown>
      assert.equal(proactiveBody.ok, true)
      assert.equal(proactiveBody.status, 'sent')
      assert.equal(proactiveBody.targetName, '陈郅皓')

      // 6) 停机删除 runtime.json 后调用返回明确错误
      await server.stop()
      const missingRes = await client.call('tools/call', {
        name: 'dingtalk_skip_reply',
        arguments: { replyToken: 'dtk_any', reason: 'test' }
      })
      const missingResult = missingRes.result as { isError: boolean; content: Array<{ text: string }> }
      assert.equal(missingResult.isError, true)
      assert.ok(missingResult.content[0].text.includes('runtime.json'))

      // 7) 瞬态热重启恢复：runtime.json 暂时缺失 100ms 后由新回环重建，MCP 自动短退避重试并成功提交
      const token3 = tokenStore.issue({
        conversationId: 'cid_mcp_retry',
        chatName: '热重启恢复群',
        eventType: 'direct',
        senderOpenDingTalkId: 'open_u3',
        senderName: '测试用户3',
        messageId: 'm3',
        bindingId: 'b1',
        botName: '钉钉对外助理',
        inboundText: '重连测试',
        writeMode: 'dws_user'
      })
      setTimeout(() => {
        void server.start()
      }, 100)
      const retryRes = await client.call('tools/call', {
        name: 'dingtalk_submit_reply',
        arguments: {
          replyToken: token3.token,
          text: '热重启恢复后提交成功',
          confidence: 0.95
        }
      })
      const retryResult = retryRes.result as { isError: boolean; content: Array<{ text: string }> }
      assert.equal(retryResult.isError, false)
      const retryBody = JSON.parse(retryResult.content[0].text) as Record<string, unknown>
      assert.equal(retryBody.ok, true)
      assert.equal(retryBody.conversationId, 'cid_mcp_retry')
    } finally {
      await client.close()
      await server.stop()
      if (existsSync(runtimeFile)) unlinkSync(runtimeFile)
    }
  })
})
