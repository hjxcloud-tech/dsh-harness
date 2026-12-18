import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { execFile as execFileImpl } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ancestorChain,
  applyNoOpenAdaptive,
  DSH_CMD_RE,
  DshServiceManager,
  describeSpawnError,
  detectStartupCommand,
  ensureProfile,
  filterDshProcesses,
  launchLogFile,
  managedPidsForPort,
  parseLaunchUrl,
  parseNetstatListeners,
  pendingLaunchLog,
  pickErrorLine,
  portOwnerVerdict,
  probeBridgeInjected,
  probeEmbedAdmission,
  probePanelNeedsAuth,
  BRIDGE_PAGE_MARKER,
  profileStartupCommand,
  readManagedProcs,
  registerManagedProc,
  renderCommand,
  repoStartupTail,
  tokenizeCommand,
  unregisterManagedProc,
  winCmdRunLine,
  type DshSpawnDeps,
  type EmbedAdmission,
  type ProcRow,
} from '../src/service-manager'
import { testEndpoint, type EndpointRequest, type EndpointResponse, type ServiceEndpoint } from '../src/service-endpoint'
import { RESERVED_PROFILES } from '../src/profile'

// service-manager 使用 window.setTimeout（Obsidian popout 兼容要求），Node 测试环境补 window 全局
vi.stubGlobal('window', globalThis)

function fakeChild() {
  const ee = new EventEmitter() as any
  ee.kill = vi.fn(() => { ee.emit('exit', 0); return true })
  return ee
}

function deps(overrides: Partial<DshSpawnDeps> = {}): DshSpawnDeps {
  return {
    probe: vi.fn(async () => true),
    spawnProcess: vi.fn(() => fakeChild()),
    // 关键：v2.6.0 起端口相关依赖必须 mock——真实实现会 netstat/powershell/taskkill，
    // 在测试里执行既不稳定（worker 崩溃）又会误杀真实运行的 DSH
    acquirePort: vi.fn(async () => 'free' as const),
    killManaged: vi.fn(async () => 0),
    // v2.8.11：登录 shell PATH 捕获必须 mock——真实实现会起一个登录 shell（POSIX 上 0.2–5s）
    prepareEnv: vi.fn(async () => ''),
    ...overrides,
  }
}

const baseOpts = {
  endpoint: testEndpoint(3080),
  startupCommand: 'dsh web --port {port}',
  startupCwd: '/vault',
  autoStart: true,
  detached: false,
  pollIntervalMs: 5,
  readyTimeoutMs: 100,
}

/** v2.9.0：按端口换端点的构造辅助（其余选项沿用 baseOpts）。 */
function optsFor(port: number, extra: Record<string, unknown> = {}) {
  return { ...baseOpts, endpoint: testEndpoint(port), ...extra }
}

describe('renderCommand / tokenizeCommand（v2.9.0：引号感知分词）', () => {
  it('展开 {port} 占位并拆分命令与参数', () => {
    expect(renderCommand('dsh web --port {port}', 3080)).toEqual({
      command: 'dsh',
      args: ['web', '--port', '3080'],
    })
  })
  it('处理多空格与首尾空白', () => {
    expect(renderCommand('  pnpm   dsh web  ', 8080)).toEqual({
      command: 'pnpm',
      args: ['dsh', 'web'],
    })
  })
  it('无引号命令：tokenizeCommand 与旧 split(/\\s+/) 逐字一致（历史行为不变）', () => {
    for (const line of ['dsh web --port 3080', '  pnpm   dsh web  ', 'a\tb  c', 'solo']) {
      expect(tokenizeCommand(line)).toEqual(line.trim().split(/\s+/))
    }
  })
  it('引号段整体算一段、\\" 转义、反斜杠原样保留、空行 → 空数组', () => {
    expect(tokenizeCommand('dsh web --tls-cert "C:\\my certs\\ca.pem" --tls-key "k.pem"')).toEqual([
      'dsh', 'web', '--tls-cert', 'C:\\my certs\\ca.pem', '--tls-key', 'k.pem',
    ])
    expect(tokenizeCommand('a "b \\"c\\" d" e')).toEqual(['a', 'b "c" d', 'e'])
    expect(tokenizeCommand('C:\\certs\\ca.pem')).toEqual(['C:\\certs\\ca.pem'])
    expect(tokenizeCommand('   ')).toEqual([])
    expect(tokenizeCommand('')).toEqual([])
  })
  it('renderCommand：含空格的 TLS 路径仍是单个参数（旧 split 会切成多段）', () => {
    expect(renderCommand('dsh web --port {port} --tls-cert "C:\\my certs\\ca.pem"', 8443)).toEqual({
      command: 'dsh',
      args: ['web', '--port', '8443', '--tls-cert', 'C:\\my certs\\ca.pem'],
    })
  })
})

describe('winCmdRunLine（v3.3.9：cmd /S /C 外层引号）', () => {
  const spacedCli = 'C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'

  it('带空格可执行路径 + 日志重定向：整条 /c 命令外层再加一对引号', () => {
    const redirect = ' > "%TEMP%\\dsh-web-out-3080.log" 2>&1'
    const line = winCmdRunLine(spacedCli, ['web', '--port', '3080', '--no-open'], redirect)
    expect(line).toBe(
      `cmd.exe /d /s /c ""${spacedCli}" web --port 3080 --no-open > "%TEMP%\\dsh-web-out-3080.log" 2>&1"`,
    )
    // /S /C 剥掉最外层首尾引号后，可执行路径自身的引号仍完整。
    expect(line.slice('cmd.exe /d /s /c '.length)).toBe(
      `""${spacedCli}" web --port 3080 --no-open > "%TEMP%\\dsh-web-out-3080.log" 2>&1"`,
    )
  })

  it('带空格可执行路径无重定向时同样外层包裹', () => {
    expect(winCmdRunLine(spacedCli, ['web', '--port', '3080'])).toBe(
      `cmd.exe /d /s /c ""${spacedCli}" web --port 3080"`,
    )
  })

  it('无空格命令保持原有参数分词与重定向', () => {
    expect(winCmdRunLine('dsh', ['web', '--port', '3080'], ' > "%TEMP%\\dsh-web-out-3080.log" 2>&1')).toBe(
      'cmd.exe /d /s /c "dsh web --port 3080 > "%TEMP%\\dsh-web-out-3080.log" 2>&1"',
    )
    expect(winCmdRunLine('pnpm', ['dsh', 'web', '--port', '3080'])).toBe(
      'cmd.exe /d /s /c "pnpm dsh web --port 3080"',
    )
  })
})

