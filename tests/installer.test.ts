import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DSH_ADAPTED_MAX_TESTED } from '../src/compat'
import {
  checkDeps,
  cloneAttemptsFor,
  compareVer,
  DEFAULT_DSH_REPO_URL,
  DSH_ADAPTED_SPEC,
  ghProxyMirrorFor,
  gitDirVer,
  installDependency,
  installDsh,
  resolveCliPlan,
  startupCommandForInstall,
} from '../src/installer'
import type { EnsureNodeResult, NodeRuntime, NodeRuntimeOptions } from '../src/node-runtime'
import { execKey } from '../src/win-exec'
import { tempDir } from './temp-track'

type Result = { ok?: boolean; out?: string; err?: string }
type Table = Record<string, Result>
type ExecFn = typeof import('node:child_process').execFile
interface RecordedCall {
  key: string
  env?: Record<string, string | undefined>
}

/** win32 下应经 cmd.exe 包装执行的 npm 系命令（防 execFile ENOENT 回归）。 */
const WRAPPED = new Set(['npm', 'npx', 'pnpm', 'dsh', 'dsh-fix', 'dsh-doctor'])

/** 适配上界对应的 CLI spec（动态跟随 compat，不写死版本）。 */
const ADAPTED_SPEC = DSH_ADAPTED_SPEC
const CLI_FLAGS =
  '--no-fund --no-audit --fetch-timeout=120000 --fetch-retries=3 --fetch-retry-mintimeout=10000 --fetch-retry-maxtimeout=60000'
const cliInstallKey = (spec: string, extra = ''): string =>
  `install -g ${spec} ${CLI_FLAGS}${extra === '' ? '' : ` ${extra}`}`
const MIRROR_REGISTRY = '--registry https://registry.npmmirror.com'
/** 已知不兼容区间 0.1.2–0.1.4 之外、且不等于目标版本的「其它可用版本」（用于保留/强制对齐用例）。 */
const OTHER_USABLE_CLI = DSH_ADAPTED_MAX_TESTED === '0.1.5-rc.1' ? '0.2.2-rc.5' : '0.1.5-rc.1'

/**
 * 可记录调用与 env 的假 exec：按键查表返回结果，并校验 win32 下 npm 系命令必须被 cmd.exe 包装。
 * `before(key)` 在返回前调用（可用于「克隆时创建目录」/切换安装状态）；`result(key)` 可动态覆盖结果。
 */
function recordingExec(
  table: Table,
  opts: { before?: (key: string) => void; result?: (key: string) => Result | undefined } = {},
): { exec: ExecFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const exec = ((_cmd: string, args: string[], execOpts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) => {
    const key = execKey(_cmd, args)
    calls.push({ key, env: (execOpts as { env?: Record<string, string | undefined> } | undefined)?.env })
    opts.before?.(key)
    const r = opts.result?.(key) ?? table[key] ?? { ok: true, out: '' }
    const first = key.split(' ')[0]
    if (
      process.platform === 'win32' &&
      WRAPPED.has(first) &&
      (_cmd !== 'cmd.exe' || args[0] !== '/d' || args[1] !== '/s' || args[2] !== '/c')
    ) {
      cb(new Error(`expected cmd.exe wrapper for ${first}`), '', '')
      return
    }
    cb(r.ok === false ? new Error(r.err ?? 'cmd error') : null, r.out ?? '', r.err ?? '')
  }) as unknown as ExecFn
  return { exec, calls }
}

function fakeExec(table: Table): ExecFn {
  return recordingExec(table).exec
}

function writeFakeRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n')
  // 仓库根包名 @deepseek-ai/dsh-root（身份门禁只认官方包名；夹具按真实克隆形态）
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-root', version: '0.1.0', scripts: { dsh: 'node --import tsx/esm apps/cli/src/bin.ts' } }),
  )
}

function makeFakeRepo(): string {
  const dir = tempDir('dsh-installer-repo-')
  writeFakeRepo(dir)
  return dir
}

// 与 installer.ts 的克隆参数一致（含 http 韧性配置与镜像兜底）
const CLONE_PREFIX =
  'clone --depth 1 --config http.postBuffer=524288000 --config http.lowSpeedLimit=1000 --config http.lowSpeedTime=30 '
