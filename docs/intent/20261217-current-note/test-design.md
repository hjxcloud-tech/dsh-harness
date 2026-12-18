# 测试设计：20261217-current-note

> 本文件由 `scripts/render_views.py` 根据 `test-design.yaml` 生成。
> 需要修改时请改 YAML，再重新渲染；手工改动会被 `render_views.py --check` 判为漂移。

- baseline_version：`1`；design_version：`1`

## 策略

- 理由：已封存基线把本次验收限在「当前笔记关联、按需注入、会话隔离与写授权」的逻辑契约。核心可观察对象是插件导出的设置加载、桥接宿主生成的上下文文本、pre-step 投递决定、写根注册/撤销，以及 @ 载荷与客户端选择行为；这些对象可在 Node/Vitest 中直接以真实生产模块运行并精确断言，不启动可视化 Obsidian 或真实模型。真实 UI/真实 DSH 进程不在本次自动断言范围。P1 的 README 默认值另以仓库文件文本断言。
- 测试层：unit、contract、component-integration

## 数据策略

- 设置迁移：用临时目录 data.json 构造四类输入（不存在、旧版 activeFileContext=true 且无迁移标记、有标记且用户已开启、有标记且用户已保持关闭），调用插件真实加载/保存逻辑后读取持久化结果。
- 上下文与按需：用唯一正文哨兵（如 INTENT_BODY_SENTINEL_DO_NOT_LEAK_7f3a）与固定绝对路径夹具；通过桥接宿主 harness 驱动真实生成代码，捕获 systemPrompt.context 返回值、agent/pre-step 决策的 inbox 投递，不把哨兵写入真实用户笔记。
- 会话与 TTL：用临时 active-file.json 与 bridge-live.json 夹具，固定可控当前时间；有效心跳取 9999ms、过期取 10001ms，比较连接会话 S 与无关会话 T 的返回值。
- 写授权：用可记录调用的 sandbox 替身记录 registerWritableRoot / dispose 及会话归属；不实际执行文件写入，不触碰用户 Vault。
- @：用真实生成的宿主 vault state 载荷与客户端候选函数/生成代码输入 autoAssoc=false 的当前笔记夹具，断言当前笔记排序、标签与插入文本。
- README：按行读取仓库 README.md，定位中英文 Key settings / 主要设置表的自动关联行，断言默认值列；不做模糊全文匹配。
- 错误变体：把仓库复制到临时目录（排除 node_modules 后 junction 复用），只改一个生产逻辑制造误读并运行同一条 AC 测试；预期为断言失败而非编译/环境异常。生产仓库不被变体修改。

## Mock 与环境

| 依赖 | 隔离的行为 | 不能验证 | 由哪些真实测试补证 |
|---|---|---|---|
| DSH 宿主（systemPrompt.context、agent/pre-step、inbox 投递） | 以桥接宿主 harness 装载实际生成的宿主机代码，记录它返回的上下文文本与投递决定，不启动真实 DSH 调度。 | 真实 DSH 进程的会话调度与持久化、真实模型是否按提示行动、真实 Obsidian iframe 挂载。 | AC-003、AC-004、AC-005 |
| DSH sandbox 的可写根注册 API | 用只记录 grant/dispose 回调的替身观察实际宿主代码的授权成员资格。 | 真实 sandbox 对文件写入的允许/拒绝结果；真实 Vault 的落盘副作用。 | AC-006 |
| Obsidian 插件宿主 API（Plugin.loadData/saveData） | 用临时 data.json 与最小宿主对象调用真实设置加载逻辑。 | 真实 Obsidian 设置页渲染与用户点击交互。 | AC-001、AC-002 |

- 测试入口：Node.js v26.15.0 + Vitest 2.1.9（项目现有 devDependency）
- 运行命令：`node node_modules/vitest/vitest.mjs run tests/intent-current-note.test.ts --testTimeout 30000 --pool=threads --reporter=verbose`
- 环境限制：Windows 本机；不启动真实 Obsidian UI/真实 DSH 端口；仅用临时夹具；代码基线 git:e1b42eb；证据日志写 docs/intent/20261217-current-note/evidence/。

## 工具路由与能力限制

