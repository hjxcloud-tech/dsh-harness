/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/https/child_process/crypto) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
/**
 * 便携 Node 运行时（v3.2.0）——一键配置/重装/更新 DSH 时自动准备匹配 Node 的 I/O 实现。
 *
 * 目标（用户原话）：一键安装/重装 DSH 时，配好与所适配 DSH 版本匹配的 Node；不需管理员权限、
 * 校验完整性、解压到用户目录、校验版本，供插件启动 DSH / 安装全局 CLI 使用。
 *
 * 设计要点（与 `node-version.ts` 分工：那边算版本/范围/目标，这边只做 I/O）：
 * - 安装根固定为用户目录下的插件自有目录：`~/.dsh-obsidian/node/v<版本>/`（不写系统目录、不碰 ~/.dsh、
 *   不要求管理员；重装 DSH 不清它，因此「卸载重装」可复用已下载的 Node，避免重复下载）。
 * - 下载源：nodejs.org 官方直连优先，npmmirror 镜像逐级回退（根目录与压缩包都回退；本机实测两者均可达）。
 * - 完整性：**先取 SHASUMS256.txt，再下载，再校验 SHA256**；拿不到校验清单或哈希不符一律拒绝安装（不静默降级）。
 * - 解压：Windows zip 优先系统 `tar.exe`（bsdtar）→ 失败退回 PowerShell `Expand-Archive`；macOS/Linux 用 `tar -xzf`。
 *   只解压到安装根下的临时 staging 目录，校验通过后才原子换入 `v<版本>`，失败自动清理 staging。
 * - 版本校验：解压后先跑 `node -v` 核对版本与目标一致，再换入最终目录并复核；便携目录的 npm 也必须存在。
 * - 复用：先找已安装且满足范围的便携 Node（优先实测目标版本，其次最高版本），再找本机 Node（PATH/常见位置，
 *   绝不用 Electron 的 process.execPath）；都满足就不下载。
 * - 环境片段：`applyNodeRuntimeEnv` 返回 PATH 前置 + `DSH_NODE_EXECUTABLE`（POSIX 便携版另设
 *   `NPM_CONFIG_PREFIX`，让 npm 全局前缀与插件定位逻辑一致）；`applyNodeRuntimeToProcess` 写回 process.env
 *   并失效 exec-env 缓存（服务拉起/`dsh --version`/`dsh-identity` 立即看到匹配 Node）。
 * - 安全：全部 HTTPS；只执行校验过的 node 自身做 `-v`；不执行下载内容里的任何脚本；只写插件自有目录。
 *
 * 测试注入缝见 {@link NodeRuntimeOptions}（网络/解压/版本探测/本机候选全部可注入）；真实下载 e2e 见
 * `tests/node-runtime.e2e.test.ts`（默认跳过，需 `DSH_NODE_E2E=1`）。
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { clearTimeout as nodeClearTimeout, setTimeout as nodeSetTimeout } from 'node:timers'
import { invalidateRefreshedPath, posixPathExtras, refreshedEnv } from './exec-env'
import { tr } from './i18n-fallback'
import {
  compareNodeVersions,
  NODE_INDEX_URLS,
  nodeAssetFor,
  nodeDistUrls,
  nodeRequirementForDsh,
  nodeShasumsUrls,
  parseNodeIndex,
  parseNodeVersion,
  parseNodeVersionOutput,
  parseShasums,
  satisfiesNodeRange,
  selectNodeTarget,
  testedTargetForRange,
  type NodeArchiveKind,
  type NodeAsset,
  type NodeIndexEntry,
  type NodeRequirement,
  type NodeTargetSelection,
} from './node-version'

/** 便携 Node 的插件自有目录（用户主目录下，与 DSH home / ~/.dsh 分离）。 */
export const NODE_RUNTIME_HOME_DIR = '.dsh-obsidian'
export const NODE_RUNTIME_SUBDIR = 'node'
/** 读取 index.json / SHASUMS256.txt 的单请求超时。 */
export const NODE_RUNTIME_TEXT_TIMEOUT_MS = 20_000
/** 下载空闲超时（连接无数据）；大包 41MB 正常不会触发。 */
export const NODE_RUNTIME_DOWNLOAD_IDLE_MS = 60_000
/** 下载总超时（防慢速滴流）。 */
export const NODE_RUNTIME_DOWNLOAD_TOTAL_MS = 15 * 60_000
/** 解压超时。 */
export const NODE_RUNTIME_EXTRACT_TIMEOUT_MS = 300_000
/** `node -v` 探测超时。 */
export const NODE_RUNTIME_PROBE_TIMEOUT_MS = 15_000
const NODE_INDEX_TIMEOUT_MS = 15_000
const DOWNLOAD_UA = 'dsh-harness-obsidian'
const MAX_TEXT_BYTES = 8 * 1024 * 1024
const REDIRECT_LIMIT = 5

export type NodeRuntimeSource = 'managed' | 'local'

/** 已就绪、且已验证满足目标 DSH 范围的 Node 运行时（可序列化，供设置持久化/服务启动注入）。 */
export interface NodeRuntime {
  /** 实际探测到的版本（如 `26.15.0`）。 */
  version: string
  /** node 可执行文件绝对路径。 */
  nodeExe: string
  /** 需要前置到 PATH 的目录（含 node/npm；便携 Windows 为安装根，POSIX 为 bin）。 */
  binDir: string
  /** npm 可执行文件（便携版必有；本机 Node 同目录有则记录，否则空串）。 */
  npmExe: string
  /** 是否位于插件自有目录 `~/.dsh-obsidian/node/v<版本>`。 */
  managed: boolean
  source: NodeRuntimeSource
  /** 该运行时满足的 DSH Node 范围。 */
  range: string
  /** 对应的目标 DSH 版本（可能为空=未指定）。 */
  dshVersion: string
}

/** 本机 Node 候选（测试可注入）。 */
export interface LocalNodeCandidate {
  exe: string
  binDir: string
  label?: string
}

export interface NodeRuntimeErrorDetail {
  code: NodeRuntimeErrorCode
  message: string
  detail?: string
}

export type NodeRuntimeErrorCode =
  | 'unsupported-platform'
  | 'no-target'
  | 'network'
  | 'checksum'
  | 'extract'
  | 'version-mismatch'
  | 'install-failed'

/** 分类错误：网络 / 校验 / 解压 / 版本不符 / 不支持平台 / 安装失败（不静默）。 */
export class NodeRuntimeError extends Error {
  readonly code: NodeRuntimeErrorCode
  readonly detail: string

  constructor(code: NodeRuntimeErrorCode, message: string, detail = '') {
    super(message)
    this.name = 'NodeRuntimeError'
    this.code = code
    this.detail = detail
  }
}

