/**
 * 轻量 Node.js 22 内置模块类型声明，供零第三方依赖的 Orca Worker 插件通过严格 TypeScript 检查。
 */

/** Node.js 可读流最小接口。 */
interface NodeReadableStream {
  setEncoding(encoding: 'utf8'): void
  on(event: 'data', listener: (chunk: string) => void): this
  on(event: 'end', listener: () => void): this
  on(event: 'error', listener: (error: Error) => void): this
  on(event: 'close', listener: () => void): this
  removeAllListeners(): this
}

/** Node.js 可写流最小接口。 */
interface NodeWritableStream {
  write(chunk: string): boolean
  end(chunk?: string): void
}

/** Node.js 子进程最小接口。 */
interface NodeChildProcess {
  readonly pid?: number
  readonly stdin: NodeWritableStream | null
  readonly stdout: NodeReadableStream | null
  readonly stderr: NodeReadableStream | null
  kill(signal?: string): boolean
  on(event: 'error', listener: (error: Error & { code?: string }) => void): this
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): this
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): this
  removeAllListeners(): this
}

/** Node.js spawn 配置项最小接口。 */
interface NodeSpawnOptions {
  readonly stdio?: readonly ('pipe' | 'ignore')[]
  readonly env?: Record<string, string | undefined>
  readonly windowsHide?: boolean
  readonly cwd?: string
}

/** Node.js execFile 配置项最小接口。 */
interface NodeExecFileOptions {
  readonly encoding?: 'utf8'
  readonly env?: Record<string, string | undefined>
  readonly cwd?: string
  readonly timeout?: number
  readonly maxBuffer?: number
  readonly windowsHide?: boolean
}

/** Node.js execFileSync 配置项最小接口。 */
interface NodeExecFileSyncOptions {
  readonly encoding: 'utf8'
  readonly env?: Record<string, string | undefined>
  readonly stdio?: readonly ('ignore' | 'pipe')[]
  readonly timeout?: number
}

