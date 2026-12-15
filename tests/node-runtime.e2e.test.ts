/**
 * 便携 Node 真实下载 e2e（**默认跳过**；显式 `DSH_NODE_E2E=1` 才跑）。
 *
 * 目的：用真实 nodejs.org / npmmirror 网络验证「下载 → SHA256 → 解压 → 版本校验 → 可运行 DSH」全链路，
 * 且**不污染用户目录**：安装根用临时目录（不写 ~/.dsh-obsidian），DSH_HOME 也指向临时目录，
 * 只读运行全局 DSH 的 `--version`（不安装任何包、不启动/重启服务）。
 *
 * 运行：`$env:DSH_NODE_E2E='1'; npm test -- tests/node-runtime.e2e.test.ts`
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyNodeRuntimeEnv,
  ensureNodeRuntime,
  httpsDownloadToFile,
  httpsGetText,
  listManagedNodeInstalls,
} from '../src/node-runtime'
import {
  NODE_INDEX_URLS,
  nodeRequirementForDsh,
  nodeShasumsUrls,
  parseNodeIndex,
  parseShasums,
  satisfiesNodeRange,
  selectNodeTarget,
  testedTargetForRange,
} from '../src/node-version'

const ENABLED = process.env['DSH_NODE_E2E'] === '1'
const DSH_030 = '0.3.0-rc.2'

/** 本机全局 DSH 包目录（Windows 在 %APPDATA%\npm；POSIX 常见 npm 全局根）；找不到返回 ''。 */
function findGlobalDshDir(): string {
  const roots: string[] = []
  if (process.platform === 'win32') {
    const appdata = process.env['APPDATA'] ?? ''
    if (appdata !== '') roots.push(join(appdata, 'npm', 'node_modules'))
  } else {
    roots.push('/usr/local/lib/node_modules', '/usr/lib/node_modules', '/opt/homebrew/lib/node_modules')
    roots.push(join(homedir(), '.npm-global', 'lib', 'node_modules'))
  }
  for (const root of roots) {
    const dir = join(root, '@deepseek-ai', 'dsh')
    if (existsSync(join(dir, 'package.json'))) return dir
  }
  return ''
}