export type NodeStepHandler = (step: string, percent?: number) => void

export interface NodeRuntimeOptions {
  /** 目标 DSH 版本（决定 Node engines 范围与默认 CLI 目标）；缺省走最新已知范围。 */
  dshVersion?: string
  /** 显式 engines.node 覆盖（如调用方从安装树 manifest 读到）。 */
  engines?: string
  /** DSH 安装树/包目录：engines 未显式给出时优先读其 package.json 的 engines.node。 */
  installDir?: string
  /** 指定下载目标版本（须满足范围；不满足则忽略并按表/索引选）。 */
  targetVersion?: string
  /** 便携 Node 安装根（缺省 `~/.dsh-obsidian/node`；测试/e2e 传临时目录）。 */
  installRoot?: string
  platform?: string
  arch?: string
  homeDir?: string
  env?: Record<string, string | undefined>
  /** 离线模式：不访问网络（只复用已有便携/本机 Node；没有则失败）。 */
  offline?: boolean
  /** 强制重新下载（跳过本机/便携复用；显式「下载便携 Node」动作与 e2e 用）。 */
  forceDownload?: boolean
  onStep?: NodeStepHandler
  /** 下载/校验尝试的逐条记录回调（诊断与证据；成功/失败都会给）。 */
  onAttempt?: (attempt: string) => void
  /** 注入：读取 URL 文本（缺省 {@link httpsGetText}）。 */
  fetchText?: (url: string, timeoutMs?: number) => Promise<string>
  /** 注入：下载到文件（缺省 {@link httpsDownloadToFile}）。 */
  downloadFile?: (
    url: string,
    dest: string,
    onProgress?: (received: number, total: number) => void,
  ) => Promise<number>
  /** 注入：解压（缺省 {@link extractNodeArchive}）。 */
  extract?: (archive: string, destDir: string, kind: NodeArchiveKind) => Promise<void>
  /** 注入：运行 `node -v`（返回 `vX.Y.Z` 或 `X.Y.Z`；缺省真实执行）。 */
  probeNodeVersion?: (nodeExe: string) => Promise<string> | string
  /** 注入：本机 Node 候选（缺省 {@link discoverLocalNodeCandidates}）。 */
  findLocalNodes?: () => Promise<LocalNodeCandidate[]> | LocalNodeCandidate[]
  /** 注入：在线 index 条目（跳过联网）；null 表示索引不可用（走离线回退表）。 */
  index?: readonly NodeIndexEntry[] | null
}

export interface EnsureNodeResult {
  ok: boolean
  runtime?: NodeRuntime
  message: string
  action?: 'downloaded' | 'reused-managed' | 'used-local'
  requirement: NodeRequirement
  targetVersion?: string
  errorCode?: NodeRuntimeErrorCode
  error?: string
  /** 下载/校验尝试记录（诊断与证据用）。 */
  attempts?: string[]
}

export interface InstallNodeRuntimeOptions {
  installRoot?: string
  platform?: string
  arch?: string
  onStep?: NodeStepHandler
  /** 下载/校验尝试的逐条记录回调（诊断与证据）。 */
  onAttempt?: (attempt: string) => void
  fetchText?: (url: string, timeoutMs?: number) => Promise<string>
  downloadFile?: (
    url: string,
    dest: string,
    onProgress?: (received: number, total: number) => void,
  ) => Promise<number>
  extract?: (archive: string, destDir: string, kind: NodeArchiveKind) => Promise<void>
  probeNodeVersion?: (nodeExe: string) => Promise<string> | string
  env?: Record<string, string | undefined>
}

type FindNodeRuntimeOptions = Pick<
  NodeRuntimeOptions,
  | 'dshVersion'
  | 'engines'
  | 'installDir'
  | 'installRoot'
  | 'platform'
  | 'arch'
  | 'homeDir'
  | 'env'
  | 'targetVersion'
  | 'probeNodeVersion'
  | 'findLocalNodes'
>

// ---- 路径与目录布局 ----

/** 便携 Node 安装根：`<home>/.dsh-obsidian/node`。 */
export function defaultNodeRuntimeRoot(homeDir: string = homedir()): string {
  return join(homeDir, NODE_RUNTIME_HOME_DIR, NODE_RUNTIME_SUBDIR)
}

/** 某个版本便携 Node 的安装目录：`<root>/v<版本>`。 */
export function nodeInstallDir(version: string, rootDir: string = defaultNodeRuntimeRoot()): string {
  return join(rootDir, `v${String(version).trim().replace(/^v/, '')}`)
}

/** node 可执行文件路径（Windows 在安装根；POSIX 在 bin/）。 */
export function nodeExePath(installDir: string, platform: string = process.platform): string {
  return platform === 'win32' ? join(installDir, 'node.exe') : join(installDir, 'bin', 'node')
}

/** 需要前置到 PATH 的目录。 */
export function nodeBinDir(installDir: string, platform: string = process.platform): string {
  return platform === 'win32' ? installDir : join(installDir, 'bin')
}

/** npm 可执行文件路径（Windows 为 npm.cmd；POSIX 为 bin/npm）。 */
export function nodeNpmPath(installDir: string, platform: string = process.platform): string {
  return platform === 'win32' ? join(installDir, 'npm.cmd') : join(installDir, 'bin', 'npm')
}

/**
 * 从 DSH 安装树/包目录读 `engines.node`（0.3.0-rc.2 的全局包 package.json 即有该字段）。
 * 支持四种布局：仓库根、`node_modules/@deepseek-ai/dsh`、`lib/node_modules/@deepseek-ai/dsh`、`@deepseek-ai/dsh`。
 * 只认官方包名（`@deepseek-ai/dsh` 或仓库根 `@deepseek-ai/dsh-root`），读不到返回空串。
 */
export function readDshNodeEngines(installDir: string): string {
  const base = String(installDir ?? '').trim()
  if (base === '') return ''
  const candidates = [
    join(base, 'package.json'),
    join(base, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    join(base, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    join(base, '@deepseek-ai', 'dsh', 'package.json'),
  ]
  for (const pkgPath of candidates) {
    if (!existsSync(pkgPath)) continue
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        name?: unknown
        engines?: { node?: unknown } | null
      }
      const name = typeof pkg.name === 'string' ? pkg.name : ''
      if (name !== '@deepseek-ai/dsh' && name !== '@deepseek-ai/dsh-root') continue
      const node = typeof pkg.engines?.node === 'string' ? pkg.engines.node.trim() : ''
      if (node !== '') return node
    } catch {
      // 坏 manifest：看下一个候选
    }
  }
  return ''
}