const officialCloneKey = (target: string): string => CLONE_PREFIX + 'https://github.com/deepseek-ai/deepseek-harness.git ' + target
const mirrorCloneKey = (target: string): string =>
  CLONE_PREFIX + 'https://gh-proxy.com/https://github.com/deepseek-ai/deepseek-harness.git ' + target

/** 克隆成功的假 exec：命中 clone key 时铺出 DSH 仓库夹具，并默认 deps/build 成功。 */
function cloneFixtureExec(target: string, table: Table = {}): { exec: ExecFn; calls: RecordedCall[] } {
  const cloneKey = officialCloneKey(target)
  return recordingExec(
    {
      [cloneKey]: { ok: true, out: '' },
      [`-C ${target} install`]: { ok: true, out: '' },
      [`-C ${target} run build`]: { ok: true, out: '' },
      ...table,
    },
    { before: (key) => { if (key === cloneKey) writeFakeRepo(target) } },
  )
}

function fakeRuntime(overrides: Partial<NodeRuntime> = {}): NodeRuntime {
  const win = process.platform === 'win32'
  const root = win ? 'C:\\fake\\node\\v26.15.0' : '/fake/node/v26.15.0'
  return {
    version: '26.15.0',
    nodeExe: win ? join(root, 'node.exe') : join(root, 'bin', 'node'),
    binDir: win ? root : join(root, 'bin'),
    npmExe: win ? join(root, 'npm.cmd') : join(root, 'bin', 'npm'),
    managed: true,
    source: 'managed',
    range: '^24.22.3 || >=26.13.1',
    dshVersion: DSH_ADAPTED_MAX_TESTED,
    ...overrides,
  }
}

function nodeOk(runtime: NodeRuntime = fakeRuntime()): EnsureNodeResult {
  return {
    ok: true,
    runtime,
    message: `Node.js 运行时已就绪（v${runtime.version}）`,
    action: runtime.managed ? 'reused-managed' : 'used-local',
    requirement: { dshVersion: runtime.dshVersion, range: runtime.range, source: 'table', tableStale: false },
    targetVersion: runtime.version,
  }
}

function fakeEnsureNode(
  runtime: NodeRuntime = fakeRuntime(),
  capture?: (o: NodeRuntimeOptions) => void,
): (o: NodeRuntimeOptions) => Promise<EnsureNodeResult> {
  return async (o) => {
    capture?.(o)
    return nodeOk(runtime)
  }
}

function nodeFailure(message = 'Node.js 运行时准备失败：下载失败（网络不可达）'): (o: NodeRuntimeOptions) => Promise<EnsureNodeResult> {
  return async () => ({
    ok: false,
    message,
    requirement: { dshVersion: DSH_ADAPTED_MAX_TESTED, range: '^24.22.3 || >=26.13.1', source: 'table', tableStale: false },
    errorCode: 'network',
    error: 'network unreachable',
  })
}

const pathSep = process.platform === 'win32' ? ';' : ':'

describe('resolveCliPlan：CLI 安装目标（默认实测上界）', () => {
  it('默认 = 实测适配上界（不是 @latest）', () => {
    expect(DSH_ADAPTED_SPEC).toBe(`@deepseek-ai/dsh@${DSH_ADAPTED_MAX_TESTED}`)
    expect(DSH_ADAPTED_SPEC).not.toBe('@deepseek-ai/dsh@latest')
    expect(resolveCliPlan()).toEqual({
      mode: 'adapted',
      spec: `@deepseek-ai/dsh@${DSH_ADAPTED_MAX_TESTED}`,
      targetVersion: DSH_ADAPTED_MAX_TESTED,
      dshVersion: DSH_ADAPTED_MAX_TESTED,
    })
  })

  it('显式 dshVersion / cliTarget:latest / cliSpec 钉住 / 非法值回落', () => {
    expect(resolveCliPlan({ dshVersion: '0.2.2-rc.5' })).toMatchObject({
      mode: 'adapted',
      spec: '@deepseek-ai/dsh@0.2.2-rc.5',
      targetVersion: '0.2.2-rc.5',
      dshVersion: '0.2.2-rc.5',
    })
    expect(resolveCliPlan({ cliTarget: 'latest' })).toMatchObject({
      mode: 'latest',
      spec: '@deepseek-ai/dsh@latest',
      targetVersion: null,
    })
    expect(resolveCliPlan({ cliSpec: '@deepseek-ai/dsh@0.2.2-rc.5' })).toMatchObject({
      mode: 'pinned',
      spec: '@deepseek-ai/dsh@0.2.2-rc.5',
      targetVersion: '0.2.2-rc.5',
      dshVersion: '0.2.2-rc.5',
    })
    // 非法 cliSpec 被忽略；非法 dshVersion 回落 compat 常量
    expect(resolveCliPlan({ cliSpec: 'not-a-spec' })).toMatchObject({ mode: 'adapted', spec: ADAPTED_SPEC })
    expect(resolveCliPlan({ dshVersion: 'weird' })).toMatchObject({
      mode: 'adapted',
      spec: ADAPTED_SPEC,
      dshVersion: DSH_ADAPTED_MAX_TESTED,
    })
    // cliSpec 优先于 cliTarget
    expect(resolveCliPlan({ cliSpec: '@deepseek-ai/dsh@0.2.2-rc.5', cliTarget: 'latest' })).toMatchObject({
      mode: 'pinned',
      spec: '@deepseek-ai/dsh@0.2.2-rc.5',
    })
  })
})

