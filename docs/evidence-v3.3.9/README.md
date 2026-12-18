# v3.3.9 验证证据索引

日期：2026-12-18　环境：Windows 10 Pro 22H2、Node v26.15.0、DSH 0.3.0-rc.4 适配基线不变（本机 3080 未重启）。本地实施、验证与发布闭环均已完成（用户 20:17「push吧」授权）；未处理 Obsidian 商店。

## 全门禁（最终工作树）

| 文件 | 结果 |
| --- | --- |
| `unit-tests.log` | `npm test` exit 0：**900 passed / 3 skipped**（44 passed + 1 skipped 文件，共 45 文件） |
| `lint.log` / `typecheck.log` / `check-review.log` / `lint-review.log` | 全部 exit 0；review scan 仅保留既有已定案非阻断项 `src/settings.ts:219` |
| `build.log` | `npm run build` exit 0，安装到 `D:\Software\Obsidian\.obsidian\plugins\dsh-harness` |
| `smoke.log` | `SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）` |
| `gate-summary.txt` | 各门禁退出码均为 0 |

## 修复项证据

- **A 无 `data.json` 空值**：`tests/settings-load-fresh.test.ts` 3 例；`loadData()` 返回 `null` 与 `undefined` 均不抛错，加载默认设置并落盘迁移标记；已有迁移标记且用户重新开启后不被覆盖。另由既有 `tests/intent-current-note.test.ts` AC-001/AC-002 回归覆盖。
- **B 安装四态与弹窗**：`tests/install-progress-modal.test.ts` 2 例确认 `fail(reason)` 后顶部变为“安装失败”、底部保留具体原因、步骤标叉；`tests/install-attempt.test.ts` 7 例覆盖 `installWithPathPrompt` 的 `installed` / `failed` / `reused` 映射、失败原因原样返回、复用路径不调用安装器以及默认启动命令优先级（自定义命令 → PATH `dsh` → 既有源码仓库 → Windows 桌面版自带 CLI → 原 `pnpm` 保底）。
- **C Windows `/c` 引号**：`tests/service-manager.test.ts` 新增 3 例，固定带空格可执行路径有/无重定向与普通命令的行形态。`wscript-quote-probe.log` 为一次真实执行：用当前 `winCmdRunLine` 生成整行，写入 UTF-16LE 临时 VBS，经 `cscript.exe` 调 `WScript.Shell.Run` 执行位于 `DeepSeek Harness\resources\runtime\cli\bin\probe.cmd` 的临时批处理；退出码 0、日志存在、输出含 `PROBE_OK web --port 3080 --no-open`，`PASS=true`。临时目录与打包探针已清理。
- **D 桌面版自带 CLI 识别/复用**：`tests/desktop-dsh.test.ts` 6 例覆盖 Windows 固定相对路径、缺失/非 Windows/仅同名目录不命中、默认环境根与 `extraRoots` 优先级、web 与非 web profile 命令形态；`tests/detector.test.ts` 新增 2 例覆盖一键检测兜底与仓库优先；`tests/installer.test.ts` 新增 1 例确认桌面版目录返回专用提示、不调用 Node 准备、不删除已有文件。
- **PEM 设置说明精简**：`tests/i18n.test.ts` 新增的回归断言确认 `settings.tlsCert.desc` / `settings.tlsKey.desc` 不再被 `settings.ts` 引用且词典中已删除，`settings.tlsCa.desc` 仍存在；证书与私钥设置保留标题。

## 记忆同步

- 已先备份 `99 记忆/_index.md` 与 `99 记忆/协作状态/dsh-obsidian-plugin.md`（`99 记忆/_备份/*-20261218-183947.md`、`*-20261218-203108.md`），再合并写入 v3.3.9 状态与发布闭环。
- `memory-ingest.log`：exit 0；最终重建 `chunks: 480 | 重建文件: 5 | 跳过: 78 | 移除: 0 | BM25: 2488`，条目 383 / 已废止 2。
- `memory-health.log`：**PASS**；Token 合计 4,041 / 10,000、活跃领域覆盖 16/16、缺失 0、索引落后源文件 0；仅有 8 个既有大文件体积提示，不影响本轮预算。

