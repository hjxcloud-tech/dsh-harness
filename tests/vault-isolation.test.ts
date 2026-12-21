import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  pickVaultIsolationPort,
  seedVaultIsolationHome,
  vaultIsolationHome,
  vaultIsolationKey,
  vaultIsolationPort,
} from '../src/vault-isolation'
import { tempDir } from './temp-track'

describe('vaultIsolation 路径与端口（v3.4.0）', () => {
  it('Vault key 稳定且不同路径不同；home 在 ~/.dsh-obsidian/vaults/<key>', () => {
    const a = 'D:\\Notes\\Alpha'
    const b = 'D:\\Notes\\Beta'
    expect(vaultIsolationKey(a)).toBe(vaultIsolationKey(a))
    expect(vaultIsolationKey(a)).not.toBe(vaultIsolationKey(b))
    expect(vaultIsolationHome(a, 'C:\\Users\\me')).toBe(
      join('C:\\Users\\me', '.dsh-obsidian', 'vaults', vaultIsolationKey(a)),
    )
  })

  it('端口由 Vault 稳定派生，落在 31000–32999', () => {
    for (const root of ['D:\\Notes\\Alpha', 'D:\\Notes\\Beta', '/home/me/vault']) {
      const port = vaultIsolationPort(root)
      expect(port).toBeGreaterThanOrEqual(31000)
      expect(port).toBeLessThanOrEqual(32999)
      expect(vaultIsolationPort(root)).toBe(port)
    }
  })
})

describe('seedVaultIsolationHome（v3.4.0）', () => {
  it('只复制白名单通用配置，不复制 sessions/storages；已有目标文件不覆盖', () => {
    const root = tempDir('dsh-vault-iso-')
    const from = join(root, 'from')
    const to = join(root, 'to')
    mkdirSync(from, { recursive: true })
    mkdirSync(join(from, 'sessions'), { recursive: true })
    writeFileSync(join(from, '.credentials.yaml'), 'version: 1\n')
    writeFileSync(join(from, 'settings.yaml'), 'model: x\n')
    writeFileSync(join(from, 'sessions', 's.jsonl'), '{}')
    mkdirSync(to, { recursive: true })
    writeFileSync(join(to, '.credentials.yaml'), 'existing\n')
    const copied = seedVaultIsolationHome(from, to)
    expect(copied).toEqual(['settings.yaml'])
    expect(existsSync(join(to, 'settings.yaml'))).toBe(true)
    expect(existsSync(join(to, 'sessions'))).toBe(false)
    // 已存在的不被覆盖
    expect(readFileSync(join(to, '.credentials.yaml'), 'utf8')).toBe('existing\n')
  })
})

describe('pickVaultIsolationPort（v3.4.0）', () => {
  it('从派生端口开始顺延，跳过占用端口', async () => {
    const root = 'D:\\Notes\\Alpha'
    const start = vaultIsolationPort(root)
    const chosen = await pickVaultIsolationPort(root, async (p) => p !== start)
    const expected = 31000 + ((start - 31000 + 1) % 2000)
    expect(chosen).toBe(expected)
  })
})
