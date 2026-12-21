import { describe, expect, it, vi } from 'vitest'
import DshHarnessPlugin from '../src/main'
import { DEFAULT_SETTINGS } from '../src/settings'

function makeSettingsPlugin(loadData: () => Promise<unknown>, saveData: (data: unknown) => Promise<void>): any {
  const p: any = Object.create(DshHarnessPlugin.prototype)
  p.loadData = vi.fn(loadData)
  p.saveData = vi.fn(saveData)
  return p
}

describe('v3.3.9 首次安装设置加载（无 data.json）', () => {
  for (const [label, value] of [['null', null], ['undefined', undefined]] as const) {
    it(`loadData() 返回 ${label} 时不抛错，加载默认设置并落盘迁移标记`, async () => {
      const saveData = vi.fn(async (_data: unknown) => {})
      const p = makeSettingsPlugin(async () => value, saveData)

      await expect(p.loadSettings()).resolves.toBeUndefined()

      expect(p.settings).toEqual(DEFAULT_SETTINGS)
      expect(p.settings.activeFileContext).toBe(false)
      expect(p.settings.activeFileContextMigratedOff).toBe(true)
      expect(saveData).toHaveBeenCalledTimes(1)
      expect(saveData.mock.calls[0][0]).toMatchObject({
        activeFileContext: false,
        activeFileContextMigratedOff: true,
      })
    })
  }

  it('已有迁移标记且用户重新开启：再次加载仍尊重开启状态', async () => {
    const saveData = vi.fn(async (_data: unknown) => {})
    const p = makeSettingsPlugin(
      async () => ({ activeFileContext: true, activeFileContextMigratedOff: true }),
      saveData,
    )

    await p.loadSettings()

    expect(p.settings.activeFileContext).toBe(true)
    expect(p.settings.activeFileContextMigratedOff).toBe(true)
    expect(saveData).not.toHaveBeenCalled()
  })

  it('v3.3.10：旧 bridgeToObsidian 拆成新字段并删除旧字段；旧 off 同时关掉打开链接', async () => {
    const p = makeSettingsPlugin(
      async () => ({
        bridgeToObsidian: 'off',
        activeFileContextMigratedOff: true,
      }),
      vi.fn(async (_data: unknown) => {}),
    )
    await p.loadSettings()
    expect(p.settings.selectionSendMode).toBe('off')
    expect(p.settings.openLinksInObsidian).toBe(false)
    expect('bridgeToObsidian' in p.settings).toBe(false)
  })

  it('v3.3.10：旧 auto 迁移为 auto + 打开链接；已有新字段时优先新字段', async () => {
    const p = makeSettingsPlugin(
      async () => ({
        bridgeToObsidian: 'auto',
        activeFileContextMigratedOff: true,
      }),
      vi.fn(async (_data: unknown) => {}),
    )
    await p.loadSettings()
    expect(p.settings.selectionSendMode).toBe('auto')
    expect(p.settings.openLinksInObsidian).toBe(true)

    const q = makeSettingsPlugin(
      async () => ({
        bridgeToObsidian: 'off',
        selectionSendMode: 'rightClick',
        openLinksInObsidian: true,
        activeFileContextMigratedOff: true,
      }),
      vi.fn(async (_data: unknown) => {}),
    )
    await q.loadSettings()
    expect(q.settings.selectionSendMode).toBe('rightClick')
    expect(q.settings.openLinksInObsidian).toBe(true)
  })
})
