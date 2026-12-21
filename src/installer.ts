/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DSH_ADAPTED_MAX_TESTED } from './compat'
import { isDshRepo } from './detector'
import { hasBin as hasBinInEnv, invalidateRefreshedPath, refreshedEnv } from './exec-env'
import { t } from './i18n'
import { tr } from './i18n-fallback'
import {
  applyNodeRuntimeEnv,
  applyNodeRuntimeToProcess,
  ensureNodeRuntime,
  nodeRuntimeNote,
  type EnsureNodeResult,
  type NodeRuntime,
  type NodeRuntimeOptions,
} from './node-runtime'
import { profileStartupCommand, repoStartupTail } from './service-manager'
import { DSH_MIN_SUPPORTED, isKnownIncompatibleDsh, killProcessTree, NPM_INSTALL_FETCH_FLAGS } from './updater'
import { resolveExec } from './win-exec'

/** 安装结果。 */
export interface InstallResult {
  ok: boolean
  message: string
  /** 安装/识别到的 DSH 仓库目录（成功时存在）。 */
  dir?: string
  /** 全局 CLI（dsh）是否可用（安装成功或本已存在）；false 表示安装失败需回退仓库形态。 */
  cliOk?: boolean
  /** 实际读回的全局 CLI 版本（空串=未读到/未安装）。 */
  cliVersion?: string
  /** 全局 CLI 的安装目标 spec（如 `@deepseek-ai/dsh@0.3.0-rc.2` 或 `@deepseek-ai/dsh@latest`）。 */
  cliSpec?: string
  /** 目标 DSH 版本（Node 约束与 adapted CLI 目标据此推导）。 */
  targetDshVersion?: string
  /** Node 运行时证据：本次实际使用的 node 版本/路径/来源（便携 or 本机）。 */
  node?: NodeRuntime
}

/**
 * 全局 CLI 安装目标（v3.2.0：一键安装/重装默认装实测上界版本，不再默认 `@latest`）。
 * 更新流程（updater.checkCliUpdate / pullCliUpdate）不受影响，仍按用户渠道装最新。
 */
export interface CliInstallOptions {
  /**
   * 显式钉住 npm spec（如 `@deepseek-ai/dsh@0.2.2-rc.5`）；优先于 cliTarget。
   * 仅接受 `@deepseek-ai/dsh@<semver>` 形态，非法值会被忽略（回落到 cliTarget 默认）。
   */
  cliSpec?: string
  /** CLI 目标：`adapted`=实测适配上界 `DSH_ADAPTED_MAX_TESTED`（缺省）；`latest`=npm `@latest`。 */
  cliTarget?: 'adapted' | 'latest'
  /**
   * 已装 CLI 与目标不同时也强制安装目标（「卸载并重装」流程传 true：即使全局卸载没清干净，
   * 也保证最后装的是实测上界版本，而不是残留的旧版本）。
   */
  forceCli?: boolean
  /** 目标 DSH 版本（决定 Node engines 与 adapted 目标的具体 CLI 版本）；缺省 `DSH_ADAPTED_MAX_TESTED`。 */
  dshVersion?: string
}

/** 安装选项（测试可注入）。 */
export interface InstallOptions extends CliInstallOptions {
  cloneUrl?: string
  exec?: typeof execFile
  hasBin?: (name: string) => boolean
  /** 安装进度回调（克隆中/装依赖中/完成）；percent 为 0–100 进度（可选）。 */
  onStep?: (step: string, percent?: number) => void
  /**
   * Node 运行时解析/安装注入（测试用）。缺省走 `ensureNodeRuntime`（复用便携/本机 Node，
   * 或下载匹配目标 DSH engines 的便携 Node）。注入后不触碰真实网络/磁盘。
   */
  ensureNode?: (opts: NodeRuntimeOptions) => Promise<EnsureNodeResult>
  /** 便携 Node 安装根（缺省 `~/.dsh-obsidian/node`；测试/自定义用）。 */
  nodeRootDir?: string
  /** 显式 Node engines 覆盖（缺省按目标 DSH 版本表推导）。 */
  nodeEngines?: string
}

/** 依赖状态。 */
export interface DepStatus {
  git: boolean
  node: boolean
  pnpm: boolean
}

/** 官方仓库地址（网络受限时可换成 gh-proxy 等镜像）。 */
export const DEFAULT_DSH_REPO_URL = 'https://github.com/deepseek-ai/deepseek-harness.git'

/**
 * v3.3.10：仅给「GitHub 直连地址」补 gh-proxy 镜像前缀，且只补一次。
 * 用户已在设置里填写镜像地址时（如 https://gh-proxy.com/https://github.com/…），
 * 旧代码会再次包成 https://gh-proxy.com/https://gh-proxy.com/…；安装重试与更新镜像都有此问题。
 */
export function ghProxyMirrorFor(url: string): string | null {
  const raw = String(url ?? '').trim()
  if (raw === '') return null
  try {
    const parsed = new URL(raw)
    const host = parsed.hostname.toLowerCase()
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && (host === 'github.com' || host === 'www.github.com')) {
      return `https://gh-proxy.com/${raw}`
    }
  } catch {
    // 非 URL（如 SSH 地址）不做镜像改写
  }
  return null
}

/** v3.3.10：一键安装的克隆尝试列表；自定义/镜像地址只尝试自身，不重复包镜像。 */
export function cloneAttemptsFor(cloneUrl: string): string[] {
  const raw = String(cloneUrl ?? '').trim() || DEFAULT_DSH_REPO_URL
  const mirror = ghProxyMirrorFor(raw)
  return mirror === null ? [raw] : [raw, mirror]
}

