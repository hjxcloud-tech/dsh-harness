# Obsidian 当前打开文件监视 + 对话/@ 修改文章 调研与设计

- 状态：调研/设计完成；**P0 与 P1 原生 `@obsidian` 候选源已由 lead 落地到 v3.2.0 生产代码（见文末「实施回填」）**；composer 上下文条/状态栏显示未做
- 日期：2026-12-15
- 环境：DSH `0.3.0-rc.2`（commit `7196f87`，全局安装）+ DSH Web GUI；隔离实例端口 `3187`（临时 `DSH_HOME`，已关闭并清理）；**3080 会话后端全程未重启/未触碰**
- 仓库：`D:\Software\Obsidian\07 coding project\dsh-obsidian`（v3.1.0 WIP；调研期间工作区正被并行修改：`bridgeEnabled` 总开关、0.3.0 适配等，仓库内行号按 2026-12-15 11:10 左右快照，函数名与结构为准）
- 证据路径约定：
  - `DSH_PKG = C:\Users\Lenovo\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai`
  - `REPO = D:\Software\Obsidian\07 coding project\dsh-obsidian`

---

## 0. 结论先行

1. **DSH 0.3.0-rc.2 原生具备 `@` 提及与输入触发管线**：`/` 与 `@` 由 `dsh-client-ui-input-trigger` 统一检测，来源通过公开的 `ctx.inputTriggers.registerSource(source)` 注册；`@` 现有「文件/文件夹」「会话」「插件」三组来源，第三方客户端插件**可以再注册一组**（官方 `plugin-manager` 的 `@plugin` 就是现成模板）。难点只有两个：**候选范围**与**内容是否随消息附带**。
2. **原生 `@file` 只给路径、不给内容，且候选只索引会话工作区（session cwd）**。`dsh-file-reference-local` 按每个 Agent 的 Session cwd 建索引（默认 5 万条、排除 `.git`/`node_modules` 等）；选中文件只把 `@path` 写进普通用户文本，模型必须自己调 `read` 才能看到内容（`FILE_REFERENCE_PROMPT` 会提示模型这么做）。Vault 在会话工作区之外时，原生 `@` 菜单**不会列出** Vault 笔记，但**绝对路径 mention 文法本身是支持的**（`@D:\...` / `@"D:\...\note.md"`，实测含空格、中文均正常）。
3. **「自动关联整篇文章」的最佳落点不是聊天消息，而是 DSH 的运行时上下文（runtime context）**：`ctx.systemPrompt.context({ name, order, text: ({agent}) => ... })` 是公开扩展点；DSH 在每步 `agent/pre-step` **之前**组装 system prompt 时求值，按 `deepEqual` **仅在内容变化时**追加一条 `source.kind='runtime-context'` 的上下文消息（`<system-reminder>` 包裹、声明替换旧快照）；未变化时不重复、不逐轮注入。它天然满足「监视当前文件」「不自动注入消息分散模型注意力」「KV cache 友好」，且在 UI 里是折叠的 Context 行而不是用户气泡（其它上下文如沙箱策略变化导致快照整体更新时，本文条目会随快照一起重述，这是 DSH 的既定语义）。内置的 `working-directory-context`、`sandbox-policy` 正是用这个接口。
4. **写 Vault 的默认权限边界是 `workspace-write`**：DSH 默认 preset 为 `workspace-write + ask`（`dsh-base/cordis.patch.yml:259-296`）；`dsh-fs-sandbox` **读不受限、写/改/删受限**（`dsh-fs-sandbox/README.md:12,48`）。Vault 在会话工作区之外时，`edit/write` 会被 `FS_SANDBOX_DENIED` 挡住，模型可按提示带 `sandbox_permissions` 升级并触发 DSH 原生审批。更顺的做法是用公开 API `ctx.sandboxPolicy.registerWritableRoot(session, vaultRoot)` 为**当前 live Session** 授予 Vault 目录的可写根（`dsh-sandbox-policy/src/index.ts:264-281`）；该授权只影响 `workspace-write` 的 fs 工具（Windows 上不影响 pwsh/子进程），`read-only` 仍是只读；它是运行时授权（进程重启/沙箱策略服务卸载即失效），桥接插件还会在自身停用时显式 dispose（见 §5.5.3）。也可以让用户把 DSH 工作区设为 Vault（方案 C，零授权代码）。
5. **写入路径**：优先 **DSH 工具写 + Obsidian 自动重载**。DSH `fs edit/write` 原子写磁盘；Obsidian 自身的文件监听会自动重载外部改动；Obsidian 插件侧只监听 `vault.on('modify')` 更新状态，**不调用 `setValue`/`replaceRange` 回写**（避免丢撤销栈、覆盖用户输入）。「自动落盘第三方插件」的抱怨因此从结构上被避免：插件自己**从不写正文**。
6. **推荐方案 A（原生优先的混合方案）**：
   - Obsidian 侧只做「监视 + 状态上行」（active file / 打开的 Markdown 叶子；**只传元数据，不传正文**）；
   - DSH 客户端半注册 `@` 源 `obsidian`（当前笔记 + 已打开笔记；选中插入原生 `@"绝对路径"` 原子 chip）；
   - composer 上方加一条**可见上下文条**（当前笔记 +「随消息关联」开关 +「允许写入」开关）；
   - DSH 宿主半（沿用现有桥接 cordis 插件）新增：`POST /_dsh-obsidian/state` 内存态路由（owner 鉴权、仅元数据、TTL）、`ctx.systemPrompt.context` 的「当前笔记」运行时上下文（随关联开关）、`agent/pre-step` 的写权限授予与可选全文快照；
   - **默认不附带全文**：模型按需 `read` 整篇（可与选区编辑协议一样拿到行号、保证是磁盘最新内容）；需要「一次给全文」时用户显式开启 `full` 模式（单条、有界、按内容哈希去重）。
7. **对照方案 B（桥接层拦截发送/自动填草稿）不推荐作为主方案**：需要拦截 `/api` 的 `session.prompt` 请求体（0.3.0 的 `SessionPromptRequest` 已含 `requestId`/`clientTimeZone`，字段仍在演进），或自动改写用户草稿；前者版本脆弱且属隐藏注入，后者正是「自动注入消息」抱怨的来源。只保留其**显式降级版**：在客户端半不可用时，Obsidian 命令把 `@"<当前笔记绝对路径>"` 填入草稿（用户可见、可删、不自动发送），复用现有 `dsh-fill-draft`。
8. **明确不做**：不改 DSH 源码、不替换 `fileReferences` 单例 provider、不索引整个 Vault 进 `@` 菜单、不拦截/改写 `session.prompt` 请求体、不自动上传笔记正文或附件、不自动写 Vault、不写状态文件到磁盘、不在 Obsidian 侧 `setValue` 回写、不重启 3080、不碰真实 `.dsh`/真实 Vault。
9. **关键未知（影响落地顺序，2026-12-15 11:30 更新）**：① **package 模式客户端半激活已由 adapter 实测通过**（`verify-package-mode` 10/10；`verify-setdraft-e2e` 17/17，0.3.0-rc.2 + 真 Chrome headless + iframe 面板：`__DSH_BOOT__.entries` 含裸包名 `dsh-obsidian-bridge`、`window.__DSH_BRIDGE_SET_DRAFT__` 为函数、`note=setdraft/sd=true/had=false`、不抢焦点、取消框选走模型层；该 e2e 的 iframe 只带 token 未带 `ob=1`，跨站 iframe 凭据路径另由 `verify-embed` 11/11 覆盖）。**故 `@` 源/上下文条的前提成立**；剩余待验是本方案**新增**的 `@obsidian` 源与 `conversation.input.dock` 组件本身（依赖同一套已证机制，实现后实测）。② `ctx.systemPrompt.context` 从补丁层插件注册的真实运行未跑（源码证据充分，建议隔离实例加探针验证）；③ 默认值取舍（自动关联默认开/关、全文模式、允许写入默认值）；④ 多会话/队列消息下「发送时关联」与「执行时关联」的差异；⑤ 外部改动时 Obsidian 重载与未保存草稿冲突的真机表现。
10. **当前阶段不落生产代码**；本文含完整改动点、数据结构、消息协议、代码骨架、测试与回滚。**注意**：调研过程中发现仓库里已有并行的 v3.2.0 `active-file` WIP（`src/active-file.ts`、`tests/active-file.test.ts`、`main.ts` 接线；非本次改动），与本文方案的关系与差距见 §0.1；本文不对其做改动，只给出核对与合并建议。

### 0.1 与并行 WIP 的核对（v3.2.0 `active-file.json`，2026-12-15 11:30 快照）

写作期间仓库出现了另一份**最小实现 WIP**（不是本任务产出；`bridge.ts`/`main.ts` 仍在被并行修改，实施前请以最新工作区复核）。截至 11:30 快照：

- **Obsidian 侧已落地（且在快速补齐）**：`src/active-file.ts`（165 行）定义 `active-file.json` 状态（`path/relPath/vaultRoot/name/words/chars/updatedAt`，TTL 24h，未来时间容差 5min）、原子写/读/清空、`formatVaultMention(abs)`（固定输出 `@"绝对路径"`，拒绝引号/控制字符）、`buildActiveFileContext(state, 'auto'|'mention')`；`tests/active-file.test.ts`；`src/main.ts`：活动笔记同步（`main.ts:1381-1435`，仅 `bridgeEnabled && activeFileContext && currentFrame()!==null` 且为 `md/markdown/txt`，读编辑器/缓存文本**只统计字数/字符数，不写正文**，状态写 `<profile>/dsh-obsidian-bridge/active-file.json`；面板关/桥接关/切 profile/卸载清空）；事件扩到 `active-leaf-change`/`file-open` + `vault.on('modify'|'delete'|'rename')` 对当前笔记去抖刷新（`main.ts:305-315`）；**新命令「引用当前笔记（@ 到 DSH）」**（`main.ts:1452-1494`）把 `@"<绝对路径>" ` 用现有 `fill` 填入草稿（可见、可删、不自动发送，不依赖客户端半）；状态里带 `allowWrite`（`main.ts:1423`）；设置 `activeFileContext`（默认 true）与 `activeNoteAllowWrite`（默认 true；`settings.ts:78-84,131-132,625-648`；`i18n.ts:99-102` 说明「开启后桥接在 pre-step 调 `sandboxPolicy.registerWritableRoot(session, vaultRoot)`」）。
- **DSH 侧（截至 11:30 快照仍待落地）**：`src/bridge.ts`（sha `A7C527B2D8`，11:26:28，133,039 bytes）里仍**没有**读取 `active-file.json`、注入 `[Obsidian 当前笔记]`、识别 `@当前笔记`、调用 `registerWritableRoot` 的内联代码（grep 无相关符号）。也就是说：Obsidian 侧、设置、命令、`formatVaultMention` 已就绪；**pre-step 读状态/注入/写根仍是缺口**，请确认由谁补上（若正在补，以最新文件为准）。
- **WIP 已吸收本文 P0 建议**：写权限开关（`activeNoteAllowWrite`）、原生 mention 填充命令（`@"绝对路径"`，等价于本文 §1.3 的显式降级）、vault modify/delete/rename 事件、状态带 `allowWrite`——这几项此前是本文指出的主要缺口，现已进入 WIP 设计；仍待桥接侧实现。

**与本文方案的关系**：WIP 是**「状态文件 + pre-step inbox」的最小变体**（方案 0），与本文 A 目标一致（路径优先、不传正文、模型用 fs 工具读写、不自动写盘、有设置开关），且不依赖客户端半、不新增 HTTP 路由。现在 adapter 已证实 package 模式客户端半能加载并激活（§2.5），因此「原生 `@` 源 + 上下文条」的 P1 路线风险也已下降；但 WIP 的简单链路仍适合作为 P0 先落地。

**建议保留 WIP 作为 P0 主干，并按以下剩余差距补齐**（详见 §10 决策表）：

1. **桥接侧三件事必须落地**：① `agent/pre-step` 读 `active-file.json`（含 `updatedAt`/TTL 校验）并按 `allowWrite` 调 `sandboxPolicy.registerWritableRoot(agent.session, vaultRoot)`（注意：实现中 effect 挂在 `sandboxPolicy` 服务 context 上，桥接停用时要自己 dispose，见 §2.4）；② 仅在「本轮有新的直接用户文字消息且不是选区 BRIDGES 消息」时注入上下文，放在现有 `bridgeEditMaybeInject` 判定之后，避免 `windowHasInject` 误判；③ 识别/规范化 `@当前笔记`、`@当前文件`（或文档明确只推荐「引用当前笔记」命令/手输绝对路径）。**WIP 的 `activeNoteAllowWrite` 默认 true，需确认产品是否接受「默认授予当前会话 Vault 写根」；本文建议默认更保守（false）或至少在设置/上下文条明示。**
2. **每消息注入 vs 运行时快照**：`agent.inbox.prepend('next-step', ...)` 是「每条用户消息一条隐藏提示」；虽然不是聊天可见消息，但仍是每轮自动注入，接近用户抱怨的「自动注入消息分散模型注意力」。→ 首选 `ctx.systemPrompt.context`（仅快照变化时追加、未变化不重复，见 §5.5.2）；若保留 inbox，至少按「会话 + 笔记路径/版本」去重（路径未变且模型已看过则不重复），并排除命令消息、加会话限额。
3. **`@` 体验**：`@当前笔记` 是**文字约定**，不是原生 `@` 候选；打 `@` 会弹原生菜单（官方文件/会话/插件候选），`当前笔记` 无匹配，可能需 Esc/空格绕过；发送文本里也没有真实路径（只有隐藏上下文里有）。→ 现已新增的「引用当前笔记（@ 到 DSH）」命令把原生 `@"绝对路径"` 填入草稿，是当前最稳的显式 `@` 路径；客户端半可用时再注册原生 `@obsidian` 源（§5.3）并把 `@当前笔记` 变成候选；若保留文字约定，pre-step 应把 `@当前笔记` 规范化为 `@"<绝对路径>"`。
4. **全局状态 vs 会话级**：`active-file.json` 是进程级单文件，**所有 DSH 会话**（含其它窗口/旧会话）都会看到「当前笔记」；TTL 24h，Obsidian 崩溃后最长 24h 残留；多 Vault/多 Obsidian 窗口会互相覆盖。→ 短期可把 TTL 缩短（如 30–120min）+ DSH 侧检查 `updatedAt`；中期按 §5.2 的 sessionId 状态路由（依赖已证客户端半）或给状态加目标 session/窗口标识。
5. **监视完整性**：`active-leaf-change`/`file-open` + `vault.modify/delete/rename` 已覆盖主要路径；仍无 `editor-change`（字数/脏标记会到切换/保存后才更新，可接受）；`active` 指向删除后的旧路径时，桥接注入应校验文件仍存在（不存在则跳过）；
6. **可见性**：目前只有设置开关与 `getActiveNotePath()`；用户看不到「现在关联的是哪篇」。→ 最低成本：Obsidian 状态栏/面板标题显示当前关联笔记（`addStatusBarItem` 或面板内小条），无需客户端半；更高配是 §5.4 的 composer 上下文条（需客户端半，现已验证可行）。
7. **状态文件与安装/切换**：`active-file.json` 位于桥接包目录，会被 `writeBridgeFiles` 的包重写保留（不在覆盖列表），切换 profile/卸载时需清空（WIP 已在 `main.ts:872-873,915-919,1804` 等处清理，实施时复核）。状态文件只含路径/体量，不含正文，符合隐私底线；但仍应在文档写明「会在 DSH profile 目录留一个状态文件，关面板/关桥接即清」；`@当前笔记` 的「当前」语义也需说明是「全局最近一次 Obsidian 活动笔记」。

