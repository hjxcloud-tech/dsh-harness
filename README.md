# DeepSeek Harness for Obsidian

<p align="center">
  <img src="https://img.shields.io/github/stars/hjxcloud-tech/dsh-harness" alt="GitHub stars">
  <a href="https://community.obsidian.md/plugins/dsh-harness">
    <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%22dsh-harness%22%5D.downloads&label=downloads&logo=obsidian&color=7C3AED" alt="Obsidian downloads">
  </a>
  <img src="https://img.shields.io/github/v/release/hjxcloud-tech/dsh-harness" alt="GitHub release">
  <img src="https://img.shields.io/github/license/hjxcloud-tech/dsh-harness" alt="License">
</p>

> **Status: released** · **Desktop only**（Windows / macOS / Linux 预览）· [English](#en) · [中文](#zh)

**A DSH manager & bridge for Obsidian — one-click setup, silent service control, native Web UI, and a two-way note bridge.**

**Obsidian 里的 DSH 管理器与桥接器**：一键配置、静默托管、原生 Web UI、笔记双向桥接。

---

<a id="en"></a>

## English

An Obsidian **desktop** plugin that runs, connects and manages [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) inside your vault: it embeds the native Web UI, controls the local service, and bridges notes with DSH. It touches no DSH source (it uses DSH's official extension seam), needs no command line, and reaches DSH over the local loopback by default.

### Features
- **One-click setup with a matching Node** — installs or detects DSH, auto-installs missing tools (git / pnpm), and prepares a Node runtime that satisfies the target DSH's `engines.node` (reusing a compatible local Node, or downloading a SHA256-verified portable one) as part of the same one-click flow, with a live progress bar. No separate Node setup step is needed.
- **Silent operation** — the DSH service starts in the background with no console window; crashes are detected and reconnected in one click.
- **Native Web UI** — the real DSH interface in an iframe, with 0.5×–2.0× zoom and theme-following styling.
- **Two-way bridge** — selecting text in a note injects an implicit line (exact line:col + word count, no original text) into the DSH chat so DSH can read and edit the file itself; DSH artifacts inside your vault (paths in chat, changed-files cards, presented-file cards) open in Obsidian with one click.
- **Bridge transparency & control** — a master switch turns the whole bridge off (with a popup listing the features you lose), and a details dialog gives a general location (full paths differ by machine), what it does, and a no-virus/no-attack statement.
- **Active-note editing & native @ menu** — the plugin watches the note open in Obsidian. With **Associate the current note** on, the DSH session connected to the Obsidian panel keeps one line with the note's absolute path (never the body), so you can ask it to edit “this note” directly; with it off, nothing is kept in context and the path is supplied on demand only for selections, `@` mentions, or messages explicitly naming 当前笔记/当前文件 (current note/current file) — vague references may not be recognized. On improves locating the right note, but unrelated tasks in that session also see the path; off reduces context noise, but the model may not know which note you mean or may guess. Typing `@` in DSH lists current/open notes and searches text notes across the vault; the command palette can insert an `@"absolute path"` mention. Even when automatic association is off, typing `@` in DSH lists the current Obsidian note first with a **Recommended · Current note** label; picking it inserts an exact file mention. The session-scoped vault write grant is independent of this switch and enforced by the sandbox (not announced in the prompt); the body is read by DSH only when needed.
- **Shortcut passthrough & self-healing** — Obsidian global shortcuts still work inside the panel, and the bridge plus launch credential are refreshed automatically after DSH or plugin updates.
- **Multi-profile coexistence & data isolation** — bind the panel to another DSH profile (e.g. `test`) or set a separate `DSH_HOME`; an isolated data directory keeps sessions, storages, profiles and installed plugins away from the default instance.
- **Version-aware updates, official packages only** — install/reinstall targets the tested upper bound (3.3.3: DSH 0.3.0-rc.2); updates follow the channel you pick (stable / pushed rc & beta / alpha), the compatibility note follows the verified range, and same-named third-party npm packages are never mistaken for DSH.
- **Durable backup & repair, now two separate actions** — **One-click backup** copies chat history, plugins and config into a manual backup that automatic rotation never overwrites; **Repair from backup** takes a backup directory you enter or pick and uses it as the restore source while repairing chat history and config (a safety backup is made first); older-format sessions are left for DSH to migrate.
- **Stop DSH processes** — explicitly stop only the DSH on the current port or every DSH process on this machine (desktop/external instances included), and keep it stopped; the panel shows "stopped manually" until you wake it or restart the service. Unrelated Node processes are never touched.
- **Silent compatibility verdict** — version, live-bridge check and a read-only seam self-check above the verified upper bound are shown as plain text in the status row and settings, never as a dialog.
- **Custom endpoint & native HTTPS** — point the plugin at the local address DSH is bound to (IPv4/IPv6, optionally https via `--tls-cert/--tls-key`); details in Key settings.
- **One-click phone access** (remote access block inside the Service endpoint card; reuses the current endpoint/port) — generates a local HTTPS certificate, fills in the LAN host / protocol / certificate / key paths and drops `rootCA.pem` on the Desktop, with pre-flight risks, iOS/Android setup steps and a one-click reset of the endpoint settings. Keep the computer powered on and awake (no sleep), and keep Obsidian open or enable **Detached persistent process**, while the phone is using it.
- **Errors explained, faster starts** — failures show a plain-language reason with one-click reconnect / "Ask AI how to fix"; capability probes are cached and a startup timing log sits in Settings → Diagnostics.

### Requirements & install
- Obsidian **desktop** v1.7.2+ (Windows / macOS; **Linux is preview support** — see the Linux notes below).
- DSH: the plugin can install it for you (git / pnpm are auto-installed; a matching Node is reused or downloaded; mirror fallback when the official source is blocked). **Verified range: DSH 0.1.5-rc.1 ~ 0.3.0-rc.2**; 0.1.2–0.1.4 are known incompatible, and outside the range nothing is promised. DSH 0.3.0 needs Node `^24.22.3 || >=26.13.1`; one-click configure/reinstall prepares a matching Node automatically.
- A model API key for DSH (default: DeepSeek API; any OpenAI/Anthropic-compatible endpoint, including a local model).
- Install from the community store (Settings → Community plugins → Browse → search "DeepSeek Harness"), from an existing local DSH (Settings → "One-click detect & configure"), or from source (`npm install && npm run build` installs into `.obsidian/plugins/dsh-harness/`).

**Linux (Ubuntu/Debian) notes.** The plugin drives DSH the same way on Linux: the service is launched into its own `setsid` process group (no console window to hide), stopped per process group, and the panel embeds the same token-authenticated URL. What to prepare:
- **Node.js for the target DSH** (`node -v`): DSH 0.3.0 needs Node `^24.22.3 || >=26.13.1`; one-click setup can prepare a matching portable Node under `~/.dsh-obsidian/node`, or use nvm/NodeSource.
- **git / pnpm**: if missing, the one-click setup installs pnpm via `npm install -g pnpm` and prints the exact `apt/dnf/pacman` command for git (it never runs `sudo` for you).
- **`EACCES` from `npm i -g`**: the global prefix isn't writable (Node installed by root). Switch to a Node managed by nvm, or set `npm config set prefix ~/.local`.
- **HTTPS for phone/LAN access**: Linux trusts certificates in two stores — run both lines from the success dialog: `sudo cp ~/Desktop/rootCA.pem /usr/local/share/ca-certificates/dsh-harness.crt && sudo update-ca-certificates`, then `certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n dsh-harness -i ~/Desktop/rootCA.pem` (`sudo apt install -y libnss3-tools` if `certutil` is missing). Electron/Chromium validate against the NSS user DB, so the system store alone is not enough.
- Preview status: the Linux path is code-verified (no platform gate, POSIX branches audited, `npm test` runs on Linux in CI) but not yet validated on real Ubuntu hardware by this project.

### Key settings
| Setting | Default | Description |
|---------|---------|-------------|
| Interface language | Follow Obsidian | Chinese / English; other system languages fall back to English |
| Service address | 127.0.0.1 | Endpoint host the panel connects to — must match `dsh web --host`: a local IPv4 or IPv6 literal (`127.0.0.1`, `192.168.1.5`, `::1`), no scheme/port/wildcard; a non-loopback address exposes DSH to your LAN (https and trusted networks only) |
| Service port | 3080 | Port the DSH Web GUI listens on (with the address above and protocol below it forms the endpoint) |
| Service protocol | http | `http` or `https`; `https` requires the certificate and private-key paths below (DSH 0.2.1-rc.2's `--tls-cert` / `--tls-key`), plus the optional CA path when leaf and CA are separate |
| HTTPS certificate PEM | empty | Path to the certificate PEM (not its contents). Passed to DSH as `--tls-cert` and, unless a separate CA path is set, also used as the plugin's trust anchor. It should contain the leaf; for a private CA that issues the leaf, either use the optional CA path below or make this a full chain (leaf first, CA appended) |
| HTTPS private key PEM | empty | Path to the private key PEM (not its contents), paired with the certificate; passed as `--tls-key` |
| CA certificate PEM | empty | Optional: path to the issuing/root CA PEM, used **only** by the plugin's own HTTPS check (never passed to DSH). Needed when leaf and root CA are separate files (e.g. mkcert `cert.pem` + `rootCA.pem`); empty = use the HTTPS certificate PEM as the anchor |
| DSH profile | web | Pick an existing profile or type a new name (asks first); non-web profiles are built from the web template, get their own bridge and port; built-in names (acp / headless / sdk / sdk-minimal) are rejected |
| DSH data directory (`DSH_HOME`) | empty (`~/.dsh`) | Leave empty to follow the environment/default `~/.dsh`; set a separate directory (e.g. `~/.dsh-obsidian`) so the panel's DSH keeps sessions, storages, profiles and installed plugins there, isolated from the default instance. Switching profiles alone does not isolate data — set a directory here when you need isolated data. Switching restarts the service; the old directory is not deleted |
| Auto-start / detached process | on / on | In **Service runtime** (order: **Startup behavior → Startup command → Service endpoint & remote access**), first in **Startup behavior**: start the service when the panel opens with none running; when auto-start is off, “Wake it up” or “Restart DSH service” still starts it once; when detached is on, DSH keeps running after Obsidian exits; when off, DSH exits cleanly with Obsidian even if the window is closed directly. Both apply immediately without restarting the current service |
| Startup timeout | 300s | Max wait for the **port** after starting/restarting the service (60–600s); the first start may take 1–2 minutes. Shown first in **Startup behavior** |
| Startup command / working directory | empty | Empty = the plugin builds the command from the endpoint above; a value keeps your own arguments and the plugin appends only the missing `--host` / `--tls-cert` / `--tls-key` (flags you already wrote win). One-click install with the global CLI uses the vault root as the working directory, so a fresh data directory's default workspace is the vault; the native @ menu lists current/open vault notes and searches the vault regardless of the selected workspace (the **Reference current note** command and `@"absolute path"` also work); repo mode keeps the repo directory |
| One-click install DSH | button | Prepares matching Node → dependencies → clone (live percentage) → install (progress bar) → configure; installs the tested upper-bound DSH CLI (`@deepseek-ai/dsh@0.3.0-rc.2` in 3.2.0); the clone URL can switch to a proxy mirror |
| DSH updates | official release | Auto-check at most once per 24h by default on the channel: stable only / follow official releases (rc & beta) / include alpha; a version is offered only after it appears as a GitHub release of the official repo, so a prerelease that npm receives first (`next` tag) is not pushed; if the release query is unreachable the npm-based check is used as a fallback; manual check and a custom mirror URL live on the same row, and it never installs silently. Install/reinstall remains pinned to the tested upper bound; this row updates to newer releases |
| Current compatibility | row | Detected version and verdict (supported ✓ / known-incompatible ✗ / older or newer than verified ⚠ / bridge missing / unverifiable) with "re-check now"; text only, no dialogs |
| One-click backup | button | Creates a durable manual full backup (chat history, attachments, skills, plugins, config; never rotated/overwritten). The service stops briefly for a consistent snapshot and restarts afterwards. It only copies data |
| Repair from backup | button + input | Enter or pick an existing backup directory; it becomes the preferred restore source for corrupt/missing config while chat history is repaired in place. A safety backup of the current state is created first; older-format sessions are left for DSH to migrate |
| Stop DSH processes (stay stopped) | button | Explicitly stop DSH and keep it stopped: current port only (DSH identity checked) or all DSH processes (desktop/external included, unrelated Node processes excluded); confirmation first, wake/restart required to resume |
| Plugin info | row | Plugin version, in-app changelog and DSH compatibility modals, "check plugin updates", GitHub repo; the DSH changelog link opens its Releases page |
| Bottom padding | 20px | Empty space below the panel (0–30px) when the Obsidian status bar covers it |
| Shortcut passthrough | on | Obsidian global shortcuts still work while focus is inside the DSH panel |
| Bridge master switch + details | on / link | Turn the bridge off (a popup lists the lost features first) or open the details dialog with a location overview (full paths differ by machine), features and a no-virus/no-attack statement |
| Two-way bridge | on / auto-send | Note selection → DSH chat (implicit info line); DSH artifacts → Obsidian: cancel / auto-send / right-click send |
| Auto-associate current note | on | On: keeps one line with the current note path (not the body) in the DSH session connected to the Obsidian panel. Off: on-demand only — selections, `@` mentions, or messages explicitly mentioning 当前笔记/当前文件 (current note/current file); vague references like “this one” may not resolve. AI impact: on improves locating the right note but unrelated tasks in that session also see it; off reduces context noise but the model may not know which note you mean and may guess. With `@`, the current Obsidian note is listed first and labeled Recommended · Current note even when off |
| Allow DSH to write this vault | on | Grants the current DSH session write access to the vault for DSH file tools only (not terminal/subprocess); turn off to fall back to DSH's default permissions |
| Remote access setup | buttons + link | In the remote access block of the **Service endpoint & remote access** card (reuses the current endpoint and port; no second port): **Generate & fill** creates a self-signed HTTPS certificate (Desktop `rootCA.pem`), **installs it into the current Windows user's trusted roots automatically** (no admin; macOS is manual), and fills host (LAN IPv4) / protocol / certificate / key, so phones, tablets or other computers on the same LAN can reach this machine's DSH; the "Phone remote-access example" link walks through a full example — scene, steps (generate → trust `rootCA.pem` → restart → **Copy token link** → open it on the phone), result and limits (including keeping the computer awake); **Reset endpoint defaults** returns to 127.0.0.1 / http / empty paths, **restarts the service and reloads the panel automatically**, and keeps the certificate files and any trust already installed (an already-open external browser tab must be closed and reopened) |
| Connection address | row + button | At the end of the **Service endpoint & remote access** card: shows the endpoint the plugin actually connects to (`http(s)://host:port`) and runs a read-only TCP + `GET /` check: not running / timeout / untrusted, mismatched or expired certificate (the raw TLS code is included) |
| Diagnostics | log | Startup timing log (last 5 runs): plugin load → service probe → service start → panel ready |

### Privacy & data use
- **Plugin layer** — the plugin contains no DSH implementation and reaches DSH over local HTTP(S): the local loopback by default, or another local bind address you configure. The only outbound requests it makes are the ones you trigger (cloning DSH, checking updates). No telemetry, no third-party relay.
- **Bridge layer** — the bridge is a local DSH patch-layer plugin written under the current profile's bridge directory in `DSH_HOME` (default `~/.dsh`, overridable), with one entry in that profile's patch file; the exact full path differs by machine, DSH_HOME and profile. It injects a local script into the DSH page and talks only to the local DSH service. It contains no virus, trojan, backdoor or attack code, performs no unauthorized access, privilege escalation, silent downloads or data exfiltration, and sends no telemetry. The details dialog gives a location overview (not a full path) and the safety statement; turning the master switch off removes the patch entry and package link.
- **Active-note context & @ menu** — while the panel is open and the bridge is on, only the note path and size (never the body) are written to a temp `active-file.json`, and a `bridge-live.json` heartbeat ties it to the session shown in the Obsidian panel; other DSH sessions see nothing, and the state/grant expire about 10 seconds after the panel closes or Obsidian exits. With **Associate the current note** on, the connected session keeps one line `[Obsidian 当前笔记] <absolute path>` (plus what “this note” refers to); with it off, no persistent note context is injected and the path is supplied on demand only for selection sends, `@` mentions, or messages explicitly mentioning 当前笔记/当前文件 — vague references may not resolve. AI impact: on helps the model locate the right note, but unrelated tasks in that session also see the path; off reduces noise, but the model may not know which note you mean and may guess. For the native @ menu, paths and titles of text notes (current/open list plus a vault catalog, no bodies) are sent to the local DSH page and stay on this machine. DSH reads the body only when its file tools need it. The session-scoped write grant is independent of this switch, affects DSH file tools only (not terminal/subprocess permissions), and is off when you turn it off. Nothing is written back to the note by the plugin itself; DSH tools write the file and Obsidian reloads it.
- **DSH layer** — DSH is an AI agent framework; when you run a task it makes outbound requests as needed (model APIs, tool/web access), and what is sent depends on the task.
- **Your data, your provider** — model requests go to the provider you configure (default DeepSeek API; OpenAI-completions/Responses, Anthropic-messages, or a local model such as Ollama/vLLM, where data never leaves your machine). Vault index, session history and API keys stay local.
- **LAN exposure** — a non-loopback service address exposes DSH to your network; use https and only trusted networks.

### Troubleshooting
| Symptom / error | Cause | Fix |
|-----------------|-------|-----|
| Panel won't open | Wrong working directory, `pnpm` missing, port taken, or the service address/protocol doesn't match the running instance | The error view shows the reason + a copy-paste startup command; make the service address match `dsh web --host` |
| `spawn dsh ENOENT` / "dsh not found" | Windows `.cmd` shim not resolvable by Node; on Linux/macOS the Node/pnpm directory is missing from Obsidian's PATH | The plugin wraps npm-style commands via `cmd.exe` on Windows and merges the login-shell PATH elsewhere — reload the plugin (fully restart Obsidian). If it persists on Linux, install a Node matching the target DSH via NodeSource/nvm, or run **One-click install/configure DSH** (it prepares matching Node) |
| Service won't start or DSH errors about Node after an update | The installed Node is older than the target DSH's `engines.node` (0.3.0 requires Node `^24.22.3 || >=26.13.1`) | Run **One-click install/configure DSH** or **Clean reinstall**; it prepares a matching portable Node automatically (no separate Node button) |
| `EADDRINUSE` / port 3080 taken | A stale DSH process holds the port | Settings → Quick actions → Restart DSH service |
| "Bridge not ready, sent directly instead" | Bridge script not yet injected into the panel | Restart service (after a plugin update, fully restart Obsidian first) |
| Chat history missing or a session won't open after a DSH upgrade | Session format drift between DSH versions | Settings → Quick actions → **One-click backup**, then **Repair from backup** (pick the backup you just created); older-format sessions are left for DSH to migrate when opened |
| `dsh web authentication required` after upgrading or restarting DSH | The launch token is generated per process and the cached one is stale | Restart service; the panel reloads with the new credential |
| Panel unavailable after upgrading DSH to a version newer than the plugin's verified range | The plugin has not been adapted to that DSH release yet (e.g. 0.2.2 moved index authorization to a Fetch request) | The unavailable page offers **Fall back to adapted DSH** — confirm and it installs the verified version and restarts the service; `dsh web authentication required` in the iframe is the usual symptom. "Open DSH in browser" keeps working until you do |
| DSH can read a referenced note but writing fails (`FS_SANDBOX_DENIED`) | The vault is outside the DSH session workspace and write access is off | Turn on **Allow DSH to write this vault** (or set the working directory/vault workspace), or use DSH's native approval; restart the session if needed |
| `@` menu doesn't show Obsidian notes | Bridge is off, its files are not installed, or the service hasn't been restarted after enabling/updating | Settings → **Bridge**: turn it on, click **Rewrite**, then restart the DSH service (default auto mode installs the package/client half); or run **Reference current note (@ to DSH)** to insert `@"absolute path"` |
| Bridge features stopped (selection send, open-in-Obsidian, active note, @) | Bridge master switch is off, or the service hasn't been restarted after toggling | Settings → **Bridge** → enable **Enable bridge** and restart the DSH service; use the details link to inspect installed paths |
| DSH process needs to be stopped without restarting it (e.g. a leftover background process) | — | Settings → Quick actions → **Stop DSH processes (stay stopped)** → **Stop processes** (or command palette “Stop DSH processes”); choose current port or all DSH processes; the service stays stopped until you wake/restart it |
| TLS certificate not trusted (`DEPTH_ZERO_SELF_SIGNED_CERT` / `SELF_SIGNED_CERT_IN_CHAIN` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE`) | The plugin's own Node check reads the PEM in Settings, not the Windows trust store; "import into the OS trust store" only fixes browser/iframe. With mkcert-style separate leaf + CA, putting only `cert.pem` in the certificate field leaves the chain unverifiable | Self-signed single cert: put that same PEM in the certificate field. Separate leaf + CA: fill **CA certificate PEM path (optional)** with `rootCA.pem`, or concatenate `cert.pem` + `rootCA.pem` (leaf first) into a fullchain file and use it as the certificate path. Separately import the root into the OS trust store so the embedded iframe can load |
| Linux: panel still reports a certificate error after generating the HTTPS config | Electron/Chromium on Linux read the NSS user database (`~/.pki/nssdb`), not only the system store | Run both commands from the success dialog (`update-ca-certificates`, then `certutil -d sql:$HOME/.pki/nssdb -A …`), then restart Obsidian |
| `ERR_TLS_CERT_ALTNAME_INVALID` / certificate SAN lacks the address | The certificate was issued for another hostname | Re-issue it with the address you enter (`192.168.1.5`, a hostname, …) in the SAN, or use a loopback address |
| Phone still says the certificate is untrusted after installing it | iOS: the profile is installed but not enabled under Certificate Trust Settings. Android: the file went in as a VPN/other profile, or only into user credentials while the browser still checks the system store. Also: every "Generate & fill" replaces the certificate, so an older rootCA.pem stops matching | iOS: Settings → General → About → Certificate Trust Settings → enable the root. Android: reinstall it as a "CA certificate" (not VPN) and check the phone's clock. Re-send the latest Desktop rootCA.pem after regenerating |
| Obsidian panel is blank after switching to the LAN HTTPS address | The Windows trust store lacks the rootCA (older plugin version, or the auto-install failed) — browsers offer "proceed anyway", iframes do not | 2.9.2+ installs it automatically; otherwise import Desktop `rootCA.pem` into the current user's Trusted Root Certification Authorities and restart Obsidian |
| Phone loses the connection after a while | The computer went to sleep or hibernated — the phone only reaches a running DSH | Disable sleep while the phone is in use: Settings → System → Power & battery → Screen and sleep → Never; on laptops also disable “sleep when closing the lid”, or keep it plugged in |
| After "Reset endpoint defaults" an external browser tab still shows the old https LAN address | A browser tab's URL cannot be rewritten by the plugin; only the Obsidian panel is reloaded | Close that tab and reopen the default address with "Open DSH in browser" (the panel already switched back to 127.0.0.1 automatically) |
| "No LAN IPv4 address found" when generating | This machine has no Wi-Fi/Ethernet interface with a private IPv4 (hotspot-only, VPN-only, or all interfaces internal) | Connect to the LAN and retry; or keep the loopback setup and issue a certificate whose SAN contains the IP your phone can reach |
| `https` selected but the service still starts as `http` | Certificate or key empty, or the startup command already carries conflicting TLS flags | Fill both TLS fields (the plugin appends `--tls-cert/--tls-key` to the command); remove any conflicting flags you wrote yourself |
| `unknown option '--host'` / `'--tls-cert'` when the service starts | The installed DSH predates 0.2.1-rc.2, which added these flags | Update DSH, or keep the default loopback/http here (a custom command with these flags only works after upgrading) |
| Custom `--host` but the plugin still probes 127.0.0.1 | The service address setting was not updated | Enter the same address under Service address |
| After filling the phone-access config the service won't start, and "Open DSH in browser" still shows `http://127.0.0.1:3080` | The startup command was a detected default such as `dsh web --port {port} --no-open`; ≤2.9.1 used it verbatim, so the host/TLS settings were silently ignored | 2.9.2+ appends the missing `--host` / `--tls-cert` / `--tls-key` automatically — update the plugin and restart the service. On 2.9.1 or older, clear the Startup command field (or add those flags yourself) before restarting |
| A DSH instance started in a terminal can't be used in the panel | The embed token is only captured from a process the plugin launched | The plugin can still detect it and open it in a browser; the embedded panel needs a plugin-launched service — Restart service takes the port over |
| `Could not resolve host` / update fails | github.com blocked or flaky | Set the update mirror URL, or check the network |
| Updating DSH seems to hang for minutes | npm has to write ~1.1 GB across ~95k files into the global prefix — measured 688 s even with a fully warm cache (network is not the bottleneck) | Not stuck: the dialog now shows elapsed time and the expected 5–12 minutes. Let it finish; a single stalled CDN tarball is now retried (120 s timeout) instead of waiting ~7 minutes |
| npm global install hangs at the end | Known npm behavior on this package | Verify by reading the installed package's `package.json` version, not the console |

### Architecture & development
```
src/
├── main.ts · settings.ts · view.ts        # entry & commands; settings tab; iframe panel
├── service-endpoint.ts                    # service address / protocol / TLS endpoint
├── cert-gen.ts · mobile-access-modal.ts   # self-signed certificate generation; phone-access dialogs
├── service-manager.ts                     # probe / spawn / restart, port-owner cleanup
├── dsh-api.ts · bridge.ts · bridge-toggle.ts · bridge-info-modal.ts  # local RPC; bridge package; master switch; paths/safety dialog
├── active-file.ts · backup-repair.ts · backup-repair-modal.ts        # active-note state; durable backup + chat/config repair; dialogs
├── kill-dsh-modal.ts                                               # explicit stop-DSH confirmation (port / all)
├── node-runtime.ts · node-version.ts · installer.ts · updater.ts     # matching Node download; one-click install; update check
├── session-repair.ts · startup-profiler.ts · changelog.ts            # repair engine / timing log / changelog
├── dsh-home.ts · task-progress-modal.ts · i18n.ts · win-exec.ts      # DSH_HOME resolution; generic progress; zh/en dictionary; .cmd wrapper
└── compat.ts · compat-diff.ts              # verified DSH range + read-only seam fingerprint
```

```bash
npm run dev            # esbuild watch mode
npm run build          # production build + install into .obsidian/plugins/dsh-harness
npm test               # unit tests
npm run typecheck      # tsc --noEmit
npm run release:check  # full gate: tests + lint + typecheck + review checks

# optional verification harnesses (need an isolated DSH install; usage in each script header)
node scripts/verify-embed.mjs <dsh-bin.js> <isolated-home> auth      # panel embedding auth matrix
node scripts/verify-profile.mjs --bin <dsh-bin.js>                   # multi-profile / process-safety suites
node scripts/verify-setdraft-e2e.mjs --bin <dsh-bin.js>              # bridge client half end-to-end (real Chrome)
node scripts/verify-at-source-e2e.mjs --bin <dsh-bin.js>              # native @obsidian source end-to-end (real Chrome)
node scripts/verify-endpoint-tls.mjs                                 # iso home: https + IPv4/IPv6 endpoint end-to-end
python scripts/sandbox_ui_test.py                                   # real iframe checks (Playwright + Chrome)
```

### Credits
Thanks to the [DeepSeek](https://github.com/deepseek-ai/deepseek-harness) and [Obsidian](https://obsidian.md) open-source teams — the open, shared spirit of the internet makes tools like this possible; and to [Claudian](https://github.com/YishenTu/claudian), whose select-and-send design inspired this plugin's bridge. 
Thanks to [@chichilatte](https://github.com/chichilatte) for diagnosing and fixing the permanent 401 after first install / temp cleanup.

---

<a id="zh"></a>

## 中文

一个在 Obsidian 里**运行、连接和管理 DeepSeek Harness（DSH）**的桌面插件：内嵌原生 Web UI、托管本机服务、双向桥接笔记与 DSH；不改 DSH 源码（走官方扩展缝），无需命令行，默认经本机回环连接。

### 功能
- **一键配置 + 匹配 Node**：自动安装或识别 DSH，缺失的 git / pnpm 自动装好，并在同一键流程中准备满足目标 DSH `engines.node` 的 Node（复用本机可用版本，或下载经 SHA256 校验的便携版），进度条实时可见；**不再有单独的 Node 下载按钮/设置行**。
- **静默运行**：DSH 服务后台启动、无控制台窗口；崩溃自动检测，一键重连。
- **原生 Web UI**：iframe 直接嵌入真实 DSH 界面，0.5×–2.0× 缩放，外观跟随主题。
- **双向桥接**：笔记里框选文字 → 自动向 DSH 聊天框注入隐式信息行（精确行:列 + 字数，不含原文），由 DSH 自行读取文件处理；DSH 产物在 Vault 内点击即在 Obsidian 打开（对话里的文件路径、改动文件卡片、产物卡片均适用）。
- **桥接说明与总开关**：总开关可彻底关闭桥接（关闭前弹窗列出会失去的插件功能）；说明弹窗给出安装位置概览（完整路径随机器/DSH_HOME/Profile 而异，不逐一列出）、功能清单与无病毒/无攻击性声明。
- **当前笔记关联与原生 @ 菜单**：面板打开时监视 Obsidian 当前笔记，只对面板当前连接的 DSH 会话生效，面板关闭或 Obsidian 退出后约 10 秒自动失效，其它 DSH 会话不受影响。**自动关联当前笔记**开启时，连接会话保持一行 `[Obsidian 当前笔记] <绝对路径>`（不传正文），用户说「这篇/当前笔记」时模型可直接定位；关闭时不常驻注入，只在选区发送、DSH `@` 引用，或消息明确写到「当前笔记/当前文件/@当前笔记/@当前文件」时按需提供路径。打开开关更利于模型准确定位，但同一会话的无关任务也会看到这一行；关闭可减少无关上下文干扰，但模型可能不知道你指哪篇，模糊的「这篇」可能无法识别甚至自行猜测。关闭自动关联后，在 DSH 输入 `@` 时候选列表仍默认把 Obsidian 当前笔记排在第一位并标记「推荐 · 当前笔记」，选中即插入精确文件引用。在 DSH 输入框输入 `@` 会列出 Obsidian 当前笔记与已打开笔记，继续输入关键词可搜索 Vault 内文本笔记并插入文件引用；也可用命令面板「引用当前笔记（@ 到 DSH）」填入 `@"绝对路径"`。Vault 写入权限按当前连接会话由 sandbox 实际控制（与自动关联开关独立，不再写入提示词），由 DSH 工具直接改文件。
- **快捷键透传与自愈**：面板内仍响应 Obsidian 全局快捷键；DSH 或插件更新后自动重写桥接、按新凭证重载面板。
- **多 Profile 共存 + 独立数据目录**：面板可绑定另一个 profile（如 test），或设置独立 `DSH_HOME`，让 sessions、storages、profiles 与已装插件与默认实例隔离。
- **重装钉住实测上界、只认官方包**：一键安装/重装固定安装实测适配版本（3.3.3 为 DSH 0.3.0-rc.2）；更新通道可选（仅正式版 / 跟随主推 rc & beta / 含 alpha），第三方同名 npm 包不会被当成本体。
- **备份与修复拆成两步**：「一键备份」把聊天记录、插件与配置复制成持久全量备份（永不被自动轮换覆盖）；「从备份修复」填入或从列表选择一份已有备份，以它作为恢复来源修复聊天记录与配置（修复前先为当前状态留保险备份）；格式更旧的会话留给 DSH 自行迁移。
- **结束 DSH 进程**：可只结束当前端口的 DSH，或本机全部 DSH 进程（含桌面版/外部实例），结束后保持停止；面板显示「已手动结束」，点「唤醒干活」或设置页「重启服务」才恢复；不会误杀无关 Node 进程。
- **适配判定静默呈现**：版本、桥接是否真正生效，以及高于上界时的只读触点自检，结论只写在状态横幅与设置页文字里，不弹窗。
- **自定义服务地址与原生 HTTPS**：可对齐 DSH 绑定的本机地址（IPv4/IPv6，经 `--tls-cert/--tls-key` 启用 https），详见「主要设置」。
- **一键手机访问**（「服务运行 → 服务端点与远程访问」内的远程访问子块，复用当前端点与端口）：自动生成本机 HTTPS 自签证书并填好局域网地址 / 协议 / 证书 / 私钥路径，把 `rootCA.pem` 放到桌面，手机浏览器即可远程访问；生成前有风险提示，成功后按 iOS / 安卓步骤安装信任，可一键恢复默认端点。手机使用期间电脑需保持开机、不睡眠、保持 Obsidian 打开或开启「进程独立常驻」。
- **报错可读、启动更快**：失败时给出原因 + 一键重连 /「询问 AI 如何修复」；能力探测结果缓存，设置 →「诊断」有启动耗时记录。

### 环境要求与安装
- Obsidian **桌面版 v1.7.2+**（Windows / macOS；**Linux 为预览支持**，见下方「Linux（Ubuntu / Debian）说明」）。
- DSH 本体：插件可一键安装（git / pnpm 缺失自动补齐，Node 自动复用或下载，官方源被墙走镜像）。**实测适配区间：DSH 0.1.5-rc.1 ~ 0.3.0-rc.2**；0.1.2–0.1.4 已知不兼容，超出区间不承诺。DSH 0.3.0 要求 Node `^24.22.3 || >=26.13.1`，一键配置/重装时会自动准备匹配的 Node。
- DSH 模型 API key：默认 DeepSeek 官方 API；可配置任意 OpenAI/Anthropic 兼容端点（含本地模型）。
- 安装：商店（设置 → 第三方插件 → 浏览 → 搜「DeepSeek Harness」）；本机已有 DSH 时启用插件后点「一键检测配置」；源码构建（`npm install && npm run build`，装到 `.obsidian/plugins/dsh-harness/`）。

**Linux（Ubuntu / Debian）说明。** 插件在 Linux 上的运作方式与 macOS 一致：服务以独立 `setsid` 进程组拉起（无需隐藏控制台）、按进程组停止、面板嵌入同一个带 token 的地址。需要准备：
- **目标 DSH 要求的 Node.js**（`node -v` 确认）：DSH 0.3.0 要求 Node `^24.22.3 || >=26.13.1`；一键安装可在 `~/.dsh-obsidian/node` 准备匹配的便携 Node，也可自行用 nvm/NodeSource 安装。
- **git / pnpm**：缺失时一键安装会用 `npm install -g pnpm`，并给出 git 的 `apt / dnf / pacman` 命令（**不会**替你执行 sudo）。
- **`npm i -g` 报 `EACCES`**：全局前缀不可写（node 由 root 安装）。改用 nvm 管理的 Node，或 `npm config set prefix ~/.local`。
- **手机 / 局域网 HTTPS**：Linux 的证书信任有两处，成功弹窗里的两条命令都要执行——`sudo cp ~/Desktop/rootCA.pem /usr/local/share/ca-certificates/dsh-harness.crt && sudo update-ca-certificates`，以及 `certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n dsh-harness -i ~/Desktop/rootCA.pem`（缺 certutil 先 `sudo apt install -y libnss3-tools`）。Electron/Chromium 读 NSS 用户库，只做系统信任不够。
- 预览状态：Linux 链路已经过代码级核对（无平台门禁、POSIX 分支逐条审计、CI 的 `npm test` 本身跑在 Linux 上），但本项目尚未在真实 Ubuntu 硬件上验收。

### 主要设置
| 设置 | 默认 | 说明 |
|------|------|------|
| 界面语言 | 跟随 Obsidian | 中文 / English，其他系统语言回退英文 |
| 服务地址 | 127.0.0.1 | 面板连接的端点主机，须与 `dsh web --host` 一致：本机 IPv4 或 IPv6 字面量（`127.0.0.1`、`192.168.1.5`、`::1`），不带协议/端口/通配地址；非回环地址会把 DSH 暴露到局域网（须 https + 可信网络） |
| 服务端口 | 3080 | DSH Web GUI 监听端口（与地址、协议共同组成端点） |
| 服务协议 | http | `http` / `https`；https 需填下面证书与私钥路径（DSH 0.2.1-rc.2 的 `--tls-cert` / `--tls-key`），leaf 与 CA 分离时可另填可选 CA 路径 |
| HTTPS 证书 PEM | 空 | 证书 PEM 的**文件路径**（不是内容）。作为 `--tls-cert` 交给 DSH；未填独立 CA 路径时也作插件校验锚点。应含 leaf；私有 CA 场景请另填下方 CA 路径，或把 CA 拼进同一文件（leaf 在前，形成完整链） |
| HTTPS 私钥 PEM | 空 | 私钥 PEM 的**文件路径**（不是内容），与证书成对；作为 `--tls-key` 交给 DSH |
| CA 证书 PEM（可选） | 空 | 签发 CA / 根证书 PEM 的**文件路径**，**仅**用于插件自身 HTTPS 校验，不传给 DSH。适用于 mkcert 等 leaf（`cert.pem`）与根证书（`rootCA.pem`）分离的场景；留空＝沿用「HTTPS 证书 PEM」作校验锚点 |
| DSH Profile（配置档） | web | 下拉选已有 profile 或输入新名（切换前确认）；非 web 档基于 web 模板代建、装桥接、独立端口拉起；内置档名（acp / headless / sdk / sdk-minimal）不可代建 |
| DSH 数据目录（DSH_HOME） | 空（`~/.dsh`） | 留空＝跟随环境变量/默认 `~/.dsh`；填独立目录（如 `~/.dsh-obsidian`）后，面板实例的 sessions、storages、profiles 与已装插件全部落在该目录，与默认实例隔离。只切换 Profile 不会自动隔离数据，需要独立数据时请在这里填目录；切换会重启服务，旧目录不删除 |
| 离线自动启动 / 进程独立常驻 | 开 / 开 | 服务运行按「启动行为 → 启动命令 → 服务端点与远程访问」排列，启动行为置顶：打开面板时端点无服务则拉起；关闭自动启动后，仍可点面板「唤醒干活」或「重启 DSH 服务」启动一次；常驻开启时 Obsidian 退出后 DSH 继续运行，常驻关闭时直接关闭窗口也会让 DSH 随 Obsidian 退出。两项对当前服务即时生效，不重启、不打断任务 |
| 启动等待时间 | 300 秒 | 启动/重启服务时等待端口就绪的上限（60–600 秒）；首次启动可能需要 1–2 分钟；只影响等待端口，不改变面板加载预算 |
| 启动命令 / 工作目录 | 空 | 留空＝由插件按上面的地址/端口/协议生成命令；填入则保留你的参数，插件只补缺失的 `--host` / `--tls-cert` / `--tls-key`（已有同名参数以命令为准）。一键安装用全局 CLI 时工作目录取 Vault 根（全新数据目录的默认工作区即 Vault）；原生 @ 菜单会列出当前/已打开笔记并搜索全库，不受 DSH 当前工作区限制（「引用当前笔记」命令与 `@"绝对路径"` 同样可用）；仓库形态仍用仓库目录 |
| 一键安装 DSH 本体 | 按钮 | 先准备匹配 Node → 装依赖 → 克隆（实时百分比）→ 装依赖（进度条）→ 自动配置；装完钉住实测适配上界（3.3.3 为 DSH 0.3.0-rc.2）的全局 CLI；克隆地址可换代理镜像 |
| DSH 更新 | 跟随官方发布 | 启动后自动检查（默认 24 小时至多一次）+ 通道：仅正式版 / 跟随官方发布（含 rc、beta）/ 含 alpha；只有官方 GitHub 仓库已发布为 release 的版本才会被提示——npm 抢先收到预发布（`next` 标签）不推送；官方 release 查询不通时回退按 npm 判定，同行可手动检查、自定义更新镜像，绝不静默安装。安装/重装固定钉住实测上界，更新通道用于升级到更新的正式/预发布版本 |
| 当前适配状态 | 行 | 显示版本与判定（已适配 ✓ / 已知不兼容 ✗ / 旧版或新版本 ⚠ / 桥接未生效 / 版本未能核验），同行可「重新检查」；只呈现文字，不弹窗 |
| 一键备份 | 按钮 | 创建持久手动全量备份（聊天记录、附件、技能、插件与配置，永不被自动轮换/覆盖）；备份时短暂停服保证快照一致，完成后自动重启；只复制数据 |
| 从备份修复 | 按钮 + 输入框 | 填入或从列表选择已有备份目录，以它作为恢复来源修复聊天记录与配置（损坏/缺失的配置优先用它）；修复前先为当前状态新建保险备份；格式更旧的会话留给 DSH 自行迁移 |
| 结束 DSH 进程（保持停止） | 按钮 | 显式结束 DSH 并保持停止：可选仅当前端口（DSH 身份校验）或本机全部 DSH（含桌面版/外部实例，不误杀无关 Node）；操作前确认，点唤醒/重启才恢复 |
| 插件信息 | 行 | 插件版本、内置更新日志与 DSH 适配说明弹窗、「检查插件更新」、GitHub 主页；DSH 更新日志指向其 Releases 页 |
| 底部垫高 | 20px | 状态栏遮挡面板底部时留白（0–30px） |
| 快捷键透传 | 开 | 面板内仍响应 Obsidian 全局快捷键 |
| 桥接总开关 + 说明 | 开 / 链接 | 关闭桥接会先弹窗列明失去的功能，确认后摘除补丁与包链接；「桥接说明」给出安装位置概览（不列每台机不同的完整路径）、功能与无病毒/无攻击性声明 |
| 双向桥接 | 开 / 自动发送 | 笔记框选 → DSH 聊天框（隐式信息行，DSH 据此判读取材／就地改写／仅定位，选标题则按整节）；DSH 产物 → Obsidian：取消 / 自动发送 / 右键发送 |
| 自动关联当前笔记 | 开 | 监视 Obsidian 当前打开的笔记，把路径/字数（不传正文）作为 DSH 上下文；桥接开启时 DSH 输入 `@` 列出当前/已打开笔记，关键词搜索全库；也可用命令面板「引用当前笔记（@ 到 DSH）」 |
| 允许 DSH 写入当前 Vault | 开 | 仅为当前 DSH 会话注册 Vault 可写根，只影响 DSH 文件工具（不扩大终端/子进程权限）；关闭后沿用 DSH 默认权限 |
| 远程访问配置 | 按钮 + 链接 | 位于「服务运行 → 服务端点与远程访问」卡片内的远程访问子块（复用当前端口）：「生成并填入」生成自签 HTTPS 证书（桌面 `rootCA.pem`），**Windows 下自动装入当前用户「受信任的根证书颁发机构」（免管理员；macOS 需手动）**，并填好服务地址（局域网 IPv4）/ 协议 / 证书 / 私钥，供同一局域网内的手机、平板或其它电脑浏览器访问本机 DSH；复用当前端点与端口，不另开端口，也不改启动行为；手机访问期间请保持 Obsidian 打开或开启「进程独立常驻」；行内「手机远程访问示例」以示例形式串起场景 → 步骤（生成 → 信任 rootCA.pem → 重启 → 复制 token 链接 → 手机打开）→ 结果 → 边界与风险（含电脑需保持开机、不睡眠）；「恢复默认端点」退回 127.0.0.1 / http / 空路径，**自动重启服务并刷新面板**，证书文件保留、已安装的信任不撤销（外部浏览器里已打开的旧页面需手动关闭重开） |
| 连接地址 | 行 + 按钮 | 位于「服务运行 → 服务端点与远程访问」卡片末尾：显示插件**实际会连**的端点（`http(s)://host:port`），并做一次只读 TCP + `GET /` 检查：未启动 / 超时 / 证书未受信任、地址不匹配或已过期（附原始 TLS code） |
| 诊断 | 日志 | 启动耗时记录（最近 5 次）：插件加载 → 服务探测 → 服务启动 → 面板就绪 |

### 隐私与数据使用
- **插件层**：插件不含 DSH 实现，经本机 HTTP(S) 访问 DSH——默认走本机回环，可按设置改为本机其他绑定地址；插件自身外网请求只有你主动触发的（克隆 DSH、检查更新）。无遥测、无第三方中转。
- **桥接层**：桥接是写入当前 DSH Profile 的本地补丁层插件，位于 `DSH_HOME` 下当前 Profile 的桥接目录（默认 `~/.dsh`，可改），并在该 Profile 的补丁文件增一条条目；完整路径随机器、DSH_HOME 与 Profile 而异。它只向 DSH 页面注入本地脚本、只与本机 DSH 服务通信。不包含病毒、木马、后门或攻击性代码，不进行未授权访问、提权、静默下载或数据外传，也不发送遥测。说明弹窗给出安装位置概览（不列完整路径）与安全声明；关闭总开关会摘除补丁条目与包链接。
- **当前笔记上下文与 @ 菜单**：面板打开且桥接开启时，只把当前笔记的路径与字数写入 `active-file.json`（不写正文）；原生 @ 菜单只把文本笔记的路径与标题（当前/已打开列表 + 全库目录，不含正文）发给本机 DSH 页面，数据不出本机。正文仅在 DSH 文件工具需要时由模型读取。会话级写入授权只影响 DSH 文件工具（不改变终端/子进程权限），可随时关闭。插件自身不写回笔记正文；DSH 工具写盘后由 Obsidian 自动重载。
- **DSH 层**：DSH 是 AI agent 框架，执行任务时按需发起外网请求（模型 API、工具/网页），内容取决于任务本身。
- **数据流向由你掌控**：模型请求发往你配置的 provider（默认 DeepSeek 官方 API；OpenAI-completions/Responses、Anthropic-messages，或本地模型如 Ollama/vLLM，此时数据不出本机）；Vault 索引、会话记录与 API key 均存本机。
- **局域网暴露**：绑定非回环地址会把 DSH 暴露到你的网络，须启用 https 且仅在可信网络使用。

### 故障排查
| 症状 / 报错原文 | 原因 | 修复 |
|-----------------|------|------|
| 面板打不开 | 工作目录不对、`pnpm` 不在 PATH、端口被占用，或服务地址/协议与运行实例不一致 | 错误视图给出原因与可复制的手动启动命令；同时核对服务地址与 `dsh web --host` 一致 |
| `spawn dsh ENOENT` /「找不到 dsh」 | Windows 下 npm 系 `.cmd` shim 无法被 Node 直接执行；Linux/macOS 下 Obsidian 的 PATH 里没有 Node/pnpm 目录 | 插件已内置 Windows `cmd.exe` 包装，其他平台会合并登录 shell 的 PATH；重载插件（彻底重启 Obsidian）。Linux 仍失败时用 NodeSource/nvm 安装匹配目标 DSH 的 Node，或运行「一键配置 DSH」（会自动准备匹配 Node） |
| 更新后服务起不来，或 DSH 报 Node 版本错误 | 已装 Node 低于目标 DSH 的 `engines.node`（0.3.0 要求 `^24.22.3 || >=26.13.1`） | 运行「一键配置 DSH」或「卸载并重装 DSH」；同一键流程会自动准备匹配的便携 Node（无单独 Node 按钮） |
| `EADDRINUSE` / 端口 3080 被占用 | 残留 DSH 进程占着端口 | 设置 →「快捷功能」→「重启 DSH 服务」 |
|「桥接未就绪，改为直接发送」 | 桥接脚本尚未注入面板 | 设置 →「快捷功能」→「重启 DSH 服务」（插件更新后先彻底重启 Obsidian） |
| DSH 升级后聊天记录缺失 / 某个会话打不开 | DSH 各版本间会话格式漂移 | 设置 →「快捷功能」→ 先「一键备份」，再「从备份修复」（选择刚生成的备份目录）；格式更旧的会话直接打开由 DSH 自行迁移 |
| 升级/重启后 `dsh web authentication required` | 启动 token 每进程重新生成，缓存的是旧凭证 |「重启服务」，面板会按新凭证重载 |
| DSH 升级到插件尚未适配的新版本后内嵌面板不可用（iframe 里是 `dsh web authentication required`） | 插件的嵌入适配还没跟上该版本（如 0.2.2 把首页鉴权改成了 Fetch 请求） | 不可用页面上有「回退到适配版本 DSH」：确认后自动安装已验证版本并重启服务；期间可先用「在浏览器打开 DSH」 |
| DSH 能读当前笔记但写入失败（`FS_SANDBOX_DENIED`） | Vault 不在 DSH 会话工作区内，且未开启写入授权 | 打开「允许 DSH 写入当前 Vault」（或把工作目录/Vault 设为工作区），也可使用 DSH 原生审批；必要时重启会话 |
| DSH 里输入 `@` 没有 Obsidian 候选 | 桥接未开启、桥接文件未安装，或开启/更新后未重启服务 | 设置 →「桥接」：打开总开关、点「重新写入」，再重启 DSH 服务（默认 auto 模式会装 package/客户端半）；也可用命令面板「引用当前笔记（@ 到 DSH）」插入 `@"绝对路径"` |
| 框选发送 / 打开产物 / 当前笔记关联突然失效 | 桥接总开关被关闭，或切换后未重启 DSH 服务 | 设置 →「桥接」→ 打开「启用桥接」并重启 DSH 服务；点「桥接说明」可查看安装位置概览与开关/安装状态 |
| 需要只结束 DSH 而不重启（例如残留后台进程） | — | 设置 →「快捷功能」→「结束 DSH 进程（保持停止）」→「结束进程」（或命令面板「结束 DSH 进程（保持停止）」）；选择仅当前端口或本机全部；结束后保持停止，点唤醒/重启才恢复 |
| TLS 证书未受信任（`DEPTH_ZERO_SELF_SIGNED_CERT` / `SELF_SIGNED_CERT_IN_CHAIN` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE`） | 插件自校验读的是设置里的 PEM，不读 Windows 系统信任库；「导入系统信任根」只解决浏览器/iframe。mkcert 这类 leaf 与 CA 分离时，只把 `cert.pem` 填进证书框，链校验会失败 | 自签单证书：把同一份 PEM 填进「HTTPS 证书 PEM」。leaf + CA 分离：在「CA 证书 PEM（可选）」填 `rootCA.pem`，或把 `cert.pem` 与 `rootCA.pem` 拼成 fullchain（leaf 在前）填进证书框。另需把根证书导入系统信任根，内嵌面板才能加载 |
| Linux：生成 HTTPS 配置后面板仍报证书错误 | Linux 的 Electron/Chromium 校验 NSS 用户库（`~/.pki/nssdb`），只做系统信任不够 | 按成功弹窗的两条命令执行（先 `update-ca-certificates`，再 `certutil -d sql:$HOME/.pki/nssdb -A …`），然后重启 Obsidian |
| `ERR_TLS_CERT_ALTNAME_INVALID` / 证书 SAN 不含所填地址 | 证书是给别的主机名签发的 | 用你填写的地址（如 `192.168.1.5`、主机名）重签并把地址写入 SAN，或改用回环地址 |
| 手机装完 CA 后仍提示证书不受信任 | iOS：描述文件装了但没在「证书信任设置」里打开开关；安卓：证书装成了 VPN/其它类型，或只进了用户凭据而浏览器仍校验系统库；另外每次「生成并填入」都会换新证书，旧 rootCA.pem 会失效 | iOS：设置 → 通用 → 关于本机 → 证书信任设置 → 打开该根证书；安卓：重装为「CA 证书」（不是 VPN），并确认手机时间正确；重新生成后要把桌面最新的 rootCA.pem 再装一次 |
| 切到局域网 HTTPS 地址后 Obsidian 面板白屏 | Windows 信任库里没有该根证书（旧版本或自动导入失败）——浏览器可以「继续访问」，iframe 没有这个入口 | 2.9.2+ 会自动导入；否则手动把桌面 rootCA.pem 装入当前用户「受信任的根证书颁发机构」，再重启 Obsidian |
| 恢复默认端点后，外部浏览器标签页仍是旧的局域网 https 地址 | 插件无法改写别的标签页 URL，面板会自动刷新但外部标签页不会 | 关闭该标签页，用「在浏览器打开 DSH」重新打开默认地址（面板已自动切回 127.0.0.1） |
| 更新 DSH 时进度条停着好几分钟不动 | npm 要把约 1.1 GB、9 万多个文件写进全局目录——本机**缓存全热**的离线安装仍需 688 秒，网络不是瓶颈 | 不是卡死：弹窗现在显示已用时，并预先说明「通常 5–12 分钟」；单个 CDN 包卡顿改为 120 秒超时后重试（不再干等 7 分钟） |
| 手机用一段时间后连不上 | 电脑进入了睡眠/休眠（手机只能访问运行中的 DSH） | 手机使用期间关闭睡眠：设置 → 系统 → 电源和电池 → 屏幕和睡眠 → 「从不」；笔记本同时关闭「合盖睡眠」或保持插电 |
| 生成时提示「未找到本机局域网 IPv4 地址」 | 本机没有带私有 IPv4 的 Wi-Fi / 有线网卡（仅热点、仅 VPN，或网卡都处于内部状态） | 连上局域网后重试；或保持回环配置，自行签一张 SAN 含手机可达 IP 的证书 |
| 选了 https，服务仍以 http 启动 | 证书或私钥为空，或启动命令里已写了冲突的 TLS 参数 | 补全两项 TLS 设置（插件会把 `--tls-cert/--tls-key` 补进启动命令）；把自己写的冲突参数删掉 |
| 启动时报 `unknown option '--host'` / `'--tls-cert'` | 本机 DSH 低于 0.2.1-rc.2，尚无这些参数 | 升级 DSH；升级前把服务地址/协议保持默认回环 + http（自行在命令里写这些 flag 也要先升级） |
| 自定义 `--host` 后插件识别不到 | 设置里的服务地址没同步改 | 在「服务地址」填同一个地址 |
| 填完远程访问配置后服务起不来、「在浏览器打开」仍是 `http://127.0.0.1:3080` | 启动命令是检测写入的默认形态（如 `dsh web --port {port} --no-open`），2.9.1 及更早按原样使用，导致服务地址/TLS 设置被忽略 | 升级到 2.9.2+（自动补 `--host` / `--tls-cert` / `--tls-key`）后重启服务；或清空「启动命令」再重启（也可自己把这些参数写进命令） |
| 用户自己在终端启动的 DSH 无法用于面板 | 嵌入 token 只能从插件拉起的进程日志捕获 | 插件能识别它并在浏览器打开；内嵌面板需由插件拉起服务——用「重启服务」接管端口 |
| `Could not resolve host` / 更新失败 | github.com 被墙或不稳定 | 填「更新镜像地址」，或检查网络 |
| npm 全局安装收尾挂起 | 该包的已知 npm 行为 | 以安装后 `package.json` 的版本为准验证，而非控制台输出 |

### 架构与开发
```
src/
├── main.ts · settings.ts · view.ts        # 入口与命令；设置页；iframe 面板
├── service-endpoint.ts                    # 服务地址 / 协议 / TLS 端点
├── cert-gen.ts · mobile-access-modal.ts   # 自签证书生成；远程访问配置弹窗
├── service-manager.ts                     # 探活 / 启动 / 重启，清理端口占用
├── dsh-api.ts · bridge.ts · bridge-toggle.ts · bridge-info-modal.ts  # 本机 RPC；桥接独立包；总开关；路径/安全说明弹窗
├── active-file.ts · backup-repair.ts · backup-repair-modal.ts        # 当前笔记状态；持久备份 + 会话/配置修复；弹窗
├── kill-dsh-modal.ts                                                # 结束 DSH 进程确认（当前端口 / 全部）
├── node-runtime.ts · node-version.ts · installer.ts · updater.ts     # 匹配 Node 下载；一键安装；更新检查
├── session-repair.ts · startup-profiler.ts · changelog.ts            # 修复引擎 / 启动打点 / 更新日志
├── dsh-home.ts · task-progress-modal.ts · i18n.ts · win-exec.ts      # DSH_HOME 解析；通用进度弹窗；中英词典；.cmd 包装
└── compat.ts · compat-diff.ts              # 实测适配区间 + 只读触点指纹
```

```bash
npm run dev            # esbuild 监听模式
npm run build          # 生产构建并安装到 .obsidian/plugins/dsh-harness
npm test               # 单元测试
npm run typecheck      # 类型检查（tsc --noEmit）
npm run release:check  # 全量门禁：测试 + lint + 类型检查 + 审核风格校验

# 可选验证脚本（需隔离的 DSH 安装；用法见脚本头部注释）
node scripts/verify-embed.mjs <dsh-bin.js> <隔离 home> auth              # 面板嵌入认证矩阵
node scripts/verify-profile.mjs --bin <dsh-bin.js>                       # 多 profile / 进程安全套件
node scripts/verify-setdraft-e2e.mjs --bin <dsh-bin.js>                  # 桥接客户端半端到端（真实 Chrome）
node scripts/verify-at-source-e2e.mjs --bin <dsh-bin.js>                 # 原生 @obsidian 候选源端到端（真实 Chrome）
node scripts/verify-endpoint-tls.mjs                                    # 隔离 home：https + IPv4/IPv6 端点端到端
python scripts/sandbox_ui_test.py                                       # 真实 iframe UI 检查（Playwright + Chrome）
```

### 致谢
感谢 [DeepSeek](https://github.com/deepseek-ai/deepseek-harness) 与 [Obsidian](https://obsidian.md) 开源团队——开放、共享的互联网精神让这样的工具得以诞生；感谢 [Claudian](https://github.com/YishenTu/claudian)，本插件「框选发送」的交互灵感源自其设计。感谢 [@chichilatte](https://github.com/chichilatte)：定位并修复「首装/清理临时目录后拿不到启动令牌」导致的永久 401。
