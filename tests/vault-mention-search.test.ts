import { describe, expect, it } from 'vitest'
import {
  compactVaultMentionText,
  isVaultMentionSubsequence,
  normalizeVaultMentionQuery,
  scoreVaultMentionNote,
  searchVaultMentionNotes,
  type VaultMentionSearchState,
  vaultMentionSearchRuntimeSource,
} from '../src/vault-mention-search'

const note = (title: string, relPath: string) => ({
  title,
  basename: title,
  relPath,
  path: `D:\\vault\\${relPath.replaceAll('/', '\\')}`,
})

describe('v3.3.5 @ 文档名检索（纯函数）', () => {
  it('规范化 @、引号、全角字符、零宽字符与空白', () => {
    expect(normalizeVaultMentionQuery('  @"珠海 投资建议书" ')).toBe('珠海 投资建议书')
    expect(normalizeVaultMentionQuery('＠ＡＢＣ')).toBe('abc')
    expect(normalizeVaultMentionQuery('投\u200B资')).toBe('投资')
    expect(normalizeVaultMentionQuery('  投资   建议书  ')).toBe('投资 建议书')
    expect(compactVaultMentionText('珠海 弈源—投资（建议书）1217.md')).toBe('珠海弈源投资建议书1217md')
    expect(isVaultMentionSubsequence('珠海投资', '珠海弈源科技投资建议书1217')).toBe(true)
    expect(isVaultMentionSubsequence('投资珠海', '珠海弈源科技投资建议书1217')).toBe(false)
  })

  it('标题相关度分层：精确、前缀、包含、紧凑/子序列均高于仅路径命中', () => {
    const q = '投资建议书'
    const exact = scoreVaultMentionNote(note('投资建议书', '归档/投资建议书.md'), q)
    const prefix = scoreVaultMentionNote(note('投资建议书 2026', '归档/版本.md'), q)
    const contains = scoreVaultMentionNote(note('珠海弈源科技投资建议书 1217', '项目/当前.md'), q)
    const compact = scoreVaultMentionNote(note('投资 建议书', '归档/空格版.md'), q)
    const subseq = scoreVaultMentionNote(note('珠海弈源科技投资建议书', '项目/无空格.md'), '珠海投资')
    const pathOnly = scoreVaultMentionNote(note('总索引', '投资建议书/总索引.md'), q)

    expect(exact).toBe(0)
    expect(prefix).toBe(1)
    expect(compact).toBeGreaterThanOrEqual(2)
    expect(contains).toBeGreaterThan(compact)
    expect(subseq).toBe(7)
    expect(pathOnly).toBeGreaterThan(subseq)
  })

  it('全库推荐：@关键词 能命中未打开文档，空格查询与无空格查询——结果一致', () => {
    const state: VaultMentionSearchState = {
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: note('当前笔记', '当前笔记.md'),
      open: [note('另一篇', '另一篇.md')],
      notes: [
        note('当前笔记', '当前笔记.md'),
        note('另一篇', '另一篇.md'),
        note('珠海弈源科技投资建议书 1217', '04 project/珠海弈源/研判文件/珠海弈源科技投资建议书 1217.md'),
        note('季度复盘', '复盘/季度复盘.md'),
      ],
    }
    const one = searchVaultMentionNotes(state, '投资建议书', true)
    const withSpace = searchVaultMentionNotes(state, ' 投资建议书', true)
    expect(one.map((x) => x.name)).toEqual(['珠海弈源科技投资建议书 1217'])
    expect(withSpace.map((x) => x.name)).toEqual(one.map((x) => x.name))
    expect(JSON.parse(one[0].value).mention).toBe('@"D:\\vault\\04 project\\珠海弈源\\研判文件\\珠海弈源科技投资建议书 1217.md"')
    expect(JSON.stringify(one)).not.toContain('SECRET')
  })

  it('排序：标题精确/前缀优先于已打开但仅路径命中；同分时当前 > 已打开 > 其它', () => {
    const state: VaultMentionSearchState = {
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: note('值班表', '投资建议书/值班表.md'),
      open: [note('投资建议书 草稿', '旧版/投资建议书 草稿.md')],
      notes: [
        note('值班表', '投资建议书/值班表.md'),
        note('投资建议书 草稿', '旧版/投资建议书 草稿.md'),
        note('投资建议书', '定稿/投资建议书.md'),
        note('珠海投资建议书 2026', '项目/深化.md'),
        note('投资 建议书 会议纪要', '会议/纪要.md'),
      ],
    }
    const titles = searchVaultMentionNotes(state, '投资建议书', true).map((x) => x.name)
    expect(titles[0]).toBe('投资建议书')
    expect(titles.indexOf('投资建议书 草稿')).toBeGreaterThan(titles.indexOf('投资建议书 2026'))
    expect(titles.indexOf('投资 建议书 会议纪要')).toBeLessThan(titles.indexOf('珠海投资建议书 2026'))
    // active 只命中路径，不能压过未打开的标题精确项
    expect(titles.indexOf('值班表')).toBeGreaterThan(0)
  })

  it('空查询保持当前笔记第一（自动关联关闭也保留），再列已打开去重，不列其它全库', () => {
    const state: VaultMentionSearchState = {
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: note('当前笔记', '当前笔记.md'),
      open: [note('当前笔记', '当前笔记.md'), note('已打开 B', '目录/已打开 B.md')],
      notes: [note('未打开 C', '未打开 C.md')],
    }
    const list = searchVaultMentionNotes(state, '', true)
    expect(list.map((x) => x.name)).toEqual(['当前笔记', '已打开 B'])
    expect(list[0].description).toContain('推荐 · 当前笔记')
    expect(list[1].description).toContain('已打开')
    expect(list[1].description).toContain('目录')
    const en = searchVaultMentionNotes(state, '', false)
    expect(en[0].description).toBe('Recommended · Current note')
    expect(en[1].description).toBe('Open · 目录')
  })

  it('有内容泄漏边界：候选只带名称/路径/引用值，不含正文；禁用/缺 vaultRoot 返回空；最多 40 条', () => {
    const state: VaultMentionSearchState = {
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: null,
      open: [],
      notes: Array.from({ length: 60 }, (_, i) => ({
        ...note(`批量笔记 ${String(i)}`, `批量/批量笔记 ${String(i)}.md`),
        body: 'SECRET_BODY_SHOULD_NOT_LEAK',
      })),
    }
    const out = searchVaultMentionNotes(state, '批量笔记', true)
    expect(out).toHaveLength(40)
    expect(JSON.stringify(out)).not.toContain('SECRET_BODY_SHOULD_NOT_LEAK')
    expect(searchVaultMentionNotes({ ...state, enabled: false }, '批量笔记', true)).toEqual([])
    expect(searchVaultMentionNotes({ ...state, vaultRoot: '' }, '批量笔记', true)).toEqual([])
  })

  it('浏览器内嵌源码与纯函数同源并保留匹配能力', () => {
    const runtime = vaultMentionSearchRuntimeSource()
    expect(runtime).toContain('function normalizeVaultMentionQuery')
    expect(runtime).toContain('function scoreVaultMentionNote')
    expect(runtime).toContain('function searchVaultMentionNotes')
    expect(runtime).not.toContain('interface ')
    expect(runtime).not.toContain(': string')
    // 在独立函数作用域执行内嵌源码，确认函数名可互相解析且行为一致
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const factory = new Function(`${runtime}\nreturn searchVaultMentionNotes`) as () => typeof searchVaultMentionNotes
    const embedded = factory()
    const result = embedded({
      enabled: true,
      vaultRoot: 'D:\\vault',
      active: null,
      open: [],
      notes: [note('目标文档 甲', '目录/目标文档 甲.md')],
    }, '目标 文档', true)
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('目标文档 甲')
  })
})
