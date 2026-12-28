/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (fs/os/process) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { t } from './i18n'
import { bridgeActiveNoteSource } from './bridge-active-note'
import { reconcileBridgeLink, type BridgeLinkReason, type BridgeLinkStage } from './bridge-link'
import { bridgeStateDir } from './bridge-state-dir'
import { vaultMentionSearchRuntimeSource } from './vault-mention-search'

/**
 * DSH 前端桥接（zero 源码改动）：利用 DSH 官方的用户扩展缝——
 * ① profile 补丁层（~/.dsh/profiles/web/cordis.patch.yml）插入一个本地后端 cordis 插件；
 * ② 该插件注册 webServer.tapIndex，向服务的 index.html 注入一段桥接脚本；
 * ③ 注入脚本监听 postMessage，把选中文字填入当前会话输入框（React 受控 textarea，原生 setter + input 事件）。
 * 不修改 DSH 源码、不重建 web；DSH 服务重启后生效。
 */

/** 桥接插件的 cordis entry id（补丁文件里用它判重）。 */
export const BRIDGE_ENTRY_ID = 'dsh-obsidian-bridge'
/** 客户端半产物文件名（v2.7.0 / A3）。装载器按 package.json 的 `exports["./client"]` 找它。 */
export const BRIDGE_CLIENT_FILENAME = 'client.js'
/** 桥接包声明名（DSH 插件清单与会话审计都会读到它）。 */
export const BRIDGE_PACKAGE_NAME = 'dsh-obsidian-bridge'

/**
 * 旧布局桥接文件名（直接躺在 profile 根目录；v2.4.0 起仅作迁移识别用）。
 * 为什么废弃：它被 dsh 的插件清单扩展当成「松散模块」，nearestManifest() 会向上命中
 * profile 自己的 package.json，从而把 profile 当成桥接的宿主包（见桥接包化注释）。
 */
export const BRIDGE_FILENAME = 'dsh-obsidian-bridge.mjs'

/** 桥接独立包目录（v2.4.0 起的新布局，位于 web profile 目录下）。 */
export const BRIDGE_PACKAGE_DIRNAME = 'dsh-obsidian-bridge'

/** 桥接包内模块文件名。 */
export const BRIDGE_MODULE_FILENAME = 'index.mjs'

/** 包清单版本兜底（main.ts 传真实插件版本；任何情况下都必须非空）。 */
export const BRIDGE_PACKAGE_FALLBACK_VERSION = '0.0.0'

/**
 * 给 profile 清单补的 `version` 值（仅用于满足 dsh 的松散模块校验，无语义）。
 * 见 ensureProfileManifestVersion()。
 */
export const PROFILE_MANIFEST_VERSION = '0.0.0'

/** 快捷键匹配（与桥接脚本内嵌 kbdMatch 同逻辑；parity 测试兜底）。key 形如 'ctrl+o' / 'ctrl+p' / 'ctrl+,'。 */
export function kbdMatch(e: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; key?: string }, key: string): boolean {
  if (!key || !e) return false
  const wantC = key.includes('ctrl')
  const wantM = key.includes('meta')
  const wantA = key.includes('alt')
  if (wantC !== !!e.ctrlKey || wantM !== !!e.metaKey || wantA !== !!e.altKey) return false
  const actual = (e.key ?? '').toLowerCase()
  if (key.includes('+')) {
    const ch = key.slice(key.lastIndexOf('+') + 1).toLowerCase()
    return actual === ch
  }
  return actual === key.toLowerCase()
}

/**
 * 编辑键判定（v2.5.1）：这些键必须留在 iframe 内部（DSH 自己的撤销/重做/全选/复制/删除/换行/光标移动），
 * 不得被快捷键透传 preventDefault 后转发给 Obsidian。与桥接脚本内嵌 editKey 同逻辑（parity 测试兜底）。
 */
export function kbdLocalOnly(e: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; key?: string }): boolean {
  const k = (e.key ?? '').toLowerCase()
  if (k === 'backspace' || k === 'delete' || k === 'enter' || k === 'tab' || k === 'escape') return true
  if (k.startsWith('arrow') || k === 'home' || k === 'end' || k === 'pageup' || k === 'pagedown') return true
  if (!e.ctrlKey && !e.metaKey) return false
  return k === 'z' || k === 'y' || k === 'a' || k === 'c' || k === 'v' || k === 'x' || k === 'insert'
}

/**
 * 把 Obsidian hotkey（modifiers + key）归一为透传用的组合键字符串。
 * 'Mod' → darwin 平台 'meta'，其余平台 'ctrl'（Obsidian 的 Mod 语义）；
 * 仅返回带修饰符的键（无修饰单键返回 null，避免干扰 DSH 输入）。
 */
export function hotkeyToPassthroughKey(
  hk: { modifiers?: string[]; key?: string },
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!hk || typeof hk.key !== 'string' || hk.key === '') return null
  const mods = (hk.modifiers ?? []).map((m) => m.toLowerCase())
  const normalized = mods.map((m) => (m === 'mod' ? (platform === 'darwin' ? 'meta' : 'ctrl') : m))
  const prefix = normalized.filter((m) => m === 'ctrl' || m === 'meta' || m === 'alt' || m === 'shift').join('+')
  if (prefix === '') return null
  return `${prefix}+${hk.key.toLowerCase()}`
}

/** DSH 主目录：$DSH_HOME 优先，缺省 ~/.dsh（与 @deepseek-ai/dsh-home-paths 一致）。 */
export function dshHomeDir(): string {
  const env = (process.env.DSH_HOME ?? '').trim()
  return env !== '' ? env : join(homedir(), '.dsh')
}

/**
 * profile 目录（补丁文件与桥接插件所在）。v2.6.0 多 profile：由插件设置选定；
 * 空串归一为 web（与 DSH `dsh web` 别名一致）。profile 名在设置层已过白名单校验（settings.VALID_PROFILE_RE）。
 */
export function dshProfileDir(profile: string, home: string = dshHomeDir()): string {
  return join(home, 'profiles', profile === '' ? 'web' : profile)
}

/** web profile 目录（历史形态，等价 dshProfileDir('web', home)）。 */
export function webProfileDir(home: string = dshHomeDir()): string {
  return dshProfileDir('web', home)
}

/** 桥接独立包目录（profile 目录下）。 */
export function bridgePackageDir(profileDir: string): string {
  return join(profileDir, BRIDGE_PACKAGE_DIRNAME)
}

/** 桥接模块文件路径（补丁条目 name 指向它）。 */
export function bridgeModulePath(profileDir: string): string {
  return join(bridgePackageDir(profileDir), BRIDGE_MODULE_FILENAME)
}

/**
 * 桥接包清单内容（name/version 均非空是硬要求：DSH 的插件清单扩展会读取它，
 * 任一为空都会让每次 DeepSeek 请求以 REQUEST_EXTENSION 失败）。
 *
 * v2.7.0（A3 桥接包化）将清单补成**可被客户端模块装载器识别**的形状——字段集合与实测通过的探针包
 * 逐一对齐（`dsh-client-modules/lib/index.js` 的 `parseDshClient` 要求 `dsh.client.platform` 为字符串，
 * 客户端产物按 `exports["./client"]` 解析）：
 *  · `main` → 宿主半（补丁条目指向它时仍可直接用路径形态，二者互不影响）
 *  · `exports["./client"]` → 客户端半入口
 *  · `dsh.client` → 声明"本包有浏览器半"，装载器据此把 client.js 编进 /plugins combo
 * 为什么必须这样：**装载器只认裸包名**——`exactPackageSpecifier()`（同文件 L131-137）显式排除
 * 路径形态（`file:///…` 与含 `/` 的子路径），而现行条目正是 `file:///…/index.mjs` ⇒ 现状下
 * 桥接永远带不动客户端半（0.1.7-rc.1 实测：改裸包名 + node_modules 链接后 `[probe-client] apply` 才执行）。
 * 因此 `path` 模式（默认）下这些字段是**惰性的**（扫描会跳过路径条目），只有 `package` 模式才生效。
 */
export function bridgePackageManifest(version: string, withClient = false): string {
  const v = version.trim() === '' ? BRIDGE_PACKAGE_FALLBACK_VERSION : version.trim()
  const base: Record<string, unknown> = { name: BRIDGE_PACKAGE_NAME, version: v, private: true, type: 'module' }
  if (!withClient) return `${JSON.stringify(base, null, 2)}\n`
  // 只在 package 模式声明；且**不写 inject 清单**——实测声明 `inject:['uiSession']` 会让
  // 0.1.7-rc.1 的 web 启动出现「7 entries did not activate（含 dsh-client-ui-conversation: failed）」。
  return `${JSON.stringify(
    {
      ...base,
      main: `./${BRIDGE_MODULE_FILENAME}`,
      exports: {
        '.': `./${BRIDGE_MODULE_FILENAME}`,
        './client': { default: `./${BRIDGE_CLIENT_FILENAME}` },
        './package.json': './package.json',
      },
      dsh: { client: { platform: 'web' } },
    },
    null,
    2,
  )}\n`
}

/** 客户端半产物路径（与宿主半同目录）。 */
export function bridgeClientPath(profileDir: string): string {
  return join(bridgePackageDir(profileDir), BRIDGE_CLIENT_FILENAME)
}

/** package 模式下，profile 的 node_modules 里指向桥接包的链接路径（装载器按裸包名解析它）。 */
export function bridgePackageLinkPath(profileDir: string): string {
  return join(profileDir, 'node_modules', BRIDGE_PACKAGE_NAME)
}

/**
 * 客户端半源码（v2.7.0 / A3）。产物形状逐字对齐上游最小样板
 * `@deepseek-ai/dsh-client-resources/lib/client.js`：`window.__ModuleLoader__.load({ id: <包名>, factory })`，
 * `factory` 必须导出 `apply` / `inject`。
 *
 * **取 inputActions 的正确路线（本轮实测纠正，推翻 setDraft 设计 §3.2 的写法）**：
 *  - 早先试 `uiSession.provide({hooks,props:['inputActions'],resolve})` —— 那是**提供方** API（会话包自己
 *    用它把 props 下发给插槽条目，见 `dsh-client-ui-conversation/lib/client.js:16593`），第三方调用它
 *    什么都拿不到（`{loaded:true,hasUiSession:true,tried:true,ok:false}`），且若在本包清单里声明
 *    `dsh.client.inject:['uiSession']` 会让 0.1.7-rc.1 web 启动出现「7 entries did not activate
 *    （含 dsh-client-ui-conversation: failed）」⇒ 清单里**不得写 inject**。
 *  - 正解是**消费插槽**：DSH 自带的插槽契约（`dsh-cordis-client-runner/lib/client.js` 内 `slots.ts` 清单）
 *    标明哪些插槽的 standardProps 含 `inputActions: InputActions` / `useInput` / `sessionId`。
 *    本组件挂 `conversation.input.left`：`kind=list`（可与官方条目共存）、`scope=session`、
 *    `replaceRisk=none`、且**官方无 occupant**（不遮蔽任何已发布 UI）；渲染点在
 *    `client.js:14927` 的 `renderSlot("conversation.input.dock", zone)` 同一族输入区插槽。
 *
 * 对外暴露（只有两项，刻意保持极小面）：
 *  · `window.__DSH_BRIDGE_CLIENT__`：能力探测结果（宿主日志与设置页读取）
 *  · `window.__DSH_BRIDGE_SET_DRAFT__(text)`：一次 `setDraft` 的受控包装
 * 并沿用既有 postMessage 通道向宿主回报（type=dsh-bridge-client）。
 * 本文件**不自己决定何时写**——"写不写、写什么"始终由页面脚本 `fill()` 决定（见下），
 * 这样焦点门控、幂等短路与 DOM 复核都收敛在同一处，客户端半只当通道。
 *
 * v2.8.0（P1/P2 落地）补充：**页面脚本不再"不写"**。`bridgeScriptSource()` 的 `fill()` 在
 * 「焦点不在输入框 且 框内没有用户文字 且 本函数存在」三条件同时成立时会调用
 * `window.__DSH_BRIDGE_SET_DRAFT__(merged)`，并**以 `bridgeOk` 复核 DOM 是否真的变了**
 * （不信任本函数的返回值——模型层写不落 DOM 时必须能退回 DOM 路径，故恒定返回 true 只代表
 * "调用未抛异常"）。宿主是否撤掉焦点门控，以**页面脚本**上报的 `dsh-bridge-cap` 为准
 * （消费方自述，见 bridgeScriptSource 内的 capProbe）。
 */
export function bridgeClientSource(): string {
  const LINES = [
    "window.__ModuleLoader__.load({",
    "\tid: 'dsh-obsidian-bridge',",
    "\tfactory: (require) => {",
    "\t\tvar module = { exports: {} };",
    "\t\tvar exports = module.exports;",
    "\t\tconst inject = ['slots'];",
    "\t\tconst SLOT = 'conversation.input.left';",
    ...bridgeClientVaultLines(),
    "\t\tfunction report(patch) {",
    "\t\t\twindow.__DSH_BRIDGE_CLIENT__ = Object.assign(window.__DSH_BRIDGE_CLIENT__ || {}, patch);",
    "\t\t\ttry {",
    "\t\t\t\tif (window.top !== window.self) {",
    "\t\t\t\t\twindow.parent.postMessage(Object.assign({ type: 'dsh-bridge-client' }, window.__DSH_BRIDGE_CLIENT__), '*');",
    "\t\t\t\t}",
    "\t\t\t} catch (_) {}",
    "\t\t}",
    "\t\tfunction Entry(props) {",
    "\t\t\tvar snapshot = null;",
    "\t\t\ttry { if (props && typeof props.useInput === 'function') snapshot = props.useInput(vaultInputIdentity) } catch (_) {}",
    "\t\t\ttry {",
    "\t\t\t\tconst actions = props && props.inputActions;",
    "\t\t\t\tif (snapshot) __vaultInputSnapshot = snapshot;",
    "\t\t\t\tif (actions) __vaultInputActions = actions;",
    "\t\t\t\tif (!actions) return null;",
    "\t\t\t\tconst ok = typeof actions.setDraft === 'function';",
    "\t\t\t\tif (ok) {",
    "\t\t\t\t\twindow.__DSH_BRIDGE_SET_DRAFT__ = (text) => { try { actions.setDraft(String(text)); return true } catch (_) { return false } };",
    "\t\t\t\t}",
    "\t\t\t\treport({ ok: ok, setDraft: ok, hasUseInput: typeof (props && props.useInput), sessionId: String((props && props.sessionId) || ''), methods: Object.keys(actions).slice(0, 14).join(',') });",
    "\t\t\t} catch (e) {",
    "\t\t\t\treport({ ok: false, setDraft: false, detail: 'entry-throw: ' + String((e && e.message) || e) });",
    "\t\t\t}",
    "\t\t\treturn null;",
    "\t\t}",
    "\t\tfunction apply(ctx) {",
    "\t\t\treport({ loaded: true, hasSlots: !!(ctx && ctx.slots) });",
    "\t\t\ttry { initVaultBridge() } catch (_) {}",
    "\t\t\ttry { installVaultSpaceTrigger() } catch (_) {}",
    "\t\t\ttry { registerObsidianSource(ctx) } catch (e) { report({ sourceError: String((e && e.message) || e) }) }",
    "\t\t\ttry {",
    "\t\t\t\tif (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') { report({ detail: 'no-slots-api' }); return; }",
    "\t\t\t\tctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, id: 'dsh-obsidian-bridge' }, Entry));",
    "\t\t\t\treport({ registered: true });",
    "\t\t\t\tsetTimeout(() => { const r = window.__DSH_BRIDGE_CLIENT__ || {}; if (!r.ok) report({ detail: 'never-mounted' }) }, 6000);",
    "\t\t\t} catch (e) {",
    "\t\t\t\treport({ ok: false, detail: 'inject-throw: ' + String((e && e.message) || e) });",
    "\t\t\t}",
    "\t\t}",
    "\t\texports.apply = apply;",
    "\t\texports.inject = inject;",
    "\t\treturn module.exports;",
    "\t}",
    "});",
    "",
  ]
  return LINES.join('\n')
}

/**
 * 客户端半的「Obsidian 原生 @ 候选源」增量（v3.2.0；v3.3.5 加标题推荐与空格兼容）：
 * - 接收父页 postMessage `dsh-vault-state`（路径/标题/打开列表/全库目录，无正文），
 *   挂载时向父页发 `dsh-vault-request` 拉一次；
 * - 用 `ctx.inject(['inputTriggers'])` 注册 `@` 源（name=obsidian，菜单最前）；
 * - 空查询列当前笔记 + 已打开笔记；输入关键词按标题相关度搜索全库文本笔记（≤40 条）；
 * - `@` 后按空格时，在菜单打开的前提下把独立裸 token 转为 DSH 原生 `@"` 引号 token，
 *   让 `@ 文档名` 与含空格的文档名继续接受推荐；不改 DSH 源码或输入框实现；
 * - 选中返回原生文件 mention（`@"绝对路径"`），发送后由官方 fileReferenceRule 渲染/按需 read；
 * - 复用既有 React 输入区插槽的 useInput/inputActions；inputTriggers 缺失时只记遥测，不影响既有 setDraft/slots 路径。
 */
