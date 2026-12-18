/**
 * Intent acceptance tests for change 20261217-current-note.
 *
 * Oracle source: docs/intent/20261217-current-note/intent-baseline.yaml v1
 * (sealed after H1) and test-design.yaml v1 (sealed after H2). These tests are
 * written after the seal and do not derive expectations from implementation.
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import DshHarnessPlugin from '../src/main'
import { bridgePluginSource, bridgeClientSource } from '../src/bridge'
import { bridgeStateDir } from '../src/bridge-state-dir'
import {
  clearBridgeLiveState,
  makeBridgeLiveState,
  writeBridgeLiveState,
} from '../src/bridge-live-state'
import {
  buildVaultStatePayload,
  makeActiveFileState,
  writeActiveFileState,
} from '../src/active-file'

const SENTINEL = 'INTENT_BODY_SENTINEL_DO_NOT_LEAK_7f3a'
const FIXED_NOW = 1_800_000_000_000
// ---- helpers: settings (AC-001 / AC-002) ---------------------------------

function makeSettingsPlugin(loadData: () => Promise<unknown>, saveData: (data: unknown) => Promise<void>): any {
  const p: any = Object.create(DshHarnessPlugin.prototype)
  p.loadData = vi.fn(loadData)
  p.saveData = vi.fn(saveData)
  return p
}

function makeFileBackedPlugin(file: string): any {
  return makeSettingsPlugin(
    async () => JSON.parse(readFileSync(file, 'utf8')),
    async (data: unknown) => {
      writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    },
  )
}

// ---- helpers: bridge host code (AC-003..AC-006) --------------------------

interface ContextDef {
  name: string
  order: number
  text: (ctx?: any) => string
  interpolate?: boolean
}

interface BridgeHarness {
  home: string
  stateDir: string
  contexts: ContextDef[]
  preSteps: Array<(payload: any, next: () => Promise<any>) => Promise<any>>
  register: ReturnType<typeof vi.fn>
  runPreStep: (agent: any, messages?: any[]) => Promise<any>
  cleanup: () => void
}

async function loadBridgePlugin(withSandbox = true): Promise<BridgeHarness> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-intent-bridge-'))
  const stateDir = bridgeStateDir(home, 'web')
  const pkgDir = join(home, 'profiles', 'web', 'dsh-obsidian-bridge')
  mkdirSync(pkgDir, { recursive: true })
  const file = join(pkgDir, 'index.mjs')
  writeFileSync(file, bridgePluginSource(stateDir), 'utf8')
  // The bridge host half is generated string code; execute the real generated module.
  const mod = (await import(`${pathToFileURL(file).href}?t=${String(Date.now())}-${Math.random()}`)) as {
    apply: (ctx: any) => void
  }
  const contexts: ContextDef[] = []
  const preSteps: BridgeHarness['preSteps'] = []
  const register = vi.fn((_session: unknown, _root: string) => vi.fn())
  const systemPrompt = {
    context: vi.fn((def: ContextDef) => {
      contexts.push(def)
      return vi.fn()
    }),
  }
  const sandboxPolicy = { registerWritableRoot: register }
  const effects: Array<() => void> = []
  const ctx: any = {
    inject(names: string[], cb: (scope: Record<string, unknown>) => void) {
      const scope: Record<string, unknown> = {
        effect: (fn: () => unknown) => {
          const d = fn()
          if (typeof d === 'function') effects.push(d as () => void)
        },
      }
      if (names.includes('systemPrompt')) scope.systemPrompt = systemPrompt
      if (names.includes('sandboxPolicy') && withSandbox) scope.sandboxPolicy = sandboxPolicy
      if (names.every((n) => n in scope)) cb(scope)
    },
    on(name: string, handler: (...args: any[]) => unknown) {
      if (name === 'agent/pre-step') preSteps.push(handler as any)
    },
    effect(fn: () => unknown) {
      const d = fn()
      if (typeof d === 'function') effects.push(d as () => void)
    },
  }
  mod.apply(ctx)
  const runPreStep = async (agent: any, messages: any[] = []): Promise<any> => {
    const payload = { agent, messages }
    let next = async (): Promise<any> => ({ kind: 'enter', messages: [] })
    for (const handler of [...preSteps].reverse()) {
      const inner = next
      next = () => handler(payload, inner)
    }
    return next()
  }
  const cleanup = (): void => {
    for (const dispose of effects) {
      try { dispose() } catch { /* ignore */ }
    }
    try { rmSync(stateDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { home, stateDir, contexts, preSteps, register, runPreStep, cleanup }
}

function writeLive(home: string, sessionId: string, updatedAt: number, vaultRoot = ''): void {
  const w = writeBridgeLiveState(home, 'web', makeBridgeLiveState({ sessionId, vaultRoot, now: updatedAt }))
  expect(w.ok).toBe(true)
}

function writeCurrentState(
  home: string,
  input: { path: string; relPath: string; vaultRoot: string; name: string; text: string; now: number; allowWrite: boolean; autoAssoc: boolean },
): void {
  const w = writeActiveFileState(home, 'web', makeActiveFileState(input))
  expect(w.ok).toBe(true)
}

function makeTempNote(): { vault: string; note: string } {
  const vault = mkdtempSync(join(tmpdir(), 'dsh-intent-vault-'))
  const note = join(vault, '当前笔记.md')
  writeFileSync(note, SENTINEL, 'utf8')
  return { vault, note }
}

// ---- helpers: browser-side @ source (AC-007) ------------------------------

type Listener = (event: unknown) => void

function loadClient(lang = 'zh-CN'): {
  win: any
  mod: { apply: (ctx: unknown) => void }
  emit: (type: string, event: unknown) => void
} {
  const parent = { postMessage: vi.fn() }
  const listeners = new Map<string, Listener[]>()
  const win: any = {
    parent,
    top: parent,
    self: null,
    __DSH_BRIDGE_CLIENT__: undefined,
    addEventListener(type: string, fn: Listener) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    dispatchEvent: vi.fn(),
  }
  win.self = win
  let mod: { apply: (ctx: unknown) => void } | undefined
  win.__ModuleLoader__ = {
    load(entry: { factory: (require: (id: string) => unknown) => { apply: (ctx: unknown) => void } }) {
      mod = entry.factory(() => ({}))
    },
  }
  const FakeCustomEvent = class {
    type: string
    detail: unknown
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type
      this.detail = init?.detail
    }
  }
  const doc = { documentElement: { lang } }
  const nav = { language: lang }
  const script = bridgeClientSource()
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('window', 'document', 'navigator', 'CustomEvent', 'setTimeout', script)(
    win,
    doc,
    nav,
    FakeCustomEvent,
    () => 0,
  )
  if (!mod) throw new Error('client module not loaded')
  return {
    win,
    mod,
    emit(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
  }
}

function makeClientCtx(): { ctx: any; sources: any[] } {
  const sources: any[] = []
  return {
    sources,
    ctx: {
      slots: {
        inject: (_name: string, cb: () => void) => cb(),
        register: () => ({}),
      },
      inject(names: string[], cb: (scope: Record<string, unknown>) => void) {
        if (names.includes('inputTriggers')) {
          cb({
            inputTriggers: {
              registerSource(src: unknown) {
                sources.push(src)
                return () => undefined
              },
            },
            effect(fn: () => unknown) {
              return fn()
            },
          })
        }
      },
    },
  }
}

const req = (query: string) => ({
  query,
  quoted: false,
  drilled: false,
  position: 'inline' as const,
  signal: new AbortController().signal,
})

// ---- acceptance tests ------------------------------------------------------

describe('intent 20261217-current-note (baseline v1 / design v1)', () => {
  it('AC-001 全新安装 activeFileContext 默认关闭', async () => {
    const p = makeSettingsPlugin(async () => undefined, async () => {})
    await p.loadSettings()
    expect(p.settings.activeFileContext).toBe(false)
    expect(p.settings.activeFileContextMigratedOff).toBe(true)
  })

  it('AC-002 旧数据只关闭一次并尊重手动重新开启', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-intent-settings-'))
    const file = join(dir, 'data.json')
    try {
      // Legacy data.json: default used to be on, no migration marker yet.
      writeFileSync(file, JSON.stringify({ activeFileContext: true }), 'utf8')

      const first = makeFileBackedPlugin(file)
      await first.loadSettings()
      expect(first.settings.activeFileContext).toBe(false)
      expect(first.settings.activeFileContextMigratedOff).toBe(true)
      expect(JSON.parse(readFileSync(file, 'utf8')).activeFileContext).toBe(false)
      expect(JSON.parse(readFileSync(file, 'utf8')).activeFileContextMigratedOff).toBe(true)

      // User explicitly re-enables; this choice must survive the next load.
      first.settings.activeFileContext = true
      await first.saveSettings()
      expect(JSON.parse(readFileSync(file, 'utf8')).activeFileContext).toBe(true)

      const second = makeFileBackedPlugin(file)
      await second.loadSettings()
      expect(second.settings.activeFileContext).toBe(true)
      expect(second.settings.activeFileContextMigratedOff).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('AC-003 开启自动关联时连接会话只得到一行纯路径事实', async () => {
    const t = await loadBridgePlugin()
    const { vault, note } = makeTempNote()
    try {
      vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW)
      writeLive(t.home, 'S-conn', FIXED_NOW, vault)
      writeCurrentState(t.home, {
        path: note, relPath: '当前笔记.md', vaultRoot: vault, name: '当前笔记.md', text: SENTINEL,
        now: FIXED_NOW, allowWrite: true, autoAssoc: true,
      })
      const ctx = t.contexts.find((c) => c.name === 'obsidian:active-note')
      expect(ctx).toBeTruthy()
      const text = ctx!.text({ session: { id: 'S-conn' } })

      expect(text.startsWith('[Obsidian 当前笔记] ')).toBe(true)
      expect(text).toContain(note)
      expect(text.split('\n')).toHaveLength(1)
      expect(text).not.toContain(SENTINEL)
      expect(text).not.toContain('Vault：')
      expect(text).not.toMatch(/约\s*\d+\s*字/)
      expect(text).not.toContain('使用规则')
      expect(text).not.toContain('已获')
      expect(text).not.toContain('写入授权')
      expect(text).not.toContain('按需 read')
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })

  it('AC-004 关闭自动关联后仅显式触发按需注入且同消息去重', async () => {
    const t = await loadBridgePlugin()
    const { vault, note } = makeTempNote()
    try {
      vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW)
      writeLive(t.home, 'S-demand', FIXED_NOW, vault)
      writeCurrentState(t.home, {
        path: note, relPath: '当前笔记.md', vaultRoot: vault, name: '当前笔记.md', text: SENTINEL,
        now: FIXED_NOW, allowWrite: true, autoAssoc: false,
      })
      const ctx = t.contexts.find((c) => c.name === 'obsidian:active-note')!
      // autoAssoc=false: no standing context even for the connected session (M-004 target).
      expect(ctx.text({ session: { id: 'S-demand' } })).toBe('')

      const session = { id: 'S-demand', surface: { nodes: [] } }
      const prepend = vi.fn()
      const agent = { session, inbox: { nextStep: [], prepend } }
      const noteInjects = (): number =>
        prepend.mock.calls.filter((c: any[]) => c[1]?.source?.summary === '[Obsidian 当前笔记] 按需').length

      // Ordinary unrelated message: nothing.
      await t.runPreStep(agent, [{ id: 'u0', role: 'user', content: [{ type: 'text', text: '帮我查一下 React 的问题' }] }])
      expect(noteInjects()).toBe(0)

      // Explicit Chinese trigger: exactly one on-demand injection with the real path.
      const msgCurrent = { id: 'u1', role: 'user', content: [{ type: 'text', text: '请编辑当前笔记' }] }
      await t.runPreStep(agent, [msgCurrent])
      expect(noteInjects()).toBe(1)
      const call = prepend.mock.calls.find((c: any[]) => c[1]?.source?.summary === '[Obsidian 当前笔记] 按需')!
      expect(call[0]).toBe('next-step')
      const noticeText = String(call[1]?.content?.[0]?.text ?? '')
      expect(noticeText).toContain('[Obsidian 当前笔记]')
      expect(noticeText).toContain(note)
      expect(noticeText).not.toContain(SENTINEL)

      // Same message again: deduplicated.
      await t.runPreStep(agent, [msgCurrent])
      expect(noteInjects()).toBe(1)

      // Vague references do not trigger.
      await t.runPreStep(agent, [{ id: 'u2', role: 'user', content: [{ type: 'text', text: '帮我改一下这篇' }] }])
      await t.runPreStep(agent, [{ id: 'u3', role: 'user', content: [{ type: 'text', text: '看看这篇文章' }] }])
      expect(noteInjects()).toBe(1)

      // Another explicit trigger (English current file) injects once more.
      await t.runPreStep(agent, [{ id: 'u4', role: 'user', content: [{ type: 'text', text: 'Please look at the current file' }] }])
      expect(noteInjects()).toBe(2)

      // BRIDGES selection line: the edit instruction carries the path; no extra active-note injection.
      const bridgesLine = `[ BRIDGES is delivering packages for you…… · 3 words · L1:1-L1:3 · ${note} · ] 改一下当前笔记`
      await t.runPreStep(agent, [{ id: 'u5', role: 'user', content: [{ type: 'text', text: bridgesLine }] }])
      const activeNoteAfterBridges = prepend.mock.calls.filter((c: any[]) => c[1]?.source?.summary === '[Obsidian 当前笔记] 按需').length
      expect(activeNoteAfterBridges).toBe(2)
      const bridgesInject = prepend.mock.calls.find((c: any[]) => String(c[1]?.source?.summary ?? '').includes('[BRIDGES 编辑指令]'))
      if (bridgesInject) expect(String(bridgesInject[1]?.content?.[0]?.text ?? '')).not.toContain('[Obsidian 当前笔记]')

      // Non-connected session: same explicit message must not inject.
      const otherPrepend = vi.fn()
      const otherAgent = { session: { id: 'S-other', surface: { nodes: [] } }, inbox: { nextStep: [], prepend: otherPrepend } }
      await t.runPreStep(otherAgent, [msgCurrent])
      const otherNoteInjects = otherPrepend.mock.calls.filter((c: any[]) => c[1]?.source?.summary === '[Obsidian 当前笔记] 按需').length
      expect(otherNoteInjects).toBe(0)
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })

  it('AC-005 当前笔记上下文只对有效心跳指向的会话生效', async () => {
    const t = await loadBridgePlugin()
    const { vault, note } = makeTempNote()
    try {
      vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW)
      writeCurrentState(t.home, {
        path: note, relPath: '当前笔记.md', vaultRoot: vault, name: '当前笔记.md', text: SENTINEL,
        now: FIXED_NOW, allowWrite: true, autoAssoc: true,
      })
      const ctx = t.contexts.find((c) => c.name === 'obsidian:active-note')!

      // Connected session S with 9999ms-old heartbeat: context available.
      writeLive(t.home, 'S-conn', FIXED_NOW - 9999, vault)
      expect(ctx.text({ session: { id: 'S-conn' } })).toContain(note)
      // Other session T: no context.
      expect(ctx.text({ session: { id: 'T-other' } })).toBe('')

      // Same session S, heartbeat older than 10s: no context.
      writeLive(t.home, 'S-conn', FIXED_NOW - 10001, vault)
      expect(ctx.text({ session: { id: 'S-conn' } })).toBe('')

      // Heartbeat naming a different session: S gets nothing.
      writeLive(t.home, 'T-other', FIXED_NOW, vault)
      expect(ctx.text({ session: { id: 'S-conn' } })).toBe('')

      // Missing heartbeat: nothing.
      clearBridgeLiveState(t.home, 'web')
      expect(ctx.text({ session: { id: 'T-other' } })).toBe('')
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })

  it('AC-006 写授权独立于自动关联且仅授予连接会话', async () => {
    const t = await loadBridgePlugin()
    const { vault, note } = makeTempNote()
    try {
      vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW)
      const state = (allowWrite: boolean) => writeCurrentState(t.home, {
        path: note, relPath: '当前笔记.md', vaultRoot: vault, name: '当前笔记.md', text: SENTINEL,
        now: FIXED_NOW, allowWrite, autoAssoc: false,
      })
      writeLive(t.home, 'S-conn', FIXED_NOW, vault)
      state(true)
      const sessionS = { id: 'S-conn', surface: { nodes: [] } }
      const prepend = vi.fn()
      const agentS = { session: sessionS, inbox: { nextStep: [], prepend } }
      const agentT = { session: { id: 'T-other', surface: { nodes: [] } }, inbox: { nextStep: [], prepend: vi.fn() } }
      const ctx = t.contexts.find((c) => c.name === 'obsidian:active-note')!
      expect(ctx.text({ session: { id: 'S-conn' } })).toBe('')

      // autoAssoc=false + allowWrite=true: connected S still receives the write root; T does not.
      await t.runPreStep(agentS)
      expect(t.register).toHaveBeenCalledTimes(1)
      expect(t.register.mock.calls[0]?.[0]?.id).toBe('S-conn')
      expect(t.register.mock.calls[0]?.[1]).toBe(vault)
      const disposeS = t.register.mock.results[0]!.value as ReturnType<typeof vi.fn>
      await t.runPreStep(agentT)
      expect(t.register).toHaveBeenCalledTimes(1)

      // On-demand prompt text must not announce write authorization.
      await t.runPreStep(agentS, [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '请修改当前笔记' }] }])
      const onDemand = prepend.mock.calls.find((c: any[]) => c[1]?.source?.summary === '[Obsidian 当前笔记] 按需')
      expect(onDemand).toBeTruthy()
      const onDemandText = String(onDemand![1]?.content?.[0]?.text ?? '')
      expect(onDemandText).not.toContain('写入授权')
      expect(onDemandText).not.toContain('已获')
      expect(onDemandText).not.toMatch(/可写/)

      // allowWrite=false: granted root is revoked; nothing new registered.
      state(false)
      await t.runPreStep(agentS)
      expect(disposeS).toHaveBeenCalledTimes(1)
      expect(t.register).toHaveBeenCalledTimes(1)
      // allowWrite=false explicitly: not granted.
      expect(t.register).toHaveBeenCalledTimes(1)

      // allowWrite=true again: S gets a new grant; then switching to T revokes S and grants T only.
      state(true)
      await t.runPreStep(agentS)
      expect(t.register).toHaveBeenCalledTimes(2)
      const disposeS2 = t.register.mock.results[1]!.value as ReturnType<typeof vi.fn>
      writeLive(t.home, 'T-other', FIXED_NOW, vault)
      await t.runPreStep(agentT)
      expect(disposeS2).toHaveBeenCalledTimes(1)
      expect(t.register).toHaveBeenCalledTimes(3)
      expect(t.register.mock.calls[2]?.[0]?.id).toBe('T-other')
      const disposeT = t.register.mock.results[2]!.value as ReturnType<typeof vi.fn>

      // Expired heartbeat: revoke T's root.
      writeLive(t.home, 'T-other', FIXED_NOW - 10001, vault)
      await t.runPreStep(agentT)
      expect(disposeT).toHaveBeenCalledTimes(1)
      expect(t.register).toHaveBeenCalledTimes(3)
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })

  it('AC-007 自动关联关闭时 @ 仍推荐当前笔记并可插入精确引用', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'dsh-intent-at-'))
    try {
      const active = join(vault, '当前笔记.md')
      const another = join(vault, '另一篇.md')
      const payload = buildVaultStatePayload({
        enabled: true,
        vaultRoot: vault,
        active: { relPath: '当前笔记.md', basename: '当前笔记' },
        open: [{ relPath: '另一篇.md', basename: '另一篇' }],
        notes: [{ relPath: '当前笔记.md', basename: '当前笔记' }, { relPath: '另一篇.md', basename: '另一篇' }],
        attach: false,
        allowWrite: false,
        now: FIXED_NOW,
      })
      // attach=false (auto-association off) must still send the active note to the @ source.
      expect(payload.defaults.attach).toBe(false)
      expect(payload.active).not.toBeNull()
      expect(payload.active!.path).toBe(active)

      for (const [lang, label] of [['zh-CN', '推荐 · 当前笔记'], ['en-US', 'Recommended · Current note']] as const) {
        const client = loadClient(lang)
        const { ctx, sources } = makeClientCtx()
        client.mod.apply(ctx)
        expect(sources).toHaveLength(1)
        const src = sources[0]
        client.emit('message', { data: { type: 'dsh-vault-state', state: payload } })
        const candidates = await src.candidates({}, req(''))
        expect(candidates.length).toBeGreaterThan(0)
        expect(candidates[0].name).toBe('当前笔记')
        expect(candidates[0].description).toContain(label)
        // candidate.value is a JSON string; read its fields instead of raw substring matching.
        const candidateValue = JSON.parse(candidates[0].value)
        expect(candidateValue.path).toBe(active)
        expect(candidateValue.mention).toBe(`@"${active}"`)
        const pick = src.onPick({ candidate: { value: candidates[0].value } })
        expect(pick.insert.ref).toBe(`@"${active}"`)
      }
      // sanity: the non-active path is different from the active path
      expect(active).not.toBe(another)
    } finally {
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('AC-008 README 中英文设置表默认值应为关闭', () => {
    const lines = readFileSync(join(process.cwd(), 'README.md'), 'utf8').split(/\r?\n/)
    const cell = (line: string, index: 1 | 2): string => (line.split('|')[index] ?? '').trim()

    const enLine = lines.find((l) => l.startsWith('| Auto-associate current note |'))
    const zhLine = lines.find((l) => l.startsWith('| 自动关联当前笔记 |'))
    expect(enLine, 'README English Key settings row missing').toBeTruthy()
    expect(zhLine, 'README 中文主要设置行缺失').toBeTruthy()

    const enDefault = cell(enLine as string, 2).toLowerCase()
    const zhDefault = cell(zhLine as string, 2)
    expect(enDefault, `README L${lines.indexOf(enLine as string) + 1} 默认值应为 off`).toBe('off')
    expect(zhDefault, `README L${lines.indexOf(zhLine as string) + 1} 默认值应为 关`).toBe('关')
  })
})
