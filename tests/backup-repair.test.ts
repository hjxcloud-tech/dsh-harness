import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  backupAndRepairDshData,
  basicYamlCheck,
  buildYamlCheckDriverSource,
  repairDshConfig,
  repairDshSessions,
  validateYamlWithRuntime,
  type ConfigRepairSummary,
  type DshRepairProgress,
  type YamlKind,
  type YamlValidator,
} from '../src/backup-repair'
import { CLEANUP_MANIFEST, readCleanupManifest } from '../src/cleanup'
import { resolveSessionRepairRuntime, type SessionRepairRuntime } from '../src/session-repair'
import { tempDir } from './temp-track'

/* -------------------------------------------------------------------------- */
/* 夹具与工具                                                                  */
/* -------------------------------------------------------------------------- */

const DEFAULT_PATCH = '- id: demo\n  config:\n    k: v\n'

/** 只读预检/修复用隔离运行时：cwd 指到空目录 → DSH 格式 catalog 解析不到（结果只由驱动自身逻辑决定）。 */
function isolatedRuntime(): SessionRepairRuntime {
  return { nodePath: process.execPath, cwd: tempDir('dsh-br-rt-'), version: process.version }
}

/** 测试用 YAML 校验器：默认一律有效；`invalid` 谓词可指定哪些内容判为损坏。 */
function stubYaml(opts: { invalid?: (content: string, kind: YamlKind) => boolean; entryWarnings?: string[] } = {}): YamlValidator {
  return async (content, kind) => {
    if (opts.invalid?.(content, kind) === true) return { ok: false, validated: true, reason: 'stub: broken YAML' }
    return { ok: true, validated: true, entryWarnings: kind === 'patch' ? (opts.entryWarnings ?? []) : [] }
  }
}

/** 损坏内容标记：`BROKEN` 出现在文本里时，{@link brokenYaml} 判为解析失败。 */
function brokenYaml(): YamlValidator {
  return stubYaml({ invalid: (content) => content.includes('BROKEN') })
}
const ACCEPT_ALL = stubYaml()

