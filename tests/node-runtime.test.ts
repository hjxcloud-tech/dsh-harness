import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyNodeRuntimeEnv,
  applyNodeRuntimeToProcess,
  defaultNodeRuntimeRoot,
  discoverLocalNodeCandidates,
  ensureNodeRuntime,
  findExistingNodeRuntime,
  listManagedNodeInstalls,
  locateExtractedNodeDir,
  mergeNodePath,
  nodeBinDir,
  nodeExePath,
  nodeExtractAttempts,
  nodeInstallDir,
  nodeNpmPath,
  nodeRuntimeEnvPatch,
  nodeRuntimeNote,
  readDshNodeEngines,
  type LocalNodeCandidate,
  type NodeRuntime,
} from '../src/node-runtime'
import { nodeAssetFor, type NodeArchiveKind, type NodeIndexEntry } from '../src/node-version'
import { tempDir } from './temp-track'

const DSH_030 = '0.3.0-rc.2'
const RANGE_030 = '^24.22.3 || >=26.13.1'

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 在安装根下铺一个假便携 Node 目录（v<版本>/node.exe + npm）。 */
function makeManagedInstall(root: string, version: string, platform = 'win32'): string {
  const dir = join(root, `v${version}`)
  mkdirSync(join(dir, platform === 'win32' ? '' : 'bin'), { recursive: true })
  writeFileSync(nodeExePath(dir, platform), `fake-node-${version}`)
  writeFileSync(nodeNpmPath(dir, platform), 'fake-npm')
  return dir
}

/** 把 `node -v` 探测注入为「路径含 needle → 返回对应版本」。 */
function makeProbe(rules: Array<[needle: string, version: string]>, fallback = ''): (exe: string) => string {
  return (exe: string) => {
    for (const [needle, version] of rules) {
      if (exe.includes(needle)) return `v${version}`
    }
    return fallback === '' ? '' : `v${fallback}`
  }
}

interface NetOptions {
  version: string
  platform?: string
  arch?: string
  archiveBytes?: string
  failOfficial?: boolean
  corruptOfficial?: boolean
  corruptMirror?: boolean
  failAll?: boolean
  failShasums?: boolean
  shasumsMissingFile?: boolean
  index?: NodeIndexEntry[]
  shasumsHashOverride?: string
}

/** 假网络：返回 SHASUMS/index 文本 + 写压缩包到 dest，并记录调用顺序（verify mirror/fallback/checksum）。 */
function makeFakeNet(opts: NetOptions): {
  calls: string[]
  fetchText: (url: string, timeoutMs?: number) => Promise<string>
  downloadFile: (url: string, dest: string, onProgress?: (r: number, t: number) => void) => Promise<number>
} {
  const platform = opts.platform ?? 'win32'
  const arch = opts.arch ?? 'x64'
  const asset = nodeAssetFor(opts.version, platform, arch)
  if (asset === null) throw new Error('bad test asset')
  const bytes = Buffer.from(opts.archiveBytes ?? `ARCHIVE-${opts.version}`)
  const goodHash = opts.shasumsHashOverride ?? sha256(bytes)
  const calls: string[] = []
  const fetchText = async (url: string): Promise<string> => {
    calls.push(`GET ${url}`)
    if (opts.failAll === true) throw new Error('network unreachable')
    const official = url.includes('nodejs.org')
    if (opts.failOfficial === true && official) throw new Error('official blocked')
    if (url.endsWith('/index.json')) {
      return JSON.stringify(opts.index ?? [{ version: `v${opts.version}`, lts: 'LTS' }])
    }
    if (url.endsWith('/SHASUMS256.txt')) {
      if (opts.failShasums === true) throw new Error('shasums unavailable')
      if (opts.shasumsMissingFile === true) return `${goodHash}  some-other-file.zip\n`
      return `${goodHash}  ${asset.fileName}\n`
    }
    throw new Error(`unexpected fetch ${url}`)
  }
  const downloadFile = async (
    url: string,
    dest: string,
    onProgress?: (received: number, total: number) => void,
  ): Promise<number> => {
    calls.push(`DOWNLOAD ${url}`)
    if (opts.failAll === true) throw new Error('network unreachable')
    const official = url.includes('nodejs.org')
    if (opts.failOfficial === true && official) throw new Error('official blocked')
    const corrupt = (official && opts.corruptOfficial === true) || (!official && opts.corruptMirror === true)
    const data = corrupt ? Buffer.from('CORRUPTED-ARCHIVE') : bytes
    writeFileSync(dest, data)
    onProgress?.(data.length, data.length)
    return data.length
  }
  return { calls, fetchText, downloadFile }
}

