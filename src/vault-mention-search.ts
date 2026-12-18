/**
 * Vault 文档名的 @ 候选检索（v3.3.5）。
 *
 * 纯函数、无 Node/DOM 依赖：主进程/测试直接导入，桥接客户端源码则内嵌这些函数的
 * `toString()` 结果，确保浏览器端与测试观察同一套匹配和排序规则。
 */

export interface VaultMentionSearchNote {
  path?: string
  title?: string
  basename?: string
  relPath?: string
}

export interface VaultMentionSearchState {
  enabled?: boolean
  vaultRoot?: string
  active?: VaultMentionSearchNote | null
  open?: VaultMentionSearchNote[]
  notes?: VaultMentionSearchNote[]
}

export interface VaultMentionCandidate {
  name: string
  label: string
  description: string
  icon: 'file'
  section: 'Obsidian'
  value: string
}

/** NFKC + 小写，作为标题/相对路径/查询的统一比较文本。 */
export function lowerVaultMentionText(raw: string | null | undefined): string {
  const s = String(raw ?? '')
  return s.normalize('NFKC').toLowerCase()
}

/** `@查询`、`@"查询`、首尾引号与零宽字符均归一，空白折叠为一个空格。 */
export function normalizeVaultMentionQuery(raw: string | null | undefined): string {
  let s = lowerVaultMentionText(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  s = s.replace(/^[\s@"“”]+/, '').replace(/["“”]+\s*$/, '')
  return s.replace(/\s+/g, ' ').trim()
}

/** 过滤空白与标点后的紧凑文本；用于容忍文档名中的空格、横线、括号等差异。 */
export function compactVaultMentionText(raw: string | null | undefined): string {
  const parts = lowerVaultMentionText(raw).match(/[\p{L}\p{N}]+/gu)
  return parts === null ? '' : parts.join('')
}

/** 查询字符是否按顺序出现在文本中（不要求连续）。 */
export function isVaultMentionSubsequence(needle: string, haystack: string): boolean {
  if (needle === '') return false
  let at = 0
  for (let i = 0; i < haystack.length && at < needle.length; i += 1) {
    if (haystack.charAt(i) === needle.charAt(at)) at += 1
  }
  return at === needle.length
}

/**
 * 返回标题优先的匹配等级；-1 表示不匹配。
 * 0/1 标题精确/前缀；2/3 紧凑标题精确/前缀；4/5 标题包含；6 全部词在标题；
 * 7 标题子序列；10 起为路径命中（含 12 路径子序列、13 仅全文分散命中）。
 */
export function scoreVaultMentionNote(note: VaultMentionSearchNote | null | undefined, rawQuery: string | null | undefined): number {
  const query = normalizeVaultMentionQuery(rawQuery)
  if (query === '') return 0
  const n = note || {}
  const title = lowerVaultMentionText(n.title || n.basename || '')
  const rel = lowerVaultMentionText(n.relPath || n.path || '').replace(/\\/g, '/')
  const path = lowerVaultMentionText(n.path || '')
  const haystack = title + ' ' + rel + ' ' + path
  const tokens = query.split(' ').filter((t) => t !== '')
  let tokensAll = true
  for (let i = 0; i < tokens.length; i += 1) {
    if (haystack.indexOf(tokens[i]) < 0) {
      tokensAll = false
      break
    }
  }
  const compactQuery = compactVaultMentionText(query)
  const compactTitle = compactVaultMentionText(title)
  const compactRel = compactVaultMentionText(rel)

  if (title === query) return 0
  if (title.indexOf(query) === 0) return 1
  if (compactQuery !== '' && compactTitle === compactQuery) return 2
  if (compactQuery !== '' && compactTitle.indexOf(compactQuery) === 0) return 3
  if (title.indexOf(query) >= 0) return 4
  if (compactQuery !== '' && compactTitle.indexOf(compactQuery) >= 0) return 5
  if (tokensAll) {
    let titleTokensAll = true
    for (let j = 0; j < tokens.length; j += 1) {
      if (compactTitle.indexOf(compactVaultMentionText(tokens[j])) < 0) {
        titleTokensAll = false
        break
      }
    }
    if (titleTokensAll) return 6
  }
  if (compactQuery.length >= 2 && isVaultMentionSubsequence(compactQuery, compactTitle)) return 7
  if (tokensAll) {
    if (rel.indexOf(query) >= 0) return 10
    if (compactQuery !== '' && compactRel.indexOf(compactQuery) >= 0) return 11
    if (compactQuery.length >= 2 && isVaultMentionSubsequence(compactQuery, compactRel)) return 12
    return 13
  }
  return -1
}

/**
 * 把 Vault 状态转换为 DSH `InputTriggerCandidate[]`。
 * 空查询：当前笔记（含自动关联关闭时）→ 已打开；非空查询：按相关度，同分来源优先；
 * 评分 × 10 + 来源序（active=0/open=1/note=2）；最多 40 条，不读取正文。
 */
export function searchVaultMentionNotes(
  state: VaultMentionSearchState | null | undefined,
  rawQuery: string | null | undefined,
  zh: boolean,
): VaultMentionCandidate[] {
  if (!state || state.enabled !== true || String(state.vaultRoot || '').trim() === '') return []
  const query = normalizeVaultMentionQuery(rawQuery)
  const activeTag = zh ? '推荐 · 当前笔记' : 'Recommended · Current note'
  const openTag = zh ? '已打开' : 'Open'
  const seen: Record<string, boolean> = {}
  const rows: Array<{ score: number; order: number; item: VaultMentionCandidate }> = []
  let order = 0

  function add(note: VaultMentionSearchNote | null | undefined, kind: 'active' | 'open' | 'note'): void {
    if (!note || typeof note !== 'object') return
    const path = String(note.path || '').trim()
    if (path === '' || seen[path] === true) return
    if (/["\r\n\t]/.test(path)) return
    const matchScore = query === '' ? 0 : scoreVaultMentionNote(note, query)
    if (matchScore < 0) return
    seen[path] = true
    const fallbackTitle = path.split(/[\\/]/).filter(Boolean).pop() || ''
    const title = String(note.title || note.basename || fallbackTitle || path)
    const rel = String(note.relPath || path).replace(/\\/g, '/')
    const parent = rel.indexOf('/') >= 0 ? rel.slice(0, rel.lastIndexOf('/')) : ''
    const tag = kind === 'active' ? activeTag : kind === 'open' ? openTag : ''
    const description = tag !== '' ? (parent !== '' ? tag + ' · ' + parent : tag) : parent
    const mention = '@"' + path + '"'
    const sourceOrder = kind === 'active' ? 0 : kind === 'open' ? 1 : 2
    rows.push({
      score: query === '' ? sourceOrder : matchScore * 10 + sourceOrder,
      order,
      item: {
        name: title,
        label: title,
        description,
        icon: 'file',
        section: 'Obsidian',
        value: JSON.stringify({ path, title, mention }),
      },
    })
    order += 1
  }

  if (state.active) add(state.active, 'active')
  const open = Array.isArray(state.open) ? state.open : []
  const notes = Array.isArray(state.notes) ? state.notes : []
  for (let i = 0; i < open.length; i += 1) add(open[i], 'open')
  if (query !== '') {
    for (let j = 0; j < notes.length; j += 1) add(notes[j], 'note')
  }
  rows.sort((a, b) => a.score - b.score || a.order - b.order)
  const out: VaultMentionCandidate[] = []
  for (let k = 0; k < rows.length && out.length < 40; k += 1) out.push(rows[k].item)
  return out
}

/** 嵌入浏览器端客户端源码的函数组（顺序：依赖在前，主函数在后）。 */
export function vaultMentionSearchRuntimeSource(): string {
  return [
    lowerVaultMentionText,
    normalizeVaultMentionQuery,
    compactVaultMentionText,
    isVaultMentionSubsequence,
    scoreVaultMentionNote,
    searchVaultMentionNotes,
  ].map((fn) => fn.toString()).join('\n')
}
