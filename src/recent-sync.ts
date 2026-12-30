import { execFile } from 'node:child_process'

/** 从 `dws` 主动拉取到的近期活跃会话摘要。 */
export interface RecentDingTalkChat {
  /** 钉钉会话 ID（`openConversationId`）。 */
  conversationId: string
  /** 会话名称（单聊为对方昵称，群聊为群名）。 */
  chatName: string
  /** 是否群聊。 */
  isGroup: boolean
  /** 最近一条消息预览文本。 */
  lastMessageText: string
  /** 最近活跃时间戳（毫秒）。 */
  lastMessageAt: number
  /** 对方 `openDingTalkId`（单聊时如有）。 */
  peerOpenId?: string
  /** 真实头像 URL（如有）。 */
  avatarUrl?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function runDwsJson(dwsBin: string, args: string[], dwsProfile?: string): Promise<unknown> {
  const fullArgs = (dwsProfile ?? '').trim() ? ['--profile', (dwsProfile ?? '').trim(), ...args] : args
  return new Promise((resolve, reject) => {
    execFile(
      dwsBin,
      fullArgs,
      { env: { ...process.env, NO_COLOR: '1' }, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || stdout || err.message || 'dws 执行失败').trim()))
          return
        }
        try {
          resolve(JSON.parse(stdout.trim() || '[]'))
        } catch (parseErr) {
          reject(parseErr)
        }
      }
    )
  })
}

/**
 * 解析 `dws chat +chat-list` 或 `dws chat +recent-conversations` 的 JSON 输出。
 *
 * @param parsed dws 返回的原始 JSON。
 * @returns 归一化后的近期活跃会话列表。
 */
export function parseRecentChatsOutput(parsed: unknown): RecentDingTalkChat[] {
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : isRecord(parsed) && Array.isArray(parsed.conversations)
        ? parsed.conversations
        : isRecord(parsed) && Array.isArray(parsed.chats)
          ? parsed.chats
          : isRecord(parsed) && isRecord(parsed.result) && Array.isArray(parsed.result.items)
            ? parsed.result.items
            : isRecord(parsed) && isRecord(parsed.data) && Array.isArray(parsed.data.items)
              ? parsed.data.items
              : []

  const results: RecentDingTalkChat[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!isRecord(item)) continue
    const conversationId = String(
      item.openConversationId ?? item.conversationId ?? item.chatId ?? item.id ?? ''
    ).trim()
    if (!conversationId || seen.has(conversationId)) continue
    seen.add(conversationId)

    const rawType = String(item.conversationType ?? item.chatType ?? item.type ?? '').toLowerCase()
    const isGroup =
      rawType === '2' ||
      rawType === 'group' ||
      rawType === 'chat' ||
      item.isGroup === true ||
      conversationId.startsWith('cid')

    const chatName = String(
      item.title ?? item.name ?? item.chatName ?? item.peerName ?? item.senderName ?? conversationId
    ).trim()
    const lastMessageText = String(
      item.lastMessageText ?? item.lastMessage ?? item.preview ?? item.summary ?? (isGroup ? '群聊' : '单聊')
    ).trim()
    const tsRaw = item.lastMsgCreateAt ?? item.lastMessageAt ?? item.lastActiveTime ?? item.modifiedAt ?? item.updatedAt ?? Date.now()
    const lastMessageAt =
      typeof tsRaw === 'number' && Number.isFinite(tsRaw)
        ? (tsRaw < 1e12 ? tsRaw * 1000 : tsRaw)
        : typeof tsRaw === 'string' && !Number.isNaN(Date.parse(tsRaw))
          ? Date.parse(tsRaw)
          : Date.now()

    const peerOpenId =
      typeof item.peerOpenId === 'string' && item.peerOpenId.trim()
        ? item.peerOpenId.trim()
        : typeof item.openDingTalkId === 'string' && item.openDingTalkId.trim()
          ? item.openDingTalkId.trim()
          : undefined
    const avatarUrl =
      typeof item.avatar === 'string' && /^https?:\/\//i.test(item.avatar)
        ? item.avatar.trim()
        : typeof item.icon === 'string' && /^https?:\/\//i.test(item.icon)
          ? item.icon.trim()
          : typeof item.avatarUrl === 'string' && /^https?:\/\//i.test(item.avatarUrl)
            ? item.avatarUrl.trim()
            : undefined

    results.push({
      conversationId,
      chatName: chatName || conversationId,
      isGroup,
      lastMessageText,
      lastMessageAt,
      ...(peerOpenId ? { peerOpenId } : {}),
      ...(avatarUrl ? { avatarUrl } : {})
    })
  }
  return results
}