/** 假解压：把 `node-v<版本>-<平台>-<架构>` 顶层目录 + node/npm 文件铺进 extractDir。 */
function makeFakeExtract(version: string, platform = 'win32', arch = 'x64'): (archive: string, destDir: string, kind: NodeArchiveKind) => Promise<void> {
  const asset = nodeAssetFor(version, platform, arch)
  if (asset === null) throw new Error('bad test asset')
  return async (_archive: string, destDir: string, _kind: NodeArchiveKind): Promise<void> => {
    const dir = join(destDir, asset.baseName)
    mkdirSync(join(dir, platform === 'win32' ? '' : 'bin'), { recursive: true })
    writeFileSync(nodeExePath(dir, platform), `fake-node-${version}`)
    writeFileSync(nodeNpmPath(dir, platform), 'fake-npm')
  }
}

const noLocal = (): LocalNodeCandidate[] => []

describe('路径布局与安装树 engines 读取', () => {
  it('便携 Node 目录布局：安装根 / v<版本> / node / npm（win 与 posix）', () => {
    expect(defaultNodeRuntimeRoot('C:\\Users\\u')).toBe(join('C:\\Users\\u', '.dsh-obsidian', 'node'))
    expect(nodeInstallDir('26.15.0', '/root')).toBe(join('/root', 'v26.15.0'))
    expect(nodeInstallDir('v26.15.0', '/root')).toBe(join('/root', 'v26.15.0'))
    expect(nodeExePath('/root/v26.15.0', 'win32')).toBe(join('/root/v26.15.0', 'node.exe'))
    expect(nodeExePath('/root/v26.15.0', 'linux')).toBe(join('/root/v26.15.0', 'bin', 'node'))
    expect(nodeBinDir('/root/v26.15.0', 'win32')).toBe('/root/v26.15.0')
    expect(nodeBinDir('/root/v26.15.0', 'darwin')).toBe(join('/root/v26.15.0', 'bin'))
    expect(nodeNpmPath('/root/v26.15.0', 'win32')).toBe(join('/root/v26.15.0', 'npm.cmd'))
    expect(nodeNpmPath('/root/v26.15.0', 'linux')).toBe(join('/root/v26.15.0', 'bin', 'npm'))
  })

  it('readDshNodeEngines：全局包 / 仓库根 / 坏包 / 非官方包', () => {
    const tree = tempDir('dsh-node-engines-')
    // 1) 全局包布局 <root>/lib/node_modules/@deepseek-ai/dsh/package.json
    const pkgDir = join(tree, 'lib', 'node_modules', '@deepseek-ai', 'dsh')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.2', engines: { node: RANGE_030 } }),
    )
    expect(readDshNodeEngines(tree)).toBe(RANGE_030)
    // 2) 仓库根（@deepseek-ai/dsh-root）
    const repo = tempDir('dsh-node-engines-repo-')
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-root', engines: { node: '>=24.9.0' } }),
    )
    expect(readDshNodeEngines(repo)).toBe('>=24.9.0')
    // 3) 非官方包名 / 坏 JSON / 空目录 → ''
    const other = tempDir('dsh-node-engines-other-')
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: '@x1a0f3n9/dsh-fake', engines: { node: '>=1.0.0' } }))
    expect(readDshNodeEngines(other)).toBe('')
    const broken = tempDir('dsh-node-engines-broken-')
    writeFileSync(join(broken, 'package.json'), '{not json')
    expect(readDshNodeEngines(broken)).toBe('')
    expect(readDshNodeEngines('')).toBe('')
  })
})