describe('v3.3.10 镜像地址规范化', () => {
  const official = 'https://github.com/deepseek-ai/deepseek-harness.git'
  const mirrored = 'https://gh-proxy.com/https://github.com/deepseek-ai/deepseek-harness.git'

  it('GitHub 直连地址：先直连，再尝试一次 gh-proxy 镜像', () => {
    expect(cloneAttemptsFor(`  ${official}  `)).toEqual([official, mirrored])
    expect(ghProxyMirrorFor(official)).toBe(mirrored)
  })

  it('已是 gh-proxy 镜像或自定义镜像地址：只尝试自身，不再套一层 gh-proxy', () => {
    expect(cloneAttemptsFor(mirrored)).toEqual([mirrored])
    expect(ghProxyMirrorFor(mirrored)).toBeNull()
    const custom = 'https://mirror.example.com/deepseek-harness.git'
    expect(cloneAttemptsFor(custom)).toEqual([custom])
    expect(ghProxyMirrorFor(custom)).toBeNull()
  })

  it('空白地址回退官方仓库；非 URL 不镜像', () => {
    expect(cloneAttemptsFor('   ')).toEqual([
      DEFAULT_DSH_REPO_URL,
      `https://gh-proxy.com/${DEFAULT_DSH_REPO_URL}`,
    ])
    expect(ghProxyMirrorFor('git@github.com:deepseek-ai/deepseek-harness.git')).toBeNull()
  })
})

