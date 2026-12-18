/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (process/fs/path/child_process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasBin } from './exec-env'
import { t } from './i18n'
import { isOfficialDshCheckout, readDshPackageIdentity } from './dsh-identity'
import { bundledDshStartupCommand, locateBundledDshCli } from './desktop-dsh'

/** 检测选项（测试可注入）。 */
export interface DetectOptions {
  homeDir?: string
  /** 完全接管候选目录列表（缺省用 defaultCandidates）。 */
  candidates?: string[]
  hasBin?: (name: string) => boolean
  /** v2.6.0：目标 profile（缺省 web）。非 web 时生成 `dsh --profile <p> …` 主程序形态命令。 */
  profile?: string
  /** v3.3.9：Windows 桌面版自带 CLI（缺省自动探测；测试显式传 null 可隔离本机环境）。 */
  bundledDshCli?: string | null
}

/** 一键检测结果。 */
export interface DetectResult {
  found: boolean
  startupCommand: string
  startupCwd: string
  message: string
}

/**
 * 通过 PATH 探测命令是否可用。
 *
 * v2.8.11：改用 `exec-env.hasBin`（合并 PATH）。旧实现继承 `process.env.PATH`，
 * 在从 Dock/访达启动的 macOS 上只有 launchd 最小 PATH，看不到 `/opt/homebrew/bin` 里的
 * pnpm/dsh，于是「一键检测」把 pnpm 形态误降级为 `npm run dsh …`（GitHub issue #16）。
 */
function defaultHasBin(name: string): boolean {
  return hasBin(name)
}

/**
 * 判断目录是否为 DeepSeek Harness **本体**（v2.6.0 收紧）：
 * ① package.json 的包名属官方白名单（`@deepseek-ai/dsh` 或仓库根 `@deepseek-ai/dsh-root`）；
 * ② 否则只在「官方源码检出」形状成立时兜底（目录名 deepseek-harness + pnpm-workspace.yaml + apps/cli/src/bin.ts）。
 *
 * 旧判据（有 pnpm-workspace.yaml 就算 / package.json 里有 dsh 脚本就算）会把任何 pnpm monorepo
 * 与第三方 dsh 相关包（如 `@x1a0f3n9/dsh-*`，与官方共用 0.1.5-rc.x 号段）误认成本体，导致版本与适配判定全错。
 */
export function isDshRepo(dir: string): boolean {
  if (readDshPackageIdentity(dir) !== null) {
    return true
  }
  return isOfficialDshCheckout(dir)
}

/** 在候选目录中定位 DSH 仓库：返回第一个命中的存在目录，无则 null。 */
export function locateDshRepoDir(candidates: string[]): string | null {
  for (const dir of candidates) {
    if (dir && existsSync(dir) && isDshRepo(dir)) {
      return dir
    }
  }
  return null
}

/** 默认候选目录：当前配置的工作目录、用户主目录、常见盘符/系统路径（按平台）。 */
export function defaultCandidates(cwd: string, homeDir = homedir()): string[] {
  const winPaths = process.platform === 'win32' ? ['D:\\deepseek-harness', 'C:\\deepseek-harness'] : []
  // v2.9.8（Linux 适配）：POSIX 候选不再只给 macOS——Linux 常见位置与 macOS 同构
  // （/opt 手动装、/usr/local 系统级），darwin 依旧优先 /opt/homebrew 之外的两个
  const posixPaths = process.platform === 'win32' ? [] : ['/opt/deepseek-harness', '/usr/local/deepseek-harness']
  return [...new Set([cwd, join(homeDir, 'deepseek-harness'), ...posixPaths, ...winPaths].filter(Boolean))]
}

/**
 * 一键检测并生成启动配置：
 * 1. PATH 中有 dsh → 直接使用 `dsh web --port {port}`；
 * 2. 否则在候选目录中定位 DSH 仓库 → pnpm 可用用 pnpm，否则 npm；
 * 3. 仍无仓库 → Windows 上尝试复用 DSH 桌面版自带 CLI；
 * 4. 均未命中 → found=false 并给出指引。
 */
export function detectDshConfig(
  current: { cwd: string },
  opts: DetectOptions = {},
): DetectResult {
  const homeDir = opts.homeDir ?? homedir()
  const hasBin = opts.hasBin ?? defaultHasBin
  const profile = opts.profile ?? 'web'

  if (hasBin('dsh')) {
    // --no-open：DSH 全局 CLI 默认启动时自动打开系统浏览器（openBrowser 默认 true），面板嵌入场景不需要；
    // v2.6.0：非 web profile 必须用 `dsh --profile <p> …` 主程序形态（web 子命令拒收父级 --profile）
    const startupCommand = `dsh${profile === 'web' ? ' web' : ` --profile ${profile}`} --port {port} --no-open`
    return {
      found: true,
      startupCommand,
      startupCwd: current.cwd,
      message: t('detect.path', { port: '{port}' }),
    }
  }

  const repoDir = locateDshRepoDir(opts.candidates ?? defaultCandidates(current.cwd, homeDir))
  if (!repoDir) {
    const bundledCli = opts.bundledDshCli === undefined ? locateBundledDshCli() : opts.bundledDshCli
    if (bundledCli !== null) {
      return {
        found: true,
        startupCommand: bundledDshStartupCommand(bundledCli, profile),
        startupCwd: current.cwd,
        message: t('detect.desktop', { path: bundledCli }),
      }
    }
    return {
      found: false,
      startupCommand: '',
      startupCwd: '',
      message: t('detect.notFound'),
    }
  }

  // 仓库形态：`pnpm dsh …` / `npm run dsh -- …` 的「dsh」由各包管理器前缀承载，此处只拼 dsh 之后的尾段
  const bin = profile === 'web' ? 'web' : `--profile ${profile}`
  const command = hasBin('pnpm') ? `pnpm dsh ${bin} --port {port}` : `npm run dsh -- ${bin} --port {port}`
  return {
    found: true,
    startupCommand: command,
    startupCwd: repoDir,
    message: t('detect.found', { dir: repoDir, cmd: command }),
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