const CLONE_TIMEOUT_MS = 300_000
/**
 * 依赖/CLI 安装超时（v2.9.8：600s → 900s）。本机实测 `npm i -g @deepseek-ai/dsh@0.2.2-rc.3`
 * 单个 tarball 就可能是 200–370s，整包 6–10 分钟——600s 会在依赖落盘中途被杀。
 */
const INSTALL_TIMEOUT_MS = 900_000

interface RunResult {
  ok: boolean
  out: string
  err: string
}

/**
 * 执行外部命令并带超时。v2.9.8：超时后按**进程树**终止（`execFile` 的 timeout 只杀 cmd.exe 包装层，
 * npm/pnpm/node 孙进程会继续改文件——这正是「更新跑完却没生效」与全局树半装的根因）。
 */
function run(
  exec: typeof execFile,
  command: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<RunResult> {
  // Windows 下 npm 系命令（npm/pnpm/npx 等）是 .cmd shim，execFile 无法直接启动（ENOENT）→ 经 cmd.exe 包装
  const resolved = resolveExec(process.platform, command, args)
  return new Promise((resolve) => {
    let settled = false
    // 对象托管定时器：注入的 exec 可能同步回调，finish 会先于赋值执行
    const hold: { timer?: TimerId } = {}
    const finish = (r: RunResult): void => {
      if (settled) return
      settled = true
      if (hold.timer !== undefined) clearTimer(hold.timer)
      resolve(r)
    }
    const child = exec(
      resolved.command,
      resolved.args,
      { windowsHide: true, ...(env ? { env } : {}) },
      (err: Error | null, stdout: string, stderr: string) => {
        if (err) {
          finish({ ok: false, out: String(stdout ?? '').trim(), err: String(stderr ?? '').trim() })
        } else {
          finish({ ok: true, out: String(stdout ?? '').trim(), err: '' })
        }
      },
    ) as unknown as { pid?: number } | undefined
    hold.timer = setTimer(() => {
      killProcessTree(child?.pid)
      finish({ ok: false, out: '', err: `timeout after ${String(Math.round(timeoutMs / 1000))}s` })
    }, timeoutMs)
    if (settled) clearTimer(hold.timer)
  })
}

/**
 * 依赖探测（用合并 PATH，刚装好的工具无需重启即可识别）。
 *
 * v2.8.11：合并 PATH 的实现已提取到 `exec-env.ts`，全仓统一 —— 此前该能力只在 installer 内部，
 * 服务拉起（spawn）与自动探测仍继承 launchd 最小 PATH，才出现「一键安装成功、服务起不来」
 * （GitHub issue #16）。此处只保留可注入缝（`InstallOptions.hasBin`）以维持测试确定性。
 */
function defaultHasBin(name: string): boolean {
  return hasBinInEnv(name)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimer(resolve, ms))
}

/**
 * 定时器适配（Obsidian 弹窗兼容要求统一 window.*：弹窗场景下裸定时器会绑定到错误窗口）：
 * winTimers 即当前 window；Node 测试环境同样有 window（jsdom）。不使用 globalThis（审核环境禁止）。
 */
const winTimers: Window | undefined = typeof window !== 'undefined' ? window : undefined
type TimerId = number
function setTimer(fn: () => void, ms: number): TimerId {
  return (winTimers ?? window).setTimeout(fn, ms)
}
function clearTimer(id: TimerId): void {
  (winTimers ?? window).clearTimeout(id)
}
function setIntervalTimer(fn: () => void, ms: number): TimerId {
  return (winTimers ?? window).setInterval(fn, ms)
}
function clearIntervalTimer(id: TimerId): void {
  (winTimers ?? window).clearInterval(id)
}

/**
 * 真实执行：spawn `git clone --progress`，流式解析下载百分比（Receiving objects: NN%）。
 * 仅真实模式使用（测试注入 exec 走 run()，保持参数与旧行为一致）。
 */
function cloneWithProgress(
  targetDir: string,
  url: string,
  env: Record<string, string | undefined> | undefined,
  onProgress: (pct: number) => void,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(
      'git',
      [
        'clone', '--depth', '1', '--progress',
        '--config', 'http.postBuffer=524288000',
        '--config', 'http.lowSpeedLimit=1000',
        '--config', 'http.lowSpeedTime=30',
        url, targetDir,
      ],
      { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    let last = -1
    const timer = setTimer(() => child.kill(), CLONE_TIMEOUT_MS)
    child.stderr?.on('data', (chunk: Buffer) => {
      const s = String(chunk)
      stderr += s
      const m = s.match(/Receiving objects:\s+(\d+)%/)
      if (m) {
        const pct = Number(m[1])
        if (pct !== last) {
          last = pct
          onProgress(pct)
        }
      }
    })
    child.on('error', (err: Error) => {
      clearTimer(timer)
      resolve({ ok: false, out: '', err: err.message })
    })
    child.on('close', (code: number | null) => {
      clearTimer(timer)
      resolve(code === 0 ? { ok: true, out: '', err: '' } : { ok: false, out: '', err: stderr.trim() })
    })
  })
}

