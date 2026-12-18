# 意图台账：dsh-obsidian 当前笔记关联、按需注入与会话隔离（README 创作意图验收）

> 本文件由 `scripts/render_views.py` 根据 `intent-baseline.yaml` 生成。
> 需要修改时请改 YAML，再重新渲染；手工改动会被 `render_views.py --check` 判为漂移。

- change_id：`20261217-current-note`；baseline_version：`1`

## 范围

- 摘要：在 dsh-obsidian v3.3.4 / DSH 0.3.0-rc.2 的桌面场景中，验证「自动关联当前笔记」开关及其桥接上下文：默认值与旧数据迁移、开启时常驻的一行上下文、关闭时按需注入、连接会话隔离与 10 秒失效、写授权独立，以及关闭后原生 @ 仍推荐当前笔记。
- 范围内：
  - 全新安装的自动关联默认值；旧版 data.json 的一次性关闭迁移与用户手动重新开启的保持
  - 自动关联开启时对面板连接会话提供的当前笔记上下文内容与格式
  - 自动关联关闭时的按需注入触发条件、一次性与去重、模糊指代与选区消息的跳过
  - bridge-live 心跳的会话隔离与 10 秒 TTL 失效
  - Vault 写根授权与自动关联开关独立、只授予连接会话及撤销时机
  - 自动关联关闭时 DSH 原生 @ 仍把当前笔记排第一并推荐；README 设置表默认值描述一致性
- 范围外：
  - 一键安装 DSH / Node、依赖与镜像下载、版本更新检查
  - 服务启停、进程生命周期、端口、TLS、手机远程访问
  - 一键备份、从备份修复、会话修复
  - 完整 Obsidian 设置页与面板的视觉、布局、滚动与无障碍
  - 模型自身能否理解模糊指代、是否产生幻觉；只验证注入机制
  - 多面板/多连接会话、Linux 与 macOS 实机路径
  - 除当前笔记关联与相关桥接外的其他 README 承诺（如框选编辑协议全文、点击打开产物）

## 来源与权威

| ID | 路径 | 标题 | 权威性质 | 修订 |
|---|---|---|---|---|
| SRC-001 | README.md | DeepSeek Harness for Obsidian — README（中文/English） | approved-requirement | git:e1b42eb；SHA-256 0CB592E6DE933C6055FE2332E0026F1B58085F290126EC273BAE906C50A22F82 |
| SRC-002 | docs/v3.3.4-自动关联默认关闭.md | v3.3.4 自动关联当前笔记默认关闭（设计、验收与发布记录） | approved-design | v3.3.4 / 2026-12-16 |
| SRC-003 | docs/v3.3.2-桥接按需注入与提示词精简设计文档.md | v3.3.2 桥接按需注入与提示词精简设计文档 | approved-design | v3.3.2 / 2026-12-16 |
| SRC-004 | docs/v3.3.0-桥接连接感知与提示词精简设计文档.md | v3.3.0 桥接连接感知与提示词精简设计文档 | approved-design | v3.3.0 / 2026-12-16 |

## 意图总览

| ID | 优先级 | 状态 | 类型 | 意图 | 确认 |
|---|---|---|---|---|---|
| INT-001 | P0 | `confirmed` | rule | 全新安装且没有既有设置数据时，「自动关联当前笔记」（activeFileContext）默认关闭。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-002 | P0 | `confirmed` | boundary | 旧版 data.json 缺少迁移标记 activeFileContextMigratedOff 时，升级后首次加载把 activeFileContext 关闭一次并写入标记为 true；此后用户手动开启，再次加载必须保持开启，不再被强制关闭。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-003 | P0 | `confirmed` | data | 自动关联开启时，面板当前连接的 DSH 会话的当前笔记上下文为一行纯事实：以 `[Obsidian 当前笔记] ` 开头并含当前笔记绝对路径，不含笔记正文，不含 Vault 相对路径、字数/体量、使用规则或写入授权宣告。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-004 | P0 | `confirmed` | rule | 自动关联关闭时，连接会话不返回常驻当前笔记上下文；仅当该会话最新一条真实用户消息明确包含「当前笔记」「当前文件」「@当前笔记」「@当前文件」（英文 current note/current file）时，投递一次含真实路径的按需上下文；同一消息只注入一次，模糊指代（这篇/文章）不触发，含 BRIDGES 选区隐式行的消息跳过当前笔记注入，其它会话不触发。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-005 | P0 | `confirmed` | boundary | 当前笔记上下文仅对面板当前连接的 DSH 会话生效；bridge-live 心跳缺失、会话 ID 不匹配或超过 10 秒 TTL 时不得注入上下文，面板关闭或 Obsidian 退出后约 10 秒自动失效，其它 DSH 会话不受影响。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-006 | P0 | `confirmed` | side_effect | Vault 写入授权独立于自动关联开关并受连接会话约束：autoAssoc=false 且 allowWrite=true 时仍只对连接会话注册可写根；allowWrite=false、心跳过期、会话切换或不匹配时撤销/不授予；上下文提示文本不宣告写入授权。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-007 | P1 | `confirmed` | outcome | 即使自动关联关闭，DSH 输入 @ 时候选仍把 Obsidian 当前笔记排在第一位并标记「推荐 · 当前笔记」/「Recommended · Current note」；选中后插入当前笔记的精确 @"绝对路径" 原生文件引用。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |
| INT-008 | P1 | `confirmed` | data | README 中英文「主要设置 / Key settings」表里「自动关联当前笔记 / Auto-associate current note」的默认值单元格与实际已批准的 v3.3.4 默认关闭一致，不说成默认开启。 | 用户（本次会话项目负责人） / 2026-12-17T11:16:35+08:00 |