**建议落地顺序（与 WIP 合并）**：P0 = 桥接侧读状态/注入（去重 + 选区互斥 + 文件存在校验）+ `registerWritableRoot`（按 `allowWrite`）+ `@当前笔记` 规范化 + 状态栏显示；P1 = 原生 `@obsidian` 源 + composer 上下文条 + `systemPrompt.context` 运行时上下文 + 完整 open 列表（客户端半激活已证，见 §2.5/§10-1）；P2 = `full` 快照、per-session 状态、自定义 chip 点击。

---

## 1. 用户路径（推荐方案 A 下的完整时序）

### 1.1 路径一：对话直接改（不输入 `@`）

前提：桥接总开关开、`bridgeToObsidian !== 'off'`、`activeNoteContext` 开、DSH 面板已打开、当前会话的上下文条为「随消息关联」。

| 步 | 发生什么 | 用户看到什么 |
|---|---|---|
| 1 | 用户在 Obsidian 打开 `notes/方案.md`，再打开 DSH 面板。`VaultNoteWatcher` 捕获 `active-leaf-change`/`file-open`，`main.ts` 向 iframe 发 `dsh-vault-state`（仅元数据：vaultRoot、active{path,title}、open[]、defaults）。 | composer 上方出现上下文条：`Obsidian 当前笔记：方案.md`，开关「随消息关联」开（默认取设置）「允许写入」关（默认取设置）。 |
| 2 | 客户端半把 `{sessionId, vaultRoot, active, open, armed, allowWrite, contentMode, enabled}` POST 到 `/_dsh-obsidian/state`（同源、现有 Bearer 凭据、owner 鉴权）。宿主在内存 `Map<sessionId, state>` 记录，TTL 30 分钟。 | 无感。 |
| 3 | 模型请求组装（`agent/pre-step` 之前）：`systemPrompt.context('obsidian:active-note')` 求值；若该 session 有状态且 `armed`，返回 `Obsidian 当前打开的笔记：<path>（<title>）` + 一段简短读写纪律；DSH 仅在快照变化时追加一条 `runtime-context` 用户消息（首条或切换笔记时）。 | 对话里出现一条折叠的 Context 行（可展开看原文）；**同一笔记在快照未变时不重复出现**。 |
| 4 | 用户在输入框打「把第二节改短一点，保留原意」并回车（不输入 `@`）。 | 用户消息正常发出。 |
| 5 | 宿主 `agent/pre-step`：若 `allowWrite` 为真，调用 `sandboxPolicy.registerWritableRoot(agent.session, vaultRoot)` 授予当前会话 Vault 写根（只影响 fs 工具）；若 `contentMode === 'full'`，按内容哈希/可见 surface 去重追加有界笔记快照；否则不追加任何消息（纯路径 + 运行时上下文已足够）。 | 无额外聊天气泡；若首次授予，更新后的 `sandbox:policy` 运行时上下文会列出额外可写目录。 |
| 6 | 模型先调 `read`（绝对路径、行号；大文件自动分页）→ 判断范围 → 调 `edit`（`old_string` 取刚读到的原文）或 `write`（仅新建/整篇重写时）。 | 对话里出现 `read`/`edit` 工具卡与「已更新文件」diff 卡；模型回报改了哪一段/行范围。 |
| 7 | DSH 原子写盘。Obsidian 文件监听检测到 `vault.on('modify')`，编辑器按 Obsidian 自身外部改动逻辑重载；`VaultNoteWatcher` 重新采样状态并上行（若只传 path/title，运行时上下文快照**不变**，不产生新注入）。 | 笔记页内容刷新；上下文条仍显示同一笔记。 |
| 8 | 若 `allowWrite` 关且会话为 `workspace-write`：模型首次 `edit` 得到 `[sandbox: file access denied under workspace-write mode]` + 同轮升级提示；模型可带 `sandbox_permissions: 'danger-full-access'` + `justification` 重试，DSH 弹**原生审批**（用户主动确认）；或用户切会话权限为 Full access，或在上下文条点「允许写入」。 | 原生审批弹窗 / 权限选择器 / 上下文条开关；无静默放宽。 |
| 9 | 若用户切到另一篇笔记：状态上行 → 运行时上下文快照变化 → 下一条请求前追加新快照（旧快照被声明替换）；`@` 菜单「当前笔记」随之更新。 | 上下文条标题更新；旧笔记不再被自动当作「这篇」。 |
| 10 | 用户点「随消息关联」关：仅该 session 的 `armed=false` 上行；之后运行时上下文条目消失（快照更新一次），不再自动关联。 | 开关变灰；模型只在显式 `@` 时得到笔记路径。 |

模型实际收到什么（默认 `path` 模式）：
- 用户文本原样（不含隐藏指令）；
- 一条随快照变化的 `runtime-context`：`Obsidian 当前打开的笔记：<JSON 绝对路径>（<标题>）。用户说「这篇/当前笔记/当前文章」时指它；需要内容/行号时用 read 读取该绝对路径，不要凭记忆断言；只在用户明确要求修改时用 edit/write 写入，保留无关内容，删除/搬移/合并前先确认；本轮消息里 @ 的路径优先于本行。`
- 用户消息里若显式 `@` 了笔记：`@"D:\...\note.md"` 直接作为用户文本的一部分（原生 `@` 语义 + `FILE_REFERENCE_PROMPT`），并渲染为文件 chip；
- `full` 模式才额外有一条 `[BRIDGES 当前文章快照]` 上下文消息（有界、来源标注、哈希去重）。

### 1.2 路径二：`@` 改（显式引用）

| 步 | 发生什么 | 用户看到什么 |
|---|---|---|
| 1 | 同 1.1-1，且上下文条/状态已就绪。 | 同上。 |
| 2 | 用户在输入框输入 `@`：`ui-input-trigger` 打开分组菜单；官方「文件/会话/插件」组照旧，另有 `Obsidian` 组：**当前笔记**（置顶）+ 已打开的 Markdown 笔记。 | 菜单里第一组 `Obsidian`：`当前笔记 · 方案.md`、`其他笔记…`；输入 `@方案` 可按标题/路径过滤。 |
| 3 | 选中候选：`onPick` 返回 `insert: {source:'obsidian', ref:'@"D:\...\note.md"', label:'方案.md', appearance:'file', clipboardText:'@"D:\...\note.md"'}`；输入机把它作为原子引用 chip 插入草稿（不改用户已选文本）。 | 草稿里出现带文件图标的 `方案.md` chip；剪贴板/持久化形态为 `@"D:\...\note.md"`。 |
| 4 | 用户输入「改短第二节」并发送。`serializeDraftPrompt` 把 chip 序列化为 `@"D:\...\note.md"`（普通文本，**不发明自定义 mention 语法**）。 | 发出的消息里该路径渲染为原生文件 chip（`workspaceFiles.stat` 对工作区外绝对路径同样可读）。 |
| 5 | 模型收到：用户文本含 `@"D:\...\note.md"` + 原生 `FILE_REFERENCE_PROMPT`（提示 `@` 是用户显式引用、用 read 读取、未读不得声称已读）；若 `armed`，另有当前笔记运行时上下文。 | 工具卡显示 `read`/`edit`。 |
| 6 | 宿主 `agent/pre-step`：解析用户消息中的 Vault 绝对路径 mention（含 `@"..."`/`@D:\...`；相对路径按 session cwd 解析后也判 Vault 内）；`allowWrite` 时授予写根；`full` 模式按笔记哈希去重附带快照；默认不附带正文。 | 同 1.1 的权限/编辑表现。 |
| 7 | 编辑写入 → Obsidian 重载；若用户 @ 的是**另一篇**笔记，运行时上下文中的「当前笔记」仍可能不同：运行上下文文案明确「本轮消息里 @ 的路径优先」。 | 模型以 @ 路径为准。 |
| 8 | 鼠标点击 chip（草稿态）：`openReference` 把 `dsh-open-in-obsidian` 发给父页 → 现有 `openVaultTarget` 在 Obsidian 打开；已发送消息里的原生文件 chip 默认打开 DSH 侧栏预览（对 Vault 外绝对路径也可读）；可选二期改为也在 Obsidian 打开。 | 点击跳到对应笔记/预览。 |

### 1.3 降级路径（客户端半不可用 / `bridgeInputMode=dom` / 未来接口变动）

- `@` 源与上下文条依赖 package 模式的客户端半（`bridgeInputMode: 'auto'` 默认即 package；`src/bridge-mode.ts:49-51`）。**该前提现已验证**：adapter 在 0.3.0-rc.2 上 `verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17（见 §2.5）；剩余只需实测本方案**新增**的 `@obsidian` 源/上下文条组件。
- 若客户端半不可用：`@` 菜单不出现 `Obsidian` 组、上下文条不出现、自动关联不生效；不报错、不阻塞聊天。
- 仍可用的显式入口（P1，复用现有 `dsh-fill-draft`）：Obsidian 侧命令「引用当前笔记」→ 把 `@"<绝对路径>"` 作为可见文本填入 DSH 草稿（现有 `fill()` 的 merge 语义会把新行放在用户文字上方；用户可见、可删、不自动发送；发送后原生文件 chip/`@` 语义仍生效）。这一步不需要客户端半。
- 若宿主侧 `/state` 路由或 `systemPrompt.context` 在新版本不可用：特性自动探测失败即静默停用自动关联（仅打一条启动日志），`@` 显式路径仍可用。

---

## 2. 调研证据

### 2.1 DSH 0.3.0-rc.2 的输入框、`@` 与引用

| 事实 | 证据 |
|---|---|
| `/` 与 `@` 在光标处检测、分组菜单、来源注册与 pick 路由由 `ui-input-trigger` 统一实现 | `DSH_PKG\dsh-client-ui-input-trigger\README.md:12,28,32`；`src/core/detect.ts:54`（`@`）；`src/client/index.ts:59-86`（把 MenuView 挂进 `conversation.input.overlay`） |
| 来源注册是公开契约；`(trigger,name)` 唯一，重复抛错；返回精确 disposer | `src/client/contract.ts:12-18`；`src/client/service.ts:55-77`（`:57-59` 查重；`:61-70` 晚到来源通知；`:71-77` 摘除） |
| `InputTriggerSource` 的完整面：`candidates / onPick / header / matchSpace / matchEnter / matchClaim / warm / lexicon / openReference / codec` | `src/types.ts:33-34`（trigger 字符仅 `'/' \| '@'`），`:160-242` |
| 官方 `@` 文件/会话来源如何注册与插入 | `DSH_PKG\dsh-client-ui-reference\src\client\index.ts:57-60`（inject 列表），`:94-201`（source 定义；`:152-187` 的 `onPick` 返回 `insert`；`:188-193` openReference；`:194-197` codec 恒等序列化）；`:199-200` `inputTriggers.registerSource(source)` |
| 第三方/附加 `@` 组的现成模板（插件管理器的 `@plugin`） | `DSH_PKG\dsh-client-ui-plugin-manager\src\client\plugin-reference.ts:45-98`（`trigger:'@', name:'plugin', order:1, showGroupTitle:false`，`onPick` 返回 `insert`，`openReference`，恒等 codec）；`:126-143` 注册 + 自渲染 `conversation.user.text.node` |
| 原生文件引用文法：`@path` / `@"path with spaces"`；绝对路径保留主机路径；相对路径按工作区根解析；拒绝控制字符/引号 | `DSH_PKG\dsh-file-reference\src\grammar.ts:16-44`；`README.md:32` |
| `@file` 只是路径文本，不读内容；模型靠 `read` | `DSH_PKG\dsh-file-reference\README.md:12,36,68,103`；`src/index.ts:17` 的 `FILE_REFERENCE_PROMPT`（"use the read tool when its contents are needed, and do not claim to have inspected it before reading"） |
| 本地候选来源按 **Session cwd** 建索引，默认 5 万条、排除构建目录、不跟随目录符号链接；cwd 切换即重建 | `DSH_PKG\dsh-file-reference-local\README.md:28-30,44,52-54,128`；`src/index.ts`/`src/search.ts` |
| 会话引用（`@session`）在 `agent/pre-step` 里解析 canonical mention、重写为可读文本并**紧跟原消息**追加只读快照；是「显式 @ → 附带内容」的官方范式 | `DSH_PKG\dsh-session-reference\README.md:12,32,36,69-73,90`；`src/index.ts:144-188`；`src/types.ts:12-38,74-88` |
| 已发送消息里的文件 mention 渲染为 chip 前，用 `workspaceFiles.stat` 确认存在；`stat/read` 接受工作区外绝对路径（文件读不受工作区包含限制） | `DSH_PKG\dsh-client-ui-reference\README.md:44-46,80`；`src/client/FileReference.tsx:39-64`；`DSH_PKG\dsh-api-workspace-files\README.md:12,32,43,57,113` |
| 工作区文件读/看上限与行为：`read` 分页（`offset/limit`）、非文本拒绝、`maxFileBytes` 32 MiB；目录列举/目录 watch 限制在工作区内 | `DSH_PKG\dsh-api-workspace-files\README.md:47,57,78,160-162` |

**实测（TEMP 只读探针，2026-12-15，执行后已删除）**：用安装包里的 `formatFileMention` 与 `ui-reference` 的 `nextPath` 正则对 Vault 路径验证：

- `D:\Software\Obsidian\07 coding project\note.md` → `@"D:\Software\Obsidian\07 coding project\note.md"`；`nextPath` 命中 `start=4,end=53`，解析出 `path` 与 `label="note.md"`（去引号、尾标点处理正常）。
- 含中文与空格：`D:\Software\Obsidian\07 coding project\中文 笔记.md` → `@"…\中文 笔记.md"`；同样命中，`label="中文 笔记.md"`。
- `activeAtToken`：`@"` 打开时返回 `{quoted:true, query:'D:\\...'}`；已闭合引号后返回 `undefined`（预期，补全只在未闭合 token 上触发）。
- 反向：未加引号且含空格的手写 `@07 coding project/note.md` 不触发；`a@b.com` 不触发。

**结论**：Windows 盘符、反斜杠、空格、中文路径都可用原生 `@"..."` 表达，不需要自定义 mention 文法；这也保证发送后由官方 `fileReferenceRule`/`FileReference` 渲染成原生文件 chip。

#### 2.1.1 手输 `@D:/...` / `@D:\...` 能不能被模型读到？（直接结论）

**能，但它是「普通用户文本 + 原生提示词」机制，不是结构化文件内容附带。** 链路如下：

1. 只要 `@` 位于开头或空白之后，整段 `@D:/...`（无空格）或 `@"D:/path with spaces/note.md"` 就是一条合法 mention；`@` 前紧跟中文/字母（如 `改一下@D:/...`）不触发，需要空格。
2. 输入框只做补全建议；即使候选为空，**已输入的文本仍保留**。`@` 会弹出触发菜单（候选只来自 Session cwd，Vault 在工作区外时通常没有匹配），按 Esc 或继续输入空格即可；这不影响发送后的文本。
3. 发送时该 token 原样进入用户消息文本（无结构化字段）；Chat 用 `fileReferenceRule`（`(?<!\S)(@"[^"\n]+"|@[^\s]+)`）识别，并用 `workspaceFiles.stat` 确认存在后渲染成原生文件 chip——`stat` 接受工作区外绝对路径，所以 Vault 笔记能正常成 chip（失败则退回原样文本，不阻塞发送）。
4. 模型侧由 `FILE_REFERENCE_PROMPT` 告知：「`@` 前缀是用户显式引用的路径；绝对路径指向主机上的文件；需要内容时用 `read` 工具读取，未读不得声称已读」。DSH **不会**自动读文件或附带正文；只有模型决定调用 `read` 时内容才进入请求。
5. `read` 工具接受绝对路径，且**读不受沙箱限制**（`dsh-fs-sandbox` 只围栏写/改/删），所以 Vault 在工作区外也能读。**写/改仍受 `workspace-write` 限制**（见 §2.4）。

**因此**：手输 `@D:\Software\Obsidian\...\note.md` 是今天就能用的最稳路径（配合 `read` 与“改”的权限方案）；手输 `@D:/...` 正斜杠在 Node/Windows 上同样可读，但规范写法是 `formatFileMention` 产出的反斜杠/引号形式。限制：

