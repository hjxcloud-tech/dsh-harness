import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  backupBeforeUpgrade,
  backupDshData,
  backupManualDshData,
  backupTimestamp,
  CLEANUP_KEEP_ITEMS,
  CLEANUP_MANIFEST,
  CLEANUP_WIPE_DIRS,
  countSessionLogs,
  defaultBackupScanRoots,
  defaultCleanupBackupDir,
  defaultManualBackupDir,
  findLatestBackup,
  formatBytes,
  isProtectedBackup,
  listDshBackups,
  probeBackupDir,
  pruneOldBackups,
  readCleanupManifest,
  resolveBackupDataDir,
  restoreMissingChatHistoryFromBackup,
  restoreDshData,
  npmGlobalHasDshOutput,
  uninstallGlobalCli,
  wipeDshRuntime,
} from '../src/cleanup'
import { execKey } from '../src/win-exec'
import { tempDir } from './temp-track'

type Result = { ok?: boolean; out?: string; err?: string }
type Table = Record<string, Result>

/** win32 下应经 cmd.exe 包装执行的 npm 系命令（防 execFile ENOENT 回归）。 */
const WRAPPED = new Set(['npm', 'npx', 'pnpm', 'dsh', 'dsh-fix', 'dsh-doctor'])

/** 建 junction 在 Windows 上免提权；POSIX 用真实目录链接。 */
function makeDirLink(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

function fakeExec(table: Table) {
  return ((_cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) => {
    const key = execKey(_cmd, args)
    const r = table[key] ?? { ok: true, out: '' }
    const first = key.split(' ')[0]
    if (
      process.platform === 'win32' &&
      WRAPPED.has(first) &&
      (_cmd !== 'cmd.exe' || args[0] !== '/d' || args[1] !== '/s' || args[2] !== '/c')
    ) {
      cb(new Error(`expected cmd.exe wrapper for ${first}`), '', '')
      return
    }
    cb(r.ok === false ? new Error(r.err ?? 'error') : null, r.out ?? '', r.err ?? '')
  }) as unknown as typeof import('node:child_process').execFile
}

describe('defaultCleanupBackupDir / formatBytes', () => {
  it('备份目录在 DSH home 旁（~/.dsh-backup-<时间戳>）', () => {
    const dir = defaultCleanupBackupDir('C:\\Users\\x\\.dsh')
    expect(dir).toMatch(/C:\\Users\\x\\.dsh-backup-\d{8}-\d{6}$/)
  })
  it('formatBytes 人类可读', () => {
    expect(formatBytes(500)).toBe('500 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
  })
})

describe('backupDshData（全量备份：聊天记录 + 插件 + 技能 + 配置 + manifest）', () => {
  const root = tempDir('dsh-cleanup-backup-')
  const home = join(root, '.dsh')
  const backupDir = join(root, '.dsh-backup-test-full')
  beforeAll(() => {
    mkdirSync(join(home, 'sessions', 'ws'), { recursive: true })
    mkdirSync(join(home, 'attachments'), { recursive: true })
    mkdirSync(join(home, 'skills', 'web-search'), { recursive: true })
    mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
    mkdirSync(join(home, 'storages'), { recursive: true })
    writeFileSync(join(home, 'sessions', 'ws', 'a.jsonl'), '{"role":"user"}')
    writeFileSync(join(home, 'sessions', 'b.jsonl'), '{"role":"assistant"}')
    writeFileSync(join(home, 'attachments', 'img.png'), 'png')
    writeFileSync(join(home, 'skills', 'web-search', 'SKILL.md'), '# skill')
    writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), '[]\n')
    writeFileSync(join(home, 'storages', 'ssh_ops_settings.json'), '{}\n')
    writeFileSync(join(home, '.credentials.yaml'), 'version: 1\n')
    writeFileSync(join(home, 'settings.yaml'), 'locale: zh\n')
  })
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('复制全部保留条目并写 manifest（含插件运行物 profiles/storages）', async () => {
    const r = await backupDshData(home, backupDir)
    expect(r.totalFiles).toBe(8)
    expect(existsSync(join(backupDir, 'sessions', 'ws', 'a.jsonl'))).toBe(true)
    expect(existsSync(join(backupDir, 'profiles', 'web', 'cordis.patch.yml'))).toBe(true)
    expect(existsSync(join(backupDir, 'storages', 'ssh_ops_settings.json'))).toBe(true)
    expect(existsSync(join(backupDir, '.credentials.yaml'))).toBe(true)
    const manifest = readCleanupManifest(backupDir)
    expect(manifest?.tool).toBe('dsh-harness')
    expect(manifest?.kind).toBe('full')
    expect(manifest?.totalFiles).toBe(8)
    // 只备份存在的条目：profiles/plugins/storages 里只有前两者在夹具中存在
    const expected = ['sessions', 'attachments', 'skills', 'profiles', 'storages', '.credentials.yaml', 'settings.yaml']
    expect(manifest?.items.map((i) => i.name).sort()).toEqual(expected.sort())
    expect([...CLEANUP_KEEP_ITEMS].slice(0, 3)).toEqual(['sessions', 'attachments', 'skills'])
    expect(existsSync(join(backupDir, CLEANUP_MANIFEST))).toBe(true)
  })

  it('幂等：备份到已存在目录不抛错（覆盖/合并）', async () => {
    await expect(backupDshData(home, backupDir)).resolves.toBeTruthy()
  })

  it('符号链接（Windows junction）不阻断备份，且记入 manifest.links 并在恢复时重建', async () => {
    const root2 = tempDir('dsh-cleanup-link-')
    const homeA = join(root2, '.dsh')
    const devSource = join(root2, 'dsh-word-revision')
    mkdirSync(join(homeA, 'profiles', 'web'), { recursive: true })
    mkdirSync(devSource, { recursive: true })
    writeFileSync(join(devSource, 'main.js'), 'x')
    // fs.cp 在 Windows 上复制 junction 会 EPERM（本机实测）——备份必须自己处理链接
    makeDirLink(devSource, join(homeA, 'profiles', 'web', 'dsh-word-revision'))
    const bak = join(root2, '.dsh-backup-link')
    const r = await backupDshData(homeA, bak)
    expect(r.links).toBe(1)
    const manifest = readCleanupManifest(bak)
    expect(manifest?.links?.[0]?.rel).toBe('profiles/web/dsh-word-revision')
    expect(manifest?.links?.[0]?.type).toBe('dir')
    // 恢复：链接按原 target 重建（不是把目标内容复制过来）
    const homeB = join(root2, '.dsh-restored')
    const restored = await restoreDshData(bak, homeB)
    expect(restored.linksRestored).toBe(1)
    expect(lstatSync(join(homeB, 'profiles', 'web', 'dsh-word-revision')).isSymbolicLink()).toBe(true)
    rmSync(root2, { recursive: true, force: true })
  })
})

