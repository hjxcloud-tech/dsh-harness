import { describe, expect, it, vi } from 'vitest'
import { bridgeClientSource } from '../src/bridge'

type Listener = (event: any) => void

interface ClientHarness {
  doc: any
  win: any
  docListeners: Map<string, Listener[]>
  source: any
  component: (props: any) => any
  emitVaultState: (state: any) => void
  addDocListener: (type: string, fn: Listener) => void
  setActiveElement: (el: any) => void
  setMenuOpen: (open: boolean) => void
}

const sampleVaultState = () => ({
  v: 1,
  enabled: true,
  vaultRoot: 'D:\\vault',
  active: { path: 'D:\\vault\\当前笔记.md', relPath: '当前笔记.md', title: '当前笔记', basename: '当前笔记' },
  open: [{ path: 'D:\\vault\\其他.md', relPath: '其他.md', title: '其他', basename: '其他' }],
  notes: [
    { path: 'D:\\vault\\当前笔记.md', relPath: '当前笔记.md', title: '当前笔记', basename: '当前笔记' },
    { path: 'D:\\vault\\其他.md', relPath: '其他.md', title: '其他', basename: '其他' },
    { path: 'D:\\vault\\04 project\\珠海弈源\\研判文件\\珠海弈源科技投资建议书 1217.md', relPath: '04 project/珠海弈源/研判文件/珠海弈源科技投资建议书 1217.md', title: '珠海弈源科技投资建议书 1217', basename: '珠海弈源科技投资建议书 1217' },
  ],
  defaults: { attach: false, allowWrite: false },
  updatedAt: 1,
})