function bridgeClientVaultLines(): string[] {
  return [
    '\t\tvar __vaultCtx = null;',
    '\t\tvar __vaultListeners = false;',
    '\t\tvar __vaultSpaceKeyBound = false;',
    '\t\tvar __vaultInputSnapshot = null;',
    '\t\tvar __vaultInputActions = null;',
    // v3.3.8：页面脚本读取最近一次 InputState 快照、走官方 insertText 模型层写入的只读通道。
    // 快照含 draft（clipboard 投影）/occurrences/draftRev；插入/清除只替换顶部隐式行前缀，
    // 不经过 setDraft 的“整份重建为纯文本”路径，原生 reference chip 与引文节点因此保留。
    '\t\tfunction vaultReadInput() { try { return __vaultInputSnapshot } catch (_) { return null } }',
    '\t\tfunction vaultInsertText(text, span) { try { var a = __vaultInputActions; if (!a || typeof a.insertText !== "function") return false; return !!a.insertText(String(text), span) } catch (_) { return false } }',
    '\t\ttry {',
    '\t\t\twindow.__DSH_BRIDGE_GET_INPUT__ = function () { return vaultReadInput() };',
    '\t\t\twindow.__DSH_BRIDGE_INSERT_TEXT__ = function (text, span) { return vaultInsertText(text, span) };',
    '\t\t} catch (_) {}',
    '\t\tfunction vaultInputIdentity(snapshot) { return snapshot }',
    '\t\tfunction setVaultState(state) {',
    '\t\t\ttry {',
    '\t\t\t\tif (!state || typeof state !== "object") return;',
    '\t\t\t\t__vaultCtx = state;',
    '\t\t\t\twindow.__DSH_OBSIDIAN_CTX__ = state;',
    '\t\t\t\ttry { window.dispatchEvent(new CustomEvent("dsh-obsidian-state", { detail: state })) } catch (_) {}',
    '\t\t\t} catch (_) {}',
    '\t\t}',
    '\t\tfunction vaultState() {',
    '\t\t\ttry { return window.__DSH_OBSIDIAN_CTX__ || __vaultCtx || null } catch (_) { return __vaultCtx || null }',
    '\t\t}',
    '\t\tfunction requestVaultState() {',
    '\t\t\ttry { if (window.top !== window.self) window.parent.postMessage({ type: "dsh-vault-request" }, "*") } catch (_) {}',
    '\t\t}',
    '\t\tfunction initVaultBridge() {',
    '\t\t\tif (__vaultListeners) return;',
    '\t\t\t__vaultListeners = true;',
    '\t\t\ttry {',
    '\t\t\t\twindow.addEventListener("message", function (ev) {',
    '\t\t\t\t\tvar d = ev && ev.data;',
    '\t\t\t\t\tif (d && d.type === "dsh-vault-state" && d.state) setVaultState(d.state);',
    '\t\t\t\t});',
    '\t\t\t\twindow.addEventListener("focus", function () { requestVaultState() });',
    '\t\t\t\twindow.addEventListener("pageshow", function () { requestVaultState() });',
    '\t\t\t} catch (_) {}',
    '\t\t\trequestVaultState();',
    '\t\t\tsetTimeout(requestVaultState, 1200);',
    '\t\t}',
    ...vaultMentionSearchRuntimeSource().split('\n').map((line) => `\t\t${line}`),
    '\t\tfunction basenameOf(p) {',
    '\t\t\tvar a = String(p || "").split(/[\\\\/]/).filter(Boolean);',
    '\t\t\treturn a.length ? a[a.length - 1] : "";',
    '\t\t}',
    '\t\tfunction installVaultSpaceTrigger() {',
    '\t\t\tif (__vaultSpaceKeyBound) return;',
    '\t\t\t__vaultSpaceKeyBound = true;',
    '\t\t\ttry {',
    '\t\t\t\tdocument.addEventListener("keydown", function (ev) {',
    '\t\t\t\t\tif (!ev || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;',
    '\t\t\t\t\tif (ev.ctrlKey || ev.metaKey || ev.altKey) return;',
    '\t\t\t\t\tif (ev.key !== " " && ev.key !== "Spacebar" && ev.code !== "Space") return;',
    '\t\t\t\t\tvar active = document.activeElement;',
    '\t\t\t\t\tif (!active || !active.closest || !active.closest("[data-composer-input]")) return;',
    '\t\t\t\t\ttry { if (!document.querySelector("[data-trigger-menu]")) return } catch (_) { return }',
    '\t\t\t\t\tvar st = vaultState();',
    '\t\t\t\t\tif (!st || !st.enabled || !st.vaultRoot) return;',
    '\t\t\t\t\tvar snap = __vaultInputSnapshot;',
    '\t\t\t\t\tvar actions = __vaultInputActions;',
    '\t\t\t\t\tif (!snap || !actions || typeof actions.captureInsertion !== "function" || typeof actions.insertText !== "function") return;',
    '\t\t\t\t\tvar occ = snap.occurrences;',
    '\t\t\t\t\tif (occ && occ.length) return;',
    '\t\t\t\t\tvar draft = String(snap.draft || "");',
    '\t\t\t\t\tvar span = actions.captureInsertion();',
    '\t\t\t\t\tif (!span || span.start !== span.end) return;',
    '\t\t\t\t\tvar caret = span.start;',
    '\t\t\t\t\tif (caret < 0 || caret > draft.length) return;',
    '\t\t\t\t\tvar before = draft.slice(0, caret);',
    '\t\t\t\t\tvar m = /(?:^|\\s)@([^\\s@]*)$/.exec(before);',
    '\t\t\t\t\tif (!m) return;',
    '\t\t\t\t\tvar tokenTail = m[1] || "";',
    '\t\t\t\t\tif (tokenTail.charAt(0) === \'"\') return;',
    '\t\t\t\t\tif (tokenTail === "") {',
    '\t\t\t\t\t\tif (actions.insertText(\'"\', span)) { ev.preventDefault(); ev.stopPropagation(); }',
    '\t\t\t\t\t\treturn;',
    '\t\t\t\t\t}',
    '\t\t\t\t\tif (caret !== draft.length || typeof actions.setDraft !== "function") return;',
    '\t\t\t\t\tvar at = caret - tokenTail.length - 1;',
    '\t\t\t\t\tvar next = draft.slice(0, at) + \'@"\' + tokenTail + draft.slice(caret);',
    '\t\t\t\t\ttry { actions.setDraft(next); ev.preventDefault(); ev.stopPropagation(); } catch (_) {}',
    '\t\t\t\t}, true);',
    '\t\t\t} catch (_) {}',
    '\t\t}',
    '\t\tfunction createObsidianSource() {',
    '\t\t\treturn {',
    '\t\t\t\ttrigger: "@",',
    '\t\t\t\tname: "obsidian",',
    '\t\t\t\torder: -1,',
    '\t\t\t\tshowGroupTitle: false,',
    '\t\t\t\tcandidates: async function (_session, req) {',
    '\t\t\t\t\tvar st = vaultState();',
    '\t\t\t\t\tif (!st || !st.enabled || !st.vaultRoot) { if (!st) requestVaultState(); return []; }',
    '\t\t\t\t\tvar zh = false;',
    '\t\t\t\t\ttry { zh = /^zh/i.test(String((document.documentElement && document.documentElement.lang) || navigator.language || "")) } catch (_) {}',
    '\t\t\t\t\treturn searchVaultMentionNotes(st, req && req.query, zh);',
    '\t\t\t\t},',
    '\t\t\t\tonPick: function (pick) {',
    '\t\t\t\t\tvar v = {};',
    '\t\t\t\t\ttry { v = JSON.parse((pick && pick.candidate && pick.candidate.value) || "{}") } catch (_) {}',
    '\t\t\t\t\tif (!v || !v.mention) return undefined;',
    '\t\t\t\t\treturn { insert: { source: "obsidian", ref: v.mention, label: v.title || basenameOf(v.path), appearance: "file", clipboardText: v.mention } };',
    '\t\t\t\t},',
    '\t\t\t\topenReference: function (_session, ref) {',
    '\t\t\t\t\tif (!ref || ref.appearance !== "file") return false;',
    '\t\t\t\t\tvar path = String(ref.ref || "").replace(/^@/, "").replace(/^"|"$/g, "");',
    '\t\t\t\t\ttry { if (window.top !== window.self) { window.parent.postMessage({ type: "dsh-open-in-obsidian", path: path }, "*"); return true } } catch (_) {}',
    '\t\t\t\t\treturn false;',
    '\t\t\t\t},',
    '\t\t\t\tcodec: {',
    '\t\t\t\t\tclipboardText: function (ref) { return String(ref || "") },',
    '\t\t\t\t\tserialize: function (ref) { return Promise.resolve(String(ref || "")) },',
    '\t\t\t\t},',
    '\t\t\t};',
    '\t\t}',
    '\t\tfunction registerObsidianSource(ctx) {',
    '\t\t\tif (!ctx || typeof ctx.inject !== "function") { report({ source: "no-inject" }); return; }',
    '\t\t\tctx.inject(["inputTriggers"], function (scope) {',
    '\t\t\t\ttry {',
    '\t\t\t\t\tvar api = scope && scope.inputTriggers;',
    '\t\t\t\t\tif (!api || typeof api.registerSource !== "function") {',
    '\t\t\t\t\t\ttry { api = scope && typeof scope.get === "function" ? scope.get("inputTriggers") : null } catch (_) { api = null }',
    '\t\t\t\t\t}',
    '\t\t\t\t\tif (!api || typeof api.registerSource !== "function") { report({ source: "no-inputTriggers" }); return; }',
    '\t\t\t\t\tvar run = function () { return api.registerSource(createObsidianSource()) };',
    '\t\t\t\t\tif (typeof scope.effect === "function") scope.effect(run, "dsh-obsidian: @ source"); else run();',
    '\t\t\t\t\treport({ sourceRegistered: true });',
    '\t\t\t\t} catch (e) { report({ sourceError: String((e && e.message) || e) }); }',
    '\t\t\t});',
    '\t\t}',
  ]
}

/**
 * 解析「点击路径」是否在 Vault 内：
 * - 相对路径按 Vault 根解析；规范化（\ → /、去 ./..）后判定前缀（Windows 大小写不敏感）
 * - 在 Vault 内 → 返回规范化的绝对路径（供 obsidian://open 使用）
 * - 不在 Vault 内 → 返回 null（调用方据此取消打开）
 * 与注入脚本内嵌的 resolveTxt 保持同逻辑（有 parity 测试兜底）。
 */
export function resolveVaultPath(text: string, vaultRoot: string): string | null {
  const t = text.trim()
  if (!t || t.length > 300) return null
  const rootN = normalizePath(vaultRoot).replace(/\/+$/, '')
  if (!rootN) return null
  const abs = /^[A-Za-z]:/.test(t) || t.startsWith('/') ? normalizePath(t) : `${rootN}/${normalizePath(t)}`
  const a = collapseDots(abs)
  const rl = rootN.toLowerCase()
  const al = a.toLowerCase()
  if (al === rl || al.startsWith(rl + '/')) return a
  return null
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/')
}

function collapseDots(p: string): string {
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? ''
  const body = p.slice(drive.length)
  const rooted = body.startsWith('/')
  const segs: string[] = []
  for (const s of body.split('/')) {
    if (s === '' || s === '.') continue
    if (s === '..') {
      if (segs.length > 0) segs.pop()
      continue
    }
    segs.push(s)
  }
  return drive + (rooted ? '/' : '') + segs.join('/')
}

/** Obsidian 原生可打开/可读的扩展名（文本/代码/媒体/PDF）；docx/xlsx/zip/exe 等二进制不在此列。 */
const OBSIDIAN_READABLE_RE =
  /\.(md|markdown|txt|canvas|pdf|png|jpe?g|gif|svg|webp|bmp|ico|mp3|wav|ogg|oga|m4a|flac|opus|aac|mp4|webm|mov|mkv|avi|m4v|ogv|3gp|ts|js|jsx|tsx|mjs|cjs|json|css|scss|less|html|htm|xml|yaml|yml|csv|log|mdx|py|sh|bat|ps1)$/i

/** 该路径是否 Obsidian 可读（与注入脚本内嵌 readable 同逻辑）。 */
export function isObsidianReadablePath(path: string): boolean {
  return OBSIDIAN_READABLE_RE.test(path)
}

/**
 * 面板 iframe 首载 URL（v2.3.2；v2.9.0 起不再写死 127.0.0.1）：插件持有启动认证链接
 * （0.1.2+ 从服务输出捕获）时，在其上追加 ob=1 嵌入标记（配合服务端适配器直发 200）；
 * 无链接（<0.1.2、或服务非插件拉起）回落到 `fallbackOrigin` + '/'——由调用方按设置的
 * 服务地址 / 协议 / 端口给出（IPv6 已带方括号、https 原样），所以 https 与自定义地址天然生效。
 * 桥接注入脚本本身不参与这里：页面侧用 `location.href/origin`，同样天然自适应。
 */
export function embedFrameUrl(launchUrl: string, fallbackOrigin: string): string {
  const u = launchUrl.trim()
  if (u === '') return `${fallbackOrigin}/`
  return u + (u.includes('?') ? '&' : '?') + 'ob=1'
}

