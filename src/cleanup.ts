/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path/child_process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { existsSync, readFileSync, readdirSync, statSync, type Dirent, type Stats } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { hasBin as hasBinInEnv, refreshedEnv } from './exec-env'
import { t } from './i18n'
import { resolveExec } from './win-exec'

/**
 * DSH 数据备份 / 卸载重装（v2.2.0 起；v2.9.8 改为「全量单一备份」；v3.2.0 增加「手动持久备份」）。
 *
 * 数据布局（~/.dsh）：
 * - 备份 + 保留：sessions/（聊天记录）、attachments/（附件）、skills/（注册技能）、
 *   profiles/（插件注册与运行物：cordis.patch.yml、package.json、node_modules、桥接、.plugin-manager）、
 *   plugins/（旧布局插件目录）、storages/（插件设置与工作区状态）、
 *   .credentials.yaml（API 凭据）、settings.yaml（模型/Provider 配置）、.env（环境变量）；
 * - 删除（崩溃源/可再生成）：profiles/、plugins/、storages/、cache/、logs/、doctor/、llm-deepseek/，
 *   以及全局 CLI 包 @deepseek-ai/dsh（重启后由重装流程写回）。
 *
 * 两条硬约束（2026-11-16 真机事故：更新后插件全丢、聊天记录看似消失）：
 * 1. **只保留最新一份备份**：每次备份成功后轮换掉同目录下的旧备份（只删本插件写的、命名匹配的目录）；
 *    v3.2.0 起例外：**手动备份（`<home>-backup-manual-<时间戳>`，manifest 带 `kind:'manual'` /
 *    `protected:true`）永不参与轮换、永不被自动覆盖**——用户点「一键备份」得到的存档必须一直在；
 * 2. **符号链接不能靠 fs.cp**：Windows junction 在 fs.cp 下会 EPERM（实测），故自己走树、
 *    把链接记进 manifest.json 的 links，恢复时按原 target 重建（失败只记录，不中断）。
 */

/** 备份（并在卸载重装时保留）的 ~/.dsh 顶层条目。 */
export const CLEANUP_KEEP_ITEMS = [
  'sessions', // 聊天记录
  'attachments', // 附件
  'skills', // 注册技能
  'profiles', // 插件注册与运行物（含 node_modules、桥接、.plugin-manager）
  'plugins', // 旧布局插件目录（存在才备份）
  'storages', // 插件设置与工作区状态
  '.credentials.yaml', // API 凭据
  'settings.yaml', // 模型/Provider 设置
  '.env', // 环境变量（代理、作者名等）
  '.anonymous-user-id', // 匿名用户标识（存在才备份）
] as const

/** 删除（卸载）的 ~/.dsh 顶层目录白名单（崩溃源/可再生成）。 */
export const CLEANUP_WIPE_DIRS = ['profiles', 'plugins', 'storages', 'cache', 'logs', 'doctor', 'llm-deepseek'] as const

/** 恢复策略：备份侧覆盖目标（还原插件注册与运行物；新 DSH 生成的骨架不保留）。 */
const RESTORE_OVERWRITE_ITEMS: readonly string[] = ['skills', 'profiles', 'plugins', 'storages']

/** 备份清单文件名。 */
export const CLEANUP_MANIFEST = 'manifest.json'

/** 备份里跳过的符号链接（junction 等）：记录原 target，恢复时重建。 */
export interface CleanupBackupLink {
  /** 相对备份根目录的路径（以 / 分隔）。 */
  rel: string
  /** 记录时的目标路径（绝对路径；恢复时按原样重建）。 */
  target: string
  type: 'dir' | 'file'
}

export interface CleanupBackupManifest {
  /** 本插件写的备份标记；旧版备份没有 tool/kind（仍按 dshHome 识别为自家备份）。 */
  tool?: 'dsh-harness'
  kind?: CleanupBackupKind
  /** 手动备份受保护标记：自动轮换永不删除 protected/manual 备份（v3.2.0）。 */
  protected?: boolean
  /** 创建时间 ISO 字符串（v3.2.0 起写入；与 timestamp 相同，保留旧字段兼容）。 */
  createdAt?: string
  timestamp: string
  dshHome: string
  items: Array<{ name: string; kind: 'dir' | 'file'; files: number; bytes: number }>
  totalFiles: number
  totalBytes: number
  links?: CleanupBackupLink[]
}

/** 备份类型：full＝卸载重装前；pre-upgrade＝升级前（自动轮换）；manual＝用户手动持久备份（不轮换）。 */
export type CleanupBackupKind = 'full' | 'pre-upgrade' | 'manual'

export interface BackupResult {
  backupDir: string
  totalFiles: number
  totalBytes: number
  items: CleanupBackupManifest['items']
  /** 本次备份后轮换掉的旧备份目录（绝对路径）。 */
  pruned: string[]
  /** 记录在 manifest 里的符号链接数。 */
  links: number
  kind: CleanupBackupKind
  /** 是否受保护（手动备份恒为 true；自动备份为 false）。 */
  protected: boolean
  /** 创建时间 ISO（与 manifest.createdAt 相同）。 */
  createdAt: string
}

/** 手动持久备份选项。 */
export interface ManualBackupOptions {
  /** 指定备份目录；若已存在，自动追加 `-2`/`-3`… 保证不覆盖任何已有备份。 */
  backupDir?: string
  now?: Date
  /**
   * 复制前回调（例如由调用方先停掉 DSH 服务，拿一份一致快照）。
   * 本函数不负责重启服务；复制期间 DSH 仍在写会话时，快照可能包含写到一半的文件（修复流程会再预检）。
   */
  beforeBackup?: () => Promise<void> | void
}

/** 备份目录元信息（`listDshBackups` 用；供「从最近备份恢复」与 UI 展示）。 */
export interface BackupDirInfo {
  dir: string
  name: string
  kind: CleanupBackupKind | 'legacy'
  protected: boolean
  /** 可排序的时间（manifest.createdAt / timestamp / 旧版目录名时间戳）。 */
  createdAt: string
  manifest: CleanupBackupManifest | null
  /** 可用于配置恢复（manifest 可读，或手动复制备份含 profiles；旧版 sessions-only 为 false）。 */
  valid: boolean
}

