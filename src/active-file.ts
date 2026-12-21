/**
 * Obsidian 当前打开文件的上下文状态（v3.2.0；v3.3.2 区分保持/按需注入）。
 *
 * - Obsidian 侧在**面板打开且桥接开启**时持续监视当前文本笔记，把路径/相对路径/体量/写入授权/
 *   是否自动关联（autoAssoc）写入 `%TEMP%` 桥接状态目录的 `active-file.json`（不写正文）；切笔记即更新，
 *   关面板/关桥接即清空。
 * - `autoAssoc=true`（设置页「自动关联当前笔记」开启）：宿主半在 Obsidian 面板当前连接的 DSH 会话中
 *   保持一行最小当前笔记事实（只含路径与指代，不写用法规则、不宣告写入授权）。
 * - `autoAssoc=false`：宿主半不常驻当前笔记；只在选区发送、@ 文件引用、或用户消息明确写出
 *   「当前笔记/当前文件/@当前笔记/@当前文件」时按需注入该行；模糊的「这篇」不保证命中。
 * - 写入授权由 `allowWrite` 独立控制（不再写入提示词），由 sandbox 实际注册/撤销。
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { countWords } from './source-tag'
import { bridgeSessionStateFile } from './bridge-state-dir'

/** 桥接包目录内的当前笔记状态文件名（与桥接插件内联读取路径一致）。 */
export const ACTIVE_FILE_STATE_FILE = 'active-file.json'
/** 状态最长有效期：超过即视为陈旧（例如 Obsidian 异常退出没来得及清空）。 */
export const ACTIVE_FILE_TTL_MS = 24 * 60 * 60 * 1000
/** 支持关联的笔记扩展名（Markdown/纯文本；其它二进制不做文本分析）。 */
export const ACTIVE_FILE_EXTENSIONS = ['md', 'markdown', 'txt'] as const

export interface ActiveFileState {
  version: 1
  /** 笔记绝对路径（模型据此读写）。 */
  path: string
  /** Vault 内相对路径（展示与 @ 引用）。 */
  relPath: string
  vaultRoot: string
  name: string
  words: number
  chars: number
  /** 是否允许桥接宿主为当前会话注册 Vault 可写根（仅 fs 工具；默认关闭，由设置显式开启）。 */
  allowWrite: boolean
  /** 是否保持注入当前笔记（设置页「自动关联当前笔记」）；false=仅按需（显式提及/选区/@）。 */
  autoAssoc: boolean
  /** 写入时间戳。 */
  updatedAt: number
}

/** 当前 profile 的 active-file 状态文件路径（v3.3.0：%TEMP% 的桥接状态目录，按 home+profile 哈希隔离）。 */
export function activeFileStatePath(
  home: string,
  profile: string = 'web',
  sessionId?: string,
  instancePid?: number,
): string {
  return bridgeSessionStateFile(home, profile, sessionId, ACTIVE_FILE_STATE_FILE, instancePid)
}

/** 粗粒度字数统计：中文按字、英文/数字按词（仅用于给模型一个体量提示，不参与编辑范围）。 */
export function countActiveFileWords(text: string): number {
  return countWords(String(text ?? ''))
}

export function isActiveFileExtension(ext: string): boolean {
  return (ACTIVE_FILE_EXTENSIONS as readonly string[]).includes(String(ext ?? '').toLowerCase())
}

/** 构造状态；仅接受非空绝对路径与已解析字数。 */
export function makeActiveFileState(input: {
  path: string
  relPath: string
  vaultRoot: string
  name: string
  text: string
  now?: number
  allowWrite?: boolean
  autoAssoc?: boolean
}): ActiveFileState {
  const now = input.now ?? Date.now()
  return {
    version: 1,
    path: String(input.path ?? '').trim(),
    relPath: String(input.relPath ?? '').replaceAll('\\', '/'),
    vaultRoot: String(input.vaultRoot ?? '').trim(),
    name: String(input.name ?? '').trim(),
    words: countActiveFileWords(input.text),
    chars: String(input.text ?? '').length,
    allowWrite: input.allowWrite === true,
    autoAssoc: input.autoAssoc !== false,
    updatedAt: now,
  }
}