| ID | 工具 | 用途 | 能力 | 限制 | 可用性 | 版本 |
|---|---|---|---|---|---|---|
| TOOL-001 | Vitest 2.1.9（Node.js 26.15.0） | 执行新增的 TypeScript 验收测试，观察真实生产模块在临时夹具与宿主 harness 下的返回值、投递决定与授权调用。 | 精确断言设置值、上下文文本、投递次数、会话授权成员资格与 README 单元格、临时目录与固定输入夹具、隔离副本上的错误变体反查 | 不启动可视化 Obsidian 与真实 DSH 进程，不证明真实 UI 渲染、输入法交互、模型行为或真实文件写入结果。 | available | vitest 2.1.9 / Node.js 26.15.0 / Windows |

## 覆盖与追踪矩阵

| 意图 | 优先级 | 已映射测试 | 误读候选 | 测试 oracle 来源 |
|---|---|---|---|---|
| INT-001 | P0 | AC-001 | M-001 | INT-001、D-001 |
| INT-002 | P0 | AC-002 | M-002 | INT-002、D-001 |
| INT-003 | P0 | AC-003 | M-003 | INT-003 |
| INT-004 | P0 | AC-004 | M-004 | INT-004 |
| INT-005 | P0 | AC-005 | M-005 | INT-005 |
| INT-006 | P0 | AC-006 | M-006 | INT-006 |
| INT-007 | P1 | AC-007 | — | INT-007 |
| INT-008 | P1 | AC-008 | — | INT-008、D-001 |

## 误读候选与区分性案例

### M-001 → INT-001

- 误读：沿用旧默认值：新装 activeFileContext 仍为 true（README 设置表旧文案写 on/开）。
- 为何合理：v3.3.4 之前长期默认开启，README 的默认值列仍写 on/开，容易把旧默认保留下来而只改说明。
- 区分性案例 `DC-001`：
  - 前置条件：空数据目录，无既有 data.json。
  - 输入：首次加载插件默认设置。
  - 按意图：activeFileContext === false，默认不常驻关联当前笔记。
  - 按误读：activeFileContext === true，仍默认常驻关联。

### M-002 → INT-002

- 误读：每次加载都强制关闭 activeFileContext，或未写入迁移标记，导致用户手动重新开启后又被关闭。
- 为何合理：迁移逻辑若只看标记是否存在或忽略用户后续修改，很容易把一次性迁移写成永久覆盖。
- 区分性案例 `DC-002`：
  - 前置条件：旧版 data.json：activeFileContext=true，无 activeFileContextMigratedOff 字段。
  - 输入：首次加载后用户手动把 activeFileContext 设为 true，再重新加载。
  - 按意图：首次加载后为 false/标记 true；手动开启后重新加载仍为 true，不被再次关闭。
  - 按误读：第二次加载后 activeFileContext 又变回 false。

### M-003 → INT-003

- 误读：开启时沿用旧版多行上下文（Vault 相对路径、字数体量、使用规则/写入授权宣告），把非必要信息一并注入。
- 为何合理：v3.3.0 之前的上下文就是 4–5 行且包含相对路径、字数和写入授权宣告。
- 区分性案例 `DC-003`：
  - 前置条件：连接会话 S 心跳有效，activeFileContext=true，allowWrite=true，笔记正文含唯一哨兵。
  - 输入：为 S 构建当前笔记上下文文本。
  - 按意图：恰为 1 行：以 [Obsidian 当前笔记] 开头、含绝对路径，不含正文哨兵、Vault：、字数或写入授权宣告。
  - 按误读：返回多行并含 Vault 相对路径/字数/写入授权宣告（或正文）。

### M-004 → INT-004

- 误读：关闭自动关联后仍向连接会话常驻注入当前笔记上下文（把 autoAssoc=false 当成仅影响 UI 或忘记在上下文返回处判断）。
- 为何合理：旧版对连接会话总是返回当前笔记上下文；新增开关若不贯穿上下文返回路径，关闭后仍会看到路径。
- 区分性案例 `DC-004`：
  - 前置条件：连接会话 S 心跳有效，autoAssoc=false，activeFileContext 设置关闭。
  - 输入：读取 S 的常驻 systemPrompt.context。
  - 按意图：返回空；仅显式消息可在 pre-step 按需注入一次。
  - 按误读：仍返回含当前笔记绝对路径的常驻上下文。

### M-005 → INT-005

