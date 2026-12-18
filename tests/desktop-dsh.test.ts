import { describe, expect, it } from 'vitest'
import { win32 } from 'node:path'
import {
  bundledDshCliAtRoot,
  bundledDshStartupCommand,
  defaultWindowsDesktopDshRoots,
  locateBundledDshCli,
} from '../src/desktop-dsh'

const CLI_REL = ['resources', 'runtime', 'cli', 'bin', 'dsh.cmd']
const cliIn = (root: string): string => win32.join(root, ...CLI_REL)

describe('v3.3.9 Windows 桌面版自带 CLI 识别', () => {
  const localRoot = 'C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness'
  const cli = cliIn(localRoot)

  it('Windows 命中固定的 resources\\runtime\\cli\\bin\\dsh.cmd，并返回完整路径', () => {
    const seen: string[] = []
    expect(
      bundledDshCliAtRoot(localRoot, 'win32', (path) => {
        seen.push(path)
        return path === cli
      }),
    ).toBe(cli)
    expect(seen).toEqual([cli])
  })

  it('文件不存在、根目录为空、非 Windows 均不命中', () => {
    expect(bundledDshCliAtRoot(localRoot, 'win32', () => false)).toBeNull()
    expect(bundledDshCliAtRoot('', 'win32', () => true)).toBeNull()
    expect(bundledDshCliAtRoot('   ', 'win32', () => true)).toBeNull()
    expect(bundledDshCliAtRoot(localRoot, 'darwin', () => true)).toBeNull()
    expect(bundledDshCliAtRoot(localRoot, 'linux', () => true)).toBeNull()
  })

  it('默认根从环境变量生成并去重，不按目录名单独认定', () => {
    const roots = defaultWindowsDesktopDshRoots({
      LOCALAPPDATA: 'C:\\Users\\Yang\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    })
    expect(roots).toEqual([
      'C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness',
      'C:\\Program Files\\DeepSeek Harness',
      'C:\\Program Files (x86)\\DeepSeek Harness',
    ])
    expect(defaultWindowsDesktopDshRoots({})).toEqual([])
    // 仅存在同名目录、没有目标 dsh.cmd：不命中。
    expect(
      locateBundledDshCli({ platform: 'win32', extraRoots: [localRoot], env: {}, exists: () => false }),
    ).toBeNull()
  })

  it('extraRoots 优先于标准安装根；标准根命中时也返回', () => {
    const customRoot = 'D:\\Apps\\DeepSeek Harness'
    const customCli = cliIn(customRoot)
    const env = { LOCALAPPDATA: 'C:\\Users\\Yang\\AppData\\Local' }
    const exists = (path: string): boolean => path === cli || path === customCli

    expect(locateBundledDshCli({ platform: 'win32', env, extraRoots: [customRoot], exists })).toBe(customCli)
    expect(locateBundledDshCli({ platform: 'win32', env, extraRoots: ['D:\\NoSuchRoot'], exists })).toBe(cli)
    expect(locateBundledDshCli({ platform: 'darwin', extraRoots: [customRoot], exists })).toBeNull()
  })
})

describe('v3.3.9 桌面版自带 CLI 启动命令', () => {
  const cli = 'C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'

  it('web profile 使用带引号的绝对路径并带 --no-open', () => {
    expect(bundledDshStartupCommand(cli)).toBe(`"${cli}" web --port {port} --no-open`)
  })

  it('非 web profile 使用主程序 --profile 形态并带 --no-open', () => {
    expect(bundledDshStartupCommand(cli, 'research')).toBe(`"${cli}" --profile research --port {port} --no-open`)
    expect(bundledDshStartupCommand(cli, '')).toBe(`"${cli}" web --port {port} --no-open`)
  })
})
