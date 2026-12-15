import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bridgePluginSource } from '../src/bridge'
import { ACTIVE_FILE_STATE_FILE, activeFileStatePath } from '../src/active-file'

interface CtxLike {
  inject(names: string[], cb: (scope: Record<string, unknown>) => void): void
  on(name: string, handler: (...args: any[]) => unknown): void
  effect(fn: () => unknown, label?: string): void
}

/**
 * 把生成的桥接插件写到临时 profile 包目录，返回模块与可注入假服务的 ctx。
 * 用真实 ESM 动态导入，确保内联 active-note 代码语法/导入/路径解析都跑真环境。
 */
async function loadPlugin(allow: { sandboxPolicy?: boolean } = { sandboxPolicy: true }): Promise<{
  home: string
  pkgDir: string
  mod: { apply: (ctx: CtxLike) => void }
  ctx: CtxLike
  contexts: Array<{ name: string; order: number; text: (ctx?: unknown) => string; interpolate?: boolean }>
  preSteps: Array<(payload: any, next: () => Promise<any>) => Promise<any>>
  register: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  runPreStep: (agent: any) => Promise<any>
}> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-active-bridge-'))
  const pkgDir = join(home, 'profiles', 'web', 'dsh-obsidian-bridge')
  mkdirSync(pkgDir, { recursive: true })
  const file = join(pkgDir, 'index.mjs')
  writeFileSync(file, bridgePluginSource(), 'utf8')
  const mod = (await import(`${pathToFileURL(file).href}?t=${String(Date.now())}-${Math.random()}`)) as { apply: (ctx: CtxLike) => void }
  const contexts: Array<{ name: string; order: number; text: (ctx?: unknown) => string; interpolate?: boolean }> = []
  const preSteps: Array<(payload: any, next: () => Promise<any>) => Promise<any>> = []
  const register = vi.fn((_session: unknown, _root: string) => vi.fn())
  const dispose = vi.fn()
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
      // 只调用我们测试关注的注入；connection/webServer 等真实桥接路径由既有套件覆盖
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
  const runPreStep = async (agent: any): Promise<any> => {
    const payload = { agent, messages: [] }
    let next = async (): Promise<any> => ({ kind: 'enter', messages: [] })
    for (const handler of [...preSteps].reverse()) {
      const inner = next
      next = () => handler(payload, inner)
    }
    return next()
  }
  return { home, pkgDir, mod, ctx, contexts, preSteps, register, dispose, runPreStep }
}

