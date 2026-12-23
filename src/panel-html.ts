import type { OrcaFrameApi } from 'orca/frame'
import {
  GITHUB_REPO_URL,
  GROUP_AVATAR_REFRESH_MS,
  type DraftItem,
  type GatewaySnapshot,
  type SourceRecord
} from './protocol'

/** 钉钉风格多色头像调色板（按名称哈希稳定映射）。 */
const AVATAR_COLORS = ['#1677ff', '#0891b2', '#0d9488', '#7c3aed', '#d97706', '#dc2626', '#2563eb', '#059669']

/** 原生 HTML 侧栏面板样式（钉钉网关侧栏面板，自动适配 Orca 明暗主题）。 */
const PANEL_CSS = `
  :root {
    --bg: #ffffff; --bg-soft: #f5f6f8; --bg-hover: #eef2f6; --border: #e6e8ec;
    --text: #18202c; --muted: #64748b; --accent: #1677ff; --accent-soft: #e8f3ff;
    --accent-ink: #1358c9; --success: #16a34a; --success-soft: #eafaf0;
    --warning: #d97706; --warning-soft: #fef6e7; --danger: #dc2626; --danger-soft: #fdeeee;
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  }
  :root.dark {
    --bg: #151921; --bg-soft: #1e2430; --bg-hover: #262e3d; --border: #2c3545;
    --text: #eef2f7; --muted: #94a3b8; --accent: #3b82f6; --accent-soft: #1e3252;
    --accent-ink: #93c5fd; --success: #4ade80; --success-soft: #142c20;
    --warning: #fbbf24; --warning-soft: #2e2412; --danger: #f87171; --danger-soft: #31191d;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--text); font-family: var(--font); font-size: 13px; overflow: hidden; }
  button, input, textarea { font-family: inherit; font-size: 13px; color: var(--text); }
  .shell { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

  /* 顶部状态与核心控制 */
  .head { padding: 10px 12px 9px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; }
  .head-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .title-wrap { min-width: 0; }
  .title { font-size: 15px; font-weight: 650; line-height: 1.25; }
  .sub { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 5px; margin-top: 3px; flex-wrap: wrap; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex-shrink: 0; }
  .dot.connected { background: var(--success); }
  .dot.connecting, .dot.degraded { background: var(--warning); }
  .dot.error { background: var(--danger); }
  .stat-warn { color: var(--danger); font-weight: 600; }
  .icon-btn { height: 28px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-size: 12px; flex-shrink: 0; }
  .icon-btn:hover { background: var(--bg-hover); }
  .icon-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .controls-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
  .switches { display: flex; align-items: center; gap: 10px; font-size: 11.5px; color: var(--muted); }
  .sw { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; user-select: none; }
  .sw input { appearance: none; width: 26px; height: 15px; border-radius: 10px; background: var(--border); position: relative; cursor: pointer; margin: 0; }
  .sw input::after { content: ""; position: absolute; top: 2px; left: 2px; width: 11px; height: 11px; border-radius: 50%; background: #fff; transition: transform 0.15s; }
  .sw input:checked { background: var(--accent); }
  .sw input:checked::after { transform: translateX(11px); }
  .stop-btn { border: 1px solid var(--border); background: var(--bg-soft); color: var(--danger); border-radius: 999px; padding: 2px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
  .stop-btn:hover { background: var(--danger-soft); border-color: var(--danger); }
  .stop-btn.active { background: var(--danger); border-color: var(--danger); color: #fff; }

  /* 置顶「需要你处理」待办区 */
  .action-zone { padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--bg-soft); display: flex; flex-direction: column; gap: 7px; flex-shrink: 0; max-height: 38vh; overflow-y: auto; }
  .action-zone-title { font-size: 11.5px; font-weight: 650; color: var(--warning); display: flex; align-items: center; justify-content: space-between; }
  .action-card { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
  .action-card.danger { border-color: var(--danger); background: var(--danger-soft); }
  .action-card.warn { border-color: var(--warning); }
  .action-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; }
  .action-preview { font-size: 12px; color: var(--muted); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .action-ops { display: flex; gap: 6px; flex-wrap: wrap; }

  /* 搜索与筛选 */
  .toolbar { padding: 8px 12px; display: flex; flex-direction: column; gap: 7px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
  .search { width: 100%; border: 0; background: var(--bg-soft); border-radius: 8px; padding: 7px 10px; outline: none; font-size: 12.5px; }
  .search:focus { box-shadow: 0 0 0 1.5px var(--accent); }
  .pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .pill { border: 1px solid var(--border); background: var(--bg); color: var(--muted); border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
  .pill.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }

  /* 清爽会话列表（无冗余按钮） */
  .list { flex: 1; overflow-y: auto; }
  .row { display: grid; grid-template-columns: 38px minmax(0, 1fr); gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--border); cursor: pointer; align-items: center; }
  .row:hover { background: var(--bg-hover); }
  .av { width: 38px; height: 38px; border-radius: 50%; color: #fff; display: grid; place-items: center; font-size: 13px; font-weight: 600; flex-shrink: 0; overflow: hidden; }
  .av.group { border-radius: 10px; }
  .row-body { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .row-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .row-name { font-weight: 600; font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row-time { font-size: 11px; color: var(--muted); flex-shrink: 0; }
  .row-bot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .row-prev { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
  .tag { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; font-weight: 600; flex-shrink: 0; }
  .tag.ai { background: var(--success-soft); color: var(--success); }
  .tag.warn { background: var(--warning-soft); color: var(--warning); }
  .tag.accent { background: var(--accent-soft); color: var(--accent-ink); }
  .unread-badge { min-width: 17px; height: 17px; padding: 0 5px; border-radius: 999px; background: var(--accent); color: #fff; font-size: 10.5px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }

  /* 会话详情视图 */
  .chat-head { padding: 9px 12px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-shrink: 0; }
  .back-btn { border: 0; background: transparent; color: var(--accent-ink); cursor: pointer; padding: 2px 4px; font-weight: 500; flex-shrink: 0; }
  .chat-head-ops { display: inline-flex; gap: 5px; flex-shrink: 0; }
  .mini-btn { border: 1px solid var(--border); background: var(--bg); color: var(--text); border-radius: 6px; padding: 3px 8px; font-size: 11.5px; cursor: pointer; }
  .mini-btn:hover { border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
  .mini-btn.warn { border-color: var(--warning); color: var(--warning); background: var(--warning-soft); }
  .stream { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px; background: var(--bg-soft); }
  .msg { display: flex; flex-direction: column; gap: 4px; }
  .msg-meta { font-size: 11px; color: var(--muted); display: flex; gap: 6px; align-items: center; }
  .msg-meta.out { justify-content: flex-end; }
  .bubble { background: var(--bg); border: 1px solid var(--border); border-radius: 4px 12px 12px 12px; padding: 8px 11px; white-space: pre-wrap; word-break: break-word; line-height: 1.55; max-width: 92%; align-self: flex-start; }
  .bubble.out { background: var(--accent-soft); border-color: transparent; border-radius: 12px 4px 12px 12px; align-self: flex-end; }
  .bubble img { max-width: 100%; max-height: 160px; border-radius: 6px; display: block; margin: 4px 0; }
  .bubble a { color: var(--accent-ink); text-decoration: underline; }
  .draft-box { padding: 8px 10px; border-top: 1px solid var(--warning); background: var(--bg); display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
  .composer { padding: 8px 10px; border-top: 1px solid var(--border); background: var(--bg); display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
  .composer textarea, .draft-box textarea { width: 100%; border: 1px solid var(--border); background: var(--bg-soft); border-radius: 8px; padding: 7px 9px; resize: none; outline: none; font-size: 12.5px; }
  .composer-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .btn { border: 1px solid var(--border); background: var(--bg); border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 500; }
  .btn.danger { background: var(--danger); border-color: var(--danger); color: #fff; font-weight: 500; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .empty { padding: 32px 16px; text-align: center; color: var(--muted); font-size: 12.5px; }
  .panel-foot { padding: 7px 12px; border-top: 1px solid var(--border); background: var(--bg); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; font-size: 11.5px; color: var(--muted); }
  .gh-btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); background: var(--bg-soft); color: var(--text); border-radius: 999px; padding: 3px 9px; font-size: 11.5px; cursor: pointer; text-decoration: none; }
  .gh-btn:hover { border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
  .toast { position: fixed; bottom: 12px; left: 50%; transform: translateX(-50%); background: #18202c; color: #fff; padding: 5px 12px; border-radius: 999px; font-size: 11.5px; opacity: 0; pointer-events: none; transition: opacity 0.15s; z-index: 20; }
  .toast.show { opacity: 0.94; }
`

