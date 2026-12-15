# dsh-obsidian 适配 DSH 0.3.0 任务清单（第二版·已按 0.3.0-rc.2 实跑回填）

- 状态：**适配与隔离验证已完成**（T4–T12、T16 已关闭；T13 真机面板回归待用户确认）。README/changelog 已由 lead 落笔为 **3.2.0**（兼容区间 `0.1.5-rc.1 ~ 0.3.0-rc.2`，含 Node/备份修复/桥接开关/当前笔记/@ 等并行改动；lead 另行验证了 active-note 运行时上下文 + V3 adapter active）。
- 日期：2026-12-14（第二版）；**2026-12-15 按 0.3.0-rc.2 实跑回填**
- 依据：`docs/dsh-0.3.0-适配设计文档.md`（第二版 + 2026-12-15 复核）
- 目标版本更正：实际落点为 **0.3.0-rc.2**（npm latest/next；本机全局 CLI 已是该版）。rc.1 的判据实验保留为
  历史结论；T4–T12 均在 **0.3.0-rc.2** 上重新实跑/复核，差异见下方「rc.2 复核要点」。

## 阶段 0：环境（已完成 ✅，仅留档）

- [x] **T1 隔离安装 0.3.0-rc.1**
  `npm i @deepseek-ai/dsh@0.3.0-rc.1 --prefix %TEMP%\dsh-030rc1-tree` → **666 包 / 6 分钟 / exit 0**。
  完整性三项：`dsh-web-frontend\package.json` ✅、`dsh-experimental-inspector\lib\worker.js` ✅、`dsh-host-webserver` 与 `dsh-host-authentication-token` 均 `0.3.0-rc.1` ✅。
  **第一版列的三处残缺在干净安装上不存在**，属安装被打断，不是上游打包缺陷（与第一版判断一致）。

- [x] **T2 判据实验（替代第一版的"Host 还是 Origin"实验）**
  隔离树起 `dsh web --port 3081`，9 组请求实测：`GET /` 带跨站头 → **403 `forbidden`**；带**合法 Strict cookie** 仍 → **403**；`/?token=&ob=1` → **303 + SameSite=Strict**；`/api` + `Bearer` + same-origin → **401**（0.3.0 不接受启动 token 作 Bearer）。
  结论：**deny 由 connection 的栅栏在 `webserver/authorize` 事件内返回**，凭据合法也拦；`--trusted-host` 不影响 Origin 闸与 `sec-fetch-site` 闸，方案 B 作废。

- [x] **T3 符号清单**
  `dsh-host-webserver/src/index.ts:784-794`（`authorize`）、`:635`/`:719`（HTTP 与 upgrade 调用点）、`:57`（"deny never emits this event"注释）；
  `dsh-client-connection/src/rpc-host.ts:87-95`（栅栏监听器）、`:60`（`browserPeer`）、`:117-121`（`admit`）；
  `dsh-client-connection/src/api-request-trust.ts:121-151`（三道闸）；
  `dsh-host-authentication-token/src/index.ts:96-106`（303 交换）、`:200-202`（`entry-url` 收集器）；
  `dsh-host-frontend-static/src/index.ts:133-152`（fallback auth 与 `renderIndex`）。

## 0.5 2026-12-15 复核：0.3.0-rc.2 的实际落点（T4–T12 的关闭依据）

- 目标：全局 CLI `@deepseek-ai/dsh@0.3.0-rc.2`；隔离 home 均为临时 `DSH_HOME`，端口 3199/3251/3260/3271/3401/3402 等高位端口；运行中的 web@3080（pid 15284）全程未被重启或触碰（verify-profile S4.7 外证）。
- 上游变化（逐项实读 rc.2 源码 + 实跑）：
  1. 未认证 `GET /` 改由 `dsh-client-remote-connection` 的 Remote 登录页接管：**401 HTML**（含 `id="auth-card"`/`id="token-form"`，无 `__DSH_BOOT__`/桥接数据），不再返回旧版 `authentication required` 文本；
  2. `/api` 认证改为 **cookie 体系**；`Authorization: Bearer <launch token>` 本身不被官方接受，桥接按设计放行后等价于 owner peer；
  3. WebSocket 主通道是 `/api/remote.mux`（`dsh-api-gateway` 的 `registerUpgrade`，`dsh-client-remote-connection` 的 `webserver/upgrade` 监听器）；浏览器 WebSocket 不能带 Authorization，桥接脚本只能追 `?token=`；
  4. `dsh-web-app` 仍在 loader settle + audit 后 emit 一次 `webserver/entry-url` 并打印认证 URL；`connection.requestRejection` 已从上游移除（0/0），`authenticatedUrl`/`authorizeIndex` 只剩 token 插件内部 2/1。
