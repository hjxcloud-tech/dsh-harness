/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/net/child_process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { execFile } from 'node:child_process'
import { listDshProcesses, parseNetstatListeners, type DshProcessInfo } from './service-manager'

/**
 * v3.4.0：连接「已有 DSH」的解析与发现辅助。
 *
 * 只做本地端口/启动 URL 的读取，不启动、不结束 DSH 进程，也不读凭据文件。
 * 外部实例的 iframe 认证仍沿用插件自己的桥接适配（与托管实例同一套）；若外部实例
 * 尚未加载桥接，需要先一次重启它使补丁生效。
 */

export interface ExternalDshEndpoint {
  scheme: 'http' | 'https'
  host: string
  port: number
  token: string
}

/** 解析 `dsh web` 启动输出里的带 token 链接（也接受用户粘贴的同类 URL）。 */
export function parseExternalLaunchUrl(raw: string): ExternalDshEndpoint | null {
  const value = String(raw ?? '').trim()
  if (value === '') return null
  try {
    const u = new URL(value)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const token = u.searchParams.get('token') ?? ''
    if (token === '') return null
    const port = u.port !== '' ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return {
      scheme: u.protocol === 'https:' ? 'https' : 'http',
      host: u.hostname,
      port,
      token,
    }
  } catch {
    return null
  }
}

export interface LocalListener {
  port: number
  pid: number
}

/** 解析 Linux `ss -ltnp` 输出。 */
export function parseSsListeners(output: string): LocalListener[] {
  const out: LocalListener[] = []
  for (const line of String(output ?? '').split(/\r?\n/)) {
    if (!/\bLISTEN\b/.test(line)) continue
    const cols = line.trim().split(/\s+/)
    const local = cols[3] ?? ''
    const colon = local.lastIndexOf(':')
    const port = Number(local.slice(colon + 1))
    if (colon < 0 || !Number.isInteger(port) || port < 1 || port > 65535) continue
    for (const m of line.matchAll(/pid=(\d+)/g)) {
      const pid = Number(m[1])
      if (Number.isInteger(pid) && pid > 0) out.push({ port, pid })
    }
  }
  return out
}

/** 解析 macOS `lsof -nP -iTCP -sTCP:LISTEN` 输出。 */
export function parseLsofListeners(output: string): LocalListener[] {
  const out: LocalListener[] = []
  for (const line of String(output ?? '').split(/\r?\n/)) {
    if (!line.includes('(LISTEN)')) continue
    const cols = line.trim().split(/\s+/)
    const pid = Number(cols[1])
    if (!Number.isInteger(pid) || pid < 1) continue
    const tcp = cols.findIndex((c) => c.toUpperCase() === 'TCP')
    const local = tcp >= 0 ? (cols[tcp + 1] ?? '') : ''
    const colon = local.lastIndexOf(':')
    const port = Number(local.slice(colon + 1))
    if (colon < 0 || !Number.isInteger(port) || port < 1 || port > 65535) continue
    out.push({ port, pid })
  }
  return out
}

function runText(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        resolve(err ? '' : String(stdout ?? ''))
      })
    } catch {
      resolve('')
    }
  })
}

export interface DiscoverDshPortsOptions {
  platform?: NodeJS.Platform
  listProcesses?: () => Promise<DshProcessInfo[]>
  run?: (command: string, args: string[], timeoutMs: number) => Promise<string>
}

/**
 * 发现「本机 DSH 进程正在监听的回环端口」：先用现成的 DSH 进程白名单筛出 PID，再用系统
 * 监听表按 PID 对回端口。只返回端口号，不根据目录名或端口号猜服务身份。
 */
export async function discoverDshListenerPorts(opts: DiscoverDshPortsOptions = {}): Promise<number[]> {
  const platform = opts.platform ?? process.platform
  const run = opts.run ?? runText
  let rows: DshProcessInfo[] = []
  try {
    rows = await (opts.listProcesses ?? (() => listDshProcesses()))()
  } catch {
    rows = []
  }
  if (rows.length === 0) return []
  const pids = new Set(rows.map((r) => r.pid))
  let listeners: LocalListener[] = []
  if (platform === 'win32') {
    listeners = parseNetstatListeners(await run('netstat', ['-ano'], 10000))
  } else if (platform === 'linux') {
    listeners = parseSsListeners(await run('ss', ['-ltnp'], 10000))
  } else if (platform === 'darwin') {
    listeners = parseLsofListeners(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], 10000))
  }
  return [...new Set(listeners.filter((l) => pids.has(l.pid)).map((l) => l.port))].sort((a, b) => a - b)
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
