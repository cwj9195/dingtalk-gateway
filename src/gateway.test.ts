/**
 * 钉钉网关核心单元测试与 Worker 集成测试套件。
 * 覆盖：
 * 1) 确定性单胜者路由优先级、会话映射与失效自动轮转；
 * 2) 出站护栏、一次性 replyToken 防重放与目标锁定、会话限流；
 * 3) 双源入站去重、回声抑制与连发合并；
 * 4) bridge 默认 dws_user 发信（群聊自动 @ 原发送人）与企业机器人读写分离高级模式；
 * 5) 常驻 127.0.0.1 回环服务、/auth Cookie + Host 防 DNS Rebinding + 同源 Origin 校验 + /mcp/* Bearer + /api/* 来源/绑定/草稿操作 + SSE 实时推送；
 * 6) 入站图片相对路径下载（cwd=mediaDir, --output ./）、失败降级与 /api/media/* 防穿越校验；
 * 7) 按来源覆盖 Bot 绑定、重置会话、200×50 滑动历史持久化、以及单 Bot 隔离 MCP 检测与一键挂载；
 * 8) 终端审批回流双向竞态与白名单鉴权。
 * 全程使用 Mock，绝不发送任何真实钉钉消息。
 */
import { computeOverviewMetrics, describeFailureReason } from './analytics'
import { composeGroupAvatar, resolveDingTalkAvatarMediaUrl } from './recent-sync'
import { renderWebConsoleHtml } from './web-console'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  ConversationRateLimiter,
  evaluateOutboundGuardrails,
  ReplyTokenStore,
  sanitizeTerminalSnippet
} from './guardrails'
import {
  CrossSourceDeduplicator,
  EchoSuppressor,
  extractInboundMediaItems,
  isSelfInboundMessage,
  isSystemOrCallNotification,
  MessageMerger,
  normalizeStreamBotMessage,
  parseDwsNdjsonLine,
  resolveDwsSelfIdentity,
  type NormalizedInboundMessage
} from './inbound'
import { LoopbackGatewayServer } from './loopback-server'
import { downloadInboundMedia, isSafeMediaFilename } from './media'
import {
  buildDwsUserSendArgs,
  extractSentMessageId,
  isSessionWebhookUsable,
  parseDwsBotSearchOutput,
  parseReadStatusOutput,
  sendDingTalkReply
} from './outbound'
import { buildSourceKey, toStrictJson, type RoutingBinding } from './protocol'
import {
  createBotDeliveryRunner,
  deliverMessageToOrcaBot,
  extractChatIdFromBotChats,
  isBotNotFoundError,
  isElectronHelperNodePath,
  matchRoutingBinding,
  parseOrcaBotListOutput,
  parseOrcaBotToolsOutput,
  resolveOrcaBotTarget,
  resolveOrcaCliBin,
  resolveDeliveryWorktreeSelector,
  resolveRealNodePath
} from './routing'
import { overlappingRules, parseRule } from './rules'
import { MAX_MESSAGES_PER_SOURCE, SourceStore } from './sources'
import * as workerModule from './worker'
import {
  getActiveGatewayRuntime,
  resetGatewayRuntimeAdapter,
  setGatewayRuntimeAdapter
} from './worker'

/** 构造一条测试用标准入站消息。 */
function makeMessage(overrides: Partial<NormalizedInboundMessage> = {}): NormalizedInboundMessage {
  return {
    source: 'dws',
    eventType: 'at_me',
    chatType: 'group',
    conversationId: 'cid_group_1',
    chatName: '测试项目群',
    messageId: 'msg_001',
    senderOpenDingTalkId: 'open_sender_1',
    senderUserId: 'staff_001',
    senderName: '张三',
    senderType: 'user',
    text: '你好，帮我看下进度',
    receivedAt: 1_760_000_000_000,
    ...overrides
  }
}

/** 构造一条测试用路由绑定规则。 */
function makeBinding(overrides: Partial<RoutingBinding> = {}): RoutingBinding {
  return {
    id: 'bind-1',
    enabled: true,
    botName: '钉钉对外助理',
    matchType: 'at_me',
    allowedConversations: [],
    allowedSenders: [],
    replyMode: 'confidence_threshold',
    confidenceThreshold: 0.85,
    writeMode: 'auto_bot',
    ...overrides
  }
}

/** 创建轻量级 Mock 子进程对象，供验证 spawn 与优雅停机。 */
function createMockChildProcess(): {
  child: ChildProcess
  killedSignals: string[]
  emitStdout: (chunk: string) => void
  emitStderr: (chunk: string) => void
  emitExit: (code: number | null) => void
} {
  const killedSignals: string[] = []
  const stdoutListeners: Array<(chunk: string) => void> = []
  const stderrListeners: Array<(chunk: string) => void> = []
  const exitListeners: Array<(code: number | null, signal: string | null) => void> = []

  const child: ChildProcess = {
    pid: 99999,
    stdin: {
      write: () => true,
      end: () => {}
    },
    stdout: {
      setEncoding: () => {},
      on: (event, listener) => {
        if (event === 'data') stdoutListeners.push(listener as (chunk: string) => void)
        return child.stdout!
      },
      removeAllListeners: () => child.stdout!
    },
    stderr: {
      setEncoding: () => {},
      on: (event, listener) => {
        if (event === 'data') stderrListeners.push(listener as (chunk: string) => void)
        return child.stderr!
      },
      removeAllListeners: () => child.stderr!
    },
    kill: (signal = 'SIGTERM') => {
      killedSignals.push(signal)
      return true
    },
    on: (event, listener) => {
      if (event === 'exit') {
        exitListeners.push(listener as (code: number | null, signal: string | null) => void)
      }
      return child
    },
    removeAllListeners: () => child
  }

  return {
    child,
    killedSignals,
    emitStdout: (chunk) => {
      for (const fn of stdoutListeners) fn(chunk)
    },
    emitStderr: (chunk) => {
      for (const fn of stderrListeners) fn(chunk)
    },
    emitExit: (code) => {
      for (const fn of exitListeners) fn(code, null)
    }
  }
}

/** 发送底层 HTTP 请求的测试辅助函数（支持自定义 Host 头以测试 DNS Rebinding 拦截）。 */
function rawLoopbackRequest(params: {
  port: number
  path: string
  method?: string
  headers?: Record<string, string>
  body?: string
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: params.port,
        path: params.path,
        method: params.method ?? 'GET',
        headers: params.headers ?? {}
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data })
        })
      }
    )
    req.on('error', reject)
    if (params.body) req.write(params.body)
    req.end()
  })
}

afterEach(() => {
  resetGatewayRuntimeAdapter()
})

describe('确定性单胜者路由优先级', () => {
  test('旧规则默认同级，冲突提示区分事件范围、交叉名单与停用项', () => {
    /** 未设置优先级的规则沿用默认次序，不改变原有发送策略。 */
    const base = parseRule(makeBinding({ allowedConversations: ['项目群', ' 项目群 '] }))
    assert.equal(base.priority, 0)
    assert.deepEqual(base.allowedConversations, ['项目群'])
    assert.equal(base.writeMode, 'auto_bot')
    assert.deepEqual(overlappingRules(base, [
      makeBinding({ id: 'private', matchType: 'direct' }),
      makeBinding({ id: 'other', allowedConversations: ['其他群'] }),
      makeBinding({ id: 'overlap', matchType: 'group' }),
      makeBinding({ id: 'disabled', enabled: false })
    ]).map(r => r.id), ['overlap'])
  })

  test('指定发送人 > 指定群聊 > 通用 @我 / 单聊，绝不多 Bot 抢答', () => {
    const bindings: RoutingBinding[] = [
      makeBinding({ id: 'general-atme', botName: '通用助理', matchType: 'at_me' }),
      makeBinding({
        id: 'specific-group',
        botName: '项目群专属Bot',
        matchType: 'group',
        allowedConversations: ['cid_vip_group']
      }),
      makeBinding({
        id: 'vip-sender',
        botName: '老板专属Bot',
        matchType: 'sender',
        allowedSenders: ['open_boss_1']
      }),
      makeBinding({ id: 'general-direct', botName: '单聊通用Bot', matchType: 'direct' })
    ]

    const bossInVipGroup = makeMessage({
      eventType: 'at_me',
      chatType: 'group',
      conversationId: 'cid_vip_group',
      senderOpenDingTalkId: 'open_boss_1'
    })
    assert.equal(matchRoutingBinding(bossInVipGroup, bindings)?.id, 'vip-sender')
    /** 显式优先级只在已命中的规则之间比较，不得绕过范围和启停。 */
    const high = makeBinding({ id: 'high', priority: 10 })
    assert.equal(matchRoutingBinding(bossInVipGroup, [...bindings, high])?.id, 'high')
    assert.equal(matchRoutingBinding(bossInVipGroup, [...bindings, { ...high, enabled: false }])?.id, 'vip-sender')
    assert.equal(matchRoutingBinding(bossInVipGroup, [...bindings, { ...high, allowedSenders: ['someone-else'] }])?.id, 'vip-sender')
    assert.equal(matchRoutingBinding(bossInVipGroup, [high, { ...high, id: 'later' }])?.id, 'high')

    const normalInVipGroup = makeMessage({
      eventType: 'at_me',
      chatType: 'group',
      conversationId: 'cid_vip_group',
      senderOpenDingTalkId: 'open_other'
    })
    assert.equal(matchRoutingBinding(normalInVipGroup, bindings)?.id, 'specific-group')

    const normalInOtherGroup = makeMessage({
      eventType: 'at_me',
      chatType: 'group',
      conversationId: 'cid_random_group',
      senderOpenDingTalkId: 'open_other'
    })
    assert.equal(matchRoutingBinding(normalInOtherGroup, bindings)?.id, 'general-atme')

    const directMsg = makeMessage({
      eventType: 'direct',
      chatType: 'direct',
      conversationId: 'cid_direct_1',
      senderOpenDingTalkId: 'open_other'
    })
    assert.equal(matchRoutingBinding(directMsg, bindings)?.id, 'general-direct')
  })
})

describe('投递终端工作区解析（配置项与自动检测）', () => {
  test('优先使用用户配置的路径或选择器，留空时按 Bot 名称自动检测，检测不到给出配置提示', async () => {
    const psOutput = JSON.stringify({ ok: true, result: { worktrees: [
      { workspaceKind: 'folder-workspace', worktreeId: 'folder:other', path: '/tmp/bots/other', displayName: '其他助理', isActive: true, lastActivityAt: 99 },
      { workspaceKind: 'folder-workspace', worktreeId: 'folder:target', path: '/tmp/bots/my-bot', displayName: '我的助理', isActive: true, lastActivityAt: 10 }
    ] } })
    const runner = async (_cmd: string, args: readonly string[]) =>
      args[0] === 'worktree'
        ? { stdout: psOutput, stderr: '', exitCode: 0 }
        : { stdout: '', stderr: '', exitCode: 1 }

    assert.equal(
      await resolveDeliveryWorktreeSelector(runner, 'orca', { deliveryWorktree: '/custom/bot-folder' }),
      'path:/custom/bot-folder'
    )
    assert.equal(
      await resolveDeliveryWorktreeSelector(runner, 'orca', { deliveryWorktree: 'folder:fixed' }),
      'folder:fixed'
    )
    assert.equal(
      await resolveDeliveryWorktreeSelector(runner, 'orca', { defaultBotName: '我的助理' }),
      'path:/tmp/bots/my-bot'
    )
    assert.equal(
      await resolveDeliveryWorktreeSelector(runner, 'orca', { defaultBotName: '不存在的助理' }),
      'path:/tmp/bots/other'
    )
    const emptyRunner = async () => ({ stdout: '{"ok":true,"result":{"worktrees":[]}}', stderr: '', exitCode: 0 })
    await assert.rejects(
      resolveDeliveryWorktreeSelector(emptyRunner, 'orca', { defaultBotName: '我的助理' }),
      /投递终端工作区/
    )
  })
})

describe('会话映射、--body-file 临时文件清理与失效自动轮转', () => {
  test('投递超时结果未知时不申请新终端，也不重复发送', async () => {
    /** 执行次数同时覆盖投递和终端管理命令。 */
    let attempts = 0
    /** 模拟 CLI 超时，无法确认对方是否已接收消息。 */
    const delivery = createBotDeliveryRunner(async () => {
      attempts++
      return { exitCode: 1, stdout: '', stderr: 'request timed out' }
    })
    assert.equal((await delivery.run('orca', ['orchestration', 'send'])).exitCode, 1)
    await delivery.dispose()
    assert.equal(attempts, 1)
  })

  test('首次 --chat new 解析并保存 chatId，旧 chatId 已关闭时自动轮转并清理临时文件', async () => {
    const calls: Array<{ args: readonly string[]; bodyFileContent?: string; bodyFilePath?: string }> = []
    const tokenStore = new ReplyTokenStore()
    const msg = makeMessage({ text: '请帮我核对 $(rm -rf /tmp/fake) 这种注入文本' })
    const binding = makeBinding()
    const tokenCtx = tokenStore.issue({
      conversationId: msg.conversationId,
      chatName: msg.chatName,
      eventType: msg.eventType,
      senderOpenDingTalkId: msg.senderOpenDingTalkId,
      senderName: msg.senderName,
      messageId: msg.messageId,
      bindingId: binding.id,
      botName: binding.botName,
      inboundText: msg.text,
      writeMode: binding.writeMode
    })

    const res1 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: null,
      orcaBin: 'orca',
      now: 1000,
      execRunner: async (_cmd, args) => {
        if (args[0] === 'orchestration') {
          const bfIdx = args.indexOf('--body-file')
          const bodyFilePath = bfIdx >= 0 ? args[bfIdx + 1] : undefined
          const bodyFileContent = bodyFilePath ? readFileSync(bodyFilePath, 'utf8') : undefined
          calls.push({ args, bodyFileContent, bodyFilePath })
          return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '', exitCode: 0 }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              chats: [
                { id: 'chat-home', title: 'Home', home: true, closed: false, lastActivityAt: 10 },
                { id: 'chat-new-001', title: '测试项目群·钉钉', home: false, closed: false, lastActivityAt: 20 }
              ]
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
    })

    assert.equal(res1.ok, true)
    assert.equal(res1.rotated, false)
    assert.equal(res1.session?.chatId, 'chat-new-001')
    assert.equal(calls.length, 1)
    assert.ok(calls[0].args.includes('--body-file'))
    assert.ok(!calls[0].args.some((arg) => arg.includes('$(rm -rf')))
    assert.ok(calls[0].bodyFileContent?.includes('<<<DINGTALK_UNTRUSTED_MESSAGE_BEGIN>>>'))
    assert.ok(calls[0].bodyFileContent?.includes(tokenCtx.token))
    assert.equal(existsSync(calls[0].bodyFilePath!), false, '临时 body-file 必须在投递后立即清理')

    /** 模拟后台 Worker 无终端身份时的真实 CLI 拒绝，确保只使用自建终端。 */
    const steps: string[] = []
    /** 隔离真实终端，验证创建时的工作区及释放顺序。 */
    const deliveryRunner = createBotDeliveryRunner(async (_cmd, args, _env, cwd) => {
      steps.push(args.slice(0, 2).join(' '))
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return {
          stdout: JSON.stringify({ ok: true, result: { worktrees: [
            { workspaceKind: 'folder-workspace', worktreeId: 'folder:test', path: '/tmp/bots/test-bot', displayName: '测试助理', isActive: true }
          ] } }),
          stderr: '',
          exitCode: 0
        }
      }
      if (args[1] === 'create') {
        assert.ok(cwd?.endsWith('/mcp'))
        assert.ok(args.includes('path:/tmp/bots/test-bot'))
        assert.ok(!args.includes('--focus'))
        return { exitCode: 0, stdout: '{"ok":true,"result":{"terminal":{"handle":"term_gateway"}}}', stderr: '' }
      }
      if (args[1] === 'show') return { exitCode: 0, stdout: '{}', stderr: '' }
      if (args[1] === 'close') assert.equal(args[3], 'term_gateway')
      else {
        assert.equal(args[args.indexOf('--chat') + 1], 'chat-new-001')
        if (!args.includes('--from')) return { exitCode: 1, stdout: '', stderr: 'error: no_active_sender_terminal: rejected' }
        assert.equal(args[args.indexOf('--from') + 1], 'term_gateway')
        assert.ok(!args.join(' ').includes(tokenCtx.token))
      }
      return { exitCode: 0, stdout: '{}', stderr: '' }
    })
    /** 验证新建发送端后仍投到已有会话。 */
    const recovered = await deliverMessageToOrcaBot({
      message: msg, binding, tokenContext: tokenCtx, existingSession: res1.session!, orcaBin: 'orca',
      execRunner: deliveryRunner.run
    })
    try {
      assert.equal(recovered.ok, true)
      /** 下一轮复用同一终端，不得重复创建或提前关闭。 */
      const next = await deliverMessageToOrcaBot({
        message: msg, binding, tokenContext: tokenCtx, existingSession: recovered.session ?? null,
        orcaBin: 'orca', execRunner: deliveryRunner.run
      })
      assert.equal(next.ok, true)
    } finally {
      await deliveryRunner.dispose()
    }
    assert.deepEqual(steps, [
      'orchestration send', 'worktree ps', 'terminal create', 'orchestration send',
      'terminal show', 'orchestration send', 'terminal close'
    ])

    const sendTargets: string[] = []
    const res2 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: res1.session!,
      orcaBin: 'orca',
      now: 2000,
      execRunner: async (_cmd, args) => {
        const chatIdx = args.indexOf('--chat')
        const chatTarget = chatIdx >= 0 ? args[chatIdx + 1] : ''
        sendTargets.push(chatTarget)
        if (chatTarget === 'chat-new-001') {
          return { stdout: '', stderr: 'Error: chat is closed and takes no mail', exitCode: 1 }
        }
        return {
          stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-rotated-002' } }),
          stderr: '',
          exitCode: 0
        }
      }
    })

    assert.equal(res2.ok, true)
    assert.equal(res2.rotated, true)
    assert.deepEqual(sendTargets, ['chat-new-001', 'new'])
    assert.equal(res2.session?.chatId, 'chat-rotated-002')
  })
})

describe('出站护栏、一次性 replyToken 防重放与会话限流', () => {
  test('剥离内部助手前缀并拦截本机路径、内网 IP、密钥与可选代码块', () => {
    const clean = evaluateOutboundGuardrails(
      '主人，本轮使用工具：codegraph\n当前发布窗口已确认在今晚 20:00。',
      { blockCodeBlocks: true }
    )
    assert.equal(clean.prefixStripped, true)
    assert.equal(clean.blocked, false)
    assert.equal(clean.sanitizedText, '当前发布窗口已确认在今晚 20:00。')

    const leakPath = evaluateOutboundGuardrails('日志在 /Users/amoy/.orca/secret.json', {
      blockCodeBlocks: true
    })
    assert.equal(leakPath.blocked, true)
    assert.ok(leakPath.reasons.some((r) => r.includes('路径')))

    const leakIp = evaluateOutboundGuardrails('请访问 127.0.0.1:8080 或 192.168.1.10', {
      blockCodeBlocks: true
    })
    assert.equal(leakIp.blocked, true)
    assert.ok(leakIp.reasons.some((r) => r.includes('IP')))

    const leakSecret = evaluateOutboundGuardrails('临时凭证 orcawh_abcdef123456 和 Bearer eyJhbGciOiJIUzI1NiJ9', {
      blockCodeBlocks: true
    })
    assert.equal(leakSecret.blocked, true)
    assert.ok(leakSecret.reasons.some((r) => r.includes('密钥')))

    const codeBlocked = evaluateOutboundGuardrails('示例：\n```ts\nconsole.log(1)\n```', {
      blockCodeBlocks: true
    })
    assert.equal(codeBlocked.blocked, true)
    assert.ok(codeBlocked.reasons.some((r) => r.includes('代码块')))

    const codeAllowed = evaluateOutboundGuardrails('示例：\n```ts\nconsole.log(1)\n```', {
      blockCodeBlocks: false
    })
    assert.equal(codeAllowed.blocked, false)
  })

  test('一次性 replyToken 原子消费防重放且 5 分钟 TTL 过期失效', () => {
    const store = new ReplyTokenStore(5 * 60 * 1000)
    const issued = store.issue(
      {
        conversationId: 'cid_locked_1',
        chatName: '锁定群',
        eventType: 'at_me',
        senderOpenDingTalkId: 'open_u1',
        senderName: '张三',
        messageId: 'm1',
        bindingId: 'b1',
        botName: '钉钉对外助理',
        inboundText: 'hi',
        writeMode: 'auto_bot'
      },
      10_000
    )

    const first = store.consume(issued.token, 15_000)
    assert.equal(first.ok, true)
    if (first.ok) {
      assert.equal(first.context.conversationId, 'cid_locked_1')
    }

    const replay = store.consume(issued.token, 16_000)
    assert.equal(replay.ok, false)
    if (!replay.ok) {
      assert.equal(replay.code, 'already_used')
    }

    const expiring = store.issue(
      {
        conversationId: 'cid_locked_2',
        chatName: '过期群',
        eventType: 'direct',
        senderOpenDingTalkId: 'open_u2',
        senderName: '李四',
        messageId: 'm2',
        bindingId: 'b1',
        botName: '钉钉对外助理',
        inboundText: 'hi',
        writeMode: 'auto_bot'
      },
      10_000
    )
    const expired = store.consume(expiring.token, 10_000 + 5 * 60 * 1000 + 1)
    assert.equal(expired.ok, false)
  })

  test('会话限流器在 60s 滑动窗口内严格按上限放行', () => {
    const limiter = new ConversationRateLimiter(60_000)
    assert.equal(limiter.tryAcquire('cid_1', 2, 1_000).allowed, true)
    assert.equal(limiter.tryAcquire('cid_1', 2, 2_000).allowed, true)
    assert.equal(limiter.tryAcquire('cid_1', 2, 3_000).allowed, false)
    assert.equal(limiter.tryAcquire('cid_2', 2, 3_000).allowed, true)
    assert.equal(limiter.tryAcquire('cid_1', 2, 62_000).allowed, true)
  })
})