function makeClient(): ClientHarness {
  let menuOpen = true
  const activeEl: any = { closest: (sel: string) => (sel === '[data-composer-input]' ? activeEl : null) }
  const docListeners = new Map<string, Listener[]>()
  const winListeners = new Map<string, Listener[]>()
  const doc: any = {
    documentElement: { lang: 'zh-CN' },
    activeElement: activeEl,
    addEventListener(type: string, fn: Listener) {
      const list = docListeners.get(type) ?? []
      list.push(fn)
      docListeners.set(type, list)
    },
    querySelector(sel: string) {
      if (sel === '[data-trigger-menu]') return menuOpen ? {} : null
      return null
    },
  }
  const parent = { postMessage: vi.fn() }
  const win: any = {
    parent,
    top: parent,
    self: null,
    __DSH_BRIDGE_CLIENT__: undefined,
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? []
      list.push(fn)
      winListeners.set(type, list)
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
  const script = bridgeClientSource()
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('window', 'document', 'navigator', 'CustomEvent', 'setTimeout', script)(
    win,
    doc,
    { language: 'zh-CN' },
    FakeCustomEvent,
    () => 0,
  )
  if (!mod) throw new Error('client module not loaded')

  let source: any
  let component: (props: any) => any = () => null
  const ctx: any = {
    slots: {
      inject: (_name: string, cb: () => void) => cb(),
      register: (def: { name: string }, comp: (props: any) => any) => {
        if (def.name === 'conversation.input.left') component = comp
        return {}
      },
    },
    inject(names: string[], cb: (scope: Record<string, unknown>) => void) {
      if (names.includes('inputTriggers')) {
        cb({
          inputTriggers: {
            registerSource(src: unknown) {
              source = src
              return () => undefined
            },
          },
          effect(fn: () => unknown) { return fn() },
        })
      }
    },
  }
  mod.apply(ctx)
  return {
    doc,
    win,
    docListeners,
    source,
    get component() { return component },
    emitVaultState(state: any) {
      for (const fn of winListeners.get('message') ?? []) fn({ data: { type: 'dsh-vault-state', state } })
    },
    addDocListener(type: string, fn: Listener) {
      const list = docListeners.get(type) ?? []
      list.push(fn)
      docListeners.set(type, list)
    },
    setActiveElement(el: any) { doc.activeElement = el },
    setMenuOpen(open: boolean) { menuOpen = open },
  }
}

function makeInput() {
  const state = {
    draft: '@',
    caret: 1,
    occurrences: [] as unknown[],
    draftRev: 1,
    setDraftCalls: [] as string[],
    insertCalls: [] as Array<{ text: string; span: any }>,
    insertResult: true,
  }
  const actions = {
    setDraft: vi.fn((text: string) => {
      state.setDraftCalls.push(text)
      state.draft = text
      state.caret = text.length
      state.draftRev += 1
    }),
    captureInsertion: vi.fn(() => ({ start: state.caret, end: state.caret, draftRev: state.draftRev })),
    insertText: vi.fn((text: string, span: { start: number; end: number; draftRev: number }) => {
      state.insertCalls.push({ text, span })
      if (!state.insertResult || span.draftRev !== state.draftRev) return false
      state.draft = state.draft.slice(0, span.start) + text + state.draft.slice(span.end, state.draft.length)
      state.caret = span.start + text.length
      state.draftRev += 1
      return true
    }),
  }
  return { state, actions }
}

function renderInput(client: ClientHarness, input: ReturnType<typeof makeInput>): void {
  const snapshot = {
    draft: input.state.draft,
    occurrences: input.state.occurrences,
    draftRev: input.state.draftRev,
    phase: 'plain' as const,
  }
  client.component({
    inputActions: input.actions,
    useInput: (selector: (s: any) => unknown) => selector(snapshot),
    sessionId: 'session-1',
  })
}

function fireKey(client: ClientHarness, init: Record<string, unknown>): any {
  const ev: any = {
    key: ' ',
    code: 'Space',
    keyCode: 32,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...init,
  }
  for (const fn of client.docListeners.get('keydown') ?? []) fn(ev)
  return ev
}

describe('v3.3.5 @ 空格输入兼容（真实生成客户端脚本）', () => {
  it('菜单打开且光标在独立 @ 后：空 token 用 insertText 插引号，不插入空格；@ 关键词在末尾用 setDraft 转引号', () => {
    const client = makeClient()
    const input = makeInput()
    renderInput(client, input)
    client.emitVaultState(sampleVaultState())

    const first = fireKey(client, {})
    expect(input.actions.insertText).toHaveBeenCalledWith('"', { start: 1, end: 1, draftRev: 1 })
    expect(input.actions.setDraft).not.toHaveBeenCalled()
    expect(input.state.draft).toBe('@"')
    expect(first.preventDefault).toHaveBeenCalledTimes(1)
    expect(first.stopPropagation).toHaveBeenCalledTimes(1)

    // 选中引号前的输入状态：用带空格的文档名查询，仍能推荐全库匹配文档
    renderInput(client, input)
    return client.source.candidates({}, { query: '珠海 投资', quoted: true, drilled: false, position: 'leading', signal: new AbortController().signal }).then((list: any[]) => {
      expect(list.map((x) => x.name)).toEqual(['珠海弈源科技投资建议书 1217'])
      expect(JSON.parse(list[0].value).mention).toBe('@"D:\\vault\\04 project\\珠海弈源\\研判文件\\珠海弈源科技投资建议书 1217.md"')
    }).then(() => {
      input.state.draft = '@珠海弈源'
      input.state.caret = input.state.draft.length
      renderInput(client, input)
      const second = fireKey(client, {})
      expect(input.actions.setDraft).toHaveBeenCalledWith('@"珠海弈源')
      expect(input.state.draft).toBe('@"珠海弈源')
      expect(second.preventDefault).toHaveBeenCalledTimes(1)
    })
  })

  it('行内 @ 后的空格也支持；已有引号、菜单关闭、非 composer、已有 chip、输入法/修饰键均不改写', async () => {
    // inline @
    const inline = makeClient()
    const a = makeInput(); a.state.draft = '请看 @'; a.state.caret = a.state.draft.length
    renderInput(inline, a); inline.emitVaultState(sampleVaultState())
    const ev = fireKey(inline, {})
    expect(a.state.draft).toBe('请看 @"')
    expect(ev.preventDefault).toHaveBeenCalledTimes(1)
    expect(await inline.source.candidates({}, { query: '投资建议书', quoted: true, drilled: false, position: 'inline', signal: new AbortController().signal })).toHaveLength(1)

    // 已带引号：不处理
    const quoted = makeClient(); const b = makeInput(); b.state.draft = '@"珠海'; b.state.caret = b.state.draft.length
    renderInput(quoted, b); quoted.emitVaultState(sampleVaultState())
    const qev = fireKey(quoted, {})
    expect(b.actions.insertText).not.toHaveBeenCalled(); expect(b.actions.setDraft).not.toHaveBeenCalled(); expect(qev.preventDefault).not.toHaveBeenCalled()

    // 菜单关闭（例如用户先按了 Esc）：空格保持原义
    const closed = makeClient(); closed.setMenuOpen(false); const c = makeInput()
    renderInput(closed, c); closed.emitVaultState(sampleVaultState())
    expect(fireKey(closed, {}).preventDefault).not.toHaveBeenCalled(); expect(c.actions.insertText).not.toHaveBeenCalled()

    // 焦点不在 composer：不处理
    const outside = makeClient(); outside.setActiveElement({ closest: () => null }); const d = makeInput()
    renderInput(outside, d); outside.emitVaultState(sampleVaultState())
    expect(fireKey(outside, {}).preventDefault).not.toHaveBeenCalled()

    // 已有 reference chip：不改写，避免整段 setDraft 丢失 chip
    const chip = makeClient(); const e = makeInput(); e.state.draft = '看 @'; e.state.caret = 3; e.state.occurrences = [{ ref: 'file' }]
    renderInput(chip, e); chip.emitVaultState(sampleVaultState())
    expect(fireKey(chip, {}).preventDefault).not.toHaveBeenCalled()

    // IME 组合态 / Ctrl+Space：不处理
    const ime = makeClient(); const f = makeInput(); renderInput(ime, f); ime.emitVaultState(sampleVaultState())
    expect(fireKey(ime, { isComposing: true }).preventDefault).not.toHaveBeenCalled()
    expect(fireKey(ime, { ctrlKey: true }).preventDefault).not.toHaveBeenCalled()

    // 非独立 @（邮箱样式）：不处理
    const email = makeClient(); const g = makeInput(); g.state.draft = 'a@'; g.state.caret = 2; renderInput(email, g); email.emitVaultState(sampleVaultState())
    expect(fireKey(email, {}).preventDefault).not.toHaveBeenCalled()

    // 光标不在末尾的裸 @文档名：菜单仍在，但不改写以免移动光标/破坏后文
    const middle = makeClient(); const h = makeInput(); h.state.draft = '@珠海后续'; h.state.caret = 3; renderInput(middle, h); middle.emitVaultState(sampleVaultState())
    expect(fireKey(middle, {}).preventDefault).not.toHaveBeenCalled()

    // 桥接关闭：不处理
    const off = makeClient(); const i = makeInput(); renderInput(off, i); off.emitVaultState({ ...sampleVaultState(), enabled: false })
    expect(fireKey(off, {}).preventDefault).not.toHaveBeenCalled()
  })

  it('insertText 被编辑器拒绝时不阻止默认空格', () => {
    const client = makeClient()
    const input = makeInput()
    input.state.insertResult = false
    renderInput(client, input)
    client.emitVaultState(sampleVaultState())
    const ev = fireKey(client, {})
    expect(ev.preventDefault).not.toHaveBeenCalled()
    expect(input.state.draft).toBe('@')
  })
})
