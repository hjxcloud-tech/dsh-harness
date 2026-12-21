/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { hasBin, invalidateRefreshedPath, prepareExecEnvAsync, refreshedEnv } from './exec-env'
import { t } from './i18n'
import { isReservedProfile } from './profile'
import { endpointLabel, endpointRequest, type EndpointRequest, type EndpointResponse, type ServiceEndpoint } from './service-endpoint'
import { resolveExec } from './win-exec'
import { ParentGuard } from './parent-guard'

/** 服务配置选项（来自插件设置）。 */
export interface DshServiceOptions {
  /** v2.9.0：连接端点（scheme/host/port/证书）是唯一事实源；端口相关逻辑一律取 endpoint.port。 */
  endpoint: ServiceEndpoint
  startupCommand: string
  startupCwd: string
  autoStart: boolean
  detached: boolean
  /** v2.6.0：本服务所属 DSH profile（受管注册表条目字段；缺省 web）。 */
  profile?: string
  /**
   * v3.2.0：额外注入给 DSH 进程的环境变量（如 `DSH_HOME` 独立数据目录、
   * `DSH_NODE_EXECUTABLE` 指向本插件管理的 Node）。合并顺序：刷新后的 PATH 环境 → 本项；
   * 不会覆盖已合并的 PATH，除非调用方显式写 PATH（不建议）。
   */
  extraEnv?: Readonly<Record<string, string>>
  /**
   * v3.2.2：Windows 下传入当前 Obsidian 主进程 PID，为 DSH 注入父进程守护（NODE_OPTIONS 预加载）。
   * detached=false 时宿主退出后向 DSH 派发其已注册的 SIGTERM 优雅退出；detached=true 时守护不动作。
   * 不传则行为与 3.2.1 完全一致（其它平台与测试无需提供）。
   */
  watchParentPid?: number
  /**
   * v3.2.0：放在 PATH 最前面的目录（本插件下载的便携 Node 的 bin 目录）。
   * 只追加不替换：保证 DSH / npm / pnpm shim 先命中本插件管理的运行时，父进程原有 PATH 项不丢。
   */
  prependPath?: string
  probeTimeoutMs?: number
  pollIntervalMs?: number
  readyTimeoutMs?: number
  /**
   * v2.8.7：spawn 失败时把**完整诊断**交给调用方（插件侧写进事件日志）。
   * 外部用户报「spawn 就报错」时，我们手上往往只有一句 `err.message`——Node 把关键信息放在
   * `err.code`（ENOENT＝命令找不到；EACCES/EPERM＝权限或被安全软件拦）和 `err.syscall` 上，
   * 不带上这些与实际执行的命令，谁都判断不了是哪一种。
   */
  onSpawnFailure?: (detail: string) => void
  /**
   * v3.4.0：连接已有 DSH（外部实例）。只做探活与本机认证，不拉起、不重启、不清理端口；
   * 外部服务未运行时由 ensureOnline 返回可读失败，不自动安装/启动。
   */
  external?: boolean
  /**
   * v3.4.0：外部实例 `dsh web` 启动输出里的带 token 链接；为空时仍回退读取同端口启动日志
   * （如插件之前托管过该端口，日志里可能留有仍有效的登录链接）。
   */
  externalLaunchUrl?: string
}

/**
 * 把一次 spawn 异常翻译成"能发给用户、也能回帖给人"的一行诊断。
 * 导出为纯函数以便单测真值表（三种 code 分支 + 无 code 的兜底）。
 */
export function describeSpawnError(err: unknown, command: string, args: string[]): string {
  const e = (err ?? {}) as { message?: string; code?: string; syscall?: string }
  const code = String(e.code ?? '')
  const syscall = String(e.syscall ?? '')
  // 消息段单独取：直接 `String(err)` 对非 Error 抛值会得到 `[object Object]`（lint 的
  // no-base-to-string 就是防这个），而这种抛值在真实环境里确实存在（wscript/子进程包装层）。
  let msg = 'unknown spawn error'
  if (typeof err === 'string') msg = err
  else if (err instanceof Error) msg = err.message !== '' ? err.message : err.name
  else {
    const raw = (err as { message?: unknown } | null)?.message
    if (typeof raw === 'string' && raw !== '') msg = raw
  }
  const attempt = [command, ...args].join(' ').slice(0, 220)
  // v2.8.11：macOS 单列文案。GUI 启动的应用继承 launchd 最小 PATH，旧文案「装完没重启 Obsidian」
  // 与「写 dsh 绝对路径」都会把用户引向无效操作（重启不改变 GUI 进程的 PATH；npm/pnpm/dsh 的
  // shebang 是 `#!/usr/bin/env node`，只给绝对路径仍会 ENOENT）。
  const hint = code === 'ENOENT'
    ? t(process.platform === 'darwin' ? 'svc.spawnENOENT.mac' : 'svc.spawnENOENT')
    : code === 'EACCES' || code === 'EPERM'
      ? t('svc.spawnDenied')
      : ''
  return [
    msg,
    code !== '' ? `code=${code}` : '',
    syscall !== '' ? `syscall=${syscall}` : '',
    `cmd: ${attempt}`,
    hint,
  ]
    .filter((s) => s !== '')
    .join(' | ')
}

/** DSH 服务当前状态（ensureOnline 仅返回 online / failed；'starting' 变体从未被构造，故不保留）。 */
export type DshServiceState = { kind: 'online' } | { kind: 'failed'; message: string }

/** 默认探活超时（毫秒）。 */
export const DEFAULT_PROBE_TIMEOUT_MS = 3000
/** 默认就绪轮询间隔（毫秒）。 */
export const DEFAULT_POLL_INTERVAL_MS = 1000
/** 默认就绪等待总超时（毫秒）；首次启动（含依赖预热/tsx 冷启动）实测约 1–2 分钟，放宽到 5 分钟。 */
export const DEFAULT_READY_TIMEOUT_MS = 300000

/**
 * 启动输出日志（v2.3.0）：DSH ≥0.1.2 的 Web 服务启动时打印带一次性 token 的认证 URL
 * （`dsh web: http://127.0.0.1:<port>/?token=...`）。插件把服务进程输出重定向到该日志，
 * 事后解析出 URL 供「在浏览器打开 DSH」使用（iframe 面板受 SameSite=Strict cookie 限制无法自动认证，
 * 顶层浏览器导航则可以）。
 */
export function launchLogFile(port: number): string {
  return join(tmpdir(), `dsh-web-out-${String(port)}.log`)
}

/**
 * 启动日志的"上一份留档"（v2.9.7）：每次截断日志前，若旧内容里有 token 就整份复制到这里。
 * 用途见 `DshServiceManager.resolveLaunchUrl()`——拉起失败把日志写成错误文本时，
 * 在跑的那个进程的 token 仍可能在这里。
 */
export function launchLogPrevFile(port: number): string {
  return `${launchLogFile(port)}.prev`
}

