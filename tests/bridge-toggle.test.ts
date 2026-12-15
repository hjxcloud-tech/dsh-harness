import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bridgeInstallPaths, removeBridgeEntryFromPatch, removeBridgeInstall } from '../src/bridge-toggle'

const ENTRY = `- insert:
    - id: dsh-obsidian-bridge
      name: dsh-obsidian-bridge
`

const OTHER = `- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
`

describe('removeBridgeEntryFromPatch（只摘除自己的补丁条目）', () => {
  it('空文件/无桥接条目 → 原样、changed=false', () => {
    expect(removeBridgeEntryFromPatch('')).toEqual({ content: '', changed: false })
    expect(removeBridgeEntryFromPatch(OTHER)).toEqual({ content: OTHER, changed: false })
  })

  it('桥接是唯一块：整块删除（含写入时附带的注释与 CRLF 换行保持）', () => {
    const text = `# dsh-obsidian-bridge — installed by the dsh-harness Obsidian plugin\r\n${ENTRY.replaceAll('\n', '\r\n')}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content).toBe('')
  })

  it('桥接追加在用户条目之后：只删桥接块，用户条目保留', () => {
    const text = `${OTHER.trimEnd()}\n${ENTRY}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content.trimEnd()).toBe(OTHER.trimEnd())
    expect(r.content).not.toContain('dsh-obsidian-bridge')
    expect(r.content).toContain('ui-settings-general')
  })

  it('用户条目在桥接之后：桥接块删除后用户条目仍在', () => {
    const text = `${ENTRY}${OTHER}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content).toBe(OTHER)
  })

  it('一个 insert 块里混有别人的条目：只删除我们的子项，保留 insert 与别人', () => {
    const text = `- insert:
    - id: someone-else
      name: someone-else
    - id: dsh-obsidian-bridge
      name: dsh-obsidian-bridge
    - id: third
      name: third
${OTHER}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content).toContain('someone-else')
    expect(r.content).toContain('third')
    expect(r.content).not.toContain('dsh-obsidian-bridge')
  })

  it('只含桥接子项的 insert 块：父块一起删除', () => {
    const text = `- insert:
    - id: dsh-obsidian-bridge
      name: file:///x/index.mjs
${OTHER}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content).toBe(OTHER)
  })

  it('历史顶层 - id: dsh-obsidian-bridge 形态：整块删除', () => {
    const text = `- id: dsh-obsidian-bridge
  name: file:///old/index.mjs
${OTHER}`
    const r = removeBridgeEntryFromPatch(text)
    expect(r.changed).toBe(true)
    expect(r.content).toBe(OTHER)
  })

  it('幂等：再删一次 changed=false', () => {
    const first = removeBridgeEntryFromPatch(`${OTHER}${ENTRY}`)
    const second = removeBridgeEntryFromPatch(first.content)
    expect(second.changed).toBe(false)
    expect(second.content).toBe(first.content)
  })
})

describe('removeBridgeInstall（文件系统落盘）', () => {
  it('摘除补丁条目与指向桥接包的 node_modules 链接，保留包目录与用户条目', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-bridge-toggle-'))
    try {
      const profileDir = join(home, 'profiles', 'test')
      const pkgDir = join(profileDir, 'dsh-obsidian-bridge')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(join(pkgDir, 'index.mjs'), '// bridge', 'utf8')
      writeFileSync(join(profileDir, 'cordis.patch.yml'), `${OTHER}${ENTRY}`, 'utf8')
      mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
      symlinkSync(pkgDir, join(profileDir, 'node_modules', 'dsh-obsidian-bridge'), process.platform === 'win32' ? 'junction' : 'dir')
      const paths = bridgeInstallPaths(home, 'test')
      expect(paths.installed).toBe(true)
      expect(paths.packageMode).toBe(true)
      const r = removeBridgeInstall(home, 'test')
      expect(r.changed).toBe(true)
      expect(r.removedEntry).toBe(true)
      expect(r.removedLink).toBe(true)
      expect(r.error).toBeUndefined()
      const patch = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
      expect(patch).not.toContain('dsh-obsidian-bridge')
      expect(patch).toContain('ui-settings-general')
      // 包目录保留（重新开启时复用/覆盖），链接已移除
      expect(readFileSync(join(pkgDir, 'index.mjs'), 'utf8')).toBe('// bridge')
      expect(bridgeInstallPaths(home, 'test').packageMode).toBe(false)
      expect(bridgeInstallPaths(home, 'test').installed).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('不碰别人的 node_modules 链接（同名但指向别处）', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-bridge-toggle-'))
    try {
      const profileDir = join(home, 'profiles', 'test')
      const pkgDir = join(profileDir, 'dsh-obsidian-bridge')
      const otherDir = join(home, 'other-package')
      mkdirSync(pkgDir, { recursive: true })
      mkdirSync(otherDir, { recursive: true })
      mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
      symlinkSync(otherDir, join(profileDir, 'node_modules', 'dsh-obsidian-bridge'), process.platform === 'win32' ? 'junction' : 'dir')
      const r = removeBridgeInstall(home, 'test')
      expect(r.removedLink).toBe(false)
      expect(bridgeInstallPaths(home, 'test').packageMode).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('幂等：没有桥接时 changed=false，不抛错', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-bridge-toggle-'))
    try {
      mkdirSync(join(home, 'profiles', 'test'), { recursive: true })
      const r = removeBridgeInstall(home, 'test')
      expect(r.changed).toBe(false)
      expect(r.removedEntry).toBe(false)
      expect(r.removedLink).toBe(false)
      expect(r.error).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
