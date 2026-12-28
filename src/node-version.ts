/**
 * Node 运行时版本/范围/目标选择（纯函数，无 I/O、无 Node 内置模块）—— v3.2.0。
 *
 * 用途：DSH 的 `engines.node` 随版本收紧（0.2.2 起 `>=24.9.0`，0.3.0 起 `^24.22.3 || >=26.13.1`），
 * 插件的一键安装/重装必须配一个满足目标 DSH 的 Node。本模块只做「算」：版本比较、semver 范围子集、
 * DSH 版本 → Node 需求、下载目标选择、资产文件名/URL/校验和解析；下载/解压/探测在 `node-runtime.ts`。
 *
 * 事实来源（2026-12-15 核对 npm registry 与 https://nodejs.org/dist/index.json；2026-12-17 复核 rc.3，
 * 2026-12-18 复核 DSH 0.3.0-rc.4 的 npm package.json engines 与 rc.3 相同；2026-12-24 复核 rc.5 与 rc.4
 * 相同；2026-12-28 复核 0.4.0-rc.1 仍为相同范围；改动前请重新核对）：
 * - `engines.node`：0.2.2-alpha.2–0.2.3-alpha.1 为 `>=24.9.0`；0.2.3-alpha.2 起（含 0.3.0-alpha.1 /
 *   rc.1 / rc.2 / rc.3 / rc.4 / rc.5 / 0.4.0-rc.1）为 `^24.22.3 || >=26.13.1`；更早版本未声明 engines（沿用插件既有 ≥22.15 约定）。
 * - 候选目标：**26.15.0**（Node 26 线最新 LTS「Lithium」，2026-12-07 安全版；本机正以它运行
 *   DSH 0.3.0-rc.2 / rc.3 / rc.4 / rc.5，`node -v` = v26.15.0）、**24.22.3**（Krypton LTS，2026-11-10；DSH 0.3.0-rc.2
 *   的 npm 发布工具链 `_nodeVersion` 与 engines 下界）、24.24.0、22.24.0（旧版回退）。
 * - 选 26.15.0 而非 24.22.3 的理由：两者都满足 0.3.x 的 engines；26.15.0 是当前 LTS 且带最新安全修复，
 *   并已被本机真实 DSH 0.3.0-rc.2 / rc.3 / rc.4 / rc.5 运行验证；24.22.3 保留为镜像/回退备选（也覆盖 `>=24.9.0` 的 0.2.2 线）。
 *
 * semver 子集：`||`、空格 AND、`^`、`~`、`>=`、`>`、`<=`、`<`、`=`、精确版本、`x`/`X`/`*` 通配、
 * 连字符区间 `a - b`、可选 `v` 前缀、预发布按 npm 语义（范围未显式含预发布时，预发布候选不匹配）。
 * 不实现：`-` 预发布以外的 tag、`||` 嵌套、带空格的 `>= 1.2.3`（normalize 会吸收）等 npm 冷门写法。
 */

/** 解析后的版本号（build metadata 忽略）。 */
export interface NodeVersion {
  major: number
  minor: number
  patch: number
  /** 预发布标识（不含 `-`），空串=正式版。 */
  prerelease: string
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** 解析版本串（可带 `v` 前缀、预发布）；不合法返回 null。 */
export function parseNodeVersion(input: string): NodeVersion | null {
  const m = VERSION_RE.exec(String(input ?? '').trim())
  if (m === null) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? '' }
}

/** 版本对象 → 规范串（如 `26.15.0` / `0.3.0-rc.2`）。 */
export function formatNodeVersion(v: NodeVersion): string {
  const core = `${String(v.major)}.${String(v.minor)}.${String(v.patch)}`
  return v.prerelease === '' ? core : `${core}-${v.prerelease}`
}