/** 从启动输出解析 `dsh web: <url>` 认证链接（忽略尾部括号附加的 LAN 地址）；未找到返回 ''。 */
export function parseLaunchUrl(text: string): string {
  const m = /dsh web: (https?:\/\/[^\s"'<>)]+)/.exec(text)
  return m?.[1] ?? ''
}

/** 当前启动的重定向日志路径（start() 设置、spawn 默认实现读取；测试注入 spawn 时忽略）。 */
export let pendingLaunchLog: string | null = null

/** 可注入的进程/网络依赖，便于测试隔离真实进程与网络。 */
export interface DshSpawnDeps {
  probe(this: void, endpoint: ServiceEndpoint): Promise<boolean>
  /**
   * 拉起服务进程。`env` 为合并 PATH 后的环境（v2.8.11 起必传）——
   * 不传 env 就是 issue #16：macOS GUI 启动的进程 PATH 里没有 Homebrew/nvm 目录。
   */
  spawnProcess(
    this: void,
    command: string,
    args: string[],
    cwd: string,
    detached: boolean,
    env: NodeJS.ProcessEnv,
  ): SpawnedProcess
  /**
   * 本次 spawn 使用的环境（缺省 `exec-env.refreshedEnv()`）。
   * 单独作为依赖是为了让单测能断言「服务拉起必须带合并 PATH」，而不必真的起进程。
   */
  spawnEnv?(this: void): NodeJS.ProcessEnv
  /**
   * 拉起前的**异步**环境准备（v2.8.11）：POSIX 上抓一次登录 shell 的真实 PATH
   * （nvm alias/default、自定义 PATH 只能这样拿到），并刷新合并缓存。
   * 有界（≤5s）且记忆化：第一次之后立即返回；Windows 上是空操作。
   */
  prepareEnv?(this: void): Promise<unknown>
  /** 启动前端口裁决（v2.6.0）：只清理受管残留（%TEMP% 注册表登记的进程树），外部 DSH 占用返回 'external' 且绝不杀。真实实现会跑 netstat/powershell/taskkill，测试必须 mock，防误杀真实 DSH。 */
  acquirePort(this: void, port: number, managedPids: readonly number[]): Promise<PortAcquisition>
  /**
   * 验证"上一份日志里的 token 是否仍被当前服务接受"（v2.9.7，`resolveLaunchUrl` 用）。
   * 缺省走真实 HTTP（GET `/?token=…&ob=1`，<400 视为接受）；测试注入以隔离网络。
   */
  verifyToken?(this: void, launchUrl: string): Promise<boolean>
  /** 终止该端口的受管残留进程树（作用域重启用）。真实实现查注册表 + taskkill，测试必须 mock。 */
  killManaged(this: void, port: number): Promise<number>
}

/**
 * 启动命令分词（v2.9.0，纯函数）：支持 `"a b"` 引号段与 `\"` 转义，反斜杠原样保留（Windows 路径）。
 *
 * 为什么需要：v2.9.0 起插件会给生成的命令追加 `--tls-cert "<含空格的证书路径>"`，
 * 旧实现按 `split(/\s+/)` 切分会把路径拆成多段。无引号的命令必须得到与旧实现**逐字相同**的结果。
 */
export function tokenizeCommand(line: string): string[] {
  const out: string[] = []
  let current = ''
  let inQuote = false
  let started = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuote) {
      if (ch === '\\' && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else if (ch === '"') {
        inQuote = false
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"') {
      inQuote = true
      started = true
      continue
    }
    if (/\s/.test(ch)) {
      if (started) {
        out.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += ch
    started = true
  }
  if (started) out.push(current)
  return out
}

/** 将模板中的全部 {port} 占位替换为端口号，trim 后按空白拆分：首段为命令，余段为参数（引号段整体算一段）。 */
export function renderCommand(template: string, port: number): { command: string; args: string[] } {
  const trimmed = template.replaceAll('{port}', String(port)).trim()
  if (trimmed === '') {
    return { command: '', args: [] }
  }
  const parts = tokenizeCommand(trimmed)
  if (parts.length === 0) {
    return { command: '', args: [] }
  }
  return { command: parts[0], args: parts.slice(1) }
}

/**
 * `--no-open` 双向自适应（纯函数）：
 * - supported=true 且命令缺该 flag → 返回补上后的命令（避免启动/重启时自动拉起浏览器）；
 * - supported=false 且命令含该 flag → 返回移除后的命令（旧版 dsh 不认识会启动失败）；
 * - 其余情况（已符合/空命令/移除后为空）→ 返回 null（表示无需写盘）。
 * 空命令返回 null：默认探测命令（detectStartupCommand）已自带 flag 逻辑，不污染用户设置。
 */
export function applyNoOpenAdaptive(cmd: string, supported: boolean): string | null {
  const trimmed = cmd.trim()
  if (trimmed === '') return null
  const hasFlag = /\s*--no-open\b/.test(trimmed)
  if (supported) {
    if (hasFlag) return null
    return `${trimmed} --no-open`
  }
  if (!hasFlag) return null
  const cleaned = trimmed.replace(/\s*--no-open\b/g, '').trim()
  return cleaned === '' ? null : cleaned
}

/**
 * 通过 PATH 探测 dsh 可执行文件：命中返回默认启动命令模板，否则返回空串。
 * `--no-open` 仅全局 CLI（dsh@0.1.0-rc.7 起）支持；仓库源码形态（pnpm dsh web）无此 flag 且无自动打开行为。
 * 注意：`dshSupportsNoOpen()` 走磁盘/版本缓存（见下），此处不触发 8 秒级的 `dsh web --help` 探测。
 *
 * v2.8.11：探测改用合并 PATH（`exec-env.hasBin`）。旧实现直接继承 `process.env.PATH`，
 * 在 macOS 上从 Dock/访达启动时只有 launchd 最小 PATH（不含 `/opt/homebrew/bin` 与 nvm 目录），
 * 全局 CLI 永远探测不到 → 启动命令回退成 `pnpm dsh …`，随后 spawn 也 ENOENT（GitHub issue #16）。
 */
export function detectStartupCommand(profile: string = 'web'): string {
  if (!hasBin('dsh')) {
    return ''
  }
  return profileStartupCommand(profile)
}

/**
 * 指定 profile 的默认启动命令（全局 CLI 形态）。CLI 实态（@deepseek-ai/dsh/lib/bin.js）：
 * `--profile` 是主程序选项，`web` 子命令是「--profile web」的别名且**拒收**父级 --profile——
 * 非 web profile 必须用 `dsh --profile <p> …` 主程序形态，不能写 `dsh web --profile <p>`。
 */
export function profileStartupCommand(profile: string): string {
  const core = profile === '' || profile === 'web'
    ? 'dsh web --port {port}'
    : `dsh --profile ${profile} --port {port}`
  // --no-open：DSH 全局 CLI 默认启动时自动打开系统浏览器（openBrowser 默认 true），面板嵌入场景不需要
  return dshSupportsNoOpen() ? `${core} --no-open` : core
}

/**
 * 「dsh 本体」选择段（web → `web` 子命令别名；非 web → 主程序 `--profile <p>`），全局 CLI 与仓库 pnpm
 * 两种形态共用同一事实源，避免两处硬编码漂移（v2.6.0；单测锁定）。
 */
export function profileBinSegment(profile: string): string {
  return profile === '' || profile === 'web' ? 'web' : `--profile ${profile}`
}

/** 仓库源码形态的默认启动命令尾段（`web|—profile p --port {port}`，不含包管理器前缀；全局 CLI 缺失时的回退用）。 */
export function repoStartupTail(profile: string): string {
  return `${profileBinSegment(profile)} --port {port}`
}

/** 已探测到的 dsh 版本（`dsh --version`，~350ms 快查；空串=未探测/失败）。 */
let cachedDshVersion = ''
/** `dsh web --help`（~8s）的探测结果；null=尚未探测。 */
let cachedNoOpenSupport: boolean | null = null

/**
 * 快速读取当前 PATH 中 dsh 的版本号（`dsh --version`，约 350ms；`dsh web --help` 约 8s，不可用于频繁探测）。
 * 失败返回空串。
 */
export function dshVersion(): string {
  if (cachedDshVersion !== '') return cachedDshVersion
  try {
    const resolved = resolveExec(process.platform, 'dsh', ['--version'])
    // v2.8.11：合并 PATH（GUI 启动时 `dsh` 在 brew/nvm 目录里，父进程 PATH 找不到）
    const out = execFileSync(resolved.command, resolved.args, { encoding: 'utf8', timeout: 5000, env: refreshedEnv() })
    cachedDshVersion = (out.trim().split(/\r?\n/)[0] ?? '').trim()
  } catch {
    cachedDshVersion = ''
  }
  return cachedDshVersion
}

/**
 * 当前 PATH 中的 dsh（全局 CLI）是否支持 `--no-open`。
 * 仓库源码形态（pnpm dsh web）无该 flag 且无自动打开行为，不适用本探测（调用方自行区分）。
 *
 * 性能约束：`dsh web --help` 实测约 8 秒（Node + CLI 冷启动），**禁止在同步加载/启动路径调用本函数**。
 * 探测应通过 `probeNoOpenSupportAsync()` 在后台执行，结果落缓存后本函数才可快速返回；
 * 未探测时返回 true（按当前已知支持的 rc.7 默认，避免改变用户既有命令）。
 */
export function dshSupportsNoOpen(): boolean {
  if (cachedNoOpenSupport !== null) return cachedNoOpenSupport
  return true
}

/**
 * 后台探测 `--no-open` 支持（`dsh web --help`，约 8 秒），完成后回调结果并缓存。
 * 全程异步（execFile 回调），不阻塞渲染线程；回调里顺带异步缓存 `dsh --version`。
 * 探测失败按「支持」处理（当前 DSH 全系支持 --no-open；按不支持处理会移除用户命令里的
 * --no-open 导致启动时弹浏览器——更常见的问题）。
 */
export function probeNoOpenSupportAsync(onDone?: (supported: boolean) => void): void {
  let resolved: { command: string; args: string[] }
  try {
    resolved = resolveExec(process.platform, 'dsh', ['web', '--help'])
  } catch {
    cachedNoOpenSupport = true
    onDone?.(true)
    return
  }
  // v2.8.11：合并 PATH（GUI 启动的 macOS 进程看不到 brew/nvm 目录里的 dsh）
  const env = refreshedEnv()
  execFile(
    resolved.command,
    resolved.args,
    { encoding: 'utf8', timeout: 15000, windowsHide: true, env },
    (err, stdout) => {
      const supported = err === null ? String(stdout).includes('no-open') : true
      cachedNoOpenSupport = supported
      try {
        const v = resolveExec(process.platform, 'dsh', ['--version'])
        execFile(v.command, v.args, { encoding: 'utf8', timeout: 5000, windowsHide: true, env }, (err2, out2) => {
          if (err2 === null) {
            cachedDshVersion = (String(out2).trim().split(/\r?\n/)[0] ?? '').trim()
          }
          onDone?.(supported)
        })
      } catch {
        onDone?.(supported)
      }
    },
  )
}

/**
 * 清理占用指定端口的 DSH 相关进程，避免残留/失效的旧实例（如 detached 常驻进程）
 * 占着端口导致新拉起失败（EADDRINUSE）后干等超时。
 * 仅终止命令行命中 DSH 白名单特征（DSH_CMD_RE / dsh-launch-* 拉起树根）的进程，绝不误杀无关服务。
 * 找不到占用者、进程已退出或工具不可用时静默返回。
 * v2.6.0 起本函数只保留给「用户显式确认后清理本端口」的路径使用；
 * 服务自动拉起前的端口裁决走 acquirePort（受管判定，外部 DSH 实例绝不杀）。
 */
export function killPortOwner(port: number): void {
  for (const pid of portOwnerPids(port)) {
    if (!isDshProcess(String(pid))) continue
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        execFileSync('kill', ['-9', String(pid)], { stdio: 'ignore' })
      }
    } catch {
      // 进程已退出，忽略
    }
  }
}

/**
 * 解析 `netstat -ano` 输出里的 TCP 监听行（v2.9.0，纯函数）：
 * 每行形如 `TCP <local> <remote> LISTENING <pid>`，local 可为 `127.0.0.1:3080` /
 * `[::1]:3080` / `192.168.1.5:3080` / `[fe80::1%12]:3080`（本机任意绑定地址与 IPv6）。
 * 只收 TCP + LISTENING 行；端口取 local 的最后一段（IPv6 地址本身含冒号，不能按整值切分）。
 */
export function parseNetstatListeners(text: string): Array<{ port: number; pid: number }> {
  const out: Array<{ port: number; pid: number }> = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // 列顺序：Proto  Local Address  Foreign Address  State  PID
    const m = /^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (m === null) continue
    const local = m[1]
    const pid = Number(m[2])
    const colon = local.lastIndexOf(':')
    if (colon <= 0) continue
    const port = Number(local.slice(colon + 1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    if (!Number.isInteger(pid) || pid <= 0) continue
    out.push({ port, pid })
  }
  return out
}

/**
 * 解析 `ss -ltnp` 输出里的监听 PID（Linux 兜底，v2.9.8）。
 * 形如：`LISTEN 0 511 127.0.0.1:3080 0.0.0.0:* users:(("node",pid=1234,fd=21))`
 */
export function parseSsListenPids(output: string, port: number): number[] {
  const pids = new Set<number>()
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('LISTEN')) continue
    // 本地地址列：`*:3080`、`127.0.0.1:3080`、`[::]:3080`、`[::1]:3080`
    const addr = /(?:^|\s)(\S+):(\d+)(?:\s|$)/.exec(line)
    if (addr === null || Number(addr[2]) !== port) continue
    for (const m of line.matchAll(/pid=(\d+)/g)) {
      const pid = Number(m[1])
      if (Number.isInteger(pid) && pid > 0) pids.add(pid)
    }
  }
  return [...pids]
}

/** 监听指定端口的所有进程 PID（netstat / lsof / ss）；查询失败或无占用者返回空数组。 */
export function portOwnerPids(port: number): number[] {
  if (process.platform === 'win32') {
    try {
      const netstat = execFileSync('netstat', ['-ano'], { encoding: 'utf8' })
      const pids = new Set<number>()
      for (const listener of parseNetstatListeners(netstat)) {
        if (listener.port === port) pids.add(listener.pid)
      }
      return [...pids]
    } catch {
      return []
    }
  }
  try {
    const out = execFileSync('lsof', ['-ti', `:${port}`], { encoding: 'utf8' })
    const pids = out
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
    if (pids.length > 0) return pids
  } catch {
    // lsof 缺失（精简 Linux）/无匹配：继续走 ss 兜底
  }
  // v2.9.8（Linux）：lsof 不是必装件（容器/精简安装常缺），ss 属 iproute2，几乎必有。
  // 端口裁决拿不到占用者会把外部实例误判为 free → 直接 EADDRINUSE，用户看不到可诊断提示。
  if (process.platform === 'linux') {
    for (const args of [['-ltnp'], ['-ltnp', `sport = :${String(port)}`]]) {
      try {
        const out = execFileSync('ss', args, { encoding: 'utf8', timeout: 8000 })
        const pids = parseSsListenPids(out, port)
        if (pids.length > 0) return pids
      } catch {
        // 没有 ss：尽力而为
      }
    }
  }
  return []
}

function isDshProcess(pid: string): boolean {
  try {
    const ps = process.platform === 'win32'
      ? execFileSync('powershell', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
      ], { encoding: 'utf8', timeout: 8000 })
      : execFileSync('ps', ['-p', pid, '-o', 'command='], { encoding: 'utf8', timeout: 8000 })
    // v2.6.0：判据从「含 dsh 字样即杀」收紧为白名单正则（旧宽松匹配曾把无关进程/桌面实例卷入端口清理）；
    // dsh-launch-* 为本插件 VBS 隐藏控制台拉起链的进程树根特征（见 winSpawnHidden）。
    return DSH_CMD_RE.test(ps) || /dsh-launch-/.test(ps)
  } catch {
    return false
  }
}