/** 注入到 DSH 页面里的桥接脚本（单行、无 </script>、无模板占位）。 */
export function bridgeScriptSource(): string {
  return "(function(){if(window.__DSH_OBSIDIAN_BRIDGE__)return;window.__DSH_OBSIDIAN_BRIDGE__=true;" +
    // v2.3.2 嵌入认证适配器（页面侧）：服务端注入 __DSH_EMBED_TOKEN__ 时给 /api 流量补 Bearer 头、
    // 给 WebSocket（无法带 header）补 query token；<0.1.2 无此变量 ⇒ 本段惰性跳过。
    // fetch 的 input 可为 string/URL/Request——DSH 前端传 URL 对象（.href 而非 .url），
    // 只读 .url 会静默漏挂、RPC 全 401 致白屏（真机事故回归）；headers 可为对象或 Headers 实例，先复制再覆盖。
    "var ET='';try{ET=window.__DSH_EMBED_TOKEN__||''}catch(_){}" +
    "if(ET){" +
    // v2.8.1 命中判据重写：**解析后同源**，不再用字面量 '/api'（真机事故回归，详见 SAME_ORIGIN_SOURCE 注释）。
    SAME_ORIGIN_SOURCE +
    "function apiHdr(n){var h={};try{var s=n&&n.headers;if(s){if(typeof s.forEach==='function'){s.forEach(function(v,k){h[String(k)]=String(v)})}else{for(var k in s){h[k]=String(s[k])}}}}catch(_){}" +
    "h.authorization='Bearer '+ET;return h}" +
    "var NF=window.fetch&&window.fetch.bind(window);" +
    "if(NF){window.fetch=function(i,n){try{var s='';if(typeof i==='string')s=i;else if(i)s=String(i.href||i.url||i);" +
    "if(bridgeSameOrigin(s)){n=Object.assign({},n||{},{headers:apiHdr(n)})}}catch(_){}return NF(i,n)}}" +
    // v2.6.0 面板内附件上传修复（[[DSH插件问题]] 问题二）；v2.6.1 两处实测校正：
    // ① **凭据形态**：直连本机 3080 探针实测 `POST /api/session/uploadFileBinary` —— `Authorization: Bearer` → 200 入库、
    //    无凭据 → 401（该路由由 Connection 的 fetch registry 认证，embedPatchAuth 的 query 分支只管 index/页面级）。
    //    故注入的是 **Bearer 头**：worker 内 Blob 分支逐条 `xhr.setRequestHeader`、流分支交给 `fetch init.headers`，
    //    两条载体通吃，`xhr.upload.onprogress` 不受影响 ⇒ 百分比进度保留；已有 authorization 时不覆盖；URL token 一并留着向前兼容。
    // ② **闸门条件**：旧版写的是 `this.name==='dsh-file-upload'`，而**实测 Chromium 里 `new Worker(url,{name}).name` 读回 null**
    //    （具名只用于 DevTools 标签，不是可读属性）⇒ 那段补丁从未执行过，上传修复完全没生效。
    //    改为：**构造期捕获 `options.name` 打标记**（`options` 只在 new 的那一刻可见），并加第二道命中条件
    //    「消息形态本身就是上传请求」（URL 限死 `/api/session/uploadFile`，绝不波及其他 Worker）。
    // 兜底（无 Worker 的罕见环境）：设官方 pre-Cordis 钩子 `__DSH_FILE_UPLOAD__={fetch:补丁版fetch}`
    //   （dsh-client-file-upload runtime.js 在服务构造时读一次，故必须早于 Cordis 启动）。
    // `window.top!==window.self` 闸门：只有 iframe 面板走这条路，系统浏览器行为完全不变。
    // 整段 try/catch + 段首分号（ASI 事故教训）：任何环境异常都不得让桥接脚本中断。
    ";try{if(window.top!==window.self){var OWK=window.Worker;" +
    "if(typeof OWK==='function'&&OWK.prototype&&typeof OWK.prototype.postMessage==='function'){" +
    "var DWK=function(u,o){var w=new OWK(u,o);try{if(o&&o.name==='dsh-file-upload'){w.__dshUp=1}}catch(_){}return w};" +
    "DWK.prototype=OWK.prototype;window.Worker=DWK;" +
    "var OPX=OWK.prototype.postMessage;" +
    "OWK.prototype.postMessage=function(m,t){try{if(m&&typeof m.url==='string'&&bridgeSameOrigin(m.url)&&bridgePath(m.url).indexOf('/api/')===0" +
    "&&(this.__dshUp===1||(bridgePath(m.url).indexOf('/api/session/uploadFile')===0&&m.headers&&typeof m.headers==='object'))){" +
    "var u=m.url+(m.url.indexOf('?')>=0?'&':'?')+'token='+encodeURIComponent(ET);" +
    "var h={};try{var mh=m.headers;if(mh&&typeof mh==='object'){for(var k in mh){h[k]=mh[k]}}}catch(_){}" +
    "if(h.authorization===undefined&&h.Authorization===undefined){h.authorization='Bearer '+ET}" +
    "m=Object.assign({},m,{url:u,headers:h})}}catch(_){}" +
    "return t===undefined?OPX.call(this,m):OPX.call(this,m,t)}}" +
    "else{try{if(window.fetch){window.__DSH_FILE_UPLOAD__={fetch:window.fetch.bind(window)}}}catch(_){}}" +
    "}}catch(_){}" +
    "var OW=window.WebSocket;" +
    "if(OW){var EW=function(u,p){try{if(bridgeSameOrigin(u)){u=String(u)+(String(u).indexOf('?')>=0?'&':'?')+'token='+encodeURIComponent(ET)}}catch(_){}" +
    "return p===undefined?new OW(u):new OW(u,p)};" +
    "EW.prototype=OW.prototype;EW.CONNECTING=OW.CONNECTING;EW.OPEN=OW.OPEN;EW.CLOSING=OW.CLOSING;EW.CLOSED=OW.CLOSED;window.WebSocket=EW}" +
    // v2.4.0：0.1.5 新功能里有 XHR（文件上传进度、侧栏文档预览）与 EventSource（HMR）——
    // 只补 fetch/WebSocket 会漏挂凭证 ⇒ 那些请求 401，前端按「会话失效」弹 authentication required。
    // XHR 走原型包装：open 记 URL、send 前补 Authorization（header 必须在 open 之后、send 之前设）。
    "var OXP=window.XMLHttpRequest&&window.XMLHttpRequest.prototype;" +
    "if(OXP&&OXP.open&&OXP.send){var xOpen=OXP.open,xSend=OXP.send;" +
    "OXP.open=function(m,u){try{this.__dshBridgeUrl=String(u)}catch(_){}return xOpen.apply(this,arguments)};" +
    "OXP.send=function(){try{if(bridgeSameOrigin(this.__dshBridgeUrl))this.setRequestHeader('authorization','Bearer '+ET)}catch(_){}return xSend.apply(this,arguments)}}" +
    "var OE=window.EventSource;" +
    "if(OE){var EES=function(u,c){try{if(bridgeSameOrigin(u)){u=String(u)+(String(u).indexOf('?')>=0?'&':'?')+'token='+encodeURIComponent(ET)}}catch(_){}" +
    "return c===undefined?new OE(u):new OE(u,c)};" +
    "EES.prototype=OE.prototype;EES.CONNECTING=OE.CONNECTING;EES.OPEN=OE.OPEN;EES.CLOSED=OE.CLOSED;window.EventSource=EES}" +
    "}" +
    // 隐式行正则（与 TS 版 BRIDGE_LINE_RE 同逻辑；页面脚本上下文，独立定义）
    "var BRIDGE_LINE_RE=/\\[\\s*BRIDGES is delivering packages for you……\\s*·\\s*(\\d+)\\s*words\\s*·\\s*L(\\d+):(\\d+)-L(\\d+):(\\d+)\\s*·\\s*([^\\]]+?)\\s*·\\s*\\]/;" +
    // 合并填充（**v2.4.0 原版，2026-09-11 按用户要求回退到此版**）：用全局正则剔除所有旧隐式行，
    // 而非按 \n 分行——Lexical 是分块编辑器，textContent 把多个块拼接时不带换行，
    // 按行剔除会把 "[旧隐式行][用户文字]" 误判成一行整条丢弃（取消框选时连用户文字一起清掉）。
    "function stripBridge(s){return String(s==null?'':s).replace(/\\[\\s*BRIDGES is delivering packages for you……[^\\]]*\\]/g,'')}" +
    "function mergeFill(existing,incoming){var rest=stripBridge(existing).replace(/\\n{3,}/g,'\\n\\n').replace(/^\\s+|\\s+$/g,'');" +
    "if(incoming==='')return rest;return rest===''?incoming:incoming+'\\n'+rest}" +
    "function pick(){var el=document.querySelector('textarea[data-phase]')||document.querySelector('textarea');" +
    "if(el){return el.readOnly||el.disabled?null:el}" +
    // 0.1.3+ 输入框改为 contentEditable（role=textbox）：textarea 不存在时取可见、未禁用的可编辑元素
    "var eds=document.querySelectorAll('[contenteditable=\"true\"]');" +
    "for(var i=0;i<eds.length;i++){var ce=eds[i];if(ce.isContentEditable&&!ce.disabled&&ce.offsetParent!==null)return ce}" +
    "return null}" +
    "function isField(el){var t=el.tagName;return t==='TEXTAREA'||t==='INPUT'}" +
    "function fieldSet(el,val){var p=el.tagName==='INPUT'?window.HTMLInputElement.prototype:window.HTMLTextAreaElement.prototype;" +
    "var d=Object.getOwnPropertyDescriptor(p,'value');d.set.call(el,val);el.dispatchEvent(new Event('input',{bubbles:true}))}" +
    // contentEditable（0.1.3+；0.1.5 输入框是 Lexical）：**v2.5.3 起以"定向替换隐式行"为主路径**——
    // ① 框里已有隐式行 → 只把该行原地换成新行（1 次 insertText，**不清空全文，因而不再出现"输入框瞬间为空"的闪烁**）；
    // ② 取消框选 → 只删该行（区间连带其后的段落分隔，不留空行）；
    // ③ 首次注入 → 光标移到最前插入新行，再补一个段落分隔，用户文字始终留在下面不动；
    // 硬判据 `targetedOk()`：隐式行条数正确 **且** 行外内容与填充前逐字一致（用户的文字全程不经我们手）。
    // 只有定向路径不可用（旧行跨文本节点、编辑器拒绝局部替换）才退回 v2.4.0 的"清空→重写"整串路径，
    // 且退回时**重新读取当前内容**再算目标串（绝不回写陈旧快照，见 lesson #13/#14）。
    // 注：**插件侧的失败重试已移除**（那是重复插入的放大器）；用户改动判定见 INTRUDED_SOURCE（内容比对，非事件计数）。
    "function evType(t,o){try{var I=window.InputEvent;return I?new I(t,o):new Event(t,{bubbles:true})}catch(_){return new Event(t,{bubbles:true})}}" +
    "function normWs(s){return String(s).replace(/\\s+/g,'')}" +
    // v2.5.3：隐式行的正则源串与 TS 侧 `BRIDGE_LINE_STRIP_RE` 共用同一事实源（parity 由测试兜底）
    "var BRIDGE_SRC=" + JSON.stringify(BRIDGE_LINE_STRIP_RE.source) + ";" +
    "var BRIDGE_RE=new RegExp(BRIDGE_SRC);" +
    "function countBridge(t){try{var re=new RegExp(BRIDGE_SRC,'g');var n=0;while(re.exec(String(t||''))){n++}return n}catch(_){return -1}}" +
    // v2.5.3：在输入框内定位"隐式行"的 DOM 区间（限单个文本节点内命中）。命中后若该行是本块尾部，
    // 把区间右端延到下一个文本节点开头——这样删除时能连带吃掉紧随的段落分隔，不留空行。
    "function lineRange(root){try{if(typeof NodeFilter==='undefined'||!document.createTreeWalker)return null;" +
    "var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null,false);var n;" +
    "while((n=w.nextNode())){var s=n.nodeValue||'';BRIDGE_RE.lastIndex=0;var m=BRIDGE_RE.exec(s);" +
    "if(m){var r=document.createRange();r.setStart(n,m.index);r.setEnd(n,m.index+m[0].length);" +
    "var after=s.slice(m.index+m[0].length);" +
    // ① v2.8.7：Lexical 常把「隐式行\n用户文字」放进**同一个文本节点**，此时 after 以换行开头。
    //   只删行本身会留下一个前导空行（真机症状：框里有文字时取消框选后剩一行空白）⇒ 右端多吃一个换行。
    "if(after.charAt(0)==='\\n'){var cut=1;while(after.charAt(cut)===' ')cut++;r.setEnd(n,m.index+m[0].length+cut);return r}" +
    // ② 行是本块尾部（后面只剩空白）：区间延到下一个文本节点开头，连带吃掉段落分隔
    "if(normWs(after)===''){var w2=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null,false);var p;var seen=false;" +
    "while((p=w2.nextNode())){if(p===n){seen=true;continue}if(seen){try{r.setEnd(p,0)}catch(_){}break}}}" +
    "return r}}}catch(_){}return null}" +
    // v2.8.7：「隐式行是否独占一个块」的结构判据。
    // 为什么不能用 `txt().indexOf('\\n')>=0`（旧 `separated()`）：用户自己的文字里带换行时它恒为真，
    // 于是"隐式行与正文粘在同一行"也被判成功（真机症状：有文字时注入不换行显示）。
    // 结构判据与换行符无关：找到隐式行所在文本节点，向上到块级容器，该容器去掉隐式行后应为空。
    // 任何取不到结构的情况一律返回 true（保守：宁可放行，也不因此跳到会清空全文的整串路径）。
    "function lineOwnBlock(root){try{var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null,false);var n;" +
    "while((n=w.nextNode())){var s=n.nodeValue||'';BRIDGE_RE.lastIndex=0;if(!BRIDGE_RE.test(s))continue;" +
    "var b=n;do{b=b.parentNode}while(b&&b!==root&&(b.nodeType===3||b.tagName==='SPAN'||b.tagName==='B'||b.tagName==='EM'||b.tagName==='I'));" +
    "if(!b||b===root)return true;return normWs(stripBridge(b.innerText||b.textContent||''))==='' }}catch(_){}return true}" +
    // v2.8.0（setDraft 设计 P1/P2）：官方**模型层写入**成功判据 `bridgeOk` 上提到顶层，
    // 因为现在有两个使用者——DOM 定向路径的 `targetedOk`（editFill 内）与 setDraft 快路径
    // `trySetDraft`（顶层）。它只依赖 countBridge/normWs/stripBridge，上提不改变任何语义。
    TARGETED_OK_SOURCE +
    // 同上：`txtOf(el)` 也从 editFill 里提出来供顶层使用（editFill 内的 `txt()` 只是它的闭包别名）。
    // 为什么必须显式收元素参数：editFill 原有的 `txt()` 依赖它自己的闭包变量 `el`，正是这个耦合
    // 让"在 editFill 外读输入框文本"直接 ReferenceError（本轮实测踩到：定时器里抛未捕获异常）。
    "function txtOf(node){try{return node.innerText||node.textContent||''}catch(_){return ''}}" +
    // v2.8.7：**链级作废令牌（job）**。连续框选时上一轮的异步链（setDraft 90ms 复核、DOM 定向
    // 90ms×n、fullRewrite 最长近 800ms）会和下一轮交叠——两条链各自读改写同一个输入框，
    // 真机结果就是隐式行被插成 2–3 条、用户文字被重复几遍，最后越点越乱、看着像"卡住/空白"。
    // 规则：新链开始即把上一条链标 dead；死链的每个写入与收尾入口直接 return（连 refocus 都不做，
    // 免得旧链把焦点从用户手里抢走）。
    "function editFill(el,merged,line,cur,cb,job){" +
    "function dead(){return !!(job&&job.dead)}" +
    "var want=normWs(merged);var base=normWs(cur);" +
    "var rest=(merged===line)?'':((merged.indexOf(line)===0)?merged.slice(line.length).replace(/^\\n/,''):merged);" +
    // v2.5.1 ①：不再长时间抢占焦点——只在写入前后毫秒级持有，写完立刻还给注入前的焦点元素
    "var prevFocus=null;try{prevFocus=document.activeElement}catch(_){}" +
    // v2.5.3：写入必须 focus 输入框，但**焦点必须还回去**。iframe 内没有可还的目标（activeElement 是 body/null
    // = 用户原本在 Obsidian 侧）时，尽力请父页把窗口焦点收回——否则用户接着打字就落进 DSH 输入框。
    "function refocus(){try{if(prevFocus&&prevFocus!==el&&prevFocus!==document.body&&prevFocus.focus){prevFocus.focus();return}}catch(_){}" +
    "try{if(!prevFocus||prevFocus===document.body){window.parent.focus()}}catch(_){}}" +
    "function wf(){try{el.focus()}catch(_){}}" +
    "function noFlash(on){try{var id='dsh-nf-css',st=document.getElementById(id);" +
    "if(on){if(!st){st=document.createElement('style');st.id=id;" +
    "st.textContent='.dsh-nf-sel::selection{background:transparent;color:inherit}';document.head.appendChild(st)}" +
    "el.classList.add('dsh-nf-sel')}else{el.classList.remove('dsh-nf-sel')}}catch(_){}}" +
    "function txt(){return txtOf(el)}" +
    "function isEmpty(){return normWs(txt())===''}" +
    "function applied(){var t=normWs(txt());return want===''?t==='':t.indexOf(want)>=0}" +
    // v2.8.7：删除旧的 `separated()`（只看全文有没有任意换行）——用户自己文字里带换行时它恒为真，
    // 会把「隐式行与正文粘在同一行」判成成功；分行判据统一改为结构判据 lineOwnBlock()。
    "function selAll(){try{var s=window.getSelection();var r=document.createRange();r.selectNodeContents(el);s.removeAllRanges();s.addRange(r)}catch(_){}}" +
    // v2.5.1 ①附：分阶段写入之间会短暂让出焦点，Lexical 复原插入位可能落在开头 →
    // 仅在「光标塌缩在开头且位于本编辑器内」时把光标挪到末尾（原本正确的情况位置等价，无副作用）
    "function caretEnd(){try{var s=window.getSelection();if(!s||!s.rangeCount)return;var r=s.getRangeAt(0);" +
    "if(!r.collapsed||r.startOffset!==0||!el.contains(r.startContainer))return;" +
    "var rr=document.createRange();rr.selectNodeContents(el);rr.collapse(false);s.removeAllRanges();s.addRange(rr)}catch(_){}}" +
    "function exec(c,v){try{return document.execCommand(c,false,v===undefined?undefined:v)}catch(_){return false}}" +
    "function fireInput(type,data){try{el.dispatchEvent(evType('beforeinput',{inputType:type,data:data,bubbles:true,cancelable:true}));" +
    "el.dispatchEvent(evType('input',{inputType:type,data:data,bubbles:true}))}catch(_){}}" +
    // v2.5.1 ②（hotfix 版）：用户是否插进来改动过——**按内容比对，不用事件计数**。
    // 旧版数 keydown/beforeinput 事件，编辑器自身派发的合成事件（焦点/选区/写入回响）会被误判成
    // "用户输入" → 整体放弃 → 真机表现为「重新框选/取消框选，隐式行不自动变更」。
    // 判定：当前内容既不是本次目标串的一部分、也不是本次写入前的原内容 → 才是用户新输入的。
    INTRUDED_SOURCE +
    "function put(fn){try{fn()}catch(_){}refocus()}" +
    "function selRange(r){try{var s=window.getSelection();s.removeAllRanges();s.addRange(r)}catch(_){}}" +
    // 把光标放到输入框内容最开头（优先第一个非空文本节点），用于"在顶部插入新行"
    "function toStart(){try{var s=window.getSelection();" +
    "if(typeof NodeFilter!=='undefined'&&document.createTreeWalker){var w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,null,false);var n;" +
    "while((n=w.nextNode())){if((n.nodeValue||'')!==''){var r=document.createRange();r.setStart(n,0);r.collapse(true);s.removeAllRanges();s.addRange(r);return}}}" +
    "var r2=document.createRange();r2.selectNodeContents(el);r2.collapse(true);s.removeAllRanges();s.addRange(r2)}catch(_){}}" +
    // 本次填充"行以外的内容"基线：定向路径的硬判据——**除隐式行外一个字都不能变**
    "var restBefore=normWs(stripBridge(cur));" +
    "function targetedOk(){return bridgeOk(txt(),line,restBefore)}" +
    // v2.8.7：清掉「隐式行之上的前导空行」。Lexical 的输入框常以一个空段落开头（内含 <br> 或
    // 零宽字符 U+200B），插入落在它后面 ⇒ 用户看到隐式行上方多一行空白；取消框选后那行照样留着
    //（旧代码删的是"隐式行区间"，不含它上面那个空块）。
    // 只删「框开头 → 第一个非空文本节点之前」这一段（全是空段落/换行/零宽），正文一个字不碰；
    // 删完用 targetedOk 复核（normWs 忽略空白，判据不受影响），复核不过就退回 bad。
    // ⚠ 绝不能用 selAll+delete 兜底（我上一批那么写过，会连用户正文一起删掉）。
    "function trimLead(done,result){var did=false;try{var t0=txt();" +
    "if(!(/^\\s*\\n/.test(t0)||t0.charAt(0)==='\\u200b')){return done(result)}" +
    "var w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,null,false);var first=null;var nn;" +
    "while((nn=w.nextNode())){var sv=nn.nodeValue||'';if(sv.replace(/\\u200b/g,'').trim()!==''){first=nn;break}}" +
    "if(!first){return done(result)}" +
    "var rg=document.createRange();rg.selectNodeContents(el);rg.setEnd(first,0);" +
    "var s0=window.getSelection();s0.removeAllRanges();s0.addRange(rg);exec('delete');did=true}catch(_){}" +
    "if(!did)return done(result);" +
    "setTimeout(function(){done(targetedOk()?result:'bad')},80)}" +
    "function targeted(done){if(dead())return;var r=lineRange(el);" +
    // 取消框选：只删旧行（区间已连带其后的段落分隔/同节点内的换行），再清掉留下的前导空行
    "if(line===''){if(!r)return done('none');wf();selRange(r);put(function(){exec('delete')});" +
    "setTimeout(function(){if(targetedOk())return trimLead(done,'ok');done('bad')},90);return}" +
    // 重新框选：只把旧行原地换成新行（**一次 insertText，不清空、不出现空态**）
    "if(r){wf();selRange(r);put(function(){exec('insertText',line)});" +
    "setTimeout(function(){if(targetedOk())return trimLead(done,'ok');" +
    // 替换后没独占一块（粘在正文同一行）⇒ 补一次段落分隔再复核；补不上只报 nosep，
    // 绝不因此跳到会清空全文的整串路径（分行没成不能演变成丢字）
    "wf();caretEnd();put(function(){exec('insertParagraph')});if(!lineOwnBlock(el)){put(function(){fireInput('insertParagraph')})}" +
    "setTimeout(function(){if(!targetedOk())return done('bad');if(!lineOwnBlock(el))return done('nosep');trimLead(done,'ok')},90)},90);return}" +
    // 首次注入（框里没有旧行）：光标移到最前插入新行，再补一个段落分隔把用户文字留在下面
    "wf();toStart();put(function(){exec('insertText',line)});" +
    "setTimeout(function(){if(!targetedOk())return done('bad');if(restBefore===''){return trimLead(done,'ok')}" +
    "wf();put(function(){exec('insertParagraph')});if(!lineOwnBlock(el)){put(function(){fireInput('insertParagraph')})}" +
    "setTimeout(function(){if(!targetedOk())return done('bad');if(!lineOwnBlock(el))return done('nosep');trimLead(done,'ok')},90)},90)}" +
    "function finish(ok){if(dead())return;noFlash(false);refocus();cb(ok)}" +
    "noFlash(true);" +
    "function clearAll(done){if(dead())return;wf();selAll();exec('delete');setTimeout(function(){if(intruded())return done(false);put(function(){exec('delete')});" +
    "setTimeout(function(){if(isEmpty())return done(true);wf();selAll();setTimeout(function(){put(function(){exec('delete')});setTimeout(function(){done(isEmpty())},60)},60)},80)},80)}" +
    // 兜底路径（仅当定向路径不可用时才走）：分阶段 清空 → 行 → 段落 → 正文
    "function write(done){if(dead())return;if(intruded())return done('stale');" +
    "if(rest===''){wf();put(function(){exec('insertText',merged)});setTimeout(function(){if(applied())return done('ok');if(intruded())return done('stale');" +
    "wf();put(function(){fireInput('insertText',merged)});setTimeout(function(){done(intruded()?'stale':(applied()?'ok':'bad'))},70)},80);return}" +
    "wf();put(function(){exec('insertText',line)});setTimeout(function(){if(intruded())return done('stale');" +
    "wf();put(function(){fireInput('insertParagraph')});if(!lineOwnBlock(el)){wf();put(function(){exec('insertParagraph')})}" +
    "setTimeout(function(){if(intruded())return done('stale');wf();caretEnd();put(function(){exec('insertText',rest)});setTimeout(function(){" +
    "if(applied()&&lineOwnBlock(el))return done('ok');if(applied())return done('nosep');if(intruded())return done('stale');" +
    "wf();put(function(){fireInput('insertText',merged)});setTimeout(function(){done(intruded()?'stale':(applied()?(lineOwnBlock(el)?'ok':'nosep'):'bad'))},70)},80)},70)},80)}" +
    // v2.8.7 修正（真机回归）：旧版 restore 是"在当前内容上直接 insertText"，而它被调用的时机恰恰是
    // "框里还残留半截"的时候（clearAll 没清干净 / write 中途失败），于是把用户文字**又插了一遍**；
    // 校验不过再 fireInput 补一次 —— 真机表现就是同一段字重复 2–3 遍、隐式行也被叠成多条。
    // 恢复必须是**整份替换**语义：① 有官方 setDraft 就用它（幂等、一次到位）；② 否则先 clearAll 清空
    // 再写一次；③ 只校验不重插（宁可少写，也不能叠字）。
    "function restore(userText,done){if(dead())return;if(userText===''){done();return}" +
    "var rsd=window.__DSH_BRIDGE_SET_DRAFT__;if(typeof rsd==='function'){try{rsd(userText);setTimeout(function(){done()},60);return}catch(_){}}" +
    "if(isField(el)){fieldSet(el,userText);done();return}" +
    "clearAll(function(cleared){if(!cleared){done();return}wf();put(function(){exec('insertText',userText)});" +
    "setTimeout(function(){done()},80)})}" +
    // 定向失败（旧行跨文本节点、编辑器拒绝局部替换等）才退回整串重写；
    // **必须重新读取当前内容**再算目标串——旧版直接用本次开始的快照整串写回，正是"怪文字"的来源。
    "function fullRewrite(){if(dead())return;var cur2=txt();var merged2=mergeFill(cur2,line);" +
    "if(normWs(cur2)===normWs(merged2))return finish(true);" +
    // v2.8.7：clearAll 会把框真的清空——旧版此后任何一步失败（write 返回 stale、被用户改动打断、
    // 最终 insertText 没生效）都直接 finish(false)，**用户的文字就此消失**
    //（真机症状：聊天框已有文字时反复框选几次，文字不见了）。故先把行外的用户文字留一份现读副本，
    // 每条失败出口都先 restore 再报失败。
    "var keep=stripBridge(cur2);" +
    "function failClosed(){if(keep==='')return finish(false);restore(keep,function(){finish(false)})}" +
    "merged=merged2;cur=cur2;want=normWs(merged2);base=normWs(cur2);" +
    "rest=(merged2===line)?'':((merged2.indexOf(line)===0)?merged2.slice(line.length).replace(/^\\n/,''):merged2);" +
    // v2.8.7：**清空没成功就绝不写**——旧代码忽略 clearAll 的成败，clearAll 失败时 write/insertText
    // 等于在**非空**的框里追加一份 ⇒ 真机表现就是隐式行与用户文字成倍叠加（3 份）。
    "clearAll(function(cleared){if(!cleared){failClosed();return}write(function(r2){" +
    "if(r2==='ok'||r2==='nosep')return finish(true);" +
    "if(r2==='stale')return failClosed();" +
    "if(intruded())return failClosed();wf();selAll();put(function(){exec('delete')});setTimeout(function(){" +
    "if(intruded())return failClosed();wf();selAll();put(function(){exec('insertText',merged)});" +
    "setTimeout(function(){if(applied())return finish(true);failClosed()},220)},60)})})}" +
    // 收口：先走定向路径（一次写入、无空态＝不再闪烁）；不成再退回整串重写
    "targeted(function(tr){if(tr==='ok'||tr==='nosep')return finish(true);fullRewrite()})}" +
    // 能力上报：宿主据此才敢撤掉「焦点不在聊天框就不写」的门控（见 main.ts autoSendNow）。
    // 由消费方在本页确认官方 setDraft 已挂上后上报；v3.4.3 起 fillAck 也顺手补报一次——
    // 冷启动时 composer 可能晚于轮询窗口才挂载，只要任意一次填充（含幂等短路）发生，
    // 就不再让宿主停留在 DOM 焦点门控状态。
    "function reportCap(){try{if(window.top===window.self||window.__dshCapSent===true||typeof window.__DSH_BRIDGE_SET_DRAFT__!=='function')return false;" +
    "window.parent.postMessage({type:'dsh-bridge-cap',setDraft:true},'*');window.__dshCapSent=true;return true}catch(_){return false}}" +
    "function fillAck(ok,sep,had,note,sd){try{reportCap()}catch(_){};try{window.parent.postMessage({type:'dsh-fill-ack',ok:!!ok,sep:!!sep,had:!!had,note:note||'',sd:!!sd},'*')}catch(_){}}" +
    // ---- v3.3.8：富文本草稿保真路径（reference chip / quote / command） ----
    // 事故：InputActions.setDraft(string) 按公开契约是“整份重建为纯文本”，会 clear 根节点并
    // 移除 ReferenceChipNode。旧 fill 读 innerText（装饰 chip 只剩 label）后再 setDraft 整份写回，
    // 于是框选时 chip 已经消失，取消框选只能留下纯文本 label。只跳过 setDraft 也不行：现有 DOM
    // 定向路径面对首个节点是 chip 时无法插入隐式行（2026-12-18 隔离 E2E 实测）。
    // 方案：读客户端半的 InputState 快照，用公开的 InputActions.insertText 只替换顶部前缀
    // （detect 坐标，chip=1 个 U+FFFC；前缀永远是纯文本）。不调用 setDraft / clearAll / fullRewrite，
    // 失败即封闭（rich-blocked / rich-failed），绝不以“保功能”为名再毁 chip。
    "function isRichDraft(el,snap){try{if(snap&&snap.occurrences&&snap.occurrences.length>0)return true;" +
    "return !!(el&&typeof el.querySelector==='function'&&el.querySelector('[data-composer-chip],[data-composer-quote],[data-composer-command]'))}catch(_){return false}}" +
    // 与 TS 侧 planRichBridgeEdit 同逻辑（parity 由测试兜底）。只用隐式行在顶部（前导空白之外）
    // 的合法形态；多行 / 非顶部一律 null（失败即封闭）。
    "function richPlan(draft,line){try{var d=String(draft);var all=d.match(new RegExp(BRIDGE_SRC,'g'))||[];if(all.length>1)return null;" +
    "var m=BRIDGE_RE.exec(d);var lead=(/^\\s*/.exec(d)||[''])[0];if(m&&m.index!==lead.length)return null;" +
    "if(line===''){if(!m)return {kind:'same',start:0,end:0,text:'',expected:d};" +
    "var e=m.index+m[0].length;if(d.charAt(e)==='\\n')e+=1;return {kind:'clear',start:0,end:e,text:'',expected:d.slice(e)}}" +
    "if(m){var e2=m.index+m[0].length;return {kind:'replace',start:0,end:e2,text:line,expected:line+d.slice(e2)}}" +
    "return {kind:'insert',start:0,end:lead.length,text:line+'\\n',expected:line+'\\n'+d.slice(lead.length)}}" +
    "catch(_){return null}}" +
    "function richFill(el,text,job){" +
    "function dead(){return !!(job&&job.dead)}" +
    "var hadFocus=false;try{hadFocus=document.activeElement===el||el.contains(document.activeElement)}catch(_){}" +
    "var chipsBefore=-1;try{if(typeof el.querySelectorAll==='function')chipsBefore=el.querySelectorAll('[data-composer-chip]').length}catch(_){}" +
    "var tries=0;" +
    "function read(){try{return typeof window.__DSH_BRIDGE_GET_INPUT__==='function'?window.__DSH_BRIDGE_GET_INPUT__():null}catch(_){return null}}" +
    "function ack(ok,note){if(dead())return;var sep=false;try{sep=txtOf(el).indexOf('\\n')>=0}catch(_){};fillAck(ok,sep,hadFocus,note,false)}" +
    "function attempt(){if(dead())return;var s=read();" +
    "if(!s||typeof s.draft!=='string'||!Array.isArray(s.occurrences)){ack(false,'rich-blocked');return}" +
    "try{if(typeof el.querySelector==='function'&&el.querySelector('[data-composer-command]')){ack(false,'rich-blocked');return}}catch(_){}" +
    "var p=richPlan(s.draft,text);if(!p){ack(false,'rich-blocked');return}" +
    "if(p.expected===s.draft){ack(true,'same');return}" +
    "if(typeof window.__DSH_BRIDGE_INSERT_TEXT__!=='function'){ack(false,'rich-blocked');return}" +
    "var n0=s.occurrences.length;var ids0='';try{ids0=s.occurrences.map(function(o){return o&&o.occurrenceId}).join(',')}catch(_){ids0='!'}" +
    "var ok=false;try{ok=!!window.__DSH_BRIDGE_INSERT_TEXT__(p.text,{start:p.start,end:p.end,draftRev:s.draftRev})}catch(_){ok=false}" +
    "if(!ok){if(++tries<=2){setTimeout(attempt,70)}else ack(false,'rich-failed');return}" +
    "var checks=0;function verify(){if(dead())return;var s2=read();" +
    "if(!s2||s2.draft!==p.expected){if(checks++<4){setTimeout(verify,80);return}ack(false,'rich-failed');return}" +
    "var ids2='';try{ids2=(s2.occurrences||[]).map(function(o){return o&&o.occurrenceId}).join(',')}catch(_){ids2='!'}" +
    "if((s2.occurrences||[]).length!==n0||ids2!==ids0){ack(false,'rich-failed');return}" +
    "if(chipsBefore>=0){var chipsAfter=-1;try{chipsAfter=el.querySelectorAll('[data-composer-chip]').length}catch(_){}if(chipsAfter<chipsBefore){ack(false,'rich-failed');return}}" +
    "ack(true,'inserttext')}" +
    "setTimeout(verify,80)}attempt()}" +
    // ---- v2.8.0（setDraft 设计 P1/P2）：官方模型层写入快路径；v2.8.7 放开"有用户文字"这一道门 ----
    // 为什么需要：官方 `SessionInputShell.actions.setDraft(text)` 走 Lexical **模型层**更新
    // （`editor.update()`），**不要求输入框获得焦点**，因此框选后隐式行可以立即出现，
    // 而不会像 DOM 路径那样必须 `el.focus()`（那正是"框选后按键落进聊天框"的根源）。
    // v2.8.7（用户定案）：取消原第二道门「框内已有用户文字就不走模型层」。那道门防的是
    // "整体替换要先把用户文字读回来，读回不全就丢字"，代价却是真机两条抱怨——有文字时只能等
    // DOM 分段写入（首次注入 90+90ms 起）且更容易退回整串路径。现在用**三道保险**代替那道门：
    //  ① 仍然 `hadFocus` 为 false 才走：焦点已在框内时 DOM 定向只换那一小段、用户文字全程不经
    //     我们手，本来就更合适，没有理由换成整体替换；
    //  ② 写前记下"行外用户文字"基线 `baseUser`，**复核必须逐字比它**——旧代码传的是空基线
    //     `bridgeOk(t,line,'')`，等于只数隐式行条数，**丢了用户文字也能判成功**，
    //     这是放开这道门之后最危险的洞；再叠一条结构判据 `lineOwnBlock()`（分行是否真成立）；
    //  ③ 复核不过（没落 DOM／结构不对／行外内容变了）→ **不回滚**（v2.8.7 真机证明回滚会把已写对
    //     的内容再改一遍、与下一轮叠成重复文字），改为复查一次；仍不过才交给 DOM 定向路径
    //     （它只碰隐式行那一小段，不做整体替换）。
    // 能力位那道门（`__DSH_BRIDGE_SET_DRAFT__` 存在）不变。
    // v2.8.7：宿主侧只看 `paths=[edit:*]` 无法知道**为什么**退回 DOM（是没接口、抛异常、还是返回
    // false），所以把原因单独回传一条 `dsh-sd-fail` 记进遥测——一次复现即可定位，不再靠猜。
    "function sdFail(r){try{window.parent.postMessage({type:'dsh-sd-fail',reason:String(r).slice(0,140)},'*')}catch(_){}}" +
    "function trySetDraft(el,cur,line,merged,hadFocus,job){" +
    "if(hadFocus){return false}" +
    "var sd=window.__DSH_BRIDGE_SET_DRAFT__;" +
    "if(typeof sd!=='function'){sdFail('no-api');return false}" +
    "var baseUser=normWs(stripBridge(cur));" +
    "var sdOk=false;try{sdOk=!!sd(merged)}catch(e){sdFail('threw:'+((e&&e.message)||e));return false}" +
    "if(!sdOk){sdFail('returned-false');return false}" +
    // 复核：整份替换最怕"把行外内容弄丢"，所以逐字比基线 + 结构判据。
    // 但"读回不一致"也可能只是 Lexical 还没把模型层渲染到 DOM —— 这时**绝不回滚**：
    // v2.8.7 真机回归证明，`sd(cur)` 回滚会把已经写对的内容再改一遍，与下一轮链交叠成
    // "用户文字重复 2–3 遍 + 多条隐式行"。改成再等一拍复查；两次都不过才交给 DOM 定向路径
    // （它只碰隐式行那一小段，不会整体替换）。
    "function checkAgain(n){if(job&&job.dead)return;var t='';var okNow=false;" +
    "try{t=txtOf(el);okNow=bridgeOk(t,line,baseUser)&&lineOwnBlock(el)}catch(_){}" +
    "if(okNow){fillAck(true,t.indexOf('\\n')>=0,hadFocus,'setdraft',true);return}" +
    "if(n<2){setTimeout(function(){checkAgain(n+1)},120);return}" +
    "try{var cur2=txtOf(el);var merged2=mergeFill(cur2,line);" +
    // v2.8.7 关键修正：这里的"已达标"短路**必须同时要求行外内容等于写前基线**。
    // 只比 `cur2===merged2` 的话，一旦 setDraft 把正文吞掉、框里只剩隐式行，mergeFill 的结果
    // 恰好就等于那一行 ⇒ 会被判"已经填好了"并回 `setdraft` 成功——真机表现就是
    // "聊天框一片空白 / 我的字不见了，还提示注入成功"。
    "if(normWs(cur2)===normWs(merged2)&&normWs(stripBridge(cur2))===baseUser){" +
    "fillAck(true,cur2.indexOf('\\n')>=0,hadFocus,'setdraft',true);return}" +
    "editFill(el,merged2,line,cur2,function(ok){var s2=true;try{s2=lineOwnBlock(el)}catch(_){}fillAck(ok,s2,hadFocus,'setdraft-dom')},job)" +
    "}catch(_){}}" +
    "setTimeout(function(){checkAgain(0)},90);" +
    // 函数头已去掉整块 try（失败原因现在逐条 sdFail 上报，不再被 catch 吞成一次静默 false）
    "return true}" +
    // 能力探测由**消费方**（本页面脚本，真正调用 setDraft 的一方）上报，而不是由客户端半自述，
    // 这样宿主信的是"写入机制真的可用"。客户端半挂载晚于本脚本（要等 Cordis 起来），
    // 故 v3.4.3 把首轮 30s 的 750ms 轮询延长为随后每 2s 重试（共约 4.5 分钟），并保留
    // fillAck 内的补报作为兜底；挂上之后 reportCap 的 __dshCapSent 保证只报一次。
    "try{if(window.top!==window.self){var capN=0;var capProbe=function(){" +
    "if(reportCap())return;" +
    "if(capN++<40)setTimeout(capProbe,750);else if(capN<200)setTimeout(capProbe,2000)" +
    "};capProbe()}}catch(_){}" +
    // v2.8.7：当前链的令牌。每次 fill() 都新建一个并把上一个标 dead —— 连续框选时旧链
    // （最长近 800ms 的 fullRewrite/restore 组合）会与新链同时读写同一个输入框，
    // 真机表现是隐式行叠成 2–3 条、用户文字被重复、最后看起来"卡住/一片空白"。
    "var fillJob=null;" +
    "function fill(text){var n=0;" +
    "var job={dead:false};if(fillJob){fillJob.dead=true}fillJob=job;" +
    "function go(){if(job.dead)return;var el=pick();" +
    "if(el){var inState=null;try{inState=typeof window.__DSH_BRIDGE_GET_INPUT__==='function'?window.__DSH_BRIDGE_GET_INPUT__():null}catch(_){}" +
    "if(isRichDraft(el,inState)){richFill(el,text,job);return}" +
    "var cur=isField(el)?el.value||'':(el.innerText||el.textContent||'');var merged=mergeFill(cur,text);" +
    // v2.5.2 幂等短路：目标文本与当前内容一致时**一个字都不改**。长会话下父页的 selectionchange 会高频重发
    // 同一份草稿，旧版每次都执行"全选→删除→重写"——表现为聊天框持续闪烁（重写期间用户按键被夹在中间还会重复）。
    "if(normWs(cur)===normWs(merged)){fillAck(true,(cur||'').indexOf('\\n')>=0,false,'same');return}" +
    // 填充前焦点是否已在 DSH 输入框内：在的话，插件不得在 ACK 后把焦点抢回 Obsidian 编辑器
    "var hadFocus=false;try{hadFocus=document.activeElement===el||el.contains(document.activeElement)}catch(_){}" +
    // v2.8.0：先试官方模型层写入（不需焦点 ⇒ 框选即出现、不抢键盘）；不成立则原样走下面的 DOM 路径
    "if(trySetDraft(el,cur,text,merged,hadFocus,job))return;" +
    "if(isField(el)){fieldSet(el,merged);fillAck(true,false,hadFocus,'field');return}" +
    "editFill(el,merged,text,cur,function(ok){var sep=false;" +
    "try{sep=(el.innerText||el.textContent||'').indexOf('\\n')>=0}catch(_){}" +
    "fillAck(ok,sep,hadFocus,'edit')},job);return}" +
    // 自适应重试：输入框尚未挂载（React 首屏加载中）时先密后疏，最长 ~3s
    "if(n<10){n++;setTimeout(go,100)}else if(n<15){n++;setTimeout(go,400)}}go()}" +
    "var vaultRoot=null;" +
    "function normP(p){return p.replace(/\\\\/g,'/').replace(/\\/+/g,'/')}" +
    "function coll(p){var m=/^[A-Za-z]:/.exec(p),drive=m?m[0]:'',body=p.slice(drive.length),rooted=body.charAt(0)==='/',segs=[],i,parts=body.split('/');" +
    "for(i=0;i<parts.length;i++){var s=parts[i];if(s===''||s==='.')continue;if(s==='..'){if(segs.length)segs.pop()}else{segs.push(s)}}" +
    "return drive+(rooted?'/':'')+segs.join('/')}" +
    "function resolveTxt(text){var t=text.trim();if(!t||t.length>300||!vaultRoot)return null;" +
    "var r=normP(vaultRoot).replace(/\\/+$/,'');var abs=/^[A-Za-z]:/.test(t)||t.charAt(0)==='/'?normP(t):r+'/'+normP(t);var a=coll(abs);" +
    "var rl=r.toLowerCase(),al=a.toLowerCase();if(al===rl||al.indexOf(rl+'/')===0)return a;return null}" +
    "function isClickable(el){return el.tagName==='BUTTON'||el.tagName==='A'}" +
    "function labelPrefixed(t){return /^(read|edit|write|think|grep|pwsh|tool|search|diff|web|bash|python|node|run|open|show|copy|cat|mkdir|rm|mv|add|delete)\\b/i.test(t)}" +
    "function readable(p){return /\\.(md|markdown|txt|canvas|pdf|png|jpe?g|gif|svg|webp|bmp|ico|mp3|wav|ogg|oga|m4a|flac|opus|aac|mp4|webm|mov|mkv|avi|m4v|ogv|3gp|ts|js|jsx|tsx|mjs|cjs|json|css|scss|less|html|htm|xml|yaml|yml|csv|log|mdx|py|sh|bat|ps1)$/i.test(p)}" +
    "function pathOf(el){var t=el.getAttribute?el.getAttribute('title'):null;if(t&&/[\\\\/]/.test(t))return t;return (el.textContent||'').trim()}" +
    // v2.9.6：DSH 的「改动文件卡片」把文件路径只放在 aria-describedby 指向的隐藏说明里
    //（可见文本是「已编辑 <文件名> +288 -0」，旧版只认 title 与 textContent）——于是点击不被桥接
    // 接管，反而打开 DSH 自己的「第 N 轮改动」审查侧栏。下面三个取路径函数补齐「data-*」与
    //「aria-describedby 隐藏说明」两处来源（aria-label 里同名路径属冗余，不去解析以免误伤前缀文案）。
    "function attrPath(el,k){try{var v=el.getAttribute?el.getAttribute(k):null;return typeof v==='string'&&v.length>2&&v.length<300&&/[\\\\/]/.test(v)?v:''}catch(_){return ''}}" +
    "function describedPath(el){try{var ids=el.getAttribute?el.getAttribute('aria-describedby'):'';if(!ids)return '';var parts=ids.split(/\\s+/);for(var i=0;i<parts.length;i++){var n=document.getElementById?document.getElementById(parts[i]):null;if(!n)continue;var t=String(n.textContent||'').trim();if(t.length>2&&t.length<300&&/[\\\\/]/.test(t))return t}}catch(_){}return ''}" +
    "function clickPaths(el){var out=[pathOf(el)];var keys=['data-review-file','data-file-path','data-path'];for(var i=0;i<keys.length;i++){var v=attrPath(el,keys[i]);if(v!=='')out.push(v)}var d=describedPath(el);if(d!=='')out.push(d);var rv=reviewFilePath(el);if(rv!=='')out.push(rv);return out}" +
    // v2.9.6：「第 N 轮改动」审查栏的「在侧边栏打开」按钮只有 basename（无路径元数据），
    // 目标文件记在所在审查栏的 `[data-review-file]` 上（当前选中文件），据此反查。
    "function reviewFilePath(el){try{if(!el.getAttribute||el.getAttribute('data-review-tool')!=='open-file')return '';var box=el.closest?el.closest('[data-changes-review]'):null;if(!box)return '';var s=box.querySelector('[data-review-file]');return s?(s.getAttribute('data-review-file')||''):''}catch(_){}return ''}" +
    "function clickPath(el){var c=clickPaths(el);for(var i=0;i<c.length;i++){var txt=c[i];" +
    "if(txt.length<3||txt.length>300||!/[\\\\/]/.test(txt)||labelPrefixed(txt))continue;" +
    // v2.5.0：**先解析成功再拦截**——旧版先 preventDefault 再判断，导致 [[路径|别名]] 这类
    // "含斜杠但解析不出可读文件"的文本被吞掉点击（点了没反应、也不冒泡）。
    "var r=resolveTxt(txt);if(r&&readable(r))return r}return null}" +
    "document.addEventListener('click',function(e){if(!vaultRoot)return;var el=e.target;" +
    "while(el&&el!==document.body){if(isClickable(el)){" +
    // v2.9.6：`aria-haspopup`＝按钮自己负责开菜单/弹层（如审查栏的文件下拉，title 恰好是文件路径）。
    // 这类控件交给 DSH 原生行为，否则下拉打不开、等于把审查栏的文件切换弄死。
    "if(el.getAttribute&&el.getAttribute('aria-haspopup'))return;var r=clickPath(el);" +
    "if(r){e.preventDefault();e.stopPropagation();try{window.parent.postMessage({type:'dsh-open-in-obsidian',path:r},'*')}catch(_){}return}}" +
    "el=el.parentElement}},true);" +
    // v2.5.3：焦点进入输入框时回报父页（插件据此把"待写入的隐式行"补上）。
    // 这是"不抢焦点"的结构性做法：只在焦点**本来就在输入框里**时才写入，用户在笔记侧时一个字都不动。
    "document.addEventListener('focusin',function(e){try{var t=e.target;if(!t)return;" +
    "var isC=(t.tagName==='TEXTAREA')||(t.tagName==='INPUT')||!!t.isContentEditable;" +
    "if(!isC&&t.closest){isC=!!t.closest('[contenteditable=\"true\"]')}" +
    "if(isC){try{window.parent.postMessage({type:'dsh-composer-focus'},'*')}catch(_){}}}catch(_){}},true);" +
    // ---- v2.5.0：对话消息里的 [[wikilink]] 注解 + 点击跳转 ----
    // 渲染：把消息文本节点里的 [[目标]]/[[目标|别名]] 包成 <a class="dsh-wikilink" data-wikilink="目标">别名</a>，
    // 样式对齐 Obsidian 内链（样式注入到本页，插件 styles.css 不作用于 iframe 内文档）。
    // 只在"新增节点/文本变化"上增量注解（不全量扫描 body），避免大会话下反复遍历。
    "var WIKILINK_RE=/" + WIKILINK_SOURCE + "/g;" +
    "function wlStyle(){try{if(document.getElementById('dsh-wl-css'))return;var st=document.createElement('style');st.id='dsh-wl-css';" +
    "st.textContent='.dsh-wikilink{color:var(--link-color,var(--text-accent,#7b6cd9));text-decoration:underline;text-underline-offset:2px;cursor:pointer}'+'.dsh-wikilink:hover{opacity:.85}';" +
    "document.head.appendChild(st)}catch(_){}}" +
    "function wlSkip(el){for(var n=el;n&&n!==document.body;n=n.parentElement){var t=(n.tagName||'').toLowerCase();" +
    "if(t==='code'||t==='pre'||t==='script'||t==='style'||t==='textarea'||t==='input')return true;" +
    "if(n.isContentEditable)return true;if(n.classList&&n.classList.contains('dsh-wikilink'))return true}return false}" +
    "function wlReplace(node){try{var s=node.nodeValue;WIKILINK_RE.lastIndex=0;var frag=document.createDocumentFragment(),last=0,m;" +
    "while((m=WIKILINK_RE.exec(s))){if(m.index>last)frag.appendChild(document.createTextNode(s.slice(last,m.index)));" +
    "var a=document.createElement('a');a.className='dsh-wikilink';a.setAttribute('data-wikilink',m[1]);a.setAttribute('title',m[1]);" +
    "a.textContent=(m[2]&&m[2].trim())||m[1];frag.appendChild(a);last=m.index+m[0].length}" +
    "if(last===0)return;if(last<s.length)frag.appendChild(document.createTextNode(s.slice(last)));node.parentNode.replaceChild(frag,node)}catch(_){}}" +
    "function wlAnnotate(root){try{if(!root||wlSkip(root))return;var walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null);var batch=[],n;" +
    "while((n=walker.nextNode())){var s=n.nodeValue;if(!s||s.indexOf('[[')<0||s.length>2000)continue;if(wlSkip(n.parentNode))continue;" +
    "WIKILINK_RE.lastIndex=0;if(!WIKILINK_RE.test(s))continue;batch.push(n)}" +
    "for(var i=0;i<batch.length;i++)wlReplace(batch[i])}catch(_){}}" +
    "document.addEventListener('click',function(e){var el=e.target;" +
    "while(el&&el!==document.body){if(el.classList&&el.classList.contains('dsh-wikilink')){e.preventDefault();e.stopPropagation();" +
    "var t=el.getAttribute('data-wikilink')||'';if(t!==''){try{window.parent.postMessage({type:'dsh-wikilink',target:t},'*')}catch(_){}}return}el=el.parentElement}},true);" +
    // v2.8.7：双链注解改**批量合并**。旧版每命中一个变更节点就立刻遍历其父节点（文本节点循环 + 全局正则），
    // 而观测范围是整个 body 的 subtree——流式输出时等于「每个 token 一次扫描」，长会话下明显拖帧。
    // 现在同一节点去重、150ms 合并一批，并跳过已被移除的节点。
    "var wlDirty=[],wlTimer=null;" +
    "function wlMark(n){if(!n)return;if(wlDirty.indexOf(n)<0)wlDirty.push(n);if(wlTimer!==null)return;" +
    "wlTimer=setTimeout(function(){wlTimer=null;var list=wlDirty.slice(0);wlDirty.length=0;" +
    "for(var k=0;k<list.length;k++){try{if(list[k].isConnected!==false)wlAnnotate(list[k])}catch(_){}}},150)}" +
    "function wlStart(){try{wlStyle();wlAnnotate(document.body);var obs=new MutationObserver(function(recs){try{for(var i=0;i<recs.length;i++){var rc=recs[i];" +
    "if(rc.type==='characterData'){wlMark(rc.target&&rc.target.parentNode);continue}" +
    "for(var j=0;j<rc.addedNodes.length;j++){var nd=rc.addedNodes[j];if(!nd)continue;" +
    "if(nd.nodeType===1)wlMark(nd);else if(nd.nodeType===3)wlMark(nd.parentNode)}}}catch(_){}});" +
    "obs.observe(document.body,{childList:true,subtree:true,characterData:true})}catch(_){}}" +
    "if(document.body)wlStart();else document.addEventListener('DOMContentLoaded',wlStart);" +
    "window.addEventListener('message',function(e){if(e.source!==window.parent)return;var d=e.data;if(!d)return;" +
    "if(d.type==='dsh-fill-draft'&&typeof d.text==='string'){fill(d.text);return}" +
    "if(d.type==='dsh-bridge-ping'){try{window.parent.postMessage({type:'dsh-bridge-ready'},'*')}catch(_){};return}" +
    "if(d.type==='dsh-open-cfg'&&typeof d.vaultRoot==='string'){vaultRoot=d.vaultRoot;return}" +
    "if(d.type==='dsh-kbd-cfg'&&d.keys&&d.keys.length!==undefined){kbdKeys=d.keys;" +
    "logKbd('kbd-cfg received: '+kbdList());return}});" +
    // 快捷键透传：捕获配置的 Obsidian 全局快捷键（Ctrl+O/P/, 等），阻止 iframe 吞键并转发给插件
    "var kbdKeys=[];" +
    "function kbdMatch(e,k){if(!k||!e)return false;var wantC=k.indexOf('ctrl')>=0,wantM=k.indexOf('meta')>=0,wantA=k.indexOf('alt')>=0;" +
    "if(wantC!==e.ctrlKey||wantM!==e.metaKey||wantA!==e.altKey)return false;" +
    "var key=(e.key||'').toLowerCase();if(k.indexOf('+')>=0){var ch=k.slice(k.lastIndexOf('+')+1).toLowerCase();return key===ch}return key===k.toLowerCase()}" +
    // v2.5.1 ④：请求配置加 5s 节流（旧版每次 keydown 都发，配置未到达时刷屏）
    "function requestKbd(){var t=Date.now();if(t-(window.__dshKbdReqAt||0)<5000)return;window.__dshKbdReqAt=t;" +
    "try{window.parent.postMessage({type:'dsh-kbd-request'},'*')}catch(_){}}" +
    "function logKbd(m){try{console.log('[dsh-bridge]',m)}catch(_){}}" +
    "function kbdList(){var s='';for(var i=0;i<kbdKeys.length;i++){s+=kbdKeys[i]+' '}return s}" +
    // v2.5.1 ④：编辑键一律留在 DSH 内部（旧版把 Ctrl+Z/A/C/V、Backspace 等也 preventDefault 转发给 Obsidian，
    // 导致 DSH 的撤销/选择/删除全部失效、字符跑到 Obsidian 笔记里）
    "function editKey(e){var k=(e.key||'').toLowerCase();" +
    "if(k==='backspace'||k==='delete'||k==='enter'||k==='tab'||k==='escape')return true;" +
    "if(k.indexOf('arrow')===0||k==='home'||k==='end'||k==='pageup'||k==='pagedown')return true;" +
    "if(!e.ctrlKey&&!e.metaKey)return false;" +
    "return k==='z'||k==='y'||k==='a'||k==='c'||k==='v'||k==='x'||k==='insert'}" +
    // v2.8.7：不在每次按键上打日志（旧版每键 1–2 条 console.log 还要 kbdList() 现拼字符串，
    // 打字快时既刷满控制台又占输入路径）；只在安装、命中透传、配置未下发（requestKbd 自带 5s 节流）时留痕。
    "logKbd('keydown listener installed, kbdKeys='+kbdKeys.length+': '+kbdList());" +
    "document.addEventListener('keydown',function(e){" +
    "if(editKey(e)){return}" +
    "if(!kbdKeys.length){requestKbd();return}" +
    "for(var i=0;i<kbdKeys.length;i++){if(kbdMatch(e,kbdKeys[i])){e.preventDefault();e.stopPropagation();" +
    "logKbd('MATCH '+kbdKeys[i]+' -> post');" +
    "try{window.parent.postMessage({type:'dsh-kbd-shortcut',key:kbdKeys[i]},'*')}catch(_){}return}}},true);" +
    "try{window.parent.postMessage({type:'dsh-bridge-ready'},'*')}catch(_){}" +
    // v2.4.4：界面健康上报——"白屏"时父页需要重刷。桥接脚本与 SPA 同文档，可直接量正文长度；
    // 同时真实打一次 /api（带凭证）汇报状态：白屏常是"SPA 起来后连接失败"，正文长度未必为空，
    // 故 API 状态是更可靠的判据（也用于诊断日志）。
    // v2.8.7：界面健康上报改**条件化 + 自适应节奏**。
    // 旧版无条件每 2.5s 做三件事：读 `document.body.textContent`（在长会话里要合成整棵树的文本，
    // 真机实测过 279 万字的 DOM）、postMessage、打一次 `/api/session/list`（大 RPC）。
    // 现在：①首屏 120s（48 拍 ×2.5s，对齐宿主的白屏自愈窗口）与疑似白屏（len<20，宿主需要连续
    // 样本才能判"持续 ≥3s"）保持 2.5s；②健康稳态降到 15s 一拍；③只在"跨阈值/长度显著变化/api
    // 状态变化"时才真的 postMessage，稳态几乎零噪声。探测能力不变，噪声与开销按数量级下降。
    "try{var uiApi=null;var apiProbe=function(){try{if(!ET)return;" +
    "fetch('/api/session/list',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+ET}," +
    "body:JSON.stringify({type:'client-request',rpcId:'h'+Date.now(),method:'session/list',payload:{args:{_request:{}}}})})" +
    ".then(function(r){uiApi=r.status}).catch(function(){uiApi=-1})}catch(_){uiApi=-2}};" +
    "var uiLastLen=-1,uiLastApi=0,uiTickN=0;" +
    "var uiTick=function(){uiTickN++;var len=0;" +
    "try{var b=document.body;len=(b&&b.textContent)?b.textContent.length:0}catch(_){}" +
    "apiProbe();" +
    "var need=uiTickN<=48||len<20||Math.abs(len-uiLastLen)>=2048||uiApi!==uiLastApi;" +
    "if(need){uiLastLen=len;uiLastApi=uiApi;try{window.parent.postMessage({type:'dsh-ui-state',len:len,api:uiApi},'*')}catch(_){}}" +
    "uiSchedule(len<20||uiTickN<=48?2500:15000)};" +
    "var uiTimer=null;function uiSchedule(ms){if(uiTimer!==null)clearTimeout(uiTimer);uiTimer=setTimeout(uiTick,ms)};" +
    "apiProbe();uiTick()}catch(_){}" +
    "})()"
}