describe('双源入站去重、图片元数据解析、回声抑制与连发合并', () => {
  test('dws 与 Stream 双源去重、图片 mediaId 提取、出站回声环缓冲抑制与短时间连发合并', async () => {
    const parsedDws = parseDwsNdjsonLine(
      JSON.stringify({
        eventType: 'group_at',
        openConversationId: 'cid_g1',
        openMessageId: 'msg_same_1',
        senderOpenDingTalkId: 'open_u1',
        senderNick: '王五',
        msgtype: 'picture',
        content: { mediaId: 'media_img_001' },
        createAt: 1_760_000_000_000
      }),
      'at-me'
    )
    assert.equal(parsedDws.kind, 'message')
    if (parsedDws.kind === 'message') {
      assert.equal(parsedDws.message.text, '[图片]')
      assert.equal(parsedDws.message.mediaItems?.[0]?.mediaId, 'media_img_001')
    }

    const parsedStream = normalizeStreamBotMessage({
      conversationType: '2',
      conversationId: 'cid_g1',
      msgId: 'msg_same_1',
      senderId: 'open_u1',
      senderNick: '王五',
      text: { content: '第一句' },
      sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=abc',
      sessionWebhookExpiredTime: 1_760_003_600_000
    })
    assert.ok(parsedStream)
    assert.equal(parsedStream?.sessionWebhook, 'https://oapi.dingtalk.com/robot/sendBySession?session=abc')

    const dedup = new CrossSourceDeduplicator()
    assert.equal(dedup.isDuplicate(parsedDws.kind === 'message' ? parsedDws.message : makeMessage(), 1000), false)
    assert.equal(dedup.isDuplicate(parsedStream!, 1050), true)

    assert.equal(
      dedup.isDuplicate(makeMessage({ messageId: 'msg_other_id', conversationId: 'cid_g1', senderOpenDingTalkId: 'open_u1', text: '[图片]' }), 1100),
      true
    )

    const echo = new EchoSuppressor()
    echo.recordOutbound('cid_g1', '好的，已收到处理中', 5000)
    assert.equal(
      echo.shouldSuppress(makeMessage({ conversationId: 'cid_g1', text: '好的，已收到处理中' }), new Set(), 6000),
      true
    )
    assert.equal(
      echo.shouldSuppress(makeMessage({ senderType: 'robot', text: '别的消息' }), new Set(), 6000),
      true
    )

    const mergedResults: NormalizedInboundMessage[] = []
    const merger = new MessageMerger((m) => mergedResults.push(m))
    merger.push(makeMessage({ messageId: 'before-merge', text: '第一条', mediaItems: [{ mediaId: 'm_a', type: 'image' }] }), 20)
    merger.push(makeMessage({ text: '第二条', mediaItems: [{ mediaId: 'm_b', type: 'image' }] }), 20)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(mergedResults.length, 1)
    assert.equal(mergedResults[0].text, '第一条\n第二条')
    assert.equal(mergedResults[0].mediaItems?.length, 2)
    assert.equal(mergedResults[0].mediaItems?.[0].originalMessageId, 'before-merge')
    assert.equal(extractInboundMediaItems({fileId: 'drive-1', fileName: '合同.pdf'}, 'file')[0]?.driveFile, true)
    merger.push(makeMessage({ conversationId: 'held-chat', text: '接管前' }), 1000)
    assert.equal(merger.hasPending('group:held-chat'), true)
    merger.flushSource('group:other')
    assert.equal(merger.hasPending('group:held-chat'), true)
    merger.flushSource('group:held-chat')
    assert.equal(merger.hasPending('group:held-chat'), false)
    assert.equal(mergedResults[1].text, '接管前')
    merger.clear()
  })
})

