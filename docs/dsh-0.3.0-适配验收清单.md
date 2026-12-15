# dsh-obsidian 适配 DSH 0.3.0 验收清单（第二版·已按 0.3.0-rc.2 回填）

- 日期：2026-12-14（第二版；第一版同日作废）；**2026-12-15 按 0.3.0-rc.2 实跑回填**
- 目标版本：**0.3.0-rc.2**（实际落点；rc.1 判据结论保留为历史对照）
- 用途：适配完成的判定依据，也是"不得降低安全默认值"的核查表
- 关联：`docs/dsh-0.3.0-适配设计文档.md`、`docs/dsh-0.3.0-适配任务清单.md`

## 1. 必须成立的行为（缺一不可）

| 编号 | 检查项 | 判定方式 | 结果 |
|---|---|---|---|
| A1 | 面板首屏渲染正常，不是 `forbidden`、也不是 `authentication required` | 真机面板 + panel-heart 日志 | **部分 PASS**：隔离 + 真 Chrome 跨站 iframe（panel `127.0.0.2` ≠ iframe `127.0.0.1`，URL 带 `ob=1`）首屏渲染出 DeepSeek Harness（`__DSH_OBSIDIAN_BRIDGE__`/token 43/桥接握手/ui-state 正常），父页未收到 forbidden/认证错误；**真 Obsidian 面板与 panel-heart 日志待 T13** |
| A2 | iframe 首载地址的服务端响应是 **200**（0.3.0 上不再是 303 换 cookie 的路径） | 隔离树 `curl` 带跨站头直发，看状态码 | **PASS**：`verify-embed` 面板项 `GET /?token&ob=1`（普通 + 跨站头）均 200；`verify-profile` S3.2 双实例 200 |
| A3 | 返回的 HTML 含 `__DSH_OBSIDIAN_BRIDGE__` 与 `__DSH_EMBED_TOKEN__` | 同上，`curl` 抓 body 后检索 | **PASS**：`verify-embed` 断言 body 含 `__DSH_OBSIDIAN_BRIDGE__`、`__DSH_EMBED_TOKEN__="`、`__DSH_BOOT__`；真 Chrome 跨站 iframe 内 `tokLen=43`、`bridge=true` |
| A4 | `/api` 带 `Bearer <本次 token>` 返回 200（跨站头下也成立） | 隔离树直发 `POST /api/session/list` | **PASS**：`verify-embed` API Bearer 项 same-origin 与 cross-site 头均 200（RPC 信封）；真 Chrome 跨站 iframe 内桥接 `ui-state api=200` |
| A5 | WebSocket 升级成功（聊天可收发） | 真机对话一轮 | **部分 PASS**：`verify-embed` 真实 `/api/remote.mux?token=…` 升级 **101**（无凭据 401、跨站无凭据 403、伪造 Host 403）；**真机一轮聊天收发待 T13** |
| A6 | `ui-state` 长度达正常量级（≥10k） | panel-heart 日志 | **部分/待验**：真 Chrome 跨站 iframe 空工作区实测 `dsh-ui-state len=992, api=200`（首屏正常）；≥10k 需打开含消息会话，真机 panel-heart 日志待 T13 |

## 2. 不得发生的行为（回归红线）