- 含空格的路径**必须**用 `@"..."` 引号；未加引号只会匹配到空格前的片段；
- 手输不会看到 Vault 笔记候选（原生候选只索引 Session cwd）；想有候选，要么把会话工作区设为 Vault（方案 C），要么加自定义 `@` 源（§5.3，依赖客户端半）；
- `@当前笔记` / `@当前文件` 不是 DSH 原生语法；只有本插件 pre-step 主动识别时才有意义（WIP 方案），且 `@` 仍会触发原生菜单；
- 发送后是否真的“读到整篇”取决于模型是否调用 `read`；需要确定性时用 `full` 快照模式（可选）或让工作区=Vault + 原生 `@`。

### 2.2 会话上下文 / 文件内容附带 / 发送链路

| 事实 | 证据 |
|---|---|
| 输入框写入面：`InputActions` 暴露 `insertQuote / captureInsertion / insertText / setDraft / persistDraft / addAttachments / removeAttachment / pruneAttachments / submit`；**不直接暴露 addReferences**；`SessionInput`（`conversation.input.for(actx)`）另有 `addReferences/canInsertReferences` | `DSH_PKG\dsh-client-ui-conversation\src\client\contract\input.ts:277-306`（InputActions）、`:195-238`（SessionInput）；`:14-22` `ReferenceInsert`；`README.md:111` |
| 提交时引用 chip 由各自来源的 `codec.serialize` 展开为**普通文本**；引用码不是结构化消息字段 | `DSH_PKG\dsh-client-ui-conversation\src\client\input\prompt.ts:47-77`；`input\facade.ts:828-832`（`inputTriggers.serializeReference`）；`service.ts:239-320`（`sendSession`：附件 + text 合成 `content` 后 `session.prompt`） |
| 0.3.0 的 prompt 请求：`{requestId, sessionId, mode:'queue' \| 'steer', content: PromptContentPart[], clientTimeZone?}`；`content` 仅 text / image(data) / file(receiptId) | `DSH_PKG\dsh-api-session-controller\src\types.ts:71-79,269-277`；Remote `prompt` 在 `src/index.ts:281-305`；Client `session.ts:271-291`（`requestId ?? randomUUID()`） |
| 浏览器 Remote unary 走 HTTP POST；`/api/remote.mux` WebSocket 负责流/事件；`/api` 与升级都经 `webserver/authorize` | `DSH_PKG\dsh-client-connection\README.md:34,41-55`；`src/rpc-host.ts:81`（`browserPeer` principal=owner）、`:87-95`（栅栏） |
| 现有插件直发兜底 `sendTextToSession` 没有带 `requestId`（0.3.0 类型必填） | `REPO\src\dsh-api.ts:275-293`；对比上条。**不要把这个兜底当新功能主通道**；若保留，需补 `requestId`（+ 可选 `clientTimeZone`） |
| 运行时上下文（runtime context）是公开扩展点：`ctx.systemPrompt.context({name, order, text, interpolate?, required?})`；`text` 返回空串即不贡献；`AssembleContext.agent` 可用于按会话取值 | `DSH_PKG\dsh-system-prompt\src\index.ts:113-125`（PromptContext）、`:234-243`（内置顺序：WORKING_DIRECTORY 100、SANDBOX_POLICY 110、APPROVAL_POLICY 115、SUBAGENT_DELEGATION 120、HARNESS_SOURCE 200、WEB_SURFACE 210、PLUGIN_CLIS 220）、`:589-604`（`context()` 注册）；`DSH_PKG\dsh-agent\src\runtime-types.ts:19-21`（`AssembleContext.agent?: Agent`）；`dsh-working-directory-context\src\index.ts:41-47`（内置用法）、`dsh-sandbox-policy\src\index.ts:185-194`（用 `context.agent?.session` 按会话取值） |
| 运行时上下文只在快照变化时物化为一条 durable user-role 消息；未变化不重复；变化时声明替换旧快照；带 `<system-reminder>` 包裹 | `DSH_PKG\dsh-agent-loop\src\runtime-context.ts:76-92`（`:79` `deepEqualJson` 相同即 `undefined`；`:80-87` 首条/替换文案 + CLEARED；`:88-91` source `{kind:'runtime-context', form:'snapshot'}`）；`dsh-system-prompt\README.md:12,78,80,183-185` |
| 组装时机：每步 `preStep` 先 `assemble`，再 `agent/pre-step`；`requestStep` 里还会 `refreshContext` 后再准入 | `DSH_PKG\dsh-agent-loop\src\agent.ts:285-312`（`:296` assemble；`:298-307` pre-step 默认把 runtime context 附加到 claimed 消息后）、`:425-459`（`:433-437` refresh；`:447-459` runtime-context 消息只准入一次） |
| `agent/pre-step` 负载与决策：`{agent,messages,turn,step,signal,modelSelection}`；可返回 `{kind:'enter', messages}`；现有桥接已用它做隐藏编辑指令/去重台账 | `DSH_PKG\dsh-agent\src\runtime-types.ts:139-146,351`；`REPO\src\bridge.ts:1152-1174`（监听）、`:1405-1442`（判定与限额）、`:1436-1439`（协议与消息形态） |
| 用户消息 source：直接用户消息 `source.kind === 'user'`；其它来源（会话引用、运行时上下文、插件注入等）在 Chat 里投影为折叠的 context 行，而不是用户气泡 | `DSH_PKG\dsh-llm\src\message.ts:129-189`（`MessageSourceMap` 可扩展；user/model/tool/system-prompt）；`dsh-client-ui-chat\src\client\conversation-nodes\message.ts:96-111`（非 user → context 节点）；`ContextInjectionRow.tsx:31-94`（折叠 DisclosureRow，显示 producer 标签） |
| 附件（`dsh-attachment`）把非图片文件按字节原样存到 harness home 下、只读、只给模型一个只读路径；**从不自动删除**；与"改回 Vault"不兼容 | `DSH_PKG\dsh-attachment\README.md:12,40,71,120-121`；`dsh-client-file-upload\README.md:12` |
| 现有桥接拦截清单（**只做鉴权与上传补丁，不解析/不修改聊天发送体**）：`fetch`（加 Authorization）、`WebSocket/EventSource`（加 query token）、`XHR`（加 Authorization）、上传 Worker（url+token/header）、`window.__DSH_FILE_UPLOAD__` 兜底、`tapIndex` 注入脚本、`agent/pre-step` 隐藏编辑指令 + `agent.inbox` 去重台账 | `REPO\src\bridge.ts:348-405`（嵌入鉴权适配器）、`:745-750`（postMessage 入口）、`:1152-1174`（pre-step）、`:1363-1462`（注入协议/台账）、`:1384-1462`（限额）；`:1665-1696`（client.js/package 模式安装）；`src\bridge-toggle.ts:1-7`（总开关摘除） |
| 0.3.0 桥接事件级适配（已实证可用）：`webserver/authorize` prepend 放行 + `webserver/request` prepend 直发 index | `REPO\src\bridge.ts:984-1036`；本次隔离实例日志：`[dsh-obsidian-bridge] embed adapter: v3 adapter active (token len 43)` |
| 宿主路由公开 API：`ctx.webServer.register({kind:'exact' \| 'prefix', path, handler \| resource, auth})`；`auth:'required'` 需 live Peer；HTTP 请求先过 `webserver/request` 瀑布，再匹配、再 `auth`（`webserver/authorize` 决定） | `DSH_PKG\dsh-host-webserver\src\index.ts:94-125,520`；`README.md:59-67`；参考路由实现 `dsh-host-open-in-app\src\index.ts:170-185,226-249`（owner 校验、POST 限定、`content-type: application/json`、有界 body） |
| `@` 来源可用的 composer 插槽：`conversation.input.dock`（composer 上方整行、list、session 域；标准 props 含 `sessionId`、`inputActions`、`useInput` 等）；`conversation.composer.dock`（下方）；`conversation.input.left`（工具行左侧） | `DSH_PKG\dsh-client-ui-conversation\src\client\contract\slots.ts:305-329,409-425`；`DSH_PKG\dsh-cordis-client-runner\src\client\slot-catalog.ts:1824-1896`（含 `sessionId`、`inputActions` 与 `React.createElement` 示例）；现有桥接客户端半已挂 `conversation.input.left`（`REPO\src\bridge.ts:233-283`） |
| 客户端半协议与依赖：`window.__ModuleLoader__.load({id, factory: require => {…}})`；包清单需 `dsh.client.platform='web'` + `exports["./client"]`；`require("react")` 等基线模块在官方 bundle 中直接可用（不写入 `external`）；裸包名条目才会被装载器编入 `/plugins` | `DSH_PKG\dsh-client-modules\src\client\manifest.ts:238-258`（`dsh.client` 校验）、`:266-272`（`exactPackageSpecifier`）、`:451-468`（`__ModuleLoader__` 外观）、`src/index.ts:930-957`（扫描 `dsh.client`/`./client`）；`DSH_PKG\dsh-message-quotes\lib\client.js:2`（官方包同样 `require("react")`/`require("react/jsx-runtime")`，其清单无 `external`）；`REPO\src\bridge.ts:134-154,1665-1696`（桥接包清单与 package 安装） |

### 2.3 Obsidian 侧与现有插件能力

| 事实 | 证据 |
|---|---|
| 现有插件**没有** active file / editor-change 监视；只有文档级 `selectionchange`（选区→隐式行）与 `editor-menu` | `REPO\src\main.ts:1197-1212`（`onDocSelection`）、`:1156-1171`（仅当 `bridgeToObsidian==='auto'` 且面板已开才注册）；`:265-275`（editor-menu）；全仓 grep 无 `active-leaf-change`/`file-open`/`editor-change`/`vault.on` |
| 现有「选中文字 → DSH」：从活动编辑器取选区与路径，生成隐式行，经 `dsh-fill-draft` 写入 composer；`bridgeMessageFor` 已用 `workspace.getActiveFile()` + `adapter.getBasePath()` 拼绝对路径 | `REPO\src\main.ts:1018-1086`（发送）、`:1132-1145`（`bridgeMessageFor`）；`src\source-tag.ts:20-22`（隐式行格式） |
| 面板握手与下行配置：`dsh-bridge-ready` 时下发 `dsh-open-cfg`（vaultRoot）与 `dsh-kbd-cfg`；页面脚本 `window.__DSH_OBSIDIAN_BRIDGE__` 守卫；页面→宿主现有消息：`dsh-open-in-obsidian`、`dsh-wikilink`、`dsh-fill-ack`、`dsh-bridge-cap`、`dsh-ui-state` 等 | `REPO\src\main.ts:281-306`（ready 与下发；`:288-290` `bridgeEnabled` 门控）；`src\bridge.ts:696-702`（路径点击→打开）、`:729-731`（wikilink）、`:745-750`（message 入口）；`:777`（ready 上报） |
| 「Vault 内路径点击 → Obsidian 打开」已有 `openVaultTarget`，可复用为从 `@` 菜单/chip 打开 | `REPO\src\main.ts:953-975`（`openVaultTarget`，基于 `openLinkText`）；`:364-369`（`dsh-open-in-obsidian` 处理） |
| 桥接总开关（v3.2.0 WIP）：`bridgeEnabled` 关闭时忽略桥接上报、摘除补丁条目与 node_modules 链接（需重启 DSH 彻底卸载）；`bridgeToObsidian`=`off` 时关闭回流；`dsh-bridge-ready` 重置能力位与去重缓存 | `REPO\src\settings.ts:63,68,81,118-121`（默认：`bridgeToObsidian:'auto'`、`bridgeEnabled:true`、`bridgeInputMode:'auto'`）；`src\main.ts:287-290`（忽略上报）、`:1526+`（`applyBridgeEnabled`）；`src\bridge-toggle.ts:1-7,218-247`；`src\bridge-mode.ts:6,36-51` |
| Obsidian 事件与 API（官方 typings）：`workspace.on('active-leaf-change' \| 'file-open' \| 'layout-change' \| 'editor-change')`；`vault.on('modify' \| 'create' \| 'delete' \| 'rename')`；`metadataCache.on('changed')`；`getActiveFile()`、`activeEditor`、`getActiveViewOfType`、`getLeavesOfType`、`MarkdownView`、`vault.read/cachedRead`、`vault.process`、`Editor.getSelection/somethingSelected/getCursor/lineCount/replaceRange`；`TextFileView.requestSave()`（2s 去抖）与 `save(clear?)` | `REPO\node_modules\obsidian\obsidian.d.ts:8071`（active-leaf-change）、`:8078`（file-open）、`:8084`（layout-change）、`:8134`（editor-change）、`:7564`（modify）、`:7558/7570/7576`（create/delete/rename）、`:4453`（metadataCache changed）、`:7996`（getActiveFile）、`:7814`（activeEditor）、`:7989`（getActiveViewOfType）、`:8015`（getLeavesOfType）、`:4188`（MarkdownView）、`:7412/7420`（read/cachedRead）、`:7510`（process）、`:2450/2455/2475/2440/2470`（Editor）、`:7046-7081`（TextFileView.requestSave/save） |
| 现有 `@`/文件候选与工作区：DSH 会话工作区（cwd）决定 `@` 文件候选与相对路径解析；用户当前会话工作区是 `C:\Users\Lenovo\Documents\deepseek-harness\default-workspace`（本次运行环境），Vault 在 `D:\Software\Obsidian\...`，**在会话工作区之外** | `DSH_PKG\dsh-file-reference-local\README.md:30`；`DSH_PKG\dsh-working-directory\README.md`；本次会话环境变量（`DSH_WEB_URL=http://127.0.0.1:3080`、会话 cwd）与 `REPO` 路径 |

### 2.4 写权限与 Vault 绝对路径（关键）

| 事实 | 证据 |
|---|---|
| 默认沙箱策略：`workspace-write`；审批默认 `ask`（`DSH_PERMISSION_MODE` 可覆盖）；新会话按 preset 固定；preset 表含 `read-only/workspace-write/danger-full-access` | `DSH_PKG\dsh-base\cordis.patch.yml:259-296`（`:265` mode 默认 `workspace-write`；`:281` approval 默认 `ask`；`:283-295` preset 表） |
| Web/CLI 的 fs 后端是 `dsh-fs-sandbox`（不是 `fs-local`） | `DSH_PKG\dsh-base\cordis.patch.yml:563-566` |
| 读**不受**沙箱限制；`workspace-write` 只允许写会话工作区 / 显式额外可写根 / 平台临时目录；`read-only` 拒绝所有变更；`danger-full-access` 不围栏 | `DSH_PKG\dsh-fs-sandbox\README.md:12,48,52,77`；`dsh-tool-fs\README.md:28,48-52,76-92` |
| 给**单个 live Session** 增加一个 workspace-write 可写根是公开 API：`ctx.sandboxPolicy.registerWritableRoot(session, directory)`，返回精确 disposer；显式 dispose 或进程/服务结束即撤销；resume/fork 后需重挂；Windows 上只有 harness 文件工具认额外根（子进程不认）；`read-only` 仍只读 | `DSH_PKG\dsh-sandbox-policy\src\index.ts:264-281`；`README.md:55-59`（注意：实现里 effect 挂在 `sandboxPolicy` 服务自己的 context 上，桥接插件必须在自身停用时调用返回的 disposer，不能假设插件卸载会自动释放） |
| 额外可写根会进入模型可见的 `sandbox:policy` 运行时上下文（下次请求/log），且 `refreshContext` 在 pre-step 之后重新求值 | `dsh-sandbox-policy\src\index.ts:185-194`；`README.md:85-89`；`dsh-agent-loop\src\agent.ts:433-437` |
| `read` 工具默认分页：`readLimit=2000` 行、`readMaxLineLength=2000` 字符、`readMaxBytes=51200` 字节；有分页 footer | `DSH_PKG\dsh-tool-fs\README.md:48,67-69,215` |
| 读前写/编辑策略（observation policy）**默认关闭**（`fs-observation-policy` 在 base 中 `disabled: true`）；因此 `edit` 不强制先 `read`——我们的协议文案要自己要求先读 | `DSH_PKG\dsh-tool-fs\README.md:42` |
| 权限选择器/Full access 存在（用户可切 preset）；审批是 DSH 原生 ask 流程 | `DSH_PKG\dsh-permission-presets\README.md:12,41-53`；`dsh-user-approval\README.md:12,40-60` |