function comparePrerelease(a: string, b: string): number {
  if (a === b) return 0
  if (a === '') return 1 // 正式版 > 同版本预发布
  if (b === '') return -1
  const pa = a.split('.')
  const pb = b.split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i]
    const y = pb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      const d = Number(x) - Number(y)
      if (d !== 0) return d > 0 ? 1 : -1
    } else if (nx !== ny) {
      return nx ? -1 : 1 // npm：数字标识低于字母数字标识
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

function compareParsed(a: NodeVersion, b: NodeVersion): number {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  return comparePrerelease(a.prerelease, b.prerelease)
}

/**
 * 比较两个版本号（支持 DSH 的预发布版本）：`a > b` 返回 1，`a < b` 返回 -1，相等 0。
 * 无法解析的输入按字符串稳定比较（不抛错，供排序/表查找兜底）。
 */
export function compareNodeVersions(a: string, b: string): number {
  const pa = parseNodeVersion(a)
  const pb = parseNodeVersion(b)
  if (pa === null || pb === null) {
    if (a === b) return 0
    return a < b ? -1 : 1
  }
  return compareParsed(pa, pb)
}

// ---- semver 范围子集 ----

type ComparatorOp = '>=' | '>' | '<=' | '<' | '='
interface Comparator {
  op: ComparatorOp
  version: NodeVersion
}
/** OR 分支的数组；每个分支是 AND 的比较器列表。 */
export type NodeRange = readonly (readonly Comparator[])[]

function mk(major: number, minor: number, patch: number, prerelease = ''): NodeVersion {
  return { major, minor, patch, prerelease }
}

/** 归一化范围串（空白、`||`、操作符后空格），供表查找与解析共用。 */
export function normalizeNodeRange(range: string): string {
  return String(range ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*\|\|\s*/g, ' || ')
    .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
    .replace(/\s+-\s+/g, ' - ')
    .trim()
}

const TOKEN_RE = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/

function parsePart(raw: string | undefined): number | null {
  if (raw === undefined) return null
  if (!/^\d+$/.test(raw)) return null // x / X / *
  return Number(raw)
}

interface RawToken {
  op: string
  major: number | null
  minor: number | null
  patch: number | null
  prerelease: string
}

function parseRawToken(token: string): RawToken | null {
  const m = TOKEN_RE.exec(token)
  if (m === null) return null
  const major = parsePart(m[2])
  const minor = parsePart(m[3])
  const patch = parsePart(m[4])
  const prerelease = m[5] ?? ''
  // 部分版本（含通配）不允许带预发布
  if (prerelease !== '' && (major === null || minor === null || patch === null)) return null
  return { op: m[1] ?? '', major, minor, patch, prerelease }
}

/** 把单个比较器 token 展开成 1–2 个基础比较器（`^`/`~`/通配/部分版本都在这里展开）。 */
function expandToken(t: RawToken): Comparator[] | null {
  const { op, major, minor, patch, prerelease } = t
  if (major === null) {
    // `*` / `x`：任何版本；带 > / < 视为不可满足（npm 冷门语义，够用）
    if (op === '>' || op === '<') return [{ op: '<', version: mk(0, 0, 0) }]
    return []
  }
  if (minor === null) {
    // 只写主版本：`24` / `^24` / `~24` / `24.x`
    switch (op) {
      case '':
      case '=':
      case '^':
      case '~':
        return [
          { op: '>=', version: mk(major, 0, 0) },
          { op: '<', version: mk(major + 1, 0, 0) },
        ]
      case '>=':
        return [{ op: '>=', version: mk(major, 0, 0) }]
      case '>':
        return [{ op: '>=', version: mk(major + 1, 0, 0) }]
      case '<':
        return [{ op: '<', version: mk(major, 0, 0) }]
      case '<=':
        return [{ op: '<', version: mk(major + 1, 0, 0) }]
      default:
        return null
    }
  }
  if (patch === null) {
    // 主.次：`24.22` / `^24.22` / `~24.22` / `24.22.x`
    switch (op) {
      case '^':
        return [
          { op: '>=', version: mk(major, minor, 0) },
          { op: '<', version: major > 0 ? mk(major + 1, 0, 0) : mk(0, minor + 1, 0) },
        ]
      case '':
      case '=':
      case '~':
        return [
          { op: '>=', version: mk(major, minor, 0) },
          { op: '<', version: mk(major, minor + 1, 0) },
        ]
      case '>=':
        return [{ op: '>=', version: mk(major, minor, 0) }]
      case '>':
        return [{ op: '>=', version: mk(major, minor + 1, 0) }]
      case '<':
        return [{ op: '<', version: mk(major, minor, 0) }]
      case '<=':
        return [{ op: '<', version: mk(major, minor + 1, 0) }]
      default:
        return null
    }
  }
  // 完整 x.y.z（可带预发布）
  const v = mk(major, minor, patch, prerelease)
  switch (op) {
    case '^': {
      const upper = major > 0 ? mk(major + 1, 0, 0) : minor > 0 ? mk(0, minor + 1, 0) : mk(0, 0, patch + 1)
      return [{ op: '>=', version: v }, { op: '<', version: upper }]
    }
    case '~':
      return [{ op: '>=', version: v }, { op: '<', version: mk(major, minor + 1, 0) }]
    case '':
    case '=':
      return [{ op: '=', version: v }]
    case '>=':
    case '>':
    case '<=':
    case '<':
      return [{ op, version: v }]
    default:
      return null
  }
}

/** 连字符区间下界：`1.2.3 - ...` / `1.2 - ...` / `1 - ...`。 */
function hyphenLower(t: RawToken): NodeVersion | null {
  if (t.major === null) return mk(0, 0, 0)
  if (t.minor === null) return mk(t.major, 0, 0)
  if (t.patch === null) return mk(t.major, t.minor, 0)
  return mk(t.major, t.minor, t.patch, t.prerelease)
}

/** 连字符区间上界：完整版本用 `<=`；缺 patch/minor 时用下一个次版本/主版本的开区间。 */
function hyphenUpper(t: RawToken): Comparator | null {
  if (t.major === null) return null // `... - *`：无上界
  if (t.minor === null) return { op: '<', version: mk(t.major + 1, 0, 0) }
  if (t.patch === null) return { op: '<', version: mk(t.major, t.minor + 1, 0) }
  return { op: '<=', version: mk(t.major, t.minor, t.patch, t.prerelease) }
}

function parseBranch(branch: string): Comparator[] | null {
  const text = branch.trim()
  if (text === '') return null
  if (text.includes(' - ')) {
    const parts = text.split(' - ')
    if (parts.length !== 2) return null
    const lo = parseRawToken(parts[0] ?? '')
    const hi = parseRawToken(parts[1] ?? '')
    if (lo === null || hi === null || lo.op !== '' || hi.op !== '') return null
    const lower = hyphenLower(lo)
    if (lower === null) return null
    const out: Comparator[] = [{ op: '>=', version: lower }]
    const upper = hyphenUpper(hi)
    if (upper !== null) out.push(upper)
    return out
  }
  const tokens = text.split(' ').filter((s) => s !== '')
  if (tokens.length === 0) return null
  const out: Comparator[] = []
  for (const token of tokens) {
    const raw = parseRawToken(token)
    if (raw === null) return null
    const expanded = expandToken(raw)
    if (expanded === null) return null
    out.push(...expanded)
  }
  return out
}

/** 解析范围串；不合法返回 null。 */
export function parseNodeRange(range: string): NodeRange | null {
  const normalized = normalizeNodeRange(range)
  if (normalized === '') return null
  const out: Comparator[][] = []
  for (const branch of normalized.split(' || ')) {
    const parsed = parseBranch(branch)
    if (parsed === null) return null
    out.push(parsed)
  }
  return out
}

function comparatorMatches(v: NodeVersion, c: Comparator): boolean {
  const d = compareParsed(v, c.version)
  switch (c.op) {
    case '>=':
      return d >= 0
    case '>':
      return d > 0
    case '<=':
      return d <= 0
    case '<':
      return d < 0
    case '=':
      return d === 0
    default:
      return false
  }
}

/**
 * 版本是否满足范围（npm 语义：预发布候选只有在分支里显式出现同 core 的预发布比较器时才匹配）。
 * 范围不合法或版本不合法一律 false（调用方据此报错，不静默放行）。
 */
export function satisfiesNodeRange(version: string, range: string): boolean {
  const v = parseNodeVersion(version)
  if (v === null) return false
  const parsed = parseNodeRange(range)
  if (parsed === null) return false
  for (const branch of parsed) {
    if (!branch.every((c) => comparatorMatches(v, c))) continue
    if (v.prerelease !== '') {
      const allowPre = branch.some(
        (c) =>
          c.version.prerelease !== '' &&
          c.version.major === v.major &&
          c.version.minor === v.minor &&
          c.version.patch === v.patch,
      )
      if (!allowPre) continue
    }
    return true
  }
  return false
}

// ---- DSH 版本 → Node engines（离线回退表，来源：npm 包 package.json engines.node）----

export interface DshNodeEnginesRule {
  /** 该规则生效的起始 DSH 版本（含）。 */
  since: string
  /** engines.node 范围（规范写法，也是 NODE_TARGET_TABLE 的键）。 */
  engines: string
  note: string
}

/** 离线表：按 `since` 升序；命中「最后一个 since ≤ 目标版本」的规则。 */
export const DSH_NODE_ENGINES: readonly DshNodeEnginesRule[] = [
  {
    since: '0.0.0',
    engines: '>=22.15.0',
    note: '0.1.x–0.2.1 未声明 engines；沿用插件既有最低要求（DSH 0.1.7+ 的 node:zlib zstd 需 ≥22.15）',
  },
  {
    since: '0.2.2-alpha.2',
    engines: '>=24.9.0',
    note: 'npm 核对：0.2.2-alpha.2 起声明 >=24.9.0（含 0.2.2-rc.1..rc.5、0.2.3-alpha.1）',
  },
  {
    since: '0.2.3-alpha.2',
    engines: '^24.22.3 || >=26.13.1',
    note: 'npm 核对：0.2.3-alpha.2 起（含 0.3.0-alpha.1 / rc.1 / rc.2 / rc.3 / rc.4 / rc.5）声明 ^24.22.3 || >=26.13.1',
  },
]

/** 离线表最后核验到的 DSH 版本；高于它的版本查表结果可能过时（`tableStale`）。 */
export const DSH_NODE_TABLE_VERIFIED_THROUGH = '0.4.0-rc.1'

/** 默认范围（目标版本不可解析时用最新一条，保证不选到过旧 Node）。 */
function defaultRange(): string {
  const last = DSH_NODE_ENGINES[DSH_NODE_ENGINES.length - 1]
  return last?.engines ?? '>=24.9.0'
}

export interface NodeRequirement {
  /** 目标 DSH 版本（可能为空=未指定）。 */
  dshVersion: string
  /** 所需 Node 范围（可直接喂给 satisfiesNodeRange / selectNodeTarget）。 */
  range: string
  /** 来源：调用方显式覆盖 / 离线表 / 目标版本不可解析时的默认。 */
  source: 'override' | 'table' | 'default'
  /** 目标 DSH 版本高于离线表最后核验版本：表可能未覆盖其 engines，建议读安装树 manifest 或联网核对。 */
  tableStale: boolean
}

/**
 * 从 DSH 版本推导所需 Node engines 范围。
 * @param opts.engines 显式覆盖（如读自安装树 package.json 的 `engines.node`）；非法值会被忽略并回退离线表。
 */
export function nodeRequirementForDsh(dshVersion: string, opts: { engines?: string } = {}): NodeRequirement {
  const rawVersion = String(dshVersion ?? '').trim()
  const override = String(opts.engines ?? '').trim()
  if (override !== '' && parseNodeRange(override) !== null) {
    return { dshVersion: rawVersion, range: normalizeNodeRange(override), source: 'override', tableStale: false }
  }
  const parsed = parseNodeVersion(rawVersion)
  if (parsed === null) {
    return { dshVersion: rawVersion, range: defaultRange(), source: 'default', tableStale: false }
  }
  let range = defaultRange()
  for (const rule of DSH_NODE_ENGINES) {
    if (compareNodeVersions(formatNodeVersion(parsed), rule.since) >= 0) range = rule.engines
  }
  return {
    dshVersion: rawVersion,
    range,
    source: 'table',
    tableStale: compareNodeVersions(formatNodeVersion(parsed), DSH_NODE_TABLE_VERIFIED_THROUGH) > 0,
  }
}

// ---- 下载目标选择（离线回退表 + 在线 index.json）----

export interface NodeIndexEntry {
  version: string
  /** Node 官方 index.json 的 `lts`：LTS 代号字符串 / false。 */
  lts?: string | boolean
  date?: string
}

/** 离线回退候选（版本真实存在，按新→旧；用于在线 index 不可用或未覆盖的范围）。 */
export const NODE_OFFLINE_VERSIONS: readonly string[] = ['26.15.0', '24.24.0', '24.22.3', '22.24.0']

export interface NodeTargetRule {
  /** 对应的 DSH engines.node 范围（精确匹配，空白归一化后比较）。 */
  range: string
  /** 首选下载版本（实测/稳定优先）。 */
  target: string
  /** 备选版本（target 不在在线索引中时，按序采用；均为已核对的真实版本）。 */
  alternates: readonly string[]
  reason: string
}

/**
 * 实测目标表：范围 → 首选 Node 版本。改表前请核对 nodejs.org/dist/index.json 与真实运行证据；
 * 不在表内的范围走在线 index 选「最高 LTS」，离线时走 NODE_OFFLINE_VERSIONS。
 */
export const NODE_TARGET_TABLE: readonly NodeTargetRule[] = [
  {
    range: '^24.22.3 || >=26.13.1',
    target: '26.15.0',
    alternates: ['24.22.3'],
    reason:
      'DSH 0.3.0-rc.2 / rc.3 / rc.4 的 engines；26.15.0 = Node 26 最新 LTS（Lithium，2026-12-07 安全版），本机以它运行 DSH 0.3.0-rc.2 / rc.3 / rc.4 实测；24.22.3 = DSH 0.3.0-rc.2 / rc.3 / rc.4 的 npm 发布工具链（_nodeVersion 均为 24.22.3）与 engines 下界（Krypton LTS）',
  },
  {
    range: '>=24.9.0',
    target: '24.22.3',
    alternates: ['24.24.0'],
    reason:
      'DSH 0.2.2 线的 engines；24.22.3 = Krypton LTS 且与 0.3.0 的发布工具链一致（24.24.0 为同线最新补丁，作备选）',
  },
  {
    range: '>=22.15.0',
    target: '24.22.3',
    alternates: ['22.24.0'],
    reason:
      'DSH 0.1.x–0.2.1 未声明 engines；DSH 0.1.5–0.2.1 实际以 Node 24.20/24.21 发布（npm _nodeVersion），故取 24.22.3 而非 22.x；22.24.0 为旧线备选',
  },
]

export interface TestedTarget {
  target: string
  alternates: readonly string[]
  reason: string
}

/** 按范围精确查实测目标表；无命中返回 null。 */
export function testedTargetForRange(range: string): TestedTarget | null {
  const normalized = normalizeNodeRange(range)
  if (normalized === '') return null
  for (const rule of NODE_TARGET_TABLE) {
    if (normalizeNodeRange(rule.range) === normalized) {
      return { target: rule.target, alternates: rule.alternates, reason: rule.reason }
    }
  }
  return null
}

export interface NodeTargetSelection {
  version: string
  /** tested=命中实测表；index-lts=在线索引里的最高 LTS；index=在线索引里的最高版本；offline=离线回退表。 */
  source: 'tested' | 'index-lts' | 'index' | 'offline'
  reason: string
}

export interface SelectNodeTargetOptions {
  /**
   * 在线 index.json 条目：
   * - 传数组：只从该索引 + 实测表（且必须存在于索引）里选；
   * - 传 null：在线索引不可用，走离线回退表；
   * - 不传：不联网；命中实测表则用实测目标，否则走离线回退表。
   */
  index?: readonly NodeIndexEntry[] | null
  /** 覆盖实测目标表（测试/自定义策略用）。 */
  tested?: readonly string[]
  /** 覆盖离线候选（测试用）。 */
  offlineVersions?: readonly string[]
}

function highestSatisfying(
  versions: readonly string[],
  range: string,
  filter?: (v: string) => boolean,
): string | null {
  let best: string | null = null
  for (const v of versions) {
    if (filter !== undefined && !filter(v)) continue
    if (parseNodeVersion(v) === null || !satisfiesNodeRange(v, range)) continue
    if (best === null || compareNodeVersions(v, best) > 0) best = v
  }
  return best
}

/**
 * 为 Node 范围选择下载目标：
 * 1. 实测表命中（且在线索引可用时该版本存在）→ 用实测目标（先 target 后 alternates，按序）；
 * 2. 在线索引可用 → 满足范围的最高 LTS；没有 LTS 则最高版本；
 * 3. 否则 → 离线回退表里满足范围的最高版本；都没有返回 null（调用方报「找不到可用版本」）。
 */
export function selectNodeTarget(range: string, opts: SelectNodeTargetOptions = {}): NodeTargetSelection | null {
  const normalized = normalizeNodeRange(range)
  if (normalized === '' || parseNodeRange(normalized) === null) return null
  const table = testedTargetForRange(normalized)
  const tested = opts.tested ?? (table === null ? [] : [table.target, ...table.alternates])
  const index = opts.index
  const inIndex = (v: string): boolean => index === undefined || index === null || index.some((e) => e.version === v)

  for (const candidate of tested) {
    if (!satisfiesNodeRange(candidate, normalized)) continue
    if (!inIndex(candidate)) continue
    return {
      version: candidate,
      source: 'tested',
      reason: table !== null ? table.reason : '实测候选（自定义）',
    }
  }

  if (index !== undefined && index !== null) {
    const lts = index.filter((e) => e.lts !== undefined && e.lts !== false).map((e) => e.version)
    const ltsBest = highestSatisfying(lts, normalized)
    if (ltsBest !== null) {
      return { version: ltsBest, source: 'index-lts', reason: `nodejs.org index.json 中满足 ${normalized} 的最高 LTS` }
    }
    const anyBest = highestSatisfying(
      index.map((e) => e.version),
      normalized,
    )
    if (anyBest !== null) {
      return { version: anyBest, source: 'index', reason: `nodejs.org index.json 中满足 ${normalized} 的最高版本` }
    }
    return null
  }

  const offlineBest = highestSatisfying(opts.offlineVersions ?? NODE_OFFLINE_VERSIONS, normalized)
  if (offlineBest !== null) {
    return { version: offlineBest, source: 'offline', reason: `离线回退表（在线索引不可用）满足 ${normalized} 的最高版本` }
  }
  return null
}

/** 在线 index.json 地址（官方优先、npmmirror 镜像回退）。 */
export const NODE_INDEX_URLS: readonly string[] = [
  'https://nodejs.org/dist/index.json',
  'https://npmmirror.com/mirrors/node/index.json',
]

/** 解析 nodejs.org/dist/index.json（或 npmmirror 同构镜像）；结构不合法返回 null。 */
export function parseNodeIndex(json: string): NodeIndexEntry[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const out: NodeIndexEntry[] = []
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue
    const raw = item as { version?: unknown; lts?: unknown; date?: unknown }
    if (typeof raw.version !== 'string' || parseNodeVersion(raw.version) === null) continue
    const entry: NodeIndexEntry = { version: raw.version.replace(/^v/, '') }
    if (typeof raw.lts === 'string' || typeof raw.lts === 'boolean') entry.lts = raw.lts
    if (typeof raw.date === 'string') entry.date = raw.date
    out.push(entry)
  }
  return out
}

