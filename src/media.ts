/**
 * 入站图片/媒体下载与安全文件访问校验模块。
 * 调用 `dws chat +messages-resource-download` 时严格将子进程 cwd 设为 ~/.orca/dingtalk-gateway/media（0700）
 * 并仅传入工作目录内的相对路径，满足 dws 禁止绝对路径与 `..` 的参数约束；同时为回环 `/api/media/:filename`
 * 提供严格的单层安全文件名校验，杜绝路径穿越。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { buildDwsChildEnv } from './inbound'
import type { SourceMediaAttachment } from './protocol'
import { defaultExecFileRunner, type ExecFileRunner } from './routing'

/** 允许通过 /api/media/:filename 访问的单层安全文件名白名单正则（兼容 dws 以 $mediaId 命名的落盘文件）。 */
const SAFE_MEDIA_FILENAME_RE = /^[A-Za-z0-9$][A-Za-z0-9$._-]{0,199}$/

/** 常见图片扩展名到安全 MIME 类型的映射表（SVG 不以内联 SVG 输出，防脚本注入）。 */
const MEDIA_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif'
}

/** 下载入站图片的入参。 */
export interface DownloadInboundMediaParams {
  /** 普通附件的资源类型，图片沿用原有下载逻辑。 */
  readonly attachmentType?: 'fileId' | 'mediaId'
  /** 本机 dws 可执行文件路径。 */
  readonly dwsBin: string
  /** 可选 dws 多组织 profile。 */
  readonly dwsProfile?: string
  /** 钉钉消息中的图片 mediaId / resourceId。 */
  readonly mediaId: string
  /** 所属消息的 openMessageId。 */
  readonly messageId: string
  /** 所属会话的 openConversationId。 */
  readonly conversationId: string
  /** 本地媒体落地目录（默认 ~/.orca/dingtalk-gateway/media）。 */
  readonly mediaDir?: string
  /** 可选命令执行器（测试注入）。 */
  readonly execRunner?: ExecFileRunner
}

/**
 * 返回默认入站媒体存储目录绝对路径（~/.orca/dingtalk-gateway/media）。
 *
 * @returns 媒体目录路径。
 */
export function getDefaultMediaDir(): string {
  return join(homedir(), '.orca', 'dingtalk-gateway', 'media')
}

/**
 * 严格校验文件名是否为单层安全文件名（禁止路径分隔符、..、空字节及非白名单字符）。
 *
 * @param name 待校验的文件名。
 * @returns 安全合法返回 true。
 */
export function isSafeMediaFilename(name: string): boolean {
  if (!name || name.length > 200) return false
  if (name.includes('/') || name.includes('\\') || name.includes('\0') || name.includes('..')) {
    return false
  }
  if (basename(name) !== name) return false
  return SAFE_MEDIA_FILENAME_RE.test(name)
}

/**
 * 将 URL 中的 `:filename` 解析为位于 mediaDir 内的绝对文件路径；任何越界或非法文件名均返回 null。
 *
 * @param mediaDir 允许访问的本地媒体根目录。
 * @param rawFilename URL 路径段中的原始文件名（可能含 URL 编码）。
 * @returns 经过双重边界校验的绝对路径，非法返回 null。
 */
export function resolveSafeMediaFilePath(mediaDir: string, rawFilename: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawFilename)
  } catch {
    return null
  }
  if (!isSafeMediaFilename(decoded)) return null

  const root = resolve(mediaDir)
  const target = resolve(root, decoded)
  if (!target.startsWith(`${root}${sep}`)) return null
  return target
}

/**
 * 按文件扩展名返回安全的 HTTP Content-Type。
 *
 * @param fileName 文件名。
 * @returns MIME 类型字符串。
 */
export function getMediaMimeType(fileName: string): string {
  const ext = extname(fileName).toLowerCase()
  return MEDIA_MIME_MAP[ext] ?? 'application/octet-stream'
}

/**
 * 构造 `dws chat +messages-resource-download` 参数数组，始终使用相对路径 `--output ./`。
 *
 * @param params 资源 ID、消息 ID、会话 ID 与可选 profile。
 * @returns 传给 execFile 的参数数组。
 */
export function buildDwsMediaDownloadArgs(params: {
  readonly mediaId: string
  readonly messageId: string
  readonly conversationId: string
  readonly dwsProfile?: string
}): string[] {
  const args = [
    'chat',
    '+messages-resource-download',
    '--resource-id',
    params.mediaId.trim(),
    '--message-id',
    params.messageId.trim(),
    '--open-conversation-id',
    params.conversationId.trim(),
    '--output',
    './'
  ]
  const profile = (params.dwsProfile ?? '').trim()
  if (profile) {
    args.push('--profile', profile)
  }
  return args
}

/**
 * 从 dws 下载命令的 JSON 标准输出中尝试提取下载落盘的文件名。
 *
 * @param stdout 命令标准输出文本。
 * @returns 提取到的单层安全文件名或 null。
 */