export interface RestoreResult {
  restored: Array<{ name: string; kind: 'dir' | 'file'; files: number; overwritten: boolean }>
  linksRestored: number
  linksFailed: string[]
}

interface RunResult {
  ok: boolean
  out: string
  err: string
}

/** 复制树的结果（文件数/字节数/符号链接清单）。 */
interface CopyOutcome {
  files: number
  bytes: number
  links: CleanupBackupLink[]
}

function run(exec: typeof execFile, command: string, args: string[], timeoutMs: number): Promise<RunResult> {
  // Windows 下 npm 系命令是 .cmd shim，execFile 无法直接启动（ENOENT）→ 经 cmd.exe 包装
  const resolved = resolveExec(process.platform, command, args)
  return new Promise((resolvePromise) => {
    // v2.8.11：合并 PATH（`npm uninstall -g` 在 macOS GUI 下找不到 npm 与其内部的 node）
    exec(resolved.command, resolved.args, { timeout: timeoutMs, windowsHide: true, env: refreshedEnv() }, (err: Error | null, stdout: string, stderr: string) => {
      if (err) {
        resolvePromise({ ok: false, out: String(stdout ?? '').trim(), err: String(stderr ?? '').trim() })
      } else {
        resolvePromise({ ok: true, out: String(stdout ?? '').trim(), err: '' })
      }
    })
  })
}

/** 检测某命令是否可用（which/where）。v2.8.11：改走合并 PATH。 */
function hasBin(name: string): boolean {
  return hasBinInEnv(name)
}

/** 默认备份目录：DSH home 旁 `~/.dsh-backup-<yyyyMMdd-HHmmss>/`（不进 vault、同盘）。 */
export function defaultCleanupBackupDir(home: string): string {
  return join(dirname(home), `${basename(home)}-backup-${backupTimestamp()}`)
}

/**
 * 手动持久备份目录：DSH home 旁 `~/.dsh-backup-manual-<yyyyMMdd-HHmmss>/`。
 * 与自动备份（`-backup-<时间戳>`）刻意分开命名：自动轮换只匹配 `-backup-<时间戳>`，
 * 手动备份永远不会被轮换；同一秒重复点击由 {@link backupManualDshData} 追加 `-2`/`-3`… 去重。
 */
export function defaultManualBackupDir(home: string, now: Date = new Date()): string {
  return join(dirname(home), `${basename(home)}-backup-manual-${backupTimestamp(now)}`)
}

/** 人类可读字节数（i18n 展示用）。 */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB'
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
  return `${String(n)} B`
}

/** 备份时间戳 `yyyyMMdd-HHmmss`（目录名用，可读且可排序）。 */
export function backupTimestamp(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  )
}

/**
 * 统计会话日志文件数（`<home>/sessions/**\/session.jsonl.zstd`）。
 * 用于升级后预检：把「磁盘上的会话数」与「新版能列出的会话数」对照，
 * 暴露会话格式漂移导致整段历史不可读的情况（见 2026-09-10 诊断报告）。
 */
export function countSessionLogs(home: string): number {
  const root = join(home, 'sessions')
  let count = 0
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name === 'session.jsonl.zstd' || /^session\.jsonl(\.zstd)?$/.test(entry.name)) count += 1
    }
  }
  walk(root)
  return count
}

/** 链接目标按「链接所在目录」解析成绝对路径（绝对 target 原样返回）。 */
function absoluteLinkTarget(linkPath: string, target: string): string {
  return resolve(dirname(linkPath), target)
}

/** 判断链接指向目录还是文件（目标不可达时按文件处理，至少能重建出来）。 */
async function linkTargetType(linkPath: string, target: string): Promise<'dir' | 'file'> {
  try {
    const st = await stat(absoluteLinkTarget(linkPath, target))
    return st.isDirectory() ? 'dir' : 'file'
  } catch {
    return 'file'
  }
}

/**
 * 逐文件复制目录树，返回文件数/字节数，并把**符号链接（含 Windows junction）单独收集**。
 * 为什么不用 `fs.cp`：Windows 上重建 junction 需要 `symlink(..., 'junction')`，`fs.cp` 走普通
 * symlink 会 EPERM（本机实测），整份备份因此失败——而备份失败会中止升级。
 * @param overwrite false 时只补缺失文件（合并恢复用）
 */
async function copyTreeSafe(src: string, dst: string, overwrite: boolean): Promise<CopyOutcome> {
  const out: CopyOutcome = { files: 0, bytes: 0, links: [] }
  const walk = async (s: string, d: string, rel: string): Promise<void> => {
    await mkdir(d, { recursive: true })
    let entries: Dirent[]
    try {
      entries = await readdir(s, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const sp = join(s, entry.name)
      const dp = join(d, entry.name)
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      let st: Stats
      try {
        st = await lstat(sp)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        const target = await readlink(sp).catch(() => '')
        if (target !== '') {
          out.links.push({ rel: childRel, target: absoluteLinkTarget(sp, target), type: await linkTargetType(sp, target) })
        }
        continue
      }
      if (st.isDirectory()) {
        await walk(sp, dp, childRel)
        continue
      }
      if (!overwrite && existsSync(dp)) continue
      await copyFile(sp, dp)
      out.files += 1
      out.bytes += st.size
    }
  }
  await walk(src, dst, '')
  return out
}

/** 重建备份里记录的符号链接（已存在的不覆盖）。 */
async function restoreLinks(home: string, links: readonly CleanupBackupLink[]): Promise<{ ok: number; failed: string[] }> {
  let ok = 0
  const failed: string[] = []
  for (const link of links) {
    const dest = join(home, ...link.rel.split('/'))
    try {
      if (existsSync(dest)) {
        ok += 1
        continue
      }
      await mkdir(dirname(dest), { recursive: true })
      // Windows 目录链接必须用 'junction'（普通 symlink 需要管理员/开发者模式）
      const type = link.type === 'dir' && process.platform === 'win32' ? 'junction' : link.type
      await symlink(link.target, dest, type)
      ok += 1
    } catch {
      failed.push(link.rel)
    }
  }
  return { ok, failed }
}

/**
 * 判定某目录是否是本插件的备份（轮换只删自家产物）：
 * - 有 manifest.json 且含 `dshHome`（本插件写的；旧版也有这个字段）；
 * - 或旧版「升级前备份」形态：目录下只有 `sessions/` 或 `sessions-<yyyyMMdd-HHmmss>/`。
 */
async function isOwnBackup(dir: string): Promise<boolean> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return false
  }
  if (entries.some((e) => e.isFile() && e.name === CLEANUP_MANIFEST)) {
    const manifest = readCleanupManifest(dir)
    if (manifest !== null && typeof manifest.dshHome === 'string' && manifest.dshHome !== '') return true
  }
  return (
    entries.length > 0 &&
    entries.every((e) => e.isDirectory() && (e.name === 'sessions' || /^sessions-\d{8}-\d{6}$/.test(e.name)))
  )
}