/**
 * 主动拉取最近活跃钉钉会话：优先 `+chat-list`，无权限或不可用时自动回退 `+recent-conversations`。
 *
 * @param params dws 可执行路径、组织 profile 与时间窗口。
 * @returns 拉取到的活跃会话列表。
 */
export async function fetchRecentDingTalkChats(params: {
  dwsBin: string
  dwsProfile?: string
  hours?: number
}): Promise<RecentDingTalkChat[]> {
  try {
    const raw = await runDwsJson(params.dwsBin, ['chat', '+chat-list', '--limit', '40', '-f', 'json'], params.dwsProfile)
    const chats = parseRecentChatsOutput(raw)
    if (chats.length > 0) return chats
  } catch {
    // 无权限或命令不可用时自动回退 +recent-conversations
  }
  const hours = Math.max(1, Math.min(720, Math.round(params.hours ?? 72)))
  const raw = await runDwsJson(
    params.dwsBin,
    ['chat', '+recent-conversations', '--hours', String(hours), '-f', 'json'],
    params.dwsProfile
  )
  return parseRecentChatsOutput(raw)
}

/**
 * 将钉钉头像 mediaId（如 `@lADPBbCc1drVljXNAenNAek`）解码为静态 CDN URL。
 * mediaId 去掉 `@` 后整体为 Base64url 编码的 MessagePack `[typeCode, id64, height, width]`。
 * 若输入为直链 URL，仅允许 `https://` 协议的钉钉/阿里 CDN 域名（`*.dingtalk.com`、`*.alicdn.com`）。
 *
 * @param mediaId 钉钉头像 mediaId 或 https 钉钉 CDN URL。
 * @returns 可下载的 https 头像 URL 或 undefined。
 */
export function resolveDingTalkAvatarMediaUrl(mediaId: string): string | undefined {
  const raw = mediaId.trim()
  if (!raw) return undefined
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      const hostname = parsed.hostname.toLowerCase()
      const isAllowedHost =
        hostname === 'dingtalk.com' ||
        hostname.endsWith('.dingtalk.com') ||
        hostname === 'alicdn.com' ||
        hostname.endsWith('.alicdn.com')
      return parsed.protocol === 'https:' && isAllowedHost ? raw : undefined
    } catch {
      return undefined
    }
  }
  if (!raw.startsWith('@') || raw.length < 4) return undefined
  const cleanId = raw.slice(1)
  try {
    const b64 = cleanId.replace(/-/g, '+').replace(/_/g, '/')
    const pad = b64.length % 4
    const buf = Buffer.from(pad === 0 ? b64 : b64 + '='.repeat(4 - pad), 'base64')
    if (buf.length < 5 || (buf[0] & 0xf0) !== 0x90) return undefined
    const nums: number[] = []
    let i = 1
    while (i < buf.length && nums.length < 4) {
      const b = buf[i++]
      if (b <= 0x7f) nums.push(b)
      else if (b === 0xcc && i < buf.length) nums.push(buf[i++])
      else if (b === 0xcd && i + 1 < buf.length) { nums.push(buf.readUInt16BE(i)); i += 2 }
      else if (b === 0xce && i + 3 < buf.length) { nums.push(buf.readUInt32BE(i)); i += 4 }
      else if (b === 0xcf && i + 7 < buf.length) { nums.push(0); i += 8 }
      else if (b === 0xd0 && i < buf.length) { nums.push(buf.readInt8(i++)) }
      else if (b === 0xd1 && i + 1 < buf.length) { nums.push(buf.readInt16BE(i)); i += 2 }
      else if (b === 0xd2 && i + 3 < buf.length) { nums.push(buf.readInt32BE(i)); i += 4 }
      else if (b === 0xd3 && i + 7 < buf.length) { nums.push(0); i += 8 }
      else if ((b & 0xe0) === 0xa0) { i += (b & 0x1f); nums.push(-1) }
      else if (b === 0xc4 && i < buf.length) { i += 1 + buf[i]; nums.push(-1) }
      else return undefined
    }
    const [typeCode, , height, width] = nums
    if (height > 0 && height <= 65535 && width > 0 && width <= 65535) {
      const extMap: Record<number, string> = { 0: 'jpg', 1: 'jpg', 2: 'png', 3: 'gif', 5: 'webp' }
      const ext = extMap[typeCode] ?? 'jpg'
      return `https://static-legacy.dingtalk.com/media/${cleanId}_${width}_${height}.${ext}_120x120q90.jpg`
    }
  } catch {
    // 忽略解码失败
  }
  return undefined
}