## 已安装产物（仓库与安装目录逐字节一致）

证据见 `artifacts.txt`。

- `manifest.json`：version `3.3.9`，348 B，无 BOM（首字节 123,10,32），SHA256 `1BF4D314D3CBF8F0460DE4BE49A1F1F79B29E50385E65550CE1FC6A064B22E8C`。
- `main.js`：1,095,012 B，SHA256 `DCAAC6D2659FD54A89FC70EF572768D4ECE8EF9EF7D7D5F0232095F161001239`；已核对含空值归一、失败标题键、`winCmdRunLine` 外层引号与桌面版探测/复用分支。
- `styles.css`：28,168 B，SHA256 `5552939185F40F0B0A82DDB1DC19700498156661666C4B9E47BB48D821EB9285`（未改动）。

## 发布闭环（2026-12-18，用户「push吧」授权）

- **提交与 main**：`github.com:443` 直连重试 5 次失败，改用 GitHub API 上传 39 个 blob、创建 tree `f6f22f6f11e56bd8c4c7c1d2d89e02621bc5bf6c`（与本地 tree 完全一致），快进 main 至 `e9a6bd97bedbb5a19bb875ee416ed1ce7ec7459d`（消息 `fix: v3.3.9 —— 修复首次启用崩溃、安装状态与 Windows 配置`）；重建本地提交为同一 SHA。证据 `api-push.json`。
- **annotated tag**：`refs/tags/3.3.9` 对象 `79bdd281fa037f59c472cee2cf76d25e1a651cf4`，指向提交 `e9a6bd9`，消息 `fix: v3.3.9 —— 修复首次启用崩溃、安装状态与 Windows 配置`（UTF-8 已核对）。首次 PowerShell 拼装 tag 时出现编码损坏，已取消其 run 120（`50294865469`，conclusion=cancelled）并以 Node + UTF-8 重建 tag、重新创建 ref；本地 tag 对象与远端一致。证据 `api-tag.json`。
- **Actions**：新 run `50295021221`（run_number 121，event=push，head_branch=3.3.9，head_sha=e9a6bd9）completed / **success**；`actions-run-50295021221.json`、`actions-run-50295021221-jobs.json`。
- **Release**：id `487860773`，tag/name `3.3.9`，draft=false、prerelease=false，published `2026-12-18T12:27:43Z`；https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.3.9 。证据 `github-release-3.3.9.json`、`remote-refs-3.3.9.json`。
- **三资产下载核验**（`release-assets-verify.txt`）：`main.js` 1,095,012 B、SHA256 `dcaac6d2659fd54a89fc70ef572768d4ece8ef9ef7d7d5f0232095f161001239`，与本地逐字节一致；`manifest.json` 348 B、SHA256 `1bf4d314d3cbf8f0460de4be49a1f1f79b29e50385e65550ce1fc6a064b22e8c`、version 3.3.9 且无 BOM，逐字节一致；`styles.css` 27,198 B LF、SHA256 `c9f31fe23d07c4b8c26e452d90e8662056ca0023258bbd947aae8581759048c6`，与本地 CRLF→LF 归一化逐字节一致。
- **商店**：按 2026-12-18 用户偏好不主动处理、不等待收录；未改旧 fork。

## 边界与未做事项

- 未在本机做真实 Obsidian 桌面端首次安装 UI 重载回归；A 的 `loadData()` 契约按反馈实测与动态单测证明，最终真机由用户在反馈机器重载插件确认。
- 本机未安装真实 DSH 桌面版；D 的路径识别、复用落盘与命令生成由注入式单测证明，C 的引号机制由真实 WScript 探针证明，但“用户机器上的真实桌面版 `dsh.cmd` 端口监听”未在本机实测。
- 未重启本机 3080 服务；构建已覆盖本机插件安装目录的三资产，待用户重载 Obsidian 后生效。
- 已发布 GitHub main / tag / Release 并核验三资产；未处理 Obsidian 商店；未改 DSH 适配上界或源码。
