import { describe, expect, it, vi } from 'vitest'
import { bridgeClientSource } from '../src/bridge'

type Listener = (event: unknown) => void

function loadClient(): {
  win: any
  parent: { postMessage: ReturnType<typeof vi.fn> }
  listeners: Map<string, Listener[]>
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
  const doc = { documentElement: { lang: 'zh-CN' } }
  const nav = { language: 'zh-CN' }
  const script = bridgeClientSource()
  // 生成的是浏览器侧脚本：用最小 window/document/navigator/CustomEvent/timer 替身执行。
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
    parent,
    listeners,
    mod,
    emit(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
  }
}

function makeCtx(opts: { slots?: boolean; inputTriggers?: boolean } = {}): {
  ctx: any
  sources: any[]
  slotsRegistered: string[]
} {
  const sources: any[] = []
  const slotsRegistered: string[] = []
  const ctx: any = {
    slots: opts.slots === false
      ? undefined
      : {
          inject: (_name: string, cb: () => void) => cb(),
          register: (def: { name: string }) => {
            slotsRegistered.push(def.name)
            return {}
          },
        },
    inject(names: string[], cb: (scope: Record<string, unknown>) => void) {
      if (names.includes('inputTriggers') && opts.inputTriggers !== false) {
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
  }
  return { ctx, sources, slotsRegistered }
}

function sampleState() {
  return {
    v: 1,
    enabled: true,
    vaultRoot: 'D:\\vault',
    active: { path: 'D:\\vault\\笔记 A.md', relPath: '笔记 A.md', title: '笔记 A', basename: '笔记 A' },
    open: [
      { path: 'D:\\vault\\笔记 A.md', relPath: '笔记 A.md', title: '笔记 A', basename: '笔记 A' },
      { path: 'D:\\vault\\sub\\b.md', relPath: 'sub/b.md', title: 'b', basename: 'b' },
    ],
    notes: [
      { path: 'D:\\vault\\笔记 A.md', relPath: '笔记 A.md', title: '笔记 A', basename: '笔记 A' },
      { path: 'D:\\vault\\sub\\b.md', relPath: 'sub/b.md', title: 'b', basename: 'b' },
      { path: 'D:\\vault\\笔记 C.md', relPath: '笔记 C.md', title: '笔记 C', basename: '笔记 C' },
    ],
    defaults: { attach: true, allowWrite: true },
    updatedAt: 1,
  }
}

const req = (query: string) => ({ query, quoted: false, drilled: false, position: 'inline' as const, signal: new AbortController().signal })

describe('v3.2.0 客户端半：原生 @obsidian 候选源', () => {
  it('注册 inputTriggers 源（name=obsidian、order=-1）并在挂载时请求 Vault 状态；slots 缺失也不影响 @ 源', () => {
    const client = loadClient()
    const { ctx, sources } = makeCtx({ slots: false })
    expect(() => client.mod.apply(ctx)).not.toThrow()
    expect(sources).toHaveLength(1)
    expect(sources[0]).toMatchObject({ trigger: '@', name: 'obsidian', order: -1, showGroupTitle: false })
    expect(client.parent.postMessage).toHaveBeenCalledWith({ type: 'dsh-vault-request' }, '*')
    expect(client.win.__DSH_BRIDGE_CLIENT__.sourceRegistered).toBe(true)
  })

  it('接收 dsh-vault-state 后：空查询只列当前笔记/已打开；关键词搜索全库；@ 绝对路径可选中', async () => {
    const client = loadClient()
    const { ctx, sources } = makeCtx()
    client.mod.apply(ctx)
    const src = sources[0]
    client.emit('message', { data: { type: 'dsh-vault-state', state: sampleState() } })
    expect(client.win.__DSH_OBSIDIAN_CTX__.vaultRoot).toBe('D:\\vault')

    const empty = await src.candidates({}, req(''))
    expect(empty.map((c: any) => c.name)).toEqual(['笔记 A', 'b'])
    expect(empty[0].description).toContain('推荐 · 当前笔记')
    expect(empty[0].description).toContain('当前笔记')
    expect(empty.every((c: any) => c.icon === 'file' && c.section === 'Obsidian')).toBe(true)
    expect(JSON.stringify(empty)).not.toContain('SECRET_BODY')

    const found = await src.candidates({}, req('C'))
    expect(found.map((c: any) => c.name)).toEqual(['笔记 C'])
    const quoted = await src.candidates({}, req('"D:\\vault\\sub\\b'))
    expect(quoted.map((c: any) => c.name)).toEqual(['b'])
    expect(await src.candidates({}, req('不存在的词'))).toEqual([])
  })

  it('v3.3.2 关闭自动关联（attach=false）时：@ 仍默认把 Obsidian 当前笔记排在第一位并标记推荐', async () => {
    const client = loadClient()
    const { ctx, sources } = makeCtx()
    client.mod.apply(ctx)
    const src = sources[0]
    client.emit('message', { data: { type: 'dsh-vault-state', state: { ...sampleState(), defaults: { attach: false, allowWrite: false } } } })
    const empty = await src.candidates({}, req(''))
    expect(empty[0].name).toBe('笔记 A')
    expect(empty[0].description).toContain('推荐 · 当前笔记')
    // 输入关键词时，当前笔记若命中仍排第一；不命中则只返回匹配项
    const matched = await src.candidates({}, req('b'))
    expect(matched[0].name).toBe('b')
    expect(matched[0].description).toContain('已打开')
    const pick = src.onPick({ candidate: { value: empty[0].value } })
    expect(pick.insert.ref).toBe('@"D:\\vault\\笔记 A.md"')
  })

  it('onPick 返回原生 mention（source=obsidian、file、clipboardText=ref）；codec 恒等；openReference 回传 Obsidian', async () => {
    const client = loadClient()
    const { ctx, sources } = makeCtx()
    client.mod.apply(ctx)
    const src = sources[0]
    client.emit('message', { data: { type: 'dsh-vault-state', state: sampleState() } })
    const list = await src.candidates({}, req('笔记 A'))
    const pick = src.onPick({ candidate: { value: list[0].value } })
    expect(pick.insert).toMatchObject({
      source: 'obsidian',
      ref: '@"D:\\vault\\笔记 A.md"',
      label: '笔记 A',
      appearance: 'file',
      clipboardText: '@"D:\\vault\\笔记 A.md"',
    })
    const ref = pick.insert.ref
    const signal = new AbortController().signal
    expect(src.codec.clipboardText(ref)).toBe(ref)
    await expect(src.codec.serialize(ref, signal)).resolves.toBe(ref)
    expect(src.openReference({}, { ref, appearance: 'file' })).toBe(true)
    expect(client.parent.postMessage).toHaveBeenCalledWith({ type: 'dsh-open-in-obsidian', path: 'D:\\vault\\笔记 A.md' }, '*')
  })

  it('状态关闭时返回空候选；inputTriggers 缺失时静默降级且不阻断 setDraft/slots', () => {
    const a = loadClient()
    const { ctx, sources } = makeCtx()
    a.mod.apply(ctx)
    const src = sources[0]
    a.emit('message', { data: { type: 'dsh-vault-state', state: { ...sampleState(), enabled: false } } })
    return expect(src.candidates({}, req(''))).resolves.toEqual([]).then(() => {
      const b = loadClient()
      const mc = makeCtx({ inputTriggers: false })
      expect(() => b.mod.apply(mc.ctx)).not.toThrow()
      expect(mc.sources).toEqual([])
      expect(mc.slotsRegistered).toContain('conversation.input.left')
      expect(b.win.__DSH_BRIDGE_CLIENT__.loaded).toBe(true)
    })
  })
})
