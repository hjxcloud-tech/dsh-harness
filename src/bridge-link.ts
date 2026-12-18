/**
 * 桥接包链接对账与自愈（v3.3.6）。
 *
 * 唯一规范包是 `profiles/<profile>/dsh-obsidian-bridge`；`profiles/<profile>/node_modules/dsh-obsidian-bridge`
 * 只是可重建的投影（Windows junction / POSIX 目录符号链接）。本模块负责在不删除用户文件的前提下：
 * - 识别健康链接、缺失链接、指向规范目录的断链；
 * - 保守确认「同名实体目录是否为本插件旧副本」（清单 name/private 匹配且仅含插件生成文件白名单）；
 * - 把确认的自有旧副本用同卷 rename 整体移入隔离目录，再重建链接；
 * - 对外链、未知占用或权限/IO 失败返回结构化结果（阶段 + 实际系统码），不静默移动或删除。
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path/process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** 桥接包目录名与包名（与 bridge.ts 导出的 BRIDGE_PACKAGE_NAME 一致；脚本会按源码字面量读取）。 */
const BRIDGE_PACKAGE_NAME = 'dsh-obsidian-bridge'

/** 隔离目录名：位于 DSH_HOME 同级（实际路径＝home 父目录/.dsh-bridge-quarantine/profile/timestamp/包名）。 */
export const BRIDGE_QUARANTINE_DIRNAME = '.dsh-bridge-quarantine'

/** 本插件会写进桥接包目录的文件名白名单（含旧版运行期状态文件与 .bak-local 备份；版本身份不要求一致）。 */
const OWNED_BRIDGE_FILES = new Set([
  'package.json',
  'index.mjs',
  'client.js',
  'package.json.bak-local',
  'index.mjs.bak-local',
  'client.js.bak-local',
  'active-file.json',
  'inject-ledger.json',
  'inject-log.jsonl',
])

/** 链接路径的当前形态（只读检查结论；健康与否以真实解析结果为准，不只看 isSymbolicLink）。 */
export type BridgeLinkState = 'healthy' | 'absent' | 'legacy-copy' | 'broken-own-link' | 'foreign-link' | 'occupied' | 'error'

/** 结构化原因类别：区分占用、外链、断链、权限与一般 IO。 */
export type BridgeLinkReason = 'occupied' | 'foreign-link' | 'broken-link' | 'permission' | 'io'

/** 失败发生在哪个阶段（保留给设置页展示与测试断言）。 */
export type BridgeLinkStage = 'inspect' | 'quarantine' | 'remove-link' | 'create-link' | 'verify'

export interface BridgeLinkInspection {
  state: BridgeLinkState
  /** 只有健康解析到规范包目录的链接才为 true。 */
  packageMode: boolean
  detail: string
  conflictPath: string
  reason?: BridgeLinkReason
  stage?: BridgeLinkStage
  code?: string
}

export type BridgeLinkResult =
  | {
    status: 'ready' | 'created' | 'healed'
    packageDir: string
    linkPath: string
    healed: boolean
    backupPath?: string
    from?: BridgeLinkState
  }
  | {
    status: 'failed'
    packageDir: string
    linkPath: string
    reason: BridgeLinkReason
    stage: BridgeLinkStage
    code: string
    detail: string
    conflictPath: string
    backupPath?: string
    from?: BridgeLinkState
  }

export interface BridgeLinkOptions {
  /** 生效的 DSH_HOME；缺省从标准 profile 路径推导。 */
  home?: string
  /** profile 名；缺省从标准路径推导。 */
  profile?: string
  /** 测试或显式隔离场景可覆盖隔离根目录；生产缺省为 `dirname(home)/.dsh-bridge-quarantine`。 */
  quarantineRoot?: string
  /** 固定时间戳（测试用）。 */
  now?: Date
  /** 仅显式「修复桥接链接」确认后传入 true：允许把未知占用或外链整体搬入隔离目录后重建。 */
  allowQuarantineUnknown?: boolean
}

interface LegacyProbe {
  owned: boolean
  detail: string
  reason?: BridgeLinkReason
  stage?: BridgeLinkStage
  code?: string
}

function errorCode(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string' && code !== '') return code
  }
  return 'UNKNOWN'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function classifyFsReason(code: string): BridgeLinkReason {
  return code === 'EPERM' || code === 'EACCES' || code === 'EROFS' ? 'permission' : 'io'
}

