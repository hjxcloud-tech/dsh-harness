import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const readSrc = (name: string): string => readFileSync(join(process.cwd(), 'src', name), 'utf8')

describe('v3.3.4 自动关联当前笔记默认关闭', () => {
  it('默认设置为关闭，并带一次性迁移标记', () => {
    const settings = readSrc('settings.ts')
    expect(settings).toMatch(/activeFileContext:\s*false/)
    expect(settings).toContain('activeFileContextMigratedOff: true')
  })

  it('旧版 data.json 无迁移标记时，首次加载强制关闭一次并落盘标记；之后尊重用户选择', () => {
    const main = readSrc('main.ts')
    expect(main).toContain('needsActiveFileDefaultOff')
    expect(main).toContain('data.activeFileContextMigratedOff !== true')
    expect(main).toContain('this.settings.activeFileContext = false')
    expect(main).toContain('this.settings.activeFileContextMigratedOff = true')
    expect(main).not.toContain('this.settings.activeFileContext = this.settings.activeFileContext !== false')
  })
})