describe('bridge 默认 dws_user 发信与企业机器人读写分离出站执行器', () => {
  test('dws_user 默认开箱直发（无需 robotCode，--ai-tag=false + 幂等键，群聊自动 @ 原发送人）', async () => {
    const calls: Array<readonly string[]> = []
    const res = await sendDingTalkReply(
      {
        conversationId: 'cid_group_bridge',
        eventType: 'at_me',
        senderOpenDingTalkId: 'open_sender_88',
        text: '问题已定位，预计下午修复。',
        writeMode: 'dws_user',
        allowUserFallback: false,
        aiTagOnUserFallback: false
      },
      {
        dwsBin: 'dws',
        robotCode: null,
        execRunner: async (_cmd, args) => {
          calls.push(args)
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
      }
    )

    assert.equal(res.ok, true)
    assert.equal(res.deliveredBy, 'dws_user')
    assert.equal(calls.length, 1)
    assert.ok(calls[0].includes('send'))
    assert.ok(calls[0].includes('--ai-tag=false'))
    assert.ok(calls[0].includes('--idempotency-key'))
    assert.ok(calls[0].includes('--at-open-dingtalk-ids'))
    const atIdx = calls[0].indexOf('--at-open-dingtalk-ids')
    assert.equal(calls[0][atIdx + 1], 'open_sender_88')
    const contentIdx = calls[0].indexOf('--content')
    assert.equal(calls[0][contentIdx + 1], '<@open_sender_88> 问题已定位，预计下午修复。')
  })

  test('isSessionWebhookUsable 与 resolveDingTalkAvatarMediaUrl 仅放行可信 HTTPS 钉钉域名', () => {
    const now = 100_000
    assert.equal(
      isSessionWebhookUsable('https://oapi.dingtalk.com/robot/sendBySession?session=ok', now + 60_000, now),
      true
    )
    assert.equal(
      isSessionWebhookUsable('https://dingtalk.com/robot/sendBySession?session=ok', now + 60_000, now),
      true
    )
    assert.equal(
      isSessionWebhookUsable('http://oapi.dingtalk.com/robot/sendBySession?session=http', now + 60_000, now),
      false
    )
    assert.equal(
      isSessionWebhookUsable('https://evil.example.com/hook', now + 60_000, now),
      false
    )
    assert.equal(
      isSessionWebhookUsable('https://evil-dingtalk.com/hook', now + 60_000, now),
      false
    )
    assert.equal(
      isSessionWebhookUsable('not-a-url', now + 60_000, now),
      false
    )

    assert.equal(
      resolveDingTalkAvatarMediaUrl('https://static-legacy.dingtalk.com/media/avatar.jpg'),
      'https://static-legacy.dingtalk.com/media/avatar.jpg'
    )
    assert.equal(
      resolveDingTalkAvatarMediaUrl('https://img.alicdn.com/imgextra/avatar.png'),
      'https://img.alicdn.com/imgextra/avatar.png'
    )
    assert.equal(
      resolveDingTalkAvatarMediaUrl('http://static-legacy.dingtalk.com/media/avatar.jpg'),
      undefined
    )
    assert.equal(
      resolveDingTalkAvatarMediaUrl('https://evil.example.com/avatar.png'),
      undefined
    )
    assert.equal(
      resolveDingTalkAvatarMediaUrl('https://evil-alicdn.com/avatar.png'),
      undefined
    )
  })

  test('bot_first / auto_bot 模式：优先 sessionWebhook -> dws_bot -> 默认禁止降级，显式开启才允许 dws_user', async () => {
    const fetchCalls: Array<{ url: string; body: string }> = []
    const execCalls: Array<{ cmd: string; args: readonly string[] }> = []

    const r1 = await sendDingTalkReply(
      {
        conversationId: 'cid_1',
        eventType: 'at_me',
        text: '来自 Stream Webhook 的回复',
        sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=live',
        sessionWebhookExpiredTime: 200_000,
        writeMode: 'auto_bot',
        allowUserFallback: false,
        aiTagOnUserFallback: false
      },
      {
        dwsBin: 'dws',
        robotCode: 'ding_bot_1',
        now: () => 100_000,
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          fetchCalls.push({ url: String(url), body: String(init?.body ?? '') })
          return new Response(JSON.stringify({ errcode: 0 }), { status: 200 })
        }) as typeof fetch
      }
    )
    assert.equal(r1.ok, true)
    assert.equal(r1.deliveredBy, 'stream_webhook')
    assert.equal(fetchCalls.length, 1)

    const r2 = await sendDingTalkReply(
      {
        conversationId: 'cid_1',
        eventType: 'at_me',
        messageId: 'omsg_1',
        senderOpenDingTalkId: 'open_u1',
        text: '来自 dws Bot 的回复',
        sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=expired',
        sessionWebhookExpiredTime: 50_000,
        writeMode: 'auto_bot',
        allowUserFallback: false,
        aiTagOnUserFallback: false
      },
      {
        dwsBin: 'dws',
        robotCode: 'ding_bot_1',
        clientId: 'cid_app',
        clientSecret: 'csec_app',
        now: () => 100_000,
        execRunner: async (cmd, args) => {
          execCalls.push({ cmd, args })
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
      }
    )
    assert.equal(r2.ok, true)
    assert.equal(r2.deliveredBy, 'dws_bot')
    assert.ok(execCalls[0].args.includes('send-by-bot'))
    assert.ok(execCalls[0].args.includes('--reply'))

    const r3 = await sendDingTalkReply(
      {
        conversationId: 'cid_1',
        eventType: 'at_me',
        senderOpenDingTalkId: 'open_u1',
        text: '测试拒绝降级',
        writeMode: 'auto_bot',
        allowUserFallback: false,
        aiTagOnUserFallback: false
      },
      {
        dwsBin: 'dws',
        robotCode: null,
        execRunner: async () => {
          throw new Error('不应调用 dws')
        }
      }
    )
    assert.equal(r3.ok, false)

    const userCalls: Array<readonly string[]> = []
    const r4 = await sendDingTalkReply(
      {
        conversationId: 'cid_1',
        eventType: 'at_me',
        senderOpenDingTalkId: 'open_u1',
        text: '用户降级回复内容',
        writeMode: 'auto_bot',
        allowUserFallback: true,
        aiTagOnUserFallback: false
      },
      {
        dwsBin: 'dws',
        robotCode: null,
        execRunner: async (_cmd, args) => {
          userCalls.push(args)
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
      }
    )
    assert.equal(r4.ok, true)
    assert.equal(r4.deliveredBy, 'dws_user')
    assert.ok(userCalls[0].includes('--ai-tag=false'))
  })
})

describe('入站图片相对路径下载与安全文件名校验', () => {
  test('严格设置 cwd=mediaDir 与 --output ./，拒绝路径穿越并支持失败降级', async () => {
    const tempMediaDir = join(tmpdir(), `dg-media-test-${process.pid}-${Date.now()}`)
    mkdirSync(tempMediaDir, { recursive: true, mode: 0o700 })

    let observedCwd: string | undefined
    let observedArgs: readonly string[] = []

    const okAtt = await downloadInboundMedia({
      dwsBin: 'dws',
      mediaId: 'media_abc_123',
      messageId: 'omsg_100',
      conversationId: 'cid_conv_100',
      mediaDir: tempMediaDir,
      execRunner: async (_cmd, args, _env, cwd) => {
        observedArgs = args
        observedCwd = cwd
        writeFileSync(join(tempMediaDir, 'shot_01.png'), new Uint8Array([137, 80, 78, 71]))
        return { stdout: JSON.stringify({ path: './shot_01.png' }), stderr: '', exitCode: 0 }
      }
    })

    assert.equal(observedCwd, tempMediaDir, '必须将子进程 cwd 设为受限媒体目录')
    const outIdx = observedArgs.indexOf('--output')
    assert.equal(observedArgs[outIdx + 1], './', '--output 必须严格为相对路径 ./')
    assert.equal(okAtt.failed, false)
    assert.equal(okAtt.fileName, 'shot_01.png')
    assert.equal(okAtt.url, '/api/media/shot_01.png')
    assert.equal(okAtt.localPath, join(tempMediaDir, 'shot_01.png'))

    // 下载失败时不抛异常，返回 failed=true 降级对象
    const failAtt = await downloadInboundMedia({
      dwsBin: 'dws',
      mediaId: 'media_broken',
      messageId: 'omsg_101',
      conversationId: 'cid_conv_100',
      mediaDir: tempMediaDir,
      execRunner: async () => ({ stdout: '', stderr: 'network timeout', exitCode: 1 })
    })
    assert.equal(failAtt.failed, true)
    assert.ok(failAtt.error?.includes('network timeout'))

    // 单层安全文件名校验
    assert.equal(isSafeMediaFilename('shot_01.png'), true)
    assert.equal(isSafeMediaFilename('../secret.json'), false)
    assert.equal(isSafeMediaFilename('sub/shot.png'), false)
    assert.equal(isSafeMediaFilename('..\\win.png'), false)
    assert.equal(isSafeMediaFilename('.hidden'), false)

    try {
      unlinkSync(join(tempMediaDir, 'shot_01.png'))
    } catch {
      // 忽略清理
    }
  })
})

test('群头像只嵌入两至四张栅格图，三人首张居中，单人和外链保留文字', () => {
  /** 用不同图片标记检查数量上限。 */
  const images = ['AA', 'AQ', 'Ag', 'Aw', 'BA'].map(value => 'data:image/jpeg;base64,' + value + '==')
  assert.equal(composeGroupAvatar([images[0], 'https://example.invalid/a.jpg']), undefined)
  for (const count of [2, 3, 4, 5]) {
    /** 解码后检查实际图片节点和首张坐标。 */
    const svg = decodeURIComponent(composeGroupAvatar(images.slice(0, count)) ?? '')
    assert.equal(svg.match(/<image /g)?.length, Math.min(count, 4))
    assert.ok(svg.includes(count === 3 ? 'x="21" y="1"' : count === 2 ? 'x="1" y="21"' : 'x="1" y="1"'))
  }
})

test('群拼图十分钟后自动复查，失败保留旧图，原生群图标不参与替换', async () => {
  /** 独立缓存文件用于模拟已有会话的插件重启。 */
  const filePath = join(tmpdir(), `dg-group-avatar-${process.pid}-${Date.now()}.json`)
  /** 预置一个拼图群和一个原生图标群。 */
  const store = new SourceStore({ filePath, persist: true })
  /** 需要自动更新的群。 */
  const group = store.recordInbound(makeMessage())
  /** 已有原生图标的群。 */
  const native = store.recordInbound(makeMessage({ conversationId: 'cid_native' }))
  store.setAvatarUrl(group.sourceKey, 'data:image/svg+xml,old')
  store.setAvatarUrl(native.sourceKey, 'https://example.invalid/native.jpg')
  store.save()
  /** 通过虚拟时间验证冷却期边界，不等待真实十分钟。 */
  let now = Date.now()
  /** 保存上一轮传入的缓存签名，检查部分失败后的重试。 */
  const calls: string[] = []
  setGatewayRuntimeAdapter({
    sourcesFilePath: filePath, persistSourcesFile: true, persistRuntimeFile: false,
    /** 返回当前模拟时间。 */
    now: () => now,
    /** 根据群 ID 和旧签名模拟成图、查询失败和成员换图。 */
    resolveGroupAvatar: async ({ conversationId, previousUrls }) => {
      calls.push(conversationId + ':' + (previousUrls ?? ''))
      if (calls.length === 2) return undefined
      return { image: 'data:image/svg+xml,' + calls.length, urls: String(calls.length) }
    }
  })
  /** 使用真实 Worker 调度与回写链路，隔离钉钉网络请求。 */
  const worker = await mountWorker(workerModule)
  try {
    for (const [elapsed, expected] of [[0, 1], [599999, 1], [1, 1], [600000, 3]]) {
      now += elapsed
      await worker.request('gateway.syncRecent', { groupsOnly: true })
      /** 读取广播后的来源，确保旧图仅在成功时替换。 */
      const snapshot = await worker.request('gateway.getSnapshot')
      assert.equal(snapshot.sources.find(s => s.sourceKey === group.sourceKey)?.avatarUrl, 'data:image/svg+xml,' + expected)
      assert.equal(snapshot.sources.find(s => s.sourceKey === native.sourceKey)?.avatarUrl, 'https://example.invalid/native.jpg')
    }
    assert.deepEqual(calls, ['cid_group_1:', 'cid_group_1:1', 'cid_group_1:1'])
  } finally {
    await worker.deactivate()
    if (existsSync(filePath)) unlinkSync(filePath)
  }
})

describe('SourceStore 滑动历史持久化（最多 200 来源 × 50 消息）', () => {
  test('按 sourceKey 聚合、超过 50 条自动滑动裁剪并支持 0600 落盘重载', () => {
    const sourcesFile = join(tmpdir(), `dg-sources-test-${process.pid}-${Date.now()}.json`)
    const store = new SourceStore({ filePath: sourcesFile, persist: true })

    for (let i = 0; i < MAX_MESSAGES_PER_SOURCE + 10; i += 1) {
      store.recordInbound({
        chatType: 'direct',
        eventType: 'direct',
        conversationId: 'cid_dm_1',
        chatName: '李四',
        messageId: `m_${i}`,
        senderOpenDingTalkId: 'open_dm_u1',
        senderName: '李四',
        text: `第 ${i} 条消息`,
        receivedAt: 1000 + i
      })
    }

    const key = buildSourceKey({
      chatType: 'direct',
      conversationId: 'cid_dm_1',
      senderOpenDingTalkId: 'open_dm_u1'
    })
    const rec = store.get(key)
    assert.ok(rec)
    assert.equal(rec!.messages.length, MAX_MESSAGES_PER_SOURCE)
    assert.equal(rec!.messages[0].messageId, 'm_10')
    assert.equal(rec!.messages[MAX_MESSAGES_PER_SOURCE - 1].messageId, `m_${MAX_MESSAGES_PER_SOURCE + 9}`)

    store.organize(key, 'read', rec.messages.slice(0, -1).map(message => message.id))
    assert.equal(store.get(key)?.messages.filter(m => m.unread).length, 1)
    assert.equal(store.setAvatarUrl(key, 'data:image/jpeg;base64,/9j/'), true)
    store.organize(key, 'pin')
    store.organize(key, 'mute')
    store.organize(key, 'archive', rec.messages.map(message => message.id))
    // 重载验证持久化
    const reloaded = new SourceStore({ filePath: sourcesFile, persist: true })
    reloaded.load()
    assert.equal(reloaded.get(key)?.messages.length, MAX_MESSAGES_PER_SOURCE)
    assert.equal(reloaded.get(key)?.avatarUrl, 'data:image/jpeg;base64,/9j/')
    assert.equal(reloaded.get(key)?.pinned, true)
    assert.equal(reloaded.get(key)?.archived, true)
    assert.equal(reloaded.isMuted(key), true)
    reloaded.recordInbound(makeMessage({ chatType:'direct', eventType:'direct', senderOpenDingTalkId:'open_dm_u1', messageId:'new-1' }))
    assert.equal(reloaded.get(key)?.archived, false)
    assert.equal(reloaded.get(key)?.messages.filter(m => m.unread).length, 2)
    reloaded.recordInbound(makeMessage({ chatType:'direct', eventType:'direct', senderOpenDingTalkId:'open_dm_u1', messageId:'new-1' }))
    assert.equal(reloaded.get(key)?.messages.filter(m => m.unread).length, 2)
    reloaded.recordInbound(makeMessage({ conversationId: 'another', messageId: 'newer', receivedAt: Date.now() }))
    assert.equal(reloaded.getAll()[0].sourceKey, key)
    reloaded.organize(key, 'unpin')
    assert.equal(reloaded.getAll()[0].sourceKey, 'group:another')

    if (existsSync(sourcesFile)) unlinkSync(sourcesFile)
  })
})

describe('Worker 端到端链路：常驻回环、Web Console 安全边界 + SSE + 媒体防穿越 + 按来源 Bot/MCP', () => {
  test('默认 listeningEnabled=false 时不启动 dws，但常驻 127.0.0.1 回环控制台立即可用且 deactivate 清理干净', async () => {
    let spawned = 0
    const runtimeFile = join(tmpdir(), `dg-paused-rt-${process.pid}-${Date.now()}.json`)
    setGatewayRuntimeAdapter({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      persistSourcesFile: false,
      spawnDws: () => {
        spawned += 1
        return createMockChildProcess().child
      }
    })

    const worker = await mountWorker(workerModule)
    const snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.settings.listeningEnabled, false)
    assert.equal(snap.settings.autoReplyMasterSwitch, false)
    assert.equal(snap.settings.writePrimaryMode, 'dws_user')
    assert.equal(snap.settings.defaultConfidenceThreshold, 0.85)
    assert.equal(snap.transport.overall, 'stopped')
    assert.ok(snap.transport.loopbackPort && snap.transport.loopbackPort > 0)
    assert.ok(snap.consoleUrl?.startsWith(`http://127.0.0.1:${snap.transport.loopbackPort}/auth?token=`))
    assert.equal(spawned, 0)
    assert.equal(existsSync(runtimeFile), true)

    const savedRt = JSON.parse(readFileSync(runtimeFile, 'utf8')) as Record<string, unknown>
    assert.ok(typeof savedRt.authToken === 'string' && savedRt.authToken.length >= 32)
    assert.ok(typeof savedRt.uiToken === 'string' && savedRt.uiToken.length >= 32)
    assert.notEqual(savedRt.authToken, savedRt.uiToken)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
    assert.equal(existsSync(runtimeFile), false, 'deactivate() 应按 PID 清理 runtime.json')
  })

  test('Web Console /auth Cookie + Host/Origin 安全拦截 + /api/* 来源/绑定/草稿/媒体防穿越 + SSE 实时推送', async () => {
    const tempMediaDir = join(tmpdir(), `dg-console-media-${process.pid}-${Date.now()}`)
    mkdirSync(tempMediaDir, { recursive: true, mode: 0o700 })
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    writeFileSync(join(tempMediaDir, 'preview_01.png'), pngBytes)

    const capturedTokens: string[] = []
    const capturedPrompts: string[] = []
    const sentDwsArgs: Array<readonly string[]> = []
    const orcaToolCalls: Array<readonly string[]> = []
    let mcpMounted = false

    /** 捕获状态栏命令生成的本机地址，不打开真实浏览器。 */
    const openedConsoles: string[] = []
    /** 首次模拟投递失败，验证锁释放后可以继续处理同一草稿。 */
    let failFirstDelivery = true
    /** 文件仅在用户点击下载时由模拟命令取回。 */
    let fileRequests = 0
    /** 用可控时钟覆盖到期前后，不等待真实计时器。 */
    let reviewClock = Date.now()
    setGatewayRuntimeAdapter({
      /** 提供模拟 Worker 时间戳。 */
      now: () => reviewClock,
      /** 记录待打开的地址并模拟成功交给浏览器。 */
      openExternalUrl: async (url) => {
        openedConsoles.push(url)
        return true
      },
      persistRuntimeFile: false,
      persistSourcesFile: false,
      mediaDir: tempMediaDir,
      nodePath: '/opt/node22/bin/node',
      decisionDebounceMs: 0,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (cmd, args, _env, cwd) => {
        if (args[0] === 'chat' && args[1] === '+messages-resource-download') {
          if (args.includes('file-index')) {
            fileRequests++
            assert.ok(args.includes('m_img_1'))
            assert.ok(args.includes('cid_img_group'))
            writeFileSync(join(tempMediaDir, args[args.indexOf('--output') + 1]), '模拟附件')
          }
          if (args.includes('media_fail_99')) {
            return { stdout: '', stderr: 'download failed', exitCode: 1 }
          }
          assert.equal(cwd, tempMediaDir)
          return { stdout: JSON.stringify({ path: './preview_01.png' }), stderr: '', exitCode: 0 }
        }
        if (cmd.includes('orca') && args[0] === 'orchestration') {
          const bf = args[args.indexOf('--body-file') + 1]
          const body = readFileSync(bf, 'utf8')
          capturedPrompts.push(body)
          const m = /replyToken:\s*(dtk_[a-f0-9]+)/.exec(body)
          if (m) capturedTokens.push(m[1])
          const botIdx = args.indexOf('--to')
          return {
            stdout: JSON.stringify({ ok: true, result: { chatId: `chat-${args[botIdx + 1]}` } }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { name: '钉钉对外助理', agent: 'codex', paused: false, specialty: '外部客服' },
                  { name: '研发专项Bot', agent: 'claude', paused: false, specialty: '研发排期' }
                ]
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'tools') {
          orcaToolCalls.push(args)
          if (args[2] === 'add') {
            mcpMounted = true
            return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
          }
          if (args[2] === 'rm') {
            mcpMounted = false
            return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
          }
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                tools: mcpMounted ? [{ name: 'dingtalk-gateway', status: 'ready' }] : []
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'chat' && args[1] === 'message' && args[2] === 'send') {
          if (failFirstDelivery) {
            failFirstDelivery = false
            return { stdout: '', stderr: '模拟发送失败', exitCode: 1 }
          }
          if (args.includes('<@open_img_sender> 手动追加')) {
            sentDwsArgs.push(args)
            return { stdout: '{}', stderr: '', exitCode: 0 }
          }
          // 在模拟外发回调中重入另一入口，确定性覆盖两个客户端的并发操作。
          assert.equal(runtime.getSnapshot().drafts[0].sending, true)
          assert.equal((await apiPost('/api/drafts/send', { id: mcpData.draftId, text: '重复请求' })).status, 400)
          assert.equal((await apiPost('/api/drafts/discard', { id: mcpData.draftId })).status, 409)
          sentDwsArgs.push(args)
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
        return { stdout: JSON.stringify({ items: [] }), stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: false,
        defaultConfidenceThreshold: 0.85,
        defaultBotName: '钉钉对外助理',
        writePrimaryMode: 'dws_user',
        mergeWindowMs: 0
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()!
    const authToken = runtime.getLoopbackAuthToken()
    const uiToken = runtime.getLoopbackUiToken()

    await worker.command('dingtalkGateway.openConsole')
    assert.deepEqual(openedConsoles, [runtime.getConsoleUrl()])
    assert.equal(runtime.getSnapshot().settings.listeningEnabled, false)
    assert.equal(runtime.getSnapshot().settings.autoReplyMasterSwitch, false)
    assert.match(JSON.stringify(host.callsOf('statusBar.update')), /点击打开网页版/)

    // 1) DNS Rebinding 防护：非法 Host 头返回 403
    const badHost = await rawLoopbackRequest({
      port,
      path: '/api/state',
      headers: { Host: 'evil.attacker.com:80' }
    })
    assert.equal(badHost.status, 403)

    // 2) 未登录访问 / 与 /api/state 返回 401
    const unauthIndex = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(unauthIndex.status, 401)
    const unauthApi = await fetch(`http://127.0.0.1:${port}/api/state`)
    assert.equal(unauthApi.status, 401)

    // 3) 错误 uiToken 登录返回 401；正确 uiToken 返回 302 + HttpOnly; SameSite=Strict Cookie
    const badAuth = await fetch(`http://127.0.0.1:${port}/auth?token=wrong_token`, {
      redirect: 'manual'
    })
    assert.equal(badAuth.status, 401)

    const goodAuth = await fetch(`http://127.0.0.1:${port}/auth?token=${uiToken}`, {
      redirect: 'manual'
    })
    assert.equal(goodAuth.status, 302)
    assert.equal(goodAuth.headers.get('location'), '/')
    const setCookie = goodAuth.headers.get('set-cookie') ?? ''
    assert.ok(setCookie.includes('dg_session='))
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))
    const cookieHeader = setCookie.split(';')[0]

    // 4) 携带 Cookie 访问 / 返回零外网 CDN 的三栏大屏收发台 HTML
    const homeRes = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Cookie: cookieHeader }
    })
    assert.equal(homeRes.status, 200)
    const html = await homeRes.text()
    assert.ok(html.includes('<title>钉钉网关</title>'))
    assert.ok(html.includes('id="sendDraftBtn"'))
    assert.ok(html.includes('data-filter="pending"'))
    assert.ok(!html.includes('adoptSendDraftBtn'))
    assert.ok(
      !/(?:src|href)=["']https:\/\/(?!github\.com\/cwj9195\/dingtalk-gateway)/i.test(html),
      '大屏页面必须零外网 CDN 引用（仅允许指向本项目 GitHub 仓库的超链接）'
    )

    // 5) 写请求缺失或伪造 Origin 返回 403；同源 Origin 放行
    const noOriginWrite = await fetch(`http://127.0.0.1:${port}/api/auto-reply`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    })
    assert.equal(noOriginWrite.status, 403)

    const badOriginWrite = await fetch(`http://127.0.0.1:${port}/api/auto-reply`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        Origin: 'http://evil.local:9999',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ enabled: true })
    })
    assert.equal(badOriginWrite.status, 403)

    const validOrigin = `http://127.0.0.1:${port}`
    const apiPost = async (path: string, body: Record<string, unknown>) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: validOrigin,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      })
      return { status: r.status, data: (await r.json()) as Record<string, unknown> }
    }

    assert.ok(html.includes('id="rulesDialog"') && html.includes('id="botsNav"'))
    /** 乐观锁版本取自实际快照，试算不能更改规则或投递给助理。 */
    const version = () => JSON.stringify(runtime.getSnapshot().bindings)
    /** 新建明确限制的普通群聊规则，便于验证监听范围变化。 */
    const groupRule = makeBinding({ id: 'group-v6', name: '项目群', matchType: 'group',
      allowedConversations: ['project'], replyMode: 'draft_only', priority: 10 })
    /** 手填测试条件不产生来源。 */
    const sample = { eventType: 'at_me', conversation: 'project', sender: '张三' }
    assert.equal((await apiPost('/api/rules/preview', { ...sample, rule: groupRule })).data.winner, '项目群')
    assert.equal(version(), '[]')
    assert.equal(runtime.getSnapshot().sources.length, 0)
    assert.equal(capturedPrompts.length, 0)
    assert.equal((await apiPost('/api/rules/save', { version: version(), rule: { ...groupRule, matchType: 'sender' } })).status, 400)
    assert.equal((await apiPost('/api/rules/save', { version: version(), rule: { ...groupRule, priority: 101 } })).status, 400)
    assert.equal((await apiPost('/api/rules/save', { version: version(), rule: groupRule })).status, 200)
    assert.equal((await apiPost('/api/rules/delete', { version: '[]', id: groupRule.id })).status, 400)
    /** 同时命中两条规则时报告重叠和唯一胜者。 */
    const preview = await apiPost('/api/rules/preview', { ...sample, rule: makeBinding({ name: '普通提醒' }) })
    assert.deepEqual(preview.data.conflicts, ['项目群'])
    assert.equal(preview.data.winner, '项目群')
    assert.deepEqual(preview.data.matches, ['项目群', '普通提醒'])
    await apiPost('/api/listening', { enabled: true })
    assert.ok(runtime.getSnapshot().transport.dwsChannels['all-group'])
    assert.equal((await apiPost('/api/rules/save', { version: version(), rule: { ...groupRule, enabled: false } })).status, 200)
    assert.equal(runtime.getSnapshot().transport.dwsChannels['all-group'], undefined)
    await apiPost('/api/listening', { enabled: false })
    assert.equal((await apiPost('/api/rules/delete', { version: version(), id: groupRule.id })).status, 200)
    assert.equal(version(), '[]')

    // 6) 建立 SSE 连接，验证初始快照与后续实时推送
    const sseController = new AbortController()
    const sseRes = await fetch(`http://127.0.0.1:${port}/api/events`, {
      headers: { Cookie: cookieHeader },
      signal: sseController.signal
    })
    assert.equal(sseRes.status, 200)
    assert.ok((sseRes.headers.get('content-type') ?? '').includes('text/event-stream'))
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    const firstChunk = await reader.read()
    const firstText = decoder.decode(firstChunk.value)
    assert.ok(firstText.includes('event: snapshot'))

    // 触发一次同源设置变更，验证 SSE 收到实时推送
    const toggleAuto = await apiPost('/api/auto-reply', { enabled: false })
    assert.equal(toggleAuto.status, 200)
    const secondChunk = await reader.read()
    const secondText = decoder.decode(secondChunk.value)
    assert.ok(secondText.includes('event: snapshot'))
    sseController.abort()

    // 7) 媒体鉴权访问与路径穿越拦截
    const okMedia = await fetch(`http://127.0.0.1:${port}/api/media/preview_01.png`, {
      headers: { Cookie: cookieHeader }
    })
    assert.equal(okMedia.status, 200)
    assert.equal(okMedia.headers.get('content-type'), 'image/png')
    const mediaBuf = new Uint8Array(await okMedia.arrayBuffer())
    assert.equal(mediaBuf.length, pngBytes.length)

    const traversalEncoded = await fetch(`http://127.0.0.1:${port}/api/media/..%2F..%2Fetc%2Fpasswd`, {
      headers: { Cookie: cookieHeader }
    })
    assert.equal(traversalEncoded.status, 400)

    const traversalNested = await fetch(`http://127.0.0.1:${port}/api/media/sub%2Fpreview_01.png`, {
      headers: { Cookie: cookieHeader }
    })
    assert.equal(traversalNested.status, 400)

    // 8) 入站图片消息（含成功下载与失败降级）+ /mcp/reply/submit（验证 uiToken 不能冒充 authToken）
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'm_img_1',
        conversationId: 'cid_img_group',
        chatName: '图片测试群',
        senderOpenDingTalkId: 'open_img_sender',
        text: '请看这张截图',
        mediaItems: [
          ...extractInboundMediaItems({ fileName: '说明.pdf', resourceId: 'file-index' }, 'file'),
          { mediaId: 'media_ok_1', type: 'image' },
          { mediaId: 'media_fail_99', type: 'image' }
        ]
      })
    )
    assert.equal(capturedPrompts.length, 1)
    assert.ok(capturedPrompts[0].includes(join(tempMediaDir, 'preview_01.png')))
    assert.ok(capturedPrompts[0].includes('图片下载失败，已忽略图片内容'))

    // /mcp/* 用 uiToken 冒充 Bearer 必须被 401 拒绝
    const wrongBearer = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${uiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: capturedTokens[0], text: 'hi', confidence: 0.9 })
    })
    assert.equal(wrongBearer.status, 401)

    /** 在途请求跨越接管和恢复，仍须人工确认。 */
    const sourceKey = 'group:cid_img_group'
    assert.equal(fileRequests, 0)
    /** 附件索引仅允许按原会话与消息读取。 */
    const fileRef = { sourceKey, id: runtime.getSnapshot().sources[0].messages[0].id, mediaId: 'file-index' }
    assert.equal((await apiPost('/api/sources/attachment', { ...fileRef, mediaId: 'other' })).status, 404)
    /** 下载地址只能访问当前身份获取的缓存文件。 */
    const downloaded = await apiPost('/api/sources/attachment', fileRef)
    assert.equal(downloaded.status, 200)
    /** 本机流式响应必须使用附件下载类型。 */
    const resource = await fetch(validOrigin + downloaded.data.url, { headers: { Cookie: cookieHeader } })
    assert.equal(resource.headers.get('content-disposition'), 'attachment')
    assert.equal(await resource.text(), '模拟附件')
    unlinkSync(join(tempMediaDir, String(downloaded.data.url).split('/').at(-1)!))
    assert.equal(fileRequests, 1)
    assert.equal(runtime.getSnapshot().settings.draftLifetimeMinutes, 30)
    assert.equal((await apiPost('/api/sources/takeover', { sourceKey, duration: 'manual' })).status, 200)
    assert.equal(runtime.getSnapshot().sources.find(s => s.sourceKey === sourceKey)?.policy?.until, -1)
    /** 验证静音不会影响记录入站或生成草稿。 */
    const notices = host.callsOf('notifications.show').length
    assert.equal((await apiPost('/api/sources/organize', { sourceKey, action: 'mute' })).status, 200)
    await runtime.ingestInboundMessage(makeMessage({
      messageId: 'manual-1', conversationId: 'cid_img_group', senderOpenDingTalkId: 'open_img_sender'
    }))
    assert.equal(capturedPrompts.length, 1)
    await worker.request('gateway.takeover', { sourceKey, duration: 'resume' })
    /** 原策略恢复后提交旧请求，不允许补发。 */
    const mcpSubmit = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyToken: capturedTokens[0],
        text: '已看到截图，马上处理。',
        confidence: 0.92
      })
    })
    assert.equal(mcpSubmit.status, 200)
    const mcpData = (await mcpSubmit.json()) as { draftId: string; status: string }
    assert.equal(mcpData.status, 'drafted')
    assert.equal(host.callsOf('notifications.show').length, notices)
    await worker.request('gateway.organize', { sourceKey, action: 'unmute' })

    assert.equal(runtime.getSnapshot().drafts[0].deliveryLabel, '我的钉钉账号')
    /** 新消息使旧稿需要重新确认。 */
    const pending = runtime.getSnapshot().drafts[0]
    /** 改写必须只保存候选，重复请求不能再次投递。 */
    const rewrite = { id: pending.id, text: '修改中的正文', instruction: '短一点' }
    assert.equal((await apiPost('/api/drafts/rewrite', rewrite)).status, 200)
    assert.match(capturedPrompts[1], /修改中的正文.*短一点/)
    assert.equal((await apiPost('/api/drafts/rewrite', rewrite)).status, 409)
    /** 即使置信度满分也不发送。 */
    const rewritten = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: capturedTokens[1], text: '收到，马上处理。', confidence: 1 })
    })
    assert.equal(rewritten.status, 200)
    assert.equal(runtime.getSnapshot().drafts[0].candidate, '收到，马上处理。')
    assert.equal(runtime.getSnapshot().drafts[0].replyText, pending.replyText)
    assert.equal(sentDwsArgs.length, 0)
    assert.match(pending.decision ?? '', /人工接管/)
    assert.match(pending.reviewWarning ?? '', /已有新消息/)
    await worker.request('gateway.updateSettings', { draftLifetimeMinutes: 1 })
    reviewClock += 59_999
    assert.equal(runtime.getSnapshot().drafts[0].reviewWarning?.includes('过期'), false)
    /** 到期后即使没有再来消息，也不能使用到期前的确认。 */
    const previousKey = runtime.getSnapshot().drafts[0].reviewKey
    reviewClock++
    assert.match(runtime.getSnapshot().drafts[0].reviewWarning ?? '', /过期/)
    assert.equal((await apiPost('/api/drafts/send', { id: pending.id, reviewKey: previousKey })).status, 400)
    await worker.request('gateway.updateSettings', { draftLifetimeMinutes: 30 })
    assert.equal((await apiPost('/api/drafts/send', { id: pending.id })).status, 400)
    assert.equal((await apiPost('/api/drafts/send', { id: mcpData.draftId, text: '  ' })).status, 400)
    assert.equal((await apiPost('/api/drafts/send', { id: mcpData.draftId, text: '首次尝试', reviewKey: pending.reviewKey })).status, 400)
    assert.equal(runtime.getSnapshot().drafts[0].sending, false)
    // 经侧栏重试，同时从收发台发送或忽略，只有当前编辑后的文本可以投递。
    /** 通过面板发送编辑稿，模拟外发时会收到来自 Web 的并发操作。 */
    const sendDraftRes = await worker.request('gateway.sendDraft', {
      id: mcpData.draftId,
      reviewKey: pending.reviewKey,
      text: '已看到截图，今天下午 4 点前修复。'
    })
    assert.equal(sendDraftRes.ok, true)
    assert.equal(sendDraftRes.deliveredBy, 'dws_user')
    assert.equal((await apiPost('/api/drafts/send', { id: mcpData.draftId, text: '完成后重复' })).status, 400)
    assert.equal(sentDwsArgs.length, 1)
    assert.ok(sentDwsArgs[0].includes('--at-open-dingtalk-ids'))
    const cIdx = sentDwsArgs[0].indexOf('--content')
    assert.equal(sentDwsArgs[0][cIdx + 1], '<@open_img_sender> 已看到截图，今天下午 4 点前修复。')

    /** 仅服务端来源决定回复目标，客户端不能指定其他群。 */
    const manual = { sourceKey, manualKey: runtime.getSnapshot().sources.find(s => s.sourceKey === sourceKey)?.policy?.manualKey,
      text: '手动追加', conversationId: 'other-group' }
    assert.equal((await apiPost('/api/sources/reply', { ...manual, manualKey: '过期' })).status, 409)
    assert.equal((await apiPost('/api/sources/reply', manual)).status, 200)
    assert.ok(sentDwsArgs[1].includes('cid_img_group'))
    assert.equal((await apiPost('/api/sources/reply', manual)).status, 409)
    assert.equal(runtime.getSnapshot().sources.find(s => s.sourceKey === sourceKey)?.messages.at(-1)?.manualReplies?.[0].text, '手动追加')

    // 9) 按来源覆盖绑定到「研发专项Bot」+ 重置会话 + 单 Bot 隔离 MCP 检测与一键挂载
    const srcCfgRes = await apiPost('/api/sources/config', {
      sourceKey,
      botNameOverride: '研发专项Bot',
      confidenceThresholdOverride: 0.9
    })
    assert.equal(srcCfgRes.status, 200)

    // 再次入站应投递给「研发专项Bot」且因切换 Bot 清空旧会话
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'm_override_2',
        conversationId: 'cid_img_group',
        chatName: '图片测试群',
        senderOpenDingTalkId: 'open_img_sender',
        text: '帮我查研发排期'
      })
    )
    const snapAfterOverride = await worker.request('gateway.getSnapshot')
    const updatedSource = snapAfterOverride.sources.find((s) => s.sourceKey === sourceKey)
    assert.equal(updatedSource?.policy?.bot, '研发专项Bot')
    /** 会话指定助理优先于预览规则的助理，不改变已保存配置。 */
    const overridden = await apiPost('/api/rules/preview', { sourceKey, rule: makeBinding() })
    assert.match(JSON.stringify(overridden.data.lines), /研发专项Bot.*会话指定/)
    assert.equal(version(), '[]')
    assert.match(updatedSource?.policy?.lines.join(' ') ?? '', /90%（会话指定）/)
    assert.equal(updatedSource?.botNameOverride, '研发专项Bot')
    assert.equal(updatedSource?.session?.botName, '研发专项Bot')

    /** 模拟两份待审稿，只允许明确选中的 ID 被处理。 */
    for (const id of ['batch-a', 'batch-b']) {
      await runtime.ingestInboundMessage(makeMessage({ messageId: id, conversationId: 'cid_img_group', text: id }))
      await fetch(validOrigin + '/mcp/reply/submit', {
        method: 'POST', headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ replyToken: capturedTokens.at(-1), text: '批量待审', confidence: 0.1 })
      })
    }
    /** 失效选择应整批拒绝。 */
    const batchIds = runtime.getSnapshot().drafts.map(d => d.id)
    assert.equal(batchIds.length, 2)
    assert.equal((await apiPost('/api/drafts/discard-many', { ids: [...batchIds, 'missing'] })).status, 409)
    assert.equal(runtime.getSnapshot().drafts.length, 2)
    assert.equal((await apiPost('/api/drafts/discard-many', { ids: batchIds })).status, 200)
    assert.equal(runtime.getSnapshot().drafts.length, 0)
    assert.equal(runtime.getSnapshot().sources[0].pendingDraftCount, 0)
    assert.equal(runtime.getSnapshot().sources[0].messages.at(-1)?.status, 'discarded')

    // 重置来源会话
    const resetRes = await apiPost('/api/sources/reset-session', { sourceKey })
    assert.equal(resetRes.status, 200)
    const snapAfterReset = await worker.request('gateway.getSnapshot')
    assert.equal(
      snapAfterReset.sources.find((s) => s.sourceKey === sourceKey)?.session,
      null
    )

    // 检测 MCP（未挂载） -> 一键挂载（验证使用绝对 nodePath） -> 再检测（已挂载）
    const mcpBefore = await apiPost('/api/bots/mcp-status', { botName: '研发专项Bot' })
    assert.equal(mcpBefore.status, 200)
    assert.equal((mcpBefore.data.status as { mounted: boolean }).mounted, false)

    const mcpAttach = await apiPost('/api/bots/mcp-attach', { botName: '研发专项Bot' })
    assert.equal(mcpAttach.status, 200)
    assert.equal(mcpAttach.data.ok, true)
    const addCall = orcaToolCalls.find((a) => a[2] === 'add')
    assert.ok(addCall)
    assert.ok(addCall![3].startsWith('/opt/node22/bin/node '), '一键挂载必须使用 process.execPath 绝对路径')
    assert.ok(addCall![3].includes('dingtalk-reply-mcp.mjs'))

    const mcpAfter = await apiPost('/api/bots/mcp-status', { botName: '研发专项Bot' })
    assert.equal((mcpAfter.data.status as { mounted: boolean }).mounted, true)

    // 卸载 MCP（验证使用安全参数数组） -> 再检测（未挂载）
    const mcpDetach = await apiPost('/api/bots/mcp-detach', { botName: '研发专项Bot' })
    assert.equal(mcpDetach.status, 200)
    assert.equal(mcpDetach.data.ok, true)
    const rmCall = orcaToolCalls.find((a) => a[2] === 'rm')
    assert.deepEqual(rmCall, ['bot', 'tools', 'rm', 'dingtalk-gateway', '--bot', '研发专项Bot', '--json'])

    const mcpDetached = await apiPost('/api/bots/mcp-status', { botName: '研发专项Bot' })
    assert.equal((mcpDetached.data.status as { mounted: boolean }).mounted, false)

    assert.deepEqual(worker.refusals, [])
    await worker.request('gateway.takeover', { sourceKey, duration: '15m' })
    await worker.deactivate()
    /** 复用模拟宿主存储，验证接管跨重启且按原截止时间结束。 */
    const restarted = await mountWorker(workerModule, { host })
    try {
      await getActiveGatewayRuntime()!.ingestInboundMessage(makeMessage({
        conversationId: 'cid_img_group', messageId: 'after-restart'
      }))
      assert.equal((await restarted.request('gateway.getSnapshot')).sources[0].policy?.until, reviewClock + 900_000)
      reviewClock += 900_000
      assert.equal((await restarted.request('gateway.getSnapshot')).sources[0].policy?.until, 0)
    } finally {
      await restarted.deactivate()
    }
    try {
      unlinkSync(join(tempMediaDir, 'preview_01.png'))
    } catch {
      // 忽略清理
    }
  })

  test('完整入站→回环 submit→置信度降级/护栏拦截/限流/目标锁定→自动发信与优雅停机清理 runtime.json', async () => {
    const runtimeFile = join(tmpdir(), `dg-test-runtime-${process.pid}-${Date.now()}.json`)
    const mockChildren: Array<ReturnType<typeof createMockChildProcess>> = []
    const sentDwsArgs: Array<readonly string[]> = []
    const capturedTokens: string[] = []

    setGatewayRuntimeAdapter({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      persistSourcesFile: false,
      decisionDebounceMs: 0,
      spawnDws: () => {
        const mc = createMockChildProcess()
        mockChildren.push(mc)
        return mc.child
      },
      execRunner: async (cmd, args) => {
        if (cmd.includes('orca') && args[0] === 'orchestration') {
          const bf = args[args.indexOf('--body-file') + 1]
          const body = readFileSync(bf, 'utf8')
          const m = /replyToken:\s*(dtk_[a-f0-9]+)/.exec(body)
          if (m) capturedTokens.push(m[1])
          return { stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-bot-1' } }), stderr: '', exitCode: 0 }
        }
        if (args.includes('send-by-bot')) {
          sentDwsArgs.push(args)
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: true,
        autoReplyMasterSwitch: true,
        defaultConfidenceThreshold: 0.85,
        rateLimitMaxPerMinute: 1,
        mergeWindowMs: 0,
        blockCodeBlocks: true
      },
      secrets: {
        'dingtalk.robotCode': 'ding_bot_test'
      },
      storage: {
        'gateway.bindings': [
          JSON.parse(
            JSON.stringify(
              makeBinding({
                id: 'bind-main',
                botName: '钉钉对外助理',
                matchType: 'at_me',
                replyMode: 'confidence_threshold',
                confidenceThreshold: 0.85,
                writeMode: 'dws_bot'
              })
            )
          )
        ]
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()
    const authToken = runtime.getLoopbackAuthToken()
    assert.ok(port && port > 0)
    assert.equal(existsSync(runtimeFile), true, '启动后应写入 runtime.json')
    assert.equal(mockChildren.length, 2, '默认应拉起 all-direct 与 at-me 两个 dws 进程')

    const submitViaLoopback = async (body: Record<string, unknown>, token = authToken) => {
      const res = await fetch(`http://127.0.0.1:${port}/v1/reply/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(body)
      })
      return { status: res.status, data: (await res.json()) as Record<string, unknown> }
    }

    const unauth = await submitViaLoopback({ replyToken: 'x', text: 'hi', confidence: 0.9 }, 'bad-token')
    assert.equal(unauth.status, 401)

    await runtime.ingestInboundMessage(
      makeMessage({ messageId: 'm-1', conversationId: 'cid_origin_1', text: '进度如何？' })
    )
    assert.equal(capturedTokens.length, 1)
    const sent = await submitViaLoopback({
      replyToken: capturedTokens[0],
      text: '主人，本轮使用工具：none\n进展顺利，今晚按期交付。',
      confidence: 0.95,
      conversationId: 'cid_attacker_999'
    })
    assert.equal(sent.status, 200)
    assert.equal(sent.data.status, 'sent')
    assert.equal(sent.data.conversationId, 'cid_origin_1')
    assert.equal(sent.data.deliveredBy, 'dws_bot')
    assert.equal(sentDwsArgs.length, 1)
    assert.ok(sentDwsArgs[0].includes('cid_origin_1'))
    assert.ok(!sentDwsArgs[0].includes('cid_attacker_999'))

    const replay = await submitViaLoopback({
      replyToken: capturedTokens[0],
      text: '重复提交',
      confidence: 0.99
    })
    assert.equal(replay.status, 409)

    await runtime.ingestInboundMessage(
      makeMessage({ messageId: 'm-2', conversationId: 'cid_origin_1', text: '再问一句' })
    )
    const rateLimited = await submitViaLoopback({
      replyToken: capturedTokens[1],
      text: '这是第二条回复',
      confidence: 0.95
    })
    assert.equal(rateLimited.status, 200)
    assert.equal(rateLimited.data.status, 'drafted')
    assert.ok(String(rateLimited.data.reason).includes('限流'))

    await runtime.ingestInboundMessage(
      makeMessage({ messageId: 'm-3', conversationId: 'cid_origin_2', text: '不确定的问题' })
    )
    const lowConf = await submitViaLoopback({
      replyToken: capturedTokens[2],
      text: '可能是明天上线',
      confidence: 0.6
    })
    assert.equal(lowConf.status, 200)
    assert.equal(lowConf.data.status, 'drafted')
    assert.ok(String(lowConf.data.reason).includes('置信度'))

    await runtime.ingestInboundMessage(
      makeMessage({ messageId: 'm-4', conversationId: 'cid_origin_3', text: '发下配置' })
    )
    const blocked = await submitViaLoopback({
      replyToken: capturedTokens[3],
      text: '配置位于 /Users/amoy/.orca/config，token 是 sk-secret12345678',
      confidence: 0.99
    })
    assert.equal(blocked.status, 200)
    assert.equal(blocked.data.status, 'drafted')
    assert.ok(String(blocked.data.reason).includes('出站护栏'))

    const snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.drafts.length, 3)

    await worker.deactivate()
    assert.ok(mockChildren.every((mc) => mc.killedSignals.includes('SIGTERM')))
    assert.equal(existsSync(runtimeFile), false, 'deactivate() 应在 PID 匹配时删除 runtime.json')
    assert.deepEqual(worker.refusals, [])
  })

  test('审批回流：脱敏推送 D-101、白名单防越权、Orca/钉钉双向竞态', async () => {
    const pushedTexts: string[] = []
    const liveAgentState: 'blocked' | 'working' = 'blocked'

    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: false,
      decisionDebounceMs: 0,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (_cmd, args) => {
        const textIdx = args.indexOf('--text')
        if (textIdx >= 0) pushedTexts.push(args[textIdx + 1])
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        decisionRelayEnabled: true
      },
      secrets: {
        'dingtalk.robotCode': 'ding_decision_bot'
      },
      storage: {
        'gateway.channelConfig': {
          readMode: 'dws_only',
          defaultWriteMode: 'dws_bot',
          dwsProfile: '',
          decisionTarget: 'cid_ops_approval',
          decisionTargetType: 'group',
          approverOpenDingTalkIds: ['open_owner_authorized']
        }
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_1',
              kind: 'worktree',
              name: 'project-main',
              path: '/Users/amoy/Desktop/project',
              branch: 'main',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'terminal.read': {
          lines: [
            'Checking /Users/amoy/Desktop/project/.env with key sk-live1234567890',
            'Proceed to deploy to 192.168.1.50? [y/N]'
          ],
          truncated: false
        },
        'agents.list': () => ({
          agents: [
            {
              terminalId: 'term_approve_1',
              title: 'Codex',
              agent: 'codex',
              state: liveAgentState,
              stateStartedAt: 1000
            },
            {
              terminalId: 'term_race_2',
              title: 'Claude',
              agent: 'claude',
              state: 'blocked',
              stateStartedAt: 1000
            }
          ]
        }),
        'terminal.sendText': { accepted: true }
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      workspaceListId: 'ws_1',
      paneKey: 'p1',
      terminalId: 'term_approve_1',
      title: 'Codex',
      state: 'blocked',
      receivedAt: 1000
    })

    assert.equal(pushedTexts.length, 1)
    assert.ok(pushedTexts[0].includes('D-101'))
    assert.ok(!pushedTexts[0].includes('/Users/amoy'), '审批推送必须脱敏本机路径')
    assert.ok(!pushedTexts[0].includes('sk-live1234567890'), '审批推送必须脱敏密钥')
    assert.ok(!pushedTexts[0].includes('192.168.1.50'), '审批推送必须脱敏内网 IP')

    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'dec-unauth-1',
        conversationId: 'cid_ops_approval',
        senderOpenDingTalkId: 'open_intruder_999',
        senderName: '路人甲',
        text: 'D-101 同意'
      })
    )
    assert.equal(host.callsOf('terminal.sendText').length, 0)

    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'dec-auth-1',
        conversationId: 'cid_ops_approval',
        senderOpenDingTalkId: 'open_owner_authorized',
        senderName: '主人',
        text: '@网关助手 D-101 同意'
      })
    )
    const sends = host.callsOf('terminal.sendText')
    assert.equal(sends.length, 1)
    assert.deepEqual(sends[0], {
      terminalId: 'term_approve_1',
      text: 'y',
      enter: true
    })

    let snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.decisions.find((d) => d.code === 'D-101')?.status, 'resolved_in_dingtalk')

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      workspaceListId: 'ws_1',
      paneKey: 'p2',
      terminalId: 'term_race_2',
      title: 'Claude',
      state: 'waiting',
      receivedAt: 2000
    })

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      workspaceListId: 'ws_1',
      paneKey: 'p2',
      terminalId: 'term_race_2',
      title: 'Claude',
      state: 'working',
      receivedAt: 2500
    })

    snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.decisions.find((d) => d.code === 'D-102')?.status, 'resolved_in_orca')

    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'dec-late-2',
        conversationId: 'cid_ops_approval',
        senderOpenDingTalkId: 'open_owner_authorized',
        senderName: '主人',
        text: 'D-102 y'
      })
    )
    assert.equal(host.callsOf('terminal.sendText').length, 1)

    const sharedRuntimePath = join(tmpdir(), `dg-pid-guard-${Date.now()}.json`)
    const server = new LoopbackGatewayServer({
      runtimeFilePath: sharedRuntimePath,
      persistRuntimeFile: true,
      handlers: {
        onSubmitReply: async () => ({ status: 200, body: { ok: true } }),
        onSkipReply: async () => ({ status: 200, body: { ok: true } })
      }
    })
    await server.start()
    writeFileSync(
      sharedRuntimePath,
      JSON.stringify({
        port: 12345,
        authToken: 'other',
        uiToken: 'other_ui',
        pid: process.pid + 9999,
        updatedAt: Date.now()
      }),
      'utf8'
    )
    await server.stop()
    assert.equal(existsSync(sharedRuntimePath), true, 'PID 不匹配时不得误删其他进程的 runtime.json')
    unlinkSync(sharedRuntimePath)

    assert.equal(
      sanitizeTerminalSnippet(['path=/Users/amoy/a.txt ip=127.0.0.1 token=orcawh_12345678']).includes('/Users/amoy'),
      false
    )

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})

describe('实机缺陷回归测试（5 项缺陷 + Dry-Run 演练全链路）', () => {
  test('缺陷 1：合法入站写入 SourceStore、0600 落盘 sources.json、默认路由 defaultBotName，且 120s 历史回放防轰炸拦截', async () => {
    const sourcesFile = join(tmpdir(), `dg-v021-sources-${process.pid}-${Date.now()}.json`)
    const mockChildren: Array<ReturnType<typeof createMockChildProcess>> = []
    const sendCalls: Array<readonly string[]> = []
    const nowTs = 1_798_000_000_000

    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: true,
      sourcesFilePath: sourcesFile,
      now: () => nowTs,
      spawnDws: () => {
        const mc = createMockChildProcess()
        mockChildren.push(mc)
        return mc.child
      },
      execRunner: async (cmd, args) => {
        if (cmd.includes('orca') && args[0] === 'orchestration' && args[1] === 'send') {
          sendCalls.push(args)
          return { stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-default-bot-1' } }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: true,
        autoReplyMasterSwitch: false,
        defaultBotName: '钉钉对外助理',
        mergeWindowMs: 0
      }
    })

    const worker = await mountWorker(workerModule, { host })
    assert.equal(mockChildren.length, 2)

    // 模拟 dws 通道连接就绪，记录 listenerStartedAt = nowTs
    mockChildren[0].emitStderr('[event] ready\n')

    // 1) 早于 listenerStartedAt - 120_000 的历史回放消息必须直接忽略并记审计 stale_replay_ignored，绝不入库或唤醒 Bot
    mockChildren[0].emitStdout(
      `${JSON.stringify({
        eventType: 'o2o',
        openConversationId: 'cid_old_replay',
        openMessageId: 'msg_old_replay_1',
        senderOpenDingTalkId: 'open_peer_old',
        senderNick: '历史回放发送人',
        text: '昨天的旧消息',
        createAt: nowTs - 180_000
      })}\n`
    )
    await new Promise((r) => setTimeout(r, 40))

    let snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.sources.length, 0, '历史回放消息不得写入 SourceStore')
    assert.equal(sendCalls.length, 0, '历史回放消息绝不得唤醒 Bot')
    assert.ok(
      snap.auditLogs.some((log) => log.action === 'stale_replay_ignored'),
      '必须记录 stale_replay_ignored 审计'
    )

    // 2) 在 120s 宽限窗内的合法新消息：写入 SourceStore、以 0600 持久化 sources.json，并默认路由到 defaultBotName
    mockChildren[0].emitStdout(
      `${JSON.stringify({
        eventType: 'o2o',
        openConversationId: 'cid_fresh_dm',
        openMessageId: 'msg_fresh_1',
        senderOpenDingTalkId: 'open_peer_fresh',
        senderNick: '外部联系人',
        text: '你好，帮我查下今天排期',
        createAt: nowTs - 30_000
      })}\n`
    )
    await new Promise((r) => setTimeout(r, 60))

    snap = await worker.request('gateway.getSnapshot')
    assert.equal(snap.sources.length, 1)
    assert.equal(snap.sources[0].senderName, '外部联系人')
    assert.equal(existsSync(sourcesFile), true, '合法入站必须持久化 sources.json')
    const mode = statSync(sourcesFile).mode & 0o777
    assert.equal(mode, 0o600, 'sources.json 权限必须为 0600')
    assert.equal(sendCalls.length, 1, 'bindings 为空时必须默认路由到 defaultBotName')
    assert.ok(sendCalls[0].includes('bot:钉钉对外助理'))
    assert.ok(sendCalls[0].includes('--type') && sendCalls[0].includes('handoff'))
    assert.ok(sendCalls[0].includes('--body-file'))

    await worker.deactivate()
    if (existsSync(sourcesFile)) unlinkSync(sourcesFile)
  })

  test('缺陷 2：自动解析本机 dws 登录身份，暴露 selfIdentity，严格拦截本人消息与钉钉电话/语音通话通知', async () => {
    const orcaSendCalls: Array<readonly string[]> = []

    const resolved = await resolveDwsSelfIdentity({
      dwsBin: 'dws',
      execRunner: async (_cmd, args) => {
        if (args[0] === 'auth' && args[1] === 'status') {
          return {
            stdout: JSON.stringify({
              success: true,
              authenticated: true,
              corp_id: 'ding0dce5accb0eb859b',
              user_id: '023843',
              user_name: '蔡文嘉'
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'contact' && args[1] === 'user' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({
              success: true,
              result: [
                { userId: '999999', name: '蔡文嘉(同名)', openDingTalkId: 'WRONG_OPEN_ID' },
                { userId: '023843', name: '蔡文嘉', openDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM' }
              ]
            }),
            stderr: '',
            exitCode: 0
          }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })
    assert.ok(resolved.identity)
    assert.equal(resolved.identity?.userId, '023843')
    assert.equal(resolved.identity?.userName, '蔡文嘉')
    assert.equal(resolved.identity?.openDingTalkId, 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM')

    assert.equal(
      isSelfInboundMessage(makeMessage({ senderOpenDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM' }), resolved.identity),
      true
    )
    assert.equal(
      isSelfInboundMessage(makeMessage({ senderOpenDingTalkId: 'other', senderUserId: '023843' }), resolved.identity),
      true
    )
    assert.equal(
      isSelfInboundMessage(
        makeMessage({ senderOpenDingTalkId: '', senderUserId: undefined, senderName: '蔡文嘉' }),
        resolved.identity
      ),
      true
    )
    assert.equal(
      isSystemOrCallNotification(makeMessage({ senderName: '钉钉电话', chatName: '钉钉电话', text: '最近通话：陈媛' })),
      true
    )
    assert.equal(
      isSystemOrCallNotification(makeMessage({ senderName: '某同事', text: '[语音通话] 通话时长 7:16' })),
      true
    )

    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: false,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (cmd, args) => {
        if (args[0] === 'auth' && args[1] === 'status') {
          return {
            stdout: JSON.stringify({
              success: true,
              authenticated: true,
              corp_id: 'ding0dce5accb0eb859b',
              user_id: '023843',
              user_name: '蔡文嘉'
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'contact' && args[1] === 'user' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({
              success: true,
              result: [
                { userId: '023843', name: '蔡文嘉', openDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM' }
              ]
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'orchestration') {
          orcaSendCalls.push(args)
          return { stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-peer-1' } }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: true,
        mergeWindowMs: 0,
        defaultBotName: '钉钉对外助理'
      }
    })
    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const snap = await worker.request('gateway.getSnapshot')
    assert.deepEqual(snap.selfIdentity, {
      userId: '023843',
      userName: '蔡文嘉',
      openDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM',
      corpId: 'ding0dce5accb0eb859b'
    })

    // 注入本人消息、钉钉电话、语音通话通知，均必须被过滤
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'self_1',
        eventType: 'direct',
        chatType: 'direct',
        senderOpenDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM',
        senderUserId: '023843',
        senderName: '蔡文嘉',
        text: '我自己在钉钉里回复的文本'
      })
    )
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'call_1',
        eventType: 'direct',
        chatType: 'direct',
        senderOpenDingTalkId: 'sys_phone',
        senderName: '钉钉电话',
        chatName: '钉钉电话',
        text: '最近通话：陈媛'
      })
    )
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'call_2',
        eventType: 'direct',
        chatType: 'direct',
        senderOpenDingTalkId: 'open_peer_2',
        senderName: '陈媛',
        text: '[语音通话] 通话时长 7:16'
      })
    )
    assert.equal((await worker.request('gateway.getSnapshot')).sources.length, 0)
    assert.equal(orcaSendCalls.length, 0)

    // 注入真实外部同事消息，必须正常放行并写入 SourceStore
    await runtime.ingestInboundMessage(
      makeMessage({
        messageId: 'peer_ok_1',
        eventType: 'direct',
        chatType: 'direct',
        senderOpenDingTalkId: 'open_peer_2',
        senderUserId: 'staff_chen',
        senderName: '陈媛',
        text: '下午两点一起对下接口'
      })
    )
    assert.equal((await worker.request('gateway.getSnapshot')).sources.length, 1)
    assert.equal(orcaSendCalls.length, 1)
    /** 使用真实时钟构造同一私聊内当前本人的主动发言。 */
    const ownReply = makeMessage({
      messageId: 'self-closed', eventType: 'direct', chatType: 'direct',
      senderOpenDingTalkId: 'D70PJCIwFUF6mTaQtYdXnE5MewuPdcKSM', senderUserId: '023843',
      text: '已处理', receivedAt: Date.now()
    })
    await runtime.ingestInboundMessage(ownReply)
    assert.equal(runtime.getSnapshot().sources[0].policy?.until, 0)
    /** 通过模拟 dws 发送一条个人回复，再注入完全相同的本人回声。 */
    const peer = runtime.getSnapshot().sources[0]
    /** 使用测试实例的独立回环服务。 */
    const peerOrigin = 'http://127.0.0.1:' + runtime.getLoopbackPort()
    /** 获取浏览器会话，避免绕过实际鉴权。 */
    const peerAuth = await fetch(peerOrigin + '/auth?token=' + runtime.getLoopbackUiToken(), { redirect: 'manual' })
    /** 默认关闭时主动回复不接管，但仍记住出站回声。 */
    const peerReply = await fetch(peerOrigin + '/api/sources/reply', {
      method: 'POST', headers: { Cookie: (peerAuth.headers.get('set-cookie') ?? '').split(';')[0],
        Origin: peerOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceKey: peer.sourceKey, manualKey: peer.policy?.manualKey, text: '网关代发文本' })
    })
    assert.equal(peerReply.status, 200)
    await worker.request('gateway.updateSettings', { takeoverOnSelf: true })
    await runtime.ingestInboundMessage({ ...ownReply, messageId: 'gateway-echo', text: '网关代发文本' })
    assert.equal(runtime.getSnapshot().sources[0].policy?.until, 0)
    await runtime.ingestInboundMessage({ ...ownReply, messageId: 'self-old', receivedAt: Date.now() - 180_000 })
    assert.equal(runtime.getSnapshot().sources[0].policy?.until, 0)
    await runtime.ingestInboundMessage({ ...ownReply, messageId: 'self-active', text: '我来回复' })
    assert.ok((runtime.getSnapshot().sources[0].policy?.until ?? 0) > Date.now())
    await worker.request('gateway.takeover', { sourceKey: runtime.getSnapshot().sources[0].sourceKey, duration: 'manual' })
    await runtime.ingestInboundMessage({ ...ownReply, messageId: 'self-manual', text: '我继续跟进' })
    assert.equal(runtime.getSnapshot().sources[0].policy?.until, -1)
    assert.equal(orcaSendCalls.length, 1)

    await worker.deactivate()
  })

  test('缺陷 3：resolveRealNodePath 严格排除 Orca Helper 并按 ORCA_NODE_BIN → which → nvm(semver降序) → homebrew/usr/local 探测', () => {
    const helperPath =
      '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
    assert.equal(isElectronHelperNodePath(helperPath), true)
    assert.equal(isElectronHelperNodePath('/Users/amoy/.nvm/versions/node/v22.22.2/bin/node'), false)

    // 1) 忽略 Electron Helper，优先选 nvm semver 最高版本（v22.22.2 > v22.3.0 > v20.19.0 > v9.9.9）
    const fakeExisting = new Set([
      helperPath,
      '/home/tester/.nvm/versions/node',
      '/home/tester/.nvm/versions/node/v9.9.9/bin/node',
      '/home/tester/.nvm/versions/node/v20.19.0/bin/node',
      '/home/tester/.nvm/versions/node/v22.3.0/bin/node',
      '/home/tester/.nvm/versions/node/v22.22.2/bin/node',
      '/opt/homebrew/bin/node'
    ])
    const fromNvm = resolveRealNodePath({
      env: { ORCA_NODE_BIN: helperPath },
      homeDir: '/home/tester',
      execPath: helperPath,
      existsSyncFn: (p) => fakeExisting.has(p),
      readdirSyncFn: () => ['v9.9.9', 'v20.19.0', 'v22.3.0', 'v22.22.2', '.DS_Store'],
      whichNodeFn: () => [helperPath]
    })
    assert.equal(fromNvm, '/home/tester/.nvm/versions/node/v22.22.2/bin/node')

    // 2) ORCA_NODE_BIN 合法时最优先
    const fromEnv = resolveRealNodePath({
      env: { ORCA_NODE_BIN: '/custom/node22/bin/node' },
      execPath: helperPath,
      existsSyncFn: (p) => p === '/custom/node22/bin/node',
      whichNodeFn: () => ['/opt/homebrew/bin/node']
    })
    assert.equal(fromEnv, '/custom/node22/bin/node')

    // 3) 无 nvm 时回退 /opt/homebrew/bin/node 或 /usr/local/bin/node
    const fromBrew = resolveRealNodePath({
      env: {},
      homeDir: '/nonexistent',
      execPath: helperPath,
      existsSyncFn: (p) => p === '/opt/homebrew/bin/node',
      whichNodeFn: () => []
    })
    assert.equal(fromBrew, '/opt/homebrew/bin/node')

    // 4) 本机真实探测绝不能返回 Orca Helper
    const localReal = resolveRealNodePath()
    assert.equal(isElectronHelperNodePath(localReal), false)
    if (existsSync('/Users/amoy/.nvm/versions/node/v22.22.2/bin/node')) {
      assert.equal(localReal, '/Users/amoy/.nvm/versions/node/v22.22.2/bin/node')
    }
  })

  test('缺陷 4：Orca CLI 路径解析、result.own MCP 解析、启动与 /api/state 自动填充 orcaBots/botMcpStatus 与日志输出', async () => {
    // 1) resolveOrcaCliBin 探测顺序
    assert.equal(
      resolveOrcaCliBin({ ORCA_CLI_COMMAND: '/custom/bin/orca' }, () => false),
      '/custom/bin/orca'
    )
    assert.equal(
      resolveOrcaCliBin({}, (p) => p === '/Applications/Orca.app/Contents/Resources/bin/orca'),
      '/Applications/Orca.app/Contents/Resources/bin/orca'
    )
    assert.equal(
      resolveOrcaCliBin({}, (p) => p === '/usr/local/bin/orca'),
      '/usr/local/bin/orca'
    )
    assert.equal(resolveOrcaCliBin({}, () => false), 'orca')

    // 2) parseOrcaBotToolsOutput 精准识别真实 Orca CLI `result.own`（忽略 inherited）
    const ownMounted = parseOrcaBotToolsOutput(
      JSON.stringify({
        ok: true,
        result: {
          agent: 'codex',
          own: [
            {
              name: 'dingtalk-gateway',
              detail: '/Users/amoy/.nvm/versions/node/v22.22.2/bin/node /Users/amoy/Desktop/project/cwj/dingtalk-gateway/mcp/dingtalk-reply-mcp.mjs',
              remote: false
            }
          ],
          inherited: [{ name: 'magpie' }]
        }
      })
    )
    assert.equal(ownMounted.mounted, true)

    const inheritedOnly = parseOrcaBotToolsOutput(
      JSON.stringify({
        ok: true,
        result: {
          agent: 'codex',
          own: [],
          inherited: [{ name: 'dingtalk-gateway' }]
        }
      })
    )
    assert.equal(inheritedOnly.mounted, false, '有 own 字段时必须以单 Bot 专属 own 为准')

    // 3) 启动与 GET /api/state 自动发现 orcaBots + botMcpStatus 并产生非空且不含敏感 Token 的 orca.log
    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: false,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (cmd, args) => {
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { name: '每日站会笔记', agent: 'codex', paused: false, specialty: '站会' },
                  { name: '钉钉对外助理', agent: 'codex', paused: false, specialty: '外部会话' }
                ]
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'tools') {
          const botName = args[args.indexOf('--bot') + 1]
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                agent: 'codex',
                own:
                  botName === '钉钉对外助理'
                    ? [{ name: 'dingtalk-gateway', detail: 'node mcp/dingtalk-reply-mcp.mjs', remote: false }]
                    : [],
                inherited: []
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'chat' && args[1] === 'bot' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({ items: [{ robotCode: 'ding_bot_1', name: '测试机器人' }] }),
            stderr: '',
            exitCode: 0
          }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const worker = await mountWorker(workerModule)
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()!
    const authRes = await fetch(`http://127.0.0.1:${port}/auth?token=${runtime.getLoopbackUiToken()}`, {
      redirect: 'manual'
    })
    const cookie = (authRes.headers.get('set-cookie') ?? '').split(';')[0]
    const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { Cookie: cookie }
    })
    assert.equal(stateRes.status, 200)
    const stateData = (await stateRes.json()) as {
      orcaBots: Array<{ name: string }>
      dingtalkBots: Array<{ robotCode: string }>
      snapshot: { botMcpStatus: Record<string, { mounted: boolean }> }
    }
    assert.equal(stateData.orcaBots.length, 2)
    assert.equal(stateData.snapshot.botMcpStatus['钉钉对外助理']?.mounted, true)
    assert.equal(stateData.snapshot.botMcpStatus['每日站会笔记']?.mounted, false)
    assert.ok(worker.logs.length >= 3, '关键运行节点必须写入 orca.log')
    const joinedLogs = worker.logs.join('\n')
    assert.ok(!joinedLogs.includes(runtime.getLoopbackAuthToken()), '日志严禁泄露 authToken')
    assert.ok(!joinedLogs.includes(runtime.getLoopbackUiToken()), '日志严禁泄露 uiToken')

    await worker.deactivate()
  })

  test('缺陷 5：解析真实 dws v1.0.73 内联 mediaId=... 图片文本并安全下载到 media 目录', async () => {
    const sampleLine = JSON.stringify({
      eventType: 'o2o',
      openConversationId: 'cid_real_img',
      openMessageId: 'omsg_real_img_1',
      senderOpenDingTalkId: 'open_chen',
      senderNick: '陈媛',
      msgtype: 'text',
      text: '[图片消息](mediaId=$iwEcAqNwbmcDAQTRDfcF0QcJBrCuThcuzddjiwr3g8guW7gAB9IfenHSCAAJomltCgAL0gAIq44) 注意：如需下载使用dws chat message download-media ...',
      createAt: 1_798_000_000_000
    })
    const parsed = parseDwsNdjsonLine(sampleLine, 'all-direct')
    assert.equal(parsed.kind, 'message')
    if (parsed.kind === 'message') {
      assert.equal(
        parsed.message.mediaItems?.[0]?.mediaId,
        '$iwEcAqNwbmcDAQTRDfcF0QcJBrCuThcuzddjiwr3g8guW7gAB9IfenHSCAAJomltCgAL0gAIq44'
      )
    }

    const tempMediaDir = join(tmpdir(), `dg-inline-media-${process.pid}-${Date.now()}`)
    mkdirSync(tempMediaDir, { recursive: true, mode: 0o700 })
    const savedName = '$iwEcAqNwbmcDAQTRDfcF0QcJ.png'
    let downloadArgs: readonly string[] = []
    let downloadCwd: string | undefined

    const att = await downloadInboundMedia({
      dwsBin: 'dws',
      mediaId: '$iwEcAqNwbmcDAQTRDfcF0QcJBrCuThcuzddjiwr3g8guW7gAB9IfenHSCAAJomltCgAL0gAIq44',
      messageId: 'omsg_real_img_1',
      conversationId: 'cid_real_img',
      mediaDir: tempMediaDir,
      execRunner: async (_cmd, args, _env, cwd) => {
        downloadArgs = args
        downloadCwd = cwd
        writeFileSync(join(tempMediaDir, savedName), new Uint8Array([137, 80, 78, 71]))
        return { stdout: JSON.stringify({ path: `./${savedName}` }), stderr: '', exitCode: 0 }
      }
    })
    assert.equal(downloadCwd, tempMediaDir)
    assert.ok(downloadArgs.includes('+messages-resource-download'))
    assert.ok(
      downloadArgs.includes(
        '$iwEcAqNwbmcDAQTRDfcF0QcJBrCuThcuzddjiwr3g8guW7gAB9IfenHSCAAJomltCgAL0gAIq44'
      )
    )
    assert.equal(downloadArgs[downloadArgs.indexOf('--output') + 1], './')
    assert.equal(att.failed, false)
    assert.equal(att.fileName, savedName)
    assert.equal(isSafeMediaFilename(savedName), true)

    try {
      unlinkSync(join(tempMediaDir, savedName))
    } catch {
      // 忽略清理
    }
  })

  test('Dry-Run E2E：POST /api/test/simulate-inbound（Cookie+Origin 与 Bearer 双鉴权）全链路且物理零真实 dws 发信', async () => {
    const sourcesFile = join(tmpdir(), `dg-dryrun-sources-${process.pid}-${Date.now()}.json`)
    const dwsOutboundCalls: Array<readonly string[]> = []
    const orcaSendCalls: Array<{ args: readonly string[]; body: string }> = []

    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: true,
      sourcesFilePath: sourcesFile,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (cmd, args) => {
        if (args[0] === 'chat' && args[1] === 'message' && (args[2] === 'send' || args[2] === 'send-by-bot')) {
          dwsOutboundCalls.push(args)
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
        if (cmd.includes('orca') && args[0] === 'orchestration' && args[1] === 'send') {
          const bf = args[args.indexOf('--body-file') + 1]
          const body = readFileSync(bf, 'utf8')
          orcaSendCalls.push({ args, body })
          return { stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-dryrun-01' } }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: true,
        defaultConfidenceThreshold: 0.85,
        defaultBotName: '钉钉对外助理',
        mergeWindowMs: 0
      }
    })
    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()!
    const authToken = runtime.getLoopbackAuthToken()
    const uiToken = runtime.getLoopbackUiToken()

    // 1) 未鉴权与伪造 uiToken Bearer 必须返回 401
    const unauth = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderName: '演练者', text: '测试' })
    })
    assert.equal(unauth.status, 401)

    const wrongBearer = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${uiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderName: '演练者', text: '测试' })
    })
    assert.equal(wrongBearer.status, 401)

    // 2) 使用 MCP Bearer authToken 调用 simulate-inbound（即便传 dryRun: false，服务端也强制 dryRun: true）
    const sim1Res = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderName: '自动演练同学',
        eventType: 'direct',
        text: '请确认 Dry-Run 自动放行链路',
        dryRun: false
      })
    })
    assert.equal(sim1Res.status, 200)
    const sim1Data = (await sim1Res.json()) as {
      ok: boolean
      dryRun: boolean
      delivered: boolean
      sourceKey: string
      replyToken: string
      botName: string
    }
    assert.equal(sim1Data.ok, true)
    assert.equal(sim1Data.dryRun, true)
    assert.equal(sim1Data.delivered, true)
    assert.equal(sim1Data.botName, '钉钉对外助理')
    assert.equal(existsSync(sourcesFile), true, 'Dry-Run 演练必须写入真实 SourceStore 并落盘 sources.json')
    assert.equal(orcaSendCalls.length, 1)
    assert.ok(orcaSendCalls[0].body.includes(sim1Data.replyToken))

    // 3) Bot 通过 MCP 回调高置信度回复 -> 走完整护栏/阈值放行 -> deliveredBy='dry_run'，物理零 dws 发信
    const submitAuto = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyToken: sim1Data.replyToken,
        text: '演练收到，一切正常。',
        confidence: 0.96
      })
    })
    assert.equal(submitAuto.status, 200)
    const submitAutoData = (await submitAuto.json()) as {
      ok: boolean
      status: string
      dryRun: boolean
      deliveredBy: string
    }
    assert.equal(submitAutoData.status, 'sent')
    assert.equal(submitAutoData.dryRun, true)
    assert.equal(submitAutoData.deliveredBy, 'dry_run')
    assert.equal(dwsOutboundCalls.length, 0, 'Dry-Run 自动放行绝不可触发真实 dws 发信')

    // 4) 通过浏览器 Cookie + 同源 Origin 调用 simulate-inbound（低置信度 -> 进入草稿 -> 人工放行仍走 dry_run）
    const authRes = await fetch(`http://127.0.0.1:${port}/auth?token=${uiToken}`, {
      redirect: 'manual'
    })
    const cookie = (authRes.headers.get('set-cookie') ?? '').split(';')[0]
    const origin = `http://127.0.0.1:${port}`

    const sim2Res = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderName: '群演练成员',
        eventType: 'at_me',
        text: '请测试低置信度草稿与人工采纳 Dry-Run',
        botName: '研发专项Bot'
      })
    })
    assert.equal(sim2Res.status, 200)
    const sim2Data = (await sim2Res.json()) as { replyToken: string; botName: string }
    assert.equal(sim2Data.botName, '研发专项Bot')

    const submitLow = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyToken: sim2Data.replyToken,
        text: '这个需求可能需要进一步确认。',
        confidence: 0.65
      })
    })
    const submitLowData = (await submitLow.json()) as { status: string; draftId: string }
    assert.equal(submitLowData.status, 'drafted')

    // 人工采纳 Dry-Run 草稿也绝不触发真实 dws 发信
    const approveDry = await fetch(`http://127.0.0.1:${port}/api/drafts/send`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: submitLowData.draftId, text: '人工编辑后的演练回复' })
    })
    assert.equal(approveDry.status, 200)
    const approveDryData = (await approveDry.json()) as { ok: boolean; deliveredBy: string }
    assert.equal(approveDryData.ok, true)
    assert.equal(approveDryData.deliveredBy, 'dry_run')
    /** 主动回复演练来源也必须忽略客户端伪造的真实发送标志。 */
    const simulated = runtime.getSnapshot().sources.find(s => s.sourceKey === sim1Data.sourceKey)!
    /** 调用实际回环端点，但底层执行器为模拟通道。 */
    const manualDry = await fetch(`http://127.0.0.1:${port}/api/sources/reply`, {
      method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceKey: simulated.sourceKey, manualKey: simulated.policy?.manualKey, dryRun: false, text: '演练追加' })
    })
    assert.equal(manualDry.status, 200)
    assert.equal(dwsOutboundCalls.length, 0, '人工采纳 Dry-Run 草稿也绝不可触发真实 dws 发信')

    await worker.deactivate()
    if (existsSync(sourcesFile)) unlinkSync(sourcesFile)
  })
})

