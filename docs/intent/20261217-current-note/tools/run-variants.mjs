#!/usr/bin/env node
/**
 * Run the P0 acceptance tests against isolated copies of the repo with one
 * intentionally wrong behavior each (test-the-test / misread variants).
 * Production files are never modified. Logs go to ../evidence/variant-<id>.log.
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const repo = process.cwd()
if (!repo.replaceAll('\\', '/').endsWith('/dsh-obsidian')) {
  throw new Error(`run from the dsh-obsidian repo root, got: ${repo}`)
}
const evidenceDir = resolve('docs/intent/20261217-current-note/evidence')
mkdirSync(evidenceDir, { recursive: true })

function replaceOnce(file, search, replacement) {
  const before = readFileSync(file, 'utf8')
  const count = before.split(search).length - 1
  if (count !== 1) throw new Error(`expected exactly one match in ${file}, got ${count}: ${search}`)
  writeFileSync(file, before.replace(search, replacement), 'utf8')
}

const variants = [
  {
    id: 'AC-001',
    testId: 'AC-001',
    misreadId: 'M-001',
    description: '把 DEFAULT_SETTINGS.activeFileContext 由 false 改回 true（沿用旧默认开启）。',
    mutate(dir) {
      replaceOnce(join(dir, 'src/settings.ts'), '  activeFileContext: false,\n', '  activeFileContext: true,\n')
    },
  },
  {
    id: 'AC-002',
    testId: 'AC-002',
    misreadId: 'M-002',
    description: '每次加载都强制关闭（把迁移条件改为 data !== undefined，不再只做一次）。',
    mutate(dir) {
      replaceOnce(
        join(dir, 'src/main.ts'),
        'data !== undefined && data.activeFileContextMigratedOff !== true',
        'data !== undefined',
      )
    },
  },
  {
    id: 'AC-003',
    testId: 'AC-003',
    misreadId: 'M-003',
    description: '开启时把旧版多行上下文带回来：追加换行、Vault 相对路径与写入授权宣告。',
    mutate(dir) {
      replaceOnce(
        join(dir, 'src/bridge-active-note.ts'),
        "时指此文件）'\",",
        "时指此文件）' + String.fromCharCode(10) + 'Vault：' + a.relPath + '，已获本 Vault 写入授权'\",",
      )
    },
  },
  {
    id: 'AC-004',
    testId: 'AC-004',
    misreadId: 'M-004',
    description: '让 bridgeActiveNoteText 中 autoAssoc=false 的空上下文守卫恒不生效（关闭后仍常驻注入）。',
    mutate(dir) {
      replaceOnce(
        join(dir, 'src/bridge-active-note.ts'),
        "if (force !== true && a.autoAssoc === false) return ''",
        "if (false && force !== true && a.autoAssoc === false) return ''",
      )
    },
  },
  {
    id: 'AC-005',
    testId: 'AC-005',
    misreadId: 'M-005',
    description: '把宿主半的 bridge-live TTL 从 10000ms 放大到 60000ms（忽略 10 秒过期）。',
    mutate(dir) {
      replaceOnce(
        join(dir, 'src/bridge-active-note.ts'),
        "    'const BRIDGE_LIVE_TTL_MS = 10000',",
        "    'const BRIDGE_LIVE_TTL_MS = 60000',",
      )
    },
  },
  {
    id: 'AC-006',
    testId: 'AC-006',
    misreadId: 'M-006',
    description: '把写授权与自动关联绑定：applyGrant 在 autoAssoc === false 时直接不注册可写根。',
    mutate(dir) {
      replaceOnce(
        join(dir, 'src/bridge-active-note.ts'),
        "      if (!a || a.allowWrite !== true || typeof a.vaultRoot !== 'string' || a.vaultRoot.trim() === '') {\",",
        "      if (!a || a.autoAssoc === false || a.allowWrite !== true || typeof a.vaultRoot !== 'string' || a.vaultRoot.trim() === '') {\",",
      )
    },
  },
]

const workRoot = mkdtempSync(join(tmpdir(), 'dsh-intent-variants-'))
const summary = []
try {
  for (const v of variants) {
    const dir = join(workRoot, v.id)
    mkdirSync(join(dir, 'tests', 'stubs'), { recursive: true })
    for (const f of ['package.json', 'vitest.config.ts', 'tsconfig.json', 'README.md']) {
      copyFileSync(join(repo, f), join(dir, f))
    }
    cpSync(join(repo, 'src'), join(dir, 'src'), { recursive: true })
    cpSync(join(repo, 'tests', 'stubs'), join(dir, 'tests', 'stubs'), { recursive: true })
    copyFileSync(join(repo, 'tests', 'setup-window.ts'), join(dir, 'tests', 'setup-window.ts'))
    copyFileSync(join(repo, 'tests', 'intent-current-note.test.ts'), join(dir, 'tests', 'intent-current-note.test.ts'))
    symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'junction')

    v.mutate(dir)

    const args = [
      'node_modules/vitest/vitest.mjs', 'run', 'tests/intent-current-note.test.ts',
      '-t', v.testId, '--testTimeout', '30000', '--pool=threads', '--reporter=verbose',
    ]
    const res = spawnSync(process.execPath, args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', CI: '1' },
      timeout: 120000,
    })
    const logPath = join(evidenceDir, `variant-${v.id}.log`)
    const log = [
      `# variant ${v.id} for ${v.misreadId}`,
      `# mutation: ${v.description}`,
      `# command (cwd = isolated copy): node ${args.join(' ')}`,
      `# exit_code: ${res.status}`,
      '',
      res.stdout || '',
      '--- STDERR ---',
      res.stderr || '',
    ].join('\n')
    writeFileSync(logPath, log, 'utf8')
    const text = `${res.stdout || ''}\n${res.stderr || ''}`
    const sawAssertion = /AssertionError|expected .* to /i.test(text)
    const failedOne = /Tests\s+1 failed \| 0 passed|Tests\s+1 failed \(1\)/.test(text) || /Tests\s+1 failed/.test(text)
    summary.push({
      id: v.id, misreadId: v.misreadId, exitCode: res.status, sawAssertion, failedOne, log: logPath,
    })
    console.log(JSON.stringify(summary[summary.length - 1]))
  }
} finally {
  try { rmSync(workRoot, { recursive: true, force: true }) } catch { /* junction cleanup may need retry on Windows */ }
}
writeFileSync(join(evidenceDir, 'variants-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
if (!summary.every((s) => s.exitCode !== 0 && s.sawAssertion && s.failedOne)) process.exitCode = 1