/**
 * v3.4.2：目录是否是 DSH 数据目录（含任一强数据条目）。
 * 手动复制备份常把原 `.dsh` 整个搬走（`D:\dsh-backup-...\.dsh`）或改名为 `dsh`（冻结包）；
 * 这里只认顶层保留条目，不做深搜。
 */
function looksLikeDshDataDir(dir: string): boolean {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  const strong = ['sessions', 'profiles', 'storages', 'settings.yaml', '.credentials.yaml', 'skills', 'attachments']
  return names.some((name) => strong.includes(name))
}

/**
 * v3.4.2：解析备份的数据根（实际 DSH 数据所在目录）。
 * - 插件写出的备份：数据直接在备份目录下；
 * - 手动复制的备份：数据在 <备份目录> 本身，或 <备份目录>/.dsh 、<备份目录>/dsh；
 * - 无法识别返回 null。
 */
export function resolveBackupDataDir(dir: string): string | null {
  const root = resolve(dir)
  try {
    if (!statSync(root).isDirectory()) return null
  } catch {
    return null
  }
  if (looksLikeDshDataDir(root)) return root
  for (const sub of ['.dsh', 'dsh']) {
    const nested = join(root, sub)
    try {
      if (statSync(nested).isDirectory() && looksLikeDshDataDir(nested)) return nested
    } catch {
      // 子目录不存在或不可读：继续尝试下一个
    }
  }
  return null
}

/**
 * v3.4.2：自动发现备份的扫描根——DSH home 的同父目录、用户主目录、各盘根（只扫一层子目录）。
 * Windows 盘根（如 D:\）正是用户手动备份（dsh-backup-… / dsh-freeze-…）常放的位置。
 */
export function defaultBackupScanRoots(home: string, platform: string = process.platform): string[] {
  const roots: string[] = []
  const key = (p: string): string => (platform === 'win32' ? p.toLowerCase() : p)
  const add = (p: string): void => {
    if (p === '') return
    const r = resolve(p)
    if (!roots.some((x) => key(x) === key(r))) roots.push(r)
  }
  add(dirname(resolve(home)))
  try {
    add(homedir())
  } catch {
    // 取不到用户主目录时忽略
  }
  if (platform === 'win32') {
    for (let i = 0; i < 26; i += 1) {
      const drive = `${String.fromCharCode(65 + i)}:\\`
      try {
        if (existsSync(drive)) add(drive)
      } catch {
        // 不可访问的盘符跳过
      }
    }
  } else {
    add('/')
  }
  return roots
}

/** 自动备份目录名后缀：`<home 名>-backup-<yyyyMMdd-HHmmss>`。 */
const BACKUP_SUFFIX_RE = /^\d{8}-\d{6}$/

/** 手动备份目录名中段：`<home 名>-backup-manual-<yyyyMMdd-HHmmss>[-N]`。 */
const MANUAL_BACKUP_MARK = '-backup-manual-'
/** 手动备份时间戳后缀（同秒重复时追加 `-2`/`-3`…）。 */
const MANUAL_SUFFIX_RE = /^\d{8}-\d{6}(?:-\d+)?$/

/**
 * 是否受保护备份（手动备份）：manifest 标了 `protected:true` 或 `kind:'manual'`，
 * 或目录名带 `-backup-manual-`。轮换（{@link pruneOldBackups}）遇到即跳过。
 */
export function isProtectedBackup(dir: string): boolean {
  if (basename(resolve(dir)).includes(MANUAL_BACKUP_MARK)) return true
  const manifest = readCleanupManifest(dir)
  return manifest?.protected === true || manifest?.kind === 'manual'
}

/**
 * 轮换：删掉 DSH home 同级的旧备份目录，**只保留本次这一份**（用户定案：只最新备份覆盖旧备份）。
 * 安全边界：只认 `<home 名>-backup-<时间戳>` 命名的同父目录，且必须是本插件写的备份
 * （见 {@link isOwnBackup}）；**手动/受保护备份（见 {@link isProtectedBackup}）永不删除**——
 * 即使它被重命名成自动备份的命名形态也一样（v3.2.0）；删除失败不阻断（返回已删列表）。
 */
export async function pruneOldBackups(home: string, keepDir: string): Promise<string[]> {
  const parent = dirname(resolve(home))
  const prefix = `${basename(resolve(home))}-backup-`
  const keep = resolve(keepDir)
  let names: string[]
  try {
    names = await readdir(parent)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    if (!BACKUP_SUFFIX_RE.test(name.slice(prefix.length))) continue
    const full = resolve(join(parent, name))
    if (full === keep) continue
    if (!(await isOwnBackup(full))) continue
    // 手动持久备份永不被自动轮换覆盖（用户定案：手动备份不被自动覆盖）
    if (isProtectedBackup(full)) continue
    try {
      await rm(full, { recursive: true, force: true })
      removed.push(full)
    } catch {
      // 单个旧备份删不掉（被占用/无权限）不影响本次备份
    }
  }
  return removed
}

/**
 * 列出 DSH home 旁的本插件备份（含手动/自动/旧版 sessions-only），按时间倒序。
 * ① 只认 `<home 名>-backup-...` 命名的同父目录（插件写出的手动/自动/旧版备份）；
 * ② `extraDirs` 显式指定与 ③ `scanRoots` 一层子目录扫描（v3.4.2）还会识别手动复制的备份：
 *    目录本身或 `.dsh`/`dsh` 子目录含 DSH 数据即可；无 manifest 的标 manual/protected，
 *    含 profiles 时 valid=true（可用于配置恢复）。
 * 非备份目录（无 manifest、非旧版 sessions 形态、也不含 DSH 数据）不会出现在列表里。
 */