/** 真实执行：等待期间周期性上报已用时长（用于 pnpm 这类无百分比的长任务）。 */
async function runWithTicker(
  promise: Promise<RunResult>,
  onStep: (step: string, percent?: number) => void,
  baseStep: string,
  percent: number,
  intervalMs = 5000,
): Promise<RunResult> {
  let elapsed = 0
  const id = setIntervalTimer(() => {
    elapsed += intervalMs
    onStep(`${baseStep}（${Math.round(elapsed / 1000)}s）`, percent)
  }, intervalMs)
  try {
    return await promise
  } finally {
    clearIntervalTimer(id)
  }
}

/**
 * 目录是否可安全清理后重装：
 * 空目录，或仅含 .git（上一次克隆中断留下的残缺克隆）。
 */
function isRescuableDir(dir: string): boolean {
  try {
    const entries = readdirSync(dir)
    return entries.length === 0 || (entries.length === 1 && entries[0] === '.git')
  } catch {
    return false
  }
}

/** 检测本机依赖：git / node / pnpm 是否可用。 */
export function checkDeps(opts: { hasBin?: (name: string) => boolean } = {}): DepStatus {
  const hasBin = opts.hasBin ?? defaultHasBin
  return { git: hasBin('git'), node: hasBin('node'), pnpm: hasBin('pnpm') }
}

/**
 * 一键安装缺失依赖：
 * - Windows：winget（git/node/pnpm.pnpm，pnpm 无 Node 也能装；失败退回 npm）；
 *   git/node 的 winget 失败时自动改走 npmmirror 官方镜像（下载安装包静默安装，覆盖 winget 被墙场景）；
 * - macOS：brew（git / node / pnpm；node 公式满足 DSH ^22.19||>=24 的 >=24 分支）；
 * - 其余平台返回手动指引。
 * onStep 可选：真实执行时用 runWithTicker 周期上报已用时，让客户看到安装进度。
 */

/** 比较多段版本号（如 x.y.z 或 x.y.z.windows.N）：a>b 返回正数，a<b 负数，相等 0。 */
export function compareVer(a: string, b: string): number {
  const pa = a.split('.').map((s) => Number(s) || 0)
  const pb = b.split('.').map((s) => Number(s) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** curl 拉取 JSON 并解析为数组（npmmirror binary API）；失败返回 null。 */
function fetchMirrorJson(url: string): Array<{ name?: unknown }> | null {
  try {
    const out = execFileSync('curl.exe', ['-L', '-sS', url], { encoding: 'utf8', timeout: 30000 })
    const parsed = JSON.parse(out)
    return Array.isArray(parsed) ? (parsed as Array<{ name?: unknown }>) : null
  } catch {
    return null
  }
}

/** 从 JSON 条目里取版本最新、匹配 name 模式的文件/目录名；versionOf 从 name 提取可比较版本号。 */
function pickLatestMirrorEntry(
  entries: Array<{ name?: unknown }>,
  match: (name: string) => boolean,
  versionOf: (name: string) => string,
): string | null {
  let best: string | null = null
  let bestVer = ''
  for (const e of entries) {
    const name = typeof e.name === 'string' ? e.name : ''
    if (!match(name)) continue
    const ver = versionOf(name)
    if (best === null || compareVer(ver, bestVer) > 0) {
      best = name
      bestVer = ver
    }
  }
  return best
}

/** curl 下载文件到临时目录；成功且非空返回 true。 */
function downloadViaCurl(url: string, dest: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('curl.exe', ['-L', '-sS', '--retry', '2', '-o', dest, url], { stdio: 'ignore', windowsHide: true })
    child.on('error', () => resolve(false))
    child.on('close', (code) => {
      resolve(code === 0 && existsSync(dest) && statSync(dest).size > 0)
    })
  })
}

/** 从 npmmirror git-for-windows 目录名提取可比较版本号：v2.55.0.windows.5/ → 2.55.0.5 */
export function gitDirVer(name: string): string {
  return name.replace(/^v/, '').replace(/\.windows\./, '.').replace(/\/$/, '')
}

/** winget 失败后：从 npmmirror 镜像下载 Git for Windows 并静默安装（binary API 解析最新版本）。 */
async function installGitFromMirror(onStep: (step: string, percent?: number) => void): Promise<{ ok: boolean; message: string }> {
  onStep(t('install.depMirror'), 26)
  // 1) 根目录 JSON：取全部版本子目录（v2.x.windows.N/），按完整版本号新→旧排序
  const roots = fetchMirrorJson('https://registry.npmmirror.com/-/binary/git-for-windows/')
  if (roots === null) return { ok: false, message: t('install.depMirrorFail', { err: 'mirror listing' }) }
  const dirs = roots
    .map((e) => (typeof e.name === 'string' ? e.name : ''))
    .filter((n) => /^v\d+\.\d+\.\d+\.windows\.\d+\/$/.test(n))
    .sort((a, b) => compareVer(gitDirVer(b), gitDirVer(a)))
  // 2) 从新到旧找第一个含 Git-x.y.z-64-bit.exe 的目录（部分镜像目录可能缺 exe）
  let versionDir: string | null = null
  let exe: string | null = null
  for (const dir of dirs) {
    const files = fetchMirrorJson(`https://registry.npmmirror.com/-/binary/git-for-windows/${dir}`)
    const found = files === null ? null : pickLatestMirrorEntry(files, (n) => /^Git-\d+\.\d+\.\d+-64-bit\.exe$/.test(n), (n) => n.replace(/^Git-/, '').replace(/-64-bit\.exe$/, ''))
    if (found !== null) {
      versionDir = dir
      exe = found
      break
    }
  }
  if (versionDir === null || exe === null) return { ok: false, message: t('install.depMirrorFail', { err: 'mirror listing' }) }
  const dest = join(tmpdir(), exe)
  const dl = `https://npmmirror.com/mirrors/git-for-windows/${versionDir}${exe}`
  if (!(await downloadViaCurl(dl, dest))) {
    return { ok: false, message: t('install.depMirrorFail', { err: 'download failed' }) }
  }
  try {
    execFileSync(dest, ['/VERYSILENT', '/NORESTART', '/SP-'], { timeout: 600000 })
    return { ok: true, message: t('dep.git.installedMirror') }
  } catch (err) {
    return { ok: false, message: t('install.depMirrorFail', { err: err instanceof Error ? err.message : String(err) }) }
  }
}