## 意图明细

### INT-001 · P0 · confirmed

**意图**：全新安装且没有既有设置数据时，「自动关联当前笔记」（activeFileContext）默认关闭。

- 来源：SRC-002；位置：docs/v3.3.4-自动关联默认关闭.md L7、L24（设计 / 验收）；原文：“DEFAULT_SETTINGS.activeFileContext 改为 false：新安装默认不常驻注入当前笔记，用户可手动开启。”
- 适用：无既有 data.json 的全新安装；DSH Web 面板；插件 3.3.4。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户选择 Q-001 方案 A，并以 '确认，按此范围与优先级封存' 批准 v1 基线。
- Oracle：
  - 可观测对象：首次加载插件后生效并持久化的 activeFileContext 设置值。
  - 期望关系：activeFileContext === false（默认不常驻关联当前笔记）。
  - 容差：布尔严格相等，无容差。
  - 观测窗口：首次加载设置完成时。
  - 前置条件：空数据目录，无既有 data.json；桥接与服务配置不参与该判定。
- 关联问题：Q-001

### INT-002 · P0 · confirmed

**意图**：旧版 data.json 缺少迁移标记 activeFileContextMigratedOff 时，升级后首次加载把 activeFileContext 关闭一次并写入标记为 true；此后用户手动开启，再次加载必须保持开启，不再被强制关闭。

- 来源：SRC-002；位置：docs/v3.3.4-自动关联默认关闭.md L8、L25（设计 / 验收）；原文：“旧版用户（data.json 无迁移标记）在升级后首次加载时强制把 activeFileContext 关闭一次，并写入 activeFileContextMigratedOff: true；之后加载不再覆盖用户选择（用户可自行重新开启）。”
- 适用：从旧版本升级、data.json 无 activeFileContextMigratedOff 的用户；仅首次加载迁移。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户选择 Q-001 方案 A，并以 '确认，按此范围与优先级封存' 批准 v1 基线。
- Oracle：
  - 可观测对象：加载插件后内存与 data.json 中 activeFileContext 与 activeFileContextMigratedOff 的值。
  - 期望关系：旧数据 activeFileContext=true 且无迁移标记：首次加载后 activeFileContext=false、activeFileContextMigratedOff=true；随后用户把 activeFileContext 设为 true 再重新加载：仍为 true、标记 true。
  - 容差：布尔值精确相等；迁移只发生一次。
  - 观测窗口：每次插件加载设置完成时。
  - 前置条件：构造旧版 data.json：activeFileContext=true，无 activeFileContextMigratedOff 字段。
- 关联问题：Q-001

### INT-003 · P0 · confirmed

**意图**：自动关联开启时，面板当前连接的 DSH 会话的当前笔记上下文为一行纯事实：以 `[Obsidian 当前笔记] ` 开头并含当前笔记绝对路径，不含笔记正文，不含 Vault 相对路径、字数/体量、使用规则或写入授权宣告。

- 来源：SRC-001、SRC-003；位置：README.md L178、L32；docs/v3.3.2-桥接按需注入与提示词精简设计文档.md §2.1（L23-L28）；原文：“连接会话保持一行 `[Obsidian 当前笔记] <绝对路径>`（不传正文）……不再含 Vault 相对路径、字数/体量、`使用规则：`、`按需 read`、`未要求不改`、`已获本 Vault 写入授权`。”
- 适用：桥接启用、面板连接会话心跳有效、自动关联开启、当前笔记已打开。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户以 '确认，按此范围与优先级封存' 批准 v1 基线；依据为 README 与已批准设计文档。
- Oracle：
  - 可观测对象：连接会话构建的当前笔记上下文文本（systemPrompt.context 的返回值）。
  - 期望关系：文本以 `[Obsidian 当前笔记] ` 开头，含当前笔记绝对路径；按换行拆分恰为 1 行；不含当前笔记正文哨兵；不含 `Vault：`、`约 ` 字数体量、`使用规则`、`已获` 等授权宣告。
  - 容差：前缀与绝对路径精确包含；行数严格等于 1；禁止子串出现次数为 0。
  - 观测窗口：连接心跳有效、自动关联开启时的上下文构建调用。
  - 前置条件：桥接启用；bridge-live 指向会话 S 且未过期；activeFileContext=true；当前笔记正文含唯一哨兵；allowWrite 任取 true/false。

