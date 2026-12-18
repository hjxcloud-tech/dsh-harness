# v3.3.8 诊断证据（修复前）

日期：2026-12-18　环境：本机 DSH `0.3.0-rc.4`、插件源码 `3.3.7`、headless Chrome、隔离临时 DSH home、iframe 面板（真实桥接包 + 真实页面脚本）。

## 1. 复现（当前源码 3.3.7）

在隔离 E2E 中，输入 `@active-file` → Enter 选中 Obsidian 候选，然后 blur composer、向 iframe 发送由 `buildBridgeMessage()` 生成的真实隐式行，再发送空串。

- 基线（@ 选中后）：
  - DOM：`chips=1`、`innerText="active-file-and-at-design\n "`
  - 模型快照：`draft="\"@\\\"D:\\\\Software\\\\Obsidian\\\\07 coding project\\\\dsh-obsidian\\\\docs\\\\active-file-and-at-design.md\\\" \""`（即 `@"D:\...\active-file-and-at-design.md" `）；`occurrences=[{occurrenceId:1, offset:0, length:88, source:"obsidian", appearance:"file"}]`；`draftRev=6`
- 发送隐式行后：
  - ACK：`{"ok":true,"note":"setdraft","sd":true,"had":false}`
  - DOM：`chips=0`；`innerText="[ BRIDGES is delivering packages for you…… · 12 words · L1:1-L2:3 · D:\\deepseek-harness\\notes\\e2e.md · ]\n\nactive-file-and-at-design"`
- 发送空串后：
  - DOM：`chips=0`；`innerText="active-file-and-at-design"`

结论：`chips` 在框选写入时就已从 1 变为 0；取消框选只清掉显式行并留下纯文本 label。

## 2. 对照：仅禁用 setDraft（走现有 DOM 路径）

- 同样基线 `chips=1`。
- `window.__DSH_BRIDGE_SET_DRAFT__ = undefined` 后 blur，再发送隐式行：
  - `chips` 仍为 1，但 `innerText` 与基线完全一致 —— 隐式行**没有写入**。
- 取消空串后同样无变化。

结论：不能仅跳过 `setDraft`；现有 DOM 路径在首个节点为 chip 时无法完成注入。

## 3. 诊断：官方 `InputActions.insertText`

仅在临时 home 的已生成桥接客户端中注入诊断读取钩子（未修改仓库源码），读取 `window.__DSH_E2E_DEBUG__.snapshot()/actions()`。

- 基线：`draftRev=6`，`occurrences=[{occurrenceId:1, offset:0, length:88, label:"active-file-and-at-design", appearance:"file"}]`，`draft="@\"D:\\...\\active-file-and-at-design.md\" "`，DOM `chips=1`，先 blur。
- `actions.insertText(line + "\n", {start:0,end:0,draftRev:6})` → 返回 `true`。
  - `draftRev=7`；`draft` = `line + "\n" + 原 draft`；`occurrences.length=1`、`occurrenceId=1`、`offset=105`；DOM `chips=1`。
- `actions.insertText("", {start:0,end:105,draftRev:7})` → 返回 `true`。
  - `draftRev=8`；`draft` 与基线逐字相等（含尾随空格）；`occurrences[0].offset=0`、`occurrenceId=1`；DOM `chips=1`。

结论：公开的 `InputActions.insertText(text, span)` 可在保留原生 reference chip 的前提下，用 detect span 前缀完成隐式行插入/替换/清除，并可用 `InputState` 的 `draft` / `draftRev` / `occurrences` 做写后校验。