describe('parseNetstatListeners（v2.9.0：任意本地绑定地址与 IPv6）', () => {
  it('IPv4 / 局域网地址 / [::1] / 带 zone 的 IPv6 监听行都解析出端口与 pid', () => {
    const text = [
      '  TCP    127.0.0.1:3080         0.0.0.0:0              LISTENING       1234',
      '  TCP    192.168.1.5:3199       0.0.0.0:0              LISTENING       2345',
      '  TCP    [::1]:3081             [::]:0                 LISTENING       3456',
      '  TCP    [fe80::1%12]:3082      [fe80::1%12]:0         LISTENING       4567',
      '  TCP    0.0.0.0:4999           0.0.0.0:0              LISTENING       5678',
      '  TCP    [::]:3080              [::]:0                 LISTENING       7777',
    ].join('\r\n')
    expect(parseNetstatListeners(text)).toEqual([
      { port: 3080, pid: 1234 },
      { port: 3199, pid: 2345 },
      { port: 3081, pid: 3456 },
      { port: 3082, pid: 4567 },
      { port: 4999, pid: 5678 },
      { port: 3080, pid: 7777 },
    ])
  })
  it('非 LISTENING（ESTABLISHED）/ UDP / 无关行一律忽略', () => {
    const text = [
      '  TCP    127.0.0.1:3080         127.0.0.1:5555         ESTABLISHED     1111',
      '  UDP    0.0.0.0:500            *:*                                    2222',
      '  TCP    127.0.0.1:445          0.0.0.0:0              LISTENING       4',
      '无关注释行',
      '',
    ].join('\n')
    expect(parseNetstatListeners(text)).toEqual([{ port: 445, pid: 4 }])
  })
  it('同一端口多行绑定（IPv4 + IPv6 双栈）逐行返回，供 portOwnerPids 按 pid 去重', () => {
    const text = [
      '  TCP    0.0.0.0:3080           0.0.0.0:0              LISTENING       7777',
      '  TCP    [::]:3080              [::]:0                 LISTENING       7777',
    ].join('\r\n')
    const rows = parseNetstatListeners(text).filter((l) => l.port === 3080)
    expect(rows).toEqual([{ port: 3080, pid: 7777 }, { port: 3080, pid: 7777 }])
    expect(new Set(rows.map((r) => r.pid)).size).toBe(1)
  })
})

describe('detectStartupCommand', () => {
  it('返回字符串且形态正确（PATH 探测可能命中或为空）', () => {
    const cmd = detectStartupCommand()
    expect(typeof cmd).toBe('string')
    // --no-open 仅全局 CLI 支持；不支持时降级为不带 flag 的命令（自动开浏览器可接受）
    expect(cmd === '' || cmd === 'dsh web --port {port} --no-open' || cmd === 'dsh web --port {port}').toBe(true)
  })
})

describe('applyNoOpenAdaptive（--no-open 双向自适应）', () => {
  it('支持且缺 flag → 补上（重启服务不再拉起浏览器）', () => {
    expect(applyNoOpenAdaptive('dsh web --port {port}', true)).toBe('dsh web --port {port} --no-open')
    expect(applyNoOpenAdaptive('dsh web --port 3080', true)).toBe('dsh web --port 3080 --no-open')
  })
  it('支持且已有 flag / 空命令 → null（无需写盘）', () => {
    expect(applyNoOpenAdaptive('dsh web --port {port} --no-open', true)).toBeNull()
    expect(applyNoOpenAdaptive('', true)).toBeNull()
    expect(applyNoOpenAdaptive('   ', true)).toBeNull()
  })
  it('不支持且含 flag → 移除（旧版 dsh 不认识该参数）', () => {
    expect(applyNoOpenAdaptive('dsh web --port {port} --no-open', false)).toBe('dsh web --port {port}')
  })
  it('不支持且不含 flag / 移除后为空 → null', () => {
    expect(applyNoOpenAdaptive('dsh web --port {port}', false)).toBeNull()
    expect(applyNoOpenAdaptive('--no-open', false)).toBeNull()
  })
})

