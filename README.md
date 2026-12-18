# DeepSeek Harness for Obsidian

<p align="center">
  <img src="https://img.shields.io/github/stars/hjxcloud-tech/dsh-harness" alt="GitHub stars">
  <a href="https://community.obsidian.md/plugins/dsh-harness">
    <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%22dsh-harness%22%5D.downloads&label=downloads&logo=obsidian&color=7C3AED" alt="Obsidian downloads">
  </a>
  <img src="https://img.shields.io/github/v/release/hjxcloud-tech/dsh-harness" alt="GitHub release">
  <img src="https://img.shields.io/github/license/hjxcloud-tech/dsh-harness" alt="License">
</p>

> **Status: released** · **Desktop only** (Windows / macOS / Linux preview) · [English](#en) · [中文](#zh)

**DeepSeek Harness in Obsidian: embedded DSH Web UI, local service control, and a two-way vault bridge.**

**在 Obsidian 里使用 DeepSeek Harness（DSH）：内嵌原生 Web UI，托管本机服务，双向桥接笔记。**

---

<a id="en"></a>

## English

DeepSeek Harness for Obsidian is a desktop plugin that embeds [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) in Obsidian, manages the local service, and connects notes to DSH through official extension points without modifying DSH source.

### Features
- **One-click setup** — installs or detects DSH, prepares a matching Node runtime, installs missing git/pnpm, and shows progress. Mirror fallbacks cover blocked official sources.
- **Service control** — silent background start, auto-start and optional detached mode, one-click restart/stop/reconnect, custom endpoints, HTTPS, and optional LAN phone access.
- **Native DSH Web UI** — the real DSH interface embedded in Obsidian with theme-following styling and 0.5×–2.0× zoom.
- **Vault-aware notes** — **Associate the current note** is **off** by default. On: the session connected to the Obsidian panel gets one line with the current note's absolute path (never the body), which may also appear during unrelated tasks in that session. Off: no standing context; the path is supplied on demand for selection sends, `@` references, or messages that explicitly say 当前笔记/当前文件 (current note/current file) — vague references may not resolve. The vault write grant is separate and enforced by the sandbox.
- **@ document recommendations** — type `@` to see the current and open notes, then type a document name. Press Space after `@` (`@ 文档名`) for names containing spaces, or continue typing names with spaces. Suggestions search all vault text notes and rank title matches ahead of path-only matches. Picking inserts a native `@"absolute path"` file mention. Only titles and paths go to the local DSH page, never note bodies. The current note stays first when the menu opens, even with auto-association off.
- **Two-way bridge** — a note selection sent to DSH carries its file path, line/column and word count, not the selected text, so DSH reads and edits the file itself. DSH file paths and artifact cards in the vault open in Obsidian. A master switch and details dialog make the bridge's scope and effects visible.
- **Backup, repair and diagnostics** — durable one-click backup, repair from a chosen backup with a safety copy first, an explicit stop for current-port or all DSH processes, and silent compatibility/startup diagnostics.
- **Profiles, updates and isolation** — per-profile bridge and port, optional isolated `DSH_HOME`, official-release update channels (stable / rc & beta / alpha), and no silent updates.

### Requirements & install
- Obsidian **desktop v1.7.2+**. Windows and macOS are supported; Linux is a preview.
- DSH verified range: **0.1.5-rc.1 – 0.3.0-rc.4**. DSH 0.3.0 requires Node `^24.22.3 || >=26.13.1`; one-click setup prepares a matching Node automatically. Versions outside the range are not promised.
- A model API key for DSH (DeepSeek by default; any OpenAI/Anthropic-compatible endpoint or a local model also works).
- Install from the community store (Settings → Community plugins → Browse → search “DeepSeek Harness”), from an existing local DSH via one-click detect & configure, or from source (`npm install && npm run build`).

**Linux preview.** Process-group control, PATH handling, and both certificate trust stores are implemented. Linux CI runs the unit suite, but real Ubuntu/Debian hardware has not been validated yet.
- Use Node matching the target DSH; one-click setup can provide a portable Node under `~/.dsh-obsidian/node`.
- One-click setup installs pnpm through npm when missing and prints the system package command for git; it never runs `sudo` for you.
- HTTPS needs both the system store and the NSS user database; the success dialog prints both commands. Use `~/.local` as the npm prefix if global installs return `EACCES`.

### Key settings
| Setting | Default | Description |
|---------|---------|-------------|
| Interface language | Follow Obsidian | Chinese / English; other system languages fall back to English |
| Service address | 127.0.0.1 | Host to connect to; must match `dsh web --host`. A non-loopback address exposes DSH to your LAN — use HTTPS and trusted networks only |
| Service port | 3080 | Port for the embedded DSH Web UI |
| Service protocol | http | `http` or `https`; HTTPS needs the certificate and private-key paths below |
| HTTPS certificate / private key / CA paths | empty | PEM file paths (not contents). Certificate and key become `--tls-cert` / `--tls-key`; the optional CA path is only for the plugin's own check. Fill the CA path when leaf and issuer are separate files |
| DSH profile | web | Existing profile or a new name (asks first). Built-in acp / headless / sdk / sdk-minimal profiles cannot be created |
| DSH data directory (DSH_HOME) | empty (`~/.dsh`) | Set a directory such as `~/.dsh-obsidian` to isolate sessions, storages, profiles and installed plugins. Switching profile alone does not isolate data; switching restarts the service and never deletes the old directory |
| Auto-start / detached process | on / on | Start DSH when the panel opens; keep it running after Obsidian exits. Both apply immediately. With detached off, DSH exits cleanly when Obsidian exits |
| Startup timeout | 300s | Maximum wait for the port after start/restart (60–600s) |
| Startup command / working directory | empty | Empty lets the plugin build the command from the endpoint above. Custom values keep your arguments; only missing `--host` / `--tls-cert` / `--tls-key` are appended. Repo mode uses the repo directory |
| DSH updates | official releases | Check at most once per 24h on the chosen channel (stable only / official releases incl. rc & beta / include alpha). Only official GitHub releases are offered; nothing installs silently |
| Bridge master switch | on | Turns the bridge off after listing the features you lose. “Rewrite” reinstalls bridge files; restart DSH afterwards |
| Two-way bridge | on / auto-send | Selection → DSH chat; DSH artifacts → Obsidian (cancel / auto-send / right-click send) |
| Auto-associate current note | off | On: the connected session keeps the current note's absolute path (never the body); may distract unrelated tasks. Off: no standing context — on-demand only for selections, `@` references, or messages explicitly naming 当前笔记/当前文件 (current note/current file); vague references may not resolve. `@` still recommends the current note first |
| Allow DSH to write this vault | on | Grants the connected DSH session a vault write root for DSH file tools only, not terminals or subprocesses. Turn off to use DSH's default permissions |
| Remote access | buttons | In the Service endpoint card: generates a local HTTPS certificate, fills the LAN address/certificate/key, writes `rootCA.pem` to the Desktop, and trusts it for the current Windows user. Reuses the current port. Keep the computer awake while a phone is connected. Reset restores 127.0.0.1 / http / empty paths and reloads the panel; certificate files and installed trust remain |
| Diagnostics | log | Last five startup timings: plugin load → service probe → service start → panel ready |

### Privacy & data use
- **Plugin layer** — no telemetry and no third-party relay. DSH runs locally over HTTP(S); outbound requests happen only when you trigger them (installation, update checks).
- **Bridge and @ layer** — the bridge is a local DSH extension stored under the selected profile, with one entry in that profile's patch file. While the panel is open, the current note's path and size (never its body) are written to a temp state file and tied to the connected session; other sessions see nothing and the state expires about 10 seconds after the panel closes or Obsidian exits. For `@`, only note titles and paths from the text-note catalog go to the local DSH page. DSH reads a file's body only when its tools need it.
- **Model layer** — prompts and any files DSH reads go to the provider you configure as required by the task. Vault index, session history and API keys stay local. Binding DSH to a non-loopback address exposes it to your LAN; use HTTPS and trusted networks.
- **Writes** — the plugin never writes note bodies. DSH file tools write to disk (subject to the vault write grant or DSH's own permissions) and Obsidian reloads the note.

### Troubleshooting
| Symptom | Fix |
|---------|-----|
| Panel won't open | Make the service address/protocol match the running `dsh web` endpoint; check the startup command and port |
| `spawn dsh ENOENT` | Restart Obsidian after installing DSH, or use one-click configure. On Linux/macOS, make sure Node and pnpm are on PATH |
| Node version error after starting or updating DSH | Run one-click install/configure; it prepares a Node matching the target DSH (see Requirements for the Node range) |
| `EADDRINUSE` / port 3080 taken | Settings → Quick actions → Restart DSH service |
| DSH can read a note but writes fail with `FS_SANDBOX_DENIED` | Turn on **Allow DSH to write this vault**, or use DSH's own approval flow |
| `@` has no Obsidian candidates | Settings → Bridge: turn the bridge on, click **Rewrite**, then restart DSH. Type `@` again if you dismissed the menu with Esc |
| Bridge status reports a link problem (occupied, broken or foreign link, permission/IO) | Settings → Bridge shows requested vs actual mode, the reason, conflicting path and any quarantine backup. Use **Repair bridge link** (asks first; moves the occupant intact into `.dsh-bridge-quarantine`, rebuilds the `node_modules` link and retries), then restart the DSH service |
| Chat history missing or a session won't open after a DSH upgrade | Quick actions → **One-click backup**, then **Repair from backup** and pick that backup |
| `dsh web authentication required` in the panel | Restart DSH service; the panel reloads with the new launch credential |
| TLS errors (`DEPTH_ZERO_SELF_SIGNED_CERT`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`) | Use the certificate PEM path; for separate leaf/CA files fill the CA path or build a fullchain. Import the root into the OS trust store for the iframe |
| Phone still distrusts the certificate | Trust `rootCA.pem` on the device; regenerating the certificate replaces the old one. Keep the computer awake while connected |
| DSH update seems stuck | npm writes ~1.1 GB of files; it can take 5–12 minutes even with a warm cache. Let it finish and verify the installed package version |

### Development
```bash
npm install            # dependencies
npm run dev            # esbuild watch mode
npm run build          # build and install into .obsidian/plugins/dsh-harness
npm test               # unit tests
npm run typecheck      # tsc --noEmit
npm run release:check  # tests + lint + typecheck + review checks
```

Optional verification probes live under `scripts/`, including `verify-at-source-e2e.mjs` (real Chrome @ candidate flow) and `verify-embed.mjs` (embedding authentication).

### Credits
Thanks to the [DeepSeek](https://github.com/deepseek-ai/deepseek-harness) and [Obsidian](https://obsidian.md) teams; to [Claudian](https://github.com/YishenTu/claudian), whose select-and-send design inspired the bridge; and to [@chichilatte](https://github.com/chichilatte) for diagnosing and fixing the permanent 401 after first install or temp cleanup.

---

<a id="zh"></a>

## 中文

DeepSeek Harness for Obsidian 是一个桌面插件：在 Obsidian 内嵌 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH），托管本机服务，并通过 DSH 官方扩展点连接笔记与 DSH；不修改 DSH 源码。

### 功能
- **一键配置**：安装或识别 DSH、准备匹配的 Node、补齐 git/pnpm，并显示进度；官方源受阻时可走镜像。
- **服务管理**：静默后台启动，支持自动启动、进程独立常驻、一键重启/结束/重连，自定义服务端点、HTTPS 与可选的局域网手机访问。
- **原生 DSH Web UI**：在 Obsidian 中嵌入真实 DSH 界面，外观跟随主题，支持 0.5×–2.0× 缩放。
- **当前笔记关联**：开启时，仅面板当前连接的 DSH 会话常驻当前笔记的绝对路径（不传正文），同会话的无关任务也可能看到这一行；关闭时不常驻，只在选区发送、`@` 引用，或消息明确提到「当前笔记/当前文件」时按需提供路径，模糊指代可能无法识别。Vault 写入权限独立控制，并由 sandbox 实际执行。
- **@ 文档推荐**：输入 `@` 会先列出当前笔记与已打开笔记，随后可直接输入文档名；也可在 `@` 后按空格（`@ 文档名`）或继续输入含空格的文档名。候选会搜索全库文本笔记，标题匹配排在仅路径匹配之前；选中即插入原生 `@"绝对路径"` 文件引用。只有标题和路径会发往本机 DSH 页面，不传正文。自动关联关闭时，菜单打开仍优先推荐当前笔记。
- **双向桥接**：框选笔记发送给 DSH 时携带文件路径、行列与字数，不发送选中原文，由 DSH 自行读取和编辑文件。DSH 在 Vault 内的文件路径、改动文件和产物卡片可在 Obsidian 中打开。总开关与说明弹窗明确展示桥接的影响范围。
- **备份、修复与诊断**：持久的一键全量备份、从选定备份修复（先留安全备份）、显式结束当前端口或全部 DSH 进程，以及静默的适配与启动耗时诊断。
- **Profile、更新与隔离**：每个 Profile 独立端口和桥接，可设置独立的 `DSH_HOME`；更新通道分为仅正式版、官方发布（含 rc 与 beta）和含 alpha，只接受官方 Release，绝不静默安装。

### 环境要求与安装
- Obsidian **桌面版 v1.7.2+**；支持 Windows 与 macOS，Linux 为预览支持。
- DSH 实测适配区间：**0.1.5-rc.1 – 0.3.0-rc.4**。DSH 0.3.0 要求 Node `^24.22.3 || >=26.13.1`，一键配置会自动准备匹配的 Node；超出区间不作承诺。
- DSH 模型 API key：默认 DeepSeek 官方 API，也可配置 OpenAI/Anthropic 兼容端点或本地模型。
- 安装：社区商店（设置 → 第三方插件 → 浏览 → 搜索「DeepSeek Harness」）；本机已有 DSH 时用「一键检测配置」；或源码构建（`npm install && npm run build`）。

**Linux 预览说明。** 进程组管理、PATH 处理与证书双信任库均已实现；Linux CI 会运行单元测试，但尚未在真实 Ubuntu/Debian 硬件上验收。
- Node 使用目标 DSH 要求的版本；一键配置可在 `~/.dsh-obsidian/node` 准备便携 Node。
- 缺少 pnpm 时一键配置通过 npm 安装，缺少 git 时只打印系统包管理器命令，不代替执行 `sudo`。
- HTTPS 需同时信任系统证书库与 NSS 用户库，成功弹窗会给出两条命令；`npm i -g` 报 `EACCES` 时把 npm prefix 改到 `~/.local`。

### 主要设置
| 设置 | 默认 | 说明 |
|------|------|------|
| 界面语言 | 跟随 Obsidian | 中文 / English；其他系统语言回退英文 |
| 服务地址 | 127.0.0.1 | 面板连接的端点主机，须与 `dsh web --host` 一致；非回环地址会把 DSH 暴露到局域网，须使用 HTTPS 且仅在可信网络使用 |
| 服务端口 | 3080 | 内嵌 DSH Web UI 的端口 |
| 服务协议 | http | `http` 或 `https`；HTTPS 需填下面的证书与私钥路径 |
| HTTPS 证书 / 私钥 / CA 路径 | 空 | PEM 文件路径（非内容）。证书和私钥作为 `--tls-cert` / `--tls-key`；CA 路径可选，仅用于插件自身校验。leaf 与签发者分文件时请填 CA 路径 |
| DSH Profile（配置档） | web | 选择已有 Profile 或新建（切换前确认）；内置 acp / headless / sdk / sdk-minimal 不可新建 |
| DSH 数据目录（DSH_HOME） | 空（`~/.dsh`） | 填独立目录（如 `~/.dsh-obsidian`）可隔离 sessions、storages、profiles 与已装插件。只切换 Profile 不会隔离数据；切换会重启服务，旧目录不删除 |
| 自动启动 / 进程独立常驻 | 开 / 开 | 打开面板时端点无服务则拉起；常驻开启时 Obsidian 退出后 DSH 继续运行。两项即时生效；常驻关闭时直接关闭 Obsidian 会优雅结束 DSH |
| 启动等待时间 | 300 秒 | 启动/重启后等待端口就绪的上限（60–600 秒） |
| 启动命令 / 工作目录 | 空 | 留空由插件按上面的端点生成命令；填写后保留你的参数，只补缺失的 `--host` / `--tls-cert` / `--tls-key`。仓库模式的工作目录为仓库目录 |
| DSH 更新 | 跟随官方发布 | 最多每 24 小时检查一次；通道为仅正式版 / 跟随官方发布（含 rc、beta）/ 含 alpha。只提示官方 GitHub Release，绝不静默安装 |
| 桥接总开关 | 开 | 关闭前弹窗列出会失去的功能；「重新写入」重装桥接文件，之后需重启 DSH |
| 双向桥接 | 开 / 自动发送 | 笔记框选 → DSH 聊天框；DSH 产物 → Obsidian（取消 / 自动发送 / 右键发送） |
| 自动关联当前笔记 | 关 | 开：面板连接会话保持当前笔记绝对路径（不传正文），可能分散无关任务的注意力。关：不常驻，仅选区发送、`@` 引用或明确写到「当前笔记/当前文件」时按需提供路径；模糊指代可能无法识别。关闭时 `@` 仍优先推荐当前笔记 |
| 允许 DSH 写入当前 Vault | 开 | 仅为面板连接会话注册 DSH 文件工具可写根，不影响终端/子进程；关闭后沿用 DSH 默认权限 |
| 远程访问 | 按钮 | 位于「服务端点」卡片：生成自签 HTTPS 证书，填入局域网地址/证书/私钥，把 `rootCA.pem` 放到桌面，并按当前 Windows 用户自动信任。复用当前端口；手机使用期间电脑需保持唤醒。恢复默认会回到 127.0.0.1 / http / 空路径并刷新面板，证书文件与已安装信任保留 |
| 诊断 | 日志 | 最近 5 次启动耗时：插件加载 → 服务探测 → 服务启动 → 面板就绪 |

### 隐私与数据使用
- **插件层**：无遥测、无第三方中转。DSH 经本机 HTTP(S) 访问；外网请求只来自你主动触发的操作（安装、更新检查）。
- **桥接与 @ 层**：桥接是位于所选 Profile 下的本地 DSH 扩展，并在该 Profile 的补丁文件写一条条目。面板打开时，当前笔记的路径与体量（不含正文）写入临时状态文件，并只绑定面板连接会话；其他会话看不到，面板关闭或 Obsidian 退出约 10 秒后失效。输入 `@` 时只有文本笔记目录中的标题和路径会发往本机 DSH 页面。DSH 只在文件工具需要时读取正文。
- **模型层**：提示词与 DSH 按任务需要读取的文件会发往你配置的模型服务；Vault 索引、会话记录和 API key 留在本机。服务绑定非回环地址会把 DSH 暴露到局域网，必须使用 HTTPS 且仅在可信网络使用。
- **写入**：插件自身不写笔记正文。DSH 文件工具在写入授权或 DSH 自身权限允许时写盘，Obsidian 负责重载笔记。

### 故障排查
| 症状 | 修复 |
|------|------|
| 面板打不开 | 核对服务地址/协议是否与正在运行的 `dsh web` 一致，并检查启动命令与端口 |
| `spawn dsh ENOENT` | 安装 DSH 后重启 Obsidian，或用一键配置；Linux/macOS 确认 PATH 中有 Node 与 pnpm |
| 启动或更新 DSH 后报 Node 版本错误 | 运行一键安装/配置，自动准备匹配目标 DSH 的 Node（版本范围见「环境要求」） |
| `EADDRINUSE` / 端口 3080 被占用 | 设置 →「快捷功能」→「重启 DSH 服务」 |
| DSH 能读笔记但写入报 `FS_SANDBOX_DENIED` | 打开「允许 DSH 写入当前 Vault」，或走 DSH 原生审批 |
| 输入 `@` 没有 Obsidian 候选 | 设置 →「桥接」：打开总开关、点「重新写入」并重启 DSH；按 Esc 关闭菜单后需重新输入 `@` |
| 桥接状态提示链接问题（占用、断链/外链、权限或 IO） | 设置 →「桥接」会显示请求/实际模式、原因、冲突路径与隔离备份；点「修复桥接链接」确认后会把占用项整体移入 `.dsh-bridge-quarantine`、重建 `node_modules` 链接并重试，随后重启 DSH 服务 |
| DSH 升级后聊天记录缺失或会话打不开 | 快捷功能 →「一键备份」，再用「从备份修复」选择该备份 |
| 面板显示 `dsh web authentication required` | 重启 DSH 服务，面板会按新凭证重载 |
| TLS 报 `DEPTH_ZERO_SELF_SIGNED_CERT`、`UNABLE_TO_VERIFY_LEAF_SIGNATURE` 等 | 证书框填证书 PEM 路径；leaf 与 CA 分离时填 CA 路径或合成 fullchain；内嵌面板还要求根证书进入系统信任库 |
| 手机仍不信任证书 | 在设备上信任 `rootCA.pem`；重新生成证书会替换旧证书；使用期间电脑保持唤醒 |
| DSH 更新看似卡住 | npm 要写入约 1.1 GB 文件，热缓存下也可能需要 5–12 分钟；等待完成，并检查已安装包的版本 |

### 开发
```bash
npm install            # 安装依赖
npm run dev            # esbuild 监听模式
npm run build          # 构建并安装到 .obsidian/plugins/dsh-harness
npm test               # 单元测试
npm run typecheck      # 类型检查（tsc --noEmit）
npm run release:check  # 全量门禁：测试 + lint + 类型检查 + 审核检查
```

`scripts/` 下还有可选验证探针，例如 `verify-at-source-e2e.mjs`（真实 Chrome 的 `@` 候选流程）与 `verify-embed.mjs`（嵌入认证）。

### 致谢
感谢 [DeepSeek](https://github.com/deepseek-ai/deepseek-harness) 与 [Obsidian](https://obsidian.md) 团队；感谢 [Claudian](https://github.com/YishenTu/claudian)，本插件「框选发送」的交互思路源自其设计；感谢 [@chichilatte](https://github.com/chichilatte) 定位并修复首装或清理临时目录后的永久 401。
