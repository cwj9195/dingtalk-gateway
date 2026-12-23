/**
 * 钉钉网关 Orca 右侧极简遥控器面板单元测试（基于 orca/testing）。
 * 验证：打开消息中心、3 个核心全局开关（监听 / 自动回复 / 紧急停止）、重连通道及待审提醒渲染。
 */
import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import {
  DEFAULT_CHANNEL_CONFIG,
  DEFAULT_GATEWAY_SETTINGS,
  DEFAULT_MCP_SCRIPT_PATH,
  type GatewaySnapshot
} from './protocol'

let panel: TestPanel | undefined

afterEach(() => {
  panel?.unmount()
  panel = undefined
})

/** 创建可变测试快照，供面板 RPC Mock 模拟真实 Worker 状态流转。 */
function createSeedSnapshot(): GatewaySnapshot {
  return {
    settings: { ...DEFAULT_GATEWAY_SETTINGS },
    channelConfig: { ...DEFAULT_CHANNEL_CONFIG },
    secrets: {
      hasRobotCode: false,
      robotCodePreview: '',
      hasClientId: false,
      clientIdPreview: '',
      hasClientSecret: false
    },
    transport: {
      overall: 'connected',
      dwsChannels: { 'all-direct': 'connected' },
      streamState: 'stopped',
      loopbackPort: 55128,
      lastError: null
    },
    bindings: [],
    sessions: [],
    sources: [],
    drafts: [
      {
        id: 'draft-1',
        sourceKey: 'group:cid_1',
        bindingId: 'bridge-default',
        botName: '钉钉对外助理',
        conversationId: 'cid_1',
        chatName: '研发群',
        eventType: 'at_me',
        messageId: 'msg-1',
        senderOpenDingTalkId: 'open_u1',
        senderName: '李四',
        inboundText: '排期定了吗？',
        replyText: '已确认。',
        confidence: 0.72,
        reason: '置信度低于阈值',
        writeMode: 'dws_user',
        createdAt: 1_760_000_000_000
      }
    ],
    decisions: [],
    auditLogs: [],
    mcpScriptPath: DEFAULT_MCP_SCRIPT_PATH,
    nodePath: '/opt/node22/bin/node',
    selfIdentity: null,
    consoleUrl: 'http://127.0.0.1:55128/auth?token=test_ui_token',
    botMcpStatus: {},
    safetyPolicy: {
      emergencyStop: false,
      whitelistMode: false,
      whitelist: [],
      blacklist: [],
      workHoursEnabled: false,
      workDays: [1, 2, 3, 4, 5],
      workStart: '09:00',
      workEnd: '18:30',
      holidays: [],
      sensitiveGuardEnabled: true,
      sensitiveKeywords: [],
      maxAutoRepliesPerHour: 12,
      maxConsecutiveAutoReplies: 4,
      sendDelaySeconds: 0,
      degradeOnConsecutiveErrors: 3
    },
    safetyRuntime: {
      degraded: false,
      degradedReason: null,
      consecutiveErrors: 0,
      scheduledSends: []
    }
  }
}

describe('钉钉网关极简遥控器侧边栏面板', () => {
  test('渲染打开消息中心、3 个核心全局开关、待审提示与通道重连', async () => {
    let state = createSeedSnapshot()
    let reconnected = false

    const host = mockHost({
      results: { 'shell.openExternal': { opened: true } },
      requests: {
        'gateway.getSnapshot': () => state,
        'gateway.toggleListening': (input) => {
          state = {
            ...state,
            settings: { ...state.settings, listeningEnabled: Boolean(input?.enabled) }
          }
          return state
        },
        'gateway.toggleAutoReply': (input) => {
          state = {
            ...state,
            settings: { ...state.settings, autoReplyMasterSwitch: Boolean(input?.enabled) }
          }
          return state
        },
        'gateway.toggleEmergencyStop': (input) => {
          state = {
            ...state,
            safetyPolicy: { ...state.safetyPolicy!, emergencyStop: Boolean(input?.enabled) }
          }
          return state
        },
        'gateway.reconnect': () => {
          reconnected = true
          return state
        }
      }
    })

    panel = await mount(panelModule, { host })

    assert.ok(panel.find({ text: /全局后台服务/ }))
    assert.ok(panel.find({ text: /有 1 条待审草稿/ }))

    await panel.press({ role: 'button', text: '打开消息中心' })
    await panel.toggle({ label: '全局监听' })
    assert.equal(state.settings.listeningEnabled, true)

    await panel.toggle({ label: '全局自动回复' })
    assert.equal(state.settings.autoReplyMasterSwitch, true)

    await panel.toggle({ label: '紧急停止外发' })
    assert.equal(state.safetyPolicy?.emergencyStop, true)
    assert.ok(panel.find({ text: /紧急停止生效中/ }))

    await panel.press({ role: 'button', text: '重连通道' })
    assert.equal(reconnected, true)
  })
})
