import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const mockState = vi.hoisted(() => ({
  repoDir: null as string | null,
  pathCli: '',
  pathCliVersion: '',
  globalVersion: '',
  candidates: [] as string[],
}))

vi.mock('../src/detector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/detector')>()
  return {
    ...actual,
    locateDshRepoDir: (candidates: string[]) => {
      mockState.candidates = candidates
      return mockState.repoDir
    },
  }
})

vi.mock('../src/service-manager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/service-manager')>()
  return { ...actual, detectStartupCommand: () => mockState.pathCli }
})

vi.mock('../src/dsh-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/dsh-identity')>()
  return { ...actual, readGlobalDshVersion: () => mockState.globalVersion }
})

vi.mock('../src/updater', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/updater')>()
  return { ...actual, getCliDshVersion: async () => mockState.pathCliVersion }
})

import DshHarnessPlugin from '../src/main'
import { DEFAULT_SETTINGS, type DshPluginSettings } from '../src/settings'
import { t } from '../src/i18n'

function makePlugin(overrides: Partial<DshPluginSettings> = {}): any {
  const p: any = Object.create(DshHarnessPlugin.prototype)
  p.app = { vault: { adapter: { getBasePath: () => 'D:\\Notes' } } }
  p.settings = { ...DEFAULT_SETTINGS, ...overrides }
  p.nodeRuntime = null
  p.saveData = vi.fn(async () => undefined)
  p.vaultRoot = () => 'D:\\Notes'
  p.diagDirs = () => []
  p.dshHomeDir = () => 'C:\\Users\\test\\.dsh'
  p.reconfigureService = vi.fn()
  return p
}

beforeEach(() => {
  mockState.repoDir = null
  mockState.pathCli = ''
  mockState.pathCliVersion = ''
  mockState.globalVersion = ''
  mockState.candidates = []
})

describe('v3.3.10 一键配置：已有安装识别与结果协议', () => {
  it('已检测到仓库：失败原因原样映射为 failed，不再只剩布尔值', async () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    const p = makePlugin({ installDir: 'D:\\custom-install-dir' })
    p.installAndConfigure = vi.fn(async () => ({
      ok: false,
      message: '目录已存在但不是 DSH 仓库：C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness',
    }))

    const result = await p.installWithPathPrompt()

    expect(result).toEqual({
      status: 'failed',
      message: '目录已存在但不是 DSH 仓库：C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness',
    })
    expect(p.installAndConfigure).toHaveBeenCalledTimes(1)
    expect(mockState.candidates[0]).toBe('D:\\custom-install-dir')
  })

  it('已检测到仓库：安装成功映射为 installed', async () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    const p = makePlugin()
    p.installAndConfigure = vi.fn(async () => ({ ok: true, message: '安装完成' }))

    await expect(p.installWithPathPrompt()).resolves.toEqual({ status: 'installed', message: '安装完成' })
  })

  it('未检测到仓库但已有可核验的官方全局 CLI：直接应用启动配置，返回 reused', async () => {
    mockState.repoDir = null
    mockState.pathCli = 'dsh web --port {port} --no-open'
    mockState.pathCliVersion = '0.3.0-rc.4'
    mockState.globalVersion = '0.3.0-rc.4'
    const p = makePlugin({ installDir: 'D:\\custom-install-dir' })
    p.installAndConfigure = vi.fn()

    const result = await p.installWithPathPrompt()

    expect(result).toEqual({
      status: 'reused',
      message: t('notice.globalCliReused', { v: '0.3.0-rc.4' }),
    })
    expect(p.settings.startupCommand).toBe('dsh web --port {port} --no-open')
    expect(p.settings.startupCwd).toBe('D:\\Notes')
    expect(p.installAndConfigure).not.toHaveBeenCalled()
    expect(p.saveData).toHaveBeenCalledTimes(1)
    expect(p.reconfigureService).toHaveBeenCalledTimes(1)
    expect(mockState.candidates[0]).toBe('D:\\custom-install-dir')
  })
})

describe('v3.3.10 默认启动命令优先级与安装状态', () => {
  it('已有自定义启动命令原样优先，不被 PATH 覆盖', () => {
    mockState.pathCli = 'dsh web --port {port} --no-open'
    const p = makePlugin({ startupCommand: 'my-custom-dsh web --port {port}' })
    p.buildService()
    expect(p.service.opts.startupCommand).toBe('my-custom-dsh web --port {port}')
  })

  it('PATH 的 dsh 优先于源码仓库', () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    mockState.pathCli = 'dsh web --port {port} --no-open'
    const p = makePlugin()
    p.buildService()
    expect(p.service.opts.startupCommand).toBe('dsh web --port {port} --no-open')
  })

  it('已有源码仓库时走 pnpm', () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    mockState.pathCli = ''
    const p = makePlugin()
    p.buildService()
    expect(p.service.opts.startupCommand).toBe('pnpm dsh web --port {port}')
  })

  it('v3.3.10 已撤回桌面版自动探测/复用：无 PATH 且无仓库时回退 pnpm，不再承认桌面版目录', () => {
    mockState.repoDir = null
    mockState.pathCli = ''
    const p = makePlugin({ installDir: 'C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness' })
    p.buildService()
    expect(p.service.opts.startupCommand).toBe('pnpm dsh web --port {port}')
    expect(p.isDshInstalled()).toBe(false)
  })
})