declare module 'node:child_process' {
  /** 子进程句柄类型。 */
  export type ChildProcess = NodeChildProcess
  /** spawn 启动选项类型。 */
  export type SpawnOptions = NodeSpawnOptions
  /** 启动不经过 shell 的子进程。 */
  export function spawn(
    command: string,
    args: readonly string[],
    options?: NodeSpawnOptions
  ): NodeChildProcess
  /** 异步执行外部命令并收集标准输出与标准错误。 */
  export function execFile(
    file: string,
    args: readonly string[],
    options: NodeExecFileOptions,
    callback: (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void
  ): NodeChildProcess
  /** 同步执行外部命令并返回 UTF-8 输出。 */
  export function execFileSync(
    file: string,
    args: readonly string[],
    options: NodeExecFileSyncOptions
  ): string
}

declare module 'node:stream/promises' {
  /**
   * 连接本机附件读取流与 HTTP 响应，断开时关闭两端。
   * @param source 文件读取流。
   * @param destination 已鉴权的浏览器响应。
   * @returns 完成传输后兑现的 Promise。
   */
  export function pipeline(source: NodeReadableStream, destination: import('node:http').ServerResponse): Promise<void>
}

declare module 'node:fs' {
  /**
   * 按块读取本机附件。
   * @param filePath 经校验的文件路径。
   * @returns Node 文件读取流。
   */
  export function createReadStream(filePath: string): NodeReadableStream
  /** 文件状态最小接口。 */
  export interface FileStats {
    isFile(): boolean
    readonly mtimeMs: number
    readonly size: number
    readonly mode: number
  }
  /** 检查路径是否存在。 */
  export function existsSync(filePath: string): boolean
  /** 同步读取 UTF-8 文件内容。 */
  export function readFileSync(filePath: string, encoding: 'utf8'): string
  /** 同步读取二进制文件内容。 */
  export function readFileSync(filePath: string): Uint8Array
  /** 同步列出目录内文件名列表。 */
  export function readdirSync(dirPath: string): string[]
  /** 同步读取文件元数据。 */
  export function statSync(filePath: string): FileStats
  /** 同步创建目录（支持递归与权限模式）。 */
  export function mkdirSync(filePath: string, options?: { recursive?: boolean; mode?: number }): void
  /** 同步写入 UTF-8 或二进制文件内容（支持权限模式）。 */
  export function writeFileSync(
    filePath: string,
    data: string | Uint8Array,
    options?: 'utf8' | { encoding?: 'utf8'; mode?: number }
  ): void
  /** 修改文件权限模式。 */
  export function chmodSync(filePath: string, mode: number): void
  /** 同步原子重命名或移动文件。 */
  export function renameSync(oldPath: string, newPath: string): void
  /** 删除文件。 */
  export function unlinkSync(filePath: string): void
}

declare module 'node:os' {
  /** 返回当前用户家目录路径。 */
  export function homedir(): string
  /** 返回操作系统默认临时目录路径。 */
  export function tmpdir(): string
}

declare module 'node:path' {
  /** 路径分隔符。 */
  export const sep: string
  /** 拼接多个路径段。 */
  export function join(...paths: string[]): string
  /** 返回路径所在目录。 */
  export function dirname(filePath: string): string
  /** 返回路径末级文件名。 */
  export function basename(filePath: string): string
  /** 返回文件扩展名。 */
  export function extname(filePath: string): string
  /** 将路径解析为绝对路径。 */
  export function resolve(...paths: string[]): string
}

declare module 'node:crypto' {
  /** 哈希计算器最小接口。 */
  export interface Hash {
    update(data: string): Hash
    digest(encoding: 'hex'): string
  }
  /** 缓冲字节对象最小接口。 */
  export interface ByteBuffer {
    toString(encoding: 'hex'): string
  }
  /** 生成指定字节数的加密安全随机字节。 */
  export function randomBytes(size: number): ByteBuffer
  /** 创建指定算法的哈希计算器。 */
  export function createHash(algorithm: 'sha256'): Hash
  /** 常量时间比较两个字节数组是否相等。 */
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean
}

declare module 'node:http' {
  /** HTTP 入站请求最小接口。 */
  export interface IncomingMessage extends NodeReadableStream {
    readonly method?: string
    readonly url?: string
    readonly headers: Record<string, string | string[] | undefined>
  }
  /** HTTP 出站响应最小接口。 */
  export interface ServerResponse {
    statusCode: number
    writableEnded?: boolean
    setHeader(name: string, value: string | string[]): void
    writeHead(statusCode: number, headers?: Record<string, string | string[]>): this
    write(chunk: string | Uint8Array): boolean
    end(chunk?: string | Uint8Array): void
    flushHeaders?(): void
  }
  /** HTTP 服务器地址信息。 */
  export interface AddressInfo {
    readonly address: string
    readonly port: number
  }
  /** HTTP 服务器最小接口。 */
  export interface Server {
    listen(port: number, host: string, callback?: () => void): this
    address(): AddressInfo | string | null
    close(callback?: (error?: Error) => void): this
    unref(): this
    on(event: 'error', listener: (error: Error) => void): this
  }
  /** HTTP 客户端请求最小接口（用于单测发送自定义 Host 请求头）。 */
  export interface ClientRequest {
    on(event: 'error', listener: (error: Error) => void): this
    write(chunk: string): boolean
    end(chunk?: string): void
    destroy(): void
  }
  /** HTTP 客户端请求参数最小接口。 */
  export interface RequestOptions {
    readonly host?: string
    readonly port?: number
    readonly path?: string
    readonly method?: string
    readonly headers?: Record<string, string>
  }
  /** HTTP 入站响应最小接口。 */
  export interface ClientIncomingMessage extends IncomingMessage {
    readonly statusCode?: number
  }
  /** 创建本地 HTTP 服务器。 */
  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void
  ): Server
  /** 发起底层 HTTP 请求（允许显式设置 Host 头以验证防 DNS Rebinding）。 */
  export function request(
    options: RequestOptions,
    callback: (res: ClientIncomingMessage) => void
  ): ClientRequest
}

/** Node.js process 全局对象最小接口。 */
interface NodeProcessMinimal {
  readonly pid: number
  readonly platform: string
  readonly execPath: string
  readonly env: Record<string, string | undefined>
  getuid?: () => number
  on(event: 'SIGTERM' | 'SIGINT' | 'beforeExit', listener: () => void): this
  off(event: 'SIGTERM' | 'SIGINT' | 'beforeExit', listener: () => void): this
}

declare const process: NodeProcessMinimal
