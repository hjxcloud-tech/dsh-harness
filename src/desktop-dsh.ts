/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/path/process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

/**
 * Windows DSH 桌面版自带 CLI 的识别辅助。
 *
 * 只认桌面版安装目录下固定的 `resources\runtime\cli\bin\dsh.cmd` 布局；
 * 不按目录名猜测，不递归扫描，也不执行任何文件。识别结果只用于生成启动命令。
 */
export interface DesktopDshLookupOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** 优先尝试的根目录（如用户设置里的 installDir 或用户刚确认的路径）。 */
  extraRoots?: Array<string | null | undefined>
  exists?: (path: string) => boolean
}

const WINDOWS_DESKTOP_CLI_PARTS = ['resources', 'runtime', 'cli', 'bin', 'dsh.cmd'] as const

/** 仅 Windows 桌面版：已知的默认安装根，返回去重后的候选目录。 */
export function defaultWindowsDesktopDshRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (root: string | undefined): void => {
    const value = String(root ?? '').trim()
    if (value === '') return
    const key = value.replace(/[\\/]+$/, '').toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(value)
  }
  const localAppData = env.LOCALAPPDATA
  const programFiles = env.ProgramFiles
  const programFilesX86 = env['ProgramFiles(x86)']
  if (localAppData) add(win32.join(localAppData, 'Programs', 'DeepSeek Harness'))
  if (programFiles) add(win32.join(programFiles, 'DeepSeek Harness'))
  if (programFilesX86) add(win32.join(programFilesX86, 'DeepSeek Harness'))
  return out
}

/** 给定安装根：仅 Windows 且固定相对路径的 `dsh.cmd` 存在时返回其绝对路径。 */
export function bundledDshCliAtRoot(
  root: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (platform !== 'win32') return null
  const base = String(root ?? '').trim()
  if (base === '') return null
  const candidate = win32.join(base, ...WINDOWS_DESKTOP_CLI_PARTS)
  return exists(candidate) ? candidate : null
}

/**
 * 定位 Windows DSH 桌面版自带 CLI。
 * 查找顺序：调用方优先根（extraRoots）→ `%LOCALAPPDATA%\Programs\DeepSeek Harness`
 * → `%ProgramFiles%\DeepSeek Harness` → `%ProgramFiles(x86)%\DeepSeek Harness`。
 */
export function locateBundledDshCli(opts: DesktopDshLookupOptions = {}): string | null {
  const platform = opts.platform ?? process.platform
  if (platform !== 'win32') return null
  const exists = opts.exists ?? existsSync
  const roots = [
    ...(opts.extraRoots ?? []),
    ...defaultWindowsDesktopDshRoots(opts.env ?? process.env),
  ]
  for (const root of roots) {
    const hit = bundledDshCliAtRoot(root, platform, exists)
    if (hit !== null) return hit
  }
  return null
}

/** 复用桌面版自带 CLI 的启动命令；路径带空格，必须整体加引号。 */
export function bundledDshStartupCommand(cliPath: string, profile: string = 'web'): string {
  const bin = profile === '' || profile === 'web' ? 'web' : `--profile ${profile}`
  return `"${cliPath}" ${bin} --port {port} --no-open`
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
