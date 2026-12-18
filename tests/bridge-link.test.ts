import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRIDGE_PACKAGE_NAME, bridgePackageDir, bridgePackageLinkPath, dshProfileDir, writeBridgeFiles } from '../src/bridge'
import { inspectBridgeLink, isOwnedLegacyBridgeCopy, reconcileBridgeLink } from '../src/bridge-link'
import { bridgeInstallPaths } from '../src/bridge-toggle'

interface Workspace {
  root: string
  home: string
  profileDir: string
  pkgDir: string
  linkPath: string
  patchPath: string
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bridge-link-'))
  const home = join(root, '.dsh')
  const profileDir = dshProfileDir('web', home)
  const pkgDir = bridgePackageDir(profileDir)
  const linkPath = bridgePackageLinkPath(profileDir)
  mkdirSync(pkgDir, { recursive: true })
  return { root, home, profileDir, pkgDir, linkPath, patchPath: join(profileDir, 'cordis.patch.yml') }
}

function legacyManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: BRIDGE_PACKAGE_NAME,
    version: '3.1.0',
    private: true,
    type: 'module',
    main: './index.mjs',
    exports: {
      '.': './index.mjs',
      './client': { default: './client.js' },
      './package.json': './package.json',
    },
    dsh: { client: { platform: 'web' } },
    ...overrides,
  }
}

