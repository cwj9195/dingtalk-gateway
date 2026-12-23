/**
 * 钉钉网关精简侧边栏面板 `orca plugin check` 多场景定义。
 * 覆盖精简主视图（默认暂停、活跃直通含草稿与最近来源）、折叠高级区展开态以及通道错误深色态。
 */
import { defineCheck } from 'orca/testing'
import {
  DEFAULT_CHANNEL_CONFIG,
  DEFAULT_GATEWAY_SETTINGS,
  DEFAULT_MCP_SCRIPT_PATH,
  type GatewaySnapshot
} from './protocol'

/** 构造默认暂停态快照（常驻回环收发台已就绪）。 */
const PAUSED_SNAPSHOT: GatewaySnapshot = {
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
    overall: 'stopped',
    dwsChannels: {},
    streamState: 'stopped',
    loopbackPort: 54321,
    lastError: null
  },
  bindings: [],
  sessions: [],
  sources: [],
  drafts: [],
  decisions: [],
  auditLogs: [],
  mcpScriptPath: DEFAULT_MCP_SCRIPT_PATH,
  nodePath: '/usr/local/bin/node',
  selfIdentity: null,
  consoleUrl: 'http://127.0.0.1:54321/auth?token=check_ui_token',
  botMcpStatus: {}
}

/** 构造处于活跃 bridge 运行态的典型快照（含待审草稿、来源历史、MCP 状态与审批项）。 */
const ACTIVE_BRIDGE_SNAPSHOT: GatewaySnapshot = {
  ...PAUSED_SNAPSHOT,
  settings: {
    ...DEFAULT_GATEWAY_SETTINGS,
    listeningEnabled: true,
    autoReplyMasterSwitch: false,
    defaultConfidenceThreshold: 0.85,
    defaultBotName: '钉钉对外助理',
    writePrimaryMode: 'dws_user',
    decisionRelayEnabled: true
  },
  channelConfig: {
    ...DEFAULT_CHANNEL_CONFIG,
    readMode: 'dws_only',
    defaultWriteMode: 'dws_user',
    decisionTarget: 'cid_ops_group_001',
    decisionTargetType: 'group',
    approverOpenDingTalkIds: ['open_owner_001']
  },
  secrets: {
    hasRobotCode: true,
    robotCodePreview: 'din…8a9f',
    hasClientId: false,
    clientIdPreview: '',
    hasClientSecret: false
  },
  transport: {
    overall: 'connected',
    dwsChannels: { 'all-direct': 'connected', 'at-me': 'connected' },
    streamState: 'stopped',
    loopbackPort: 54321,
    lastError: null
  },
  sessions: [
    {
      conversationId: 'cid_project_group',
      botName: '钉钉对外助理',
      chatId: 'chat-001',
      title: '钉钉·研发项目群',
      turnCount: 4,
      updatedAt: 1_760_000_000_000
    }
  ],
  sources: [
    {
      sourceKey: 'group:cid_project_group',
      chatType: 'group',
      eventType: 'at_me',
      conversationId: 'cid_project_group',
      chatName: '研发项目群',
      senderOpenDingTalkId: 'open_user_002',
      senderName: '张三',
      session: {
        conversationId: 'cid_project_group',
        botName: '钉钉对外助理',
        chatId: 'chat-001',
        title: '钉钉·研发项目群',
        turnCount: 4,
        updatedAt: 1_760_000_000_000
      },
      lastMessagePreview: '请问今晚 8 点发布窗口是否确认？',
      lastActivityAt: 1_760_000_000_000,
      pendingDraftCount: 1,
      messages: [
        {
          id: 'smsg-1',
          messageId: 'msg-001',
          eventType: 'at_me',
          senderOpenDingTalkId: 'open_user_002',
          senderName: '张三',
          text: '请问今晚 8 点发布窗口是否确认？',
          receivedAt: 1_760_000_000_000,
          botName: '钉钉对外助理',
          suggestedReply: '目前正在核对发布窗口，预计 10 分钟内同步结论。',
          confidence: 0.72,
          draftId: 'draft-101',
          status: 'pending',
          reason: '置信度 72% 低于阈值 85%',
          latency: {
            gatewayInMs: 185,
            botThinkMs: 3420,
            outboundSendMs: 215,
            totalMs: 3820
          },
          updatedAt: 1_760_000_000_000
        }
      ]
    }
  ],
  drafts: [
    {
      id: 'draft-101',
      sourceKey: 'group:cid_project_group',
      bindingId: 'bridge-default',
      botName: '钉钉对外助理',
      conversationId: 'cid_project_group',
      chatName: '研发项目群',
      eventType: 'at_me',
      messageId: 'msg-001',
      senderOpenDingTalkId: 'open_user_002',
      senderName: '张三',
      inboundText: '请问今晚 8 点发布窗口是否确认？',
      replyText: '目前正在核对发布窗口，预计 10 分钟内同步结论。',
      confidence: 0.72,
      reason: '置信度 72% 低于阈值 85%',
      writeMode: 'dws_user',
      createdAt: 1_760_000_000_000
    }
  ],
  decisions: [
    {
      code: 'D-101',
      terminalId: 'term_1',
      workspaceName: 'dingtalk-gateway (main)',
      agentTitle: 'Codex',
      snippet: 'Allow running `pnpm test` in <local-path>? [y/N]',
      status: 'pending',
      createdAt: 1_760_000_000_000
    }
  ],
  auditLogs: [
    {
      id: 'aud-1',
      at: 1_760_000_000_000,
      action: 'draft_queued',
      summary: '回复已降级进入待审草稿（研发项目群）：置信度 72% 低于阈值 85%',
      conversationId: 'cid_project_group',
      botName: '钉钉对外助理'
    },
    {
      id: 'aud-2',
      at: 1_760_000_000_000,
      action: 'outbound_sent',
      summary: '已自动回复 研发项目群 / 张三（通道：dws_user）',
      conversationId: 'cid_project_group',
      botName: '钉钉对外助理',
      deliveredBy: 'dws_user',
      latency: {
        gatewayInMs: 185,
        botThinkMs: 3420,
        outboundSendMs: 215,
        totalMs: 3820
      },
      detail: '总计 3820ms（入站 185ms · 思考 3420ms · 发送 215ms）'
    }
  ],
  botMcpStatus: {
    钉钉对外助理: {
      botName: '钉钉对外助理',
      mounted: true,
      checkedAt: 1_760_000_000_000,
      detail: 'dingtalk-gateway (mounted)'
    }
  }
}