/**
 * 桥接插件本体（cordis 插件：注册 index.html 注入 + agent/pre-step 编辑指令注入）。
 * `stateDir`：v3.3.0 运行时状态目录（%TEMP%，按 DSH_HOME+profile 哈希）；嵌入生成源码，
 * 宿主半据此读写 active-file/bridge-live/ledger/log，不再写到已安装包目录。
 */
export function bridgePluginSource(stateDir: string = ''): string {
  // 脚本内嵌进单引号字符串，必须转义反斜杠与单引号
  const escaped = bridgeScriptSource().replaceAll('\\', '\\\\').replaceAll("'", "\\'")
  return [
    "// DeepSeek Harness Obsidian bridge — user patch-layer plugin (installed by the dsh-harness Obsidian plugin).",
    "// Registers an index.html transform that injects a postMessage bridge into the served Web GUI,",
    "// so the Obsidian plugin can fill the composer draft with selected text. Zero DSH source changes.",
    "// Also registers an agent/pre-step hook: when the newest user message carries a BRIDGES implicit",
    "// line, it injects a deterministic edit instruction (model reads the region, presents the result,",
    "// asks for consent, then writes with fs edit). The instruction itself never appears in the chat UI.",
    "// v2.3.2 embedder-auth adapter (interim ③b): for DSH >=0.1.2 browser-session auth whose Strict cookie",
    "// is structurally unusable inside cross-site iframes. Adds an extra accepted credential WITHOUT touching",
    "// defaults: index GET /?token=<T>&ob=1 -> 200 (no ob -> original 303 cookie flow, real browsers intact);",
    "// /api 401 verdict overridden by matching Bearer header or query token (403 fence verdicts untouched).",
    "// v2.9.5: DSH 0.2.2 serves the static fallback through the Fetch API, so authorizeIndex receives a Fetch",
    "// Request whose req.url is ABSOLUTE (http://host:port/?token=…&ob=1). The old segment-before-'?' compare",
    "// never matched '/' for such URLs, silently disabling the ob=1 fast path (303 + SameSite=Strict cookie ->",
    "// iframe 401 'dsh web authentication required'). Path name is now resolved with WHATWG URL, relative or absolute.",
    "// v2.8.12: DSH 0.2.1-rc.2 routes /api and WS upgrades through connection.admit() directly (no longer",
    "// requestRejection), so the same credential is accepted by wrapping admit() too. Feature-detected:",
    "// service/method absent (older DSH) or signature moved (newer refactor) -> inert fallback.",
    "// v2.4.4 inject-once: delivers the edit instruction through the DSH-native one-shot inbox",
    "// (agent.inbox.prepend('next-step', msg)) instead of appending a fresh persisted user/message on every",
    "// step, with a compaction-proof local ledger + session cap (see inject-ledger.json / inject-log.jsonl).",
    "import { createHash } from 'node:crypto'",
    "import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'",
    "import { dirname, join } from 'node:path'",
    "import { fileURLToPath } from 'node:url'",
    "export const name = 'dsh-obsidian-bridge'",
    `const BRIDGE_EMBEDDED_STATE_DIR = ${JSON.stringify(stateDir)}`,
    '',
    `const BRIDGE = '${escaped}'`,
    '',
    'const EMBED_TOKEN_QUERY = \'token\'',
    "const EMBED_MARKER_QUERY = 'ob'",
    'function embedHeader(req, name) {',
    '  try {',
    '    const h = req && req.headers',
    '    if (!h) return \'\'',
    "    if (typeof h.get === 'function') return h.get(name) || ''",
    "    return h[name] || h[name.toLowerCase()] || ''",
    '  } catch { return \'\' }',
    '}',
    'function embedParams(req) {',
    '  try {',
    "    const u = String((req && req.url) || '')",
    "    const qi = u.indexOf('?')",
    '    if (qi < 0) return new URLSearchParams()',
    '    return new URLSearchParams(u.slice(qi + 1))',
    '  } catch { return null }',
    '}',
    'function embedTokenOf(conn) {',
    '  try {',
    "    return new URL(conn.authenticatedUrl('http://127.0.0.1/')).searchParams.get(EMBED_TOKEN_QUERY) || ''",
    '  } catch { return \'\' }',
    '}',
    // 2026-12-14（DSH 0.3.0 适配）：0.3.0 把准入从 connection 实例搬到了 webserver 事件上——
    // `webserver/authorize`（bail）由 connection 注册浏览器信任栅栏（Host / sec-fetch-site / Origin
    // 三道闸，凭据合法也拦），`webserver/request`（waterfall）由 token 插件完成 `/?token=` → 303 +
    // `SameSite=Strict` cookie 的交换。桥接因此只能在**事件层**插队：`{prepend:true}` 走 unshift，
    // 排在上述两条监听器之前。0.3.0 的 connection 上面已经没有 authenticatedUrl / requestRejection /
    // authorizeIndex（`admit()` 仍在，但 `/api` 不再经它，且栅栏在 authorize 事件里先返回 deny），
    // 旧的三包裹无从下手，故新增本组函数；旧分支一字未改。
    'function embedPathOf(req) {',
    '  try {',
    '    const u = req && req.url',
    // 0.3.0 的 `webserver/authorize` 传进来的是 WebAuthRequest（url 是 URL 对象），
    // `webserver/request` 传的是 node:http 的 IncomingMessage（url 是相对路径串），两种都认。
    "    if (u && typeof u.pathname === 'string') return u.pathname",
    "    return new URL(String(u || ''), 'http://dsh.invalid').pathname",
    "  } catch { return '' }",
    '}',
    // 取 token：0.3.0 删了 `conn.authenticatedUrl()`。改向官方收集器要——token 插件自己就在
    // `webserver/entry-url` 上 push 一条带 `?token=` 的登录链接
    // （dsh-host-authentication-token/src/index.ts:200-202），event 为 emit 模式、中途不做隔离过滤，
    // 因此这里 emit 一次即可拿到与本进程一致的 token。
    'function embedTokenV3(httpCtx, baseUrl) {',
    '  try {',
    "    if (!httpCtx || typeof httpCtx.emit !== 'function' || !httpCtx.webServer) return ''",
    "    let base = String(baseUrl || '')",
    "    if (!base && typeof httpCtx.webServer.getOrigin === 'function') {",
    "      try { base = httpCtx.webServer.getOrigin() } catch (_) { return '' }",
    '    }',
    "    if (!base) return ''",
    '    const entries = []',
    "    httpCtx.emit('webserver/entry-url', base, entries)",
    '    for (let i = 0; i < entries.length; i++) {',
    "      const url = String((entries[i] && entries[i].url) || '')",
    '      if (!url) continue',
    "      const token = new URL(url).searchParams.get(EMBED_TOKEN_QUERY) || ''",
    '      if (token) return token',
    '    }',
    '  } catch (_) {}',
    "  return ''",
    '}',
    // 凭据判据（全部与本次进程 token 全等比较；不命中一律 false，让原判生效）：
    //  ① `Authorization: Bearer <本次 token>` 全等（桥接脚本给 fetch/XHR/Worker 追加的形态）；
    //  ② `ob=1` 且 query token 与本次 token 全等（嵌入面板的 index 地址形态）；
    //  ③ 仅 upgrade 传输（WebSocket 握手）接受裸 query token：浏览器 WebSocket API 不能设置
    //     Authorization 头，桥接脚本只能给 ws URL 追 `?token=`；HTTP API 的裸 query token 仍不放行。
    // 命中凭据只是「可以放行」的必要条件，还必须过 Host 闸（见 embedHostAccepted）。
    'function embedCredentialMatch(req, token) {',
    '  try {',
    "    if (embedHeader(req, 'authorization') === 'Bearer ' + token) return true",
    '    const sp = embedParams(req)',
    '    if (!sp || sp.get(EMBED_TOKEN_QUERY) !== token) return false',
    "    if (sp.get(EMBED_MARKER_QUERY) === '1') return true",
    "    if (req && req.transport === 'upgrade') return true",
    '  } catch (_) {}',
    '  return false',
    '}',
    // 把 Node/WHATWG 两种 headers 统一成可改写的普通对象（小写键）；失败返回 null（按不通过处理）。
    'function embedHeaderPairs(headers) {',
    '  const out = {}',
    '  try {',
    '    if (!headers) return out',
    "    if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {",
    '      headers.forEach((value, name) => { out[String(name).toLowerCase()] = String(value) })',
    '      return out',
    '    }',
    '    const keys = Object.keys(headers)',
    '    for (let i = 0; i < keys.length; i++) {',
    '      const value = headers[keys[i]]',
    '      if (value === undefined) continue',
    "      out[String(keys[i]).toLowerCase()] = Array.isArray(value) ? value.map(String) : String(value)",
    '    }',
    '    return out',
    '  } catch (_) { return null }',
    '}',
    // 绝对 URL：0.3.0 的 Webserver 把 authorize/request 的 target 归一成相对路径（`http://x/...`）或
    // URL 对象；统一成字符串交给 connection.admit()。Host 闸只读 headers，带上它只为契约完整。
    'function embedAbsUrl(req) {',
    '  try {',
    '    const u = req && req.url',
    "    if (u && typeof u.href === 'string') return u.href",
    "    return new URL(String(u || '/'), 'http://dsh.invalid').href",
    "  } catch (_) { return 'http://dsh.invalid/' }",
    '}',
    // 0.3.0 的浏览器信任栅栏（dsh-client-connection/src/api-request-trust.ts）有三道闸：
    // ① Host 必须是 loopback / 监听绑定地址 / trustedHosts（DNS rebinding 防线）；
    // ② Sec-Fetch-Site: cross-site 拒绝；③ Origin 必须是同一 http(s) authority。
    // 嵌入面板是**跨站** iframe（app://obsidian.md）：首屏导航本就带 cross-site，iframe 内 API/WS
    // 也可能带跨站标记（沙盒 iframe / 未来宿主形态），故凭据路径不能要求 ②③ 成立——否则等于把
    // 0.2.x 的嵌入能力拿掉（验收 A4：Bearer 在跨站头下也要 200）。但 ① 必须保留：伪造 Host 即使
    // 带合法 token 也必须是 403（0.2.x 的 admit 包裹只在原判 401 时放行，403 原样返回，同一底线）。
    // 做法：拿掉浏览器标记与凭据头后调一次 connection.admit()——Host 闸由上游权威判据执行
    // （含 trustedHosts / 绑定地址，这份配置桥接自己拿不到）；cookie/authorization 也拿掉，
    // 避免只做 Host 校验时触发认证副作用（不创建/续期 Login Peer）。只有 rejection===403 判 Host
    // 不可信；401/503/peer 都说明 Host 已通过（401 只是因为我们拿掉了凭据）。
    'function embedHostAccepted(req, conn) {',
    '  try {',
    "    if (!conn || typeof conn.admit !== 'function') return false",
    '    if (conn.disposed === true) return false',
    '    const headers = embedHeaderPairs(req && req.headers)',
    '    if (!headers) return false',
    '    delete headers.origin',
    "    delete headers['sec-fetch-site']",
    '    delete headers.cookie',
    '    delete headers.authorization',
    '    const admission = conn.admit({ headers: headers, method: req && req.method, url: embedAbsUrl(req) })',
    '    if (!admission) return false',
    "    if ('rejection' in admission) return admission.rejection !== 403",
    '    return true',
    '  } catch (_) { return false }',
    '}',
    'function embedPatchAuth(conn, token) {',
    '  const proto = Object.getPrototypeOf(conn)',
    '  if (!proto || proto.__dshEmbedPatched) return',
    '  const origRejection = typeof conn.requestRejection === \'function\' ? proto.requestRejection : null',
    '  const origAdmit = typeof conn.admit === \'function\' ? proto.admit : null',
    '  const origIndex = typeof conn.authorizeIndex === \'function\' ? proto.authorizeIndex : null',
    '  if (!origRejection && !origAdmit && !origIndex) return',
    '  proto.__dshEmbedPatched = true',
    '  if (origRejection) {',
    '    proto.requestRejection = function (req) {',
    '      const verdict = origRejection.call(this, req)',
    '      if (verdict !== 401) return verdict',
    '      try {',
    "        if (embedHeader(req, 'authorization') === 'Bearer ' + token) return undefined",
    '        const sp = embedParams(req)',
    "        if (sp && sp.get(EMBED_TOKEN_QUERY) === token) return undefined",
    '      } catch {}',
    '      return verdict',
    '    }',
    '  }',
    '  // 0.2.1-rc.2 起 /api 与 WS 升级直接走 admit()（不再经 requestRejection）——只包 requestRejection',
    '  // 会让嵌入模式（ob=1 直发 index、没有 cookie）下所有 /api 与升级一律 401：聊天列表/工作区/插件管理器',
    '  // 与 apply 期调用 remote 的客户端条目（如 cot-translation）一起 failed，前端只剩 web boot 覆盖层。',
    '  // 故按同一凭据再包 admit：只在原判定 401 且未 disposed 时放行；fence 403 与 disposed 401 原样返回；',
    '  // 放行结果 { peer: this.browserPeer } 与官方 cookie 路径同权（admitConnection 对无 peer 记录者释放即空操作）。',
    '  if (origAdmit) {',
    '    proto.admit = function (req) {',
    '      const admission = origAdmit.call(this, req)',
    '      if (!admission || admission.rejection !== 401) return admission',
    '      try {',
    '        if (this.disposed === true) return admission',
    "        if (embedHeader(req, 'authorization') === 'Bearer ' + token) return { peer: this.browserPeer }",
    '        const sp = embedParams(req)',
    '        if (sp && sp.get(EMBED_TOKEN_QUERY) === token) return { peer: this.browserPeer }',
    '      } catch {}',
    '      return admission',
    '    }',
    '  }',
    '  if (origIndex) {',
    '    proto.authorizeIndex = function (req, res) {',
    '      try {',
    '        if (req && req.method === \'GET\') {',
    // v2.9.5（DSH 0.2.2 回归）：0.2.2 起静态兜底改走 Fetch API——`serveStatic(request, …)` 把
    // Fetch 的 `Request` 交给 `connection.authorizeIndex(r, self)`，`req.url` 因此是**绝对 URL**
    // （`http://127.0.0.1:3080/?token=…&ob=1`）。旧写法「砍掉 ? 后与 '/' 比较」在绝对 URL 下得到
    // `http://127.0.0.1:3080/`，条件恒假 ⇒ ob=1 直发 index 的快速通道失效 ⇒ 退回 303+Set-Cookie
    // （SameSite=Strict），而 Obsidian iframe 是跨站上下文（app://obsidian.md）不发送该 cookie ⇒
    // 401「dsh web authentication required; reopen the URL printed by dsh web.」。
    // 用 WHATWG URL 取 pathname：相对（旧版 node:http 形态）与绝对（0.2.2 Fetch 形态）同时成立。
    '          let pathOnly = \'\'',
    "          try { pathOnly = new URL(String(req.url || ''), 'http://dsh.invalid').pathname } catch (_) {}",
    "          if (pathOnly === '/' || pathOnly === '') {",
    '            const sp = embedParams(req)',
    "            if (sp && sp.get(EMBED_MARKER_QUERY) === '1' && sp.get(EMBED_TOKEN_QUERY) === token) return true",
    '          }',
    '        }',
    '      } catch {}',
    '      return origIndex.call(this, req, res)',
    '    }',
    '  }',
    '}',
    /**
     * 2026-12-14（DSH 0.3.0-rc.1）：事件级嵌入适配器，只在新版分支被调用。
     *
     * 两条 prepend 监听器各管一段：
     *  · `webserver/authorize`（bail）——凭据全等且 Host 闸通过时返回 `{kind:'allow', peer: conn.browserPeer}`。
     *    这条事件同时服务 `/api` 的 HTTP 请求与 WebSocket 升级（dsh-host-webserver:635 / :719），
     *    一次覆盖两条通道，等价于 0.2.x 里包 `admit()` 的效果。Host 闸用上游 `conn.admit()`
     *    去掉浏览器标记与凭据后判一次，伪造 Host 仍落回 403；匿名路由不插队。
     *  · `webserver/request`（waterfall）——`GET|HEAD` + `/` + `ob=1` + token 全等时，用
     *    `webServer.readResource(Fetch Request, peer)` 直接取渲染结果写回，绕开"303 + SameSite=Strict
     *    cookie"那条在跨站 iframe 里天生不可用的路径。
     *
     * 为什么必须 `prepend`：`ctx.bail` / `ctx.waterfall` 都按注册顺序取第一个决定/第一个消费者，
     * connection 的栅栏与 token 插件的 303 都比桥接早注册，不加 prepend 永远轮不到。
     */
    'function embedPatchAuthV3(conn, token, httpCtx) {',
    // 幂等靠这里自己的标记：0.3.0 没有可包裹的原型方法，`__dshEmbedPatched` 那套在 V3 上用不上
    '  if (embedAuthV3Done) return false',
    '  const peer = conn && conn.browserPeer',
    '  const server = httpCtx && httpCtx.webServer',
    "  if (!peer || !server || typeof httpCtx.on !== 'function') return false",
    // Host 闸依赖 connection.admit()（0.3.0 仍在）；缺失就宁可 idle，也不做无 Host 校验的放行。
    "  if (typeof conn.admit !== 'function') return false",
    "  if (typeof server.readResource !== 'function' || typeof server.getOrigin !== 'function') return false",
    '  embedAuthV3Done = true',
    // 2026-12-24（v3.4.2）：事件层只覆盖 DSH 自己经 webserver 准入的 /api 与 WS 升级。
    // 插件若在自定义路由里直接调用 connection.admit()（如 dsh-market 的每路由 refuseUnadmitted 闸），
    // 不经过 webserver/authorize，拿不到上面的 allow，会按「无登录 Cookie」判 401。
    // 与 0.2.x 旧分支同法补包一次 conn.admit 原型方法：仅原判 401（Host 栅栏已通过）且未 disposed、
    // 凭据与本次 token 全等时返回同一 browserPeer；403 栅栏、503、正常 peer、无/错凭据原样返回。
    // embedHostAccepted 也会调 conn.admit（已去掉凭据）：对可信 Host 原判 401 → 不命中 → 仍返 401，
    // 对非法 Host 原判 403 → 不覆盖，因此 Host 闸与防伪造语义不变。
    '  try {',
    '    const proto = Object.getPrototypeOf(conn)',
    "    if (proto && !proto.__dshEmbedAdmitPatched && typeof proto.admit === 'function') {",
    '      proto.__dshEmbedAdmitPatched = true',
    '      const origAdmitV3 = proto.admit',
    '      proto.admit = function (req) {',
    '        const admission = origAdmitV3.call(this, req)',
    '        if (!admission || admission.rejection !== 401) return admission',
    '        try {',
    '          if (this.disposed === true) return admission',
    '          if (embedCredentialMatch(req, token)) return { peer: this.browserPeer || peer }',
    '        } catch (_) {}',
    '        return admission',
    '      }',
    '    }',
    '  } catch (_) {}',
    '  httpCtx.on(\'webserver/authorize\', (request, policy) => {',
    '    try {',
    // 匿名路由（/connect、静态资源等）由上游自己的匿名判定处理：桥接不插队，也不放宽 fence。
    "      if (policy === 'anonymous') return undefined",
    '      if (!embedCredentialMatch(request, token)) return undefined',
    // Host 闸必须保留：伪造 Host + 合法 token 仍落回上游 403（见 embedHostAccepted）。
    '      if (!embedHostAccepted(request, conn)) return undefined',
    '      return { kind: \'allow\', peer: peer }',
    '    } catch (_) {}',
    // 返回 undefined 而不是 deny：非嵌入请求必须落回 connection 的原判（仍是 401/403），
    // connection 的浏览器信任栅栏一行不放宽。
    '    return undefined',
    '  }, { prepend: true })',
    '  httpCtx.on(\'webserver/request\', async (request, response, next) => {',
    '    try {',
    "      if (!request || (request.method !== 'GET' && request.method !== 'HEAD')) return next()",
    "      if (embedPathOf(request) !== '/') return next()",
    '      if (!embedCredentialMatch(request, token)) return next()',
    // 直发 index 同样先过 Host 闸（Host 不合法就交回上游，让 token 交换/围栏按原样处理）。
    '      if (!embedHostAccepted(request, conn)) return next()',
    '      if (peer && peer.signal && peer.signal.aborted) return next()',
    '      const headers = new Headers()',
    '      const raw = (request && request.headers) || {}',
    '      for (const name of Object.keys(raw)) {',
    '        const value = raw[name]',
    '        for (const item of Array.isArray(value) ? value : [value]) {',
    '          if (item !== undefined) headers.append(name, String(item))',
    '        }',
    '      }',
    "      const target = new URL(String(request.url || '/'), server.getOrigin())",
    '      const rendered = await server.readResource(new Request(target, { method: request.method, headers: headers }), peer)',
    '      const out = {}',
    '      rendered.headers.forEach((value, name) => { out[name] = value })',
    '      if (request.method === \'HEAD\') {',
    '        response.writeHead(rendered.status, out)',
    '        response.end()',
    '        return',
    '      }',
    '      const body = Buffer.from(await rendered.arrayBuffer())',
    '      response.writeHead(rendered.status, out)',
    '      response.end(body)',
    '      return',
    '    } catch (err) {',
    // 直发失败不能把请求挂在这里：未发头就交回后继（303 / cookie 流程/401 页面仍可走），
    // 已发头则只能断开（半截响应无法回收）。
    '      try {',
    '        if (!response.headersSent) return next()',
    '      } catch (_) {}',
    '      try { response.destroy() } catch (_) {}',
    '    }',
    '  }, { prepend: true })',
    '  return true',
    '}',
    'let embedDone = false',
    // 旧 0.2.x 分支是否已接管（一旦认出 authenticatedUrl 就为真，V3 不得再抢）
    'let embedLegacyActive = false',
    "let embedToken = ''",
    'let embedLogged = false',
    // V3 需要 connection（且必须在同时注入 connection.authentication 的作用域里拿，否则
    // conn.admit() 内部访问 this.authentication 会被 Cordis 的注入守卫拒绝）与 webServer
    // 两个注入到齐才能装；故先暂存，最后一个到齐时再激活。
    'let embedConn = null',
    'let embedHttpCtx = null',
    // 已定案（装上了，或已明确 idle 并打过日志）：0.3.0 上激活可能发生在 token 插件注册收集器之前，
    // 需要一次延后重试，故用独立标记而不是「首次尝试」标记
    'let embedV3Settled = false',
    'let embedAuthV3Done = false',
    'let embedEntryHooked = false',
    'let embedEntryBase = null',
    'function embedLog(msg) {',
    '  if (embedLogged) return',
    '  embedLogged = true',
    "  try { console.log('[dsh-obsidian-bridge] embed adapter:', msg) } catch (_) {}",
    '}',
    // 挂载期由 inject(['connection']) 调用：必须早于任何 index 请求（认证开启时 401/303 会先于
    // tapIndex 短路，包裹若放在 tapIndex 回调里永远装不上——鸡生蛋问题）
    'function embedActivate(conn) {',
    '  if (embedDone) return',
    '  embedDone = true',
    '  try {',
    '    if (!conn || typeof conn.authenticatedUrl !== \'function\') {',
    // 2026-12-14：0.3.0 的 connection 不再提供 `authenticatedUrl()`（requestRejection /
    // authorizeIndex 同时搬进 token 插件内部），浏览器认证整体改由 webserver 事件承载，转交 V3。
    // V3 的 conn 必须来自 `ctx.inject(['connection', 'connection.authentication'], …)`：
    // 0.3.0-rc.2 实测，在只注入 connection 的作用域里调 conn.admit() 会抛
    // `cannot get property "connection.authentication" without inject`（Host 闸拿不到判据）。
    // 若连 admit 都没有（很老的 DSH），才按旧日志直接留痕。
    '      if (!conn || typeof conn.admit !== \'function\') embedLog(\'no browser-auth API (pre-0.1.2) — idle\')',
    '      return',
    '    }',
    '    embedLegacyActive = true',
    '    const token = embedTokenOf(conn)',
    "    if (!token) { embedLog('token parse empty'); return }",
    '    embedPatchAuth(conn, token)',
    "    embedLog('adapter active (token len ' + String(token.length) + ')')",
    '    embedToken = token',
    "  } catch (err) { embedLog('unexpected: ' + (err && err.message)) }",
    '}',
    // webServer 注入回调：先落 V3 激活（可能 connection 还没到，故 embedActivateV3 自身做双就绪判定），
    // 再做 tapIndex 注入——两者互不依赖，任一先到都不影响另一个。
    'function embedActivateHttp(httpCtx) {',
    '  embedHttpCtx = httpCtx || null',
    '  embedActivateV3()',
    '}',
    // V3 的 connection 注入回调（带 connection.authentication 作用域，见 apply 里第二个 inject）。
    'function embedActivateV3Conn(conn) {',
    '  if (embedLegacyActive) return',
    '  embedConn = conn || null',
    '  embedActivateV3()',
    '}',
    'function embedActivateV3(baseUrl) {',
    '  if (embedV3Settled || embedLegacyActive) return',
    '  const conn = embedConn',
    '  const httpCtx = embedHttpCtx',
    '  if (!conn || !httpCtx) return',
    '  try {',
    // 特性探测，不比较版本号：0.3.0 的特征是「webserver 事件 + readResource/getOrigin +
    // browserPeer + admit」齐备，而 authenticatedUrl/requestRejection/authorizeIndex 全无。
    // 上游后续小版本若再搬，这里会自然退回 idle，不会假装成已适配。
    '    const server = httpCtx.webServer',
    '    if (!server || typeof httpCtx.on !== \'function\'',
    "      || typeof server.readResource !== 'function' || typeof server.getOrigin !== 'function') {",
    "      embedLog('no browser-auth API (pre-0.1.2) — idle')",
    '      embedV3Settled = true',
    '      return',
    '    }',
    "    if (typeof conn.admit !== 'function' || !conn.browserPeer) {",
    "      embedLog('v3 adapter unavailable')",
    '      embedV3Settled = true',
    '      return',
    '    }',
    '    const token = embedTokenV3(httpCtx, baseUrl)',
    '    if (!token) {',
    // 2026-12-14 实测：本插件在 patch 层、比 web 组合先 apply，激活瞬间 token 插件还没在
    // `webserver/entry-url` 上注册收集器（实测 entries=0，而 getOrigin() 已可用），故这次取不到。
    // 启动末尾 CLI 会 emit 一次该事件来打印登录链接——那就是可用的就绪信号：收到后、本轮 emit
    // 的其它监听器（含 token 插件的）跑完，再自己 emit 一次即可取到 token。
    '      if (!baseUrl) { embedWaitEntryUrl(httpCtx); return }',
    "      embedLog('v3 token unavailable')",
    '      embedV3Settled = true',
    '      return',
    '    }',
    '    if (!embedPatchAuthV3(conn, token, httpCtx)) {',
    "      embedLog('v3 adapter unavailable')",
    '      embedV3Settled = true',
    '      return',
    '    }',
    '    embedToken = token',
    '    embedV3Settled = true',
    "    embedLog('v3 adapter active (token len ' + String(token.length) + ')')",
    "  } catch (err) { embedLog('unexpected: ' + (err && err.message)) }",
    '}',
    'function embedWaitEntryUrl(httpCtx) {',
    '  if (embedEntryHooked) return',
    '  embedEntryHooked = true',
    '  try {',
    "    httpCtx.on('webserver/entry-url', (baseUrl) => {",
    '      if (embedV3Settled) return',
    "      embedEntryBase = String(baseUrl || '')",
    '      queueMicrotask(() => {',
    '        if (embedV3Settled) return',
    '        embedActivateV3(embedEntryBase)',
    '      })',
    '    })',
    "  } catch (_) {}",
    '}',
    '',
    bridgeEditInjectSource(),
    '',
    bridgeActiveNoteSource(),
    '',
    'export function apply(ctx) {',
    "  try { console.log('[dsh-obsidian-bridge] apply called') } catch (_) {}",
    "  ctx.inject(['connection'], (actx) => {",
    '    try { embedActivate(actx.connection) } catch (_) {}',
    '  })',
    // 0.3.0 的 V3 分支：与 connection.authentication 同作用域注入，conn.admit() 的 Host 闸才拿得到
    // 认证服务（实测只注入 connection 时抛 `cannot get property "connection.authentication" without inject`）。
    // 旧版没有该服务时此回调不会触发，旧路径不受影响。
    "  ctx.inject(['connection', 'connection.authentication'], (actx) => {",
    '    try { embedActivateV3Conn(actx.connection) } catch (_) {}',
    '  })',
    "  ctx.inject(['webServer'], (httpCtx) => {",
    '    try { embedActivateHttp(httpCtx) } catch (_) {}',
    '    httpCtx.effect(',
    "      () => httpCtx.webServer.tapIndex((html) => {",
    "        const embedVar = embedToken ? '<script>window.__DSH_EMBED_TOKEN__=' + JSON.stringify(embedToken) + ';</script>' : ''",
    "        return html.replace('<head>', '<head>' + embedVar + '<script>' + BRIDGE + '</script>')",
    '      }),',
    "      'dsh-obsidian-bridge: index bridge',",
    '    )',
    '  })',
    '  try {',
    "    ctx.on('agent/pre-step', async ({ agent, messages }, next) => {",
    '      const decision = await next()',
    "      if (decision.kind === 'reject') return decision",
    '      const pending = agent && agent.inbox && Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep : []',
    '      const nodes = agent && agent.session && agent.session.surface && Array.isArray(agent.session.surface.nodes) ? agent.session.surface.nodes : []',
    "      const sessionKey = String((agent && agent.session && agent.session.id) || 'unknown')",
    '      // v3.3.0：仅当前 Obsidian 连接会话接收双链约定与 BRIDGES 编辑指令',
    '      if (!bridgeConnectedForSession(sessionKey)) return decision',
    '      const res = bridgeEditMaybeInject({ messages, pending, nodes, sessionKey })',
    '      const inboxReady = agent && agent.inbox && typeof agent.inbox.prepend === \'function\'',
    '      // v3.3.2：不再每会话单独投递「双链约定」；双链格式只随选区编辑指令出现，避免额外用户消息干扰',
    '      if (!res || !res.msg) return decision',
    '      // v2.4.4：优先 DSH 原生一次性投递——inbox 项被消费即消失，不会像"每 step 追加一条 user/message"那样累积。',
    '      if (inboxReady) {',
    '        try { agent.inbox.prepend(\'next-step\', res.msg); return decision } catch (_) {}',
    '      }',
    "      return { kind: 'enter', messages: [...decision.messages, res.msg] }",
    '    })',
    '  } catch (err) {',
    "    try { console.warn('[dsh-obsidian-bridge] pre-step unavailable:', err && err.message) } catch (_) {}",
    '  }',
    // v3.2.0：当前 Obsidian 笔记上下文（systemPrompt.context）与会话级 Vault 写授权（pre-step）。
    // 独立 setup：所有能力特性探测 + try/catch，不改变上面的选区编辑/嵌入适配逻辑。
    '  try { bridgeSetupActiveNote(ctx) } catch (_) {}',
    '}',
    '',
  ].join('\n')
}