describe('v3.4.0 外部 DSH 模式守卫', () => {
  it('外部模式下 isDshInstalled 为真、版本未知，一键配置被阻止并返回可读原因', async () => {
    const p = makePlugin({ connectionMode: 'external' })
    p.installAndConfigure = vi.fn()
    expect(p.isDshInstalled()).toBe(true)
    await expect(p.getDshVersionInfo()).resolves.toEqual({
      version: t('up.unknown'),
      source: 'none',
      verified: false,
    })
    const result = await p.installWithPathPrompt()
    expect(result).toEqual({ status: 'failed', message: t('notice.externalNoManage') })
    expect(p.installAndConfigure).not.toHaveBeenCalled()
  })
})

describe('v3.4.1 当前实例作用域', () => {
  it('维护停服只调用当前实例 restartManaged，不再 killAll；端口被外部占用时拒绝', async () => {
    const p = makePlugin({ connectionMode: 'managed' })
    p.killAllDshProcesses = vi.fn()
    p.service = { restartManaged: vi.fn(async () => 'external') }
    await expect(p.stopDshForMaintenance()).rejects.toThrow(t('maintenance.notManaged'))
    expect(p.killAllDshProcesses).not.toHaveBeenCalled()

    p.service = { restartManaged: vi.fn(async () => 'ok'), dispose: vi.fn() }
    p.buildService = vi.fn()
    p.resetAuthState = vi.fn()
    await p.stopDshForMaintenance()
    expect(p.service.restartManaged).toHaveBeenCalledTimes(1)
    expect(p.service.dispose).toHaveBeenCalledTimes(1)
    expect(p.buildService).toHaveBeenCalledTimes(1)
    expect(p.killAllDshProcesses).not.toHaveBeenCalled()
  })

  it('外部模式维护直接拒绝，updateGlobalCli 也返回可读失败', async () => {
    const p = makePlugin({ connectionMode: 'external' })
    p.service = { restartManaged: vi.fn() }
    await expect(p.stopDshForMaintenance()).rejects.toThrow(t('notice.externalNoManage'))
    expect(p.service.restartManaged).not.toHaveBeenCalled()
    await expect(p.updateGlobalCli('0.3.0')).resolves.toEqual({ ok: false, message: t('notice.externalNoManage') })
  })

  it('describeCurrentConnection 显示外部模式、实际端点、运行状态与 Profile', async () => {
    const p = makePlugin({ connectionMode: 'external', serviceHost: '192.0.2.10', port: 3456 })
    p.service = { probe: vi.fn(async () => true) }
    const text = await p.describeCurrentConnection()
    expect(text).toContain(t('settings.connection.summary.external'))
    expect(text).toContain('192.0.2.10:3456')
    expect(text).toContain(t('settings.connection.summary.online'))
    expect(text).toContain('Profile web')
  })

  it('从托管切换到外部 DSH 前先停止当前受管实例；外部→托管不调用停服', async () => {
    const p = makePlugin({ connectionMode: 'managed' })
    p.service = { restartManaged: vi.fn(async () => 'ok') }
    p.reconfigureService = vi.fn()
    p.resetAuthState = vi.fn()
    p.refreshView = vi.fn(async () => undefined)
    p.saveSettings = vi.fn(async () => undefined)
    await p.applyConnectionModeChange('external')
    expect(p.service.restartManaged).toHaveBeenCalledTimes(1)
    expect(p.settings.connectionMode).toBe('external')
    expect(p.reconfigureService).toHaveBeenCalledTimes(1)

    p.service = { restartManaged: vi.fn(async () => 'ok') }
    await p.applyConnectionModeChange('managed')
    expect(p.service.restartManaged).not.toHaveBeenCalled()
    expect(p.settings.connectionMode).toBe('managed')
  })
})

describe('v3.4.2 自动更新/卸载的自动备份', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8')

  it('卸载重装不再在内层重复自动备份（避免轮换掉重装要用的全量备份）', () => {
    expect(src).toContain('skipBackup?: boolean')
    expect(src).toContain('opts?.skipBackup !== true && !(await this.backupBeforeUpgrade())')
    expect(src).toContain('forceCli: true, skipBackup: true')
  })

  it('回退到适配版本前也会先自动备份（覆盖上一份自动备份）', () => {
    const start = src.indexOf('async fallbackToAdaptedDsh')
    const end = src.indexOf('private reloadSelf')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(src.slice(start, end)).toContain('await this.backupBeforeUpgrade()')
  })
})