export interface InstallDependencyOptions {
  exec?: typeof execFile
  onStep?: (step: string, percent?: number) => void
  /** dep='node' 时的目标 DSH 版本（决定 Node 版本）；缺省 `DSH_ADAPTED_MAX_TESTED`。 */
  dshVersion?: string
  /** dep='node' 时的 Node 运行时注入（测试用）；缺省 `ensureNodeRuntime`。 */
  ensureNode?: (opts: NodeRuntimeOptions) => Promise<EnsureNodeResult>
  /** 便携 Node 安装根（缺省 `~/.dsh-obsidian/node`；测试/自定义用）。 */
  nodeRootDir?: string
  /** 强制重新下载便携 Node（显式「下载便携 Node」动作与 e2e 用）。 */
  forceNodeDownload?: boolean
}

export async function installDependency(
  dep: keyof DepStatus,
  opts: InstallDependencyOptions = {},
): Promise<{ ok: boolean; message: string; node?: NodeRuntime }> {
  const exec = opts.exec ?? execFile
  const onStep = opts.onStep ?? (() => undefined)
  // Node.js：统一走便携版（下载 → SHA256 校验 → 解压到 ~/.dsh-obsidian/node → 版本校验 → 可复用），
  // 不再用 winget / brew / msiexec，更不再装 latest-v22.x（22.x 不满足 DSH 0.3.0 的 engines）。
  // 本机已有满足范围的 Node 时直接复用（不重复下载、不需要管理员）。
  if (dep === 'node') {
    const ensure = opts.ensureNode ?? ((o: NodeRuntimeOptions) => ensureNodeRuntime(o))
    const r = await ensure({
      dshVersion: opts.dshVersion ?? DSH_ADAPTED_MAX_TESTED,
      installRoot: opts.nodeRootDir,
      forceDownload: opts.forceNodeDownload === true,
      onStep,
    })
    if (r.ok && r.runtime !== undefined) {
      // 真实模式（未注入 ensureNode）：立即把匹配 Node 前置到 process.env，让 checkDeps/服务拉起看到它
      if (opts.ensureNode === undefined) applyNodeRuntimeToProcess(r.runtime)
      return { ok: true, message: r.message, node: r.runtime }
    }
    return { ok: false, message: r.message, ...(r.runtime !== undefined ? { node: r.runtime } : {}) }
  }
  // 仅真实 exec 时启用 PATH 刷新与用时进度（测试注入的 exec 保持原样）
  const env = opts.exec ? undefined : refreshedEnv()
  const ticked = (promise: Promise<RunResult>, pct: number): Promise<RunResult> =>
    opts.exec ? promise : runWithTicker(promise, onStep, t('install.autoDep', { dep }), pct)

  if (process.platform === 'win32') {
    // winget 依赖 App Installer（MSIX）；缺失/损坏时直接跳过，走 npmmirror 镜像，避免白等超时
    const hasWinget = defaultHasBin('winget')
    if (dep === 'git') {
      const r = hasWinget
        ? await ticked(run(exec, 'winget', ['install', '--id', 'Git.Git', '-e', '--accept-source-agreements', '--accept-package-agreements', '--silent'], 600_000, env), 8)
        : { ok: false, err: t('dep.noWinget') }
      if (r.ok) return { ok: true, message: t('dep.git.installed') }
      // winget 失败/不可用 → npmmirror 镜像兜底（真实执行时下载安装包静默装）
      if (!opts.exec) {
        const m = await installGitFromMirror(onStep)
        if (m.ok) return m
        return { ok: false, message: t('dep.git.fail', { err: r.err || m.message || t('err.unknown') }) }
      }
      return { ok: false, message: t('dep.git.fail', { err: r.err || t('err.unknown') }) }
    }
    // pnpm：优先 winget（不依赖 node/npm，无 node 也能装）；winget 缺失/失败时退回 npm
    const w = hasWinget
      ? await ticked(run(exec, 'winget', ['install', '--id', 'pnpm.pnpm', '-e', '--accept-source-agreements', '--accept-package-agreements', '--silent'], 600_000, env), 24)
      : { ok: false, err: t('dep.noWinget') }
    if (w.ok) {
      return { ok: true, message: t('dep.pnpm.installed') }
    }
    const r = await ticked(run(exec, 'npm', ['install', '-g', 'pnpm'], 600_000, env), 24)
    return r.ok
      ? { ok: true, message: t('dep.pnpm.installed') }
      : { ok: false, message: t('dep.pnpm.fail', { err: r.err || t('err.unknown') }) }
  }

  // macOS：brew 一键安装（需本机已装 brew；未装时错误信息会提示）
  if (process.platform === 'darwin') {
    const formula = dep === 'git' ? 'git' : 'pnpm'
    const r = await ticked(run(exec, 'brew', ['install', formula], 600_000, env), 24)
    return r.ok
      ? { ok: true, message: t('dep.brew.installed', { dep }) }
      : { ok: false, message: t('dep.brew.fail', { dep, err: r.err.split('\n')[0] || t('err.unknown'), formula }) }
  }

  // Linux（v2.9.8 新增，Ubuntu 26.04 优先）：
  // - pnpm 走 `npm install -g pnpm`（平台无关；Node 在则必成，不碰提权）；
  // - git 需系统包管理器，**不做静默 sudo**（无 tty 会直接挂），只给可执行命令；
  // - node 已在函数开头走便携版下载（tar.gz 解压到用户目录），不需要 sudo。
  if (process.platform === 'linux') {
    if (dep === 'pnpm') {
      const r = await ticked(run(exec, 'npm', ['install', '-g', 'pnpm'], 600_000, env), 24)
      if (r.ok) return { ok: true, message: t('dep.pnpm.installed') }
      return { ok: false, message: t('dep.linux.pnpmFail', { err: r.err.split('\n')[0] || t('err.unknown') }) }
    }
    return { ok: false, message: t('dep.linux.git') }
  }

  const hints: Record<keyof DepStatus, string> = {
    git: 'macOS: brew install git；Linux: sudo apt install git',
    node: t('dep.hint.node'),
    pnpm: t('dep.hint.pnpm'),
  }
  return { ok: false, message: t('dep.manual', { hint: hints[dep] }) }
}

