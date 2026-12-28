import { describe, expect, it } from 'vitest'
import {
  compareNodeVersions,
  DSH_NODE_ENGINES,
  DSH_NODE_TABLE_VERIFIED_THROUGH,
  NODE_OFFLINE_VERSIONS,
  NODE_TARGET_TABLE,
  nodeAssetFor,
  nodeDistUrls,
  nodeRequirementForDsh,
  nodeShasumsUrls,
  normalizeNodeRange,
  parseNodeIndex,
  parseNodeRange,
  parseNodeVersion,
  parseNodeVersionOutput,
  parseShasums,
  satisfiesNodeRange,
  selectNodeTarget,
  testedTargetForRange,
} from '../src/node-version'

describe('semver 比较（含 DSH 预发布）', () => {
  it('解析版本号：v 前缀、预发布、build metadata、非法输入', () => {
    expect(parseNodeVersion('v26.15.0')).toEqual({ major: 26, minor: 15, patch: 0, prerelease: '' })
    expect(parseNodeVersion('0.3.0-rc.2')).toEqual({ major: 0, minor: 3, patch: 0, prerelease: 'rc.2' })
    expect(parseNodeVersion('0.2.3-alpha.1+build.7')).toEqual({ major: 0, minor: 2, patch: 3, prerelease: 'alpha.1' })
    expect(parseNodeVersion('24.x')).toBeNull()
    expect(parseNodeVersion('')).toBeNull()
  })

  it('预发布排序：0.3.0 > 0.3.0-rc.10 > 0.3.0-rc.2 > 0.3.0-rc.1 > 0.2.2-rc.5', () => {
    const sorted = ['0.3.0-rc.2', '0.3.0', '0.3.0-rc.10', '0.3.0-rc.1', '0.2.2-rc.5'].sort(compareNodeVersions)
    expect(sorted).toEqual(['0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.10', '0.3.0'])
    expect(compareNodeVersions('26.15.0', '26.13.1')).toBe(1)
    expect(compareNodeVersions('26.15.0', 'v26.15.0')).toBe(0)
    expect(compareNodeVersions('0.2.3-alpha.2', '0.2.3-alpha.1')).toBe(1)
  })
})