describe('备份轮换（只保留最新一份）', () => {
  it('备份成功后清理更早的自家备份；无关目录与本次备份保留', async () => {
    const root = tempDir('dsh-cleanup-rotate-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', 's.jsonl.zstd'), 'x')
    // ① 旧版"升级前备份"形态（只有 sessions-<时间戳> 子目录）
    const legacySessions = join(root, '.dsh-backup-20260101-010101')
    mkdirSync(join(legacySessions, 'sessions-20260101-010101'), { recursive: true })
    // ② 旧版全量备份形态（根目录有 manifest.json，含 dshHome）
    const legacyFull = join(root, '.dsh-backup-20260102-020202')
    mkdirSync(legacyFull, { recursive: true })
    writeFileSync(
      join(legacyFull, CLEANUP_MANIFEST),
      JSON.stringify({ timestamp: '2026-01-02T00:00:00.000Z', dshHome: home, items: [], totalFiles: 0, totalBytes: 0 }),
    )
    // ③ 形似但不是备份的目录（无 manifest、非 sessions 形态）→ 不得删
    const foreign = join(root, '.dsh-backup-20260103-030303')
    mkdirSync(join(foreign, 'someone-elses-data'), { recursive: true })
    // ④ 名字不含时间戳的目录 → 不匹配轮换规则
    const notBackup = join(root, '.dsh-backup-notadate')
    mkdirSync(notBackup, { recursive: true })
    const newest = join(root, '.dsh-backup-20260104-040404')
    const r = await backupDshData(home, newest)
    expect(r.pruned.map((p) => p.split(/[\\/]/).pop()).sort()).toEqual(['.dsh-backup-20260101-010101', '.dsh-backup-20260102-020202'])
    expect(existsSync(legacySessions)).toBe(false)
    expect(existsSync(legacyFull)).toBe(false)
    expect(existsSync(foreign)).toBe(true)
    expect(existsSync(notBackup)).toBe(true)
    expect(existsSync(newest)).toBe(true)
    rmSync(root, { recursive: true, force: true })
  })

  it('pruneOldBackups：DSH home 不存在/父目录不可读时不抛错', async () => {
    await expect(pruneOldBackups(join(tmpdir(), 'no-such-home-xyz'), join(tmpdir(), 'keep'))).resolves.toEqual([])
  })
})

