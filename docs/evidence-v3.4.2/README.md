# v3.4.2 证据

日期：2026-12-25。**已发布：main `40a87ce` / annotated tag `3.4.2` `2b424d3` / Actions `51709636039` success / Release `496846031`；三资产核验通过。**

- `release-check.log`：`npm run release:check` exit 0；46 passed files + 1 skipped；**938 passed / 3 skipped**（941 个用例）；lint / typecheck / check:review / lint:review 通过（仅既有定案项 `src/settings.ts:240`）。
- `verify-embed-rc5.log`：当前 `bridge.ts` 写入全新隔离 home（`%TEMP%\dsh-embed-rc5-342-isolated-101858`，不是用户主目录或真实 DSH_HOME）后启动 DSH **0.3.0-rc.5**；12 项矩阵全 PASS、`failures: 0`；含直接调用 `connection.admit()` 的 `/dsh-admit-probe`：无凭据 401 / Bearer 200 / `ob=1+token` 200 / 错 Bearer 401 / 伪造 Host 403。
- `backup-discovery-real.txt`：用实际 `C:\Users\Lenovo\.dsh` 走 `listDshBackups(..., { scanRoots: defaultBackupScanRoots(...) })` 的实际结果：发现 3 份备份（`D:\dsh-restore-safety-20261225`、`D:\dsh-backup-20261214-1240/.dsh`、`D:\dsh-freeze-20261113-1440/dsh`，均 manual/valid/protected）；耗时 53ms。`D:\dsh-backup-20261214-1240` 经 `probeBackupDir` 归一为 `.dsh` 数据根，`usableForConfig=true`、`usableForSessions=true`。
- `compat-diff-rc4-rc5.json`：rc.4 隔离树 → rc.5 的接缝扫描；verdict=`COMPATIBLE(检查 moved 项)`，35 项中 32 `same`、3 `absent-both`，无 `moved`/`GONE`/`NEW`，包增删为空。另实点 rc.5 全局树 388 个包 / 1484 个 js、mjs、cjs 文件（与基线一致）。
- `build.log`：`npm run build` exit 0；`installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：仓库与安装目录三资产大小/哈希一致：main.js **1,177,527 B** sha256 `b399440d918a130249c290aee2c3647b495efdbabd17df24c640e238fd3f5c7d`；manifest.json **348 B** sha256 `e992a77544c5655a6ac24cf7e30ab860ce6eb2ae4986f74e7766a7da0c8f4133`（version 3.4.2）；styles.css **28,220 B** sha256 `0dcec6f554badee1090d7fec9400f42d2ae0fcac5c9e201eae5838e2b2c3ef29`。
- `memory-ingest.log` / `memory-health.log`：写回领域状态后首次 `memory-ingest` exit 0、重建 **461 chunks**；收紧热索引行后最终复跑 exit 0（0 chunks / 跳过 120，最终日志已落盘）；`memory_health check` PASS：`_index.md` token **3,912 / 4,000**、活跃领域 18/18、缺失 0、索引落后 0（既有 10 个 >30KB 文件仅 WARN）。

新增验证点：

- DSH rc.5 的兼容上界、基线版本、Node 表版本、已测版本列表与回退目标；
- V3 桥接对 `connection.admit()` 原型的 401-only 补包及 403/disposed 原判保持；
- 备份发现：同父目录、`home`、盘根一层、`.dsh`/`dsh` 嵌套目录、无 manifest 手动复制的识别与路径归一；
- 补回缺失会话与投影缓存、workspace 只加不减与磁盘存在性过滤、当前 workspace.json 缺失时重建并修正默认工作区；
- 重装内部 `skipBackup` 不轮换本次全量备份；回退前自动备份；手动备份仍受保护。

## 验证脚本护栏与污染清理

- `scripts/verify-embed.mjs` 现在拒绝把真实用户主目录、真实 DSH_HOME 或盘根当隔离 home（实测传 `C:\Users\Lenovo` 时 `GUARD_EXIT=2`，未写盘）。
- 上一次运行（前序会话）因 PowerShell 的 `$home` 是只读自动变量而误用 `C:\Users\Lenovo` 作隔离目录，在遗留的 `C:\Users\Lenovo\profiles\web` 下写入 `dsh-admit-probe`、修改 `dsh-obsidian-bridge/index.mjs` 并追加 `cordis.patch.yml` 条目。本轮已回退：删除探针目录、从 `.bak-local` 恢复原桥接 `index.mjs`（sha256 `24d98a41…`）、移除补丁中的探针条目；污染快照保存在 `%TEMP%\dsh342-stray-home-pollution-backup`。实际 DSH_HOME `C:\Users\Lenovo\.dsh` 不受该误写影响，本轮 E2E 证据改用全新 Temp 隔离目录重跑。

边界：真实 Obsidian UI（dsh-market 真插件登录、备份弹窗列表、重装/回退弹窗）尚未由自动化重载验证，待用户重载插件后验收；扫描只下探一层，恢复只补缺失文件与 workspace 登记，不覆盖已有会话、不恢复附件/其他 storages。

## 发布闭环

- 提交与标签：main = `40a87cec7237da6251006b4dcb78e9428bbcd294`（`feat: v3.4.2 —— 嵌入准入、备份恢复与 DSH rc.5 适配`）；annotated tag `3.4.2` 对象 `2b424d3c123e2a330ce5143eca038ad500be7df5`（本地与 `git ls-remote` 的 peeled commit 均为 `40a87ce…`）。见 `remote-refs-3.4.2.txt`、`remote-refs-3.4.2.json`。
- Actions：run **51709636039**（run_number 125，event=push，branch=3.4.2）completed / **success**，build job 14 steps 全 success；见 `actions-run-51709636039.json` / `-jobs.json`。
- Release：id **496846031**，tag/name `3.4.2`，draft=false / prerelease=false，published **2026-12-25T02:30:50Z**，https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.4.2 ；正文含 `What's new in 3.4.2` 四条。
- 三资产远端核验（见 `release-assets-verify.txt`）：main.js 1,177,527 B sha256 `b399440d…` 与本地逐字节一致；manifest.json 348 B sha256 `e992a775…` 逐字节一致；styles.css Release 27,248 B sha256 `cd43682c2af13e76bc5a370aeee4029ef0d4b8afb50bded4b00221d355ea27e7` 与本地 28,220 B CRLF 版转 LF 后哈希一致。Release API 三资产的 digest 与实测一致。