describe('已有 Node 复用（不联网、不重复下载）', () => {
  it('已有满足范围的便携 Node → 复用，且不触发网络/解压', async () => {
    const root = tempDir('dsh-node-reuse-')
    const dir = makeManagedInstall(root, '26.15.0')
    const steps: string[] = []
    let netCalls = 0
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      findLocalNodes: noLocal,
      probeNodeVersion: makeProbe([['v26.15.0', '26.15.0']]),
      fetchText: async () => {
        netCalls += 1
        throw new Error('should not fetch')
      },
      downloadFile: async () => {
        netCalls += 1
        throw new Error('should not download')
      },
      onStep: (s) => steps.push(s),
    })
    expect(res.ok).toBe(true)
    expect(res.action).toBe('reused-managed')
    expect(res.runtime).toMatchObject({
      version: '26.15.0',
      nodeExe: nodeExePath(dir, 'win32'),
      binDir: dir,
      managed: true,
      source: 'managed',
      range: RANGE_030,
    })
    expect(netCalls).toBe(0)
    expect(res.message).toContain('26.15.0')
    expect(steps.some((s) => s.includes('Node.js'))).toBe(true)
  })

  it('多个便携版本：优先实测目标版本（0.3.x → 26.15.0；0.2.2 线 → 24.22.3）', async () => {
    const root = tempDir('dsh-node-prefer-')
    makeManagedInstall(root, '24.22.3')
    makeManagedInstall(root, '26.15.0')
    const probe = makeProbe([
      ['v26.15.0', '26.15.0'],
      ['v24.22.3', '24.22.3'],
    ])
    const r030 = await ensureNodeRuntime({ dshVersion: DSH_030, installRoot: root, platform: 'win32', findLocalNodes: noLocal, probeNodeVersion: probe })
    expect(r030.runtime?.version).toBe('26.15.0')
    const r022 = await ensureNodeRuntime({ dshVersion: '0.2.2-rc.5', installRoot: root, platform: 'win32', findLocalNodes: noLocal, probeNodeVersion: probe })
    expect(r022.runtime?.version).toBe('24.22.3')
    expect(r022.runtime?.range).toBe('>=24.9.0')
  })

  it('目录名与可执行文件版本不符的便携目录不被信任 → 回退本机 Node', async () => {
    const root = tempDir('dsh-node-mismatch-managed-')
    makeManagedInstall(root, '26.15.0')
    const localDir = tempDir('dsh-node-local-')
    const localExe = join(localDir, 'node.exe')
    writeFileSync(localExe, 'local-node')
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      findLocalNodes: () => [{ exe: localExe, binDir: localDir }],
      // 便携目录 v26.15.0 里的 node 实际报 26.14.0（半装/被替换）；本机 node 报 26.15.0
      probeNodeVersion: (exe) => (exe === localExe ? 'v26.15.0' : 'v26.14.0'),
    })
    expect(res.ok).toBe(true)
    expect(res.action).toBe('used-local')
    expect(res.runtime).toMatchObject({ version: '26.15.0', managed: false, nodeExe: localExe })
  })

  it('本机 Node 满足范围 → 直接使用本机，不下载', async () => {
    const root = tempDir('dsh-node-local-only-')
    const localDir = tempDir('dsh-node-local2-')
    const localExe = join(localDir, 'node.exe')
    writeFileSync(localExe, 'local-node')
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      findLocalNodes: () => [{ exe: localExe, binDir: localDir }],
      probeNodeVersion: makeProbe([['local2', '26.15.0']]),
    })
    expect(res.ok).toBe(true)
    expect(res.action).toBe('used-local')
    expect(res.runtime).toMatchObject({ version: '26.15.0', managed: false, nodeExe: localExe, binDir: localDir })
    expect(res.runtime?.range).toBe(RANGE_030)
    expect(readdirSync(root)).toEqual([]) // 没有下载/落盘
  })

  it('本机 Node 不满足（22.22.2）→ 不走本机；listManagedNodeInstalls 按版本新→旧', async () => {
    const root = tempDir('dsh-node-scan-')
    makeManagedInstall(root, '24.22.3')
    makeManagedInstall(root, '26.15.0')
    mkdirSync(join(root, 'not-a-version'))
    const installs = listManagedNodeInstalls(root, 'win32')
    expect(installs.map((x) => x.version)).toEqual(['26.15.0', '24.22.3'])
    // 22.22.2 本机不满足 0.3.x：会进入下载流程（这里用空索引 + 离线候选验证失败分类）
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: tempDir('dsh-node-empty-'),
      platform: 'win32',
      findLocalNodes: () => [{ exe: join(tempDir('dsh-node-22-'), 'node.exe'), binDir: '' }],
      probeNodeVersion: () => 'v22.22.2',
      index: [],
    })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('no-target')
  })

  it('安装树 manifest 的 engines 优先于版本表：要求 >=28 时本机 26.15 不再算满足', async () => {
    const tree = tempDir('dsh-node-tree-')
    const pkgDir = join(tree, 'node_modules', '@deepseek-ai', 'dsh')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', engines: { node: '>=28.0.0' } }))
    const localDir = tempDir('dsh-node-local28-')
    const localExe = join(localDir, 'node.exe')
    writeFileSync(localExe, 'local-node')
    const findOpts = {
      dshVersion: DSH_030,
      installDir: tree,
      installRoot: tempDir('dsh-node-empty-root-'),
      platform: 'win32',
      findLocalNodes: () => [{ exe: localExe, binDir: localDir }],
      probeNodeVersion: () => 'v26.15.0',
    }
    expect(await findExistingNodeRuntime(findOpts)).toBeNull()
    // 不传 installDir 时按版本表（0.3.0-rc.2）→ 本机 26.15.0 满足
    expect((await findExistingNodeRuntime({ ...findOpts, installDir: undefined }))?.version).toBe('26.15.0')
  })
})

