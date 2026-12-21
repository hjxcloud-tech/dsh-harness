/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
/**
 * v3.3.0：桥接连接心跳状态（Obsidian 面板当前显示的 DSH 会话）。
 *
 * Obsidian 仅在桥接开启且面板存在、且客户端半已上报 sessionId 时周期性写入
 * bridge-live.json（约 2s 一次）；桥接宿主半以 10s TTL 判断连接是否有效。
 * 面板关闭/直接关闭 Obsidian/崩溃后不再续期，10s 内自动失效，不再依赖 24h active-file TTL。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { bridgeSessionStateFile } from './bridge-state-dir'

export const BRIDGE_LIVE_FILE = 'bridge-live.json'
/** 心跳有效期：超过即视为断开（宿主半内联常量须与此保持一致）。 */
export const BRIDGE_LIVE_TTL_MS = 10000
/** Obsidian 侧心跳间隔。 */
export const BRIDGE_LIVE_HEARTBEAT_MS = 2000

export interface BridgeLiveState {
  version: 1
  /** 当前 Obsidian 面板显示的 DSH 会话 id（由客户端半 dsh-bridge-client 上报）。 */
  sessionId: string
  vaultRoot: string
  updatedAt: number
}

export function bridgeLiveStatePath(
  home: string,
  profile: string = 'web',
  sessionId?: string,
  instancePid?: number,
): string {
  return bridgeSessionStateFile(home, profile, sessionId, BRIDGE_LIVE_FILE, instancePid)
}

export function makeBridgeLiveState(input: { sessionId: string; vaultRoot?: string; now?: number }): BridgeLiveState {
  return {
    version: 1,
    sessionId: String(input.sessionId ?? '').trim(),
    vaultRoot: String(input.vaultRoot ?? '').trim(),
    updatedAt: input.now ?? Date.now(),
  }
}

/** 原子写入心跳状态；目录不存在时创建。 */
export function writeBridgeLiveState(
  home: string,
  profile: string,
  state: BridgeLiveState,
  sessionId?: string,
  instancePid?: number,
): { ok: boolean; path: string; error?: string } {
  const path = bridgeLiveStatePath(home, profile, sessionId, instancePid)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    writeFileSync(tmp, JSON.stringify(state) + '\n', 'utf8')
    renameSync(tmp, path)
    return { ok: true, path }
  } catch (err) {
    return { ok: false, path, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 读取并校验心跳（10s TTL；允许 60s 时钟偏差）；无效/过期返回 null。 */
export function readBridgeLiveState(
  home: string,
  profile: string = 'web',
  now: number = Date.now(),
  sessionId?: string,
  instancePid?: number,
): BridgeLiveState | null {
  const path = bridgeLiveStatePath(home, profile, sessionId, instancePid)
  try {
    if (!existsSync(path)) return null
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<BridgeLiveState>
    if (raw.version !== 1) return null
    if (typeof raw.sessionId !== 'string' || raw.sessionId.trim() === '') return null
    if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null
    if (now - raw.updatedAt > BRIDGE_LIVE_TTL_MS || raw.updatedAt - now > 60 * 1000) return null
    return {
      version: 1,
      sessionId: raw.sessionId,
      vaultRoot: typeof raw.vaultRoot === 'string' ? raw.vaultRoot : '',
      updatedAt: raw.updatedAt,
    }
  } catch {
    return null
  }
}

export function clearBridgeLiveState(
  home: string,
  profile: string = 'web',
  sessionId?: string,
  instancePid?: number,
): void {
  try {
    rmSync(bridgeLiveStatePath(home, profile, sessionId, instancePid), { force: true })
  } catch {
    // 清理失败不影响主流程；宿主半 TTL 兜底
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