describe('installDsh', () => {
  it('目录已存在且是 DSH 仓库时直接复用', async () => {
    const repo = makeFakeRepo()
    const r = await installDsh(repo, {
      exec: fakeExec({ '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED } }),
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.dir).toBe(repo)
    expect(r.message).toContain('已安装')
    expect(r.node?.version).toBe('26.15.0')
    rmSync(repo, { recursive: true, force: true })
  })

  it('已有 DSH 仓库但缺全局 CLI 时自动补齐（默认装实测上界版本）', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
    })
    const r = await installDsh(repo, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(r.cliSpec).toBe(ADAPTED_SPEC)
    expect(r.targetDshVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(r.message).toContain('全局 CLI dsh 已就绪')
    expect(r.message).toContain(DSH_ADAPTED_MAX_TESTED)
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC))).toBe(true)
    expect(calls.some((c) => c.key.includes('@deepseek-ai/dsh@latest'))).toBe(false)
    rmSync(repo, { recursive: true, force: true })
  })

  it('已装 CLI 落在已知不兼容区间（0.1.3）→ 升级到实测上界版本（不是 @latest）', async () => {
    const repo = makeFakeRepo()
    let installed = false
    const { exec, calls } = recordingExec(
      {},
      {
        before: (key) => {
          if (key === cliInstallKey(ADAPTED_SPEC)) installed = true
        },
        result: (key) => (key === '--version' ? { ok: true, out: installed ? DSH_ADAPTED_MAX_TESTED : '0.1.3' } : undefined),
      },
    )
    const r = await installDsh(repo, {
      exec,
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC))).toBe(true)
    expect(calls.some((c) => c.key.includes('@deepseek-ai/dsh@latest'))).toBe(false)
    expect(r.message).toContain(DSH_ADAPTED_MAX_TESTED)
    rmSync(repo, { recursive: true, force: true })
  })

  it('已有 DSH 仓库且 CLI 已是目标版本 → 跳过 CLI 安装（不重复装）', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({ '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED } })
    const r = await installDsh(repo, {
      exec,
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(calls.some((c) => c.key.startsWith('install -g'))).toBe(false)
    expect(r.message).not.toContain('全局 CLI')
    rmSync(repo, { recursive: true, force: true })
  })

  it('一键安装：已有其它可用版本（非不兼容、非目标）→ 保留不擅自升降级', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({ '--version': { ok: true, out: OTHER_USABLE_CLI } })
    const r = await installDsh(repo, {
      exec,
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliVersion).toBe(OTHER_USABLE_CLI)
    expect(calls.some((c) => c.key.startsWith('install -g'))).toBe(false)
    rmSync(repo, { recursive: true, force: true })
  })

  it('重装（forceCli）：CLI 残留旧版本也强制装成实测上界版本', async () => {
    const repo = makeFakeRepo()
    let installed = false
    const steps: string[] = []
    const { exec, calls } = recordingExec(
      {},
      {
        before: (key) => {
          if (key === cliInstallKey(ADAPTED_SPEC)) installed = true
        },
        result: (key) => (key === '--version' ? { ok: true, out: installed ? DSH_ADAPTED_MAX_TESTED : '0.2.2-rc.3' } : undefined),
      },
    )
    const r = await installDsh(repo, {
      exec,
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
      forceCli: true,
      onStep: (s) => steps.push(s),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC))).toBe(true)
    expect(r.message).toContain('全局 CLI dsh 已就绪')
    // 步骤文案用 install.cliPinningFrom（含 target 与当前版本两个占位符，均已正确插值）
    expect(steps.some((s) => s.includes('实测适配版本') && s.includes(DSH_ADAPTED_MAX_TESTED) && s.includes('0.2.2-rc.3'))).toBe(
      true,
    )
    rmSync(repo, { recursive: true, force: true })
  })

  it('重装（forceCli）：CLI 已是目标版本 → 跳过，不重复下载/安装', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({ '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED } })
    const r = await installDsh(repo, {
      exec,
      hasBin: (n) => n === 'dsh',
      ensureNode: fakeEnsureNode(),
      forceCli: true,
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(calls.some((c) => c.key.startsWith('install -g'))).toBe(false)
    rmSync(repo, { recursive: true, force: true })
  })

  it('新装默认按实测上界装 CLI；npm 环境前置匹配 Node，返回 Node/CLI 证据', async () => {
    const target = join(tmpdir(), `dsh-installer-adapted-${Date.now()}`)
    const rt = fakeRuntime()
    const { exec, calls } = cloneFixtureExec(target, {
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
    })
    const r = await installDsh(target, { exec, hasBin: (n) => n === 'pnpm', ensureNode: fakeEnsureNode(rt) })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(r.cliSpec).toBe(ADAPTED_SPEC)
    expect(r.targetDshVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    expect(r.node).toEqual(rt)
    expect(r.message).toContain(`Node ${rt.version}`)
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC))).toBe(true)
    // npm 与 dsh 子进程都拿到匹配 Node 的 PATH 前置 + DSH_NODE_EXECUTABLE
    const npmCall = calls.find((c) => c.key === cliInstallKey(ADAPTED_SPEC))
    expect(npmCall?.env?.PATH?.startsWith(`${rt.binDir}${pathSep}`)).toBe(true)
    expect(npmCall?.env?.DSH_NODE_EXECUTABLE).toBe(rt.nodeExe)
    const versionCall = calls.find((c) => c.key === '--version')
    expect(versionCall?.env?.DSH_NODE_EXECUTABLE).toBe(rt.nodeExe)
    rmSync(target, { recursive: true, force: true })
  })

  it('cliTarget:latest 保留 @latest 通道（独立更新/尝鲜用）', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({
      [cliInstallKey('@deepseek-ai/dsh@latest')]: { ok: true, out: '' },
      '--version': { ok: true, out: '0.3.0-rc.2' },
    })
    const r = await installDsh(repo, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(),
      cliTarget: 'latest',
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliSpec).toBe('@deepseek-ai/dsh@latest')
    expect(calls.some((c) => c.key === cliInstallKey('@deepseek-ai/dsh@latest'))).toBe(true)
    expect(r.message).toContain('0.3.0-rc.2')
    rmSync(repo, { recursive: true, force: true })
  })

  it('cliSpec 显式钉住：装指定版本，且 Node 需求跟随钉住版本（回退/指定场景）', async () => {
    const repo = makeFakeRepo()
    let captured: NodeRuntimeOptions | undefined
    const { exec, calls } = recordingExec({
      [cliInstallKey('@deepseek-ai/dsh@0.2.2-rc.5')]: { ok: true, out: '' },
      '--version': { ok: true, out: '0.2.2-rc.5' },
    })
    const r = await installDsh(repo, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(fakeRuntime({ dshVersion: '0.2.2-rc.5', range: '>=24.9.0' }), (o) => {
        captured = o
      }),
      cliSpec: '@deepseek-ai/dsh@0.2.2-rc.5',
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    expect(r.cliSpec).toBe('@deepseek-ai/dsh@0.2.2-rc.5')
    expect(r.cliVersion).toBe('0.2.2-rc.5')
    expect(captured?.dshVersion).toBe('0.2.2-rc.5')
    expect(calls.some((c) => c.key === cliInstallKey('@deepseek-ai/dsh@0.2.2-rc.5'))).toBe(true)
    rmSync(repo, { recursive: true, force: true })
  })

  it('CLI 安装后版本不符（装到别的版本）→ cliOk=false 且提示版本不符，不谎报成功', async () => {
    const repo = makeFakeRepo()
    const gotWrong = OTHER_USABLE_CLI
    const { exec } = recordingExec({
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: gotWrong },
    })
    const r = await installDsh(repo, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(false)
    expect(r.cliVersion).toBe(gotWrong)
    expect(r.message).toContain('全局 CLI 安装失败')
    expect(r.message).toContain(DSH_ADAPTED_MAX_TESTED)
    rmSync(repo, { recursive: true, force: true })
  })

  it('Node 运行时无法满足 → 新装直接失败，不克隆/不装 CLI（不静默用旧 Node）', async () => {
    const target = join(tmpdir(), `dsh-installer-nonode-${Date.now()}`)
    const { exec, calls } = recordingExec({})
    let captured: NodeRuntimeOptions | undefined
    const r = await installDsh(target, {
      exec,
      hasBin: () => false,
      ensureNode: async (o) => {
        captured = o
        return nodeFailure()(o)
      },
    })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('Node.js 运行时准备失败')
    expect(r.node).toBeUndefined()
    expect(calls).toEqual([])
    expect(captured?.dshVersion).toBe(DSH_ADAPTED_MAX_TESTED)
    rmSync(target, { recursive: true, force: true })
  })

  it('复用已有仓库时 Node 运行时无法满足 → 失败且不装 CLI（仓库保留）', async () => {
    const repo = makeFakeRepo()
    const { exec, calls } = recordingExec({})
    const r = await installDsh(repo, { exec, hasBin: () => false, ensureNode: nodeFailure('Node 失败') })
    expect(r.ok).toBe(false)
    expect(r.dir).toBe(repo)
    expect(r.message).toContain('Node 失败')
    expect(calls).toEqual([])
    rmSync(repo, { recursive: true, force: true })
  })

  it('目录已存在但不是 DSH 仓库（含内容）时拒绝覆盖（不触发 Node 下载/克隆）', async () => {
    const plain = tempDir('dsh-installer-plain-')
    writeFileSync(join(plain, 'keep.txt'), 'do not delete')
    let ensureCalled = false
    const r = await installDsh(plain, {
      exec: fakeExec({}),
      ensureNode: async (o) => {
        ensureCalled = true
        return nodeOk()
      },
    })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('更换安装目录')
    expect(ensureCalled).toBe(false)
    rmSync(plain, { recursive: true, force: true })
  })

  it('空目录（上次克隆残留）会被清理后重试克隆', async () => {
    const target = join(tmpdir(), `dsh-installer-rescue-${Date.now()}`)
    mkdirSync(target) // 空目录 = 残缺克隆残留
    const { exec } = cloneFixtureExec(target, {
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
    })
    const r = await installDsh(target, { exec, hasBin: () => false, ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(true)
    expect(r.dir).toBe(target)
    rmSync(target, { recursive: true, force: true })
  })

  it('克隆失败（官方与镜像均失败）时返回原因与镜像提示', async () => {
    const target = join(tmpdir(), `dsh-installer-target-${Date.now()}`)
    const r = await installDsh(target, {
      exec: fakeExec({
        [officialCloneKey(target)]: { ok: false, err: 'Could not resolve host' },
        [mirrorCloneKey(target)]: { ok: false, err: 'mirror unreachable' },
      }),
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('克隆失败')
    expect(r.message).toContain('gh-proxy')
    rmSync(target, { recursive: true, force: true })
  })

  it('官方源失败时自动切镜像重试并成功', async () => {
    const target = join(tmpdir(), `dsh-installer-mirror-${Date.now()}`)
    const mirrorKey = mirrorCloneKey(target)
    const { exec } = recordingExec(
      {
        [officialCloneKey(target)]: { ok: false, err: 'connection reset' },
        [mirrorKey]: { ok: true, out: '' },
        [`-C ${target} install`]: { ok: true, out: '' },
        [`-C ${target} run build`]: { ok: true, out: '' },
        [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
        '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
      },
      { before: (key) => { if (key === mirrorKey) writeFakeRepo(target) } },
    )
    const r = await installDsh(target, { exec, hasBin: () => false, ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(true)
    expect(r.dir).toBe(target)
    rmSync(target, { recursive: true, force: true })
  })

  it('v3.3.10：设置里已填 gh-proxy 镜像时只尝试该地址一次，不再套娃', async () => {
    const target = join(tmpdir(), `dsh-installer-custom-mirror-${Date.now()}`)
    const customMirror = 'https://gh-proxy.com/https://github.com/deepseek-ai/deepseek-harness.git'
    const customKey = CLONE_PREFIX + customMirror + ' ' + target
    const { exec, calls } = recordingExec(
      {
        [customKey]: { ok: true, out: '' },
        [`-C ${target} install`]: { ok: true, out: '' },
        [`-C ${target} run build`]: { ok: true, out: '' },
        [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
        '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
      },
      { before: (key) => { if (key === customKey) writeFakeRepo(target) } },
    )
    const r = await installDsh(target, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(),
      cloneUrl: customMirror,
    })
    expect(r.ok).toBe(true)
    expect(calls.filter((c) => c.key.startsWith('clone ')).map((c) => c.key)).toEqual([customKey])
    expect(calls.some((c) => c.key.includes('gh-proxy.com/https://gh-proxy.com/'))).toBe(false)
    rmSync(target, { recursive: true, force: true })
  })

  it('v3.3.10：自定义镜像失败时只尝试一次，并给出不重复改写的提示', async () => {
    const target = join(tmpdir(), `dsh-installer-custom-mirror-fail-${Date.now()}`)
    const customMirror = 'https://mirror.example.com/deepseek-harness.git'
    const customKey = CLONE_PREFIX + customMirror + ' ' + target
    const { exec, calls } = recordingExec({ [customKey]: { ok: false, err: 'mirror down' } })
    const r = await installDsh(target, {
      exec,
      hasBin: () => false,
      ensureNode: fakeEnsureNode(),
      cloneUrl: customMirror,
    })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('未自动改写')
    expect(r.message).not.toContain('gh-proxy')
    expect(calls.filter((c) => c.key.startsWith('clone ')).length).toBe(1)
    rmSync(target, { recursive: true, force: true })
  })

  it('克隆成功后 pnpm 可用时执行依赖安装与构建', async () => {
    const target = join(tmpdir(), `dsh-installer-target2-${Date.now()}`)
    const { exec } = cloneFixtureExec(target, {
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
    })
    const r = await installDsh(target, { exec, hasBin: (n) => n === 'pnpm', ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(true)
    expect(r.dir).toBe(target)
    expect(r.cliOk).toBe(true)
    expect(r.message).not.toContain('依赖安装未完成')
    expect(r.message).not.toContain('构建失败')
    rmSync(target, { recursive: true, force: true })
  })

  it('startupCommandForInstall：CLI 可用 → 全局 CLI 稳定版；不可用 → 仓库形态回退', () => {
    expect(startupCommandForInstall(true)).toBe('dsh web --port {port} --no-open')
    expect(startupCommandForInstall(false)).toBe('pnpm dsh web --port {port}')
  })

  it('新装成功但全局 CLI 安装失败（官方+镜像均失败）→ cliOk=false', async () => {
    const target = join(tmpdir(), `dsh-installer-clifail-${Date.now()}`)
    const { exec, calls } = cloneFixtureExec(target, {
      [cliInstallKey(ADAPTED_SPEC)]: { ok: false, err: 'EACCES' },
      [cliInstallKey(ADAPTED_SPEC, MIRROR_REGISTRY)]: { ok: false, err: 'EACCES' },
    })
    const r = await installDsh(target, { exec, hasBin: (n) => n === 'pnpm', ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(false)
    expect(r.message).toContain('全局 CLI 安装失败')
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC))).toBe(true)
    expect(calls.some((c) => c.key === cliInstallKey(ADAPTED_SPEC, MIRROR_REGISTRY))).toBe(true)
    rmSync(target, { recursive: true, force: true })
  })

  it('复用已有 DSH 仓库：dsh 本已存在 → cliOk=true', async () => {
    const target = join(tmpdir(), `dsh-installer-reuse-${Date.now()}`)
    writeFakeRepo(target)
    const r = await installDsh(target, {
      exec: fakeExec({ '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED } }),
      hasBin: (n) => n !== 'git' && n !== 'node' && n !== 'pnpm',
      ensureNode: fakeEnsureNode(),
    })
    expect(r.ok).toBe(true)
    expect(r.cliOk).toBe(true)
    rmSync(target, { recursive: true, force: true })
  })

  it('pnpm run build 失败时返回失败并提示手动构建', async () => {
    const target = join(tmpdir(), `dsh-installer-buildfail-${Date.now()}`)
    const { exec } = cloneFixtureExec(target, { [`-C ${target} run build`]: { ok: false, err: 'tsc error' } })
    const r = await installDsh(target, { exec, hasBin: (n) => n === 'pnpm', ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('构建失败')
    expect(r.message).toContain('tsc error')
    expect(r.node?.version).toBe('26.15.0')
    rmSync(target, { recursive: true, force: true })
  })

  it('pnpm 不可用时提示安装 pnpm', async () => {
    const target = join(tmpdir(), `dsh-installer-target3-${Date.now()}`)
    const { exec } = cloneFixtureExec(target)
    const r = await installDsh(target, { exec, hasBin: () => false, ensureNode: fakeEnsureNode() })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('未检测到 pnpm')
    rmSync(target, { recursive: true, force: true })
  })

  it('安装目录为空时返回错误', async () => {
    let ensureCalled = false
    const r = await installDsh('', {
      exec: fakeExec({}),
      ensureNode: async (o) => {
        ensureCalled = true
        return nodeOk()
      },
    })
    expect(r.ok).toBe(false)
    expect(ensureCalled).toBe(false)
  })

  it('安装过程按步骤回调 onStep', async () => {
    const target = join(tmpdir(), `dsh-installer-step-${Date.now()}`)
    const cloneKey = officialCloneKey(target)
    const steps: string[] = []
    const { exec } = cloneFixtureExec(target, {
      [cliInstallKey(ADAPTED_SPEC)]: { ok: true, out: '' },
      '--version': { ok: true, out: DSH_ADAPTED_MAX_TESTED },
    })
    const r = await installDsh(target, {
      exec,
      hasBin: (n) => n === 'pnpm',
      ensureNode: fakeEnsureNode(),
      onStep: (s) => steps.push(s),
    })
    expect(r.ok).toBe(true)
    expect(cloneKey).toBe(officialCloneKey(target))
    expect(steps.length).toBeGreaterThanOrEqual(2)
    expect(steps[0]).toContain('下载')
    expect(steps[steps.length - 1]).toBe('安装完成')
    rmSync(target, { recursive: true, force: true })
  })
})

describe('checkDeps', () => {
  it('按注入探测结果返回依赖状态', () => {
    const d = checkDeps({ hasBin: (n) => n === 'git' || n === 'node' })
    expect(d).toEqual({ git: true, node: true, pnpm: false })
  })
})

describe('installDependency', () => {
  /**
   * winget 是否真的在本机可用（2026-11-17：本机 App Installer 被移除，`where winget` 失败，
   * winget 分支用例会全部假红——与插件代码无关，只在真的装了 winget 的机器上跑）。
   */
  const wingetAvailable = (): boolean => {
    if (process.platform !== 'win32') return false
    try {
      execFileSync('where', ['winget'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }

  it('node 依赖走便携版下载/复用（不跑 winget），并透传目标 DSH 版本', async () => {
    let captured: NodeRuntimeOptions | undefined
    const { exec, calls } = recordingExec({})
    const rt = fakeRuntime()
    const r = await installDependency('node', {
      exec,
      ensureNode: async (o) => {
        captured = o
        return nodeOk(rt)
      },
      dshVersion: '0.2.2-rc.5',
    })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('26.15.0')
    expect(r.node).toEqual(rt)
    expect(captured?.dshVersion).toBe('0.2.2-rc.5')
    expect(captured?.forceDownload).toBe(false)
    expect(calls).toEqual([]) // 没走 winget / msiexec / 任何外部命令
  })

  it('node 便携下载失败时透传失败信息（不静默）', async () => {
    const r = await installDependency('node', {
      ensureNode: nodeFailure('Node.js 运行时准备失败：SHA256 校验失败'),
    })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('SHA256 校验失败')
    expect(r.node).toBeUndefined()
  })

  it('显式下载便携 Node：forceNodeDownload 透传', async () => {
    let captured: NodeRuntimeOptions | undefined
    const rt = fakeRuntime()
    const r = await installDependency('node', {
      forceNodeDownload: true,
      ensureNode: async (o) => {
        captured = o
        return { ...nodeOk(rt), action: 'downloaded' }
      },
    })
    expect(r.ok).toBe(true)
    expect(captured?.forceDownload).toBe(true)
  })

  it('Windows 下 git 缺失时执行 winget 安装', async () => {
    if (!wingetAvailable()) return
    const r = await installDependency('git', {
      exec: fakeExec({ 'install --id Git.Git -e --accept-source-agreements --accept-package-agreements --silent': { ok: true, out: '' } }),
    })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('git 已安装')
  })

  it('pnpm 缺失时优先执行 winget 安装（不依赖 node）', async () => {
    if (!wingetAvailable()) return
    const r = await installDependency('pnpm', {
      exec: fakeExec({ 'install --id pnpm.pnpm -e --accept-source-agreements --accept-package-agreements --silent': { ok: true, out: '' } }),
    })
    expect(r.ok).toBe(true)
    expect(r.message).toContain('pnpm 已安装')
  })

  it('pnpm winget 安装失败时退回 npm 全局安装', async () => {
    if (!wingetAvailable()) return
    const r = await installDependency('pnpm', {
      exec: fakeExec({
        'install --id pnpm.pnpm -e --accept-source-agreements --accept-package-agreements --silent': { ok: false, err: 'source unavailable' },
        'install -g pnpm': { ok: true, out: '' },
      }),
    })
    expect(r.ok).toBe(true)
  })

  it('非 Windows 平台返回手动指引（node 除外：node 走便携版）', async () => {
    if (process.platform === 'win32') return
    const r = await installDependency('git')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('手动安装')
  })
})

describe('镜像版本排序（git-for-windows windows.N）', () => {
  it('compareVer 支持多段版本号且 windows.N 参与比较', () => {
    expect(compareVer('2.55.0.5', '2.55.0.4')).toBeGreaterThan(0)
    expect(compareVer('2.55.0.4', '2.55.0.5')).toBeLessThan(0)
    expect(compareVer('2.55.0.5', '2.55.0.5')).toBe(0)
    expect(compareVer('2.55.1', '2.55.0.9')).toBeGreaterThan(0) // 主版本优先于 windows.N
    expect(compareVer('2.54.0.9', '2.55.0.1')).toBeLessThan(0)
  })

  it('gitDirVer 把 v2.x.windows.N/ 归一化为 x.y.z.N', () => {
    expect(gitDirVer('v2.55.0.windows.5/')).toBe('2.55.0.5')
    expect(gitDirVer('v2.55.0.windows.1/')).toBe('2.55.0.1')
  })

  it('目录排序：最新 windows.N 排最前，而非数组序首个', () => {
    const dirs = ['v2.14.4.windows.3/', 'v2.55.0.windows.1/', 'v2.55.0.windows.2/', 'v2.55.0.windows.3/', 'v2.55.0.windows.4/', 'v2.55.0.windows.5/']
    const sorted = [...dirs].sort((a, b) => compareVer(gitDirVer(b), gitDirVer(a)))
    expect(sorted[0]).toBe('v2.55.0.windows.5/')
    expect(sorted[1]).toBe('v2.55.0.windows.4/')
    expect(sorted[sorted.length - 1]).toBe('v2.14.4.windows.3/')
  })
})
