# v3.4.1 证据

日期：2026-12-21。**本地实施与门禁通过；未 commit / push / tag / Release。**

- `release-check.log`：`npm run release:check` exit 0；46 passed files + 1 skipped file；**930 passed / 3 skipped**；lint / typecheck / check:review / lint:review 通过（仅既有定案项 `src/settings.ts:240`）。
- `build.log`：`npm run build` exit 0；`installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：main.js **1,160,380 B** sha256 `e67d32a49235ff7a7c6455070320642f4df0e6c7d9655a4c3d84be3715c29749`；manifest **348 B** sha256 `fb4e0a5d2eaea7a15bd028f1231e86a2032a7eb4eca8700d9462d2721580f1fd`（version 3.4.1）；styles.css 28,220 B sha256 `0dcec6f554badee1090d7fec9400f42d2ae0fcac5c9e201eae5838e2b2c3ef29`。仓库与安装目录三文件哈希一致。

新增验证：

- 外部模式备份/修复/兼容回退守卫与 `updateGlobalCli` 守卫；
- 托管维护只调当前实例 `restartManaged`，不再 `killAllDshProcesses`；端口非受管时返回 `maintenance.notManaged`；
- 同 `DSH_HOME + profile` 的会话级 `bridge-live/active-file` 隔离、legacy 回退、`vaultRoot`/路径校验。

边界：legacy `*` 兼容路径仍使用全局状态；同一 DSH_HOME 上共享同一 sessionId 的并发实例不区分；共享 DSH_HOME 的整库备份可能含其它实例数据；多 DSH 面板只跟踪最近激活面板。