describe('DshServiceManager', () => {
  it('v2.9.0：探活依赖收到完整端点（scheme/host/port/证书），不再只传端口', async () => {
    const ep: ServiceEndpoint = { scheme: 'https', host: '::1', port: 8443, caCertPath: 'ca.pem' }
    const d = deps()
    const m = new DshServiceManager({ ...baseOpts, endpoint: ep }, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(d.probe).toHaveBeenCalledWith(ep)
    await expect(m.panelNeedsAuth()).resolves.toBe('unknown') // 证书路径不可读 → unknown（不抛错）
  })

  it('服务在线时 ensureOnline 直接返回 online 且不 spawn', async () => {
    const d = deps()
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(d.spawnProcess).not.toHaveBeenCalled()
  })

  it('离线且 autoStart=true 时 spawn 并轮询至 online', async () => {
    const d = deps({ probe: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true) })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    // v2.8.11：第 5 参为合并 PATH 的环境（缺了它就是 issue #16 的 spawn ENOENT）
    expect(d.spawnProcess).toHaveBeenCalledWith(
      'dsh',
      ['web', '--port', '3080'],
      '/vault',
      false,
      expect.objectContaining({ PATH: expect.any(String) }),
    )
    expect(m.spawned).toBe(true)
  })

  it('v2.8.11：拉起前先等环境准备（登录 shell PATH 捕获）完成，再 spawn', async () => {
    const order: string[] = []
    let spawned = false
    const d = deps({
      // v2.9.7：ensureOnline 在真正拉起前会再探一次活（防重复拉起），故探活桩按"拉起后在线"给值
      probe: vi.fn(async () => spawned),
      prepareEnv: vi.fn(async () => {
        order.push('prepareEnv')
      }),
      spawnProcess: vi.fn(() => {
        spawned = true
        order.push('spawnProcess')
        return fakeChild()
      }),
    })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(order).toEqual(['prepareEnv', 'spawnProcess'])
  })

  it('v2.8.11：环境准备失败不阻断拉起（回落静态合并 PATH）', async () => {
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      prepareEnv: vi.fn(async () => {
        throw new Error('login shell timeout')
      }),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(d.spawnProcess).toHaveBeenCalledTimes(1)
  })

  it('v2.8.11：spawn 必须收到注入的合并 PATH（macOS GUI 最小 PATH 场景回归锁）', async () => {
    const merged = { PATH: '/opt/homebrew/bin:/usr/bin:/bin', Path: '/opt/homebrew/bin:/usr/bin:/bin' }
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      spawnEnv: vi.fn(() => merged),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(d.spawnProcess).toHaveBeenCalledWith('dsh', ['web', '--port', '3080'], '/vault', false, merged)
  })

  it('v3.2.0：extraEnv 注入 DSH_HOME；prependPath 追加到 PATH 最前且保留父进程项', async () => {
    const merged = { PATH: '/opt/homebrew/bin:/usr/bin:/bin', Path: '/opt/homebrew/bin:/usr/bin:/bin' }
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      spawnEnv: vi.fn(() => merged),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager(
      {
        ...baseOpts,
        extraEnv: { DSH_HOME: '/home/tester/.dsh-obsidian', DSH_NODE_EXECUTABLE: '/home/tester/.dsh-obsidian/node/bin/node' },
        prependPath: '/home/tester/.dsh-obsidian/node/bin',
      },
      d,
    )
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    const env = (d.spawnProcess as any).mock.calls[0][4] as Record<string, string>
    expect(env.DSH_HOME).toBe('/home/tester/.dsh-obsidian')
    expect(env.DSH_NODE_EXECUTABLE).toBe('/home/tester/.dsh-obsidian/node/bin/node')
    expect(env.PATH.startsWith('/home/tester/.dsh-obsidian/node/bin')).toBe(true)
    expect(env.PATH).toContain('/opt/homebrew/bin')
    // 不覆盖父进程环境对象的原始键（克隆后修改）
    expect(merged.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
  })

  it('v3.2.0：未配置 extraEnv/prependPath 时返回原环境对象（旧行为逐字不变）', async () => {
    const merged = { PATH: '/opt/homebrew/bin:/usr/bin:/bin' }
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      spawnEnv: vi.fn(() => merged),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect((d.spawnProcess as any).mock.calls[0][4]).toBe(merged)
  })

  it('v3.2.2：watchParentPid 注入父进程守护环境，保留 DSH_HOME 与用户 NODE_OPTIONS，不修改原环境', () => {
    const baseEnv = { PATH: '/usr/bin:/bin', NODE_OPTIONS: '--no-warnings', DSH_HOME: '/ignored/default' }
    const d = deps({ spawnEnv: vi.fn(() => baseEnv) })
    const m = new DshServiceManager(
      {
        ...baseOpts,
        extraEnv: { DSH_HOME: '/home/tester/.dsh-obsidian', DSH_NODE_EXECUTABLE: '/home/tester/.dsh-obsidian/node/bin/node' },
        watchParentPid: 4321,
      },
      d,
    )
    m.start()
    const env = (d.spawnProcess as any).mock.calls[0][4] as NodeJS.ProcessEnv
    expect(env.DSH_HOME).toBe('/home/tester/.dsh-obsidian')
    expect(env.DSH_NODE_EXECUTABLE).toBe('/home/tester/.dsh-obsidian/node/bin/node')
    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.DSH_OBSIDIAN_GUARD_PID).toBe('4321')
    expect(env.DSH_OBSIDIAN_GUARD_MODE).toBe('watch')
    expect(env.DSH_OBSIDIAN_GUARD_STATE).toBeTruthy()
    expect(env.DSH_OBSIDIAN_GUARD_LOG).toBeTruthy()
    expect(env.NODE_OPTIONS).toMatch(/^--no-warnings --require ".*dsh-obsidian-parent-guard-[0-9a-f]+\.cjs"$/)
    expect(env.NODE_OPTIONS?.split('--require').length).toBe(2)
    const stateFile = env.DSH_OBSIDIAN_GUARD_STATE as string
    expect(existsSync(stateFile)).toBe(true)
    expect(readFileSync(stateFile, 'utf8')).toBe('watch')
    // 原合并环境对象不得被就地修改
    expect(baseEnv).toEqual({ PATH: '/usr/bin:/bin', NODE_OPTIONS: '--no-warnings', DSH_HOME: '/ignored/default' })
    expect((baseEnv as NodeJS.ProcessEnv).DSH_OBSIDIAN_GUARD_PID).toBeUndefined()

    // v3.2.2：运行中切换「进程独立常驻」→ 状态文件热切换
    m.updateRuntimeOptions({ detached: true })
    expect(readFileSync(stateFile, 'utf8')).toBe('detach')
    m.updateRuntimeOptions({ detached: false })
    expect(readFileSync(stateFile, 'utf8')).toBe('watch')

    // 子进程退出后清理状态文件
    const child = (d.spawnProcess as any).mock.results[0].value as { emit: (event: string, ...args: unknown[]) => void }
    child.emit('exit', 0)
    expect(existsSync(stateFile)).toBe(false)
  })

  it('v3.2.2：detached=true 启动的守护初始为 detach（不随宿主退出）', () => {
    const d = deps({ spawnEnv: vi.fn(() => ({ PATH: '/usr/bin:/bin' })) })
    const m = new DshServiceManager({ ...baseOpts, detached: true, watchParentPid: 4321 }, d)
    m.start()
    const env = (d.spawnProcess as any).mock.calls[0][4] as NodeJS.ProcessEnv
    expect(env.DSH_OBSIDIAN_GUARD_MODE).toBe('detach')
    expect(readFileSync(env.DSH_OBSIDIAN_GUARD_STATE as string, 'utf8')).toBe('detach')
    const child = (d.spawnProcess as any).mock.results[0].value as { emit: (event: string, ...args: unknown[]) => void }
    child.emit('exit', 0)
  })

  it('v3.2.2：非法 watchParentPid 不注入守护（环境对象原样返回）', () => {
    const merged = { PATH: '/usr/bin:/bin' }
    const d = deps({ spawnEnv: vi.fn(() => merged) })
    const m = new DshServiceManager({ ...baseOpts, watchParentPid: 0 }, d)
    m.start()
    expect((d.spawnProcess as any).mock.calls[0][4]).toBe(merged)
  })

  it('v2.8.11：ENOENT 时丢弃 PATH 缓存并用新环境重试一次；重试静默则超时分支报首次证据', async () => {
    const first = { PATH: '/usr/bin:/bin' }
    const second = { PATH: '/opt/homebrew/bin:/usr/bin:/bin' }
    let calls = 0
    const children: any[] = []
    const d = deps({
      spawnEnv: vi.fn(() => (calls++ === 0 ? first : second)),
      spawnProcess: vi.fn(() => {
        const c = fakeChild()
        children.push(c)
        return c
      }),
      probe: vi.fn(async () => false),
    })
    const seen: string[] = []
    const m = new DshServiceManager(
      { ...baseOpts, readyTimeoutMs: 80, pollIntervalMs: 5, onSpawnFailure: (detail: string): void => void seen.push(detail) },
      d,
    )
    const pending = m.ensureOnline()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(children).toHaveLength(1)
    children[0].emit('error', Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT', syscall: 'spawn npm' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    // 缓存失效 → spawnEnv 重新取值 → 第二次 spawn 用新环境
    expect(children).toHaveLength(2)
    expect((d.spawnProcess as any).mock.calls[1][4]).toEqual(second)
    const state = await pending
    expect(state.kind).toBe('failed')
    // 重试既无 error 也未就绪：报首次证据（旧实现此处只剩一句「等待超时」）
    expect(state.kind === 'failed' ? state.message : '').toContain('code=ENOENT')
    expect(seen.join('|')).toContain('code=ENOENT')
    expect(children).toHaveLength(2)
  })

  it('v2.8.11：重试也 ENOENT 时不再重试（额度只有一次）', () => {
    const children: any[] = []
    const d = deps({
      spawnProcess: vi.fn(() => {
        const c = fakeChild()
        children.push(c)
        return c
      }),
      probe: vi.fn(async () => false),
    })
    const m = new DshServiceManager(baseOpts, d)
    const err = Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT', syscall: 'spawn npm' })
    m.start()
    expect(children).toHaveLength(1)
    children[0].emit('error', err)
    expect(children).toHaveLength(2)
    children[1].emit('error', err)
    expect(children).toHaveLength(2)
  })

  it('离线且 autoStart=false 返回 failed 且不 spawn', async () => {
    const d = deps({ probe: vi.fn(async () => false) })
    const m = new DshServiceManager({ ...baseOpts, autoStart: false }, d)
    const state = await m.ensureOnline()
    expect(state.kind).toBe('failed')
    expect(d.spawnProcess).not.toHaveBeenCalled()
  })

  it('autoStart=false 时用户显式 ensureOnline(true) 仍启动一次', async () => {
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager({ ...baseOpts, autoStart: false }, d)
    expect((await m.ensureOnline()).kind).toBe('failed')
    expect(spawned).toBe(false)
    expect(await m.ensureOnline(true)).toEqual({ kind: 'online' })
    expect(spawned).toBe(true)
  })

  it('updateRuntimeOptions 即时切换 autoStart / readyTimeoutMs，不重建实例', async () => {
    let spawned = false
    const d = deps({
      probe: vi.fn(async () => spawned),
      spawnProcess: vi.fn(() => {
        spawned = true
        return fakeChild()
      }),
    })
    const m = new DshServiceManager({ ...baseOpts, autoStart: false }, d)
    m.updateRuntimeOptions({ autoStart: true, detached: true, readyTimeoutMs: 5000 })
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(spawned).toBe(true)
  })

  it('轮询超时返回 failed', async () => {
    const d = deps({ probe: vi.fn(async () => false) })
    const m = new DshServiceManager({ ...baseOpts, readyTimeoutMs: 30, pollIntervalMs: 5 }, d)
    const state = await m.ensureOnline()
    expect(state.kind).toBe('failed')
    expect((state as any).message).toContain('超时')
  })

  it('spawn 失败（error 事件）时 ensureOnline 返回带全证据的原因，并交给日志回调', async () => {
    const child = fakeChild()
    // v2.8.7：Node 把可判定的信息放在 code/syscall 上，旧实现只留 message 一句话，
    // 外部用户报「spawn 就报错」时我们无从区分"CLI 不在 PATH"与"被权限/安全软件拦"。
    const err = Object.assign(new Error('spawn dsh web failed'), { code: 'ENOENT', syscall: 'spawn' })
    setTimeout(() => child.emit('error', err), 5)
    const seen: string[] = []
    const d = deps({
      probe: vi.fn(async () => false),
      spawnProcess: vi.fn(() => child),
    })
    const m = new DshServiceManager({ ...baseOpts, onSpawnFailure: (detail: string): void => void seen.push(detail) }, d)
    const state = await m.ensureOnline()
    const message = state.kind === 'failed' ? state.message : ''
    expect(state.kind).toBe('failed')
    expect(message).toContain('spawn dsh web failed')
    expect(message).toContain('code=ENOENT')
    expect(message).toContain('syscall=spawn')
    expect(message).toContain('cmd: ')
    // 同一份诊断必须交给插件侧落日志（用户只需发 dsh-panel-diag.log）
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain('code=ENOENT')
  })

  it('子进程提前退出（非 0 退出码）时 ensureOnline 返回进程已退出', async () => {
    const child = fakeChild()
    setTimeout(() => child.emit('exit', 1), 5)
    const d = deps({
      probe: vi.fn(async () => false),
      spawnProcess: vi.fn(() => child),
    })
    const m = new DshServiceManager(baseOpts, d)
    const state = await m.ensureOnline()
    expect(state.kind).toBe('failed')
    expect((state as any).message).toContain('进程已退出')
  })

  it('dispose 终止自启进程（detached=false）', () => {
    const d = deps({ probe: vi.fn(async () => false) })
    const m = new DshServiceManager(baseOpts, d)
    m.start()
    expect(m.spawned).toBe(true)
    const child = (d.spawnProcess as any).mock.results[0].value
    m.dispose()
    expect(child.kill).toHaveBeenCalled()
  })

  it('detached=true 时 dispose 不 kill', () => {
    const d = deps({ probe: vi.fn(async () => false) })
    const m = new DshServiceManager({ ...baseOpts, detached: true }, d)
    m.start()
    const child = (d.spawnProcess as any).mock.results[0].value
    m.dispose()
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('ensureOnline 先经 acquirePort 端口裁决（v2.6.0：外部 DSH 占用 → 明确失败且绝不 spawn/绝不杀）', async () => {
    const d = deps({ probe: vi.fn(async () => false), acquirePort: vi.fn(async () => 'external' as const) })
    const m = new DshServiceManager(baseOpts, d)
    const state = await m.ensureOnline()
    expect(state.kind).toBe('failed')
    expect(d.spawnProcess).not.toHaveBeenCalled()
    expect(d.acquirePort).toHaveBeenCalledWith(3080, expect.any(Array))
  })

  it('ensureOnline 在线时不触发端口裁决（也不 spawn）', async () => {
    const d = deps()
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.ensureOnline()).toEqual({ kind: 'online' })
    expect(d.acquirePort).not.toHaveBeenCalled()
  })
})

describe('restartManaged（v2.6.0 作用域重启）', () => {
  it('无受管残留且端口空闲 → ok（直接可拉起）', async () => {
    const d = deps({ probe: vi.fn(async () => false), killManaged: vi.fn(async () => 0) })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.restartManaged()).toBe('ok')
    expect(d.killManaged).toHaveBeenCalledWith(3080)
  })
  it('无受管残留但端口仍应答 → external（占用者非本插件，调用方弹确认，不静默杀）', async () => {
    const d = deps({ probe: vi.fn(async () => true), killManaged: vi.fn(async () => 0) })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.restartManaged()).toBe('external')
  })
  it('杀过受管进程后等待端口真正释放（v2.4.4 竞态纪律保留）', async () => {
    let probes = 0
    const d = deps({
      probe: vi.fn(async () => { probes += 1; return probes <= 1 }),
      killManaged: vi.fn(async () => 1),
    })
    const m = new DshServiceManager(baseOpts, d)
    expect(await m.restartManaged()).toBe('ok')
  })
  it('杀过受管进程但端口仍被应答 → external（存在第二个非受管占用者）', async () => {
    const d = deps({ probe: vi.fn(async () => true), killManaged: vi.fn(async () => 1) })
    const m = new DshServiceManager({ ...baseOpts, readyTimeoutMs: 50 }, d)
    expect(await m.restartManaged(400)).toBe('external')
  })
})