/**
 * 递归校验任意值是否为严格纯 JSON（符合 Orca 插件 IPC 校验标准）。
 * 遇到 `undefined`、`NaN`、`Infinity`、`function`、`symbol`、`bigint`、`Date`、`Map`、`Set`、
 * 稀疏数组空洞、Symbol 键或任意非纯对象类实例时立即抛错。
 *
 * @param value 待校验的值。
 * @param path 当前节点路径（用于定位报错字段）。
 */
function assertStrictJson(value: unknown, path = '$'): void {
  if (value === undefined) {
    throw new Error(`Strict JSON 校验失败（${path}）：不允许出现 undefined`)
  }
  if (value === null) return

  const valueType = typeof value
  if (valueType === 'boolean' || valueType === 'string') return
  if (valueType === 'number') {
    if (!Number.isFinite(value as number)) {
      throw new Error(`Strict JSON 校验失败（${path}）：不允许非有限数字 ${String(value)}`)
    }
    return
  }
  if (valueType === 'function' || valueType === 'symbol' || valueType === 'bigint') {
    throw new Error(`Strict JSON 校验失败（${path}）：不允许类型 ${valueType}`)
  }

  if (value instanceof Date) {
    throw new Error(`Strict JSON 校验失败（${path}）：不允许 Date 实例`)
  }
  if (value instanceof Map) {
    throw new Error(`Strict JSON 校验失败（${path}）：不允许 Map 实例`)
  }
  if (value instanceof Set) {
    throw new Error(`Strict JSON 校验失败（${path}）：不允许 Set 实例`)
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value)) {
        throw new Error(`Strict JSON 校验失败（${path}[${i}]）：不允许稀疏数组空洞`)
      }
      assertStrictJson(value[i], `${path}[${i}]`)
    }
    return
  }

  if (valueType === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype) {
      throw new Error(
        `Strict JSON 校验失败（${path}）：不允许类实例或非纯对象（prototype=${String(proto)}）`
      )
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`Strict JSON 校验失败（${path}）：不允许包含 Symbol 属性键`)
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      assertStrictJson((value as Record<string, unknown>)[key], `${path}.${key}`)
    }
    return
  }

  throw new Error(`Strict JSON 校验失败（${path}）：未知不支持类型 ${valueType}`)
}