describe('下载 → 校验 → 解压 → 验证（注入网络/解压）', () => {
  it('本机不满足时下载实测目标 26.15.0：SHA256 校验、解压、版本核对、落盘到安装根、清理 staging', async () => {
    const root = tempDir('dsh-node-download-')
    const localDir = tempDir('dsh-node-local22-')
    const localExe = join(localDir, 'node.exe')
    writeFileSync(localExe, 'local-node')
    const net = makeFakeNet({ version: '26.15.0' })
    const steps: Array<{ step: string; pct?: number }> = []
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      arch: 'x64',
      findLocalNodes: () => [{ exe: localExe, binDir: localDir }],
      probeNodeVersion: (exe) => {
        if (exe === localExe) return 'v22.22.2'
        return 'v26.15.0'
      },
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
      onStep: (step, pct) => steps.push({ step, pct }),
    })
    expect(res.ok, res.message).toBe(true)
    expect(res.action).toBe('downloaded')
    expect(res.errorCode).toBeUndefined()
    const rt = res.runtime
    expect(rt).toMatchObject({
      version: '26.15.0',
      managed: true,
      source: 'managed',
      nodeExe: join(root, 'v26.15.0', 'node.exe'),
      binDir: join(root, 'v26.15.0'),
      range: RANGE_030,
    })
    expect(rt?.npmExe).toBe(join(root, 'v26.15.0', 'npm.cmd'))
    expect(existsSync(join(root, 'v26.15.0', 'node.exe'))).toBe(true)
    expect(existsSync(join(root, 'v26.15.0', 'npm.cmd'))).toBe(true)
    // staging 清理干净：安装根只剩最终版本目录
    expect(readdirSync(root)).toEqual(['v26.15.0'])
    // 调用顺序：官方 SHASUMS → 官方下载（镜像未用）
    expect(net.calls).toEqual([
      'GET https://nodejs.org/dist/v26.15.0/SHASUMS256.txt',
      'DOWNLOAD https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip',
    ])
    // 证据：attempts 记录校验通过的 hash（供安装结果/诊断/e2e 核对）
    expect((res.attempts ?? []).some((a) => a.includes('nodejs.org') && a.includes('SHA256 校验通过') && a.includes(sha256('ARCHIVE-26.15.0')))).toBe(true)
    // 进度：下载 8→20、校验 21、解压 22、验证 23、就绪 24；且单调不回退
    const pcts = steps.map((s) => s.pct ?? -1).filter((p) => p >= 0)
    expect(pcts.length).toBeGreaterThanOrEqual(5)
    for (let i = 1; i < pcts.length; i += 1) expect(pcts[i] ?? 0).toBeGreaterThanOrEqual(pcts[i - 1] ?? 0)
    expect(steps.some((s) => s.step.includes('SHA256'))).toBe(true)
    expect(steps.some((s) => s.step.includes('26.15.0'))).toBe(true)
  })

  it('forceDownload：即使本机/便携已满足也重新下载；targetVersion 可指定备选版本', async () => {
    const root = tempDir('dsh-node-force-')
    makeManagedInstall(root, '26.15.0')
    const net = makeFakeNet({ version: '24.22.3' })
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      targetVersion: '24.22.3',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: makeProbe([['v24.22.3', '24.22.3']]),
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('24.22.3'),
    })
    expect(res.ok, res.message).toBe(true)
    expect(res.action).toBe('downloaded')
    expect(res.runtime?.version).toBe('24.22.3')
    expect(existsSync(join(root, 'v24.22.3', 'node.exe'))).toBe(true)
    expect(existsSync(join(root, 'v26.15.0', 'node.exe'))).toBe(true) // 旧版本目录保留
  })

  it('官方源失败 → 自动回退 npmmirror（SHASUMS 与压缩包都回退）', async () => {
    const root = tempDir('dsh-node-mirror-')
    const net = makeFakeNet({ version: '26.15.0', failOfficial: true })
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(res.ok, res.message).toBe(true)
    expect(res.runtime?.version).toBe('26.15.0')
    expect(net.calls).toEqual([
      'GET https://nodejs.org/dist/v26.15.0/SHASUMS256.txt',
      'GET https://npmmirror.com/mirrors/node/v26.15.0/SHASUMS256.txt',
      'DOWNLOAD https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip',
      'DOWNLOAD https://npmmirror.com/mirrors/node/v26.15.0/node-v26.15.0-win-x64.zip',
    ])
  })

  it('官方包 SHA256 不匹配 → 换镜像重试成功（校验失败不静默放行）', async () => {
    const root = tempDir('dsh-node-mirror-checksum-')
    const net = makeFakeNet({ version: '26.15.0', corruptOfficial: true })
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(res.ok, res.message).toBe(true)
    expect(res.runtime?.version).toBe('26.15.0')
    expect(net.calls).toContain('DOWNLOAD https://npmmirror.com/mirrors/node/v26.15.0/node-v26.15.0-win-x64.zip')
  })

  it('所有源 SHA256 都不匹配 → checksum 失败，不落盘、不留 staging', async () => {
    const root = tempDir('dsh-node-bad-hash-')
    const net = makeFakeNet({ version: '26.15.0', corruptOfficial: true, corruptMirror: true })
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('checksum')
    expect(res.message).toContain('SHA256')
    expect(existsSync(join(root, 'v26.15.0'))).toBe(false)
    expect(readdirSync(root)).toEqual([])
    expect(net.calls.filter((c) => c.startsWith('DOWNLOAD')).length).toBe(2) // 官方 + 镜像都试过
  })

  it('SHASUMS 清单缺目标文件 → checksum 失败且不下载；清单全部拉不到 → network 失败', async () => {
    const root1 = tempDir('dsh-node-noshasum-')
    const net1 = makeFakeNet({ version: '26.15.0', shasumsMissingFile: true })
    const r1 = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root1,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net1.fetchText,
      downloadFile: net1.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(r1.ok).toBe(false)
    expect(r1.errorCode).toBe('checksum')
    expect(net1.calls.some((c) => c.startsWith('DOWNLOAD'))).toBe(false)
    expect(existsSync(join(root1, 'v26.15.0'))).toBe(false)

    const root2 = tempDir('dsh-node-noshasum-net-')
    const net2 = makeFakeNet({ version: '26.15.0', failShasums: true })
    const r2 = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root2,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net2.fetchText,
      downloadFile: net2.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(r2.ok).toBe(false)
    expect(r2.errorCode).toBe('network')
    expect(r2.message).toContain('SHA256')
    expect(existsSync(join(root2, 'v26.15.0'))).toBe(false)
  })

  it('网络全断 → network 失败；解压抛错 → extract 失败；解压无 node 目录 → extract 失败', async () => {
    const net = makeFakeNet({ version: '26.15.0', failAll: true })
    const rNet = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: tempDir('dsh-node-netdown-'),
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(rNet.ok).toBe(false)
    expect(rNet.errorCode).toBe('network')

    const root2 = tempDir('dsh-node-extractfail-')
    const net2 = makeFakeNet({ version: '26.15.0' })
    const r2 = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root2,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net2.fetchText,
      downloadFile: net2.downloadFile,
      extract: async () => {
        throw new Error('bad zip')
      },
    })
    expect(r2.ok).toBe(false)
    expect(r2.errorCode).toBe('extract')
    expect(r2.message).toContain('解压')
    expect(existsSync(join(root2, 'v26.15.0'))).toBe(false)
    expect(readdirSync(root2)).toEqual([])

    const root3 = tempDir('dsh-node-extractempty-')
    const net3 = makeFakeNet({ version: '26.15.0' })
    const r3 = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root3,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: net3.fetchText,
      downloadFile: net3.downloadFile,
      extract: async (_a, destDir) => {
        mkdirSync(join(destDir, 'unrelated'), { recursive: true })
      },
    })
    expect(r3.ok).toBe(false)
    expect(r3.errorCode).toBe('extract')
  })

  it('解压出的 Node 版本不符 → version-mismatch，不落盘', async () => {
    const root = tempDir('dsh-node-versionmismatch-')
    const net = makeFakeNet({ version: '26.15.0' })
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.14.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('26.15.0'),
    })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('version-mismatch')
    expect(res.message).toContain('版本不符')
    expect(existsSync(join(root, 'v26.15.0'))).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('不支持的平台/架构 → unsupported-platform，且不触网', async () => {
    let netCalls = 0
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: tempDir('dsh-node-unsupported-'),
      platform: 'aix',
      arch: 'ppc64',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: async () => {
        netCalls += 1
        return ''
      },
      downloadFile: async () => {
        netCalls += 1
        return 0
      },
    })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('unsupported-platform')
    expect(res.message).toContain('不支持')
    expect(netCalls).toBe(0)
  })

  it('表外范围查在线索引选最高 LTS；索引为空 → no-target；离线且无可复用 → network', async () => {
    const index: NodeIndexEntry[] = [
      { version: '28.3.0', lts: 'Future' },
      { version: '28.2.0', lts: 'Future' },
      { version: '27.0.0', lts: false },
    ]
    const net = makeFakeNet({ version: '28.3.0', index, archiveBytes: 'FUTURE-ARCHIVE' })
    const root = tempDir('dsh-node-future-')
    const res = await ensureNodeRuntime({
      dshVersion: DSH_030,
      engines: '>=28.0.0',
      installRoot: root,
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v28.3.0',
      fetchText: net.fetchText,
      downloadFile: net.downloadFile,
      extract: makeFakeExtract('28.3.0'),
    })
    // 测试假网络只发 28.3.0 的 SHASUMS/压缩包；index.json 也由它返回
    expect(res.ok, res.message).toBe(true)
    expect(res.runtime?.version).toBe('28.3.0')
    expect(net.calls[0]).toBe('GET https://nodejs.org/dist/index.json')
    expect(net.calls).toContain('GET https://nodejs.org/dist/v28.3.0/SHASUMS256.txt')

    const rNoTarget = await ensureNodeRuntime({
      dshVersion: DSH_030,
      engines: '>=28.0.0',
      installRoot: tempDir('dsh-node-notarget-'),
      platform: 'win32',
      forceDownload: true,
      findLocalNodes: noLocal,
      index: [],
      probeNodeVersion: () => 'v28.3.0',
    })
    expect(rNoTarget.ok).toBe(false)
    expect(rNoTarget.errorCode).toBe('no-target')

    let offlineNet = 0
    const rOffline = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: tempDir('dsh-node-offline-'),
      platform: 'win32',
      offline: true,
      findLocalNodes: noLocal,
      probeNodeVersion: () => 'v26.15.0',
      fetchText: async () => {
        offlineNet += 1
        throw new Error('offline')
      },
      downloadFile: async () => {
        offlineNet += 1
        return 0
      },
    })
    expect(rOffline.ok).toBe(false)
    expect(rOffline.errorCode).toBe('network')
    expect(rOffline.message).toContain('离线')
    expect(offlineNet).toBe(0)

    // 离线但有可用便携 Node → 复用成功，不触网
    const rootOff = tempDir('dsh-node-offline-reuse-')
    makeManagedInstall(rootOff, '26.15.0')
    const rOffOk = await ensureNodeRuntime({
      dshVersion: DSH_030,
      installRoot: rootOff,
      platform: 'win32',
      offline: true,
      findLocalNodes: noLocal,
      probeNodeVersion: makeProbe([['v26.15.0', '26.15.0']]),
    })
    expect(rOffOk.ok).toBe(true)
    expect(rOffOk.action).toBe('reused-managed')
  })

  it('findExistingNodeRuntime：便携优先、本机兜底、无满足返回 null；不下载', async () => {
    const root = tempDir('dsh-node-find-')
    const localDir = tempDir('dsh-node-find-local-')
    const localExe = join(localDir, 'node.exe')
    writeFileSync(localExe, 'local-node')
    const base = {
      dshVersion: DSH_030,
      installRoot: root,
      platform: 'win32',
      findLocalNodes: () => [{ exe: localExe, binDir: localDir }],
      probeNodeVersion: (exe: string) => (exe === localExe ? 'v26.15.0' : 'v26.15.0'),
    }
    expect((await findExistingNodeRuntime(base))?.source).toBe('local')
    makeManagedInstall(root, '26.15.0')
    expect((await findExistingNodeRuntime(base))?.source).toBe('managed')
    expect(await findExistingNodeRuntime({ ...base, dshVersion: '0.3.0-rc.2', engines: '>=99.0.0' })).toBeNull()
  })
})