describe('v2.6.0 profile 命令形态（CLI 实态：web 子命令拒收父级 --profile，bin.js L98/L100）', () => {
  it('profileStartupCommand：web/空 → dsh web；非 web → dsh --profile <p>（主程序形态）', () => {
    expect(profileStartupCommand('web')).toBe('dsh web --port {port} --no-open')
    expect(profileStartupCommand('')).toBe('dsh web --port {port} --no-open')
    expect(profileStartupCommand('test')).toBe('dsh --profile test --port {port} --no-open')
    expect(profileStartupCommand('test')).not.toContain('web --profile')
  })
  it('repoStartupTail：与 pnpm/npm 前缀共用的尾段随 profile 变形', () => {
    expect(repoStartupTail('web')).toBe('web --port {port}')
    expect(repoStartupTail('test')).toBe('--profile test --port {port}')
  })
})

describe('v2.6.0 端口安全纯函数', () => {
  it('portOwnerVerdict 决策表：受管∧身份确证→杀；外部 DSH→external（绝不杀）；pid 复用/无关→ignore', () => {
    const dshCmd = 'node C:\\x\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js --profile test --port 3081'
    expect(portOwnerVerdict(dshCmd, true)).toBe('kill')
    // VBS 隐藏控制台树根命令行含 dsh-launch-*.vbs（winSpawnHidden）
    expect(portOwnerVerdict('wscript.exe //nologo //b C:\\Temp\\dsh-launch-1234-56.vbs', true)).toBe('kill')
    expect(portOwnerVerdict(dshCmd, false)).toBe('external')
    expect(portOwnerVerdict('node C:\\other\\vite.js dev', false)).toBe('ignore')
    // pid 复用：注册表命中但命令行对不上 → 不杀
    expect(portOwnerVerdict('C:\\Program Files\\SomeApp\\app.exe', true)).toBe('ignore')
    expect(portOwnerVerdict('', true)).toBe('ignore')
  })
  it('ancestorChain：自 pid 含自身上溯到根；环保护；未知 pid 空数组', () => {
    const rows: ProcRow[] = [
      { pid: 1, ppid: 0, cmd: 'root' },
      { pid: 2, ppid: 1, cmd: 'wscript' },
      { pid: 3, ppid: 2, cmd: 'cmd' },
      { pid: 4, ppid: 3, cmd: 'node' },
    ]
    expect(ancestorChain(rows, 4).map((r) => r.pid)).toEqual([4, 3, 2, 1])
    expect(ancestorChain(rows, 2).map((r) => r.pid)).toEqual([2, 1])
    expect(ancestorChain(rows, 99)).toEqual([])
    const cyc: ProcRow[] = [ { pid: 1, ppid: 2, cmd: 'a' }, { pid: 2, ppid: 1, cmd: 'b' } ]
    expect(ancestorChain(cyc, 1).map((r) => r.pid)).toEqual([1, 2])
  })
  it('DSH_CMD_RE：桥接路径段不再钉死 web（多 profile），无关进程仍不命中', () => {
    expect(DSH_CMD_RE.test('node C:\\Users\\me\\.dsh\\profiles\\test\\dsh-obsidian-bridge\\index.mjs')).toBe(true)
    expect(DSH_CMD_RE.test('node C:\\app\\server.js')).toBe(false)
  })
  it('受管注册表：登记/读取/注销/按端口列出（死 pid 顺带清理）', () => {
    const file = join(tmpdir(), `dsh-managed-test-${String(process.pid)}-${String(Date.now())}.json`)
    try {
      registerManagedProc({ pid: 999999999, port: 3081, profile: 'test', startedAt: Date.now() }, file)
      registerManagedProc({ pid: process.pid, port: 3081, profile: 'test', startedAt: Date.now() }, file)
      // 同 pid 重复登记去重
      registerManagedProc({ pid: process.pid, port: 3081, profile: 'test', startedAt: Date.now() }, file)
      expect(readManagedProcs(file).length).toBe(2)
      // managedPidsForPort GC 死 pid（999999999 不存在）后只剩本进程
      expect(managedPidsForPort(3081, file)).toEqual([process.pid])
      expect(readManagedProcs(file).map((r) => r.pid)).toEqual([process.pid])
      unregisterManagedProc(process.pid, file)
      expect(readManagedProcs(file)).toEqual([])
    } finally {
      try {
        unlinkSync(file)
      } catch {
        // 已被清理
      }
    }
  })
})