export async function listDshBackups(
  home: string,
  opts: { extraDirs?: string[]; scanRoots?: string[] } = {},
): Promise<BackupDirInfo[]> {
  const homeResolved = resolve(home)
  const parent = dirname(homeResolved)
  const prefix = `${basename(homeResolved)}-backup-`
  const out: BackupDirInfo[] = []
  const seen = new Set<string>()

  const addFromDir = async (dataDir: string, name: string, allowUnmanifested: boolean): Promise<void> => {
    const dir = resolve(dataDir)
    if (dir === homeResolved || seen.has(dir)) return
    const manifest = readCleanupManifest(dir)
    if (manifest !== null) {
      // 自家备份：manifest 里必须有 dshHome（旧版也有）
      if (typeof manifest.dshHome !== 'string' || manifest.dshHome === '') return
      const manual = manifest.protected === true || manifest.kind === 'manual' || name.includes(MANUAL_BACKUP_MARK)
      const kind: BackupDirInfo['kind'] = manual ? 'manual' : manifest.kind === 'pre-upgrade' ? 'pre-upgrade' : 'full'
      const createdAt = manifest.createdAt ?? manifest.timestamp ?? ''
      seen.add(dir)
      out.push({ dir, name, kind, protected: manual, createdAt, manifest, valid: true })
      return
    }
    // 旧版「升级前备份」形态（只有 sessions/ 或 sessions-<时间戳>/）：只做列表展示，不能用于配置恢复
    if (await isOwnBackup(dir)) {
      const m = /sessions-(\d{8})-(\d{6})/.exec(name)
      const createdAt = m !== null ? `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4, 6)}` : ''
      seen.add(dir)
      out.push({ dir, name, kind: 'legacy', protected: false, createdAt, manifest: null, valid: false })
      return
    }
    if (!allowUnmanifested) return
    if (!looksLikeDshDataDir(dir)) return
    // v3.4.2：手动复制的备份（无 manifest）。含 profiles 才可用于配置恢复。
    let createdAt = ''
    try {
      createdAt = statSync(dir).mtime.toISOString()
    } catch {
      createdAt = ''
    }
    seen.add(dir)
    out.push({ dir, name, kind: 'manual', protected: true, createdAt, manifest: null, valid: existsSync(join(dir, 'profiles')) })
  }

  // ① 同父目录的插件备份命名模式（原有行为）
  let names: string[] = []
  try {
    names = await readdir(parent)
  } catch {
    names = []
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const rest = name.slice(prefix.length)
    const isAuto = BACKUP_SUFFIX_RE.test(rest)
    const isManual = rest.startsWith('manual-') && MANUAL_SUFFIX_RE.test(rest.slice('manual-'.length))
    if (!isAuto && !isManual) continue
    await addFromDir(join(parent, name), name, false)
  }

  // ② 显式指定的目录（含用户手填的恢复来源）
  for (const extra of opts.extraDirs ?? []) {
    if (!existsSync(extra)) continue
    const dataRoot = resolveBackupDataDir(extra)
    if (dataRoot === null) continue
    const label = resolve(dataRoot) === resolve(extra) ? basename(extra) : `${basename(extra)}/${basename(dataRoot)}`
    await addFromDir(dataRoot, label, true)
  }

  // ③ 自动发现：扫描根的一层子目录
  for (const root of opts.scanRoots ?? []) {
    let entries: Dirent[] = []
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const outer = join(root, e.name)
      if (resolve(outer) === homeResolved) continue
      const dataRoot = resolveBackupDataDir(outer)
      if (dataRoot === null) continue
      const heuristic = /dsh|deepseek|backup|freeze|snapshot|备份|快照/i.test(e.name)
      if (!heuristic && readCleanupManifest(dataRoot) === null) continue
      const label = resolve(dataRoot) === resolve(outer) ? e.name : `${e.name}/${basename(dataRoot)}`
      await addFromDir(dataRoot, label, true)
    }
  }

  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name))
  return out
}

/** 取最近一份备份（可按条件过滤）；没有则返回 null。 */
export async function findLatestBackup(
  home: string,
  opts: { extraDirs?: string[]; accept?: (info: BackupDirInfo) => boolean } = {},
): Promise<BackupDirInfo | null> {
  const all = await listDshBackups(home, { extraDirs: opts.extraDirs })
  return all.find((info) => (opts.accept === undefined ? true : opts.accept(info))) ?? null
}

/** 备份目录探针结果（「从备份修复」输入框的本地校验；只读，不写盘）。 */
export interface BackupDirProbe {
  ok: boolean
  /** 失败原因代码（UI 按键映射文案）。 */
  reason?: 'empty' | 'missing' | 'notDir' | 'emptyDir' | 'notBackup'
  /** 解析后的绝对路径（输入非空时总会有值）。 */
  dir: string
  /** 可读的 manifest（null＝不是本插件的全量备份）。 */
  manifest: CleanupBackupManifest | null
  /** true＝可用于配置恢复（manifest 可读，或手动复制备份含 profiles）。 */
  usableForConfig: boolean
  /** true＝目录含 sessions/profiles 等备份条目，可用于聊天记录修复参考。 */
  usableForSessions: boolean
  /** 目录里实际存在的备份条目名（sessions、profiles…）。 */
  entries: string[]
}

/**
 * 检查用户填写的备份目录（v3.2.1「从备份修复」用）：
 * 必须存在、是目录、含备份条目（sessions/profiles 等）；v3.4.2 额外接受手动复制备份
 * （数据在目录本身或 .dsh/dsh 子目录），返回的 `dir` 是实际数据根（可直接回填输入框）。
 * manifest 可读或含 profiles 时可恢复配置。纯本地判断，不读大文件。
 */