/**
 * 一键安装 DeepSeek Harness 本体：
 * 0. 先确保有满足目标 DSH `engines.node` 的 Node：复用便携/本机，缺失或版本不够则下载便携 Node（v3.2.0）；
 * 1. 目标目录已是 DSH 仓库 → 复用，并补齐缺失依赖（git/pnpm）与全局 CLI（dsh）；
 * 2. 否则 git 浅克隆官方仓库到目标目录（含缺失依赖 git/pnpm 的一键安装）；
 * 3. pnpm 可用时安装依赖（失败不阻塞，提示手动安装）；
 * 4. `pnpm run build` 构建仓库产物（DSH 官方要求，源码运行必需；失败返回失败并提示）；
 * 5. 全局安装 `@deepseek-ai/dsh` CLI：默认装实测适配上界 `DSH_ADAPTED_MAX_TESTED`（已有可用版本则保留；
 *    重装传 `forceCli` 强制对齐；失败不阻断，提示手动）；
 * 6. 校验为 DSH 仓库后返回目录；结果带上 Node / CLI 实际版本证据。
 */

/**
 * 补齐缺失依赖（git / pnpm）。Node 由 `ensureNodeRuntime` 在更早步骤单独处理（便携下载/复用，
 * 不走 winget/brew）。真实执行时一键安装；返回错误消息（空串=成功）。
 */
async function ensureDeps(
  exec: typeof execFile,
  hasBin: (n: string) => boolean,
  env: Record<string, string | undefined> | undefined,
  onStep: (step: string, percent?: number) => void,
  opts: { exec?: typeof execFile },
): Promise<string> {
  if (opts.exec) return '' // 测试注入 exec 时不触碰系统依赖
  const depPct: Record<string, number> = { git: 25, pnpm: 28 }
  for (const dep of ['git', 'pnpm'] as const) {
    if (!hasBin(dep)) {
      onStep(t('install.autoDep', { dep }), depPct[dep])
      const r = await installDependency(dep, { onStep })
      if (!r.ok) return r.message
      // 安装成功后会写注册表/系统 PATH：强制刷新缓存，否则复检仍用安装前的陈旧 PATH 误报「依赖仍缺失」
      invalidateRefreshedPath()
      if (!hasBin(dep)) return t('install.depStillMissing', { dep })
    }
  }
  return ''
}

/**
 * 一键安装/重装/升级的 CLI 目标（v3.2.0）：
 * - 默认（`adapted`）装 `DSH_ADAPTED_MAX_TESTED` —— 插件实测适配的上界版本（不是 npm 最新）；
 * - 显式 `cliSpec` 可钉住任意 `@deepseek-ai/dsh@<semver>`（回退/指定版本用）；
 * - `cliTarget: 'latest'` 才装 npm `@latest`（独立更新通道仍由 updater 负责，不经过这里）。
 */
export const DSH_ADAPTED_SPEC = `@deepseek-ai/dsh@${DSH_ADAPTED_MAX_TESTED}`
export const DSH_INSTALL_SPEC = '@deepseek-ai/dsh@latest'
export const DSH_FALLBACK_SPEC = `@deepseek-ai/dsh@${DSH_MIN_SUPPORTED}`

const PINNED_SPEC_RE = /^@deepseek-ai\/dsh@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/

export interface CliPlan {
  mode: 'adapted' | 'latest' | 'pinned'
  spec: string
  /** 期望装到的确切版本；`latest` 模式为 null（装完再读）。 */
  targetVersion: string | null
  /** 目标 DSH 版本（Node engines 推导用；pinned 时=钉住版本）。 */
  dshVersion: string
}

/**
 * 解析 CLI 安装计划（纯函数，可单测）：
 * 1. `cliSpec` 是合法 `@deepseek-ai/dsh@<semver>` → pinned（Node 需求跟随该版本）；
 * 2. `cliTarget === 'latest'` → `@latest`；
 * 3. 否则 → adapted：装 `@deepseek-ai/dsh@<dshVersion>`，缺省 `DSH_ADAPTED_MAX_TESTED`。
 */