| 编号 | 禁止项 | 判定方式 | 结果 |
|---|---|---|---|
| B1 | 不带 `ob=1` 的 `GET /` 行为改变（必须仍是 303 + `SameSite=Strict` cookie） | 单测 + 隔离树实测 | **PASS**：`verify-embed`「浏览器路径」303+`dsh-auth-` cookie；「ob≠1」303 不直发 200；单测覆盖 |
| B2 | 凭据缺失或错误时被放行（必须仍是原判定 401/403） | 单测三例 | **PASS**：单测（缺/错/伪造 Host/匿名路由/跨站）；`verify-embed` API 无凭证 401、伪造 Host 403 x3+WS 403 |
| B3 | 无凭据的跨站请求被放行（`Origin: http://evil.example` 或 `Sec-Fetch-Site: cross-site` 且无 token，**必须仍 403**） | 单测 + 隔离树实测 | **PASS**：单测；`verify-embed` 无凭据跨站 `GET /` → 403 `forbidden`、跨站无凭据 WS → 403 |
| B4 | 跨 profile / 跨进程 token 被接受 | `verify-embed` S3.5 | **PASS**：`verify-profile` S3.5 裸 401、跨 profile token 401/401（`verify-embed` 的跨 profile 场景由 S3.5 承担；两处脚本命名以输出为准） |
| B5 | 旧版（0.2.2-rc.5）行为发生任何变化 | 现有单测 + `verify-profile` 34/34 | **PASS（有限）**：旧 0.2.x 分支代码一行未改、既有单测全过；本轮 0.2.2-rc.5 实机未复跑（机上无旧隔离树，全局已 rc.2），列为剩余风险 |
| B6 | 适配期间改动 DSH 上游源码 | diff 范围仅限本仓库 | **PASS**：改动仅本仓库 `src/bridge.ts`、`src/compat*.ts`、对应测试、`scripts/verify-*`、`scripts/dsh-compat-diff.mjs`、`docs/`；未改全局安装树与上游源码 |
| B7 | 用 `--trusted-host` 绕过（已证无效，不得作为实现手段混入） | 检索改动中是否出现该参数 | **PASS**：本轮改动未引入 `--trusted-host`；设计/文档仍明确其无效 |

## 3. 第一版文档错误的纠正验收（防回归）

| 编号 | 检查项 | 判定方式 | 结果 |
|---|---|---|---|
| C1 | 准入放行监听器必须 `{ prepend: true }`，且实测先于 connection 的监听器被调用 | T4 探针日志 | **PASS**：单测断言 onOptions=`{prepend:true}`；隔离实跑面板 200/API 200/WS 101 证明先于栅栏生效 |
| C2 | 不得依赖"改 `auth` 求值返回 `'required'`"（index 本来就是 required） | 代码检索：无对路由 auth 的改写 | **PASS**：未改写路由 `auth`；V3 只注册 authorize/request 事件监听器 |
| C3 | 不得依赖 `conn.authorizeIndex` / `conn.admit` / `conn.requestRejection` 三个符号存在 | 代码检索 + 0.3.0 上不出现 `no browser-auth API` 之外的静默路径 | **PASS（有修正）**：V3 不依赖三者作放行门；`conn.admit` 仅用于 Host 闸（在 `connection.authentication` 作用域调用，缺失时 V3 idle + 日志）；旧分支保留原包裹。`requestRejection` 在 rc.2 已不存在（0/0），不影响 V3 |
| C4 | token 获取必须走 `webserver/entry-url` 或明确的备选，不允许"取不到就静默跳过" | 日志里必须有 `v3 token unavailable` 或成功行 | **PASS**：隔离实跑日志 `v3 adapter active (token len 43)`；`v3 token unavailable` 分支保留（单测断言源码含该字符串） |

## 4. 第二部分验收（提示与回退）

| 编号 | 检查项 | 判定方式 | 结果 |
|---|---|---|---|
| D1 | 服务端返回 403 时，面板**不渲染 iframe**，直接出提示卡（不再等 120 秒） | 真机：把 DSH 换成 403 状态后开面板，首屏即卡片 | 已实现（`view.ts` 渲染前 `probeEmbedAdmission`，命中不建 iframe）；**真机待验** |
| D2 | 卡片区分「准入被拒」与「需要认证」两套文案 | 人工核对中英文 | 已实现（`i18n.ts` 两套文案）；**真机/人工待验** |
| D3 | 版本高于实测上界时，卡片追加"高于已实测上界（区间），可回退到 X" | 人工核对 | 已实现（`view.ts`/`compat` 逻辑）；**真机/人工待验** |
| D4 | 探测失败（超时/异常）不阻断正常启动 | 单测 + 断网/关服务手测 | **PASS（单测）**：`service-manager.test.ts` 的 `probeEmbedAdmission` 真值表含 500/抛错→`unknown`（不阻断）；真机断网手测待验 |
| D5 | 回退安装成功后自动重载插件（`disablePlugin` + `enablePlugin`），面板按新版本重新适配 | 真机：回退后观察插件重载与面板恢复；失败时静默跳过不弹错 | 已实现（`main.ts`：`rewriteBridgeAfterUpdate → resetAuthState → refreshView → 延时 reloadSelf`，仅 `autoStart=true` 重载）；**真机待验** |
| D6 | 环境类判定不弹模态框（只有点"回退"后的安装确认框） | 人工核对偏好第 22 条 | 已实现（环境判定只出卡片、`compat` 无弹窗台账；单测锁定）；**人工核对待验** |

