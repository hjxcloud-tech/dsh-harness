# dsh-obsidian 适配 DSH 0.3.0 设计文档（第二版·已按 0.3.0-rc.2 复核）

- 状态：**已实施并在 0.3.0-rc.2 上验证**（隔离验证 + 真 Chrome iframe 已完成；T13 真 Obsidian 面板回归待用户确认）；lead 已落笔 README/changelog 并记为 **3.2.0**（兼容区间 `0.1.5-rc.1 ~ 0.3.0-rc.2`；尚未发布）
- 日期：2026-12-14（第二版；第一版同日作废，错误清单见 §4）；**2026-12-15 按 0.3.0-rc.2 复核回填**
- 复核依据：`@deepseek-ai/*@0.3.0-rc.2` 全局安装树源码（`src/*.ts` 与 `lib/*.js`）＋ 隔离 `DSH_HOME` 实跑 + 真 Chrome headless
- 关联：`src/bridge.ts`、`src/compat.ts`、`src/service-manager.ts`、`src/view.ts`、`src/main.ts`

## 1. 结论先行

1. **403 的来源**：不是路由 `auth` 求值返回 `deny`，也不是 token 或端口问题，而是 `@deepseek-ai/dsh-client-connection` 注册在 `webserver/authorize` 上的**浏览器信任栅栏（browser-trust fence）**监听器返回的 `{ kind: 'deny', status: 403 }`。触发条件是**跨站 iframe 的请求标记**（`Origin: app://obsidian.md` 或 `Sec-Fetch-Site: cross-site`），与凭据是否合法无关。
2. **第一版最关键的判断不成立**：index 路由的 `auth` 是**以请求为入参的函数**，但它的返回值只有 `'required'` 与 `'anonymous'`，**从不返回 `'deny'`**；因此 `ctx.bail('webserver/authorize')` **确实会派发**，问题不是"事件收不到"，而是**顺序**：connection 的监听器先返回 deny，`bail` 取第一个非空决定，后注册的监听器永远轮不到。
3. **桥接在 0.3.0 上失效有两处独立原因**，实测启动日志直接可见：
   - `[dsh-obsidian-bridge] embed adapter: no browser-auth API (pre-0.1.2) — idle` —— `conn.authenticatedUrl()` 在 0.3.0 已不存在，取不到 token，整段适配在 `embedActivate` 就退出，**连 `embedPatchAuth` 都没进**；
   - 即使进了，`requestRejection` / `admit` / `authorizeIndex` 三个符号也确实都不存在（第一版已指出）。
4. **`--trusted-host` 路线（第一版方案 B）已证无效**，无需再做判据实验：源码里栅栏是三道独立闸，`--trusted-host` 只影响第一道（Host），另两道（`sec-fetch-site: cross-site` 无条件拒、Origin 必须是同一 http(s) authority）与它无关；且 `--trusted-host` 的取值校验只接受 bare `host[:port]`。
5. **修订后的方案 A 比第一版小得多**：不需要包 `admit()`、不需要重做 `authorizeIndex`，也不需要改路由 `auth`。全部落在 `src/bridge.ts` 的新增 0.3.0 分支里，三件事：取 token、在 `webserver/authorize` 上**prepend** 一个凭据放行、在 `webserver/request` 上**prepend** 一个 index 直发。

## 1.5 2026-12-15 复核：实际落点为 0.3.0-rc.2（实施后回填）

**目标版本**：npm latest/next 已是 `0.3.0-rc.2`，本机全局 CLI 也是该版；本节及后续回填均以 **0.3.0-rc.2** 为准，rc.1 的判据结论只作历史对照。隔离 home 全部用临时 `DSH_HOME`，端口 3199/3251/3260/3271/3401/3402，未触碰运行中的 web@3080。

**rc.2 相对 rc.1 的关键变化（源码 + 实跑）**：