export function resolveCliPlan(opts: CliInstallOptions = {}): CliPlan {
  const rawVersion = String(opts.dshVersion ?? '').trim()
  const dshVersion = SEMVER_RE.test(rawVersion) ? rawVersion : DSH_ADAPTED_MAX_TESTED
  const pinned = String(opts.cliSpec ?? '').trim()
  const pinnedMatch = PINNED_SPEC_RE.exec(pinned)
  if (pinnedMatch !== null) {
    const target = pinnedMatch[1] ?? dshVersion
    return { mode: 'pinned', spec: `@deepseek-ai/dsh@${target}`, targetVersion: target, dshVersion: target }
  }
  if (opts.cliTarget === 'latest') {
    return { mode: 'latest', spec: DSH_INSTALL_SPEC, targetVersion: null, dshVersion }
  }
  return { mode: 'adapted', spec: `@deepseek-ai/dsh@${dshVersion}`, targetVersion: dshVersion, dshVersion }
}

/** 读 `dsh --version`（用传入 env，确保用匹配 Node/便携前缀里的 dsh；失败返回空串）。 */
async function probeCliVersion(exec: typeof execFile, env: Record<string, string | undefined>): Promise<string> {
  const r = await run(exec, 'dsh', ['--version'], 15_000, env)
  return r.ok ? (r.out.split(/\r?\n/)[0] ?? '').trim() : ''
}