export function probeBackupDir(raw: string): BackupDirProbe {
  const input = String(raw ?? '').trim()
  const empty: BackupDirProbe = {
    ok: false,
    reason: 'empty',
    dir: '',
    manifest: null,
    usableForConfig: false,
    usableForSessions: false,
    entries: [],
  }
  if (input === '') return empty
  const dir = resolve(input)
  const fail = (reason: BackupDirProbe['reason'], manifest: CleanupBackupManifest | null = null, entries: string[] = []): BackupDirProbe => ({
    ok: false,
    reason,
    dir,
    manifest,
    usableForConfig: false,
    usableForSessions: false,
    entries,
  })
  if (!existsSync(dir)) return fail('missing')
  let isDir = false
  try {
    isDir = statSync(dir).isDirectory()
  } catch {
    return fail('missing')
  }
  if (!isDir) return fail('notDir')
  // v3.4.2：手动复制备份（数据在目录本身或 .dsh/dsh 子目录）→ 解析到实际数据根
  const dataDir = resolveBackupDataDir(dir) ?? dir
  let names: string[] = []
  try {
    names = readdirSync(dataDir)
  } catch {
    names = []
  }
  const entries = CLEANUP_KEEP_ITEMS.filter((name) => names.includes(name))
  const manifest = readCleanupManifest(dataDir) ?? readCleanupManifest(dir)
  const usableForConfig =
    manifest !== null
      ? typeof manifest.dshHome === 'string' && manifest.dshHome !== ''
      : entries.includes('profiles')
  const usableForSessions = entries.includes('sessions') || entries.includes('profiles')
  if (entries.length === 0) return fail('emptyDir', manifest)
  if (!usableForConfig && !usableForSessions) return fail('notBackup', manifest, entries)
  return { ok: true, dir: dataDir, manifest, usableForConfig, usableForSessions, entries }
}

/** 同一秒重复备份时分配唯一目录：`<base>` 已存在则依次尝试 `<base>-2`、`<base>-3`…（绝不覆盖旧备份）。 */
function uniqueBackupDir(base: string): string {
  if (!existsSync(base)) return base
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`无法为手动备份分配唯一目录：${base}`)
}

/**
 * 全量备份聊天记录 + 插件 + 注册技能 + 凭据/设置到 backupDir，写完 manifest.json 后轮换旧备份。
 * 已存在的条目才备份（新装 DSH 可能没有 profiles 等）；任一步失败抛错 → 调用方中止（原文件不动）。
 * @param opts.kind 备份来源（'full'＝卸载重装前；'pre-upgrade'＝升级前；'manual'＝手动持久备份），写入 manifest 供识别
 * @param opts.prune 是否轮换旧备份（默认 true）
 * @param opts.protected 强制标记受保护（'manual' 自动为 true）；受保护备份不轮换
 * @param opts.now 时间戳注入（测试用）
 */
