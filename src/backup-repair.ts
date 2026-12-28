/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path/child_process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, type Dirent } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { BRIDGE_ENTRY_ID, BRIDGE_PACKAGE_FALLBACK_VERSION, bridgeModulePath, bridgePackageLinkPath, isBridgeInstalled, removeDshFixDisable, writeBridgeFiles, type BridgeInstallMode } from './bridge'
import { removeBridgeEntryFromPatch } from './bridge-toggle'
import {
  backupManualDshData,
  backupTimestamp,
  listDshBackups,
  resolveBackupDataDir,
  restoreMissingChatHistoryFromBackup,
  type BackupDirInfo,
  type BackupResult,
  type ChatHistoryRestoreOutcome,
  type ManualBackupOptions,
} from './cleanup'
import { refreshedEnv } from './exec-env'
import { normalizeProfile } from './profile'
import {
  findSessionFiles,
  resolveSessionRepairRuntime,
  runSessionRepairDriver,
  SESSION_FILE_V0,
  SESSION_FILE_V3,
  SESSION_FILE_V4,
  type SessionRepairItem,
  type SessionRepairRuntime,
} from './session-repair'

/**
 * 备份与修复（v3.2.0 取代旧「修复会话」入口并把「备份」升级为**手动持久备份**；
 * v3.2.1 起拆成两个独立功能：「一键备份」只调 {@link backupManualDshData}；
 * {@link backupAndRepairDshData} 作为「从备份修复」的执行体——先为当前状态留保险备份，
 * 再以用户指定的 `restoreFromBackupDir` 作为配置恢复的首选来源）。
 *
 * 用户诉求（原话）：「增加一键备份以及修复聊天记录、配置的功能（该备份不被自动覆盖）」。
 * 一次调用（{@link backupAndRepairDshData}）按固定顺序做四件事：
 *   ① **先备份**：调 {@link backupManualDshData} 写 `<home>-backup-manual-<时间戳>`（受保护、不轮换）；
 *      备份失败即中止，不修改任何数据；
 *   ② **聊天记录预检**：用 `session-repair` 引擎对当前 DSH_HOME 的 sessions 做只读校验（不改写）；
 *   ③ **修复可修项**：仅当预检发现不可读会话才进入修复模式（逐文件先落 `.bak`、改完用 DSH 格式链复验才写盘；
 *      跨版本 deferred 会话一律不改写）；修完再只读复核一次；
 *   ④ **配置检查与修复**：见 {@link repairDshConfig}。
 *
 * 配置修复的边界（刻意保守，避免「一键修复」静默毁数据）：
 * - **自动修**：`cordis.patch.yml` 缺失/缺桥接条目/dsh-fix 残留禁用块 → 用 `writeBridgeFiles` 幂等重写桥接条目
 *   （同时按插件源码补齐桥接包文件）；`cordis.yml` 损坏/缺失 → 重建空根 `[]`；`package.json`、`cordis.patch.yml`、
 *   `cordis.yml`、`storages/workspace.json` 损坏或缺失 → 从**最近的有效持久备份**恢复（恢复前先归档原件）；
 *   `workspace.json` 有效但漏登记磁盘上已有会话 → 仅当找到「只增不减」的备份时从备份恢复；
 *   顶层 `settings.yaml` / `.credentials.yaml` 只做可解析性报告。
 * - **只报告**：`workspace.json` 与 sessions 的登记不一致（登记了不存在的会话、磁盘会话未登记）、
 *   `cordis.patch.yml` 条目形状告警（缺 `id`/`insert`）、`pnpm-workspace.yaml` / 根配置解析问题。
 *   绝不删除任何会话文件，也不删除 `workspace.json` 里已有的登记。
 * - **拒绝并提示**：文件损坏/缺失但找不到任何有效备份，且没有安全的默认内容可重建（`package.json`、
 *   `workspace.json`）→ 原文件保持不动，返回 `refused` 与可用备份位置，由 UI 提示用户。
 * - **桥接总开关**：`ensureBridge:false`（对应 `settings.bridgeEnabled === false`）时跳过桥接条目/桥接包写入与
 *   dsh-fix 禁用块清理；从备份恢复的补丁会先摘除桥接条目——绝不把用户关掉的桥接重新装上；其余备份、会话修复
 *   与配置修复照常执行。
 *
 * 一致性提示：DSH 运行中可能正在追加写会话/配置；调用方可通过 `beforeBackup` 回调先停掉 DSH 服务
 * （本模块不负责重启；停服后由调用方重启）。不停服时快照可能包含写到一半的文件，修复流程会在复核阶段暴露。
 *
 * 返回结构只含**机器可读 code + 计数 + 路径**（`detail` 为中文诊断文本）：i18n 文案由 UI 层按键映射，
 * 本模块不新增 i18n 键（依赖既有 `repair.noZstdNode` / `repair.noDshInstall` / `repair.driverFail`）。
 */

/* -------------------------------------------------------------------------- */
/* YAML 校验：优先用 DSH 自带的 `yaml` 解析器（与 DSH 加载补丁层同一套 YAML 1.2 + !!js）， */
/* 探测不到运行时则退化为保守结构检查（只判「确定非法」，不做盲改）。                      */
/* -------------------------------------------------------------------------- */

/** YAML 文件类别：patch＝cordis.patch.yml；root＝cordis.yml；generic＝settings/credentials 等。 */
export type YamlKind = 'patch' | 'root' | 'generic'

export interface YamlCheck {
  ok: boolean
  /** 是否由 DSH 的 YAML 解析器校验（false = 只做了保守结构检查，不能据此做破坏性恢复）。 */
  validated: boolean
  reason?: string
  /** 仅 patch：DSH 会忽略/告警的条目形状问题（只报告，不自动改）。 */
  entryWarnings?: string[]
}

export type YamlValidator = (content: string, kind: YamlKind) => Promise<YamlCheck>

/**
 * 保守结构检查（无 DSH YAML 运行时时的兜底）：只拦截**确定非法**的形态——
 * 缩进用 Tab、顶层不是序列（`[]` / `-` 块 / `[...]` 流式）。不做完整 YAML 解析，
 * 因此返回 `validated:false`，上层据此只做「非破坏性」处置。
 */
export function basicYamlCheck(content: string, kind: YamlKind): YamlCheck {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  // 缩进用 Tab 是 YAML 明确禁止的；但块标量（| / >）的内容里允许 Tab，遇到块标量就不做 Tab 判定
  const hasBlockScalar = lines.some((line) => /:\s*[|>][+-]?\d*\s*$/.test(line) || /^\s*-\s*[|>][+-]?\d*\s*$/.test(line))
  if (!hasBlockScalar) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (/^[ ]*\t/.test(line) && !/^\s*#/.test(line)) {
        return { ok: false, validated: false, reason: `第 ${String(i + 1)} 行缩进含 Tab（YAML 不允许用 Tab 缩进）` }
      }
    }
  }
  if (kind === 'generic') return { ok: true, validated: false }
  const meaningful = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => {
      const t = line.trim()
      return t !== '' && !t.startsWith('#') && t !== '---' && t !== '...'
    })
  if (meaningful.length === 0) return { ok: true, validated: false }
  const first = meaningful[0].line.trim()
  if (first === '[]' || first.startsWith('- ') || first === '-' || first.startsWith('[')) return { ok: true, validated: false }
  return {
    ok: false,
    validated: false,
    reason: `顶层必须是 YAML 序列（第 ${String(meaningful[0].index + 1)} 行以「${first.slice(0, 24)}」开头）`,
  }
}

/**
 * YAML 校验驱动脚本（在具备 DSH `yaml` 包的 node 子进程里运行，cwd=DSH 安装包目录）。
 * 与 DSH 加载器同款解析选项：YAML 1.2 core schema + `!!js` 自定义标签；errors/warnings 任一即判失败；
 * patch/root 顶层必须是序列；patch 额外扫描「缺 id 且缺 insert」的条目（DSH 会告警忽略，我们只报告）。
 * 注意：本函数返回模板字符串，脚本内不得出现反引号（会提前终结字符串）。
 */
export function buildYamlCheckDriverSource(): string {
  return `import { readFileSync } from 'node:fs'

const arg = JSON.parse(readFileSync(process.argv[1], 'utf8'))
const { content, kind } = arg
function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}
let yamlMod = null
try {
  yamlMod = await import('yaml')
} catch {
  yamlMod = null
}
if (yamlMod === null) {
  emit({ ok: true, validated: false, unsupported: 'yaml' })
  process.exit(0)
}
const { parseDocument, isSeq, isMap, isScalar } = yamlMod
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (source) => ({ __jsExpr: source }) }
let doc
try {
  doc = parseDocument(content, { schema: 'core', customTags: [JS_TAG], prettyErrors: false })
} catch (err) {
  emit({ ok: false, validated: true, reason: String(err && err.message ? err.message : err).split('\\n')[0].slice(0, 300) })
  process.exit(0)
}
const problems = [].concat(doc.errors || [], doc.warnings || [])
if (problems.length > 0) {
  const first = problems[0]
  const msg = String(first && first.message ? first.message : first).split('\\n')[0]
  emit({ ok: false, validated: true, reason: msg.slice(0, 300) })
  process.exit(0)
}
if ((kind === 'patch' || kind === 'root') && doc.contents !== null && !isSeq(doc.contents)) {
  emit({ ok: false, validated: true, reason: 'top-level must be a YAML sequence' })
  process.exit(0)
}
const entryWarnings = []
if (kind === 'patch' && doc.contents !== null && isSeq(doc.contents)) {
  const items = doc.contents.items || []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!isMap(item)) {
      entryWarnings.push('entry #' + String(i + 1) + ' is not a mapping')
      continue
    }
    const keys = (item.items || []).map((pair) => (isScalar(pair.key) ? String(pair.key.value) : '')).filter((k) => k !== '')
    if (keys.indexOf('insert') < 0 && keys.indexOf('id') < 0) {
      entryWarnings.push('entry #' + String(i + 1) + ' has neither id nor insert (DSH ignores it)')
    }
  }
}
emit({ ok: true, validated: true, entryWarnings })
`
}