/** 一个 DSH 进程条目（升级前提示与结束结果展示用）。 */
export interface DshProcessInfo {
  pid: number
  command: string
}

/**
 * DSH 进程识别（v2.6.1：**只认官方身份**，不再靠形状猜测）。四个锚点：
 * ① 官方包路径 `@deepseek-ai/dsh…`（全局 CLI 的 node 进程，含其内嵌子包）；
 * ② 官方仓库入口路径 `deepseek-harness/apps/cli`（源码形态，绝对路径里带仓库目录名＋官方布局）；
 * ③ 插件生成的命令形态 `dsh web` / `dsh --profile`（cmd.exe / pnpm 包装层）；
 * ④ 本插件装进 profile 的桥接模块路径。
 *
 * 为什么删掉旧的三条宽松分支（`deepseek-harness[\\/]`、`dsh/lib/bin.js`、`dsh.cmd|dsh.js`）：
 * 实测存在第三方社区包 `@x1a0f3n9/dsh-web-app`、`@x1a0f3n9/dsh-client-connection` 等（**与官方共用 0.1.5-rc.x 号段**：
 * 官方 0.1.5-rc.3 于 2026-09-22 发布，第三方同名 rc.3/4/5 于 09-18～09-20）。旧分支下，任何放在 `<任意>\dsh\lib\bin.js` 的第三方
 * 包、或任何提供 `dsh.cmd` 的第三方包，都会被算进「升级前全机杀 DSH」的目标——那是不可原谅的越界。
 * 刻意保守：**宁可漏杀也不误杀无关进程**；漏掉的包装层仍由 `dsh-launch-*` 树根特征与端口占用者
 * （恒为 node 直跑官方 bin.js）两条路径覆盖，见 `portOwnerVerdict` / `killManagedForPort`。
 * 唯一残余歧义是第三方自行执行 `dsh web`（命令行文本相同，无从区分）——该情形只会让它被判为
 * `external`（端口裁决绝不杀）或在全机杀路径里被列出，后者有 `notice.killAllForUpgrade` 事先明示。
 */
export const DSH_CMD_RE = /(@deepseek-ai[\\/]dsh|deepseek-harness[\\/]apps[\\/]cli|\bdsh\s+(?:web|--profile)\b|profiles[\\/][^\\/]+[\\/]dsh-obsidian-bridge)/i

/** 纯函数：从 {pid, command} 列表筛出 DSH 进程（排除自身），便于单测。 */
export function filterDshProcesses(
  rows: ReadonlyArray<{ pid: number; command: string }>,
  selfPid: number,
): DshProcessInfo[] {
  const seen = new Set<number>()
  const out: DshProcessInfo[] = []
  for (const row of rows) {
    const pid = Number(row.pid)
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid || seen.has(pid)) continue
    if (!DSH_CMD_RE.test(String(row.command))) continue
    seen.add(pid)
    out.push({ pid, command: String(row.command) })
  }
  return out
}

/**
 * 异步执行外部命令（v2.4.0）：进程枚举/结束走异步，避免同步 PowerShell（最长 ~20s）阻塞 Obsidian 界面。
 * 失败或超时返回 ok=false，由调用方按"无进程/结束失败"处理。
 */
async function runQuiet(command: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        resolve(err ? { ok: false, out: '' } : { ok: true, out: String(stdout ?? '') })
      })
    } catch {
      resolve({ ok: false, out: '' })
    }
  })
}

/**
 * 枚举机器上所有 DSH 进程（不含当前进程）。
 * Windows：一次 Get-CimInstance 取全部 node 进程命令行（比逐 pid 查询快）；POSIX：pgrep -af。
 */
export async function listDshProcesses(): Promise<DshProcessInfo[]> {
  if (process.platform === 'win32') {
    const r = await runQuiet('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
    ], 20000)
    const trimmed = r.out.trim()
    if (!r.ok || trimmed === '') return []
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const rows = (Array.isArray(parsed) ? parsed : [parsed]).map((row) => {
        const rec = row as { ProcessId?: unknown; CommandLine?: unknown }
        return {
          pid: Number(rec.ProcessId ?? 0),
          command: typeof rec.CommandLine === 'string' ? rec.CommandLine : '',
        }
      })
      return filterDshProcesses(rows, process.pid)
    } catch {
      return []
    }
  }
  const r = await runQuiet('pgrep', ['-af', 'dsh'], 8000)
  if (!r.ok) return []
  const rows = r.out
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const sp = line.indexOf(' ')
      return { pid: Number(sp >= 0 ? line.slice(0, sp) : line), command: sp >= 0 ? line.slice(sp + 1) : '' }
    })
  return filterDshProcesses(rows, process.pid)
}

/**
 * 结束机器上所有 DSH 进程（v2.4.0：升级/重装前调用，避免 Windows 文件锁导致 npm 就地升级半途夭折）。
 * 返回实际下发的进程列表。
 * v2.4.4：**等待进程真正退出**——`taskkill` 返回 ≠ 进程已死；否则紧随其后的 `ensureOnline()`
 * 会把"正在死去的旧进程"判为 online、不拉起新服务（真机症状：重启服务后白屏 → 刷新报错 → 再重启才正常）。
 */
export async function killDshProcesses(): Promise<DshProcessInfo[]> {
  const targets = await listDshProcesses()
  const doKill = async (pid: number): Promise<void> => {
    // v2.9.8（Linux 适配）：POSIX 改用**进程组**回收。仓库形态 `pnpm dsh web` 下，
    // pnpm 是被 detached 拉起的组长、node 服务是孙进程——旧实现 `kill -9 <pnpm>` 之后
    // node 仍活着继续占端口，随后 ensureOnline 撞 EADDRINUSE（升级/重装前停止失败）。
    // killProcessTree 已有「-pid 组杀 → 单 pid 兜底」，Windows 分支行为不变。
    await killProcessTree(pid)
  }
  for (const target of targets) {
    await doKill(target.pid)
  }
  // 轮询确认退出（最多 ~8s）：仍在的补刀一次
  const deadline = Date.now() + 8000
  for (;;) {
    const left = await listDshProcesses()
    if (left.length === 0) break
    if (Date.now() > deadline) {
      for (const t of left) await doKill(t.pid)
      break
    }
    await new Promise((resolve) => window.setTimeout(resolve, 300))
  }
  return targets
}

/**
 * TCP 端口探测：走 Node 网络栈，不受渲染器 CSP 对 fetch 的限制。
 * 连接成功即端口可达（v2.9.0：按端点 host 连接，IPv6/局域网地址同样生效）。
 */
function tcpProbe(endpoint: ServiceEndpoint, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: endpoint.host, port: endpoint.port })
    const timer = window.setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, timeoutMs)
    socket.once('connect', () => {
      window.clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      window.clearTimeout(timer)
      resolve(false)
    })
  })
}

/** 默认探活实现：TCP 直连端点，连接成功即视为在线（走 Node 网络栈，不受 CSP 限制）。 */
async function defaultProbe(endpoint: ServiceEndpoint, timeoutMs?: number): Promise<boolean> {
  const t = timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  return tcpProbe(endpoint, t)
}

/** 仅当包含空格时才加引号（cmd /c 对每段加引号会解析失败）。 */
function winQuoted(part: string): string {
  return /\s/.test(part) ? `"${part}"` : part
}