function resolveRequirement(opts: Pick<NodeRuntimeOptions, 'dshVersion' | 'engines' | 'installDir'>): NodeRequirement {
  const explicit = String(opts.engines ?? '').trim()
  const fromTree = explicit === '' && opts.installDir !== undefined ? readDshNodeEngines(opts.installDir) : ''
  return nodeRequirementForDsh(opts.dshVersion ?? '', { engines: explicit !== '' ? explicit : fromTree })
}

// ---- 运行时探测（本机 / 便携）----

function probeVersionDefault(nodeExe: string, env: Record<string, string | undefined> = refreshedEnv()): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(
        nodeExe,
        ['-v'],
        { encoding: 'utf8', timeout: NODE_RUNTIME_PROBE_TIMEOUT_MS, windowsHide: true, env },
        (err: Error | null, stdout: string) => {
          resolve(err !== null ? '' : String(stdout ?? '').trim())
        },
      )
    } catch {
      resolve('')
    }
  })
}

async function probeVersion(
  nodeExe: string,
  opts: Pick<NodeRuntimeOptions, 'probeNodeVersion' | 'env'>,
): Promise<string> {
  try {
    const raw =
      opts.probeNodeVersion !== undefined
        ? await opts.probeNodeVersion(nodeExe)
        : await probeVersionDefault(nodeExe, opts.env ?? refreshedEnv())
    return parseNodeVersionOutput(String(raw ?? ''))
  } catch {
    return ''
  }
}

/**
 * 本机 Node 候选（按优先级）：
 * 1. 合并 PATH 上的 `node`（Windows `where node.exe` / POSIX `which node`，走 refreshedEnv，GUI 启动可见注册表/登录 shell 的 PATH）；
 * 2. 纯 Node 进程的 `process.execPath`（**仅在非 Electron 下**；Obsidian 里它是应用本体，不能当 node 用）；
 * 3. 已知安装位置（Windows：Program Files / LOCALAPPDATA / NVM_SYMLINK；POSIX：posixPathExtras 与系统目录）。
 */
export function discoverLocalNodeCandidates(
  opts: { platform?: string; env?: Record<string, string | undefined> } = {},
): LocalNodeCandidate[] {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const out: LocalNodeCandidate[] = []
  const seen = new Set<string>()
  const add = (exe: string, binDir?: string, label = ''): void => {
    const p = exe.trim()
    if (p === '') return
    const key = platform === 'win32' ? p.toLowerCase() : p
    if (seen.has(key)) return
    seen.add(key)
    out.push({ exe: p, binDir: binDir ?? dirname(p), label })
  }
  try {
    const probe = platform === 'win32' ? 'where' : 'which'
    const arg = platform === 'win32' ? 'node.exe' : 'node'
    const stdout = execFileSync(probe, [arg], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      env: refreshedEnv(),
    })
    for (const line of String(stdout).split(/\r?\n/)) {
      const p = line.trim()
      if (p !== '' && existsSync(p)) add(p, dirname(p), 'PATH')
    }
  } catch {
    // PATH 上没有 node：继续看已知位置
  }
  // Obsidian（Electron）里 process.execPath 是应用本体；只有纯 Node 进程才可作为候选
  if (platform === process.platform && process.versions.electron === undefined) {
    const exe = process.execPath
    if (exe !== '' && existsSync(exe)) add(exe, dirname(exe), 'execPath')
  }
  if (platform === 'win32') {
    const pf = String(env['ProgramFiles'] ?? '').trim()
    if (pf !== '') add(join(pf, 'nodejs', 'node.exe'), join(pf, 'nodejs'), 'ProgramFiles')
    const pf86 = String(env['ProgramFiles(x86)'] ?? '').trim()
    if (pf86 !== '') add(join(pf86, 'nodejs', 'node.exe'), join(pf86, 'nodejs'), 'ProgramFiles(x86)')
    const local = String(env['LOCALAPPDATA'] ?? '').trim()
    if (local !== '') add(join(local, 'Programs', 'nodejs', 'node.exe'), join(local, 'Programs', 'nodejs'), 'LOCALAPPDATA')
    const nvmSymlink = String(env['NVM_SYMLINK'] ?? '').trim()
    if (nvmSymlink !== '') add(join(nvmSymlink, 'node.exe'), nvmSymlink, 'NVM_SYMLINK')
  } else {
    for (const dir of posixPathExtras()) add(join(dir, 'node'), dir, 'posix')
    for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']) add(join(dir, 'node'), dir, 'system')
  }
  return out
}

interface ManagedInstall {
  version: string
  dir: string
  nodeExe: string
  binDir: string
  npmExe: string
}

/** 列出安装根下形如 `v<版本>` 且 node 可执行文件存在的便携安装（按版本新→旧）。 */
export function listManagedNodeInstalls(
  rootDir: string = defaultNodeRuntimeRoot(),
  platform: string = process.platform,
): ManagedInstall[] {
  let names: string[]
  try {
    names = readdirSync(rootDir)
  } catch {
    return []
  }
  const out: ManagedInstall[] = []
  for (const name of names) {
    const m = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(name)
    if (m === null) continue
    const dir = join(rootDir, name)
    const exe = nodeExePath(dir, platform)
    if (!existsSync(exe)) continue
    out.push({ version: m[1] ?? '', dir, nodeExe: exe, binDir: nodeBinDir(dir, platform), npmExe: nodeNpmPath(dir, platform) })
  }
  out.sort((a, b) => compareNodeVersions(b.version, a.version))
  return out
}

interface RuntimeDeps {
  probeNodeVersion?: (nodeExe: string) => Promise<string> | string
  findLocalNodes?: () => Promise<LocalNodeCandidate[]> | LocalNodeCandidate[]
  env?: Record<string, string | undefined>
  platform: string
}

async function findManagedRuntime(
  rootDir: string,
  requirement: NodeRequirement,
  deps: RuntimeDeps,
  targetHint: string,
): Promise<NodeRuntime | null> {
  const installs = listManagedNodeInstalls(rootDir, deps.platform)
  if (targetHint !== '') {
    const idx = installs.findIndex((x) => x.version === targetHint)
    if (idx > 0) {
      const [hit] = installs.splice(idx, 1)
      if (hit !== undefined) installs.unshift(hit)
    }
  }
  for (const inst of installs) {
    if (!satisfiesNodeRange(inst.version, requirement.range)) continue
    const probed = await probeVersion(inst.nodeExe, deps)
    if (probed === '') continue
    // 目录名与可执行文件版本不一致：不信任（防半装/被替换）
    if (compareNodeVersions(probed, inst.version) !== 0) continue
    return {
      version: probed,
      nodeExe: inst.nodeExe,
      binDir: inst.binDir,
      npmExe: existsSync(inst.npmExe) ? inst.npmExe : '',
      managed: true,
      source: 'managed',
      range: requirement.range,
      dshVersion: requirement.dshVersion,
    }
  }
  return null
}

