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

**DSH for Obsidian: embedded native DSH Web UI, integrated DSH management, multi-instance control, and two-way DSH–Obsidian bridging for text, files, shortcuts, and more.**

**DSH for Obsidian：内嵌原生 Web UI，整合DSH管理功能，支持多实例控制，实现DSH-OB 文字、文件、快捷键等双向桥接。**

---

<a id="en"></a>

## English

DSH for Obsidian is a desktop plugin that embeds the native [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) Web UI in Obsidian, integrates DSH management (install, service, updates, backup), supports multi-instance control, and bridges text, files, shortcuts, and more between Obsidian and DSH — without modifying DSH source.

### Features

**DSH Manager**
- **One-click setup** — detects an existing DSH or installs it with the matching Node, git, and pnpm prepared.
- **Service control** — silent start, auto-start, detached mode and restart/reconnect for the current instance; stopping lets you pick the current or all DSH processes; custom endpoints, HTTPS, and optional LAN access.
- **External DSH** — attach to an already running `dsh web` or desktop instance: scan local DSH ports (pick one when several exist) and paste its token launch URL. Connect only: never starts, stops or modifies the running process. Switching from Managed DSH scans first and offers a dropdown of detected external DSH; if none is found it says so, and after confirmation the current managed instance is stopped. Managed-only settings and actions are disabled and explained.
- **Per-vault instance** — optionally give the current vault its own `DSH_HOME` (`~/.dsh-obsidian/vaults/…`) and free port, seeded with credentials/settings from the previous home; disabling restores the previous `DSH_HOME` and port.
- **Current instance and safety** — the DSH status bar and connection card show the current target (mode, endpoint, PID, data directory, profile). Backup and repair affect only the current target and pause only the managed instance on the current port; external DSH mode disables backup, repair and compatibility fallback; bridge state is scoped per session and local instance PID.
- **Updates and isolation** — per-profile bridge and port, official-release update channels, and no silent updates; global DSH install/update/cleanup warns when it affects all instances.
- **Backup, repair and diagnostics** — durable backups and repair from a chosen backup with a safety copy first, limited to the current managed instance; external DSH is never stopped; startup/compatibility diagnostics.

**Connector**
- **Native DSH Web UI** — the real DSH interface embedded in Obsidian, theme-following, with 0.5×–2.0× zoom.
- **Text and selections** — a selection sends its path, line/column and word count to the current DSH panel’s composer (never the selected text); choose auto-send, right-click/command only, or off.
- **Notes and files** — `@` recommends notes, the current note can be associated as context, and DSH vault paths, `[[wikilinks]]`, changed-file cards and artifact cards open in Obsidian.
- **Shortcuts** — Obsidian global shortcuts still work while focus is inside the current DSH panel; editing keys stay in DSH.
- **Scope and permissions** — a bridge master switch and separate open/write permissions; only the session connected to the panel is affected, expiring about 10 seconds after disconnect.

