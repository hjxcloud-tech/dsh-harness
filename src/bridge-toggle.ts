/**
 * 桥接总开关（v3.2.0）：关闭时把桥接从当前 DSH Profile 的补丁层摘掉，并移除
 * `node_modules/dsh-obsidian-bridge` 链接；不删除桥接包目录（保留现场，便于排查/重新开启）。
 *
 * 为什么不直接复用 `bridge.ts` 的写入函数：`upsertBridgeEntry` 只负责 upsert，摘除需要
 * 识别「自己写入的条目」并只删这一项，绝不能误删用户自己在 `cordis.patch.yml` 里的条目。
 * 本模块是纯函数 + 窄文件操作，便于单测；`bridge.ts` 保持单一写入职责。
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BRIDGE_ENTRY_ID,
  BRIDGE_FILENAME,
  BRIDGE_PACKAGE_NAME,
  bridgeClientPath,
  bridgeModulePath,
  bridgePackageDir,
  bridgePackageLinkPath,
  dshHomeDir,
  dshProfileDir,
} from './bridge'
import { inspectBridgeLink, type BridgeLinkState } from './bridge-link'
import { bridgeStateFile } from './bridge-state-dir'

/** 当前桥接落盘位置（设置页说明弹窗与实际摘除共用同一事实源）。 */
export interface BridgeInstallPaths {
  /** 生效的 DSH_HOME。 */
  home: string
  profile: string
  profileDir: string
  packageDir: string
  modulePath: string
  clientPath: string
  packageJsonPath: string
  /** package 模式下 profile 的 node_modules 链接。 */
  linkPath: string
  /** 补丁文件（桥接条目写入这里）。 */
  patchPath: string
  /** 旧布局的松散 .mjs（仅用于说明/排查）。 */
  legacyModulePath: string
  /** 注入去重台账与决策日志（桥接运行期写入包目录）。 */
  ledgerPath: string
  injectLogPath: string
  /** 生效的桥接形态（由文件/链接是否存在推断，不读取设置）。 */
  installed: boolean
  /** 补丁条目 name 的形态（package=裸包名；path=file:// 路径；none=没有桥接条目）。 */
  patchMode: 'package' | 'path' | 'none'
  /** 实际生效形态：仅当补丁为裸包名且 node_modules 链接健康解析到规范包目录时为 package。 */
  actualMode: 'package' | 'path' | 'none'
  /** node_modules 链接的真实磁盘形态（健康/断链/旧副本/外链/占用/缺失/错误）。 */
  linkState: BridgeLinkState
  /** 仅当补丁与真实链接同时满足 package 形态时为 true。 */
  packageMode: boolean
}

/** 计算当前 profile 的桥接路径与状态；纯读取，不创建目录。 */
export function bridgeInstallPaths(home: string = dshHomeDir(), profile: string = 'web'): BridgeInstallPaths {
  const p = profile === '' ? 'web' : profile
  const profileDir = dshProfileDir(p, home)
  const packageDir = bridgePackageDir(profileDir)
  const modulePath = bridgeModulePath(profileDir)
  const linkPath = bridgePackageLinkPath(profileDir)
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const link = inspectBridgeLink(packageDir, linkPath)
  let patchText = ''
  let installed = false
  try {
    patchText = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    installed = existsSync(modulePath) && existsSync(patchPath) && patchText.includes(BRIDGE_ENTRY_ID)
  } catch {
    installed = false
  }
  const entryName = patchEntryName(patchText)
  const patchMode: BridgeInstallPaths['patchMode'] =
    entryName === BRIDGE_PACKAGE_NAME ? 'package' : entryName === null ? 'none' : 'path'
  const packageMode = link.packageMode && patchMode === 'package'
  const actualMode: BridgeInstallPaths['actualMode'] = packageMode ? 'package' : patchMode === 'path' ? 'path' : 'none'
  return {
    home,
    profile: p,
    profileDir,
    packageDir,
    modulePath,
    clientPath: bridgeClientPath(profileDir),
    packageJsonPath: join(packageDir, 'package.json'),
    linkPath,
    patchPath,
    legacyModulePath: join(profileDir, BRIDGE_FILENAME),
    // v3.3.0：台账/日志迁到 %TEMP% 桥接状态目录（按 home+profile 哈希）
    ledgerPath: bridgeStateFile(home, p, 'inject-ledger.json'),
    injectLogPath: bridgeStateFile(home, p, 'inject-log.jsonl'),
    installed,
    patchMode,
    actualMode,
    linkState: link.state,
    packageMode,
  }
}