/** 解析 BRIDGES 隐式行（与内联 bridgeEditMaybeInject 同逻辑；parity 由测试兜底）。 */
export interface ParsedBridgeLine {
  path: string
  fromLine: number
  fromCh: number
  toLine: number
  toCh: number
  /** 隐式行之外的用户指令（无则空串）。 */
  instruction: string
}

/** 匹配隐式行：[ BRIDGES is delivering packages for you…… · N words · Lx:y-Lx:y · <path> · ] */
export const BRIDGE_LINE_RE =
  /\[\s*BRIDGES is delivering packages for you……\s*·\s*(\d+)\s*words\s*·\s*L(\d+):(\d+)-L(\d+):(\d+)\s*·\s*([^\]]+?)\s*·\s*\]/

/**
 * 全局剔除隐式行（mergeFill 用，v2.4.0 原版）：匹配整条 [ BRIDGES …… ]，不依赖换行分块——
 * 与注入脚本内联 stripBridge 同逻辑（parity 由测试兜底）。路径不含 `]`，故 `[^\]]*` 足够。
 */
export const BRIDGE_LINE_STRIP_RE = /\[\s*BRIDGES is delivering packages for you……[^\]]*\]/g

/**
 * wikilink 正则**源串**（v2.5.0）：`[[目标]]` / `[[目标|别名]]`。
 * 页面脚本内联同一份源串（`new RegExp` 与本串共用），因此解析口径天然一致，parity 由测试兜底。
 * 排除 `[`、`]`、换行；目标/别名各限 200 字符，避免把长段落或代码误判为链接。
 */
