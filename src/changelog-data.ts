/**
 * 插件更新日志数据（纯数据，无 obsidian 依赖，可在测试环境解析）。
 * 维护时在数组头部追加新版本条目；版本从新到旧排列。**每条一句话说清改了什么即可，实现细节写 README/设计文档，不进日志。**
 */

export interface ChangelogEntry {
  version: string
  /** [中文, English] 更新要点列表。 */
  items: [string, string][]
}

export const PLUGIN_CHANGELOG: ChangelogEntry[] = [
  {
    version: '3.4.3',
    items: [
      [
        '**适配 DSH 0.4.0-rc.1**：实测区间的上界、兼容基线、Node 版本表和默认安装目标更新到 0.4.0-rc.1；核心桥接、认证、会话与 @ 候选继续通过隔离验证',
        '**Adapted to DSH 0.4.0-rc.1**: the tested upper bound, compatibility baseline, Node table and default install target now cover 0.4.0-rc.1; isolated checks for the bridge, authentication, sessions and @ mentions continue to pass',
      ],
      [
        '**修复升级到 DSH 0.4.0 后 workspace 恢复导致启动报错**：补回 v3 备份时同步合并新工作区的默认环境记录与目录资源，避免“工作区引用了缺失环境”使 DSH 退出；同时拒绝合并残缺的 v3 备份并给出提示',
        '**Fixed workspace restores causing startup errors after upgrading to DSH 0.4.0**: restoring a v3 backup now merges each new workspace with its default environment record and directory resources, avoiding the missing-environment error that stopped DSH; incomplete v3 backups are refused with a warning',
      ],
      [
        '**修复桥接不可用时的备用发送在 DSH 0.4.0 失效**：直连会话/发送请求按网关的 args 载荷契约发送，并为 prompt 携带 requestId',
        '**Fixed fallback sending failing on DSH 0.4.0 when the bridge is unavailable**: direct session list/create and prompt requests now use the gateway args payload contract, and prompts carry a requestId',
      ],
      [
        '**修复冷启动时“框选即出现”退化**：延长官方写入接口的能力探测时间，并在任意一次填充回执时补报，避免客户端半晚挂载后一直等待输入框焦点',
        '**Fixed “fill on selection” degrading during cold starts**: capability probing for the official draft-writing API now runs longer and also reports on any fill acknowledgement, so a late client mount no longer leaves the host waiting for composer focus',
      ],
    ],
  },
  {
    version: '3.4.2',
    items: [
      [
        '**修复 dsh-market 等插件在 Obsidian 面板里提示“需要先登录 DSH”**：DSH 0.3.0 的桥接也接受直接走连接服务准入检查的插件路由，同时保留 Host/来源栅栏与登录校验的 401/403 原判',
        '**Fixed plugins such as dsh-market showing “DSH login required” inside the Obsidian panel**: on DSH 0.3.0 the bridge now also admits plugin routes that check the connection service directly, while keeping the Host/source fence and the original 401/403 decisions',
      ],
      [
        '**登记 DSH 0.3.0-rc.5 实测适配**：兼容判定与检查基线更新到 0.3.0-rc.5，0.3.0 的已验证区间上界同步调整',
        '**Registered DSH 0.3.0-rc.5 as tested**: the compatibility verdict and seam baseline now cover 0.3.0-rc.5, moving the verified upper bound for the 0.3.0 line',
      ],
      [
        '**修复「从备份修复」搜不到备份、也补不回聊天记录**：自动识别数据目录旁、用户主目录与盘根的手动/自动备份（含手动复制的 .dsh/dsh 目录）；所选备份里缺失的会话文件与投影缓存会补回，workspace 登记只加不减，不覆盖现有会话',
        '**Fixed “Repair from backup” not finding backups and not restoring chat history**: manual and automatic backups beside the data directory, in the user home and at drive roots are now detected (including hand-copied .dsh/dsh folders); missing session files and projection caches are copied back from the chosen backup and workspace registrations are merged without overwriting existing sessions',
      ],
      [
        '**修复卸载重装后备份不生效**：重装流程内部的再次自动备份曾把本次重装要用的全量备份轮换掉，导致装完恢复落空；重装不再重复备份，回退到适配版本前也会先做自动备份（自动备份只留最新一份）',
        '**Fixed backups being lost during uninstall/reinstall**: a second automatic backup inside the reinstall flow rotated away the full backup the reinstall was about to restore from; reinstall now skips that duplicate backup, and falling back to the adapted version creates an automatic backup first (automatic backups keep only the latest)',
      ],
    ],
  },
  {
    version: '3.4.1',
    items: [
      [
        '**修复外部/多实例下的快捷维护风险**：外部模式不再允许备份、修复与兼容回退等会结束实例的操作；托管模式的备份/修复只暂停当前端口的受管实例，不再结束本机全部 DSH',
        '**Fixed quick-maintenance risks with external and multiple instances**: external mode no longer allows backup, repair or compatibility fallback that could stop an instance; in managed mode backup/repair briefly stop only the managed instance on the current port, not every DSH on the machine',
      ],
      [
        '**桥接运行时状态按会话隔离**：同一 DSH_HOME/Profile 下不同会话的当前笔记与连接心跳不再互相覆盖，并校验 Vault 根与文件路径；旧版全局状态仍兼容',
        '**Bridge runtime state is now session-scoped**: active-note and heartbeat state from different sessions sharing one DSH_HOME/profile no longer overwrite each other, and the Vault root and file path are validated; legacy global state remains compatible',
      ],
      [
        '**当前操作对象更明确**：DSH 状态栏与连接卡显示当前实例的模式、端点、PID、DSH_HOME 与 Profile；选区/桥接优先路由到最近激活的 DSH 面板',
        '**Clearer current target**: the DSH status bar and connection card show the current instance’s mode, endpoint, PID, DSH_HOME and profile; selection/bridge routing prefers the most recently active DSH panel',
      ],
      [
        '**统一「外部 DSH」称法与切换行为**：从托管切换到外部 DSH 前先确认并停止当前受管实例；未发现外部 DSH 时明确提示，不会自动另拉端口',
        '**Unified “external DSH” wording and switching**: switching from Managed to External DSH now confirms and stops the current managed instance; when none is found it says so and never starts another port',
      ],
      [
        '**外部 DSH 体验收口**：离线面板与顶部状态改用外部 DSH 文案；外部模式下仅托管可用的设置/按钮置灰并说明；一键配置前先确认会结束本机全部 DSH 实例；共用实例切换前提醒其它窗口也会离线',
        '**External DSH experience tightened**: the offline panel and top status use external DSH wording; managed-only settings/buttons are disabled and explained in external mode; one-click setup now confirms that it stops every local DSH instance; switching a shared instance warns that other windows go offline too',
      ],
      [
        '**桥接状态再按本机实例 PID 隔离**：同一 DSH_HOME/Profile 的两个本机实例即使共用 sessionId，也各自读写自己的当前笔记与心跳；通配回退同样按 PID 隔离，旧状态路径仍可回退',
        '**Bridge state is also isolated by local instance PID**: two local instances sharing a DSH_HOME/profile and even the same sessionId keep their own active-note and heartbeat state; wildcard fallback is PID-scoped too, and legacy state paths still work as fallback',
      ],
      [
        '**切换外部 DSH 时先扫描并可选**：弹窗用下拉框列出检测到的外部 DSH（端口/PID）；没有候选时明确显示未发现；托管选项改为“使用设置的服务端口”，删除设置中重复的当前连接摘要',
        '**Scan and choose when switching to external DSH**: the dialog lists detected external DSH by port/PID in a dropdown; when none is found it says so; the managed option now says “using the configured port”, and the duplicate current-connection summary is removed',
      ],
      [
        '**设置说明精简**：桥接、备份、修复等说明改为功能摘要，选项说明分行显示；桥接状态去掉内部的“请求/实际模式”行，只保留用户可理解的状态与错误提示',
        '**Settings copy simplified**: bridge, backup and repair descriptions now summarize the function, with separate lines for options; the internal requested/actual mode line is removed from bridge status in favour of readable states and errors',
      ],
    ],
  },
  {
    version: '3.4.0',
    items: [
      [
        '**新增连接已有 DSH**：可扫描本机正在运行的 `dsh web` 或桌面版回环端口，粘贴带 token 的启动链接即可接入；外部实例只连接，不启动、不结束、不更新、不卸载',
        '**Connect an existing DSH**: scan loopback ports of an already running dsh web or desktop instance, then paste its token launch URL; an external instance is connect-only and is never started, stopped, updated or uninstalled',
      ],
      [
        '**新增可选的每库独立实例**：为当前库分配独立 DSH_HOME 与空闲端口，并复制原目录的凭据/设置；默认仍共享，关闭即恢复原 DSH_HOME 与端口',
        '**Added an optional per-vault instance**: give the current vault its own DSH_HOME and free port, seeded with credentials/settings from the previous home; sharing stays the default, and disabling restores the previous DSH_HOME and port',
      ],
    ],
  },
  {
    version: '3.3.10',
    items: [
      [
        '**桥接设置按方向拆分清楚**：`选区发送：Obsidian → DSH` 独立为自动发送 / 仅右键或命令 / 关闭；新增 `打开 DSH 文件：DSH → Obsidian` 开关；快捷键透传标明它只从 DSH 面板透传到 Obsidian；移除不起作用的「发送后自动打开面板」开关。旧设置自动迁移',
        '**Bridge settings now follow the two directions**: selection sending (Obsidian → DSH) is its own option (auto-send, right-click/command only, or off); opening DSH outputs (DSH → Obsidian) has a separate switch; shortcut passthrough is labelled as DSH panel → Obsidian only; the ineffective “open panel after send” switch is removed. Old settings migrate automatically',
      ],
      [
        '**一键安装与卸载更稳**：已填写的安装目录和已有官方全局 CLI 会被识别复用，不再重复下载；已设置 gh-proxy 等镜像地址时不再叠加镜像前缀；卸载按 npm 全局包清单判断并在卸载后复核，其它来源的 `dsh` 不误删、如实提示',
        '**More robust one-click install and uninstall**: a configured install directory and an existing official global CLI are recognised and reused instead of reinstalled; an already configured gh-proxy or custom mirror is no longer wrapped again; uninstall now checks the npm global package before and after, never removes a `dsh` from another source, and reports any remainder',
      ],
      [
        '**撤回 Windows 桌面版自带 CLI 的自动探测与复用**：避免把桌面版卸载残留或损坏目录误当成可用安装；源码仓库、PATH 上的官方全局 CLI 与自定义启动命令不受影响',
        '**Withdrew automatic detection and reuse of DSH Desktop\'s bundled CLI on Windows**: a leftover or broken desktop directory is no longer mistaken for a usable install; source checkouts, the official global CLI on PATH, and custom startup commands are unaffected',
      ],
    ],
  },
  {
    version: '3.3.9',
    items: [
      [
        '**修复全新安装启用即失败**：无 `data.json` 时 `loadData()` 返回 `null` 不再触发空引用，首次启用按默认设置正常加载',
        '**Fixed failure when enabling a fresh install**: a missing `data.json` (`loadData()` returning `null`) no longer triggers a null dereference; first enable now loads defaults normally',
      ],
      [
        '**修复一键配置失败后一直显示“准备中…”并支持复用 Windows 桌面版**：弹窗顶部显示失败状态与具体原因，取消不再计为失败；可识别 DSH 桌面版自带 CLI 并复用它，Windows 带空格的启动路径也能正确拉起',
        '**Fixed the stuck “Preparing…” install state and added DSH Desktop reuse on Windows**: the progress modal now shows a failed state and the actual reason, cancelling is no longer treated as failure, the plugin can reuse DSH Desktop\'s bundled CLI, and spaced Windows launch paths now start correctly',
      ],
      [
        '**精简 PEM 设置说明**：删除 HTTPS 证书与 HTTPS 私钥路径标题下与之同义的重复说明，保留独立 CA 路径的使用说明',
        '**Tidied PEM settings copy**: removed the redundant descriptions under the HTTPS certificate and private-key PEM path titles, while keeping the separate CA path guidance',
      ],
    ],
  },
  {
    version: '3.3.8',
    items: [
      [
        '**修复框选/取消框选后 @ 文件链接消失**：聊天输入框含原生文件引用 chip 时，隐式行的自动注入与清除不再把整份草稿重写为纯文本，保留引用链接与正文',
        '**Fixed @ file links disappearing after selecting and clearing text**: when the composer contains a native file reference chip, automatic BRIDGES line injection and removal now preserve the reference and the rest of the draft instead of rewriting the whole composer as plain text',
      ],
    ],
  },
  {
    version: '3.3.7',
    items: [
      [
        '**适配 DSH 0.3.0-rc.4**：实测适配上界与兼容触点基线同步升至 0.3.0-rc.4，隔离验证覆盖嵌入认证、桥接、`@` 候选与会话修复',
        '**Adapted to DSH 0.3.0-rc.4**: the verified upper bound and compatibility seam baseline now cover 0.3.0-rc.4, with isolated checks for embed authentication, the bridge, @ suggestions and session repair',
      ],
    ],
  },
  {
    version: '3.3.6',
    items: [
      [
        '**适配 DSH 0.3.0-rc.3**：实测适配上界与兼容触点基线同步升至 0.3.0-rc.3，隔离验证覆盖嵌入认证、桥接、`@` 候选与会话修复',
        '**Adapted to DSH 0.3.0-rc.3**: the verified upper bound and compatibility seam baseline now cover 0.3.0-rc.3, with isolated checks for embed authentication, the bridge, @ suggestions and session repair',
      ],
      [
        '**修复桥接链接被旧副本占用时误报并回滚开关的问题**：确认属于本插件旧实体副本时自动整目录隔离到 DSH_HOME 同级 `.dsh-bridge-quarantine` 后重建 junction；其它占用、外链或权限/IO 失败不改补丁并返回结构化原因，设置页「桥接状态」显示请求/实际模式、冲突与备份路径，并提供确认后的「修复桥接链接」入口',
        '**Fixed bridge link failures caused by an older physical copy**: a confirmed older copy is quarantined intact under `.dsh-bridge-quarantine` beside DSH_HOME and the junction is rebuilt; other occupants, foreign links or permission/IO failures leave the patch untouched with structured reasons, and Settings → Bridge status shows requested/actual mode, conflict and backup paths, plus a confirmed “Repair bridge link” action',
      ],
    ],
  },
  {
    version: '3.3.5',
    items: [
      [
        '**新增按文档名推荐**：在 `@` 后输入文档名，或在 `@` 后按空格输入含空格的文档名，即可搜索并按标题相关度推荐全库文本笔记，选中插入精确文件引用',
        '**Document-name suggestions for @**: type a document name after `@`, or press Space after `@` for names with spaces, to search and rank vault text notes by title relevance and insert an exact file mention',
      ],
      [
        '**修正并精简 README**：自动关联当前笔记的默认值改为 off/关，功能介绍、设置、隐私与故障排查文案更短',
        '**README corrected and shortened**: the Auto-associate current note default is now shown as off, with tighter feature, settings, privacy and troubleshooting sections',
      ],
    ],
  },
  {
    version: '3.3.4',
    items: [
      [
        '**自动关联当前笔记改为默认关闭**：升级后首次加载自动关闭一次（之后尊重手动选择），开启时说明末尾同步补充「会一定程度分散AI注意力」',
        '**Associate the current note is now off by default**: it is turned off once on the first load after upgrading (later manual choices are respected), and the on-state description now ends with “may distract AI to some extent”',
      ],
    ],
  },
  {
    version: '3.3.3',
    items: [
      [
        '**精简设置说明**：自动关联当前笔记、允许 DSH 写入当前 Vault、桥接分区与桥接说明弹窗，以及服务运行和 Profile/数据目录的全部说明只保留功能、关键行为和 AI 使用影响，去掉冗长实现细节与填写教学',
        '**Settings copy shortened**: Associate the current note, Allow DSH to write to this vault, the Bridge section and bridge help dialog, and all Service runtime and Profile/data-directory descriptions now keep only what each feature does, key behavior and the AI impact, without long implementation details or fill-in tutorials',
      ],
    ],
  },
  {
    version: '3.3.2',
    items: [
      [
        '**自动关联当前笔记区分保持注入与按需注入**：开启时在 Obsidian 面板当前连接的 DSH 会话中保持一行当前笔记路径，关闭时不常驻、仅在选区发送、@ 引用或消息明确提到当前笔记/当前文件时按需提供；说明中写明开启利于模型定位但可能影响同会话无关任务，关闭减少干扰但可能无法识别模糊指代；关闭后输入 @ 时仍默认把 Obsidian 当前笔记排在候选第一位并标记「推荐 · 当前笔记」，选中即插入精确文件引用',
        '**Auto-associate current note now has persistent and on-demand modes**: when on, one line with the current note path stays in the DSH session connected to the Obsidian panel; when off, nothing persists and the path is supplied only for selection sends, @ references, or messages explicitly mentioning the current note/current file. The UI explains that on helps locate the right note but also appears to unrelated tasks in that session, while off reduces noise but may not resolve vague references; with it off, typing @ still lists the current Obsidian note first with a “Recommended · Current note” label so picking it inserts an exact file mention',
      ],
      [
        '**精简桥接提示词并静默管理写权限**：移除每会话单独的 `[BRIDGES 约定]` 双链消息（双链格式保留在选区编辑指令中），当前笔记提示只保留一行真实路径与指代，写入授权改由 sandbox 实际控制、不再写入提示词',
        '**Bridge prompts tightened and write access kept silent**: the standalone `[BRIDGES 约定]` wikilink message is gone (wikilink format stays in selection edit instructions), the active-note prompt is one line with the real path and what it refers to, and vault write access is enforced by the sandbox instead of being announced in the prompt',
      ],
    ],
  },
  {
    version: '3.3.1',
    items: [
      [
        '**修复商店源码审核的两处 eslint 指令说明缺失**：为桥接运行时状态与状态目录文件的指令注释补全说明，并把指令说明检查加入发布前门禁',
        '**Fixed two undescribed eslint directive comments flagged by store source review**: the bridge runtime-state and state-directory files now include descriptions in their directive comments, and a directive-description check is part of the release gate',
      ],
    ],
  },
  {
    version: '3.3.0',
    items: [
      [
        '**桥接改为连接会话级作用域**：当前笔记上下文、双链约定、选区编辑指令与 Vault 写授权只对 Obsidian 面板当前会话生效，关闭面板或 Obsidian 后约 10 秒自动失效，其它 DSH 会话不再受影响',
        '**Bridge is now scoped to the connected Obsidian session**: active-note context, wikilink notice, selection edit instructions and Vault write access apply only to the session shown in the Obsidian panel and expire about 10 seconds after it disconnects, while other DSH sessions stay untouched',
      ],
      [
        '**桥接运行时状态迁出 DSH 数据目录并精简注入提示词**：当前笔记、连接心跳、注入台账与日志改存系统临时目录，当前笔记上下文、双链约定与编辑指令提示更短',
        '**Bridge runtime state moved out of the DSH data directory and injected prompts tightened**: active-note state, connection heartbeat, injection ledger and logs now live in the system temp directory, with shorter active-note, wikilink and edit-instruction prompts',
      ],
      [
        '**设置页与桥接说明调整**：移除「服务运行」分区说明及启动行为的「当前：…」摘要，在「桥接」分区增加功能与原理说明，同步更新桥接说明弹窗，并将「结束 DSH 进程（保持停止）」更名为「结束 DSH 进程」',
        '**Settings and bridge help copy adjusted**: remove the Service runtime intro and the startup-behavior “Now: …” summary, add a what/why paragraph under Bridge, update the bridge details dialog, and rename “Stop DSH processes (stay stopped)” to “Stop DSH processes”',
      ],
      [
        '**强化卸载并重装提示**：精简说明文字，并以红字提示该操作具破坏性，请先让 AI 尝试修复并确认聊天及配置已备份',
        '**Stronger uninstall & reinstall warning**: the description is shortened, and a red note warns that the operation is destructive and asks users to try an AI repair first and make sure chat and config are backed up',
      ],
    ],
  },
  {
    version: '3.2.2',
    items: [
      [
        '**修复关闭「进程独立常驻」后直接关闭 Obsidian 时 DSH 仍残留的问题**：DSH 在 Obsidian 主进程退出后自行优雅退出，开启常驻时保持运行',
        '**Fixed DSH remaining after Obsidian closes directly when detached mode is off**: DSH now exits cleanly when the Obsidian main process exits, while detached mode keeps running',
      ],
    ],
  },
  {
    version: '3.2.1',
    items: [
      [
        '**备份与修复拆成两个独立功能**：「一键备份」只创建持久全量备份；「从备份修复」由用户填入或从列表选择已有备份，并以它作为恢复来源修复聊天记录与配置',
        '**Backup and repair are now two separate actions**: “One-click backup” only creates a durable full backup; “Repair from backup” takes a backup you enter or pick and uses it as the restore source for chat history and config repair',
      ],
      [
        '**从备份修复会先留保险备份**：修复前为当前状态新建一份手动持久备份；损坏/缺失的配置优先从所选备份恢复，其它历史备份仅作后备',
        '**Repair from backup keeps a safety copy first**: a new durable manual backup of the current state is created before anything is repaired; corrupt or missing config prefers the chosen backup and only falls back to other backups',
      ],
    ],
  },
  {
    version: '3.2.0',
    items: [
      [
        '**适配 DSH 0.3.0-rc.2**：嵌入认证改接事件级准入与 WebSocket 升级通道，实测区间上界推至 0.3.0-rc.2',
        '**Adapted to DSH 0.3.0-rc.2**: embed authentication now uses event-level admission and the WebSocket upgrade channel; the verified upper bound moves to 0.3.0-rc.2',
      ],
      [
        '**一键配置自动准备匹配 Node，重装固定安装实测上界 DSH**：Node 复用本机满足范围的版本或下载经 SHA256 校验的便携版，不再单设 Node 按钮；重装不再装回旧版或未适配最新版',
        '**One-click setup now prepares a matching Node and pins reinstall to the tested upper bound**: it reuses a compatible local Node or downloads a SHA256-verified portable one, with no separate Node button; reinstall no longer lands on an old or untested release',
      ],
      [
        '**新增一键备份与修复**：先创建永不被自动轮换覆盖的持久全量备份，再修复聊天记录与配置；独立「会话修复」与「AED for DSH」入口移除',
        '**Added one-click backup & repair**: it first creates a durable full backup that automatic rotation never deletes, then repairs chat history and config; the standalone Session repair and AED for DSH entries are removed',
      ],
      [
        '**新增桥接总开关与说明弹窗**：说明安装位置概览（不列每台机不同的完整路径）、功能与无病毒/无攻击性声明；关闭前明确提示将失去哪些插件功能',
        '**Added a bridge master switch and details dialog**: it gives a location overview (no machine-specific full paths), features and a no-virus/no-attack statement, and warns which plugin features are lost before turning the bridge off',
      ],
      [
        '**新增当前笔记关联与原生 @ 菜单**：监视 Obsidian 当前笔记并作为对话上下文；在 DSH 输入 `@` 可列出当前/已打开笔记、输入关键词搜索全库并插入文件引用，也可用命令面板填入 `@"绝对路径"`',
        '**Added active-note association and a native @ menu**: the plugin watches the note open in Obsidian as chat context; typing @ in DSH lists current/open notes and searches the vault by keyword to insert a file mention, with a command-palette absolute-path mention as fallback',
      ],
      [
        '**新增 DSH_HOME 独立数据目录设置**：为面板实例指定独立数据目录，sessions、storages、profiles 与已装插件与默认实例隔离',
        '**Added a DSH_HOME data-directory setting**: point the panel instance at a separate directory so sessions, storages, profiles and installed plugins stay isolated from the default instance',
      ],
      [
        '**新增「结束 DSH 进程」**：可只结束当前端口的 DSH 或本机全部 DSH 进程，结束后保持停止，点面板「唤醒干活」或设置页「重启服务」才恢复',
        '**Added “Stop DSH processes”**: stop only the current port or every DSH process on this machine and keep it stopped until you click “Wake it up” in the panel or “Restart” in Settings',
      ],
      [
        '**设置页改版**：分区顺序为基础设置 → 快捷功能 → 桥接 → 服务运行；面板缩放/底部垫高并入基础设置；服务运行内按启动行为 → 启动命令 → 服务端点排序，离线自动启动 / 独立常驻 / 等待时间置顶且即时生效、不中断当前任务；远程访问并入服务端点卡并明示复用当前端口；连接测试放在服务端点卡末尾，分区卡片化，长描述与链接文案精简',
        '**Settings redesigned**: Basic Setup → Quick actions → Bridge → Service runtime; zoom and bottom padding move into Basic Setup; inside Service runtime the order is Startup behavior → Startup command → Service endpoint, with auto-start / detached process / startup timeout first (applied immediately without interrupting running tasks); remote access is merged into the service endpoint card and states that it reuses the current port; the connection test sits at the end of the endpoint card, sections use cards, and long descriptions/link labels are trimmed',
      ],
      [
        '**等待与提示界面统一**：安装、更新、重装、备份修复与结束进程显示当前阶段、进度和已用时，失败保留原因与下一步；重装改用自身阶段并弹出结果弹窗；安装路径弹窗可用 Esc 取消且不会挂起；面板睡着时显示真实原因，关闭自动启动时「唤醒干活」也能启动一次',
        '**Waiting and prompt UI unified**: install, update, reinstall, backup/repair and stopping processes now show the current stage, progress and elapsed time, keeping the failure reason and next step; reinstall uses its own stages and opens a result dialog; the install-path dialog can be cancelled with Esc without hanging; the asleep panel shows the real reason, and “Wake it up” starts once even when auto-start is off',
      ],
      [
        '**README 与商店描述改称「Obsidian 里的 DSH 管理器与桥接器」**，更直接地说明运行、连接、托管与双向桥接能力',
        '**README and store description now call it a DSH manager & bridge for Obsidian**, stating more directly that it runs, connects, manages and bridges DSH',
      ],
      [
        '**修复 HTTPS 证书链误报**：连接诊断把「leaf 自签」与「私有 CA 签发但未提供 CA」分开提示，明确插件自校验只读设置里的 PEM、不读系统信任库；新增可选的「CA 证书 PEM 路径」，mkcert 等 leaf / rootCA 分离场景无需再手工拼 fullchain',
        '**Fixed misleading HTTPS chain errors**: the connection test now distinguishes a self-signed leaf from a private-CA leaf without a CA anchor, and states that the plugin’s own check reads the PEMs in Settings rather than the OS trust store; a new optional “CA certificate PEM path” removes the need to concatenate a fullchain manually for mkcert-style leaf/rootCA pairs',
      ],
    ],
  },
  {
    version: '3.1.0',
    items: [
      [
        '**框选后不再一律追问「是否改写」**：DSH 先判读这次是取材、就地改写还是仅定位解释——「把这段存进别的文件」「总结一下」这类要求直接交付结果，不再多问一次',
        '**Selections no longer always end with "should I rewrite it?"**: DSH first decides whether you are sourcing material, editing in place, or just locating/explaining, so requests like "save this into another file" or "summarise this" are answered directly',
      ],
      [
        '**选一节标题再要求改写时按整节处理**：范围自动扩到下一个同级或更高级标题之前（起止落在句中的选区扩到完整句或整段），写入后回报所改行范围',
        '**Selecting a heading now means the whole section**: the range widens to the next heading of the same or higher level (mid-sentence selections expand to the full sentence or paragraph), and the edit reports the changed line range',
      ],
      [
        '**明确要求写入时不再二次确认**：用户已写明目标与动作就直接落盘，只有目标文件歧义、追加还是覆盖、含删除语义、要求信息不足这四种情况才反问；只框选未说明要做什么时先说明定位内容再问',
        '**Explicit write requests are executed without a second confirmation**: when the target and action are stated, the file is written directly; only four genuine ambiguities prompt a question (ambiguous target, append vs overwrite, deletions, unclear request). Selecting text with no instruction reports what was located, then asks',
      ],
      [
        '**实测适配区间上推到 DSH 0.2.2-rc.5**：插件依赖的 28 个触点相对 rc.3 零漂移（命中数与文件数全同、338 个上游包不增不减），本机已实际运行在该版本上',
        '**Verified DSH range raised to 0.2.2-rc.5**: the 28 seams the plugin relies on show no drift versus rc.3 (identical hit and file counts, the same 338 upstream packages), and the plugin already runs on this version on the maintainer’s machine',
      ],
    ],
  },
  {
    version: '3.0.0',
    items: [
      ['**更新 DSH 不再中途失败或「跑完没生效」**（15 分钟超时、按进程树终止、装完回读版本校验）', '**DSH updates no longer die mid-install or silently take no effect** (15-minute timeout, process-tree kill, version read-back)'],
      ['**「卸载并重装」不再把 DSH 装回旧版本**（钉住重装前的版本）', '**Reinstall no longer downgrades DSH** (the pre-reinstall version is pinned)'],
      ['**备份改为全量并只留最新一份**（聊天记录+插件+技能+配置，按策略恢复）', '**Full backup, latest copy only** (chat + plugins + skills + config, restored by policy)'],
      ['**修复首装/清理临时目录后的永久 401**（社区贡献 [@chichilatte](https://github.com/chichilatte)：启动日志缺失时令牌被丢）', '**Fixed the permanent 401 after first install / temp cleanup** (contributed by [@chichilatte](https://github.com/chichilatte): the token was lost when the launch log was missing)'],
      ['**新增 Linux（Ubuntu/Debian）支持**（预览：进程组管理、依赖安装、证书双信任库、README 说明）', '**Linux (Ubuntu/Debian) support** (preview: process-group control, dependency install, dual trust stores, README notes)'],
      ['**实测适配区间上推到 DSH 0.2.2-rc.3**（触点 GONE=0、六套件全绿、基线重抓）', '**Verified DSH range raised to 0.2.2-rc.3** (seams GONE=0, six suites green, baseline re-captured)'],
      ['**更新弹窗显示已用时并预告 5–12 分钟**（实测 688 秒写入 1.1 GB / 9.5 万文件；npm 请求 120 秒超时重试）', '**Update dialog shows elapsed time and the 5–12 minute expectation** (measured 688 s to write 1.1 GB / 95k files; npm requests retry after 120 s)'],
    ],
  },
  {
    version: '2.9.7',
    items: [
      [
        '**修复「面板永远停在服务启动中」**：DSH 的登录令牌只存在于它自己的启动输出里、不落盘；当端口上的服务不是本插件拉起的（手工 `dsh web`、旧常驻实例），插件既拿不到令牌也永远不会自愈。现在改为明确提示并给出「重启服务并接管」「在浏览器打开」「重新加载」三个出口，不再无声空转',
        '**Fixes the panel getting stuck at “starting the DSH service”**: DSH keeps its login token only in its own startup output and never on disk; when the service on the port was not launched by this plugin (manual `dsh web`, an older resident instance), the plugin could neither obtain the token nor recover. It now says so and offers “Restart and take over”, “Open DSH in browser” and “Reload” instead of spinning silently',
      ],
      [
        '**拉起失败不再抹掉可用的登录令牌**：重新拉起前会把上一份含令牌的启动日志留档，若那个令牌仍被在跑的服务接受就继续用它（先验证再采用），避免一次注定失败的拉起把面板打成离线',
        '**A failed launch no longer erases a working login token**: before relaunching, the previous startup log is archived; if its token is still accepted by the running service it keeps being used (verified first), so a doomed relaunch no longer leaves the panel stranded',
      ],
      [
        '**Windows 拉起更稳**：脚本宿主改用 `%SystemRoot%\\System32\\wscript.exe` 绝对路径，并在合并 PATH 时补上系统目录基线——父 PATH 缺 System32 时不再报 `spawn wscript.exe ENOENT`；同时真正拉起前会再探一次活，避免重复拉起撞端口占用',
        '**More robust launching on Windows**: the script host is invoked by absolute path (`%SystemRoot%\\System32\\wscript.exe`) and the system directories are appended to the merged PATH, so a parent PATH without System32 no longer yields `spawn wscript.exe ENOENT`; a liveness re-check right before spawning avoids duplicate launches colliding on the port',
      ],
    ],
  },
  {
    version: '2.9.6',
    items: [
      [
        '**修复「改动文件卡片」点击不打开笔记**：DSH 的改动文件卡片把文件路径只放在 `aria-describedby` 指向的隐藏说明里，可见文本只有「已编辑 文件名 +288 -0」，旧版桥接认不出路径，点击被 DSH 自己的「第 N 轮改动」审查侧栏接管；现在从 `aria-describedby` 与 `data-*` 补取路径，库内可读文件一律回到 Obsidian 打开（悬停卡片仍可看改动预览）。同时修正审查栏两处：文件下拉（`aria-haspopup`）不再被误接管、可正常展开；「在侧边栏打开」按钮也改为在 Obsidian 打开',
        '**Fixes clicking a changed-files card not opening the note**: DSH keeps the file path only in the hidden `aria-describedby` description, while the visible text is just “edited <file> +288 −0”, so the bridge could not resolve it and DSH opened its own “turn N changes” review sidebar. Paths are now also read from `aria-describedby` and `data-*`, so readable vault files open in Obsidian (hovering the card still previews the diff). Two review-sidebar fixes ride along: the file dropdown (`aria-haspopup`) is no longer hijacked and opens normally, and “Open in sidebar” now opens the file in Obsidian',
      ],
    ],
  },
  {
    version: '2.9.5',
    items: [
      [
        '**修复 DSH 0.2.2 下内嵌面板报 401**：DSH 0.2.2 把首页鉴权改成 Fetch 请求后，内嵌面板被误判为未认证并显示 `dsh web authentication required`，现已恢复直出面板',
        '**Fixes the embedded panel 401 on DSH 0.2.2**: after DSH 0.2.2 moved index authorization to a Fetch request, the panel was treated as unauthenticated and showed `dsh web authentication required`; it now loads again',
      ],
      [
        '**登记 DSH 0.2.2-rc.1 实测适配**：实测区间上界随之上推，设置页的适配状态与说明同步更新',
        '**Registered DSH 0.2.2-rc.1 as tested-supported**: the verified upper bound moves up accordingly and the compatibility status in settings follows',
      ],
      [
        '**设置页「手机访问配置」改为「远程访问配置」**：使用说明改为「手机远程访问示例」，按示例步骤即可在手机上打开 DSH',
        '**Renamed "Mobile access setup" to "Remote access setup"**: the how-it-works dialog is now a phone remote-access example you can follow step by step',
      ],
      [
        '**内嵌界面不可用时新增「回退到适配版本 DSH」**：在该页确认后自动安装已验证版本并重启服务，无需自己执行 npm 命令',
        '**New one-click fallback to an adapted DSH version when the panel is unavailable**: confirm on that page and the verified version is installed and the service restarted, with no manual npm command',
      ],
    ],
  },
  {
    version: '2.9.4',
    items: [
      [
        '**更新提示改为以官方 GitHub 发布为准**：npm 上可能先于官方仓库收到预发布（`next` 标签，例如 0.2.1-rc.4——npm 已有、官方仓库连 tag 都没有），此前插件读取 npm 全部 dist-tag 会把它当升级目标推给你；现在自动检查与手动检查都会先比对官方仓库最新 release，目标高于该 release 时**不提示**，官方 release 新于本地时以它为升级目标；官方 release 查询不通（断网/镜像也不通）时回退按 npm 判定，不会因此永久关闭更新',
        '**Update prompts now follow the official GitHub releases**: npm can receive a prerelease before the official repo does (the `next` tag — e.g. 0.2.1-rc.4 exists on npm while the repo has no tag for it). The plugin used to read every npm dist-tag and offer it as the update target; both the automatic and the manual check now compare against the latest official release first — if the npm target is newer than that release, **no prompt is shown**; if the official release is newer than your version, it becomes the update target. When the release query is unreachable (offline, or the mirror too), the npm-based check is used as a fallback, so updates are never disabled permanently',
      ],
      [
        '**登记 DSH 0.2.1-rc.4 实测适配**：隔离安装后沙盒六套全绿（嵌入认证 11 项零失败、多 profile 与进程安全 34/34、会话源 kind 准入 5/5、会话修复 294 会话 PASS、setDraft 端到端 17/17、包模式 10/10），与 rc.3 的 28 个触点零漂移（GONE=0 / moved=0），实测区间上界随之上推为 0.2.1-rc.4；该版尚未在官方仓库发布，按上面的门禁不会主动推送',
        '**Registered DSH 0.2.1-rc.4 as tested-supported**: an isolated install passed all six sandbox suites (11/11 embedded auth with zero failures, 34/34 multi-profile and process safety, 5/5 source-kind admission, session repair PASS over 294 sessions, 17/17 setDraft end-to-end, 10/10 package mode) with zero seam drift against rc.3 (GONE=0 / moved=0), so the verified upper bound moves up to 0.2.1-rc.4. That version is not published on the official repo yet, so the gate above will not push it',
      ],
    ],
  },
  {
    version: '2.9.3',
    items: [
      [
        '**恢复默认端点会自动重启并刷新面板**：旧实例仍绑在局域网地址上，以前回退设置后要手动点「重启服务」；现在确认回退后插件自动重启服务、面板切回 `http://127.0.0.1:3080`。外部浏览器里已经打开的旧页面无法被插件改写，需手动关闭后重新打开',
        '**Resetting endpoint defaults now restarts the service and reloads the panel automatically**: the old instance is still bound to the LAN address, so reverting used to require a manual restart. After the confirmation the plugin restarts the service and brings the panel back to `http://127.0.0.1:3080`. An already-open external browser tab cannot be rewritten by the plugin — close and reopen it',
      ],
    ],
  },
  {
    version: '2.9.2',
    items: [
      [
        '**修复自定义启动命令导致「服务地址 / 协议 / TLS」不生效**：一键检测配置写入的 `dsh web --port {port} --no-open` 等命令以前被原样使用，DSH 仍绑 127.0.0.1 明文，插件却按 https/局域网 IP 探活 ⇒ 拉不起服务、浏览器打开也不是 https；现在自定义命令同样只补缺失的 `--host` / `--tls-cert` / `--tls-key`（已有同名参数不覆盖）',
        '**Fixes a custom startup command silently overriding the endpoint settings**: a detected command such as `dsh web --port {port} --no-open` used to be used verbatim, so DSH kept listening on plain HTTP at 127.0.0.1 while the plugin probed https on the LAN IP — the service appeared unable to start and the browser URL was not https. Custom commands now get only the missing `--host` / `--tls-cert` / `--tls-key` appended (existing flags win)',
      ],
      [
        '**手机访问生成前的冲突检测**：启动命令已写死 `--host`（与局域网 IP 不一致）或 `--tls-*` 时，生成会直接提示先改命令（设置与文件都不动），避免生成完才发现连不上；设置页在 `--host` 与「服务地址」不一致时显示告警',
        '**Conflict checks before generating phone access settings**: if the startup command pins a different `--host` or already carries `--tls-*`, generation stops with a clear message (nothing is changed) instead of failing after the fact; the settings page also warns when a pinned `--host` disagrees with Service address',
      ],
      [
        '**启动命令说明同步更新**：写明「保留你的参数、插件只补缺失的端点参数」，帮助弹窗的限制说明同步',
        '**Updated startup-command help**: the hint now states that your arguments are kept and only missing endpoint flags are appended; the help dialog reflects the same',
      ],
      [
        '**使用说明新增手机连接全流程（含 token 获取）**：从生成、装信任根、重启服务，到取 token 链接（「复制 token 链接」按钮或启动日志 `dsh-web-out-<端口>.log`），再到手机同 Wi-Fi、装 CA、打开链接，并说明 token 每次重启都会重新生成',
        '**How it works now includes the full phone connection flow (token included)**: generate → install the trust root → restart the service → obtain the token link ("Copy token link" or the launch log `dsh-web-out-<port>.log`) → same Wi-Fi, install the CA, open the link — plus the note that the token is regenerated on every restart',
      ],
      [
        '**新增「复制 token 链接」按钮**：快捷操作里的浏览器行多一个复制按钮，直接复制启动日志中的完整 token 链接；浏览器跳转后地址栏会丢掉 `?token=`，从地址栏复制会得到裸地址、手机打开就报 `dsh web authentication required`',
        '**New "Copy token link" button**: the browser row in Quick actions now copies the full token link from the launch log. After the browser redirect the address bar drops `?token=`, so copying it there yields a bare address and the phone shows `dsh web authentication required`',
      ],
      [
        '**生成时自动信任证书（Windows）**：安装根证书到当前用户「受信任的根证书颁发机构」（certutil -user，免管理员），Obsidian 内嵌面板不再需要手动导入；macOS 仍需按弹窗步骤手动信任',
        '**Certificate is trusted automatically on generation (Windows)**: the root is installed into the current user\'s "Trusted Root Certification Authorities" (certutil -user, no admin), so the embedded Obsidian panel needs no manual import; macOS still requires the manual trust steps in the dialog',
      ],
    ],
  },
  {
    version: '2.9.1',
    items: [
      [
        '**新增「手机访问配置」**：位于「服务运行」分组最上方，一键生成本机 HTTPS 自签证书，自动填好服务地址（局域网 IP）/ 协议（https）/ 证书与私钥路径，并把 rootCA.pem 复制到桌面供电脑与手机安装信任',
        '**New “Mobile access setup”**: at the top of the Service runtime group, one click generates a local HTTPS self-signed certificate, fills in the service host (LAN IP) / protocol (https) / certificate and private-key paths, and copies rootCA.pem to the Desktop for trust installation on computer and phone',
      ],
      [
        '**生成前后都有说明**：点击先看风险提示与将执行的步骤（含电脑需保持开机、不睡眠），成功后弹窗给出 Windows 信任根、iOS 与安卓两套安装步骤和 token 链接来源，并可直接「重启服务并生效」',
        '**Guidance before and after**: the dialog first shows the risks and exact steps (including keeping the computer powered on and awake), then after success lists the Windows trust-store import, separate iOS and Android setup steps and where the token link comes from, with a one-click “Restart service & apply”',
      ],
      [
        '**可一键恢复默认端点**：把四项连接设置退回 127.0.0.1 / http / 空证书路径，证书文件与系统或手机里已安装的证书信任都不删除、不撤销',
        '**One-click reset of the endpoint defaults**: reverts the four connection settings to 127.0.0.1 / http / empty certificate paths without deleting certificate files or removing trust already installed on the system or phone',
      ],
    ],
  },
  {
    version: '2.9.0',
    items: [
      [
        '**支持自定义服务地址**：可填本机任意 IPv4 / IPv6 地址（与 `dsh web --host` 一致），探活、请求与面板都按该地址工作',
        '**Custom service host**: enter any local IPv4/IPv6 address (same as `dsh web --host`) and probing, requests and the panel all follow it',
      ],
      [
        '**支持原生 HTTPS**：填证书与私钥的 PEM 路径后按 https 连接（需 DSH ≥ 0.2.1-rc.2），自签名证书的信任根与插件侧校验在设置页有说明',
        '**Native HTTPS**: point the plugin at the certificate and key PEM paths to connect over https (DSH ≥ 0.2.1-rc.2); the settings page explains the trust store and plugin-side validation for self-signed certificates',
      ],
      [
        '**端口占用识别支持任意本机绑定地址**：监听在 IPv6 或指定网卡上的 DSH 实例不再被当作无关进程',
        '**Port-owner detection works for any local binding**: a DSH instance listening on IPv6 or a specific interface is no longer treated as an unrelated process',
      ],
      [
        '**默认启动命令自动附加地址与 TLS 参数**：只有插件自己生成的命令会自动补 `--host` / `--tls-cert` / `--tls-key`，自定义命令原样使用',
        '**The default startup command carries host and TLS flags automatically**: only the plugin-generated command gets `--host` / `--tls-cert` / `--tls-key`; a custom command is used verbatim',
      ],
      [
        '**新增「测试连接」诊断**：设置页一键检查当前地址与协议能否连通，并区分未启动、超时、证书未受信任 / 地址不匹配 / 已过期',
        '**New “Test connection” diagnostic**: the settings page checks whether the configured host and protocol are reachable and tells apart not running, timeout, and untrusted / mismatched / expired certificates',
      ],
      [
        '**README 精简**：每项功能一句话，细节移入设置页与故障排查区',
        '**Leaner README**: one sentence per feature, with the details moved into the settings page and the troubleshooting section',
      ],
      [
        '**服务运行设置重排与说明优化**：按「地址 → 端口 → 协议 → 证书 → 运行开关 → 启动命令」排序，每项改为一到两句的“是什么＋约束”，TLS 两项标明仅 HTTPS 使用',
        '**Reordered and clarified the service runtime settings**: host → port → protocol → certificates → runtime toggles → startup command, each described in one or two “what + constraint” sentences, with the two TLS fields marked as HTTPS-only',
      ],
    ],
  },
  {
    version: '2.8.12',
    items: [
      [
        '**修复 DSH 0.2.1-rc.2 嵌入认证回归**：该版把 `/api` 与 WebSocket 升级改为直接调用 `connection.admit()` 鉴权，而桥接原先只包 `requestRejection`，导致嵌入模式下所有接口 401、聊天与插件加载整体不可用；桥接现在按同一 token 同时包裹 `admit()`（fence 403 与已销毁态原样返回），面板恢复聊天、工作区与插件加载',
        '**Fixes the embedded-auth regression on DSH 0.2.1-rc.2**: that release routes `/api` and WebSocket upgrades through `connection.admit()` directly, while the bridge only wrapped `requestRejection`, so every embedded API call returned 401 and chat plus plugin loading were unusable. The bridge now wraps `admit()` with the same token as well (403 fence and disposed states pass through untouched), restoring chat, workspace and plugin loading in the panel',
      ],
      [
        '**登记 DSH 0.2.1-rc.2 为实测适配版本**：六套沙盒/工具链实跑全绿（嵌入认证 11 项零失败、多 profile 与进程安全 34/34、setDraft 端到端 17/17、来源准入 5/5、包模式 10/10、会话修复同版本分支 PASS）后实测区间上界随之上推，触点指纹基线同批重抓（28 项，新增 `connection.admit` 专项触点，文件数 1126）',
        '**Registered DSH 0.2.1-rc.2 as tested-supported**: after six sandbox/toolchain suites came back green (11/11 embedded auth with zero failures, 34/34 multi-profile and process safety, 17/17 setDraft end-to-end, 5/5 source-kind admission, 10/10 package mode, and the same-version session-repair branch PASS) the verified bound moves up, and the seam fingerprint baseline was re-captured in the same batch (28 seams, including a new dedicated `connection.admit` row; 1126 files)',
      ],
    ],
  },
  {
    version: '2.8.11',
    items: [
      [
        '**修复 macOS 从 Dock/访达启动 Obsidian 时服务拉不起来（`spawn npm ENOENT`）**：这类应用只继承系统最小 PATH（不含 Homebrew/nvm 目录），插件现在会合并常见工具目录与登录 shell 的真实 PATH，并让服务拉起、一键检测、依赖探测、更新检查、会话修复等**所有**执行外部命令的路径共用同一份合并 PATH；ENOENT 时还会自动失效缓存重试一次',
        '**Fixes the service failing to start on macOS when Obsidian is launched from the Dock/Finder (`spawn npm ENOENT`)**: such apps only inherit macOS’s minimal PATH without Homebrew/nvm directories. The plugin now merges common tool directories and the real login-shell PATH, and every path that runs external commands (service start, one-click detect, dependency probes, update checks, session repair) shares that merged PATH; on ENOENT it also drops the cached PATH and retries once',
      ],
      [
        '**启动时问一次登录 shell 的真实 PATH**：nvm 的默认版本、以及你自己 rc 里设置的 PATH 因此也能生效（异步、5 秒上限、失败回落，Windows 不受影响）',
        '**Asks the login shell once for the real PATH at startup**: nvm’s default version and PATH entries you set in your own shell rc now take effect too (async, 5s cap, graceful fallback; Windows is unaffected)',
      ],
      [
        '**报错不再把人引向网络或重装**：macOS 下的 spawn 失败文案改说清「GUI 只继承最小 PATH、重启 Obsidian 无效」，缺 git 时也不会再冒充「无法连接 GitHub」',
        '**Error messages no longer point at the network or a reinstall**: on macOS the spawn-failure hint now explains that a GUI app inherits only the minimal PATH and that restarting Obsidian does not help, and a missing git is no longer reported as “cannot reach GitHub”',
      ],
    ],
  },
  {
    version: '2.8.10',
    items: [
      [
        '**修复商店源码审查把上一版判为未通过**：审核不允许禁用废弃 API 检查，本版改用不需要任何禁用指令的等价写法，插件功能与界面不变',
        '**Fixes the store review failing the previous release**: the reviewer does not allow suppressing the deprecated-API check, so that check is now satisfied without any suppression directive — plugin behaviour and UI are unchanged',
      ],
      [
        '**发布门禁多加一项自动检查**：本地与 CI 都会拦下「用 eslint 指令禁用废弃 API 检查」的写法，防止同类问题再次上架',
        '**One more automated pre-release check**: local and CI gates now reject any eslint directive that suppresses the deprecated-API rule, so this class of review failure cannot come back',
      ],
    ],
  },
  {
    version: '2.8.9',
    items: [
      [
        '**商店源码审查告警清零**：Obsidian 审核侧那份 100 条警告已全部处理，只剩一条不影响上架的声明式设置建议',
        '**Store review warnings cleared**: all 100 items from the Obsidian source review are handled, leaving only the non-blocking declarative-settings suggestion',
      ],
      [
        '**破坏性按钮与设置页刷新适配 Obsidian 1.13**：新版本用官方新 API，旧版本自动退回原写法，红色按钮与整页重画的观感行为不变',
        '**Destructive buttons and settings repaint now support Obsidian 1.13**: the new API is used where available with an automatic fallback, so nothing looks or behaves differently',
      ],
      [
        '**面板定时器统一走 window.\\***：杀进程轮询、等端口释放与开机触点自检在弹出窗口里也不再依赖主窗口',
        '**Timers now go through `window.*`**: the kill polling, port-release wait and startup seam check no longer depend on the main window in popouts',
      ],
      [
        '**发布前多一道商店审查复现门禁 `npm run lint:review`**：本地按审查沙箱同一视角跑一遍，告警不再等机器人先发现',
        "**New pre-release gate `npm run lint:review`**: reproduces the store reviewer's view locally so warnings surface before the bot finds them",
      ],
    ],
  },
  {
    version: '2.8.8',
    items: [
      [
        '**版本适配检查不再等你开口**：本机 DSH 一旦高于实测适配上界（且为已核验的全局官方安装），插件开机后自动对安装树跑一次**只读触点自检**——按登记该上界时抓的 27 项触点指纹逐项核对符号是否仍在。结论一句话追加在设置页「当前适配状态」行尾（也随「DSH版本适配说明」可查）：全在/有出入/有消失/未执行。**仍不弹任何窗**；"触点全在"不构成适配登记（登记规矩不变，仍须沙盒实跑），"触点消失"只是提前预警',
        '**Compatibility checks no longer wait on you**: whenever the local DSH is newer than the verified upper bound (and comes from a verified official global install), the plugin now runs a **read-only seam self-check** after startup against the 27 integration-seam fingerprint taken when that bound was registered. The verdict is appended to the settings "current compatibility" row (also visible in the compatibility note): all present / changed / missing / not run. **Still never a dialog**; "all present" is not a support registration (the sandbox-run rule stands), "missing" is an early warning only',
      ],
      [
        '**更新弹窗不再劝退预览版**：标题与正文只陈述「非正式版」事实，删掉「有风险 / 预览版不稳定，可能与插件冲突导致服务崩溃 / 建议等正式版」一类措辞（用户定案）；「更新会先结束所有 DSH 进程」的操作后果预告保留',
        '**The update dialog no longer talks you out of prereleases**: the title and body now only state the fact that it is not a stable release — the "risky / unstable, may crash the service / wait for a stable release" wording is gone (user decision). The factual note that updating stops all DSH processes first stays',
      ],
      [
        '**DSH 更新弹窗的适配说明改为跟登记走**：原先写死「DSH 0.1.5 系已实测适配」一类旧文案（上界早已抬到 0.2.0），现在按插件判定等级生成——区间内注明实测区间、高于上界如实标注「尚未登记实测」并预告开机只读触点自检、旧版（≤0.1.1）说明缺哪些前提；登记新 DSH 版本后弹窗文字自动跟上，不再需要手改文案',
        '**The update dialog\'s compatibility note now follows registration**: the old hard-coded "DSH 0.1.5 is verified" text (long after the bound moved to 0.2.0) is gone — the note is generated from the plugin\'s own verdict: inside the range it quotes the verified range; above the bound it honestly says "not yet registered" and previews the read-only seam self-check; a legacy target (≤0.1.1) gets the missing-prerequisites note. Registering a new DSH version updates the dialog text automatically',
      ],
      [
        '**登记 DSH 0.2.0-rc.2 为实测适配版本**：隔离安装（官方源；npmmirror 当时缺子包）后六套沙盒全绿——27 触点 GONE=0、仅 `agent.inbox` 计数上移（上游把 inbox 用法扩到新文件，符号俱在且行为经来源准入与 setDraft 端到端实证），多 profile/进程安全 34/34、认证矩阵 11 项零失败、会话修复 232 会话只读预检跑通、setDraft 真机 17/17；实测区间上界随之上推，触点指纹基线同批重抓',
        "**Registered DSH 0.2.0-rc.2 as tested-supported**: an isolated official-registry install passed all six sandbox suites — 27 seams with nothing gone (only agent.inbox counts moved, 31→35 across 2 new files, symbols intact and the behaviour proven by the source-kind and setDraft end-to-end runs), 34/34 multi-profile/process safety, 11 auth-matrix checks with zero failures, session repair pre-checked 232 sessions read-only, and setDraft scored 17/17. The verified range moves up and the seam fingerprint baseline was re-captured in the same batch",
      ],
      [
        '**登记新 DSH 版本时基线指纹必须同批重抓**：触点表（id+正则）与开发比对工具 `dsh-compat-diff.mjs` 逐项锁定、指纹基线版本与实测上界一致由单测与 verify-profile S3.8 双锁——上推上界忘了重抓基线，测试直接红，不会出现"拿旧指纹判新版"的假绿',
        '**Re-capture the seam fingerprint with every new registration**: the seam table (ids + regexes) is locked item-by-item against the dev tool `dsh-compat-diff.mjs`, and the fingerprint version must equal the verified upper bound — checked by unit tests and verify-profile S3.8, so bumping the bound without re-capturing the baseline now fails loudly instead of silently judging new versions against old fingerprints',
      ],
    ],
  },
  {
    version: '2.8.7',
    items: [
      [
        '**修掉「取消框选后隐式行不消失、还跟着消息一起发出去」**：焦点进入面板的那一次选区事件不再被整个丢弃（官方模型层可用时当场清除，只有 DOM 路径才推迟到焦点交回笔记侧时补做）；填充失败时也不再谎报"已经填过"，之后框选同一段仍会正常注入',
        '**Fixed the bridge line surviving a deselection and being sent along with the next message**: the selection event that fires when focus moves into the panel is no longer dropped outright (cleared on the spot when the official model-layer write is available, otherwise replayed the moment focus returns to the note), and a failed fill no longer makes the plugin believe the draft is already in place — reselecting the same text still injects it',
      ],
      [
        '**长会话下桥接更省、故障更可查**：界面采样改条件上报并按状态自适应节奏、双链注解改批量合并、按键不再逐次打日志；诊断日志拆成事件与心跳两个文件（采样不再把故障现场挤掉）；注入台账改原子写、读坏时留痕，宿主与桥接两侧都不会再静默失去去重防线',
        '**Lighter on long sessions, easier to diagnose**: UI sampling is now conditional with a state-aware cadence, wikilink annotation is batched, keystrokes no longer log one by one; the diagnostic log is split into an events channel and a heartbeat channel so sampling can no longer flush the incident out of the 64KB window; and the injection ledger is written atomically with corruption now recorded, so neither side silently loses its dedupe guard',
      ],
      [
        "**修掉聊天框已有文字时的三个桥接问题**：反复框选可能把用户已经打的字清空（清空后写回失败不再直接放弃，先把原文字放回再报失败）；隐式行不再与正文粘在同一行（分行判据改为「该行是否独占一个段落」的结构判定，旧判据在正文自带换行时恒为真）；取消框选不再遗留空行（删除区间吃掉紧随的换行，删完再收一次空白并复核）",
        "**Fixed three bridge bugs that only show up when the composer already has text**: repeated selections could wipe out the text already typed (a failed write-back now restores it instead of giving up after clearing); the bridge line no longer shares one line with the body text (the check is structural now — whether the line owns its block — where the old one was always true whenever the user text itself contained a newline); and deselecting no longer leaves a blank line (the delete range eats the trailing newline, with one extra cleanup pass before re-checking)",
      ],
      [
        "**聊天框已有文字时，注入改走官方模型层一次写入（明显更快，换行由编辑器自己保证）**：放开原先\"框内有字就不做整体替换\"的限制，代之以逐字基线复核＋分行结构复核；复核不过就先把聊天框恢复成写入前的内容再走 DOM 路径，绝不把没成功的写入报成成功",
        "**Selecting now goes through the official model-layer write even when the composer already holds text (clearly faster, and the line break comes from the editor itself)**: the old \"never replace while user text exists\" gate is gone, replaced by a verbatim baseline check plus a block-structure check; if either fails the composer is restored to exactly what it was before the write and the DOM path takes over — a write that did not land is never reported as a success",
      ],
      [
        "**修掉「多次框选后越点越乱、最后聊天框一片空白」**：新一轮注入一开始就把上一条链作废（旧链不再写入、也不再抢回焦点）；模型层复核不过时**不再回滚**（回滚会和下一轮叠成重复文字），改为复查两次再交定向路径；「已经填好」的判定补上「行外内容必须等于写前基线」——旧写法在正文被吞掉时仍会报注入成功；恢复用户文字改为整份替换语义（先清空、只写一次）；叠出的多条隐式行在生成编辑指令时全部剔除（原先只去掉第一条，剩下的会混进「用户要求」）",
        "**Fixed \"select a few times and the composer turns to mush, then goes blank\"**: each new fill invalidates the previous chain (the old one stops writing and stops stealing focus back); when the model-layer check no longer passes there is **no rollback** — that rollback is what stacked duplicate text against the next round — it re-checks once more and then hands over to the targeted DOM path; the \"already filled\" verdict must now also match the off-line content against the pre-write baseline, because the old one still reported success after the body text had been swallowed; restoring user text is now a whole-value replace (clear once, write once); and every stacked bridge line is stripped when building the edit instruction (previously only the first was removed, so the rest leaked into the user request)",
      ],
      [
        "**止血两处把文字「叠成几份」的写法**：整串重写以前**不看清空是否成功**，没清空就继续 insertText，等于在非空输入框里又追加一份；而它清空用的是 document.execCommand 的 selectAll——选中的是整个页面而不是输入框。现在清空选区严格限在输入框内，**没清空就放弃这次写入并报失败**（宁可不动，也不叠字）；同时把「为什么走不到官方模型层写入」（无接口／返回 false／抛异常）单独上报进诊断日志的 paths=[…]，排查不再靠猜",
        "**Stopped two writes that were stacking duplicates**: the full-rewrite path ignored whether clearing actually succeeded and kept calling insertText anyway, so on a non-empty composer it simply appended another copy — and its clear used document.execCommand selectAll, which selects the whole page rather than the input box. The selection is now confined to the composer, and if it is still not empty the write is abandoned and reported as a failure (better untouched than stacked); the reason the official model-layer write was skipped (no API / returned false / threw) is now reported on its own into the paths=[…] diagnostics line",
      ],
      [
        "**隐式行之上的那行空白也清掉了**：Lexical 的输入框常以一个空段落（内含 <br> 或零宽字符）开头，注入落在它后面 ⇒ 看起来上方多一行空白，取消框选后照样留着。现在写入与删除的收尾都只清「框开头到第一个非空文本节点之前」这段纯空白，正文一个字不动；同时删掉上一批加的「全选再删除」兜底——那会连用户正文一起删掉，是危险写法",
        "**The blank line above the bridge line is gone**: the Lexical composer usually starts with an empty block (a <br> or a zero-width character), so an inserted line lands below it, looking like a stray empty row that also survives a deselection. Both the insert and the delete path now clear only that leading pure-whitespace stretch and never touch the body text; the select-all-then-delete fallback added last round is removed outright — it would have taken the user text with it",
      ],
      [
        "**登记 DSH 0.2.0-rc.1 为实测适配版本**：隔离安装新版后跑满六套沙盒（25 个触点零消失、多 profile 与进程安全 34/34、认证矩阵 11 项全过、来源准入 5/5、会话修复同版本分支 PASS、桥接 setDraft 真机端到端 17/17），实测区间上界随之上推",
        "**Registered DSH 0.2.0-rc.1 as tested-supported**: an isolated install of the new version passed all six sandbox suites (25 integration seams with nothing gone, 34/34 for multi-profile and process safety, 11/11 on the auth matrix, 5/5 on session source-kind admission, the same-version session-repair path, and 17/17 for the bridge setDraft end-to-end run), so the verified range moves up accordingly",
      ],
      [
        "**启动命令填成 DSH 内置非 Web 档会被拦下**：以前把启动命令写成 dsh --profile acp（或 headless / sdk / sdk-minimal）时插件照样 spawn 成功，但那一档不提供服务、永不监听端口，现象只是「DSH 起不来、面板连不上」且看不出原因；现在设置页拒绝保存并说明，插件启动时也会兜底回退为默认 Web 命令（防手改 data.json）",
        "**A startup command pointing at a DSH built-in non-Web profile is now rejected**: writing it as dsh --profile acp (or headless / sdk / sdk-minimal) used to spawn fine, but that flavour serves no Web GUI and never listens on a port, so the only symptom was \"DSH will not start\" with no visible cause. Settings now refuses to save it and explains why, and the plugin falls back to the default Web command at launch (covering a hand-edited data.json)",
      ],
      [
        "**spawn 失败时插件会留下完整证据**：以前只记一句 message，外部用户报「spawn 就报错」时分不清是没装 CLI、PATH 没刷新还是被权限/安全软件拦；现在 code、syscall 与实际执行的命令会一并进通知和诊断日志，并按错误码给出对应处置（ENOENT→装 CLI 或填绝对路径；EACCES/EPERM→加白名单）",
        "**Spawn failures now leave full evidence**: the plugin used to keep only the message, so an external report of a spawn error could not be told apart from a missing CLI, a stale PATH or a security block. The notification and the diagnostic log now carry code, syscall and the exact command attempted, with the matching remedy (ENOENT means install the CLI or use its absolute path; EACCES/EPERM means allow it through)",
      ],
    ],
  },
  {
    version: '2.8.6',
    items: [
      [
        '**会话格式修复跟上 DSH 0.1.7 的会话格式 v4**：改读当前真正在写的 session.v4.jsonl.zstd（此前只看 v3/v0，当前会话全在视野外），新增把 v4 已退役的通用 plugin 来源形态改回生产者自有 kind，消息角色表按格式版本分档（v3 的 tool/result 是 user、v4 是 tool），不再把正常会话误判成损坏',
        '**Session repair caught up with the session format v4 of DSH 0.1.7**: it now reads the file DSH actually writes (session.v4.jsonl.zstd — previously only v3/v0 were in view, so current sessions were invisible), restores the retired generic plugin source form to a producer-owned kind, and validates message roles with a version-specific table (tool/result is role=user in v3 but tool in v4), so healthy sessions are no longer reported as broken',
      ],
      [
        '**修掉「会话一多就整个功能跑不起来」**：预检参数原先与驱动脚本一起塞进命令行，203 个会话即超 Windows 32,767 字符上限而 spawn 失败；现改由一次性临时文件传参，211 个会话一次跑完约 5 秒',
        '**Fixed the repair failing outright at realistic session counts**: the session list used to ride along in the command line and blew past the Windows limit of 32,767 characters at 203 sessions; arguments now go through a throwaway file, and 211 sessions complete in about 5 seconds',
      ],
      [
        '**AED 抢救完不再误弹「检测到 DSH 启动异常」**：收尾校验原先抓不带凭据的裸地址，而 DSH 0.1.2+ 一律回 401，于是每次抢救都以「建议降级」的假异常收场；现按本次启动 token 走嵌入地址校验（客户端资产按真机要求保持不带凭据），过时的「面板未适配认证」说明改成实际处置',
        '**No more false "DSH boot issue" dialog after an AED recovery**: the closing check used to fetch the bare, credential-less URL, which DSH 0.1.2+ always answers with 401, so every recovery ended by recommending a downgrade; it now uses the embedded URL with this launch token (the client asset fetch deliberately stays credential-less, as measured on the real machine), and the stale "panel not adapted to authentication" note now states the actual remedy',
      ],
      [
        '**抢救目标对齐**：dsh-fix 0.2.0 解析了 `--home` 却从不使用（只有 DSH_HOME 环境变量生效），home 非默认时插件的文件层与 dsh-fix 各改各的；现在两者一起给出并显式点名 profile',
        '**Recovery now patches the right place**: dsh-fix 0.2.0 parses `--home` but never uses it (only the DSH_HOME environment variable takes effect), so with a non-default home the plugin file layer and dsh-fix patched two different trees; both are now passed together and the profile is named explicitly',
      ],
      [
        '**「AED for DSH」行现在分点列出它能抢救回来的常见崩溃状态**（插件冲突起不来、补丁层解析失败、插件包缺失或卸载残留、bundle 层插件拖垮启动、安全模式残留禁掉桥接、页面缺启动引导注入），并写明不适用的范围；高级设置里「适配状态」分区名去掉括号说明',
        '**The "AED for DSH" row now lists the breakages it can rescue** — plugins conflicting so DSH will not start, an unparseable patch layer, missing or leftover plugin packages, bundle-layer plugins breaking startup, safe-mode leftovers disabling the bridge, and a page without the boot injection — and states what it does not cover; the Advanced "Compatibility" section heading drops its parenthetical note',
      ],
      [
        '**「AED for DSH」行改为正文简述 + 弹窗看症状**：正文一句话说清它做什么、依赖什么（独立命令行工具 dsh-fix，npm 全局包，插件自动装到最新，官方源不通走镜像），六条适用症状收进「适用症状说明」链接点开看；顺带补上一个自始漏译的按钮键——「会话格式修复」行的按钮在中文态此前显示的是裸键名 settings.repair.btn，现在叫「会话修复」',
        '**The AED row now states the feature and its dependency in one line, with the symptom list behind a "What it can fix" link** — it runs the standalone dsh-fix command-line tool (an npm global package the plugin keeps up to date, with a mirror fallback), and the six symptoms moved into a popup. Along the way a translation key that was missing from the start got added: the session row button used to show the raw key name settings.repair.btn in Chinese and now reads 会话修复',
      ],
      [
        '**AED 行观感调整**：正文里 dsh-fix 后的括号说明删掉（依赖解释移进弹窗首行），「适用症状说明」改挂到行名右侧并加圆圈问号图标；弹窗清单分成 ✓ 可以抢救 与 ✗ 不适用 两组，两组字号一致，只用符号和颜色区分',
        '**AED row polish**: the parenthetical note after dsh-fix is gone from the row text (the dependency explanation moved into the popup), the symptoms link now sits to the right of the row name behind a circled question-mark icon, and the popup splits its list into ✓ what it can rescue and ✗ what it is not for, both groups at the same font size and told apart only by the mark and its colour',
      ],
    ],
  },
  {
    version: '2.8.5',
    items: [
      [
        '**修复商店源码审查装不上依赖**：锁文件里的下载地址曾被本机 npm 镜像配置写成国内源，而审查沙箱只走官方源，依赖解析类检查因此整段跳过；现全部改回官方源（依赖版本零变动）并加了发布门禁',
        '**Fixed the store source review failing to install dependencies**: the lockfile carried mirror-hosted tarball URLs from a local npm config, but the review sandbox only reaches the official registry, so every dependency-resolved check was skipped; all URLs are back on the official registry (no version drift) and a release gate now enforces it',
      ],
    ],
  },
  {
    version: '2.8.4',
    items: [
      [
        '**取消「本机 DSH 不适配」的全部弹窗**：判定照旧产出，只静默写在 DSH 状态横幅与设置页「当前适配状态」里，细节由你主动点「DSH版本适配说明」查阅',
        '**Removed every "your DSH is not compatible" dialog**: the verdict is still computed but now appears silently in the status row and under "current compatibility", with details only behind the compatibility-notes link you open yourself',
      ],
      [
        '**删掉打开面板 8 秒后那次无条件整屏重刷**（真机日志：面板 5 秒就已就绪仍被刷掉，且同一轮连刷两次），白屏自愈改由界面探测按需负责',
        '**Dropped the unconditional full re-render 8 seconds after opening the panel** (real-machine logs: a panel already ready at 5s got refreshed anyway, twice in one round); blank-screen recovery is now purely detection-driven, and refresh() is mutually exclusive so a round can never render twice',
      ],
      [
        '**登记 DSH 0.1.7-rc.2 为实测适配版本**：27 个触点比对零缺失、隔离沙盒五件全绿，适配上界随之上推',
        '**Registered DSH 0.1.7-rc.2 as tested-supported**: all 27 integration seams survive the upgrade and five sandbox suites pass; the support ceiling moves up accordingly',
      ],
      [
        '**作用域重启新增「绝不自杀」守卫**：受管进程表若指向当前进程自身则一律跳过，哪怕它的命令行里带着 DSH 路径',
        '**Scoped restarts can no longer kill the plugin itself**: an entry pointing at the current process is always skipped, even when its command line contains a DSH path',
      ],
    ],
  },

  {
    version: '2.8.3',
    items: [
      [
        '**登记 DSH 0.1.7-rc.1 为实测适配版本**（适配上界随之上推），并写明登记规矩：只登记真跑过的版本，发现真破坏先修再登记',
        '**Registered DSH 0.1.7-rc.1 as tested-supported** (support ceiling raised accordingly), with the rule written down: only versions actually exercised get registered, and real breakage is fixed before registering',
      ],
      [
        '**移除设置页「填充写入方式」下拉**：官方接口可用即自动使用、不可用静默退回 DOM，用户不需要替我们做版本兼容判断',
        '**Removed the "draft write method" dropdown from settings**: the official interface is used when available and silently falls back to the DOM path otherwise, so no compatibility judgement is pushed onto you',
      ],
    ],
  },
  {
    version: '2.8.2',
    items: [
      [
        '**修复面板看不到聊天记录（连接一直在重试）**：2.8.1 重写凭据判据时漏了 WebSocket 这种地址形态，会话主通道因此拿不到凭据、握手被拒后无限重连——面板能打开，但历史与会话数据都出不来；现按「地址归一化后是否本机服务」判定，WebSocket 与 EventSource 一并覆盖',
        '**Fixed the panel showing no chat history (connection stuck retrying)**: the 2.8.1 rule rewrite missed the WebSocket address shape, so the session channel lost its credential, was refused at the handshake and retried forever — the panel opened but neither history nor session data appeared; the rule now normalises the address before judging "is this the local service" and covers WebSocket and EventSource alike',
      ],
    ],
  },
  {
    version: '2.8.1',
    items: [
      [
        '**修复面板内一批请求全部 401**：DSH 0.1.7 改换了请求地址的构造形式，桥接的凭据补挂判据漏掉了这类调用——设置页、账号凭据、模式选择、模型目录、Cordis 面板乃至发消息都拿不到凭据而 401；现按「是否发给本机 DSH 服务」判定，同类调用不会再漏挂',
        '**Fixed a whole class of in-panel requests returning 401**: DSH 0.1.7 changed how request URLs are built, and the bridge\'s credential-attaching rule missed that shape — the settings page, account credentials, mode picker, model catalogue, Cordis panel and even sending a message all went unauthenticated and answered 401; the rule now keys on "is this addressed to the local DSH service", so that class cannot be missed again',
      ],
      [
        '**顺带收紧凭据的发放范围**：只有发给本机 DSH 服务的请求才会带上凭据，发往外部地址的请求一律不带（此前按地址字面量判断，边界不严谨）',
        '**Credential scope tightened along the way**: only requests addressed to the local DSH service carry the credential; requests to external addresses never do (the previous literal-match rule had sloppy boundaries)',
      ],
    ],
  },
  {
    version: '2.8.0',
    items: [
      [
        '**框选文字不再需要先点进聊天框**：填充优先走 DSH 官方的模型层写入（`setDraft`），该写入不要求输入框获得焦点——在笔记里框选，隐式行立刻出现在聊天框，键盘焦点始终留在 Obsidian',
        '**Selecting text no longer needs a click into the chat box first**: fills now prefer DSH\'s official model-layer write (`setDraft`), which does not require the composer to hold focus — select text in the note and the implicit line shows up at once, with the keyboard focus staying in Obsidian',
      ],
      [
        '**该能力默认开启并自动就位**：写入方式为默认值时桥接以裸包名安装（官方装载器认得客户端半的唯一形态）；链接建不出来或官方接口不可达时自动退回原路径模式，行为与旧版一致，不会静默半装',
        '**Enabled by default and self-installing**: with the default write mode the bridge installs as a named package (the only shape whose client half the official loader picks up); if the link cannot be created or the official API is unreachable it falls back to the previous path mode with identical behaviour — never a silent half-install',
      ],
      [
        '**新增写入方式设置项与建置期探针**：设置页可在「官方接口优先 / 仅 DOM 定向替换」之间切换；新增 `npm run verify:package`，在真磁盘上核对包形态的 8 项落地条件（含链接位被占时退回路径的负向用例）',
        '**New write-mode setting and a build-time probe**: the settings page can switch between "official API first" and "DOM targeted replace only"; the new `npm run verify:package` checks the eight on-disk conditions of the package shape, including the negative case where an occupied link falls back to the path mode',
      ],
    ],
  },
  {
    version: '2.7.1',
    items: [
      [
        '**修复 DSH 0.1.7 下桥接注入被硬拒**：会话格式 v4 退役了通用 `kind:\'plugin\'` 源包裹层，改要求 source.kind 是生产者自己的名字；注入的隐式编辑指令改用 `plugin:dsh-obsidian-bridge`，报错 `format v4 message requires a producer-owned source kind` 不再出现',
        '**Fixed bridge injections being hard-rejected on DSH 0.1.7**: session format v4 retired the generic `kind:\'plugin\'` source wrapper and now requires source.kind to be the producer\'s own name; injected edit instructions use `plugin:dsh-obsidian-bridge`, so the `format v4 message requires a producer-owned source kind` error is gone',
      ],
      [
        '**顺带修复注入窗口去重**：v4 迁移会删掉旧消息的 `plugin` 字段，而原去重只认它；现同时认新 kind 与迁移前的旧形态，跨迁移边界不会重复注入',
        '**Fixed injection window dedup along the way**: the v4 migration drops the legacy `plugin` field that dedup relied on; it now recognises both the new kind and the pre-migration shape, so injections are not duplicated across the migration boundary',
      ],
      [
        '**新增建置期探针 `npm run verify:source-kind`**：把插件实际发出的 source 形态喂给本机已装 DSH 的会话准入函数，新形态被拒或旧形态没被拒都直接报错退出',
        '**New build-time probe `npm run verify:source-kind`**: feeds the source shapes the plugin actually emits into the installed DSH session admission, failing loudly if the new shape is rejected or the legacy one is not',
      ],
    ],
  },
  {
    version: '2.7.0',
    items: [
      [
        '**适配 DSH 0.1.7 的会话格式 v4**：跨版本旧会话改为「只报告不改写」，并说明由 DSH 打开时自行迁移（旧版上该按钮会永远修不动）',
        '**Adapted to DSH 0.1.7 session format v4**: older cross-version sessions are now report-only (never rewritten), with an explicit note that DSH migrates them on open — previously the repair could never converge',
      ],
      [
        '**适配自检新增能力差异提示**：0.1.7+ 会明确告知「会话修复能力受限」，不再只说"新于实测范围"',
        '**Compatibility check now reports capability differences**: on 0.1.7+ it states that session repair is limited, instead of only "newer than tested range"',
      ],
      [
        '**桥接支持裸包名安装（实验，默认关闭）**：补齐客户端半装载所需的包形态（exports/dsh.client + node_modules 链接），链接建不出来时自动退回原路径模式',
        '**Bridge can install as a named package (experimental, off by default)**: ships the packaging a DSH client half needs (exports/dsh.client plus a node_modules link), and falls back to the current path entry automatically',
      ],
    ],
  },
  {
    version: '2.6.1',
    items: [
      [
        '**修复面板内上传附件仍然失败**：上一版补丁的命中条件读 `worker.name`，而 Chromium 里它读回 `null`（具名只用于 DevTools 标签）⇒ 补丁从未执行。现改为在**构造期**捕获 Worker 名并注入 Bearer 凭据，另加「消息形态本身就是上传请求」作第二道条件；百分比进度保留',
        '**Fixed in-panel attachment uploads still failing**: the previous patch matched on `worker.name`, which Chromium reports as `null` (the name only labels the worker in DevTools), so the patch never ran. The name is now captured at construction time and a Bearer credential is injected, with a second "this message is an upload" condition as backup; percentage progress kept',
      ],
      [
        '**新增上传链路沙盒回归**：`npm run verify:upload`（起隔离实例，在真实浏览器里核对补丁在位、凭据已注入、其他 Worker 不被改动）',
        '**New sandbox regression for the upload path**: `npm run verify:upload` boots an isolated instance and checks in a real browser that the patch is in place, credentials get injected, and other workers are untouched',
      ],
    ],
  },
  {
    version: '2.6.0',
    items: [
      [
        '新增 **DSH Profile 设置项**：面板可绑定独立 profile（自动代建、桥接装入该档、改用 `dsh --profile` 形态、独立端口），与桌面版等实例共存；会话存储本机共享',
        'New **DSH profile setting**: the panel can bind its own profile (auto-created, bridge installed into it, launched as `dsh --profile` on its own port) and coexist with other instances; session storage is shared machine-wide',
      ],
      [
        '**修复面板内拖拽/按钮上传附件失败（401）**；系统浏览器行为不变',
        '**Fixed in-panel attachment uploads failing with 401**; system browser behaviour unchanged',
      ],
      [
        '**端口与进程安全**：「重启服务」只终止插件自己拉起的实例，外部 DSH 占用只提示不抢；老用户首次点重启会弹确认框',
        '**Port and process safety**: restarting only stops instances the plugin launched; a foreign DSH holding the port is reported, never killed; existing users get a confirmation dialog on the first restart',
      ],
      [
        '**只认官方 DSH 包**：本机版本只从官方包清单读取，第三方同名社区包（`@x1a0f3n9/dsh-*`，与官方共用 0.1.5-rc.x 号段）不再被当成本体；「升级前结束全部 DSH」的进程范围也按官方身份收窄',
        '**Only the official DSH package counts**: the local version comes from the official package manifest, so third-party same-named packages (`@x1a0f3n9/dsh-*`, which share the official 0.1.5-rc.x number space) are no longer mistaken for it; the pre-upgrade "stop all DSH" scope is narrowed to official identities too',
      ],
      [
        '**启动时适配自检**：核对本机 DSH 版本是否落在实测区间 `0.1.5-rc.1 ~ 0.1.6-alpha.1`、桥接是否真的在页面生效；异常弹窗并给处置按钮，同种问题 24 小时内只提醒一次',
        '**Startup compatibility check**: verifies the local DSH version against the verified range `0.1.5-rc.1 ~ 0.1.6-alpha.1` and whether the bridge is live in the served page; issues open a dialog with fix actions, at most once a day',
      ],
      [
        '**重开自动更新并新增更新通道**：仅正式版 / 跟随主推（默认，含 rc、beta）/ 含 alpha；启动后按通道检查（默认 24 小时一次），只弹确认框绝不静默安装',
        '**Auto-updates restored, with an update channel**: stable only / follow the pushed version (default; rc & beta) / include alpha; checked after startup (24h by default) and always asking before installing',
      ],
      [
        '**Profile 改为下拉选择 + 新建 + 切换确认**，并拦下 DSH 内置档名（`acp` / `headless` / `sdk` / `sdk-minimal`）',
        '**Profile is now picked from a dropdown** with create-and-switch confirmation; built-in DSH names (`acp` / `headless` / `sdk` / `sdk-minimal`) are rejected',
      ],
      [
        '**设置页重排**：高级区分四组（服务运行 / DSH Profile / 更新与安装源 / 适配自检）；「插件信息」新增「DSH版本适配说明」弹窗',
        '**Settings regrouped**: the advanced area splits into Service runtime / DSH profile / Updates & install sources / Compatibility, and the plugin info row links to a DSH compatibility explanation',
      ],
    ],
  },
  {
    version: '2.5.3',
    items: [
      [
        '注入隐式行改为**只改那一小段**（不再清空重写整个聊天框）：① 框里已有隐式行 → 只把该行原地替换成新行（1 次写入，**不再出现"输入框瞬间为空"的闪烁**）；② 取消框选 → 只删该行；③ 首次注入 → 光标移到最前插入新行再补一个段落分隔，你已输入的文字始终留在下面不动。硬判据是「隐式行条数正确 **且** 行以外的内容与注入前逐字一致」——你的文字全程不经插件之手，一旦这个不变量被破坏（写入期间你又输入了字、行被复制成两条、编辑器做了别的事）就整体退回旧路径，绝不静默留下错乱内容。另修**焦点被抢**（三项叠加）：①**焦点不在聊天框时一律不写**——写入本身要求输入框获得焦点，因此焦点在笔记侧时插件只记下待写入内容，等你点进聊天框（焦点进入输入框）那一刻再补上，从结构上不再抢焦点；②在"你正在笔记里打字"（距最近一次按键 300ms 内）时不触发自动填充；③页面侧在焦点本来就在 Obsidian 时主动把窗口焦点交还父页，写入窗口也从约 600ms 缩短到约 90ms',
        "The implicit line is now written **in place** instead of clearing and rewriting the whole chat box: (1) when the line is already there, only that line is replaced (a single write, so the composer no longer flashes empty); (2) cancelling a selection removes only that line; (3) on first injection the caret goes to the very top, the line is inserted and a paragraph break is added, so whatever you had typed stays below untouched. The hard acceptance check is \"exactly one implicit line **and** everything except that line byte-identical to before\" — your text never passes through the plugin, and if that invariant breaks (you typed during the write, the line got duplicated, the editor did something else) the whole thing falls back to the old path rather than silently leaving a mess. Also fixes **focus stealing** (three layers): (1) **nothing is written while the chat box is not focused** — writing inherently requires the composer to take focus, so while focus is in your note the plugin only remembers the line and inserts it the moment you click into the chat box, which removes focus stealing structurally; (2) no auto-fill while you are typing in a note (within 300 ms of your last keystroke); (3) the page hands window focus back to the host when focus was in Obsidian, and the write window shrank from roughly 600 ms to about 90 ms",
      ],
    ],
  },
  {
    version: '2.5.2',
    items: [
      [
        '修复长会话下「注入隐式行后，一在聊天框打字就持续闪烁；用快捷键输入偶发多次复制」：① **幂等短路**——填充前先比对目标文本与输入框当前内容，一致就一个字都不改（长会话下父页选区事件会高频重发同一份草稿，旧版每次都执行"全选→删除→重写"，闪烁与重复都来自这里）；② **焦点在面板内时不再自动注入**——焦点进入 iframe 会让父文档选区被清空并触发选区事件，旧版据此反复下发"清除/重填"草稿；③ **ACK 不再无条件抢焦点**——填充前焦点若已在 DSH 输入框内，插件不再把焦点夺回 Obsidian 编辑器（旧版会让打字落点错乱）；④ 相同草稿不重复下发，并新增**填充遥测**：每 3 秒把 `total/same/wrote/composerFocus` 汇总一行写入 `dsh-panel-diag.log`，便于定位这类只在长会话出现的时序问题',
        'Fixes "after injecting the implicit line, the chat box flickers continuously while typing, and shortcut input sometimes duplicates text" in long sessions: (1) **idempotent short-circuit** — the target text is compared with the composer content before filling, and nothing is written when they already match (in long sessions the host document re-sends the same draft at high frequency, and the old version ran a full "select all → delete → rewrite" every time, which is exactly where the flicker and duplication came from); (2) **no auto-injection while the panel has focus** — focusing the iframe clears the parent document selection and fires selection events, which the old version turned into repeated clear/refill drafts; (3) **the ACK no longer steals focus unconditionally** — if the DSH composer already had focus before the fill, the plugin no longer yanks focus back to the Obsidian editor (which used to misroute keystrokes); (4) identical drafts are no longer re-sent, and **fill telemetry** was added: every 3 seconds one line with `total/same/wrote/composerFocus` goes into `dsh-panel-diag.log` so timing problems that only appear in long sessions can be pinpointed',
      ],
    ],
  },
  {
    version: '2.5.1',
    items: [
      [
        '修复 v2.5.0 引入的回归「重新框选或取消框选，隐式行不自动变更」：v2.5.0 用**事件计数**判断"用户是否中途改了输入框"（数 `keydown`/`beforeinput`/`paste`/`drop`），但受控编辑器（Lexical）在获取焦点、选区变化、以及它自己处理写入回响时也会派发同类事件，被当成"用户输入" → 填充在写入前就整体放弃 → 输入框里的隐式行停在上一次的内容不再更新。现改为**按内容比对**判定：只有出现「既不属于本次目标文本、也不是本次写入前原内容」的文本才算用户插了进来（共享源串 `INTRUDED_SOURCE`，行为级测试覆盖分阶段中间态、清空失败、用户新输入、取消框选四类场景）；同时恢复"整串替换"收尾兜底——清空失败或插入被拒时再整串写一次（旧版此处直接放弃，也会表现为"不更新"），该兜底受内容比对守卫保护，不会像早期版本那样回写旧快照',
        'Fixes a v2.5.0 regression: "re-selecting or cancelling a selection no longer updates the implicit line". v2.5.0 detected "did the user edit the composer meanwhile?" by **counting events** (`keydown`/`beforeinput`/`paste`/`drop`), but a controlled editor (Lexical) also dispatches such events when it receives focus, when the selection changes and while it processes the echo of a programmatic write — those were misread as user input, so the fill aborted before writing and the implicit line stayed at its previous content. The check is now **content-based**: only text that is neither part of the intended target string nor the composer\'s content before this write counts as the user having typed (shared source string `INTRUDED_SOURCE`, with behavioural tests covering staged intermediate states, a failed clear, fresh user input and cancel-selection). The final whole-string replace fallback is restored as well — when the clear fails or the insert is rejected it writes the merged text once more (the old version simply gave up, which also showed up as "not updating"); that fallback is protected by the content check, so it can no longer write back a stale snapshot the way earlier versions did',
      ],
    ],
  },
  {
    version: '2.5.0',
    items: [
      [
        '对话里的 `[[wikilink]]` 现在可直接点击打开：消息渲染时把 `[[笔记名]]` / `[[路径/笔记名|别名]]` 注解成 Obsidian 内链样式（自动跳过代码块、行内代码与输入框），点击后在 Obsidian 中打开对应笔记；解析交给 Obsidian 自己完成（支持省略 `.md` 与 `#标题` 锚点），找不到时明确提示「未找到笔记」。顺带修复：消息里的路径点击旧逻辑是"先拦截再判断"，遇到 `[[路径|别名]]` 这类文本会把点击吞掉（现在解析成功才拦截）。另新增**每会话一次**的「双链约定」指令，引导模型引用库内笔记时使用 `[[wikilink]]` 而非裸路径',
        'Conversation `[[wikilinks]]` are now clickable: message rendering annotates `[[note]]` / `[[path/note|alias]]` with Obsidian internal-link styling (skipping code blocks, inline code and the composer), and clicking opens the note in Obsidian. Resolution is delegated to Obsidian itself (supports omitted `.md` and `#heading` anchors), and a missing target now reports "note not found". Also fixed: the path-click handler used to intercept before resolving, swallowing clicks on text like `[[path|alias]]` (it now only intercepts when resolution succeeds). A once-per-session "wikilink convention" instruction also nudges the model to reference vault notes with `[[wikilinks]]` instead of bare paths',
      ],
      [
        '修复「框选后按 Backspace / Ctrl+Z 等编辑键，隐式桥接出问题」（快捷键不生效、隐式行被复制多次、DSH 输入框出现怪文字）：① 桥接填充只在与 DSH 输入框的写入瞬间持有焦点，写完立即把焦点还给注入前的元素（旧版从注入到结束约 200–600ms 一直占着焦点，编辑键全打到 DSH 而非 Obsidian）；② 新增**代际守卫**——填充期间用户在输入框里按键、粘贴或输入（`keydown`/`beforeinput`/`paste`/`drop`，自身写入不计数），本次填充整体放弃，不再回写陈旧内容；③ 删除用 `textContent` 整串覆盖输入框的兜底（它会写入注入开始时的旧快照，正是「怪文字」来源），最后兜底仅在输入框确实为空且用户未动过时才执行；④ 编辑键（`Ctrl+Z/Y/A/C/X/V`、Backspace、Delete、Enter、Tab、Esc、方向键、Home/End/PageUp/PageDown）不再被快捷键透传 `preventDefault` 后转发给 Obsidian——它们留在 DSH 内部，DSH 自己的撤销/选择/删除恢复可用（`Ctrl+O/P/,` 等 Obsidian 全局快捷键仍照常透传），并对「请求快捷键配置」消息加 5 秒节流',
        'Fixed "editing keys (Backspace, Ctrl+Z, ...) misbehave after a box selection" (shortcuts not taking effect, the implicit bridge line duplicated several times, stray text appearing in the DSH composer): (1) the bridge now holds focus on the DSH composer only for the instant of each write and immediately hands focus back to the previously focused element — the old version held focus for the whole 200-600 ms fill, so every editing key landed in DSH instead of Obsidian; (2) a new **generation guard** aborts the whole fill if the user types, pastes or otherwise inputs into the composer meanwhile (`keydown`/`beforeinput`/`paste`/`drop`, with the bridge\'s own writes excluded), so stale content is never written back; (3) the `textContent` whole-string overwrite fallback was removed — it wrote the snapshot taken at fill start, the very source of the "stray text"; the last-resort write now runs only when the composer is verifiably empty and untouched; (4) editing keys (`Ctrl+Z/Y/A/C/X/V`, Backspace, Delete, Enter, Tab, Esc, arrows, Home/End/PageUp/PageDown) are no longer `preventDefault`-ed and forwarded to Obsidian by the shortcut passthrough — they stay inside DSH so its own undo/selection/deletion works again (Obsidian global hotkeys such as `Ctrl+O/P/,` still pass through), and the "request shortcut config" message is throttled to 5 s',
      ],
    ],
  },
  {
    version: '2.4.4',
    items: [
      [
        '修复「多次框选笔记注入 → DSH 崩溃」：桥接原先在**每一步** pre-step 都往会话追加一条注入消息，去重只扫当前消息窗口——上下文一旦压缩（真机实测 `compaction/prune` 48 次）把那条消息裁出窗口，就会每步再注入一条，形成自增强循环（真机后果：单会话 11.8MB、`user/message` 564 条、面板 DOM 279 万字 → DSH 崩溃）。现改为 DSH 原生**一次性投递**（`agent.inbox.prepend(\'next-step\')`，消费即消失，不再落成每步一条持久消息）+ **三层去重**（inbox 待投递签名比对 / `agent.session.surface` 比对 / 本地台账 `inject-ledger.json`：同一选区 10 分钟内只注入一次，**不依赖会话窗口**，压缩裁剪也击不穿）+ **单会话 20 次熔断**（超限停止注入、留 `storm` 标记并在插件加载时提示一次；`inject-log.jsonl` 记录每次判定便于自证）',
        'Fixed "DSH crashes after injecting many box selections": the bridge used to append a fresh injected message on **every** pre-step, de-duplicating only against the current message window — once context compaction (48 `compaction/prune` events on the real machine) dropped that message out of the window, it injected again on every step, a self-reinforcing loop (a single session grew to 11.8MB / 564 user messages / a 2.79M-character panel DOM → DSH crashed). It now uses DSH\'s native **one-shot delivery** (`agent.inbox.prepend(\'next-step\')`, consumed and gone, no per-step persisted message) plus **three-layer de-duplication** (pending inbox signature / `agent.session.surface` / a local ledger `inject-ledger.json` that injects a given selection only once per 10 minutes, **independent of the message window**, so compaction cannot defeat it) and a **20-per-session circuit breaker** (stops injecting, records a `storm` flag surfaced once at plugin load, and logs every decision to `inject-log.jsonl`)',
      ],
    ],
  },
  {
    version: '2.4.3',
    items: [
      [
        '桥接填充恢复为 2.4.0 的实现（全局剔除旧隐式行 + 先清空再写入 + 有正文时用原生段落造真换行 + 免闪蓝），并**移除插件侧的失败重试**（它会把重复放大成"多轮重复显示"）；白屏修复改为**自动化手动刷新**（首次打开 4s 内桥接未就绪则自动整视图重渲染一次，最多 2 次）。另修「设置里重启服务后 DSH 白屏、刷新报错、要再重启一次才正常」：根因是 `taskkill` 返回 ≠ 进程已退出，紧随其后的在线探测把"正在死去的旧进程"误判为已就绪、于是不拉起新服务；现在结束后会**轮询等待进程真正退出**并**等待端口真正释放**再启动',
        'Bridge filling is back to the 2.4.0 implementation (global removal of old implicit lines + clear-then-write + a native paragraph break when user text exists + no selection flash), with the **plugin-side retry removed** (it amplified duplication into repeated lines). The blank-panel fix now **automates the manual refresh** (one full view re-render if the bridge is not ready within 4s of first open, at most twice). Also fixed "restarting the service in settings leaves the panel blank, a refresh errors, and only a second restart works": `taskkill` returning does not mean the process has exited, so the readiness probe saw the dying process as healthy and never started a new one; shutdown now **polls until the processes really exit** and **waits for the port to be released** before starting',
      ],
    ],
  },
  {
    version: '2.4.2',
    items: [
      [
        '修复商店审核报错 obsidianmd/no-static-styles-assignment：iframe 重绘轻推改为切换 CSS 类（不再直接写内联样式），并把该规则加入本地发布门禁防复发',
        'Fixed the store review error obsidianmd/no-static-styles-assignment: the iframe repaint nudge now toggles a CSS class instead of writing inline styles, and the rule is now enforced by the local release gate',
      ],
    ],
  },
  {
    version: '2.4.1',
    items: [
      [
        '修复「首次打开面板、DSH 加载完成后白屏，需手动刷新一次才显示」：视图刚打开时容器常常还是 0 尺寸/未布局，文档虽加载完成也不会绘制；现改为容器尺寸就绪后自动重载一次，并在 iframe 加载完成、由隐藏转可见时做一次像素级重绘轻推（不打断已就绪的面板）',
        'Fixed the blank panel on first open (DSH finished loading but nothing painted until a manual refresh): the container is often still zero-sized when the view opens, so the loaded document never paints. The frame now reloads once the container has real size, and a pixel-level repaint nudge runs after load and when the view becomes visible again (without disturbing an already-ready panel)',
      ],
    ],
  },
  {
    version: '2.4.0',
    items: [
      [
        '适配 DSH 0.1.5 系并放开版本钉住：一键配置/卸载重装安装官方最新版（0.1.5 已实测适配），仅 0.1.2–0.1.4 保留红字劝退；已装 CLI 落在不兼容区间时自动升级',
        'DSH 0.1.5 support and unpinned installs: one-click configure and clean reinstall now install the official latest (0.1.5 verified); only 0.1.2–0.1.4 keep the red warning, and an installed CLI in that range is upgraded automatically',
      ],
      [
        '修复新版 DSH 每次请求报「DeepSeek request extension preparation failed」：桥接改为独立插件包（自带 package.json 与版本号），不再被当成 profile 的松散模块',
        'Fixed the per-request "DeepSeek request extension preparation failed" error on newer DSH: the bridge now ships as its own plugin package (own package.json/version) instead of a loose module owned by the profile manifest',
      ],
      [
        '修复升级新版后历史会话不可见：桥接编辑指令改用 DSH 规范消息形态（source.form=notice + summary），旧布局自动迁移并保留 .bak-local',
        'Fixed missing chat history after upgrading DSH: bridge edit instructions now use DSH\'s canonical message shape (source.form=notice + summary); the old bridge layout is migrated automatically with a .bak-local backup',
      ],
      [
        '更新流程加固：更新/重装前结束所有 DSH 进程（含其它实例，弹窗红字预告）；升级前自动备份会话目录（失败即中止）；升级后只读预检并在发现不可读会话时直接打开修复入口；升级后按新认证凭证自动重载面板（修复「dsh web authentication required」）',
        'Hardened upgrade flow: all DSH processes are terminated before updating/reinstalling (disclosed in the modal), sessions are backed up first (aborting on failure), a read-only post-upgrade check opens the repair entry point when unreadable sessions are found, and the panel reloads with the new auth credential (fixes "dsh web authentication required")',
      ],
      [
        '新增「会话格式修复」（设置页/升级后预检入口）：修复 DSH 版本漂移导致的旧会话不可读（sourceEventSeqs 形态、插件写入的非法 source.form、子会话 descriptor 版本、注入消息缺 id/role 导致「lacks an identified message」崩溃）；先备份原文件、改完用 DSH 自带迁移链复验、通过才落盘，全程只读预检 + 显式点击才改写',
        'New "Session format repair" (settings page / post-upgrade entry): fixes old sessions made unreadable by DSH version drift (sourceEventSeqs shape, invalid plugin-written source.form, subagent descriptor version, injected messages missing id/role that crash with "lacks an identified message"). Each file is backed up first, validated with DSH\'s own migration chain, and only then written — scanning is read-only and nothing is rewritten without an explicit click',
      ],
      [
        '修复 0.1.5 下两类残留问题：① 面板内文件上传进度与侧栏文档预览走 XMLHttpRequest，旧版只给 fetch/WebSocket 补凭证 → 这些请求 401 并触发「authentication required」；现补齐 XHR/EventSource，并让启动凭证每次重读、token 一变立即重载面板（重载预算 2→5 轮）② DSH 输入框已有文字时隐式行不出现——受控编辑器回滚了填充，而旧逻辑只看 execCommand 返回值、自动注入又不看回执；现改为「校验 + 多策略降级」填充，回执带结果，自动注入失败会重试一次并提示',
        'Fixed two residual issues on DSH 0.1.5: (1) in-panel file-upload progress and sidebar document preview use XMLHttpRequest while only fetch/WebSocket carried credentials, so those requests 401ed and surfaced "authentication required" — XHR/EventSource are now patched too, the launch credential is re-read on every use, and the panel reloads the moment the token changes (reload budget 2 → 5 rounds); (2) the implicit line stopped appearing when the DSH composer already had text — the controlled editor rolled the fill back while the old logic trusted execCommand\'s return value and auto-inject ignored the ack — filling is now verified with a multi-strategy fallback, the ack reports the result, and auto-inject retries once before warning',
      ],
    ],
  },
  {
    version: '2.3.3',
    items: [
      [
        '更新检查恢复适配警告：新版 DSH（0.1.2 起）因浏览器会话认证与插件不适配（内嵌面板聊天记录无法显示、输入框不可用），已上报 DSH 官方团队，待适配后插件将同步更新；「一键配置」与「卸载并重装」均固定安装已验证适配版（0.1.1-rc.2）',
        'Update check warns again that new DSH (0.1.2+) is incompatible due to browser-session authentication (the embedded panel cannot show chat history and the composer is unusable); the issue has been reported to the DSH team and the plugin will follow once supported. One-click configure and clean reinstall both install the verified compatible DSH (0.1.1-rc.2)',
      ],
      [
        '更新日志支持删除线标记（本弹窗中 v2.3.1 的"新版兼容"说明已按实测结果作废划除）',
        'Changelog entries can now be struck through (v2.3.1\'s "new DSH compatibility" note is voided here based on real-world testing)',
      ],
    ],
  },
  {
    version: '2.3.1',
    items: [
      [
        '~~DSH 0.1.2/0.1.3 兼容：框选发送改走 API 直发通道（端点形态自适应 + 自动会话认证），不再依赖面板内嵌；输入框支持 contentEditable；冷启动自动重载；面板被认证拦截时显示引导卡，可一键在浏览器打开（自动携带认证链接）~~（实测新版 DSH 仍与插件不适配：内嵌面板聊天记录与输入异常，该说明作废，详见 v2.3.3）',
        '~~DSH 0.1.2/0.1.3 compatibility: sending selections now uses the direct API channel (endpoint-style autodetection + automatic session auth) independent of the embedded panel; contentEditable composer support; cold-start auto-reload; when the panel is blocked by browser-session auth a guidance card offers one-click "Open DSH in browser" with the auth link~~ (voided: real-world testing shows new DSH versions remain incompatible with the plugin — embedded panel chat history and composer are broken; see v2.3.3)',
      ],
      [
        '本地手改的桥接文件在插件覆盖前自动备份（.bak-local）',
        'Locally modified bridge files are now backed up (.bak-local) before the plugin overwrites them',
      ],
    ],
  },
  {
    version: '2.3.0',
    items: [
      [
        'DSH 0.1.2 浏览器会话认证缓解：一键配置钉住适配版 0.1.1-rc.2；更新检查对未适配版本红字劝退（取消自动检查）；认证类启动失败弹窗如实说明，「在浏览器打开 DSH」自动携带认证链接（浏览器中完整可用，插件辅助功能不生效）',
        'Mitigations for DSH 0.1.2 browser-session auth: one-click configure pins the verified version 0.1.1-rc.2; update check shows a red incompatibility warning (auto-check removed); auth-class boot failures get an honest modal, and "Open DSH in browser" now carries the authentication link (full DSH in the browser; plugin helpers do not apply there)',
      ],
    ],
  },
  {
    version: '2.2.2',
    items: [
      [
        '商店审核告警清理第二轮：复制兜底改用 Electron 剪贴板（弃用 API）、定时器/类型合规重写（无功能变化）',
        'Second round of store-review cleanup: clipboard fallback switched to the Electron API (deprecated API removed); timers and types rewritten for compliance (no behavior change)',
      ],
    ],
  },
  {
    version: '2.2.1',
    items: [
      [
        '清理商店审核告警：定时器/类型/样式/设置页元素创建等 24 项合规性修复（无功能变化）',
        'Cleaned up store review warnings: 24 compliance fixes for timers, types, styles and settings elements (no behavior change)',
      ],
    ],
  },
  {
    version: '2.2.0',
    items: [
      [
        'AED 增强：进入安全模式前自动检查插件健康，异常插件临时禁用（退出时自动恢复），坏插件不再让安全模式打不开；完成后校验启动，异常可一键修复',
        'AED enhanced: checks plugin health before entering safe mode; broken plugins are temporarily disabled (auto-restored on exit), so safe mode boots even with broken plugins; verifies boot afterwards and offers one-click fixes',
      ],
      [
        '新增「卸载并重装 DSH（保留聊天记录）」：红色按钮 + 强确认；自动备份聊天记录/凭据/设置/技能后卸载重装',
        'New "Uninstall & reinstall DSH (keep chat history)": red button + strong confirmation; backs up chat/credentials/settings/skills before uninstalling and reinstalling',
      ],
    ],
  },
  {
    version: '2.1.1',
    items: [
      [
        '一键配置 DSH 默认改用全局 CLI 稳定版启动（dsh web --port {port} --no-open）：不再默认运行仓库 master 上的预发布（alpha.3 新增浏览器会话认证，隐藏控制台下无法取得 token URL 会 401）；仅当全局 CLI 安装失败时才回退仓库形态',
        'One-click configure now defaults to the stable global CLI (dsh web --port {port} --no-open) instead of the repo master (a prerelease): alpha.3 added browser-session authentication whose printed token URL is unreachable under the hidden console, causing a 401; the repo form is only used as a fallback when the global CLI install fails',
      ],
    ],
  },
  {
    version: '2.1.0',
    items: [
      [
        'AED 增强：抢救/退出安全模式完成后自动校验 DSH 启动健康（页面启动引导注入 + 客户端模块 bootstrap face）；发现异常弹窗说明错误类型、判断与建议动作，可执行一次性修复（重建桥接补丁 + 清理残留禁用块 + 重启复验）；同类错误不循环弹窗，提示改用其他 harness（dsh-fix doctor/bisect 或重装）；安全模式不再误禁客户端模块（client-modules 纳入核心 bundle，修复 AED 后报「client.js did not export the bootstrap module face」的根因之一）',
        'AED enhancement: after recovery/exit-safe-mode completes, the plugin verifies DSH boot health (page boot injection + client-modules bootstrap face); on failure a modal shows the error type, assessment and a suggested action with a one-shot fix (rewrite bridge patch + remove stale disable blocks + restart & re-verify); no repeated modals for the same error — other harnesses are suggested instead (dsh-fix doctor/bisect or reinstall); safe mode no longer disables the client-modules bundle (moved into the core set, fixing a root cause of "client.js did not export the bootstrap module face" after AED)',
      ],
      [
        '设置页全部行控件（按钮/输入框/下拉框）强制上下居中；AED 说明更新为简介校验功能',
        'All Settings controls (buttons / inputs / dropdowns) are force-vertically-centered; the AED description now introduces the verification feature',
      ],
    ],
  },
  {
    version: '2.0.3',
    items: [
      ['桥接自愈：检测并清除 dsh-fix 安全模式残留的「禁用 dsh-obsidian-bridge」覆盖块（历史复发导致桥接静默失效、面板无法回填文字），补丁写入改原子化；恢复桥接后提示重载生效；设置页「安全模式启动」栏移除，「退出安全模式」并入「AED for DSH」栏；AED 抢救总是安装/升级 dsh-fix 到最新（幂等）', 'Bridge self-healing: detects and removes leftover dsh-fix safe-mode "disable dsh-obsidian-bridge" override blocks (a recurring silent failure), patch writes are now atomic; prompts to reload after restoring; the "Start in safe mode" row is removed and "Exit safe mode" moved into the "AED for DSH" row; AED always installs/upgrades dsh-fix to the latest (idempotent)'],
    ],
  },
  {
    version: '2.0.2',
    items: [
      ['P0 安全与稳定性修复回归：①端口操作安全——重启/更新/AED 前校验 DSH 身份（不再误杀同名端口前缀的无关进程）；②修复路径点击重定向标签跳过失效（退格字节 bug，含控制字符回归测试）；③pre-step 编辑指令带自终止句（避免会话累积重复执行）；④--no-open 探测改异步（不再冻结界面 8-20s），探测失败按「支持」处理（不再漏补导致弹浏览器）；⑤一键安装 PATH 缓存刷新（安装后不再误报依赖仍缺失）；⑥全局 CLI 更新失败自动恢复原服务；⑦设置页输入防抖（端口/命令/滑杆不再逐键重建服务）；⑧CI 增加 typecheck、check-review-lint 改真配对扫描；⑨更新失败提示细化——git 更新遇本地未提交改动时列出冲突文件并指引提交/stash', 'P0 safety & stability fixes restored: ① port-kill safety — DSH identity is verified before restart/update/AED (no longer kills unrelated prefix-matching port owners); ② fixed the label-skip regex backspace-byte bug (with control-character regression test); ③ pre-step edit instructions self-terminate (no repeated execution across turns); ④ --no-open probe is async (no more 8-20s UI freeze) and probe failure is treated as supported (no browser popup from a missing flag); ⑤ installer PATH cache refreshes after install (no more false "dependency still missing"); ⑥ failed global-CLI updates restore the previous service; ⑦ Settings inputs are debounced (no per-keystroke service rebuilds); ⑧ CI gains typecheck and a real eslint-disable pairing scan; ⑨ update-failure messaging lists conflicting files and guides commit/stash'],
    ],
  },
  {
    version: '2.0.1',
    items: [
      ['基于 1.9.9 稳定行为发布（回退 2.0.0 的全面改动，恢复稳定运行）：保留更新检查优化（alpha/beta 预发布识别、npm 通道「已是最新」说明与 GitHub 预览披露）、下拉垂直居中、重启栏位调整；移除 2.0.0 引入的不稳定改动', 'Released on the stable 1.9.9 behavior (2.0.0-wide changes rolled back for stability): keeps the update-check polish (alpha/beta treated as prereleases, npm-only "up to date" notice with GitHub prerelease disclosure), centered dropdown and reordered restart row; removes the unstable 2.0.0 changes'],
    ],
  },
  {
    version: '1.9.9',
    items: [
      ['更新检查优化：①版本判定修正——alpha/beta 识别为预发布（不再误当正式版提示）；②「已是最新」提示明确检测范围仅 npm 官方推送的全局 CLI 版本，若 GitHub 另有未发布到 npm 的预览（如 0.1.2-alpha.1）会一并告知，避免误以为漏检；③设置页「DSH 聊天框桥接到 Obsidian」下拉框垂直居中；④快捷操作区「重启 DSH 服务」移到「重连服务」下方', 'Update check improvements: ① version semantics fixed — alpha/beta are treated as prereleases (no longer mislabeled as stable); ② the "up to date" notice now states it only checks the npm-published global CLI version, and tells you when GitHub has a newer prerelease not yet published to npm (e.g. 0.1.2-alpha.1), so it never looks like a missed update; ③ the "DSH chat → Obsidian" dropdown is vertically centered in Settings; ④ "Restart DSH service" moved right below "Reconnect" in the Quick Actions section'],
    ],
  },
  {
    version: '1.9.8',
    items: [
      ['自动注入不覆盖聊天框已输入内容：隐式信息行改为在你的输入之上生成、换行后保留你已输入的文字（多次框选只保留最新隐式行；取消框选仅清除隐式行、保留你的输入）', 'Auto-inject no longer overwrites what you already typed in the chat: the implicit line is placed above your text and your input is kept after a line break (repeated selections keep only the latest line; deselecting clears only the implicit line, keeping your input)'],
    ],
  },
  {
    version: '1.9.7',
    items: [
      ['修复焦点抢占：注入隐式信息行后不再把焦点移入 DSH 聊天框——框选文字后按 Backspace 等键盘操作仍作用于 Obsidian 文档，不再误删聊天框内容', 'Fix focus stealing: filling the implicit line no longer moves focus into the DSH chat, so keyboard actions (e.g. Backspace) after selecting text still act on the Obsidian note instead of the chat box'],
      ['修复重启服务自动拉起浏览器：启动命令自动补齐 --no-open（当前 DSH 支持时），启动/重启不再弹出浏览器窗口', 'Fix browser auto-open on restart: --no-open is auto-added to the startup command (when supported by the current DSH), so starting/restarting no longer pops up the browser'],
    ],
  },
  {
    version: '1.9.6',
    items: [
      ['桥接提速与默认编辑：①编辑指令改为桥接插件 pre-step 钩子隐藏注入（不占用聊天框）：收到隐式信息行后，DSH 先读取原文，按你的要求只输出一段结果，并询问是否同意写入，同意后才用编辑工具修改文件；②填入结果以 ACK 确认（消除「已填入」假象，最长等待由 4s 降至 ~3s）；③面板已开且桥接就绪时跳过重复探测直接注入；④桥接重建失败 30s 冷却、去抖 300→150ms、打开面板副作用节流；⑤修复设置页「DSH 聊天框桥接到 Obsidian」下拉不显示默认值（旧布尔设置自动迁移：开→自动发送，关→取消）', 'Bridge speed-up & default editing: ① the edit instruction is now injected by a bridge pre-step hook (never shown in the chat UI): on receiving the implicit line, DSH reads the region, outputs only the result (one paragraph), asks whether you agree, and writes the file with the edit tool only after consent; ② fills are confirmed by ACK (removes the false "filled" notice; worst-case wait 4s→~3s); ③ hot path skips redundant probe/openView when the panel is ready; ④ reload cooldown (30s), debounce 300→150ms, openView side-effect throttling; ⑤ fixed the "DSH chat → Obsidian" dropdown showing no default value (legacy boolean setting auto-migrates: true→Auto-send, false→Off)'],
    ],
  },
  {
    version: '1.9.5',
    items: [
      ['桥接位置增强：框选文字改为自动注入隐式信息行（含精确行:列与字数，不含原文），DSH 可按「路径 + 行:列」读取文件定位并修改非整行选区；「DSH 聊天框桥接到 Obsidian」改为三选项（取消/自动发送/右键发送，默认自动发送）；删除「附带来源标签」设置项；面板未打开时不注册自动发送监听；取消框选自动清除聊天框中的隐式行', 'Bridge location enhancement: selecting text now auto-injects an implicit info line (exact line:col + word count, no original text) so DSH can read the file and locate/edit non-full-line selections; "DSH chat → Obsidian" is now a 3-option dropdown (Off/Auto-send/Right-click send, default Auto-send); removed the "Attach source tag" setting; auto-send listeners are not registered while the panel is closed; deselecting auto-clears the implicit line in the chat'],
    ],
  },
  {
    version: '1.9.4',
    items: [
      ['桥接设置完善：新增「DSH 聊天框桥接到 Obsidian」开关；桥接状态显示已加载且生效（含功能列表）；面板显示移回基础设置', 'Bridge settings improved: new "DSH chat → Obsidian" switch; bridge status shows loaded & working (with feature list); panel display moved back to Basic Setup'],
    ],
  },
  {
    version: '1.9.3',
    items: [
      ['修复错误链接', 'Fix incorrect links'],
    ],
  },
  {
    version: '1.9.2',
    items: [
      ['「检查插件更新」改为打开 Obsidian 官方商店页；设置页「一键配置 DSH」按钮垂直居中', '"Check plugin updates" now opens the official Obsidian store page; the "Configure DSH" button in Settings is vertically centered'],
    ],
  },
  {
    version: '1.9.1',
    items: [
      ['修复桥接 bug：解决发送文字到 DSH 聊天框失效、框选浮框残留、启动打点路径等问题', 'Fix bridge bugs: sending text to the DSH chat no longer fails; removed the leftover selection floating button; fixed the startup-log path issue'],
    ],
  },
  {
    version: '1.9.0',
    items: [
      ['快捷键透传：光标聚焦在 DSH 面板内时，Obsidian 全局快捷键仍可响应（自动读取你的快捷键设置）', 'Pass through shortcuts: Obsidian global shortcuts still work while focus is inside the DSH panel (auto-reads your hotkey settings)'],
      ['DSH 或插件更新后自动重写桥接，保持兼容', 'Bridge is rewritten automatically after DSH or plugin updates'],
      ['底部垫高设置：Obsidian 状态栏遮挡面板底部时，可调 0–30px 留白（默认 20）', 'Bottom padding setting: adjust 0–30px space when the Obsidian status bar covers the panel bottom (default 20)'],
      ['设置页调整：DSH 状态栏整合更新日志与检查更新；新增插件版本行', 'Settings reorganized: DSH status bar now hosts changelog + check updates; new plugin version row'],
    ],
  },
  {
    version: '1.8.7',
    items: [
      ['镜像源修复：Git for Windows 镜像按完整版本排序并回退可用目录', 'Mirror fix: Git for Windows mirror sorts by full version and falls back to available directories'],
    ],
  },
  {
    version: '1.8.6',
    items: [
      ['git-for-windows 镜像排序修复（windows.N 参与版本比较）', 'git-for-windows mirror sorting fix (windows.N now participates in version comparison)'],
    ],
  },
  {
    version: '1.8.5',
    items: [
      ['设置页「重连服务」按钮文案改为「刷新」', 'Reconnect button renamed to "Refresh" in Settings'],
    ],
  },
]