/** 便携 Node 的 bin 目录里是否直接有 dsh（POSIX 便携前缀的全局 CLI 落在这里；Windows 全局前缀在 %APPDATA%\npm）。 */
function cliInRuntimeBin(runtime: NodeRuntime | undefined): boolean {
  if (runtime === undefined || runtime.binDir === '') return false
  return existsSync(join(runtime.binDir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'))
}

interface EnsureCliContext {
  exec: typeof execFile
  hasBin: (n: string) => boolean
  env: Record<string, string | undefined>
  onStep: (step: string, percent?: number) => void
  plan: CliPlan
  force: boolean
  runtime?: NodeRuntime
  /** 测试注入 exec（保留「不走 runWithTicker」的原行为）。 */
  injectedExec: boolean
}

interface EnsureCliResult {
  ok: boolean
  note: string
  version: string
  skipped: boolean
}

/**
 * 确保全局 CLI dsh 可用并落到目标版本（npm 默认源失败切 npmmirror）：
 * - adapted / pinned：未装→装目标；已装=目标→跳过；已装落在已知不兼容区间→升级到目标；
 *   已装其它可用版本→保留（一键安装不擅自升降级）；`forceCli`（重装）→ 不等同目标就装目标；
 * - latest：未装→装 `@latest`；已装非不兼容→保留；已知不兼容→升级到 `@latest`；坏版本回退 `DSH_FALLBACK_SPEC`。
 * 安装后回读版本核对：pinned/adapted 必须精确等于目标，不等即失败（不谎报成功）。
 */
async function ensureCli(ctx: EnsureCliContext): Promise<EnsureCliResult> {
  const { exec, hasBin, env, onStep, plan, force, runtime, injectedExec } = ctx
  const present = hasBin('dsh') || cliInRuntimeBin(runtime)
  let current = ''
  if (present) {
    current = await probeCliVersion(exec, env)
    if (plan.mode === 'latest') {
      if (!force && (current === '' || !isKnownIncompatibleDsh(current))) {
        return { ok: true, note: '', version: current, skipped: true }
      }
    } else {
      const target = plan.targetVersion ?? ''
      if (target !== '' && current === target) {
        return { ok: true, note: '', version: current, skipped: true }
      }
      if (!force) {
        // 一键安装：用户已有可用版本（非已知不兼容）→ 保留；版本读不到 → 保守跳过
        if (current === '') return { ok: true, note: '', version: '', skipped: true }
        if (!isKnownIncompatibleDsh(current)) return { ok: true, note: '', version: current, skipped: true }
      }
    }
  }
  // 到这里：需要安装 / 升级 / 强制对齐目标
  const targetShown = plan.targetVersion ?? plan.spec
  if (present && current !== '') {
    if (plan.mode === 'latest') {
      onStep(t('install.cliUpgrading', { v: current }), 92)
    } else if (force) {
      onStep(
        tr('install.cliPinningFrom', '正在安装实测适配版本 DSH {target}（当前 {v}）…', { target: targetShown, v: current }),
        92,
      )
    } else {
      onStep(
        tr('install.cliUpgradingAdapted', '检测到已知不兼容的 DSH {v}，正在升级到实测适配版本 {target}…', {
          v: current,
          target: targetShown,
        }),
        92,
      )
    }
  } else {
    onStep(t('install.cliInstalling'), 92)
  }

  const install = (spec: string, extra: string[] = []): Promise<RunResult> =>
    run(exec, 'npm', ['install', '-g', spec, '--no-fund', '--no-audit', ...NPM_INSTALL_FETCH_FLAGS, ...extra], INSTALL_TIMEOUT_MS, env)
  const tick = (p: Promise<RunResult>, pct: number): Promise<RunResult> =>
    injectedExec
      ? p
      : runWithTicker(
          p,
          onStep,
          plan.mode === 'latest'
            ? t('install.cliInstalling')
            : tr('install.cliPinning', '正在安装实测适配版本 DSH {target}…', { target: targetShown }),
          pct,
        )

  let cli = await tick(install(plan.spec), 94)
  if (!cli.ok) cli = await install(plan.spec, ['--registry', 'https://registry.npmmirror.com'])
  let version = cli.ok ? await probeCliVersion(exec, env) : ''

  // 仅 latest 通道保留旧兜底：目标不可判定/落在已知不兼容区间 → 回退 DSH_MIN_SUPPORTED
  if (plan.mode === 'latest' && cli.ok && (version === '' || isKnownIncompatibleDsh(version))) {
    const fallback = await tick(install(DSH_FALLBACK_SPEC), 96)
    if (fallback.ok) {
      cli = fallback
      version = await probeCliVersion(exec, env)
    }
  }

  let ok = false
  let err = ''
  if (plan.mode === 'latest') {
    ok = cli.ok && version !== '' && !isKnownIncompatibleDsh(version)
    if (!ok) err = cli.err.split('\n')[0] || t('err.failed')
  } else if (cli.ok && version !== (plan.targetVersion ?? '')) {
    // npm 成功但版本不符：可能装到了别的版本/半装，按失败上报（不谎报成功）
    err = t('up.cliVersionMismatch', { want: plan.targetVersion ?? '', got: version === '' ? '?' : version })
  } else {
    ok = cli.ok && version === (plan.targetVersion ?? '') && !isKnownIncompatibleDsh(version)
    if (!ok) err = cli.err.split('\n')[0] || t('err.failed')
  }
  const shown = plan.targetVersion ?? (version !== '' ? version : DSH_MIN_SUPPORTED)
  const note = ok ? t('install.cliDone', { v: version }) : t('install.cliFail', { v: shown, err })
  return { ok, note, version, skipped: false }
}

/**
 * 一键安装后的默认启动命令：
 * - 全局 CLI 可用（cliOk）→ 全局 CLI 形态（web：`dsh web --port {port} --no-open`；
 *   v2.6.0 非 web：`dsh --profile <p> --port {port} --no-open`）：免构建、免首启弹浏览器；
 * - 全局 CLI 安装失败 → 仓库形态 `pnpm dsh web --port {port}`（回退，仍可用）。
 */
export function startupCommandForInstall(cliOk: boolean, profile: string = 'web'): string {
  return cliOk ? profileStartupCommand(profile) : `pnpm dsh ${repoStartupTail(profile)}`
}

export async function installDsh(
  targetDir: string,
  opts: InstallOptions = {},
): Promise<InstallResult> {
  const exec = opts.exec ?? execFile
  const hasBin = opts.hasBin ?? defaultHasBin
  const cloneUrl = opts.cloneUrl ?? DEFAULT_DSH_REPO_URL
  const onStep = opts.onStep ?? (() => undefined)
  if (!targetDir) {
    return { ok: false, message: t('install.dirEmpty') }
  }
  const plan = resolveCliPlan(opts)
  const targetDshVersion = plan.targetVersion ?? plan.dshVersion
  const planEvidence = { targetDshVersion, cliSpec: plan.spec }

  // 目录门禁先于 Node 下载：已存在但不是 DSH 仓库且不可清理 → 直接拒绝，不白下 Node
  const existed = existsSync(targetDir)
  const reuseRepo = existed && isDshRepo(targetDir)
  if (existed && !reuseRepo && !isRescuableDir(targetDir)) {
    return { ok: false, message: t('install.notDsh', { dir: targetDir }), ...planEvidence }
  }

  // 0) Node 运行时：目标 DSH 的 engines.node 必须被满足；本机不满足 → 下载匹配的便携 Node
  //    （不需管理员、校验 SHA256、解压到用户目录、校验版本）。先于克隆/构建/CLI 安装；
  //    失败即中止，绝不静默拿不满足 range 的 Node 继续。
  const ensure = opts.ensureNode ?? ((o: NodeRuntimeOptions) => ensureNodeRuntime(o))
  const nodeRes = await ensure({
    dshVersion: targetDshVersion,
    engines: opts.nodeEngines,
    installRoot: opts.nodeRootDir,
    onStep,
  })
  if (!nodeRes.ok || nodeRes.runtime === undefined) {
    return {
      ok: false,
      message: nodeRes.message,
      ...(reuseRepo ? { dir: targetDir } : {}),
      ...planEvidence,
    }
  }
  const runtime = nodeRes.runtime
  // 真实模式：把匹配 Node 写回 process.env（服务拉起 / dsh --version / uninstallGlobalCli 都立即用对 Node）
  if (opts.exec === undefined && opts.ensureNode === undefined) {
    applyNodeRuntimeToProcess(runtime)
  }
  // 子进程环境：PATH 前置匹配 Node 的 bin 目录（npm/dsh/node 整条链都用它）；测试注入 exec 时也传入便于断言
  const baseEnv: Record<string, string | undefined> = opts.exec !== undefined ? { ...process.env } : refreshedEnv()
  const env = applyNodeRuntimeEnv(baseEnv, runtime)
  const nodeNote = nodeRuntimeNote(runtime)

  // 已有 DSH 仓库：复用；仍补齐缺失依赖（git/pnpm）与全局 CLI（用户已有 DSH 但缺工具时自动配齐）
  if (reuseRepo) {
    const depErr = await ensureDeps(exec, hasBin, env, onStep, opts)
    if (depErr !== '') {
      return { ok: false, message: depErr, dir: targetDir, node: runtime, ...planEvidence }
    }
    const cli = await ensureCli({
      exec,
      hasBin,
      env,
      onStep,
      plan,
      force: opts.forceCli === true,
      runtime,
      injectedExec: opts.exec !== undefined,
    })
    return {
      ok: true,
      message: t('install.found', { dir: targetDir }) + cli.note + nodeNote,
      dir: targetDir,
      cliOk: cli.ok,
      cliVersion: cli.version,
      node: runtime,
      ...planEvidence,
    }
  }
  // 空目录/仅 .git 的残缺克隆：清理后重装
  if (existed) rmSync(targetDir, { recursive: true, force: true })

  // 真实执行时：补齐缺失依赖（git / pnpm；Node 已在上面配好，便携版不走 winget），长步骤带用时进度
  const depErr = await ensureDeps(exec, hasBin, env, onStep, opts)
  if (depErr !== '') {
    return { ok: false, message: depErr, node: runtime, ...planEvidence }
  }

  // 克隆：GitHub 直连地址先直连，失败再切 gh-proxy.com 镜像；自定义镜像地址只试自身，不再套娃。
  onStep(t('install.downloading'), 30)
  const cloneAttempts = cloneAttemptsFor(cloneUrl)
  const cloneArgs = (url: string): string[] => [
    'clone', '--depth', '1',
    '--config', 'http.postBuffer=524288000',
    '--config', 'http.lowSpeedLimit=1000',
    '--config', 'http.lowSpeedTime=30',
    url, targetDir,
  ]
  let clone: RunResult | null = null
  let lastErr = ''
  for (let i = 0; i < cloneAttempts.length; i++) {
    if (i > 0) {
      onStep(t('install.mirrorRetry', { n: i }), 28)
      await delay(2000)
    }
    // 真实执行：spawn 流式解析 git 下载百分比；测试注入 exec 走原 execFile 路径
    const r = opts.exec
      ? await run(exec, 'git', cloneArgs(cloneAttempts[i]), CLONE_TIMEOUT_MS, env)
      : await cloneWithProgress(targetDir, cloneAttempts[i], env, (pct) => {
          onStep(t('install.downloading'), Math.round(30 + pct * 0.3))
        })
    if (r.ok && existsSync(targetDir) && isDshRepo(targetDir)) {
      clone = r
      break
    }
    lastErr = r.err.split('\n')[0] || `${t('err.failed')}（第 ${i + 1} 次尝试）`
    // 清理残缺目录，避免下次被「目录已存在」拦截
    if (existsSync(targetDir)) {
      rmSync(targetDir, { recursive: true, force: true })
    }
  }
  if (!clone) {
    return {
      ok: false,
      message:
        cloneAttempts.length > 1
          ? t('install.cloneFailed', { err: lastErr })
          : t('install.cloneFailedSingle', { err: lastErr }),
      node: runtime,
      ...planEvidence,
    }
  }

  // 安装依赖（可选步骤，失败不阻塞；首次失败用淘宝 npmmirror 源重试一次；真实执行带用时进度）
  let depsNote = ''
  if (hasBin('pnpm')) {
    onStep(t('install.depsInstalling'), 65)
    const runInstall = (extra: string[]): Promise<RunResult> =>
      run(exec, 'pnpm', ['-C', targetDir, 'install', ...extra], INSTALL_TIMEOUT_MS, env)
    let install = opts.exec
      ? await runInstall([])
      : await runWithTicker(runInstall([]), onStep, t('install.depsInstalling'), 70)
    if (!install.ok) {
      onStep(t('install.depsMirror'), 60)
      install = opts.exec
        ? await runInstall(['--registry', 'https://registry.npmmirror.com'])
        : await runWithTicker(
            runInstall(['--registry', 'https://registry.npmmirror.com']),
            onStep,
            t('install.depsInstalling'),
            70,
          )
    }
    if (!install.ok) {
      depsNote = t('install.depsNoteFail', { err: install.err.split('\n')[0] || t('err.failed'), dir: targetDir })
    }
  } else {
    depsNote = t('install.depsNoteNoPnpm')
  }

  // 构建（DSH 官方要求：从仓库源码运行前必须 pnpm run build，否则启动会因缺少构建产物失败）
  if (hasBin('pnpm')) {
    onStep(t('install.buildStep'), 75)
    const runBuild = (): Promise<RunResult> => run(exec, 'pnpm', ['-C', targetDir, 'run', 'build'], INSTALL_TIMEOUT_MS, env)
    const build = opts.exec
      ? await runBuild()
      : await runWithTicker(runBuild(), onStep, t('install.buildStep'), 85)
    if (!build.ok) {
      return {
        ok: false,
        message: t('install.buildFail', { err: build.err.split('\n')[0] || t('err.failed'), dir: targetDir }),
        dir: targetDir,
        node: runtime,
        ...planEvidence,
      }
    }
  }

  // 全局 CLI（配齐依赖的最后一块）：装完用户即可用 `dsh web --port {port}` 直接启动；
  // 默认装实测适配上界版（DSH_ADAPTED_MAX_TESTED）；失败不阻断安装（仓库形态仍可用），仅追加提示。
  const cli = await ensureCli({
    exec,
    hasBin,
    env,
    onStep,
    plan,
    force: opts.forceCli === true,
    runtime,
    injectedExec: opts.exec !== undefined,
  })
  depsNote += cli.note

  onStep(t('install.done'), 100)
  return {
    ok: true,
    message: t('install.message', { dir: targetDir, note: depsNote + nodeNote }),
    dir: targetDir,
    cliOk: cli.ok,
    cliVersion: cli.version,
    node: runtime,
    ...planEvidence,
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