describe('环境片段 / 路径 / 解压方案 / 文案证据', () => {
  const winManaged: NodeRuntime = {
    version: '26.15.0',
    nodeExe: 'C:\\Users\\u\\.dsh-obsidian\\node\\v26.15.0\\node.exe',
    binDir: 'C:\\Users\\u\\.dsh-obsidian\\node\\v26.15.0',
    npmExe: 'C:\\Users\\u\\.dsh-obsidian\\node\\v26.15.0\\npm.cmd',
    managed: true,
    source: 'managed',
    range: RANGE_030,
    dshVersion: DSH_030,
  }

  it('mergeNodePath / applyNodeRuntimeEnv：PATH 前置、去重、DSH_NODE_EXECUTABLE；Windows 不设 NPM_CONFIG_PREFIX', () => {
    expect(mergeNodePath('C:\\n', 'C:\\Windows;C:\\n;C:\\Tools', 'win32')).toBe('C:\\n;C:\\Windows;C:\\Tools')
    const env = applyNodeRuntimeEnv({ PATH: 'C:\\Windows;C:\\Tools', Path: 'C:\\Windows;C:\\Tools', FOO: 'bar' }, winManaged, 'win32')
    expect(env.PATH).toBe('C:\\Users\\u\\.dsh-obsidian\\node\\v26.15.0;C:\\Windows;C:\\Tools')
    expect(env.Path).toBe(env.PATH)
    expect(env.DSH_NODE_EXECUTABLE).toBe(winManaged.nodeExe)
    expect(env.FOO).toBe('bar')
    expect(env.NPM_CONFIG_PREFIX).toBeUndefined()
    // 幂等：重复应用不重复前置
    const env2 = applyNodeRuntimeEnv({ PATH: env.PATH ?? '' }, winManaged, 'win32')
    expect(env2.PATH?.split(';').filter((p) => p === winManaged.binDir).length).toBe(1)
    // 不改入参
    const base = { PATH: 'C:\\Windows' }
    applyNodeRuntimeEnv(base, winManaged, 'win32')
    expect(base.PATH).toBe('C:\\Windows')
  })

  it('POSIX 便携版：PATH 用冒号；NPM_CONFIG_PREFIX=安装根（让 dsh-identity 能定位全局包）；本机版不设', () => {
    const posixManaged: NodeRuntime = {
      ...winManaged,
      nodeExe: '/home/u/.dsh-obsidian/node/v26.15.0/bin/node',
      binDir: '/home/u/.dsh-obsidian/node/v26.15.0/bin',
      npmExe: '/home/u/.dsh-obsidian/node/v26.15.0/bin/npm',
    }
    const env = applyNodeRuntimeEnv({ PATH: '/usr/bin:/bin' }, posixManaged, 'linux')
    expect(env.PATH).toBe('/home/u/.dsh-obsidian/node/v26.15.0/bin:/usr/bin:/bin')
    expect(env.NPM_CONFIG_PREFIX).toBe('/home/u/.dsh-obsidian/node/v26.15.0')
    const posixLocal: NodeRuntime = { ...posixManaged, managed: false, source: 'local', nodeExe: '/usr/bin/node', binDir: '/usr/bin', npmExe: '/usr/bin/npm' }
    const envLocal = applyNodeRuntimeEnv({ PATH: '/usr/bin:/bin' }, posixLocal, 'linux')
    expect(envLocal.PATH).toBe('/usr/bin:/bin')
    expect(envLocal.NPM_CONFIG_PREFIX).toBeUndefined()
  })

  it('nodeRuntimeEnvPatch 只返回片段；applyNodeRuntimeToProcess 写回 process.env 并失效 PATH 缓存', () => {
    const patch = nodeRuntimeEnvPatch(winManaged, { PATH: 'C:\\Windows' }, 'win32')
    expect(Object.keys(patch).sort()).toEqual(['DSH_NODE_EXECUTABLE', 'PATH', 'Path'])
    const saved = {
      PATH: process.env.PATH,
      Path: process.env.Path,
      DSH_NODE_EXECUTABLE: process.env.DSH_NODE_EXECUTABLE,
      NPM_CONFIG_PREFIX: process.env.NPM_CONFIG_PREFIX,
    }
    try {
      applyNodeRuntimeToProcess(winManaged, process.platform)
      expect(process.env.DSH_NODE_EXECUTABLE).toBe(winManaged.nodeExe)
      const pathKey = process.platform === 'win32' ? 'PATH' : 'PATH'
      expect(String(process.env[pathKey] ?? '').split(process.platform === 'win32' ? ';' : ':')[0]).toBe(winManaged.binDir)
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('解压尝试顺序：Windows zip 用系统 tar.exe → PowerShell Expand-Archive；POSIX tar.gz 用 tar -xzf', () => {
    const win = nodeExtractAttempts('win32', 'zip', 'C:\\tmp\\a b.zip', 'C:\\tmp\\out', { SystemRoot: 'C:\\Windows' })
    expect(win.length).toBe(2)
    expect(win[0]?.args).toEqual(['-xf', 'C:\\tmp\\a b.zip', '-C', 'C:\\tmp\\out'])
    expect(win[0]?.command.toLowerCase()).toMatch(/tar(\.exe)?$/)
    expect(win[1]).toMatchObject({ command: 'powershell.exe' })
    expect(win[1]?.args.join(' ')).toContain('Expand-Archive')
    expect(win[1]?.args.join(' ')).toContain("'C:\\tmp\\a b.zip'")
    expect(win[1]?.args.join(' ')).toContain("'C:\\tmp\\out'")

    const linux = nodeExtractAttempts('linux', 'tar.gz', '/tmp/node.tar.gz', '/tmp/out')
    expect(linux).toEqual([{ command: 'tar', args: ['-xzf', '/tmp/node.tar.gz', '-C', '/tmp/out'], label: 'tar -xzf' }])
    const mac = nodeExtractAttempts('darwin', 'tar.gz', '/tmp/node.tar.gz', '/tmp/out')
    expect(mac[0]?.args).toEqual(['-xzf', '/tmp/node.tar.gz', '-C', '/tmp/out'])
    const winTar = nodeExtractAttempts('win32', 'tar.gz', 'C:\\tmp\\a.tar.gz', 'C:\\tmp\\out')
    expect(winTar[0]?.args).toEqual(['-xzf', 'C:\\tmp\\a.tar.gz', '-C', 'C:\\tmp\\out'])
  })

  it('locateExtractedNodeDir：优先期望顶层目录，其次任意含 node 的子目录', () => {
    const extract = tempDir('dsh-node-extract-locate-')
    const asset = nodeAssetFor('26.15.0', 'win32', 'x64')
    expect(asset).not.toBeNull()
    if (asset === null) return
    mkdirSync(join(extract, 'weird-name'), { recursive: true })
    writeFileSync(nodeExePath(join(extract, 'weird-name'), 'win32'), 'x')
    expect(locateExtractedNodeDir(extract, asset, 'win32')).toBe(join(extract, 'weird-name'))
    const expected = join(extract, asset.distDirName)
    mkdirSync(expected, { recursive: true })
    writeFileSync(nodeExePath(expected, 'win32'), 'x')
    expect(locateExtractedNodeDir(extract, asset, 'win32')).toBe(expected)
    expect(locateExtractedNodeDir(tempDir('dsh-node-extract-empty-'), asset, 'win32')).toBeNull()
  })

  it('discoverLocalNodeCandidates：真实环境能找到当前 node（纯 Node 进程下 process.execPath 也是候选）', () => {
    const cands = discoverLocalNodeCandidates()
    expect(cands.length).toBeGreaterThan(0)
    expect(cands.every((c) => c.exe !== '')).toBe(true)
    expect(cands.some((c) => existsSync(c.exe))).toBe(true)
  })

  it('nodeRuntimeNote：带版本与来源（便携/本机）', () => {
    expect(nodeRuntimeNote({ version: '26.15.0', managed: true })).toContain('26.15.0')
    expect(nodeRuntimeNote({ version: '26.15.0', managed: true })).toContain('便携')
    expect(nodeRuntimeNote({ version: '26.15.0', managed: false })).toContain('本机')
  })
})
