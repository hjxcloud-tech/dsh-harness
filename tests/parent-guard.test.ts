import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendGuardRequire,
  ensureGuardScript,
  guardScriptPath,
  PARENT_GUARD_SOURCE,
  ParentGuard,
} from '../src/parent-guard'

const tempDirs: string[] = []
const children: ChildProcess[] = []

function makeTempDir(prefix = 'dsh guard test '): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function track<T extends ChildProcess>(child: T): T {
  children.push(child)
  return child
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 6000, stepMs = 40): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return true
    await sleep(stepMs)
  }
  return check()
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    try {
      if (child.exitCode === null) child.kill()
    } catch {
      // 已退出
    }
  }
  await sleep(60)
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows 上刚退出的进程可能短暂占用文件；测试临时目录留给系统清理
    }
  }
})

function spawnDummyParent(): ChildProcess {
  return track(spawn(process.execPath, ['-e', 'setInterval(function () {}, 60000)'], { stdio: 'ignore', windowsHide: true }))
}

/**
 * 构造仿 DSH 入口：<temp>/@deepseek-ai/dsh/lib/bin.js。临时目录名带空格，同时验证 NODE_OPTIONS 引号。
 * 入口脚本把启动时的 DSH_HOME 写入 FAKE_OUT；收到 SIGTERM 时写 sigterm 并退出 0。
 */
function makeFakeDshEntry(baseDir: string): string {
  const libDir = join(baseDir, '@deepseek-ai', 'dsh', 'lib')
  mkdirSync(libDir, { recursive: true })
  const entry = join(libDir, 'bin.js')
  writeFileSync(
    entry,
    [
      "const fs = require('node:fs')",
      "fs.appendFileSync(process.env.FAKE_OUT, 'boot ' + process.pid + ' dsh_home=' + String(process.env.DSH_HOME || '') + '\\n')",
      "process.on('SIGTERM', function () {",
      "  fs.appendFileSync(process.env.FAKE_OUT, 'sigterm ' + process.pid + '\\n')",
      '  setTimeout(function () { process.exit(0) }, 30)',
      '})',
      'setInterval(function () {}, 60000)',
    ].join('\n'),
    'utf8',
  )
  return entry
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

describe('parent-guard 纯函数与守护源码', () => {
  it('守护脚本是合法 JS，且只在 DSH 入口与有效 PID 下启用', () => {
    expect(() => new Function(PARENT_GUARD_SOURCE)).not.toThrow()
    expect(PARENT_GUARD_SOURCE).toContain("process.listenerCount('SIGTERM')")
    expect(PARENT_GUARD_SOURCE).toContain("process.emit('SIGTERM', 'SIGTERM')")
    expect(PARENT_GUARD_SOURCE).toContain('DSH_OBSIDIAN_GUARD_STATE')
    // 源码里的转义必须保持为“匹配单个反斜杠”的正则（String.raw 不可被误改）
    expect(PARENT_GUARD_SOURCE).toContain("replace(/\\\\/g, '/')")
  })

  it('守护脚本内容寻址落盘：路径稳定、内容一致、可复用', () => {
    const dir = makeTempDir()
    const path = guardScriptPath(dir)
    const script = ensureGuardScript(dir)
    expect(script).toBe(path)
    expect(path.startsWith(dir)).toBe(true)
    expect(path.endsWith('.cjs')).toBe(true)
    expect(read(path)).toBe(PARENT_GUARD_SOURCE)
    expect(ensureGuardScript(dir)).toBe(path)
  })

  it('appendGuardRequire 保留原 NODE_OPTIONS、正斜杠+双引号、去重', () => {
    const script = 'C:\\Users\\Some Name\\AppData\\Local\\Temp\\dsh-obsidian-parent-guard-abc.cjs'
    const clause = '--require "C:/Users/Some Name/AppData/Local/Temp/dsh-obsidian-parent-guard-abc.cjs"'
    expect(appendGuardRequire(undefined, script)).toBe(clause)
    expect(appendGuardRequire('', script)).toBe(clause)
    expect(appendGuardRequire('--no-warnings --max-old-space-size=4096', script)).toBe(
      `--no-warnings --max-old-space-size=4096 ${clause}`,
    )
    const once = appendGuardRequire('--no-warnings', script)
    expect(appendGuardRequire(once, script)).toBe(once)
  })

  it('ParentGuard.applyEnv 不修改入参、保留 DSH_HOME 与用户 NODE_OPTIONS、状态文件随模式改写', () => {
    const dir = makeTempDir()
    const guard = new ParentGuard(4321, 'watch', { baseDir: dir })
    const base: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      NODE_OPTIONS: '--no-warnings',
      DSH_HOME: 'D:/独立 home',
      DSH_NODE_EXECUTABLE: 'D:/node/node.exe',
    }
    const env = guard.applyEnv(base)
    expect(env).not.toBe(base)
    expect(base.NODE_OPTIONS).toBe('--no-warnings')
    expect(base.DSH_OBSIDIAN_GUARD_PID).toBeUndefined()
    expect(env.PATH).toBe('/usr/bin')
    expect(env.DSH_HOME).toBe('D:/独立 home')
    expect(env.DSH_NODE_EXECUTABLE).toBe('D:/node/node.exe')
    expect(env.DSH_OBSIDIAN_GUARD_PID).toBe('4321')
    expect(env.DSH_OBSIDIAN_GUARD_MODE).toBe('watch')
    expect(env.DSH_OBSIDIAN_GUARD_STATE).toBe(guard.stateFile)
    expect(env.DSH_OBSIDIAN_GUARD_LOG).toBe(guard.logFile)
    expect(env.NODE_OPTIONS).toContain('--no-warnings --require "')
    expect(env.NODE_OPTIONS).toContain(guard.scriptFile.replace(/\\/g, '/'))
    expect(env.NODE_OPTIONS?.split('--require').length).toBe(2)
    expect(read(guard.stateFile)).toBe('watch')

    guard.setMode('detach')
    expect(guard.mode).toBe('detach')
    expect(read(guard.stateFile)).toBe('detach')
    const env2 = guard.applyEnv(base)
    expect(env2.DSH_OBSIDIAN_GUARD_MODE).toBe('detach')
    expect(env2.NODE_OPTIONS?.split('--require').length).toBe(2)

    guard.clearState()
    expect(existsSync(guard.stateFile)).toBe(false)
  })

  it('非法 PID 拒绝创建守护', () => {
    expect(() => new ParentGuard(0, 'watch')).toThrow('invalid watch parent pid')
    expect(() => new ParentGuard(-1, 'watch')).toThrow('invalid watch parent pid')
  })
})