/**
 * 在 Worker 侧下载头像并转为 Data URL，避免 Orca HTML 面板沙箱拦截外部图片域名。
 *
 * @param url 头像 CDN URL。
 * @returns Data URL（`data:image/...;base64,...`）或 undefined。
 */
async function fetchAvatarAsDataUrl(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
    if (!res.ok) return undefined
    const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim()
    if (!ct.startsWith('image/')) return undefined
    const arr = new Uint8Array(await res.arrayBuffer())
    if (arr.byteLength === 0 || arr.byteLength > 256 * 1024) return undefined
    return `data:${ct};base64,${Buffer.from(arr).toString('base64')}`
  } catch {
    return undefined
  }
}

/**
 * 通过 `dws aisearch person` 解析单个联系人的真实头像 Data URL（找不到则返回 undefined）。
 *
 * @param params dws 可执行路径、联系人姓名、钉钉身份与组织 profile。
 * @returns 真实头像 Data URL 或 undefined。
 */
export async function resolvePersonAvatarUrl(params: {
  dwsBin: string
  name: string
  /** 入站发送人 ID，用于识别备注名与同名联系人。 */
  openDingTalkId: string
  dwsProfile?: string
}): Promise<string | undefined> {
  const q = params.name.trim()
  if (!q || q.length > 40) return undefined
  try {
    const raw = await runDwsJson(
      params.dwsBin,
      ['aisearch', 'person', '--query', q, '-f', 'json'],
      params.dwsProfile
    )
    const list: unknown[] = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.result)
        ? raw.result
        : isRecord(raw) && Array.isArray(raw.items)
          ? raw.items
          : isRecord(raw) && isRecord(raw.result) && Array.isArray(raw.result.items)
            ? raw.result.items
            : []
    /** 会话可能使用备注名，优先核验身份，缺少 ID 时才按姓名匹配。 */
    const target = list.find((item) => {
      if (!isRecord(item)) return false
      if (params.openDingTalkId && item.openDingTalkId) return item.openDingTalkId === params.openDingTalkId
      return String(item.author ?? item.name ?? item.nick ?? '').trim() === q
    })
    if (!isRecord(target)) return undefined
    const cand = target.authorAvatar ?? target.avatar ?? target.avatarUrl ?? target.avatarMediaId
    if (typeof cand === 'string') {
      const cdnUrl = resolveDingTalkAvatarMediaUrl(cand)
      if (cdnUrl) return (await fetchAvatarAsDataUrl(cdnUrl)) ?? cdnUrl
    }
  } catch {
    // 静默忽略人员搜索失败，前端自动回退多色文字头像
  }
  return undefined
}

/**
 * 将成员缩略图拼成两人并排、三人上单下双或四宫格，供两个面板共用。
 * @param images 已下载的成员图片，按群成员顺序排列。
 * @returns 自包含群头像，图片不足或超出缓存预算时保留文字。
 */