async function findLocalRuntime(requirement: NodeRequirement, deps: RuntimeDeps): Promise<NodeRuntime | null> {
  const candidates =
    deps.findLocalNodes !== undefined
      ? await deps.findLocalNodes()
      : discoverLocalNodeCandidates({ platform: deps.platform, env: deps.env })
  for (const cand of candidates) {
    const exe = String(cand.exe ?? '').trim()
    if (exe === '') continue
    const probed = await probeVersion(exe, deps)
    if (probed === '' || !satisfiesNodeRange(probed, requirement.range)) continue
    const binDir = String(cand.binDir ?? '').trim() || dirname(exe)
    const npmCandidate = deps.platform === 'win32' ? join(binDir, 'npm.cmd') : join(binDir, 'npm')
    return {
      version: probed,
      nodeExe: exe,
      binDir,
      npmExe: existsSync(npmCandidate) ? npmCandidate : '',
      managed: false,
      source: 'local',
      range: requirement.range,
      dshVersion: requirement.dshVersion,
    }
  }
  return null
}

/**
 * 查找**已存在**且满足目标 DSH Node 范围的可复用运行时（不联网、不下载、不写盘）。
 * 顺序：便携 Node（优先目标版本，其次最高满足版本）→ 本机 Node（PATH/常见位置）。
 * 服务启动前可用它决定是否把便携 Node 前置到 PATH；返回 null 表示本机没有可用的匹配 Node。
 */
export async function findExistingNodeRuntime(opts: FindNodeRuntimeOptions = {}): Promise<NodeRuntime | null> {
  const platform = opts.platform ?? process.platform
  const rootDir = opts.installRoot ?? defaultNodeRuntimeRoot(opts.homeDir ?? homedir())
  const requirement = resolveRequirement(opts)
  const targetHint = String(opts.targetVersion ?? testedTargetForRange(requirement.range)?.target ?? '')
    .trim()
    .replace(/^v/, '')
  const deps: RuntimeDeps = {
    probeNodeVersion: opts.probeNodeVersion,
    findLocalNodes: opts.findLocalNodes,
    env: opts.env,
    platform,
  }
  const managed = await findManagedRuntime(rootDir, requirement, deps, targetHint)
  if (managed !== null) return managed
  return findLocalRuntime(requirement, deps)
}

// ---- 环境片段 ----

function pathSeparator(platform: string): string {
  return platform === 'win32' ? ';' : ':'
}

/** 把 binDir 前置到 PATH 串（去空段、去重；Windows 大小写不敏感）。 */
export function mergeNodePath(binDir: string, basePath: string, platform: string = process.platform): string {
  const sep = pathSeparator(platform)
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of [binDir, ...String(basePath ?? '').split(sep)]) {
    const p = part.trim()
    if (p === '') continue
    const key = platform === 'win32' ? p.toLowerCase() : p
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out.join(sep)
}

/**
 * 在 baseEnv 上应用 Node 运行时环境片段（返回新对象，不改入参）：
 * - `PATH`/`Path` 前置 `runtime.binDir`（`dsh`/`npm`/`node` 整条链都用匹配的 Node）；
 * - `DSH_NODE_EXECUTABLE` = 绝对 node 路径（插件自身探测/修复脚本/证据用；DSH 本体不读它）；
 * - POSIX 便携 Node 另设 `NPM_CONFIG_PREFIX` = 安装根，使 npm 全局前缀与 dsh-identity / session-repair
 *   的 `NPM_CONFIG_PREFIX` 候选一致（默认前缀本来就是它，显式化不改变行为）。
 */
export function applyNodeRuntimeEnv(
  baseEnv: Record<string, string | undefined>,
  runtime: NodeRuntime,
  platform: string = process.platform,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...baseEnv }
  const basePath = baseEnv.PATH ?? baseEnv.Path ?? ''
  const merged = mergeNodePath(runtime.binDir, basePath, platform)
  env.PATH = merged
  env.Path = merged
  env.DSH_NODE_EXECUTABLE = runtime.nodeExe
  if (runtime.managed && platform !== 'win32') {
    env.NPM_CONFIG_PREFIX = dirname(runtime.binDir)
  }
  return env
}

/** 只返回环境片段（便于调用方 spread 到已有 env；不修改 baseEnv）。 */
export function nodeRuntimeEnvPatch(
  runtime: NodeRuntime,
  baseEnv: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Record<string, string> {
  const applied = applyNodeRuntimeEnv(baseEnv, runtime, platform)
  const keys = [
    'PATH',
    'Path',
    'DSH_NODE_EXECUTABLE',
    ...(runtime.managed && platform !== 'win32' ? ['NPM_CONFIG_PREFIX'] : []),
  ]
  const out: Record<string, string> = {}
  for (const key of keys) {
    const value = applied[key]
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/**
 * 把运行时环境写回当前进程（并失效 exec-env 的 PATH 缓存）：此后 `hasBin('dsh')`、
 * `getCliDshVersion`、`uninstallGlobalCli`、`refreshedEnv()` 拉起的服务都会用匹配的 Node。
 * 建议：安装成功时调用一次；Obsidian 下次启动后在 onload 里按 settings.nodeRuntime 再调用一次。
 */
export function applyNodeRuntimeToProcess(runtime: NodeRuntime, platform: string = process.platform): void {
  const patch = applyNodeRuntimeEnv(process.env, runtime, platform)
  const keys = [
    'PATH',
    'Path',
    'DSH_NODE_EXECUTABLE',
    ...(runtime.managed && platform !== 'win32' ? ['NPM_CONFIG_PREFIX'] : []),
  ]
  for (const key of keys) {
    const value = patch[key]
    if (typeof value === 'string') process.env[key] = value
  }
  invalidateRefreshedPath()
}

/** 结果文案里的 Node 证据片段（如 `；Node 26.15.0（本机）`）。 */
export function nodeRuntimeNote(runtime: Pick<NodeRuntime, 'version' | 'managed'>): string {
  const source = runtime.managed
    ? tr('install.nodeSource.managed', '便携')
    : tr('install.nodeSource.local', '本机')
  return tr('install.nodeNote', '；Node {v}（{source}）', { v: runtime.version, source })
}

// ---- HTTPS 下载（内置实现，可注入替换）----

/**
 * HTTPS GET 文本（跟随最多 5 次跳转；非 200 / 超时 / 过大一律拒绝）。
 * 用 `node:https` 而非 curl：Windows/macOS/Linux 行为一致（同 updater 的 httpsGetText）。
 */
export function httpsGetText(url: string, timeoutMs: number = NODE_RUNTIME_TEXT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err: Error | null, text = ''): void => {
      if (settled) return
      settled = true
      if (err !== null) reject(err)
      else resolve(text)
    }
    const go = (currentUrl: string, remaining: number): void => {
      try {
        const req = httpsRequest(
          currentUrl,
          { method: 'GET', headers: { 'user-agent': DOWNLOAD_UA, accept: 'application/json,text/plain,*/*' } },
          (res: IncomingMessage) => {
            const status = res.statusCode ?? 0
            const location = typeof res.headers.location === 'string' ? res.headers.location : ''
            if (status >= 300 && status < 400 && location !== '') {
              res.resume()
              if (remaining <= 0) {
                finish(new Error(`too many redirects (${currentUrl})`))
                return
              }
              let next = ''
              try {
                next = new URL(location, currentUrl).toString()
              } catch {
                finish(new Error(`bad redirect location: ${location}`))
                return
              }
              go(next, remaining - 1)
              return
            }
            if (status !== 200) {
              res.resume()
              finish(new Error(`HTTP ${String(status)} (${currentUrl})`))
              return
            }
            let text = ''
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              text += chunk
              if (text.length > MAX_TEXT_BYTES) {
                res.destroy(new Error(`response too large (${currentUrl})`))
              }
            })
            res.on('end', () => finish(null, text))
            res.on('error', (err: Error) => finish(err))
          },
        )
        req.on('error', (err: Error) => finish(err))
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`timeout after ${String(Math.round(timeoutMs / 1000))}s (${currentUrl})`))
        })
        req.end()
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    }
    go(url, REDIRECT_LIMIT)
  })
}

