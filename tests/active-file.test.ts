import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ACTIVE_FILE_TTL_MS,
  activeFileStatePath,
  buildActiveFileContext,
  buildVaultStatePayload,
  clearActiveFileState,
  countActiveFileWords,
  formatVaultMention,
  isActiveFileExtension,
  makeActiveFileState,
  makeVaultNoteRef,
  readActiveFileState,
  writeActiveFileState,
} from '../src/active-file'
import { bridgeStateDir } from '../src/bridge-state-dir'

describe('active-file（当前笔记关联状态）', () => {
  it('只接受文本笔记扩展名', () => {
    expect(isActiveFileExtension('md')).toBe(true)
    expect(isActiveFileExtension('MD')).toBe(true)
    expect(isActiveFileExtension('txt')).toBe(true)
    expect(isActiveFileExtension('canvas')).toBe(false)
    expect(isActiveFileExtension('pdf')).toBe(false)
    expect(isActiveFileExtension('')).toBe(false)
  })

  it('makeActiveFileState 只记路径与体量，不包含正文', () => {
    const text = '这是正文 SECRET_BODY 内容。\n第二段。'
    const s = makeActiveFileState({ path: 'D:\\vault\\note.md', relPath: 'note.md', vaultRoot: 'D:\\vault', name: 'note.md', text, now: 1000 })
    expect(s.path).toBe('D:\\vault\\note.md')
    expect(s.relPath).toBe('note.md')
    expect(s.words).toBeGreaterThan(0)
    expect(s.chars).toBe(text.length)
    expect(s.updatedAt).toBe(1000)
    expect(s.autoAssoc).toBe(true)
    expect(makeActiveFileState({ path: 'D:\\vault\\note.md', relPath: 'note.md', vaultRoot: 'D:\\vault', name: 'note.md', text, autoAssoc: false }).autoAssoc).toBe(false)
    expect(JSON.stringify(s)).not.toContain('SECRET_BODY')
    expect(countActiveFileWords('中文 abc def')).toBe(4)
  })

  it('写入→读取→清空；v3.3.0 只落在 %TEMP% 的桥接状态目录（不写 DSH_HOME）', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-active-file-'))
    try {
      const s = makeActiveFileState({ path: 'D:\\vault\\note.md', relPath: 'note.md', vaultRoot: 'D:\\vault', name: 'note.md', text: 'hello', now: Date.now(), autoAssoc: false })
      const w = writeActiveFileState(home, 'test', s)
      expect(w.ok).toBe(true)
      expect(w.path).toBe(activeFileStatePath(home, 'test'))
      expect(w.path).toBe(join(bridgeStateDir(home, 'test'), 'active-file.json'))
      expect(w.path.replaceAll('\\', '/')).not.toContain('profiles/')
      expect(w.path.replaceAll('\\', '/')).toContain('dsh-obsidian-bridge-state')
      const raw = JSON.parse(readFileSync(w.path, 'utf8')) as { path: string; relPath: string; autoAssoc: boolean }
      expect(raw.path).toBe(s.path)
      expect(raw.relPath).toBe('note.md')
      expect(raw.autoAssoc).toBe(false)
      const got = readActiveFileState(home, 'test', Date.now())
      expect(got?.path).toBe(s.path)
      expect(got?.words).toBe(1)
      expect(got?.autoAssoc).toBe(false)
      clearActiveFileState(home, 'test')
      expect(readActiveFileState(home, 'test')).toBeNull()
    } finally {
      rmSync(bridgeStateDir(home, 'test'), { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('过期、未来时间异常、损坏 JSON 与版本不符均视为无效', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-active-file-'))
    try {
      const now = 2_000_000_000_000
      const s = makeActiveFileState({ path: 'D:\\vault\\a.md', relPath: 'a.md', vaultRoot: 'D:\\vault', name: 'a.md', text: 'x', now: now - ACTIVE_FILE_TTL_MS - 1 })
      writeActiveFileState(home, 'web', s)
      expect(readActiveFileState(home, 'web', now)).toBeNull()
      expect(readActiveFileState(home, 'web', now, ACTIVE_FILE_TTL_MS)).toBeNull()
      // 未来时间超过容差
      writeActiveFileState(home, 'web', makeActiveFileState({ path: 'D:\\a.md', relPath: 'a.md', vaultRoot: '', name: 'a.md', text: 'x', now: now + 10 * 60 * 1000 }))
      expect(readActiveFileState(home, 'web', now)).toBeNull()
      // 版本不符
      writeActiveFileState(home, 'web', { ...s, version: 2 } as never)
      expect(readActiveFileState(home, 'web', now)).toBeNull()
      // 损坏 JSON
      writeActiveFileState(home, 'web', s)
      const p = activeFileStatePath(home, 'web')
      writeFileSync(p, '{broken', 'utf8')
      expect(readActiveFileState(home, 'web', now)).toBeNull()
    } finally {
      rmSync(bridgeStateDir(home, 'web'), { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('上下文文案（v3.3.2）：只保留一行绝对路径与指代，不含规则、体量与写入授权', () => {
    const s = makeActiveFileState({ path: 'D:\\vault\\note.md', relPath: 'note.md', vaultRoot: 'D:\\vault', name: 'note.md', text: '一二三', now: 1 })
    const auto = buildActiveFileContext(s)
    expect(auto).toContain('D:\\vault\\note.md')
    expect(auto).toContain('Obsidian 当前笔记')
    expect(auto).toContain('这篇')
    expect(auto.split('\n').length).toBe(1)
    expect(auto).not.toContain('不要主动修改')
    expect(auto).not.toContain('写入授权')
    const mention = buildActiveFileContext(s, 'mention')
    expect(mention).toContain('D:\\vault\\note.md')
    expect(mention.split('\n').length).toBe(1)
  })

  it('formatVaultMention：绝对路径加引号；拒绝引号/控制字符', () => {
    expect(formatVaultMention('D:\\Software\\Obsidian\\07 coding project\\note.md')).toBe('@"D:\\Software\\Obsidian\\07 coding project\\note.md"')
    expect(formatVaultMention('D:\\vault\\中文 笔记.md')).toBe('@"D:\\vault\\中文 笔记.md"')
    expect(formatVaultMention('   ')).toBe('')
    expect(formatVaultMention('D:\\bad"name.md')).toBe('')
    expect(formatVaultMention('D:\\bad\nname.md')).toBe('')
  })

  it('buildVaultStatePayload：只含路径/标题/打开列表/全库目录，不含正文；active/open/notes 去重与截断', () => {
    const payload = buildVaultStatePayload({
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: { relPath: '笔记 A.md', basename: '笔记 A' },
      open: [{ relPath: '笔记 A.md', basename: '笔记 A' }, { relPath: 'sub/b.md', basename: 'b' }],
      notes: [
        { relPath: '笔记 A.md', basename: '笔记 A' },
        { relPath: 'sub/b.md', basename: 'b' },
        { relPath: '笔记 C.md', basename: '笔记 C' },
      ],
      attach: true,
      allowWrite: true,
      now: 123,
    })
    expect(payload.v).toBe(1)
    expect(payload.enabled).toBe(true)
    expect(payload.active?.path.replaceAll('\\', '/')).toBe('D:/vault/笔记 A.md')
    expect(payload.open.map((n) => n.title)).toEqual(['笔记 A', 'b'])
    expect(payload.notes.map((n) => n.title)).toEqual(['笔记 A', 'b', '笔记 C'])
    expect(payload.defaults).toEqual({ attach: true, allowWrite: true })
    expect(payload.updatedAt).toBe(123)
    expect(JSON.stringify(payload)).not.toContain('SECRET_BODY')
  })

  it('makeVaultNoteRef：无 vaultRoot 用相对路径、basename 回退、空路径返回 null', () => {
    expect(makeVaultNoteRef('', { relPath: 'a/b.md' })?.path).toBe('a/b.md')
    expect(makeVaultNoteRef('D:\\vault', { relPath: 'a/b.md' })?.title).toBe('b')
    expect(makeVaultNoteRef('D:\\vault', { relPath: '   ' })).toBeNull()
  })
})