/** 写入状态（原子写；目录不存在时创建）。成功返回路径。 */
export function writeActiveFileState(
  home: string,
  profile: string,
  state: ActiveFileState,
  sessionId?: string,
  instancePid?: number,
): { ok: boolean; path: string; error?: string } {
  const path = activeFileStatePath(home, profile, sessionId, instancePid)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
    renameSync(tmp, path)
    return { ok: true, path }
  } catch (err) {
    return { ok: false, path, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 读取并校验状态（版本/路径/有效期）；不存在、损坏或过期返回 null。 */
export function readActiveFileState(
  home: string,
  profile: string = 'web',
  now: number = Date.now(),
  ttlMs: number = ACTIVE_FILE_TTL_MS,
  sessionId?: string,
  instancePid?: number,
): ActiveFileState | null {
  const path = activeFileStatePath(home, profile, sessionId, instancePid)
  try {
    if (!existsSync(path)) return null
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<ActiveFileState>
    if (raw.version !== 1) return null
    if (typeof raw.path !== 'string' || raw.path.trim() === '') return null
    if (typeof raw.relPath !== 'string') return null
    if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null
    if (now - raw.updatedAt > ttlMs || raw.updatedAt - now > 5 * 60 * 1000) return null
    return {
      version: 1,
      path: raw.path,
      relPath: raw.relPath,
      vaultRoot: typeof raw.vaultRoot === 'string' ? raw.vaultRoot : '',
      name: typeof raw.name === 'string' ? raw.name : '',
      words: typeof raw.words === 'number' && Number.isFinite(raw.words) ? raw.words : 0,
      chars: typeof raw.chars === 'number' && Number.isFinite(raw.chars) ? raw.chars : 0,
      allowWrite: raw.allowWrite === true,
      autoAssoc: raw.autoAssoc !== false,
      updatedAt: raw.updatedAt,
    }
  } catch {
    return null
  }
}

/** 清空状态（关闭面板/关闭桥接/切换关闭自动关联时调用；幂等）。 */
export function clearActiveFileState(
  home: string,
  profile: string = 'web',
  sessionId?: string,
  instancePid?: number,
): void {
  try {
    rmSync(activeFileStatePath(home, profile, sessionId, instancePid), { force: true })
  } catch {
    // 清理失败不影响主流程；桥接侧还有 TTL 兜底
  }
}

/**
 * 生成 DSH 原生可识别的文件 mention（v3.2.0）：`@"绝对路径"`。
 * DSH 的 `@` 文法在 `@` 处于开头/空白后时生效，含空格/中文/Windows 盘符的绝对路径用引号包裹；
 * 发送后由官方 fileReferenceRule 渲染成文件 chip，模型据此用 read 读取。含双引号/控制字符的
 * 路径无法用该文法表达，返回空串（调用方提示手输或改用选区方式）。
 */
export function formatVaultMention(absPath: string): string {
  const p = String(absPath ?? '').trim()
  if (p === '' || /["\r\n\t]/.test(p)) return ''
  return `@"${p}"`
}

/** 原生 `@` 候选源（v3.2.0）：Obsidian 父页 → iframe 的当前笔记/打开列表/全库目录。 */
export interface VaultNoteRef {
  /** 绝对路径（DSH 文件 mention 与模型 read/edit 用）。 */
  path: string
  /** Vault 内相对路径（展示/搜索用）。 */
  relPath: string
  /** 展示标题（basename，不含扩展名）。 */
  title: string
  basename: string
}

export interface VaultFileInput {
  relPath: string
  basename?: string
}

export interface VaultStatePayload {
  v: 1
  enabled: boolean
  vaultRoot: string
  active: VaultNoteRef | null
  open: VaultNoteRef[]
  /** 全库文本笔记目录（供 @ 菜单输入关键词时搜索；空查询只展示 active/open）。 */
  notes: VaultNoteRef[]
  defaults: { attach: boolean; allowWrite: boolean }
  updatedAt: number
}

function normalizeVaultRelPath(relPath: string): string {
  return String(relPath ?? '')
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .trim()
}

function titleFromRelPath(relPath: string): string {
  const base = relPath.split('/').filter(Boolean).pop() ?? relPath
  return base.replace(/\.[^.]+$/, '') || base
}

/** 构造一条笔记引用（绝对路径 = Vault 根 + 相对路径）。空相对路径返回 null。 */
export function makeVaultNoteRef(vaultRoot: string, file: VaultFileInput): VaultNoteRef | null {
  const rel = normalizeVaultRelPath(file.relPath)
  if (rel === '') return null
  const root = String(vaultRoot ?? '').trim()
  const title = String(file.basename ?? '').trim() || titleFromRelPath(rel)
  return {
    path: root !== '' ? join(root, rel) : rel,
    relPath: rel,
    title,
    basename: title,
  }
}

/**
 * 构造发给 DSH 页面的 Vault 状态（纯函数，可单测）：
 * - active 当前笔记、open 已打开笔记（≤40）、notes 全库目录（≤5000，供 @ 搜索）；
 * - 不包含正文；enabled 只反映桥接总开关，自动关联由 defaults.attach 表达。
 */
export function buildVaultStatePayload(input: {
  enabled: boolean
  vaultRoot: string
  active: VaultFileInput | null
  open: VaultFileInput[]
  notes: VaultFileInput[]
  attach: boolean
  allowWrite: boolean
  now?: number
}): VaultStatePayload {
  const root = String(input.vaultRoot ?? '').trim()
  const refs = (files: VaultFileInput[], max: number): VaultNoteRef[] => {
    const seen = new Set<string>()
    const out: VaultNoteRef[] = []
    for (const f of files) {
      const r = makeVaultNoteRef(root, f)
      if (r === null || seen.has(r.path)) continue
      seen.add(r.path)
      out.push(r)
      if (out.length >= max) break
    }
    return out
  }
  return {
    v: 1,
    enabled: input.enabled === true,
    vaultRoot: root,
    active: input.active === null ? null : makeVaultNoteRef(root, input.active),
    open: refs(input.open, 40),
    notes: refs(input.notes, 5000),
    defaults: { attach: input.attach === true, allowWrite: input.allowWrite === true },
    updatedAt: input.now ?? Date.now(),
  }
}

/**
 * 构造当前笔记的最小事实文案（v3.3.2：一行纯事实，与桥接插件内联逻辑同义）。
 * 只给绝对路径与指代语义，不给正文、不写用法规则、不宣告写入授权。
 */
export function buildActiveFileContext(state: ActiveFileState, trigger: 'auto' | 'mention' = 'auto'): string {
  const prefix = trigger === 'mention' ? '[Obsidian 当前笔记] ' : '[Obsidian 当前笔记] '
  return `${prefix}${state.path}（用户说「当前笔记/当前文件/这篇/文章」或 @当前笔记/@当前文件 时指此文件）`
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