export function composeGroupAvatar(images: readonly string[]): string | undefined {
  /** 只嵌入栅格图片，避免将外部地址或标记写入 SVG。 */
  const tiles = images.filter(image => /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(image)).slice(0, 4)
  if (tiles.length < 2) return undefined
  /** 以 80 像素画布居中排列，留出浅色分隔线。 */
  const positions = tiles.length === 2 ? [[1,21],[41,21]]
    : tiles.length === 3 ? [[21,1],[1,41],[41,41]] : [[1,1],[41,1],[1,41],[41,41]]
  /** 图片按正方形裁切，避免非方形头像变形。 */
  const cells = tiles.map((image, i) =>
    `<image x="${positions[i][0]}" y="${positions[i][1]}" width="38" height="38" preserveAspectRatio="xMidYMid slice" href="${image}"/>`
  ).join('')
  /** 对内层数据地址编码，使外层图片可直接用于 img.src。 */
  const url = 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#edf0f4"/>${cells}</svg>`
  )
  return url.length <= 96 * 1024 ? url : undefined
}

/**
 * 只读群成员首页，最多下载四个不同成员的钉钉 CDN 缩略图。
 * @param params 本机 dws 路径、组织配置与群会话 ID。
 * @returns 拼图和完整下载时的图片顺序，内容未变、权限不足或离线时返回 undefined。
 */
export async function resolveGroupAvatarUrl(params: {
  /** 本机钉钉命令。 */
  dwsBin: string
  /** 当前组织配置。 */
  dwsProfile?: string
  /** 群的稳定标识。 */
  conversationId: string
  /** 上次完整成图的缩略图地址序列，顺序变化也需要重排。 */
  previousUrls?: string
}): Promise<{
  /** 可直接展示的群拼图数据地址。 */
  image: string
  /** 部分下载失败时省略签名，以便下次重试。 */
  urls?: string
} | undefined> {
  try {
    /** 仅解析成员列表，不持久化成员资料。 */
    const raw = await runDwsJson(params.dwsBin, ['chat', 'group', 'members', '--id', params.conversationId, '-f', 'json'], params.dwsProfile)
    if (!isRecord(raw) || !isRecord(raw.result) || !Array.isArray(raw.result.list)) return undefined
    /** 每个成员仅占一格，跳过无头像成员。 */
    const urls = new Map<string, string>()
    for (const member of raw.result.list) {
      if (!isRecord(member)) continue
      /** 不同 dws 版本的成员标识大小写有差异。 */
      const id = member.openDingtalkId ?? member.openDingTalkId
      /** 仅允许媒体 ID，禁止从成员字段直接请求任意 URL。 */
      const media = member.memberAvatarMediaId ?? member.avatarMediaId ?? member.avatar
      if (typeof id !== 'string' || !id || typeof media !== 'string' || !/^@[\w-]+$/.test(media)) continue
      /** 从钉钉媒体编码生成固定域名的缩略图地址。 */
      const url = resolveDingTalkAvatarMediaUrl(media)
      if (url) urls.set(id, url)
      if (urls.size === 4) break
    }
    if (urls.size < 2) return undefined
    /** 仅在参与拼图的头像或顺序改变时重新下载。 */
    const signature = Array.from(urls.values()).join('\n')
    if (signature === params.previousUrls) return undefined
    /** 单张下载失败不阻塞首次成图，已有完整拼图则保留并等待重试。 */
    const images = await Promise.all(Array.from(urls.values(), fetchAvatarAsDataUrl))
    /** 不为部分失败的下载缓存签名。 */
    const complete = images.every(Boolean)
    if (!complete && params.previousUrls) return undefined
    /** 首次获取时允许用至少两张有效图片生成临时拼图。 */
    const image = composeGroupAvatar(images.filter((item): item is string => !!item))
    return image ? { image, ...(complete ? { urls: signature } : {}) } : undefined
  } catch {
    return undefined
  }
}