/** 用 DSH 的 node 运行时跑一次 YAML 校验（结果经临时参数文件传递，避免命令行长度限制）。 */
export function validateYamlWithRuntime(content: string, kind: YamlKind, runtime: SessionRepairRuntime): Promise<YamlCheck> {
  return new Promise((resolvePromise) => {
    let dir = ''
    const cleanup = (): void => {
      if (dir === '') return
      const target = dir
      dir = ''
      try {
        rmSync(target, { recursive: true, force: true })
      } catch {
        // 临时目录清理失败不影响校验结果
      }
    }
    try {
      dir = mkdtempSync(join(tmpdir(), 'dsh-yaml-args-'))
      const argsPath = join(dir, 'args.json')
      writeFileSync(argsPath, JSON.stringify({ content, kind }), 'utf8')
      const child = spawn(runtime.nodePath, ['--input-type=module', '-e', buildYamlCheckDriverSource(), argsPath], {
        cwd: runtime.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: refreshedEnv(),
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', () => {
        cleanup()
        resolvePromise({ ok: true, validated: false, reason: 'YAML 校验驱动启动失败' })
      })
      child.on('close', () => {
        cleanup()
        const lastLine = stdout.trim().split('\n').pop() ?? ''
        try {
          const parsed = JSON.parse(lastLine) as { ok?: unknown; validated?: unknown; reason?: unknown; unsupported?: unknown; entryWarnings?: unknown }
          if (parsed.unsupported !== undefined) {
            const detail = typeof parsed.unsupported === 'string' ? parsed.unsupported : JSON.stringify(parsed.unsupported)
            resolvePromise({ ok: true, validated: false, reason: `DSH 安装里未找到 yaml 解析器（${detail}）` })
            return
          }
          resolvePromise({
            ok: parsed.ok === true,
            validated: parsed.validated === true,
            reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
            entryWarnings: Array.isArray(parsed.entryWarnings) ? parsed.entryWarnings.map((w) => String(w)) : undefined,
          })
        } catch {
          const detail = stderr.trim().split('\n')[0] ?? ''
          resolvePromise({ ok: true, validated: false, reason: detail !== '' ? detail.slice(0, 200) : 'YAML 校验驱动输出无法解析' })
        }
      })
    } catch (err) {
      cleanup()
      resolvePromise({ ok: true, validated: false, reason: err instanceof Error ? err.message : String(err) })
    }
  })
}

/* -------------------------------------------------------------------------- */
/* 配置修复                                                                    */
/* -------------------------------------------------------------------------- */

export type ConfigItemStatus = 'ok' | 'fixed' | 'restored' | 'reported' | 'refused' | 'skipped'

export interface ConfigRepairItem {
  id: string
  path: string
  scope: 'profile' | 'storages' | 'root'
  status: ConfigItemStatus
  /** 机器可读结果码（UI 按 code 映射 i18n 文案；detail 是中文诊断说明）。 */
  code: string
  /** 本次实际执行的动作：restore-from-backup / recreate-default / bridge-entry-added / dsh-fix-disable-healed 等。 */
  actions: string[]
  detail?: string
  /** 从哪个备份目录恢复（restored 时）。 */
  backupUsed?: string
  /** 改写前原件归档位置（仅损坏文件被改写/留档时）。 */
  archivedTo?: string
}

export interface ConfigRepairIssues {
  /** 磁盘上存在、但 workspace.json 未登记的顶层会话（只报告，不改动；可能不显示在面板）。 */
  unregisteredSessions: string[]
  /** workspace.json 登记了、但磁盘上不存在会话目录的 id（只报告；DSH 会自行忽略）。 */
  missingSessions: string[]
  /** cordis.patch.yml 条目形状告警（只报告，不改写）。 */
  patchEntryWarnings: string[]
  /** 只做了保守结构检查（未用 DSH YAML 解析器校验）的文件相对路径。 */
  yamlUnvalidated: string[]
}

export interface ConfigRepairSummary {
  /** true＝没有 refused 项且无异常错误；apply=false 时还要求没有 reported（即未发现问题）。 */
  ok: boolean
  /** 是否真写盘（false＝只读诊断）。 */
  apply: boolean
  home: string
  profile: string
  profileDir: string
  /** 本次实际写入了归档的目录（没归档任何文件时为空串）。 */
  archiveDir: string
  fixed: number
  restored: number
  reported: number
  refused: number
  items: ConfigRepairItem[]
  issues: ConfigRepairIssues
  warnings: string[]
  errors: string[]
}

export interface ConfigRepairOptions {
  home: string
  /** profile 名（白名单归一；缺省/非法 → web）。 */
  profile?: string
  /** 改写前原件归档目录；缺省在 home 旁建 `<home>-config-archive-<时间戳>`（仅发生归档时创建）。 */
  archiveDir?: string
  /** 是否写盘（默认 true；false＝只读诊断，报告问题但不改任何文件）。 */
  apply?: boolean
  /** 损坏/缺失时是否允许从历史持久备份恢复（默认 true）。 */
  restoreFromBackup?: boolean
  /** 桥接包版本（透传 writeBridgeFiles；缺省 0.0.0）。 */
  bridgeVersion?: string
  /** 桥接安装形态；缺省按现有补丁/链接推断（package 或 path）。 */
  bridgeInstallMode?: BridgeInstallMode
  /**
   * 是否允许补写桥接条目/桥接包（默认 true）。
   * 插件桥接总开关 `settings.bridgeEnabled` 关闭时必须传 false：修复不得把桥接悄悄重新装上——
   * 此时跳过桥接条目/包写入与 dsh-fix 禁用块清理，且从备份恢复补丁时会先摘除备份里的桥接条目；
   * 其它配置与会话修复照常执行。
   */
  ensureBridge?: boolean
  /** YAML 校验运行时覆盖：undefined＝自动探测；null＝禁用并退化为结构检查；对象＝直接使用。 */
  yamlRuntime?: SessionRepairRuntime | null
  /** 测试注入：替换 YAML 校验器（缺省走 DSH 运行时 + 结构兜底）。 */
  validateYaml?: YamlValidator
  /** 额外的备份目录（用户把备份放到自定义位置时，由调用方显式传入）；默认扫描 home 同级。 */
  extraBackupDirs?: string[]
  /**
   * v3.2.1：用户指定的恢复来源备份目录。非空时把它排到候选列表最前（配置恢复优先用它；
   * 其它历史备份仅在后备位置）。目录不存在或缺少可读 manifest 时追加警告并回退通常顺序。
   */
  preferredBackupDir?: string
  /** 排除的备份目录（例如不希望把刚建的备份当作恢复来源）；默认不排除。 */
  excludeBackupDirs?: string[]
  now?: Date
}

interface ConfigFileCheck {
  ok: boolean
  reason?: string
  warnings?: string[]
}

interface SimpleConfigRule {
  id: string
  path: string
  rel: string
  scope: 'profile' | 'root'
  validate: (content: string) => ConfigFileCheck | Promise<ConfigFileCheck>
  onMissing: 'restore-or-default' | 'restore-or-refuse' | 'report' | 'skip'
  onCorrupt: 'restore-or-default' | 'restore-or-refuse' | 'report'
  defaultContent?: string
  codes: { ok: string; restored: string; recreated: string; missing: string; corrupt: string; refused: string }
}

interface RepairContext {
  apply: boolean
  restoreFromBackup: boolean
  backups: BackupDirInfo[]
  archiveFile: (file: string, rel: string) => string | undefined
  warnings: string[]
}