/**
 * HTTPS 下载到文件（流式、带进度；跟随最多 5 次跳转）。
 * 校验与清理由调用方负责：本函数只保证成功时文件完整写入、失败时拒绝。
 * 空闲超时 60s（连接无数据），总超时 15 分钟。
 */
export function httpsDownloadToFile(
  url: string,
  dest: string,
  onProgress?: (received: number, total: number) => void,
  totalTimeoutMs: number = NODE_RUNTIME_DOWNLOAD_TOTAL_MS,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false
    // 只保留清理所需的 destroy 能力（结构化类型）：审核环境没有 Node 类型声明，
    // 直接用 ClientRequest/IncomingMessage/WriteStream 联合会触发 no-redundant-type-constituents。
    let activeReq: { destroy(err?: Error): void } | undefined
    let activeRes: { destroy(): void } | undefined
    let activeWs: { destroy(): void } | undefined
    let received = 0
    let expectedTotal = 0
    const finish = (err: Error | null, bytes = 0): void => {
      if (settled) return
      settled = true
      nodeClearTimeout(timer)
      if (err !== null) {
        try {
          activeRes?.destroy()
        } catch {
          // 已关闭
        }
        try {
          activeReq?.destroy()
        } catch {
          // 已关闭
        }
        try {
          activeWs?.destroy()
        } catch {
          // 已关闭
        }
        reject(err)
      } else {
        resolve(bytes)
      }
    }
    const timer = nodeSetTimeout(() => {
      finish(new Error(`download timeout after ${String(Math.round(totalTimeoutMs / 1000))}s (${url})`))
    }, totalTimeoutMs)

    const go = (currentUrl: string, remaining: number): void => {
      try {
        const req = httpsRequest(
          currentUrl,
          { method: 'GET', headers: { 'user-agent': DOWNLOAD_UA, accept: '*/*' } },
          (res: IncomingMessage) => {
            activeRes = res
            const status = res.statusCode ?? 0
            const location = typeof res.headers.location === 'string' ? res.headers.location : ''
            if (status >= 300 && status < 400 && location !== '') {
              res.resume()
              if (remaining <= 0) {
                finish(new Error(`too many redirects (${currentUrl})`))
                return
              }
              let next = ''
              try {
                next = new URL(location, currentUrl).toString()
              } catch {
                finish(new Error(`bad redirect location: ${location}`))
                return
              }
              go(next, remaining - 1)
              return
            }
            if (status !== 200) {
              res.resume()
              finish(new Error(`HTTP ${String(status)} (${currentUrl})`))
              return
            }
            const lengthHeader = Number(res.headers['content-length'] ?? 0)
            expectedTotal = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : 0
            const ws = createWriteStream(dest)
            activeWs = ws
            ws.on('error', (err: Error) => finish(err))
            ws.on('drain', () => res.resume())
            ws.on('finish', () => {
              if (expectedTotal > 0 && received !== expectedTotal) {
                finish(new Error(`incomplete download: got ${String(received)} of ${String(expectedTotal)} bytes (${currentUrl})`))
              } else {
                finish(null, received)
              }
            })
            res.on('data', (chunk: Buffer) => {
              received += chunk.length
              const ok = ws.write(chunk)
              if (!ok) res.pause()
              try {
                onProgress?.(received, expectedTotal)
              } catch {
                // 进度回调异常不影响下载
              }
            })
            res.on('end', () => {
              ws.end()
            })
            res.on('error', (err: Error) => finish(err))
            res.on('close', () => {
              if (!res.complete) finish(new Error(`connection closed early (${currentUrl})`))
            })
          },
        )
        activeReq = req
        req.on('error', (err: Error) => finish(err))
        req.setTimeout(NODE_RUNTIME_DOWNLOAD_IDLE_MS, () => {
          req.destroy(
            new Error(`download stalled for ${String(Math.round(NODE_RUNTIME_DOWNLOAD_IDLE_MS / 1000))}s (${currentUrl})`),
          )
        })
        req.end()
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    }
    go(url, REDIRECT_LIMIT)
  })
}

// ---- 解压 ----

export interface NodeExtractAttempt {
  command: string
  args: string[]
  label: string
}

/**
 * 解压尝试顺序（纯函数，可单测）：
 * - Windows zip：系统 `%SystemRoot%\System32\tar.exe -xf`（bsdtar 支持 zip，快且稳）→ PowerShell `Expand-Archive`；
 * - POSIX tar.gz：`tar -xzf`；POSIX 下若收到 zip（非预期）用 `tar -xf`。
 */
export function nodeExtractAttempts(
  platform: string,
  kind: NodeArchiveKind,
  archive: string,
  destDir: string,
  env: Record<string, string | undefined> = process.env,
): NodeExtractAttempt[] {
  if (kind === 'tar.gz' || platform !== 'win32') {
    return [
      {
        command: 'tar',
        args: kind === 'tar.gz' ? ['-xzf', archive, '-C', destDir] : ['-xf', archive, '-C', destDir],
        label: kind === 'tar.gz' ? 'tar -xzf' : 'tar -xf',
      },
    ]
  }
  const root = String(env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows').trim() || 'C:\\Windows'
  const systemTar = join(root, 'System32', 'tar.exe')
  const attempts: NodeExtractAttempt[] = []
  attempts.push(
    existsSync(systemTar)
      ? { command: systemTar, args: ['-xf', archive, '-C', destDir], label: 'tar.exe (System32)' }
      : { command: 'tar', args: ['-xf', archive, '-C', destDir], label: 'tar' },
  )
  const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`
  attempts.push({
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath ${psQuote(archive)} -DestinationPath ${psQuote(destDir)} -Force`,
    ],
    label: 'Expand-Archive',
  })
  return attempts
}