describe('satisfiesNodeRange：DSH engines 范围', () => {
  const RANGE_030 = '^24.22.3 || >=26.13.1'

  it('0.3.0-rc.2 的 engines ^24.22.3 || >=26.13.1', () => {
    // 24.22.3 起（含）到 25.0.0 之前
    expect(satisfiesNodeRange('24.22.3', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('24.23.0', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('24.24.0', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('24.22.2', RANGE_030)).toBe(false)
    // 26.13.1 起（含）；25.x 不在范围
    expect(satisfiesNodeRange('26.13.1', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('26.15.0', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('27.0.0', RANGE_030)).toBe(true)
    expect(satisfiesNodeRange('26.13.0', RANGE_030)).toBe(false)
    expect(satisfiesNodeRange('25.99.0', RANGE_030)).toBe(false)
    // 旧 LTS 不满足
    expect(satisfiesNodeRange('22.22.2', RANGE_030)).toBe(false)
    expect(satisfiesNodeRange('22.24.0', RANGE_030)).toBe(false)
    expect(satisfiesNodeRange('v26.15.0', RANGE_030)).toBe(true)
  })

  it('0.2.2 线 >=24.9.0 与旧版默认 >=22.15.0', () => {
    expect(satisfiesNodeRange('24.9.0', '>=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('24.8.9', '>=24.9.0')).toBe(false)
    expect(satisfiesNodeRange('26.15.0', '>=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('22.15.0', '>=22.15.0')).toBe(true)
    expect(satisfiesNodeRange('22.14.9', '>=22.15.0')).toBe(false)
  })

  it('caret / tilde / 通配 / 连字符 / AND / 空格写法', () => {
    expect(satisfiesNodeRange('24.22.3', '^24.22.3')).toBe(true)
    expect(satisfiesNodeRange('24.99.0', '^24.22.3')).toBe(true)
    expect(satisfiesNodeRange('25.0.0', '^24.22.3')).toBe(false)
    expect(satisfiesNodeRange('0.2.9', '^0.2.3')).toBe(true)
    expect(satisfiesNodeRange('0.3.0', '^0.2.3')).toBe(false)
    expect(satisfiesNodeRange('0.0.4', '^0.0.3')).toBe(false)
    expect(satisfiesNodeRange('0.0.3', '^0.0.3')).toBe(true)
    expect(satisfiesNodeRange('24.22.9', '~24.22.3')).toBe(true)
    expect(satisfiesNodeRange('24.23.0', '~24.22.3')).toBe(false)
    expect(satisfiesNodeRange('24.22.1', '24.22.x')).toBe(true)
    expect(satisfiesNodeRange('24.23.1', '24.22.x')).toBe(false)
    expect(satisfiesNodeRange('24.22.0', '24.22.x')).toBe(true)
    expect(satisfiesNodeRange('25.0.0', '24.22.x')).toBe(false)
    expect(satisfiesNodeRange('24.9.1', '24')).toBe(true)
    expect(satisfiesNodeRange('25.0.0', '24')).toBe(false)
    expect(satisfiesNodeRange('24.22.3', '*')).toBe(true)
    expect(satisfiesNodeRange('24.22.5', '>=24.22.3 <25.0.0')).toBe(true)
    expect(satisfiesNodeRange('25.0.0', '>=24.22.3 <25.0.0')).toBe(false)
    expect(satisfiesNodeRange('24.23.0', '24.22.3 - 24.24.0')).toBe(true)
    expect(satisfiesNodeRange('24.24.1', '24.22.3 - 24.24.0')).toBe(false)
    expect(satisfiesNodeRange('26.15.0', '>= 26.13.1')).toBe(true)
    expect(satisfiesNodeRange('26.15.0', '^24.22.3||>=26.13.1')).toBe(true)
  })

  it('非法范围/预发布候选：一律 false（不静默放行）', () => {
    expect(satisfiesNodeRange('26.15.0', 'not-a-range')).toBe(false)
    expect(satisfiesNodeRange('26.15.0', '')).toBe(false)
    expect(satisfiesNodeRange('26.15.0', '>=24.0.0 ||')).toBe(false)
    expect(satisfiesNodeRange('nope', '>=24.0.0')).toBe(false)
    // npm 语义：范围未显式含预发布 → 预发布候选不匹配
    expect(satisfiesNodeRange('26.15.0-rc.1', RANGE_030)).toBe(false)
    expect(satisfiesNodeRange('26.13.1-rc.1', '>=26.13.1-rc.0')).toBe(true)
    expect(parseNodeRange('>=24.9.0')).not.toBeNull()
    expect(normalizeNodeRange('  ^24.22.3||>=26.13.1 ')).toBe('^24.22.3 || >=26.13.1')
  })
})

describe('DSH 版本 → Node 需求（离线表）', () => {
  it('按版本命中 engines：0.4.0-rc.1 / 0.3.0-rc.5 / 0.3.0-rc.4 / 0.3.0-rc.3 / 0.3.0-rc.2 / 0.2.2-rc.5 / 0.2.3-alpha.1 / 0.1.7-rc.2', () => {
    const r040 = nodeRequirementForDsh('0.4.0-rc.1')
    expect(r040.range).toBe('^24.22.3 || >=26.13.1')
    expect(r040.tableStale).toBe(false)

    const r035 = nodeRequirementForDsh('0.3.0-rc.5')
    expect(r035.range).toBe('^24.22.3 || >=26.13.1')
    expect(r035.tableStale).toBe(false)

    const r034 = nodeRequirementForDsh('0.3.0-rc.4')
    expect(r034.range).toBe('^24.22.3 || >=26.13.1')
    expect(r034.tableStale).toBe(false)

    const r033 = nodeRequirementForDsh('0.3.0-rc.3')
    expect(r033.range).toBe('^24.22.3 || >=26.13.1')
    expect(r033.tableStale).toBe(false)

    const r030 = nodeRequirementForDsh('0.3.0-rc.2')
    expect(r030.range).toBe('^24.22.3 || >=26.13.1')
    expect(r030.source).toBe('table')
    expect(r030.tableStale).toBe(false)

    const r022 = nodeRequirementForDsh('0.2.2-rc.5')
    expect(r022.range).toBe('>=24.9.0')

    expect(nodeRequirementForDsh('0.2.3-alpha.1').range).toBe('>=24.9.0')
    expect(nodeRequirementForDsh('0.2.3-alpha.2').range).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRequirementForDsh('0.3.0-rc.1').range).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRequirementForDsh('0.2.1-rc.4').range).toBe('>=22.15.0')
    expect(nodeRequirementForDsh('0.1.7-rc.2').range).toBe('>=22.15.0')
  })

  it('高于核验版本标记 tableStale；显式 engines 覆盖；空版本走默认', () => {
    expect(nodeRequirementForDsh(DSH_NODE_TABLE_VERIFIED_THROUGH).tableStale).toBe(false)
    expect(nodeRequirementForDsh('0.4.0').tableStale).toBe(true)
    expect(nodeRequirementForDsh('0.4.0').range).toBe('^24.22.3 || >=26.13.1')
    const override = nodeRequirementForDsh('0.3.0-rc.2', { engines: '>=28.0.0' })
    expect(override.range).toBe('>=28.0.0')
    expect(override.source).toBe('override')
    // 非法覆盖忽略，回退离线表
    expect(nodeRequirementForDsh('0.3.0-rc.2', { engines: 'garbage' }).range).toBe('^24.22.3 || >=26.13.1')
    const empty = nodeRequirementForDsh('')
    expect(empty.source).toBe('default')
    expect(empty.range).toBe(DSH_NODE_ENGINES[DSH_NODE_ENGINES.length - 1]?.engines)
  })
})

describe('目标 Node 选择（实测表 + 在线 index + 离线回退）', () => {
  it('实测表命中：0.3.x → 26.15.0，0.2.2 线 → 24.22.3，旧版 → 24.22.3', () => {
    expect(selectNodeTarget('^24.22.3 || >=26.13.1')).toMatchObject({ version: '26.15.0', source: 'tested' })
    expect(selectNodeTarget('>=24.9.0')).toMatchObject({ version: '24.22.3', source: 'tested' })
    expect(selectNodeTarget('>=22.15.0')).toMatchObject({ version: '24.22.3', source: 'tested' })
    expect(testedTargetForRange(' ^24.22.3||>=26.13.1 ')?.target).toBe('26.15.0')
    expect(testedTargetForRange('>=28.0.0')).toBeNull()
  })

  it('实测目标优于在线索引里更新的版本（稳定/实测优先）', () => {
    const index = [
      { version: '27.0.0', lts: false },
      { version: '26.16.0', lts: 'Lithium' },
      { version: '26.15.0', lts: 'Lithium' },
      { version: '24.24.0', lts: 'Krypton' },
    ]
    expect(selectNodeTarget('^24.22.3 || >=26.13.1', { index })).toMatchObject({ version: '26.15.0', source: 'tested' })
    // 目标不在索引、备选在索引 → 用实测备选 24.22.3
    const indexAlt = [
      { version: '26.14.0', lts: 'Lithium' },
      { version: '24.22.3', lts: 'Krypton' },
    ]
    expect(selectNodeTarget('^24.22.3 || >=26.13.1', { index: indexAlt })).toMatchObject({
      version: '24.22.3',
      source: 'tested',
    })
    // 目标与备选都不在索引 → 走索引里满足范围的最高 LTS
    const index2 = [
      { version: '26.14.0', lts: 'Lithium' },
      { version: '26.13.1', lts: 'Lithium' },
      { version: '24.24.0', lts: 'Krypton' },
    ]
    expect(selectNodeTarget('^24.22.3 || >=26.13.1', { index: index2 })).toMatchObject({
      version: '26.14.0',
      source: 'index-lts',
    })
  })

  it('表外范围：在线索引选最高 LTS；无 LTS 选最高版本；空索引返回 null', () => {
    const index = [
      { version: '29.0.0', lts: false },
      { version: '28.3.0', lts: 'LTS' },
      { version: '28.2.0', lts: 'LTS' },
      { version: '22.24.0', lts: 'Jod' },
    ]
    expect(selectNodeTarget('>=28.0.0', { index })).toMatchObject({ version: '28.3.0', source: 'index-lts' })
    expect(selectNodeTarget('>=29.0.0', { index })).toMatchObject({ version: '29.0.0', source: 'index' })
    expect(selectNodeTarget('>=28.0.0', { index: [] })).toBeNull()
    expect(selectNodeTarget('not-a-range', { index })).toBeNull()
  })

  it('索引不可用（null / 未传且表外）→ 离线回退表；离线也找不到 → null', () => {
    expect(selectNodeTarget('>=28.0.0', { index: null })).toBeNull()
    expect(selectNodeTarget('>=24.0.0', { index: null })).toMatchObject({ version: '26.15.0', source: 'offline' })
    expect(selectNodeTarget('>=99.0.0', { index: null })).toBeNull()
    expect(selectNodeTarget('>=24.9.0')).toMatchObject({ version: '24.22.3', source: 'tested' })
    // 表外范围且未提供索引：离线回退表里满足范围的最高版本（26.15.0 满足 >=24.0.0）
    expect(selectNodeTarget('>=24.0.0')).toMatchObject({ version: '26.15.0', source: 'offline' })
    expect(selectNodeTarget('>=24.0.0', { tested: [], offlineVersions: ['24.24.0', '22.24.0'] })).toMatchObject({
      version: '24.24.0',
      source: 'offline',
    })
  })

  it('目标表自洽：每个 target/alternate 都满足对应范围且是真实版本', () => {
    for (const rule of NODE_TARGET_TABLE) {
      expect(satisfiesNodeRange(rule.target, rule.range), `${rule.target} 应满足 ${rule.range}`).toBe(true)
      for (const alt of rule.alternates) {
        expect(satisfiesNodeRange(alt, rule.range), `${alt} 应满足 ${rule.range}`).toBe(true)
      }
      expect(parseNodeVersion(rule.target)).not.toBeNull()
    }
    expect(NODE_OFFLINE_VERSIONS).toContain('26.15.0')
    expect(NODE_OFFLINE_VERSIONS).toContain('24.22.3')
    for (const v of NODE_OFFLINE_VERSIONS) expect(parseNodeVersion(v)).not.toBeNull()
  })

  it('parseNodeIndex 校验结构', () => {
    const parsed = parseNodeIndex(
      JSON.stringify([
        { version: 'v26.15.0', date: '2026-12-07', lts: 'Lithium', npm: '11.21.3' },
        { version: 'v27.0.0', date: '2026-12-01', lts: false },
        { version: 'bogus', lts: 'X' },
        'not-an-object',
      ]),
    )
    expect(parsed).toEqual([
      { version: '26.15.0', lts: 'Lithium', date: '2026-12-07' },
      { version: '27.0.0', lts: false, date: '2026-12-01' },
    ])
    expect(parseNodeIndex('{}')).toBeNull()
    expect(parseNodeIndex('nope')).toBeNull()
  })
})

describe('资产命名 / URL / SHASUMS', () => {
  it('平台资产命名：Windows zip、macOS/Linux tar.gz；不支持平台返回 null', () => {
    expect(nodeAssetFor('26.15.0', 'win32', 'x64')).toMatchObject({
      fileName: 'node-v26.15.0-win-x64.zip',
      baseName: 'node-v26.15.0-win-x64',
      kind: 'zip',
    })
    expect(nodeAssetFor('26.15.0', 'win32', 'arm64')?.fileName).toBe('node-v26.15.0-win-arm64.zip')
    expect(nodeAssetFor('26.15.0', 'darwin', 'arm64')).toMatchObject({
      fileName: 'node-v26.15.0-darwin-arm64.tar.gz',
      kind: 'tar.gz',
    })
    expect(nodeAssetFor('26.15.0', 'darwin', 'x64')?.fileName).toBe('node-v26.15.0-darwin-x64.tar.gz')
    expect(nodeAssetFor('26.15.0', 'linux', 'x64')?.fileName).toBe('node-v26.15.0-linux-x64.tar.gz')
    expect(nodeAssetFor('26.15.0', 'linux', 'arm64')?.fileName).toBe('node-v26.15.0-linux-arm64.tar.gz')
    expect(nodeAssetFor('26.15.0', 'linux', 'ppc64le')?.fileName).toBe('node-v26.15.0-linux-ppc64le.tar.gz')
    // 不支持：32 位 Windows / 未知平台 / 非法版本
    expect(nodeAssetFor('26.15.0', 'win32', 'ia32')).toBeNull()
    expect(nodeAssetFor('26.15.0', 'aix', 'ppc64')).toBeNull()
    expect(nodeAssetFor('not-a-version', 'win32', 'x64')).toBeNull()
  })

  it('下载 URL：官方优先、npmmirror 镜像回退；SHASUMS 同序', () => {
    expect(nodeDistUrls('26.15.0', 'node-v26.15.0-win-x64.zip')).toEqual([
      'https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip',
      'https://npmmirror.com/mirrors/node/v26.15.0/node-v26.15.0-win-x64.zip',
    ])
    expect(nodeShasumsUrls('v26.15.0')).toEqual([
      'https://nodejs.org/dist/v26.15.0/SHASUMS256.txt',
      'https://npmmirror.com/mirrors/node/v26.15.0/SHASUMS256.txt',
    ])
  })

  it('parseShasums：取指定文件的 64 位 hash；缺失/非法行返回 null', () => {
    const text = [
      '6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406  node-v26.15.0-darwin-arm64.tar.gz',
      '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53  node-v26.15.0-win-x64.zip',
      '0000000000000000000000000000000000000000000000000000000000000000 *node-v26.15.0-linux-x64.tar.gz',
    ].join('\r\n')
    expect(parseShasums(text, 'node-v26.15.0-win-x64.zip')).toBe(
      '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53',
    )
    expect(parseShasums(text, 'node-v26.15.0-linux-x64.tar.gz')).toBe(
      '0000000000000000000000000000000000000000000000000000000000000000',
    )
    expect(parseShasums(text, 'node-v26.15.0-win-arm64.zip')).toBeNull()
    expect(parseShasums('not-a-hash  node-v26.15.0-win-x64.zip', 'node-v26.15.0-win-x64.zip')).toBeNull()
    expect(parseShasums(text, '')).toBeNull()
  })

  it('parseNodeVersionOutput 解析 node -v 输出', () => {
    expect(parseNodeVersionOutput('v26.15.0\r\n')).toBe('26.15.0')
    expect(parseNodeVersionOutput('26.14.0')).toBe('26.14.0')
    expect(parseNodeVersionOutput('garbage')).toBe('')
  })
})