- 误读：只读取当前笔记状态，不校验 bridge-live 心跳的 sessionId 与 10 秒 TTL，向任意会话或过期后仍返回上下文。
- 为何合理：v3.2.x 使用 24 小时 TTL 的全局注入；若沿用旧判据或忘记 sessionId 比较，隔离与失效都会缺失。
- 区分性案例 `DC-005`：
  - 前置条件：bridge-live 有效指向 S；另有一个无关会话 T。
  - 输入：以 T 查询上下文；把心跳年龄改为 10001ms 后再以 S 查询。
  - 按意图：T 得到空；过期后 S 也得到空。
  - 按误读：T 或过期后的 S 仍得到含路径的上下文。

### M-006 → INT-006

- 误读：把写授权当作自动关联的附属能力：autoAssoc=false 时不再为连接会话注册 Vault 可写根。
- 为何合理：两个开关都在同一设置页且文案相邻；把关闭自动关联理解成关闭 Obsidian 集成的全部能力是常见误读。
- 区分性案例 `DC-006`：
  - 前置条件：桥接开启，连接会话 S 心跳有效，autoAssoc=false，allowWrite=true。
  - 输入：执行连接会话的写授权同步。
  - 按意图：S 获得 Vault 写根（与自动关联开关独立）；上下文提示不宣告授权。
  - 按误读：S 未获得写根，写授权随自动关联一起被关闭。

## 验收测试映射

### AC-001 · unit

- 位置：`tests/intent-current-note.test.ts::AC-001 全新安装 activeFileContext 默认关闭`
- 关联意图：INT-001
- 针对误读：M-001
- Oracle 来源：INT-001、D-001
- 工具：TOOL-001
- 备注：读实际默认设置并走首次加载；断言 activeFileContext=false 且默认已带迁移标记。

### AC-002 · component-integration

- 位置：`tests/intent-current-note.test.ts::AC-002 旧数据只关闭一次并尊重手动重新开启`
- 关联意图：INT-002
- 针对误读：M-002
- Oracle 来源：INT-002、D-001
- 工具：TOOL-001
- 备注：旧数据无标记 → 首次关闭并写标记；手动改 true 再加载 → 保持 true。

### AC-003 · contract

- 位置：`tests/intent-current-note.test.ts::AC-003 开启自动关联时连接会话只得到一行纯路径事实`
- 关联意图：INT-003
- 针对误读：M-003
- Oracle 来源：INT-003
- 工具：TOOL-001
- 备注：连接会话有效、autoAssoc=true、allowWrite=true；检查单行/绝对路径/无正文哨兵/无相对路径字数/无授权宣告。

### AC-004 · component-integration

- 位置：`tests/intent-current-note.test.ts::AC-004 关闭自动关联后仅显式触发按需注入且同消息去重`
- 关联意图：INT-004
- 针对误读：M-004
- Oracle 来源：INT-004
- 工具：TOOL-001
- 备注：覆盖常驻为空、显式词一次、同消息再次不重复、模糊指代不触发、BRIDGES 消息跳过、无关会话不触发。

### AC-005 · contract

- 位置：`tests/intent-current-note.test.ts::AC-005 当前笔记上下文只对有效心跳指向的会话生效`
- 关联意图：INT-005
- 针对误读：M-005
- Oracle 来源：INT-005
- 工具：TOOL-001
- 备注：有效 9999ms 的 S 有上下文；T 无；10001ms 过期后 S 无。

### AC-006 · component-integration

- 位置：`tests/intent-current-note.test.ts::AC-006 写授权独立于自动关联且仅授予连接会话`
- 关联意图：INT-006
- 针对误读：M-006
- Oracle 来源：INT-006
- 工具：TOOL-001
- 备注：autoAssoc=false/allowWrite=true → S 有根、T 无；allowWrite=false 或过期 → 撤销；会话切换 → 旧撤销新授予；提示词不宣告授权。

### AC-007 · contract

- 位置：`tests/intent-current-note.test.ts::AC-007 自动关联关闭时 @ 仍推荐当前笔记并可插入精确引用`
- 关联意图：INT-007
- 针对误读：—
- Oracle 来源：INT-007
- 工具：TOOL-001
- 备注：autoAssoc/attach=false 仍下发 active；候选中当前笔记排第一并带推荐标签；插入文本为 @"绝对路径"。

### AC-008 · unit

- 位置：`tests/intent-current-note.test.ts::AC-008 README 中英文设置表默认值应为关闭`
- 关联意图：INT-008
- 针对误读：—
- Oracle 来源：INT-008、D-001
- 工具：TOOL-001
- 备注：按行定位 README L82/L228 的自动关联行与默认值列，断言为 off/关；当前应为已记录的文档缺陷。