## 5. 套件通过基线

| 套件 | 通过基线 | 实际 |
|---|---|---|
| `verify-embed` | 11/11，failures=0 | **PASS：11/11，failures=0**（`verify-embed-030rc2-final.txt`；按 0.3.0 口径校正 401 登录页、API 裸 query 401、真实 `/api/remote.mux` WS 101、伪造 Host 403） |
| `verify-profile` | 34/34 | **PASS：34/34**（`verify-profile-030rc2-final.txt`；S3.2 首轮冷启动曾超时一次，独立复跑与最终复跑均过；S3.8 已同步 expected=32） |
| `verify-source-kind-admission` | 5/5 | **PASS：5/5**（`verify-source-kind-030rc2-final.txt`，`--root` 全局 0.3.0-rc.2 树） |
| `verify-package-mode` | 10/10 | **PASS：10/10**（`verify-package-mode-030rc2-final.txt`） |
| `verify-setdraft-e2e` | 17/17 | **PASS：17/17**（`verify-setdraft-030rc2-after1.txt`，`--timeout 600`；package 模式客户端半在 rc.2 真 Chrome+iframe 激活） |
| `verify-session-repair` | 同版本分支 PASS | **PASS**（`verify-session-repair-030rc2.txt`：同版本 v4 修复分支，broken→fixed→ok + 1 备份；真实 home 6 会话只读预检 6/6） |
| `npm run release:check` | 全绿（test + lint + typecheck + check:review + lint:review） | **部分**：当前树相关 vitest **171/171**（`tests/bridge.test.ts` + `tests/compat.test.ts` + `tests/compat-diff.test.ts`，含 lead 的 active-note 测试）、`tsc --noEmit` exit 0、`eslint src/bridge.ts src/compat.ts src/compat-diff.ts` exit 0；整套 `release:check` 由 lead 发版流程统一跑（版本已落 3.2.0） |

失败项处理：任一失败必须写明"属上游语义变化 / 属本插件缺陷"；属后者回到任务清单修订，不得以"不影响主流程"结案。

## 6. 证据存档要求

每个验收项须附可复现证据，不接受结论性描述：

- 命令原文与完整输出（含通过/失败计数）；
- 隔离树与全局树的 `package.json` 版本读数；
- 真机项附日志片段（`dsh-panel-heart.log`、`dsh-panel-diag.log` 对应时间行）；
- 403/200 的状态码对比须保留请求头原文（`Origin`、`Sec-Fetch-*`）。

**本轮（2026-12-15，0.3.0-rc.2）已保存的完整输出**（均为 `%TEMP%` 下文件，机器本地留档；关键结论已写入本文件与最终报告）：