describe.skipIf(!ENABLED)('便携 Node 真实下载 e2e（DSH_NODE_E2E=1）', () => {
  it('官方源下载 26.15.0 → 独立 SHA256 复核 → 解压 → node/dsh 真跑 → 二次复用', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-node-e2e-official-'))
    const steps: string[] = []
    try {
      const req = nodeRequirementForDsh(DSH_030)
      expect(req.range).toBe('^24.22.3 || >=26.13.1')
      const expectedTarget = testedTargetForRange(req.range)?.target ?? ''
      expect(expectedTarget).not.toBe('')
      expect(satisfiesNodeRange(expectedTarget, req.range)).toBe(true)

      // 独立抓一份 SHASUMS（与安装器内部同源），并在下载落盘后独立算 SHA256 交叉核对
      let archiveSha = ''
      let archiveBytes = 0
      const res = await ensureNodeRuntime({
        dshVersion: DSH_030,
        installRoot: root,
        forceDownload: true, // 真实下载：跳过本机/便携复用
        findLocalNodes: () => [],
        onStep: (step, pct) => steps.push(`${String(pct ?? '-')}% ${step}`),
        fetchText: (url, timeoutMs) => httpsGetText(url, timeoutMs),
        downloadFile: async (url, dest, onProgress) => {
          const bytes = await httpsDownloadToFile(url, dest, onProgress)
          archiveBytes = bytes
          archiveSha = createHash('sha256').update(readFileSync(dest)).digest('hex')
          return bytes
        },
      })
      expect(res.ok, res.message).toBe(true)
      expect(res.action).toBe('downloaded')
      expect(res.targetVersion).toBe(expectedTarget)
      const rt = res.runtime
      expect(rt).toBeDefined()
      if (rt === undefined) return
      expect(rt.version).toBe(expectedTarget)
      expect(rt.managed).toBe(true)
      expect(existsSync(rt.nodeExe)).toBe(true)
      expect(satisfiesNodeRange(rt.version, req.range)).toBe(true)
      // 独立 SHA256 证据：下载包的 hash 与官方 SHASUMS 一致，且安装器 attempts 记录了同一 hash
      const shasums = await httpsGetText(nodeShasumsUrls(expectedTarget)[0] ?? '', 20_000)
      const assetName = `node-v${expectedTarget}-${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'x64' ? 'x64' : process.arch}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`
      const expectedSha = parseShasums(shasums, assetName)
      expect(expectedSha).not.toBeNull()
      expect(archiveSha).toBe(expectedSha)
      expect(archiveBytes).toBeGreaterThan(30 * 1024 * 1024)
      expect((res.attempts ?? []).some((a) => a.includes('SHA256 校验通过') && a.includes(archiveSha))).toBe(true)
      // staging 清理干净，只剩 v<版本>
      expect(readdirSync(root)).toEqual([`v${expectedTarget}`])
      expect(listManagedNodeInstalls(root, process.platform).map((x) => x.version)).toEqual([expectedTarget])

      // 真跑：node -v / zstd 能力 / 全局 DSH --version（只读；DSH_HOME 指向临时目录）
      expect(execFileSync(rt.nodeExe, ['-v'], { encoding: 'utf8', timeout: 30_000 }).trim()).toBe(`v${expectedTarget}`)
      const zstd = execFileSync(
        rt.nodeExe,
        ['-e', "process.stdout.write(process.version+' '+typeof require('node:zlib').zstdDecompressSync)"],
        { encoding: 'utf8', timeout: 30_000 },
      ).trim()
      expect(zstd).toBe(`v${expectedTarget} function`)

      const globalDir = findGlobalDshDir()
      let dshEvidence = '(no global DSH on this machine; skipped)'
      if (globalDir !== '') {
        const pkg = JSON.parse(readFileSync(join(globalDir, 'package.json'), 'utf8')) as { version?: string; engines?: { node?: string } }
        const globalVersion = String(pkg.version ?? '')
        const binJs = join(globalDir, 'lib', 'bin.js')
        expect(existsSync(binJs)).toBe(true)
        const env = { ...applyNodeRuntimeEnv(process.env, rt), DSH_HOME: join(root, 'dsh-home') }
        const out = execFileSync(rt.nodeExe, [binJs, '--version'], { encoding: 'utf8', timeout: 120_000, env }).trim()
        dshEvidence = `global DSH ${globalVersion} --version => ${out.split(/\r?\n/).join(' / ')} (node ${expectedTarget})`
        expect(out).toContain(globalVersion)
        if (globalVersion === DSH_030) {
          // 交叉验证：本机全局 DSH 的 engines.node 与离线表一致
          expect(pkg.engines?.node).toBe(req.range)
        }
      }

      // 二次调用：复用已安装的便携 Node，不再下载（action=reused-managed；无进度下载步骤）
      const reuse = await ensureNodeRuntime({
        dshVersion: DSH_030,
        installRoot: root,
        findLocalNodes: () => [],
      })
      expect(reuse.ok, reuse.message).toBe(true)
      expect(reuse.action).toBe('reused-managed')
      expect(reuse.runtime?.nodeExe).toBe(rt.nodeExe)

      console.log('[e2e] target:', expectedTarget, '| range:', req.range, '| archive:', archiveBytes, 'bytes')
      console.log('[e2e] sha256:', archiveSha, '| shasums:', assetName)
      console.log('[e2e] steps:', steps.join(' | '))
      console.log('[e2e] dsh:', dshEvidence)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 900_000)

  it('官方源不可达 → 真实 npmmirror 回退下载 + 校验成功', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-node-e2e-mirror-'))
    const seen: string[] = []
    try {
      const res = await ensureNodeRuntime({
        dshVersion: DSH_030,
        installRoot: root,
        forceDownload: true,
        findLocalNodes: () => [],
        fetchText: async (url, timeoutMs) => {
          seen.push(`GET ${url}`)
          if (url.includes('nodejs.org')) throw new Error('simulated official outage')
          return httpsGetText(url, timeoutMs)
        },
        downloadFile: async (url, dest, onProgress) => {
          seen.push(`DOWNLOAD ${url}`)
          if (url.includes('nodejs.org')) throw new Error('simulated official outage')
          return httpsDownloadToFile(url, dest, onProgress)
        },
      })
      expect(res.ok, res.message).toBe(true)
      expect(res.action).toBe('downloaded')
      expect((res.attempts ?? []).some((a) => a.includes('npmmirror.com') && a.includes('SHA256 校验通过'))).toBe(true)
      expect(res.runtime?.nodeExe.includes(root)).toBe(true)
      expect(existsSync(res.runtime?.nodeExe ?? '')).toBe(true)
      expect(seen.some((s) => s.includes('nodejs.org'))).toBe(true)
      expect(seen.some((s) => s.includes('npmmirror.com'))).toBe(true)
      console.log('[e2e] mirror fallback:', res.runtime?.version, '| attempts:', (res.attempts ?? []).join(' ; '))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 900_000)

  it('元数据交叉验证：在线 nodejs.org index.json 可达，0.3.x 目标选择与离线表一致', async () => {
    const req = nodeRequirementForDsh(DSH_030)
    const text = await httpsGetText(NODE_INDEX_URLS[0] ?? '', 20_000)
    const index = parseNodeIndex(text)
    expect(index).not.toBeNull()
    expect(index?.length ?? 0).toBeGreaterThan(50)
    const fromIndex = selectNodeTarget(req.range, { index: index ?? [] })
    expect(fromIndex).not.toBeNull()
    expect(fromIndex?.version).toBe(testedTargetForRange(req.range)?.target)
    const expected = testedTargetForRange(req.range)?.target ?? ''
    const entry = (index ?? []).find((e) => e.version === expected)
    expect(entry, `${expected} 应存在于在线 index`).toBeDefined()
    expect(entry?.lts).toBeTruthy()
    console.log('[e2e] index target:', fromIndex?.version, '| lts:', String(entry?.lts), '| date:', String(entry?.date))
  }, 120_000)
})