- 真实缺陷（WIP 中已修，详见 §T8/T10 与验收文档）：
  1. **WS 鉴权 401**：注入脚本给 ws URL 追 `?token=`（无 ob），V3 原判据要求 ob=1+query → `/api/remote.mux?token=…` 实测 401。修复：仅 `transport==='upgrade'` 接受裸 query token；HTTP API 裸 query 仍 401（需 Bearer 或 ob=1+query）。
  2. **伪造 Host 绕过 fence**：WIP 的 prepend allow 在凭据命中时直接放行，实测伪造 Host + 合法 Bearer 的 HTTP/WS 请求返回 200/101。修复：用上游 `conn.admit()`（拿掉 `origin`/`sec-fetch-site`/`cookie`/`authorization` 后）做 Host 闸，伪造 Host + 任意凭据仍 403；匿名路由不插队；跨站头 + 有效 Bearer 仍 200（A4）。
  3. **Cordis 注入作用域**：在只注入 `connection` 的作用域调用 `conn.admit()` 会抛 `cannot get property "connection.authentication" without inject`；V3 的 conn 改从 `ctx.inject(['connection','connection.authentication'], …)` 获取（旧 0.2.x 路径不变）。
- 套件结果（完整输出存档见验收文档 §6）：`verify-embed` **11/11、failures=0**；`verify-profile` **34/34**；`verify-source-kind-admission` **5/5**；`verify-package-mode` **10/10**；`verify-setdraft-e2e --timeout 600` **17/17**；`verify-session-repair <真实 home> <全局包>` 同版本 v4 分支 **PASS**（6/6 只读预检）。
- 兼容登记：`DSH_ADAPTED_MAX_TESTED=0.3.0-rc.2`；`DSH_TESTED_VERSIONS` 增 `0.3.0-rc.2`；`COMPAT_BASELINE_VERSION=0.3.0-rc.2`；`COMPAT_BASELINE_FILES=1482`；`SEAM_BASELINE` 35 行（32 期望 + 3 基线零：requestRejection / __DSH_EMBED_TOKEN__ / dsh-fix）；全局树 **1482 文件 / 388 包**；只读自检 `state=intact`、expected=32、present=32、gone/moved/extra 全空。

## 阶段 1：验证两个前提假设（先做，决定方案走向）

- [x] **T4 验证 `{ prepend: true }` 生效**
  rc.1 用最小探针确认；rc.2 上改用真实 V3 适配器复核：`webserver/authorize` / `webserver/request` 均以 `{ prepend: true }` 注册，单测断言 onOptions 与首个决定生效；隔离实跑 `GET /?token&ob=1` 由 303 变为 200（v3 adapter active），WS/API 凭据放行命中。
  验收：`verify-embed` 面板项 200 x2（普通+跨站头）、API Bearer 200 x2、WS 101；日志 `[dsh-obsidian-bridge] embed adapter: v3 adapter active (token len 43)`。

- [x] **T5 验证 token 可取**
  rc.2 实跑：桥接在 `webserver/entry-url` 就绪广播后微任务二次 `emit`，从 `entries[0].url` 取 token；`embed adapter: v3 adapter active (token len 43)`，与启动行 `dsh web: http://127.0.0.1:3199/?token=…` 的 token 长度一致（43）。失败处置（config 注入 / named route）未启用。

## 阶段 2：桥接改造（`src/bridge.ts` 单文件，新增 0.3.0 分支）

- [x] **T6 新增 `embedPatchAuthV3`，旧分支不动**
  结构：`embedActivate` 先试 0.2.x 路径（`authenticatedUrl` 存在 → `embedLegacyActive = true`），否则走 V3；V3 的 `conn` 从 `ctx.inject(['connection','connection.authentication'], …)` 获取（Host 闸所需）。旧 0.2.x 三包裹与 `__dshEmbedPatched` 一字未改。
  验收：`tsc --noEmit` 通过；`tests/bridge.test.ts` 131/131（含旧分支既有断言）；0.2.2-rc.5 本轮未隔离实跑，旧分支行为由既有单测锁定。