describe('启动输出捕获（v2.3.0：token URL → 在浏览器打开）', () => {
  const port = 3199
  it('parseLaunchUrl：解析 dsh web 打印的认证 URL（忽略 LAN 附加）', () => {
    expect(parseLaunchUrl('dsh web: http://127.0.0.1:3099/?token=abc (LAN: http://192.168.1.5:3099/?token=abc)')).toBe('http://127.0.0.1:3099/?token=abc')
    expect(parseLaunchUrl('dsh web: http://127.0.0.1:3080/\n')).toBe('http://127.0.0.1:3080/')
    expect(parseLaunchUrl('no url here')).toBe('')
  })
  it('parseLaunchUrl：https 与 [::1] 形态照样解析（v2.9.0 通用性回归）', () => {
    expect(parseLaunchUrl('dsh web: https://127.0.0.1:8443/?token=abc')).toBe('https://127.0.0.1:8443/?token=abc')
    expect(parseLaunchUrl('dsh web: http://[::1]:3080/?token=x (LAN: http://192.168.1.5:3080/?token=x)')).toBe('http://[::1]:3080/?token=x')
    expect(parseLaunchUrl('dsh web: https://[::1]:8443/?token=y')).toBe('https://[::1]:8443/?token=y')
  })
  it('getLaunchUrl：每次重读日志（token 换新立即生效）；日志清空则清掉旧 token', () => {
    const file = launchLogFile(port)
    const d = deps({ probe: vi.fn(async () => false) })
    const m = new DshServiceManager(optsFor(port), d)
    // 未生成日志：空串（不抛错）
    writeFileSync(file, '')
    expect(m.getLaunchUrl()).toBe('')
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=t1\n`)
    expect(m.getLaunchUrl()).toBe(`http://127.0.0.1:${String(port)}/?token=t1`)
    // v2.4.0：不再永久缓存——服务重启换了 token 必须立刻反映（否则面板一直 401）
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=t2\n`)
    expect(m.getLaunchUrl()).toBe(`http://127.0.0.1:${String(port)}/?token=t2`)
    // 日志被截断（新进程还没打印）→ 旧 token 立即作废
    writeFileSync(file, '')
    expect(m.getLaunchUrl()).toBe('')
    unlinkSync(file)
  })
  it('waitPortFree：端口释放前轮询等待→true；始终占用→超时 false（修"重启服务后白屏"竞态）', async () => {
    let calls = 0
    const d = deps({
      probe: vi.fn(async () => {
        calls += 1
        return calls <= 2 // 前两次仍被旧进程占用，之后释放
      }),
    })
    const m = new DshServiceManager(optsFor(port), d)
    await expect(m.waitPortFree(3000)).resolves.toBe(true)
    expect(calls).toBeGreaterThanOrEqual(3)
    // 始终被占用 → 超时返回 false（交由调用方补杀）
    const d2 = deps({ probe: vi.fn(async () => true) })
    const m2 = new DshServiceManager(optsFor(port), d2)
    await expect(m2.waitPortFree(400)).resolves.toBe(false)
  })
  it('start 会截断旧日志（避免读到上次启动的过期 token）', () => {
    const file = launchLogFile(port)
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=stale\n`)
    const m = new DshServiceManager(optsFor(port), deps({ probe: vi.fn(async () => false) }))
    m.start()
    expect(readFileSync(file, 'utf8')).toBe('')
    m.getLaunchUrl() // 触发重新解析（此时为空）
    expect(m.getLaunchUrl()).toBe('')
    unlinkSync(file)
    try {
      unlinkSync(`${file}.prev`)
    } catch {
      // 首次运行时本就不存在
    }
  })

  it('start：日志文件缺失时也登记重定向（首次安装 / TMPDIR 清理后必现回归）', () => {
    const file = launchLogFile(port)
    try {
      unlinkSync(file)
    } catch {
      // 本就不存在
    }
    let seenRedirect: string | null = null
    const m = new DshServiceManager(
      optsFor(port),
      deps({
        probe: vi.fn(async () => false),
        spawnProcess: vi.fn(() => {
          seenRedirect = pendingLaunchLog
          return fakeChild()
        }),
      }),
    )
    m.start()
    // 日志文件缺失时，重定向目标也必须已登记（否则 spawn 退回 stdio:'ignore'，token 进 /dev/null）
    expect(seenRedirect).toBe(file)
  })

  it('start：截断前把带 token 的旧日志留档到 .prev（v2.9.7 真机事故）', () => {
    const file = launchLogFile(port)
    const prev = `${file}.prev`
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=alive\n`)
    const m = new DshServiceManager(optsFor(port), deps({ probe: vi.fn(async () => false) }))
    m.start()
    expect(readFileSync(file, 'utf8')).toBe('')
    expect(readFileSync(prev, 'utf8')).toContain('token=alive')
    unlinkSync(file)
    unlinkSync(prev)
  })

  it('resolveLaunchUrl：当前日志无 token 时回退 .prev，且仅在服务接受时采用（v2.9.7）', async () => {
    const file = launchLogFile(port)
    const prev = `${file}.prev`
    // 失败拉起把当前日志写成了错误文本（2026-11-10 11:26 的真机形态）
    writeFileSync(file, 'dsh: startup failed: listen EADDRINUSE 127.0.0.1:3080\n')
    writeFileSync(prev, `dsh web: http://127.0.0.1:${String(port)}/?token=alive\n`)
    const accepted = new DshServiceManager(
      optsFor(port),
      deps({ probe: vi.fn(async () => true), verifyToken: vi.fn(async () => true) }),
    )
    await expect(accepted.resolveLaunchUrl()).resolves.toBe(`http://127.0.0.1:${String(port)}/?token=alive`)
    expect(accepted.getLaunchUrl()).toContain('token=alive')
    // 服务不认这个 token（进程已换）→ 不得采用，宁可停在提示卡也不渲染 401
    const rejected = new DshServiceManager(
      optsFor(port),
      deps({ probe: vi.fn(async () => true), verifyToken: vi.fn(async () => false) }),
    )
    await expect(rejected.resolveLaunchUrl()).resolves.not.toContain('token=')
    unlinkSync(file)
    unlinkSync(prev)
  })

  it('resolveLaunchUrl：当前日志已有 token 时不动用 .prev（token 每进程唯一）', async () => {
    const file = launchLogFile(port)
    const prev = `${file}.prev`
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=fresh\n`)
    writeFileSync(prev, `dsh web: http://127.0.0.1:${String(port)}/?token=old\n`)
    const verify = vi.fn(async () => true)
    const m = new DshServiceManager(optsFor(port), deps({ probe: vi.fn(async () => true), verifyToken: verify }))
    await expect(m.resolveLaunchUrl()).resolves.toContain('token=fresh')
    expect(verify).not.toHaveBeenCalled()
    unlinkSync(file)
    unlinkSync(prev)
  })
  it('clearLaunchUrl：丢弃缓存后按新日志重新解析（v2.4.0 升级/重启换 token）', () => {
    const file = launchLogFile(port)
    const m = new DshServiceManager(optsFor(port), deps({ probe: vi.fn(async () => false) }))
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=old\n`)
    expect(m.getLaunchUrl()).toBe(`http://127.0.0.1:${String(port)}/?token=old`)
    // 服务重启：日志被换新 token
    writeFileSync(file, `dsh web: http://127.0.0.1:${String(port)}/?token=new\n`)
    m.clearLaunchUrl()
    expect(m.getLaunchUrl()).toBe(`http://127.0.0.1:${String(port)}/?token=new`)
    unlinkSync(file)
  })
})

