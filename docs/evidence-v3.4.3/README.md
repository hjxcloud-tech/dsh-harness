# evidence-v3.4.3

2026-12-28，DSH 0.4.0-rc.1 适配。目标包来自 npm `@deepseek-ai/dsh@0.4.0-rc.1`，隔离安装于临时目录，不替换本机 rc.5。

| 文件 | 内容 |
|---|---|
| `seam-diff-rc5-to-040rc1.json` | 开发工具对 rc.5 全局树与 0.4.0-rc.1 隔离树的 35 项接缝逐项对比：20 same / 3 absent-both / 12 moved / 0 gone；12 moved 人工核对并重抓为基线 |
| `plugin-seam-scan-040rc1-final.json` | 插件自身 `runSeamScan` 对目标隔离树结果：`intact`, 1564 files, 32 expected, 32 present, moved/gone/extra 空 |
| `verify-embed-040rc1.log` | 隔离认证矩阵 12/12 通过 |
| `verify-profile-040rc1.log` | 双 profile、桥接认证、上传补丁、进程隔离 34/34 通过 |
| `verify-setdraft-040rc1.log` | 目标 0.4.0-rc.1 setDraft 真实浏览器探针 17/17（修复后复跑；等待 composer 10s） |
| `verify-at-source-040rc1.log` | 目标 0.4.0-rc.1 @ 候选 + setDraft 探针 29/29（等待 composer 6s） |
| `verify-session-repair-real-data.log` | 目标 0.4.0-rc.1 对 rc.5 真实样本的格式修复复核（v4），PASS |
| `verify-session-repair-v4-envchange.log` | 复制 home 经目标写入 `environment/change` 后全量只读检查 8/8 与复核 PASS |
| `verify-source-kind-040rc1.log` | 目标 v4 源 kind 准入 5/5 通过 |
| `rpc-before-fix.log` / `rpc-after-fix.log` | 同一目标进程上真实插件 RPC 客户端修复前后；修复后 create 成功、missing prompt 到达 `session/not-found` |
| `workspace-v3-merge-result.json`、`workspace-v3-merge-probe.log`、`workspace-v3-merge.md` | 复现并修复 workspace v3 缺环境记录导致目标启动退出；修复后启动成功；修复前失败见审计会话记录 |
| `session-open-upgrade.md` | 真实数据副本升级 0.4.0-rc.1 后 session/list、6 会话 state/projections/events、无头浏览器实际打开会话与 environment/change 结果摘要（不存整份对话隐私正文） |
| `release-check.log` | 最终 `npm run release:check`：952 passed / 3 skipped，lint/typecheck/check:review/lint:review 通过 |
| `build.log`、`smoke.log` | 构建与 smoke 输出 |
| `release-gate-040rc1.json` | 官方 GitHub release 列表取到 `0.4.0-rc.1`；插件 `gateByRelease` 对本地 rc.5 返回 `behind→0.4.0-rc.1`（不会被发布节奏门禁压制） |
| `actual-upgrade-and-backup-adaptation.md`、`backup-v3-autoadaptation-result.json` | 用户实际升级后运行态为 0.4.0-rc.1/workspace v3/level=tested；旧自动备份（6 会话）与旧手动备份（4 会话）整包恢复到隔离 rc.1、旧备份补回当前 v3 home 副本均自动适配成功 |
| `release-3.4.3.md`、`actions-run-52209731834.json`、`github-release-3.4.3.json`、`release-assets-verify.json` | v3.4.3 发布闭环：commit 166c75d / tag 3.4.3 / Actions run 52209731834 success / Release 500258819 非 draft/prerelease / 三资产核验（styles 按 LF 归一一致） |

## 本机边界

- 实现与隔离验证阶段，真实 `C:\Users\Lenovo\.dsh`、运行进程（0.3.0-rc.5）与全局 CLI 未修改；随后用户已实际升级本机到 `0.4.0-rc.1`，真实 workspace 为 v3（见 `actual-upgrade-and-backup-adaptation.md`）。v3.4.3 已按用户 `push` 指令提交并发布（见 `release-3.4.3.md`）。
- 构建产物已更新 vault 的 `.obsidian/plugins/dsh-harness`（3.4.3），旧三资产备份在临时目录 `dsh-040rc1-compat-20261228-0930/installed-before-v343`。
- 原始 JSON 日志（含完整会话列表、投影等）在临时目录 `dsh-040rc1-compat-20261228-0930` 供复核；仓库只保留不含隐私正文的摘要。
