/**
 * 桥接插件宿主半的「当前 Obsidian 笔记」增量（v3.2.0）。
 *
 * 由 Obsidian 插件在面板打开且桥接开启时把当前笔记的**路径/字数/是否允许写入**写入桥接包目录的
 * `active-file.json`（不写正文）；本模块生成注入 DSH 桥接插件的内联代码：
 * 1. `systemPrompt.context` 注册 `obsidian:active-note` 运行时上下文：DSH 每步组装提示词时读取，
 *    内容不变则不重复追加；模型据此知道当前笔记路径，按需用 read / edit 处理；
 * 2. `agent/pre-step` 在 `allowWrite` 为真时为当前 live Session 调
 *    `sandboxPolicy.registerWritableRoot(session, vaultRoot)`，并在状态失效/停用时撤销；
 * 3. 所有能力均特性探测 + try/catch；缺服务时静默停用，不影响原有选区桥接/嵌入适配。
 *
 * 单独成模块只为让这段内联代码可被测试/审阅，不引入额外运行时依赖（生成后的模块已 import
 * fs/path/url 内置 API）；bridge.ts 只需把它拼进插件源码并在 apply 里调用一次 setup。
 */

/** 运行时上下文名（与 DSH systemPrompt 上下文注册名一致）。 */
export const ACTIVE_NOTE_CONTEXT_NAME = 'obsidian:active-note'

/**
 * 生成桥接插件宿主半所需的函数与调用入口（纯字符串；由 bridgePluginSource 拼进 .mjs）。
 * 依赖生成模块里已有的 `existsSync/readFileSync/statSync/join/dirname/fileURLToPath` 导入。
 */
export function bridgeActiveNoteSource(): string {
  return [
    '// ---- v3.2.0: Obsidian active-note runtime context + session write grant ----',
    "const BRIDGE_ACTIVE_FILE = 'active-file.json'",
    'const BRIDGE_ACTIVE_TTL_MS = 24 * 60 * 60 * 1000',
    'function bridgeActiveFileState() {',
    '  try {',
    "    const f = join(dirname(fileURLToPath(import.meta.url)), BRIDGE_ACTIVE_FILE)",
    '    if (!existsSync(f)) return null',
    "    const p = JSON.parse(readFileSync(f, 'utf8'))",
    "    if (!p || p.version !== 1 || typeof p.path !== 'string' || p.path.trim() === '') return null",
    "    if (typeof p.updatedAt !== 'number' || Date.now() - p.updatedAt > BRIDGE_ACTIVE_TTL_MS || p.updatedAt - Date.now() > 5 * 60 * 1000) return null",
    '    if (!existsSync(p.path)) return null',
    '    return p',
    '  } catch (_) { return null }',
    '}',
    'function bridgeActiveNoteText() {',
    '  try {',
    '    const a = bridgeActiveFileState()',
    "    if (!a) return ''",
    "    const label = (typeof a.relPath === 'string' && a.relPath !== '') ? a.relPath : ((typeof a.name === 'string' && a.name !== '') ? a.name : a.path)",
    "    const size = (typeof a.chars === 'number' && a.chars > 0) ? ('（约 ' + a.chars + ' 字符 / ' + (typeof a.words === 'number' ? a.words : 0) + ' 字）') : ''",
    "    const lines = [",
    "      '[Obsidian 当前笔记] 用户在 Obsidian 当前打开的笔记：',",
    "      '目标文件：' + a.path,",
    "      'Vault 内路径：' + label + size,",
    "      '使用规则：当用户说「当前笔记/当前文件/这篇/文章」或用 @当前笔记/@当前文件 指代时，指的就是该文件；需要内容时用 read 读取，修改时用 edit/write 直接改该文件。用户没有要求时不要主动改动；本上下文仅对当前对话有效。',",
    '    ]',
    "    if (a.allowWrite === true) lines.push('当前会话已获此 Vault 的写入授权（仅 DSH 文件工具）；仍只在用户明确要求时写入。')",
    "    return lines.join('\\n')",
    '  } catch (_) { return \'\' }',
    '}',
    'function bridgeSetupActiveNote(ctx) {',
    '  let sandboxPolicy = null',
    '  const grants = new WeakMap()',
    '  const disposers = new Set()',
    '  let wroteLog = false',
    '  function disposeAll() {',
    '    for (const d of Array.from(disposers)) {',
    '      try { d() } catch (_) {}',
    '    }',
    '    disposers.clear()',
    '  }',
    '  function revokeGrant(session) {',
    '    const g = grants.get(session)',
    '    if (!g) return',
    '    grants.delete(session)',
    '    try { g.dispose() } catch (_) {}',
    '    disposers.delete(g.dispose)',
    '  }',
    '  function applyGrant(session) {',
    '    const a = bridgeActiveFileState()',
    '    if (!a || a.allowWrite !== true || typeof a.vaultRoot !== \'string\' || a.vaultRoot.trim() === \'\') { revokeGrant(session); return }',
    '    try { if (!statSync(a.vaultRoot).isDirectory()) { revokeGrant(session); return } } catch (_) { revokeGrant(session); return }',
    '    const prev = grants.get(session)',
    '    if (prev && prev.root === a.vaultRoot) return',
    '    if (prev) revokeGrant(session)',
    '    if (!sandboxPolicy || typeof sandboxPolicy.registerWritableRoot !== \'function\') return',
    '    try {',
    '      const dispose = sandboxPolicy.registerWritableRoot(session, a.vaultRoot)',
    '      const g = { root: a.vaultRoot, dispose: dispose }',
    '      grants.set(session, g)',
    '      disposers.add(dispose)',
    '      if (!wroteLog) { wroteLog = true; try { console.log(\'[dsh-obsidian-bridge] vault write grant registered\') } catch (_) {} }',
    '    } catch (_) {}',
    '  }',
    '  try {',
    "    ctx.inject(['sandboxPolicy'], (scope) => {",
    '      sandboxPolicy = scope.sandboxPolicy',
    "      try { scope.effect(() => () => disposeAll(), 'dsh-obsidian-bridge: revoke vault writes') } catch (_) {}",
    '    })',
    '  } catch (_) {}',
    '  try {',
    "    ctx.inject(['systemPrompt'], (scope) => {",
    '      try {',
    '        scope.effect(() => scope.systemPrompt.context({',
    `          name: '${ACTIVE_NOTE_CONTEXT_NAME}',`,
    '          order: 130,',
    '          text: () => bridgeActiveNoteText(),',
    '          interpolate: false,',
    "        }), 'dsh-obsidian-bridge: active note context')",
    "        try { console.log('[dsh-obsidian-bridge] active-note context registered') } catch (_) {}",
    '      } catch (_) {}',
    '    })',
    '  } catch (_) {}',
    '  try {',
    "    ctx.on('agent/pre-step', async ({ agent }, next) => {",
    '      try { if (sandboxPolicy && agent && agent.session) applyGrant(agent.session) } catch (_) {}',
    '      return next()',
    '    })',
    '  } catch (_) {}',
    "  try { ctx.effect(() => () => disposeAll(), 'dsh-obsidian-bridge: revoke vault writes (root)') } catch (_) {}",
    '}',
  ].join('\n')
}
