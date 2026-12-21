# v3.3.10 证据

日期：2026-12-21。本地实施、门禁与构建证据；**未 commit / push / tag / Release**。

## 本地门禁

- `release-check.log`：`npm run release:check` 全文，exit 0；43 passed files + 1 skipped file，**908 passed / 3 skipped**；随后 lint、typecheck、check:review、lint:review 均通过（lint:review 仅既有定案项 `src/settings.ts:222`）。
- `build.log`：`npm run build` exit 0，输出 `installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：仓库内 main.js / manifest.json / styles.css 的字节数与 SHA-256；与已安装 `.obsidian/plugins/dsh-harness` 三文件哈希逐项一致。manifest 349 B、version 3.3.10、无 BOM（首字节 123,10,32）。

关键体积：main.js 1,097,717 B；manifest.json 349 B；styles.css 28,168 B。sha256 见 `artifacts.txt`。

## GitHub（用户授权「做 1、2」）

- [Discussion #6284](https://github.com/deepseek-ai/deepseek-harness/discussions/6284) 标题已改：
  `【已过时 · 实测 DSH 0.1.5-rc.1｜见正文更正】dsh-harness：第三方宿主嵌入 DSH Web UI 的若干集成障碍`。
  正文顶部已插入 2026-12-21 更正（第 1 条 `InputActions.setDraft` 不成立；第 2 条 401 已解决；3/4 不构成当前缺陷；当前已发布 3.3.9 的适配范围）。回复 PerryLink 已采纳答复的评论：<https://github.com/deepseek-ai/deepseek-harness/discussions/6284#discussioncomment-20581381>（createdAt 2026-12-21T02:15:37Z）。
- 仓库元数据（REST 回读）：
  - description：`DSH for Obsidian (dsh-harness): embedded native DSH Web UI, integrated DSH management (install, service, updates, backup), and two-way DSH-Obsidian bridging for text, files, and shortcuts. Desktop only; DSH 0.1.5-rc.1–0.3.0-rc.4.`（229 字符）
  - homepage：`https://community.obsidian.md/plugins/dsh-harness`
  - topics：`ai-agent, deepseek, deepseek-harness, dsh, dsh-plugin, note-taking, obsidian, obsidian-plugin`
- 远端 README 尚未随本地 3.3.10 README 更新；待用户确认 commit/push。

## 未做

- 未重启 3080 服务。
- 未在真实 Obsidian 窗口里重载 3.3.10 并点击验证设置页三个交互控件与旧 data.json 迁移后的显示。
- 未发布 tag / Release；未处理 Obsidian 商店（按既有约定不主动管）。