export async function backupDshData(
  home: string,
  backupDir: string,
  opts: { kind?: CleanupBackupKind; prune?: boolean; protected?: boolean; now?: Date } = {},
): Promise<BackupResult> {
  const kind: CleanupBackupKind = opts.kind ?? 'full'
  const protectedBackup = opts.protected === true || kind === 'manual'
  const createdAt = (opts.now ?? new Date()).toISOString()
  await mkdir(backupDir, { recursive: true })
  const items: CleanupBackupManifest['items'] = []
  const links: CleanupBackupLink[] = []
  let totalFiles = 0
  let totalBytes = 0
  for (const name of CLEANUP_KEEP_ITEMS) {
    const src = join(home, name)
    if (!existsSync(src)) continue
    const st = await lstat(src)
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) {
      const copied = await copyTreeSafe(src, join(backupDir, name), true)
      items.push({ name, kind: 'dir', files: copied.files, bytes: copied.bytes })
      totalFiles += copied.files
      totalBytes += copied.bytes
      for (const link of copied.links) links.push({ ...link, rel: `${name}/${link.rel}` })
    } else {
      await copyFile(src, join(backupDir, name))
      items.push({ name, kind: 'file', files: 1, bytes: st.size })
      totalFiles += 1
      totalBytes += st.size
    }
  }
  const manifest: CleanupBackupManifest = {
    tool: 'dsh-harness',
    kind,
    protected: protectedBackup,
    createdAt,
    timestamp: createdAt,
    dshHome: home,
    items,
    totalFiles,
    totalBytes,
    links,
  }
  await writeFile(join(backupDir, CLEANUP_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  // 受保护/手动备份永不触发轮换；自动备份照旧只保留最新一份
  const pruned = opts.prune === false || protectedBackup ? [] : await pruneOldBackups(home, backupDir)
  return { backupDir, totalFiles, totalBytes, items, pruned, links: links.length, kind, protected: protectedBackup, createdAt }
}

/**
 * 手动持久备份（v3.2.0「一键备份」用）：全量复制当前 DSH 数据到 `<home 名>-backup-manual-<时间戳>`。
 *
 * 与自动备份的区别（用户定案：该备份不被自动覆盖）：
 * - 命名用 `-backup-manual-`，与自动轮换的 `-backup-<时间戳>` 分离，且 manifest 标记
 *   `kind:'manual'` + `protected:true`（双保险：即便被改名成自动形态，轮换也会跳过）；
 * - 本函数**不轮换**任何旧备份；同一秒重复调用自动分配 `-2`/`-3`… 唯一目录，不覆盖已有手动备份；
 * - 调用方可在 `beforeBackup` 里先停掉 DSH 服务，拿一份一致快照（本函数不负责重启）。
 * home 不存在时抛错；home 存在但一个条目都没有时仍写出空清单备份（明确记录「备份了什么」）。
 */
export async function backupManualDshData(home: string, opts: ManualBackupOptions = {}): Promise<BackupResult> {
  if (!existsSync(home)) throw new Error(`DSH home 不存在，无法备份：${home}`)
  const base = opts.backupDir ?? defaultManualBackupDir(home, opts.now)
  const dir = uniqueBackupDir(base)
  if (opts.beforeBackup !== undefined) await opts.beforeBackup()
  return backupDshData(home, dir, { kind: 'manual', protected: true, prune: false, now: opts.now })
}

/**
 * 升级前的全量备份（v2.9.8 取代「只备份 sessions」）：聊天记录 + 插件 + 技能 + 配置一起保底，
 * 结束后只轮换**自动备份**（只保留最新一份）；手动持久备份（`-backup-manual-` / `protected`）不受影响。
 * home 不存在或一个条目都没有时返回 null（新装用户无需备份）。
 */
export async function backupBeforeUpgrade(
  home: string,
  opts: { backupRoot?: string } = {},
): Promise<BackupResult | null> {
  if (!existsSync(home)) return null
  if (!CLEANUP_KEEP_ITEMS.some((name) => existsSync(join(home, name)))) return null
  return backupDshData(home, opts.backupRoot ?? defaultCleanupBackupDir(home), { kind: 'pre-upgrade' })
}

/**
 * 卸载 DSH 运行物与插件注册：删除白名单目录（profiles/plugins/storages/cache/logs/doctor/llm-deepseek）。
 * 路径守卫：目标必须解析在 home 之下且名称在白名单，防误删。返回实际删除的目录名。
 */
export async function wipeDshRuntime(home: string): Promise<string[]> {
  const removed: string[] = []
  const homeResolved = resolve(home)
  for (const name of CLEANUP_WIPE_DIRS) {
    const target = resolve(join(homeResolved, name))
    if (!target.startsWith(homeResolved + sep)) continue
    if (existsSync(target)) {
      await rm(target, { recursive: true, force: true })
      removed.push(name)
    }
  }
  return removed
}

/** npm ls -g --json 的输出是否包含官方 DSH 全局包。v3.3.10 纯函数，供单测与卸载复核。 */
export function npmGlobalHasDshOutput(out: string): boolean {
  try {
    const parsed = JSON.parse(out) as { dependencies?: Record<string, unknown> }
    return parsed.dependencies?.['@deepseek-ai/dsh'] !== undefined
  } catch {
    return false
  }
}

/**
 * v3.3.10：按 npm 自己的全局前缀查询是否安装了 @deepseek-ai/dsh。
 * 旧实现用 PATH 上是否有 `dsh` 来判断「装没装全局 CLI」：没有 PATH shim 时漏删，
 * PATH 的 dsh 来自其它包/管理器时又会误称已卸载。这里直接问 npm，不猜 PATH。
 */
export async function hasNpmGlobalDsh(exec: typeof execFile = execFile): Promise<boolean> {
  const r = await run(exec, 'npm', ['ls', '-g', '--depth=0', '@deepseek-ai/dsh', '--json'], 60000)
  return npmGlobalHasDshOutput(r.out)
}

/**
 * 卸载全局 CLI dsh（npm uninstall -g @deepseek-ai/dsh）。
 * v3.3.10：卸载前后都按 npm 包清单核实；不删其它管理器（pnpm/桌面版/第三方）提供的 dsh，
 * 若卸载后 PATH 仍有 dsh 会如实提示，而不是谎称已卸载干净。
 * @param probe Npm 全局包探测（测试可注入；缺省走 hasNpmGlobalDsh(exec)）。
 */
export async function uninstallGlobalCli(
  exec: typeof execFile = execFile,
  hasBinFn: (name: string) => boolean = hasBin,
  probe?: () => Promise<boolean>,
): Promise<string> {
  const npmHasDsh = probe ?? (() => hasNpmGlobalDsh(exec))
  if (!(await npmHasDsh())) {
    return hasBinFn('dsh') ? t('cleanup.cliSkippedOther') : t('cleanup.cliSkipped')
  }
  const r = await run(exec, 'npm', ['uninstall', '-g', '@deepseek-ai/dsh', '--no-fund', '--no-audit'], 120000)
  if (!r.ok) return t('cleanup.cliFail', { err: r.err || t('err.unknown') })
  if (await npmHasDsh()) return t('cleanup.cliStillPresent')
  return hasBinFn('dsh') ? t('cleanup.cliDoneOtherRemains') : t('cleanup.cliDone')
}

/**
 * 从备份恢复（v2.9.8 起覆盖插件链路）：
 * - `skills/profiles/plugins/storages`：备份侧覆盖（插件注册、依赖、桥接、设置都回到备份时的样子）；
 * - `sessions/attachments`：**合并**（只补缺失文件，新 DSH 已生成的会话绝不覆盖）；
 * - 顶层文件（凭据/设置/.env）：只在缺失时补，不覆盖用户刚重新配置的值；
 * - manifest.links 里的符号链接按原 target 重建，失败只记录（返回 linksFailed）。
 */
export async function restoreDshData(backupDir: string, home: string): Promise<RestoreResult> {
  const manifest = readCleanupManifest(backupDir)
  const restored: RestoreResult['restored'] = []
  for (const name of CLEANUP_KEEP_ITEMS) {
    const src = join(backupDir, name)
    if (!existsSync(src)) continue
    const dst = join(home, name)
    const srcSt = await lstat(src)
    if (srcSt.isSymbolicLink()) continue
    if (srcSt.isDirectory()) {
      const overwritten = RESTORE_OVERWRITE_ITEMS.includes(name)
      const copied = await copyTreeSafe(src, dst, overwritten)
      if (copied.files > 0) restored.push({ name, kind: 'dir', files: copied.files, overwritten })
    } else if (!existsSync(dst)) {
      await copyFile(src, dst)
      restored.push({ name, kind: 'file', files: 1, overwritten: false })
    }
  }
  const links = await restoreLinks(home, manifest?.links ?? [])
  return { restored, linksRestored: links.ok, linksFailed: links.failed }
}

/** v3.4.2：从备份补回的缺失聊天记录统计。 */
export interface ChatHistoryRestoreOutcome {
  /** 新补回的会话文件数（已存在的不覆盖）。 */
  sessionsCopied: number
  /** 新补回的投影缓存文件数。 */
  cachesCopied: number
  /** 合并进 workspace.json 的会话登记数。 */
  workspaceSessionsAdded: number
  /** workspace.json 是否被改动。 */
  workspaceChanged: boolean
  warnings: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 扫描 sessions 目录，收集磁盘上实际存在的会话 id（session-<uuid> 目录名）。 */
function collectDiskSessionIds(home: string): Set<string> {
  const ids = new Set<string>()
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (/^session-/.test(e.name)) ids.add(e.name)
      walk(join(dir, e.name))
    }
  }
  walk(join(home, 'sessions'))
  return ids
}