/**
 * 生成 VBS `WScript.Shell.Run` 使用的 cmd 行。
 * `cmd.exe /d /s /c` 会剥掉整串的首尾引号；在命令最外层再包一对引号，
 * 才能保住带空格可执行路径自身的引号（即使同时带日志重定向）。
 */
export function winCmdRunLine(command: string, args: string[], redirect = ''): string {
  const cmdLine = [winQuoted(command), ...args.map(winQuoted)].join(' ')
  return `cmd.exe /d /s /c "${cmdLine}${redirect}"`
}

/**
 * Windows 脚本宿主路径（v2.9.7）：优先用 `%SystemRoot%\System32\wscript.exe` 绝对路径。
 *
 * 为什么不能只给裸名：`spawn('wscript.exe')` 由 libuv 按**子进程 env 的 PATH** 解析，
 * 父 PATH 缺 System32 时直接 `ENOENT`（2026-11-10 真机事故：四次拉起全失败，用户只好手工
 * `dsh web`，进而因拿不到 token 让面板永久"启动中"）。绝对路径不受 PATH 影响；
 * 取不到时退回裸名，保持旧行为。
 */
export function winScriptHostPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = (env.SystemRoot ?? env.windir ?? '').trim()
  if (root !== '') {
    const candidate = join(root.replace(/[\\/]+$/, ''), 'System32', 'wscript.exe')
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      // 探测失败按裸名处理
    }
  }
  return 'wscript.exe'
}

/**
 * Windows 隐藏控制台拉起：
 * 经 wscript + 临时 VBS（WScript.Shell.Run windowStyle=0 = SW_HIDE）启动 cmd.exe，
 * 让整条进程链（cmd → pnpm.cmd → node → DSH 后台任务）继承同一个「隐藏控制台」——
 * 与 CREATE_NO_WINDOW/windowsHide 不同，SW_HIDE 下控制台真实存在，只是窗口隐藏，
 * 因此所有后代控制台程序都继承它而不会各自新建可见窗口（实测验证）。
 * wscript 以 bWaitOnReturn=True 常驻到服务退出，退出码随 cmd 传递，便于诊断。
 */
function winSpawnHidden(command: string, args: string[], cwd: string, detached: boolean, env: NodeJS.ProcessEnv): SpawnedProcess {
  // 启动输出重定向到日志（token URL 捕获）：%TEMP% 由 cmd 展开，避免用户名含空格/非 ASCII 的引号问题
  const redirect = pendingLaunchLog !== null ? ` > "%TEMP%\\${basename(pendingLaunchLog)}" 2>&1` : ''
  const runLine = winCmdRunLine(command, args, redirect)
  const vbsPath = join(tmpdir(), `dsh-launch-${process.pid}-${Date.now()}.vbs`)
  // UTF-16LE 带 BOM：wscript 按 Unicode 解析，路径含非 ASCII（如中文用户名）也不乱码
  // On Error Resume Next：个别宿主下 Run 返回 Nothing 会抛「缺少对象」，容错后仍可启动
  const body =
    'Set sh = CreateObject("WScript.Shell")\r\n' +
    'On Error Resume Next\r\n' +
    `Set ex = sh.Run("${runLine.replaceAll('"', '""')}", 0, True)\r\n` +
    'If Err.Number = 0 And Not ex Is Nothing Then WScript.Quit ex.ExitCode\r\n'
  writeFileSync(vbsPath, '\uFEFF' + body, 'utf16le')
  // v2.8.11：env 必须在这里注入——wscript → cmd.exe → npm.cmd/pnpm.cmd → node 整条链继承它，
  // 这正是「装完免重启」在 Windows 上、以及 launchd 最小 PATH 在 macOS 上成立的前提。
  const child = spawn(winScriptHostPath(env), ['//nologo', '//b', vbsPath], {
    cwd,
    detached,
    stdio: 'ignore',
    windowsHide: true,
    env,
  })
  const cleanup = (): void => {
    try {
      unlinkSync(vbsPath)
    } catch {
      // 临时文件已不存在时静默
    }
  }
  child.once('exit', cleanup)
  child.once('error', cleanup)
  return child
}

/**
 * 默认进程拉起实现：
 * - Windows：VBS 隐藏控制台 + cmd.exe 中转（整条进程链无任何可见窗口）；
 *   detached 时创建独立进程组——服务不挂在可见控制台上，
 *   关闭任何 cmd 窗口/终端都不会中断 DSH 服务；
 * - POSIX（macOS/Linux）：始终以 detached 创建独立进程组（setsid），
 *   使 dispose 能按组整组回收 pnpm → node 全链路（单点 kill 会残留孙进程）；
 *   detached 选项仅决定退出时是否回收。
 *
 * v2.8.11：`env` 为**必传**的合并环境（`exec-env.refreshedEnv()`）。旧实现不传 env，
 * 子进程继承父进程 PATH：macOS 从 Dock/访达启动时那是 launchd 最小 PATH（无 Homebrew/nvm 目录），
 * 于是 npm/pnpm/dsh 全部 spawn ENOENT；且包管理器 shim 的 `#!/usr/bin/env node` 与
 * package script 体内的裸 `node` 都依赖同一份 PATH，故必须整链注入而不能只把命令改成绝对路径
 * （GitHub issue #16 的复现 B/C）。
 */
