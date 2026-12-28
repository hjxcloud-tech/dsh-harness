# workspace v3 备份补回修复证据（2026-12-28）

## 修复前（审计阶段）

- 用旧版 `restoreMissingChatHistoryFromBackup` 处理：当前 v3 home（真实 rc.5 v2 workspace 经目标 0.4.0-rc.1 迁移所得）+ v3 备份（较当前多一个 workspace `3333…`、多一个 session `session-v3-merge-probe-0001`）。
- 结果：`workspaceChanged=true`、`workspaceSessionsAdded=1`，但 `environmentsKeys` 只有原有两个环境，缺新增 workspace 的 `defaultEnvironmentId`。
- 随即以目标 0.4.0-rc.1 启动该隔离 home：进程退出 `code=1`，报
  `workspace domain is inconsistent: workspace '33333333-…' names the missing environment 'eeeeeeee-…'`。

## 修复后（v3.4.3）

- 重新构建 `src/cleanup.ts` bundle，并在同一构造法的新临时目录复跑（`probe-v3-merge.cjs`）。
- `workspace-v3-merge-result.json`：`sessionsCopied=1`、`workspaceChanged=true`、`workspaceSessionsAdded=1`、`warnings=[]`；`workspaceIds` 增加 `3333…`；`environmentsKeys` 增加 `eeeeeeee-…`；`addedWorkspaceEnvironmentPresent=true`；`unit.version=3`。
- 随后启动目标 0.4.0-rc.1：日志出现 `dsh web: http://127.0.0.1:3411/?token=…`（启动成功即已监听），在调用 `taskkill` 前 JSON 记录 `sawUrl=true`、`exited=false`；`workspace-v3-merge-probe.log` 的 `BOOT: [exit code=1 …]` 是验证脚本主动结束子进程后子进程返回的结果，不是启动报错。见 JSON 中 `exitedBeforeKill`/`sawUrl` 字段（`probe-v3-merge.cjs` 在 kill 前写入）。

## 回归

- `tests/cleanup.test.ts` 新增 v3 环境合并、残缺环境跳过、v2→v3、v3→v2 四个场景。
- `tests/backup-repair.test.ts` 新增 v3 有效识别、缺环境拒绝、v3 超集恢复、资源只增不减四个场景。
- 最终 `npm run release:check`：952 passed / 3 skipped，exit 0。