/** 取桥接补丁条目的 name（与 writeBridgeFiles 的块式输出兼容；找不到返回 null）。 */
function patchEntryName(content: string): string | null {
  const index = content.search(/id:\s*["']?dsh-obsidian-bridge["']?/)
  if (index < 0) return null
  const match = /name:\s*["']?([^\s"']+)["']?/.exec(content.slice(index, index + 400))
  return match === null ? null : match[1] ?? null
}

/**
 * 从补丁文件文本中摘除桥接条目（纯函数，幂等）。
 *
 * 只删除「包含 `id: dsh-obsidian-bridge` 的条目」：
 * - `- insert:` 块里只有我们这一项 → 连块删除；
 * - `- insert:` 块里还有别人的条目 → 只删我们的子项，保留别人的；
 * - 历史上直接写的顶层 `- id: dsh-obsidian-bridge` → 删除整块；
 * - 我们写入时附带的注释行（含 `dsh-obsidian-bridge`）一并清除。
 * 不解析 YAML 全量语法（补丁文件是顶层块式序列）；带 flow-array 的非常规文件不会匹配到 id，
 * 原样返回 changed=false，由调用方提示用户手动处理。
 */
export function removeBridgeEntryFromPatch(content: string): { content: string; changed: boolean } {
  if (content === '') return { content, changed: false }
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const hasTrailingNewline = content.endsWith('\n')
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  if (hasTrailingNewline) lines.pop()
  const out: string[] = []
  let changed = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // 顶层块起点：无缩进的 `- ...`（补丁文件顶层数组项）或 `- id:` 旧形态
    if (!/^-(\s|$)/.test(line)) {
      // 单独一行只属于桥接的注释（写入空文件时生成），或桥接 id 注释；保留其他注释
      if (/^#.*dsh-obsidian-bridge/.test(line)) {
        const next = nextMeaningful(lines, i + 1)
        if (next === -1 || /^-\s/.test(lines[next]) || /^#.*dsh-obsidian-bridge/.test(lines[next])) {
          changed = true
          i += 1
          continue
        }
      }
      out.push(line)
      i += 1
      continue
    }
    // 找本顶层块的结束位置（下一个顶层 `- ` 项或 EOF）
    let end = i + 1
    while (end < lines.length && !/^-(\s|$)/.test(lines[end])) end += 1
    const block = lines.slice(i, end)
    const idLines = block.map((l, idx) => ({ l, idx })).filter(({ l }) => /^\s*-\s+id:\s*dsh-obsidian-bridge\s*$/.test(l))
    if (idLines.length === 0) {
      // 不是我们的块；原样保留
      out.push(...block)
      i = end
      continue
    }
    changed = true
    // 判断这个顶层块是不是只包含我们的条目：统计嵌套 `- id:` 数量
    const allIds = block.filter((l) => /^\s*-\s+id:\s*\S+/.test(l))
    if (allIds.length === 1 && block[0].startsWith('- insert:')) {
      // 只有我们一项的 insert 块：整块删除
      i = end
      // 顺带删除紧挨着块前的桥接注释（已在上面处理时不会走到这里，这里兜底清理 out 末尾）
      while (out.length > 0 && /^#.*dsh-obsidian-bridge/.test(out[out.length - 1])) out.pop()
      continue
    }
    if (block[0].startsWith('- insert:')) {
      // 一个 insert 块里有多项：只删除我们的子项（含其后续更深缩进的行），保留别的
      const first = idLines[0]
      let subStart = first.idx
      // 开头若有专属于本子项的注释，向前吞掉（保留父块头）
      while (subStart > 1 && /^\s+#.*dsh-obsidian-bridge/.test(block[subStart - 1])) subStart -= 1
      let subEnd = first.idx + 1
      const indent = leadingSpaces(block[first.idx])
      while (subEnd < block.length && (block[subEnd].trim() === '' || leadingSpaces(block[subEnd]) > indent)) subEnd += 1
      // 如果删除后 insert 块只剩父头/空行，则连父块一起删
      const rest = [...block.slice(0, subStart), ...block.slice(subEnd)].filter((l) => l.trim() !== '')
      if (!rest.some((l) => /^\s*-\s+id:\s*\S+/.test(l))) {
        i = end
        while (out.length > 0 && /^#.*dsh-obsidian-bridge/.test(out[out.length - 1])) out.pop()
        continue
      }
      out.push(...block.slice(0, subStart), ...block.slice(subEnd))
      i = end
      continue
    }
    // 历史顶层 `- id: dsh-obsidian-bridge` 块：整块删除
    i = end
    while (out.length > 0 && /^#.*dsh-obsidian-bridge/.test(out[out.length - 1])) out.pop()
  }
  if (!changed) return { content, changed: false }
  let next = out.join(eol)
  if (hasTrailingNewline) next += eol
  // 清理删除后可能留下的尾部空行（保留用户原有格式即可；最多去掉一个额外空行）
  if (next.trim() === '') next = ''
  return { content: next, changed: next !== content }
}

function leadingSpaces(line: string): number {
  const m = /^[ \t]*/.exec(line)
  return m ? m[0].length : 0
}

function nextMeaningful(lines: readonly string[], from: number): number {
  for (let i = from; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') return i
  }
  return -1
}

/** 原子写文本（同目录临时文件 + rename），避免补丁写半截。 */
function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, path)
}

/** 摘除桥接的落盘结果。 */
export interface RemoveBridgeResult {
  changed: boolean
  removedEntry: boolean
  removedLink: boolean
  paths: BridgeInstallPaths
  error?: string
}

/**
 * 关闭桥接：从当前 profile 摘除补丁条目 + package 模式的 node_modules 链接。
 * 幂等；不删除桥接包目录、不删除用户其它补丁条目、不改 DSH 源码。
 * 注意：DSH 服务若已在运行，内存里仍加载着旧插件，需重启服务才彻底卸载。
 */
export function removeBridgeInstall(home: string = dshHomeDir(), profile: string = 'web'): RemoveBridgeResult {
  const paths = bridgeInstallPaths(home, profile)
  let removedEntry = false
  let removedLink = false
  let changed = false
  let error: string | undefined
  try {
    if (existsSync(paths.patchPath)) {
      const before = readFileSync(paths.patchPath, 'utf8')
      const after = removeBridgeEntryFromPatch(before)
      if (after.changed) {
        atomicWrite(paths.patchPath, after.content)
        removedEntry = true
        changed = true
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  try {
    if (paths.linkState === 'healthy' || paths.linkState === 'broken-own-link') {
      rmSync(paths.linkPath, { recursive: true, force: true })
      removedLink = true
      changed = true
    }
  } catch (err) {
    error = error ?? (err instanceof Error ? err.message : String(err))
  }
  return { changed, removedEntry, removedLink, paths, ...(error !== undefined ? { error } : {}) }
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