**结论（写 Vault 的三条路，按推荐度）**：
1. **上下文条「允许写入」+ `registerWritableRoot`**（推荐；仅 live session、仅 fs 工具、可撤销、不改变全局 preset）；
2. 用户把会话权限切到 **Full access**（`danger-full-access`，审批 `never`；范围大，慎用）；
3. 保留默认 `workspace-write + ask`，让模型在首次被拒后按 DSH 的 escalation 提示**逐次审批**（最保守，但每次写入都要点确认，体验差）。
另外：**把 DSH 工作区设为 Vault**（方案 C）可让写权限、`@` 文件列表、`read`/`grep` 全部原生成立，是零授权代码的选项，但会改变会话工作区。

### 2.5 隔离实例实证（`0.3.0-rc.2`，端口 `3187`，临时 `DSH_HOME`，已关闭清理）

做法：把当前 `src/bridge.ts` 用 `scripts/gen-bridge-into.mjs <临时home> web package` 写成 **package 模式**（裸包名条目 + `client.js` + `node_modules` 链接），用全局 `dsh` 的 `lib/bin.js web --port 3187 --no-open` 启动独立实例（`DSH_HOME` 指向临时目录），Node 直连取 token/ cookie 读页面与 boot graph。`3080` 的 Node 进程全程未动（结束前核对仍在监听）。

| 观测 | 结果 |
|---|---|
| 启动日志 | `[dsh-obsidian-bridge] apply called`、`dsh web: http://127.0.0.1:3187/?token=…`、`[dsh-obsidian-bridge] embed adapter: v3 adapter active (token len 43)` |
| `GET /?token=<T>` | 303 + `Set-Cookie: dsh-auth-…`（同既有适配结论） |
| `GET /`（带 cookie） | 200，75,935 bytes；含 `__DSH_EMBED_TOKEN__` 与桥接脚本 `__DSH_OBSIDIAN_BRIDGE__`（说明 V3 直发 + tapIndex 注入生效） |
| `globalThis["__DSH_BOOT__"]` | `release:{version:'0.3.0-rc.2',commit:'7196f87'}`，`rev=5bfbd6c49ad7`，**95 个 entries / 3 个 batches**；含 `@deepseek-ai/dsh-client-ui-input-trigger`、`-ui-reference`、`-ui-conversation`、`-ui-chat`、`-ui-plugin-manager`、`-ui-workspace`、`-ui-attachment` 等全部官方客户端 |
| 桥接客户端半 | **进入 boot graph**：`{id:'dsh-obsidian-bridge', url:'plugins/??dsh-obsidian-bridge/client.js&rev=7707c5032209', rev:'7707c5032209'}`，与官方 UI 包同处 application batch；URL 返回 **200 / 1,930 bytes**，内容含 `__ModuleLoader__.load` 与 `actions.setDraft` |
| 说明（11:25 前） | 本文独立探针证明**装载器认得 package 模式的桥接客户端半并已编入页面 boot 图**；当时「是否真正激活」尚未验 |
| **adapter 实测（11:30 回报）** | `verify-package-mode` **10/10**（静态落盘形状）；`verify-setdraft-e2e --bin <全局 0.3.0-rc.2 bin> --timeout 600` **17/17**（0.3.0-rc.2，真 Chrome headless + iframe 面板）：`__DSH_BOOT__.entries` 含裸包名 `dsh-obsidian-bridge`、`window.__DSH_BRIDGE_SET_DRAFT__` 为函数、回执 `note=setdraft / sd=true / had=false`、不抢焦点、取消框选走模型层。**结论：package 模式客户端半在 0.3.0-rc.2 能加载并激活，slots/inputActions 链路可用。** 注意该 e2e 的 iframe 地址**只带 token、未带 `ob=1`**（走 303+cookie 同站路径）；真正 Obsidian **跨站 iframe** 的凭据路径另由 `verify-embed` **11/11** 覆盖。两者分别证明「客户端半激活」与「跨站准入」，不要互相替代 |

---

## 3. 安全与体验设计

### 3.1 上下文附带原则（针对「自动注入消息分散模型注意力」）

1. **只有用户显式操作或可见关联才进入模型**：
   - 默认 `activeNoteContext='on'` 时，当前笔记作为 **runtime-context 一条**（不是聊天消息）随快照变化出现；用户可一键关；关闭后不出现。
   - 不按每条消息重复注入同一笔记；同一路径/内容不产生新快照（`deepEqualJson` 去重）；仅在切换笔记、关联开关变化或快照被压缩移除后重新出现。
   - 选区编辑继续走现有 BRIDGES 隐式行 + pre-step 隐藏指令；**含选区隐式行的消息跳过当前文章上下文注入**，避免双指令与 `windowHasInject` 误判（见 §5.5）。
   - `full` 全文快照是**显式可选模式**（默认关），一条、有界、按 `path+contentHash` 去重，且只在 `surface` 不再保留旧快照（压缩后）或内容变化时重发。
2. **不做**：不清空/改写草稿、不自动发送、不往每条消息追加隐藏文本、不拦截发送 RPC、不自动弹模态框。
3. **可见性**：composer 上方上下文条始终告诉用户「当前关联的是哪篇」；`@` 菜单显示 Obsidian 组；运行时上下文在对话中以折叠 Context 行呈现（可展开）；工具调用/审批照常可见。

### 3.2 隐私与数据边界

| 数据 | 去向 | 默认 |
|---|---|---|
| 当前笔记路径、标题、已打开笔记路径 | Obsidian 渲染进程 → iframe postMessage → 客户端半 → 同源 `POST /_dsh-obsidian/state` → DSH 宿主内存；随后**路径/标题**进入模型请求（runtime context 或用户消息里的 `@`） | 开（可关）；同一机器内的 loopback；路由仅 owner peer 可达 |
| 笔记正文 | **默认不经过**桥接/postMessage/状态路由；模型调 `read` 时才读盘并进入模型请求；或用户显式开 `full` 模式时由宿主在发送时读盘并作为上下文消息附带 | 默认仅按需 |
| 笔记修改 | 仅 DSH fs 工具写盘（受沙箱/授权/审批约束）；Obsidian 只监听重载 | 插件自身不写正文 |
| 状态缓存 | 只在 DSH 进程内存，不写文件；TTL 30 分钟；页面关闭/桥接关闭后过期；`POST` 只接受白名单字段，不接收正文 | — |
| 日志 | 不记录笔记路径/标题（只记计数/错误码）；现有 diag 日志不受影响 | — |

补充：
- 用户在上下文条关掉「随消息关联」后，`armed=false` 上行 → runtime context 条目消失；显式 `@` 仍可用。
- `full` 模式开启时，上下文条应显示「附带全文（≤N 字）」，并在设置项说明「正文将随消息发送给模型」。
- `bridgeEnabled=false` 或 `bridgeToObsidian='off'` 时：main 不发送 `dsh-vault-state`；`@` 源在 state 缺失/`enabled:false` 时返回空；不产生任何自动关联；重新开启后恢复（面板 ready 会重发状态）。
- 面板关闭：iframe 销毁 → 客户端半消失 → 不再上行；宿主状态由 TTL 清理（30 分钟）。重新打开面板会重新上行。不写磁盘，故无残留。

### 3.3 大文件、路径越界与输入校验

- **不传正文**（默认），大文件由 `read` 的分页/上限处理（2000 行 / 2000 字符每行 / 51,200 字节每次；模型可 `offset` 续读）。
- `full` 模式：宿主 `readFileSync` 前先 `stat`；只接受 `.md/.markdown/.txt`（可配置），跳过二进制/过大文件（如 > 1 MiB 仅给路径）；快照上限默认 `24,000` 字符且最多 `600` 行（超出标注「已截断：剩余用 read offset=…」）；`JSON`/`canvas` 不做全文默认。
- 路径校验（宿主 + Obsidian 双侧）：必须是绝对路径；`normalize`（`\`→`/`、折叠 `.`/`..`、去尾斜杠）；Windows 比较大小写不敏感；必须落在上报的 `vaultRoot` 内；拒绝 NUL/控制字符；`stat` 必须是常规文件（不跟随越界符号链接：`realpath` 后仍需在 vault 内；读路径可接受 vault 内符号链接，越界拒绝）；`vaultRoot` 必须存在且为绝对路径。
- `@` 候选只来自 Obsidian 上报的 `active + open` 列表（≤ 30 条），**不把整个 Vault 的文件索引发给页面**；查询过滤在浏览器内存完成。
- 状态路由：`POST` only；`content-type: application/json`；body ≤ 16 KiB；字段/长度/类型白名单；`sessionId` ≤ 128；`open` ≤ 50；只接受元数据；`inactive:true` 清除该 session；失败返回 4xx 不泄露路径。
- 鉴权：路由 `auth:'required'` + `peer.principal.kind === 'owner'`；嵌入 iframe 的请求由现有 V3 适配器凭 Bearer 放行（`REPO\src\bridge.ts:984-1036`）；浏览器直开页面走 DSH 自己的 cookie/owner Peer。**不放宽**现有 `webserver/authorize` 判据（仍只认 `ob=1`+token 或 `Bearer <token>`）。
- 不注册 `{global:true}` 监听器；路由注册放在 `ctx.inject(['webServer'], ...)` 内并由 `httpCtx.effect` 持有，插件卸载即移除。

### 3.4 写入、刷新与冲突

- **只由 DSH 工具写**：`edit`/`write` 走 `dsh-fs-sandbox` 原子写；换行/编码等文件格式由 fs 提供方按原文件处理（`dsh-tool-fs`）。插件侧**不**用 `vault.modify`/`vault.process`/`editor.setValue` 回写。
- **刷新依赖 Obsidian 原生外部改动处理**：`vault.on('modify')` 被 DSH 写入触发后，Obsidian 会对打开的笔记重载（若用户未在此文件中编辑）。`VaultNoteWatcher` 收到 `modify` 后重采样状态、上行；运行时上下文只含 path/title，**不会因保存/行数变化而反复更新快照**。
- **未保存草稿**：Obsidian 自动保存有约 2s 去抖（`TextFileView.requestSave` 文档："Debounced save in 2 seconds"，`obsidian.d.ts:7054-7059`）。若用户在 Obsidian 刚打完字、立刻到 DSH 发修改请求，磁盘内容可能滞后最多约 2 秒。缓解（按优先级）：
  1. P1：在 `active-leaf-change` 从 `MarkdownView` 切到 DSH 面板时调用一次 `view.requestSave()`（或对脏视图 `save()`）——这是用户主动切换触发的保存，且本来就自动保存；不改变内容。实测真机确认无副作用后启用。
  2. 状态里带 `dirty`（比较 `editor.getValue()` 与 `vault.cachedRead`，在切换/去抖后计算），上下文条提示「笔记有未保存改动」；`full` 模式不附带旧快照，并允许协议提示「以 read 为准」。
  3. 极端情况：DSH 写入后 Obsidian 若因本地未保存改动未重载，用户可重开笔记；插件**绝不**用编辑器 API 强行覆盖，避免数据丢失。
- **冲突策略**：同一篇笔记避免「DSH 写的同时用户在 Obsidian 改」。`allowWrite` 默认关；开启后建议上下文条显示「可写」，`full` 模式协议要求写前 `read`。不实现锁/租约（复杂度高、体验打断）。
- **删除/重命名**：`vault.on('delete'|'rename')` 更新状态；若当前笔记被删/移走，状态 `active:null` 或新路径；`@` 菜单不再列出；`full` 模式在 `readFileSync` 失败时不附带并只留路径/错误一行（不阻塞请求）。
- **回滚**：Obsidian 设置关掉 `activeNoteContext`/`allowWrite` → 下一次状态上行即生效（自动关联、授权撤销）；桥接总开关关 → 忽略上报、重启后卸载插件（`REPO\src\main.ts:287-290`、`src\bridge-toggle.ts`）；`@` 源随客户端半卸载而消失（`ctx.effect` disposer）。

---

## 4. 方案对比

> 另有并行 WIP 的「**方案 0**：Obsidian 写 `active-file.json` + DSH pre-step inbox 提示 + `@当前笔记` 文字约定」，见 §0.1；它是 A 的最小变体（不依赖客户端半、无新路由），但缺写权限、每消息注入、`@` 非原生、全局状态等。下表按「目标形态」比较；建议保留方案 0 作 P0 主干并补齐 §0.1 列出的差距，再用 A 的 `@` 源/上下文条/运行时上下文升级。

| 维度 | **A：原生 `@` 源 + 运行时上下文 + 可见上下文条（推荐）** | B：桥接层发送时附加（拦截 RPC / 自动填草稿） | C：DSH 工作区设为 Vault（可选部署） | D：把当前笔记作为附件上传 | E：替换/扩展 `fileReferences` provider |
|---|---|---|---|---|---|
| 自动关联当前文章 | 运行时上下文（一条、去重、无消息刷屏） | 每轮注入或改草稿 | 需另做 A 的监视部分 | 每轮需上传/附回执 | 需另做监视 |
| `@` 体验 | 原生菜单新增 `Obsidian` 组，原生 chip + 原生文件规则 | 可自动填 `@path`（可见但会改草稿） | 原生 `@` 文件菜单直接列 Vault（含所有文件） | 不解决 `@` | 原生 `@` 文件菜单可列 Vault，但需替换单例 provider |
| 改动面 | 中：新增 `active-file.ts`、bridge 注入源/客户端半/宿主半、设置 | 中：拦截 fetch body 或改草稿；无需新 UI | 小（配置/引导）+ 仍需 A 的监视 | 中（上传/回执/草稿附件） | 大（替换服务/索引/生命周期，与 `file-reference-local` 冲突） |
| 依赖官方接口 | `inputTriggers.registerSource`、`systemPrompt.context`、`webServer.register`、`sandboxPolicy.registerWritableRoot`、`slots`、`agent/pre-step`（均有源码证据） | 依赖 `/api/session/prompt` 的 HTTP 路径与 body schema（版本敏感） | 仅工作区/原生 `@`/沙箱（最稳） | `dsh-attachment`/`dsh-client-file-upload` / prompt receipt | `FileReferenceService` 单例语义（侵入） |
| 版本风险 | 中：接口在 0.3.x 可能演进；客户端半激活待验 | 高：任何 RPC 字段变化都可能静默失效 | 低 | 中 | 高 |
| 隐私/Token | 默认只传 path/title；正文按需 `read`；full 可选 | 隐藏文本/正文进入用户消息，难审计 | 同 A；Vault 文件索引在本地 | 正文副本落 harness home（永不自动删） | 同 C |
| 写权限 | 默认审批；可选 `registerWritableRoot`；或 Full access | 与 A 相同 | **原生 workspace-write 内**，无需授权（若会话工作区=Vault） | 无法写回原子稿 | 同 C |
| 与用户抱怨的关系 | 不自动写、不自动发消息；上下文条可见可关 | 正是"自动注入/改草稿"风险 | 改变用户工作区，需用户主动选择 | 自动落盘副本，易被视作"自动落盘" | 索引整个 Vault 进菜单可能噪音大 |
| 回滚 | 设置/总开关即停；无生产数据副作用 | 移除拦截即可，但可能遗留被改写的消息 | 切回原工作区 | 已存附件无法自动清理 | 卸载即恢复原 provider |
| 结论 | **推荐** | 仅作显式降级（填草稿），不做 RPC 拦截 | **给用户的备选部署建议**（Vault 重度用户） | 不推荐 | 不推荐 |

**推荐落地顺序**：A 的 P0（Obsidian 监视 + 状态路由 + 客户端 `@` 源 + 上下文条 + runtime-context + pre-step 写根/去重）→ P1（`full` 模式、dirty/save 处理、自定义 sent-text chip 点击在 Obsidian 打开、Vault 全量搜索）→ 并行给用户的选项 C（文档/设置提示：把工作区指向 Vault 可免授权写）。

---

## 5. 推荐方案 A 详细设计

### 5.1 数据流

```
Obsidian 主进程                               DSH Web 页面（iframe）                          DSH 宿主进程
┌──────────────────────┐  postMessage     ┌──────────────────────────────┐  POST /_dsh-obsidian/state  ┌─────────────────────────┐
│ VaultNoteWatcher     │ dsh-vault-state  │ 页面脚本: __DSH_OBSIDIAN_CTX__ │ ───────────────────────────▶ │ 桥接宿主插件             │
│ (active/open 元数据)  │ ───────────────▶ │ + CustomEvent                │   (Bearer/owner, 16KiB)       │ Map<sessionId,state> TTL │
│ main.ts              │                  │ 客户端半:                     │                              │ systemPrompt.context     │
│  ── 选区/打开 原有链路 │ ◀─────────────── │  · @ 源 obsidian             │ ◀─────────────────────────── │  '/obsidian:active-note' │
└──────────────────────┘ dsh-open-in-     │  · 上下文条 + 两个开关         │   runtime-context (仅在变化时)  │ agent/pre-step: 写根/快照  │
                          obsidian         └──────────────────────────────┘                              └─────────────────────────┘
                                                                                                                 │
                                                                                      模型请求（read/edit 绝对路径）──▶ DSH fs 工具 ──▶ Vault 磁盘
                                                                                                                 │
                                                                                      Obsidian 文件监听自动重载 ◀── vault.on('modify') ──┘