export const WIKILINK_SOURCE = String.raw`\[\[([^\[\]\n|]{1,200})(?:\|([^\[\]\n]{1,200}))?\]\]`

/**
 * 「该请求是否发给本机 DSH 服务（同源）」判据**源串**（v2.8.1）：页面脚本内联同一份源串，
 * parity 与真值表由测试兜底（测试以假 `location` 求值后逐条断言）。
 *
 * 为什么不再用字面量 `/api`：**真机事故回归**——DSH 0.1.7 的通用 RPC 通道
 * （`createWebConnectionRpc` → `send(\`${channel}/${endpoint}\`)`）传进去的是**字符串**，
 * 且 channel 是 `api`（**没有前导斜杠**）：`'api/settings/describe'.indexOf('/api') === -1`，
 * 于是 fetch/XHR 层的凭据整批漏挂，全部 unary RPC 401 ⇒ SPA 起不来、面板白屏
 * （CDP 实拍：40 条 /api 里只有桥接自身那 12 条显式加头的探针带 Bearer）。
 * `/open-in-app/*` 这类非 `/api` 的受保护路由同样漏挂，判据再窄也一样漏。
 *
 * 同源判定一次覆盖上述全部形态（相对无斜杠、`/` 开头、绝对 URL、URL 对象、Request 对象），
 * 并保证**凭据永不发给跨源地址**（含 `//host/...` 协议相对形态）——token 只属于本机 DSH 服务。
 * 空串返回 false：否则 `new URL('', href)` 会解析成文档自身而误判为同源。
 *
 * v2.8.1 二次修正（**同一轮引入、真机复现的回归**）：`URL.origin` 对 `ws:`/`wss:` 会**原样带上
 * ws/wss 协议头**（WHATWG：origin 是 (scheme, host, port) 三元组），于是
 * `new URL('ws://127.0.0.1:3080/api/remote.mux').origin === 'ws://127.0.0.1:3080'`，
 * 与页面 origin `'http://127.0.0.1:3080'` **永不相等** ⇒ WebSocket 分支被判跨源、query token 不追加
 * ⇒ 会话主通道 `remote.mux` 握手 401、`[connection] connection lost` 无限重连 ⇒ 面板看不到聊天记录。
 * 旧的字面量判据恰好能匹配这条 URL，所以这是「修 A 坏 B」的典型：**判据换维度时，必须逐分支过一遍
 * 它实际会收到哪些 URL 形态**（fetch/XHR 是 http，WebSocket/EventSource 是 ws/http，别只想着一种）。
 * 修法：判据本质是「origin 等价」，故先把 ws→http、wss→https 归一化再比——既修好 WS，
 * 又与 origin 语义严格一致（`blob:` 仍按其内层 origin 命中；跨源、协议相对、`data:` 照旧拒绝）。
 *
 * 与 Worker 分支的**刻意不对称**：fetch/XHR 只往同一个请求**加一个头**（服务端不认也无副作用），
 * 故判据取「同源」即可、不做路径白名单——白名单正是本次事故的成因；而上传 Worker 分支要**改写 URL**
 * （追 query token），改错 URL 会破坏路由匹配，所以那一支仍在同源之上保留 `/api/` 路径限制。
 */