- `verify-embed-030rc2-final.txt`（审计时以实际最终文件为准）—— `verify-embed` 11/11、failures=0；
- `probe-ws-030rc2-before2.txt` —— 未认证 401 登录页、WS `/api/remote.mux?token` 修复前 401 / `?ob=1` 101、伪造 Host 403 等原始探测；
- `verify-profile-030rc2-final.txt` —— `verify-profile` 34/34（含 S3.2/S3.5/S3.7/S3.8、S4.7 外证 web@3080 pid 15284 存活）；
- `verify-source-kind-030rc2-final.txt` —— 5/5；
- `verify-package-mode-030rc2-final.txt` —— 10/10；
- `verify-setdraft-030rc2-after1.txt` —— 17/17（Chrome headless + iframe；`note=setdraft`、`sd=true`、`had=false`、`nBridge=1`）；
- `verify-session-repair-030rc2.txt` —— 同版本 v4 PASS（6/6 只读预检、1 备份）；
- `compat-diff-030rc2-after-seams.json` / `compat-diff-030rc2-self.txt` —— 全局树 1482 文件 / 388 包、35 行触点（32 same + 3 absent-both）、GONE=0/moved/new=0；
- `seam-selfcheck-030rc2.txt` —— 真实全局树只读自检 `state=intact`、scannedFiles=1482、expected=32、present=32、gone/moved/extra 全空；
- `verify-crosssite-030rc2-v2.txt` —— 临时跨站 Chrome 探针（不写入仓库脚本；panel `127.0.0.2` ≠ iframe `127.0.0.1`，iframe URL 带 `ob=1`）。**自动断言 X1/X3 因临时脚本在 CDP 里采集 iframe executionContext 的时序 bug 未完成（不是桥接失败）；同一实例的手动 CDP 核对确认**：iframe 文档 origin=`http://127.0.0.1:3291`、title=`DeepSeek Harness`、`__DSH_EMBED_TOKEN__` len=43、`__DSH_OBSIDIAN_BRIDGE__`=true、`__DSH_BOOT__.entries` 含 `dsh-obsidian-bridge`、`__DSH_BRIDGE_SET_DRAFT__` 为函数、父页收到 `dsh-bridge-ready`/`dsh-bridge-client`/`dsh-bridge-cap{setDraft:true}`、`dsh-ui-state len=992 api=200`（空工作区首屏）。真机/WS 浏览器端到端仍待 T13（WS 101 由 `verify-embed` 原始协议探针覆盖）；
- 版本读数：全局 `C:\Users\Lenovo\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\package.json` = `0.3.0-rc.2`；隔离 home 内各 `@deepseek-ai/dsh*` 均 `0.3.0-rc.2`；运行中 web@3080 未重启。

**真机项待补**：A1/A5/A6 与 D1–D6 所需的 `dsh-panel-heart.log` / `dsh-panel-diag.log` 真实 Obsidian 面板日志尚未采集（T13 未执行）。

## 7. 版本登记一致性

- [x] `DSH_TESTED_VERSIONS` 含 `0.3.0-rc.2`（实际落点；rc.1 仅历史判据，未登记）
- [x] `DSH_ADAPTED_MAX_TESTED` 已上推：`0.2.2-rc.5` → **`0.3.0-rc.2`**
- [x] `compat-diff.ts` 触点指纹与包集计数同批重抓：`COMPAT_BASELINE_VERSION='0.3.0-rc.2'`、`COMPAT_BASELINE_FILES=1482`、`SEAM_BASELINE` 35 行（32 期望 + 3 基线零；expected 26→32）；包集 388（全局树 1482 文件）
- [x] 单测中「上界 ↔ 指纹基线」一致性断言通过：`tests/compat*.test.ts` 40/40；`verify-profile` S3.8 通过
- [x] 只读触点自检 `state=intact`、`gone/moved/extra` 全空：`seam-selfcheck-030rc2.txt`（scannedFiles=1482、expected=32、present=32）

## 8. 用户确认

| 项目 | 结论 | 日期 |
|---|---|---|
| 第二版方案（含 prepend、弃用 `--trusted-host`） | 已按用户/lead 指令执行；实际落点升级为 0.3.0-rc.2，追加 Host 闸与 upgrade query token 修正（见设计文档 §1.5/§5.3） | 2026-12-15 |
| 真机验收是否装 0.3.0-rc.2 到全局 / 停启本机 DSH | **待用户确认**（本轮全局 CLI 已是 rc.2，但未重启/未改全局安装、未在真实 Obsidian 面板操作） | — |
| 日常版本固定 | 待用户决定（全局已是 0.3.0-rc.2；T13 未做） | — |
| 适配结果验收 | 隔离验证 + 真 Chrome iframe 已通过；真机项 A1/A5/A6、D1–D6 待 T13/人工核对 | 2026-12-15（部分） |

