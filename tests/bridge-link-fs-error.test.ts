import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_PACKAGE_NAME, bridgePackageDir, bridgePackageLinkPath, dshProfileDir } from '../src/bridge'
import { inspectBridgeLink, reconcileBridgeLink } from '../src/bridge-link'

const control = vi.hoisted(() => ({
  failRename: '' as '' | 'EPERM' | 'EACCES',
  renamePath: '',
  failSymlink: '' as '' | 'EPERM' | 'EACCES',
  symlinkPath: '',
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const fail = (code: string, message: string): never => {
    const err = Object.assign(new Error(message), { code })
    throw err
  }
  return {
    ...actual,
    renameSync: (oldPath: Parameters<typeof actual.renameSync>[0], newPath: Parameters<typeof actual.renameSync>[1]) => {
      if (control.failRename !== '' && String(oldPath).includes(control.renamePath)) {
        fail(control.failRename, `simulated ${control.failRename} during rename`)
      }
      return actual.renameSync(oldPath, newPath)
    },
    symlinkSync: (
      target: Parameters<typeof actual.symlinkSync>[0],
      path: Parameters<typeof actual.symlinkSync>[1],
      type?: Parameters<typeof actual.symlinkSync>[2],
    ) => {
      if (control.failSymlink !== '' && String(path).includes(control.symlinkPath)) {
        fail(control.failSymlink, `simulated ${control.failSymlink} during symlink`)
      }
      return actual.symlinkSync(target, path, type)
    },
  }
})

interface Workspace {
  root: string
  home: string
  profileDir: string
  pkgDir: string
  linkPath: string
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bridge-link-fs-'))
  const home = join(root, '.dsh')
  const profileDir = dshProfileDir('web', home)
  const pkgDir = bridgePackageDir(profileDir)
  const linkPath = bridgePackageLinkPath(profileDir)
  mkdirSync(pkgDir, { recursive: true })
  return { root, home, profileDir, pkgDir, linkPath }
}

function writeLegacy(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: BRIDGE_PACKAGE_NAME, version: '3.1.0', private: true, type: 'module' }, null, 2),
    'utf8',
  )
  writeFileSync(join(dir, 'index.mjs'), '// old bridge\n', 'utf8')
  writeFileSync(join(dir, 'client.js'), '// old client\n', 'utf8')
}

afterEach(() => {
  control.failRename = ''
  control.renamePath = ''
  control.failSymlink = ''
  control.symlinkPath = ''
})

describe('reconcileBridgeLink 文件系统错误分类（v3.3.6）', () => {
  it('隔离重命名 EPERM：保留实际系统码与 quarantine 阶段，不误报为占用，旧副本仍在原位', () => {
    const w = makeWorkspace()
    try {
      writeLegacy(w.linkPath)
      const before = readFileSync(join(w.linkPath, 'index.mjs'), 'utf8')
      control.failRename = 'EPERM'
      control.renamePath = w.linkPath
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('permission')
      expect(r.stage).toBe('quarantine')
      expect(r.code).toBe('EPERM')
      expect(r.detail).toContain('simulated EPERM')
      expect(r.backupPath).toBeUndefined()
      expect(readFileSync(join(w.linkPath, 'index.mjs'), 'utf8')).toBe(before)
      expect(inspectBridgeLink(w.pkgDir, w.linkPath).state).toBe('legacy-copy')
    } finally {
      rmSync(w.root, { recursive: true, force: true })
    }
  })

  it('隔离后重建 junction 遇到 EACCES：返回 permission/create-link/EACCES 且保留 backupPath；权限恢复后再对账可重建', () => {
    const w = makeWorkspace()
    try {
      writeLegacy(w.linkPath)
      control.failSymlink = 'EACCES'
      control.symlinkPath = w.linkPath
      const r = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(r.status).toBe('failed')
      if (r.status !== 'failed') throw new Error('expected failed')
      expect(r.reason).toBe('permission')
      expect(r.stage).toBe('create-link')
      expect(r.code).toBe('EACCES')
      expect(r.backupPath).toBeTruthy()
      expect(readFileSync(join(r.backupPath ?? '', 'index.mjs'), 'utf8')).toBe('// old bridge\n')
      expect(inspectBridgeLink(w.pkgDir, w.linkPath).state).toBe('absent')

      control.failSymlink = ''
      const retry = reconcileBridgeLink(w.pkgDir, w.linkPath, { home: w.home, profile: 'web' })
      expect(retry.status).toBe('created')
      expect(inspectBridgeLink(w.pkgDir, w.linkPath).state).toBe('healthy')
    } finally {
      rmSync(w.root, { recursive: true, force: true })
    }
  })
})