```

### 5.2 状态结构与 postMessage 协议

Obsidian → iframe（新增 `dsh-vault-state`；`state:null` 表示停用/清空）：

```ts
export interface VaultNoteRef { path: string; title: string; basename: string }
export interface VaultStatePayload {
  v: 1
  enabled: boolean                 // activeNoteContext 且 bridge 可用
  vaultRoot: string                // adapter.getBasePath()，'' 表示不可用
  active: VaultNoteRef | null      // 当前 Markdown 笔记（或 null）
  open: VaultNoteRef[]             // 已打开的 Markdown 叶子（去重、≤30）
  defaults: {
    attach: boolean                // 设置默认：随消息关联
    allowWrite: boolean            // 设置默认：允许写入
    contentMode: 'path' | 'full'   // 设置默认：是否附带全文快照
  }
  updatedAt: number
}
```

- `main.ts` 只在 `bridgeEnabled && bridgeToObsidian !== 'off' && bridgeReady && frame` 时发送；去重（相同 JSON 不重发）；`dsh-bridge-ready` 时重置去重并立即发一次；面板重建后由 ready 重新同步。
- 新增 iframe → parent 的 `dsh-vault-request`（可选；页面/客户端半在挂载时主动请求一次当前状态，避免时序错过）。
- 客户端半 → 宿主状态（新增路由 `POST /_dsh-obsidian/state`，JSON）：

```ts
export interface VaultSessionState {
  sessionId: string
  vaultRoot: string
  active: VaultNoteRef | null
  open: VaultNoteRef[]
  armed: boolean          // 本会话是否随消息关联（覆盖 defaults.attach）
  allowWrite: boolean     // 本会话是否允许 DSH 写 Vault（覆盖 defaults.allowWrite）
  contentMode: 'path' | 'full'
  enabled: boolean
  inactive?: boolean      // true = 清除该 session
  clientTime: number
}
```

- 不再传正文/哈希；`full` 模式由宿主在发送时读盘（保证最新、可校验）。
- 路由响应 `{ok:true}` 或 4xx；客户端忽略失败（自动关联静默降级，不弹窗）。

### 5.3 客户端半：`@` 源（在 `bridgeClientSource()` 中追加）

```js
// 仅当该包能 require('react') 时用 React；@ 源本身不需要 React。
function formatVaultMention(path) {          // 与 TS 侧 formatVaultMention 同逻辑（parity 测试）
  var s = String(path || '')
  if (!s || /[\u0000-\u001f\u007f-\u009f"]/.test(s)) return null
  return /\s/.test(s) ? '@"' + s + '"' : '@' + s
}
function basename(p) { var a = String(p || '').split(/[\\/]/).filter(Boolean); return a.length ? a[a.length - 1] : '' }
function createObsidianSource() {
  return {
    trigger: '@',
    name: 'obsidian',            // 与官方 reference/session/plugin 不重名（重复会被 service 抛错）
    order: -1,                   // 菜单里排在最前（官方 reference 默认 0、plugin 为 1）
    showGroupTitle: false,
    async candidates(_session, req) {
      var st = window.__DSH_OBSIDIAN_CTX__
      if (!st || !st.enabled || !st.vaultRoot) return []
      var q = String(req && req.query || '').trim().toLowerCase()
      var seen = {}, out = []
      function add(note, active) {
        if (!note || !note.path || seen[note.path]) return
        seen[note.path] = 1
        var title = note.title || basename(note.path)
        var mention = formatVaultMention(note.path)
        if (!mention) return
        if (q && (title + ' ' + note.path).toLowerCase().indexOf(q) < 0) return
        out.push({
          name: note.path,
          label: (active ? '当前笔记 · ' : '') + title,
          description: note.path.replace(/[\\/][^\\/]+$/, ''),
          icon: 'file',
          section: 'Obsidian',
          value: JSON.stringify({ path: note.path, label: title, mention: mention }),
        })
      }
      add(st.active, true)
      for (var i = 0; i < (st.open || []).length; i++) add(st.open[i], false)
      return out
    },
    onPick: function (pick) {
      var v = {}; try { v = JSON.parse(pick.candidate.value || '{}') } catch (_) {}
      if (!v.mention) return undefined
      return { insert: { source: 'obsidian', ref: v.mention, label: v.label || basename(v.path), appearance: 'file', clipboardText: v.mention } }
    },
    openReference: function (_session, ref) {
      if (!ref || ref.appearance !== 'file') return false
      var path = ref.ref.slice(1).replace(/^"|"$/g, '')
      try {
        if (window.top !== window.self) { window.parent.postMessage({ type: 'dsh-open-in-obsidian', path: path }, '*'); return true }
      } catch (_) {}
      return false
    },
    codec: { clipboardText: function (ref) { return ref }, serialize: function (ref) { return Promise.resolve(ref) } },
  }
}
// apply(ctx) 中（保持 inject 仍只有 ['slots']；用可选注入，不因缺 inputTriggers 让整个客户端半失败）
ctx.inject(['inputTriggers'], function (scope) {
  try { scope.effect(function () { return scope.inputTriggers.registerSource(createObsidianSource()) }, 'dsh-obsidian: @ source') } catch (_) {}
})
```

说明：
- `ref` 直接存 mention（与官方 `ui-reference` 一致）；`codec` 恒等序列化。发送后由官方 `fileReferenceRule` + `FileReference` 渲染/判存在（`workspaceFiles.stat` 支持工作区外绝对路径）。
- **不需要**自定义 `user.text.node` 渲染器；发送后走原生文件 chip。若产品希望「点击 chip 在 Obsidian 打开」而非 DSH 侧栏预览，可在 P1 注册 `order < 30` 的 `UserTextRule` + `conversation.user.text.node` key 组件（参考 `plugin-reference.ts:22-30,140-142`），本期不做。
- 若菜单想显示「未连接 Obsidian」提示，不返回不可选行（菜单无 disabled 语义），直接返回 `[]`，避免噪音。

### 5.4 客户端半：上下文条（`conversation.input.dock`）

- 注册：`{ name:'conversation.input.dock', id:'obsidian-context', order: 20, inject: (sessionId) => ({ sessionId, store }) }`；组件用 `require('react')` 的 `createElement/useState/useEffect`（官方 bundle 同样 `require("react")`，如 `dsh-message-quotes/lib/client.js:2`）。
- 内容（仅当 `state.enabled`）：
  - `Obsidian 当前笔记：<title>`（或「未打开 Markdown 笔记」）；
  - 「随消息关联」开关（默认 `defaults.attach`，按 session 存 `localStorage`）；
  - 「允许写入」开关（默认 `defaults.allowWrite`，按 session 存 `localStorage`；文案提示"仅当前会话；只影响 fs 工具"）；
  - 一行小字：「正文不会被自动发送；模型按需读取」或（full 模式）「附带全文 ≤24k 字」。
- 状态同步：组件挂载、`dsh-obsidian-state` 事件、开关变化时 → `POST /_dsh-obsidian/state`（带 sessionId、armed、allowWrite、contentMode）；每 10 分钟心跳一次保持 TTL；`pagehide` 时用 `keepalive` 发 `inactive:true`（尽力而为；失败由 TTL 兜底）。
- 首次挂载时若 `window.__DSH_OBSIDIAN_CTX__` 尚未到达：仍渲染占位/隐藏；收到事件后显示。可用 `dsh-vault-request` 主动拉一次。
- 不自带 `<style>` 依赖：注入一次 `#dsh-obsidian-ctx-css` 的极简样式（用 `currentColor`/主题变量，避免写死浅色）；或复用 `dsh-client-ui-primitives` 的 `Button`/`ReferenceChip`（可选）。

### 5.5 宿主半（`bridgePluginSource()` 的增量）

#### 5.5.1 状态路由（内存、owner-only）

```js
const NOTE_STATES = new Map()      // sessionId -> { state, at }
const NOTE_TTL_MS = 30 * 60 * 1000
const NOTE_MAX_BODY = 16384

function noteStateOf(sessionId) {
  const e = NOTE_STATES.get(sessionId)
  if (!e) return null
  if (Date.now() - e.at > NOTE_TTL_MS) { NOTE_STATES.delete(sessionId); return null }
  return e.state
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}
function readBoundedJson(req, limit) { /* 累积 data，超限 destroy/抛错；end 后 JSON.parse */ }

// 在 apply(ctx) 的 ctx.inject(['webServer'], httpCtx => { ... }) 内：
httpCtx.effect(() => httpCtx.webServer.register({
  kind: 'exact',
  path: '/_dsh-obsidian/state',
  auth: 'required',
  handler: async (req, res, peer) => {
    if (!peer || peer.principal.kind !== 'owner') return sendJson(res, 403, { error: 'forbidden' })
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' })
    const type = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase()
    if (type !== 'application/json') return sendJson(res, 415, { error: 'content-type' })
    let input
    try { input = JSON.parse(await readBoundedJson(req, NOTE_MAX_BODY)) } catch (_) { return sendJson(res, 400, { error: 'bad-json' }) }
    const st = normalizeVaultSessionState(input)   // 纯函数：白名单/长度/路径越界校验；不读文件；不含正文
    if (!st) return sendJson(res, 400, { error: 'bad-state' })
    if (st.inactive) NOTE_STATES.delete(st.sessionId)
    else NOTE_STATES.set(st.sessionId, { state: st, at: Date.now() })
    return sendJson(res, 200, { ok: true })
  },
}), 'dsh-obsidian: vault state route')
```

- `normalizeVaultSessionState` 校验：`sessionId` 1..128；`vaultRoot` 绝对；`active.path`（若在）绝对且在 vault 内；`open` ≤ 50；`armed/allowWrite/enabled` 布尔；`contentMode ∈ {'path','full'}`；字符串长度上限（path ≤ 1024、title ≤ 256）。任何不合法 → 丢弃整包（不部分信任）。
- 不记日志路径；可记一次 `[dsh-obsidian-bridge] note state: enabled/disabled`（无路径），便于诊断。
- 路由路径 `/_dsh-obsidian/state` 为 exact，避免与 `/api`、`/plugins`、SPA fallback 冲突；`webServer.register` 重复注册会抛错 → 用 `effect` 持有，单插件只注册一次。

#### 5.5.2 运行时上下文（「自动关联当前文章」的核心）

```js
const NOTE_CONTEXT_NAME = 'obsidian:active-note'
const NOTE_CONTEXT_ORDER = 130          // 内置：WORKING_DIRECTORY=100, SANDBOX_POLICY=110, APPROVAL=115, SUBAGENT=120；之后、HARNESS_SOURCE=200 之前

function noteRuntimeText(sessionId) {
  const st = noteStateOf(sessionId)
  if (!st || !st.enabled || !st.armed || !st.active || !st.vaultRoot) return ''
  const path = st.active.path, title = st.active.title || ''
  return 'Obsidian 当前打开的笔记：' + JSON.stringify(path) + (title ? '（' + title + '）' : '') + '。' +
    '当用户说「这篇 / 当前笔记 / 当前文章 / this note」时，指这份文件；需要内容或行号时用 read 工具读取该绝对路径，不要凭记忆断言内容；' +
    '只在用户明确要求修改时用 edit/write 写入该绝对路径，只改相关部分，保留 frontmatter、空行与缩进，完成后说明改动范围；涉及删除、搬移、合并前先确认。' +
    '本轮用户消息中 @ 的路径优先于本行；本行仅说明 Obsidian 当前打开的文件，并随当前文件或关联开关变化更新。'
}

// apply(ctx) 中：
ctx.inject(['systemPrompt'], (sp) => {
  sp.effect(() => sp.systemPrompt.context({
    name: NOTE_CONTEXT_NAME,
    order: NOTE_CONTEXT_ORDER,
    interpolate: false,
    // required 默认 false（尊重 includeRuntimeContext / suppressRuntimeContext）；如需强制可见可设 true
    text: (context) => {
      const session = context && context.agent && context.agent.session
      return session === undefined ? '' : noteRuntimeText(String(session.id))
    },
  }), 'dsh-obsidian: current note runtime context')
})
```

- 关键保证（源码已核）：文本为空 → 不贡献；快照未变 → `RuntimeContextProjection.project` 返回 `undefined`，**不追加消息**；变化 → 追加一条 `<system-reminder>` 快照并声明替换旧快照；只在第一次尝试准入一次（`agent.ts:445-459`）。
- 文本故意**只依赖 path/title**（不依赖 mtime/行数/内容哈希）→ 用户保存/打字/DSH 写入导致的行数变化不会反复刷新快照；切换笔记/开关才变。
- 不改 system prompt 常驻段（不动 KV 前缀）；仅动态运行时上下文变化。

#### 5.5.3 `agent/pre-step` 增量：写权限 + 可选全文 + 去重

```js
const NOTE_WRITABLE = new Map()          // sessionId -> { root, dispose }
const NOTE_DONE = new Map()              // messageId -> at：同一条用户消息只附带一次（防 pre-step 重试重复）

function collectVaultMentions(messages, vaultRoot, cwd) {
  if (!vaultRoot) return []
  const out = []
  for (const m of messages || []) {
    if (!m || !m.source || m.source.kind !== 'user') continue
    const text = (m.content || []).map(c => c && c.type === 'text' ? c.text : '').join('')
    const re = /(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
    let hit
    while ((hit = re.exec(text)) !== null) {
      let raw = hit[0]
      if (!raw.startsWith('@"')) raw = raw.replace(/[.,;:!?，。；：！？]+$/u, '')
      let p = raw.slice(1).replace(/^"|"$/gu, '')
      if (!/^[A-Za-z]:[\\/]|^\//.test(p)) p = resolvePath(cwd || '', p)
      p = normalizeVaultPath(p)
      if (isVaultPath(vaultRoot, p) && isRegularFile(p)) out.push({ path: p, label: basename(p) })
    }
  }
  return uniqueByPath(out)
}

function ensureVaultWriteGrant(ctx, agent, st) {
  const sp = ctx.get('sandboxPolicy')
  const sessionId = String(agent.session.id)
  const cur = NOTE_WRITABLE.get(sessionId)
  const want = st && st.enabled && st.allowWrite && st.vaultRoot
  if (!want) {
    if (cur) { try { cur.dispose() } catch (_) {} ; NOTE_WRITABLE.delete(sessionId) }
    return
  }
  if (!sp || typeof sp.registerWritableRoot !== 'function') return
  if (cur && cur.root === st.vaultRoot) return
  if (cur) { try { cur.dispose() } catch (_) {} ; NOTE_WRITABLE.delete(sessionId) }
  try { NOTE_WRITABLE.set(sessionId, { root: st.vaultRoot, dispose: sp.registerWritableRoot(agent.session, st.vaultRoot) }) } catch (_) {}
}

async function bridgeNotePreStep(ctx, agent, decision) {
  const sessionId = String(agent.session.id)
  const st = noteStateOf(sessionId)
  ensureVaultWriteGrant(ctx, agent, st)               // 无论是否附带全文，都按开关授予/撤销
  if (!st || !st.enabled) return decision
  const messages = decision.messages || []
  const explicit = collectVaultMentions(messages, st.vaultRoot, agent.session.header && agent.session.header.cwd)
  const auto = st.armed && st.active ? [{ path: st.active.path, label: st.active.title || basename(st.active.path) }] : []
  const notes = explicit.length ? explicit : auto
  if (!notes.length) return decision
  if (st.contentMode !== 'full') return decision            // 默认：不附带正文（runtime context / 用户文本已足够）

  // 可选 full 模式：一次消息至多附带 2 篇；与选区隐式行互斥（选区协议已覆盖）
  const hasSelection = messages.some(m => m && m.source && m.source.kind === 'user' &&
    (m.content || []).some(c => c && c.type === 'text' && BRIDGE_LINE_RE.test(c.text)))
  const pending = agent.inbox && Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep : []
  const nodes = agent.session && agent.session.surface && Array.isArray(agent.session.surface.nodes) ? agent.session.surface.nodes : []
  const noteSigOf = (x) => { try { const s = x && x.source; return s && typeof s.summary === 'string' ? s.summary : '' } catch (_) { return '' } }
  const sigs = new Set([...pending, ...nodes].map(noteSigOf).filter(Boolean))
  // 同一步里若已有本插件附带的同 sig 快照（或同一条消息已附带过），不重复；surface 丢快照（压缩）时会重发
  const lastDirect = [...messages].reverse().find(m => m && m.source && m.source.kind === 'user')
  const doneKey = lastDirect && lastDirect.id ? String(lastDirect.id) : ''
  if (doneKey && NOTE_DONE.has(doneKey)) return decision
  const added = []
  for (const note of notes.slice(0, 2)) {
    const snap = readNoteSnapshot(note.path)          // { ok, text, lines, chars, hash, truncated, reason? }
    if (!snap.ok) continue
    const sig = '[BRIDGES 当前文章] ' + note.path + ' · ' + snap.hash.slice(0, 12)
    if (sigs.has(sig) || hasSelection) continue
    const msg = {
      id: bridgeMessageId(), role: 'user',
      source: { kind: BRIDGE_SOURCE_KIND, form: 'notice', summary: '[BRIDGES 当前文章] ' + (note.label || basename(note.path)) + ' · ' + snap.hash.slice(0, 8) },
      content: [{ type: 'text', text: noteSnapshotText(note.path, note.label, snap) }],
    }
    added.push(msg)
  }
  if (!added.length) return decision
  if (doneKey) NOTE_DONE.set(doneKey, Date.now())     // 定期清理 >10min 的键
  return { ...decision, messages: [...messages, ...added] }
}
```

- 在现有 `agent/pre-step` 监听器中调用时机：`const decision = await next()` → 先跑现有 `bridgeEditMaybeInject` 判定（或至少在追加 note 消息**之前**判定；本设计对含选区隐式行的消息直接不追加 note 快照，从而不触发 `windowHasInject` 误判）→ `bridgeNotePreStep`（写根 + 可选快照）→ 再按现有逻辑投递编辑指令。也可拆成第二个监听器，但须排在现有监听器之后且知道顺序；**推荐合并在现有监听器**，避免双 `next()` 与顺序依赖。
- **写根授予**独立于全文模式：只要 `allowWrite` 打开且 state 有效，在每次 pre-step 检查/授予（resume/fork 后自动重挂；`registerWritableRoot` 运行时有效、不持久化）。若用户关掉开关，下一次 pre-step 撤销。
- **撤销时机**：`allowWrite:false` 或 `inactive` 时由 `ensureVaultWriteGrant` 撤销；**另在 `apply` 里注册 `ctx.effect(() => () => { for (const e of NOTE_WRITABLE.values()) try { e.dispose() } catch (_) {} ; NOTE_WRITABLE.clear() })`**，桥接插件停用/卸载时主动 dispose 全部授权（因为 `registerWritableRoot` 的 effect 挂在 `sandboxPolicy` 服务 context 上，插件卸载不会自动释放；进程退出时随之消失）。
- **全文模式读取**：`readNoteSnapshot` 先 `stat` 校验（常规文件、≤ 1 MiB、文本扩展名）；`readFileSync(...,'utf8')`；按行截断到 600 行/24,000 字符；`sha256` 前 16 hex；失败返回 `{ok:false, reason}`（不附带，不阻塞）。快照文案：路径/标题/行数/字数/哈希/截断标记 + "这是发送时读取的只读快照；写入前请用 read 取最新内容/行号"。`source.form` 用 `'notice'`（与现有桥接注入一致，v4 admission 已验证）；`source.kind` 沿用 `plugin:dsh-obsidian-bridge`（生产者自有 kind）。
- **去重**：`source.summary` sig 在 `decision.messages`（当步）/`inbox.nextStep`/`session.surface.nodes` 中已存在 → 跳过；同一条用户消息用 `NOTE_DONE` 再防一次 pre-step 重试重复；压缩后 surface 不含旧 sig → 自动重发（符合「压缩后上下文丢失」）。`pending`/`surface` 的 sigOf 与现有 `bridgeDecideInject` 同口径（读 `source.summary`）。**不要**用"上次附带的 sig"做跨轮跳过，否则压缩后不会重发。
- **上限**：`full` 每消息 ≤ 2 篇；会话级可选上限（如 20 次/10 分钟，内存计数）防风暴；不写 `inject-ledger.json`（避免与选区台账共用 session 计数/磁盘写入；如 lead 要求统一可复用现有 ledger 结构）。
- **显式 @ 与自动当前笔记的优先级**：`explicit.length ? explicit : auto`；自动只在用户消息里没有 Vault 绝对路径 mention 时生效；显式 @ 的路径优先（运行时上下文文案也声明）。若用户 @ 了 Vault 外的文件，不视为 Vault mention，自动当前笔记仍生效（避免"没关联上"）。
- **选区互斥**：消息含 `BRIDGES` 隐式行 → 快照不追加（编辑指令已覆盖同一笔记）；写根仍可授予。

### 5.6 Obsidian 侧：`src/active-file.ts`（新增）

建议拆成「纯函数（可单测）+ 观察者」：

```ts
import { App, TFile, TAbstractFile, EventRef, MarkdownView } from 'obsidian'
import { join } from 'node:path'

export interface VaultNoteRef { path: string; title: string; basename: string }
export interface VaultSnapshot { vaultRoot: string; active: VaultNoteRef | null; open: VaultNoteRef[] }

/** 纯函数：规范化（/、折叠 ./..、去尾 /）；Windows 下调用方做大小写不敏感比较。 */
export function normalizeVaultPath(p: string): string { /* 同 bridge.ts collapseDots 逻辑 */ }
export function isVaultPath(vaultRoot: string, absolutePath: string): boolean { /* 前缀判定，Windows 忽略大小写 */ }
export function formatVaultMention(absolutePath: string): string | null { /* 与内联副本同逻辑；空格加 @"..."；拒绝控制字符/引号 */ }
export function collectVaultSnapshot(app: App, vaultRoot: string): VaultSnapshot {
  const activeFile = app.workspace.getActiveFile()
  const active = isVaultMarkdown(activeFile) ? toRef(activeFile, vaultRoot) : null
  const open: VaultNoteRef[] = []
  const seen = new Set<string>()
  for (const leaf of app.workspace.getLeavesOfType('markdown')) {
    const file = (leaf.view as MarkdownView).file
    if (!isVaultMarkdown(file)) continue
    const ref = toRef(file, vaultRoot)
    if (seen.has(ref.path)) continue
    seen.add(ref.path); open.push(ref)
    if (open.length >= 30) break
  }
  return { vaultRoot, active, open }
}

export class VaultNoteWatcher {
  private refs: EventRef[] = []
  private timer: number | null = null
  constructor(private app: App, private onChange: (s: VaultSnapshot) => void, private debounceMs = 150) {}
  start(): void {
    const ws = this.app.workspace, vault = this.app.vault
    this.refs = [
      ws.on('active-leaf-change', () => this.schedule()),
      ws.on('file-open', () => this.schedule()),
      ws.on('layout-change', () => this.schedule()),
      vault.on('modify', (f) => { if (this.relevant(f)) this.schedule() }),
      vault.on('create', (f) => { if (this.relevant(f)) this.schedule() }),
      vault.on('delete', (f) => { if (this.relevant(f)) this.schedule() }),
      vault.on('rename', (f, old) => { if (this.relevant(f) || this.relevantPath(old)) this.schedule() }),
    ]
    this.schedule()
  }
  stop(): void { for (const r of this.refs) { try { this.app.workspace.offref(r) } catch {} } this.refs = []; if (this.timer !== null) window.clearTimeout(this.timer) }
  private schedule(): void { /* debounce → onChange(collectVaultSnapshot(...)) */ }
  private relevant(f: TAbstractFile): boolean { /* 当前 active 或 open 里的文件 */ }
}
```

- `isVaultMarkdown(file)`：`file instanceof TFile` 且扩展名 `md/markdown/txt`（是否含 `canvas`/`json` 由产品定；写文章建议只 md/txt）。Vault 根：`(app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? ''`（与 `main.ts:2638-2640` 的 `vaultRoot()` 同源）；为空（移动端/非桌面）→ 功能停用（返回 `enabled:false`）。
- 事件选择：只用 `active-leaf-change`、`file-open`、`layout-change`、`vault` 的 create/delete/rename/modify；**不订阅 `editor-change`**（避免每次按键触发状态上行；行数/脏标记如需再 P1 加去抖/节流）。
- `relevant` 只关心当前 `active` 或 `open` 中的文件，避免 Vault 内其他无关改动触发上行（Obsidian 自己同步/其他程序写文件时不打扰）。
- `main.ts` 接线：
  - `onload`：`this.vaultNoteWatcher = new VaultNoteWatcher(this.app, (s) => this.pushVaultState(s))`；`this.vaultNoteWatcher.start()`；`dsh-bridge-ready` 时 `this.lastVaultStateJson=''; this.pushVaultState(collectVaultSnapshot(this.app, this.vaultRoot()))`；
  - `pushVaultState(snapshot)`：检查 `bridgeEnabled`/`bridgeToObsidian`/`hotReadyFrame`/`bridgeReadyFrame`；拼 `VaultStatePayload`（`enabled`=设置开、`defaults`=设置值、`updatedAt`）；JSON 与上次一致则跳过；`postToFrame(frame, {type:'dsh-vault-state', state})`；
  - 收到 `dsh-vault-request`：立即重发当前 state；
  - 设置变化（`activeNoteContext`/`allowWrite`/`contentMode`）：重发 state；关闭时发 `state:null`；
  - `onunload`：`watcher.stop()`；`applyBridgeEnabled(false)`/`bridgeToObsidian='off'` 时停止上行并尝试发 `state:null`。
  - 现有 `dsh-open-in-obsidian` 处理复用 `openVaultTarget`（`main.ts:953-975`）；不需要为新功能改打开逻辑。

### 5.7 设置项（`src/settings.ts` + `src/i18n.ts`）

| 设置 key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `activeNoteContext` | `'on' \| 'off'` | `'on'` | 总开关：监视当前笔记 + 上下文条 + `@` Obsidian 组 + 自动关联。关闭 = 停用全部新功能（发送 `enabled:false`/`state:null`） |
| `activeNoteAllowWrite` | `boolean` | `false` | 「允许 DSH 写入此 Vault」默认值；开启后宿主在 pre-step 为当前会话注册可写根；上下文条可按会话覆盖 |
| `activeNoteContentMode` | `'path' \| 'full'` | `'path'` | `path`：只给路径+协议，模型按需 `read`；`full`：发送时附带 ≤24k 字符/600 行快照（按内容哈希去重）；上下文条可按会话覆盖 |

- 设置页放在桥接分区（现有 `bridgeToObsidian`/`bridgeInputMode`/`bridgeEnabled` 同一区）；开关文案写清隐私含义（`full` 模式"正文将随消息发送给模型"）。
- 新增 i18n key（中英）；`README.md` 增补使用说明与兼容区间/回滚说明。

---

## 6. 精确改动清单

| 文件 | 改动 | 风险 |
|---|---|---|
| `src/active-file.ts`（新增） | 纯函数 `normalizeVaultPath/isVaultPath/formatVaultMention/collectVaultSnapshot` + `VaultNoteWatcher`；不依赖 DSH；可单测 | 低 |
| `src/main.ts` | 字段 `vaultNoteWatcher`、`lastVaultStateJson`；`onload` 启动、`onunload` 停止；`dsh-bridge-ready` 后发首帧状态；`pushVaultState`；处理 `dsh-vault-request`；设置变更重发；`bridgeEnabled`/`bridgeToObsidian` 门控 | 中：与现有选区/自动发送共用 message 监听，需只加分支、不改旧分支；`bridgeReadyFrame`/`hotReadyFrame` 语义沿用 |
| `src/bridge.ts` — `bridgeScriptSource()` | message 分支新增 `dsh-vault-state`（存 `window.__DSH_OBSIDIAN_CTX__` + `CustomEvent('dsh-obsidian-state')`）；新增 `dsh-vault-request` 转发 | 低：独立分支；不触碰 fill/setDraft/Wikilink |
| `src/bridge.ts` — `bridgeClientSource()` | 新增 `@` 源注册（`ctx.inject(['inputTriggers'])`）、上下文条组件（`conversation.input.dock`）、状态上行/心跳；`inject` 仍只声明 `['slots']`（缺 `inputTriggers` 时不拖垮 setDraft） | 中：客户端半手写 JS 增大；需 `require('react')` 可用（官方 bundle 先例）；须处理 `window.top===window.self`（网页直开时无父页，状态/打开降级） |
| `src/bridge.ts` — `bridgePluginSource()` | 新增内联 `bridgeNoteContextSource()`：`NOTE_STATES`/路由/`normalizeVaultSessionState`/`noteRuntimeText`/`collectVaultMentions`/`ensureVaultWriteGrant`/`bridgeNotePreStep`/`readNoteSnapshot`；`apply` 中接 `webServer.register`、`systemPrompt.context`、在现有 `agent/pre-step` 内调用（判定顺序见 §5.5.3） | 中高：新增 route 与 systemPrompt 依赖；feature-detect + 整段 try/catch；保持现有选区台账/去重语义不变 |
| `src/bridge.ts` — TS 纯函数 | 导出 `formatVaultMention`、`parseVaultMentions`、`isVaultPath`（与内联副本 parity 测试；参考现有 `parseBridgeLine`/`mergeFillText` 模式） | 低 |
| `src/settings.ts` | 3 个设置项 + 默认值 + 设置页 UI；`settings-migration` 无需迁移（缺省取默认） | 低 |
| `src/i18n.ts` | 新设置/上下文条/状态文案（中英） | 低 |
| `src/bridge-toggle.ts` / `src/view.ts` | 不必须；可选：面板 `onClose` 通知 `main` 发 `state:null`（TTL 已兜底） | 低 |
| `tests/active-file.test.ts`（新增） | 路径归一/越界/Windows 大小写/mention 格式（含空格/中文/引号拒绝）/snapshot 采集（假 app） | 低 |
| `tests/bridge.test.ts` | ① `formatVaultMention`/`parseVaultMentions` 与内联副本 parity；② 状态路由处理（owner/非 owner、方法、content-type、超大 body、坏 JSON、路径越界、inactive、TTL）；③ runtime text（armed/off/无状态/其他会话）；④ pre-step：显式 @ 优先、自动当前笔记、选区互斥、full 模式去重/压缩重发/截断、write grant 调用与撤销（假 `sandboxPolicy`/agent/session）；⑤ 客户端源码断言：`registerSource`、`trigger:'@'`、`conversation.input.dock`、`dsh-vault-state` 处理、`inject` 不含 `inputTriggers` | 中：需沿用现有 vm/假环境测试风格 |
| `tests/bridge-host.test.ts` | 结构锁：路由 auth/owner 检查、不写盘、不记路径、`inject` 门控 | 低 |
| `scripts/verify-active-note-e2e.mjs`（新增，可选） | 参考 `verify-setdraft-e2e.mjs`：临时 home + 高位端口 + 无头 Chrome + 假 Obsidian 父页；验证 boot/客户端激活、上下文条、`@` 菜单、发送 payload、state 路由；不碰 3080 | 中：依赖 Chrome/DSH 启动时长；不放进 CI 默认套件 |
| `README.md` / `docs/*` | 使用说明、隐私、默认值、回滚；本文档 | 低 |

**不修改**：`src/dsh-api.ts`（但记录其 `sendTextToSession` 缺 `requestId` 的既有隐患）；`src/compat.ts`/`compat-diff.ts`（是否登记 0.3.0 由 task-1 负责）；`src/view.ts` 主体；任何现有生产逻辑（本任务仅设计）。

---

## 7. 测试与验证计划

### 7.1 单测（无外部依赖）

- `npm test -- tests/active-file.test.ts tests/bridge.test.ts`（或全量 `npm test`；注意工作区正被其他任务修改，先确认基线）。
- 必测清单见 §6；重点：
  - 路径：`D:\Vault\note.md` 在 Vault 内；`D:\Vault\..\other.md` 越界拒绝；`D:\Vault2\x.md` 前缀不误判；Windows 大小写；NUL/控制字符；空格/中文 mention；
  - 路由：非 owner → 403；GET → 405；非 JSON → 415；>16KiB → 400/413；`inactive` 清除；TTL 过期；`open` > 50 拒绝；
  - pre-step：消息 `@` 了 `D:\Vault\a.md` → 显式；消息无 mention + armed → 自动；选区隐式行 → 快照跳过但写根授予；`full` 模式同内容第二次不追加、surface 丢失后重发；`write grant` 只在 allowWrite 时调用且切关时 dispose；`readFileSync` 失败不阻塞；
  - 运行时上下文：不同 session 隔离；armed 关 → `''`；文本只含 path/title（不含 mtime/行数）。
- 说明：运行时上下文/`agent/pre-step` 的完整「模型请求」在单测里用假 agent/session 与假 `systemPrompt`/`sandboxPolicy` 验证；真实模型请求需有凭据的隔离实例或真机。

### 7.2 隔离实例（`0.3.0-rc.2`，不动 3080）

1. **package 模式客户端半激活已由 adapter 验证**（`verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17；见 §2.5）。本方案**新增**的 `@obsidian` 源与上下文条组件仍要在本 e2e 中实测（同一套 slots/inputActions 机制，风险已降低；`inputTriggers` 已在 boot graph 中）。
2. 新增 `scripts/verify-active-note-e2e.mjs`（建议端口 3261+，临时 `DSH_HOME` + 临时 Vault 副本）：
   - 用 `gen-bridge-into.mjs <home> web package` 安装桥接；启动 `dsh web --port <高位> --no-open`；
   - 无头 Chrome 打开一个本地父页（模拟 Obsidian `app://` 嵌入 iframe，带 `ob=1`），向 iframe 发 `dsh-vault-state`；
   - 断言：① boot entries 含 `dsh-obsidian-bridge`；② 页面有 `__DSH_OBSIDIAN_BRIDGE__`/`__DSH_EMBED_TOKEN__`；③ 客户端半上报能力位（`dsh-bridge-client`/`dsh-bridge-cap`）；④ 上下文条渲染标题/开关；⑤ 输入 `@` 后菜单含 `Obsidian` 组与当前笔记；⑥ 选择后草稿出现 chip，发送 payload（或会话日志）文本含 `@"D:\...\note.md"`；⑦ `POST /_dsh-obsidian/state` 用 token 200、无 token 401/403；⑧ 切换笔记后状态更新、runtime 文本变化（若可抓请求/用探针插件）。
   - **不**对真实 Vault 运行；用临时目录 `vault-fixture/`（含空格/中文文件名），不写真实 `.dsh`。
3. 路由/ runtime context 探针（可选）：在临时 home 加一个**最小探针插件**（不属于生产代码，验证后删除），监听 `system-prompt/assemble` 打印 contexts 名称，确认 `obsidian:active-note` 被求值且快照变化符合预期；或直接看会话日志中的 `runtime-context` 消息。
4. 结束：只杀自己启动的 PID；核对 3080 仍监听；清理临时 home/Chrome profile。

### 7.3 真机（需用户同意；用测试 Vault 副本，不碰真实笔记）

- 场景 1 对话直接改：打开测试笔记 → 面板 → 输入「把第二段改短」→ 观察上下文条、Context 行、read/edit 工具卡、Obsidian 刷新、diff 卡；核对同笔记连续 3 条消息**没有**重复 Context 行。
- 场景 2 `@`：输入 `@` → Obsidian 组 → 选当前笔记 → 发送 → 文件 chip/模型读/改。
- 场景 3 写权限：`allowWrite` 关 + `workspace-write` → 首次被拒/审批；打开「允许写入」→ 重试成功；切 `read-only` preset → 仍被拒。
- 场景 4 权限/冲突：Obsidian 编辑后 1 秒内发送、删除/重命名当前笔记、未见异常或给出明确提示。
- 场景 5 关闭：关「随消息关联」→ 不再自动关联；关总开关/桥接 → 无状态、无 `@` Obsidian 组、无上下文条；恢复后正常。
- 场景 6 大文件/中文/空格路径：1MB 笔记、`中文 笔记.md`、路径含空格。
- 验收指标：无自动写盘；无消息风暴（注入条数可解释）；模型按协议先读后写；Obsidian 无需手动刷新（或失败时给出可理解提示）。

### 7.4 回归

- 现有选区注入/自动发送/setDraft/Wikilink/上传/打开路径、`bridgeEnabled` 总开关、`bridgeToObsidian` 三态、package/dom 模式、0.2.2 分支：跑现有测试套件与适配脚本（由 task-1 负责的部分不重复改）。新增 route 不得影响 `/api`、`/plugins`、SPA fallback、`/` 直发与现有 `webserver/request` prepend 顺序。

---

## 8. 风险与回滚

| 风险 | 说明 | 处置 |
|---|---|---|
| 客户端半在 0.3.0-rc.2 未真正激活 | 已实证入 boot graph/bundle 200；激活/输入源/slot 仍待 e2e | 先让 adapter 的 verify-setdraft-e2e 出结论；失败则本方案退化为「显式填充 `@path`」+ 无自动关联；不阻塞现有 setDraft 降级逻辑 |
| `systemPrompt.context` / `webServer.register` / `sandboxPolicy` 在后续小版本变动 | 均为公开契约，但 0.3.x 仍处 rc/快速演进 | 全部 feature-detect + try/catch；失败静默降级（只打一条日志）；登记到 `compat-diff` 触点基线（task-1 协同） |
| 窗口/多会话状态错配 | `Map<sessionId,state>` 由各 session 的上下文条上行；队列/隐藏会话可能用旧状态 | 状态带 `updatedAt` + TTL 30min；会话重新挂载即刷新；`full` 快照按哈希去重；队列消息明确以「处理时状态」为准（文档说明；显式 @ 始终精确） |
| 自动关联让模型在无关问题里读笔记 | 运行上下文只给 path/title + 纪律；模型是否 read 由它判断 | 默认 `path` 模式、不附正文；上下文条可一键关；`full` 默认关；协议要求只在需要/被要求时动 |
| 写入权限过宽 | `registerWritableRoot` 授予整 Vault；Windows 子进程不认，但 fs 工具可写 Vault 任意路径（含 `.obsidian/` 配置） | 默认关、按会话开、上下文条可见；只授予 `vaultRoot` 不授予父目录；如要更窄可只授予当前笔记所在目录（需权衡跨笔记编辑）；不授予 `additionalWritableRoots` 全局配置；`read-only` 仍只读；DSH 工具调用/工具卡/审批可见 |
| Obsidian 未保存改动与 DSH 写入冲突 | 2s autosave 窗口；外部改动重载行为需真机确认 | P1 在切到 DSH 面板时 `requestSave()`；`dirty` 提示；绝不在插件侧强写编辑器；写入前协议要求 read；测试场景 4 验收 |
| 外部改动后 Obsidian 不自动刷新 | 取决于 Obsidian 版本/焦点；插件不强行刷新 | 依赖原生重载；失败时用户重新打开笔记；不引入 `editor.setValue`（避免吞撤销/丢字） |
| `@` mention 与原生规则边界 | 路径含空格/引号/控制字符；chip 紧跟非空白可能不命中 `(?<!\S)` | `formatVaultMention` 拒绝不可表示路径；`@` 菜单只在空白/开头触发；实测引号/中文/空格通过；文档注明手打非引号含空格路径无效（用引号或菜单） |
| 路由安全 | 新 HTTP 端点；此前桥接只包既有 `/api`/`/` | `auth:'required'` + owner 校验 + POST/JSON/16KiB + 白名单 + 不读文件不返回内容 + 仅内存；与现有 V3 凭据判据一致，不放宽栅栏；无 `{global:true}`；卸载即注销 |
| 状态/性能 | 每次切换/保存上行；`@` 菜单打开时无 RPC | 去重 + 150ms 去抖 + 只关心 active/open 文件 + `open`≤30；运行时快照只在 path/title 变化时变；`@` 候选纯内存 |
| 状态 TTL 误伤 | 长时间聊天（>30min）期间未重发导致自动关联消失 | 上下文条每 10 分钟心跳重发；切换/开关/重载会重发；TTL 仅防页面关闭残留 |
| KV cache/Token | 运行时快照变化会追加一条上下文；`full` 快照较大 | 默认 path 模式；快照文本稳定（不含 mtime/行数）；`full` 有界 + 哈希去重 + 仅显式开；避免每轮注入 |
| 与现有 `windowHasInject` 去重冲突 | 若当前文章上下文消息先于选区判定进入 messages，现有桥接可能误判「本步已注入编辑指令」而跳过 | 含选区隐式行的消息**不追加**当前文章快照；且调用顺序放在现有编辑判定之后；单测锁定（同一消息同时含选区行 + 显式 @ 的用例） |
| 与 `bridgeEnabled` 总开关/摘除补丁的关系 | 关闭后旧页面可能残留脚本直到重启 | main 在 `bridgeEnabled=false` 时忽略所有上报（已有 `main.ts:287-290`）；不发送新状态；重启后宿主插件不加载，路由/钩子随插件消失；TTL 兜底 |
| 依赖 Obsidian 桌面 `getBasePath` | 移动端/非桌面无绝对路径 | `vaultRoot===''` 时功能停用（`enabled:false`），不报错；文档说明仅桌面端 |

**回滚**（从轻到重）：
1. 上下文条关「随消息关联」/「允许写入」→ 下一次上行即生效（运行时上下文消失、写根撤销）。
2. 设置关 `activeNoteContext` → 停用全部新功能（`@` 组空、上下文条隐藏、runtime 文字空、状态清空）。
3. 关桥接总开关 `bridgeEnabled`（或 `bridgeToObsidian='off'`）→ 停止上报/回流；重启 DSH 后桥接插件连同新路由/钩子卸载（现有 `bridge-toggle` 逻辑）。
4. 代码回退：新增内容集中在 `active-file.ts`、`bridge.ts` 的独立函数与 `main.ts` 少量接线；删除后即回到 v3.1.0/3.2.0 行为；`writeBridgeFiles` 会按内容哈希重写 `index.mjs`/`client.js`（`bridge.ts:1639-1673`）。
5. 数据侧无迁移：无设置必填迁移（缺省取默认）；无磁盘状态；无 Vault 写入（除用户明确请求的 DSH 工具写入）。

---

## 9. 明确不做的事（范围红线）

- 不改 DSH 源码、不重建 Web 前端、不重启 3080；不修改真实 `~/.dsh` 与真实 Vault（本任务连隔离实例都只在 `%TEMP%`、已清理）。
- 不替换/覆盖 `dsh-file-reference-local` 的 `fileReferences` 服务，不把整个 Vault 索引塞进 `@` 菜单（隐私、体积、性能、上游单例语义）。
- 不拦截 `/api/session/prompt` 请求体或 WebSocket 帧来"悄悄附加"上下文；不自动改写用户消息/草稿（除降级方案里用户主动触发的显式填充）。
- 不自动把整篇笔记正文/选区塞进每条消息，不逐 step 注入隐藏上下文，不做会刷屏的"当前文件"通知。
- 不自动写 Vault，不在 Obsidian 侧用 `vault.modify`/`editor.setValue`/`replaceRange` 同步 DSH 改动，不试图接管 Obsidian 的保存/重载。
- 不把笔记作为 DSH 附件上传（只读副本、永不自动删、不能写回）。
- 不在 DSH 里强制把工作区改成 Vault（只作为用户可选的部署建议 C）。
- 不放松现有嵌入认证/浏览器信任栅栏判据；不注册全局监听器；不新增持久化状态文件。
- 不请求审批（本会话已禁用）；不 `npm install` 新依赖；不 `build`；不提交 git。

---

## 10. 关键未知项与需 lead/用户决策

| # | 事项 | 当前证据 | 需要谁决定/验证 | 建议默认 |
|---|---|---|---|---|
| 1 | package 模式客户端半在 0.3.0-rc.2 是否真正激活（`slots`/`inputActions`/`inputTriggers`） | **已验证**：adapter `verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17（真 Chrome + iframe；`__DSH_BOOT__` 含裸包名、`__DSH_BRIDGE_SET_DRAFT__` 函数、不抢焦点）；e2e iframe 仅带 token 未带 `ob=1`，跨站凭据另由 `verify-embed` 11/11 覆盖 | 已解决；剩余是新增 `@obsidian` 源/上下文条组件实现后的实测 | 可把原生 `@` 源/上下文条作为 P1 正式排期；P0 仍按 WIP 落地 |
| 2 | `ctx.systemPrompt.context` 从补丁层插件注册是否按预期进入请求/快照 | 源码 + 内置插件先例；未实跑 | 隔离实例探针（可无模型凭据看 assemble）；真机看 Context 行与行为 | 作为核心机制；失败则退回 pre-step 隐藏协议（成本略高） |
| 3 | 自动关联默认开还是关 | 用户诉求 vs "自动注入"抱怨 | 用户/lead | 默认开（`activeNoteContext='on'`），上下文条显眼可一键关；不附正文 |
| 4 | 是否默认/可选附带全文 | 全文可省一次 read，但涨 token/隐私；有界 24k/600 行 | 用户/lead | 默认 `path`；设置与上下文条提供 `full` |
| 5 | 写权限默认策略 | 默认 `workspace-write + ask`；`registerWritableRoot` 公开 | 用户/lead | 默认 `allowWrite=false`（走审批/切权限）；用户可在上下文条按会话开；文档提示"工作区=Vault"选项 C |
| 6 | 是否允许写整个 Vault 还是仅当前笔记目录 | `registerWritableRoot` 按目录；跨笔记编辑（"追加到 X.md"）需要 Vault 根 | 用户/lead | 先授予 Vault 根（否则"写到其它笔记"失败）；若更保守可只授当前笔记目录 + 明确的"追加目标"时再扩 |
| 7 | 队列/steer 消息的"发送时 vs 执行时"状态差异 | 无 per-message token；运行时上下文按执行时状态 | lead/产品 | 默认执行时状态；显式 @ 精确；文档说明；若不可接受，后续用 canonical mention 携带发送时路径 |
| 8 | Obsidian 外部改动重载/未保存草稿真机行为 | typings + 2s autosave 文档；未真机 | 用户真机 + 测试 Vault | 依赖原生重载 + P1 切面板 `requestSave` + dirty 提示；不强行 setValue |
| 9 | `@` 已发送 chip 点击：DSH 侧栏预览 vs 在 Obsidian 打开 | 原生文件 chip 默认侧栏预览；`openVaultTarget` 已有 | 用户/lead | 本期原生预览；P1 可加自定义渲染/点击改走 Obsidian |
| 10 | 是否要把 Vault 搜索（全部笔记）加入 `@` | 需要从 Obsidian 取全量标题（可能很大）或做查询通道 | 用户/lead | 本期只当前+已打开；P1 再评估（可加"最近/搜索"异步通道） |
| 11 | 与 task-1 的 compat 基线/适配文档合并 | 新增接口触点（`systemPrompt.context`、`webServer.register`、`sandboxPolicy`、`inputTriggers`）应登记 | lead 协调 | 实现后同批抓 `compat-diff` 指纹；0.3.0-rc.2 上界由 task-1 定 |
| 12 | WIP 的 `activeNoteAllowWrite` 默认值 | WIP 当前默认 `true`（`settings.ts:132`）；本文建议默认更保守 | lead/用户 | 建议默认 `false`（默认走审批/切权限/工作区=Vault），或保留 true 但在设置与状态栏明示「当前会话可写 Vault」；至少确保桥接侧真正调用 `registerWritableRoot` 并在停用时 dispose |

---

## 11. 证据索引（关键行号）

> DSH 包均位于 `DSH_PKG`；仓库位于 `REPO`；DSH 行号按 `0.3.0-rc.2` 安装包；仓库行号按 2026-12-15 11:10 左右快照（工作区正在被并行修改，以函数名为锚）。

**输入/`@`**
- `dsh-client-ui-input-trigger/src/client/contract.ts:12-18`（registerSource 公开契约）
- `dsh-client-ui-input-trigger/src/client/service.ts:55-77`（查重/注册/摘除）
- `dsh-client-ui-input-trigger/src/types.ts:33-34,160-242`（触发字符、InputTriggerSource）
- `dsh-client-ui-input-trigger/src/client/index.ts:59-86`（MenuView 进 `conversation.input.overlay`）
- `dsh-client-ui-reference/src/client/index.ts:94-201`（官方 `@` 源；codec/onPick/openReference）
- `dsh-client-ui-plugin-manager/src/client/plugin-reference.ts:45-98,126-143`（附加 `@` 源模板）
- `dsh-file-reference/src/grammar.ts:16-44`；`src/index.ts:17`（文法与 prompt）
- `dsh-file-reference-local/README.md:28-30,44,52-54,128`（按 cwd 索引/上限）
- `dsh-client-ui-reference/src/client/user-text-rules.ts:28-41`；`FileReference.tsx:39-64`（发送后 chip/stat）
- `dsh-cordis-client-runner/src/client/slot-catalog.ts:1824-1896`（`conversation.input.dock` 契约与示例）

**会话/上下文/发送**
- `dsh-client-ui-conversation/src/client/contract/input.ts:195-238,277-306`（SessionInput/InputActions）
- `dsh-client-ui-conversation/src/client/input/prompt.ts:47-77`；`input/facade.ts:828-832`；`service.ts:214-218,239-320`
- `dsh-client-ui-conversation/src/client/contract/slots.ts:305-329,409-425`；`README.md:111`
- `dsh-api-session-controller/src/types.ts:71-79,269-277`；`src/index.ts:281-305`；`src/client/sessions/session.ts:271-291`
- `dsh-client-connection/README.md:34,41-55`；`src/rpc-host.ts:81,87-95`
- `REPO/src/dsh-api.ts:275-293`（缺 `requestId` 的既有直发兜底）
- `dsh-system-prompt/src/index.ts:113-125,234-243,589-604`；`README.md:12,78,80,183-185`
- `dsh-agent/src/runtime-types.ts:19-21,139-146,351`
- `dsh-agent-loop/src/agent.ts:285-312,425-459`；`src/runtime-context.ts:76-92`
- `dsh-working-directory-context/src/index.ts:41-47`；`dsh-sandbox-policy/src/index.ts:185-194`
- `dsh-client-ui-chat/src/client/conversation-nodes/message.ts:96-111`；`ContextInjectionRow.tsx:31-94`
- `dsh-session-reference/src/index.ts:144-188`；`src/types.ts:12-38,74-88`；`README.md:32,36,69-73`
- `dsh-attachment/README.md:12,40,71,120-121`

**写权限/工作区/路由**
- `dsh-base/cordis.patch.yml:259-296,563-566`
- `dsh-fs-sandbox/README.md:12,48,52,77`
- `dsh-sandbox-policy/src/index.ts:264-281`；`README.md:55-59,85-89`
- `dsh-tool-fs/README.md:28,42,48-52,67-69,76-92,215`
- `dsh-api-workspace-files/README.md:12,32,43,57,78,113,160-162`
- `dsh-host-webserver/src/index.ts:94-125,520`；`README.md:59-67`
- `dsh-host-open-in-app/src/index.ts:170-185,226-249`（路由鉴权/POST 范例）
- `dsh-permission-presets/README.md:12,41-53`；`dsh-user-approval/README.md:12,40-60`

**Obsidian**
- `REPO/node_modules/obsidian/obsidian.d.ts:8071,8078,8084,8134,7564,7558,7570,7576,4453,7996,7814,7989,8015,4188,7412,7420,7510,7046-7081`（事件/API）

**现有插件**
- `REPO/src/bridge.ts:233-283`（客户端半）、`:348-405`（嵌入鉴权）、`:696-750`（消息入口）、`:984-1036`（V3 事件适配）、`:1152-1174`（pre-step）、`:1363-1462`（隐藏编辑协议/台账）、`:1611-1738`（安装）
- `REPO/src/main.ts:281-406`（message/ready/下发）、`:423-425`（安装模式）、`:953-975`（openVaultTarget）、`:1018-1086`（选区发送）、`:1132-1145`（bridgeMessageFor）、`:1156-1212`（选区监听/自动发送）、`:1342-1368`（frame/postToFrame）、`:2638-2640`（vaultRoot）
- `REPO/src/settings.ts:63,68,81,118-121`（默认值）；`src/bridge-mode.ts:6,36-51`；`src/bridge-toggle.ts:1-7,218-247`；`src/source-tag.ts:20-22`

**并行 WIP（v3.2.0 active-file；非本次改动，2026-12-15 11:30 快照）**
- `REPO/src/active-file.ts:1-165`（状态/读写/清空/文案/`formatVaultMention:141-151`）；`REPO/tests/active-file.test.ts:1-95+`
- `REPO/src/main.ts:248-250,305-315,342-343,872-873,894,915-919,947-948,1150-1151,1381-1450,1452-1494,2785`（字段/事件/同步/清理/命令/设置归一）
- `REPO/src/view.ts:175`（面板关闭清状态）；`REPO/src/settings.ts:78-84,131-132,625-648`（`activeFileContext`、`activeNoteAllowWrite`）；`REPO/src/i18n.ts:99-102,381,416`（设置/命令文案）
- 核对：`bridge.ts` 在 11:26:28（sha `A7C527B2D8`，133,039 bytes）仍无读取/注入 `active-file.json`、`@当前笔记`、`registerWritableRoot` 的内联代码（待并行 WIP 补齐或确认）
- **adapter 验证（11:30 回报）**：`verify-package-mode` 10/10；`verify-setdraft-e2e` 17/17（0.3.0-rc.2、Chrome headless + iframe；token-only iframe，未带 `ob=1`）；`verify-embed` 11/11 覆盖跨站 iframe 凭据路径

**本次隔离实证**
- 临时 home：`%TEMP%\vault-context-dsh-home`（已删除）；端口 3187；token/ cookie 探针；`__DSH_BOOT__` 95 entries；桥接 boot 条目 `plugins/??dsh-obsidian-bridge/client.js&rev=7707c5032209` 200/1930 bytes；日志 `v3 adapter active (token len 43)`；3080 进程检查仍在。

---

## 12. 调研过程说明（可复现与产出）

1. 只读阅读 DSH 0.3.0-rc.2 安装包源码/README/类型（未改任何 DSH 文件）；只读阅读仓库源码与 Obsidian typings。
2. 在 `%TEMP%` 做两个一次性只读探针（已清理）：
   - mention 文法探针（`formatFileMention`/`activeAtToken`/`nextPath` 正则，针对 Windows 盘符、空格、中文、邮箱/相对反例）；
   - 隔离实例探针：`gen-bridge-into.mjs <temp> web package` → `dsh web --port 3187` → token/cookie 取 `/` → 解析 `globalThis["__DSH_BOOT__"]` 与桥接 client bundle → 杀自己的 PID、删临时 home、核对 3080 仍监听。
3. 与 adapter 协调：11:30 收到实测结论——0.3.0-rc.2 上 `verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17（package 模式客户端半可加载并激活；iframe 仅 token 未带 `ob=1`），跨站 iframe 凭据另由 `verify-embed` 11/11 覆盖；本文已把该结论写回 §0、§2.5、§7.2、§10。此前记录的「入 boot graph + bundle 200」是同一事实的独立中间证据。
4. 本任务**未新增/修改仓库生产文件**；仅新增本设计文档。未新增依赖、未 build、未提交、未请求审批、未触碰真实 Vault/真实 `~/.dsh`、未重启 3080。写作期间发现并行 WIP（`src/active-file.ts`、`tests/active-file.test.ts`、`main.ts`/`settings.ts`/`view.ts`/`i18n.ts` 的 v3.2.0 active-file 接线，以及 `bridge.ts`/`main.ts` 等被其他任务并发修改），本文只做核对（§0.1），未改动它们。
5. 后续落地由 lead 排期；建议先做 §7.2-1（确认客户端半激活）与 §7.2-2 的最小 e2e 探针，再进入 `src/` 实现；与并行 WIP 的合并顺序见 §0.1 末尾。

## 13. 实施回填（lead，2026-12-15 11:50，v3.2.0）

> 以下为设计文档交付后实际落地的差异与证据；与上文 WIP 快照/建议不一致处，以本节为准。

- **已落地（P0）**：
  - `src/active-file.ts`：`ActiveFileState` 写 `active-file.json`（桥接包目录；只含 path/relPath/vaultRoot/name/words/chars/allowWrite/updatedAt，**不含正文**）；TTL 24h；`formatVaultMention` 生成 `@"绝对路径"`。
  - `src/main.ts`：`active-leaf-change` / `file-open` / vault `modify`/`delete`/`rename` 监视；`scheduleActiveFileSync`/`syncActiveFileContext`（仅桥接开启且自动关联开启时写）；设置 `activeFileContext`、`activeNoteAllowWrite`（均默认 true）；命令「引用当前笔记（@ 到 DSH）」把 `@"绝对路径"` 填入草稿（不自动发送）；切换 profile/DSH_HOME/关闭面板/卸载时清理。
  - `src/bridge-active-note.ts` → 由 `bridge.ts` 拼进桥接插件并在 `apply` 调用 `bridgeSetupActiveNote(ctx)`：
    1. `systemPrompt.context` 注册 `obsidian:active-note`（order 130、`interpolate:false`），文本含目标路径、Vault 内路径、字数与使用规则，并说明 `@当前笔记/@当前文件` 指代；**不使用每消息 inbox 注入**（与设计建议一致，减少干扰）。
    2. `agent/pre-step` 中按状态 `allowWrite` 调 `sandboxPolicy.registerWritableRoot(agent.session, vaultRoot)`；会话/根变化或状态关闭/过期/文件不存在时 dispose；桥接停用时 root effect 统一释放。
    3. 服务/能力缺失全部特性探测 + try/catch：`systemPrompt` 或 `sandboxPolicy` 不存在时静默降级，不影响选区桥接/嵌入适配。
  - 真实 0.3.0-rc.2 隔离探针日志：`[dsh-obsidian-bridge] apply called` → `active-note context registered` → `v3 adapter active (token len 43)`；`verify-embed` 11/11 复跑通过。
  - 新增 `tests/bridge-active-note.test.ts` 4 例：上下文只含路径/体量不含正文；`allowWrite` 时 pre-step 注册写根、关闭后撤销；过期/缺文件/无服务不注册且不抛错；生成源码含 `registerWritableRoot`/`obsidian:active-note`。
- **与上文建议的差异/未做**：
  - `allowWrite` 默认保持 **true**（设置页可关；实现已真正调 `registerWritableRoot` 并释放）——用户要求「可通过对话或 @ 修改文章」，默认可用优先。
  - 采用 `systemPrompt.context` 而非 pre-step inbox；`@当前笔记` 通过运行时上下文文字约定识别（非原生语法），手输/命令 `@"绝对路径"` 为稳定路径；composer 上下文条、状态栏显示、多 Vault/session 路由未做；原生 `@obsidian` 候选源已在追加轮次落地（见下）。
  - 状态文件仍为进程级单文件 + 24h TTL；已增加 `existsSync(path)` 校验与桥接侧失效撤销；多窗口覆盖问题保留。
- **仍需真机验收**：Obsidian 真机面板里「直接让 DSH 改当前笔记」与写权限生效（尤其 Vault 在工作区外/内两种场景）；本次仅在真实 DSH 隔离实例验证了上下文注册与桥接加载，写根注册由单测覆盖。

### 13.1 追加落地（2026-12-15 14:40，v3.2.0）：原生 `@obsidian` 候选源

- **Obsidian 父页**：新增 `VaultStatePayload`（`src/active-file.ts`：`v:1/enabled/vaultRoot/active/open/notes/defaults/updatedAt`，只含路径与标题、不含正文；open ≤40、全库目录 ≤5000）。`main.ts` 经 `dsh-bridge-ready`、`dsh-vault-request`、`active-leaf-change`/`file-open`/`layout-change`、vault `create/delete/rename` 下发 `dsh-vault-state`；`postToFrame` 限定 DSH 源；桥接关闭时下发空状态。
- **客户端半**（`bridgeClientSource()` 的 `bridgeClientVaultLines()`）：监听父页 `dsh-vault-state`，挂载/聚焦/`pageshow` 时发 `dsh-vault-request`；`ctx.inject(['inputTriggers'])` 注册 `@` 源 `obsidian`（order -1、showGroupTitle false）。空查询列当前笔记（当前笔记 · 父目录）+ 已打开笔记；输入关键词搜索全库 `notes`（标题/相对路径/绝对路径，≤40 条）；`onPick` 返回 `{source:'obsidian', ref:'@"绝对路径"', label, appearance:'file', clipboardText}`；`openReference` 经 `dsh-open-in-obsidian` 让 Obsidian 打开；`codec` 恒等序列化；`inputTriggers` 缺失时只记遥测、不影响既有 setDraft/slots。
- **验证**：`tests/bridge-at-source.test.ts` 4 例（注册/状态请求、空查询与关键词、onPick/codec/openReference、关闭状态与 inputTriggers 缺失降级）；`tests/active-file.test.ts` 增加 `buildVaultStatePayload`/`makeVaultNoteRef` 2 例；`scripts/verify-at-source-e2e.mjs` 真 Chrome + iframe **22/22**（原生 @ 源 H1–H5：registersource、状态下发、菜单出现 Obsidian/当前笔记/已打开、关键词搜到未打开笔记、选中插入 chip；另保留 setDraft A–G 回归）。
- **未做**：composer 上方可见上下文条（`conversation.input.dock`）与状态栏「当前笔记」提示；全库目录每次状态携带（当前 1887 篇量级可接受，超大库后续可改增量/搜索协议）；多 Vault/多窗口按 session 路由。
