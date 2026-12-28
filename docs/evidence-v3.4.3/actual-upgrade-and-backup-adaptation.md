# 实际升级至 0.4.0-rc.1 与旧备份自动适配验证（2026-12-28）

## 一、实际运行态（用户已升级）

- `Runtime.getVersion` = `0.4.0-rc.1`；全局 `@deepseek-ai/dsh/package.json` = `0.4.0-rc.1`。
- 真实 `C:\Users\Lenovo\.dsh\storages\workspace.json`：`unit.version=3`，`tables` 为 `workspaces,environments`；2 个工作区、2 个环境；每个工作区均有 `defaultEnvironmentId`，每个环境的 `resources[0]` 均为合法 `{kind:'dir',path}`。
- 已安装 Obsidian 插件 manifest = `3.4.3`；`dsh-panel-diag.log` 的 plugin preflight 记录：
  `2026-12-28T02:11:19.589Z preflight admission=ok version=0.4.0-rc.1 level=tested`
  （另有 02:11:21Z、02:13:18Z 同样 `version=0.4.0-rc.1 level=tested`）。
- 与上一轮审计口径的差异：审计时本机仍是 rc.5，当时用隔离安装树 + 真实数据副本验证；本轮确认用户已实际升级，因此将 `0.4.0-rc.1` 从“隔离实测登记”补充为“实机运行确认”。

## 二、旧备份整包恢复到全新 0.4.0-rc.1 home（隔离实验）

隔离目标为临时安装的 `@deepseek-ai/dsh@0.4.0-rc.1`；使用 `cleanup.restoreDshData` 恢复到临时 home，再按插件重装流程调用当前 `writeBridgeFiles(home,'3.4.3','web','package')`。为避免测试指向真实 home，临时备份副本移除了指向原 home 的 `dsh-obsidian-bridge` node_modules 链接条目，再由 `writeBridgeFiles` 在临时 home 内重建；其余 3 个链接按备份恢复。未写入真实 home。

| 旧备份 | 备份内容 | 整包恢复到 0.4.0-rc.1 的结果 |
|---|---|---|
| `C:\Users\Lenovo\.dsh-backup-20261228-100734`（升级前自动备份，`kind=pre-upgrade`） | workspace **v2**、6 个 `session.v4` 日志、profiles（旧 bridge 3.4.3）、storages、skills、`.credentials.yaml` | 目标启动成功；`workspace.json` 自动升为 **v3**（2 工作区/2 环境）；`session/list` 6 条；6/6 的 `state`/`projections`/`events` 全部 ok；桥接日志 `apply called` + `v3 adapter active`；启动日志无 error/failed/not activated/inconsistent/missing 等异常行 |
| `C:\Users\Lenovo\.dsh-backup-manual-20261225-105352`（手动持久备份，bridge 3.4.2） | workspace **v2**、4 个 `session.v4` 日志、旧 profiles/storages/skills/凭据 | `restoreDshData` 后由 `writeBridgeFiles` 更新为 3.4.3；目标启动成功；workspace 自动升 **v3**（2/2）；`session/list` 4 条；4/4 的 state/projections/events 全 ok；启动日志无异常行 |

记录文件：`backup-v3-autoadaptation-result.json`（字段 `experiments[0/1]`：`restoredItems`、`workspaceAfter`、`sessionCount`、`openChecks`、`fatalErrorLines`）。

## 三、旧备份增量补回当前 v3 home（隔离副本）

- 复制真实当前 v3 home 的 `sessions/`、`storages/` 到临时 home；在**临时副本**删除 `session-84cbce1b-71eb-4266-bade-275e3bd4fa98` 的日志目录，并从临时 `workspace.json` 的 `sessionIds` 移除该 id（模拟升级后丢了该条记录/登记）。
- 调用 `restoreMissingChatHistoryFromBackup(manualBackup20261225, tempHome)`：
  - `sessionsCopied=1`、`workspaceSessionsAdded=1`、`workspaceChanged=true`、`warnings=[]`；
  - 最终 workspace 仍为 `unit.version=3`，拥有 `workspaces,environments` 两表、2 工作区、2 环境；被删的会话已登记回来。
- 用目标 0.4.0-rc.1 启动该临时 home：`session/list` 6 条全部 ok；6/6 `state`/`projections`/`events` ok；bridge apply + v3 adapter active；启动日志无异常行。对应 JSON `experiments[2]`（`outcome`、`workspaceAfterRestore`、`launchUrlSeen`、`openChecks`）。

## 四、更早备份的格式抽查（仅元数据，未逐份整包启动）

| 备份 | 数据根 | workspace | 会话日志 |
|---|---|---|---|
| `D:\dsh-backup-20261214-1240` | `.dsh` | v2 | `session.v4.jsonl.zstd` ×1 |
| `D:\dsh-freeze-20261113-1440` | `dsh` | v2 | `session.v4.jsonl.zstd` ×2 |
| `D:\dsh-restore-safety-20261225` | 自身 | v2 | `session.v4.jsonl.zstd` ×3 |

说明：这些备份与已整包恢复验证的两份旧备份同属「workspace v2 + session v4」；未对这三份分别做启动实测。

## 五、结论与边界

- **聊天记录不需要改成 v3**：rc.5 与 0.4.0-rc.1 的 `session.v4` 格式相同；恢复时原字节复制，目标可直接读、继续写入（新增的 `environment/change` 由 DSH 在后续轮次按需追加）。
- **workspace 的 v3 自动适配**：DSH 0.4.0 在启动时自动把 v2 工作区迁移成 v3（含 `defaultEnvironmentId`、`environments`）；插件把旧 v2 工作区补进已 v3 的 home 时也会转成 v3 记录并生成环境；旧备份中已有 v3 记录时则逐项保持引用完整。这里只转换 workspace 结构；v2 本来只有单个 path，因此迁移后的环境只有一个目录资源（无法凭空恢复 v2 不存在的多目录）。
- **配置/插件**：`profiles/`、`storages/` 等整包复制后由目标版本加载，测试的两个旧备份启动正常且桥接生效。插件新版本重装会再写入当前桥接；项目自研的旧桥接包（3.4.2）被更新为 3.4.3 后可正常加载。配置没有独立的“workspace v3”结构需要重写；第三方插件自身的旧配置是否兼容 0.4.0 不在本次保证范围。
- 所有恢复/实验仅写入临时 home；真实 `C:\Users\Lenovo\.dsh` 与真实备份目录未被本脚本修改（实际升级由用户完成）。