describe('wipeDshRuntime（白名单删除，保留聊天/资产）', () => {
  const home = join(tmpdir(), `dsh-cleanup-wipe-${Date.now()}`)
  beforeAll(() => {
    for (const name of CLEANUP_WIPE_DIRS) mkdirSync(join(home, name), { recursive: true })
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', 'keep.jsonl'), 'x')
    writeFileSync(join(home, '.credentials.yaml'), 'secret')
  })
  afterAll(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('删除全部白名单目录，保留 sessions/凭据', async () => {
    const removed = await wipeDshRuntime(home)
    expect(removed.sort()).toEqual([...CLEANUP_WIPE_DIRS].sort())
    for (const name of CLEANUP_WIPE_DIRS) expect(existsSync(join(home, name))).toBe(false)
    expect(existsSync(join(home, 'sessions', 'keep.jsonl'))).toBe(true)
    expect(existsSync(join(home, '.credentials.yaml'))).toBe(true)
  })

  it('空/不存在 home 不抛错', async () => {
    await expect(wipeDshRuntime(join(tmpdir(), 'no-such-dsh-home-xyz'))).resolves.toEqual([])
  })
})

describe('restoreDshData（分策略恢复）', () => {
  const root = tempDir('dsh-cleanup-restore-')
  const home = join(root, '.dsh')
  const backupDir = join(root, '.dsh-backup-rbak')
  beforeAll(() => {
    // 备份内容
    mkdirSync(join(backupDir, 'sessions'), { recursive: true })
    writeFileSync(join(backupDir, 'sessions', 'a.jsonl'), 'x')
    mkdirSync(join(backupDir, 'profiles', 'web'), { recursive: true })
    writeFileSync(join(backupDir, 'profiles', 'web', 'cordis.patch.yml'), 'backup\n')
    mkdirSync(join(backupDir, 'skills', 'web-search'), { recursive: true })
    writeFileSync(join(backupDir, 'skills', 'web-search', 'SKILL.md'), '# skill')
    writeFileSync(join(backupDir, '.credentials.yaml'), 'secret')
    // 目标：sessions 已有新数据；profiles 是新 DSH 建的空骨架；凭据缺失
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', 'new.jsonl'), 'y')
    mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
  })
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('sessions 合并（补缺失、不覆盖新会话）；profiles/skills 用备份覆盖；凭据缺失才补', async () => {
    const r = await restoreDshData(backupDir, home)
    // 合并：旧会话补回，新会话保留
    expect(existsSync(join(home, 'sessions', 'a.jsonl'))).toBe(true)
    expect(existsSync(join(home, 'sessions', 'new.jsonl'))).toBe(true)
    // 插件链路：备份侧覆盖
    expect(readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toBe('backup\n')
    expect(existsSync(join(home, 'skills', 'web-search', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(home, '.credentials.yaml'))).toBe(true)
    expect(r.restored.map((i) => i.name)).toContain('profiles')
    expect(r.restored.find((i) => i.name === 'profiles')?.overwritten).toBe(true)
    expect(r.restored.find((i) => i.name === 'sessions')?.overwritten).toBe(false)
  })
})

describe('uninstallGlobalCli', () => {
  const key = 'uninstall -g @deepseek-ai/dsh --no-fund --no-audit'
  it('npm 全局包与 PATH 均无 dsh → 跳过', async () => {
    const r = await uninstallGlobalCli(fakeExec({}) as never, () => false, async () => false)
    expect(r).toContain('跳过')
  })
  it('未发现 npm 全局包但 PATH 有其它 dsh → 不调用 npm，如实提示未改动', async () => {
    let calls = 0
    const r = await uninstallGlobalCli(
      fakeExec({}) as never,
      () => true,
      async () => {
        calls++
        return false
      },
    )
    expect(calls).toBe(1)
    expect(r).toContain('其它安装')
    expect(r).toContain('未改动')
  })
  it('npm 全局包探测与卸载后复核都成功 → 已卸载', async () => {
    const probe = [true, false]
    const r = await uninstallGlobalCli(
      fakeExec({ [key]: { ok: true, out: '' } }) as never,
      () => false,
      async () => probe.shift() ?? false,
    )
    expect(r).toContain('已卸载')
  })
  it('卸载失败 → 提示（非阻断）', async () => {
    const r = await uninstallGlobalCli(
      fakeExec({ [key]: { ok: false, err: 'EACCES' } }) as never,
      () => true,
      async () => true,
    )
    expect(r).toContain('EACCES')
  })
  it('npm 卸载命令返回成功但包仍在 → 明确报未完成', async () => {
    const r = await uninstallGlobalCli(
      fakeExec({ [key]: { ok: true, out: '' } }) as never,
      () => true,
      async () => true,
    )
    expect(r).toContain('未完成')
  })
  it('npm 全局包已卸载但 PATH 仍有其它 dsh → 如实提示未改动', async () => {
    const probe = [true, false]
    const r = await uninstallGlobalCli(
      fakeExec({ [key]: { ok: true, out: '' } }) as never,
      () => true,
      async () => probe.shift() ?? false,
    )
    expect(r).toContain('仍有其它 dsh')
  })
  it('npmGlobalHasDshOutput：只认 dependencies 中的 @deepseek-ai/dsh', () => {
    expect(npmGlobalHasDshOutput('{"dependencies":{"@deepseek-ai/dsh":{"version":"0.3.0-rc.4"}}}')).toBe(true)
    expect(npmGlobalHasDshOutput('{"dependencies":{}}')).toBe(false)
    expect(npmGlobalHasDshOutput('not json')).toBe(false)
  })
})

describe('升级前全量备份与计数（v2.9.8）', () => {
  it('countSessionLogs：递归统计 session.jsonl.zstd，忽略无关文件', () => {
    const home = tempDir('dsh-sess-count-')
    try {
      mkdirSync(join(home, 'sessions', 'a', 'b'), { recursive: true })
      writeFileSync(join(home, 'sessions', 'a', 'b', 'session.jsonl.zstd'), 'x')
      writeFileSync(join(home, 'sessions', 'a', 'other.txt'), 'x')
      expect(countSessionLogs(home)).toBe(1)
      expect(countSessionLogs(join(home, 'missing'))).toBe(0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('backupBeforeUpgrade：无数据 → null；有则全量备份到 <root> 并统计（kind=pre-upgrade）', async () => {
    const root = tempDir('dsh-sess-backup-')
    try {
      expect(await backupBeforeUpgrade(join(root, 'no-home'))).toBeNull()
      const home = join(root, '.dsh')
      mkdirSync(join(home, 'sessions', 's1'), { recursive: true })
      mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
      writeFileSync(join(home, 'sessions', 's1', 'session.jsonl.zstd'), 'abcdef')
      writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), '[]\n')
      const r = await backupBeforeUpgrade(home, { backupRoot: join(root, '.dsh-backup-up') })
      expect(r).not.toBeNull()
      if (r !== null) {
        expect(r.totalFiles).toBe(2)
        expect(r.totalBytes).toBe(9)
        expect(existsSync(join(r.backupDir, 'sessions', 's1', 'session.jsonl.zstd'))).toBe(true)
        expect(readCleanupManifest(r.backupDir)?.kind).toBe('pre-upgrade')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('backupTimestamp：yyyyMMdd-HHmmss', () => {
    expect(backupTimestamp(new Date(2026, 8, 10, 9, 8, 7))).toBe('20260910-090807')
  })
})

/** 手动持久备份夹具：覆盖全部保留条目（含桥接包、junction、.anonymous-user-id）。 */
function makeFullDshHome(prefix: string): { root: string; home: string; devSource: string } {
  const root = tempDir(prefix)
  const home = join(root, '.dsh')
  const devSource = join(root, 'dsh-word-revision')
  mkdirSync(join(home, 'sessions', '--proj--', 'session-a'), { recursive: true })
  mkdirSync(join(home, 'attachments'), { recursive: true })
  mkdirSync(join(home, 'skills', 'web-search'), { recursive: true })
  mkdirSync(join(home, 'profiles', 'web', 'dsh-obsidian-bridge'), { recursive: true })
  mkdirSync(join(home, 'storages'), { recursive: true })
  mkdirSync(devSource, { recursive: true })
  writeFileSync(join(home, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'), 'session-bytes')
  writeFileSync(join(home, 'attachments', 'img.png'), 'png')
  writeFileSync(join(home, 'skills', 'web-search', 'SKILL.md'), '# skill')
  writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), '- id: demo\n  config: {}\n')
  writeFileSync(join(home, 'profiles', 'web', 'package.json'), '{"name":"dsh-profile-web"}\n')
  writeFileSync(join(home, 'profiles', 'web', 'dsh-obsidian-bridge', 'index.mjs'), 'export const name = "bridge"\n')
  writeFileSync(join(home, 'storages', 'workspace.json'), '{"tables":{"workspaces":{}}}\n')
  writeFileSync(join(home, '.credentials.yaml'), 'version: 1\n')
  writeFileSync(join(home, 'settings.yaml'), 'locale: zh\n')
  writeFileSync(join(home, '.env'), 'HTTP_PROXY=http://127.0.0.1:7890\n')
  writeFileSync(join(home, '.anonymous-user-id'), 'anon-id\n')
  writeFileSync(join(devSource, 'main.js'), 'x')
  makeDirLink(devSource, join(home, 'profiles', 'web', 'linked-plugin'))
  return { root, home, devSource }
}

describe('手动持久备份（v3.2.0：不被自动轮换/覆盖）', () => {
  it('defaultManualBackupDir / defaultCleanupBackupDir 命名分离（manual 不含自动轮换后缀形态）', () => {
    const root = tempDir('dsh-manual-dir-')
    const home = join(root, '.dsh')
    const now = new Date(2026, 11, 15, 11, 22, 33)
    expect(defaultManualBackupDir(home, now)).toBe(join(root, '.dsh-backup-manual-20261215-112233'))
    expect(defaultManualBackupDir(home, now)).not.toBe(defaultCleanupBackupDir(home))
  })

  it('全量复制保留条目（sessions/attachments/skills/profiles/storages/凭据/设置/.env/.anonymous-user-id + junction）并写受保护 manifest', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-full-')
    const now = new Date(2026, 11, 15, 11, 22, 33)
    const r = await backupManualDshData(home, { now })
    expect(r.kind).toBe('manual')
    expect(r.protected).toBe(true)
    expect(r.pruned).toEqual([])
    expect(r.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233'))
    expect(r.createdAt).toBe(now.toISOString())
    expect(existsSync(join(r.backupDir, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'))).toBe(true)
    expect(readFileSync(join(r.backupDir, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')).toBe('- id: demo\n  config: {}\n')
    expect(existsSync(join(r.backupDir, 'profiles', 'web', 'dsh-obsidian-bridge', 'index.mjs'))).toBe(true)
    expect(readFileSync(join(r.backupDir, '.anonymous-user-id'), 'utf8')).toBe('anon-id\n')
    expect(readFileSync(join(r.backupDir, '.env'), 'utf8')).toContain('HTTP_PROXY')
    // 链接记入 manifest.links（不把 junction 目标内容复制进来）
    const manifest = readCleanupManifest(r.backupDir)
    expect(manifest?.tool).toBe('dsh-harness')
    expect(manifest?.kind).toBe('manual')
    expect(manifest?.protected).toBe(true)
    expect(manifest?.createdAt).toBe(now.toISOString())
    expect(manifest?.links?.map((l) => l.rel)).toEqual(['profiles/web/linked-plugin'])
    expect(manifest?.items.map((i) => i.name).sort()).toEqual(
      ['sessions', 'attachments', 'skills', 'profiles', 'storages', '.credentials.yaml', 'settings.yaml', '.env', '.anonymous-user-id'].sort(),
    )
    expect(r.links).toBe(1)
    expect(isProtectedBackup(r.backupDir)).toBe(true)
    // 恢复：手动备份同样可走 restoreDshData（sessions 合并、profiles 覆盖、链接重建）
    const target = join(root, '.dsh-restored')
    const restored = await restoreDshData(r.backupDir, target)
    expect(restored.linksRestored).toBe(1)
    expect(lstatSync(join(target, 'profiles', 'web', 'linked-plugin')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(target, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'))).toBe(true)
  })

  it('同一秒重复点击生成唯一目录、绝不覆盖旧手动备份', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-dup-')
    const now = new Date(2026, 11, 15, 11, 22, 33)
    const first = await backupManualDshData(home, { now })
    writeFileSync(join(home, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'), 'session-bytes-v2')
    const second = await backupManualDshData(home, { now })
    expect(first.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233'))
    expect(second.backupDir).toBe(join(root, '.dsh-backup-manual-20261215-112233-2'))
    expect(readCleanupManifest(first.backupDir)?.createdAt).toBe(now.toISOString())
    const firstCopy = readFileSync(join(first.backupDir, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'), 'utf8')
    const secondCopy = readFileSync(join(second.backupDir, 'sessions', '--proj--', 'session-a', 'session.v4.jsonl.zstd'), 'utf8')
    expect(firstCopy).toBe('session-bytes')
    expect(secondCopy).toBe('session-bytes-v2')
  })

  it('显式 backupDir 已存在时也自动让位（不覆盖已有手动备份）', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-explicit-')
    const explicit = join(root, '.dsh-backup-manual-custom')
    const first = await backupManualDshData(home, { backupDir: explicit })
    const second = await backupManualDshData(home, { backupDir: explicit })
    expect(first.backupDir).toBe(explicit)
    expect(second.backupDir).toBe(`${explicit}-2`)
    expect(existsSync(explicit)).toBe(true)
    expect(existsSync(`${explicit}-2`)).toBe(true)
  })

  it('beforeBackup 回调在复制前执行（供调用方停服拿一致快照）', async () => {
    const { home } = makeFullDshHome('dsh-manual-quiesce-')
    const order: string[] = []
    await backupManualDshData(home, {
      now: new Date(2026, 11, 15, 11, 22, 33),
      beforeBackup: () => {
        order.push('beforeBackup')
      },
    })
    order.push('after')
    expect(order).toEqual(['beforeBackup', 'after'])
  })

  it('home 不存在 → 抛错（不产生空备份目录）', async () => {
    const root = tempDir('dsh-manual-missing-')
    await expect(backupManualDshData(join(root, 'no-such-home'))).rejects.toThrow(/不存在/)
    expect(existsSync(join(root, 'no-such-home-backup-manual'))).toBe(false)
  })

  it('手动备份不触发轮换：已有自动备份与旧手动备份全部保留', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-noprune-')
    const oldAuto = join(root, '.dsh-backup-20260101-010101')
    mkdirSync(oldAuto, { recursive: true })
    writeFileSync(
      join(oldAuto, CLEANUP_MANIFEST),
      JSON.stringify({ tool: 'dsh-harness', kind: 'pre-upgrade', protected: false, timestamp: '2026-01-01T01:01:01.000Z', dshHome: home, items: [], totalFiles: 0, totalBytes: 0 }),
    )
    const manual = await backupManualDshData(home, { now: new Date(2026, 11, 15, 11, 22, 33) })
    expect(manual.pruned).toEqual([])
    expect(existsSync(oldAuto)).toBe(true)
    expect(existsSync(manual.backupDir)).toBe(true)
  })
})

describe('轮换保护：自动备份照旧轮换，但绝不删手动/受保护备份（v3.2.0）', () => {
  it('旧自动备份被轮换；手动备份、受保护但改名成自动形态的备份、无关目录均保留', async () => {
    const root = tempDir('dsh-manual-rotate-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', 's.jsonl.zstd'), 'x')
    const manifest = (kind: string, protectedFlag: boolean, dshHome: string): string =>
      JSON.stringify({ tool: 'dsh-harness', kind, protected: protectedFlag, timestamp: '2026-01-01T00:00:00.000Z', dshHome, items: [], totalFiles: 0, totalBytes: 0 })
    // ① 旧的自动备份 → 应被轮换
    const autoOld = join(root, '.dsh-backup-20260101-010101')
    mkdirSync(autoOld, { recursive: true })
    writeFileSync(join(autoOld, CLEANUP_MANIFEST), manifest('pre-upgrade', false, home))
    // ② 手动备份（manual 命名）→ 不得删
    const manualOld = join(root, '.dsh-backup-manual-20260102-020202')
    mkdirSync(manualOld, { recursive: true })
    writeFileSync(join(manualOld, CLEANUP_MANIFEST), manifest('manual', true, home))
    // ③ 被改名成自动形态的受保护备份 → 靠 manifest.protected 兜底，不得删
    const protectedAutoName = join(root, '.dsh-backup-20260103-030303')
    mkdirSync(protectedAutoName, { recursive: true })
    writeFileSync(join(protectedAutoName, CLEANUP_MANIFEST), manifest('manual', true, home))
    // ④ 形似但不是备份的目录 → 不得删
    const foreign = join(root, '.dsh-backup-20260104-040404')
    mkdirSync(join(foreign, 'someone-elses-data'), { recursive: true })
    // ⑤ 新自动备份（本次）
    const newest = join(root, '.dsh-backup-20260105-050505')
    const r = await backupDshData(home, newest, { kind: 'pre-upgrade' })
    expect(r.pruned.map((p) => p.split(/[\\/]/).pop())).toEqual(['.dsh-backup-20260101-010101'])
    expect(existsSync(autoOld)).toBe(false)
    expect(existsSync(manualOld)).toBe(true)
    expect(existsSync(protectedAutoName)).toBe(true)
    expect(existsSync(foreign)).toBe(true)
    expect(existsSync(newest)).toBe(true)
    expect(r.protected).toBe(false)
    expect(r.kind).toBe('pre-upgrade')
  })

  it('手动备份的 manifest 形态（即使改名成自动备份命名）也受 isProtectedBackup 保护', () => {
    const root = tempDir('dsh-manual-protect-flag-')
    const home = join(root, '.dsh')
    const autoName = join(root, '.dsh-backup-20260101-010101')
    mkdirSync(autoName, { recursive: true })
    writeFileSync(
      join(autoName, CLEANUP_MANIFEST),
      JSON.stringify({ tool: 'dsh-harness', kind: 'manual', protected: true, timestamp: '2026-01-01T00:00:00.000Z', dshHome: home, items: [], totalFiles: 0, totalBytes: 0 }),
    )
    const autoNameUnprotected = join(root, '.dsh-backup-20260102-020202')
    mkdirSync(autoNameUnprotected, { recursive: true })
    writeFileSync(
      join(autoNameUnprotected, CLEANUP_MANIFEST),
      JSON.stringify({ tool: 'dsh-harness', kind: 'pre-upgrade', protected: false, timestamp: '2026-01-02T00:00:00.000Z', dshHome: home, items: [], totalFiles: 0, totalBytes: 0 }),
    )
    expect(isProtectedBackup(autoName)).toBe(true)
    expect(isProtectedBackup(autoNameUnprotected)).toBe(false)
  })
})

describe('listDshBackups / findLatestBackup（按时间倒序，识别手动/自动/旧版）', () => {
  it('列出手动与自动备份并标记受保护；旧版 sessions-only 目录标记 legacy/valid=false；非自家目录忽略', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-list-')
    // 目录名时间戳用本地时间（backupTimestamp），所以用本地时间构造 now，避免时区偏移造成期望不一致
    const auto = await backupDshData(home, join(root, '.dsh-backup-20261214-100000'), { kind: 'pre-upgrade', now: new Date(2026, 11, 14, 10, 0, 0) })
    const manual = await backupManualDshData(home, { now: new Date(2026, 11, 15, 10, 0, 0) })
    const legacy = join(root, '.dsh-backup-20261213-100000')
    mkdirSync(join(legacy, 'sessions-20261213-100000'), { recursive: true })
    const foreign = join(root, '.dsh-backup-20261212-100000')
    mkdirSync(join(foreign, 'not-ours'), { recursive: true })
    const list = await listDshBackups(home)
    expect(list.map((b) => b.name)).toEqual([
      '.dsh-backup-manual-20261215-100000',
      '.dsh-backup-20261214-100000',
      '.dsh-backup-20261213-100000',
    ])
    expect(list[0]?.kind).toBe('manual')
    expect(list[0]?.protected).toBe(true)
    expect(list[0]?.valid).toBe(true)
    expect(list[0]?.dir).toBe(manual.backupDir)
    expect(list[1]?.kind).toBe('pre-upgrade')
    expect(list[1]?.protected).toBe(false)
    expect(list[1]?.dir).toBe(auto.backupDir)
    expect(list[2]?.kind).toBe('legacy')
    expect(list[2]?.valid).toBe(false)
    expect(list.some((b) => b.name === '.dsh-backup-20261212-100000')).toBe(false)
    expect((await findLatestBackup(home))?.dir).toBe(manual.backupDir)
    expect((await findLatestBackup(home, { accept: (b) => !b.protected }))?.dir).toBe(auto.backupDir)
  })

  it('extraDirs：用户放在自定义位置的备份也能纳入列表/恢复候选', async () => {
    const { root, home } = makeFullDshHome('dsh-manual-extra-')
    const customParent = tempDir('dsh-manual-custom-parent-')
    const custom = join(customParent, 'my-backup')
    const r = await backupDshData(home, custom, { kind: 'pre-upgrade', now: new Date('2026-12-14T10:00:00.000Z') })
    const list = await listDshBackups(home, { extraDirs: [r.backupDir] })
    expect(list.map((b) => b.dir)).toContain(r.backupDir)
    expect((await findLatestBackup(home, { extraDirs: [custom] }))?.dir).toBe(r.backupDir)
    expect(root).toBeTruthy()
  })
})

describe('probeBackupDir（v3.2.1「从备份修复」目录校验）', () => {
  it('合法手动备份 → ok，可恢复配置与聊天记录；dir 已 resolve', async () => {
    const { home } = makeFullDshHome('dsh-probe-ok-')
    const manual = await backupManualDshData(home, { now: new Date(2026, 11, 15, 10, 0, 0) })
    const probe = probeBackupDir(`  ${manual.backupDir}  `)
    expect(probe.ok).toBe(true)
    expect(probe.dir).toBe(manual.backupDir)
    expect(probe.reason).toBeUndefined()
    expect(probe.usableForConfig).toBe(true)
    expect(probe.usableForSessions).toBe(true)
    expect(probe.entries).toContain('sessions')
    expect(probe.manifest?.dshHome).toBe(home)
  })

  it('空输入 / 不存在 / 不是目录 / 空目录 → 各自可分类原因', () => {
    expect(probeBackupDir('   ').reason).toBe('empty')
    expect(probeBackupDir(join(tempDir('dsh-probe-missing-'), 'nope')).reason).toBe('missing')
    const fileDir = tempDir('dsh-probe-file-')
    const file = join(fileDir, 'a.txt')
    writeFileSync(file, 'x')
    expect(probeBackupDir(file).reason).toBe('notDir')
    expect(probeBackupDir(tempDir('dsh-probe-empty-')).reason).toBe('emptyDir')
  })

  it('只有 sessions 的旧版备份 → 可用于聊天记录参考，但不能恢复配置', () => {
    const root = tempDir('dsh-probe-legacy-')
    const dir = join(root, '.dsh-backup-20261213-100000')
    mkdirSync(join(dir, 'sessions-20261213-100000'), { recursive: true })
    // 旧版形态：顶层直接放 sessions/ 才能被 probe 认作备份条目
    mkdirSync(join(dir, 'sessions'), { recursive: true })
    const probe = probeBackupDir(dir)
    expect(probe.ok).toBe(true)
    expect(probe.usableForConfig).toBe(false)
    expect(probe.usableForSessions).toBe(true)
    expect(probe.manifest).toBeNull()
  })

  it('只有非会话类条目（如 skills）→ 不像备份，拒绝', () => {
    const dir = tempDir('dsh-probe-notbackup-')
    mkdirSync(join(dir, 'skills'), { recursive: true })
    const probe = probeBackupDir(dir)
    expect(probe.ok).toBe(false)
    expect(probe.reason).toBe('notBackup')
    expect(probe.entries).toEqual(['skills'])
  })
})

describe('v3.4.2 备份自动识别（手动复制的备份 + 自动备份）', () => {
  it('scanRoots 发现 .dsh / dsh 子目录形态的手动备份与盘根命名；现用 home 不算备份', async () => {
    const root = tempDir('dsh-manual-scan-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'sessions', 'ws', 'session-live'), { recursive: true })
    writeFileSync(join(home, 'sessions', 'ws', 'session-live', 'session.v4.jsonl.zstd'), 'live')

    const copied = join(root, 'dsh-backup-20261214-1240')
    mkdirSync(join(copied, '.dsh', 'sessions', 'ws', 'session-old'), { recursive: true })
    mkdirSync(join(copied, '.dsh', 'profiles', 'web'), { recursive: true })
    mkdirSync(join(copied, '.dsh', 'storages'), { recursive: true })
    writeFileSync(join(copied, '.dsh', 'sessions', 'ws', 'session-old', 'session.v4.jsonl.zstd'), 'old')
    writeFileSync(join(copied, '.dsh', 'profiles', 'web', 'cordis.patch.yml'), '[]\n')

    const freeze = join(root, 'dsh-freeze-20261113-1440')
    mkdirSync(join(freeze, 'dsh', 'sessions', 'ws', 'session-frozen'), { recursive: true })
    writeFileSync(join(freeze, 'dsh', 'sessions', 'ws', 'session-frozen', 'session.v4.jsonl.zstd'), 'frozen')

    const list = await listDshBackups(home, { scanRoots: [root] })
    const copy = list.find((b) => b.dir === join(copied, '.dsh'))
    expect(copy).toBeDefined()
    expect(copy?.kind).toBe('manual')
    expect(copy?.protected).toBe(true)
    expect(copy?.valid).toBe(true)
    expect(copy?.manifest).toBeNull()
    expect(copy?.name).toBe('dsh-backup-20261214-1240/.dsh')
    const frozen = list.find((b) => b.dir === join(freeze, 'dsh'))
    expect(frozen).toBeDefined()
    expect(frozen?.valid).toBe(false)
    expect(list.some((b) => b.dir === home)).toBe(false)

    // 直接指定手动备份外层目录（extraDirs）也能识别
    const viaExtra = await listDshBackups(home, { extraDirs: [copied] })
    expect(viaExtra.some((b) => b.dir === join(copied, '.dsh'))).toBe(true)
  })

  it('probeBackupDir 接受手动复制备份的外层目录并解析到实际数据根；数据根再次探测仍可用', () => {
    const root = tempDir('dsh-probe-manual-copy-')
    const outer = join(root, 'dsh-backup-20261214-1240')
    mkdirSync(join(outer, '.dsh', 'sessions', 'ws', 'session-a'), { recursive: true })
    mkdirSync(join(outer, '.dsh', 'profiles', 'web'), { recursive: true })
    writeFileSync(join(outer, '.dsh', 'profiles', 'web', 'cordis.patch.yml'), '[]\n')
    const p = probeBackupDir(outer)
    expect(p.ok).toBe(true)
    expect(p.dir).toBe(join(outer, '.dsh'))
    expect(p.usableForConfig).toBe(true)
    expect(p.usableForSessions).toBe(true)
    expect(probeBackupDir(p.dir).ok).toBe(true)
    expect(resolveBackupDataDir(outer)).toBe(join(outer, '.dsh'))
  })

  it('defaultBackupScanRoots 含数据目录同父目录，且去重', () => {
    const home = join(tempDir('dsh-scan-roots-'), '.dsh')
    const roots = defaultBackupScanRoots(home)
    expect(roots).toContain(join(home, '..'))
    expect(new Set(roots.map((r) => r.toLowerCase())).size).toBe(roots.length)
  })
})

describe('v3.4.2 从备份补回缺失聊天记录', () => {
  it('只补缺失会话文件、合并 workspace 登记；不覆盖现有会话，不登记磁盘缺失的会话', async () => {
    const root = tempDir('dsh-history-restore-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'sessions', '--ws--', 'session-live'), { recursive: true })
    mkdirSync(join(home, 'storages'), { recursive: true })
    writeFileSync(join(home, 'sessions', '--ws--', 'session-live', 'session.v4.jsonl.zstd'), 'live-newer')
    writeFileSync(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify({
        global: { defaultWorkspaceId: 'w1', workspaceIds: ['w1'] },
        tables: { workspaces: { w1: { path: 'D:\\Notes', sessionIds: ['session-live'] } } },
      }),
    )

    const backup = join(root, 'dsh-backup-20261214-1240', '.dsh')
    mkdirSync(join(backup, 'sessions', '--ws--', 'session-old'), { recursive: true })
    mkdirSync(join(backup, 'sessions', '--ws--', 'session-live'), { recursive: true })
    mkdirSync(join(backup, 'sessions', '--other--', 'session-other'), { recursive: true })
    mkdirSync(join(backup, 'storages', 'session_projcache', 'sessions'), { recursive: true })
    writeFileSync(join(backup, 'sessions', '--ws--', 'session-old', 'session.v4.jsonl.zstd'), 'old-bytes')
    writeFileSync(join(backup, 'sessions', '--ws--', 'session-live', 'session.v4.jsonl.zstd'), 'live-stale')
    writeFileSync(join(backup, 'sessions', '--other--', 'session-other', 'session.v4.jsonl.zstd'), 'other')
    writeFileSync(join(backup, 'storages', 'session_projcache', 'sessions', 'session-old.json'), 'cache-old')
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify({
        global: { defaultWorkspaceId: 'w1', workspaceIds: ['w1'] },
        tables: {
          workspaces: {
            w1: { path: 'D:\\Notes', sessionIds: ['session-live', 'session-old', 'session-ghost'] },
            w2: { path: 'E:\\Other', sessionIds: ['session-other'] },
          },
        },
      }),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.sessionsCopied).toBe(2)
    expect(outcome.cachesCopied).toBe(1)
    expect(outcome.workspaceSessionsAdded).toBe(2)
    expect(outcome.workspaceChanged).toBe(true)
    // 现有会话文件不被覆盖
    expect(readFileSync(join(home, 'sessions', '--ws--', 'session-live', 'session.v4.jsonl.zstd'), 'utf8')).toBe('live-newer')
    expect(existsSync(join(home, 'sessions', '--ws--', 'session-old', 'session.v4.jsonl.zstd'))).toBe(true)
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      global: { workspaceIds: string[] }
      tables: { workspaces: Record<string, { sessionIds: string[] }> }
    }
    expect(ws.tables.workspaces.w1?.sessionIds).toEqual(['session-live', 'session-old'])
    expect(ws.tables.workspaces.w2?.sessionIds).toEqual(['session-other'])
    expect(ws.global.workspaceIds).toContain('w2')

    const again = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(again.sessionsCopied).toBe(0)
    expect(again.workspaceSessionsAdded).toBe(0)
    expect(again.workspaceChanged).toBe(false)
  })

  it('workspace.json 缺失时从备份重建登记，但只保留磁盘上存在的会话并修正默认工作区', async () => {
    const root = tempDir('dsh-history-restore-no-workspace-')
    const home = join(root, '.dsh')
    mkdirSync(join(home, 'sessions', '--ws--', 'session-ok'), { recursive: true })
    writeFileSync(join(home, 'sessions', '--ws--', 'session-ok', 'session.v4.jsonl.zstd'), 'ok')

    const backup = join(root, 'dsh-backup-20261214-1240', '.dsh')
    mkdirSync(join(backup, 'sessions', '--ws--', 'session-ok'), { recursive: true })
    mkdirSync(join(backup, 'storages'), { recursive: true })
    writeFileSync(join(backup, 'sessions', '--ws--', 'session-ok', 'session.v4.jsonl.zstd'), 'old-ok')
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: { defaultWorkspaceId: 'w-empty', workspaceIds: ['w-empty', 'w1'] },
        tables: {
          workspaces: {
            'w-empty': { path: 'E:\\Gone', sessionIds: ['session-ghost'] },
            w1: { path: 'D:\\Notes', sessionIds: ['session-ok', 'session-ghost'] },
          },
        },
      }),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.sessionsCopied).toBe(0)
    expect(outcome.workspaceSessionsAdded).toBe(1)
    expect(outcome.workspaceChanged).toBe(true)
    expect(readFileSync(join(home, 'sessions', '--ws--', 'session-ok', 'session.v4.jsonl.zstd'), 'utf8')).toBe('ok')
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      global: { defaultWorkspaceId: string; workspaceIds: string[] }
      tables: { workspaces: Record<string, { sessionIds: string[] }> }
    }
    expect(ws.tables.workspaces.w1?.sessionIds).toEqual(['session-ok'])
    expect(ws.tables.workspaces['w-empty']).toBeUndefined()
    expect(ws.global.workspaceIds).toEqual(['w1'])
    expect(ws.global.defaultWorkspaceId).toBe('w1')
  })
})

describe('v3.4.3 workspace v3 环境记录合并（DSH 0.4.0）', () => {
  const timestamp = '2026-12-25T02:00:00.000Z'
  function v3Fixture(
    workspaces: Record<string, { title: string; defaultEnvironmentId: string; sessionIds: string[] }>,
    environments: Record<string, string[]>,
  ): Record<string, unknown> {
    const wsIds = Object.keys(workspaces)
    return {
      unit: { name: 'workspace', version: 3 },
      global: {
        initialized: true,
        workspaceIds: wsIds,
        archivedSessionIds: [],
        pinnedSessionIds: [],
        defaultWorkspaceId: wsIds[0],
      },
      tables: {
        workspaces: Object.fromEntries(
          Object.entries(workspaces).map(([id, w]) => [
            id,
            { ...w, createdAt: timestamp, updatedAt: timestamp },
          ]),
        ),
        environments: Object.fromEntries(
          Object.entries(environments).map(([id, dirs]) => [
            id,
            { resources: dirs.map((path) => ({ kind: 'dir', path })), createdAt: timestamp, updatedAt: timestamp },
          ]),
        ),
      },
    }
  }

  it('补回新工作区时一并合并它引用的 v3 环境记录，重复执行保持幂等', async () => {
    const root = tempDir('dsh-history-restore-v3-')
    const home = join(root, '.dsh')
    const backup = join(root, 'dsh-backup-v3', '.dsh')
    for (const [base, ids] of [
      [home, ['session-live']],
      [backup, ['session-live', 'session-old', 'session-other']],
    ] as [string, string[]][]) {
      mkdirSync(join(base, 'storages'), { recursive: true })
      for (const id of ids) {
        mkdirSync(join(base, 'sessions', '--proj--', id), { recursive: true })
        writeFileSync(join(base, 'sessions', '--proj--', id, 'session.v4.jsonl.zstd'), `${base}:${id}`)
      }
    }
    writeFileSync(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          { w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live'] } },
          { e1: ['D:\\Notes'] },
        ),
        null,
        2,
      ),
    )
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          {
            w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live', 'session-old', 'session-ghost'] },
            w2: { title: 'Other', defaultEnvironmentId: 'e2', sessionIds: ['session-other'] },
          },
          { e1: ['D:\\Notes'], e2: ['E:\\Other'] },
        ),
        null,
        2,
      ),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.workspaceChanged).toBe(true)
    expect(outcome.workspaceSessionsAdded).toBe(2)
    expect(outcome.sessionsCopied).toBe(2)
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      unit: { version: number }
      global: { workspaceIds: string[]; defaultWorkspaceId: string }
      tables: {
        workspaces: Record<string, { defaultEnvironmentId: string; sessionIds: string[] }>
        environments: Record<string, { resources: { kind: string; path: string }[] }>
      }
    }
    expect(ws.unit.version).toBe(3)
    expect(ws.tables.workspaces.w1?.defaultEnvironmentId).toBe('e1')
    expect(ws.tables.workspaces.w1?.sessionIds).toEqual(['session-live', 'session-old'])
    expect(ws.tables.workspaces.w2?.defaultEnvironmentId).toBe('e2')
    expect(ws.tables.workspaces.w2?.sessionIds).toEqual(['session-other'])
    expect(ws.tables.environments.e2?.resources).toEqual([{ kind: 'dir', path: 'E:\\Other' }])
    expect(ws.global.workspaceIds).toEqual(['w1', 'w2'])
    expect(ws.global.defaultWorkspaceId).toBe('w1')

    const again = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(again.workspaceChanged).toBe(false)
    expect(again.workspaceSessionsAdded).toBe(0)
    expect(again.sessionsCopied).toBe(0)
  })

  it('备份的 v3 工作区引用的环境记录缺失时不合并该工作区，只给警告不写出坏引用', async () => {
    const root = tempDir('dsh-history-restore-v3-missing-env-')
    const home = join(root, '.dsh')
    const backup = join(root, 'dsh-backup-v3-bad', '.dsh')
    for (const [base, ids] of [
      [home, ['session-live']],
      [backup, ['session-live', 'session-old']],
    ] as [string, string[]][]) {
      mkdirSync(join(base, 'storages'), { recursive: true })
      for (const id of ids) {
        mkdirSync(join(base, 'sessions', '--proj--', id), { recursive: true })
        writeFileSync(join(base, 'sessions', '--proj--', id, 'session.v4.jsonl.zstd'), 'probe')
      }
    }
    writeFileSync(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          { w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live'] } },
          { e1: ['D:\\Notes'] },
        ),
      ),
    )
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          {
            w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live'] },
            w2: { title: 'Broken', defaultEnvironmentId: 'e-missing', sessionIds: ['session-old'] },
          },
          { e1: ['D:\\Notes'] },
        ),
      ),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.workspaceChanged).toBe(false)
    expect(outcome.workspaceSessionsAdded).toBe(0)
    expect(outcome.warnings.join('\n')).toContain('e-missing')
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      global: { workspaceIds: string[] }
      tables: { workspaces: Record<string, unknown> }
    }
    expect(ws.tables.workspaces.w2).toBeUndefined()
    expect(ws.global.workspaceIds).toEqual(['w1'])
  })

  it('v2 备份补进 v3 home：转换工作区为 v3 记录并创建它自己的环境', async () => {
    const root = tempDir('dsh-history-restore-v2-into-v3-')
    const home = join(root, '.dsh')
    const backup = join(root, 'dsh-backup-v2', '.dsh')
    for (const [base, ids] of [
      [home, ['session-live']],
      [backup, ['session-live', 'session-old']],
    ] as [string, string[]][]) {
      mkdirSync(join(base, 'storages'), { recursive: true })
      for (const id of ids) {
        mkdirSync(join(base, 'sessions', '--proj--', id), { recursive: true })
        writeFileSync(join(base, 'sessions', '--proj--', id, 'session.v4.jsonl.zstd'), 'probe')
      }
    }
    writeFileSync(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          { w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live'] } },
          { e1: ['D:\\Notes'] },
        ),
      ),
    )
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: { initialized: true, workspaceIds: ['w2'], defaultWorkspaceId: 'w2' },
        tables: {
          workspaces: {
            w2: { path: 'E:\\Legacy', title: 'Legacy', sessionIds: ['session-old'], createdAt: timestamp, updatedAt: timestamp },
          },
        },
      }),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.workspaceChanged).toBe(true)
    expect(outcome.workspaceSessionsAdded).toBe(1)
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      unit: { version: number }
      tables: {
        workspaces: Record<string, Record<string, unknown>>
        environments: Record<string, { resources: { kind: string; path: string }[] }>
      }
    }
    expect(ws.unit.version).toBe(3)
    const w2 = ws.tables.workspaces.w2
    expect(w2?.path).toBeUndefined()
    expect(w2?.title).toBe('Legacy')
    expect(w2?.sessionIds).toEqual(['session-old'])
    const envId = w2?.defaultEnvironmentId as string
    expect(typeof envId).toBe('string')
    expect(ws.tables.environments[envId]?.resources).toEqual([{ kind: 'dir', path: 'E:\\Legacy' }])
  })

  it('v3 备份补进 v2 home：工作区按 path 归一为 v2 记录，环境 id 不会写进旧版本文件', async () => {
    const root = tempDir('dsh-history-restore-v3-into-v2-')
    const home = join(root, '.dsh')
    const backup = join(root, 'dsh-backup-v3', '.dsh')
    for (const [base, ids] of [
      [home, ['session-live']],
      [backup, ['session-live', 'session-old']],
    ] as [string, string[]][]) {
      mkdirSync(join(base, 'storages'), { recursive: true })
      for (const id of ids) {
        mkdirSync(join(base, 'sessions', '--proj--', id), { recursive: true })
        writeFileSync(join(base, 'sessions', '--proj--', id, 'session.v4.jsonl.zstd'), 'probe')
      }
    }
    writeFileSync(
      join(home, 'storages', 'workspace.json'),
      JSON.stringify({
        unit: { name: 'workspace', version: 2 },
        global: { initialized: true, workspaceIds: ['w1'], defaultWorkspaceId: 'w1' },
        tables: { workspaces: { w1: { path: 'D:\\Notes', title: 'Notes', sessionIds: ['session-live'], createdAt: timestamp, updatedAt: timestamp } } },
      }),
    )
    writeFileSync(
      join(backup, 'storages', 'workspace.json'),
      JSON.stringify(
        v3Fixture(
          {
            w1: { title: 'Notes', defaultEnvironmentId: 'e1', sessionIds: ['session-live'] },
            w2: { title: 'Newer', defaultEnvironmentId: 'e2', sessionIds: ['session-old'] },
          },
          { e1: ['D:\\Notes'], e2: ['E:\\Newer'] },
        ),
      ),
    )

    const outcome = await restoreMissingChatHistoryFromBackup(backup, home)
    expect(outcome.workspaceChanged).toBe(true)
    expect(outcome.workspaceSessionsAdded).toBe(1)
    const ws = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      unit: { version: number }
      tables: { workspaces: Record<string, Record<string, unknown>>; environments?: unknown }
    }
    expect(ws.unit.version).toBe(2)
    expect(ws.tables.environments).toBeUndefined()
    expect(ws.tables.workspaces.w2?.path).toBe('E:\\Newer')
    expect(ws.tables.workspaces.w2?.defaultEnvironmentId).toBeUndefined()
    expect(ws.tables.workspaces.w2?.sessionIds).toEqual(['session-old'])
  })
})
