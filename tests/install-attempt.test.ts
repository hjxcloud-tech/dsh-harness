import { beforeEach, describe, expect, it, vi } from 'vitest'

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