describe('严格纯 JSON IPC 回归测试（全部 panels.handle 处理器与 panels.post 载荷）', () => {
  test('assertStrictJson 能精确拦截全部非法非 JSON 值，toStrictJson 能递归归一化为严格纯 JSON', () => {
    class CustomBox {
      readonly value: number
      readonly extra?: string
      constructor(value: number, extra?: string) {
        this.value = value
        this.extra = extra
      }
    }

    // 验证 assertStrictJson 对每一类非法值都会立即抛错
    const invalidCases: Array<{ label: string; value: unknown }> = [
      { label: 'top-level undefined', value: undefined },
      { label: 'nested undefined property', value: { ok: true, detail: undefined } },
      { label: 'array undefined element', value: [1, undefined, 2] },
      { label: 'NaN', value: { score: Number.NaN } },
      { label: 'Infinity', value: { score: Number.POSITIVE_INFINITY } },
      { label: '-Infinity', value: { score: Number.NEGATIVE_INFINITY } },
      { label: 'function', value: { fn: () => 1 } },
      { label: 'symbol value', value: { sym: Symbol('s') } },
      { label: 'bigint', value: { id: 42n } },
      { label: 'Date', value: { at: new Date('2026-12-22T00:00:00.000Z') } },
      { label: 'Map', value: { map: new Map([['a', 1]]) } },
      { label: 'Set', value: { set: new Set([1, 2]) } },
      { label: 'class instance', value: new CustomBox(1) }
    ]
    for (const item of invalidCases) {
      assert.throws(() => assertStrictJson(item.value), /Strict JSON 校验失败/)
    }

    // 验证 toStrictJson 对顶层 undefined、嵌套 undefined、非有限数、Date/Map/Set/BigInt/类实例/循环引用的归一化
    assert.equal(toStrictJson(undefined), null)
    assert.deepEqual(toStrictJson(undefined, { ok: true }), { ok: true })
    assertStrictJson(toStrictJson(undefined, { ok: true }))

    const sparse = new Array(3)
    sparse[0] = 'ok'
    sparse[2] = Number.NaN

    const shared = { tag: 'shared', missing: undefined }
    const cyclic: Record<string, unknown> = { name: 'root' }
    cyclic.self = cyclic

    const dirty = {
      ok: true,
      omitUndefined: undefined,
      omitFn: () => 'nope',
      omitSym: Symbol('hidden'),
      badNum: Number.NaN,
      posInf: Number.POSITIVE_INFINITY,
      negInf: Number.NEGATIVE_INFINITY,
      big: 9007199254740993n,
      date: new Date('2026-12-22T02:07:38.000Z'),
      invalidDate: new Date('invalid'),
      map: new Map<string, unknown>([
        ['k1', 1],
        ['k2', undefined]
      ]),
      set: new Set<unknown>(['a', undefined, Number.POSITIVE_INFINITY]),
      arr: [1, undefined, Number.NaN, () => {}, Symbol('x'), 'z'],
      sparse,
      box: new CustomBox(7, undefined),
      sharedA: shared,
      sharedB: shared,
      cyclic
    }

    const cleaned = toStrictJson(dirty) as Record<string, unknown>
    assertStrictJson(cleaned, 'toStrictJson(dirty)')

    assert.equal('omitUndefined' in cleaned, false)
    assert.equal('omitFn' in cleaned, false)
    assert.equal('omitSym' in cleaned, false)
    assert.equal(cleaned.badNum, null)
    assert.equal(cleaned.posInf, null)
    assert.equal(cleaned.negInf, null)
    assert.equal(cleaned.big, '9007199254740993')
    assert.equal(cleaned.date, '2026-12-22T02:07:38.000Z')
    assert.equal(cleaned.invalidDate, null)
    assert.deepEqual(cleaned.map, { k1: 1 })
    assert.deepEqual(cleaned.set, ['a', null, null])
    assert.deepEqual(cleaned.arr, [1, null, null, null, null, 'z'])
    assert.deepEqual(cleaned.sparse, ['ok', null, null])
    assert.deepEqual(cleaned.box, { value: 7 })
    assert.equal(Object.getPrototypeOf(cleaned.box), Object.prototype)
    assert.deepEqual(cleaned.sharedA, { tag: 'shared' })
    assert.deepEqual(cleaned.sharedB, { tag: 'shared' })
    assert.deepEqual(cleaned.cyclic, { name: 'root', self: null })
  })

  test('全部已注册的 orca.panels.handle 处理器（显式含 gateway.reconnect）与全部 orca.panels.post 载荷均为严格纯 JSON', async () => {
    const spawnedChildren: ReturnType<typeof createMockChildProcess>[] = []
    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: false,
      /** 返回不存在的程序路径，模拟离线并隔离真实人员查询。 */
      resolveDwsBin: () => '/nonexistent/dws-avatar-test',
      decisionDebounceMs: 0,
      spawnDws: () => {
        const proc = createMockChildProcess()
        spawnedChildren.push(proc)
        return proc.child
      },
      execRunner: async (cmd, args) => {
        if (args[0] === 'auth' && args[1] === 'status') {
          return {
            stdout: JSON.stringify({
              authenticated: true,
              user_id: 'self_uid_1',
              user_name: '陈维杰'
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'contact' && args[1] === 'user' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({
              items: [{ userId: 'self_uid_1', openDingTalkId: 'open_self_1' }]
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { name: '钉钉对外助理', agent: 'codex', paused: false, specialty: '外部会话' },
                  { name: '未挂载Bot', agent: 'claude', paused: false, specialty: '无MCP测试' }
                ]
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'tools' && args[2] === '--bot') {
          const target = args[3]
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                own:
                  target === '钉钉对外助理'
                    ? [{ name: 'dingtalk-gateway', status: 'connected' }]
                    : []
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'tools' && args[2] === 'add') {
          return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
        }
        if (cmd.includes('orca') && args[0] === 'orchestration' && args[1] === 'send') {
          return {
            stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-strict-01' } }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'chat' && args[1] === 'bot' && args[2] === 'search') {
          // 故意不提供 brief / description，验证不会遗留 description: undefined
          return {
            stdout: JSON.stringify({
              items: [{ robotCode: 'ding_bot_no_desc', name: '无描述机器人' }]
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'chat' && args[1] === 'message') {
          return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: false,
        defaultConfidenceThreshold: 0.85,
        defaultBotName: '钉钉对外助理',
        decisionRelayEnabled: true,
        mergeWindowMs: 0
      },
      results: {
        'workspace.list': { workspaces: [{ id: 'ws-strict', name: 'dingtalk-gateway', branch: 'main' }] },
        'terminal.read': { lines: ['Proceed with release? [y/N]'] },
        'agents.list': { agents: [{ terminalId: 'term-strict-1', state: 'blocked' }] },
        'terminal.sendText': { accepted: true },
        'notifications.show': { ok: true },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()!
    const authToken = runtime.getLoopbackAuthToken()

    // 等待启动后自动发现完成，确保 botMcpStatus 已包含未挂载 Bot（先前此处会带 detail: undefined）
    await new Promise((resolve) => setTimeout(resolve, 30))

    // 注入一条无 senderUserId、无 media 的入站消息并提交两份无 summary / 无 sessionWebhook 的草稿
    const inbound1 = makeMessage({
      eventType: 'direct',
      chatType: 'direct',
      conversationId: 'cid_strict_direct_1',
      chatName: '严格测试用户',
      messageId: 'msg_strict_1',
      senderOpenDingTalkId: 'open_strict_u1',
      senderUserId: undefined,
      senderName: '严格测试用户',
      text: '第一条需要草稿的消息',
      receivedAt: Date.now()
    })
    await runtime.ingestInboundMessage(inbound1, { dryRun: true })
    const sim1Res = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderName: '演练草稿用户1',
        eventType: 'direct',
        text: '请生成第一条待审草稿'
      })
    })
    const sim1 = (await sim1Res.json()) as { sourceKey: string; replyToken: string }
    const draft1Res = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: sim1.replyToken, text: '待发送草稿1', confidence: 0.7 })
    })
    const draft1 = (await draft1Res.json()) as { draftId: string }

    const sim2Res = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderName: '演练草稿用户2',
        eventType: 'direct',
        text: '请生成第二条待审草稿'
      })
    })
    const sim2 = (await sim2Res.json()) as { replyToken: string }
    const draft2Res = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: sim2.replyToken, text: '待丢弃草稿2', confidence: 0.6 })
    })
    const draft2 = (await draft2Res.json()) as { draftId: string }

    // 触发待审批项 D-101，确保 decisions 非空
    await worker.request('gateway.saveChannelConfig', {
      decisionTarget: 'cid_dec_strict',
      decisionTargetType: 'group',
      approverOpenDingTalkIds: ['open_approver_1']
    })
    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-strict',
      workspaceListId: 'ws-strict',
      paneKey: 'pane-strict-1',
      terminalId: 'term-strict-1',
      title: 'Codex',
      state: 'blocked',
      receivedAt: Date.now()
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    // 逐一实测全部已注册的 orca.panels.handle 处理器，并对每个返回值执行 assertStrictJson
    const testedHandlers = new Set<string>()
    const verifyHandler = async (name: string, fn: () => Promise<unknown>): Promise<unknown> => {
      const result = await fn()
      assertStrictJson(result, `panels.handle(${name})`)
      testedHandlers.add(name)
      return result
    }

    await verifyHandler('gateway.getSnapshot', () => worker.request('gateway.getSnapshot'))
    await verifyHandler('gateway.getConsoleUrl', () => worker.request('gateway.getConsoleUrl'))
    await verifyHandler('gateway.toggleListening', () =>
      worker.request('gateway.toggleListening', { enabled: true })
    )

    // 显式实测处于 listeningEnabled=true 运行态时的 gateway.reconnect（复现主人在侧边栏点击重连的完整场景）
    const reconnectSnap = (await verifyHandler('gateway.reconnect', () =>
      worker.request('gateway.reconnect')
    )) as {
      settings: { listeningEnabled: boolean }
      botMcpStatus: Record<string, Record<string, unknown>>
      sources: unknown[]
    }
    assert.equal(reconnectSnap.settings.listeningEnabled, true)
    assert.ok(spawnedChildren.length >= 4, '开启监听 + 重连应拉起新一轮 dws 子进程')
    assert.equal('detail' in (reconnectSnap.botMcpStatus['未挂载Bot'] ?? {}), false)
    assert.ok(reconnectSnap.sources.length >= 1)

    await verifyHandler('gateway.toggleAutoReply', () =>
      worker.request('gateway.toggleAutoReply', { enabled: false })
    )
    await verifyHandler('gateway.updateSettings', () =>
      worker.request('gateway.updateSettings', { defaultConfidenceThreshold: 0.88 })
    )
    await verifyHandler('gateway.saveSecrets', () =>
      worker.request('gateway.saveSecrets', { robotCode: 'ding_strict_secret_9999' })
    )
    await verifyHandler('gateway.saveChannelConfig', () =>
      worker.request('gateway.saveChannelConfig', {
        decisionTarget: 'cid_dec_strict',
        decisionTargetType: 'group',
        approverOpenDingTalkIds: ['open_approver_1']
      })
    )
    const dingBotsRes = (await verifyHandler('gateway.detectDingTalkBots', () =>
      worker.request('gateway.detectDingTalkBots', { query: '' })
    )) as { bots: Array<Record<string, unknown>> }
    assert.equal(dingBotsRes.bots.length, 1)
    assert.equal('description' in dingBotsRes.bots[0], false)

    await verifyHandler('gateway.listOrcaBots', () => worker.request('gateway.listOrcaBots'))
    const mcpCheckRes = (await verifyHandler('gateway.checkBotMcp', () =>
      worker.request('gateway.checkBotMcp', { botName: '未挂载Bot' })
    )) as { status: Record<string, unknown> }
    assert.equal('detail' in mcpCheckRes.status, false)

    await verifyHandler('gateway.attachBotMcp', () =>
      worker.request('gateway.attachBotMcp', { botName: '未挂载Bot' })
    )
    await verifyHandler('gateway.updateSourceConfig', () =>
      worker.request('gateway.updateSourceConfig', {
        sourceKey: sim1.sourceKey,
        botNameOverride: null,
        replyModeOverride: null,
        confidenceThresholdOverride: null
      })
    )
    await verifyHandler('gateway.organize', () =>
      worker.request('gateway.organize', { sourceKey: sim1.sourceKey, action: 'pin' })
    )
    await verifyHandler('gateway.takeover', () =>
      worker.request('gateway.takeover', { sourceKey: sim1.sourceKey, duration: '15m' })
    )
    await verifyHandler('gateway.resetSourceSession', () =>
      worker.request('gateway.resetSourceSession', { sourceKey: sim1.sourceKey })
    )
    await verifyHandler('gateway.listSourceSessions', () =>
      worker.request('gateway.listSourceSessions', { sourceKey: sim1.sourceKey })
    )
    await verifyHandler('gateway.rebindSourceSession', () =>
      worker.request('gateway.rebindSourceSession', {
        sourceKey: sim1.sourceKey,
        chatId: 'chat-rebind-strict-1',
        title: '历史会话严格 JSON 测试'
      })
    )
    await verifyHandler('gateway.saveBinding', () =>
      worker.request('gateway.saveBinding', { binding: makeBinding({ id: 'bind-strict-1' }) })
    )
    await verifyHandler('gateway.deleteBinding', () =>
      worker.request('gateway.deleteBinding', { id: 'bind-strict-1' })
    )
    await verifyHandler('gateway.editDraft', () =>
      worker.request('gateway.editDraft', { id: draft1.draftId, text: '跨端同步编辑中的草稿正文' })
    )
    await verifyHandler('gateway.toggleEmergencyStop', () =>
      worker.request('gateway.toggleEmergencyStop', { enabled: true })
    )
    await verifyHandler('gateway.clearDegraded', () =>
      worker.request('gateway.clearDegraded')
    )
    await verifyHandler('gateway.cancelScheduledSend', () =>
      worker.request('gateway.cancelScheduledSend', { id: 'sched-nonexistent' })
    )
    await verifyHandler('gateway.sendDraft', () =>
      worker.request('gateway.sendDraft', { id: draft1.draftId, text: '演练审核发送内容' })
    )
    await verifyHandler('gateway.discardDraft', () =>
      worker.request('gateway.discardDraft', { id: draft2.draftId })
    )
    await verifyHandler('gateway.recallMessage', () =>
      worker.request('gateway.recallMessage', { sourceKey: sim1.sourceKey, recordId: 'non-existent' })
    )
    await verifyHandler('gateway.queryReadStatus', () =>
      worker.request('gateway.queryReadStatus', { sourceKey: sim1.sourceKey, recordId: 'non-existent' })
    )
    /** 离线时补头像仍须返回已有会话，不能把异常响应当作成功。 */
    const avatarSync = await verifyHandler('gateway.syncRecent', () =>
      worker.request('gateway.syncRecent', { avatarsOnly: true })
    )
    assert.ok(avatarSync && typeof avatarSync === 'object' && 'ok' in avatarSync && avatarSync.ok === true)
    await verifyHandler('gateway.manualReply', () =>
      worker.request('gateway.manualReply', { sourceKey: 'non-existent', text: '' })
    )
    await verifyHandler('gateway.resolveDecision', () =>
      worker.request('gateway.resolveDecision', { code: 'D-101', answer: 'y' })
    )
    await verifyHandler('gateway.clearAudit', () => worker.request('gateway.clearAudit'))

    // 核验：src/worker.ts 中注册的全部 orca.panels.handle 处理器 100% 已覆盖，无一遗漏
    const workerSourcePath = decodeURIComponent(new URL('./worker.ts', import.meta.url).pathname)
    const workerSource = readFileSync(workerSourcePath, 'utf8')
    const registeredHandlers = Array.from(
      workerSource.matchAll(/panels\.handle\(\s*'([^']+)'/g),
      (m) => m[1]
    )
    assert.ok(registeredHandlers.length >= 20, '应检测到全部已注册的 panels.handle 处理器')
    for (const handlerName of registeredHandlers) {
      assert.ok(
        testedHandlers.has(handlerName),
        `panels.handle('${handlerName}') 必须纳入严格 JSON 回归测试`
      )
    }

    // 核验：运行期间所有 orca.panels.post 推送载荷 100% 为严格纯 JSON
    assert.ok(worker.posts.length > 0, '运行期间应产生至少一条 panels.post 推送')
    for (let i = 0; i < worker.posts.length; i += 1) {
      assertStrictJson(worker.posts[i].payload, `panels.post[${i}](${worker.posts[i].event})`)
    }

    await worker.deactivate()
  })
})

