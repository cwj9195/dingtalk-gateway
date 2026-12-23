/**
 * 钉钉网关 Orca 右侧极简遥控器面板。
 * 严格遵循 Orca Components 规范：仅从 'orca' 导入组件与状态原语，使用 atom 管理状态，
 * 定位为全局后台服务的轻量遥控器与消息中心入口，避免与独立消息中心重复堆叠会话流与复杂表单。
 */
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Heading,
  KeyValue,
  plugin,
  read,
  Row,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Switch,
  Text,
  type OrcaNode,
  type PanelContext,
  type Tone
} from 'orca'
import {
  DEFAULT_CHANNEL_CONFIG,
  DEFAULT_GATEWAY_SETTINGS,
  DEFAULT_MCP_SCRIPT_PATH,
  type GatewaySnapshot,
  type TransportState
} from './protocol'

/** 面板默认初始快照（在 Worker 首次响应前兜底显示）。 */
const EMPTY_SNAPSHOT: GatewaySnapshot = {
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
    loopbackPort: null,
    lastError: null
  },
  bindings: [],
  sessions: [],
  sources: [],
  drafts: [],
  decisions: [],
  auditLogs: [],
  mcpScriptPath: DEFAULT_MCP_SCRIPT_PATH,
  nodePath: 'node',
  selfIdentity: null,
  consoleUrl: null,
  botMcpStatus: {}
}

/** 实时网关状态快照原子。 */
const snapshotAtom = atom<GatewaySnapshot>('gateway.snapshot', EMPTY_SNAPSHOT)

/** 初始加载标志原子。 */
const loadingAtom = atom<boolean>('gateway.loading', true)

/** 短暂操作反馈提示原子。 */
const feedbackAtom = atom<{ tone: Tone; text: string } | null>('gateway.feedback', null)

/** 防止重复点击同一操作的防抖原子。 */
const busyAtom = atom<string | null>('gateway.busy', null)

/** 通道状态展示标签与色调映射。 */
const TRANSPORT_META: Record<TransportState, { label: string; tone: Tone }> = {
  stopped: { label: '已暂停', tone: 'neutral' },
  connecting: { label: '连接中', tone: 'accent' },
  connected: { label: '监听中', tone: 'success' },
  degraded: { label: '重连中', tone: 'warning' },
  error: { label: '通道错误', tone: 'danger' }
}

/**
 * 统一执行异步遥控操作并捕获错误展示反馈。
 *
 * @param key 当前操作唯一键，用于按钮禁用防连点。
 * @param fn 异步操作函数。
 * @param successText 可选成功提示文本。
 */
async function runAction(
  key: string,
  fn: () => Promise<void>,
  successText?: string
): Promise<void> {
  if (read(busyAtom)) return
  set(busyAtom, key)
  set(feedbackAtom, null)
  try {
    await fn()
    if (successText) {
      set(feedbackAtom, { tone: 'success', text: successText })
    }
  } catch (error) {
    set(feedbackAtom, {
      tone: 'danger',
      text: error instanceof Error ? error.message : String(error)
    })
  } finally {
    set(busyAtom, null)
  }
}

/**
 * 面板挂载钩子：拉取初始快照并订阅 Worker 实时推送。
 *
 * @param ctx Orca 面板上下文。
 */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('gateway.snapshot', (next) => {
      set(snapshotAtom, next)
      set(loadingAtom, false)
    })
  )

  void plugin
    .request('gateway.getSnapshot', undefined, { signal: ctx.signal })
    .then((snap) => {
      set(snapshotAtom, snap)
      set(loadingAtom, false)
    })
    .catch((error: unknown) => {
      set(loadingAtom, false)
      set(feedbackAtom, {
        tone: 'danger',
        text: `读取状态失败：${error instanceof Error ? error.message : String(error)}`
      })
    })
}

/**
 * 渲染钉钉网关右侧极简遥控器面板。
 *
 * @returns Orca 节点树。
 */