### INT-004 · P0 · confirmed

**意图**：自动关联关闭时，连接会话不返回常驻当前笔记上下文；仅当该会话最新一条真实用户消息明确包含「当前笔记」「当前文件」「@当前笔记」「@当前文件」（英文 current note/current file）时，投递一次含真实路径的按需上下文；同一消息只注入一次，模糊指代（这篇/文章）不触发，含 BRIDGES 选区隐式行的消息跳过当前笔记注入，其它会话不触发。

- 来源：SRC-001、SRC-003；位置：README.md L178、L32；docs/v3.3.2-桥接按需注入与提示词精简设计文档.md §2.2（L30-L38）；原文：“autoAssoc=false 时，systemPrompt.context 不返回常驻内容（连接会话也为空）。在**当前连接会话**的 `agent/pre-step` 中检查最新一条真实用户消息：明确包含「当前笔记」「当前文件」「@当前笔记」「@当前文件」（英文 `current note` / `current file` 也识别）→ 通过一次性 inbox 注入同一行真实路径与指代；同一条消息只注入一次。普通无关消息不注入；模糊的「这篇」「文章」不猜测、不注入。带有 Obsidian 选区隐式行（BRIDGES 行）的消息跳过当前笔记上下文注入。其它未连接会话不注入。”
- 适用：autoAssoc=false、桥接开启；观察对象为 DSH 面板连接会话及一个对照会话。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户以 '确认，按此范围与优先级封存' 批准 v1 基线；依据为 README 与已批准设计文档。
- Oracle：
  - 可观测对象：agent/pre-step 实际投递给连接会话的 inbox / 运行时上下文，以及 systemPrompt.context 的返回值。
  - 期望关系：常驻 context 为空。对连接会话 S：(a) 最新真实用户消息为「请编辑当前笔记」→ 恰有 1 次按需注入，文本含 `[Obsidian 当前笔记]` 与绝对路径；同一消息再次经过 pre-step → 不新增注入；(b) 消息仅为「帮我改一下这篇」或「文章」→ 0 次注入；(c) 消息带 BRIDGES 选区隐式行 → 跳过当前笔记注入；(d) 会话 T 发「请编辑当前笔记」→ 0 次注入。
  - 容差：注入次数为精确整数；路径完整精确包含；文本不含笔记正文。
  - 观测窗口：每次 agent/pre-step 返回决策时。
  - 前置条件：bridge-live 指向 S 且有效；active-file.autoAssoc=false；消息是最新一条真实用户消息。

### INT-005 · P0 · confirmed

**意图**：当前笔记上下文仅对面板当前连接的 DSH 会话生效；bridge-live 心跳缺失、会话 ID 不匹配或超过 10 秒 TTL 时不得注入上下文，面板关闭或 Obsidian 退出后约 10 秒自动失效，其它 DSH 会话不受影响。

- 来源：SRC-001、SRC-004；位置：README.md L178；docs/v3.3.0-桥接连接感知与提示词精简设计文档.md §2.1（L21-L24）；原文：“仅对面板当前连接的 DSH 会话生效，面板关闭或 Obsidian 退出后约 10 秒自动失效，其它 DSH 会话不受影响。……仅连接会话返回，其它会话返回空。”
- 适用：桥接开启、自动关联开启；以 bridge-live.json 的心跳为连接判据。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户以 '确认，按此范围与优先级封存' 批准 v1 基线；依据为 README 与已批准设计文档。
- Oracle：
  - 可观测对象：以指定会话 ID 调用当前笔记上下文所得文本；bridge-live 心跳年龄。
  - 期望关系：心跳指向 S 且年龄 9999ms → S 得到含绝对路径的上下文；T（≠S）→ 空/无注入；心跳年龄 10001ms、缺失或 sessionId 不匹配 → S 也为空/无注入。
  - 容差：以 10000ms TTL 为界，测 9999ms 与 10001ms；会话 ID 严格相等。
  - 观测窗口：每次上下文构建或心跳读取时。
  - 前置条件：active-file 存在且 autoAssoc=true；bridge-live 可控时间戳与会话 ID；使用可控当前时间。

### INT-006 · P0 · confirmed

