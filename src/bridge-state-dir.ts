/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
/**
 * v3.3.0：桥接运行时状态目录（从 DSH_HOME 的已安装桥接包目录迁出到 %TEMP%）。
 *
 * 安装的桥接包本身仍在 DSH_HOME/profiles/<profile>/dsh-obsidian-bridge（原架构不变）；
 * active-file.json / bridge-live.json / inject-ledger.json / inject-log.jsonl 改放本目录，
 * 避免运行时状态与日志写进已安装包目录。目录键由 DSH_HOME + profile 哈希得到，
 * 多 profile / 多 DSH_HOME 彼此隔离；安装包生成时把该目录嵌入桥接源码，宿主半按同一路径读写。
 */
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const BRIDGE_STATE_DIR_ENV = 'DSH_OBSIDIAN_BRIDGE_STATE_DIR'

/** 当前 home/profile 对应的桥接运行时状态目录（临时目录下，按 home+profile 哈希隔离）。 */
export function bridgeStateDir(home: string, profile: string = 'web'): string {
  const p = profile === '' ? 'web' : profile
  const key = createHash('sha256').update(`${home}\0${p}`).digest('hex').slice(0, 12)
  return join(tmpdir(), 'dsh-obsidian-bridge-state', key)
}

/** 状态目录内的文件路径。 */
export function bridgeStateFile(home: string, profile: string, name: string): string {
  return join(bridgeStateDir(home, profile), name)
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