1. **未认证 `GET /` 改为 Remote 登录页**：`dsh-client-remote-connection` 注册精确匿名路由 `/`，`readRoot` 在无 peer 时返回 **401 HTML**（`id="auth-card"`/`id="token-form"`，无 boot/桥接数据），不再是 token 插件的 `authentication required` 文本。预检仍判 `auth`（401 红线不变）；`verify-embed` 的 401 断言已按此口径更正。
2. **`/api` 认证是 cookie 体系**：官方 token 插件只从 `Cookie` 认浏览器/API 凭据；桥接的 `Bearer <launch token>` 经 `webserver/authorize` 放行为 owner peer，`ob=1`+query token 同理。**HTTP API 的裸 query token 不是凭据**（401）——旧 0.2.x 的「API query token → 200」脚本期望已过时。
3. **WebSocket 主通道 `/api/remote.mux`**：由 `dsh-api-gateway` 通过 `webServer.registerUpgrade({path:'/api/remote.mux', auth:'required'})` 注册；升级先过 `webserver/authorize`，再走 `webserver/upgrade` 瀑布。浏览器 WebSocket 不能设 `Authorization`，注入脚本只能给 ws URL 追 `?token=`（无 `ob`）；**V3 必须仅对 `transport==='upgrade'` 接受裸 query token**，否则实测 `/api/remote.mux?token=…` 返回 **401**（WIP 真实缺陷，已修；修复后 101）。
4. **`connection.requestRejection` 已移除**（7/5→0/0）；`authenticatedUrl`/`authorizeIndex` 只剩 token 插件内部 2/1；`connection.admit()` 仍在（HostConnectionService.admit），但 0.3.0 的 `/api`/WS 不再经它，桥接 V3 只把它当 **Host 闸**用。
5. **`webserver/entry-url` 时序仍成立**：`dsh-web-app` 在 loader settle + audit 后 emit 一次该事件并打印 `dsh web: …?token=…`；桥接「先等广播 → 微任务二次 emit」取到 token（`v3 adapter active (token len 43)`）。
6. **`readResource('/')` 在 rc.2 仍可用**：`/` 精确路由由 remote-connection 接管，`readResource` 用传入的 `peer` 走 `readRoot(peer)` → 再次 `readResource('index.html', peer)` → fallback 静态资源 → `renderIndex` + `tapIndex`；注入链未断。`frontend-static` 在 rc.2 新增 `pagePeer.signal.throwIfAborted()`，`conn.browserPeer` 存活可用。
7. **Cordis 注入作用域坑**：在只注入 `connection` 的作用域里调用 `conn.admit()` 会抛 `cannot get property "connection.authentication" without inject`。V3 的 conn 必须取自 `ctx.inject(['connection','connection.authentication'], …)`；旧 0.2.x 路径仍在仅 `connection` 的作用域里走 `authenticatedUrl`，不受影响。

**实施中对第二版设计的必要修正**：

- **凭据形态**：在 §5.3 两处之外增加「仅 upgrade 传输的裸 query token」；HTTP API 裸 query 仍 401（见 §5.3 修订）。
- **Host 闸**：WIP 的 prepend allow 会在凭据命中时绕过整个浏览器信任栅栏——实测**伪造 Host + 合法 Bearer** 的 HTTP/WS 请求返回 200/101。改为用上游 `conn.admit()` 去掉 `origin`/`sec-fetch-site`/`cookie`/`authorization` 后判 Host：`rejection===403` 才判 Host 不可信；伪造 Host + 任意凭据仍 403，匿名路由不插队，跨站头 + 有效 Bearer 仍 200（A4）。这是对 §5.3「不放宽 sec-fetch-site / Origin」的显式修订：保留 Host 闸，Origin/Sec-Fetch-Site 只约束无凭据请求（嵌入面板本身就是跨站上下文）。
- **注入声明**：V3 的 `conn` 与 `connection.authentication` 同作用域注入；旧版没有该服务时第二次注入不触发，旧路径不受影响。

**验证结果**：`verify-embed` 11/11、`verify-profile` 34/34、`verify-source-kind-admission` 5/5、`verify-package-mode` 10/10、`verify-setdraft-e2e` 17/17、`verify-session-repair` 同版本 v4 PASS；兼容基线/登记见 §10 与验收文档 §7。**T13 真 Obsidian 面板回归未做**（未改全局安装/未停启 3080），为剩余风险。

## 2. 实测证据（可复现）

隔离树：`npm i @deepseek-ai/dsh@0.3.0-rc.1 --prefix %TEMP%\dsh-030rc1-tree`（666 包，6 分钟，exit 0）。完整性：`dsh-web-frontend\package.json` 存在、`dsh-experimental-inspector\lib\worker.js` 存在、`dsh-host-webserver` 与 `dsh-host-authentication-token` 均为 `0.3.0-rc.1`。启动：`node <树>\node_modules\@deepseek-ai\dsh\lib\bin.js web --port 3081 --no-open`。