function runCommand(command: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      execFile(
        command,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
        (err: Error | null, _stdout: string, stderr: string) => {
          if (err === null) {
            resolve()
            return
          }
          const firstLine = String(stderr ?? '').trim().split(/\r?\n/)[0] ?? ''
          reject(new Error(firstLine !== '' ? `${err.message}: ${firstLine}` : err.message))
        },
      )
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/** 解压 Node 发行包到指定空目录（默认实现；可被注入替换）。失败抛错（含各尝试的原因）。 */
export async function extractNodeArchive(
  archive: string,
  destDir: string,
  kind: NodeArchiveKind,
  platform: string = process.platform,
): Promise<void> {
  mkdirSync(destDir, { recursive: true })
  const attempts = nodeExtractAttempts(platform, kind, archive, destDir)
  const failures: string[] = []
  for (const attempt of attempts) {
    try {
      await runCommand(attempt.command, attempt.args, NODE_RUNTIME_EXTRACT_TIMEOUT_MS)
      if (readdirSync(destDir).length > 0) return
      failures.push(`${attempt.label}: 解压后目录为空`)
    } catch (err) {
      failures.push(`${attempt.label}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new NodeRuntimeError('extract', failures.join('；') || '解压失败（无可用的解压方式）')
}

/** 在解压目录里定位 Node 顶层目录（期望 `node-v<版本>-<平台>-<架构>`；否则找第一个含 node 可执行文件的子目录）。 */
export function locateExtractedNodeDir(extractDir: string, asset: NodeAsset, platform: string): string | null {
  const expected = join(extractDir, asset.distDirName)
  if (existsSync(nodeExePath(expected, platform))) return expected
  let names: string[]
  try {
    names = readdirSync(extractDir)
  } catch {
    return null
  }
  for (const name of names) {
    const dir = join(extractDir, name)
    if (existsSync(nodeExePath(dir, platform))) return dir
  }
  return null
}

// ---- 安装（下载 → 校验 → 解压 → 版本核对 → 落盘）----

async function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk: Buffer) => {
      hash.update(chunk)
    })
    stream.on('error', (err: Error) => reject(err))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function safeUnlink(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch {
    // 清理失败不掩主错误；staging 目录会在 finally 里整体删除
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

async function fetchNodeIndex(
  fetchText: (url: string, timeoutMs?: number) => Promise<string>,
): Promise<NodeIndexEntry[] | null> {
  for (const url of NODE_INDEX_URLS) {
    try {
      const text = await fetchText(url, NODE_INDEX_TIMEOUT_MS)
      const parsed = parseNodeIndex(text)
      if (parsed !== null && parsed.length > 0) return parsed
    } catch {
      // 换下一个源
    }
  }
  return null
}

async function chooseDownloadTarget(
  requirement: NodeRequirement,
  opts: NodeRuntimeOptions,
  fetchText: (url: string, timeoutMs?: number) => Promise<string>,
  onStep: NodeStepHandler,
): Promise<NodeTargetSelection> {
  const range = requirement.range
  const requested = String(opts.targetVersion ?? '').trim().replace(/^v/, '')
  if (requested !== '' && parseNodeVersion(requested) !== null && satisfiesNodeRange(requested, range)) {
    return { version: requested, source: 'offline', reason: '调用方指定 targetVersion' }
  }
  const table = testedTargetForRange(range)
  let index: readonly NodeIndexEntry[] | null | undefined = opts.index
  if (table !== null && index === undefined) {
    // 实测表命中：目标确定且已核对，不联网查 index
    const selection = selectNodeTarget(range)
    if (selection !== null) return selection
  }
  if (index === undefined) {
    if (opts.offline === true) {
      index = null
    } else {
      onStep(tr('install.node.index', '正在查询可用的 Node.js 版本…'), 6)
      index = await fetchNodeIndex(fetchText)
    }
  }
  const selection = selectNodeTarget(range, { index })
  if (selection === null) {
    throw new NodeRuntimeError(
      'no-target',
      tr('install.node.err.noTarget', '找不到满足 Node 范围 {range} 的可下载版本（DSH {dsh}）', {
        range,
        dsh: requirement.dshVersion || '适配版本',
      }),
    )
  }
  return selection
}

/**
 * 下载并安装指定版本的便携 Node（不检查复用；调用方决定是否复用）。
 * 成功返回已验证的 {@link NodeRuntime}；任何一步失败抛 {@link NodeRuntimeError}（不静默）。
 */
export async function installNodeRuntime(
  version: string,
  opts: InstallNodeRuntimeOptions = {},
): Promise<NodeRuntime> {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const target = String(version ?? '').trim().replace(/^v/, '')
  if (parseNodeVersion(target) === null) {
    throw new NodeRuntimeError('no-target', tr('install.node.err.noTarget', '找不到满足 Node 范围 {range} 的可下载版本（DSH {dsh}）', { range: target, dsh: '适配版本' }))
  }
  const asset = nodeAssetFor(target, platform, arch)
  if (asset === null) {
    throw new NodeRuntimeError(
      'unsupported-platform',
      tr('install.node.err.unsupported', '当前平台/架构不支持自动下载 Node.js：{platform}/{arch}', {
        platform,
        arch,
      }),
      `${platform}/${arch}`,
    )
  }
  const rootDir = opts.installRoot ?? defaultNodeRuntimeRoot()
  const onStep = opts.onStep ?? (() => undefined)
  const fetchText =
    opts.fetchText ?? ((url: string, timeoutMs?: number) => httpsGetText(url, timeoutMs ?? NODE_RUNTIME_TEXT_TIMEOUT_MS))
  const downloadFile =
    opts.downloadFile ??
    ((url: string, dest: string, onProgress?: (received: number, total: number) => void): Promise<number> =>
      httpsDownloadToFile(url, dest, onProgress))
  const extract =
    opts.extract ?? ((archive: string, destDir: string, kind: NodeArchiveKind): Promise<void> => extractNodeArchive(archive, destDir, kind, platform))
  const probeOpts = { probeNodeVersion: opts.probeNodeVersion, env: opts.env }

  mkdirSync(rootDir, { recursive: true })
  const nonce = `${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`
  const staging = join(rootDir, `.staging-${target}-${nonce}`)
  const archive = join(staging, asset.fileName)
  const extractDir = join(staging, 'extract')
  const finalDir = join(rootDir, `v${target}`)
  const attempts: string[] = []
  const recordAttempt = (line: string): void => {
    attempts.push(line)
    opts.onAttempt?.(line)
  }
  mkdirSync(staging, { recursive: true })

  try {
    // 1) SHA256 清单：先取清单再下载（拿不到就拒绝，绝不装未校验的包）
    onStep(tr('install.node.fetchingShasums', '正在获取 Node.js v{v} 的 SHA256 校验清单…', { v: target }), 8)
    let shasumsText = ''
    let shasumsErr = ''
    for (const url of nodeShasumsUrls(target)) {
      try {
        shasumsText = await fetchText(url, NODE_RUNTIME_TEXT_TIMEOUT_MS)
        if (shasumsText.trim() !== '') {
          shasumsErr = ''
          break
        }
        shasumsErr = `empty response (${hostOf(url)})`
      } catch (err) {
        shasumsErr = `${hostOf(url)}: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    if (shasumsText.trim() === '') {
      throw new NodeRuntimeError(
        'network',
        tr('install.node.err.shasumsUnavailable', '无法获取 SHA256 校验清单：{err}', { err: shasumsErr || '全部源不可用' }),
        shasumsErr,
      )
    }
    const expectedHash = parseShasums(shasumsText, asset.fileName)
    if (expectedHash === null) {
      throw new NodeRuntimeError(
        'checksum',
        tr('install.node.err.shasumsMissing', 'SHA256 校验清单中没有 {file}', { file: asset.fileName }),
        asset.fileName,
      )
    }

    // 2) 下载 + 校验（官方 → 镜像；校验失败也换源重试，全部失败再分类报错）
    let verified = false
    let sawChecksumMismatch = false
    let lastNetworkErr = ''
    let lastChecksumErr = ''
    let lastPct = -1
    for (const url of nodeDistUrls(target, asset.fileName)) {
      const host = hostOf(url)
      safeUnlink(archive)
      onStep(
        tr('install.node.downloading', '正在下载 Node.js v{v}（{file}，来源：{host}）…', {
          v: target,
          file: asset.fileName,
          host,
        }),
        8,
      )
      try {
        await downloadFile(url, archive, (received: number, total: number) => {
          const ratio = total > 0 ? Math.min(1, received / total) : 0
          const pct = 8 + Math.round(ratio * 12) // 8 → 20
          if (pct === lastPct) return
          lastPct = pct
          onStep(
            tr('install.node.downloadProgress', '正在下载 Node.js v{v}（{pct}%）…', {
              v: target,
              pct: String(pct),
            }),
            pct,
          )
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        recordAttempt(`${host}: 下载失败：${msg}`)
        lastNetworkErr = msg
        safeUnlink(archive)
        continue
      }
      onStep(tr('install.node.checksum', '正在校验 Node.js v{v} 安装包（SHA256）…', { v: target }), 21)
      let actualHash = ''
      try {
        actualHash = await sha256File(archive)
      } catch (err) {
        recordAttempt(`${host}: 读取下载包失败：${err instanceof Error ? err.message : String(err)}`)
        lastNetworkErr = err instanceof Error ? err.message : String(err)
        safeUnlink(archive)
        continue
      }
      if (actualHash !== expectedHash) {
        sawChecksumMismatch = true
        lastChecksumErr = `期望 ${expectedHash}，实际 ${actualHash}`
        recordAttempt(`${host}: SHA256 不匹配（${lastChecksumErr}）`)
        safeUnlink(archive)
        continue
      }
      recordAttempt(`${host}: SHA256 校验通过（${actualHash}）`)
      verified = true
      break
    }
    if (!verified) {
      if (sawChecksumMismatch) {
        throw new NodeRuntimeError(
          'checksum',
          tr('install.node.err.checksum', 'SHA256 校验失败（{file}）：{err}', {
            file: asset.fileName,
            err: lastChecksumErr,
          }),
          attempts.join('；'),
        )
      }
      throw new NodeRuntimeError(
        'network',
        tr('install.node.err.network', '下载失败（{file}）：{err}', {
          file: asset.fileName,
          err: lastNetworkErr || '全部源不可用',
        }),
        attempts.join('；'),
      )
    }

    // 3) 解压到 staging（只写安装根内的临时目录）
    onStep(tr('install.node.extracting', '正在解压 Node.js v{v}…', { v: target }), 22)
    try {
      mkdirSync(extractDir, { recursive: true })
      await extract(archive, extractDir, asset.kind)
    } catch (err) {
      throw new NodeRuntimeError(
        'extract',
        tr('install.node.err.extract', '解压失败（{file}）：{err}', {
          file: asset.fileName,
          err: err instanceof Error ? err.message : String(err),
        }),
        err instanceof Error ? err.message : String(err),
      )
    }
    const extractedDir = locateExtractedNodeDir(extractDir, asset, platform)
    if (extractedDir === null) {
      throw new NodeRuntimeError(
        'extract',
        tr('install.node.err.extract', '解压失败（{file}）：{err}', {
          file: asset.fileName,
          err: `解压后未找到 node-v${target} 目录`,
        }),
        'missing top-level node dir',
      )
    }
    const extractedExe = nodeExePath(extractedDir, platform)
    const extractedNpm = nodeNpmPath(extractedDir, platform)
    if (!existsSync(extractedNpm)) {
      throw new NodeRuntimeError(
        'install-failed',
        tr('install.node.err.npmMissing', '便携 Node 中未找到 npm：{path}', { path: extractedNpm }),
        extractedNpm,
      )
    }

    // 4) 解压后先校验版本，再换入最终目录（先验后换，失败不破坏已有安装）
    onStep(tr('install.node.verifying', '正在校验便携 Node.js v{v} 可执行文件…', { v: target }), 23)
    const extractedVersion = await probeVersion(extractedExe, probeOpts)
    if (extractedVersion === '' || compareNodeVersions(extractedVersion, target) !== 0) {
      throw new NodeRuntimeError(
        'version-mismatch',
        tr('install.node.err.versionMismatch', '便携 Node 版本不符：期望 {want}，实际 {got}（{exe}）', {
          want: target,
          got: extractedVersion === '' ? '无法读取' : extractedVersion,
          exe: extractedExe,
        }),
        `${extractedVersion || 'unreadable'} vs ${target}`,
      )
    }

    // 5) 换入最终目录（同名旧目录只在 staging 已完全验证后才删除）
    try {
      if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true })
      try {
        renameSync(extractedDir, finalDir)
      } catch {
        // 跨卷/被占用等：退回复制后再删 staging
        cpSync(extractedDir, finalDir, { recursive: true })
      }
    } catch (err) {
      throw new NodeRuntimeError(
        'install-failed',
        tr('install.node.err.install', '安装便携 Node 失败：{err}', { err: err instanceof Error ? err.message : String(err) }),
        err instanceof Error ? err.message : String(err),
      )
    }

    const finalExe = nodeExePath(finalDir, platform)
    if (!existsSync(finalExe)) {
      throw new NodeRuntimeError(
        'install-failed',
        tr('install.node.err.install', '安装便携 Node 失败：{err}', { err: `未找到 ${finalExe}` }),
        finalExe,
      )
    }
    const finalVersion = await probeVersion(finalExe, probeOpts)
    if (finalVersion === '' || compareNodeVersions(finalVersion, target) !== 0) {
      try {
        rmSync(finalDir, { recursive: true, force: true })
      } catch {
        // 清理失败不掩主错误
      }
      throw new NodeRuntimeError(
        'version-mismatch',
        tr('install.node.err.versionMismatch', '便携 Node 版本不符：期望 {want}，实际 {got}（{exe}）', {
          want: target,
          got: finalVersion === '' ? '无法读取' : finalVersion,
          exe: finalExe,
        }),
        `${finalVersion || 'unreadable'} vs ${target}`,
      )
    }
    onStep(tr('install.node.ready', '便携 Node.js v{v} 已就绪（{exe}）', { v: target, exe: finalExe }), 24)
    return {
      version: finalVersion,
      nodeExe: finalExe,
      binDir: nodeBinDir(finalDir, platform),
      npmExe: existsSync(nodeNpmPath(finalDir, platform)) ? nodeNpmPath(finalDir, platform) : '',
      managed: true,
      source: 'managed',
      range: '',
      dshVersion: '',
    }
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch {
      // staging 清理失败不影响结果（下次安装可覆盖）
    }
  }
}

function failureMessage(requirement: NodeRequirement, err: NodeRuntimeError): string {
  const body = tr('install.node.fail', 'Node.js 运行时准备失败：{err}', { err: err.message })
  const manual = tr(
    'install.node.manual',
    '可手动安装 Node.js（要求 {range}）：https://nodejs.org/en/download',
    { range: requirement.range },
  )
  return `${body}。${manual}`
}

/**
 * 确保有一个满足目标 DSH `engines.node` 的 Node 运行时：
 * 1. 已有便携 Node 满足（优先实测目标版本，其次最高版本）→ 复用；
 * 2. 本机 Node 满足（PATH/常见位置；Electron 的 process.execPath 不算）→ 使用本机；
 * 3. 否则选目标版本（实测表优先；表外范围查 index.json 选最高 LTS；离线回退表）→ 下载/校验/解压/验证。
 * 绝不静默用不满足范围的 Node：找不到可用版本、下载/校验/解压/版本核对任一步失败都返回 ok=false。
 */
export async function ensureNodeRuntime(opts: NodeRuntimeOptions = {}): Promise<EnsureNodeResult> {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const rootDir = opts.installRoot ?? defaultNodeRuntimeRoot(opts.homeDir ?? homedir())
  const onStep = opts.onStep ?? (() => undefined)
  const requirement = resolveRequirement(opts)
  const targetHint = String(opts.targetVersion ?? testedTargetForRange(requirement.range)?.target ?? '')
    .trim()
    .replace(/^v/, '')
  const deps: RuntimeDeps = {
    probeNodeVersion: opts.probeNodeVersion,
    findLocalNodes: opts.findLocalNodes,
    env: opts.env,
    platform,
  }
  const attempts: string[] = []
  const fail = (err: NodeRuntimeError, attempts?: string[]): EnsureNodeResult => ({
    ok: false,
    message: failureMessage(requirement, err),
    requirement,
    errorCode: err.code,
    error: err.message,
    ...(attempts !== undefined && attempts.length > 0 ? { attempts } : {}),
  })
  try {
    if (opts.forceDownload !== true) {
      const managed = await findManagedRuntime(rootDir, requirement, deps, targetHint)
      if (managed !== null) {
        const message = tr('install.node.reusing', '复用便携 Node.js v{v}（{dir}）', {
          v: managed.version,
          dir: managed.nodeExe,
        })
        onStep(message, 12)
        return { ok: true, runtime: managed, message, action: 'reused-managed', requirement, targetVersion: managed.version }
      }
      const local = await findLocalRuntime(requirement, deps)
      if (local !== null) {
        const message = tr('install.node.usingLocal', '使用本机 Node.js v{v}（满足 DSH {dsh} 的 Node 范围 {range}）', {
          v: local.version,
          dsh: requirement.dshVersion || '适配版本',
          range: requirement.range,
        })
        onStep(message, 12)
        return { ok: true, runtime: local, message, action: 'used-local', requirement, targetVersion: local.version }
      }
    }
    if (opts.offline === true) {
      throw new NodeRuntimeError(
        'network',
        tr('install.node.err.offline', '离线模式下没有可复用的 Node.js 运行时；请联网后重试，或手动安装满足 {range} 的 Node.js', {
          range: requirement.range,
        }),
      )
    }
    const fetchText =
      opts.fetchText ?? ((url: string, timeoutMs?: number) => httpsGetText(url, timeoutMs ?? NODE_RUNTIME_TEXT_TIMEOUT_MS))
    const selection = await chooseDownloadTarget(requirement, opts, fetchText, onStep)
    const runtime = await installNodeRuntime(selection.version, {
      installRoot: rootDir,
      platform,
      arch,
      onStep,
      onAttempt: (line) => {
        attempts.push(line)
        opts.onAttempt?.(line)
      },
      fetchText: opts.fetchText,
      downloadFile: opts.downloadFile,
      extract: opts.extract,
      probeNodeVersion: opts.probeNodeVersion,
      env: opts.env,
    })
    runtime.range = requirement.range
    runtime.dshVersion = requirement.dshVersion
    const message = tr('install.node.ready', '便携 Node.js v{v} 已就绪（{exe}）', {
      v: runtime.version,
      exe: runtime.nodeExe,
    })
    return {
      ok: true,
      runtime,
      message,
      action: 'downloaded',
      requirement,
      targetVersion: selection.version,
      ...(attempts.length > 0 ? { attempts } : {}),
    }
  } catch (err) {
    if (err instanceof NodeRuntimeError) {
      return fail(err, attempts.length > 0 ? attempts : err.code === 'network' || err.code === 'checksum' ? [err.message] : undefined)
    }
    const e = err instanceof Error ? err : new Error(String(err))
    return fail(new NodeRuntimeError('install-failed', e.message, e.message))
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