describe('pickErrorLine + ensureProfile 保留名（v2.6.0：沙盒用例 S2.4 抓出的提示缺陷）', () => {  // 真机取证版式（dsh 0.1.5-rc.2，`--profile headless --from-default-profile web --dump-default-config`）
  const REAL_STACK = [
    'file:///C:/Users/me/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/profile-boot-Dk-7KqJc.js:149',
    '\tif (Object.hasOwn(PROFILE_TEMPLATES, name)) throw new Error(`${NAME}: profile ${JSON.stringify(name)} is shipped and cannot be a custom profile target; omit --from-default-profile to use it`);',
    '\t                                                  ^',
    '',
    'Error: dsh: profile "headless" is shipped and cannot be a custom profile target; omit --from-default-profile to use it',
    '    at initializeProfileFromDefault (file:///C:/Users/me/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/profile-boot-Dk-7KqJc.js:149:80)',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)',
    '',
    'Node.js v24.14.1',
  ].join('\n')

  it('未捕获异常版式：取 Error: 行并剥前缀，不取栈定位行', () => {
    const line = pickErrorLine(REAL_STACK)
    expect(line).toBe('dsh: profile "headless" is shipped and cannot be a custom profile target; omit --from-default-profile to use it')
    expect(line).not.toMatch(/^file:\/\//)
    expect(line).not.toMatch(/^at\s/)
    expect(line).not.toContain('Node.js v')
  })
  it('commander 版式（error: 前缀被剥掉）与非异常版式（首行即人话）都取到可读句', () => {
    expect(pickErrorLine('error: unknown option `--foo`')).toBe('unknown option `--foo`')
    expect(pickErrorLine('boom went wrong\n  at somewhere')).toBe('boom went wrong')
    expect(pickErrorLine('')).toBe('')
    expect(pickErrorLine('\n\n   \n')).toBe('')
  })
  it('ensureProfile：内置模板名在落盘前拦下，不调用外部命令，提示可读', async () => {
    const exec = vi.fn()
    for (const name of RESERVED_PROFILES) {
      const r = await ensureProfile(join(tmpdir(), 'no-such-home'), name, exec as unknown as typeof execFileImpl)
      expect(r.kind).toBe('failed')
      if (r.kind === 'failed') {
        expect(r.error).not.toMatch(/^file:\/\//)
        expect(r.error.length).toBeGreaterThan(0)
      }
    }
    expect(exec).not.toHaveBeenCalled()
    // web 仍按原语义直接判存在（默认档，免建）
    await expect(ensureProfile(join(tmpdir(), 'no-such-home'), 'web', exec as unknown as typeof execFileImpl)).resolves.toEqual({ kind: 'exists' })
  })
})

describe('DSH 进程识别（v2.4.0 引入；v2.6.1 收紧为**只认官方身份**）', () => {
  it('filterDshProcesses：命中官方包/官方仓库/包装层/桥接路径，排除自身、重复 pid 与无关与第三方', () => {
    const rows = [
      { pid: 100, command: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js web --port 3080 --no-open' },
      { pid: 101, command: 'node D:\\deepseek-harness\\apps\\cli\\src\\bin.ts web' },
      { pid: 102, command: 'node C:\\Users\\me\\.dsh\\profiles\\web\\dsh-obsidian-bridge\\index.mjs' },
      { pid: 103, command: 'node C:\\other\\vite.js dev' },
      { pid: 104, command: 'C:\\Program Files\\nodejs\\node.exe C:\\app\\server.js' },
      // 插件生成的 profile 形态包装层（cmd.exe /c dsh --profile …）必须仍被认出，否则「重启服务」杀不掉自家进程
      { pid: 105, command: '"C:\\Windows\\System32\\cmd.exe" /d /s /c dsh --profile test --port 3081 --no-open' },
      // 第三方社区 scope（实测存在 @x1a0f3n9/dsh-*，版本号自成一套）：旧正则的 dsh\lib\bin.js / dsh.cmd 分支会误纳
      { pid: 106, command: 'node C:\\y\\@x1a0f3n9\\dsh-web-app\\lib\\index.js web' },
      { pid: 107, command: 'node D:\\forks\\dsh\\lib\\bin.js --profile x' },
      { pid: 108, command: 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd --profile x' },
      { pid: 100, command: 'duplicate pid' },
      { pid: 999, command: 'node C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js web' },
      { pid: 0, command: '@deepseek-ai\\dsh broken pid' },
    ]
    const found = filterDshProcesses(rows, 999)
    expect(found.map((p) => p.pid)).toEqual([100, 101, 102, 105])
    expect(DSH_CMD_RE.test('node C:\\app\\server.js')).toBe(false)
    expect(DSH_CMD_RE.test('node C:\\other\\vite.js dev')).toBe(false)
    expect(DSH_CMD_RE.test('node D:\\forks\\dsh\\lib\\bin.js web2')).toBe(false)
    // 目录名恰好含 deepseek-harness 但不是官方仓库布局（无 apps/cli）不再算命中
    expect(DSH_CMD_RE.test('node D:\\deepseek-harness-fork\\index.js')).toBe(false)
  })
})

describe('probeBridgeInjected（v2.6.0：页面级桥接探针——磁盘有文件不等于页面生效）', () => {
  /** 起一个假 DSH：按 token 决定返回带桥接标记的页面、干净页面、还是 401。 */
  async function fakeDsh(): Promise<{ port: number; close: () => Promise<void> }> {
    const server = createServer((req, res) => {
      const url = req.url ?? ''
      if (url.includes('token=deny')) {
        res.writeHead(401, { 'content-type': 'text/plain' })
        res.end('unauthorized')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        url.includes('token=live')
          ? `<html><head><script>window.${BRIDGE_PAGE_MARKER}=true</script></head></html>`
          : '<html><head><title>DSH</title></head></html>',
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }

  it('页面含桥接标记 → injected（同时验证请求确实带上了 ob=1 与 token）', async () => {
    const d = await fakeDsh()
    try {
      expect(await probeBridgeInjected(testEndpoint(d.port), 'live')).toBe('injected')
    } finally {
      await d.close()
    }
  })
  it('服务在跑但页面没有桥接 → missing（这正是「磁盘文件新、内存脚本旧」的真机形态）', async () => {
    const d = await fakeDsh()
    try {
      expect(await probeBridgeInjected(testEndpoint(d.port), 'stale')).toBe('missing')
    } finally {
      await d.close()
    }
  })
  it('401 → unauthorized（token 失效/换了实例），不据此判桥接坏', async () => {
    const d = await fakeDsh()
    try {
      expect(await probeBridgeInjected(testEndpoint(d.port), 'deny')).toBe('unauthorized')
    } finally {
      await d.close()
    }
  })
  it('端口无人监听 → unreachable（不抛异常，调用方按「判不了」处理）', async () => {
    const d = await fakeDsh()
    const port = d.port
    await d.close()
    expect(await probeBridgeInjected(testEndpoint(port), 'live')).toBe('unreachable')
  })
})

describe('probePanelNeedsAuth（v2.9.0：走 endpointRequest，端点可自定义）', () => {
  /** 起一个按状态码应答的假面板。 */
  async function fakePanel(status: number): Promise<{ port: number; close: () => Promise<void> }> {
    const server = createServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'text/plain' })
      res.end('panel')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }

  it('401 → auth；200/3xx → open；403/500 → unknown', async () => {
    const unauth = await fakePanel(401)
    const open = await fakePanel(200)
    const forbidden = await fakePanel(403)
    const broken = await fakePanel(500)
    try {
      expect(await probePanelNeedsAuth(testEndpoint(unauth.port))).toBe('auth')
      expect(await probePanelNeedsAuth(testEndpoint(open.port))).toBe('open')
      expect(await probePanelNeedsAuth(testEndpoint(forbidden.port))).toBe('unknown')
      expect(await probePanelNeedsAuth(testEndpoint(broken.port))).toBe('unknown')
    } finally {
      await unauth.close()
      await open.close()
      await forbidden.close()
      await broken.close()
    }
  })

  it('端点不可达 / 超时 → unknown（探测失败不判为「无需认证」）', async () => {
    const d = await fakePanel(200)
    const port = d.port
    await d.close()
    expect(await probePanelNeedsAuth(testEndpoint(port), 500)).toBe('unknown')
  })
})

/**
 * 首屏准入预检（2026-12-14）：服务端准入层对跨站 iframe 回 403 与「确实需要认证」的 401 是两回事，
 * 卡片文案与出口完全不同，必须分开判定；同时要锁住探针发出的就是浏览器里那个跨站 iframe 请求
 * （Origin + Sec-Fetch-*，这是能问出 403 的前提）。全程用注入的请求桩，不起真服务。
 */
describe('probeEmbedAdmission（首屏准入预检：403/401/303/抛错真值表）', () => {
  /** 请求桩：记录每次请求，按用例返回状态码。 */
  function stub(handler: (req: EndpointRequest) => EndpointResponse): {
    request: (ep: ServiceEndpoint, req: EndpointRequest) => Promise<EndpointResponse>
    calls: EndpointRequest[]
  } {
    const calls: EndpointRequest[] = []
    return {
      calls,
      request: async (_ep, req) => {
        calls.push(req)
        return handler(req)
      },
    }
  }
  const response = (status: number): EndpointResponse => ({ status, text: '', headers: {}, setCookie: '' })
  const probe = (url: string | null, s: ReturnType<typeof stub>): Promise<EmbedAdmission> =>
    probeEmbedAdmission(testEndpoint(3080), url, 4000, s.request)

  it('403 → fence（准入层拒绝跨站 iframe，换 token / 改端口都救不了）', async () => {
    expect(await probe('http://127.0.0.1:3080/?token=t', stub(() => response(403)))).toBe('fence')
  })

  it('401 → auth；200 / 303 → ok', async () => {
    expect(await probe(null, stub(() => response(401)))).toBe('auth')
    expect(await probe(null, stub(() => response(200)))).toBe('ok')
    expect(await probe(null, stub(() => response(303)))).toBe('ok')
  })

  it('500 与抛错（连接被拒/超时）→ unknown，且不抛异常', async () => {
    expect(await probe(null, stub(() => response(500)))).toBe('unknown')
    const failing = async (): Promise<EndpointResponse> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:3080')
    }
    expect(await probeEmbedAdmission(testEndpoint(3080), null, 4000, failing)).toBe('unknown')
  })

  it('请求头带齐 Origin: app://obsidian.md 与三个 Sec-Fetch-*（复现 403 的关键）', async () => {
    const s = stub(() => response(200))
    await probe('http://127.0.0.1:3080/?token=t', s)
    const headers = s.calls[0]?.headers ?? {}
    expect(headers.Origin).toBe('app://obsidian.md')
    expect(headers['Sec-Fetch-Site']).toBe('cross-site')
    expect(headers['Sec-Fetch-Mode']).toBe('navigate')
    expect(headers['Sec-Fetch-Dest']).toBe('iframe')
    // 默认超时 4000ms（调用点常省这个参数，探针不能拖住首屏）
    expect(s.calls[0]?.timeoutMs).toBe(4000)
  })

  it('路径取启动链接的 pathname+search 并补 ob=1（已存在不重复）；无链接用 /', async () => {
    const withToken = stub(() => response(200))
    await probe('http://127.0.0.1:3080/?token=abc', withToken)
    expect(withToken.calls[0]?.path).toBe('/?token=abc&ob=1')
    const already = stub(() => response(200))
    await probe('http://127.0.0.1:3080/?token=abc&ob=1', already)
    expect(already.calls[0]?.path).toBe('/?token=abc&ob=1')
    const bare = stub(() => response(401))
    await probe(null, bare)
    expect(bare.calls[0]?.path).toBe('/')
  })
})

/**
 * v2.8.7：外部用户报「spawn 就报错」时，插件原先只留 `err.message` 一句话——
 * 而 Node 把真正可判定的信息放在 `err.code`（ENOENT＝CLI 不在 PATH；EACCES/EPERM＝权限或被拦）
 * 与 `err.syscall` 上。这里锁住"证据必须齐全 + 提示按 code 分流"。
 * 断言只比结构与长度，不比具体语种文案（i18n 当前语言由全局设置决定）。
 */
describe('describeSpawnError（spawn 失败必须留全证据）', () => {
  const withCode = (extra: Record<string, unknown>): Error => Object.assign(new Error('spawn dsh failed'), extra) as Error
  const cmdOf = (s: string): string => /cmd: ([^|]*)/.exec(s)?.[1]?.trim() ?? ''
  const tailOf = (s: string): string => s.split(' | ').slice(-1)[0] ?? ''

  it('带 code / syscall / 实际命令，且比"无 code"多出一段针对性提示', () => {
    const enoent = describeSpawnError(withCode({ code: 'ENOENT', syscall: 'spawn' }), 'dsh', ['web', '--port', '3080'])
    const plain = describeSpawnError(new Error('spawn dsh failed'), 'dsh', ['web', '--port', '3080'])
    expect(enoent).toContain('spawn dsh failed')
    expect(enoent).toContain('code=ENOENT')
    expect(enoent).toContain('syscall=spawn')
    expect(cmdOf(enoent)).toBe('dsh web --port 3080')
    // 分段结构：message + code + syscall + cmd + 提示 = 5 段；无 code 时只有 message + cmd = 2 段
    expect(enoent.split(' | ')).toHaveLength(5)
    expect(plain.split(' | ')).toHaveLength(2)
    expect(enoent.length).toBeGreaterThan(plain.length + 10)
  })

  it('EACCES / EPERM 走权限提示，且与 ENOENT 的提示不是同一句', () => {
    const denied = describeSpawnError(withCode({ code: 'EACCES' }), 'dsh', [])
    const perm = describeSpawnError(withCode({ code: 'EPERM' }), 'dsh', [])
    const noPath = describeSpawnError(withCode({ code: 'ENOENT' }), 'dsh', [])
    expect(denied).toContain('code=EACCES')
    expect(perm).toContain('code=EPERM')
    // 两类问题的处置完全不同（装 CLI / PATH 重启 vs 白名单权限），提示不能混为一谈
    expect(tailOf(denied)).toBe(tailOf(perm))
    expect(tailOf(denied)).not.toBe(tailOf(noPath))
  })

  it('未知 code 与无 code 同样不出提示，但消息与命令必须在；超长参数被截断', () => {
    const weird = describeSpawnError(withCode({ code: 'ELOOP' }), 'dsh', [])
    expect(weird).toContain('code=ELOOP')
    // 未知 code：保留证据但不猜原因（不追加提示段）
    expect(weird.split(' | ')).toHaveLength(3)
    const long = describeSpawnError(withCode({ code: 'ENOENT' }), 'node', ['x'.repeat(600)])
    expect(cmdOf(long).length).toBeLessThanOrEqual(220)
    expect(long.length).toBeLessThan(600)
  })

  it('非 Error 抛值也不崩（字符串/null 都归一化进诊断行）', () => {
    expect(describeSpawnError('boom', 'dsh', [])).toContain('boom')
    expect(describeSpawnError(null, 'dsh', [])).toContain('cmd: dsh')
  })
})