function defaultSpawnProcess(command: string, args: string[], cwd: string, detached: boolean, env: NodeJS.ProcessEnv): SpawnedProcess {
  if (process.platform === 'win32') {
    return winSpawnHidden(command, args, cwd, detached, env)
  }
  // POSIX：有重定向日志需求时把 stdout/stderr 指到日志 fd（token URL 捕获），否则保持 ignore
  let stdio: 'ignore' | Array<'ignore' | number> = 'ignore'
  if (pendingLaunchLog !== null) {
    try {
      const fd = openSync(pendingLaunchLog, 'a')
      stdio = ['ignore', fd, fd]
    } catch {
      // 日志不可写时退回 ignore（不影响启动）
    }
  }
  return spawn(command, args, {
    cwd,
    detached: true,
    stdio,
    windowsHide: true,
    env,
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/**
 * 最小子进程句柄（pid/on/once/kill）。
 * 用结构类型而非 node:child_process 的 ChildProcess：审核环境无 node 类型声明时
 * ChildProcess 会被判为 any，`ChildProcess | null` 联合触发 no-redundant-type-constituents 告警。
 */
export interface SpawnedProcess {
  pid?: number
  on(event: string, listener: (...args: unknown[]) => void): unknown
  once(event: string, listener: (...args: unknown[]) => void): unknown
  kill(): unknown
}

/**
 * 面板认证探测结果（v2.4.4 三态）：'auth'=需要启动 token；'open'=可直接嵌入；'unknown'=探测失败/超时。
 * 为什么必须三态：旧版把"探测失败"也当成 'open'，于是服务正重启时（GET 暂时失败）直接渲染了
 * **不带 token 的裸地址** → 必 401 白屏（真机日志实锤：`renderFrame ob=false` 后紧跟手动刷新才好）。
 */
export type PanelAuthProbe = 'auth' | 'open' | 'unknown'

/**
 * 探测面板是否需要认证（v2.4.0）：GET / 若返回 401，说明是 0.1.2+ 的浏览器会话认证，
 * 插件必须在拿到启动 token 后才能内嵌（否则 iframe 里只会是一张 401 白屏）。
 * 走 {@link endpointRequest}（Node http/https；不受渲染进程 CSP 限制；https 按端点证书严格校验）；
 * 异常/超时返回 'unknown'（调用方据此保守处理，不误判为无需认证）。
 */
export async function probePanelNeedsAuth(endpoint: ServiceEndpoint, timeoutMs = 4000): Promise<PanelAuthProbe> {
  try {
    const res = await endpointRequest(endpoint, { path: '/', method: 'GET', timeoutMs })
    if (res.status === 401) return 'auth'
    if (res.status >= 200 && res.status < 400) return 'open'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * 该启动链接的 token 是否仍被当前服务接受（v2.9.7）。
 * 用于"上一份日志留档里的 token"回退：只有服务真的认（<400）才允许塞进 iframe，
 * 否则宁可停在提示卡，也不渲染一张 401 页面。
 * 走 {@link endpointRequest}（Node http/https，不受渲染进程 CSP 限制）。
 */
export async function probeTokenAccepted(endpoint: ServiceEndpoint, launchUrl: string, timeoutMs = 4000): Promise<boolean> {
  try {
    const parsed = new URL(launchUrl)
    const query = parsed.search === '' ? '?ob=1' : `${parsed.search}&ob=1`
    const res = await endpointRequest(endpoint, { path: `${parsed.pathname}${query}`, method: 'GET', timeoutMs })
    return res.status >= 200 && res.status < 400
  } catch {
    return false
  }
}

// ---- v2.6.0 多 profile 与端口安全：受管进程注册表 / 端口三态决策 / 作用域终止 / profile 代建 ----

/** 页面级桥接探针结果（v2.6.0 启动适配检查用）。 */
export type BridgeProbeResult = 'injected' | 'missing' | 'unauthorized' | 'unreachable'

/** 桥接注入脚本在 served HTML 里的唯一标记（bridge.ts 的 `bridgeScriptSource` 一开篇就置位）。 */
export const BRIDGE_PAGE_MARKER = '__DSH_OBSIDIAN_BRIDGE__'

/**
 * 页面级探针：GET `/?token=…&ob=1`，看 DSH 实际吐出的 HTML 里有没有桥接脚本（走 Node http，不受 CSP 限制）。
 *
 * 为什么不能只看磁盘文件：DSH 的补丁层在**进程启动时**加载。磁盘上是新文件、内存里跑的是旧脚本
 * ——服务没重启，或未彻底重启的旧插件 bundle 把桥接回写覆盖——是本项目反复出现过的故障形态
 * （v1.3.0/v1.6.0/2.5.x 均为此踩过坑）。只有页面里的标记才算「真生效」。
 */
export async function probeBridgeInjected(endpoint: ServiceEndpoint, token: string, timeoutMs = 6000): Promise<BridgeProbeResult> {
  const path = `/?token=${encodeURIComponent(token)}&ob=1`
  try {
    const res = await endpointRequest(endpoint, { path, method: 'GET', timeoutMs })
    if (res.status === 401 || res.status === 403) return 'unauthorized'
    if (res.status < 200 || res.status >= 400) return 'unreachable'
    return res.text.includes(BRIDGE_PAGE_MARKER) ? 'injected' : 'missing'
  } catch {
    return 'unreachable'
  }
}

// ---- 首屏准入预检（2026-12-14）：跨站 iframe 的 403 fence ----

/**
 * 首屏准入预检结果：
 * - `fence`：403——服务端准入层按「跨站 iframe」拒绝（响应体 `forbidden`），换 token、改端口都救不了；
 * - `auth`：401——确实是认证问题（token 缺失/失效），与 fence 是两码事，卡片文案也不一样；
 * - `ok`：200–399——准入放行（含 303 种 cookie 的浏览器导航路径）；
 * - `unknown`：其它状态码、连接失败或超时——判不了；调用方**不得**据此阻断渲染。
 */
export type EmbedAdmission = 'ok' | 'fence' | 'auth' | 'unknown'

/**
 * 跨站 iframe 的请求头（2026-12-14）——**这是复现 403 的关键**。
 *
 * 从 Obsidian 面板发出的真实请求带 `Origin: app://obsidian.md` 与 `Sec-Fetch-Site: cross-site`；
 * DSH 新版服务端准入层据此判定「跨站 iframe，不放行」，直接回 403 `forbidden`。
 * 而 Node http 默认不带任何 `Sec-Fetch-*`，服务端把它当普通顶层导航（200/303）——于是
 * 「探活成功、iframe 白屏」：旧实现正是这样把 403 白页交给用户的。必须显式补齐这四个头，
 * 探针问出来的才是 iframe 真正会得到的答案。
 */
const CROSS_SITE_IFRAME_HEADERS: Readonly<Record<string, string>> = {
  Origin: 'app://obsidian.md',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'iframe',
}

/**
 * 可注入的 HTTP 出口（单测用；缺省即 {@link endpointRequest}，与同文件 `ensureProfile` 注入 exec 同一套路）。
 * 为什么可注入：准入预检的判定真值表要覆盖 403/401/303/抛错四种响应，逐例起一个真 HTTP 服务既慢又不稳。
 */
export type EmbedAdmissionRequest = (
  this: void,
  endpoint: ServiceEndpoint,
  req: EndpointRequest,
) => Promise<EndpointResponse>

/**
 * 预检请求路径（2026-12-14，纯函数）：有启动链接时取它自己的 `pathname + search`（token 就在 search 里），
 * 再补 `ob=1`（已存在不重复，拼法同 {@link probeTokenAccepted}）；没有链接或解析不了就用 `/`
 * ——裸地址只会得到 401，判定落在 `auth`，同样不会把 403/401 白页交给用户。
 */
function embedAdmissionPath(launchUrl: string | null): string {
  if (launchUrl === null || launchUrl.trim() === '') return '/'
  let parsed: URL
  try {
    parsed = new URL(launchUrl)
  } catch {
    return '/'
  }
  const search = parsed.search
  if (/(?:^|[?&])ob=1(?:[&#]|$)/.test(search)) return `${parsed.pathname}${search}`
  return `${parsed.pathname}${search === '' ? '?ob=1' : `${search}&ob=1`}`
}

/**
 * 首屏准入预检（2026-12-14）：渲染 iframe **之前**问一次「这个地址会被服务端准入层放行吗」。
 *
 * 为什么需要：本机 DSH 升到插件尚未适配的版本后，服务端准入层会对跨站 iframe 直接回 403
 * （响应体 `forbidden`）。旧实现发现不了——iframe 拿到一张 403 白页，要等 `view.ts` 的
 * `READY_BUDGET_MS`（120 秒）超时才盖「内嵌界面暂不可用」卡，用户在这之前只能对着白屏反复刷新。
 * 有了本探针，403/401 当帧就能给出「回退到适配版本 / 在浏览器打开 / 重试」三个出口。
 *
 * 判定只认状态码（不读正文，避免把服务端的 HTML 错误页文本当判据）：403=`fence`、401=`auth`、
 * 200–399=`ok`、其它/异常/超时=`unknown`。不抛异常、不打印控制台——探测失败绝不能阻断正常启动。
 */
export async function probeEmbedAdmission(
  endpoint: ServiceEndpoint,
  launchUrl: string | null,
  timeoutMs = 4000,
  request: EmbedAdmissionRequest = endpointRequest,
): Promise<EmbedAdmission> {
  try {
    const res = await request(endpoint, {
      path: embedAdmissionPath(launchUrl),
      method: 'GET',
      headers: { ...CROSS_SITE_IFRAME_HEADERS },
      timeoutMs,
    })
    if (res.status === 403) return 'fence'
    if (res.status === 401) return 'auth'
    if (res.status >= 200 && res.status < 400) return 'ok'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

/** 本插件拉起的服务进程树根（Windows＝wscript 隐藏控制台树根；POSIX＝detached 进程组组长）。 */
export interface ManagedProc {
  pid: number
  port: number
  profile: string
  startedAt: number
}

/**
 * 受管注册表文件（%TEMP% 域，与启动日志同生命周期）：系统重启即失效——pid 语义本就不该跨重启存活。
 * 仅存「本插件亲手拉起」的进程根；「重启服务」/端口清理据此把可杀范围收紧到受管集合。
 */
export function managedRegistryFile(base: string = tmpdir()): string {
  return join(base, 'dsh-obsidian-managed.json')
}

/** pid 是否存活（signal 0 探测；EPERM＝存在但无权限，按存活处理）。 */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string }).code === 'EPERM'
  }
}

/** 读受管注册表（缺文件/坏 JSON＝空表；结构校验逐条过滤）。 */
export function readManagedProcs(file: string = managedRegistryFile()): ManagedProc[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(parsed)) return []
    return parsed.filter((r): r is ManagedProc => {
      const rec = r as Partial<ManagedProc>
      return Number.isInteger(rec.pid) && (rec.pid as number) > 0 && Number.isInteger(rec.port)
    })
  } catch {
    return []
  }
}

function writeManagedProcs(rows: readonly ManagedProc[], file: string): void {
  try {
    writeFileSync(file, JSON.stringify(rows.slice(-30)), 'utf8')
  } catch {
    // 注册表写失败不影响服务；最坏情况重启/端口清理退化为确认路径
  }
}

/** 登记受管进程（按 pid 去重）。 */
export function registerManagedProc(entry: ManagedProc, file: string = managedRegistryFile()): void {
  const rows = readManagedProcs(file).filter((r) => r.pid !== entry.pid)
  rows.push(entry)
  writeManagedProcs(rows, file)
}

/** 注销受管进程（子进程 exit 回调调用）。 */
export function unregisterManagedProc(pid: number, file: string = managedRegistryFile()): void {
  const rows = readManagedProcs(file)
  const kept = rows.filter((r) => r.pid !== pid)
  if (kept.length !== rows.length) writeManagedProcs(kept, file)
}

/** 指定端口的受管 pid 列表（顺带清理死 pid 条目）。 */
export function managedPidsForPort(port: number, file: string = managedRegistryFile()): number[] {
  const rows = readManagedProcs(file)
  const alive = rows.filter((r) => isPidAlive(r.pid))
  if (alive.length !== rows.length) writeManagedProcs(alive, file)
  return alive.filter((r) => r.port === port).map((r) => r.pid)
}

/** 全进程表的一行（pid/父 pid/命令行）。 */
export interface ProcRow {
  pid: number
  ppid: number
  cmd: string
}

/** 一次全表查询取 pid/ppid/cmdline（win32 单条 Get-CimInstance；POSIX ps -eo）；失败返回 null。 */
async function readProcTable(): Promise<ProcRow[] | null> {
  if (process.platform === 'win32') {
    const r = await runQuiet('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress',
    ], 20000)
    const trimmed = r.out.trim()
    if (!r.ok || trimmed === '') return null
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const rows = (Array.isArray(parsed) ? parsed : [parsed]).map((row) => {
        const rec = row as { ProcessId?: unknown; ParentProcessId?: unknown; CommandLine?: unknown }
        return {
          pid: Number(rec.ProcessId ?? 0),
          ppid: Number(rec.ParentProcessId ?? 0),
          cmd: typeof rec.CommandLine === 'string' ? rec.CommandLine : '',
        }
      })
      return rows.filter((row) => Number.isInteger(row.pid) && row.pid > 0)
    } catch {
      return null
    }
  }
  const r = await runQuiet('ps', ['-eo', 'pid=,ppid=,args='], 10000)
  if (!r.ok) return null
  const out: ProcRow[] = []
  for (const line of r.out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m !== null) out.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3] ?? '' })
  }
  return out.length > 0 ? out : null
}

/** 纯函数：自 pid 起沿父链上溯（含自身；环保护、深度上限 32）；起点不在表中返回空数组。 */
export function ancestorChain(rows: readonly ProcRow[], pid: number): ProcRow[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const chain: ProcRow[] = []
  const seen = new Set<number>()
  let current = byPid.get(pid)
  for (let hops = 0; current !== undefined && hops < 32; hops += 1) {
    if (seen.has(current.pid)) break
    seen.add(current.pid)
    chain.push(current)
    if (current.ppid <= 0 || current.ppid === current.pid) break
    current = byPid.get(current.ppid)
  }
  return chain
}

/** 端口占用裁决三态（纯函数，v2.6.0 端口安全核心） */
export type PortOwnerVerdict = 'kill' | 'external' | 'ignore'

/**
 * 占用者处置判定：受管 ∧ 身份确证（DSH 白名单或 dsh-launch-* 树根）→ 杀；
 * 非受管但确证 DSH（如 desktop 版实例）→ external（绝不杀，交调用方引导改端口）；
 * 其余（无关进程 / 注册表命中但命令行对不上＝pid 复用）→ ignore。
 */
export function portOwnerVerdict(ownerCmd: string, isManaged: boolean): PortOwnerVerdict {
  const dsh = DSH_CMD_RE.test(ownerCmd) || /dsh-launch-/.test(ownerCmd)
  if (isManaged) return dsh ? 'kill' : 'ignore'
  return dsh ? 'external' : 'ignore'
}