function writeLegacyCopy(dir: string, opts: { extra?: Record<string, string>; manifest?: Record<string, unknown> } = {}): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(opts.manifest ?? legacyManifest(), null, 2)}\n`, 'utf8')
  writeFileSync(join(dir, 'index.mjs'), '// old bridge copy\nexport const name = "dsh-obsidian-bridge"\n', 'utf8')
  writeFileSync(join(dir, 'client.js'), '// old client half\nwindow.__old_client__ = true\n', 'utf8')
  for (const [name, content] of Object.entries(opts.extra ?? {})) writeFileSync(join(dir, name), content, 'utf8')
}

function hashDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of readdirSync(dir).sort()) {
    out[name] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')
  }
  return out
}

function withWorkspace(fn: (w: Workspace) => void): void {
  const w = makeWorkspace()
  try {
    fn(w)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
}

describe('reconcileBridgeLink（v3.3.6）', () => {
  it('链接缺失：创建可被解析的链接，返回 created', () => {
    withWorkspace((w) => {
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(r.status).toBe('created')
      expect(r.healed).toBe(false)
      expect(existsSync(w.linkPath)).toBe(true)
      expect(lstatSync(w.linkPath).isSymbolicLink()).toBe(true)
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))
      expect(inspectBridgeLink(w.pkgDir, w.linkPath)).toMatchObject({ state: 'healthy', packageMode: true })
    })
  })

  it('健康链接：复用且不写盘、不创建隔离目录', () => {
    withWorkspace((w) => {
      const first = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(first.status).toBe('created')
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(r).toMatchObject({ status: 'ready', healed: false })
      expect(r).not.toHaveProperty('backupPath')
      expect(existsSync(join(w.root, '.dsh-bridge-quarantine'))).toBe(false)
    })
  })

  it('已确认的自有旧副本：同卷隔离到 home 同级目录，原文件哈希不变，再重建链接；第二次幂等', () => {
    withWorkspace((w) => {
      writeLegacyCopy(w.linkPath)
      const before = hashDir(w.linkPath)
      expect(isOwnedLegacyBridgeCopy(w.linkPath)).toBe(true)
      const now = new Date(2026, 11, 17, 17, 14, 42)
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web', now })
      expect(r.status).toBe('healed')
      expect(r.healed).toBe(true)
      if (r.status !== 'healed') throw new Error('expected healed')
      expect(r.backupPath).toBe(join(w.root, '.dsh-bridge-quarantine', 'web', '20261217-171442', BRIDGE_PACKAGE_NAME))
      expect(existsSync(r.backupPath ?? '')).toBe(true)
      expect(hashDir(r.backupPath ?? '')).toEqual(before)
      expect(lstatSync(w.linkPath).isSymbolicLink()).toBe(true)
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))

      const second = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web', now })
      expect(second.status).toBe('ready')
      expect(second.healed).toBe(false)
      expect(readdirSync(join(w.root, '.dsh-bridge-quarantine', 'web'))).toEqual(['20261217-171442'])
      expect(hashDir(r.backupPath ?? '')).toEqual(before)
    })
  })

  it('同名实体目录含未知文件：不自动移动，返回 occupied 并保留目录内容', () => {
    withWorkspace((w) => {
      writeLegacyCopy(w.linkPath, { extra: { 'notes.txt': 'user data must stay\n' } })
      const before = hashDir(w.linkPath)
      expect(isOwnedLegacyBridgeCopy(w.linkPath)).toBe(false)
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('occupied')
      expect(r.stage).toBe('inspect')
      expect(r.code).toBe('OCCUPIED')
      expect(hashDir(w.linkPath)).toEqual(before)
      expect(existsSync(join(w.root, '.dsh-bridge-quarantine'))).toBe(false)
    })
  })

  it('同名实体目录清单身份不符（private/name 不对）：不自动移动', () => {
    withWorkspace((w) => {
      writeLegacyCopy(w.linkPath, { manifest: legacyManifest({ private: false }) })
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('occupied')
      expect(lstatSync(w.linkPath).isDirectory()).toBe(true)
      expect(existsSync(join(w.root, '.dsh-bridge-quarantine'))).toBe(false)
    })
  })

  it('指向别处的链接：默认不移动并返回 foreign-link；显式修复才整体搬移后重建', () => {
    withWorkspace((w) => {
      const other = join(w.root, 'other-package')
      mkdirSync(other, { recursive: true })
      writeFileSync(join(other, 'keep.txt'), 'other package data\n', 'utf8')
      mkdirSync(join(w.profileDir, 'node_modules'), { recursive: true })
      symlinkSync(other, w.linkPath, process.platform === 'win32' ? 'junction' : 'dir')

      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('foreign-link')
      expect(r.stage).toBe('inspect')
      expect(r.code).toBe('FOREIGN_LINK')
      expect(realpathSync(w.linkPath)).toBe(realpathSync(other))
      expect(existsSync(join(w.root, '.dsh-bridge-quarantine'))).toBe(false)

      const repaired = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web', allowQuarantineUnknown: true })
      expect(repaired.status).toBe('healed')
      if (repaired.status !== 'healed') throw new Error('expected healed')
      expect(existsSync(repaired.backupPath ?? '')).toBe(true)
      expect(readFileSync(join(other, 'keep.txt'), 'utf8')).toBe('other package data\n')
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))
    })
  })

  it('指向规范目录的断链：按 lstat 识别并重建，返回 healed', () => {
    withWorkspace((w) => {
      rmSync(w.pkgDir, { recursive: true, force: true })
      mkdirSync(join(w.profileDir, 'node_modules'), { recursive: true })
      symlinkSync(w.pkgDir, w.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      expect(inspectBridgeLink(w.pkgDir, w.linkPath).state).toBe('broken-own-link')
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(r.status).toBe('healed')
      expect(r.healed).toBe(true)
      expect(r).not.toHaveProperty('backupPath')
      expect(lstatSync(w.linkPath).isSymbolicLink()).toBe(true)
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))
    })
  })

  it('普通非桥接目录占用：不移动，不写成 quarantine', () => {
    withWorkspace((w) => {
      mkdirSync(w.linkPath, { recursive: true })
      writeFileSync(join(w.linkPath, 'payload.txt'), 'unrelated\n', 'utf8')
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('occupied')
      expect(existsSync(join(w.linkPath, 'payload.txt'))).toBe(true)
    })
  })
})

describe('writeBridgeFiles 与结构化状态（v3.3.6）', () => {
  it('严格 auto/package：陌生占用时失败且不改补丁（不留下半套状态）', () => {
    withWorkspace((w) => {
      const base = writeBridgeFiles(w.home, '3.3.6', 'web', 'path')
      expect(base.status).toBe('path')
      const beforePatch = readFileSync(w.patchPath, 'utf8')
      expect(beforePatch).toContain('file:///')
      mkdirSync(w.linkPath, { recursive: true })
      writeFileSync(join(w.linkPath, 'unrelated.txt'), 'must stay\n', 'utf8')

      const r = writeBridgeFiles(w.home, '3.3.6', 'web', 'package')
      expect(r.status).toBe('failed')
      expect(r.changed).toBe(false)
      expect(r.reason).toBe('occupied')
      expect(r.stage).toBe('inspect')
      expect(r.code).toBe('OCCUPIED')
      expect(r.conflictPath).toBe(w.linkPath)
      expect(r.installAs).toBeUndefined()
      expect(readFileSync(w.patchPath, 'utf8')).toBe(beforePatch)
      expect(existsSync(join(w.linkPath, 'unrelated.txt'))).toBe(true)
    })
  })

  it('package 模式自动隔离旧实体副本并返回 package + healed + backupPath', () => {
    withWorkspace((w) => {
      writeLegacyCopy(w.linkPath)
      const before = hashDir(w.linkPath)
      const r = writeBridgeFiles(w.home, '3.3.6', 'web', 'package')
      expect(r.status).toBe('package')
      expect(r.installAs).toBe('package')
      expect(r.healed).toBe(true)
      expect(r.backupPath).toBeTruthy()
      expect(hashDir(r.backupPath ?? '')).toEqual(before)
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))
      const patch = readFileSync(w.patchPath, 'utf8')
      expect(patch).toContain(`name: ${BRIDGE_PACKAGE_NAME}`)
      expect(patch).not.toContain('file:///')
      expect(existsSync(join(w.pkgDir, 'client.js'))).toBe(true)
    })
  })

  it('显式修复允许整体搬移未知占用并重试成功', () => {
    withWorkspace((w) => {
      writeBridgeFiles(w.home, '3.3.6', 'web', 'path')
      mkdirSync(w.linkPath, { recursive: true })
      writeFileSync(join(w.linkPath, 'unknown.txt'), 'keep me\n', 'utf8')
      const r = writeBridgeFiles(w.home, '3.3.6', 'web', 'package', { allowQuarantineUnknown: true })
      expect(r.status).toBe('package')
      expect(r.healed).toBe(true)
      expect(r.backupPath).toBeTruthy()
      expect(readFileSync(join(r.backupPath ?? '', 'unknown.txt'), 'utf8')).toBe('keep me\n')
      expect(realpathSync(w.linkPath)).toBe(realpathSync(w.pkgDir))
      expect(readFileSync(w.patchPath, 'utf8')).not.toContain('file:///')
    })
  })

  it('bridgeInstallPaths.packageMode 按真实链接 + 补丁形态判定，不只看 isSymbolicLink', () => {
    withWorkspace((w) => {
      writeBridgeFiles(w.home, '3.3.6', 'web', 'path')
      mkdirSync(join(w.profileDir, 'node_modules'), { recursive: true })
      symlinkSync(w.pkgDir, w.linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      expect(bridgeInstallPaths(w.home, 'web')).toMatchObject({
        packageMode: false,
        patchMode: 'path',
        actualMode: 'path',
        linkState: 'healthy',
      })
      const pkg = writeBridgeFiles(w.home, '3.3.6', 'web', 'package')
      expect(pkg.status).toBe('package')
      expect(bridgeInstallPaths(w.home, 'web')).toMatchObject({
        packageMode: true,
        patchMode: 'package',
        actualMode: 'package',
        linkState: 'healthy',
      })
      rmSync(w.linkPath, { recursive: true, force: true })
      writeLegacyCopy(w.linkPath)
      expect(bridgeInstallPaths(w.home, 'web')).toMatchObject({
        packageMode: false,
        actualMode: 'none',
        linkState: 'legacy-copy',
      })
    })
  })

  it.runIf(process.platform === 'win32')('Windows 真盘链接为 Junction', () => {
    withWorkspace((w) => {
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath)
      expect(r.status).toBe('created')
      const escaped = w.linkPath.replaceAll("'", "''")
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${escaped}' -Force).LinkType`],
        { encoding: 'utf8' },
      ).trim()
      expect(out.toLowerCase()).toBe('junction')
    })
  })
})