| # | 请求 | 响应 | 说明 |
|---|---|---|---|
| 1 | `GET /`（无任何 header） | `401` | 无凭据 |
| 2 | `GET /` + `Origin: app://obsidian.md`、`Sec-Fetch-Site: cross-site`、`Sec-Fetch-Mode: navigate`、`Sec-Fetch-Dest: iframe` | **`403`，body `forbidden`** | 复现用户看到的 403 |
| 3 | `GET /` + 仅 `Sec-Fetch-Site: same-origin` | `401` | 无 Origin 也 401，说明 403 是被跨站标记触发的 |
| 4 | `GET /?token=<T>&ob=1`（带或不带跨站头） | **`303`** | token 交换在准入**之前**完成，`ob=1` 完全不参与，改成一概 303 |
| 5 | 上一步的响应头 | `set-cookie: dsh-auth-…=…; HttpOnly; SameSite=Strict` | Strict cookie，跨站 iframe 不会回传 |
| 6 | `GET /` + 该 cookie + 跨站头 | **`403`** | **有合法 cookie 也照样 403**：栅栏不看凭据 |
| 7 | `GET /` + 该 cookie、无跨站头 | `200` | 非跨站上下文正常 |
| 8 | `POST /api/session/list` + 跨站头 + `Authorization: Bearer <T>` | `403` | /api 同样被栅栏拦 |
| 9 | `POST /api/session/list` + same-origin + `Bearer <T>` | `401` | 栅栏过了，但 0.3.0 **不接受启动 token 作 Bearer**（换成了 cookie/Operator 体系） |
| 10 | `GET /` + cookie 拿到的 HTML | 含 `__DSH_OBSIDIAN_BRIDGE__` 脚本与 `__DSH_BOOT__` | **`tapIndex` 注入在 0.3.0 上仍然生效**，注入层不用重写 |

第 2、6 两条合起来就是用户的现场：iframe 先被 303 换成 Strict cookie（第 4、5 条），下一次请求要么不带 cookie（跨站）要么带了也被栅栏拒（第 6 条），最终停在白屏 `forbidden`。

## 3. 0.3.0 准入链的真实调用顺序

| 阶段 | 位置 | 行为 |
|---|---|---|
| ① 请求瀑布 | `dsh-host-webserver/lib/index.js` 的 `listener` → `ctx.waterfall(this,'webserver/request',…)` | 在**准入之前**。`dsh-host-authentication-token/src/index.ts:96-106` 在此处对 `pathname === '/' && has('token')` 调 `auth.authorizeIndex()`，成功即 `303 → ./` 并铸 Strict cookie，再不进准入 |
| ② 准入求值 | `dsh-host-webserver/src/index.ts:784-794` `authorize(request, auth)` | `authPolicy()`=`typeof auth==='function'? auth(request) : auth ?? 'required'`；仅 `'deny'` 短路 |
| ③ 准入事件 | 同文件 `ctx.bail(this,'webserver/authorize',request,policy)` | **bail 取第一个非空决定**，顺序＝注册顺序（`cordis` 的 `_resolve` 按 hooks 数组顺序、`{prepend:true}` 走 `unshift`） |
| ④ 栅栏 | `dsh-client-connection/src/rpc-host.ts:87-95` | `if (!this.isTrustedRequest(facts)) return {kind:'deny',status:403}`；否则走 `authentication.authenticate()` |
| ⑤ 栅栏判据 | `dsh-client-connection/src/api-request-trust.ts:121-151` | ①Host 闸（loopback / 绑定地址 / `trustedHosts`）②`sec-fetch-site === 'cross-site'` 直接 false ③有 Origin 时必须 `originUrl.host === hostUrl.host` 且 scheme 为 http(s)（`app:` 直接 false） |
| ⑥ index 资源 | `dsh-host-frontend-static/src/index.ts:133-152` | fallback 的 `auth` 函数返回 `'required'`（index/根）或 `'anonymous'`（静态资源）；`resource` 里 `ctx.webServer.renderIndex(html, peer)`（tapIndex 在此生效） |

