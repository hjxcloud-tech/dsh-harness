import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockState = vi.hoisted(() => ({ repoDir: null as string | null, pathCli: '' }))

vi.mock('../src/detector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/detector')>()
  return { ...actual, locateDshRepoDir: () => mockState.repoDir }
})

vi.mock('../src/service-manager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/service-manager')>()
  return { ...actual, detectStartupCommand: () => mockState.pathCli }
})

import DshHarnessPlugin from '../src/main'
import { DEFAULT_SETTINGS, type DshPluginSettings } from '../src/settings'
import { bundledDshStartupCommand } from '../src/desktop-dsh'
import { t } from '../src/i18n'

function makePlugin(overrides: Partial<DshPluginSettings> = {}): any {
  const p: any = Object.create(DshHarnessPlugin.prototype)
  p.app = { vault: { adapter: { getBasePath: () => 'D:\\Notes' } } }
  p.settings = { ...DEFAULT_SETTINGS, ...overrides }
  p.nodeRuntime = null
  p.saveData = vi.fn(async () => undefined)
  p.vaultRoot = () => 'D:\\Notes'
  p.diagDirs = () => []
  p.dshHomeDir = () => join(tmpdir(), 'dsh-attempt-unit-home')
  p.reconfigureService = vi.fn()
  return p
}

function makeDesktopRoot(): { root: string; cli: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-attempt-'))
  const bin = join(root, 'resources', 'runtime', 'cli', 'bin')
  mkdirSync(bin, { recursive: true })
  const cli = join(bin, 'dsh.cmd')
  writeFileSync(cli, '@echo off\r\n')
  return { root, cli }
}

describe('v3.3.9 一键配置结果协议与桌面版复用', () => {
  it.skipIf(process.platform !== 'win32')('未检测到仓库、桌面版自带 CLI 存在：直接复用并返回 reused，不调用安装器', async () => {
    const { root, cli } = makeDesktopRoot()
    try {
      mockState.repoDir = null
      mockState.pathCli = ''
      const p = makePlugin({ installDir: root, startupCwd: '' })
      p.installAndConfigure = vi.fn()

      const result = await p.installWithPathPrompt()

      expect(result.status).toBe('reused')
      expect(result.message).toBe(t('notice.desktopCliReused', { path: cli }))
      expect(p.settings.startupCommand).toBe(bundledDshStartupCommand(cli, 'web'))
      expect(p.settings.startupCwd).toBe('D:\\Notes')
      expect(p.installAndConfigure).not.toHaveBeenCalled()
      expect(p.saveData).toHaveBeenCalledTimes(1)
      expect(p.reconfigureService).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('已检测到仓库：安装失败原因原样映射为 failed，不再只剩布尔值', async () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    mockState.pathCli = ''
    const p = makePlugin()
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
  })

  it('已检测到仓库：安装成功映射为 installed', async () => {
    mockState.repoDir = 'D:\\fake-dsh-repo'
    mockState.pathCli = ''
    const p = makePlugin()
    p.installAndConfigure = vi.fn(async () => ({ ok: true, message: '安装完成' }))

    await expect(p.installWithPathPrompt()).resolves.toEqual({ status: 'installed', message: '安装完成' })
  })
})

describe('v3.3.9 默认启动命令优先级与安装状态', () => {
  it('已有自定义启动命令原样优先，不被桌面版或 PATH 覆盖', () => {
    const { root } = makeDesktopRoot()
    try {
      mockState.repoDir = 'D:\\fake-dsh-repo'
      mockState.pathCli = 'dsh web --port {port} --no-open'
      const p = makePlugin({ installDir: root, startupCommand: 'my-custom-dsh web --port {port}' })
      p.buildService()
      expect(p.service.opts.startupCommand).toBe('my-custom-dsh web --port {port}')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('PATH 的 dsh 优先于源码仓库与桌面版', () => {
    const { root } = makeDesktopRoot()
    try {
      mockState.repoDir = 'D:\\fake-dsh-repo'
      mockState.pathCli = 'dsh web --port {port} --no-open'
      const p = makePlugin({ installDir: root })
      p.buildService()
      expect(p.service.opts.startupCommand).toBe('dsh web --port {port} --no-open')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('已有源码仓库时仍走 pnpm，不被桌面版抢占', () => {
    const { root } = makeDesktopRoot()
    try {
      mockState.repoDir = 'D:\\fake-dsh-repo'
      mockState.pathCli = ''
      const p = makePlugin({ installDir: root })
      p.buildService()
      expect(p.service.opts.startupCommand).toBe('pnpm dsh web --port {port}')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('PATH 与仓库均无时，自动兜底复用桌面版自带 CLI；isDshInstalled 也承认它', () => {
    const { root, cli } = makeDesktopRoot()
    try {
      mockState.repoDir = null
      mockState.pathCli = ''
      const p = makePlugin({ installDir: root })
      p.buildService()
      expect(p.service.opts.startupCommand).toBe(bundledDshStartupCommand(cli, 'web'))
      expect(p.isDshInstalled()).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