// ---- 下载资产 / URL / SHASUMS ----

export type NodeArchiveKind = 'zip' | 'tar.gz'

export interface NodeAsset {
  version: string
  platform: string
  arch: string
  /** 发行包内顶层目录名，也是压缩包文件名的前缀：node-v26.15.0-win-x64 */
  baseName: string
  fileName: string
  kind: NodeArchiveKind
  /** 解压后应出现的顶层目录名（同 baseName）。 */
  distDirName: string
}

const ARCH_SUFFIX: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  win32: { x64: 'win-x64', arm64: 'win-arm64' },
  darwin: { x64: 'darwin-x64', arm64: 'darwin-arm64' },
  linux: { x64: 'linux-x64', arm64: 'linux-arm64', ppc64le: 'linux-ppc64le', s390x: 'linux-s390x' },
}

/**
 * 目标平台的 Node 官方发行包描述；不支持的平台/架构返回 null（调用方报 unsupported-platform）。
 * 与 nodejs.org/dist 命名一致：Windows 为 zip，macOS/Linux 为 tar.gz；不提供 32 位 Windows（Node 26 已不发）。
 */
export function nodeAssetFor(version: string, platform: string, arch: string): NodeAsset | null {
  const v = String(version ?? '').trim().replace(/^v/, '')
  if (parseNodeVersion(v) === null) return null
  const suffix = ARCH_SUFFIX[platform]?.[arch]
  if (suffix === undefined) return null
  const kind: NodeArchiveKind = platform === 'win32' ? 'zip' : 'tar.gz'
  const baseName = `node-v${v}-${suffix}`
  return {
    version: v,
    platform,
    arch,
    baseName,
    fileName: `${baseName}.${kind}`,
    kind,
    distDirName: baseName,
  }
}