即：**事件不是没派发，是没轮到**；而 token 交换发生在整条准入链之前，所以 `ob=1` 在 0.3.0 上是死参数。

## 4. 第一版文档的错误清单

| # | 第一版断言 | 实测/源码 | 后果 |
|---|---|---|---|
| E1 | 路由 `auth` 以请求为入参、跨站 iframe 被判 `deny`；`deny` 在 `ctx.bail` 之前返回，事件永不派发 | index 的 `auth` 只返回 `'required'`/`'anonymous'`（`dsh-host-frontend-static/src/index.ts:134-137`）；deny 由 connection 的监听器在**事件内部**返回 | T5「令 auth 求值返回 required」是空操作（本来就是 required）；T6 的方案因顺序问题无效 |
| E2 | 注册 `webserver/authorize` 监听器即可接管 | `bail` 取第一个决定，connection 在插件 apply 早期注册，桥接永远排后面 | 必须加 `{ prepend: true }`，否则恒无效（第一版没提） |
| E3 | 去掉 `authorizeIndex`：index 准入由 WebServer 统一管理，需要"重做 ob=1 快速通道" | ob=1 失效的真正原因是 token 交换在准入前把 `/` 改写成 303 + Strict cookie；且 `tapIndex` 仍生效 | T7 描述的方向对，落点错：要重做的是"在 303 之前直发 index"，不是"重做 index 准入" |
| E4 | `?? (policy === 'anonymous' ? allow : {kind:'deny',status:401})` | 实际是 `status: 503`（`dsh-host-webserver/src/index.ts:788`），且 allow 之后还有两道二次判定（required 无 peer→503、peer.signal.aborted→401） | 引用不实；实现时若按 401 判会误判 |
| E5 | `Forbidden` 字面量出自 `{401:'Unauthorized',403:'Forbidden',503:'Service Unavailable'}[status]` | 该映射只在 **WebSocket upgrade** 拒绝行里用；HTTP 路径写的是小写 `forbidden`（`dsh-host-webserver/src/index.ts:639`） | 现象定位会跑偏：大写 `Forbidden` 指向升级通道，小写指向 HTTP |
| E6 | 方案 B（`--trusted-host`）"可能不对症，需先验证判据" | 源码即可判死：`assertTrustedAuthority` 只收 bare `host[:port]`；栅栏的 Origin 闸要求 http(s) 同 authority；`sec-fetch-site: cross-site` 无条件拒 | B 不必再验，直接弃用 |
| E7 | 桥接"静默跳过，一行日志都不留" | 实测有日志：`[dsh-obsidian-bridge] embed adapter: no browser-auth API (pre-0.1.2) — idle`；但**根因在 `authenticatedUrl` 缺失**（第一版未提），不是三符号缺失 | 修的时候会漏掉 token 获取这一层，补完三符号仍然不通 |
| E8 | 前置条件：机上安装树残缺 | 属实且可复现（第一版列的三处残缺）；但当前机上已无该树（`npm ls -g` 只有 `0.2.2-rc.5`），干净安装后三处残缺全部消失 | 前置条件保留，处置改为"直接隔离安装"，不必修残树 |

## 5. 适配方案（修订版）

### 5.1 落点

只在 `src/bridge.ts` 的 `embedPatchAuth()` 增加 0.3.0 分支 `embedPatchAuthV3(conn, token, webCtx)`，旧分支一行不动。

| 项 | 0.2.2 现状 | 0.3.0 做法 |
|---|---|---|
| 取 token | `conn.authenticatedUrl('http://127.0.0.1/')` | 该 API 已在 connection 上删除。改为向 token 插件取：`entries = []; ctx.emit('webserver/entry-url', webServer.getOrigin(), entries)`，从 `entries[0].url` 的 query 里取 `token`（`dsh-host-authentication-token/src/index.ts:200-202` 是官方收集器；rc.2 实跑时序见 §1.5 第 5 条） |
| /api 与 WS 准入 | 包 `conn.admit()`，凭据匹配时返回 `{peer: this.browserPeer}` | 改为事件级：`webCtx.on('webserver/authorize', (request, policy) => 凭据全等 && Host 闸通过 ? {kind:'allow', peer: conn.browserPeer} : undefined, { prepend: true })`。WS 升级额外接受「仅 `transport==='upgrade'`」的裸 query token；Host 闸用上游 `conn.admit()`（去掉 origin/sec-fetch-site/cookie/authorization）判 403 |
| index 通道 | 包 `conn.authorizeIndex()`，`ob=1` + token 全等 → `true` | 改为 `webCtx.on('webserver/request', handler, { prepend: true })`：`GET|HEAD` 且 pathname `/` 且 `ob=1` 且 token 全等且 Host 闸通过时，**直接**用 `webServer.readResource(new Request(url,{headers}), conn.browserPeer)` 取渲染结果写回 `res`，绕开 303 与 Strict cookie（rc.2 下仍经 remote-connection 的 `/` 路由落到 index.html + tapIndex） |
| 注入 | `webServer.tapIndex` + `__DSH_EMBED_TOKEN__` | 不变（实测 0.3.0-rc.2 上仍生效：200 HTML 含 `__DSH_OBSIDIAN_BRIDGE__` / `__DSH_EMBED_TOKEN__` / `__DSH_BOOT__`） |