### Requirements & install
- Obsidian **desktop v1.7.2+**. Windows and macOS are supported; Linux is a preview.
- DSH verified range: **0.1.5-rc.1 – 0.4.0-rc.1**. DSH 0.3.0+ requires Node `^24.22.3 || >=26.13.1`; one-click setup prepares a matching Node automatically. Versions outside the range are not promised.
- A model API key for DSH (DeepSeek by default; any OpenAI/Anthropic-compatible endpoint or a local model also works).
- Install from the community store (Settings → Community plugins → Browse → search “DeepSeek Harness”), from an existing local DSH via one-click detect & configure, connect to an already running DSH in Settings → Service runtime → Connection → Connection mode, or from source (`npm install && npm run build`).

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
| Connection mode | Managed DSH | Managed: the plugin starts and manages DSH on the current port (default 3080). External DSH: connect to an already running instance without modifying its process |
| External launch URL | empty | Token URL printed by the running `dsh web`; host, port and scheme follow it. Leave empty to try the previous launch log |
| Per-vault instance | off | Give this vault its own `DSH_HOME` under `~/.dsh-obsidian/vaults` and a free port, seeded with credentials/settings from the previous home; disable restores the previous `DSH_HOME` and port |
| Auto-start / detached process | on / on | Start DSH when the panel opens; keep it running after Obsidian exits. Both apply immediately. With detached off, DSH exits cleanly when Obsidian exits |
| Startup timeout | 300s | Maximum wait for the port after start/restart (60–600s) |
| Startup command / working directory | empty | Empty lets the plugin build the command from the endpoint above. Custom values keep your arguments; only missing `--host` / `--tls-cert` / `--tls-key` are appended. Repo mode uses the repo directory |
| DSH updates | official releases | Check at most once per 24h on the chosen channel (stable only / official releases incl. rc & beta / include alpha). Only official GitHub releases are offered; nothing installs silently |
| Bridge master switch | on | Turns the bridge off after listing the features you lose. “Rewrite” reinstalls bridge files; restart DSH afterwards |
| Selection send (Obsidian → DSH) | auto-send | Auto-send, right-click/command only, or off. Sends the selection’s path, line/column and word count, never the text |
| Open DSH files (DSH → Obsidian) | on | Clicking a vault path, `[[wikilink]]`, changed-file card or artifact card in DSH opens it in Obsidian |
| Shortcut passthrough | on | Obsidian global shortcuts work while focus is inside the DSH panel; editing keys stay in DSH. Restart DSH after changing |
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
| External DSH not found, or the panel asks for a launch URL | Start that DSH first. In Settings → Service runtime → Connection → Connection mode choose **External DSH**, click **Scan and fill**, and paste the token URL printed by `dsh web`. If the bridge was just installed, restart the external instance once |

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

DSH for Obsidian 是一个桌面插件：在 Obsidian 内嵌 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）原生 Web UI，整合 DSH 安装、服务、更新、备份等管理功能，支持多实例控制，并实现 Obsidian 与 DSH 之间的文字、文件、快捷键等双向桥接；不修改 DSH 源码。

### 功能

**DSH 管理器**
- **一键配置**：识别已有 DSH；未安装时备好匹配的 Node、git 与 pnpm，并安装 DSH。
- **服务管理**：静默启动、自动启动、独立常驻，以及当前实例的重启/重连；结束进程时可选当前或全部 DSH；支持自定义端点、HTTPS 与可选局域网访问。
- **外部 DSH**：可接入已运行的 `dsh web` 或桌面版实例：扫描本机端口（多个实例时选择要连的一个），粘贴带 token 的启动链接。只连接，不修改现有进程。从托管 DSH 切换时会先扫描，并用下拉框选择检测到的外部 DSH；没有外部 DSH 时会明确提示，确认后停止当前受管实例。仅托管可用的设置与操作会置灰并说明。
- **每库独立实例**：可为当前库启用独立 `DSH_HOME`（`~/.dsh-obsidian/vaults/…`）与空闲端口，并复制原目录的凭据与设置；关闭后恢复原 `DSH_HOME` 与端口。
- **当前实例与安全边界**：DSH 状态栏与连接卡显示当前操作对象（模式、端点、PID、数据目录、Profile）。备份与修复仅作用于当前目标，只暂停当前端口的受管实例；外部 DSH 模式禁用备份、修复与兼容回退；桥接状态按会话与本机实例 PID 隔离。
- **更新与隔离**：每个 Profile 的桥接与端口、官方发布更新通道，绝不静默安装；全局 DSH 安装/更新/清理前会提示将影响全部实例。
- **备份、修复与诊断**：一键持久备份、从选定备份修复（先留安全备份），仅针对当前受管实例；不会停止外部 DSH；启动与适配诊断。