describe('parent-guard 真实 Node 子进程行为（路径含空格）', () => {
  it('watch：宿主退出后向仿 DSH 入口派发 SIGTERM，子进程退出 0，DSH_HOME 保留', async () => {
    const dir = makeTempDir('dsh guard watch ')
    const out = join(dir, 'fake-out.txt')
    const entry = makeFakeDshEntry(dir)
    const parent = spawnDummyParent()
    const guard = new ParentGuard(parent.pid as number, 'watch', { baseDir: dir })
    const env = guard.applyEnv({
      ...process.env,
      DSH_HOME: join(dir, 'custom home'),
      FAKE_OUT: out,
      DSH_OBSIDIAN_GUARD_INTERVAL_MS: '60',
    })
    const child = track(spawn(process.execPath, [entry], { env, stdio: 'ignore', windowsHide: true }))
    expect(await waitFor(() => read(guard.logFile).includes('armed') && read(out).includes('boot '))).toBe(true)
    expect(read(out)).toContain('dsh_home=' + join(dir, 'custom home'))
    expect(read(guard.logFile)).toContain('mode=watch')
    expect(child.exitCode).toBeNull()

    parent.kill()
    expect(await waitFor(() => child.exitCode !== null, 8000)).toBe(true)
    expect(child.exitCode).toBe(0)
    expect(read(out)).toContain('sigterm ' + String(child.pid))
    const log = read(guard.logFile)
    expect(log).toContain('parent-exit-detected')
    expect(log).toContain('emit-SIGTERM listeners=1')
    expect(log).toContain('exit code=0')
  })

  it('detach：宿主退出不退出；运行中切到 watch 后同一进程随宿主退出', async () => {
    const dir = makeTempDir('dsh guard detach ')
    const out = join(dir, 'fake-out.txt')
    const entry = makeFakeDshEntry(dir)
    const parent = spawnDummyParent()
    const guard = new ParentGuard(parent.pid as number, 'detach', { baseDir: dir })
    const env = guard.applyEnv({
      ...process.env,
      FAKE_OUT: out,
      DSH_OBSIDIAN_GUARD_INTERVAL_MS: '60',
    })
    const child = track(spawn(process.execPath, [entry], { env, stdio: 'ignore', windowsHide: true }))
    expect(await waitFor(() => read(guard.logFile).includes('armed') && read(out).includes('boot '))).toBe(true)

    parent.kill()
    await sleep(350)
    expect(child.exitCode).toBeNull()
    expect(read(out)).not.toContain('sigterm')
    expect(read(guard.logFile)).not.toContain('parent-exit-detected')

    // 对应设置页把「进程独立常驻」从开切到关：状态文件改写后守护下一轮生效
    guard.setMode('watch')
    expect(await waitFor(() => child.exitCode !== null, 8000)).toBe(true)
    expect(child.exitCode).toBe(0)
    expect(read(out)).toContain('sigterm ' + String(child.pid))
    expect(read(guard.logFile)).toContain('parent-exit-detected')
  })

  it('watch → detach：宿主退出前切回常驻后不再触发退出', async () => {
    const dir = makeTempDir('dsh guard reattach ')
    const out = join(dir, 'fake-out.txt')
    const entry = makeFakeDshEntry(dir)
    const parent = spawnDummyParent()
    const guard = new ParentGuard(parent.pid as number, 'watch', { baseDir: dir })
    const env = guard.applyEnv({
      ...process.env,
      FAKE_OUT: out,
      DSH_OBSIDIAN_GUARD_INTERVAL_MS: '60',
    })
    const child = track(spawn(process.execPath, [entry], { env, stdio: 'ignore', windowsHide: true }))
    expect(await waitFor(() => read(guard.logFile).includes('armed') && read(out).includes('boot '))).toBe(true)
    guard.setMode('detach')
    await sleep(120)
    parent.kill()
    await sleep(350)
    expect(child.exitCode).toBeNull()
    expect(read(out)).not.toContain('sigterm')
  })

  it('非 DSH 入口不启用守护：同样携带环境变量，宿主退出后子进程不受影响', async () => {
    const dir = makeTempDir('dsh guard plain ')
    const entry = join(dir, 'plain.js')
    writeFileSync(entry, 'setInterval(function () {}, 60000)', 'utf8')
    const parent = spawnDummyParent()
    const guard = new ParentGuard(parent.pid as number, 'watch', { baseDir: dir })
    const env = guard.applyEnv({ ...process.env, DSH_OBSIDIAN_GUARD_INTERVAL_MS: '60' })
    const child = track(spawn(process.execPath, [entry], { env, stdio: 'ignore', windowsHide: true }))
    await sleep(300)
    expect(child.exitCode).toBeNull()
    parent.kill()
    await sleep(400)
    expect(child.exitCode).toBeNull()
    expect(read(guard.logFile)).not.toContain('armed')
  })
})