describe('v3.2.0 桥接宿主半：当前笔记运行时上下文 + 会话级 Vault 写授权', () => {
  it('生成源码包含 active-note 上下文、写授权与独立 setup（不破坏预置的 pre-step）', () => {
    const src = bridgePluginSource()
    expect(src).toContain('obsidian:active-note')
    expect(src).toContain('bridgeSetupActiveNote')
    expect(src).toContain('registerWritableRoot')
    expect(src).toContain('agent/pre-step')
    expect(src).toContain('systemPrompt')
  })

  it('有 active-file.json 时：上下文只含路径/体量，不含正文；allowWrite 时 pre-step 注册写根，关闭后撤销', async () => {
    const t = await loadPlugin()
    try {
      const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
      const note = join(vault, '笔记 A.md')
      writeFileSync(note, 'SECRET_BODY_CONTENT 正文', 'utf8')
      const state = {
        version: 1,
        path: note,
        relPath: '笔记 A.md',
        vaultRoot: vault,
        name: '笔记 A.md',
        words: 5,
        chars: 11,
        allowWrite: true,
        updatedAt: Date.now(),
      }
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify(state), 'utf8')
      expect(t.contexts).toHaveLength(1)
      const ctxText = t.contexts[0]!.text()
      expect(ctxText).toContain(note)
      expect(ctxText).toContain('笔记 A.md')
      expect(ctxText).toContain('写入授权')
      expect(ctxText).not.toContain('SECRET_BODY_CONTENT')
      expect(ctxText).not.toContain('正文')

      const session = { id: 's1', surface: { nodes: [] } }
      const agent = { session, inbox: { nextStep: [], prepend: vi.fn() } }
      await t.runPreStep(agent)
      expect(t.register).toHaveBeenCalledWith(session, vault)
      const disposeFn = t.register.mock.results[0]?.value as ReturnType<typeof vi.fn>
      expect(disposeFn).toHaveBeenCalledTimes(0)

      // 关闭写入授权：下一次 pre-step 撤销已有的写根；上下文仍提供路径
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify({ ...state, allowWrite: false }), 'utf8')
      expect(t.contexts[0]!.text()).not.toContain('写入授权')
      await t.runPreStep(agent)
      expect(disposeFn).toHaveBeenCalledTimes(1)
      expect(t.register).toHaveBeenCalledTimes(1)

      // 清空状态：上下文为空、再次 pre-step 不注册新根
      rmSync(activeFileStatePath(t.home, 'web'), { force: true })
      expect(t.contexts[0]!.text()).toBe('')
      await t.runPreStep(agent)
      expect(t.register).toHaveBeenCalledTimes(1)
      rmSync(vault, { recursive: true, force: true })
    } finally {
      rmSync(t.home, { recursive: true, force: true })
    }
  })

  it('allowWrite 缺省/为 false、状态过期、笔记文件不存在时：不注册写根，上下文为空或仅路径', async () => {
    const t = await loadPlugin()
    try {
      const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
      const note = join(vault, 'n.md')
      writeFileSync(note, 'x', 'utf8')
      const base = { version: 1, path: note, relPath: 'n.md', vaultRoot: vault, name: 'n.md', words: 1, chars: 1, updatedAt: Date.now() }
      const session = { id: 's2', surface: { nodes: [] } }
      const agent = { session, inbox: { nextStep: [], prepend: vi.fn() } }
      // 缺省 allowWrite：不注册
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify(base), 'utf8')
      expect(t.contexts[0]!.text()).toContain(note)
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      // 过期：上下文为空、不注册
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify({ ...base, allowWrite: true, updatedAt: Date.now() - 25 * 60 * 60 * 1000 }), 'utf8')
      expect(t.contexts[0]!.text()).toBe('')
      await t.runPreStep(agent)
      expect(t.register).not.toHaveBeenCalled()
      // 笔记文件不存在：上下文为空
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify({ ...base, allowWrite: true, path: join(vault, 'missing.md') }), 'utf8')
      expect(t.contexts[0]!.text()).toBe('')
      rmSync(vault, { recursive: true, force: true })
    } finally {
      rmSync(t.home, { recursive: true, force: true })
    }
  })

  it('sandboxPolicy 服务缺失时：不抛错、上下文仍可用、不注册写根', async () => {
    const t = await loadPlugin({ sandboxPolicy: false })
    try {
      const vault = mkdtempSync(join(tmpdir(), 'dsh-active-vault-'))
      const note = join(vault, 'n.md')
      writeFileSync(note, 'x', 'utf8')
      writeFileSync(activeFileStatePath(t.home, 'web'), JSON.stringify({ version: 1, path: note, relPath: 'n.md', vaultRoot: vault, name: 'n.md', words: 1, chars: 1, allowWrite: true, updatedAt: Date.now() }), 'utf8')
      expect(t.contexts[0]!.text()).toContain(note)
      const session = { id: 's3', surface: { nodes: [] } }
      await expect(t.runPreStep({ session, inbox: { nextStep: [], prepend: vi.fn() } })).resolves.toEqual({ kind: 'enter', messages: [] })
      expect(t.register).not.toHaveBeenCalled()
      rmSync(vault, { recursive: true, force: true })
    } finally {
      rmSync(t.home, { recursive: true, force: true })
    }
  })
})