## 9. README / changelog 精确文案建议（**已落笔：lead 已记为 3.2.0，尚未发布**；以下为交办时给出的精确事实/句子，留档）

> 2026-12-15 更新：lead 已完成 README 中英文、`changelog`/`changelog-data.ts`、`release.yml` notes 与版本号 3.2.0（兼容区间 `0.1.5-rc.1 ~ 0.3.0-rc.2`，含 0.3.0-rc.2 适配、Node、备份修复、桥接开关、当前笔记/@、移除 AED 与旧会话修复等）。以下条目保留为核对依据。

**README 兼容区间与事实**（替换旧上界 `0.2.2-rc.5` 相关表述）：

- 实测兼容区间：`0.1.5-rc.1 ~ 0.3.0-rc.2`；`0.3.0-rc.2` 已登记 `DSH_TESTED_VERSIONS` 并作为 `DSH_ADAPTED_MAX_TESTED`。
- 高于 `0.3.0-rc.2` 的版本判 `untested-newer`；卡片可回退到 `0.3.0-rc.2`（区间内回退按「严格低于当前的最高已测版本」规则，如 `0.3.0-rc.2` → `0.2.2-rc.5`）。
- `0.3.0-rc.2` 实测结果：`verify-embed` 11/11（failures=0）、`verify-profile` 34/34、`verify-source-kind-admission` 5/5、`verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17、`verify-session-repair` 同版本 v4 PASS；全局安装树 1482 文件 / 388 包，触点自检 `state=intact`（32/32）。
- 行为说明：0.3.0 未认证 `GET /` 返回 401 的 Remote 登录页（插件预检仍识别为「需要认证」）；嵌入 iframe 首载仍由桥接 `ob=1` 直发 200；聊天 WebSocket（`/api/remote.mux`）通过桥接追加 query token 完成握手；伪造 Host 一律 403。
- 限制：`0.3.0-rc.2` 的真 Obsidian 面板回归（首屏/聊天/上传/工作区/setDraft 真机）**待用户确认后再做**；未登记的 0.3.0 正式版不宣称兼容。

**changelog（一句话一条，可直接粘贴；版本号以 lead 发版为准）**：

1. `适配 DSH 0.3.0-rc.2：浏览器准入迁到 webserver 事件，桥接改用事件级 V3 适配器（entry-url 取 token、authorize prepend 放行、request prepend 直发 index）。`
2. `修复嵌入手机会话：WebSocket 升级用 query token（仅 upgrade 传输接受；HTTP API 裸 query token 仍 401），0.3.0 上 /api/remote.mux 握手恢复 101。`
3. `加固嵌入安全：桥接用上游 conn.admit() 做 Host 闸，伪造 Host 即使携带合法 Bearer / query token 仍 403；匿名路由与旧 0.2.x 分支不受影响。`
4. `兼容登记上推至 DSH 0.3.0-rc.2：DSH_TESTED_VERSIONS / 上界 / 触点基线同步（35 触点、expected 32；全局树 1482 文件 / 388 包），0.3.0 未认证 401 改由 Remote 登录页呈现（预检仍判 auth）。`
5. `验证：verify-embed 11/11（failures=0）、verify-profile 34/34、verify-source-kind-admission 5/5、verify-package-mode 10/10、verify-setdraft-e2e 17/17、verify-session-repair 同版本 PASS；真机面板回归待用户确认。`

**不建议写进 README/changelog 的表述**：不要写「0.3.0 正式版已适配」「真机全量通过」「0.3.0 上无需认证」；真机项（A1/A5/A6、D1–D6）尚未完成。