/** 下载源：官方直连优先，npmmirror 镜像回退（与本机网络实测一致）。 */
export const NODE_DIST_BASES: readonly string[] = [
  'https://nodejs.org/dist',
  'https://npmmirror.com/mirrors/node',
]

/** 压缩包下载 URL（按源顺序）。 */
export function nodeDistUrls(version: string, fileName: string): string[] {
  const v = String(version ?? '').trim().replace(/^v/, '')
  return NODE_DIST_BASES.map((base) => `${base}/v${v}/${fileName}`)
}

/** SHASUMS256.txt 下载 URL（按源顺序）。 */
export function nodeShasumsUrls(version: string): string[] {
  const v = String(version ?? '').trim().replace(/^v/, '')
  return NODE_DIST_BASES.map((base) => `${base}/v${v}/SHASUMS256.txt`)
}

const SHASUM_LINE_RE = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/

/**
 * 从 SHASUMS256.txt 里取指定文件的 SHA256（小写 hex）；找不到/格式不对返回 null。
 * 只接受 64 位十六进制，避免把截断/错误行当成校验值。
 */
export function parseShasums(text: string, fileName: string): string | null {
  const target = String(fileName ?? '').trim()
  if (target === '') return null
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const m = SHASUM_LINE_RE.exec(line)
    if (m === null) continue
    if (m[2] === target) return m[1].toLowerCase()
  }
  return null
}

/** 从 `node -v` 输出里取版本号（`v26.15.0` → `26.15.0`）；解析失败返回空串。 */
export function parseNodeVersionOutput(output: string): string {
  const m = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(String(output ?? ''))
  return m === null ? '' : m[1]
}