**连接器**
- **原生 DSH Web UI**：在 Obsidian 中嵌入真实 DSH 界面，外观跟随主题，支持 0.5×–2.0× 缩放。
- **文字与选区**：框选后把路径、行列与字数填入当前 DSH 面板的聊天框（不传原文）；可选自动发送、仅右键/命令或关闭。
- **笔记与文件**：`@` 推荐笔记；可关联当前笔记作为上下文；DSH 中的库内路径、`[[双链]]`、改动文件卡片与产物卡片在 Obsidian 打开。
- **快捷键**：光标在当前 DSH 面板内时 Obsidian 全局快捷键仍可用；编辑键留在 DSH。
- **作用域与权限**：桥接总开关、独立的打开/写入权限；只对面板当前连接的会话生效，断开约 10 秒后失效。

### 环境要求与安装
- Obsidian **桌面版 v1.7.2+**；支持 Windows 与 macOS，Linux 为预览支持。
- DSH 实测适配区间：**0.1.5-rc.1 – 0.4.0-rc.1**。DSH 0.3.0+ 要求 Node `^24.22.3 || >=26.13.1`，一键配置会自动准备匹配的 Node；超出区间不作承诺。
- DSH 模型 API key：默认 DeepSeek 官方 API，也可配置 OpenAI/Anthropic 兼容端点或本地模型。
- 安装：社区商店（设置 → 第三方插件 → 浏览 → 搜索「DeepSeek Harness」）；本机已有 DSH 时用「一键检测配置」；已有 DSH 正在运行时可在「服务运行 → 连接 → 连接方式」选择「外部 DSH」；或源码构建（`npm install && npm run build`）。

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
| 连接方式 | 托管 DSH | 托管：由插件在当前端口（默认 3080）拉起并管理 DSH；外部 DSH：使用已运行的实例，不修改现有进程 |
| 外部启动链接 | 空 | 已在运行的 `dsh web` 打印的带 token 链接；会同步主机、端口与协议。留空时尝试上次启动日志 |
| 每库独立实例 | 关 | 为当前库启用独立 `DSH_HOME`（`~/.dsh-obsidian/vaults/…`）与空闲端口，并复制原目录的凭据与设置；关闭后恢复原 `DSH_HOME` 与端口 |
| 自动启动 / 进程独立常驻 | 开 / 开 | 打开面板时端点无服务则拉起；常驻开启时 Obsidian 退出后 DSH 继续运行。两项即时生效；常驻关闭时直接关闭 Obsidian 会优雅结束 DSH |
| 启动等待时间 | 300 秒 | 启动/重启后等待端口就绪的上限（60–600 秒） |
| 启动命令 / 工作目录 | 空 | 留空由插件按上面的端点生成命令；填写后保留你的参数，只补缺失的 `--host` / `--tls-cert` / `--tls-key`。仓库模式的工作目录为仓库目录 |
| DSH 更新 | 跟随官方发布 | 最多每 24 小时检查一次；通道为仅正式版 / 跟随官方发布（含 rc、beta）/ 含 alpha。只提示官方 GitHub Release，绝不静默安装 |
| 桥接总开关 | 开 | 关闭前弹窗列出会失去的功能；「重新写入」重装桥接文件，之后需重启 DSH |
| 选区发送（Obsidian → DSH） | 自动发送 | 自动发送 / 仅右键或命令 / 关闭；只传路径、行列与字数，不传原文 |
| 打开 DSH 文件（DSH → Obsidian） | 开 | 点击 DSH 中的库内路径、`[[双链]]`、改动文件卡片或产物卡片，在 Obsidian 打开 |
| 快捷键透传 | 开 | 光标在 DSH 面板内时 Obsidian 全局快捷键仍可用；编辑键留在 DSH。修改后需重启 DSH |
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
| 找不到外部 DSH，或面板提示需要启动链接 | 先启动外部 DSH；在「服务运行 → 连接 → 连接方式」选择「外部 DSH」，点「扫描并填入」，粘贴 `dsh web` 启动输出里的带 token 链接。若刚写入桥接，请先重启该外部 DSH 一次 |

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