function workspaceJson(
  sessionIds: string[] = [],
  extra: { archived?: string[]; pinned?: string[]; workspaceIds?: string[]; path?: string } = {},
): Record<string, unknown> {
  const workspaceIds = extra.workspaceIds ?? ['ws1']
  const workspaces: Record<string, unknown> = {}
  for (const id of workspaceIds) {
    workspaces[id] = {
      path: extra.path ?? 'C:\\proj',
      title: 'proj',
      sessionIds: id === 'ws1' ? sessionIds : [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  }
  return {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds,
      archivedSessionIds: extra.archived ?? [],
      pinnedSessionIds: extra.pinned ?? [],
      defaultWorkspaceId: workspaceIds[0] ?? 'ws1',
    },
    tables: { workspaces },
  }
}

interface ConfigHome {
  root: string
  home: string
  profileDir: string
}

function makeConfigHome(
  prefix: string,
  opts: { patch?: string | null; packageJson?: string; cordisYml?: string; workspace?: Record<string, unknown> } = {},
): ConfigHome {
  const root = tempDir(prefix)
  const home = join(root, '.dsh')
  const profileDir = join(home, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(join(home, 'storages'), { recursive: true })
  const pkg = opts.packageJson ?? JSON.stringify({ name: 'dsh-profile-web', version: '0.0.0', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }, null, 2) + '\n'
  writeFileSync(join(profileDir, 'package.json'), pkg)
  writeFileSync(join(profileDir, 'cordis.yml'), opts.cordisYml ?? '[]\n')
  const patch = opts.patch === undefined ? DEFAULT_PATCH : opts.patch
  if (patch !== null) writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify(opts.workspace ?? workspaceJson(), null, 2) + '\n')
  return { root, home, profileDir }
}

/** 在 home 同级写一份本插件形态的备份（manifest 必填 dshHome，listDshBackups 才认）。 */
function addBackup(
  root: string,
  home: string,
  name: string,
  opts: { kind?: 'manual' | 'pre-upgrade'; createdAt?: string; files?: Record<string, string> } = {},
): string {
  const dir = join(root, name)
  const kind = opts.kind ?? 'manual'
  const createdAt = opts.createdAt ?? '2026-12-14T10:00:00.000Z'
  mkdirSync(dir, { recursive: true })
  for (const [rel, content] of Object.entries(opts.files ?? {})) {
    const file = join(dir, ...rel.split('/'))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  writeFileSync(
    join(dir, CLEANUP_MANIFEST),
    JSON.stringify({ tool: 'dsh-harness', kind, protected: kind === 'manual', createdAt, timestamp: createdAt, dshHome: home, items: [], totalFiles: 0, totalBytes: 0 }, null, 2) + '\n',
  )
  return dir
}

/** 写一个 v4 会话目录（`--proj--/<id>/session.v4.jsonl.zstd`）；broken 时 user/message 缺 id/role。 */
function addSession(home: string, id: string, opts: { broken?: boolean; subagent?: boolean } = {}): string {
  const dir = join(home, 'sessions', '--proj--', id)
  mkdirSync(dir, { recursive: true })
  const header = opts.subagent
    ? { type: 'session', version: 4, id, createdAt: 0, cwd: 'C:\\proj', origin: 'subagent', parentSession: 'session-a' }
    : { type: 'session', version: 4, id, createdAt: 0, cwd: 'C:\\proj' }
  const message = opts.broken
    ? { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } }
    : { seq: 0, type: 'user/message', data: { id: 'm0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } }
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n${JSON.stringify(message)}\n`, 'utf8')))
  return file
}

function itemOf(summary: ConfigRepairSummary, id: string, scope?: 'profile' | 'storages' | 'root') {
  return summary.items.find((item) => item.id === id && (scope === undefined || item.scope === scope))
}

/* -------------------------------------------------------------------------- */
/* YAML 校验                                                                   */
/* -------------------------------------------------------------------------- */

describe('basicYamlCheck（无 DSH 运行时的保守结构检查）', () => {
  it('接受空数组、块式序列与注释开头；拒绝顶层映射与 Tab 缩进', () => {
    expect(basicYamlCheck('[]\n', 'patch').ok).toBe(true)
    expect(basicYamlCheck('# comment\n- id: x\n  config: {}\n', 'root').ok).toBe(true)
    expect(basicYamlCheck('- insert:\n    - id: x\n', 'patch').ok).toBe(true)
    expect(basicYamlCheck('', 'patch').ok).toBe(true)
    expect(basicYamlCheck('id: x\nconfig: {}\n', 'patch').ok).toBe(false)
    expect(basicYamlCheck('id: x\n', 'root').ok).toBe(false)
    expect(basicYamlCheck('- id: x\n\tconfig: {}\n', 'patch').ok).toBe(false)
    // generic（settings/credentials）不要求顶层序列，映射也接受
    expect(basicYamlCheck('version: 1\nrecords: {}\n', 'generic').ok).toBe(true)
    // 块标量（| / >）里的 Tab 不误判
    expect(basicYamlCheck('- id: x\n  config: |\n    line1\n    \tindented\n', 'patch').ok).toBe(true)
  })
})

describe('YAML 校验驱动（真跑 DSH 自带 yaml 解析器，可用时）', () => {
  const src = buildYamlCheckDriverSource()
  it('驱动脚本与 DSH 加载器同口径：core schema + !!js + 顶层序列 + 条目告警', () => {
    expect(src).toContain("await import('yaml')")
    expect(src).toContain("tag: 'tag:yaml.org,2002:js'")
    expect(src).toContain('top-level must be a YAML sequence')
    expect(src).toContain('neither id nor insert')
    expect(src).toContain('readFileSync(process.argv[1]')
    expect(src).toContain('JSON.stringify(obj)')
  })
  it('basicYamlCheck 与 DSH 解析器在正常补丁上结论一致（运行时可用时）', async () => {
    const resolved = resolveSessionRepairRuntime()
    if (!resolved.ok) return
    const runtime = resolved.runtime
    const valid = "# comment\n- insert:\n    - id: a\n      name: '@x/a'\n      disabled: !!js \"!ctx.get('profileContext')\"\n- id: b\n  disabled: true\n"
    const good = await validateYamlWithRuntime(valid, 'patch', runtime)
    expect(good.ok).toBe(true)
    expect(good.validated).toBe(true)
    expect(good.entryWarnings).toEqual([])
    expect(basicYamlCheck(valid, 'patch').ok).toBe(true)

    const broken = await validateYamlWithRuntime('- id: a\n  config: [1, 2\n', 'patch', runtime)
    expect(broken.ok).toBe(false)
    expect(broken.validated).toBe(true)
    expect(broken.reason ?? '').not.toBe('')

    const mapping = await validateYamlWithRuntime('id: a\nconfig: {}\n', 'patch', runtime)
    expect(mapping.ok).toBe(false)
    expect(mapping.validated).toBe(true)
    expect(mapping.reason ?? '').toContain('sequence')

    const warning = await validateYamlWithRuntime('- config: {}\n', 'patch', runtime)
    expect(warning.ok).toBe(true)
    expect((warning.entryWarnings ?? []).join(' ')).toContain('neither id nor insert')

    const generic = await validateYamlWithRuntime('version: 1\nrecords: {}\n', 'generic', runtime)
    expect(generic.ok).toBe(true)
    expect(generic.validated).toBe(true)
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：补丁层 + 桥接                                              */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：cordis.patch.yml 与桥接条目/桥接包', () => {
  it('补丁有效但缺桥接条目 → 幂等补写条目 + 补齐桥接包文件；保留原有条目并归档原件', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-patch-add-', { patch: '# user patch\n- id: demo\n  config:\n    k: v\n' })
    const now = new Date(2026, 11, 15, 11, 22, 33)
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0', now })
    expect(summary.ok).toBe(true)
    expect(summary.apply).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('fixed')
    expect(patch?.code).toBe('patch-bridge-restored')
    expect(patch?.actions).toContain('bridge-entry-added')
    expect(patch?.archivedTo).toBeTruthy()
    const bridge = itemOf(summary, 'bridge')
    expect(bridge?.status).toBe('fixed')
    expect(bridge?.code).toBe('bridge-restored')
    expect(itemOf(summary, 'package-json')?.status).toBe('ok')
    expect(itemOf(summary, 'cordis-yml')?.status).toBe('ok')
    expect(itemOf(summary, 'workspace')?.status).toBe('ok')
    // 补丁保留用户原有条目 + 新增桥接 insert 条目
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).toContain('- id: demo')
    expect(next).toContain('id: dsh-obsidian-bridge')
    expect(next).toContain('dsh-obsidian-bridge/index.mjs')
    // 桥接包文件由 writeBridgeFiles 补齐
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'package.json'))).toBe(true)
    // 改写前原件已归档（默认归档目录在 home 旁）
    expect(summary.archiveDir).toBe(join(root, '.dsh-config-archive-20261215-112233'))
    expect(readFileSync(join(summary.archiveDir, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toContain('# user patch')
  })

  it('dsh-fix 残留禁用块 → 清除并补写桥接条目（不保留 disabled: true 残留）', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-patch-heal-', {
      patch:
        '- id: demo\n  config:\n    k: v\n' +
        '# dsh-fix: disabled entry "dsh-obsidian-bridge"\n' +
        '- id: dsh-obsidian-bridge\n  disabled: true\n',
    })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0' })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('fixed')
    expect(patch?.code).toBe('patch-dsh-fix-healed')
    expect(patch?.actions).toContain('dsh-fix-disable-healed')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).not.toContain('dsh-fix: disabled entry')
    expect(next).not.toContain('disabled: true')
    expect(next).toContain('id: dsh-obsidian-bridge')
    expect(next).toContain('index.mjs')
    expect(next).toContain('- id: demo')
  })

  it('补丁损坏 + 历史有效备份 → 先归档原件再从最近有效备份恢复，并补写桥接条目', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-patch-restore-', { patch: 'BROKEN patch: [unclosed\n' })
    const backupDir = addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      files: { 'profiles/web/cordis.patch.yml': '- id: from-backup\n  config: {}\n' },
    })
    const archiveDir = join(root, 'archive')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: brokenYaml(), bridgeVersion: '3.2.0', archiveDir })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('restored')
    expect(patch?.code).toBe('patch-restored-from-backup')
    expect(patch?.backupUsed).toBe(backupDir)
    expect(patch?.actions).toContain('restore-from-backup')
    expect(patch?.actions).toContain('bridge-entry-added')
    expect(patch?.archivedTo).toBe(join(archiveDir, 'profiles', 'web', 'cordis.patch.yml'))
    // 损坏原件已留档
    expect(readFileSync(patch?.archivedTo ?? '', 'utf8')).toContain('BROKEN')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).toContain('from-backup')
    expect(next).toContain('id: dsh-obsidian-bridge')
    expect(next).not.toContain('BROKEN')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
  })

  it('补丁损坏且没有可用备份 → 拒绝改写（原文件保持不动、归档一份供排查，ok=false）', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-patch-refuse-', { patch: 'BROKEN patch: [unclosed\n' })
    const archiveDir = join(root, 'archive')
    const before = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: brokenYaml(), archiveDir })
    expect(summary.ok).toBe(false)
    expect(summary.refused).toBeGreaterThanOrEqual(1)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('refused')
    expect(patch?.code).toBe('patch-corrupt-refused')
    expect(patch?.detail ?? '').toContain('原文件未改动')
    // 原文件保持不动
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(before)
    // 但留了档（先留档再尝试修复）
    expect(readFileSync(join(archiveDir, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toBe(before)
    // 没有把桥接包写进去
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
  })

  it('补丁缺失且无备份 → 新建补丁并写入桥接条目（ensureBridge 默认 true）', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-patch-create-', { patch: null })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0' })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('fixed')
    expect(patch?.code).toBe('patch-created')
    expect(patch?.actions).toContain('create')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).toContain('id: dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
  })

  it('补丁里只有 id 没有 name 的桥接覆盖条目 → 拒绝自动改写（避免 upsert 误改下一个条目的 name）', async () => {
    const patch =
      '- id: dsh-obsidian-bridge\n  disabled: true\n' +
      '- id: other\n  name: "@x/other"\n  config: {}\n'
    const { home, profileDir } = makeConfigHome('dsh-br-patch-ambiguous-', { patch })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0' })
    expect(summary.ok).toBe(false)
    const bridge = itemOf(summary, 'bridge')
    expect(bridge?.status).toBe('refused')
    expect(bridge?.code).toBe('bridge-ambiguous-entry')
    // 补丁与其它条目完全未被改动
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
  })

  it('写后复验失败 → 回滚到修复前补丁并报告 refused（patch-repair-invalid）', async () => {
    const original = '- id: demo\n  config: {}\n'
    const { root, home, profileDir } = makeConfigHome('dsh-br-patch-rollback-', { patch: original })
    // 初次校验通过；一旦补丁里出现桥接条目就判非法 → 模拟「写后复检失败」
    const picky: YamlValidator = async (content) => {
      if (content.includes('dsh-obsidian-bridge')) return { ok: false, validated: true, reason: 'stub: post-write invalid' }
      return { ok: true, validated: true, entryWarnings: [] }
    }
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: picky, bridgeVersion: '3.2.0', archiveDir: join(root, 'archive') })
    expect(summary.ok).toBe(false)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('refused')
    expect(patch?.code).toBe('patch-repair-invalid')
    expect(itemOf(summary, 'bridge')?.code).toBe('bridge-repair-rolled-back')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(original)
    // 原件已归档
    expect(existsSync(join(root, 'archive', 'profiles', 'web', 'cordis.patch.yml'))).toBe(true)
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：桥接总开关关闭（ensureBridge:false）                        */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：ensureBridge=false（桥接关闭时不得重新补写桥接）', () => {
  it('补丁有效但桥接未安装 → 不改补丁、不写桥接包；桥接项标记 skipped', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-off-skip-', { patch: DEFAULT_PATCH })
    const before = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0', ensureBridge: false })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('ok')
    expect(patch?.code).toBe('patch-ok')
    const bridge = itemOf(summary, 'bridge')
    expect(bridge?.status).toBe('skipped')
    expect(bridge?.code).toBe('bridge-skipped-disabled')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(before)
    expect(before).not.toContain('dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(existsSync(join(profileDir, 'node_modules', 'dsh-obsidian-bridge'))).toBe(false)
    expect(summary.archiveDir).toBe('')
  })

  it('补丁缺失且无备份 → 只建空补丁（[]），不写桥接条目/桥接包', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-off-create-', { patch: null })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0', ensureBridge: false })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('fixed')
    expect(patch?.code).toBe('patch-created')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next.trimEnd().endsWith('[]')).toBe(true)
    expect(next).not.toContain('dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(itemOf(summary, 'bridge')?.status).toBe('skipped')
  })

  it('补丁损坏 + 备份里的补丁含桥接条目 → 恢复时摘除桥接条目（不把关闭的桥接重新装上）', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-off-restore-', { patch: 'BROKEN patch: [unclosed\n' })
    const backupPatch = '- insert:\n    - id: dsh-obsidian-bridge\n      name: file:///old/profiles/web/dsh-obsidian-bridge/index.mjs\n- id: from-backup\n  config: {}\n'
    addBackup(root, home, '.dsh-backup-manual-20261214-100000', { files: { 'profiles/web/cordis.patch.yml': backupPatch } })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: brokenYaml(), bridgeVersion: '3.2.0', ensureBridge: false })
    expect(summary.ok).toBe(true)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('restored')
    expect(patch?.code).toBe('patch-restored-from-backup')
    expect(patch?.actions).toContain('bridge-entry-stripped')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).toContain('from-backup')
    expect(next).not.toContain('dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(itemOf(summary, 'bridge')?.code).toBe('bridge-skipped-disabled')
  })

  it('补丁有效且已有桥接条目 → 原样保留、不写桥接包（桥接关闭时不碰桥接相关配置）', async () => {
    const patch = '- insert:\n    - id: dsh-obsidian-bridge\n      name: file:///old/profiles/web/dsh-obsidian-bridge/index.mjs\n'
    const { home, profileDir } = makeConfigHome('dsh-br-off-existing-', { patch })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0', ensureBridge: false })
    expect(summary.ok).toBe(true)
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(patch)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    const bridge = itemOf(summary, 'bridge')
    expect(bridge?.status).toBe('skipped')
    expect(bridge?.detail ?? '').toContain('保持原样')
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：package.json / cordis.yml / profile 目录缺失               */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：package.json、cordis.yml 与 profile 目录缺失', () => {
  it('package.json 损坏 + 备份有效 → 归档并从备份恢复', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-pkg-restore-', { packageJson: '{ "name": BROKEN\n' })
    const backupPkg = JSON.stringify({ name: 'dsh-profile-web', version: '0.0.0', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }, null, 2) + '\n'
    const backupDir = addBackup(root, home, '.dsh-backup-manual-20261214-100000', { files: { 'profiles/web/package.json': backupPkg } })
    const archiveDir = join(root, 'archive')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir })
    expect(summary.ok).toBe(true)
    const pkg = itemOf(summary, 'package-json')
    expect(pkg?.status).toBe('restored')
    expect(pkg?.code).toBe('package-json-restored-from-backup')
    expect(pkg?.backupUsed).toBe(backupDir)
    expect(readFileSync(join(profileDir, 'package.json'), 'utf8')).toBe(backupPkg)
    expect(readFileSync(join(archiveDir, 'profiles', 'web', 'package.json'), 'utf8')).toContain('BROKEN')
  })

  it('package.json 损坏且无备份 → 拒绝改写（原文件不动、留档），不猜 bundles', async () => {
    const broken = '{ "name": BROKEN\n'
    const { root, home, profileDir } = makeConfigHome('dsh-br-pkg-refuse-', { packageJson: broken })
    const archiveDir = join(root, 'archive')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir })
    expect(summary.ok).toBe(false)
    const pkg = itemOf(summary, 'package-json')
    expect(pkg?.status).toBe('refused')
    expect(pkg?.code).toBe('package-json-unrecoverable')
    expect(readFileSync(join(profileDir, 'package.json'), 'utf8')).toBe(broken)
    expect(readFileSync(join(archiveDir, 'profiles', 'web', 'package.json'), 'utf8')).toBe(broken)
  })

  it('package.json 有效但缺 dsh.profile.bundles → 只报告告警（不改写）', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-pkg-warn-', { packageJson: '{"name":"dsh-profile-web"}\n' })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL })
    expect(summary.ok).toBe(true)
    const pkg = itemOf(summary, 'package-json')
    expect(pkg?.status).toBe('ok')
    expect(pkg?.detail ?? '').toContain('bundles')
    expect(summary.warnings.some((w) => w.includes('bundles'))).toBe(true)
    // 本项只报告、不改写；但同一轮桥接修复会按既有逻辑给 profile 清单补 version（需如实记在桥接项里）
    const nextPkg = readFileSync(join(profileDir, 'package.json'), 'utf8')
    expect(nextPkg).toContain('"name": "dsh-profile-web"')
    expect(nextPkg).not.toContain('bundles')
    expect(itemOf(summary, 'bridge')?.actions).toContain('profile-manifest-version-added')
  })

  it('cordis.yml 损坏 + 无备份 → 归档原件并重建空根 []', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-root-recreate-', { cordisYml: 'BROKEN: [\n' })
    const archiveDir = join(root, 'archive')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: brokenYaml(), archiveDir })
    expect(summary.ok).toBe(true)
    const rootItem = itemOf(summary, 'cordis-yml')
    expect(rootItem?.status).toBe('fixed')
    expect(rootItem?.code).toBe('cordis-yml-recreated')
    expect(rootItem?.actions).toContain('recreate-default')
    expect(readFileSync(join(profileDir, 'cordis.yml'), 'utf8').trimEnd().endsWith('[]')).toBe(true)
    expect(readFileSync(join(archiveDir, 'profiles', 'web', 'cordis.yml'), 'utf8')).toBe('BROKEN: [\n')
  })

  it('profile 目录整体缺失 + 备份 → 恢复关键配置后继续补桥接条目', async () => {
    const root = tempDir('dsh-br-profile-missing-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'storages'), { recursive: true })
    writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify(workspaceJson(), null, 2) + '\n')
    addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      files: {
        'profiles/web/package.json': JSON.stringify({ name: 'dsh-profile-web', version: '0.0.0', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }, null, 2) + '\n',
        'profiles/web/cordis.yml': '[]\n',
        'profiles/web/cordis.patch.yml': '- id: from-backup\n  config: {}\n',
      },
    })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0' })
    expect(summary.ok).toBe(true)
    const profile = itemOf(summary, 'profile')
    expect(profile?.status).toBe('restored')
    expect(profile?.code).toBe('profile-restored-from-backup')
    const profileDir = join(home, 'profiles', 'web')
    expect(existsSync(join(profileDir, 'package.json'))).toBe(true)
    expect(existsSync(join(profileDir, 'cordis.yml'))).toBe(true)
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toContain('from-backup')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toContain('id: dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
  })

  it('profile 目录整体缺失且无备份 → 只报告 profile-missing（不凭空建 profile）', async () => {
    const root = tempDir('dsh-br-profile-nobackup-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'storages'), { recursive: true })
    writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify(workspaceJson(), null, 2) + '\n')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, ensureBridge: false })
    expect(summary.ok).toBe(true)
    const profile = itemOf(summary, 'profile')
    expect(profile?.status).toBe('reported')
    expect(profile?.code).toBe('profile-missing')
    expect(existsSync(join(home, 'profiles', 'web'))).toBe(false)
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：workspace.json 与 sessions 一致性                          */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：storages/workspace.json 与 sessions 一致性（只报告，不删会话/登记）', () => {
  it('漏登记 + 登记了不存在的会话 → 只报告（issues 列出，会话与登记都不动，ok 仍为 true）', async () => {
    const { home } = makeConfigHome('dsh-br-ws-report-', { workspace: workspaceJson(['session-a', 'session-gone']) })
    const sessionA = addSession(home, 'session-a')
    const sessionB = addSession(home, 'session-b')
    // 子代理会话（裸 UUID）不算漏登记的顶层会话
    addSession(home, '06eba3cf-6997-46aa-ba9f-9d760e1bfa84', { subagent: true })
    const beforeWs = readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')
    // ensureBridge:false → 整轮不写任何文件（也验证 workspace「只报告」时确实零写入）
    const patchBefore = readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, ensureBridge: false })
    expect(summary.ok).toBe(true)
    const ws = itemOf(summary, 'workspace')
    expect(ws?.status).toBe('reported')
    expect(ws?.code).toBe('workspace-unregistered-sessions')
    expect(summary.issues.unregisteredSessions).toEqual(['session-b'])
    expect(summary.issues.missingSessions).toEqual(['session-gone'])
    // 只报告：workspace.json 与会话文件都未被改动
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toBe(beforeWs)
    expect(existsSync(sessionA)).toBe(true)
    expect(existsSync(sessionB)).toBe(true)
    expect(summary.archiveDir).toBe('')
    expect(readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toBe(patchBefore)
  })

  it('只有登记缺失（无漏登记）→ 报告 workspace-missing-sessions，不删登记', async () => {
    const { home } = makeConfigHome('dsh-br-ws-missing-', { workspace: workspaceJson(['session-a', 'session-gone']) })
    addSession(home, 'session-a')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL })
    expect(summary.ok).toBe(true)
    const ws = itemOf(summary, 'workspace')
    expect(ws?.status).toBe('reported')
    expect(ws?.code).toBe('workspace-missing-sessions')
    expect(summary.issues.missingSessions).toEqual(['session-gone'])
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toContain('session-gone')
  })

  it('漏登记 + 备份里是「只增不减」超集 → 从备份恢复 workspace.json（会话文件不动）', async () => {
    const { root, home } = makeConfigHome('dsh-br-ws-restore-', { workspace: workspaceJson(['session-a']) })
    addSession(home, 'session-a')
    const sessionB = addSession(home, 'session-b')
    const backupWs = JSON.stringify(workspaceJson(['session-a', 'session-b']), null, 2) + '\n'
    const backupDir = addBackup(root, home, '.dsh-backup-manual-20261214-100000', { files: { 'storages/workspace.json': backupWs } })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir: join(root, 'archive') })
    expect(summary.ok).toBe(true)
    const ws = itemOf(summary, 'workspace')
    expect(ws?.status).toBe('restored')
    expect(ws?.code).toBe('workspace-restored-from-backup')
    expect(ws?.backupUsed).toBe(backupDir)
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toContain('session-b')
    expect(existsSync(sessionB)).toBe(true)
    // 原件已归档
    expect(readFileSync(join(root, 'archive', 'storages', 'workspace.json'), 'utf8')).toContain('"session-a"')
    expect(summary.issues.unregisteredSessions).toEqual([])
  })

  it('漏登记 + 备份不是超集（会丢当前登记）→ 不恢复，只报告', async () => {
    const { root, home } = makeConfigHome('dsh-br-ws-nosuperset-', { workspace: workspaceJson(['session-a']) })
    addSession(home, 'session-a')
    addSession(home, 'session-b')
    // 备份只登记了 session-b，不含当前已有的 session-a → 恢复会丢登记，必须拒绝
    addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      files: { 'storages/workspace.json': JSON.stringify(workspaceJson(['session-b']), null, 2) + '\n' },
    })
    const beforeWs = readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL })
    expect(summary.ok).toBe(true)
    const ws = itemOf(summary, 'workspace')
    expect(ws?.status).toBe('reported')
    expect(ws?.code).toBe('workspace-unregistered-sessions')
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toBe(beforeWs)
  })

  it('workspace.json 损坏 + 备份有效 → 恢复；无备份 → 拒绝（原文件不动、留档、会话不删）', async () => {
    const broken = '{ "tables": BROKEN\n'
    const first = makeConfigHome('dsh-br-ws-corrupt-restore-', { workspace: {} })
    writeFileSync(join(first.home, 'storages', 'workspace.json'), broken)
    addSession(first.home, 'session-a')
    addBackup(first.root, first.home, '.dsh-backup-manual-20261214-100000', {
      files: { 'storages/workspace.json': JSON.stringify(workspaceJson(['session-a']), null, 2) + '\n' },
    })
    const restored = await repairDshConfig({ home: first.home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir: join(first.root, 'archive') })
    expect(restored.ok).toBe(true)
    expect(itemOf(restored, 'workspace')?.status).toBe('restored')
    expect(itemOf(restored, 'workspace')?.code).toBe('workspace-restored-from-backup')
    expect(readFileSync(join(first.home, 'storages', 'workspace.json'), 'utf8')).toContain('session-a')
    expect(readFileSync(join(first.root, 'archive', 'storages', 'workspace.json'), 'utf8')).toBe(broken)

    const second = makeConfigHome('dsh-br-ws-corrupt-refuse-', { workspace: {} })
    writeFileSync(join(second.home, 'storages', 'workspace.json'), broken)
    const sessionFile = addSession(second.home, 'session-a')
    const refused = await repairDshConfig({ home: second.home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir: join(second.root, 'archive') })
    expect(refused.ok).toBe(false)
    const ws = itemOf(refused, 'workspace')
    expect(ws?.status).toBe('refused')
    expect(ws?.code).toBe('workspace-corrupt-refused')
    expect(readFileSync(join(second.home, 'storages', 'workspace.json'), 'utf8')).toBe(broken)
    expect(existsSync(sessionFile)).toBe(true)
    expect(readFileSync(join(second.root, 'archive', 'storages', 'workspace.json'), 'utf8')).toBe(broken)
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：preferredBackupDir（v3.2.1「从备份修复」指定恢复来源）      */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：preferredBackupDir（用户指定的恢复来源优先）', () => {
  /** 可区分的合法 profile package.json（bundles 里带标记，便于断言用了哪份备份）。 */
  const pkgWith = (mark: string): string =>
    JSON.stringify({ name: 'dsh-profile-web', version: '0.0.0', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', mark] } } }, null, 2) + '\n'

  it('两份备份都可用时，优先用指定备份（即使它不是最新的一份）', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-preferred-')
    writeFileSync(join(profileDir, 'package.json'), '{ broken\n')
    const newer = addBackup(root, home, '.dsh-backup-manual-20261215-100000', {
      createdAt: '2026-12-15T10:00:00.000Z',
      files: { 'profiles/web/package.json': pkgWith('from-newer') },
    })
    const chosen = addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      createdAt: '2026-12-14T10:00:00.000Z',
      files: { 'profiles/web/package.json': pkgWith('from-chosen') },
    })
    const summary = await repairDshConfig({
      home,
      profile: 'web',
      validateYaml: ACCEPT_ALL,
      archiveDir: join(root, 'archive'),
      preferredBackupDir: chosen,
    })
    const item = itemOf(summary, 'package-json')
    expect(item?.status).toBe('restored')
    expect(item?.backupUsed).toBe(chosen)
    const restored = readFileSync(join(profileDir, 'package.json'), 'utf8')
    expect(restored).toContain('from-chosen')
    expect(restored).not.toContain('from-newer')
    expect(newer).not.toBe(chosen)
  })

  it('指定备份不存在 → 追加警告并回退到可用备份', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-preferred-missing-')
    writeFileSync(join(profileDir, 'package.json'), '{ broken\n')
    const valid = addBackup(root, home, '.dsh-backup-manual-20261215-100000', {
      files: { 'profiles/web/package.json': pkgWith('from-only') },
    })
    const summary = await repairDshConfig({
      home,
      profile: 'web',
      validateYaml: ACCEPT_ALL,
      archiveDir: join(root, 'archive'),
      preferredBackupDir: join(root, 'no-such-backup'),
    })
    expect(summary.warnings.some((w) => w.includes('指定的恢复来源备份不可用'))).toBe(true)
    expect(itemOf(summary, 'package-json')?.backupUsed).toBe(valid)
    expect(readFileSync(join(profileDir, 'package.json'), 'utf8')).toContain('from-only')
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshConfig：只读诊断（apply:false）与真实 YAML 运行时                   */
/* -------------------------------------------------------------------------- */

describe('repairDshConfig：只读诊断（apply:false）', () => {
  it('不写任何文件、不归档、不建桥接包；损坏/缺失与缺失桥接以 reported 呈现且 ok=false', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-dryrun-', { patch: 'BROKEN patch\n' })
    const beforeFiles = {
      patch: readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8'),
      pkg: readFileSync(join(profileDir, 'package.json'), 'utf8'),
      ws: readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'),
    }
    const archiveDir = join(root, 'archive')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: brokenYaml(), apply: false, archiveDir })
    expect(summary.apply).toBe(false)
    expect(summary.ok).toBe(false)
    expect(summary.fixed).toBe(0)
    expect(summary.restored).toBe(0)
    expect(summary.refused).toBe(0)
    const patch = itemOf(summary, 'patch')
    expect(patch?.status).toBe('reported')
    expect(patch?.code).toBe('patch-corrupt')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(beforeFiles.patch)
    expect(readFileSync(join(profileDir, 'package.json'), 'utf8')).toBe(beforeFiles.pkg)
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toBe(beforeFiles.ws)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(existsSync(archiveDir)).toBe(false)
    expect(summary.archiveDir).toBe('')
  })

  it('配置健康但桥接未安装 → 只读诊断报告 bridge-missing（不写盘）', async () => {
    const { home, profileDir } = makeConfigHome('dsh-br-dryrun-bridge-', { patch: DEFAULT_PATCH })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, apply: false })
    expect(summary.ok).toBe(false)
    const bridge = itemOf(summary, 'bridge')
    expect(bridge?.status).toBe('reported')
    expect(bridge?.code).toBe('bridge-missing')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
  })
})

describe('repairDshConfig：真实 DSH YAML 运行时（可用时）', () => {
  it('默认校验器能识别 DSH 风格补丁并完成桥接补写；结果可被 DSH 解析器复验', async () => {
    const resolved = resolveSessionRepairRuntime()
    if (!resolved.ok) return
    const runtime = resolved.runtime
    const realPatch = "# user patch with DSH js tag\n- id: some-plugin\n  disabled: !!js \"!ctx.get('profileContext')\"\n- id: demo\n  config:\n    k: v\n"
    const { home, profileDir } = makeConfigHome('dsh-br-real-yaml-', { patch: realPatch })
    const summary = await repairDshConfig({ home, profile: 'web', bridgeVersion: '3.2.0' })
    expect(summary.ok).toBe(true)
    expect(itemOf(summary, 'patch')?.status).toBe('fixed')
    expect(summary.issues.yamlUnvalidated).toEqual([])
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const check = await validateYamlWithRuntime(next, 'patch', runtime)
    expect(check.ok).toBe(true)
    expect(check.validated).toBe(true)
    expect(check.entryWarnings ?? []).toEqual([])
  })
})

/* -------------------------------------------------------------------------- */
/* repairDshSessions：预检 → 修复 → 复核                                        */
/* -------------------------------------------------------------------------- */

describe('repairDshSessions（复用 session-repair 引擎：预检 → 修复 → 复核）', () => {
  it('全部可读 → 不修复、不建备份；checked/brokenBefore/fixed 计数正确', async () => {
    const root = tempDir('dsh-br-sess-clean-')
    const home = join(root, '.dsh')
    addSession(home, 'session-a')
    const phases: string[] = []
    const outcome = await repairDshSessions({ home, runtime: isolatedRuntime(), onProgress: (p) => phases.push(p.phase) })
    expect(outcome.ok).toBe(true)
    expect(outcome.checked).toBe(1)
    expect(outcome.brokenBefore).toBe(0)
    expect(outcome.fixed).toBe(0)
    expect(outcome.stillBroken).toBe(0)
    expect(outcome.skipped).toBe(0)
    expect(outcome.items).toHaveLength(1)
    expect(outcome.originalsDir).toBeUndefined()
    expect(phases).toContain('session-check')
    expect(phases).not.toContain('session-repair')
    // 没有产生自动备份
    expect(existsSync(join(root, '.dsh-backup-manual'))).toBe(false)
  })

  it('发现不可读会话 → 自动先建手动持久备份 → 修复 → 复核可读；逐文件原件落在备份目录下', async () => {
    const root = tempDir('dsh-br-sess-repair-')
    const home = join(root, '.dsh')
    const broken = addSession(home, 'session-broken', { broken: true })
    const beforeBytes = readFileSync(broken)
    const phases: DshRepairProgress[] = []
    const outcome = await repairDshSessions({ home, runtime: isolatedRuntime(), onProgress: (p) => phases.push(p) })
    expect(outcome.ok).toBe(true)
    expect(outcome.checked).toBe(1)
    expect(outcome.brokenBefore).toBe(1)
    expect(outcome.fixed).toBe(1)
    expect(outcome.stillBroken).toBe(0)
    expect(outcome.failed).toBe(0)
    expect(outcome.fixedFiles).toEqual([broken])
    expect(outcome.recheck).toEqual({ total: 1, ok: 1, broken: 0, errors: 0, deferred: 0 })
    expect(readFileSync(broken).equals(beforeBytes)).toBe(false)
    // 自动创建的手动持久备份 + 逐文件 .bak
    const backupDirs = readdirSync(root).filter((name) => name.startsWith('.dsh-backup-manual-'))
    expect(backupDirs).toHaveLength(1)
    const backupDir = join(root, backupDirs[0])
    expect(readCleanupManifest(backupDir)?.kind).toBe('manual')
    expect(readCleanupManifest(backupDir)?.protected).toBe(true)
    expect(outcome.originalsDir).toBe(join(backupDir, 'session-repair-backup'))
    expect(readdirSync(outcome.originalsDir ?? '').length).toBeGreaterThanOrEqual(1)
    // 进度按阶段推进（同一阶段可能因逐文件回调整理出现多次，去重后看阶段顺序）
    expect([...new Set(phases.map((p) => p.phase))]).toEqual(['session-check', 'backup', 'session-repair', 'session-recheck'])
    expect(phases.some((p) => p.phase === 'session-repair' && p.total === 1 && p.current === 1)).toBe(true)
  })

  it('apply:false 只预检：不改会话、不建备份，stillBroken 给出数量', async () => {
    const root = tempDir('dsh-br-sess-checkonly-')
    const home = join(root, '.dsh')
    const broken = addSession(home, 'session-broken', { broken: true })
    const beforeBytes = readFileSync(broken)
    const outcome = await repairDshSessions({ home, runtime: isolatedRuntime(), apply: false })
    expect(outcome.ok).toBe(false)
    expect(outcome.brokenBefore).toBe(1)
    expect(outcome.stillBroken).toBe(1)
    expect(outcome.fixed).toBe(0)
    expect(outcome.fixedFiles).toEqual([])
    expect(readFileSync(broken).equals(beforeBytes)).toBe(true)
    expect(readdirSync(root).filter((name) => name.startsWith('.dsh-backup-manual-'))).toHaveLength(0)
  })

  it('运行时不可用（runtime:null）→ 明确报错、不写任何文件', async () => {
    const root = tempDir('dsh-br-sess-nort-')
    const home = join(root, '.dsh')
    const broken = addSession(home, 'session-broken', { broken: true })
    const beforeBytes = readFileSync(broken)
    const outcome = await repairDshSessions({ home, runtime: null })
    expect(outcome.ok).toBe(false)
    expect(outcome.error ?? '').not.toBe('')
    expect(outcome.checked).toBe(1)
    expect(outcome.fixed).toBe(0)
    expect(readFileSync(broken).equals(beforeBytes)).toBe(true)
  })
})

/* -------------------------------------------------------------------------- */
/* backupAndRepairDshData：一键备份与修复编排                                   */
/* -------------------------------------------------------------------------- */

interface OrchestratorHome extends ConfigHome {
  brokenFile: string
  cleanFile: string
  beforeBytes: Buffer
}

function makeOrchestratorHome(prefix: string): OrchestratorHome {
  const cfg = makeConfigHome(prefix, { workspace: workspaceJson(['session-a', 'session-b']) })
  const cleanFile = addSession(cfg.home, 'session-a')
  const brokenFile = addSession(cfg.home, 'session-b', { broken: true })
  return { ...cfg, brokenFile, cleanFile, beforeBytes: readFileSync(brokenFile) }
}

describe('backupAndRepairDshData（一键备份与修复）', () => {
  it('先持久备份 → 会话预检/修复/复核 → 配置修复；备份为 manual/protected 且包含修复前原件', async () => {
    const { root, home, profileDir, brokenFile, beforeBytes } = makeOrchestratorHome('dsh-br-e2e-')
    const now = new Date(2026, 11, 15, 11, 22, 33)
    const phases: string[] = []
    let quiesced = false
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      sessionRuntime: isolatedRuntime(),
      validateYaml: ACCEPT_ALL,
      bridgeVersion: '3.2.0',
      now,
      backup: {
        beforeBackup: () => {
          quiesced = true
        },
      },
      onProgress: (p) => phases.push(p.phase),
    })
    expect(quiesced).toBe(true)
    expect(result.ok).toBe(true)
    expect(result.error).toBeUndefined()
    expect(result.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233'))
    expect(result.backup?.kind).toBe('manual')
    expect(result.backup?.protected).toBe(true)
    expect(result.backup?.pruned).toEqual([])
    expect(readCleanupManifest(result.backupDir)?.kind).toBe('manual')
    expect(readCleanupManifest(result.backupDir)?.dshHome).toBe(home)

    // 备份里是修复前的会话原件（与调用前字节一致）
    const backupBroken = join(result.backupDir, 'sessions', '--proj--', 'session-b', 'session.v4.jsonl.zstd')
    expect(readFileSync(backupBroken).equals(beforeBytes)).toBe(true)
    // 会话已修复
    expect(readFileSync(brokenFile).equals(beforeBytes)).toBe(false)
    expect(result.sessions?.ok).toBe(true)
    expect(result.sessions?.checked).toBe(2)
    expect(result.sessions?.brokenBefore).toBe(1)
    expect(result.sessions?.fixed).toBe(1)
    expect(result.sessions?.stillBroken).toBe(0)
    expect(result.sessions?.fixedFiles).toEqual([brokenFile])
    expect(result.sessions?.originalsDir).toBe(join(result.backupDir, 'session-repair-backup'))
    expect(readdirSync(result.sessions?.originalsDir ?? '').length).toBeGreaterThanOrEqual(1)

    // 配置：桥接条目补写 + 原件归档到本次备份目录下
    expect(result.config?.ok).toBe(true)
    expect(itemOf(result.config as ConfigRepairSummary, 'patch')?.status).toBe('fixed')
    expect(itemOf(result.config as ConfigRepairSummary, 'bridge')?.status).toBe('fixed')
    expect(itemOf(result.config as ConfigRepairSummary, 'workspace')?.status).toBe('ok')
    const patchNow = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(patchNow).toContain('id: dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
    expect(existsSync(join(result.backupDir, 'config-originals', 'profiles', 'web', 'cordis.patch.yml'))).toBe(true)
    expect(result.config?.archiveDir).toBe(join(result.backupDir, 'config-originals'))

    // 进度阶段顺序（同一阶段可能重复推送：逐文件回调 + 初始 0/total，去重相邻后看顺序）
    expect(phases.filter((phase, index) => index === 0 || phases[index - 1] !== phase)).toEqual([
      'backup',
      'session-check',
      'session-repair',
      'session-recheck',
      'config',
      'done',
    ])
  })

  it('restoreFromBackupDir（v3.2.1）：结果带 sourceBackupDir，配置恢复优先用指定备份', async () => {
    const { root, home, profileDir } = makeConfigHome('dsh-br-source-', { patch: 'BROKEN patch\n' })
    const chosen = addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      createdAt: '2026-12-14T10:00:00.000Z',
      files: { 'profiles/web/cordis.patch.yml': '- id: from-chosen\n  config: {}\n' },
    })
    addBackup(root, home, '.dsh-backup-manual-20261215-100000', {
      createdAt: '2026-12-15T10:00:00.000Z',
      files: { 'profiles/web/cordis.patch.yml': '- id: from-newer\n  config: {}\n' },
    })
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      sessionRuntime: isolatedRuntime(),
      validateYaml: brokenYaml(),
      ensureBridge: false,
      restoreFromBackupDir: chosen,
      now: new Date(2026, 11, 15, 11, 0, 0),
    })
    expect(result.sourceBackupDir).toBe(chosen)
    expect(result.backupDir).not.toBe(chosen)
    expect(itemOf(result.config as ConfigRepairSummary, 'patch')?.backupUsed).toBe(chosen)
    const patchNow = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(patchNow).toContain('from-chosen')
    expect(patchNow).not.toContain('from-newer')
    expect(root).toBeTruthy()
  })

  it('同一秒重复点击 → 生成新的手动备份（-2），旧备份不被覆盖且仍是修复前原件', async () => {
    const { root, home, brokenFile, beforeBytes } = makeOrchestratorHome('dsh-br-e2e-twice-')
    const now = new Date(2026, 11, 15, 11, 22, 33)
    const common = { home, profile: 'web', sessionRuntime: isolatedRuntime(), validateYaml: ACCEPT_ALL, bridgeVersion: '3.2.0', now }
    const first = await backupAndRepairDshData(common)
    expect(first.ok).toBe(true)
    const afterRepairBytes = readFileSync(brokenFile)
    const second = await backupAndRepairDshData(common)
    expect(second.ok).toBe(true)
    expect(second.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233-2'))
    expect(second.backupDir).not.toBe(first.backupDir)
    // 第一份备份仍在，且保留修复前原件
    expect(readFileSync(join(first.backupDir, 'sessions', '--proj--', 'session-b', 'session.v4.jsonl.zstd')).equals(beforeBytes)).toBe(true)
    // 第二次运行时已无可修会话；第二份备份记录的是修复后的会话
    expect(second.sessions?.brokenBefore).toBe(0)
    expect(second.sessions?.fixed).toBe(0)
    expect(second.sessions?.ok).toBe(true)
    expect(readFileSync(join(second.backupDir, 'sessions', '--proj--', 'session-b', 'session.v4.jsonl.zstd')).equals(afterRepairBytes)).toBe(true)
  })

  it('备份失败（home 不存在）→ 立即返回错误，不修复任何东西', async () => {
    const root = tempDir('dsh-br-e2e-nohome-')
    let called = false
    const result = await backupAndRepairDshData({
      home: join(root, 'missing-home'),
      sessionRuntime: isolatedRuntime(),
      validateYaml: ACCEPT_ALL,
      backup: {
        beforeBackup: () => {
          called = true
        },
      },
    })
    expect(result.ok).toBe(false)
    expect(result.backup).toBeNull()
    expect(result.sessions).toBeNull()
    expect(result.config).toBeNull()
    expect(result.backupDir).toBe('')
    expect(result.error ?? '').toContain('不存在')
    expect(called).toBe(false)
  })

  it('apply:false → 只备份 + 只读诊断：会话与补丁都不改，ok=false 且会话 stillBroken 保留', async () => {
    const { home, profileDir, brokenFile, beforeBytes } = makeOrchestratorHome('dsh-br-e2e-dry-')
    const patchBefore = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      apply: false,
      sessionRuntime: isolatedRuntime(),
      validateYaml: ACCEPT_ALL,
      bridgeVersion: '3.2.0',
      now: new Date(2026, 11, 15, 11, 22, 33),
    })
    expect(result.ok).toBe(false)
    expect(result.backup?.kind).toBe('manual')
    expect(result.sessions?.brokenBefore).toBe(1)
    expect(result.sessions?.fixed).toBe(0)
    expect(result.sessions?.stillBroken).toBe(1)
    expect(readFileSync(brokenFile).equals(beforeBytes)).toBe(true)
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(patchBefore)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(result.config?.apply).toBe(false)
    expect(itemOf(result.config as ConfigRepairSummary, 'bridge')?.code).toBe('bridge-missing')
    expect(existsSync(join(result.backupDir, 'config-originals'))).toBe(false)
  })

  it('ensureBridge:false（桥接关闭）→ 仍备份/修会话/修其它配置，但不补写桥接条目与桥接包', async () => {
    const { root, home, profileDir, brokenFile, beforeBytes } = makeOrchestratorHome('dsh-br-e2e-bridgeoff-')
    const patchBefore = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      ensureBridge: false,
      sessionRuntime: isolatedRuntime(),
      validateYaml: ACCEPT_ALL,
      bridgeVersion: '3.2.0',
      now: new Date(2026, 11, 15, 11, 22, 33),
    })
    expect(result.ok).toBe(true)
    expect(result.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233'))
    // 会话照常修复
    expect(result.sessions?.fixed).toBe(1)
    expect(result.sessions?.ok).toBe(true)
    // 桥接未被重新装上：补丁原样、无桥接包、无 node_modules 链接
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(patchBefore)
    expect(patchBefore).not.toContain('dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(existsSync(join(profileDir, 'node_modules', 'dsh-obsidian-bridge'))).toBe(false)
    const bridge = itemOf(result.config as ConfigRepairSummary, 'bridge')
    expect(bridge?.status).toBe('skipped')
    expect(bridge?.code).toBe('bridge-skipped-disabled')
    expect(result.config?.ok).toBe(true)
    expect(readFileSync(brokenFile).equals(beforeBytes)).toBe(false)
    // 手动备份仍覆盖了修复前原件
    expect(readFileSync(join(result.backupDir, 'sessions', '--proj--', 'session-b', 'session.v4.jsonl.zstd')).equals(beforeBytes)).toBe(true)
  })

  it('ensureBridge:false（桥接关闭）+ 补丁损坏 + 备份含桥接条目 → 恢复后摘除桥接条目、不装回桥接', async () => {
    const { root, home, profileDir } = makeOrchestratorHome('dsh-br-e2e-bridgeoff-restore-')
    writeFileSync(join(profileDir, 'cordis.patch.yml'), 'BROKEN patch: [unclosed\n')
    const backupPatch = '- insert:\n    - id: dsh-obsidian-bridge\n      name: file:///old/profiles/web/dsh-obsidian-bridge/index.mjs\n- id: from-backup\n  config: {}\n'
    addBackup(root, home, '.dsh-backup-manual-20261214-100000', {
      createdAt: '2026-12-14T10:00:00.000Z',
      files: { 'profiles/web/cordis.patch.yml': backupPatch },
    })
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      ensureBridge: false,
      sessionRuntime: isolatedRuntime(),
      validateYaml: brokenYaml(),
      bridgeVersion: '3.2.0',
      now: new Date(2026, 11, 15, 11, 22, 33),
    })
    expect(result.ok).toBe(true)
    const patch = itemOf(result.config as ConfigRepairSummary, 'patch')
    expect(patch?.status).toBe('restored')
    expect(patch?.actions).toContain('bridge-entry-stripped')
    const next = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    expect(next).toContain('from-backup')
    expect(next).not.toContain('dsh-obsidian-bridge')
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
    expect(itemOf(result.config as ConfigRepairSummary, 'bridge')?.code).toBe('bridge-skipped-disabled')
  })

  it('配置无法恢复（补丁损坏且无备份）→ 备份成功但整体 ok=false，补丁原样保留', async () => {
    const { home, profileDir } = makeOrchestratorHome('dsh-br-e2e-config-refused-')
    const brokenPatch = 'BROKEN patch: [unclosed\n'
    writeFileSync(join(profileDir, 'cordis.patch.yml'), brokenPatch)
    const result = await backupAndRepairDshData({
      home,
      profile: 'web',
      sessionRuntime: isolatedRuntime(),
      validateYaml: brokenYaml(),
      bridgeVersion: '3.2.0',
      now: new Date(2026, 11, 15, 11, 22, 33),
    })
    expect(result.backup).not.toBeNull()
    expect(result.sessions?.ok).toBe(true)
    expect(result.config?.ok).toBe(false)
    expect(result.ok).toBe(false)
    const patch = itemOf(result.config as ConfigRepairSummary, 'patch')
    expect(patch?.status).toBe('refused')
    expect(patch?.code).toBe('patch-corrupt-refused')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(brokenPatch)
    // 损坏原件仍归档进本次备份目录
    expect(readFileSync(join(result.backupDir, 'config-originals', 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toBe(brokenPatch)
    expect(existsSync(join(profileDir, 'dsh-obsidian-bridge'))).toBe(false)
  })
})

/* -------------------------------------------------------------------------- */
/* v3.4.3：DSH 0.4.0 的 workspace 存储域 v3 校验与备份恢复                     */
/* -------------------------------------------------------------------------- */

describe('v3.4.3 repairDshConfig：workspace v3（environments）一致性', () => {
  const ts = '2026-12-25T02:00:00.000Z'
  function v3Workspace(opts: { w1Sessions?: string[]; includeSecond?: boolean; includeSecondEnv?: boolean } = {}): Record<string, unknown> {
    const workspaces: Record<string, unknown> = {
      ws1: { title: 'Notes', defaultEnvironmentId: 'env1', sessionIds: opts.w1Sessions ?? [], createdAt: ts, updatedAt: ts },
    }
    const environments: Record<string, unknown> = {
      env1: { resources: [{ kind: 'dir', path: 'C:\\proj' }], createdAt: ts, updatedAt: ts },
    }
    const ids = ['ws1']
    if (opts.includeSecond === true) {
      ids.push('ws2')
      workspaces.ws2 = { title: 'Other', defaultEnvironmentId: 'env2', sessionIds: [], createdAt: ts, updatedAt: ts }
      if (opts.includeSecondEnv !== false) {
        environments.env2 = { resources: [{ kind: 'dir', path: 'D:\\other' }], createdAt: ts, updatedAt: ts }
      }
    }
    return {
      unit: { name: 'workspace', version: 3 },
      global: { initialized: true, workspaceIds: ids, archivedSessionIds: [], pinnedSessionIds: [], defaultWorkspaceId: 'ws1' },
      tables: { workspaces, environments },
    }
  }

  it('有效的 v3 workspace 能正常识别登记（不误报损坏）', async () => {
    const { home } = makeConfigHome('dsh-br-ws-v3-valid-', {
      workspace: v3Workspace({ w1Sessions: ['session-a'], includeSecond: true }),
    })
    addSession(home, 'session-a')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, ensureBridge: false })
    expect(summary.ok).toBe(true)
    expect(itemOf(summary, 'workspace')?.status).toBe('ok')
    expect(itemOf(summary, 'workspace')?.code).toBe('workspace-consistent')
  })

  it('v3 workspace 引用的环境缺失 → 判为损坏并拒绝改写原文件（不再当有效文件放过）', async () => {
    const { home } = makeConfigHome('dsh-br-ws-v3-missing-env-', {
      workspace: v3Workspace({ w1Sessions: ['session-a'], includeSecond: true, includeSecondEnv: false }),
    })
    addSession(home, 'session-a')
    const before = readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, ensureBridge: false })
    const ws = itemOf(summary, 'workspace')
    expect(ws?.status).toBe('refused')
    expect(ws?.code).toBe('workspace-corrupt-refused')
    expect(ws?.detail).toContain('env2')
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toBe(before)
  })

  it('v3 workspace 漏登记会话 + v3 备份是超集 → 从备份恢复（带环境记录）', async () => {
    const { root, home } = makeConfigHome('dsh-br-ws-v3-restore-', {
      workspace: v3Workspace({ w1Sessions: ['session-a'], includeSecond: true }),
    })
    addSession(home, 'session-a')
    addSession(home, 'session-b')
    const backupWs = JSON.stringify(v3Workspace({ w1Sessions: ['session-a', 'session-b'], includeSecond: true }), null, 2) + '\n'
    const backupDir = addBackup(root, home, '.dsh-backup-manual-20261225-100000', {
      files: { 'storages/workspace.json': backupWs },
    })
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL, archiveDir: join(root, 'archive') })
    expect(summary.ok).toBe(true)
    expect(itemOf(summary, 'workspace')?.status).toBe('restored')
    expect(itemOf(summary, 'workspace')?.code).toBe('workspace-restored-from-backup')
    expect(itemOf(summary, 'workspace')?.backupUsed).toBe(backupDir)
    const restored = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      tables: { workspaces: Record<string, { sessionIds: string[] }>; environments: Record<string, unknown> }
    }
    expect(restored.tables.workspaces.ws1?.sessionIds).toContain('session-b')
    expect(restored.tables.environments.env2).toBeDefined()
  })

  it('v3 备份比当前少一个环境目录资源 → 不恢复旧备份（环境只增不减）', async () => {
    const current = v3Workspace({ w1Sessions: ['session-a'], includeSecond: true })
    const curTables = current.tables as { environments: Record<string, { resources: { kind: string; path: string }[] }> }
    curTables.environments.env1.resources.push({ kind: 'dir', path: 'C:\\extra' })
    const { root, home } = makeConfigHome('dsh-br-ws-v3-resources-', { workspace: current })
    addSession(home, 'session-a')
    addSession(home, 'session-b')
    const older = v3Workspace({ w1Sessions: ['session-a', 'session-b'], includeSecond: true })
    addBackup(root, home, '.dsh-backup-manual-20261225-100000', {
      files: { 'storages/workspace.json': JSON.stringify(older, null, 2) + '\n' },
    })
    const before = readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')
    const summary = await repairDshConfig({ home, profile: 'web', validateYaml: ACCEPT_ALL })
    expect(summary.ok).toBe(true)
    expect(itemOf(summary, 'workspace')?.status).toBe('reported')
    expect(itemOf(summary, 'workspace')?.code).toBe('workspace-unregistered-sessions')
    expect(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).toBe(before)
  })
})
