/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (crypto/fs/net/os/path) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * v3.4.0：可选的「每库独立 DSH 实例」路径与端口派生。
 *
 * 只负责算路径/选端口/复制通用配置；真正切换设置、重启服务由 main 控制。
 * 独立数据目录落在 `~/.dsh-obsidian/vaults/<vaultKey>`，默认共享模式完全不变。
 */

export const VAULT_ISOLATION_SEED_FILES = [
  '.credentials.yaml',
  'settings.yaml',
  '.env',
  '.anonymous-user-id',
] as const

/** 稳定、不可逆的 Vault 短标识（绝对路径不同 → 不同标识）。 */
export function vaultIsolationKey(vaultRoot: string): string {
  return createHash('sha256').update(String(vaultRoot ?? '')).digest('hex').slice(0, 12)
}

/** 独立实例的 DSH_HOME（不放进 Vault 内，避免同步/备份把运行数据带走）。 */
export function vaultIsolationHome(vaultRoot: string, homeDir: string = homedir()): string {
  return join(homeDir, '.dsh-obsidian', 'vaults', vaultIsolationKey(vaultRoot))
}

/** 由 Vault 派生的确定性起始端口（31000–32999）。 */
export function vaultIsolationPort(vaultRoot: string): number {
  const n = Number.parseInt(vaultIsolationKey(vaultRoot).slice(0, 8), 16)
  return 31000 + ((Number.isFinite(n) ? n : 0) % 2000)
}

/**
 * 把原 DSH_HOME 的通用配置复制到独立目录（只复制凭据/模型设置/环境，不复制会话、插件、storages）。
 * 已存在的目标文件不覆盖；返回实际复制的文件名。源与目标相同则什么都不做。
 */
export function seedVaultIsolationHome(fromHome: string, toHome: string): string[] {
  if (fromHome === toHome) return []
  mkdirSync(toHome, { recursive: true })
  const copied: string[] = []
  for (const name of VAULT_ISOLATION_SEED_FILES) {
    const src = join(fromHome, name)
    const dst = join(toHome, name)
    if (!existsSync(src) || existsSync(dst)) continue
    copyFileSync(src, dst)
    copied.push(name)
  }
  return copied
}

/** 本机回环某个 TCP 端口是否可立即绑定（仅用于给新独立实例选空闲端口）。 */
export function isLoopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      try {
        server.close()
      } catch {
        // 已关闭/未监听
      }
      resolve(ok)
    }
    server.once('error', () => finish(false))
    server.once('listening', () => finish(true))
    try {
      server.listen(port, '127.0.0.1')
    } catch {
      finish(false)
    }
  })
}

/** 从 Vault 的确定性端口开始，顺延寻找第一个可绑定端口（最多试满整个 31000–32999 区段）。 */
export async function pickVaultIsolationPort(
  vaultRoot: string,
  isFree: (port: number) => Promise<boolean> = isLoopbackPortFree,
): Promise<number> {
  const start = vaultIsolationPort(vaultRoot)
  for (let i = 0; i < 2000; i += 1) {
    const port = 31000 + ((start - 31000 + i) % 2000)
    if (await isFree(port)) return port
  }
  throw new Error('no free loopback port in 31000–32999')
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