/** 可比对的绝对路径：支持相对符号链接目标、Windows 扩展前缀，并尽量解析真实路径（失效路径回退字面量）。 */
function comparablePath(p: string, base?: string): string {
  let s = p
  if (s.startsWith('\\\\?\\UNC\\')) s = `\\\\${s.slice(8)}`
  else if (s.startsWith('\\\\?\\')) s = s.slice(4)
  let abs = isAbsolute(s) ? s : base !== undefined ? resolve(base, s) : resolve(s)
  try {
    abs = realpathSync(abs)
  } catch {
    // 断链目标可能不存在：按解析后的字面路径比较
  }
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function ownFileError(code: string, stage: BridgeLinkStage, detail: string): LegacyProbe {
  return { owned: false, detail, reason: classifyFsReason(code), stage, code }
}

/** 保守确认实体目录是否为本插件旧副本（清单身份匹配 + 仅白名单文件；不进入子目录、不跟随链接）。 */
function probeLegacyBridgeCopy(dir: string): LegacyProbe {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    const code = errorCode(err)
    return ownFileError(code, 'inspect', `无法读取同名目录：${errorMessage(err)}`)
  }
  for (const name of names) {
    const p = join(dir, name)
    let st
    try {
      st = lstatSync(p)
    } catch (err) {
      const code = errorCode(err)
      return ownFileError(code, 'inspect', `无法检查目录内条目 ${name}：${errorMessage(err)}`)
    }
    if (st.isSymbolicLink()) return { owned: false, detail: `同名目录内含符号链接：${name}` }
    if (st.isDirectory()) return { owned: false, detail: `同名目录内含子目录：${name}` }
    if (!st.isFile()) return { owned: false, detail: `同名目录内含非普通文件：${name}` }
    if (!OWNED_BRIDGE_FILES.has(name)) return { owned: false, detail: `同名目录内含非本插件文件：${name}` }
  }
  const manifestPath = join(dir, 'package.json')
  let manifestStat
  try {
    manifestStat = lstatSync(manifestPath)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT') return { owned: false, detail: '同名目录缺少 package.json' }
    return ownFileError(code, 'inspect', `无法检查 package.json：${errorMessage(err)}`)
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) return { owned: false, detail: 'package.json 不是普通文件' }
  let raw: string
  try {
    raw = readFileSync(manifestPath, 'utf8')
  } catch (err) {
    const code = errorCode(err)
    return ownFileError(code, 'inspect', `无法读取 package.json：${errorMessage(err)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { owned: false, detail: 'package.json 不是有效 JSON' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { owned: false, detail: 'package.json 不是对象' }
  }
  const record = parsed as Record<string, unknown>
  if (record.name !== BRIDGE_PACKAGE_NAME || record.private !== true) {
    return { owned: false, detail: 'package.json 的 name/private 不匹配桥接包身份' }
  }
  return { owned: true, detail: '确认是本插件旧桥接副本（清单身份与文件白名单均匹配）' }
}

/** 兼容导出：是否为可自动隔离的本插件旧实体副本。 */
export function isOwnedLegacyBridgeCopy(dir: string): boolean {
  return probeLegacyBridgeCopy(dir).owned
}

/** 只读检查链接路径（不移动、不删除、不创建）。 */
export function inspectBridgeLink(packageDir: string, linkPath: string): BridgeLinkInspection {
  let st
  try {
    st = lstatSync(linkPath)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT') {
      return { state: 'absent', packageMode: false, detail: '链接路径不存在', conflictPath: linkPath }
    }
    return {
      state: 'error',
      packageMode: false,
      detail: `无法检查链接路径：${errorMessage(err)}`,
      conflictPath: linkPath,
      reason: classifyFsReason(code),
      stage: 'inspect',
      code,
    }
  }
  if (st.isSymbolicLink()) {
    try {
      const realLink = realpathSync(linkPath)
      let realPkg = ''
      try {
        realPkg = realpathSync(packageDir)
      } catch {
        // 规范目录缺失时继续按链接目标字面量判断
      }
      if (realPkg !== '' && comparablePath(realLink) === comparablePath(realPkg)) {
        return { state: 'healthy', packageMode: true, detail: '链接解析到规范桥接包目录', conflictPath: linkPath }
      }
      let rawTarget = ''
      try {
        rawTarget = readlinkSync(linkPath)
      } catch {
        rawTarget = '(未知目标)'
      }
      return {
        state: 'foreign-link',
        packageMode: false,
        detail: `现有链接指向其它位置：${rawTarget}`,
        conflictPath: linkPath,
        reason: 'foreign-link',
        stage: 'inspect',
        code: 'FOREIGN_LINK',
      }
    } catch (err) {
      const code = errorCode(err)
      if (code === 'ENOENT' || code === 'ELOOP') {
        let rawTarget = ''
        try {
          rawTarget = readlinkSync(linkPath)
        } catch (readErr) {
          const readCode = errorCode(readErr)
          return {
            state: 'error',
            packageMode: false,
            detail: `无法读取链接目标：${errorMessage(readErr)}`,
            conflictPath: linkPath,
            reason: classifyFsReason(readCode),
            stage: 'inspect',
            code: readCode,
          }
        }
        if (comparablePath(rawTarget, dirname(linkPath)) === comparablePath(packageDir)) {
          return {
            state: 'broken-own-link',
            packageMode: false,
            detail: `链接目标指向规范包目录但当前不可解析：${rawTarget}`,
            conflictPath: linkPath,
          }
        }
        return {
          state: 'foreign-link',
          packageMode: false,
          detail: `断链指向其它位置：${rawTarget}`,
          conflictPath: linkPath,
          reason: 'foreign-link',
          stage: 'inspect',
          code: 'FOREIGN_LINK',
        }
      }
      return {
        state: 'error',
        packageMode: false,
        detail: `无法解析链接：${errorMessage(err)}`,
        conflictPath: linkPath,
        reason: classifyFsReason(code),
        stage: 'inspect',
        code,
      }
    }
  }
  if (st.isDirectory()) {
    const probe = probeLegacyBridgeCopy(linkPath)
    if (probe.owned) {
      return { state: 'legacy-copy', packageMode: false, detail: probe.detail, conflictPath: linkPath }
    }
    if (probe.reason !== undefined) {
      return {
        state: 'error',
        packageMode: false,
        detail: probe.detail,
        conflictPath: linkPath,
        reason: probe.reason,
        stage: probe.stage ?? 'inspect',
        code: probe.code ?? 'UNKNOWN',
      }
    }
    return {
      state: 'occupied',
      packageMode: false,
      detail: probe.detail,
      conflictPath: linkPath,
      reason: 'occupied',
      stage: 'inspect',
      code: 'OCCUPIED',
    }
  }
  return {
    state: 'occupied',
    packageMode: false,
    detail: '链接位置被非同名的普通文件或其它条目占用',
    conflictPath: linkPath,
    reason: 'occupied',
    stage: 'inspect',
    code: 'OCCUPIED',
  }
}

interface DerivedLayout {
  home: string
  profile: string
}

/** 从标准路径 `<home>/profiles/<profile>/node_modules/<包名>` 反推 home/profile。 */
function deriveLayout(linkPath: string): DerivedLayout {
  const profileDir = dirname(dirname(resolve(linkPath)))
  const profile = basename(profileDir)
  const home = dirname(dirname(profileDir))
  return { home, profile: profile === '' ? 'web' : profile }
}

function formatStamp(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

function uniquePath(desired: string): string {
  if (!lstatExists(desired)) return desired
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${desired}-${String(i)}`
    if (!lstatExists(candidate)) return candidate
  }
  return `${desired}-${String(Date.now())}`
}

function fail(
  packageDir: string,
  linkPath: string,
  reason: BridgeLinkReason,
  stage: BridgeLinkStage,
  code: string,
  detail: string,
  extra: { backupPath?: string; from?: BridgeLinkState } = {},
): BridgeLinkResult {
  return {
    status: 'failed',
    packageDir,
    linkPath,
    reason,
    stage,
    code,
    detail,
    conflictPath: linkPath,
    ...(extra.backupPath !== undefined ? { backupPath: extra.backupPath } : {}),
    ...(extra.from !== undefined ? { from: extra.from } : {}),
  }
}

function createLink(packageDir: string, linkPath: string): BridgeLinkResult {
  try {
    mkdirSync(packageDir, { recursive: true })
    mkdirSync(dirname(linkPath), { recursive: true })
    symlinkSync(resolve(packageDir), linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    const st = lstatSync(linkPath)
    if (!(st.isSymbolicLink() || st.isDirectory())) {
      return fail(packageDir, linkPath, 'io', 'verify', 'VERIFY_FAILED', '创建后的链接形态不符合预期')
    }
    if (comparablePath(realpathSync(linkPath)) !== comparablePath(realpathSync(packageDir))) {
      return fail(packageDir, linkPath, 'io', 'verify', 'VERIFY_FAILED', '创建后的链接未解析到规范桥接包目录')
    }
    return { status: 'created', packageDir, linkPath, healed: false }
  } catch (err) {
    const code = errorCode(err)
    return fail(packageDir, linkPath, classifyFsReason(code), 'create-link', code, errorMessage(err))
  }
}

/**
 * 统一对账链接：健康复用 → 缺失创建 → 自有断链重建 → 自有旧副本同卷隔离后重建。
 * 外链/未知占用默认不移动并返回结构化失败；只有显式修复允许 `allowQuarantineUnknown` 整体搬移。
 */
export function reconcileBridgeLink(packageDir: string, linkPath: string, opts: BridgeLinkOptions = {}): BridgeLinkResult {
  const before = inspectBridgeLink(packageDir, linkPath)
  if (before.state === 'healthy') {
    return { status: 'ready', packageDir, linkPath, healed: false, from: before.state }
  }
  if (before.state === 'error') {
    return fail(
      packageDir,
      linkPath,
      before.reason ?? classifyFsReason(before.code ?? 'UNKNOWN'),
      before.stage ?? 'inspect',
      before.code ?? 'UNKNOWN',
      before.detail,
      { from: before.state },
    )
  }
  if (before.state === 'absent') {
    const created = createLink(packageDir, linkPath)
    if (created.status === 'failed') return { ...created, from: before.state }
    return { ...created, from: before.state }
  }
  if (before.state === 'broken-own-link') {
    try {
      rmSync(linkPath, { recursive: true, force: true })
    } catch (err) {
      const code = errorCode(err)
      return fail(packageDir, linkPath, classifyFsReason(code), 'remove-link', code, errorMessage(err), { from: before.state })
    }
    const created = createLink(packageDir, linkPath)
    if (created.status === 'failed') return { ...created, from: before.state }
    return { status: 'healed', packageDir, linkPath, healed: true, from: before.state }
  }
  const canQuarantine =
    before.state === 'legacy-copy' ||
    (opts.allowQuarantineUnknown === true && (before.state === 'occupied' || before.state === 'foreign-link'))
  if (!canQuarantine) {
    if (before.state === 'foreign-link') {
      return fail(packageDir, linkPath, 'foreign-link', 'inspect', 'FOREIGN_LINK', before.detail, { from: before.state })
    }
    if (before.state === 'occupied') {
      return fail(packageDir, linkPath, 'occupied', 'inspect', 'OCCUPIED', before.detail, { from: before.state })
    }
    return fail(packageDir, linkPath, 'occupied', 'inspect', 'UNEXPECTED_ENTRY', before.detail, { from: before.state })
  }

  const derived = deriveLayout(linkPath)
  const home = resolve(opts.home ?? derived.home)
  const rawProfile = opts.profile ?? derived.profile
  const safeProfile = (rawProfile === '' ? 'web' : rawProfile).replace(/[\\/:*?"<>|]/g, '_')
  const quarantineRoot = opts.quarantineRoot !== undefined
    ? resolve(opts.quarantineRoot)
    : join(dirname(home), BRIDGE_QUARANTINE_DIRNAME)
  const stampDir = join(quarantineRoot, safeProfile, formatStamp(opts.now ?? new Date()))
  const backupPath = uniquePath(join(stampDir, BRIDGE_PACKAGE_NAME))
  try {
    mkdirSync(dirname(backupPath), { recursive: true })
    renameSync(linkPath, backupPath)
  } catch (err) {
    const code = errorCode(err)
    return fail(packageDir, linkPath, classifyFsReason(code), 'quarantine', code, errorMessage(err), { from: before.state })
  }
  const created = createLink(packageDir, linkPath)
  if (created.status === 'failed') return { ...created, backupPath, from: before.state }
  return { status: 'healed', packageDir, linkPath, healed: true, backupPath, from: before.state }
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