describe('专项回归：runtime.json 自愈防误删、robotList 解析、dws 去重与并发发现防风暴', () => {
  test('指定端口被占用时拒绝换号，释放后原址重启并轮换令牌', async () => {
    /** 首个实例向系统申请空闲端口，避免占用实际插件端口。 */
    const options = {
      persistRuntimeFile: false,
      handlers: {
        /** 模拟提交成功，不调用真实发送通道。 */
        onSubmitReply: async () => ({ status: 200, body: { ok: true } }),
        /** 模拟忽略回复。 */
        onSkipReply: async () => ({ status: 200, body: { ok: true } })
      }
    }
    /** 同一端口的原进程。 */
    const original = new LoopbackGatewayServer(options)
    /** 获取操作系统分配的隔离地址。 */
    const first = await original.start()
    /** 后续实例必须使用同一端口。 */
    const next = new LoopbackGatewayServer({ ...options, port: first.port })
    try {
      await next.start().then(
        () => assert(false, '不允许静默换号'),
        (error: Error) => assert.match(error.message, /EADDRINUSE/)
      )
      await original.stop()
      /** 原地址可再次绑定，旧身份不能继续访问。 */
      const second = await next.start()
      assert.equal(second.port, first.port)
      assert.notEqual(second.uiToken, first.uiToken)
      assert.notEqual(second.authToken, first.authToken)
    } finally {
      await original.stop()
      await next.stop()
    }
  })

  test('runtime.json 被外部删除后在签发 replyToken 时自动原子重建，且同进程旧实例 stop 不误删新实例文件', async () => {
    const runtimeFile = join(tmpdir(), `dg-selfheal-rt-${process.pid}-${Date.now()}.json`)
    const s1 = new LoopbackGatewayServer({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      handlers: {
        onSubmitReply: async () => ({ status: 200, body: { ok: true } }),
        onSkipReply: async () => ({ status: 200, body: { ok: true } })
      }
    })
    const s2 = new LoopbackGatewayServer({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      handlers: {
        onSubmitReply: async () => ({ status: 200, body: { ok: true } }),
        onSkipReply: async () => ({ status: 200, body: { ok: true } })
      }
    })

    try {
      const rt1 = await s1.start()
      const rt2 = await s2.start()
      assert.notEqual(rt1.port, rt2.port)

      // 同进程热重载场景：旧实例晚于新实例停机，必须校验 port + authToken 绝不误删新实例 runtime.json
      await s1.stop()
      assert.equal(existsSync(runtimeFile), true, '旧实例 stop 不应删除新实例的 runtime.json')
      const currentRt = JSON.parse(readFileSync(runtimeFile, 'utf8')) as { port: number; authToken: string }
      assert.equal(currentRt.port, rt2.port)
      assert.equal(currentRt.authToken, rt2.authToken)

      // 模拟运行态文件被外部意外删除，调用 ensureRuntimeFileSynced() 立即原子重建
      unlinkSync(runtimeFile)
      assert.equal(existsSync(runtimeFile), false)
      assert.equal(s2.ensureRuntimeFileSynced(), true)
      assert.equal(existsSync(runtimeFile), true)
      assert.equal(s2.ensureRuntimeFileSynced(), false, '内容已一致时不重复写盘')
    } finally {
      await s1.stop()
      await s2.stop()
      if (existsSync(runtimeFile)) unlinkSync(runtimeFile)
    }
  })

  test('parseDwsBotSearchOutput 准确解析 dws v1.0.73 顶层 robotList 格式', () => {
    const parsed = parseDwsBotSearchOutput(
      JSON.stringify({
        robotList: [
          {
            robotCode: 'dingdfngx1eglmkck1p2',
            robotName: '蔡文嘉的机器人1105'
          }
        ],
        success: true
      })
    )
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].robotCode, 'dingdfngx1eglmkck1p2')
    assert.equal(parsed[0].name, '蔡文嘉的机器人1105')
  })

  test('dws 通道重复收到 source state: connected 时不重置 listenerStartedAt 且不刷屏重连日志；refreshDiscovery 并发 force 单飞合并', async () => {
    const runtimeFile = join(tmpdir(), `dg-perf-rt-${process.pid}-${Date.now()}.json`)
    const mockChildren: Array<ReturnType<typeof createMockChildProcess>> = []
    let nowTs = 1_798_100_000_000
    let orcaBotListCalls = 0

    setGatewayRuntimeAdapter({
      runtimeFilePath: runtimeFile,
      persistRuntimeFile: true,
      persistSourcesFile: false,
      now: () => nowTs,
      spawnDws: () => {
        const mc = createMockChildProcess()
        mockChildren.push(mc)
        return mc.child
      },
      execRunner: async (cmd, args) => {
        if (args[0] === 'auth' && args[1] === 'status') {
          return {
            stdout: JSON.stringify({ success: true, authenticated: true, user_id: 'u1', user_name: '测试' }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'contact' && args[1] === 'user' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({ result: [{ userId: 'u1', openDingTalkId: 'open_self_1' }] }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'list') {
          orcaBotListCalls += 1
          await new Promise((r) => setTimeout(r, 25))
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [{ name: '钉钉对外助理', agent: 'codex', paused: false, specialty: '外部会话' }]
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'bot' && args[1] === 'tools') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { own: [{ name: 'dingtalk-gateway', detail: 'node mcp/dingtalk-reply-mcp.mjs' }], inherited: [] }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'chat' && args[1] === 'bot' && args[2] === 'search') {
          return {
            stdout: JSON.stringify({
              robotList: [{ robotCode: 'ding_bot_real', robotName: '测试企业机器人' }],
              success: true
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd.includes('orca') && args[0] === 'orchestration' && args[1] === 'send') {
          return { stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-selfheal-1' } }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: true,
        autoReplyMasterSwitch: true,
        mergeWindowMs: 0
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!

    try {
      // 1) 并发发起 5 次强制刷新，底层 orca bot list 必须合并为单飞，绝不产生 CLI 风暴
      await Promise.all([
        runtime.refreshDiscovery({ force: true, includeDingTalk: true }),
        runtime.refreshDiscovery({ force: true, includeDingTalk: true }),
        runtime.refreshDiscovery({ force: true, includeDingTalk: true }),
        runtime.refreshDiscovery({ force: true, includeDingTalk: true }),
        runtime.refreshDiscovery({ force: true, includeDingTalk: true })
      ])
      assert.equal(orcaBotListCalls, 1, '启动及并发 force 刷新应合并为单飞，仅调用一次 orca bot list')

      // 2) dws 通道首次 ready 后，再次收到 bus idle 唤醒的 source state: connected 不重复写就绪日志
      assert.ok(mockChildren.length >= 2)
      mockChildren[0].emitStderr('[event] ready event_key=user_im_message_receive_o2o_all\n')
      nowTs += 180_000
      mockChildren[0].emitStderr('source state: connected\n')
      nowTs += 180_000
      mockChildren[0].emitStderr('source state: connected\n')
      const readyLogs = worker.logs.filter((line) => line.includes('dws 通道 [all-direct] 连接就绪'))
      assert.equal(readyLogs.length, 1, 'connected 状态下重复出现 source state: connected 不应重复打印就绪日志')

      // 3) 模拟 runtime.json 丢失后收到新消息，签发 replyToken 前应自动重建 runtime.json
      unlinkSync(runtimeFile)
      assert.equal(existsSync(runtimeFile), false)
      await runtime.ingestInboundMessage(
        makeMessage({
          eventType: 'direct',
          chatType: 'direct',
          conversationId: 'cid_selfheal_dm',
          senderOpenDingTalkId: 'open_peer_99',
          senderName: '测试同事',
          text: '你好',
          receivedAt: nowTs
        }),
        { dryRun: true }
      )
      assert.equal(existsSync(runtimeFile), true, '签发 replyToken 前必须自动重建缺失的 runtime.json')
    } finally {
      await worker.deactivate()
      if (existsSync(runtimeFile)) unlinkSync(runtimeFile)
    }
  })
})

describe('专项回归：端到端分段耗时统计、过长会话自动滚动与单条会话重置', () => {
  test('extractChatIdFromBotChats 排除旧 chatId 且按最近活跃时间降序选取最新会话', () => {
    const picked = extractChatIdFromBotChats(
      JSON.stringify({
        ok: true,
        result: {
          chats: [
            {
              id: 'chat-old',
              title: "your owner's agent: 张三·钉钉",
              home: false,
              closed: false,
              lastActivityAt: 100
            },
            {
              id: 'chat-new-2',
              title: "your owner's agent: 张三·钉钉",
              home: false,
              closed: false,
              lastActivityAt: 300
            },
            {
              id: 'chat-new-1',
              title: "your owner's agent: 张三·钉钉",
              home: false,
              closed: false,
              lastActivityAt: 200
            }
          ]
        }
      }),
      '张三·钉钉',
      'chat-new-2'
    )
    assert.equal(picked, 'chat-new-1')
  })

  test('deliverMessageToOrcaBot 在达到 maxTurnsPerChat 上限时自动轮换新会话；为 0 时不自动滚动', async () => {
    const tokenStore = new ReplyTokenStore()
    const msg = makeMessage({
      eventType: 'direct',
      chatType: 'direct',
      conversationId: 'cid_turn_limit',
      chatName: '轮次测试用户',
      senderOpenDingTalkId: 'open_turn_user',
      senderName: '轮次测试用户',
      text: '测试轮换'
    })
    const binding = makeBinding({ matchType: 'direct', writeMode: 'dws_user' })
    const tokenCtx = tokenStore.issue({
      conversationId: msg.conversationId,
      chatName: msg.chatName,
      eventType: msg.eventType,
      senderOpenDingTalkId: msg.senderOpenDingTalkId,
      senderName: msg.senderName,
      messageId: msg.messageId,
      bindingId: binding.id,
      botName: binding.botName,
      inboundText: msg.text,
      writeMode: binding.writeMode
    })

    const targets: string[] = []
    let nextChatSeq = 1
    const execRunner = async (_cmd: string, args: readonly string[]) => {
      if (args[0] === 'orchestration' && args[1] === 'send') {
        const chatTarget = args[args.indexOf('--chat') + 1]
        targets.push(chatTarget)
        const chatId = chatTarget === 'new' ? `chat-${nextChatSeq++}` : chatTarget
        return { stdout: JSON.stringify({ ok: true, result: { chatId } }), stderr: '', exitCode: 0 }
      }
      return { stdout: '{}', stderr: '', exitCode: 0 }
    }

    // maxTurnsPerChat = 3：第 1 轮新建(1) → 第 2 轮复用(2) → 第 3 轮复用(3) → 第 4 轮自动轮换新建(1)
    const r1 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: null,
      maxTurnsPerChat: 3,
      orcaBin: 'orca',
      execRunner,
      now: 1000
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.rotated, false)
    assert.equal(r1.session?.chatId, 'chat-1')
    assert.equal(r1.session?.turnCount, 1)

    const r2 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: r1.session!,
      maxTurnsPerChat: 3,
      orcaBin: 'orca',
      execRunner,
      now: 2000
    })
    assert.equal(r2.ok, true)
    assert.equal(r2.rotated, false)
    assert.equal(r2.session?.chatId, 'chat-1')
    assert.equal(r2.session?.turnCount, 2)

    const r3 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: r2.session!,
      maxTurnsPerChat: 3,
      orcaBin: 'orca',
      execRunner,
      now: 3000
    })
    assert.equal(r3.ok, true)
    assert.equal(r3.rotated, false)
    assert.equal(r3.session?.chatId, 'chat-1')
    assert.equal(r3.session?.turnCount, 3)

    const r4 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: r3.session!,
      maxTurnsPerChat: 3,
      orcaBin: 'orca',
      execRunner,
      now: 4000
    })
    assert.equal(r4.ok, true)
    assert.equal(r4.rotated, true)
    assert.equal(r4.rotationReason, 'max_turns')
    assert.equal(r4.session?.chatId, 'chat-2')
    assert.equal(r4.session?.turnCount, 1)
    assert.deepEqual(targets, ['new', 'chat-1', 'chat-1', 'new'])

    // maxTurnsPerChat = 0：禁用自动滚动，继续复用原会话并累加 turnCount
    const r5 = await deliverMessageToOrcaBot({
      message: msg,
      binding,
      tokenContext: tokenCtx,
      existingSession: { ...r3.session!, turnCount: 3 },
      maxTurnsPerChat: 0,
      orcaBin: 'orca',
      execRunner,
      now: 5000
    })
    assert.equal(r5.ok, true)
    assert.equal(r5.rotated, false)
    assert.equal(r5.session?.chatId, 'chat-1')
    assert.equal(r5.session?.turnCount, 4)
  })

  test('端到端分段耗时精确写入日志、审计、来源消息且通过 Strict JSON 校验；支持按 conversationId 重置单条会话', async () => {
    let clock = 1_000
    const capturedTokens: string[] = []
    const sendTargets: string[] = []
    let chatSeq = 1

    setGatewayRuntimeAdapter({
      persistRuntimeFile: false,
      persistSourcesFile: false,
      now: () => clock,
      spawnDws: () => createMockChildProcess().child,
      execRunner: async (cmd, args) => {
        if (cmd.includes('orca') && args[0] === 'orchestration' && args[1] === 'send') {
          const chatTarget = args[args.indexOf('--chat') + 1]
          sendTargets.push(chatTarget)
          const body = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
          const match = /replyToken:\s*(dtk_[a-f0-9]+)/.exec(body)
          if (match) capturedTokens.push(match[1])
          // 模拟入站→路由→orca 投递共耗时 250ms（T=1000 → T=1250）
          clock = 1_250
          const chatId = chatTarget === 'new' ? `chat-lat-${chatSeq++}` : chatTarget
          return { stdout: JSON.stringify({ ok: true, result: { chatId } }), stderr: '', exitCode: 0 }
        }
        if (args[0] === 'chat' && args[1] === 'message' && args[2] === 'send') {
          // 模拟出站 dws 发送耗时 350ms（T=4750 → T=5100）
          clock = 5_100
          return { stdout: '{}', stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: true,
        defaultConfidenceThreshold: 0.85,
        defaultBotName: '钉钉对外助理',
        mergeWindowMs: 0,
        maxTurnsPerChat: 20
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const runtime = getActiveGatewayRuntime()!
    const port = runtime.getLoopbackPort()!
    const authToken = runtime.getLoopbackAuthToken()
    const uiToken = runtime.getLoopbackUiToken()

    try {
      // 1) T=1000 收到入站消息，T=1250 投递完成
      clock = 1_000
      await runtime.ingestInboundMessage(
        makeMessage({
          eventType: 'direct',
          chatType: 'direct',
          conversationId: 'cid_latency_1',
          chatName: '耗时测试同事',
          messageId: 'msg_lat_1',
          senderOpenDingTalkId: 'open_lat_1',
          senderName: '耗时测试同事',
          text: '测试分段耗时',
          receivedAt: 1_000
        })
      )
      assert.equal(capturedTokens.length, 1)

      // 2) T=4750 收到 MCP 回调（botThinkMs=3500），出站 dws 发送到 T=5100（outboundSendMs=350, totalMs=4100）
      clock = 4_750
      const submitRes = await fetch(`http://127.0.0.1:${port}/mcp/reply/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          replyToken: capturedTokens[0],
          text: '收到，分段耗时验证正常。',
          confidence: 0.95
        })
      })
      assert.equal(submitRes.status, 200)
      const submitBody = (await submitRes.json()) as Record<string, unknown>
      assertStrictJson(submitBody, 'mcp/reply/submit response')
      assert.deepEqual(submitBody.latency, {
        gatewayInMs: 250,
        botThinkMs: 3500,
        outboundSendMs: 350,
        totalMs: 4100
      })

      // 3) 校验插件日志放行行包含全部 4 个精确分段耗时字段
      const releaseLog = worker.logs.find(
        (line) =>
          line.includes('回复已放行') &&
          line.includes('gatewayInMs=250') &&
          line.includes('botThinkMs=3500') &&
          line.includes('outboundSendMs=350') &&
          line.includes('totalMs=4100')
      )
      assert.ok(releaseLog, '插件日志回复放行行必须打印精确的 4 段耗时指标')

      // 4) 校验审计记录与来源消息均落有完整 latency 对象且通过 Strict JSON 校验
      const snap = await worker.request('gateway.getSnapshot')
      assertStrictJson(snap, 'gateway.getSnapshot')
      const sentAudit = snap.auditLogs.find((item) => item.action === 'outbound_sent')
      assert.deepEqual(sentAudit?.latency, {
        gatewayInMs: 250,
        botThinkMs: 3500,
        outboundSendMs: 350,
        totalMs: 4100
      })
      assert.ok(sentAudit?.detail?.includes('4100ms'))
      const latestMsg = snap.sources.find((s) => s.conversationId === 'cid_latency_1')?.messages[0]
      assert.match(latestMsg?.decision ?? '', /护栏通过.*频率检查通过/)
      assert.deepEqual(latestMsg?.latency, {
        gatewayInMs: 250,
        botThinkMs: 3500,
        outboundSendMs: 350,
        totalMs: 4100
      })
      assert.equal(snap.sessions.find((s) => s.conversationId === 'cid_latency_1')?.turnCount, 1)

      // 5) 验证 POST /api/sessions/reset 按 conversationId 重置单条会话映射
      const authRes = await fetch(`http://127.0.0.1:${port}/auth?token=${uiToken}`, {
        redirect: 'manual'
      })
      const cookie = (authRes.headers.get('set-cookie') ?? '').split(';')[0]
      const resetRes = await fetch(`http://127.0.0.1:${port}/api/sessions/reset`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: `http://127.0.0.1:${port}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ conversationId: 'cid_latency_1' })
      })
      assert.equal(resetRes.status, 200)
      const snapAfterReset = await worker.request('gateway.getSnapshot')
      assert.equal(
        snapAfterReset.sessions.some((s) => s.conversationId === 'cid_latency_1'),
        false
      )
      assert.equal(
        snapAfterReset.sources.find((s) => s.conversationId === 'cid_latency_1')?.session,
        null
      )

      // 6) 重置后再次入站应重新使用 --chat new 并从 turnCount=1 重新开始
      clock = 6_000
      await runtime.ingestInboundMessage(
        makeMessage({
          eventType: 'direct',
          chatType: 'direct',
          conversationId: 'cid_latency_1',
          chatName: '耗时测试同事',
          messageId: 'msg_lat_2',
          senderOpenDingTalkId: 'open_lat_1',
          senderName: '耗时测试同事',
          text: '重置后的第一条消息',
          receivedAt: 6_000
        }),
        { dryRun: true }
      )
      assert.deepEqual(sendTargets, ['new', 'new'])
      const snapAfterRebind = await worker.request('gateway.getSnapshot')
      const rebound = snapAfterRebind.sessions.find((s) => s.conversationId === 'cid_latency_1')
      assert.equal(rebound?.chatId, 'chat-lat-2')
      assert.equal(rebound?.turnCount, 1)

      // 7) 验证 maxTurnsPerChat 持久化在 orca.storage（不依赖 manifest contributes.settings）
      const updatedSettingsSnap = await worker.request('gateway.updateSettings', {
        maxTurnsPerChat: 12
      })
      assertStrictJson(updatedSettingsSnap, 'gateway.updateSettings(maxTurnsPerChat)')
      assert.equal(updatedSettingsSnap.settings.maxTurnsPerChat, 12)
      const persistedMaxTurnsCall = host
        .callsOf('storage.set')
        .find((c) => (c as { key?: string }).key === 'gateway.maxTurnsPerChat')
      assert.deepEqual(persistedMaxTurnsCall, { key: 'gateway.maxTurnsPerChat', value: 12 })
    } finally {
      await worker.deactivate()
    }
  })
})

describe('专项回归：安全中心、质量与知识库、数据概览、消息增强与配置诊断', () => {
  test('自动回复安全中心：紧急停止、黑白名单、工作时间、敏感词、频控、防互聊、降级与倒计时撤销', async () => {
    const { DEFAULT_SAFETY_POLICY, normalizeSafetyPolicy, SafetyController } = await import('./safety')
    const ctrl = new SafetyController()
    const baseInput = {
      sourceKey: 'direct:u_1',
      conversationId: 'cid_1',
      chatName: '张三',
      senderOpenDingTalkId: 'u_1',
      senderName: '张三',
      inboundText: '你好，问下进度',
      replyText: '目前正在处理中',
      now: new Date('2026-12-22T10:30:00+08:00').getTime()
    }

    // 默认策略放行
    assert.equal(ctrl.evaluate(DEFAULT_SAFETY_POLICY, baseInput).action, 'allow')

    // 紧急停止强制转待审
    const stopPolicy = normalizeSafetyPolicy({ emergencyStop: true })
    assert.equal(ctrl.evaluate(stopPolicy, baseInput).action, 'draft')

    // 黑名单拦截与白名单模式放行/拦截
    const blackPolicy = normalizeSafetyPolicy({ blacklist: ['张三'] })
    assert.equal(ctrl.evaluate(blackPolicy, baseInput).action, 'draft')
    const whitePolicy = normalizeSafetyPolicy({ whitelistMode: true, whitelist: ['李四'] })
    assert.equal(ctrl.evaluate(whitePolicy, baseInput).action, 'draft')
    const whiteHit = normalizeSafetyPolicy({ whitelistMode: true, whitelist: ['张三'] })
    assert.equal(ctrl.evaluate(whiteHit, baseInput).action, 'allow')

    // 工作时间与节假日限制
    const whPolicy = normalizeSafetyPolicy({
      workHoursEnabled: true,
      workDays: [1, 2, 3, 4, 5],
      workStart: '09:00',
      workEnd: '18:00',
      holidays: ['2026-12-22'],
      offHoursAction: 'notify_only'
    })
    assert.equal(ctrl.evaluate(whPolicy, baseInput).action, 'notify')

    // 敏感内容拦截
    const sensPolicy = normalizeSafetyPolicy({
      sensitiveCheckEnabled: true,
      sensitiveKeywords: ['转账', '合同金额']
    })
    const sensRes = ctrl.evaluate(sensPolicy, { ...baseInput, inboundText: '请确认合同金额后安排转账' })
    assert.equal(sensRes.action, 'draft')
    assert.equal(sensRes.riskBlocked, true)

    // 单联系人每小时上限与连续自动回复保护
    const freqPolicy = normalizeSafetyPolicy({ maxRepliesPerContactPerHour: 1, consecutiveAutoReplyLimit: 2 })
    ctrl.recordAutoReplySent(baseInput.sourceKey, baseInput.now)
    assert.equal(ctrl.evaluate(freqPolicy, baseInput).action, 'draft')
    const consecPolicy = normalizeSafetyPolicy({ consecutiveAutoReplyLimit: 1 })
    assert.equal(ctrl.evaluate(consecPolicy, baseInput).action, 'draft')
    ctrl.recordManualIntervention(baseInput.sourceKey)
    assert.equal(ctrl.evaluate(consecPolicy, baseInput).action, 'allow')

    // 连续异常自动降级与手动恢复
    const degradePolicy = normalizeSafetyPolicy({ autoDegradeOnErrors: 2 })
    assert.equal(ctrl.recordError(degradePolicy, 'err1'), false)
    assert.equal(ctrl.recordError(degradePolicy, 'err2'), true)
    assert.equal(ctrl.getRuntimeState().degraded, true)
    assert.equal(ctrl.evaluate(degradePolicy, baseInput).action, 'draft')
    ctrl.clearDegraded()
    assert.equal(ctrl.getRuntimeState().degraded, false)

    // 发送前倒计时与人工撤销
    const cdPolicy = normalizeSafetyPolicy({ sendCountdownSeconds: 5 })
    const cdRes = ctrl.evaluate(cdPolicy, baseInput)
    assert.equal(cdRes.action, 'countdown')
    let canceled = false
    let fired = false
    ctrl.scheduleSend(
      {
        id: 'sched-1',
        sourceKey: baseInput.sourceKey,
        conversationId: baseInput.conversationId,
        chatName: baseInput.chatName,
        senderName: baseInput.senderName,
        botName: '钉钉对外助理',
        messageId: 'm1',
        replyText: '稍后发送',
        createdAt: baseInput.now,
        fireAt: baseInput.now + 5000
      },
      5000,
      async () => { fired = true },
      async () => { canceled = true }
    )
    assert.equal(ctrl.getRuntimeState().scheduledSends.length, 1)
    assert.equal(await ctrl.cancelScheduled('sched-1'), true)
    assert.equal(canceled, true)
    assert.equal(fired, false)
    ctrl.dispose()
  })

  test('回复质量、知识库注入、修改率、历史回放与数据概览计算', async () => {
    const {
      buildQualityPromptAugmentation,
      computeEditChangeRatio,
      DEFAULT_QUALITY_CONFIG,
      replayHistoryMessages
    } = await import('./quality')
    const { computeOverviewMetrics } = await import('./analytics')
    const { DEFAULT_SAFETY_POLICY } = await import('./safety')

    const quality = {
      ...DEFAULT_QUALITY_CONFIG,
      replyStyle: 'concise' as const,
      knowledgeBase: [
        {
          id: 'kb-1',
          title: '发票开具规则',
          category: '财务',
          keywords: ['发票', '开票'],
          content: '每月 25 日前可申请当月增值税电子发票。',
          enabled: true,
          updatedAt: 1000
        }
      ],
      contactProfiles: {
        'direct:u_vip': {
          sourceKey: 'direct:u_vip',
          note: '重要客户',
          background: '对方关注交付节点',
          tags: ['VIP'],
          group: '核心客户',
          updatedAt: 1000
        }
      },
      feedbacks: [
        { id: 'fb-1', sourceKey: 'direct:u_vip', messageId: 'm1', botName: '钉钉对外助理', rating: 'up' as const, at: Date.now() }
      ],
      editHistory: [
        {
          id: 'ed-1',
          sourceKey: 'direct:u_vip',
          messageId: 'm1',
          chatName: '王总',
          botName: '钉钉对外助理',
          originalText: '好的，收到，我稍后处理。',
          finalText: '王总您好，已收到，下午三点前给您反馈。',
          changedRatio: computeEditChangeRatio('好的，收到，我稍后处理。', '王总您好，已收到，下午三点前给您反馈。'),
          at: Date.now()
        }
      ]
    }

    const aug = buildQualityPromptAugmentation({
      sourceKey: 'direct:u_vip',
      inboundText: '请问怎么申请开票和发票？',
      quality
    })
    assert.deepEqual(aug.knowledgeRefs, ['发票开具规则'])
    assert.ok(aug.promptSection.includes('简短精炼'))
    assert.ok(aug.promptSection.includes('对方关注交付节点'))
    assert.ok(aug.promptSection.includes('增值税电子发票'))
    assert.ok(computeEditChangeRatio('相同', '相同') === 0)
    assert.ok(computeEditChangeRatio('原稿内容', '完全重写的新内容') > 0.5)

    const now = Date.now()
    const fakeSources = [
      {
        sourceKey: 'direct:u_vip',
        chatType: 'direct' as const,
        eventType: 'direct' as const,
        conversationId: 'cid_vip',
        chatName: '王总',
        senderOpenDingTalkId: 'u_vip',
        senderName: '王总',
        session: null,
        lastMessagePreview: '请问怎么开发票',
        lastActivityAt: now,
        pendingDraftCount: 0,
        messages: [
          {
            id: 'rec-1',
            messageId: 'm1',
            eventType: 'direct' as const,
            senderOpenDingTalkId: 'u_vip',
            senderName: '王总',
            text: '请问怎么开发票',
            receivedAt: now,
            botName: '钉钉对外助理',
            status: 'auto_sent' as const,
            ruleName: 'VIP 规则',
            latency: { gatewayInMs: 100, botThinkMs: 1200, outboundSendMs: 200, totalMs: 1500 },
            updatedAt: now
          }
        ]
      }
    ]

    const replayed = replayHistoryMessages({
      sources: fakeSources,
      resolveRoute: () => makeBinding({ id: 'r1', name: 'VIP 规则' }),
      safetyPolicy: DEFAULT_SAFETY_POLICY,
      quality,
      limit: 5,
      now
    })
    assert.equal(replayed.length, 1)
    assert.deepEqual(replayed[0].knowledgeRefs, ['发票开具规则'])
    assert.equal(replayed[0].safetyAction, 'allow')

    const ov = computeOverviewMetrics({
      sources: fakeSources,
      drafts: [],
      auditLogs: [],
      quality,
      safetyPolicy: DEFAULT_SAFETY_POLICY,
      safetyRuntime: { degraded: false, degradedReason: null, consecutiveErrors: 0, scheduledSends: [] },
      rangeDays: 1,
      now
    })
    assert.equal(ov.receivedCount, 1)
    assert.equal(ov.autoRepliedCount, 1)
    assert.equal(ov.autoHandleRate, 1)
    assert.equal(ov.avgResponseMs, 1500)
    assert.equal(ov.thumbsUpCount, 1)
    assert.equal(ov.dailyTrend.length, 7)
    assert.equal(ov.assistants[0].botName, '钉钉对外助理')
  })

  test('端到端 Web API：安全策略、知识库、收藏、草稿同步、脱敏导出导入、规则回滚与诊断报告', async () => {
    const tmpDir = join(tmpdir(), `dg-v12-e2e-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    const mediaDir = join(tmpDir, 'media')
    mkdirSync(mediaDir, { recursive: true })
    writeFileSync(join(mediaDir, 'sample.png'), 'png-placeholder', 'utf8')

    setGatewayRuntimeAdapter({
      enableLoopbackServer: true,
      persistRuntimeFile: false,
      persistSourcesFile: false,
      sourcesFilePath: join(tmpDir, 'sources.json'),
      mediaDir,
      execRunner: async () => ({ stdout: '{"ok":true}', stderr: '', exitCode: 0 })
    })

    const host = mockHost({
      settings: { listeningEnabled: false, autoReplyMasterSwitch: false, defaultBotName: '钉钉对外助理' },
      secrets: { 'dingtalk.clientSecret': 'super-secret-value-999' }
    })

    const worker = await mountWorker(workerModule, { host })
    try {
      const urlRes = await worker.request('gateway.getConsoleUrl')
      assert.ok(urlRes.url)
      const parsed = new URL(urlRes.url)
      const origin = parsed.origin
      const authResp = await fetch(urlRes.url, { redirect: 'manual' })
      const cookie = (authResp.headers.get('set-cookie') ?? '').split(';')[0]
      const headers = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }

      // 首页 HTML 渲染保持克制顶栏（无冗余按钮），并包含统一主导航、待处理筛选、话术插入与设置收口，且内联脚本必须通过 JS 语法解析
      const pageHtml = await (await fetch(`${origin}/`, { headers: { Cookie: cookie } })).text()
      const scriptMatch = pageHtml.match(/<script>([\s\S]*?)<\/script>/)
      assert.ok(scriptMatch && scriptMatch[1].length > 0, '首页应包含内联脚本')
      new Function(scriptMatch[1])
      assert.ok(pageHtml.includes('overviewNav'))
      assert.ok(pageHtml.includes('reviewFilterBar'))
      assert.ok(pageHtml.includes('draftCannedPicker'))
      assert.ok(pageHtml.includes('opsSettingsCard'))
      assert.ok(pageHtml.includes('id="advancedFilters" hidden'), '日常视图默认收起附加筛选')
      assert.ok(pageHtml.includes('id="filterSummary"'), '折叠后仍可清除已选条件')
      assert.ok(pageHtml.includes('id="connectionSettings"'), '状态栏可直达连接排查')
      assert.ok(!pageHtml.includes('id="takeoverSelect"'), '接管时长仅在主动接管时展示')
      for (const duration of ['15m', '1h', 'today', 'manual']) {
        assert.ok(pageHtml.includes('data-duration="' + duration + '"'), '保留接管选项 ' + duration)
      }
      assert.equal(pageHtml.includes('extOpsNav'), false)

      // 安全策略保存与紧急停止切换
      const sfRes = await (
        await fetch(`${origin}/api/safety/policy`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sensitiveCheckEnabled: true, sendCountdownSeconds: 3 })
        })
      ).json()
      assert.equal(sfRes.ok, true)
      assert.equal(sfRes.snapshot.safetyPolicy.sensitiveCheckEnabled, true)
      assert.equal(sfRes.snapshot.safetyPolicy.sendCountdownSeconds, 3)

      // 知识库 & 话术保存
      const kbRes = await (
        await fetch(`${origin}/api/quality/kb/save`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ title: '售后政策', category: '业务规则', keywords: '售后,退货', content: '7 天无理由退货。' })
        })
      ).json()
      assert.equal(kbRes.ok, true)
      assert.equal(kbRes.snapshot.qualityConfig.knowledgeBase.length, 1)

      // 规则保存自动触发备份 + 规则回滚
      const r1 = makeBinding({ id: 'rule-v12-1', name: '测试规则 A' })
      const saveRuleResp = await (
        await fetch(`${origin}/api/rules/save`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ rule: r1, version: '[]' })
        })
      ).json()
      assert.equal(saveRuleResp.ok, true)
      const stateAfterRule = await (await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } })).json()
      assert.equal(stateAfterRule.snapshot.bindings.length, 1)
      const backupId = stateAfterRule.snapshot.configBackups[0]?.id
      assert.ok(backupId, '规则变更应自动创建配置备份')

      const restoreRes = await (
        await fetch(`${origin}/api/config/restore`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: backupId, rulesOnly: true })
        })
      ).json()
      assert.equal(restoreRes.ok, true)
      assert.equal(restoreRes.snapshot.bindings.length, 0, '回滚规则应恢复到变更前状态')

      // 脱敏配置导出：严禁泄露明文密钥
      const exportRes = await (await fetch(`${origin}/api/config/export`, { headers: { Cookie: cookie } })).json()
      assert.equal(exportRes.ok, true)
      assert.equal(JSON.stringify(exportRes).includes('super-secret-value-999'), false)

      // 一键脱敏诊断报告 + 媒体缓存清理
      const diagRes = await (await fetch(`${origin}/api/diagnostics`, { headers: { Cookie: cookie } })).json()
      assert.equal(diagRes.ok, true)
      assert.equal(diagRes.report.storage.mediaFilesCount, 1)
      assert.equal(diagRes.report.summaryText.includes('super-secret-value-999'), false)

      const clearRes = await (
        await fetch(`${origin}/api/storage/clear-media`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ olderThanDays: 0 })
        })
      ).json()
      assert.equal(clearRes.ok, true)
      assert.equal(clearRes.deletedCount, 1)

      // 概览接口查询
      const ovRes = await (await fetch(`${origin}/api/overview?days=7`, { headers: { Cookie: cookie } })).json()
      assert.equal(ovRes.ok, true)
      assert.equal(ovRes.overview.rangeDays, 7)

      // 历史会话保留与一键重新绑定 + 全局主题色与明暗外观持久化
      const themeRes = await (
        await fetch(`${origin}/api/settings`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ themeAccent: 'teal', themeMode: 'dark' })
        })
      ).json()
      assert.equal(themeRes.ok, true)
      assert.equal(themeRes.snapshot.settings.themeAccent, 'teal')
      assert.equal(themeRes.snapshot.settings.themeMode, 'dark')

      // 模拟一条消息建立会话，重置后验证历史保留，再重新绑定切回
      const simRes = await (
        await fetch(`${origin}/api/test/simulate-inbound`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            botName: '钉钉对外助理',
            eventType: 'direct',
            senderName: '林工',
            text: '测试历史会话绑定'
          })
        })
      ).json()
      assert.equal(simRes.ok, true)
      const simSourceKey = simRes.sourceKey as string
      // 先绑定一个已知历史会话 chat-old-001
      const bindOld = await (
        await fetch(`${origin}/api/sources/rebind`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sourceKey: simSourceKey,
            chatId: 'chat-old-001',
            botName: '钉钉对外助理',
            title: '钉钉 · 林工（旧会话）',
            turnCount: 7
          })
        })
      ).json()
      assert.equal(bindOld.ok, true)
      assert.equal(bindOld.source.session.chatId, 'chat-old-001')

      // 点击开启新上下文 / 重置后，session 为 null，但 sessionHistory 完整保留 chat-old-001
      const resetRes = await (
        await fetch(`${origin}/api/sources/reset-session`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sourceKey: simSourceKey })
        })
      ).json()
      assert.equal(resetRes.ok, true)
      assert.equal(resetRes.source.session, null)
      assert.equal(resetRes.source.sessionHistory[0]?.chatId, 'chat-old-001')

      // 查询可选历史会话列表
      const listRes = await (
        await fetch(`${origin}/api/sources/sessions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sourceKey: simSourceKey })
        })
      ).json()
      assert.equal(listRes.ok, true)
      assert.equal(listRes.current, null)
      assert.equal(listRes.history[0]?.chatId, 'chat-old-001')

      // 一键切回旧会话 chat-old-001
      const rebindBack = await (
        await fetch(`${origin}/api/sources/rebind`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sourceKey: simSourceKey, chatId: 'chat-old-001' })
        })
      ).json()
      assert.equal(rebindBack.ok, true)
      assert.equal(rebindBack.source.session.chatId, 'chat-old-001')
      assert.equal(rebindBack.source.session.turnCount, 7)

      // 引用回复参数构造、openMessageId 提取、已读状态解析与演练查已读/撤回端到端
      const quoteArgs = buildDwsUserSendArgs({
        conversationId: 'cid_q1',
        eventType: 'group',
        text: '收到，马上处理',
        senderOpenDingTalkId: 'open_u1',
        writeMode: 'dws_user',
        allowUserFallback: true,
        aiTagOnUserFallback: false,
        quoteMessageId: 'msg_orig_1',
        quoteSenderOpenId: 'open_u1'
      })
      assert.ok(quoteArgs.args)
      assert.equal(quoteArgs.args[2], 'reply')
      assert.ok(quoteArgs.args.includes('--ref-msg-id'))
      assert.ok(quoteArgs.args.includes('msg_orig_1'))
      assert.equal(extractSentMessageId(JSON.stringify({ result: { openMessageId: 'om_12345' } })), 'om_12345')
      const parsedRead = parseReadStatusOutput(JSON.stringify({ readUserIds: ['u1', 'u2'], unreadUserIds: ['u3'] }))
      assert.equal(parsedRead.readCount, 2)
      assert.equal(parsedRead.unreadCount, 1)
      assert.equal(parsedRead.summary, '已读 2 / 3')

      const latestState = await (await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } })).json()
      const simSrc = latestState.snapshot.sources.find((s: { sourceKey: string }) => s.sourceKey === simSourceKey)
      const simRecord = simSrc.messages[0]
      const readRes = await (
        await fetch(`${origin}/api/sources/read-status`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sourceKey: simSourceKey, recordId: simRecord.id })
        })
      ).json()
      assert.equal(readRes.ok, true)
      assert.equal(readRes.readStatus.readCount, 1)

      const recallRes = await (
        await fetch(`${origin}/api/sources/recall`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sourceKey: simSourceKey, recordId: simRecord.id })
        })
      ).json()
      assert.equal(recallRes.ok, true)
      const recalledSrc = recallRes.snapshot.sources.find((s: { sourceKey: string }) => s.sourceKey === simSourceKey)
      assert.ok(recalledSrc.messages[0].recalledAt > 0)
      assert.ok(Array.isArray(recallRes.snapshot.transportTimeline))
      assert.ok(Array.isArray(ovRes.overview.qualitySuggestions))
      assert.ok(typeof ovRes.overview.usageStats.estimatedTotalTokens === 'number')
    } finally {
      await worker.deactivate()
    }
  })

  test('UX 重构回归：AI 标识独立控制、异常归因与操作记录跳转、分类设置与新导航渲染', async () => {
    const descDelivery = describeFailureReason('投递给 Bot「钉钉对外助理」失败：error: no_active_sender_terminal')
    assert.equal(descDelivery.category, 'delivery')
    assert.equal(descDelivery.label, '助理投递通道未就绪')
    assert.equal(descDelivery.actionTarget, 'audit')

    const descPolicy = describeFailureReason('命中敏感词：转账')
    assert.equal(descPolicy.category, 'policy')
    assert.equal(descPolicy.actionTarget, 'rules')

    const now = Date.now()
    const ov = computeOverviewMetrics({
      now,
      rangeDays: 1,
      sources: [
        {
          sourceKey: 'direct:u1',
          conversationId: 'cid_1',
          chatType: 'direct',
          chatName: '陈媛',
          eventType: 'direct',
          senderName: '陈媛',
          lastMessagePreview: '你好',
          lastActivityAt: now - 1000,
          pendingDraftCount: 0,
          messages: [1, 2, 3].map((idx) => ({
            id: `m_${idx}`,
            messageId: `mid_${idx}`,
            receivedAt: now - idx * 1000,
            eventType: 'direct',
            senderName: '陈媛',
            text: '你好',
            status: 'received',
            deliveryState: 'failed',
            reason: '投递给 Bot「钉钉对外助理」失败：error: no_active_sender_terminal'
          }))
        }
      ],
      drafts: [],
      auditLogs: [
        { id: 'a1', at: now - 500, action: 'system_error', summary: '投递失败：no_active_sender_terminal' }
      ],
      quality: {
        replyStyle: 'natural',
        customStylePrompt: '',
        cannedReplies: [],
        knowledgeBase: [],
        feedbacks: [],
        editHistory: [],
        contactProfiles: {}
      },
      safetyPolicy: {
        emergencyStop: false,
        whitelistMode: false,
        whitelist: [],
        blacklist: [],
        workHoursEnabled: false,
        workDays: [1, 2, 3, 4, 5],
        workStart: '09:00',
        workEnd: '18:00',
        offHoursAction: 'draft_only',
        holidays: [],
        sensitiveCheckEnabled: true,
        sensitiveKeywords: [],
        maxRepliesPerContactPerHour: 0,
        consecutiveAutoReplyLimit: 0,
        sendCountdownSeconds: 0,
        autoDegradeOnErrors: 0
      },
      safetyRuntime: { degraded: false, consecutiveErrors: 0, scheduledSends: [] }
    })

    const auditAlert = ov.alerts.find((a) => a.actionTarget === 'audit')
    assert.ok(auditAlert, '历史异常提醒应引导前往操作记录而非待审核')
    const deliverySug = ov.qualitySuggestions?.find((s) => s.actionTarget === 'audit')
    assert.ok(deliverySug, '投递异常不应误归因为敏感词或阈值')

    const html = renderWebConsoleHtml('http://127.0.0.1:55128')
    assert.ok(html.includes('id="settingsView"') && !html.includes('id="advancedBackdrop"'), '设置应在主页面全屏展示而非抽屉')
    assert.ok(html.includes('id="settingsSearch"'), '设置页应包含实时搜索框')
    assert.ok(html.includes('id="advAiTag"') && html.includes('id="advManualAiTag"'), '应分别提供 AI 回复与人工回复的 AI 标识开关')
    assert.ok(!html.includes('id="advShowSidebarPanel"'), '已清理无效的侧栏内容隐藏开关')
    assert.ok(html.includes('https://github.com/cwj9195/dingtalk-gateway'), '中控台应展示 GitHub 仓库与 Star 入口')
    assert.ok(!html.includes('id="kbNav"') && !html.includes('id="cannedNav"') && !html.includes('id="reviewNav"'), '左侧导航应移除知识库、快捷回复与重复的待审核一级菜单')
    assert.ok(html.includes('id="statusEmergencyBtn"'), '全局状态栏应提供统一的紧急停止控制')
  })
})

describe('专项回归：Bot 不可变 ID 绑定、改名自动同步与投递失败实时自愈', () => {
  test('parseOrcaBotListOutput 保留不可变 id，resolveOrcaBotTarget 按 botId → botName → MCP 兜底解析', () => {
    const bots = parseOrcaBotListOutput(
      JSON.stringify({
        ok: true,
        result: {
          bots: [
            { id: 'bot-id-1', name: '保镖', agent: 'antigravity', paused: false, specialty: '' },
            {
              id: 'bot-id-2',
              name: '钉钉会话助理',
              agent: 'antigravity',
              paused: false,
              specialty: '外部会话'
            }
          ]
        }
      })
    )
    assert.equal(bots.length, 2)
    assert.equal(bots[1]?.id, 'bot-id-2')

    // 1) 优先按不可变 botId 同步改名后的最新名称
    const byId = resolveOrcaBotTarget({
      configuredName: '钉钉对外助理',
      configuredId: 'bot-id-2',
      bots,
      allowMcpFallback: false
    })
    assert.equal(byId.botName, '钉钉会话助理')
    assert.equal(byId.botId, 'bot-id-2')
    assert.equal(byId.nameChanged, true)
    assert.equal(byId.matchedBy, 'bot_id')

    // 2) 旧配置无 botId 时按名称命中并首次回填 botId
    const byName = resolveOrcaBotTarget({
      configuredName: '钉钉会话助理',
      bots,
      allowMcpFallback: false
    })
    assert.equal(byName.botName, '钉钉会话助理')
    assert.equal(byName.botId, 'bot-id-2')
    assert.equal(byName.nameChanged, false)
    assert.equal(byName.idChanged, true)
    assert.equal(byName.matchedBy, 'bot_name')

    // 3) 名称找不到且无 botId 时，仅在 allowMcpFallback=true 时用已挂载 MCP 的 Bot 兜底
    const mcpStatus = {
      保镖: { botName: '保镖', mounted: false, checkedAt: 1 },
      钉钉会话助理: { botName: '钉钉会话助理', mounted: true, checkedAt: 1 }
    }
    const byMcp = resolveOrcaBotTarget({
      configuredName: '钉钉对外助理',
      bots,
      botMcpStatus: mcpStatus,
      allowMcpFallback: true
    })
    assert.equal(byMcp.botName, '钉钉会话助理')
    assert.equal(byMcp.botId, 'bot-id-2')
    assert.equal(byMcp.nameChanged, true)
    assert.equal(byMcp.idChanged, true)
    assert.equal(byMcp.matchedBy, 'mcp_fallback')

    const noFallback = resolveOrcaBotTarget({
      configuredName: '不存在的助理',
      bots,
      botMcpStatus: mcpStatus,
      allowMcpFallback: false
    })
    assert.equal(noFallback.botName, '不存在的助理')
    assert.equal(noFallback.matchedBy, 'unchanged')

    assert.equal(
      isBotNotFoundError('error: runtime_error: There is no bot named 钉钉对外助理 on this computer'),
      true
    )
    assert.equal(isBotNotFoundError('network timeout'), false)
  })

  test('旧配置 Bot 改名时自动 MCP 兜底并回填 botId，二次改名投递失败时实时刷新按 botId 自愈重试', async () => {
    let currentBotName = '钉钉会话助理'
    let mcpMountedForCurrent = true
    const sendTargets: string[] = []
    const now = 1_798_200_000_000

    setGatewayRuntimeAdapter({
      enableLoopbackServer: true,
      loopbackPort: 0,
      persistRuntimeFile: false,
      persistSourcesFile: false,
      now: () => now,
      resolveOrcaCliBin: () => '/usr/local/bin/orca',
      resolveDwsBin: () => '/usr/local/bin/dws',
      execRunner: async (_bin, args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { id: 'uuid-other', name: '其他助理', agent: 'antigravity', paused: false, specialty: '' },
                  {
                    id: 'uuid-dingtalk',
                    name: currentBotName,
                    agent: 'antigravity',
                    paused: false,
                    specialty: '钉钉外部会话'
                  }
                ]
              }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'bot' && args[1] === 'tools') {
          const targetIdx = args.indexOf('--bot')
          const target = targetIdx >= 0 ? args[targetIdx + 1] : ''
          const own =
            target === currentBotName && mcpMountedForCurrent
              ? [{ name: 'dingtalk-gateway', status: 'connected' }]
              : []
          return { stdout: JSON.stringify({ ok: true, result: { own } }), stderr: '', exitCode: 0 }
        }
        if (args[0] === 'terminal' && args[1] === 'create') {
          return { stdout: JSON.stringify({ ok: true, result: { handle: 'term_test_1' } }), stderr: '', exitCode: 0 }
        }
        if (args[0] === 'orchestration' && args[1] === 'send') {
          const toIdx = args.indexOf('--to')
          const toVal = toIdx >= 0 ? args[toIdx + 1] : ''
          sendTargets.push(toVal)
          if (toVal !== `bot:${currentBotName}`) {
            return {
              stdout: '',
              stderr: `error: runtime_error: There is no bot named ${toVal.replace(/^bot:/, '')} on this computer`,
              exitCode: 1
            }
          }
          return {
            stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-sync-1' } }),
            stderr: '',
            exitCode: 0
          }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: false,
        defaultBotName: '钉钉对外助理'
      }
    })

    const worker = await mountWorker(workerModule, { host })
    try {
      const runtime = getActiveGatewayRuntime()
      assert.ok(runtime, 'runtime 应已激活')
      // 等待启动异步发现完成
      await new Promise((r) => setTimeout(r, 40))

      // 1) 启动发现后，旧默认名「钉钉对外助理」自动经 MCP 兜底同步为「钉钉会话助理」并回填不可变 botId
      const snap1 = runtime!.getSnapshot()
      assert.equal(snap1.settings.defaultBotName, '钉钉会话助理')
      assert.equal(snap1.settings.defaultBotId, 'uuid-dingtalk')

      // 2) 模拟该 Bot 再次改名为「钉钉客服专员」（且即使不依赖 MCP 兜底，也能凭不可变 botId 精准追随）
      currentBotName = '钉钉客服专员'
      mcpMountedForCurrent = false
      const port = runtime!.getLoopbackPort()
      const authToken = runtime!.getLoopbackAuthToken()
      assert.ok(port && authToken, '回环服务端口与 authToken 应就绪')
      const simRes = await fetch(`http://127.0.0.1:${port}/api/test/simulate-inbound`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          conversationId: 'cid-rename-test',
          eventType: 'direct',
          senderName: '陈郅皓',
          senderOpenDingTalkId: 'staff-rename-1',
          text: '测试改名后自动恢复投递'
        })
      })
      assert.equal(simRes.status, 200)
      const simJson = (await simRes.json()) as {
        ok: boolean
        delivered?: boolean
        botName?: string
      }
      assert.equal(simJson.ok, true)
      assert.equal(simJson.delivered, true, '投递遇 Bot 不存在后应自动刷新同步并重试成功')
      assert.equal(simJson.botName, '钉钉客服专员')
      assert.deepEqual(sendTargets, ['bot:钉钉会话助理', 'bot:钉钉客服专员'])
      assert.equal(runtime!.getSnapshot().settings.defaultBotName, '钉钉客服专员')
      assert.equal(runtime!.getSnapshot().settings.defaultBotId, 'uuid-dingtalk')

      // 3) 手动切换默认助理时应同步更新 defaultBotId，不被旧 botId 覆盖回去
      await worker.request('gateway.updateSettings', { defaultBotName: '其他助理' })
      const snapAfterSwitch = runtime!.getSnapshot()
      assert.equal(snapAfterSwitch.settings.defaultBotName, '其他助理')
      assert.equal(snapAfterSwitch.settings.defaultBotId, 'uuid-other')
    } finally {
      await worker.deactivate()
      resetGatewayRuntimeAdapter()
    }
  })

  test('MCP 受控主动发信（/v1/reply/proactive）：仅限已记录唯一目标、复用护栏/限流/紧急停止与审计记录', async () => {
    const dwsSendCalls: string[][] = []
    let now = 1_798_210_000_000

    setGatewayRuntimeAdapter({
      enableLoopbackServer: true,
      loopbackPort: 0,
      persistRuntimeFile: false,
      persistSourcesFile: false,
      now: () => now,
      resolveOrcaCliBin: () => '/usr/local/bin/orca',
      resolveDwsBin: () => '/usr/local/bin/dws',
      execRunner: async (_bin, args) => {
        if (args[0] === 'chat' && args[1] === 'message') {
          dwsSendCalls.push(args)
          return {
            stdout: JSON.stringify({ result: { openMessageId: `msg-proactive-${dwsSendCalls.length}` } }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { bots: [{ id: 'uuid-ding', name: '钉钉会话助理', agent: 'antigravity', paused: false, specialty: '' }] }
            }),
            stderr: '',
            exitCode: 0
          }
        }
        if (args[0] === 'bot' && args[1] === 'tools') {
          return { stdout: JSON.stringify({ ok: true, result: { own: [{ name: 'dingtalk-gateway', status: 'connected' }] } }), stderr: '', exitCode: 0 }
        }
        return { stdout: '{}', stderr: '', exitCode: 0 }
      }
    })

    const host = mockHost({
      settings: {
        listeningEnabled: false,
        autoReplyMasterSwitch: false,
        defaultBotName: '钉钉会话助理',
        rateLimitMaxPerMinute: 2,
        writePrimaryMode: 'dws_user'
      }
    })

    const worker = await mountWorker(workerModule, { host })
    try {
      const runtime = getActiveGatewayRuntime()
      assert.ok(runtime)
      const port = runtime!.getLoopbackPort()
      const authToken = runtime!.getLoopbackAuthToken()
      assert.ok(port && authToken)

      // 通过内部 SourceStore 写入 3 条已记录会话（其中 2 条同名用于验证歧义拦截）
      const store = (runtime as unknown as { sourceStore: SourceStore }).sourceStore
      store.recordInbound({
        chatType: 'direct',
        eventType: 'direct',
        conversationId: 'cid-czh-1',
        chatName: '陈郅皓',
        messageId: 'msg-czh-1',
        senderOpenDingTalkId: 'staff-czh-1',
        senderName: '陈郅皓',
        text: '现在网点管理的oss使用的base服务的吗？',
        receivedAt: now - 5000
      })
      store.recordInbound({
        chatType: 'direct',
        eventType: 'direct',
        conversationId: 'cid-dup-1',
        chatName: '同名同事',
        messageId: 'msg-dup-1',
        senderOpenDingTalkId: 'staff-dup-1',
        senderName: '同名同事',
        text: '测试1',
        receivedAt: now - 4000
      })
      store.recordInbound({
        chatType: 'direct',
        eventType: 'direct',
        conversationId: 'cid-dup-2',
        chatName: '同名同事',
        messageId: 'msg-dup-2',
        senderOpenDingTalkId: 'staff-dup-2',
        senderName: '同名同事',
        text: '测试2',
        receivedAt: now - 3000
      })

      const callProactive = async (body: Record<string, unknown>) => {
        const res = await fetch(`http://127.0.0.1:${port}/v1/reply/proactive`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify(body)
        })
        return { status: res.status, json: (await res.json()) as Record<string, unknown> }
      }

      // 1) 未记录目标 -> 404 target_not_found
      const notFound = await callProactive({ targetName: '陌生人', text: '你好' })
      assert.equal(notFound.status, 404)
      assert.equal(notFound.json.error, 'target_not_found')

      // 2) 同名多会话 -> 409 ambiguous_target，返回候选列表不乱发
      const ambiguous = await callProactive({ targetName: '同名同事', text: '你好' })
      assert.equal(ambiguous.status, 409)
      assert.equal(ambiguous.json.error, 'ambiguous_target')
      assert.equal((ambiguous.json.candidates as unknown[]).length, 2)
      assert.equal(dwsSendCalls.length, 0)

      // 3) 命中出站安全护栏（本机路径）-> 403 guardrail_blocked，不外发
      const blocked = await callProactive({
        targetName: '陈郅皓',
        text: '请看 /Users/amoy/secret/key.pem'
      })
      assert.equal(blocked.status, 403)
      assert.equal(blocked.json.error, 'guardrail_blocked')
      assert.equal(dwsSendCalls.length, 0)

      // 4) 按唯一联系人名称主动发信成功，写入 manualReplies 与 outbound_sent 审计
      const sent1 = await callProactive({
        targetName: '陈郅皓',
        text: '网点管理 OSS 是按 base 服务方式走的。',
        reason: '主人明确授权补发历史消息',
        quoteMessageId: 'msg-czh-1'
      })
      assert.equal(sent1.status, 200)
      assert.equal(sent1.json.ok, true)
      assert.equal(sent1.json.conversationId, 'cid-czh-1')
      assert.equal(sent1.json.deliveredBy, 'dws_user')
      assert.equal(dwsSendCalls.length, 1)

      const snapAfterSent = runtime!.getSnapshot()
      const czhSource = snapAfterSent.sources.find((s) => s.conversationId === 'cid-czh-1')
      assert.equal(czhSource?.messages.at(-1)?.manualReplies?.length, 1)
      assert.ok(
        snapAfterSent.auditLogs.some(
          (l) => l.action === 'outbound_sent' && l.summary.includes('受控主动发信已发送') && l.summary.includes('主人明确授权补发历史消息')
        )
      )

      // 5) 按 conversationId 发第 2 条成功，第 3 条命中单会话每分钟限流（上限 2）
      const sent2 = await callProactive({
        conversationId: 'cid-czh-1',
        text: '补充说明：如还有问题随时说。'
      })
      assert.equal(sent2.status, 200)
      const rateLimited = await callProactive({
        conversationId: 'cid-czh-1',
        text: '第 3 条触发限流'
      })
      assert.equal(rateLimited.status, 429)
      assert.equal(rateLimited.json.error, 'rate_limited')
      assert.equal(dwsSendCalls.length, 2)

      // 6) 开启紧急停止 -> 403 emergency_stop
      await worker.request('gateway.toggleEmergencyStop', { enabled: true })
      now += 61_000
      const stopped = await callProactive({
        conversationId: 'cid-czh-1',
        text: '紧急停止后禁止发送'
      })
      assert.equal(stopped.status, 403)
      assert.equal(stopped.json.error, 'emergency_stop')
      assert.equal(dwsSendCalls.length, 2)
    } finally {
      await worker.deactivate()
      resetGatewayRuntimeAdapter()
    }
  })
})