/** 构造通道异常状态的快照。 */
const ERROR_SNAPSHOT: GatewaySnapshot = {
  ...ACTIVE_BRIDGE_SNAPSHOT,
  transport: {
    overall: 'error',
    dwsChannels: { 'all-direct': 'error', 'at-me': 'error' },
    streamState: 'stopped',
    loopbackPort: 54321,
    lastError: 'dws 未登录或令牌已过期，请重新执行 dws auth login'
  }
}

export default defineCheck({
  /** 默认暂停态：精简主视图 + 高级区块全部折叠。 */
  defaultPaused: {
    requests: {
      'gateway.getSnapshot': () => PAUSED_SNAPSHOT
    }
  },

  /** 活跃 bridge 主视图（含待审草稿快捷操作与最近来源摘要，高级区块折叠）。 */
  activeBridgeMain: {
    requests: {
      'gateway.getSnapshot': () => ACTIVE_BRIDGE_SNAPSHOT
    }
  },

  /** 展开全部 3 个高级折叠区块（企业机器人/Stream、终端审批回流、护栏与审计）。 */
  advancedSectionsExpanded: {
    persisted: {
      plugin: {
        'gateway.advEnterpriseOpen': true,
        'gateway.advDecisionsOpen': true,
        'gateway.advGuardrailsOpen': true
      }
    },
    requests: {
      'gateway.getSnapshot': () => ACTIVE_BRIDGE_SNAPSHOT
    }
  },

  /** 通道错误提示态（深色主题）。 */
  transportErrorDark: {
    theme: 'dark',
    requests: {
      'gateway.getSnapshot': () => ERROR_SNAPSHOT
    }
  }
})