### 5.2 为什么这样最小

- `/api` 与 WebSocket 升级都经过 `authorize()`（`dsh-host-webserver/src/index.ts:635` 与 `:719`），事件级 allow 一次覆盖两条通道，不需要再分别包 `admit()`。
- `conn.browserPeer` 在 0.3.0 仍是公开字段（`dsh-client-connection/src/rpc-host.ts:60`），语义同 0.2.2。
- index 直发绕开的是"303 + Strict cookie"这条在跨站 iframe 里天生不可用的路径，不需要与 token 插件争夺 `authorizeIndex` 控制权。

### 5.3 不得放宽的部分

> 2026-12-15 按 0.3.0-rc.2 实跑修订（原第二版只有两处凭据、且未提 Host 闸；修订理由见 §1.5）。

- **凭据只认三种全等形态**：① `Authorization: Bearer <本次 token>`；② `ob=1` 且 query `token` 与本次进程 token 全等；③ **仅 `transport==='upgrade'`** 的裸 query `token`（浏览器 WebSocket 不能设 Authorization，注入脚本只能追 `?token=`）。HTTP API 的裸 query token 不放行；不匹配一律返回 `undefined`，让 connection 原判生效（仍是 401/403）。
- **Host 闸必须保留**：桥接用上游 `conn.admit()` 对「去掉 `origin`/`sec-fetch-site`/`cookie`/`authorization` 的同一请求」判一次，`rejection===403` 才判 Host 不可信；伪造 Host 即使带合法 token 仍 403（旧 0.2.x 的 admit 包裹也只在原判 401 时放行，同一底线）。匿名路由（`policy==='anonymous'`）不插队；connection 已 disposed 不放行。
- **跨站凭据路径**：嵌入面板本身是跨站 iframe（`app://obsidian.md`），故凭据命中时不再要求 `Sec-Fetch-Site`/Origin 同源（验收 A4：跨站头下 Bearer 仍 200；实测 iframe 内 API/WS 本身是 same-origin，此条为兼容更严格宿主/沙盒形态）。无凭据或错凭据的跨站请求仍由原栅栏 403。这是对第二版「不放宽 sec-fetch-site / Origin 判据」的显式修订：**保留 Host 闸（DNS rebinding 防线），Origin/Sec-Fetch-Site 只约束无凭据请求**。
- **注入声明**：V3 的 `conn` 必须取自 `ctx.inject(['connection','connection.authentication'], …)` 作用域；否则 `conn.admit()` 会因 Cordis 注入守卫抛 `cannot get property "connection.authentication" without inject`。缺失该服务/事件时 V3 idle 并留日志，不静默假装已适配。
- 不注册全局监听器（不加 `{global:true}`），沿用 webServer 的隔离语义；**旧 0.2.x 分支一行不改**。

### 5.4 待验证项（T5；2026-12-15 在 0.3.0-rc.2 上已全部验证通过）

1. ✅ `{ prepend: true }` 生效：`webserver/authorize` / `webserver/request` 均先于 connection 栅栏与 token 插件 303；单测断言 onOptions，隔离实跑 200/101。
2. ✅ `webserver/entry-url` 可取 token：CLI 广播后微任务二次 emit；日志 `v3 adapter active (token len 43)`。
3. ✅ `readResource('/')` 返回已含 tapIndex 注入的 index；`conn.browserPeer` 满足 `renderIndex` 的 `PeerScope`（rc.2 下经 remote-connection 的 `readRoot(peer)` 转 `index.html`）。
4. ✅ 未触发备选（config 注入 / named route）；`v3 token unavailable` 分支保留作留痕。