/** 原子写文本（先临时文件再 rename）：写一半崩掉不会留下半个配置。 */
function atomicWriteText(file: string, content: string): void {
  const tmp = `${file}.repair-tmp-${process.pid}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
}

function parseJsonObject(content: string): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  if (!isRecord(parsed)) return { ok: false, reason: '顶层不是 JSON 对象' }
  return { ok: true, value: parsed }
}

/** 在备份列表（时间倒序）里找第一个满足校验的 `rel` 文件内容。 */
async function findValidBackupContent(
  backups: BackupDirInfo[],
  rel: string,
  validate: (content: string) => boolean | Promise<boolean>,
): Promise<{ backupDir: string; content: string } | null> {
  for (const backup of backups) {
    if (!backup.valid) continue
    const file = join(backup.dir, ...rel.split('/'))
    if (!existsSync(file)) continue
    let content: string
    try {
      content = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (await validate(content)) return { backupDir: backup.dir, content }
  }
  return null
}

/* ---- workspace.json 与 sessions 的一致性（只报告/仅从备份恢复，绝不删会话或登记） ---- */

interface WorkspaceSnapshot {
  workspaceIds: string[]
  /** 存储域版本（v3 = 工作区通过 defaultEnvironmentId 拥有环境）。 */
  version: number
  workspaces: Map<string, { path: string; resources: string[]; sessionIds: string[] }>
  archived: string[]
  pinned: string[]
}

function parseWorkspaceSnapshot(content: string): { ok: true; snap: WorkspaceSnapshot } | { ok: false; reason: string } {
  let root: unknown
  try {
    root = JSON.parse(content)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  if (!isRecord(root)) return { ok: false, reason: '顶层不是 JSON 对象' }
  const tables = isRecord(root.tables) ? root.tables : null
  if (tables === null) return { ok: false, reason: '缺少 tables 字段' }
  const wsTable = isRecord(tables.workspaces) ? tables.workspaces : {}
  const envTable = isRecord(tables.environments) ? tables.environments : {}
  const unit = isRecord(root.unit) ? root.unit : null
  const version = unit !== null && typeof unit.version === 'number' ? unit.version : 0
  const global = isRecord(root.global) ? root.global : {}
  const workspaces = new Map<string, { path: string; resources: string[]; sessionIds: string[] }>()
  const envOwners = new Map<string, string>()
  for (const [id, raw] of Object.entries(wsTable)) {
    if (!isRecord(raw)) return { ok: false, reason: `workspaces.${id} 不是对象` }
    let workspacePath = typeof raw.path === 'string' ? raw.path : ''
    let resources: string[] = workspacePath !== '' ? [workspacePath] : []
    const envId = typeof raw.defaultEnvironmentId === 'string' ? raw.defaultEnvironmentId : ''
    if (version >= 3 || envId !== '') {
      // DSH 0.4.0 的 workspace v3：缺 defaultEnvironmentId / 环境记录不完整都会被启动校验拒绝，
      // 这里判为无效，避免修复流程把坏文件当「有效」或拿它做恢复候选。
      if (envId === '') return { ok: false, reason: `workspaces.${id} 缺少 defaultEnvironmentId` }
      const owner = envOwners.get(envId)
      if (owner !== undefined) return { ok: false, reason: `环境 ${envId} 同时被工作区 ${owner} 与 ${id} 引用` }
      envOwners.set(envId, id)
      const env = envTable[envId]
      if (!isRecord(env)) return { ok: false, reason: `workspaces.${id} 引用的环境 ${envId} 不存在` }
      const envResources = Array.isArray(env.resources) ? env.resources : []
      const dirs: string[] = []
      for (const resource of envResources) {
        if (!isRecord(resource) || resource.kind !== 'dir' || typeof resource.path !== 'string' || resource.path === '') {
          return { ok: false, reason: `环境 ${envId} 的 resources 不是有效的目录列表` }
        }
        dirs.push(resource.path)
      }
      if (dirs.length === 0) return { ok: false, reason: `环境 ${envId} 没有目录资源` }
      resources = dirs
      workspacePath = dirs[0] ?? ''
    }
    workspaces.set(id, { path: workspacePath, resources, sessionIds: stringArray(raw.sessionIds) })
  }
  const workspaceIds = stringArray(global.workspaceIds)
  for (const id of workspaces.keys()) if (!workspaceIds.includes(id)) workspaceIds.push(id)
  return {
    ok: true,
    snap: {
      workspaceIds,
      version,
      workspaces,
      archived: stringArray(global.archivedSessionIds),
      pinned: stringArray(global.pinnedSessionIds),
    },
  }
}

/** 扫描 sessions/ 下含会话日志的目录：all＝全部会话目录名；topLevel＝顶层会话（`session-*`，可挂到工作区）。 */
function scanSessionDirs(home: string): { topLevel: string[]; all: Set<string> } {
  const root = join(home, 'sessions')
  const topLevel = new Set<string>()
  const all = new Set<string>()
  const isLog = (name: string): boolean => name === SESSION_FILE_V4 || name === SESSION_FILE_V3 || name === SESSION_FILE_V0
  const walk = (dir: string, depth: number): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (depth > 0 && entries.some((entry) => entry.isFile() && isLog(entry.name))) {
      const id = basename(dir)
      all.add(id)
      const parentName = basename(dirname(dir))
      // 顶层会话的目录名是 `session-<uuid>`；子代理会话是裸 UUID（origin:'subagent'），不该出现在工作区登记里。
      // `_no-cwd` 分组下的会话没有 cwd，无法挂到任何工作区，也不算「漏登记」。
      if (/^session-/.test(id) && parentName !== '_no-cwd') topLevel.add(id)
      return
    }
    if (depth >= 3) return
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(dir, entry.name), depth + 1)
    }
  }
  walk(root, 0)
  return { topLevel: [...topLevel].sort(), all }
}

function workspaceRegisteredIds(snap: WorkspaceSnapshot): Set<string> {
  const ids = new Set<string>([...snap.archived, ...snap.pinned])
  for (const ws of snap.workspaces.values()) for (const id of ws.sessionIds) ids.add(id)
  return ids
}

function diffWorkspace(snap: WorkspaceSnapshot, disk: { topLevel: string[]; all: Set<string> }): { unregistered: string[]; missing: string[] } {
  const registered = workspaceRegisteredIds(snap)
  const unregistered = disk.topLevel.filter((id) => !registered.has(id))
  const missing = new Set<string>()
  for (const ws of snap.workspaces.values()) {
    for (const id of ws.sessionIds) if (!disk.all.has(id)) missing.add(id)
  }
  return { unregistered, missing: [...missing].sort() }
}

/**
 * 候选备份的 workspace.json 是否「只增不减」地覆盖当前登记，并补回至少一个未登记会话。
 * 只有满足该条件才允许从备份恢复——否则恢复旧 workspace.json 可能反而丢掉新建的工作区/会话。
 */
function workspaceCovers(current: WorkspaceSnapshot, candidate: WorkspaceSnapshot, unregistered: string[]): boolean {
  for (const wsId of current.workspaceIds) {
    if (!candidate.workspaces.has(wsId)) return false
  }
  for (const wsId of current.workspaces.keys()) {
    if (!candidate.workspaces.has(wsId)) return false
  }
  for (const [wsId, cur] of current.workspaces) {
    const cand = candidate.workspaces.get(wsId)
    if (cand === undefined) return false
    if (cur.path !== '' && cand.path !== '' && cur.path !== cand.path) return false
    // v3 的多个目录资源都属于工作区环境；只增不减也意味着不能拿缺少当前目录的旧备份覆盖。
    for (const resource of cur.resources) if (!cand.resources.includes(resource)) return false
    for (const id of cur.sessionIds) if (!cand.sessionIds.includes(id)) return false
  }
  for (const id of current.archived) if (!candidate.archived.includes(id)) return false
  for (const id of current.pinned) if (!candidate.pinned.includes(id)) return false
  const candidateRegistered = workspaceRegisteredIds(candidate)
  return unregistered.some((id) => candidateRegistered.has(id))
}

/* ---- 简单配置文件（package.json / cordis.yml / pnpm-workspace.yaml / 根配置）的通用处置 ---- */

async function handleSimpleConfigReply(
  rule: SimpleConfigRule,
  ctx: RepairContext,
  item: ConfigRepairItem,
  content: string | null,
  reason: string | undefined,
): Promise<ConfigRepairItem> {
  const broken = content !== null
  const handling = broken ? rule.onCorrupt : rule.onMissing
  if (handling === 'skip') {
    item.status = 'skipped'
    item.code = rule.codes.missing
    item.detail = '文件不存在（跳过）'
    return item
  }
  if (handling === 'report') {
    item.status = 'reported'
    item.code = broken ? rule.codes.corrupt : rule.codes.missing
    item.detail = broken ? `解析失败：${reason ?? '未知错误'}` : '文件不存在'
    return item
  }
  if (!ctx.apply) {
    item.status = 'reported'
    item.code = broken ? rule.codes.corrupt : rule.codes.missing
    item.detail = broken ? `解析失败：${reason ?? '未知错误'}（只读诊断，未改动）` : '文件不存在（只读诊断，未改动）'
    return item
  }
  const archivedTo = broken ? ctx.archiveFile(rule.path, rule.rel) : undefined
  if (ctx.restoreFromBackup) {
    const found = await findValidBackupContent(ctx.backups, rule.rel, async (c) => (await rule.validate(c)).ok)
    if (found !== null) {
      mkdirSync(dirname(rule.path), { recursive: true })
      atomicWriteText(rule.path, found.content)
      item.status = 'restored'
      item.code = rule.codes.restored
      item.actions.push('restore-from-backup')
      item.backupUsed = found.backupDir
      item.archivedTo = archivedTo
      item.detail = broken
        ? `解析失败（${reason ?? '未知错误'}），已从备份恢复：${found.backupDir}`
        : `文件缺失，已从备份恢复：${found.backupDir}`
      return item
    }
  }
  if (handling === 'restore-or-default' && rule.defaultContent !== undefined) {
    mkdirSync(dirname(rule.path), { recursive: true })
    atomicWriteText(rule.path, rule.defaultContent)
    item.status = 'fixed'
    item.code = rule.codes.recreated
    item.actions.push('recreate-default')
    item.archivedTo = archivedTo
    item.detail = broken ? `解析失败（${reason ?? '未知错误'}），已重建默认内容` : '文件缺失，已重建默认内容'
    return item
  }
  // restore-or-refuse（或没有安全默认内容）：拒绝自动改写，原文件保持不动
  ctx.warnings.push(`${rule.rel}: 无法自动恢复（没有可用备份）`)
  item.status = 'refused'
  item.code = rule.codes.refused
  item.archivedTo = archivedTo
  item.detail = broken
    ? `解析失败（${reason ?? '未知错误'}）且没有可用备份；原文件未改动${archivedTo !== undefined ? `（原件已留档：${archivedTo}）` : ''}`
    : '文件缺失且没有可用备份；未自动重建'
  return item
}

async function repairSimpleConfig(rule: SimpleConfigRule, ctx: RepairContext): Promise<ConfigRepairItem> {
  const item: ConfigRepairItem = { id: rule.id, path: rule.path, scope: rule.scope, status: 'ok', code: rule.codes.ok, actions: [] }
  let content: string | null = null
  let readError = ''
  if (existsSync(rule.path)) {
    try {
      content = readFileSync(rule.path, 'utf8')
    } catch (err) {
      readError = err instanceof Error ? err.message : String(err)
    }
  }
  if (readError !== '') {
    item.status = 'refused'
    item.code = rule.codes.refused
    item.detail = `读取失败：${readError}`
    return item
  }
  if (content === null) return handleSimpleConfigReply(rule, ctx, item, null, undefined)
  const check = await rule.validate(content)
  if (check.ok) {
    if (check.warnings !== undefined && check.warnings.length > 0) {
      item.detail = check.warnings.join('；')
      for (const w of check.warnings) ctx.warnings.push(`${rule.rel}: ${w}`)
    }
    return item
  }
  return handleSimpleConfigReply(rule, ctx, item, content, check.reason)
}

/* ---- 会话修复（基于 session-repair 引擎） ---- */

export type DshRepairPhase = 'backup' | 'restore' | 'session-check' | 'session-repair' | 'session-recheck' | 'config' | 'done'

export interface DshRepairProgress {
  phase: DshRepairPhase
  /** 会话预检/修复的进度（0 基已完成数 / 总数）。 */
  current?: number
  total?: number
  message?: string
}

/** 聊天记录修复结果摘要（旧「修复会话」弹窗里的数字，供新 UI 直接渲染）。 */
export interface SessionRepairOutcome {
  /** true＝驱动跑完且复核后无不可读/失败会话（只读诊断时为「未发现不可读会话」）。 */
  ok: boolean
  /** 运行时缺失或驱动失败时的可读原因（已有 i18n）。 */
  error?: string
  /** 参与检查的会话文件数。 */
  checked: number
  /** 实际修复并落盘的文件数。 */
  fixed: number
  /** 未改写而跳过的会话数（跨版本 deferred，由 DSH 打开时自行迁移）。 */
  skipped: number
  /** 处理失败数（解码错误/写入失败）。 */
  failed: number
  /** 复核后仍不可读的会话数。 */
  stillBroken: number
  /** 预检时不可读的会话数。 */
  brokenBefore: number
  /** 跨版本 deferred 会话数。 */
  deferred: number
  /** 最终一轮（复核或预检）的逐文件结果。 */
  items: SessionRepairItem[]
  /** 本次修复落盘的会话文件路径。 */
  fixedFiles: string[]
  /** 逐文件原文件备份目录（修复模式写入；持久备份之外的第二层保险）。 */
  originalsDir?: string
  /** 修复后的复核摘要。 */
  recheck?: { total: number; ok: number; broken: number; errors: number; deferred: number }
}

export interface SessionRepairOptions {
  home: string
  /** 已创建好的持久手动备份目录；缺省且需要修复时自动先建一份手动持久备份（保证「先备份再修复」）。 */
  backupDir?: string
  /** 逐文件原文件备份目录；缺省 `<backupDir>/session-repair-backup`。 */
  originalsDir?: string
  /** 是否执行修复（默认 true；false＝只读预检）。 */
  apply?: boolean
  /** 运行时覆盖：undefined＝自动探测；null＝禁用（测试用）。 */
  runtime?: SessionRepairRuntime | null
  now?: Date
  onProgress?: (progress: DshRepairProgress) => void
}

function emptySessionOutcome(checked: number): SessionRepairOutcome {
  return {
    ok: false,
    checked,
    fixed: 0,
    skipped: 0,
    failed: 0,
    stillBroken: 0,
    brokenBefore: 0,
    deferred: 0,
    items: [],
    fixedFiles: [],
  }
}

/**
 * 聊天记录修复：只读预检 →（需要时）修复 → 只读复核。
 * - 修复模式逐文件先写 `.bak` 到 `originalsDir`，改完用 DSH 自带格式链复验通过才落盘（引擎自身保证）；
 * - 跨版本会话（deferred）只报告不改写；
 * - 需要修复但调用方没给 `backupDir` 时，这里自动先建一份手动持久备份（失败则不修，返回错误）。
 */
export async function repairDshSessions(opts: SessionRepairOptions): Promise<SessionRepairOutcome> {
  const home = resolve(opts.home)
  const apply = opts.apply !== false
  const files = findSessionFiles(home)
  if (files.length === 0) return { ...emptySessionOutcome(0), ok: true }
  opts.onProgress?.({ phase: 'session-check', current: 0, total: files.length })

  let runtime: SessionRepairRuntime | null = null
  let runtimeError = ''
  if (opts.runtime === undefined) {
    const resolved = resolveSessionRepairRuntime()
    if (resolved.ok) runtime = resolved.runtime
    else runtimeError = resolved.error
  } else if (opts.runtime !== null) {
    runtime = opts.runtime
  } else {
    runtimeError = '会话修复运行时不可用（已禁用）'
  }
  if (runtime === null) {
    return { ...emptySessionOutcome(files.length), error: runtimeError, skipped: files.length }
  }

  const sessionsRoot = join(home, 'sessions')
  const pre = await runSessionRepairDriver(runtime, { mode: 'check', sessionsRoot, files })
  if (!pre.ok) {
    return { ...emptySessionOutcome(files.length), error: pre.error }
  }
  const brokenBefore = pre.summary.broken
  const preErrors = pre.summary.errors
  const preDeferred = pre.summary.deferred
  const preOutcome: SessionRepairOutcome = {
    ok: brokenBefore === 0 && preErrors === 0,
    checked: pre.summary.total,
    fixed: 0,
    skipped: preDeferred,
    failed: preErrors,
    stillBroken: brokenBefore,
    brokenBefore,
    deferred: preDeferred,
    items: pre.summary.items,
    fixedFiles: [],
  }
  // 只读诊断（apply=false）或预检全可读：不改写任何文件，直接返回（发现不可读时 ok=false，stillBroken 给出数量）
  if (!apply || brokenBefore === 0) return preOutcome

  // 需要修复：先确保有持久备份（调用方已建则复用；否则自动新建手动持久备份）
  let backupDir = opts.backupDir ?? ''
  if (backupDir === '') {
    try {
      opts.onProgress?.({ phase: 'backup', message: '先创建手动持久备份' })
      const created = await backupManualDshData(home, { now: opts.now })
      backupDir = created.backupDir
    } catch (err) {
      return {
        ...preOutcome,
        ok: false,
        error: `修复前备份失败，已中止会话修复：${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }
  const originalsDir = opts.originalsDir ?? join(backupDir, 'session-repair-backup')

  let done = 0
  opts.onProgress?.({ phase: 'session-repair', current: 0, total: files.length })
  const rep = await runSessionRepairDriver(
    runtime,
    { mode: 'repair', sessionsRoot, backupDir: originalsDir, files },
    () => {
      done += 1
      opts.onProgress?.({ phase: 'session-repair', current: done, total: files.length })
    },
  )
  const fixedFiles = rep.ok ? rep.summary.items.filter((item) => item.status === 'fixed').map((item) => item.path) : []
  if (!rep.ok) {
    return {
      ok: false,
      error: rep.error,
      checked: pre.summary.total,
      fixed: 0,
      skipped: preDeferred,
      failed: preErrors,
      stillBroken: brokenBefore,
      brokenBefore,
      deferred: preDeferred,
      items: pre.summary.items,
      fixedFiles,
      originalsDir,
    }
  }

  opts.onProgress?.({ phase: 'session-recheck', current: 0, total: files.length })
  const recheck = await runSessionRepairDriver(runtime, { mode: 'check', sessionsRoot, files })
  if (!recheck.ok) {
    return {
      ok: false,
      error: recheck.error,
      checked: rep.summary.total,
      fixed: rep.summary.fixed,
      skipped: rep.summary.deferred,
      failed: rep.summary.errors,
      stillBroken: rep.summary.broken,
      brokenBefore,
      deferred: rep.summary.deferred,
      items: rep.summary.items,
      fixedFiles,
      originalsDir,
    }
  }
  const failed = Math.max(rep.summary.errors, recheck.summary.errors)
  const stillBroken = recheck.summary.broken
  return {
    ok: stillBroken === 0 && failed === 0,
    checked: recheck.summary.total,
    fixed: rep.summary.fixed,
    skipped: recheck.summary.deferred,
    failed,
    stillBroken,
    brokenBefore,
    deferred: recheck.summary.deferred,
    items: recheck.summary.items,
    fixedFiles,
    originalsDir,
    recheck: {
      total: recheck.summary.total,
      ok: recheck.summary.ok,
      broken: recheck.summary.broken,
      errors: recheck.summary.errors,
      deferred: recheck.summary.deferred,
    },
  }
}