- [x] **T7 token 获取**
  `authenticatedUrl` 缺失时改用 `webserver/entry-url` 收集；收集器尚未就绪时等 CLI 的 `entry-url` 广播，再微任务二次 `emit`；仍取不到才 `embedLog('v3 token unavailable')` 并 idle（日志可见，不静默）。rc.2 实测成功：`v3 adapter active (token len 43)`。

- [x] **T8 准入放行（prepend）**
  `webCtx.on('webserver/authorize', handler, { prepend: true })`：凭据全等且 Host 闸通过 → `{kind:'allow', peer: conn.browserPeer}`；其余 `undefined`。凭据三种形态（全部与本次进程 token 全等）：① `Authorization: Bearer <token>`；② `ob=1`+query token；③ **仅 `transport==='upgrade'`** 的裸 query token（浏览器 WebSocket 不能带 Authorization，注入脚本追 `?token=`）。匿名路由（`policy==='anonymous'`）不插队。
  **Host 闸（rc.2 实跑新增）**：用上游 `conn.admit()` 对「去掉 `origin`/`sec-fetch-site`/`cookie`/`authorization` 的同一请求」判一次，`rejection===403` 才判 Host 不可信；伪造 Host + 合法 Bearer/query 仍 403（WIP 曾放行，已修）。
  验收：单测覆盖合法/缺失/错误/伪造 Host/匿名路由/跨站 Bearer；`verify-embed` API Bearer 200 x2、WS 101、伪造 Host 403 x3+WS 403。

- [x] **T9 index 直发（prepend）**
  `webCtx.on('webserver/request', handler, { prepend: true })`：`GET|HEAD` + pathname `/` + `ob=1`+token 全等 + Host 闸通过 → `webServer.readResource(new Request(url,{headers}), conn.browserPeer)` 取渲染结果写回；其余 `next()`。rc.2 上 `/` 由 `dsh-client-remote-connection` 注册为精确匿名路由，`readResource` 仍经 `readRoot(peer)` 落到 `index.html` 并走 `renderIndex` + `tapIndex`，注入不失效。
  验收：`GET /?token&ob=1` → **200**（普通 + 跨站 iframe 头；不是 303），HTML 含 `__DSH_OBSIDIAN_BRIDGE__`/`__DSH_EMBED_TOKEN__`/`__DSH_BOOT__`；`verify-profile` S3.2 双实例 200。

- [x] **T10 回归红线自查**
  单测 + `verify-embed` + `verify-profile`：不带 `ob=1` 的 `/` 仍 303+`SameSite=Strict` cookie；`ob≠1` 不直发 200；无凭据跨站 `GET /` 仍 403 `forbidden`；跨 profile token 401/不通用；API 无凭证 401、伪造 Host（无凭据/合法 Bearer/ob=1+query/WS token）一律 403；`verify-embed` 的未认证 401 仍为红线（0.3.0 body 改为 Remote 登录页，已按新口径断言且不含 boot/桥接数据）。

## 阶段 3：兼容登记

- [x] **T11 登记与基线重抓**
  已登记 **`0.3.0-rc.2`**（实际落点，非 rc.1）：`DSH_TESTED_VERSIONS` 增 `0.3.0-rc.2`，`DSH_ADAPTED_MAX_TESTED='0.3.0-rc.2'`；`COMPAT_BASELINE_VERSION='0.3.0-rc.2'`、`COMPAT_BASELINE_FILES=1482`（全局安装树 1482 文件 / 388 包）；`SEAM_BASELINE` 35 行 = 旧 28 行重抓（`requestRejection` 7/5→0/0；tapIndex 8/3、admit 1/1、authorizeIndex 2/1、authenticatedUrl 2/1、pre-step 36/34、inbox 57/17、__DSH_BOOT__ 11/7、dsh-client-modules 6/4、DSH_HOME 81/19、session-format-catalog 10/8、no-open 11/9、`dsh web:` 2/1、dsh.client 87/41、setDraft 57/12 等）+ 新增 7 行（webserver/authorize 8/5、request 11/9、entry-url 7/5、upgrade 8/5、readResource 8/7、browserPeer 6/4、getOrigin 52/14）；expected 26→32。
  验收：`tests/compat*.test.ts` 40/40（含「上界↔基线版本」「基线文件数/触点数」「两张表零漂移」）；真实全局树只读自检 `state=intact`、scannedFiles=1482、expected=32、present=32、gone/moved/extra 全空；`verify-profile` S3.8 同步并通过。