/** 端口获取结果：free=空闲（或被杀后已让位）；killed=清理过受管残留；external=被外部 DSH 占用（未动它）。 */
export type PortAcquisition = 'free' | 'killed' | 'external'

async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await runQuiet('taskkill', ['/pid', String(pid), '/T', '/F'], 10000)
    return
  }
  try {
    process.kill(-pid, 'SIGKILL') // spawn 时 detached=setsid：优先整组回收
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // 已退出
    }
  }
}

/**
 * 拉起服务前的端口裁决（v2.6.0）：只清理**本插件拉起**的残留（占用者父链命中受管注册表），
 * 被外部 DSH 实例（desktop 版等）占用时返回 'external' 且**绝不杀**——多 profile 协同的底线。
 * 查询失败保守按 'free'（真正 EADDRINUSE 会体现为 spawn 退出，由 ensureOnline 轮询兜住）。
 */
export async function acquirePort(port: number, managedPids: readonly number[] = []): Promise<PortAcquisition> {
  const owners = portOwnerPids(port)
  if (owners.length === 0) return 'free'
  const table = await readProcTable()
  if (table === null) return 'free'
  const byPid = new Map(table.map((r) => [r.pid, r]))
  const managedSet = new Set(managedPids)
  let killed = 0
  let external = false
  for (const owner of owners) {
    const isManaged = ancestorChain(table, owner).some((r) => managedSet.has(r.pid))
    const verdict = portOwnerVerdict(byPid.get(owner)?.cmd ?? '', isManaged)
    if (verdict === 'kill') {
      await killProcessTree(owner)
      killed += 1
    } else if (verdict === 'external') {
      external = true
    }
  }
  if (external) return 'external'
  return killed > 0 ? 'killed' : 'free'
}

/**
 * 终止指定端口上**已登记受管**的进程树（作用域重启内核，v2.6.0）：
 * 杀前对每个 pid 三校验（非自身 ∧ 存活 ∧ 命令行命中 DSH_CMD_RE 或 dsh-launch-* 树根特征），任一不过一律跳过——
 * 防 pid 复用、防自杀；注册表仅存活于 %TEMP%，本函数永不触碰外部 DSH 实例。返回实际终止数。
 *
 * 「非自身」这一条（v2.8.4 补）：受管登记的本意是"插件自己拉起的孩子"，但在沙盒验证里我们把
 * **当前进程**写进注册表来演练 pid 复用防御，而当前进程的命令行里就带着 `--bin <…>@deepseek-ai\dsh\lib\bin.js`
 * ——它确实命中 DSH_CMD_RE。少了这道守卫，脚本会把自己 taskkill 掉（实测：日志停在 S4.4、进程消失、退出码 1）。
 * 真机上 Obsidian 进程的命令行不含 DSH 路径，所以这不是"只在测试里才需要"的让步，而是把
 * 「绝不自杀」写进判据本身。
 */
export async function killManagedForPort(port: number, file: string = managedRegistryFile()): Promise<number> {
  const entries = readManagedProcs(file).filter((r) => r.port === port)
  if (entries.length === 0) return 0
  const table = await readProcTable()
  let killed = 0
  for (const e of entries) {
    if (e.pid === process.pid) continue
    if (!isPidAlive(e.pid)) {
      unregisterManagedProc(e.pid, file)
      continue
    }
    const cmd = table?.find((r) => r.pid === e.pid)?.cmd ?? ''
    if (cmd === '' || !(DSH_CMD_RE.test(cmd) || /dsh-launch-/.test(cmd))) continue
    await killProcessTree(e.pid)
    unregisterManagedProc(e.pid, file)
    killed += 1
  }
  return killed
}

/**
 * 确保自定义 profile 存在（v2.6.0；DSH 不自动创建自定义 profile——boot 直接报
 * `profile "x" does not exist`，见 profile-boot：名称不得占用内置模板、目录已存在报错）。
 * 创建用 `dsh --profile <p> --from-default-profile web --dump-default-config`：
 * dump-config 分支组合后即退出（runDumpConfig → prepareProfile → initializeProfileFromDefault），
 * **不能**用裸启动形态——那会连服务一起 boot。
 * @returns kind：exists=已存在/内置；created=本次代建成功；failed=失败（附原因）
 */
export type ProfileEnsure = { kind: 'exists' } | { kind: 'created' } | { kind: 'failed'; error: string }

/**
 * 从外部命令输出里挑一条**给用户看**的错误行（v2.6.0 沙盒用例 S2.4 抓出）。
 *
 * 为什么不取「首个非空行」：dsh 抛未捕获异常时 stderr 的版式固定是栈定位在前——
 * 实测（0.1.5-rc.2，`--profile headless --from-default-profile web --dump-default-config`）：
 *   1| file:///…/lib/profile-boot-Dk-7KqJc.js:149
 *   2| \tif (Object.hasOwn(PROFILE_TEMPLATES, name)) throw new Error(...)
 *   3| \t                                                  ^
 *   5| Error: dsh: profile "headless" is shipped and cannot be a custom profile target; …
 *   6|     at initializeProfileFromDefault (file:///…) …
 *  13| Node.js v24.14.1
 * 取首行会把第 5 行的人话句整段吞掉（沙盒用例 S2.4 抓出）。故：优先 `Error:` 行（剥前缀），
 * 否则取首个非栈帧行（跳过 file:// 定位、代码摘录、脱字符、`at ` 帧、Node.js 版本行）。
 */
export function pickErrorLine(text: string): string {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const thrown = lines.find((l) => /^[A-Za-z]*Error:\s/i.test(l))
  if (thrown) return thrown.replace(/^[A-Za-z]*Error:\s*/i, '')
  const frame = /^(file:\/\/|\^+$|at\s|node\.js\s+v\d)/i
  const prose = lines.find((l) => !frame.test(l))
  return prose ?? lines[0] ?? ''
}

export async function ensureProfile(
  home: string,
  profile: string,
  exec: typeof execFile = execFile,
): Promise<ProfileEnsure> {
  const p = (profile ?? '').trim()
  if (p === '' || p === 'web') return { kind: 'exists' }
  const pkg = join(home, 'profiles', p, 'package.json')
  if (existsSync(pkg)) return { kind: 'exists' }
  // 内置模板名（acp/headless/sdk/sdk-minimal）不可作自定义 profile：DSH 会抛栈，这里提前拦下并给人话提示。
  if (isReservedProfile(p)) return { kind: 'failed', error: t('settings.profile.reserved', { name: p }) }
  const args = ['--profile', p, '--from-default-profile', 'web', '--dump-default-config']
  let resolved: { command: string; args: string[] }
  try {
    resolved = resolveExec(process.platform, 'dsh', args)
  } catch (err) {
    return { kind: 'failed', error: err instanceof Error ? err.message : String(err) }
  }
  return new Promise((resolve) => {
    exec(
      resolved.command,
      resolved.args,
      // v2.8.11：合并 PATH（`dsh` 在 brew/nvm 目录里；GUI 启动时父进程 PATH 找不到 → ENOENT）
      { encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...refreshedEnv(), DSH_HOME: home } },
      (err, stdout, stderr) => {
        if (err === null) {
          resolve(existsSync(pkg)
            ? { kind: 'created' }
            : { kind: 'failed', error: 'profile was not created' })
          return
        }
        const msg =
          pickErrorLine(String(stderr ?? '')) || pickErrorLine(String(stdout ?? '')) || err.message
        // 并发/竞态兜底：已存在且清单在 → 视为存在
        resolve(/already exists/i.test(msg) && existsSync(pkg)
          ? { kind: 'exists' }
          : { kind: 'failed', error: msg })
      },
    )
  })
}

/** DSH 服务管理器：探活 / 拉起 / 就绪轮询 / 回收。 */
export class DshServiceManager {
  private readonly opts: DshServiceOptions
  private readonly deps: DshSpawnDeps
  private readonly pollIntervalMs: number
  private readyTimeoutMs: number
  private child: SpawnedProcess | null = null
  /** v3.2.2：宿主父进程守护上下文；仅当 watchParentPid 为合法 PID 时创建。 */
  private readonly guard: ParentGuard | null
  /** 是否已发起过启动（普通可变字段）。 */
  spawned = false
  /** spawn 失败原因（由子进程 'error' 事件捕获）。 */
  private spawnError: string | null = null
  /**
   * 最近一次 spawn 失败证据（v2.8.11）：`spawnError` 会在重试时被清空（避免轮询短路），
   * 本字段保留证据，供「重试后既无错误也无就绪」的超时分支报出真实原因。
   */
  private spawnEvidence: string | null = null
  /** 本次启动是否已用掉 ENOENT 的「失效缓存 + 重试一次」额度（v2.8.11，防无限重试）。 */
  private spawnRetried = false
  /** 是否已 dispose（防止卸载后重新拉起）。 */
  private disposed = false
  /** 缓存的启动认证 URL（DSH ≥0.1.2 打印的带 token 链接；'' = 未解析到）。 */
  private launchUrl = ''
  /**
   * 经 HTTP 验证过、仍被当前服务接受的「上一份日志」token（v2.9.7）。
   * 只在当前日志没有 token 时顶上；一旦当前日志出现新 token 立即作废（见 getLaunchUrl）。
   */
  private verifiedUrl = ''

  /** 当前端点（连接事实源；探活/HTTP 请求/展示串都从这里取）。公开只读：面板首屏准入预检要拿它当请求目标（2026-12-14）。 */
  get endpoint(): ServiceEndpoint {
    return this.opts.endpoint
  }

  /** 当前端口（启动日志名、受管注册、端口裁决等仍按端口执行）。 */
  private get port(): number {
    return this.opts.endpoint.port
  }

  /** 当前端口对应的启动输出日志路径。 */
  private get launchLog(): string {
    return launchLogFile(this.port)
  }