/* ---- 配置修复主流程 ---- */

interface PatchAndBridgeOutcome {
  patchItem: ConfigRepairItem
  bridgeItem?: ConfigRepairItem
}

function bridgeEntryName(content: string): string | null {
  const index = content.search(/id:\s*["']?dsh-obsidian-bridge["']?/)
  if (index < 0) return null
  const match = /name:\s*["']?([^\s"']+)["']?/.exec(content.slice(index, index + 400))
  return match === null ? null : match[1]
}

/** 推断桥接安装形态：补丁条目 name 为裸包名、或 profile 下已有 node_modules 链接 → package；否则 path。 */
function inferBridgeInstallMode(patchContent: string, profileDir: string): BridgeInstallMode {
  if (bridgeEntryName(patchContent) === BRIDGE_ENTRY_ID) return 'package'
  if (existsSync(bridgePackageLinkPath(profileDir))) return 'package'
  return 'path'
}

/**
 * 补丁里是否存在「只有 id、没有 name」的桥接顶层块（例如用户手工写的 `- id: dsh-obsidian-bridge / disabled: true`）。
 * 这种形态下 `writeBridgeFiles` 的 upsert 会从 id 之后找第一个 `name:` 行，可能误改到下一个条目的 name；
 * 自动修复必须拒绝改写，而不是冒险破坏用户其它配置。dsh-fix 残留块会先被 `removeDshFixDisable` 清掉，不受此限。
 */
function hasBridgeOverrideWithoutName(content: string): boolean {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let i = 0
  while (i < lines.length) {
    if (!/^-(\s|$)/.test(lines[i])) {
      i += 1
      continue
    }
    let end = i + 1
    while (end < lines.length && !/^-(\s|$)/.test(lines[end])) end += 1
    const block = lines.slice(i, end)
    const hasId = block.some((line) => /^\s*-\s+id:\s*["']?dsh-obsidian-bridge["']?\s*$/.test(line))
    const hasName = block.some((line) => /^\s*name:\s*\S/.test(line))
    if (hasId && !hasName) return true
    i = end
  }
  return false
}

/**
 * 配置检查与修复（v3.2.0 引入「备份与修复」时的配置部分；v3.2.1 起服务于「从备份修复」）。
 *
 * 自动修（可逆，写前先归档原件，写后复验）：
 * - `cordis.patch.yml`：缺失 → 备份恢复 / 用桥接条目新建；有效但缺桥接条目或残留 dsh-fix 禁用块 →
 *   `writeBridgeFiles` 幂等重写条目（同时补齐桥接包文件）；损坏 → 归档原件后从最近有效备份恢复，无备份则拒绝；
 * - `cordis.yml`：损坏/缺失 → 备份恢复，否则重建空根 `[]`（DSH 根条目列表，插件层由补丁组成）；
 * - `package.json`：损坏/缺失 → 从有效备份恢复，无备份则拒绝（不猜 bundles）；
 * - `storages/workspace.json`：损坏/缺失 → 从有效备份恢复；有效但漏登记磁盘会话 → 仅在备份「只增不减」覆盖时恢复；
 * - profile 目录整体缺失 → 尝试从备份恢复四个关键配置文件后继续检查。
 * 只报告：workspace 登记不一致（不改登记、不删会话）、`cordis.patch.yml` 条目形状告警、
 * `pnpm-workspace.yaml` 与根 `settings.yaml` / `.credentials.yaml` 解析问题。
 * 拒绝：无有效备份可恢复的关键文件（原文件保持不动，返回 `refused` 与备份/留档信息）。
 */
export async function repairDshConfig(opts: ConfigRepairOptions): Promise<ConfigRepairSummary> {
  const home = resolve(opts.home)
  const profile = normalizeProfile(opts.profile)
  const apply = opts.apply !== false
  const restoreFromBackup = opts.restoreFromBackup !== false
  // 桥接总开关关闭时，修复不得补写桥接条目/桥接包（否则等于把用户关掉的桥接重新装上）
  const ensureBridge = opts.ensureBridge !== false
  const now = opts.now ?? new Date()
  const profileDir = join(home, 'profiles', profile)
  const profileRel = `profiles/${profile}`
  const archiveDir = opts.archiveDir !== undefined && opts.archiveDir !== '' ? resolve(opts.archiveDir) : join(dirname(home), `${basename(home)}-config-archive-${backupTimestamp(now)}`)
  const issues: ConfigRepairIssues = { unregisteredSessions: [], missingSessions: [], patchEntryWarnings: [], yamlUnvalidated: [] }
  const warnings: string[] = []
  const errors: string[] = []
  const items: ConfigRepairItem[] = []

  // ---- YAML 校验：运行时（优先 DSH 自带解析器）与缓存 ----
  let runtime: SessionRepairRuntime | null = null
  let runtimeNote = ''
  if (opts.validateYaml === undefined) {
    if (opts.yamlRuntime === null) {
      runtimeNote = 'YAML 运行时已禁用，退化为保守结构检查'
    } else if (opts.yamlRuntime !== undefined) {
      runtime = opts.yamlRuntime
    } else {
      const resolved = resolveSessionRepairRuntime()
      if (resolved.ok) runtime = resolved.runtime
      else runtimeNote = `YAML 校验运行时不可用（${resolved.error}），退化为保守结构检查`
    }
  }
  const yamlCache = new Map<string, YamlCheck>()
  const checkYaml: YamlValidator = async (content, kind) => {
    if (opts.validateYaml !== undefined) return opts.validateYaml(content, kind)
    const key = `${kind}\u0000${content}`
    const cached = yamlCache.get(key)
    if (cached !== undefined) return cached
    let result: YamlCheck
    if (runtime !== null) {
      const viaDsh = await validateYamlWithRuntime(content, kind, runtime)
      if (viaDsh.validated) {
        result = viaDsh
      } else {
        const basic = basicYamlCheck(content, kind)
        result = basic.ok ? { ok: true, validated: false, reason: viaDsh.reason } : basic
      }
    } else {
      result = basicYamlCheck(content, kind)
    }
    yamlCache.set(key, result)
    return result
  }
  const noteUnvalidated = (rel: string, check: YamlCheck): void => {
    if (check.validated) return
    if (!issues.yamlUnvalidated.includes(rel)) issues.yamlUnvalidated.push(rel)
  }

  // ---- 备份候选（时间倒序；用于「从最近有效备份恢复」） ----
  const preferredRaw = String(opts.preferredBackupDir ?? '').trim()
  // v3.4.2：允许传手动复制备份的外层目录（数据在 .dsh/dsh 子目录）→ 解析到实际数据根
  const preferredDir = preferredRaw === '' ? '' : (resolveBackupDataDir(preferredRaw) ?? preferredRaw)
  const extraDirs = [...(opts.extraBackupDirs ?? [])]
  if (preferredDir !== '' && !extraDirs.some((d) => resolve(d) === resolve(preferredDir))) extraDirs.push(preferredDir)
  const allBackups = await listDshBackups(home, { extraDirs })
  const excluded = new Set((opts.excludeBackupDirs ?? []).map((d) => resolve(d)))
  let backups = allBackups.filter((info) => !excluded.has(resolve(info.dir)))

  // v3.2.1「从备份修复」：用户指定的备份排到最前（配置恢复优先用它；其余备份仍作后备）。
  if (preferredDir !== '') {
    const wanted = resolve(preferredDir)
    const hitIndex = backups.findIndex((info) => resolve(info.dir) === wanted)
    if (hitIndex === -1) {
      warnings.push(`指定的恢复来源备份不可用（未找到或缺少可读 manifest）：${wanted}；将按最近的有效备份恢复`)
    } else {
      const [hit] = backups.splice(hitIndex, 1)
      if (!hit.valid) {
        warnings.push(`指定的恢复来源备份缺少可读 manifest（仅能做聊天记录修复参考，不能恢复配置）：${hit.dir}；配置恢复将改用其它有效备份`)
      }
      backups = [hit, ...backups]
    }
  }

  // ---- 归档（每个文件只归档一次；有写盘才创建目录） ----
  const archivedOnce = new Map<string, string>()
  let archiveUsed = false
  const archiveFile = (file: string, rel: string): string | undefined => {
    if (!apply) return undefined
    const previous = archivedOnce.get(file)
    if (previous !== undefined) return previous
    if (!existsSync(file)) return undefined
    const dest = join(archiveDir, ...rel.split('/'))
    try {
      mkdirSync(dirname(dest), { recursive: true })
      let target = dest
      for (let i = 2; existsSync(target); i += 1) target = `${dest}.${i}`
      copyFileSync(file, target)
      archiveUsed = true
      archivedOnce.set(file, target)
      return target
    } catch (err) {
      warnings.push(`归档原件失败（${rel}）：${err instanceof Error ? err.message : String(err)}`)
      return undefined
    }
  }
  const ctx: RepairContext = { apply, restoreFromBackup, backups, archiveFile, warnings }

  if (runtimeNote !== '') warnings.push(runtimeNote)
  if (backups.length === 0 && restoreFromBackup) warnings.push('未找到可用的历史备份；只做本地校验与可安全重建的修复')

  // ---- 校验器 ----
  const validatePackageJson = (content: string): ConfigFileCheck => {
    const parsed = parseJsonObject(content)
    if (!parsed.ok) return { ok: false, reason: parsed.reason }
    const configWarnings: string[] = []
    if (typeof parsed.value.name !== 'string' || parsed.value.name === '') configWarnings.push('缺少 name 字段')
    const dsh = isRecord(parsed.value.dsh) ? parsed.value.dsh : null
    const profileSection = dsh !== null && isRecord(dsh.profile) ? dsh.profile : null
    const bundles = profileSection !== null ? profileSection.bundles : undefined
    if (!Array.isArray(bundles) || bundles.length === 0) configWarnings.push('dsh.profile.bundles 缺失或为空（DSH 可能加载不到任何插件层）')
    return { ok: true, warnings: configWarnings }
  }
  const yamlRuleValidator =
    (kind: YamlKind, rel: string) =>
    async (content: string): Promise<ConfigFileCheck> => {
      const check = await checkYaml(content, kind)
      noteUnvalidated(rel, check)
      return { ok: check.ok, reason: check.reason, warnings: check.entryWarnings }
    }

  // ======================= profile 配置 =======================
  let profileReady = existsSync(profileDir)
  if (!profileReady) {
    const restoredFiles: string[] = []
    let usedBackup = ''
    if (apply && restoreFromBackup) {
      const keyFiles: Array<{ rel: string; valid: (content: string) => boolean | Promise<boolean> }> = [
        { rel: 'package.json', valid: (c) => validatePackageJson(c).ok },
        { rel: 'cordis.yml', valid: async (c) => (await checkYaml(c, 'root')).ok },
        { rel: 'cordis.patch.yml', valid: async (c) => (await checkYaml(c, 'patch')).ok },
        { rel: 'pnpm-workspace.yaml', valid: async (c) => (await checkYaml(c, 'generic')).ok },
      ]
      for (const keyFile of keyFiles) {
        const found = await findValidBackupContent(backups, `${profileRel}/${keyFile.rel}`, keyFile.valid)
        if (found === null) continue
        let restoredContent = found.content
        if (keyFile.rel === 'cordis.patch.yml' && !ensureBridge) {
          // 桥接关闭：从旧备份恢复补丁时先摘除桥接条目，避免恢复动作把桥接重新装上
          const stripped = removeBridgeEntryFromPatch(restoredContent)
          if (stripped.changed) {
            if (!(await checkYaml(stripped.content, 'patch')).ok) continue
            restoredContent = stripped.content
            warnings.push('桥接总开关关闭：从备份恢复的 cordis.patch.yml 已摘除桥接条目')
          }
        }
        mkdirSync(profileDir, { recursive: true })
        atomicWriteText(join(profileDir, keyFile.rel), restoredContent)
        restoredFiles.push(keyFile.rel)
        if (usedBackup === '') usedBackup = found.backupDir
      }
    }
    if (restoredFiles.length > 0) {
      profileReady = true
      items.push({
        id: 'profile',
        path: profileDir,
        scope: 'profile',
        status: 'restored',
        code: 'profile-restored-from-backup',
        actions: ['restore-profile-config'],
        backupUsed: usedBackup,
        detail: `profile 目录缺失，已从备份恢复关键配置：${restoredFiles.join('、')}`,
      })
    } else {
      items.push({
        id: 'profile',
        path: profileDir,
        scope: 'profile',
        status: 'reported',
        code: 'profile-missing',
        actions: [],
        detail: apply
          ? 'profile 目录不存在；新装或尚未初始化时可忽略，否则请从备份恢复或重新初始化 profile'
          : 'profile 目录不存在（只读诊断）',
      })
    }
  }

  if (profileReady) {
    const profilePath = (name: string): string => join(profileDir, name)
    // 1) package.json：关键清单，损坏只能从备份恢复（不猜 bundles）
    items.push(
      await repairSimpleConfig(
        {
          id: 'package-json',
          path: profilePath('package.json'),
          rel: `${profileRel}/package.json`,
          scope: 'profile',
          validate: validatePackageJson,
          onMissing: 'restore-or-refuse',
          onCorrupt: 'restore-or-refuse',
          codes: {
            ok: 'package-json-ok',
            restored: 'package-json-restored-from-backup',
            recreated: 'package-json-recreated',
            missing: 'package-json-missing',
            corrupt: 'package-json-corrupt',
            refused: 'package-json-unrecoverable',
          },
        },
        ctx,
      ),
    )
    // 2) cordis.yml：DSH profile 根（空条目列表），损坏时可安全重建为 []
    items.push(
      await repairSimpleConfig(
        {
          id: 'cordis-yml',
          path: profilePath('cordis.yml'),
          rel: `${profileRel}/cordis.yml`,
          scope: 'profile',
          validate: yamlRuleValidator('root', `${profileRel}/cordis.yml`),
          onMissing: 'restore-or-default',
          onCorrupt: 'restore-or-default',
          defaultContent:
            '# dsh profile root — an empty entry list. The tree is composed as patches:\n' +
            "# each bundle in package.json's dsh.profile.bundles, then cordis.patch.yml, then any\n" +
            '# --patch overlays. Edit cordis.patch.yml, not this file.\n[]\n',
          codes: {
            ok: 'cordis-yml-ok',
            restored: 'cordis-yml-restored-from-backup',
            recreated: 'cordis-yml-recreated',
            missing: 'cordis-yml-missing',
            corrupt: 'cordis-yml-corrupt',
            refused: 'cordis-yml-unrecoverable',
          },
        },
        ctx,
      ),
    )
    // 3) pnpm-workspace.yaml：只做可解析性报告（不动依赖配置）
    items.push(
      await repairSimpleConfig(
        {
          id: 'pnpm-workspace',
          path: profilePath('pnpm-workspace.yaml'),
          rel: `${profileRel}/pnpm-workspace.yaml`,
          scope: 'profile',
          validate: yamlRuleValidator('generic', `${profileRel}/pnpm-workspace.yaml`),
          onMissing: 'skip',
          onCorrupt: 'report',
          codes: {
            ok: 'pnpm-workspace-ok',
            restored: 'pnpm-workspace-restored-from-backup',
            recreated: 'pnpm-workspace-recreated',
            missing: 'pnpm-workspace-absent',
            corrupt: 'pnpm-workspace-invalid',
            refused: 'pnpm-workspace-unrecoverable',
          },
        },
        ctx,
      ),
    )
    // 4) cordis.patch.yml + 桥接条目/桥接包文件（本插件自己维护的部分，可安全幂等修复）
    const patchPath = profilePath('cordis.patch.yml')
    const patchRel = `${profileRel}/cordis.patch.yml`
    const bridgeModule = bridgeModulePath(profileDir)
    const bridgeModuleBefore = existsSync(bridgeModule)
    const bridgeReadyBefore = isBridgeInstalled(home, profile)
    const patchOutcome = await repairPatchAndBridge()
    items.push(patchOutcome.patchItem)
    if (patchOutcome.bridgeItem !== undefined) items.push(patchOutcome.bridgeItem)

    async function repairPatchAndBridge(): Promise<PatchAndBridgeOutcome> {
      const patchItem: ConfigRepairItem = { id: 'patch', path: patchPath, scope: 'profile', status: 'ok', code: 'patch-ok', actions: [] }
      let content: string | null = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : null
      let restored = false
      let restoredFrom = ''
      let refused = false
      const skippedBridge = (detail: string): ConfigRepairItem => ({
        id: 'bridge',
        path: bridgeModule,
        scope: 'profile',
        status: 'skipped',
        code: 'bridge-skipped-disabled',
        actions: [],
        detail,
      })
      // 桥接总开关关闭时：从备份恢复补丁前先摘除桥接条目，避免「修复」把用户关掉的桥接重新装上
      const stripForDisabledBridge = (text: string): { content: string; changed: boolean } =>
        ensureBridge ? { content: text, changed: false } : removeBridgeEntryFromPatch(text)

      const corruptReply = async (reason: string): Promise<void> => {
        patchItem.archivedTo = archiveFile(patchPath, patchRel)
        if (apply && restoreFromBackup) {
          const found = await findValidBackupContent(backups, patchRel, async (c) => (await checkYaml(c, 'patch')).ok)
          if (found !== null) {
            const stripped = stripForDisabledBridge(found.content)
            if ((await checkYaml(stripped.content, 'patch')).ok) {
              atomicWriteText(patchPath, stripped.content)
              content = stripped.content
              restored = true
              restoredFrom = found.backupDir
              patchItem.backupUsed = found.backupDir
              patchItem.actions.push('restore-from-backup')
              if (stripped.changed) {
                patchItem.actions.push('bridge-entry-stripped')
                warnings.push('桥接总开关关闭：从备份恢复的 cordis.patch.yml 已摘除桥接条目')
              }
              patchItem.detail =
                `原补丁无法解析（${reason}），已从备份恢复：${found.backupDir}` +
                (stripped.changed ? '（桥接关闭：已摘除备份里的桥接条目）' : '')
              return
            }
          }
        }
        refused = true
        patchItem.status = apply ? 'refused' : 'reported'
        patchItem.code = apply ? 'patch-corrupt-refused' : 'patch-corrupt'
        patchItem.detail =
          `原补丁无法解析（${reason}）` +
          (apply
            ? `且没有可用的有效备份；原文件未改动${patchItem.archivedTo !== undefined ? `（原件已留档：${patchItem.archivedTo}）` : ''}`
            : '（只读诊断，未改动）')
      }

      if (content === null) {
        // 缺失：先尝试从备份恢复（桥接关闭时摘除备份里的桥接条目）；恢复不到再按开关决定新建内容
        if (apply && restoreFromBackup) {
          const found = await findValidBackupContent(backups, patchRel, async (c) => (await checkYaml(c, 'patch')).ok)
          if (found !== null) {
            const stripped = stripForDisabledBridge(found.content)
            if ((await checkYaml(stripped.content, 'patch')).ok) {
              mkdirSync(profileDir, { recursive: true })
              atomicWriteText(patchPath, stripped.content)
              content = stripped.content
              restored = true
              restoredFrom = found.backupDir
              patchItem.backupUsed = found.backupDir
              patchItem.actions.push('restore-from-backup')
              if (stripped.changed) {
                patchItem.actions.push('bridge-entry-stripped')
                warnings.push('桥接总开关关闭：从备份恢复的 cordis.patch.yml 已摘除桥接条目')
              }
              patchItem.detail =
                `补丁缺失，已从备份恢复：${found.backupDir}` +
                (stripped.changed ? '（桥接关闭：已摘除备份里的桥接条目）' : '')
            }
          }
        }
        if (!apply) {
          patchItem.status = 'reported'
          patchItem.code = 'patch-missing'
          patchItem.detail = ensureBridge
            ? 'cordis.patch.yml 缺失（修复时将创建并写入桥接条目）'
            : 'cordis.patch.yml 缺失（修复时将创建空补丁；桥接关闭，不写入桥接条目）'
          return ensureBridge ? { patchItem } : { patchItem, bridgeItem: skippedBridge('桥接总开关关闭：跳过桥接条目/桥接包修复') }
        }
        if (content === null && !ensureBridge) {
          // 桥接关闭且无可用备份：只建空补丁（顶层空序列），绝不写桥接条目
          const minimal = '# dsh profile patch layer — entries applied after every bundle layer.\n[]\n'
          mkdirSync(profileDir, { recursive: true })
          atomicWriteText(patchPath, minimal)
          patchItem.status = 'fixed'
          patchItem.code = 'patch-created'
          patchItem.actions.push('create')
          patchItem.detail = '补丁缺失且无可用备份，已创建空补丁（桥接关闭，不写入桥接条目）'
          return { patchItem, bridgeItem: skippedBridge('桥接总开关关闭：跳过桥接条目/桥接包修复') }
        }
      } else {
        const check = await checkYaml(content, 'patch')
        noteUnvalidated(patchRel, check)
        if (!check.ok) {
          await corruptReply(check.reason ?? 'YAML 解析失败')
          if (refused) {
            return ensureBridge
              ? { patchItem }
              : { patchItem, bridgeItem: skippedBridge('桥接总开关关闭：跳过桥接条目/桥接包修复') }
          }
        } else if (check.entryWarnings !== undefined && check.entryWarnings.length > 0) {
          issues.patchEntryWarnings = [...new Set([...issues.patchEntryWarnings, ...check.entryWarnings])]
        }
      }

      if (!apply) {
        // 只读诊断：有效补丁不写盘；给出条目告警（上面已收集）
        if (restored) {
          patchItem.status = 'restored'
          patchItem.code = 'patch-restored-from-backup'
        } else {
          patchItem.status = 'ok'
          patchItem.code = patchItem.actions.length > 0 ? 'patch-restored-from-backup' : 'patch-ok'
        }
        if (!ensureBridge) return { patchItem, bridgeItem: skippedBridge('桥接总开关关闭：跳过桥接条目/桥接包修复') }
        // 桥接开启但当前未安装（条目/模块缺失）→ 只读诊断里报告出来（修复时会补齐）
        if (!bridgeReadyBefore || !existsSync(bridgeModule)) {
          return {
            patchItem,
            bridgeItem: {
              id: 'bridge',
              path: bridgeModule,
              scope: 'profile',
              status: 'reported',
              code: 'bridge-missing',
              actions: [],
              detail: '桥接条目或桥接包文件缺失（修复时会自动补齐）',
            },
          }
        }
        return { patchItem }
      }

      if (!ensureBridge) {
        // 桥接关闭：只校验/恢复补丁本身；不补写桥接条目、不重写桥接包、不清 dsh-fix 禁用块
        if (restored) {
          patchItem.status = 'restored'
          patchItem.code = 'patch-restored-from-backup'
          patchItem.backupUsed = restoredFrom
        } else {
          patchItem.status = 'ok'
          patchItem.code = 'patch-ok'
          if (content !== null && content.includes(BRIDGE_ENTRY_ID)) {
            patchItem.detail = '补丁有效（含桥接相关条目；桥接关闭，未改动）'
            warnings.push('桥接总开关关闭：补丁中已有桥接相关条目保持原样（未改动）')
          }
        }
        return {
          patchItem,
          bridgeItem: skippedBridge(
            content !== null && content.includes(BRIDGE_ENTRY_ID)
              ? '桥接总开关关闭：未写入桥接条目/桥接包；补丁中已有的桥接相关条目保持原样'
              : '桥接总开关关闭：跳过桥接条目/桥接包修复',
          ),
        }
      }

      // ---- 桥接修复：幂等重写条目 + 自愈 dsh-fix 残留 + 补齐桥接包文件 ----
      const before = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
      const existedBefore = existsSync(patchPath)
      if (existedBefore) patchItem.archivedTo = archiveFile(patchPath, patchRel)
      if (hasBridgeOverrideWithoutName(removeDshFixDisable(before))) {
        // 有「只有 id 没有 name」的桥接覆盖块：upsert 可能误改下一个条目的 name，拒绝自动改写
        if (!restored) {
          patchItem.status = 'ok'
          patchItem.code = 'patch-ok'
          patchItem.detail = '补丁有效；检测到只有 id 的桥接覆盖条目，未自动改写'
        }
        return {
          patchItem,
          bridgeItem: {
            id: 'bridge',
            path: bridgeModule,
            scope: 'profile',
            status: 'refused',
            code: 'bridge-ambiguous-entry',
            actions: [],
            detail: '检测到补丁里已有「只有 id、没有 name」的桥接覆盖条目；为避免误改其它条目，未自动重写桥接，请手动整理 cordis.patch.yml 后重试',
          },
        }
      }
      const installAs = opts.bridgeInstallMode ?? inferBridgeInstallMode(before, profileDir)
      const packageJsonPath = join(profileDir, 'package.json')
      const packageBefore = existsSync(packageJsonPath) ? readFileSync(packageJsonPath, 'utf8') : ''
      const bridgeResult = writeBridgeFiles(home, opts.bridgeVersion ?? BRIDGE_PACKAGE_FALLBACK_VERSION, profile, installAs)
      if (bridgeResult.status === 'failed') {
        const bridgeFailure = bridgeResult.detail ?? bridgeResult.code ?? 'unknown'
        const bridgeItem: ConfigRepairItem = {
          id: 'bridge',
          path: bridgeModule,
          scope: 'profile',
          status: 'refused',
          code: 'bridge-repair-failed',
          actions: [],
          detail: `桥接条目/桥接包修复失败：${bridgeFailure}`,
        }
        if (!existsSync(patchPath) || before === '') {
          patchItem.status = 'refused'
          patchItem.code = 'patch-create-refused'
          patchItem.detail = `创建补丁 / 写入桥接条目失败：${bridgeFailure}`
        } else if (restored) {
          patchItem.status = 'restored'
          patchItem.code = 'patch-restored-from-backup'
          if (patchItem.detail === undefined) patchItem.detail = `已从备份恢复：${restoredFrom}`
          patchItem.actions.push('bridge-repair-failed')
        } else {
          patchItem.status = 'refused'
          patchItem.code = 'patch-bridge-repair-failed'
          patchItem.detail = `桥接条目修复失败：${bridgeFailure}；原文件未改动`
        }
        return { patchItem, bridgeItem }
      }

      const after = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
      const created = !existedBefore
      if (created && before === '') patchItem.actions.push('create')
      // 补丁内容是否变化 & 具体动作
      const hadEntryBefore = before.includes(`id: ${BRIDGE_ENTRY_ID}`) || before.includes(`id: "${BRIDGE_ENTRY_ID}"`) || before.includes(`id: '${BRIDGE_ENTRY_ID}'`)
      const hasEntryAfter = after.includes(BRIDGE_ENTRY_ID)
      const dshFixHealed = before !== '' && removeDshFixDisable(before) !== before
      if (!created && !hadEntryBefore && hasEntryAfter) patchItem.actions.push('bridge-entry-added')
      if (dshFixHealed) patchItem.actions.push('dsh-fix-disable-healed')
      if (hadEntryBefore && before !== after && !dshFixHealed) {
        // 条目存在但 name 指向被更新（旧布局 → 独立包路径 / path ↔ package）
        const nameBefore = bridgeEntryName(before)
        const nameAfter = bridgeEntryName(after)
        if (nameBefore !== null && nameAfter !== null && nameBefore !== nameAfter) patchItem.actions.push('bridge-entry-updated')
      }

      // 写后复验：桥接写入绝不允许把补丁写成非法 YAML；失败则回滚到写前内容
      const afterCheck = await checkYaml(after, 'patch')
      noteUnvalidated(patchRel, afterCheck)
      if (!afterCheck.ok) {
        if (existedBefore) atomicWriteText(patchPath, before)
        else {
          try {
            rmSync(patchPath, { force: true })
          } catch {
            // 回滚删除失败：保留现场并在错误里说明
          }
        }
        patchItem.status = 'refused'
        patchItem.code = 'patch-repair-invalid'
        patchItem.detail = `修复后补丁仍无法解析（${afterCheck.reason ?? '未知错误'}），已回滚到修复前状态`
        errors.push(`cordis.patch.yml 桥接修复后未通过校验：${afterCheck.reason ?? '未知错误'}`)
        return {
          patchItem,
          bridgeItem: {
            id: 'bridge',
            path: bridgeModule,
            scope: 'profile',
            status: 'refused',
            code: 'bridge-repair-rolled-back',
            actions: [],
            detail: '桥接写入导致补丁非法，已回滚',
          },
        }
      }
      if (afterCheck.entryWarnings !== undefined && afterCheck.entryWarnings.length > 0) {
        issues.patchEntryWarnings = [...new Set([...issues.patchEntryWarnings, ...afterCheck.entryWarnings])]
      }

      const bridgeReadyAfter = isBridgeInstalled(home, profile)
      // writeBridgeFiles 会顺手给 profile 清单补 `version`（DSH 插件清单校验要求）；如实记进桥接项，避免「静默改文件」
      const packageAfter = existsSync(packageJsonPath) ? readFileSync(packageJsonPath, 'utf8') : ''
      const manifestTouched = packageBefore !== packageAfter
      const bridgeActions: string[] = []
      if (bridgeResult.pluginRewritten) bridgeActions.push(bridgeModuleBefore ? 'bridge-files-updated' : 'bridge-files-restored')
      if (manifestTouched) bridgeActions.push('profile-manifest-version-added')
      // 桥接包文件项：模块/补丁条目是否就绪（条目本身的增补记在 patch 项里）
      const bridgeItem: ConfigRepairItem = {
        id: 'bridge',
        path: bridgeModule,
        scope: 'profile',
        status: bridgeReadyAfter ? (bridgeReadyBefore && !bridgeResult.pluginRewritten ? 'ok' : 'fixed') : 'refused',
        code: bridgeReadyAfter
          ? bridgeReadyBefore && !bridgeResult.pluginRewritten
            ? 'bridge-ok'
            : 'bridge-restored'
          : 'bridge-missing',
        actions: bridgeActions,
        detail: !bridgeReadyAfter
          ? '桥接条目或桥接包文件仍缺失，请检查 profile 写权限后重试'
          : bridgeReadyBefore && !bridgeResult.pluginRewritten
            ? '桥接包文件与补丁条目均在位'
            : bridgeResult.pluginRewritten
              ? bridgeModuleBefore
                ? '桥接包文件已按当前插件源码更新；桥接就绪'
                : '桥接包文件缺失，已按当前插件源码补齐；桥接就绪'
              : '已补写桥接条目，桥接就绪',
      }
      if (manifestTouched) bridgeItem.detail = `${bridgeItem.detail ?? ''}；已为 profile 清单补 version 字段（桥接兼容）`
      if (restored) {
        patchItem.status = 'restored'
        patchItem.code = 'patch-restored-from-backup'
        patchItem.backupUsed = restoredFrom
        if (patchItem.actions.includes('bridge-entry-added')) patchItem.detail = `${patchItem.detail ?? `已从备份恢复：${restoredFrom}`}；并补写桥接条目`
      } else if (patchItem.actions.length > 0) {
        patchItem.status = 'fixed'
        if (patchItem.actions.includes('create')) patchItem.code = 'patch-created'
        else if (patchItem.actions.includes('bridge-entry-added') || patchItem.actions.includes('bridge-entry-updated')) patchItem.code = 'patch-bridge-restored'
        else if (patchItem.actions.includes('dsh-fix-disable-healed')) patchItem.code = 'patch-dsh-fix-healed'
        else patchItem.code = 'patch-updated'
        patchItem.detail = patchItem.detail ?? describePatchActions(patchItem.actions)
      } else {
        patchItem.status = 'ok'
        patchItem.code = 'patch-ok'
      }
      return { patchItem, bridgeItem }
    }
  }

  // ======================= 根配置（只报告） =======================
  if (existsSync(home)) {
    items.push(
      await repairSimpleConfig(
        {
          id: 'settings-yaml',
          path: join(home, 'settings.yaml'),
          rel: 'settings.yaml',
          scope: 'root',
          validate: yamlRuleValidator('generic', 'settings.yaml'),
          onMissing: 'skip',
          onCorrupt: 'report',
          codes: {
            ok: 'settings-yaml-ok',
            restored: 'settings-yaml-restored-from-backup',
            recreated: 'settings-yaml-recreated',
            missing: 'settings-yaml-absent',
            corrupt: 'settings-yaml-invalid',
            refused: 'settings-yaml-unrecoverable',
          },
        },
        ctx,
      ),
    )
    items.push(
      await repairSimpleConfig(
        {
          id: 'credentials-yaml',
          path: join(home, '.credentials.yaml'),
          rel: '.credentials.yaml',
          scope: 'root',
          validate: yamlRuleValidator('generic', '.credentials.yaml'),
          onMissing: 'skip',
          onCorrupt: 'report',
          codes: {
            ok: 'credentials-yaml-ok',
            restored: 'credentials-yaml-restored-from-backup',
            recreated: 'credentials-yaml-recreated',
            missing: 'credentials-yaml-absent',
            corrupt: 'credentials-yaml-invalid',
            refused: 'credentials-yaml-unrecoverable',
          },
        },
        ctx,
      ),
    )
  }

  // ======================= storages/workspace.json 与 sessions 一致性 =======================
  if (existsSync(home)) {
    const workspacePath = join(home, 'storages', 'workspace.json')
    const workspaceRel = 'storages/workspace.json'
    const base: ConfigRepairItem = { id: 'workspace', path: workspacePath, scope: 'storages', status: 'ok', code: 'workspace-consistent', actions: [] }
    let content: string | null = null
    let readError = ''
    if (existsSync(workspacePath)) {
      try {
        content = readFileSync(workspacePath, 'utf8')
      } catch (err) {
        readError = err instanceof Error ? err.message : String(err)
      }
    }
    let snap: WorkspaceSnapshot | null = null
    let corruptReason = ''
    if (readError !== '') {
      items.push({ ...base, status: 'refused', code: 'workspace-unreadable', detail: `读取失败：${readError}` })
    } else {
      if (content !== null) {
        const parsed = parseWorkspaceSnapshot(content)
        if (parsed.ok) snap = parsed.snap
        else corruptReason = parsed.reason
      }
      const disk = scanSessionDirs(home)
      if (content === null) {
        // 缺失：优先从备份恢复；否则报告（不凭空造 workspace.json）
        let restoredFrom = ''
        if (apply && restoreFromBackup) {
      const found = await findValidBackupContent(backups, workspaceRel, (c) => parseWorkspaceSnapshot(c).ok)
          if (found !== null) {
            mkdirSync(dirname(workspacePath), { recursive: true })
            atomicWriteText(workspacePath, found.content)
            content = found.content
            const parsed = parseWorkspaceSnapshot(content)
            if (parsed.ok) snap = parsed.snap
            restoredFrom = found.backupDir
          }
        }
        if (snap !== null && restoredFrom !== '') {
          const diff = diffWorkspace(snap, disk)
          issues.unregisteredSessions = diff.unregistered.slice(0, 100)
          issues.missingSessions = diff.missing.slice(0, 100)
          items.push({
            ...base,
            status: 'restored',
            code: 'workspace-restored-from-backup',
            actions: ['restore-from-backup'],
            backupUsed: restoredFrom,
            detail: `workspace.json 缺失，已从备份恢复：${restoredFrom}${diff.unregistered.length > 0 || diff.missing.length > 0 ? `；恢复后仍有未登记会话 ${String(diff.unregistered.length)} 个、登记缺失 ${String(diff.missing.length)} 个（仅报告）` : ''}`,
          })
        } else {
          issues.unregisteredSessions = disk.topLevel.slice(0, 100)
          items.push({
            ...base,
            status: 'reported',
            code: 'workspace-missing',
            detail:
              `workspace.json 不存在（新装/首次启动时由 DSH 创建）；磁盘上识别到 ${String(disk.topLevel.length)} 个顶层会话` +
              (disk.topLevel.length > 0 ? '，若面板里看不到聊天记录，请从备份恢复 workspace.json 或重新初始化工作区' : ''),
          })
        }
      } else if (corruptReason !== '') {
        const archivedTo = archiveFile(workspacePath, workspaceRel)
        let restoredFrom = ''
        if (apply && restoreFromBackup) {
          const found = await findValidBackupContent(backups, workspaceRel, (c) => parseWorkspaceSnapshot(c).ok)
          if (found !== null) {
            atomicWriteText(workspacePath, found.content)
            content = found.content
            const parsed = parseWorkspaceSnapshot(content)
            if (parsed.ok) snap = parsed.snap
            restoredFrom = found.backupDir
          }
        }
        if (snap !== null && restoredFrom !== '') {
          const diff = diffWorkspace(snap, disk)
          issues.unregisteredSessions = diff.unregistered.slice(0, 100)
          issues.missingSessions = diff.missing.slice(0, 100)
          items.push({
            ...base,
            status: 'restored',
            code: 'workspace-restored-from-backup',
            actions: ['restore-from-backup'],
            backupUsed: restoredFrom,
            archivedTo,
            detail: `workspace.json 解析失败（${corruptReason}），已从备份恢复：${restoredFrom}`,
          })
        } else {
          issues.unregisteredSessions = disk.topLevel.slice(0, 100)
          items.push({
            ...base,
            status: apply ? 'refused' : 'reported',
            code: apply ? 'workspace-corrupt-refused' : 'workspace-corrupt',
            archivedTo,
            detail:
              `workspace.json 解析失败（${corruptReason}）` +
              (apply
                ? `且没有可用备份；原文件未改动${archivedTo !== undefined ? `（原件已留档：${archivedTo}）` : ''}；会话文件与登记均未被删除`
                : '（只读诊断，未改动）'),
          })
        }
      } else if (snap !== null) {
        let diff = diffWorkspace(snap, disk)
        let restoredFrom = ''
        let archivedTo: string | undefined
        // 有效但漏登记磁盘会话：仅当某份备份「只增不减」地覆盖当前登记并补回缺失项时，才从备份恢复
        if (diff.unregistered.length > 0 && apply && restoreFromBackup) {
          for (const backup of backups) {
            if (!backup.valid) continue
            const candidatePath = join(backup.dir, 'storages', 'workspace.json')
            if (!existsSync(candidatePath)) continue
            let candidateContent: string
            try {
              candidateContent = readFileSync(candidatePath, 'utf8')
            } catch {
              continue
            }
            const parsed = parseWorkspaceSnapshot(candidateContent)
            if (!parsed.ok) continue
            if (!workspaceCovers(snap, parsed.snap, diff.unregistered)) continue
            archivedTo = archiveFile(workspacePath, workspaceRel)
            atomicWriteText(workspacePath, candidateContent)
            snap = parsed.snap
            content = candidateContent
            diff = diffWorkspace(snap, disk)
            restoredFrom = backup.dir
            break
          }
        }
        issues.unregisteredSessions = diff.unregistered.slice(0, 100)
        issues.missingSessions = diff.missing.slice(0, 100)
        if (restoredFrom !== '') {
          items.push({
            ...base,
            status: 'restored',
            code: 'workspace-restored-from-backup',
            actions: ['restore-from-backup'],
            backupUsed: restoredFrom,
            archivedTo,
            detail:
              `workspace.json 漏登记磁盘会话，已从备份恢复（只增不减）：${restoredFrom}` +
              (diff.unregistered.length > 0 || diff.missing.length > 0
                ? `；恢复后仍有未登记会话 ${String(diff.unregistered.length)} 个、登记缺失 ${String(diff.missing.length)} 个（仅报告）`
                : ''),
          })
        } else if (diff.unregistered.length === 0 && diff.missing.length === 0) {
          items.push({ ...base, status: 'ok', code: 'workspace-consistent', detail: `workspace.json 与 sessions 一致（磁盘顶层会话 ${String(disk.topLevel.length)} 个）` })
        } else {
          const parts: string[] = []
          if (diff.unregistered.length > 0) parts.push(`${String(diff.unregistered.length)} 个磁盘会话未登记（可能不显示在面板里）`)
          if (diff.missing.length > 0) parts.push(`${String(diff.missing.length)} 个登记会话在磁盘上不存在（DSH 会忽略）`)
          items.push({
            ...base,
            status: 'reported',
            code: diff.unregistered.length > 0 ? 'workspace-unregistered-sessions' : 'workspace-missing-sessions',
            detail: `仅报告、未改动：${parts.join('；')}。不会删除任何会话或已有登记；如聊天记录缺失，可从备份恢复 workspace.json`,
          })
        }
      }
    }
  }

  // ======================= 汇总 =======================
  // 把「只报告」的遗留问题同时写进 warnings（UI 结果弹窗展示 warnings；issues 供需要结构化数据的调用方）
  if (issues.unregisteredSessions.length > 0 || issues.missingSessions.length > 0) {
    warnings.push(
      `workspace.json 与 sessions 不一致：${String(issues.unregisteredSessions.length)} 个磁盘会话未登记（可能不显示在面板）、` +
        `${String(issues.missingSessions.length)} 个登记会话在磁盘不存在（DSH 会忽略）；仅报告，未删除任何会话或登记`,
    )
  }
  for (const entryWarning of issues.patchEntryWarnings) {
    warnings.push(`cordis.patch.yml 条目告警：${entryWarning}（仅报告，未改写）`)
  }
  if (issues.yamlUnvalidated.length > 0) {
    warnings.push(`以下配置只做了保守结构检查（未用 DSH YAML 解析器校验）：${issues.yamlUnvalidated.join('、')}`)
  }
  const fixed = items.filter((i) => i.status === 'fixed').length
  const restored = items.filter((i) => i.status === 'restored').length
  const reported = items.filter((i) => i.status === 'reported').length
  const refused = items.filter((i) => i.status === 'refused').length
  return {
    ok: refused === 0 && errors.length === 0 && (apply || reported === 0),
    apply,
    home,
    profile,
    profileDir,
    archiveDir: archiveUsed ? archiveDir : '',
    fixed,
    restored,
    reported,
    refused,
    items,
    issues,
    warnings,
    errors,
  }
}

function describePatchActions(actions: string[]): string {
  const parts: string[] = []
  if (actions.includes('create')) parts.push('补丁缺失，已新建并写入桥接条目')
  if (actions.includes('bridge-entry-added')) parts.push('补写缺失的桥接条目')
  if (actions.includes('bridge-entry-updated')) parts.push('更新桥接条目指向的目标')
  if (actions.includes('dsh-fix-disable-healed')) parts.push('清除 dsh-fix 残留的桥接禁用块')
  return parts.length > 0 ? `${parts.join('；')}（补丁已复验可解析）` : '补丁已修复'
}

/* -------------------------------------------------------------------------- */
/* 一键备份 + 修复编排                                                          */
/* -------------------------------------------------------------------------- */

export interface BackupAndRepairOptions {
  home: string
  profile?: string
  /**
   * v3.2.1「从备份修复」：用户指定的恢复来源备份目录（例如手动备份目录）。
   * 非空时配置恢复优先从该备份取内容；`backup` 仍会先为当前状态新建一份保险备份。
   */
  restoreFromBackupDir?: string
  /** 是否真修复（默认 true）；false＝只做持久手动备份 + 只读诊断（不写任何会话/配置）。 */
  apply?: boolean
  /** 手动持久备份选项（自定义目录 / 时间注入 / 复制前停服回调）。 */
  backup?: ManualBackupOptions
  /** 配置修复选项（home/profile/archiveDir 由本函数注入，archiveDir 固定为备份目录下 config-originals）。 */
  config?: Omit<ConfigRepairOptions, 'home' | 'profile' | 'archiveDir' | 'ensureBridge'>
  /**
   * 是否允许补写桥接条目/桥接包（默认 true）。桥接总开关 `settings.bridgeEnabled` 关闭时传 false：
   * 修复不会把桥接重新装上（仍备份、修会话、修其它配置；从备份恢复的补丁会摘除桥接条目）。
   */
  ensureBridge?: boolean
  /** 桥接包版本（写入桥接清单；缺省 0.0.0，UI 应传 manifest.version）。 */
  bridgeVersion?: string
  /** 桥接安装形态（缺省按现状推断）。 */
  bridgeInstallMode?: BridgeInstallMode
  /** 会话修复运行时覆盖：undefined＝自动探测；null＝禁用（测试用）。 */
  sessionRuntime?: SessionRepairRuntime | null
  /** 是否修复会话（默认 true；false 时只预检）。 */
  repairSessions?: boolean
  now?: Date
  onProgress?: (progress: DshRepairProgress) => void
}

export interface BackupRepairResult {
  /** true＝手动备份成功，且会话与配置修复都无失败/拒绝。 */
  ok: boolean
  home: string
  profile: string
  /** 本次手动持久备份目录（失败时为空串）。 */
  backupDir: string
  /** v3.2.1：本次修复指定的恢复来源备份（未指定时 undefined）。 */
  sourceBackupDir?: string
  /** v3.4.2：从恢复来源补回的缺失聊天记录统计（未指定来源时 undefined）。 */
  historyRestore?: ChatHistoryRestoreOutcome
  backup: BackupResult | null
  sessions: SessionRepairOutcome | null
  config: ConfigRepairSummary | null
  /** 顶层失败原因（仅备份失败/未预期异常时出现）。 */
  error?: string
  warnings: string[]
  startedAt: string
  finishedAt: string
}

/**
 * 「从备份修复」入口（UI 按钮直接调用；一键备份只调 {@link backupManualDshData}）：
 *   备份（持久、不轮换）→ 会话预检/修复/复核 → 配置检查/修复 → 返回结构化摘要。
 *
 * 顺序保证：备份失败立即返回 `ok:false` 且**不做任何修复**（原数据不动）。
 * 恢复/修复所需的「历史备份」扫描 home 同级目录（如需包含自定义备份位置，传 `config.extraBackupDirs`）。
 * v3.2.1：传 `restoreFromBackupDir` 时，该备份排到恢复候选最前（配置恢复优先用它；其余备份仅作后备）。
 * 若在 `backup.beforeBackup` 里停了 DSH 服务，调用方需在拿到结果后自行重启服务（本函数不重启）。
 */
export async function backupAndRepairDshData(opts: BackupAndRepairOptions): Promise<BackupRepairResult> {
  const startedAt = new Date().toISOString()
  const home = resolve(opts.home)
  const profile = normalizeProfile(opts.profile)
  const apply = opts.apply !== false
  const now = opts.now ?? new Date()
  const warnings: string[] = []
  const fail = (error: string): BackupRepairResult => ({
    ok: false,
    home,
    profile,
    backupDir: '',
    sourceBackupDir: opts.restoreFromBackupDir !== undefined && opts.restoreFromBackupDir.trim() !== '' ? resolve(opts.restoreFromBackupDir) : undefined,
    backup: null,
    sessions: null,
    config: null,
    error,
    warnings,
    startedAt,
    finishedAt: new Date().toISOString(),
  })
  if (!existsSync(home)) return fail(`DSH home 不存在：${home}`)

  // ① 先备份：手动持久备份（永不被自动轮换覆盖）；失败即中止，不修改任何数据
  opts.onProgress?.({ phase: 'backup' })
  let backup: BackupResult
  try {
    backup = await backupManualDshData(home, { ...opts.backup, now: opts.backup?.now ?? now })
  } catch (err) {
    return fail(`手动备份失败，已中止修复（未改动任何文件）：${err instanceof Error ? err.message : String(err)}`)
  }
  const backupDir = backup.backupDir

  // ①b v3.4.2：从恢复来源补回缺失的聊天记录（只补缺失文件、合并 workspace 登记，不覆盖现有会话）。
  // 这一步是「恢复备份的聊天记录」的关键：会话修复只修当前 home 里的坏文件，不会把备份里的会话搬回来。
  let historyRestore: ChatHistoryRestoreOutcome | undefined
  const sourceRaw = String(opts.restoreFromBackupDir ?? '').trim()
  if (apply && sourceRaw !== '') {
    opts.onProgress?.({ phase: 'restore' })
    try {
      const sourceRoot = resolveBackupDataDir(sourceRaw) ?? resolve(sourceRaw)
      historyRestore = await restoreMissingChatHistoryFromBackup(sourceRoot, home)
      for (const warning of historyRestore.warnings) warnings.push(warning)
    } catch (err) {
      warnings.push(`从备份补回聊天记录失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ②③ 聊天记录：预检 → 修复 → 复核
  let sessions: SessionRepairOutcome
  try {
    sessions = await repairDshSessions({
      home,
      backupDir,
      apply: apply && opts.repairSessions !== false,
      runtime: opts.sessionRuntime,
      now,
      onProgress: opts.onProgress,
    })
  } catch (err) {
    sessions = {
      ...emptySessionOutcome(0),
      ok: false,
      error: `会话修复异常：${err instanceof Error ? err.message : String(err)}`,
    }
  }
  if (sessions.skipped > 0) {
    warnings.push(`${String(sessions.skipped)} 个跨版本会话未改写（由 DSH 打开时按官方迁移链自行迁移）`)
  }

  // ④ 配置修复（归档原件放本次备份目录下；恢复来源＝用户指定备份（如有）优先，其次历史备份）
  opts.onProgress?.({ phase: 'config' })
  let config: ConfigRepairSummary
  try {
    config = await repairDshConfig({
      ...opts.config,
      home,
      profile,
      archiveDir: join(backupDir, 'config-originals'),
      apply,
      preferredBackupDir: opts.restoreFromBackupDir,
      ensureBridge: opts.ensureBridge ?? true,
      bridgeVersion: opts.bridgeVersion ?? opts.config?.bridgeVersion,
      bridgeInstallMode: opts.bridgeInstallMode ?? opts.config?.bridgeInstallMode,
      now: opts.config?.now ?? now,
    })
  } catch (err) {
    config = {
      ok: false,
      apply,
      home,
      profile,
      profileDir: join(home, 'profiles', profile),
      archiveDir: '',
      fixed: 0,
      restored: 0,
      reported: 0,
      refused: 0,
      items: [],
      issues: { unregisteredSessions: [], missingSessions: [], patchEntryWarnings: [], yamlUnvalidated: [] },
      warnings: [],
      errors: [`配置修复异常：${err instanceof Error ? err.message : String(err)}`],
    }
  }
  for (const warning of config.warnings) if (!warnings.includes(warning)) warnings.push(warning)

  opts.onProgress?.({ phase: 'done' })
  return {
    ok: sessions.ok && config.ok,
    home,
    profile,
    backupDir,
    sourceBackupDir: opts.restoreFromBackupDir !== undefined && opts.restoreFromBackupDir.trim() !== '' ? resolve(opts.restoreFromBackupDir) : undefined,
    historyRestore,
    backup,
    sessions,
    config,
    warnings,
    startedAt,
    finishedAt: new Date().toISOString(),
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
