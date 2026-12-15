import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { defaultDshHome, expandDshHomePath, isCustomDshHome, resolveDshHome, shortenHomePath } from '../src/dsh-home'

const HOME = 'C:\\Users\\tester'

describe('dsh-home（独立 DSH_HOME 解析）', () => {
  it('默认 ~/.dsh', () => {
    expect(defaultDshHome(HOME)).toBe(join(HOME, '.dsh'))
    expect(resolveDshHome('', {}, HOME)).toBe(join(HOME, '.dsh'))
    expect(resolveDshHome('   ', { DSH_HOME: '   ' }, HOME)).toBe(join(HOME, '.dsh'))
  })

  it('用户显式设置优先于环境变量，环境变量优先于默认', () => {
    expect(resolveDshHome('D:\\isolated', { DSH_HOME: 'D:\\env' }, HOME)).toBe('D:\\isolated')
    expect(resolveDshHome('', { DSH_HOME: 'D:\\env' }, HOME)).toBe('D:\\env')
    // 用户显式设置成 ~/.dsh 时，不被环境变量带偏
    expect(resolveDshHome('~/.dsh', { DSH_HOME: 'D:\\env' }, HOME)).toBe(join(HOME, '.dsh'))
  })

  it('展开 ~ 与相对路径（相对用户主目录），绝对路径归一化', () => {
    expect(expandDshHomePath('~', HOME)).toBe(HOME)
    expect(expandDshHomePath('~/dsh-data', HOME)).toBe(join(HOME, 'dsh-data'))
    expect(expandDshHomePath('~\\dsh-data', HOME)).toBe(join(HOME, 'dsh-data'))
    expect(expandDshHomePath('dsh-data', HOME)).toBe(join(HOME, 'dsh-data'))
    expect(expandDshHomePath('  D:\\data  ', HOME)).toBe('D:\\data')
    expect(expandDshHomePath('', HOME)).toBe('')
  })

  it('isCustomDshHome：空/同名 ~/.dsh 不算独立；其它目录算', () => {
    expect(isCustomDshHome('', HOME)).toBe(false)
    expect(isCustomDshHome('~/.dsh', HOME)).toBe(false)
    expect(isCustomDshHome(join(HOME, '.dsh'), HOME)).toBe(false)
    expect(isCustomDshHome('~/.dsh-obsidian', HOME)).toBe(true)
    expect(isCustomDshHome('D:\\dsh-other', HOME)).toBe(true)
  })

  it('shortenHomePath：仅做展示缩写', () => {
    expect(shortenHomePath(join(HOME, '.dsh'), HOME)).toBe('~/.dsh')
    expect(shortenHomePath(join(HOME, '.dsh-obsidian', 'profiles'), HOME)).toBe('~/.dsh-obsidian/profiles')
    expect(shortenHomePath('D:\\other\\home', HOME)).toBe('D:\\other\\home')
    expect(shortenHomePath(HOME, HOME)).toBe('~')
    expect(shortenHomePath('', HOME)).toBe('')
  })
})
