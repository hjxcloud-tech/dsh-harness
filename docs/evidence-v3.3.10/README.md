# v3.3.10 证据

日期：2026-12-21。本地实施、门禁、构建与 **GitHub 发版闭环**证据。

## 本地门禁

- `release-check.log`：`npm run release:check` 全文，exit 0；43 passed files + 1 skipped file，**908 passed / 3 skipped**；随后 lint、typecheck、check:review、lint:review 均通过（lint:review 仅既有定案项 `src/settings.ts:222`）。
- `build.log`：`npm run build` exit 0，输出 `installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：仓库内 main.js / manifest.json / styles.css 的字节数与 SHA-256；与已安装 `.obsidian/plugins/dsh-harness` 三文件哈希逐项一致。manifest 349 B、version 3.3.10、无 BOM（首字节 123,10,32）。

关键体积：main.js 1,097,717 B；manifest.json 349 B；styles.css 28,168 B。sha256 见 `artifacts.txt`。

## 发布闭环

- 提交与标签：`main` = `a31e6a70b78740d92d1d75844870e9a6f46adf92`（`feat: v3.3.10 —— 桥接交互重排与安装卸载加固`）；annotated tag `3.3.10` 对象 `60242bd6aa63322de6c74b1a8aefd568bd53f84a`，指向该提交。
- Actions：run **50715684978**（run_number 122，event=push，branch=3.3.10）completed / **success**；typecheck、review-style、store-review simulation、build、assets gate、attest、Create release 全部 success。见 `actions-run-50715684978.json` / `-jobs.json`。
- Release：id **490629099**，tag/name `3.3.10`，draft=false，prerelease=false，published **2026-12-21T02:40:08Z**；<https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.3.10>；Release 正文包含 `What's new in 3.3.10`。见 `github-release-3.3.10.json`。
- 三资产核验：main.js release 1,097,717 B 与本地逐字节一致（sha256 `d03d3e1fb8811cd67163acd578e5b871812f499180a1feec9b93f5b73146b998`）；manifest 349 B 与本地一致（sha256 `54991877edbf5cb2b6ee051d62b619b43906da102c485cd83e5eb14984abb8ed`，version 3.3.10，无 BOM）；styles.css release 27,198 B，sha256 `c9f31fe23d07c4b8c26e452d90e8662056ca0023258bbd947aae8581759048c6`，与本地 CRLF 版（28,168 B）转 LF 后一致。详见 `release-assets-verify.txt` 与 `remote-refs-3.3.10.json`。
- 远端 main 与 tag 已回读一致；`raw.githubusercontent.com` 的 README 已含新宣传语、`**DSH 管理器**`、`**连接器**`。

## GitHub（用户授权「做 1、2」）

- [Discussion #6284](https://github.com/deepseek-ai/deepseek-harness/discussions/6284) 标题已改：
  `【已过时 · 实测 DSH 0.1.5-rc.1｜见正文更正】dsh-harness：第三方宿主嵌入 DSH Web UI 的若干集成障碍`。
  正文顶部已插入 2026-12-21 更正（第 1 条 `InputActions.setDraft` 不成立；第 2 条 401 已解决；3/4 不构成当前缺陷；当前已发布 3.3.9 的适配范围）。回复 PerryLink 已采纳答复的评论：<https://github.com/deepseek-ai/deepseek-harness/discussions/6284#discussioncomment-20581381>（createdAt 2026-12-21T02:15:37Z）。
- 仓库元数据（REST 回读）：
  - description：`DSH for Obsidian (dsh-harness): embedded native DSH Web UI, integrated DSH management (install, service, updates, backup), and two-way DSH-Obsidian bridging for text, files, and shortcuts. Desktop only; DSH 0.1.5-rc.1–0.3.0-rc.4.`（229 字符）
  - homepage：`https://community.obsidian.md/plugins/dsh-harness`
  - topics：`ai-agent, deepseek, deepseek-harness, dsh, dsh-plugin, note-taking, obsidian, obsidian-plugin`
- 远端 README 已随 3.3.10 推送更新。

## 未做

- 未重启 3080 服务。
- 未在真实 Obsidian 窗口里重载 3.3.10 并点击验证设置页三个交互控件与旧 data.json 迁移后的显示。
- 未处理 Obsidian 商店（按既有约定不主动管）。