## 阶段 4：实跑验收

- [x] **T12 六套件在 0.3.0-rc.2 上全跑**
  `verify-embed` **11/11, failures=0**（按 0.3.0 口径校正：未认证 401 登录页、API 裸 query 401、真实 WS `/api/remote.mux?token` 101、伪造 Host 403）；`verify-profile` **34/34**（S3.2 首轮冷启动曾超时一次，单独复跑与最终复跑均过）；`verify-source-kind-admission` **5/5**；`verify-package-mode` **10/10**；`verify-setdraft-e2e --timeout 600` **17/17**（package 模式客户端半在 rc.2 真 Chrome+iframe 中激活）；`verify-session-repair <真实 home> <全局包>` 同版本 v4 分支 **PASS**（6/6 只读预检、1 备份）。另加跑临时跨站 Chrome 探针（不写仓库）：手动 CDP 核对确认 `127.0.0.2` 父页内嵌 `127.0.0.1` iframe（URL 带 `ob=1`）首载成功、`__DSH_EMBED_TOKEN__` len=43、桥接脚本/客户端半/`dsh-bridge-cap` 均激活、`dsh-ui-state len=992 api=200`；自动脚本的 X1/X3 因 CDP iframe context 采集时序未完成（非桥接失败），真机项仍待 T13。
- [ ] **T13 真机面板回归**（需用户同意才改全局安装）
  首屏、聊天收发、插件加载、工作区切换、上传、setDraft 写入；日志判据 `ui-state len` 达正常量级、`api=200`、无 `blankMs` 持续增长。
  **状态：未执行。** 本轮未重启/覆盖全局安装、未触碰运行中的 web@3080，也未在真实 Obsidian 面板内操作；隔离 home + 真 Chrome（含模拟跨站 iframe）只能覆盖到「真实浏览器里的桥接/客户端半」，不能替代 Obsidian 真机。需用户确认改全局安装/停启服务后再做。

## 阶段 5：第二部分（不适配提示与回退）

- [x] **T14 首屏准入预检**（已完成，2026-12-14）
  `probeEmbedAdmission(endpoint, launchUrl)` 导出 + 5 例单测（403/401/303-200/500/抛错 + 请求头断言）；`view.ts` 渲染前调用，命中即不渲染 iframe、直接出卡片。
- [x] **T15 回退后自动重启插件**（已完成，2026-12-14）
  `fallbackToAdaptedDsh()` 成功路径补 `rewriteBridgeAfterUpdate → resetAuthState → refreshView → 延时 reloadSelf`；`reloadSelf` 用 `app.plugins.disablePlugin/enablePlugin`，仅在 `settings.autoStart === true` 时执行（否则会把刚回退的服务留在离线态）。

## 阶段 6：文档

- [x] **T16 README 兼容区间与变更说明**（已完成，2026-12-15，由 lead 落笔）
  lead 已将 README 中英文、`changelog`/`changelog-data.ts` 更新到 **3.2.0**：兼容区间 `0.1.5-rc.1 ~ 0.3.0-rc.2`，包含 0.3.0-rc.2 适配、Node 运行时、备份修复、桥接开关、当前笔记/@、移除 AED 与旧会话修复等；变更条目遵循一句话一条（偏好第 21 条）。本任务提供的精确文案/事实记录见验收文档 §9（历史建议，已落笔）。

## 依赖关系

T4、T5 → T6 → T7 → T8 → T9 → T10 → T11 → T12 → T13 → T16（T4–T12 已完成；T13 待用户确认）
T14、T15 与 T4–T13 互不依赖，可并行（已先行实施）。

## 需要用户确认

1. 是否按本版方案实施：已按用户/lead 指令推进，实际落点升级为 **0.3.0-rc.2**（rc.1 判据结论在 rc.2 上逐项复核；`--trusted-host` 仍作废）。
2. **T13 真机面板回归**：是否同意改全局安装/停启本机 DSH 做真机验收（会结束本机 DSH 进程，面板短暂离线；失败可一键回退到已登记实测版）。本轮未执行。
3. 日常使用版本：本机全局 CLI 已是 0.3.0-rc.2；适配登记上界已到 rc.2，但真机面板回归未完成前是否固定使用由用户决定。
4. T14/T15（首屏准入预检与回退后自动重载插件）行为已在源码/单测层实现，真机项（验收清单 D1–D6）仍待人工核对。