function extractFileNameFromDwsOutput(stdout: string): string | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const candidates: Array<Record<string, unknown>> = []
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const root = parsed as Record<string, unknown>
      candidates.push(root)
      if (typeof root.data === 'object' && root.data !== null && !Array.isArray(root.data)) {
        candidates.push(root.data as Record<string, unknown>)
      }
      if (typeof root.result === 'object' && root.result !== null && !Array.isArray(root.result)) {
        candidates.push(root.result as Record<string, unknown>)
      }
    }
    const keys = [
      'fileName',
      'file_name',
      'filename',
      'path',
      'filePath',
      'file_path',
      'output',
      'outputPath',
      'output_path',
      'savedPath',
      'saved_path',
      'file'
    ]
    for (const obj of candidates) {
      for (const key of keys) {
        const val = obj[key]
        if (typeof val === 'string' && val.trim().length > 0) {
          const base = basename(val.trim())
          if (isSafeMediaFilename(base)) return base
        }
      }
    }
  } catch {
    // 非 JSON 输出时回退目录扫描
  }
  return null
}

/**
 * 调用 `dws chat +messages-resource-download` 将入站图片或用户主动请求的附件下载到本地受限媒体目录（0700）。
 * 失败时返回带 failed=true 的降级附件记录，绝不抛出未捕获异常阻断主流程。
 *
 * @param params 下载参数与可注入依赖。
 * @returns 下载成功或失败降级后的 SourceMediaAttachment。
 */
export async function downloadInboundMedia(
  params: DownloadInboundMediaParams
): Promise<SourceMediaAttachment> {
  const mediaDir = params.mediaDir ?? getDefaultMediaDir()
  const runner = params.execRunner ?? defaultExecFileRunner

  try {
    mkdirSync(mediaDir, { recursive: true, mode: 0o700 })
  } catch (error) {
    return {
      mediaId: params.mediaId,
      fileName: '',
      localPath: '',
      url: '',
      failed: true,
      error: `创建媒体目录失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  if (params.attachmentType) {
    /** 固定安全文件名，不依赖同目录其他并发下载的完成顺序。 */
    const fileName = 'file-' + createHash('sha256').update(JSON.stringify([
      params.dwsProfile, params.conversationId, params.messageId, params.attachmentType, params.mediaId
    ])).digest('hex')
    /** 缓存文件不使用外部提供的文件名。 */
    const localPath = join(mediaDir, fileName)
    try {
      if (!existsSync(localPath)) {
        /** 钉盘文件不依赖消息参数，普通媒体仍锁定原会话。 */
        const args = ['chat', '+messages-resource-download', '--type', params.attachmentType,
          '--resource-id', params.mediaId, '--output', './' + fileName]
        if (params.attachmentType === 'mediaId') args.push('--message-id', params.messageId, '--open-conversation-id', params.conversationId)
        if (params.dwsProfile) args.push('--profile', params.dwsProfile)
        /** 下载失败绝不回退到目录中其他文件。 */
        const result = await runner(params.dwsBin, args, buildDwsChildEnv(), mediaDir)
        if (result.exitCode !== 0) throw new Error('附件下载失败，请检查当前账号的访问权限')
      }
      if (!statSync(localPath).isFile()) throw new Error('附件不可用')
      return { fileName, localPath, url: '/api/media/' + fileName }
    } catch {
      return { fileName: '', localPath: '', url: '', failed: true, error: '附件下载失败，请检查资源有效期和账号权限' }
    }
  }

  let beforeFiles = new Set<string>()
  try {
    beforeFiles = new Set(readdirSync(mediaDir))
  } catch {
    beforeFiles = new Set<string>()
  }

  const args = buildDwsMediaDownloadArgs({
    mediaId: params.mediaId,
    messageId: params.messageId,
    conversationId: params.conversationId,
    dwsProfile: params.dwsProfile
  })

  try {
    const res = await runner(params.dwsBin, args, buildDwsChildEnv(), mediaDir)
    if (res.exitCode !== 0) {
      return {
        mediaId: params.mediaId,
        fileName: '',
        localPath: '',
        url: '',
        failed: true,
        error: (res.stderr || res.stdout || `dws 下载退出码 ${res.exitCode}`).trim()
      }
    }

    let fileName = extractFileNameFromDwsOutput(res.stdout)
    if (fileName) {
      const checked = resolveSafeMediaFilePath(mediaDir, fileName)
      if (!checked || !existsSync(checked)) {
        fileName = null
      }
    }

    if (!fileName) {
      const afterFiles = readdirSync(mediaDir)
      const added = afterFiles
        .filter((f) => !beforeFiles.has(f) && isSafeMediaFilename(f))
        .map((f) => {
          const full = join(mediaDir, f)
          const st = statSync(full)
          return { f, mtimeMs: st.mtimeMs, isFile: st.isFile() }
        })
        .filter((item) => item.isFile)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)

      if (added.length > 0) {
        fileName = added[0].f
      }
    }

    if (!fileName) {
      return {
        mediaId: params.mediaId,
        fileName: '',
        localPath: '',
        url: '',
        failed: true,
        error: 'dws 下载返回成功但未在媒体目录找到安全落盘文件'
      }
    }

    const localPath = join(mediaDir, fileName)
    return {
      mediaId: params.mediaId,
      fileName,
      localPath,
      url: `/api/media/${encodeURIComponent(fileName)}`,
      failed: false
    }
  } catch (error) {
    return {
      mediaId: params.mediaId,
      fileName: '',
      localPath: '',
      url: '',
      failed: true,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
