# v3.4.1 证据

日期：2026-12-21。**已发布：main `fbd20ab` / tag `3.4.1` / Actions `50773684516` success / Release `490990087`。**

- `release-check.log`：`npm run release:check` exit 0；46 passed files + 1 skipped file；**930 passed / 3 skipped**；lint / typecheck / check:review / lint:review 通过（仅既有定案项 `src/settings.ts:240`）。
- `build.log`：`npm run build` exit 0；`installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：main.js **1,160,380 B** sha256 `e67d32a49235ff7a7c6455070320642f4df0e6c7d9655a4c3d84be3715c29749`；manifest **348 B** sha256 `fb4e0a5d2eaea7a15bd028f1231e86a2032a7eb4eca8700d9462d2721580f1fd`（version 3.4.1）；styles.css 28,220 B sha256 `0dcec6f554badee1090d7fec9400f42d2ae0fcac5c9e201eae5838e2b2c3ef29`。仓库与安装目录三文件哈希一致。

新增验证：

- 外部模式备份/修复/兼容回退守卫与 `updateGlobalCli` 守卫；
- 托管维护只调当前实例 `restartManaged`，不再 `killAllDshProcesses`；端口非受管时返回 `maintenance.notManaged`；
- 同 `DSH_HOME + profile` 的会话级 `bridge-live/active-file` 隔离、vaultRoot/path 校验；同 sessionId 按 PID 二级隔离、通配回退同 PID 生效。

边界：无法读取本机监听 PID（例如远程端点）仍回退旧会话/全局路径；共享 DSH_HOME 的整库备份可能含其它实例数据；同一 Vault 多面板只跟踪最近激活面板；同一实例+同一 sessionId 的多个窗口共享该会话状态。

## 发布闭环

- 提交与标签：main = `fbd20abeecc39017dc9dbc1979f0d4f0321abe14`（`feat: v3.4.1 —— 当前实例作用域、桥接状态隔离与设置精简`）；annotated tag `3.4.1` 对象 `1d690e29e73e4ebee2f91db0ce56ec4d2fbcc65c`。
- Actions：run **50773684516**（#124，event=push，branch=3.4.1）completed / **success**；见 `actions-run-50773684516.json` / `-jobs.json`。
- Release：id **490990087**，tag/name `3.4.1`，draft=false / prerelease=false，published **2026-12-21T09:50:13Z**，https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.4.1 ；正文含 `What's new in 3.4.1`。
- 三资产核验：main.js 1,160,380 B sha256 `e67d32a49235ff7a7c6455070320642f4df0e6c7d9655a4c3d84be3715c29749` 与本地逐字节一致；manifest 348 B sha256 `fb4e0a5d2eaea7a15bd028f1231e86a2032a7eb4eca8700d9462d2721580f1fd` 一致；styles.css release 27,248 B sha256 `cd43682c2af13e76bc5a370aeee4029ef0d4b8afb50bded4b00221d355ea27e7` 与本地 CRLF 版转 LF 一致。见 `release-assets-verify.txt`、`remote-refs-3.4.1.json`、`github-release-3.4.1.json`。
