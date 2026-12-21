import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bridgePluginSource } from '../src/bridge'
import { bridgeStateDir } from '../src/bridge-state-dir'
import {
  BRIDGE_LIVE_TTL_MS,
  bridgeLiveStatePath,
  clearBridgeLiveState,
  makeBridgeLiveState,
  readBridgeLiveState,
  writeBridgeLiveState,
} from '../src/bridge-live-state'
import { activeFileStatePath, clearActiveFileState, makeActiveFileState, writeActiveFileState } from '../src/active-file'

interface CtxLike {
  inject(names: string[], cb: (scope: Record<string, unknown>) => void): void
  on(name: string, handler: (...args: any[]) => unknown): void
  effect(fn: () => unknown, label?: string): void
}

async function loadPlugin(allow: { sandboxPolicy?: boolean } = { sandboxPolicy: true }): Promise<{
  home: string
  stateDir: string
  mod: { apply: (ctx: CtxLike) => void }
  ctx: CtxLike
  contexts: Array<{ name: string; order: number; text: (ctx?: unknown) => string; interpolate?: boolean }>
  preSteps: Array<(payload: any, next: () => Promise<any>) => Promise<any>>
  register: ReturnType<typeof vi.fn>
  runPreStep: (agent: any, messages?: any[]) => Promise<any>
  cleanup: () => void
}> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-active-bridge-'))
  const stateDir = bridgeStateDir(home, 'web')
  const pkgDir = join(home, 'profiles', 'web', 'dsh-obsidian-bridge')
  mkdirSync(pkgDir, { recursive: true })
  const file = join(pkgDir, 'index.mjs')
  writeFileSync(file, bridgePluginSource(stateDir), 'utf8')
  const mod = (await import(`${pathToFileURL(file).href}?t=${String(Date.now())}-${Math.random()}`)) as { apply: (ctx: CtxLike) => void }
  const contexts: Array<{ name: string; order: number; text: (ctx?: unknown) => string; interpolate?: boolean }> = []
  const preSteps: Array<(payload: any, next: () => Promise<any>) => Promise<any>> = []
  const register = vi.fn((_session: unknown, _root: string) => vi.fn())
  const systemPrompt = {
    context: vi.fn((def: any) => {
      contexts.push(def)
      return vi.fn()
    }),
  }
  const sandboxPolicy = { registerWritableRoot: register }
  const effects: Array<() => void> = []
  const ctx: CtxLike = {
    inject(names, cb) {
      const scope: Record<string, unknown> = { effect: (fn: () => unknown) => { const d = fn(); if (typeof d === 'function') effects.push(d as () => void) } }
      if (names.includes('systemPrompt')) scope.systemPrompt = systemPrompt
      if (names.includes('sandboxPolicy') && allow.sandboxPolicy === true) scope.sandboxPolicy = sandboxPolicy
      if (names.every((n) => n in scope)) cb(scope)
    },
    on(name, handler) {
      if (name === 'agent/pre-step') preSteps.push(handler as any)
    },
    effect(fn) {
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
    for (const dispose of effects) { try { dispose() } catch { /* ignore */ } }
    try { rmSync(stateDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { home, stateDir, mod, ctx, contexts, preSteps, register, runPreStep, cleanup }
}

function writeLive(home: string, sessionId: string, now: number = Date.now(), vaultRoot = ''): void {
  const w = writeBridgeLiveState(home, 'web', makeBridgeLiveState({ sessionId, vaultRoot, now }))
  expect(w.ok).toBe(true)
}

describe('v3.3.0 桥接宿主半：连接会话门控 + 当前笔记上下文 + 写授权', () => {
  it('生成源码含连接会话过滤、内存/文件心跳 TTL、精简上下文、按需注入与写授权', () => {
    const src = bridgePluginSource()
    expect(src).toContain('obsidian:active-note')
    expect(src).toContain('bridgeSetupActiveNote')
    expect(src).toContain('maybeInjectOnDemandNote')
    expect(src).toContain('autoAssoc')
    expect(src).toContain('bridgeConnectedForSession')
    expect(src).toContain('bridge-live.json')
    expect(src).toContain('BRIDGE_LIVE_TTL_MS = 10000')
    expect(src).toContain("text: (context)")
    expect(src).toContain('registerWritableRoot')
    expect(src).toContain('agent/pre-step')
    expect(src).toContain('systemPrompt')
    expect(src).toContain('DSH_OBSIDIAN_BRIDGE_STATE_DIR')
  })

  it('仅连接会话（bridge-live sessionId 命中）获得精简上下文与写授权；其它会话为空/不授权；allowWrite 关闭后撤销', async () => {
    const t = await loadPlugin()
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, '笔记 A.md')
      writeFileSync(note, 'SECRET_BODY_CONTENT 正文', 'utf8')
      writeLive(t.home, 's1', Date.now(), vault)
      const w = writeActiveFileState(t.home, 'web', makeActiveFileState({
        path: note,
        relPath: '笔记 A.md',
        vaultRoot: vault,
        name: '笔记 A.md',
        text: 'SECRET_BODY_CONTENT 正文',
        allowWrite: true,
        autoAssoc: true,
      }))
      expect(w.ok).toBe(true)
      // v3.3.0：运行时状态位于 %TEMP% 状态目录，不在已安装桥接包目录
      expect(w.path).toBe(activeFileStatePath(t.home, 'web'))
      expect(w.path).toContain('dsh-obsidian-bridge-state')
      expect(w.path.replaceAll('\\', '/')).not.toContain('profiles/')

      const ctxText = t.contexts[0]!.text({ session: { id: 's1' } })
      expect(ctxText).toContain(note)
      expect(ctxText).toContain('笔记 A.md')
      expect(ctxText).toContain('Obsidian 当前笔记')
      expect(ctxText).not.toContain('SECRET_BODY_CONTENT')
      expect(ctxText).not.toContain('写入授权')
      expect(ctxText).not.toContain('按需 read')
      expect(ctxText).not.toContain('已获')
      // v3.3.2：自动关联开启时只保留一行纯事实
      expect(ctxText.split('\n').length).toBe(1)
      expect(ctxText.length).toBeLessThan(300)
      // 非连接会话 / 缺失 session context：完全不返回
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toBe('')
      expect(t.contexts[0]!.text({})).toBe('')
      expect(t.contexts[0]!.text()).toBe('')

      const session = { id: 's1', surface: { nodes: [] } }
      const agent = { session, inbox: { nextStep: [], prepend: vi.fn() } }
      await t.runPreStep(agent)
      expect(t.register).toHaveBeenCalledWith(session, vault)
      // v3.3.2：不再每会话单独投递 [BRIDGES 约定] 消息
      expect(agent.inbox.prepend).not.toHaveBeenCalled()
      const disposeFn = t.register.mock.results[0]?.value as ReturnType<typeof vi.fn>
      expect(disposeFn).toHaveBeenCalledTimes(0)

      // 非连接会话 pre-step 不注册写根
      const otherSession = { id: 's2', surface: { nodes: [] } }
      const otherInbox = { nextStep: [], prepend: vi.fn() }
      await t.runPreStep({ session: otherSession, inbox: otherInbox })
      expect(t.register).toHaveBeenCalledTimes(1)
      expect(otherInbox.prepend).not.toHaveBeenCalled()

      // 关闭写入授权：下一次 pre-step / 轮询校验撤销已有写根；上下文仍提供路径
      writeActiveFileState(t.home, 'web', makeActiveFileState({
        path: note, relPath: '笔记 A.md', vaultRoot: vault, name: '笔记 A.md', text: 'x', allowWrite: false, autoAssoc: true,
      }))
      const ctxNoWrite = t.contexts[0]!.text({ session: { id: 's1' } })
      expect(ctxNoWrite).toContain(note)
      expect(ctxNoWrite).not.toContain('写入授权')
      await t.runPreStep(agent)
      expect(disposeFn).toHaveBeenCalledTimes(1)
      expect(t.register).toHaveBeenCalledTimes(1)

      // 清空状态：上下文为空、再次 pre-step 不注册新根
      clearActiveFileState(t.home, 'web')
      expect(t.contexts[0]!.text({ session: { id: 's1' } })).toBe('')
      await t.runPreStep(agent)
      expect(t.register).toHaveBeenCalledTimes(1)
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('心跳缺失/过期/会话不匹配时：上下文为空且不注册写根；allowWrite 缺省或笔记丢失时同样不授权', async () => {
    const t = await loadPlugin()
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, 'n.md')
      writeFileSync(note, 'x', 'utf8')
      const writeState = (allowWrite: boolean, path = note): void => {
        writeActiveFileState(t.home, 'web', makeActiveFileState({ path, relPath: 'n.md', vaultRoot: vault, name: 'n.md', text: 'x', allowWrite }))
      }
      const session = { id: 's2', surface: { nodes: [] } }
      const agent = { session, inbox: { nextStep: [], prepend: vi.fn() } }
      writeState(true)
      // 无心跳：完全不可见
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toBe('')
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      expect(agent.inbox.prepend).not.toHaveBeenCalled()
      // 心跳过期（>10s）
      writeLive(t.home, 's2', Date.now() - BRIDGE_LIVE_TTL_MS - 100, vault)
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toBe('')
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      // 会话 id 不匹配
      writeLive(t.home, 's-other', Date.now(), vault)
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toBe('')
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      // 心跳有效但 allowWrite 缺省：有上下文、不注册写根
      writeLive(t.home, 's2', Date.now(), vault)
      writeState(false)
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toContain(note)
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      // 笔记文件不存在：上下文为空
      writeState(true, join(vault, 'missing.md'))
      expect(t.contexts[0]!.text({ session: { id: 's2' } })).toBe('')
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('sandboxPolicy 服务缺失时：有连接心跳的上下文仍可用、不抛错、不注册写根', async () => {
    const t = await loadPlugin({ sandboxPolicy: false })
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, 'n.md')
      writeFileSync(note, 'x', 'utf8')
      writeLive(t.home, 's3', Date.now(), vault)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: note, relPath: 'n.md', vaultRoot: vault, name: 'n.md', text: 'x', allowWrite: true }))
      expect(t.contexts[0]!.text({ session: { id: 's3' } })).toContain(note)
      const session = { id: 's3', surface: { nodes: [] } }
      await expect(t.runPreStep({ session, inbox: { nextStep: [], prepend: vi.fn() } })).resolves.toEqual({ kind: 'enter', messages: [] })
      expect(t.register).not.toHaveBeenCalled()
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('客户端半不可用时的通配会话 *（旧版 path/dom 兼容回退）：保留旧版全局上下文与写授权', async () => {
    const t = await loadPlugin()
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, 'compat.md')
      writeFileSync(note, 'x', 'utf8')
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: note, relPath: 'compat.md', vaultRoot: vault, name: 'compat.md', text: 'x', allowWrite: true }))
      // 无通配心跳前仍为空
      expect(t.contexts[0]!.text({ session: { id: 'any-1' } })).toBe('')
      writeLive(t.home, '*', Date.now(), vault)
      const txt1 = t.contexts[0]!.text({ session: { id: 'any-1' } })
      const txt2 = t.contexts[0]!.text({ session: { id: 'any-2' } })
      expect(txt1).toContain(note)
      expect(txt2).toContain(note)
      expect(txt1).not.toContain('写入授权')
      const session = { id: 'any-1', surface: { nodes: [] } }
      await t.runPreStep({ session, inbox: { nextStep: [], prepend: vi.fn() } })
      expect(t.register).toHaveBeenCalledWith(session, vault)
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('v3.3.2 自动关联关闭（autoAssoc=false）：不保持注入；明确提到当前笔记/当前文件才按需注入一次，同一消息去重', async () => {
    const t = await loadPlugin()
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, '按需.md')
      writeFileSync(note, '正文', 'utf8')
      writeLive(t.home, 's1', Date.now(), vault)
      writeActiveFileState(t.home, 'web', makeActiveFileState({
        path: note, relPath: '按需.md', vaultRoot: vault, name: '按需.md', text: '正文', allowWrite: true, autoAssoc: false,
      }))
      // 关闭自动关联：即使连接正常也不保持注入
      expect(t.contexts[0]!.text({ session: { id: 's1' } })).toBe('')
      const session = { id: 's1', surface: { nodes: [] } }
      const prepend = vi.fn()
      const agent = { session, inbox: { nextStep: [], prepend } }
      // 普通无关消息：不注入
      await t.runPreStep(agent, [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '帮我查个 React 问题' }] }])
      expect(prepend).not.toHaveBeenCalled()
      // 明确提到「当前笔记」：按需投递一行真实路径
      const msgCurrent = { id: 'u2', role: 'user', content: [{ type: 'text', text: '帮我看看当前笔记' }] }
      await t.runPreStep(agent, [msgCurrent])
      expect(prepend).toHaveBeenCalledTimes(1)
      const notice = prepend.mock.calls[0]?.[1] as { source?: { summary?: string }; content?: Array<{ text?: string }> }
      expect(prepend.mock.calls[0]?.[0]).toBe('next-step')
      expect(notice.source?.summary).toBe('[Obsidian 当前笔记] 按需')
      expect(notice.content?.[0]?.text).toContain(note)
      expect(notice.content?.[0]?.text).toContain('Obsidian 当前笔记')
      expect(notice.content?.[0]?.text).not.toContain('写入授权')
      // 同一消息再次进入 pre-step：不重复投递
      await t.runPreStep(agent, [msgCurrent])
      expect(prepend).toHaveBeenCalledTimes(1)
      // 模糊的「这篇」在按需模式下不猜；不注入
      await t.runPreStep(agent, [{ id: 'u3', role: 'user', content: [{ type: 'text', text: '改一下这篇' }] }])
      expect(prepend).toHaveBeenCalledTimes(1)
      // @当前文件：再次按需注入
      await t.runPreStep(agent, [{ id: 'u4', role: 'user', content: [{ type: 'text', text: '@当前文件 看下这个' }] }])
      expect(prepend).toHaveBeenCalledTimes(2)
      // 非连接会话：不按需注入，也不注册写根
      const otherSession = { id: 's-other', surface: { nodes: [] } }
      const otherPrepend = vi.fn()
      await t.runPreStep({ session: otherSession, inbox: { nextStep: [], prepend: otherPrepend } }, [msgCurrent])
      expect(otherPrepend).not.toHaveBeenCalled()
      // 关闭自动关联不影响 allowWrite=true 的写根授权
      expect(t.register).toHaveBeenCalledWith(session, vault)
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })

  it('v3.3.2 按需模式下选区消息（BRIDGES 行）：只由编辑指令携带路径，不重复注入当前笔记上下文', async () => {
    const t = await loadPlugin()
    const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
    try {
      const note = join(vault, '选区.md')
      writeFileSync(note, '第一行', 'utf8')
      writeLive(t.home, 's1', Date.now(), vault)
      writeActiveFileState(t.home, 'web', makeActiveFileState({
        path: note, relPath: '选区.md', vaultRoot: vault, name: '选区.md', text: '第一行', allowWrite: false, autoAssoc: false,
      }))
      const session = { id: 's1', surface: { nodes: [] } }
      const prepend = vi.fn()
      const agent = { session, inbox: { nextStep: [], prepend } }
      const line = `[ BRIDGES is delivering packages for you…… · 3 words · L1:1-L1:3 · ${note} · ] 改一下当前笔记`
      await t.runPreStep(agent, [{ id: 'u1', role: 'user', content: [{ type: 'text', text: line }] }])
      expect(prepend).toHaveBeenCalledTimes(1)
      const notice = prepend.mock.calls[0]?.[1] as { source?: { summary?: string }; content?: Array<{ text?: string }> }
      expect(notice.source?.summary).toContain('[BRIDGES 编辑指令]')
      expect(notice.content?.[0]?.text).toContain(note)
      expect(notice.content?.[0]?.text).not.toContain('[Obsidian 当前笔记]')
    } finally {
      t.cleanup()
      rmSync(vault, { recursive: true, force: true })
    }
  })
})

