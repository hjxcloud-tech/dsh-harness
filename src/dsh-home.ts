/**
 * DSH_HOME 解析（v3.2.0 独立数据目录）。
 *
 * 背景（用户诉求，见 `未命名 1.md`）：自定义 DSH profile 只隔离补丁层，sessions/storages
 * 仍与默认实例共享。插件按方案 1 提供一个可设置的 `DSH_HOME`：留空跟随环境变量/默认
 * `~/.dsh`；填独立目录（如 `~/.dsh-obsidian`）时，启动 DSH 会带上该环境变量，sessions、
 * storages、profiles 与插件下载全部落在该目录，默认实例与 Obsidian 内嵌实例互不共享。
 *
 * 本模块只做路径解析（纯函数、可单测）；`.dsh` 目录内文件布局由 DSH 自己决定。
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (os/path) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/** 默认 DSH 主目录（`~/.dsh`）。 */
export function defaultDshHome(homeDir: string = homedir()): string {
  return join(homeDir, '.dsh')
}

/**
 * 把用户填写的 DSH_HOME 值展开为绝对路径。
 * - `~` / `~/x` / `~\x` → 用户主目录下；
 * - 相对路径 → 相对用户主目录（避免依赖 Obsidian 的当前工作目录）；
 * - 绝对路径原样归一化。
 * 空串返回空串（由调用方决定回退）。
 */
export function expandDshHomePath(raw: string, homeDir: string = homedir()): string {
  const value = String(raw ?? '').trim()
  if (value === '') return ''
  if (value === '~') return homeDir
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homeDir, value.slice(2))
  if (isAbsolute(value)) return resolve(value)
  return resolve(homeDir, value)
}

/**
 * 生效的 DSH_HOME，优先级：
 * ① 插件设置 `dshHome`（显式配置，最高优先）；
 * ② 进程环境 `DSH_HOME`（兼容外部/脚本注入，保持旧行为）；
 * ③ 默认 `~/.dsh`。
 *
 * 说明：`process.env` 在 Obsidian 进程里可能被启动器注入；显式设置优先是为了让界面上的
 * 「DSH 数据目录」一旦填写就真正生效，不被继承的环境变量悄悄覆盖。
 */
export function resolveDshHome(
  configured: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = homedir(),
): string {
  const own = expandDshHomePath(configured, homeDir)
  if (own !== '') return own
  const fromEnv = expandDshHomePath(env.DSH_HOME ?? '', homeDir)
  if (fromEnv !== '') return fromEnv
  return defaultDshHome(homeDir)
}

/**
 * 设置页显示用：把主目录前缀缩写成 `~`，其余原样（Windows 路径不区分大小写比较）。
 * 仅用于展示，不参与任何文件操作。
 */
export function shortenHomePath(path: string, homeDir: string = homedir()): string {
  const p = String(path ?? '')
  if (p === '' || homeDir === '') return p
  const norm = (s: string): string => s.replaceAll('\\', '/').replace(/\/+$/, '')
  const np = norm(p)
  const nh = norm(homeDir)
  const equal = process.platform === 'win32' ? np.toLowerCase() === nh.toLowerCase() : np === nh
  if (equal) return '~'
  const prefix = process.platform === 'win32' ? np.toLowerCase().startsWith(`${nh.toLowerCase()}/`) : np.startsWith(`${nh}/`)
  if (!prefix) return p
  return `~/${p.slice(homeDir.replace(/\/+$/, '').length + 1).replaceAll('\\', '/')}`
}

/** 与默认 `~/.dsh` 比较（判定「是否独立数据目录」）；不展开环境变量，只看设置值。 */
export function isCustomDshHome(configured: string, homeDir: string = homedir()): boolean {
  const own = expandDshHomePath(configured, homeDir)
  if (own === '') return false
  const def = defaultDshHome(homeDir).replaceAll('\\', '/').replace(/\/+$/, '')
  const cur = own.replaceAll('\\', '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? cur.toLowerCase() !== def.toLowerCase() : cur !== def
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