export default function GatewayRemotePanel(): OrcaNode {
  const snap = read(snapshotAtom)
  const loading = read(loadingAtom)
  const feedback = read(feedbackAtom)
  const busy = read(busyAtom)
  const transportMeta = TRANSPORT_META[snap.transport.overall] ?? TRANSPORT_META.stopped
  const emergencyStop = snap.safetyPolicy?.emergencyStop === true
  const degraded = snap.safetyRuntime?.degraded === true
  const pendingCount = snap.drafts.length
  const portText = snap.transport.loopbackPort
    ? `127.0.0.1:${snap.transport.loopbackPort}`
    : '未启动'

  return (
    <Stack {...{ gap: 'md' }}>
      {/* 顶部标题、实时连接状态与全局服务说明 */}
      <Stack {...{ gap: 'xs' }}>
        <Row {...{ justify: 'between', align: 'center', gap: 'sm' }}>
          <Heading {...{ level: 3 }}>钉钉网关</Heading>
          <Badge {...{ tone: transportMeta.tone }}>{transportMeta.label}</Badge>
        </Row>
        <Text {...{ size: 'xs', muted: true }}>
          全局后台服务，不随左侧工作区或机器人切换。
        </Text>
      </Stack>

      {/* 主入口：一键进入独立消息中心 */}
      <Button
        {...{
          variant: 'solid',
          tone: 'accent',
          disabled: !snap.consoleUrl || busy !== null,
          onPress: () =>
            void runAction('open-console', async () => {
              if (!snap.consoleUrl) throw new Error('本地消息中心服务尚未就绪')
              await shell.openExternal(snap.consoleUrl)
            })
        }}
      >
        打开消息中心
      </Button>

      {loading ? (
        <Spinner {...{ label: '正在同步网关状态…' }} />
      ) : null}

      {feedback ? (
        <Callout {...{ tone: feedback.tone, title: feedback.text }} />
      ) : null}

      {/* 异常、安全阻断与待办提醒（仅存在时显示，平时零干扰） */}
      {snap.transport.overall === 'error' ? (
        <Callout {...{ tone: 'danger', title: '通道错误' }}>
          <Text {...{ size: 'xs' }}>
            {snap.transport.lastError || '钉钉监听通道异常，请检查网络或尝试重连。'}
          </Text>
        </Callout>
      ) : null}

      {emergencyStop ? (
        <Callout {...{ tone: 'warning', title: '紧急停止生效中' }}>
          <Text {...{ size: 'xs' }}>已暂停所有自动外发，仅保留消息接收与草稿生成。</Text>
        </Callout>
      ) : null}

      {degraded ? (
        <Callout {...{ tone: 'danger', title: '安全中心已自动降级' }}>
          <Text {...{ size: 'xs' }}>
            {snap.safetyRuntime?.degradedReason || '连续异常后已切为仅生成草稿。'}
          </Text>
        </Callout>
      ) : null}

      {pendingCount > 0 ? (
        <Callout {...{ tone: 'accent', title: `有 ${pendingCount} 条待审草稿` }}>
          <Text {...{ size: 'xs' }}>请打开消息中心核对并发送。</Text>
        </Callout>
      ) : null}

      {/* 3 个核心全局遥控开关 */}
      <Card {...{ title: '快捷总闸' }}>
        <Stack {...{ gap: 'sm' }}>
          <Switch
            {...{
              label: '全局监听',
              checked: snap.settings.listeningEnabled,
              disabled: busy !== null,
              onChange: (enabled) =>
                void runAction('toggle-listening', async () => {
                  const next = await plugin.request('gateway.toggleListening', { enabled })
                  set(snapshotAtom, next)
                })
            }}
          />
          <Separator />
          <Switch
            {...{
              label: '全局自动回复',
              checked: snap.settings.autoReplyMasterSwitch,
              disabled: busy !== null,
              onChange: (enabled) =>
                void runAction('toggle-auto-reply', async () => {
                  const next = await plugin.request('gateway.toggleAutoReply', { enabled })
                  set(snapshotAtom, next)
                })
            }}
          />
          <Separator />
          <Switch
            {...{
              label: '紧急停止外发',
              checked: emergencyStop,
              disabled: busy !== null,
              onChange: (enabled) =>
                void runAction('toggle-emergency', async () => {
                  const next = await plugin.request('gateway.toggleEmergencyStop', { enabled })
                  set(snapshotAtom, next)
                })
            }}
          />
        </Stack>
      </Card>

      {/* 轻量运行概览与快捷重连 */}
      <Card {...{ title: '运行状态' }}>
        <Stack {...{ gap: 'sm' }}>
          <KeyValue
            {...{
              items: [
                { label: '默认助理', value: snap.settings.defaultBotName || '未配置' },
                { label: '会话 / 待审', value: `${snap.sources.length} 个会话 · ${pendingCount} 条待审` },
                { label: '消息中心地址', value: portText }
              ]
            }}
          />
          <Row {...{ gap: 'sm', justify: 'end' }}>
            {degraded ? (
              <Button
                {...{
                  size: 'sm',
                  disabled: busy !== null,
                  onPress: () =>
                    void runAction(
                      'clear-degraded',
                      async () => {
                        const next = await plugin.request('gateway.clearDegraded')
                        set(snapshotAtom, next)
                      },
                      '已解除异常降级'
                    )
                }}
              >
                解除降级
              </Button>
            ) : null}
            <Button
              {...{
                size: 'sm',
                variant: 'ghost',
                disabled: busy !== null,
                onPress: () =>
                  void runAction(
                    'reconnect',
                    async () => {
                      const next = await plugin.request('gateway.reconnect')
                      set(snapshotAtom, next)
                    },
                    '已触发通道重连'
                  )
              }}
            >
              重连通道
            </Button>
          </Row>
        </Stack>
      </Card>
    </Stack>
  )
}