## 6. 风险

| 风险 | 说明 | 处置 |
|---|---|---|
| 顺序假设不成立 | `prepend` 若被 isolation 过滤掉，allow 永远轮不到 | T5 第 1 条先验证，验不过走 §5.4 备选 |
| token 取不到 | `webserver/entry-url` 不冒泡或监听器未注册 | 探测失败即整段 idle 并打日志（保持"不装死"），改走备选 |
| 凭据判据过宽 | 把非嵌入请求也放行 | 只认 `ob=1`+token 全等或 `Bearer` 全等；单测三例锁定（合法/缺失/错误） |
| 与 token 插件的 `webserver/request` 抢请求 | 两条 prepend 监听器都可能处理 `/` | 只在 `ob=1` 存在时接手；`ob` 缺省时立即 `next()`，不改变 303 行为 |
| typert 层连带 | 0.3.0 新增 typert 注册，`/api` 契约可能另有变化 | 适配后跑六套件 + 真机聊天/上传/工作区实测，不以类型通过代替实跑 |
| 版本门禁失效 | 触点基线与包集计数按 0.2.2 抓的 | 同批重抓 `compat-diff.ts` 指纹与包集计数，只读自检 `state=intact` 才算过 |
| **WS query token 被误判 401**（rc.2 实测） | 注入脚本给 ws URL 追 `?token=`（无 ob），WIP 只认 `ob=1`+query → `/api/remote.mux?token=…` 401，聊天主通道会断 | 仅 `transport==='upgrade'` 接受裸 query token；HTTP API 仍 401；`verify-embed` WS 101 + 跨站无凭据 403 锁定 |
| **伪造 Host 借凭据绕过**（rc.2 实测） | WIP prepend allow 绕过整个栅栏，伪造 Host + 合法 Bearer 可 200/101 | `embedHostAccepted` 用 `conn.admit()` 判 Host；单测 + `verify-embed` 伪造 Host 全部 403 |
| **Remote 登录页改变 401 语义** | 0.3.0 未认证 `GET /` 返回 401 HTML 登录页（非旧文本） | 预检仍按 401 判 `auth`；`verify-embed` 断言 401 + 认证页且不泄漏 boot/桥接；旧版文本分支保留 |
| **T13 真机未做** | 未在真实 Obsidian 面板/改全局安装环境中验证首屏、聊天、上传、工作区 | 隔离 home + 真 Chrome（含模拟跨站 iframe）已过；真机需用户确认后再做，验收 A1/A5/A6 与 D1–D6 仍标待验 |

## 7. 第二部分：不适配提示与回退（同日新增需求）

**现状问题**：面板 403 时插件发现不了——要等 `READY_BUDGET_MS`（`src/view.ts:19`，120 秒）超时才盖「内嵌界面暂不可用」卡；这期间用户看到白屏 `forbidden` 并手动刷新多次；回退成功后插件自身没有重新走一遍适配。

**设计**：

1. **首屏准入预检（前置判定）**：渲染 iframe 之前，用 Node HTTP 带跨站 iframe 头（`Origin: app://obsidian.md`、`Sec-Fetch-Site: cross-site`、`Sec-Fetch-Mode: navigate`、`Sec-Fetch-Dest: iframe`）GET 一次首载地址。403 → 判为「准入被拒」，401 → 「需要认证」，其余/异常 → 不阻断。判定函数放 `src/service-manager.ts`（`probeEmbedAdmission`，纯函数、可单测）。
2. **判定命中就不渲染 iframe**：直接显示现有卡片，并区分「准入被拒 / 需要认证」两套文案；版本等级为 `untested-newer` 时追加一句「高于已实测上界（区间），可回退到 X」。按钮仍是「回退到适配版本 / 在浏览器打开 / 重试」。
3. **回退后自动重启插件**：`fallbackToAdaptedDsh()` 在安装成功后依次 `rewriteBridgeAfterUpdate()` → `resetAuthState()` → `refreshView()`，再延时约 1.2 秒 `disablePlugin` + `enablePlugin`（拿不到插件管理器则静默跳过），让插件按回退后的版本重新走一遍适配与桥接安装。
   约束：`reloadSelf()` 只在 `settings.autoStart === true` 时执行。插件卸载会经 `ServiceManager.dispose()` 结束本插件拉起的 DSH 进程树，`autoStart=false` 时 `onload` 不会把它拉回来，重载会把刚回退装好的服务留在离线态——此时跳过重载，回退结果仍由 `updateGlobalCli` + `refreshView` 生效。