describe('v3.3.0 bridge-live 心跳状态文件（%TEMP% 状态目录）', () => {
  it('写入/读取/过期/清空；路径不在 DSH_HOME profile 内', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-live-state-'))
    try {
      const now = 2_000_000_000_000
      const state = makeBridgeLiveState({ sessionId: 's1', vaultRoot: 'D:\\vault', now })
      const w = writeBridgeLiveState(home, 'web', state)
      expect(w.ok).toBe(true)
      expect(w.path).toContain('dsh-obsidian-bridge-state')
      expect(w.path.replaceAll('\\', '/')).not.toContain('profiles/')
      expect(readBridgeLiveState(home, 'web', now)?.sessionId).toBe('s1')
      expect(readBridgeLiveState(home, 'web', now + BRIDGE_LIVE_TTL_MS + 1)).toBeNull()
      // 未来时间超过容差
      expect(readBridgeLiveState(home, 'web', now - 61_000)).toBeNull()
      clearBridgeLiveState(home, 'web')
      expect(readBridgeLiveState(home, 'web', now)).toBeNull()
    } finally {
      rmSync(bridgeStateDir(home, 'web'), { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('v3.4.1 按会话隔离桥接运行时状态', () => {
  it('同 home/profile 下两个会话的 live/active 不互相覆盖，宿主按当前会话读取', async () => {
    const t = await loadPlugin()
    const vaultA = mkdtempSync(join(tmpdir(), 'dsh-vault-scope-a-'))
    const vaultB = mkdtempSync(join(tmpdir(), 'dsh-vault-scope-b-'))
    try {
      const noteA = join(vaultA, 'A.md')
      const noteB = join(vaultB, 'B.md')
      writeFileSync(noteA, 'A', 'utf8')
      writeFileSync(noteB, 'B', 'utf8')
      const now = Date.now()
      expect(writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: 's1', vaultRoot: vaultA, now })).ok).toBe(true)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteA, relPath: 'A.md', vaultRoot: vaultA, name: 'A.md', text: 'A', allowWrite: true }))
      const scopedLive = writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: 's2', vaultRoot: vaultB, now }), 's2')
      expect(scopedLive.ok).toBe(true)
      expect(scopedLive.path).toContain('session-')
      expect(scopedLive.path).not.toBe(bridgeLiveStatePath(t.home, 'web'))
      const scopedActive = writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteB, relPath: 'B.md', vaultRoot: vaultB, name: 'B.md', text: 'B', allowWrite: true }), 's2')
      expect(scopedActive.ok).toBe(true)
      expect(scopedActive.path).not.toBe(activeFileStatePath(t.home, 'web'))

      const ctx = t.contexts[0]!
      expect(ctx.text({ session: { id: 's1' } })).toContain(noteA)
      expect(ctx.text({ session: { id: 's2' } })).toContain(noteB)
      expect(ctx.text({ session: { id: 's2' } })).not.toContain(noteA)

      clearBridgeLiveState(t.home, 'web', 's2')
      expect(ctx.text({ session: { id: 's2' } })).toBe('')
      expect(readBridgeLiveState(t.home, 'web')).not.toBeNull()
    } finally {
      t.cleanup()
      rmSync(vaultA, { recursive: true, force: true })
      rmSync(vaultB, { recursive: true, force: true })
    }
  })

  it('宿主校验 live/active 的 vaultRoot 与文件路径，跨库 active-file 不被采用', async () => {
    const t = await loadPlugin()
    const vaultA = mkdtempSync(join(tmpdir(), 'dsh-vault-scope-c-'))
    const vaultB = mkdtempSync(join(tmpdir(), 'dsh-vault-scope-d-'))
    try {
      const outside = join(vaultB, 'outside.md')
      const inside = join(vaultA, 'inside.md')
      writeFileSync(outside, 'x', 'utf8')
      writeFileSync(inside, 'x', 'utf8')
      const now = Date.now()
      writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: 's3', vaultRoot: vaultA, now }), 's3')
      const ctx = t.contexts[0]!

      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: inside, relPath: 'inside.md', vaultRoot: vaultB, name: 'inside.md', text: 'x' }), 's3')
      expect(ctx.text({ session: { id: 's3' } })).toBe('')

      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: outside, relPath: 'outside.md', vaultRoot: vaultA, name: 'outside.md', text: 'x' }), 's3')
      expect(ctx.text({ session: { id: 's3' } })).toBe('')

      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: inside, relPath: 'inside.md', vaultRoot: vaultA, name: 'inside.md', text: 'x' }), 's3')
      expect(ctx.text({ session: { id: 's3' } })).toContain(inside)
    } finally {
      t.cleanup()
      rmSync(vaultA, { recursive: true, force: true })
      rmSync(vaultB, { recursive: true, force: true })
    }
  })

  it('同一 sessionId 的两个本机实例按 PID 隔离；通配回退也只认可本进程 PID', async () => {
    const t = await loadPlugin()
    const vaultA = mkdtempSync(join(tmpdir(), 'dsh-vault-pid-a-'))
    const vaultB = mkdtempSync(join(tmpdir(), 'dsh-vault-pid-b-'))
    try {
      const noteA = join(vaultA, 'A.md')
      const noteB = join(vaultB, 'B.md')
      writeFileSync(noteA, 'A', 'utf8')
      writeFileSync(noteB, 'B', 'utf8')
      const now = Date.now()
      const own = process.pid
      const other = own + 1
      const liveA = writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: 'shared', vaultRoot: vaultA, now }), 'shared', own)
      const liveB = writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: 'shared', vaultRoot: vaultB, now }), 'shared', other)
      expect(liveA.ok).toBe(true)
      expect(liveB.ok).toBe(true)
      expect(liveA.path).toContain(`pid-${own}`)
      expect(liveA.path).not.toBe(liveB.path)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteA, relPath: 'A.md', vaultRoot: vaultA, name: 'A.md', text: 'A' }), 'shared', own)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteB, relPath: 'B.md', vaultRoot: vaultB, name: 'B.md', text: 'B' }), 'shared', other)
      const ctx = t.contexts[0]!
      expect(ctx.text({ session: { id: 'shared' } })).toContain(noteA)
      expect(ctx.text({ session: { id: 'shared' } })).not.toContain(noteB)
      clearBridgeLiveState(t.home, 'web', 'shared', own)
      expect(ctx.text({ session: { id: 'shared' } })).toBe('')

      // 另一个 PID 的通配回退不应被本进程读到；换成自己的 PID 后才生效。
      writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: '*', vaultRoot: vaultA, now }), '*', other)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteB, relPath: 'B.md', vaultRoot: vaultB, name: 'B.md', text: 'B' }), '*', other)
      expect(ctx.text({ session: { id: 'only-other' } })).toBe('')
      writeBridgeLiveState(t.home, 'web', makeBridgeLiveState({ sessionId: '*', vaultRoot: vaultA, now }), '*', own)
      writeActiveFileState(t.home, 'web', makeActiveFileState({ path: noteA, relPath: 'A.md', vaultRoot: vaultA, name: 'A.md', text: 'A' }), '*', own)
      expect(ctx.text({ session: { id: 'only-other' } })).toContain(noteA)
    } finally {
      t.cleanup()
      rmSync(vaultA, { recursive: true, force: true })
      rmSync(vaultB, { recursive: true, force: true })
    }
  })
})