export const SAME_ORIGIN_SOURCE =
  // ws/wss 的 origin 自带 ws/wss 协议头，与页面的 http/https origin 永不相等（详见上方注释），
  // 故先归一化再比：判据是「origin 等价」，不是「origin 字面量相等」。
  "function bridgeOrigin(o){return o.indexOf('ws://')===0?'http://'+o.slice(5):(o.indexOf('wss://')===0?'https://'+o.slice(6):o)}" +
  "function bridgeUrl(s){try{if(s===undefined||s===null||s==='')return null;" +
  "var u=new URL(String(s),location.href);return bridgeOrigin(String(u.origin))!==location.origin?null:u}catch(_){return null}}" +
  "function bridgeSameOrigin(s){return bridgeUrl(s)!==null}" +
  "function bridgePath(s){var u=bridgeUrl(s);return u===null?'':u.pathname}"

/**
 * 「用户插进来改动过输入框」判定**源串**（v2.5.1 hotfix）：页面脚本内联同一份源串，parity 由测试兜底。
 * 依赖闭包变量 `want`（本次目标串的归一文本）、`base`（本次写入前的归一文本）与函数 `normWs`/`txt`。
 *
 * 为什么不用事件计数：编辑器（Lexical）在焦点/选区/写入回响时也会派发 keydown/beforeinput 之类事件，
 * 按事件计数会把它们误判成"用户输入"→ 整个填充在写入前放弃 → 真机症状「重新框选/取消框选，隐式行不自动变更」。
 * 改为内容比对后，只有出现"既非本次目标串的一部分、也不是写入前原内容"的文本才认定用户插了进来。
 */
export const INTRUDED_SOURCE =
  "function intruded(){var nt=normWs(txt());if(nt==='')return false;" +
  "if(want.indexOf(nt)>=0)return false;if(base!==''&&base.indexOf(nt)>=0)return false;return true}"

/**
 * 定向写入成功判据**源串**（v2.5.3）：页面脚本内联同一份源串，真值表测试兜底。
 * 依赖自由标识符 `countBridge`/`normWs`/`stripBridge`（页面侧是脚本内函数；测试侧以参数注入）。
 *
 * 判据之所以比旧版强：整串重写时用户的文字要经我们手一遍（写错就丢字），而定向替换只碰隐式行区间，
 * 因此可以要求「行外内容与填充前**逐字一致**」——一旦该不变量被破坏（编辑器做了别的事、
 * 用户此刻输入、行被复制成两条），判据为 false → 退回整串路径，不会静默留下错乱内容。
 */
export const TARGETED_OK_SOURCE =
  "function bridgeOk(t,line,restBefore){var c=countBridge(t);var restAfter=normWs(stripBridge(t));" +
  "if(line==='')return c===0&&restAfter===restBefore;" +
  "return c===1&&restAfter===restBefore&&normWs(t).indexOf(normWs(line))>=0}"

/** 解析出的 wikilink。 */
export interface ParsedWikilink {
  /** 链接目标（已 trim；`路径/笔记`、`笔记#标题` 均原样保留）。 */
  target: string
  /** 显示文本（无别名时等于 target）。 */
  alias: string
}

/** 提取文本里的全部 wikilink（页面脚本的 DOM 注解逻辑用的同一口径）。 */
export function parseWikilinks(text: string): ParsedWikilink[] {
  const re = new RegExp(WIKILINK_SOURCE, 'g')
  const out: ParsedWikilink[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const target = m[1].trim()
    if (target === '') continue
    out.push({ target, alias: (m[2] ?? '').trim() || target })
  }
  return out
}

export function parseBridgeLine(text: string): ParsedBridgeLine | null {
  const m = BRIDGE_LINE_RE.exec(text)
  if (!m) return null
  return {
    path: m[6].trim(),
    fromLine: Number(m[2]),
    fromCh: Number(m[3]),
    toLine: Number(m[4]),
    toCh: Number(m[5]),
    // v2.8.7：与页面脚本同源——剔除隐式行必须用**全局**正则（BRIDGE_LINE_RE 无 g，只去第一条）
    instruction: text.replace(BRIDGE_LINE_STRIP_RE, '').trim(),
  }
}

/**
 * 合并填充：新隐式行置顶，保留用户已在聊天框输入的内容（与注入脚本内联 mergeFill **同逻辑**；parity 由测试兜底）。
 * **v2.4.0 原版**（2026-09-11 按用户要求回退到此版）：用全局正则剔除所有旧隐式行，不按 \n 分行——
 * Lexical 分块编辑器的内容可能把"[旧隐式行][用户文字]"拼成无换行的一串，按行剔除会误删用户文字。
 * - incoming === ''（清除）：仅移除隐式行，返回剩余用户输入；
 * - incoming 非空：`隐式行 + 换行 + 用户输入`。
 */
export function mergeFillText(existing: string, incoming: string): string {
  const rest = String(existing ?? '')
    .replace(BRIDGE_LINE_STRIP_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '')
  if (incoming === '') return rest
  return rest === '' ? incoming : `${incoming}\n${rest}`
}

/**
 * v3.3.8 富文本草稿（含 reference chip / quote）的隐式行编辑计划；与页面脚本内联 richPlan 同逻辑
 * （parity 由测试兜底）。只允许改动文档顶部的隐式行前缀（detect 坐标），不触碰后续 chip 节点。
 * - 隐式行不在顶部（前导空白之后）或出现多条 → null（调用方 fail-closed，不写）；
 * - incoming 为空且本来没有隐式行 → kind='same'（不写）；
 * - incoming 为空且有隐式行 → 清除该行并连带其后的一个换行；
 * - incoming 非空：无隐式行时在顶部插入（新隐式行 + 换行），有则原地替换（连同前导空白一起清掉）。
 */
export interface RichBridgePlan {
  kind: 'insert' | 'replace' | 'clear' | 'same'
  start: number
  end: number
  /** 写入到 detect span 的替换文本。 */
  text: string
  /** 成功后的 InputState.draft 期望值（用于写后复核）。 */
  expected: string
}

export function planRichBridgeEdit(draft: string, incoming: string): RichBridgePlan | null {
  const d = String(draft ?? '')
  const all = d.match(new RegExp(BRIDGE_LINE_RE.source, 'g')) ?? []
  if (all.length > 1) return null
  const m = BRIDGE_LINE_RE.exec(d)
  const lead = /^\s*/.exec(d)?.[0] ?? ''
  if (m && m.index !== lead.length) return null
  if (incoming === '') {
    if (!m) return { kind: 'same', start: 0, end: 0, text: '', expected: d }
    let end = m.index + m[0].length
    if (d.charAt(end) === '\n') end += 1
    return { kind: 'clear', start: 0, end, text: '', expected: d.slice(end) }
  }
  if (m) {
    const end = m.index + m[0].length
    return { kind: 'replace', start: 0, end, text: incoming, expected: incoming + d.slice(end) }
  }
  return {
    kind: 'insert',
    start: 0,
    end: lead.length,
    text: `${incoming}\n`,
    expected: `${incoming}\n${d.slice(lead.length)}`,
  }
}

/**
 * 内联进桥接插件 .mjs 的 pre-step 编辑指令逻辑（手写单行风格，注意转义）：
 * 命中 BRIDGES 隐式行 → 追加一条 source.kind='plugin:dsh-obsidian-bridge' 的指令消息：
 * 模型先 read 目标（读取范围可大于选区）→ 自行判读意图（A 取材/引用、B 就地改写、
 * C 仅定位/解释、D 只框选未说明）→ 按选区形态解析处理范围（标题＝整节、残句＝整句/整段）
 * → 依用户措辞决定是否落盘：已写明目标与动作则直接写；未要求写入则只给产物、不问「是否改写」。
 * v3.1.0 之前是单一「出改写稿→问是否写入」链，把取材与整节改写两类请求都处理错了。
 *
 * source.form 必须落在 dsh 的冻结清单内（instructions/catalog/snapshot/notice/relay/recall）。
 * 曾用自定义值 'bridge-edit'，会让 0.1.5 的 v0→v1→v2→v3 迁移直接拒收整个会话
 * （`source form must be one of ...`），故改用 dsh 自带插件统一采用的
 * `notice` + `summary` 形态（参考 plan-mode / tool-jobs / repeat-tool-reminder）。
 *
 * 注入的消息**必须自带 `id`（非空字符串）与 `role: 'user'`**。
 * dsh 0.1.5 的会话校验（`assertMessageEventShape`）对这四类消息事件
 * （system/message、user/message、assistant/message、tool/result）要求
 * 「已识别的 message」：`id` 必须是非空字符串，`role` 必须与事件类型匹配。
 * 先前只返回 `{ source, content }`，落盘成 user/message 后缺 id/role →
 * 整个会话读不出来（`session event at seq N lacks an identified message`）。
 * 迁移链只会替**旧**事件补 id（`legacy-message:<sessionId>:<seq>`），
 * 运行期新注入的消息不走迁移，无人补 —— 故必须在这里自带。
 * 与 dsh 自带插件一致（`repeat-tool-reminder` 用 `id: randomUUID()` + `role: 'user'`）。
 *
 * source.kind **不能再用通用的 `'plugin'`**（v2.7.1，0.1.7-rc.1 实测）。
 * 0.1.7 起会话格式进到 v4，`dsh-session-format-v3-to-v4` 的 `source()` 只放行
 * 「生产者自己拥有的 kind」：`kind === 'plugin'` 一律硬拒，报
 * `format v4 message requires a producer-owned source kind`；
 * 且**读写两条路径都过这道闸**（写：`assertV4SourceRowAdmission`；
 * 读：`decodeRow` / `assertReleasedV4Relationships`），连还躺在 inbox 里、
 * 没落成事件的注入也会被拦。
 *
 * 改用 `plugin:<插件名>`：这正是 v4 迁移链给**第三方插件**的兜底形态
 * （`producerKind()`：不在重命名表、也不在第一方同名白名单 → `plugin:${plugin}`），
 * 因此本插件的历史消息与新消息会归到**同一个** kind。
 * 旧版不校验 source.kind（0.1.5-rc.3 / 0.1.6-alpha.1 的核心会话包实测均无该校验），
 * 写这个形态同样通过。
 *
 * ⚠ 附带耦合：窗口去重（`bridgeDecideInject` 的 `windowHasInject`）原本按
 * `source.plugin` 认自己的消息。kind 变了、且 v4 重写会**删掉** `plugin` 字段
 * （只保留非身份字段），故该处必须同时认新旧两种形态，否则去重静默失效。
 */
export function bridgeEditInjectSource(): string {
  return [
    "const BRIDGE_LINE_RE = /\\[\\s*BRIDGES is delivering packages for you……\\s*·\\s*(\\d+)\\s*words\\s*·\\s*L(\\d+):(\\d+)-L(\\d+):(\\d+)\\s*·\\s*([^\\]]+?)\\s*·\\s*\\]/",
    // v2.7.1：v4 起 source.kind 必须是生产者自己的名字（通用 'plugin' 被硬拒）。
    // 取值与 v4 迁移链给第三方插件的兜底形态一致 → 历史消息与新消息归到同一个 kind。
    "const BRIDGE_SOURCE_KIND = 'plugin:dsh-obsidian-bridge'",
    'function bridgeMessageId() {',
    '  try {',
    '    const c = globalThis.crypto',
    "    if (c && typeof c.randomUUID === 'function') return c.randomUUID()",
    "    if (c && typeof c.getRandomValues === 'function') {",
    '      const b = c.getRandomValues(new Uint8Array(16))',
    '      b[6] = (b[6] & 15) | 64',
    '      b[8] = (b[8] & 63) | 128',
    "      let h = ''",
    '      for (let i = 0; i < 16; i++) h += (b[i] + 256).toString(16).slice(1)',
    "      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)",
    '    }',
    '  } catch (_) {}',
    "  return 'bridge-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)",
    '}',
    // ---- v2.4.4 注入台账（不依赖会话窗口；压缩裁剪也击不穿）+ 限流熔断 ----
    // 与 src/inject-ledger.ts 的 INJECT_LIMITS/decideInject 同规则（parity 由测试与模板标记兜底）。
    'const INJECT_LIMITS = { ttlMs: 600000, maxKeyHits: 1, maxSessionInjections: 20, maxItems: 200 }',
    "const BRIDGE_STATE_ENV = 'DSH_OBSIDIAN_BRIDGE_STATE_DIR'",
    "function bridgeStateDirName() { try { if (typeof BRIDGE_EMBEDDED_STATE_DIR !== 'undefined' && typeof BRIDGE_EMBEDDED_STATE_DIR === 'string' && BRIDGE_EMBEDDED_STATE_DIR.trim() !== '') return BRIDGE_EMBEDDED_STATE_DIR.trim(); } catch (_) {} try { const env = typeof process !== 'undefined' && process.env ? process.env[BRIDGE_STATE_ENV] : ''; if (typeof env === 'string' && env.trim() !== '') return env.trim(); } catch (_) {} try { return dirname(fileURLToPath(import.meta.url)); } catch (_) { return ''; } }",
    "function bridgeLedgerPath(name) { try { const d = bridgeStateDirName(); return d ? join(d, name) : '' } catch (_) { return '' } }",
    "function bridgeEmptyLedger() { return { version: 1, items: [], sessions: {}, ruleSessions: [] } }",
    // v2.8.7：解析失败必须**留痕**——旧版静默返回空台账，等于把「注入风暴」的最后防线抹掉而无人知道
    //（真机历史：单会话 11.8MB / user-message 564 条 / DOM 279 万字 → DSH 崩溃，防线正是这份台账）。
    "function bridgeLoadLedger() { try { const f = bridgeLedgerPath('inject-ledger.json'); if (!f || !existsSync(f)) return bridgeEmptyLedger(); const p = JSON.parse(readFileSync(f, 'utf8')); return { version: 1, items: Array.isArray(p.items) ? p.items : [], sessions: p.sessions && typeof p.sessions === 'object' ? p.sessions : {}, ruleSessions: Array.isArray(p.ruleSessions) ? p.ruleSessions : [], storm: p.storm } } catch (e) { try { bridgeLogCorrupt(String((e && e.message) || e)) } catch (_) {} return bridgeEmptyLedger() } }",
    // 原子写：宿主与桥接两侧共用这份台账，直接覆盖可能留下半截 JSON（撕裂后读侧只能退回空台账）。
    // 两点纪律：①临时名**不得依赖 `process`**、②`renameSync` 取不到时退回直写——这段代码会被塞进任何
    // 宿主环境（真机 DSH、测试 vm 沙箱），一旦引用缺失就整段抛错被 catch 吞掉 ⇒ 台账永不落盘、
    // 去重与限流静默失效（本仓测试第一时间抓到的正是这个形态）。
    "function bridgeSaveLedger(data) { try { const f = bridgeLedgerPath('inject-ledger.json'); if (!f) return false; mkdirSync(dirname(f), { recursive: true }); const json = JSON.stringify(data); if (typeof renameSync !== 'function') { writeFileSync(f, json, 'utf8'); return true } const tmp = f + '.tmp-' + Date.now() + '-' + Math.floor(Math.random() * 1e6); writeFileSync(tmp, json, 'utf8'); renameSync(tmp, f); return true } catch (_) { return false } }",
    // 兜底也必须返回**完整形状**：旧版这里少了 ruleSessions，一旦触发就把「每会话一次的双链约定」
    // 投递记录抹掉（bridgeWikilinkRule 紧接着会把它落盘覆盖 ⇒ 同会话重复投递一条全局指令）
    "function bridgePrune(data, now) { try { const items = data.items.filter((it) => it && typeof it.at === 'number' && now - it.at <= INJECT_LIMITS.ttlMs); items.sort((a, b) => b.at - a.at); return { ...data, items: items.slice(0, INJECT_LIMITS.maxItems) } } catch (_) { return bridgeEmptyLedger() } }",
    "function bridgeLogCorrupt(msg) { try { const f = bridgeLedgerPath('inject-log.jsonl'); if (!f) return; if (existsSync(f) && statSync(f).size > 262144) writeFileSync(f, ''); appendFileSync(f, JSON.stringify({ at: Date.now(), kind: 'ledger-corrupt', msg: msg.slice(0, 160) }) + '\\n', 'utf8') } catch (_) {} }",
    "function bridgeKeyHits(data, key, now) { try { return data.items.filter((it) => it.key === key && now - it.at <= INJECT_LIMITS.ttlMs).length } catch (_) { return 0 } }",
    "function bridgeInjectKey(path, loc, instruction) { try { return createHash('sha256').update(path + '|' + loc + '|' + String(instruction).trim()).digest('hex').slice(0, 16) } catch (_) { return 'k' + String(path.length) + '-' + loc } }",
    "function bridgeInjectSig(path, loc) { return '[BRIDGES 编辑指令] ' + path + ' · ' + loc }",
    "function bridgeLogDecision(res, sessionKey) { try { const f = bridgeLedgerPath('inject-log.jsonl'); if (!f) return; if (existsSync(f) && statSync(f).size > 262144) writeFileSync(f, ''); appendFileSync(f, JSON.stringify({ at: Date.now(), session: sessionKey, action: res ? res.action : 'skip', reason: res ? res.reason : 'none', key: res ? res.key : '', keyHits: res ? res.keyHits : 0, sessionCount: res ? res.sessionCount : 0 }) + '\\n', 'utf8') } catch (_) {} }",
    "function bridgeDecideInject({ messages, pending, nodes, sessionKey }) {",
    "  const base = { action: 'skip', reason: 'none', msg: null, key: '', sig: '', keyHits: 0, sessionCount: 0 }",
    '  if (!messages || !messages.length) return base',
    '  const last = messages[messages.length - 1]',
    "  const text = typeof last === 'string' ? last : ((last && last.content) || []).map((c) => (c && c.text) || '').join('')",
    '  if (!text) return base',
    '  const m = BRIDGE_LINE_RE.exec(text)',
    '  if (!m) return base',
    "  const path = m[6].trim()",
    "  const loc = 'L' + m[2] + ':' + m[3] + '-L' + m[4] + ':' + m[5]",
    // v2.8.7：必须**全局**剔除——非全局的 BRIDGE_LINE_RE 只去掉第一条，框里一旦叠了多条隐式行
    // （交叠链的产物），残留的行会混进"用户要求"里，模型收到一条自相矛盾的指令。
    "  const instruction = text.replace(new RegExp(BRIDGE_LINE_RE.source, 'g'), '').trim()",
    '  const key = bridgeInjectKey(path, loc, instruction)',
    '  const sig = bridgeInjectSig(path, loc)',
    '  let windowHasInject = false',
    "  for (let i = 0; i < messages.length; i++) { const s = messages[i] && messages[i].source; if (s && (s.kind === BRIDGE_SOURCE_KIND || s.plugin === 'dsh-obsidian-bridge')) { windowHasInject = true; break } }",
    "  const sigOf = (x) => { try { const s2 = x && x.source; return s2 && typeof s2.summary === 'string' ? s2.summary : '' } catch (_) { return '' } }",
    "  const pendingSigs = (pending || []).map(sigOf).filter((x) => x !== '')",
    "  const surfaceSigs = (nodes || []).map(sigOf).filter((x) => x !== '')",
    '  const now = Date.now()',
    '  const data = bridgePrune(bridgeLoadLedger(), now)',
    '  const keyHits = bridgeKeyHits(data, key, now)',
    '  const sessionCount = data.sessions[sessionKey] || 0',
    '  const info = { key, sig, keyHits, sessionCount }',
    "  if (windowHasInject) return { ...base, ...info, reason: 'window' }",
    "  if (pendingSigs.indexOf(sig) >= 0) return { ...base, ...info, reason: 'pending' }",
    "  if (surfaceSigs.indexOf(sig) >= 0) return { ...base, ...info, reason: 'surface' }",
    "  if (keyHits >= INJECT_LIMITS.maxKeyHits) return { ...base, ...info, reason: 'ledger' }",
    "  if (sessionCount >= INJECT_LIMITS.maxSessionInjections) { bridgeSaveLedger({ ...data, storm: { at: now, reason: 'session cap', session: sessionKey } }); return { ...base, ...info, reason: 'caps' } }",
    "  // v3.1.0：注入正文＝意图分诊 + 范围解析 + 写入授权矩阵（改动须同步 tests/bridge.test.ts）",
    "  const BRIDGE_PROTOCOL = '先 fs read 目标区域（需要时读到边界），按用户要求处理，不要反问类别：A 取材/引用——存到别处、总结、翻译、作范例：选区仅作素材，不改源文件，直接交付；B 就地改写——润色、扩写、精简、改语气或结构：按下方范围规则改当前笔记；C 仅定位/解释——只回答，不写文件；D 只框选未说要做什么——用一行说明已定位的标题/首句与行范围，再问要做什么。范围（写只写解析出的范围，范围外不动）：1) 整行标题 → 到下一个同级或更高级标题之前的整节，除非明说「只改标题」；2) 完整段落、列表、表格或引用块 → 整块；3) 句中断点 → 扩到完整句（必要时整段）；不确定取最小自足单元并注明「范围：…」。写入：明确目标与动作（存到/追加/写到 X）→ 直接写，不再询问，目标不存在则新建；追加还是覆盖不明 → 问一句；祈使改写 → 直接改并回报行范围；含糊或「先看看/建议」→ 只给稿；未要求写入 → 不写；写入用 fs edit，old_string 取原文，保留 frontmatter、空行、缩进与标记，整节超 200 行分小节替换；含删除语义 → 先说明将删什么，确认后再删。只能反问四种情形：目标歧义、追加/覆盖、要求删除、信息不足。只输出产物，多文件写入列出落点；引用笔记用 [[笔记名]] 或 [[路径/笔记名|别名]]。本指令仅对本次选区有效。'",
    "  const text2 = '[BRIDGES 编辑指令] 目标文件：' + path + '；选区（1 基行:列）：' + loc + '；用户要求：' + (instruction || '（未填写）')",
    "    + '。' + BRIDGE_PROTOCOL",
    "  const msg = { id: bridgeMessageId(), role: 'user', source: { kind: BRIDGE_SOURCE_KIND, form: 'notice', summary: sig }, content: [{ type: 'text', text: text2 }] }",
    '  bridgeSaveLedger({ ...data, items: [...data.items, { key, at: now, count: keyHits + 1, session: sessionKey, sig }], sessions: { ...data.sessions, [sessionKey]: sessionCount + 1 } })',
    "  return { action: 'inject', reason: 'none', msg, key, sig, keyHits: keyHits + 1, sessionCount: sessionCount + 1 }",
    '}',
    // 单一出口：判定 + 决策日志（hook 与直接调用者共用，保证 inject-log.jsonl 一定被写）
    'function bridgeEditMaybeInject(input) {',
    '  const res = bridgeDecideInject(input || {})',
    '  bridgeLogDecision(res, input && input.sessionKey)',
    '  return res',
    '}',
    // v2.5.0：每会话一次的「vault 双链约定」指令（DSH 原生 inbox 一次性投递；台账 ruleSessions 防重复）。
    // 与"编辑指令"不同：这条对所有回答生效，让模型在引用库内笔记时用 [[wikilink]] 而不是裸路径。
    'function bridgeWikilinkRule(sessionKey) {',
    '  try {',
    '    const data = bridgePrune(bridgeLoadLedger(), Date.now())',
    '    const done = Array.isArray(data.ruleSessions) ? data.ruleSessions : []',
    '    if (!sessionKey || done.indexOf(sessionKey) >= 0) return null',
    '    bridgeSaveLedger({ ...data, ruleSessions: [...done, sessionKey].slice(-50) })',
    "    const text = '引用 Vault 内笔记用 [[笔记名]] 或 [[路径/笔记名|别名]]（不用 Markdown 链接、绝对路径或 .md 后缀）。'",
    "    return { id: bridgeMessageId(), role: 'user', source: { kind: BRIDGE_SOURCE_KIND, form: 'notice', summary: '[BRIDGES 约定] Vault 内笔记用 [[wikilink]]' }, content: [{ type: 'text', text }] }",
    '  } catch (_) { return null }',
    '}',
  ].join('\n')
}