**意图**：Vault 写入授权独立于自动关联开关并受连接会话约束：autoAssoc=false 且 allowWrite=true 时仍只对连接会话注册可写根；allowWrite=false、心跳过期、会话切换或不匹配时撤销/不授予；上下文提示文本不宣告写入授权。

- 来源：SRC-001、SRC-003；位置：README.md L178、L32；docs/v3.3.2-桥接按需注入与提示词精简设计文档.md §2.2（L32-L38）；原文：“Vault 写入权限按当前连接会话由 sandbox 实际控制（与自动关联开关独立，不再写入提示词），由 DSH 工具直接改文件。”
- 适用：桥接启用；只观察注册的可写根与撤销，不实际写入用户 Vault。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户以 '确认，按此范围与优先级封存' 批准 v1 基线；依据为 README 与已批准设计文档。
- Oracle：
  - 可观测对象：宿主向 sandbox 注册/撤销的 writable root 及对应会话；上下文文本中的写入授权宣告。
  - 期望关系：autoAssoc=false、allowWrite=true、S 连接 → S 获得 Vault 写根，T 不获得；allowWrite=false → S 也不获得/被撤销；心跳过期或 S 切换到 T → 撤销 S，且只有 T 在 allowWrite=true 时获得；上下文文本不含 `写入授权`、`已获`、`可写` 等宣告。
  - 容差：按会话的授权成员资格精确相等；撤销后计数为 0；提示词禁止子串出现次数为 0。
  - 观测窗口：连接同步后、1 秒轮询校验后。
  - 前置条件：使用真实桥接宿主的授权回调替身仅记录 grant/dispose；不实际调用文件写入权限。

### INT-007 · P1 · confirmed

**意图**：即使自动关联关闭，DSH 输入 @ 时候选仍把 Obsidian 当前笔记排在第一位并标记「推荐 · 当前笔记」/「Recommended · Current note」；选中后插入当前笔记的精确 @"绝对路径" 原生文件引用。

- 来源：SRC-001、SRC-003；位置：README.md L178、L32；docs/v3.3.2-桥接按需注入与提示词精简设计文档.md §2.2.1（L40-L43）；原文：“关闭自动关联后，在 DSH 输入 `@` 时候选列表仍默认把 Obsidian 当前笔记排在第一位并标记「推荐 · 当前笔记」，选中即插入精确文件引用。”
- 适用：桥接开启、自动关联关闭、当前笔记已知；原生 @ 候选源与客户端半均加载。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户以 '确认，按此范围与优先级封存' 批准 v1 基线；依据为 README 与已批准设计文档。
- Oracle：
  - 可观测对象：桥接下发给 DSH 页面的 vault state 载荷、@ 候选排序与标签、选中后的插入文本。
  - 期望关系：autoAssoc/attach=false 时载荷仍含 active 当前笔记；空查询时 active 排在所有其它候选之前（score 0）；标签为「推荐 · 当前笔记」/「Recommended · Current note」；选中后得到精确的 `@"<绝对路径>"`。
  - 容差：排序第一位；标签字符串精确相等；插入路径精确相等。
  - 观测窗口：DSH 输入 @ 且桥接有效时。
  - 前置条件：桥接启用；自动关联关闭；当前笔记已知且 Vault 内存在。

### INT-008 · P1 · confirmed

**意图**：README 中英文「主要设置 / Key settings」表里「自动关联当前笔记 / Auto-associate current note」的默认值单元格与实际已批准的 v3.3.4 默认关闭一致，不说成默认开启。

- 来源：SRC-001、SRC-002；位置：README.md L57、L82、L203、L228；docs/v3.3.4-自动关联默认关闭.md L7、L24；原文：“Auto-associate current note | on …；自动关联当前笔记 | 开 …；DEFAULT_SETTINGS.activeFileContext 改为 false。”
- 适用：README 的中英文设置表（当前同一文件 L82、L228）；实际默认值以 SRC-002 / Q-001 裁决为准。
- 确认：用户（本次会话项目负责人），2026-12-17T11:16:35+08:00；依据：H1 确认：用户选择 Q-001 方案 A，并以 '确认，按此范围与优先级封存' 批准 v1 基线；INT-008 按 v3.3.4 默认关闭判 README 文档缺陷。
- Oracle：
  - 可观测对象：README.md 第 82 行与第 228 行「自动关联当前笔记 / Auto-associate current note」行的默认值列（第 2 列）。
  - 期望关系：两行默认值列为 `off`（英文表）与 `关`（中文表），或与「默认关闭」等价的明确表述；不得为 `on`/`开`。
  - 容差：字符串精确匹配允许的大小写与首尾空白归一；不接受 `on`/`开`。
  - 观测窗口：当前仓库 HEAD 的 README.md。
  - 前置条件：Q-001 裁定以 v3.3.4 设计为准。
- 关联问题：Q-001
