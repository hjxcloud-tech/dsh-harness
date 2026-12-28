# DSH 0.4.0-rc.1 升级后打开会话验证（2026-12-28）

## 方法

- 源数据：本机真实 `DSH_HOME` 的 `sessions/`（6 个 `session.v4.jsonl.zstd`，约 6.6 MB）与 `storages/`（约 0.4 MB；`workspace.json` 为 rc.5 的 v2，2 个工作区、2 条环境路径）。
- 只读复制到临时 home：`C:\Users\Lenovo\AppData\Local\Temp\dsh-040rc1-compat-20261228-0930\upgrade-open-hltofE\home`。
- 目标：隔离安装的 `@deepseek-ai/dsh@0.4.0-rc.1`（package `latest/next`），用 `writeBridgeFiles(isoHome, 'current-source', 'web', 'package')` 写入当前源码生成的桥接。
- 启动 `dsh web --port 3433 --no-open`（仅 DSH_HOME 指向隔离 home，不改真实 profile）。

## 结果

1. **workspace v2 → v3 自动迁移**：目标启动后隔离 home 的 `storages/workspace.json` 变为 `unit.version=3`；2 个工作区均带 `defaultEnvironmentId`；`tables.environments` 有 2 条对应环境（含 `D:\Software\Obsidian` 与默认工作区路径）。
2. **会话列表**：`POST /api/session/list`（`{args:{_request:{}}}` + 本实例 cookie）返回 `ok:true`、`items.length=6`。6 条均 `formatStatus:"current"`；5 条有标题非空、1 条为默认工作区空白会话。所有 `cwd`/标题来自复制数据。
3. **逐会话读取**：对全部 6 个 `sessionId` 调用：
   - `session/state`：6/6 `ok:true`，HTTP 200；
   - `session/projections`：6/6 `ok:true`，HTTP 200；
   - `session/events`（`address.kind=session`，`maxMessages=30`）：6/6 `ok:true`，HTTP 200，返回 `records` 数量分别 168 / 184 / 224 / 176 / 199 / 11。
4. **无头浏览器实际打开**：Chrome headless + CDP 打开复制实例的 DSH 页面；侧栏 tree 显示工作区「Obsidian」及其真实会话。点击标题为「检查dsh0.4.0会话格式适配性」的会话后，正文加载历史消息，包含本会话前序内容「按你建议执行。要保证执行完成之后，能做到更新dsh版本后，打开会话无报错。」及过程消息；`[role="alert"], .error, .error-boundary, [data-error]` 查询结果为空；没有未捕获异常。console 仅记录一条桥接 keydown 安装信息与一条 `[connection] generation is still not ready after 3000ms` 启动期提示（非错误，页面最终正常渲染）。
5. **新增 `environment/change` 事件**：在隔离副本中通过目标 API：
   - `session/create`（request `workspaceId` 指向 Obsidian 迁移后的工作区）→ `ok:true`，新会话 `session-8e42cee4-8d8b-4ecf-b126-ac9119c913bc`；
   - `session/prompt`（带 requestId 的 queue 文本）→ `ok:true, accepted:true`；
   - 随后该会话日志出现 `{"type":"environment/change","seq":6,"time":…,"data":{"id":"39f4fca4-ebae-4a8b-ad94-7d5c6b9831e4"}}`（该环境 id 是隔离副本中新分配的）。
   - 复制 home 此时共 8 个 `session.v4` 日志；用 v3.4.3 的 `scripts/verify-session-repair.mjs <临时 home> <0.4.0-rc.1 包目录>` 全量只读检查 `total=8 ok=8 broken=0 deferred=0 validating=true`，同版本 v4 修复复核 PASS（见 `verify-session-repair-v4-envchange.log`）。

## 边界

- 这是用真实数据副本与真实目标版本进程的隔离验证；不是对本机正在运行的 rc.5 做替换。真实 Obsidian 窗口目验与用户实际点击「更新」仍未由本会话执行。
- 测试进程在验证后由 `taskkill /T /F` 结束；所有写操作仅落在临时 home；真实 `C:\Users\Lenovo\.dsh` 未修改。