/** Windows 路径不区分大小写；统一比较。 */
function sameWorkspacePath(a: string, b: string): boolean {
  const norm = (p: string): string => resolve(p).replaceAll('\\', '/').replace(/\/+$/, '')
  const na = norm(a)
  const nb = norm(b)
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

/** 工作区文件版本；旧夹具/旧文件没有 unit 时按 0 处理（与 v2 同形）。 */
function workspaceFileVersion(root: Record<string, unknown>): number {
  const unit = isPlainObject(root.unit) ? root.unit : null
  const version = unit !== null && typeof unit.version === 'number' ? unit.version : 0
  return Number.isFinite(version) ? version : 0
}

/** 工作区主目录：v2 读 path；v3 读 defaultEnvironmentId 指向环境的第一条目录资源。 */
function workspaceMainPath(workspace: unknown, environments: Record<string, unknown>): string {
  if (!isPlainObject(workspace)) return ''
  if (typeof workspace.path === 'string' && workspace.path !== '') return workspace.path
  const envId = typeof workspace.defaultEnvironmentId === 'string' ? workspace.defaultEnvironmentId : ''
  const env = envId !== '' ? environments[envId] : undefined
  if (!isPlainObject(env) || !Array.isArray(env.resources)) return ''
  const first: unknown = env.resources[0]
  if (!isPlainObject(first) || first.kind !== 'dir' || typeof first.path !== 'string') return ''
  return first.path
}

/** 备份里的 v3 环境记录是否带可用的目录资源。 */
function isValidEnvironmentRecord(env: unknown): env is Record<string, unknown> {
  if (!isPlainObject(env) || !Array.isArray(env.resources)) return false
  const first: unknown = env.resources[0]
  return isPlainObject(first) && first.kind === 'dir' && typeof first.path === 'string' && first.path !== ''
}

/**
 * v3.4.2：把备份 workspace.json 的会话登记合并进当前 workspace.json（只加不减）。
 * 只登记磁盘上确实存在的会话（diskIds），避免造出指向缺失日志的幽灵条目。
 *
 * v3.4.3：DSH 0.4.0 把 workspace 存储域升到 v3——工作区的主目录移进
 * `tables.environments[defaultEnvironmentId].resources`，启动时校验每个工作区都拥有
 * 对应环境（缺一条即 `workspace domain is inconsistent` 并退出）。补回新工作区时必须
 * 连它的环境记录一起合并；新老版本的备份交叉补回时把记录归一成目标 home 的版本形态。
 */
function mergeWorkspaceRegistration(
  homeWs: unknown,
  backupWs: Record<string, unknown>,
  diskIds: Set<string>,
): { value: unknown; changed: boolean; added: number; warnings: string[] } {
  const hadHome = isPlainObject(homeWs)
  const base: Record<string, unknown> = hadHome ? structuredClone(homeWs) : structuredClone(backupWs)
  let added = 0
  let changed = false
  const warnings: string[] = []
  const baseVersion = workspaceFileVersion(base)
  const baseV3 = baseVersion >= 3
  const now = new Date().toISOString()

  const tables = isPlainObject(base.tables) ? base.tables : (base.tables = {})
  // 当前 workspace.json 缺失/无效时 base 来自备份；登记表必须从空开始重建，
  // 否则下面会把备份原条目当作「已存在」，其幽灵 sessionIds 会绕过 diskIds 过滤。
  if (!hadHome) {
    tables.workspaces = {}
    if (baseV3) tables.environments = {}
  }
  const workspaces = isPlainObject(tables.workspaces) ? tables.workspaces : (tables.workspaces = {})
  const environments: Record<string, unknown> = baseV3
    ? (isPlainObject(tables.environments) ? tables.environments : (tables.environments = {}))
    : {}
  const globals = isPlainObject(base.global) ? base.global : (base.global = {})
  if (!hadHome) {
    globals.workspaceIds = []
    delete globals.defaultWorkspaceId
  }
  const wsIds = Array.isArray(globals.workspaceIds) ? globals.workspaceIds : (globals.workspaceIds = [])

  const backupTables = isPlainObject(backupWs.tables) ? backupWs.tables : null
  const backupWorkspaces =
    backupTables !== null && isPlainObject(backupTables.workspaces) ? backupTables.workspaces : null
  const backupEnvs =
    backupTables !== null && isPlainObject(backupTables.environments) ? backupTables.environments : {}
  if (backupWorkspaces === null) return { value: base, changed: false, added: 0, warnings }

  for (const [bId, rawBw] of Object.entries(backupWorkspaces)) {
    if (!isPlainObject(rawBw)) continue
    const bPath = workspaceMainPath(rawBw, backupEnvs)
    const bSessions = Array.isArray(rawBw.sessionIds)
      ? rawBw.sessionIds.filter((s): s is string => typeof s === 'string' && diskIds.has(s))
      : []

    let targetKey = Object.keys(workspaces).find((k) => {
      const w = workspaces[k]
      const wPath = workspaceMainPath(w, environments)
      return wPath !== '' && bPath !== '' && sameWorkspacePath(wPath, bPath)
    })
    if (targetKey === undefined && isPlainObject(workspaces[bId])) targetKey = bId

    if (targetKey === undefined) {
      if (bSessions.length === 0) continue
      if (baseV3) {
        // 目标 home 为 v3：新工作区必须带 defaultEnvironmentId + 对应的环境记录。
        const bEnvId = typeof rawBw.defaultEnvironmentId === 'string' ? rawBw.defaultEnvironmentId : ''
        const sourceEnv = bEnvId !== '' ? backupEnvs[bEnvId] : undefined
        const rawTitle = typeof rawBw.title === 'string' ? rawBw.title : ''
        let envId = bEnvId
        if (bEnvId !== '' && isValidEnvironmentRecord(sourceEnv)) {
          const envUsedByOther = Object.entries(workspaces).some(
            ([k, w]) => k !== bId && isPlainObject(w) && w.defaultEnvironmentId === envId,
          )
          const existing = environments[envId]
          const sameExisting = existing !== undefined && JSON.stringify(existing) === JSON.stringify(sourceEnv)
          if (envUsedByOther || (existing !== undefined && !sameExisting)) envId = randomUUID()
          const envCopy = structuredClone(sourceEnv)
          if (existing === undefined || !sameExisting) environments[envId] = envCopy
          workspaces[bId] = {
            ...structuredClone(rawBw),
            title: rawTitle,
            defaultEnvironmentId: envId,
            sessionIds: bSessions.slice(),
          }
        } else if (bPath !== '' && bEnvId === '') {
          // 备份是 v2 记录（只有 path）：为其生成一个 v3 环境，输出保持纯 v3 形态。
          envId = randomUUID()
          const created = typeof rawBw.createdAt === 'string' ? rawBw.createdAt : now
          const updated = typeof rawBw.updatedAt === 'string' ? rawBw.updatedAt : created
          environments[envId] = {
            resources: [{ kind: 'dir', path: bPath }],
            createdAt: created,
            updatedAt: updated,
          }
          workspaces[bId] = {
            title: rawTitle,
            defaultEnvironmentId: envId,
            sessionIds: bSessions.slice(),
            createdAt: created,
            updatedAt: updated,
          }
        } else {
          warnings.push(`备份中的工作区 ${bId} 引用的环境记录 ${bEnvId || '(空)'} 缺失或不完整，未合并该工作区及其会话登记`)
          continue
        }
      } else if (bPath !== '') {
        // 目标 home 仍是 v2：输出 v2 形态（旧 DSH / 首次启动前由 DSH 自己升 v3）。
        const created = typeof rawBw.createdAt === 'string' ? rawBw.createdAt : now
        const updated = typeof rawBw.updatedAt === 'string' ? rawBw.updatedAt : created
        workspaces[bId] = {
          path: bPath,
          title: typeof rawBw.title === 'string' ? rawBw.title : '',
          sessionIds: bSessions.slice(),
          createdAt: created,
          updatedAt: updated,
        }
      } else {
        warnings.push(`备份中的工作区 ${bId} 没有可用的目录（v3 环境记录缺失或为 v2 空 path），未合并该工作区及其会话登记`)
        continue
      }
      if (!wsIds.includes(bId)) wsIds.push(bId)
      if (typeof globals.defaultWorkspaceId !== 'string' || globals.defaultWorkspaceId === '') globals.defaultWorkspaceId = bId
      added += bSessions.length
      changed = true
      continue
    }

    const w = workspaces[targetKey]
    if (!isPlainObject(w)) continue
    const cur = Array.isArray(w.sessionIds) ? w.sessionIds.filter((s): s is string => typeof s === 'string') : []
    let touched = false
    for (const sid of bSessions) {
      if (cur.includes(sid)) continue
      cur.push(sid)
      added += 1
      touched = true
    }
    if (touched) w.sessionIds = cur
    if (touched) changed = true
  }

  // 默认工作区若指向被过滤掉的幽灵条目（或本来为空），落到第一个确实恢复出的工作区。
  if (typeof globals.defaultWorkspaceId !== 'string' || !isPlainObject(workspaces[globals.defaultWorkspaceId])) {
    const firstWorkspace = Object.keys(workspaces)[0]
    if (firstWorkspace !== undefined && globals.defaultWorkspaceId !== firstWorkspace) {
      globals.defaultWorkspaceId = firstWorkspace
      changed = true
    }
  }

  return { value: base, changed, added, warnings }
}

/**
 * v3.4.2：把备份里当前 home 缺失的聊天记录补回来并合并 workspace 登记。
 * - `sessions/` 与 `storages/session_projcache/`：只复制缺失文件，绝不覆盖现有文件；
 * - `storages/workspace.json`：按工作区（同路径或同 id）合并备份里的 sessionIds（只加不减），
 *   且只登记磁盘上确实存在的会话；
 * - 返回补回数量与警告；失败不抛错（由调用方继续修复流程并展示警告）。
 */
export async function restoreMissingChatHistoryFromBackup(
  backupDataDir: string,
  home: string,
): Promise<ChatHistoryRestoreOutcome> {
  const out: ChatHistoryRestoreOutcome = {
    sessionsCopied: 0,
    cachesCopied: 0,
    workspaceSessionsAdded: 0,
    workspaceChanged: false,
    warnings: [],
  }
  const srcRoot = resolve(backupDataDir)
  const homeRoot = resolve(home)

  const srcSessions = join(srcRoot, 'sessions')
  if (existsSync(srcSessions)) {
    try {
      out.sessionsCopied = (await copyTreeSafe(srcSessions, join(homeRoot, 'sessions'), false)).files
    } catch (err) {
      out.warnings.push(`补回聊天记录失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const srcCache = join(srcRoot, 'storages', 'session_projcache')
  if (existsSync(srcCache)) {
    try {
      out.cachesCopied = (await copyTreeSafe(srcCache, join(homeRoot, 'storages', 'session_projcache'), false)).files
    } catch (err) {
      out.warnings.push(`补回会话投影缓存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const backupWsPath = join(srcRoot, 'storages', 'workspace.json')
  if (!existsSync(backupWsPath)) return out
  let backupWs: unknown
  try {
    backupWs = JSON.parse(readFileSync(backupWsPath, 'utf8'))
  } catch {
    out.warnings.push('备份的 workspace.json 无法解析，未合并会话登记')
    return out
  }
  if (!isPlainObject(backupWs)) return out

  const homeWsPath = join(homeRoot, 'storages', 'workspace.json')
  let homeWs: unknown = null
  if (existsSync(homeWsPath)) {
    try {
      homeWs = JSON.parse(readFileSync(homeWsPath, 'utf8'))
    } catch {
      out.warnings.push('当前 workspace.json 无法解析，未合并会话登记（原文件未改动）')
      return out
    }
  }

  const diskIds = collectDiskSessionIds(homeRoot)
  const merged = mergeWorkspaceRegistration(homeWs, backupWs, diskIds)
  for (const warning of merged.warnings) out.warnings.push(warning)
  if (!merged.changed) return out
  try {
    await mkdir(dirname(homeWsPath), { recursive: true })
    await writeFile(homeWsPath, JSON.stringify(merged.value, null, 2) + '\n', 'utf8')
    out.workspaceChanged = true
    out.workspaceSessionsAdded = merged.added
  } catch (err) {
    out.warnings.push(`写入 workspace.json 失败：${err instanceof Error ? err.message : String(err)}`)
  }
  return out
}

/** 读取备份清单（用于校验/展示）；失败返回 null。 */
export function readCleanupManifest(backupDir: string): CleanupBackupManifest | null {
  try {
    return JSON.parse(readFileSync(join(backupDir, CLEANUP_MANIFEST), 'utf8')) as CleanupBackupManifest
  } catch {
    return null
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