/**
 * 转义 HTML 特殊字符，防止消息或昵称注入标签。
 *
 * @param s 原始值。
 * @returns 安全 HTML 文本。
 */
function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 渲染侧栏轻量富文本（剥离 dws 图片占位提示，支持安全外链图片与链接）。
 *
 * @param raw 原始消息文本。
 * @returns 可安全插入的 HTML。
 */
function renderRich(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/\[图片消息\]\(mediaId=[^)]+\)(?:\s*注意：[^\n]*)?/g, '')
    .trim()
  if (!cleaned) return ''
  let s = esc(cleaned)
  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt, url) =>
    `<img referrerpolicy="no-referrer" loading="lazy" src="${url}" alt="${alt || '图片'}" />`
  )
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
  )
  return s
}

/**
 * 按会话名称生成稳定的头像背景色。
 *
 * @param name 会话名称。
 * @returns 十六进制颜色值。
 */
function avatarColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length]
}

/**
 * 提取头像文字缩写（最多两字）。
 *
 * @param name 会话名称。
 * @returns 头像显示文字。
 */
function avatarLabel(name: string): string {
  const clean = name.trim()
  if (!clean) return '钉'
  return clean.length >= 2 ? clean.slice(-2) : clean
}

/**
 * 格式化消息时间戳为紧凑时间文本。
 *
 * @param ts 毫秒时间戳。
 * @returns 当天返回 HH:mm，跨天返回 M-DD。
 */
function fmtTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 统计单个会话的真实未读入站消息数。
 *
 * @param source 会话来源记录。
 * @returns 未读数量。
 */
function countUnread(source: SourceRecord): number {
  return (source.messages || []).filter((m) => m.unread && !m.dryRun).length
}

/**
 * 挂载钉钉网关原生 HTML 侧栏面板。
 *
 * @param api Orca 帧桥接 API。
 * @param root 挂载容器节点。
 */
export function mountGatewayPanel(api: OrcaFrameApi, root: HTMLElement): void {
  if (!document.getElementById('dingtalk-gw-panel-css')) {
    const style = document.createElement('style')
    style.id = 'dingtalk-gw-panel-css'
    style.textContent = PANEL_CSS
    document.head.appendChild(style)
  }

  let snap: GatewaySnapshot | null = null
  let filter: 'all' | 'unread' | 'direct' | 'group' = 'all'
  let query = ''
  let activeKey = ''
  let syncing = false
  let toastTimer: ReturnType<typeof setTimeout> | null = null

  const showToast = (msg: string) => {
    const el = root.querySelector('#gwToast') as HTMLElement | null
    if (!el) return
    el.textContent = msg
    el.classList.add('show')
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200)
  }

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast(`已复制${label}`)
    } catch {
      showToast('复制失败')
    }
  }

  const openExternal = (url: string) => {
    if (api.shell?.openExternal) void api.shell.openExternal(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
  }

  const buildAiContext = (s: SourceRecord): string => {
    const last = s.messages[s.messages.length - 1]
    return [
      `会话名称: ${s.chatName}`,
      `会话类型: ${s.chatType === 'direct' ? '单聊' : '群聊'}`,
      `openConversationId: ${s.conversationId}`,
      ...(last?.senderOpenDingTalkId ? [`openDingTalkId: ${last.senderOpenDingTalkId}`] : []),
      ...(last?.text ? [`最近消息: ${last.text.slice(0, 200)}`] : [])
    ].join('\n')
  }

  const githubFooterHtml = `<div class="panel-foot">
    <span>钉钉网关</span>
    <button type="button" class="gh-btn" id="pGithubStar" title="在 GitHub 查看源码并点亮 Star">★ GitHub Star</button>
  </div>`

  /** 渲染「需要你处理」置顶卡片区（紧急停止、安全降级、待审草稿、终端审批）。 */
  const renderActionZoneHtml = (currentSnap: GatewaySnapshot): string => {
    const cards: string[] = []
    if (currentSnap.safetyPolicy?.emergencyStop) {
      cards.push(`<div class="action-card danger">
        <div class="action-head"><strong>紧急停止生效中</strong></div>
        <div class="action-preview">所有自动外发已暂停，仅保留消息监听与草稿生成。</div>
        <div class="action-ops"><button type="button" class="btn primary" data-p-op="emergency-off">解除紧急停止</button></div>
      </div>`)
    }
    if (currentSnap.safetyRuntime?.degraded) {
      cards.push(`<div class="action-card danger">
        <div class="action-head"><strong>安全中心已自动降级</strong></div>
        <div class="action-preview">${esc(currentSnap.safetyRuntime.degradedReason || '连续异常，当前仅生成待审草稿')}</div>
        <div class="action-ops"><button type="button" class="btn primary" data-p-op="clear-degraded">解除降级</button></div>
      </div>`)
    }
    const pendingDecisions = (currentSnap.decisions || []).filter((d) => d.status === 'pending').slice(0, 2)
    for (const dec of pendingDecisions) {
      cards.push(`<div class="action-card warn">
        <div class="action-head"><strong>终端审批 · ${esc(dec.code)}</strong><span style="color:var(--muted);font-size:11px;">${esc(dec.agentTitle)}</span></div>
        <div class="action-preview">${esc(dec.snippet)}</div>
        <div class="action-ops">
          <button type="button" class="btn primary" data-p-op="dec-allow" data-code="${esc(dec.code)}">放行</button>
          <button type="button" class="btn" data-p-op="dec-deny" data-code="${esc(dec.code)}">拒绝</button>
        </div>
      </div>`)
    }
    const drafts = (currentSnap.drafts || []).slice(0, 3)
    for (const d of drafts) {
      const text = d.editedText ?? d.replyText ?? ''
      cards.push(`<div class="action-card warn">
        <div class="action-head"><strong>${esc(d.chatName)}</strong><span class="tag warn">待审</span></div>
        <div class="action-preview">${esc(text || d.reason || '待审核回复')}</div>
        <div class="action-ops">
          <button type="button" class="btn primary" data-p-op="draft-send" data-id="${esc(d.id)}">一键发送</button>
          <button type="button" class="btn" data-p-op="draft-edit" data-sk="${esc(d.sourceKey || '')}">编辑</button>
          <button type="button" class="btn" data-p-op="draft-discard" data-id="${esc(d.id)}">忽略</button>
        </div>
      </div>`)
    }
    if (!cards.length) return ''
    const totalTodo = (currentSnap.drafts?.length || 0) + pendingDecisions.length
    return `<div class="action-zone">
      <div class="action-zone-title"><span>⚡ 需要你处理${totalTodo > 0 ? ` (${totalTodo})` : ''}</span></div>
      ${cards.join('')}
    </div>`
  }

  const render = () => {
    if (!snap) {
      root.innerHTML = '<div class="shell"><div class="empty">正在连接钉钉网关…</div></div>'
      return
    }
    const statusText =
      snap.transport.overall === 'connected'
        ? '监听中'
        : snap.transport.overall === 'paused'
          ? '已暂停'
          : '连接中'
    const ov = snap.overview
    const receivedToday = ov?.receivedCount ?? 0
    const autoToday = ov?.autoRepliedCount ?? 0
    const errCount = (snap.auditLogs || []).filter((a) => a.action === 'system_error').length
    const emergencyOn = Boolean(snap.safetyPolicy?.emergencyStop)

    // 1) 会话详情视图
    if (activeKey) {
      const source = snap.sources.find((s) => s.sourceKey === activeKey)
      if (!source) {
        activeKey = ''
      } else {
        const draft: DraftItem | undefined = snap.drafts.find((d) => d.sourceKey === source.sourceKey)
        const held = Boolean(source.policy?.until)
        const msgsHtml = source.messages.map((m) => {
          const replies: string[] = []
          if (m.sentReply) {
            replies.push(
              `<div class="msg-meta out"><span class="tag ai">${m.status === 'auto_sent' ? 'AI 自动回复' : '已发送'}</span></div>` +
              `<div class="bubble out">${renderRich(m.sentReply)}</div>`
            )
          }
          for (const mr of m.manualReplies || []) {
            replies.push(
              `<div class="msg-meta out"><span>我 · ${esc(fmtTime(mr.at))}</span></div>` +
              `<div class="bubble out">${renderRich(mr.text)}</div>`
            )
          }
          return `<div class="msg">
            <div class="msg-meta"><span>${esc(m.senderName)}</span><span>${esc(fmtTime(m.receivedAt))}</span></div>
            <div class="bubble">${renderRich(m.text)}</div>
            ${replies.join('')}
          </div>`
        }).join('')

        const draftHtml = draft
          ? `<div class="draft-box">
              <div class="composer-row"><strong style="font-size:12px;color:var(--warning);">AI 待审草稿${draft.reason ? ` · ${esc(draft.reason.slice(0, 24))}` : ''}</strong>
                <div style="display:flex;gap:6px;"><button class="btn" id="pDiscardDraft">忽略</button><button class="btn primary" id="pApproveDraft">发送草稿</button></div>
              </div>
              <textarea id="pDraftText" rows="2">${esc(draft.editedText ?? draft.replyText)}</textarea>
            </div>`
          : ''

        root.innerHTML = `<div class="shell">
          <div class="chat-head">
            <button class="back-btn" id="pBack">‹ 返回</button>
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${esc(source.chatName)}</strong>
            <div class="chat-head-ops">
              <button class="mini-btn ${held ? 'warn' : ''}" id="pToggleTakeover" title="${held ? '恢复 AI 自动回复' : '暂停该会话 AI 自动回复 15 分钟'}">${held ? '恢复 AI' : '暂停 AI'}</button>
              <button class="mini-btn" id="pCopyAi" title="复制会话上下文给旁边的 Orca AI">复制给 AI</button>
            </div>
          </div>
          <div class="stream" id="pStream">${msgsHtml || '<div class="empty">暂无消息</div>'}</div>
          ${draftHtml}
          <div class="composer">
            <textarea id="pReplyInput" rows="2" placeholder="输入人工回复，Cmd/Ctrl+Enter 发送…"></textarea>
            <div class="composer-row">
              <span style="font-size:11px;color:var(--muted);">${source.chatType === 'direct' ? '私聊' : '群聊'}${held ? ' · AI 已暂停' : ''}</span>
              <button class="btn primary" id="pSendReply">发送</button>
            </div>
          </div>
          <div id="gwToast" class="toast"></div>
        </div>`

        const stream = root.querySelector('#pStream') as HTMLElement | null
        if (stream) stream.scrollTop = stream.scrollHeight
        root.querySelector('#pBack')?.addEventListener('click', () => { activeKey = ''; render() })
        root.querySelector('#pCopyAi')?.addEventListener('click', () => void copyText(buildAiContext(source), '会话上下文'))
        root.querySelector('#pToggleTakeover')?.addEventListener('click', async () => {
          const duration = held ? 'resume' : '15m'
          const res = (await api.plugin.request('gateway.takeover', { sourceKey: source.sourceKey, duration })) as GatewaySnapshot
          if (res && typeof res === 'object' && 'transport' in res) snap = res
          showToast(held ? '已恢复 AI 自动回复' : '已暂停该会话 AI 回复 15 分钟')
          render()
        })
        root.querySelector('#pApproveDraft')?.addEventListener('click', async () => {
          if (!draft) return
          const txt = (root.querySelector('#pDraftText') as HTMLTextAreaElement | null)?.value ?? draft.replyText
          const res = (await api.plugin.request('gateway.sendDraft', { id: draft.id, text: txt, reviewKey: draft.reviewKey })) as { ok?: boolean; error?: string; snapshot?: GatewaySnapshot }
          if (res?.snapshot) snap = res.snapshot
          showToast(res?.ok === false ? (res.error || '发送失败') : '草稿已发送')
          render()
        })
        root.querySelector('#pDiscardDraft')?.addEventListener('click', async () => {
          if (!draft) return
          const res = (await api.plugin.request('gateway.discardDraft', { id: draft.id })) as { snapshot?: GatewaySnapshot }
          if (res?.snapshot) snap = res.snapshot
          showToast('已忽略草稿')
          render()
        })
        const sendBtn = root.querySelector('#pSendReply') as HTMLButtonElement | null
        const inputEl = root.querySelector('#pReplyInput') as HTMLTextAreaElement | null
        const doSend = async () => {
          const text = inputEl?.value.trim() || ''
          if (!text || !source.policy?.manualKey) return
          if (sendBtn) sendBtn.disabled = true
          try {
            const res = (await api.plugin.request('gateway.manualReply', {
              sourceKey: source.sourceKey,
              manualKey: source.policy.manualKey,
              text
            })) as { ok?: boolean; error?: string; snapshot?: GatewaySnapshot }
            if (res?.snapshot) snap = res.snapshot
            if (res?.ok) {
              if (inputEl) inputEl.value = ''
              showToast('已发送')
              render()
            } else {
              showToast(res?.error || '发送失败')
            }
          } finally {
            if (sendBtn) sendBtn.disabled = false
          }
        }
        sendBtn?.addEventListener('click', () => void doSend())
        inputEl?.addEventListener('keydown', (ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
            ev.preventDefault()
            void doSend()
          }
        })
        return
      }
    }

    // 2) 主列表视图
    const q = query.trim().toLowerCase()
    const pendingKeys = new Set(snap.drafts.map((d) => d.sourceKey))
    const totalUnread = snap.sources.reduce((sum, s) => sum + countUnread(s), 0)
    const list = snap.sources.filter((s) => {
      if (filter === 'unread' && countUnread(s) === 0) return false
      if (filter === 'direct' && s.chatType !== 'direct') return false
      if (filter === 'group' && s.chatType === 'direct') return false
      if (q && !s.chatName.toLowerCase().includes(q) && !(s.messages[s.messages.length - 1]?.text || '').toLowerCase().includes(q)) return false
      return true
    })

    const rowsHtml = list.map((s) => {
      const last = s.messages[s.messages.length - 1]
      const preview = last?.text || '暂无消息'
      const isGroup = s.chatType !== 'direct'
      const unreadCount = countUnread(s)
      const avHtml = s.avatarUrl
        ? `<img referrerpolicy="no-referrer" loading="lazy" src="${esc(s.avatarUrl)}" alt="${esc(s.chatName)}" style="width:100%;height:100%;object-fit:cover;display:block;" />`
        : esc(avatarLabel(s.chatName))
      let stateTag = ''
      if (pendingKeys.has(s.sourceKey)) stateTag = '<span class="tag warn">待审</span>'
      else if (s.policy?.until) stateTag = '<span class="tag accent">暂停AI</span>'
      else if (last?.status === 'auto_sent') stateTag = '<span class="tag ai">AI已回</span>'
      const unreadHtml = unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : ''
      return `<div class="row" data-sk="${esc(s.sourceKey)}">
        <div class="av ${isGroup ? 'group' : ''}" style="background:${avatarColor(s.chatName)};">${avHtml}</div>
        <div class="row-body">
          <div class="row-top">
            <span class="row-name">${esc(s.chatName)}</span>
            <span class="row-time">${esc(fmtTime(last?.receivedAt))}</span>
          </div>
          <div class="row-bot">
            ${stateTag}
            <span class="row-prev">${esc(preview)}</span>
            ${unreadHtml}
          </div>
        </div>
      </div>`
    }).join('')

    root.innerHTML = `<div class="shell">
      <div class="head">
        <div class="head-row">
          <div class="title-wrap">
            <div class="title">钉钉网关</div>
            <div class="sub">
              <span class="dot ${esc(snap.transport.overall)}"></span>
              <span>${esc(statusText)}</span>
              <span>· 今日收 ${receivedToday}</span>
              <span>· AI回 ${autoToday}</span>
              ${errCount > 0 ? `<span class="stat-warn">· 异常 ${errCount}</span>` : ''}
            </div>
          </div>
          <div style="display:flex;gap:5px;">
            <button class="icon-btn" id="pSyncRecent" title="同步近期活跃会话" ${syncing ? 'disabled' : ''}>↻</button>
            <button class="icon-btn" id="pOpenConsole" title="打开钉钉网关网页版">↗ 网页版</button>
          </div>
        </div>
        <div class="controls-row">
          <div class="switches">
            <label class="sw"><input type="checkbox" id="pListenSw" ${snap.settings.listeningEnabled ? 'checked' : ''} /><span>监听</span></label>
            <label class="sw"><input type="checkbox" id="pAutoSw" ${snap.settings.autoReplyMasterSwitch ? 'checked' : ''} /><span>自动回复</span></label>
          </div>
          <button type="button" class="stop-btn ${emergencyOn ? 'active' : ''}" id="pEmergencyBtn" title="一键暂停或解除所有自动外发">${emergencyOn ? '已紧急停止' : '紧急停止'}</button>
        </div>
      </div>
      ${renderActionZoneHtml(snap)}
      <div class="toolbar">
        <input class="search" id="pSearch" type="search" value="${esc(query)}" placeholder="搜索会话名称或消息…" />
        <div class="pills">
          <button class="pill ${filter === 'all' ? 'active' : ''}" data-f="all">全部</button>
          <button class="pill ${filter === 'unread' ? 'active' : ''}" data-f="unread">未读${totalUnread > 0 ? ` ${totalUnread}` : ''}</button>
          <button class="pill ${filter === 'direct' ? 'active' : ''}" data-f="direct">私聊</button>
          <button class="pill ${filter === 'group' ? 'active' : ''}" data-f="group">群聊</button>
        </div>
      </div>
      <div class="list">${rowsHtml || '<div class="empty">暂无匹配会话，点击右上角 ↻ 同步近期会话</div>'}</div>
      ${githubFooterHtml}
      <div id="gwToast" class="toast"></div>
    </div>`

    root.querySelector('#pGithubStar')?.addEventListener('click', () => openExternal(GITHUB_REPO_URL))
    root.querySelector('#pOpenConsole')?.addEventListener('click', async () => {
      const res = (await api.plugin.request('gateway.getConsoleUrl', {})) as { url?: string }
      if (res?.url) openExternal(res.url)
    })
    root.querySelector('#pSyncRecent')?.addEventListener('click', async () => {
      syncing = true
      render()
      try {
        const res = (await api.plugin.request('gateway.syncRecent', { hours: 72 })) as { ok?: boolean; added?: number; total?: number; error?: string; snapshot?: GatewaySnapshot }
        if (res?.snapshot) snap = res.snapshot
        showToast(res?.ok ? `已同步近期会话（新增 ${res.added ?? 0} / 共 ${res.total ?? 0}）` : (res?.error || '同步失败'))
      } finally {
        syncing = false
        render()
      }
    })
    root.querySelector('#pListenSw')?.addEventListener('change', async (ev) => {
      const checked = (ev.target as HTMLInputElement).checked
      snap = (await api.plugin.request('gateway.toggleListening', { enabled: checked })) as GatewaySnapshot
      render()
    })
    root.querySelector('#pAutoSw')?.addEventListener('change', async (ev) => {
      const checked = (ev.target as HTMLInputElement).checked
      snap = (await api.plugin.request('gateway.toggleAutoReply', { enabled: checked })) as GatewaySnapshot
      render()
    })
    root.querySelector('#pEmergencyBtn')?.addEventListener('click', async () => {
      const next = !Boolean(snap?.safetyPolicy?.emergencyStop)
      snap = (await api.plugin.request('gateway.toggleEmergencyStop', { enabled: next })) as GatewaySnapshot
      showToast(next ? '已开启紧急停止，暂停所有自动外发' : '已解除紧急停止')
      render()
    })
    root.querySelectorAll('[data-p-op]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const el = btn as HTMLElement
        const op = el.dataset.pOp
        if (op === 'emergency-off') {
          snap = (await api.plugin.request('gateway.toggleEmergencyStop', { enabled: false })) as GatewaySnapshot
          showToast('已解除紧急停止')
        } else if (op === 'clear-degraded') {
          snap = (await api.plugin.request('gateway.clearDegraded', {})) as GatewaySnapshot
          showToast('已解除异常降级')
        } else if (op === 'dec-allow' || op === 'dec-deny') {
          const res = (await api.plugin.request('gateway.resolveDecision', {
            code: el.dataset.code || '',
            answer: op === 'dec-allow' ? 'y' : 'n'
          })) as { ok?: boolean; snapshot?: GatewaySnapshot }
          if (res?.snapshot) snap = res.snapshot
          showToast(op === 'dec-allow' ? '已放行审批' : '已拒绝审批')
        } else if (op === 'draft-send') {
          const d = snap?.drafts.find((item) => item.id === el.dataset.id)
          if (!d) return
          const res = (await api.plugin.request('gateway.sendDraft', {
            id: d.id,
            text: d.editedText ?? d.replyText,
            reviewKey: d.reviewKey
          })) as { ok?: boolean; error?: string; snapshot?: GatewaySnapshot }
          if (res?.snapshot) snap = res.snapshot
          showToast(res?.ok === false ? (res.error || '发送失败') : '已发送草稿')
        } else if (op === 'draft-discard') {
          const res = (await api.plugin.request('gateway.discardDraft', { id: el.dataset.id || '' })) as { snapshot?: GatewaySnapshot }
          if (res?.snapshot) snap = res.snapshot
          showToast('已忽略草稿')
        } else if (op === 'draft-edit' && el.dataset.sk) {
          activeKey = el.dataset.sk
        }
        render()
      })
    })
    const searchEl = root.querySelector('#pSearch') as HTMLInputElement | null
    searchEl?.addEventListener('input', () => { query = searchEl.value; render() })
    root.querySelectorAll('[data-f]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filter = (btn as HTMLElement).dataset.f as typeof filter
        render()
      })
    })
    root.querySelectorAll('.row[data-sk]').forEach((row) => {
      row.addEventListener('click', () => {
        activeKey = (row as HTMLElement).dataset.sk || ''
        render()
      })
    })
  }

  api.on('theme', ({ colorScheme }) => {
    document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  })
  /** 只接纳最新推送，防止较慢的大快照覆盖随后收到的消息。 */
  let snapshotVersion = 0
  api.plugin.on('gateway.snapshotChanged', async () => {
    /** 记录此次通知版本，过期响应直接丢弃。 */
    const revision = ++snapshotVersion
    try {
      /** 带群头像的全量状态通过 RPC 返回。 */
      const latest = await api.plugin.request('gateway.getSnapshot')
      if (closed || revision !== snapshotVersion) return
      snap = latest
      render()
    } catch {
      // Worker 重启时保留最后一次有效快照。
    }
  })
  api.plugin.on('gateway.snapshot', (payload: unknown) => {
    snapshotVersion++
    if (payload && typeof payload === 'object' && 'transport' in payload) {
      snap = payload as GatewaySnapshot
      render()
    }
  })

  /** 下一次复查从 Worker 受理后开始计时，避免请求延迟导致错过冷却边界。 */
  let groupTimer: number | undefined
  /** 面板卸载后，在途请求不得重新创建定时器。 */
  let closed = false
  /** 切换可见性时复用正在执行的请求。 */
  let checking = false

  /**
   * 面板可见时复查已有群拼图，首次加载可同时补齐单聊缺图。
   *
   * @param initial 是否为面板首次加载。
   */
  async function refreshGroups(initial = false): Promise<void> {
    window.clearTimeout(groupTimer)
    if (closed || checking || !snap || (document.hidden && !initial)) return
    checking = true
    try {
      if (initial && snap.sources.some((s) => s.chatType === 'direct' && !s.avatarUrl)) {
        await api.plugin.request('gateway.syncRecent', { avatarsOnly: true })
      } else if (snap.sources.some((s) => s.chatType === 'group')) {
        await api.plugin.request('gateway.syncRecent', { groupsOnly: true })
      }
    } catch {
      // 网关重启或离线时保持当前头像，下一轮继续。
    } finally {
      checking = false
      if (!closed && !document.hidden) {
        groupTimer = window.setTimeout(refreshGroups, GROUP_AVATAR_REFRESH_MS)
      }
    }
  }

  /** 隐藏时停止计时，恢复时由 Worker 校验每个群的冷却期。 */
  const onVisibilityChange = () => { void refreshGroups() }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', () => {
    closed = true
    window.clearTimeout(groupTimer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }, { once: true })

  render()
  void api.plugin.request('gateway.getSnapshot').then((res) => {
    if (res && typeof res === 'object' && 'transport' in res) {
      snap = res
      render()
      void refreshGroups(true)
    }
  }).catch((err) => {
    root.innerHTML = `<div class="shell"><div class="empty">连接失败：${esc(err instanceof Error ? err.message : String(err))}</div></div>`
  })
}

if (typeof window !== 'undefined' && typeof orca !== 'undefined') {
  mountGatewayPanel(orca, document.body)
}