  /**
   * 解析服务启动输出中的认证 URL（`dsh web: http://127.0.0.1:<port>/?token=...`）。
   * DSH <0.1.2 不打印 token → 返回 ''（正常）；≥0.1.2 用它让「在浏览器打开」绕过 401。
   *
   * v2.4.0：**每次调用都重读日志**（不再永久缓存）。token 每进程重新生成，缓存旧 token 会让
   * 面板与直发请求命中 `dsh web authentication required`（服务被外部重启、崩溃重启、插件重装等
   * 不走 restartDshService 的路径都会换 token）。start() 会截断日志，所以**日志内容即当前进程真值**：
   * 解析为空 → 说明新进程还没打印 → 清掉旧值，避免继续使用上一进程的 token。
   * 日志只有几百字节且本方法调用频率低（渲染面板、发送时），重读成本可忽略。
   */
  getLaunchUrl(): string {
    if (this.opts.external === true) {
      const external = String(this.opts.externalLaunchUrl ?? '').trim()
      if (external !== '') {
        try {
          const u = new URL(external)
          const port = u.port !== '' ? Number(u.port) : u.protocol === 'https:' ? 443 : u.protocol === 'http:' ? 80 : 0
          const scheme = u.protocol === 'https:' ? 'https' : u.protocol === 'http:' ? 'http' : ''
          const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
          // v3.4.0：token 只属于它所属的实例；端口/主机/协议换了就绝不能继续用旧链接。
          if (scheme === this.endpoint.scheme && port === this.endpoint.port && host === this.endpoint.host.toLowerCase()) {
            return external
          }
        } catch {
          // 非法 URL 忽略，回退到当前端口的启动日志
        }
      }
    }
    try {
      const parsed = parseLaunchUrl(readFileSync(this.launchLog, 'utf8'))
      // 新 token 出现 ⇒ 上一轮"回退候选"作废（它属于另一个进程）
      if (parsed.includes('token=')) this.verifiedUrl = ''
      this.launchUrl = parsed !== '' ? parsed : this.verifiedUrl
    } catch {
      // 日志文件不存在/瞬时不可读：沿用上次解析结果（可能为空），下次再试
    }
    return this.launchUrl
  }

  /**
   * 解析当前可用的启动认证链接，必要时回退到**上一份日志的留档**（v2.9.7）。
   *
   * 事故背景（2026-11-10 真机）：插件对已被占用的端口又拉起了一次注定失败的实例，
   * `spawnOnce()` 先截断日志、失败实例只写了 `EADDRINUSE`，于是"日志里唯一的 token"被抹掉；
   * 而真正在服务的进程还活着。这里把截断前留档（`<log>.prev`）里的 token 取出来，
   * **先验证它仍被当前服务接受**（GET `/?token=…&ob=1` 返回 <400）再采用，绝不把过期 token 塞给 iframe。
   *
   * 只在当前日志里没有 token 时才会走这条回退；有就一律以当前日志为准（token 每进程唯一）。
   */
  async resolveLaunchUrl(): Promise<string> {
    const current = this.getLaunchUrl()
    if (current.includes('token=')) return current
    let prev = ''
    try {
      prev = parseLaunchUrl(readFileSync(`${this.launchLog}.prev`, 'utf8'))
    } catch {
      prev = ''
    }
    if (!prev.includes('token=')) return current
    const verify = this.deps.verifyToken ?? ((url: string) => probeTokenAccepted(this.endpoint, url))
    let accepted = false
    try {
      accepted = await verify(prev)
    } catch {
      accepted = false
    }
    if (!accepted) return current
    this.verifiedUrl = prev
    this.launchUrl = prev
    return prev
  }

  /**
   * 丢弃缓存的启动认证 URL（v2.4.0）：DSH 升级/重启后 token 会换新，
   * 继续用旧 token 会让面板与直发请求命中 `dsh web authentication required`。
   * 清缓存后 getLaunchUrl() 会从本次启动日志重新解析（start() 已截断日志）。
   */
  clearLaunchUrl(): void {
    this.launchUrl = ''
    this.verifiedUrl = ''
  }

  constructor(opts: DshServiceOptions, deps?: DshSpawnDeps) {
    this.opts = opts
    this.guard =
      typeof opts.watchParentPid === 'number' && Number.isInteger(opts.watchParentPid) && opts.watchParentPid > 0
        ? new ParentGuard(opts.watchParentPid, opts.detached ? 'detach' : 'watch')
        : null
    const baseSpawnEnv = deps?.spawnEnv ?? (() => refreshedEnv())
    const extraEnv = opts.extraEnv ?? {}
    const prependPath = (opts.prependPath ?? '').trim()
    const hasExtraEnv = Object.keys(extraEnv).length > 0
    const spawnEnv = (): NodeJS.ProcessEnv => {
      const base = baseSpawnEnv()
      let env: NodeJS.ProcessEnv = base
      if (hasExtraEnv || prependPath !== '') {
        env = { ...base, ...extraEnv }
        if (prependPath !== '') {
          // Windows 的进程环境可能只有 PATH、只有 Path，或两者都有；两处都写，libuv/子进程
          // 无论读哪个键都能命中本插件管理的 Node。父进程原有项按顺序保留在后面。
          const current = env.PATH ?? env.Path ?? ''
          env.PATH = `${prependPath}${delimiter}${current}`
          if (process.platform === 'win32') env.Path = env.PATH
        }
      }
      // v3.2.2：父进程守护（不修改 base；未配置 watchParentPid 时原样返回，保持旧行为与环境对象引用）
      return this.guard !== null ? this.guard.applyEnv(env) : env
    }
    this.deps = {
      probe: deps?.probe ?? ((ep) => defaultProbe(ep, opts.probeTimeoutMs)),
      spawnProcess: deps?.spawnProcess ?? defaultSpawnProcess,
      // v2.8.11：spawn 环境（合并 PATH）。缺省实现走 exec-env；测试注入以锁定「服务必须带合并 PATH」
      spawnEnv,
      // v2.8.11：拉起前抓一次登录 shell 的真实 PATH（Windows 空操作；POSIX 有界 + 记忆化）
      prepareEnv: deps?.prepareEnv ?? (() => prepareExecEnvAsync()),
      acquirePort: deps?.acquirePort ?? ((p, managed) => acquirePort(p, managed)),
      killManaged: deps?.killManaged ?? ((p) => killManagedForPort(p)),
      verifyToken: deps?.verifyToken ?? ((url) => probeTokenAccepted(opts.endpoint, url)),
    }
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.readyTimeoutMs = opts.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS
  }

  /** 本服务所属 profile（注册表条目字段）。 */
  private profileName(): string {
    return this.opts.profile === undefined || this.opts.profile === '' ? 'web' : this.opts.profile
  }

  /** 当前受管 pid 集合：注册表（全端口）+ 本会话子进程根。 */
  private managedPids(): number[] {
    const set = new Set(readManagedProcs().map((r) => r.pid))
    const childPid = this.child?.pid
    if (childPid !== undefined) set.add(childPid)
    return [...set]
  }

  /** 探测一次服务是否在线。 */
  async probe(): Promise<boolean> {
    return this.deps.probe(this.endpoint)
  }