/** 桥接条目形态（v2.7.0 / A3）：路径模式（现状默认）或裸包名模式（客户端半所需）。 */
export type BridgeInstallMode = 'path' | 'package'

export type BridgeInstallStatus = 'package' | 'path' | 'degraded-path' | 'failed'
export type BridgeInstallStage = BridgeLinkStage | 'prepare' | 'write-package' | 'write-patch'
export type BridgeInstallReason = BridgeLinkReason | 'patch' | 'unknown'

/** 仅显式修复流程可用的安装选项。 */
export interface BridgeInstallOptions {
  /** 允许把无法自动确认归属的占用项整体搬入隔离目录后重建；只能由用户确认的「修复桥接链接」传入。 */
  allowQuarantineUnknown?: boolean
}

/**
 * 安装/写入桥接的结果（v3.3.6 结构化）：
 * - `package`：按请求以裸包名 + 可重建链接安装成功（可能带 healed/backupPath）；
 * - `path`：显式请求路径模式且成功（dom 排障模式）；
 * - `degraded-path`：只为类型契约保留；v3.3.6 的严格 auto 语义不再产生降级状态；
 * - `failed`：结构化失败（reason + stage + 实际系统码 code + detail + conflictPath），不修改补丁。
 */
export interface BridgeInstallResult {
  status: BridgeInstallStatus
  /** 成功时的实际条目形态；失败时不带。 */
  installAs?: BridgeInstallMode
  /** 是否发生了文件变更（新增插件/补丁条目）。 */
  changed: boolean
  /** 桥接插件文件绝对路径（准备阶段失败时为空串）。 */
  pluginPath: string
  /** 桥接插件文件或补丁被重写（patch 条目已存在时 changed 可能为 false，但脚本更新/自愈后需重载面板生效）。 */
  pluginRewritten: boolean
  /** 自愈（旧副本隔离/断链重建）成功时标记；仅 package 成功可能出现。 */
  healed?: boolean
  /** 自愈/显式修复把旧副本或占用项搬入隔离目录后的绝对路径（绝不删除原内容）。 */
  backupPath?: string
  /** 结构化失败原因类别；成功时缺省。 */
  reason?: BridgeInstallReason
  /** 结构化失败阶段。 */
  stage?: BridgeInstallStage
  /** 结构化失败代码：链接/文件系统错误保留实际系统码（如 EPERM/EACCES），逻辑拒绝用稳定大写码。 */
  code?: string
  /** 结构化失败详情（系统错误原文或拒绝原因）。 */
  detail?: string
  /** 冲突路径（通常为 profile/node_modules/dsh-obsidian-bridge）。 */
  conflictPath?: string
}

/** 移除 dsh-fix 对 dsh-obsidian-bridge 的禁用覆盖块（`# dsh-fix: disabled entry "..."` + id + disabled:true）。
 * dsh-fix safe 会禁用用户插件，其 disabled 块在退出安全模式时可能残留，静默禁用桥接（历史复发）；
 * 该条目由本插件维护，检测到即清除。内容无变化时返回原串。 */
export function removeDshFixDisable(content: string): string {
  const lines = content.split('\n')
  const out: string[] = []
  let skip = false
  for (const line of lines) {
    if (/^#\s*dsh-fix:\s*disabled entry\s+"dsh-obsidian-bridge"/.test(line)) {
      skip = true
      continue
    }
    if (skip) {
      if (/^\s*-?\s*id:\s*"?dsh-obsidian-bridge"?\s*$/.test(line)) continue
      if (/^\s*disabled:\s*true\s*$/.test(line)) {
        skip = false
        continue
      }
    }
    out.push(line)
  }
  const result = out.join('\n')
  return result === content ? content : result
}

/** 桥接插件文件名的 SHA-256（判断磁盘文件是否已被旧插件代码写回旧版）。 */
function contentHash(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex')
}

/** 原子写：先写临时文件再 rename，避免崩溃产生损坏文件（DSH 对不可解析的 patch 会拒绝启动）。 */
function atomicWrite(filePath: string, content: string): void {
  const tmp = `${filePath}.tmp-${process.pid}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, filePath)
}

/**
 * 保证 profile 清单声明了非空 `version`（幂等；任何失败都吞掉，绝不阻断桥接安装）。
 *
 * 为什么需要：dsh 0.1.5 起 `@deepseek-ai/dsh-plugin-package-inventory-deepseek`（默认启用）
 * 会给每次 DeepSeek 官方请求附带 `dsh_plugin_packages` 字段——它遍历 Loader 树里的活跃条目，
 * 用 nearestManifest() 解析该条目「所属的包清单」，并要求 `name` 与 `version` 都非空。
 * 桥接是以「松散模块」形式直接躺在 profile 根目录的，nearestManifest() 命中的正是
 * dsh 自己写的 profile 清单；而 dsh 的 initProfile() 从不写 version ——
 * 于是 prepare() 抛错，整个请求以
 * `REQUEST_EXTENSION: DeepSeek request extension preparation failed` 终止。
 * （注意只影响 deepseek-official；换 provider 可绕过，故极易被误判成网络/额度问题。）
 * 补一个 version 即可解除，对 dsh 行为无其它影响。
 *
 * 为什么不会被抹掉：已知写这个清单的实现共四处（dsh 的 initProfile 只在文件缺失时写、
 * dsh 的 normalizeShippedProfile 用 {...manifest} 展开、本插件 aed 的两处用 {...pkg} 展开），
 * 全部保留未知字段。放在这里是为了让它随桥接安装自动自愈。
 */
function ensureProfileManifestVersion(dir: string): boolean {
  try {
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) return false
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return false
    const record = manifest as Record<string, unknown>
    if (typeof record.version === 'string' && record.version.trim().length > 0) return false
    // 按原键序重建，让 version 紧随 name（纯为可读性）
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record)) {
      next[key] = value
      if (key === 'name') next.version = PROFILE_MANIFEST_VERSION
    }
    if (!('version' in next)) next.version = PROFILE_MANIFEST_VERSION
    atomicWrite(manifestPath, JSON.stringify(next, null, 2) + '\n')
    return true
  } catch {
    return false
  }
}

/**
 * 把桥接补丁条目写进补丁文件（幂等）。
 * - 已存在同 id 条目：仅当 `name:` 指向的目标变化时替换（v2.4.0 迁移：根目录 .mjs → 独立包 index.mjs）；
 * - 不存在：按现有格式新建 / 去空数组模板 / 块式追加。
 * @returns content=新内容；changed=是否与原文不同（需落盘）。
 */
export function upsertBridgeEntry(existing: string, entry: string, fileUrl: string): { content: string; changed: boolean } {
  const idMarker = `- id: ${BRIDGE_ENTRY_ID}`
  const idIndex = existing.indexOf(idMarker)
  if (idIndex >= 0) {
    const afterId = existing.slice(idIndex + idMarker.length)
    const nameLine = /^([ \t]*name:[ \t]*)([^\n]*)$/m.exec(afterId)
    if (nameLine === null) return { content: existing, changed: false }
    if (nameLine[2].trim() === fileUrl) return { content: existing, changed: false }
    const start = idIndex + idMarker.length + (nameLine.index ?? 0) + nameLine[1].length
    const end = start + nameLine[2].length
    return { content: `${existing.slice(0, start)}${fileUrl}${existing.slice(end)}`, changed: true }
  }
  const body = existing
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
    .trim()
  if (existing === '') {
    return { content: `# ${BRIDGE_ENTRY_ID} — installed by the dsh-harness Obsidian plugin\n${entry}`, changed: true }
  }
  if (body === '[]') {
    const header = existing.trimEnd().replace(/\s*\[\s*\]\s*$/, '')
    return { content: `${header === '' || header.endsWith('\n') ? header : `${header}\n`}${entry}`, changed: true }
  }
  if (/^-\s/.test(body)) {
    return { content: `${existing.trimEnd()}\n${entry}`, changed: true }
  }
  return { content: existing, changed: false }
}

/**
 * 写入桥接插件（独立包：package.json + index.mjs）并合并补丁条目（幂等）。
 * 补丁文件为「顶层块式序列」的 patch 条目（`[]` 只是空数组的模板写法）：
 *   - insert:
 *       - id: dsh-obsidian-bridge
 *         name: file:///.../dsh-obsidian-bridge/index.mjs
 * 返回 changed=true 表示需要重启 DSH 服务才能加载桥接。
 *
 * 为什么独立成包（v2.4.0）：dsh 0.1.5+ 的 `dsh-plugin-package-inventory-deepseek`（默认启用）会为
 * 每次 DeepSeek 官方请求附带 `dsh_plugin_packages`，它用 `nearestManifest()` 从插件模块路径向上找
 * 「所属包清单」并要求 name/version 均非空。旧布局把 .mjs 直接放在 profile 根目录，命中的是 dsh 自己
 * 写的 profile 清单（initProfile 从不写 version）⇒ 抛错 ⇒ `REQUEST_EXTENSION: DeepSeek request
 * extension preparation failed`。放进独立包目录后命中桥接自己的清单，行为与普通插件一致。
 *
 * 内容哈希保险：仅在磁盘插件文件与当前源码（bridgePluginSource()）内容不一致时才重写。
 * 防止 Obsidian 内存里仍是旧插件 bundle 的进程（未彻底重启）在每次加载时用旧代码把
 * 磁盘上的新桥接覆盖回旧版（曾导致 pathOf 功能丢失、点击仍走外部打开）。
 */
export function writeBridgeFiles(
  home: string = dshHomeDir(),
  version: string = BRIDGE_PACKAGE_FALLBACK_VERSION,
  profile: string = 'web',
  /**
   * 条目形态（v2.7.0 / A3）：
   *  · `path`（默认）＝现行 `name: file:///…index.mjs`，与所有已发布版本行为一致；
   *  · `package`＝裸包名 `name: dsh-obsidian-bridge` + profile 下 node_modules 链接，
   *    这是装载器认得客户端半的**唯一**形态（它排除路径条目）。严格语义：链接对账失败时返回
   *    `failed`，不改写补丁、不降级路径形态。
   */
  installAs: BridgeInstallMode = 'path',
  opts: BridgeInstallOptions = {},
): BridgeInstallResult {
  let stage: BridgeInstallStage = 'prepare'
  let pluginPath = ''
  let pluginRewritten = false
  try {
    const dir = dshProfileDir(profile, home)
    pluginPath = bridgeModulePath(dir)
    mkdirSync(dir, { recursive: true })
    const pkgDir = bridgePackageDir(dir)
    mkdirSync(pkgDir, { recursive: true })

    // v3.3.6：先完成链接对账（旧副本隔离/断链重建/占用拒绝），再写包文件与补丁。
    // 链接失败时补丁保持原样，避免出现「开关/补丁/实际模式」互相矛盾的半套状态。
    let linkHealed = false
    let linkBackupPath: string | undefined
    if (installAs === 'package') {
      const link = reconcileBridgeLink(pkgDir, bridgePackageLinkPath(dir), {
        home,
        profile: profile === '' ? 'web' : profile,
        ...(opts.allowQuarantineUnknown === true ? { allowQuarantineUnknown: true } : {}),
      })
      if (link.status === 'failed') {
        return {
          status: 'failed',
          changed: false,
          pluginPath,
          pluginRewritten,
          reason: link.reason,
          stage: link.stage,
          code: link.code,
          detail: link.detail,
          conflictPath: link.conflictPath,
          ...(link.backupPath !== undefined ? { backupPath: link.backupPath } : {}),
        }
      }
      linkHealed = link.healed
      linkBackupPath = link.backupPath
    }

    stage = 'write-package'
    // 兼容兜底（dsh 0.1.5+）：profile 清单缺 version 时补上——同目录下其它松散模块也受益。
    // 它在下次请求时即生效、无需重启，因此不计入 changed（避免多余的"请重启"提示）。
    ensureProfileManifestVersion(dir)

    // ① 独立包：package.json（name/version 必须非空）+ index.mjs
    // v3.3.0：运行时状态迁到 %TEMP%（bridgeStateDir）；清理旧版留在已安装包目录的台账/状态文件
    for (const legacyRuntime of ['active-file.json', 'inject-ledger.json', 'inject-log.jsonl']) {
      try {
        const p = join(pkgDir, legacyRuntime)
        if (existsSync(p)) rmSync(p, { force: true })
      } catch {
        // 清理失败不阻断安装
      }
    }
    const manifestPath = join(pkgDir, 'package.json')
    const manifest = bridgePackageManifest(version, installAs === 'package')
    if (!existsSync(manifestPath) || readFileSync(manifestPath, 'utf8') !== manifest) {
      atomicWrite(manifestPath, manifest)
    }
    const source = bridgePluginSource(bridgeStateDir(home, profile))
    if (!existsSync(pluginPath) || contentHash(readFileSync(pluginPath, 'utf8')) !== contentHash(source)) {
      // 覆盖前备份（v2.3.1）：用户本地手改的桥接文件不被静默吞掉（.bak-local 固定名，保留最近一份）
      if (existsSync(pluginPath)) {
        try {
          writeFileSync(`${pluginPath}.bak-local`, readFileSync(pluginPath, 'utf8'), 'utf8')
        } catch {
          // 备份失败不阻断重写
        }
      }
      atomicWrite(pluginPath, source)
      pluginRewritten = true
    }

    // ② 补丁条目：id 不变，name 指向新包路径（旧布局自动迁移）
    const patchPath = join(dir, 'cordis.patch.yml')
    let existing = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    // 自愈：清除 dsh-fix 对 dsh-obsidian-bridge 的禁用覆盖块（安全模式残留会静默禁用桥接）
    const healed = removeDshFixDisable(existing)
    if (healed !== existing) {
      atomicWrite(patchPath, healed)
      existing = healed
      pluginRewritten = true
    }
    const fileUrl = `file:///${pluginPath.replaceAll('\\', '/')}`
    // v2.7.0（A3）：客户端半产物（与宿主半同目录、同样带内容哈希保险）。path 模式下装载器会跳过
    // 路径条目 ⇒ 此文件不被引用，纯惰性；package 模式下它才经 exports["./client"] 被编进 /plugins combo。
    const clientPath = bridgeClientPath(dir)
    const clientSource = bridgeClientSource()
    if (installAs === 'package') {
      if (!existsSync(clientPath) || contentHash(readFileSync(clientPath, 'utf8')) !== contentHash(clientSource)) {
        atomicWrite(clientPath, clientSource)
        pluginRewritten = true
      }
    } else if (existsSync(clientPath)) {
      // 路径模式（默认）下不留客户端半：清掉历史遗留，避免任何扫描把它当作可用客户端入口
      try {
        rmSync(clientPath, { force: true })
      } catch {
        // 清不掉也无害（条目是 file://，装载器不扫描本包）
      }
    }
    // 条目形态：默认 file:// 路径；package 模式为裸包名（链接已在上方对账成功）
    let specifier = fileUrl
    let entrySource = `- insert:\n    - id: ${BRIDGE_ENTRY_ID}\n      name: ${fileUrl}\n`
    if (installAs === 'package') {
      specifier = BRIDGE_PACKAGE_NAME
      entrySource = `- insert:\n    - id: ${BRIDGE_ENTRY_ID}\n      name: ${BRIDGE_PACKAGE_NAME}\n`
    }
    stage = 'write-patch'
    const upserted = upsertBridgeEntry(existing, entrySource, specifier)
    if (upserted.changed) atomicWrite(patchPath, upserted.content)
    if (!upserted.content.includes(specifier)) {
      return {
        status: 'failed',
        changed: false,
        pluginPath,
        pluginRewritten,
        reason: 'patch',
        stage: 'write-patch',
        code: 'PATCH_MERGE_FAILED',
        // 路径按当前 profile 报（v2.6.0 多 profile：写死 web 会把用户支到另一个档去）
        detail: t('bridge.patchMergeError', { patch: `~/.dsh/profiles/${profile === '' ? 'web' : profile}/cordis.patch.yml` }),
      }
    }

    // ③ 旧布局清理：条目已指向新模块后，备份并删除 profile 根目录下的旧 .mjs（失败也无害）
    const legacyPath = join(dir, BRIDGE_FILENAME)
    if (existsSync(legacyPath)) {
      try {
        if (!existsSync(`${legacyPath}.bak-local`)) {
          writeFileSync(`${legacyPath}.bak-local`, readFileSync(legacyPath, 'utf8'), 'utf8')
        }
        rmSync(legacyPath, { force: true })
      } catch {
        // 清理失败不阻断
      }
    }
    return {
      status: installAs === 'package' ? 'package' : 'path',
      installAs: specifier === BRIDGE_PACKAGE_NAME ? 'package' : 'path',
      changed: upserted.changed,
      pluginPath,
      pluginRewritten,
      ...(linkHealed ? { healed: true } : {}),
      ...(linkBackupPath !== undefined ? { backupPath: linkBackupPath } : {}),
    }
  } catch (err) {
    const code = errorCode(err)
    return {
      status: 'failed',
      changed: false,
      pluginPath,
      pluginRewritten,
      reason: code === 'EPERM' || code === 'EACCES' || code === 'EROFS' ? 'permission' : 'io',
      stage,
      code,
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

function errorCode(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string' && code !== '') return code
  }
  return 'UNKNOWN'
}

/** 桥接是否已安装（独立包模块 + 补丁条目都在）。 */
export function isBridgeInstalled(home: string = dshHomeDir(), profile: string = 'web'): boolean {
  try {
    const dir = dshProfileDir(profile, home)
    if (!existsSync(bridgeModulePath(dir))) return false
    const patchPath = join(dir, 'cordis.patch.yml')
    if (!existsSync(patchPath)) return false
    return readFileSync(patchPath, 'utf8').includes(BRIDGE_ENTRY_ID)
  } catch {
    return false
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