4. **与偏好第 22 条的关系**：环境类判定**不弹模态框**，只在面板内以卡片呈现；唯一的模态框仍是用户点「回退」后的安装确认（属用户主动发起的操作）。

**不做**：不在发现新版本时自动降级；不在启动时无条件预检（只在面板首次渲染时做一次，失败不阻断）。

## 8. 不做的事

- 不改 DSH 上游源码（`D:\deepseek-harness` 是 0.1.1-rc.2 的旧副本，与本问题无关）。
- 不采用 `--trusted-host`（已证无效，见 §4 E6）。
- 不把 `DSH_ADAPTED_MAX_TESTED` 上推到 0.3.0 **正式版**；本次只登记实跑过的 `0.3.0-rc.2`（六套件 + 真实全局树触点自检通过；T13 真机面板未做，已在验收清单标「待验」）。
- 不放宽栅栏判据本身，不注册全局监听器。

## 9. 前置条件与执行环境

- 2026-12-15 当前机上全局 CLI 为 **`0.3.0-rc.2`**（`npm ls -g` / 全局树 package.json 实测；全局安装树 1482 文件 / 388 包）；rc.1 的隔离树仅作历史判据，本轮已不再使用。
- 适配与验证在临时隔离 `DSH_HOME`（`%TEMP%\dsh-embed-030rc2-*`、`dsh-profile-sandbox-*`、`dsh-setdraft-e2e-*` 等）与高位端口上进行，不覆盖全局树；运行中的 web@3080（pid 15284）全程未重启/未触碰（verify-profile S4.7 外证）。
- 真机验收才动全局安装/停启本机 DSH，且必须先经用户同意；本轮未执行 T13。

## 10. 2026-12-15 实跑结果与版本登记摘要

| 项 | 结果 |
|---|---|
| 全局版本 / 树 | `0.3.0-rc.2`；1482 个 js/mjs/cjs 文件、388 包（嵌套 387 + 根 dsh） |
| `DSH_TESTED_VERSIONS` | 增 `0.3.0-rc.2` |
| `DSH_ADAPTED_MAX_TESTED` | `0.3.0-rc.2`（原 `0.2.2-rc.5`） |
| `COMPAT_BASELINE_VERSION` | `0.3.0-rc.2`（原 `0.2.2-rc.5`） |
| `COMPAT_BASELINE_FILES` | 1482（原 1306） |
| `SEAM_BASELINE` | 35 行 = 32 期望 + 3 基线零（requestRejection / __DSH_EMBED_TOKEN__ / dsh-fix）；expected 26→32 |
| 只读触点自检（真实全局树） | `state=intact`、scannedFiles=1482、expected=32、present=32、gone/moved/extra 全空 |
| 套件 | verify-embed 11/11（failures=0）；verify-profile 34/34；source-kind 5/5；package-mode 10/10；setdraft-e2e 17/17；session-repair PASS（v4 同版本） |
| 交叉验证 | 临时跨站 Chrome 探针（panel 127.0.0.2 ≠ iframe 127.0.0.1，iframe URL 带 `ob=1`，不写入仓库脚本）：手动 CDP 核对确认首载成功、token len=43、桥接/客户端半/`dsh-bridge-cap` 激活、`dsh-ui-state len=992 api=200`（空工作区）；自动断言 X1/X3 因临时脚本 CDP context 采集时序未完成（非桥接失败），详见验收文档 §6；真机/WS 浏览器端到端仍待 T13（WS 101 由 verify-embed 覆盖） |
| 剩余风险 | T13 真 Obsidian 面板回归未做（A1/A5/A6、D1–D6 待真机）；0.2.2 旧分支本轮未实机复跑（代码未改 + 既有单测通过）；0.3.0 正式版未登记；lead 的 active-note/3.2.0 改动由 lead 另行验证（`active-note context registered` + `v3 adapter active`，verify-embed 11/11） |