  /**
   * 等待端口真正释放（v2.4.4）：杀掉旧进程后立刻 `ensureOnline()` 会踩到"旧进程仍在应答"的竞态
   * （判为 online → 不拉起新服务 → 面板白屏；再重启一次才正常）。这里轮询到端口不再应答为止。
   * 返回 true 表示已释放；false 表示超时仍被占用（交由调用方决定是否继续）。
   */
  async waitPortFree(timeoutMs = 12000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (!(await this.probe())) return true
      if (Date.now() > deadline) return false
      await new Promise((resolve) => window.setTimeout(resolve, 300))
    }
  }

  /**
   * 面板是否需要认证（v2.4.4 三态）：'auth' 必须先拿到启动 token 才能内嵌；
   * 'open' 可直接嵌入；'unknown' 探测失败（调用方按"保守等待"处理）。
   */
  async panelNeedsAuth(): Promise<PanelAuthProbe> {
    return probePanelNeedsAuth(this.endpoint)
  }

  /** i18n 参数：错误文案统一带 {addr}（endpointLabel）与 {port}（部分 key 仍按端口描述）。 */
  private i18nVars(): { addr: string; port: number } {
    return { addr: endpointLabel(this.endpoint), port: this.port }
  }

  /** 服务离线时的原因描述（优先进程退出/spawn 错误，其次自动启动开关，兜底通用描述）。 */
  describeOffline(): string {
    if (this.spawnError) {
      return this.spawnError
    }
    if (!this.opts.autoStart) {
      return t('svc.offlineNoAuto', this.i18nVars())
    }
    if (this.spawned) {
      return t('svc.stopped', this.i18nVars())
    }
    return t('svc.offline', this.i18nVars())
  }

  /**
   * 动态更新启动行为（v3.2.0）：只改内存选项，不 dispose/不重启当前进程。
   * 设置页的「离线时自动启动 / 进程独立常驻 / 启动等待时间」因此无需停掉正在运行的任务；
   * detached 对当前已存在的子进程在下次 dispose 时按新值生效。
   */
  updateRuntimeOptions(next: { autoStart?: boolean; detached?: boolean; readyTimeoutMs?: number }): void {
    if (typeof next.autoStart === 'boolean') this.opts.autoStart = next.autoStart
    if (typeof next.detached === 'boolean') {
      this.opts.detached = next.detached
      // v3.2.2：热切换守护模式（watch ↔ detach），对已启动的 DSH 下一次轮询即生效
      this.guard?.setMode(next.detached ? 'detach' : 'watch')
    }
    if (typeof next.readyTimeoutMs === 'number' && Number.isFinite(next.readyTimeoutMs) && next.readyTimeoutMs >= 1000) {
      this.readyTimeoutMs = next.readyTimeoutMs
    }
  }

  /**
   * 确保服务在线：先探活，离线时按 autoStart 决定启动并轮询等待就绪。
   * `forceStart=true` 用于用户显式操作（唤醒 / 重启 / 重连）：即使关闭了「离线时自动启动」也启动这一次。
   * 返回最终服务状态（online / failed）。
   * v2.6.0：拉起前经 acquirePort 裁决端口——只清受管残留；被外部 DSH（如 desktop 实例）
   * 占用时明确失败并提示改端口，**绝不**终止外部实例（多 profile 协同底线）。
   */
  async ensureOnline(forceStart = false): Promise<DshServiceState> {
    if (await this.probe()) {
      return { kind: 'online' }
    }
    if (this.opts.external === true) {
      return { kind: 'failed', message: t('svc.externalOffline', this.i18nVars()) }
    }
    if (!this.opts.autoStart && !forceStart) {
      return { kind: 'failed', message: t('svc.ensureOffline', this.i18nVars()) }
    }
    // v2.8.11：拉起前准备执行环境——POSIX 上抓登录 shell 的真实 PATH（`$SHELL -ilc 'printf %s "$PATH"'`），
    // 否则 nvm `alias/default` 与用户自定义 PATH 永远进不来（静态 extras 只能猜常见目录）。
    // 有界（≤5s）且记忆化；Windows 上是空操作。失败不阻断拉起（回落到静态合并 PATH）。
    try {
      await (this.deps.prepareEnv ?? (() => Promise.resolve()))()
    } catch {
      // 环境准备失败不影响拉起（合并 PATH 仍含静态 extras）
    }
    const acquisition = await this.deps.acquirePort(this.port, this.managedPids())
    if (acquisition === 'external') {
      return { kind: 'failed', message: t('svc.portOwnedByExternal', this.i18nVars()) }
    }
    // v2.9.7：首探与真正拉起之间有窗口（端口裁决要读一次进程表，可达数秒），期间另一个实例
    // 可能已经把服务拉起来——2026-11-10 16:09 真机日志就是"再拉起一次 → EADDRINUSE 白起一个进程"。
    // 拉起前再探一次活：端口在应答就按已在线收尾，绝不重复拉起。
    if (await this.probe()) {
      return { kind: 'online' }
    }
    this.start()
    const deadline = Date.now() + this.readyTimeoutMs
    while (Date.now() < deadline) {
      if (this.disposed) {
        return { kind: 'failed', message: t('svc.unloaded') }
      }
      if (this.spawnError) {
        // 落一份到插件侧的事件日志：用户把日志发来即可定位，不必来回追问截图
        this.reportSpawnFailure(this.spawnError)
        return { kind: 'failed', message: t('svc.startFailed', { err: this.spawnError }) }
      }
      await delay(this.pollIntervalMs)
      if (await this.probe()) {
        return { kind: 'online' }
      }
    }
    // v2.8.11：ENOENT 自动重试期间进程可能既没报错也没起来（例如重试被系统静默丢弃）。
    // 此时仍报**首次失败证据**，而不是一句「等待超时」——否则用户拿不到任何可诊断信息。
    if (this.spawnEvidence !== null) {
      this.reportSpawnFailure(this.spawnEvidence)
      return { kind: 'failed', message: t('svc.startFailed', { err: this.spawnEvidence }) }
    }
    const seconds = Math.ceil(this.readyTimeoutMs / 1000)
    return { kind: 'failed', message: t('svc.timeout', { sec: seconds }) }
  }

  /** 把 spawn 失败证据交给调用方（插件侧写进 `dsh-panel-diag.log`）；回调抛错不影响主流程。 */
  private reportSpawnFailure(detail: string): void {
    try {
      this.opts.onSpawnFailure?.(detail)
    } catch {
      // 诊断落盘失败不影响主流程
    }
  }

  /**
   * 拉起服务子进程（新一次启动；重置 ENOENT 重试额度）。
   * 已 dispose 或已启动（child 存活）则忽略。命令为空时抛错。
   */
  start(): void {
    if (this.opts.external === true) return
    this.spawnRetried = false
    // 新一次启动：丢弃上一轮的失败证据（否则陈旧证据会被超时分支当成本次原因报出去）
    this.spawnEvidence = null
    this.spawnOnce()
  }

  /** 单次拉起（ENOENT 重试路径复用它，避免重置重试额度造成无限重试）。 */
  private spawnOnce(): void {
    if (this.disposed) {
      return
    }
    if (this.child) {
      return
    }
    const { command, args } = renderCommand(this.opts.startupCommand, this.port)
    if (!command) {
      throw new Error(t('svc.noCommand'))
    }
    // 清除上次的失败标记：一次启动失败不应让后续重试在 ensureOnline 处永久短路
    this.spawnError = null
    // v2.6.0：端口残留清理已上移到 ensureOnline 的 acquirePort（受管判定，绝不误杀外部实例）；
    // 直接调 start() 的调用方（如测试）不经清理——spawn 失败会以退出码形式被轮询捕获。
    // 启动输出捕获：截断旧日志并登记重定向目标（spawn 默认实现读取；token URL 解析用）
    this.launchUrl = ''
    this.verifiedUrl = ''
    // 重定向目标必须先登记：日志文件缺失时（首次安装 / 系统清理 TMPDIR 后）readFileSync 抛 ENOENT，
    // 若把本行放在 try 里，catch 会把 pendingLaunchLog 清空，spawn 于是退回 stdio:'ignore'，
    // token 打印进 /dev/null，且日志文件永远无法再被创建（面板永远 401 无 token）。
    pendingLaunchLog = this.launchLog
    try {
      // v2.9.7：截断前留档——若这次拉起注定失败（端口已被占用等），新日志里不会有 token，
      // 而旧日志里那个 token 对应的进程可能还活着，是面板唯一的线索（2026-11-10 真机事故）。
      const previous = readFileSync(this.launchLog, 'utf8')
      if (parseLaunchUrl(previous).includes('token=')) writeFileSync(`${this.launchLog}.prev`, previous)
      writeFileSync(this.launchLog, '')
    } catch {
      // 日志缺失/不可读：openSync(…,'a') 会在 spawn 时创建它，token 仍可被捕获
    }
    // v2.8.11：合并 PATH 的环境（GUI 启动时父进程 PATH 里没有 brew/nvm 目录）
    const env = (this.deps.spawnEnv ?? (() => refreshedEnv()))()
    const child = this.deps.spawnProcess(command, args, this.opts.startupCwd, this.opts.detached, env)
    pendingLaunchLog = null
    this.child = child
    this.spawned = true
    // v2.6.0：登记受管进程树根（Windows＝wscript；POSIX＝setsid 组长）——重启/端口清理只认这份名单
    const rootPid = child.pid
    if (rootPid !== undefined && rootPid > 0) {
      registerManagedProc({ pid: rootPid, port: this.port, profile: this.profileName(), startedAt: Date.now() })
    }
    child.on('exit', (code: number | null) => {
      this.child = null
      if (rootPid !== undefined && rootPid > 0) unregisterManagedProc(rootPid)
      this.guard?.clearState()
      if (code !== 0 && code !== null) {
        this.spawnError = this.spawnError ?? t('svc.exited', { code })
      }
    })
    child.on('error', (err: Error) => {
      // 留全证据（code / syscall / 实际命令），否则外部用户报"spawn 报错"时我们只剩一句话
      const evidence = describeSpawnError(err, command, args)
      this.spawnError = evidence
      this.spawnEvidence = evidence
      this.child = null
      if (rootPid !== undefined && rootPid > 0) unregisterManagedProc(rootPid)
      this.guard?.clearState()
      // v2.8.11：ENOENT 多为 PATH 快照陈旧（用户在本会话启动 Obsidian **之后**才装好 node/pnpm，
      // 或首次合并时 nvm/volta 目录尚未创建）。丢弃 PATH 缓存后按新环境重试一次；
      // 仍失败才把证据交给用户——否则唯一出路是「重启 Obsidian」，而重启并不能改变 GUI 进程的 PATH 基线。
      // 注意：spawnOnce 会清空 spawnError（避免在轮询里短路），但 spawnEvidence 保留，
      // 供「重试后既无错误也无就绪」的超时分支报出真实原因。
      if ((err as { code?: string }).code === 'ENOENT' && !this.spawnRetried) {
        this.spawnRetried = true
        invalidateRefreshedPath()
        // 后台重抓一次登录 shell PATH：用户可能在会话中途装好/切换了 node，
        // 下一次「重连服务」就能用上（本次重试不等它，按静态 extras 重算后立刻上报）。
        void prepareExecEnvAsync({ force: true }).catch(() => '')
        try {
          this.spawnOnce()
        } catch {
          // 拉起本身抛错（如空命令）：恢复证据，交给 ensureOnline 的失败分支处理
          this.spawnError = evidence
        }
      }
    })
  }

  /**
   * v2.6.0 作用域重启（取代旧「全机杀所有 DSH 进程」的常规重启语义）：
   * 只终止受管（本插件登记拉起）的端口残留；杀完等端口真正释放（v2.4.4 竞态教训保留）。
   * @returns 'ok'＝端口已可为新进程让位（含本来就空闲）；'external'＝端口在线但占用者非受管
   * （外部 DSH 实例/升级前遗留的无注册表旧实例）——调用方据此走确认路径，不静默杀。
   */
  async restartManaged(waitFreeMs: number = 12000): Promise<'ok' | 'external'> {
    if (this.opts.external === true) {
      return (await this.probe()) ? 'external' : 'ok'
    }
    const killed = await this.deps.killManaged(this.port)
    if (killed === 0) {
      // 无受管残留：端口没人应答直接放行；有应答说明占用者不是本插件拉起的 → 交给调用方确认
      return (await this.probe()) ? 'external' : 'ok'
    }
    const free = await this.waitPortFree(waitFreeMs)
    if (free) return 'ok'
    // 杀过受管进程但端口仍应答：多半还有第二个非受管占用者（如旧版插件时代残留/外部实例）
    return (await this.probe()) ? 'external' : 'ok'
  }

  /** 回收资源：非 detached 子进程将被终止；Windows 按进程树、POSIX 按进程组整组回收。 */
  dispose(): void {
    this.disposed = true
    if (this.child && !this.opts.detached) {
      const pid = this.child.pid
      if (pid && process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
        } catch {
          // taskkill 失败时静默（如进程已退出），由下方 child = null 收敛状态
        }
      } else if (pid) {
        // POSIX：负 pid 终止整个进程组（spawn 已 detached=setsid），
        // 避免 pnpm → node 链中孙进程残留
        try {
          process.kill(-pid, 'SIGTERM')
        } catch {
          // 进程组已不存在（如进程已退出）时静默
        }
      } else {
        this.child.kill()
      }
      this.child = null
    }
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
