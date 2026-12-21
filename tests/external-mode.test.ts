import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { DshServiceManager } from '../src/service-manager'
import { testEndpoint } from '../src/service-endpoint'
import { t } from '../src/i18n'

vi.stubGlobal('window', globalThis)

function fakeChild(): any {
  const ee = new EventEmitter() as any
  ee.kill = vi.fn(() => {
    ee.emit('exit', 0)
    return true
  })
  return ee
}

function deps(probe: () => Promise<boolean>) {
  return {
    probe: vi.fn(probe),
    spawnProcess: vi.fn(() => fakeChild()),
    acquirePort: vi.fn(async () => 'free' as const),
    killManaged: vi.fn(async () => 0),
    prepareEnv: vi.fn(async () => ''),
  }
}

const baseOpts = {
  endpoint: testEndpoint(3080),
  startupCommand: 'dsh web --port {port}',
  startupCwd: '/vault',
  autoStart: true,
  detached: false,
  pollIntervalMs: 5,
  readyTimeoutMs: 40,
}

describe('DshServiceManager external 模式（v3.4.0）', () => {
  it('外部实例未运行：即使 autoStart=true 也不 spawn / 不清端口，返回可读失败', async () => {
    const d = deps(async () => false)
    const m = new DshServiceManager({ ...baseOpts, external: true }, d)
    const state = await m.ensureOnline(true)
    expect(state).toEqual({ kind: 'failed', message: t('svc.externalOffline', { addr: 'http://127.0.0.1:3080', port: 3080 }) })
    expect(d.spawnProcess).not.toHaveBeenCalled()
    expect(d.acquirePort).not.toHaveBeenCalled()
  })

  it('外部实例在线：getLaunchUrl 返回外部带 token 链接', async () => {
    const d = deps(async () => true)
    const url = 'http://127.0.0.1:3080/?token=external-token'
    const m = new DshServiceManager({ ...baseOpts, external: true, externalLaunchUrl: url }, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(m.getLaunchUrl()).toBe(url)
  })

  it('外部模式 restartManaged 只探测，不调用 killManaged', async () => {
    const d = deps(async () => true)
    const m = new DshServiceManager({ ...baseOpts, external: true }, d)
    await expect(m.restartManaged()).resolves.toBe('external')
    expect(d.killManaged).not.toHaveBeenCalled()
    expect(d.spawnProcess).not.toHaveBeenCalled()
  })

  it('外部 token URL 的端口与当前端点不一致时不回退使用旧 token', () => {
    const d = deps(async () => true)
    const m = new DshServiceManager(
      {
        ...baseOpts,
        endpoint: testEndpoint(61234),
        external: true,
        externalLaunchUrl: 'http://127.0.0.1:61235/?token=from-another-instance',
      },
      d,
    )
    expect(m.getLaunchUrl()).toBe('')
  })
})
