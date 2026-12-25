/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs (os/path) are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
import { addIcon, App, Editor, getLanguage, MarkdownView, Modal, Notice, Plugin, Setting } from 'obsidian'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { prewarmLoginShellPath } from './exec-env'
import { applyNoOpenAdaptive, DshServiceManager, detectStartupCommand, ensureProfile, killDshProcesses, killPortOwner, listDshProcesses, managedPidsForPort, portOwnerPids, probeBridgeInjected, probeNoOpenSupportAsync, probePanelNeedsAuth, repoStartupTail, type DshProcessInfo, type DshServiceState } from './service-manager'
import { adaptedRangeLabel, compatIssue, DSH_ADAPTED_MAX_TESTED, fallbackTargetFor, judgeDshCompat, repairCapabilityLimited, type BridgeHealth, type CompatSnapshot, type DshCompatLevel } from './compat'
import { runSeamScan, seamLineFor, seamScanApplicable, COMPAT_BASELINE_VERSION, type SeamScanResult } from './compat-diff'
import { CompatNoticeModal } from './compat-modal'
import { isReservedProfile, listProfiles, nonWebProfileInCommand, normalizeProfile, VALID_PROFILE_RE } from './profile'
import { readGlobalDshVersion, type DshVersionSource } from './dsh-identity'
import { DEFAULT_SETTINGS, DshSettingTab, MIN_AUTO_CHECK_HOURS, normalizeUpdateChannel, resetEndpointSettings, type ConnectionMode, type DshPluginSettings, type ServiceConnectionResult } from './settings'
import { bridgeInteractionMigrationNeeded, installModeFor, normalizeBridgeInputMode, normalizeBridgeInteractionSettings } from './bridge-mode'
import { DshView, DSH_VIEW_TYPE } from './view'
import { detectDshConfig, dshRepoCandidates, isDshRepo, locateDshRepoDir } from './detector'
import { checkCliUpdate, checkDshUpdates, checkPluginUpdate, classifyDshTarget, compareVersions, gateByRelease, getCliDshVersion, getLocalDshVersion, isKnownIncompatibleDsh, pullCliUpdate, pullDshUpdates, type UpdateCheckResult } from './updater'
import { InstallProgressModal, UpdatingModal } from './install-progress-modal'
import { DEFAULT_DSH_REPO_URL, ghProxyMirrorFor, installDsh, startupCommandForInstall } from './installer'
import { backupBeforeUpgrade, backupDshData, backupManualDshData, countSessionLogs, defaultBackupScanRoots, defaultCleanupBackupDir, defaultManualBackupDir, formatBytes, listDshBackups, restoreDshData, uninstallGlobalCli, wipeDshRuntime, type BackupResult } from './cleanup'
import { CleanReinstallModal, CleanupResultModal } from './cleanup-modal'
import { backupAndRepairDshData, type BackupRepairResult, type DshRepairProgress } from './backup-repair'
import { BackupOnlyConfirmModal, BackupOnlyResultModal, BackupRepairResultModal, RepairFromBackupModal } from './backup-repair-modal'
import { listSessions, resolveTargetSession, resetDshApiSession, sendTextToSession } from './dsh-api'
import { StartupProfiler } from './startup-profiler'
import { type BridgeInstallMode, type BridgeInstallResult, embedFrameUrl, hotkeyToPassthroughKey, isBridgeInstalled, writeBridgeFiles } from './bridge'
import { inspectBridgeLink, type BridgeLinkState } from './bridge-link'
import { bridgeStateDir } from './bridge-state-dir'
import { BRIDGE_LIVE_HEARTBEAT_MS, clearBridgeLiveState, makeBridgeLiveState, writeBridgeLiveState } from './bridge-live-state'
import { bridgeInstallPaths, removeBridgeInstall } from './bridge-toggle'
import { BridgeDisableModal } from './bridge-info-modal'
import { expandDshHomePath, resolveDshHome, shortenHomePath } from './dsh-home'
import { buildVaultStatePayload, clearActiveFileState, formatVaultMention, isActiveFileExtension, makeActiveFileState, writeActiveFileState, type VaultFileInput } from './active-file'
import {
  applyNodeRuntimeToProcess,
  ensureNodeRuntime,
  readDshNodeEngines,
  type NodeRuntime,
} from './node-runtime'
import { nodeRequirementForDsh, satisfiesNodeRange } from './node-version'
import { TaskProgressModal } from './task-progress-modal'
import { KillDshModal } from './kill-dsh-modal'
import { diagDirCandidates, diagLog } from './diag'
import { INJECT_LIMITS, clearStorm, inspectLedger, readStorm } from './inject-ledger'
import { PluginChangelogModal } from './changelog'
import { buildBridgeMessage, countWords } from './source-tag'
import { DSH_LOGO_SVG } from './icon'
import { applyLocale, t, type Locale } from './i18n'
import { applyEndpointFlags, classifyConnectFailure, DEFAULT_SERVICE_HOST, endpointFromSettings, endpointLabel, endpointOrigin, endpointRequest, hasTlsFlagsInCommand, hostFlagInCommand, isLoopbackHost, normalizeServiceHost, type ServiceEndpoint } from './service-endpoint'
import { refreshSettingTab } from './ui-compat'
import { detectLanIPv4, generateCerts, trustRootCertificate, type GeneratedCerts, type TrustInstallResult } from './cert-gen'
import { discoverDshListenerPorts, parseExternalLaunchUrl } from './external-dsh'
import { ExternalDshPickerModal, ExternalSwitchModal } from './external-dsh-picker-modal'
import { pickVaultIsolationPort, seedVaultIsolationHome, vaultIsolationHome } from './vault-isolation'

/**
 * 把文本复制到剪贴板（v2.9.2）：优先 Electron `clipboard`（Obsidian 桌面端稳定可用、无权限弹窗），
 * 失败再试 Web Clipboard API；两条都失败返回 false（调用方把链接直接显示给用户手动复制）。
 *
 * 为什么不用 textarea + execCommand：该 API 已标记 deprecated，商店审查规则 `no-deprecated` 不允许禁用，
 * 会在 review-scan 里落成新增告警。
 */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    const requireFn = (window as unknown as { require?: (module: string) => unknown }).require
    if (requireFn) {
      const electron = requireFn('electron') as { clipboard?: { writeText: (value: string) => void } }
      if (electron.clipboard) {
        electron.clipboard.writeText(text)
        return true
      }
    }
  } catch {
    // 继续走 Web API
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * 一键配置的最终结果。取消与真实失败必须分开：旧实现都返回 false，调用方无法判断是否该标红。
 * reused 表示识别到已有官方全局 CLI，只应用启动配置，不进入安装器或七步安装清单。
 */
export type InstallAttemptResult =
  | { status: 'installed'; message: string }
  | { status: 'reused'; message: string }
  | { status: 'cancelled' }
  | { status: 'failed'; message: string }

/** Obsidian 风格确认对话框。 */
class ConfirmModal extends Modal {
  private confirmed = false
  constructor(
    app: App,
    private readonly opts: {
      title: string
      body: string
      confirmText: string
      onConfirm: () => void | Promise<void>
      /** 可选的「查看/打开链接」操作（如查看 GitHub 更新内容）。 */
      viewLink?: { text: string; url: string }
      /** 可选红字警告段（如「DSH ≥0.1.2 浏览器认证未适配，建议不要更新」）。 */
      danger?: string
      /** 用户取消/关闭弹窗（未确认）时回调。 */
      onCancel?: () => void
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: this.opts.title })
    contentEl.createEl('p', { text: this.opts.body })
    if (this.opts.danger) {
      contentEl.createEl('p', { text: this.opts.danger, cls: 'dsh-modal-danger' })
    }
    const s = new Setting(contentEl)
    s.addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
    if (this.opts.viewLink) {
      s.addButton((b) =>
        b.setButtonText(this.opts.viewLink!.text).onClick(() => void window.open(this.opts.viewLink!.url, '_blank')),
      )
    }
    s.addButton((b) => b.setButtonText(this.opts.confirmText).setCta().onClick(async () => {
      this.confirmed = true
      this.close()
      await this.opts.onConfirm()
    }))
  }

  onClose(): void {
    if (!this.confirmed) this.opts.onCancel?.()
    this.contentEl.empty()
  }
}

/** 询问安装目录的对话框（一键安装前确认用户意向路径）。 */
class InstallPathModal extends Modal {
  /** 只结算一次：按钮、Enter、Esc / 右上角关闭都走同一个 Promise，避免调用方永久挂起。 */
  private settled = false

  constructor(
    app: App,
    private readonly opts: {
      title: string
      defaultPath: string
      onConfirm: (dir: string) => void
      onCancel: () => void
    },
  ) {
    super(app)
  }

  private cancelOnce(): void {
    if (this.settled) return
    this.settled = true
    this.opts.onCancel()
  }

  private confirmOnce(input: HTMLInputElement): void {
    if (this.settled) return
    const dir = input.value.trim()
    if (dir === '') {
      new Notice(t('notice.installDirEmpty'), 6000)
      input.focus()
      return
    }
    this.settled = true
    this.close()
    this.opts.onConfirm(dir)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: this.opts.title })
    contentEl.createEl('p', { text: t('modal.installDesc') })
    contentEl.createEl('label', { text: t('modal.installPathLabel'), cls: 'dsh-field-label' })
    const input = contentEl.createEl('input', { type: 'text', value: this.opts.defaultPath, cls: 'dsh-path-input' })
    contentEl.createEl('p', { text: t('modal.installPathHint'), cls: 'dsh-modal-hint' })
    window.setTimeout(() => {
      input.focus()
      input.select()
    }, 0)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.confirmOnce(input)
      }
    })
    new Setting(contentEl)
      .addButton((b) =>
        b.setButtonText(t('modal.cancel')).onClick(() => {
          if (this.settled) return
          this.settled = true
          this.close()
          this.opts.onCancel()
        }),
      )
      .addButton((b) =>
        b.setButtonText(t('modal.installStart')).setCta().onClick(() => {
          this.confirmOnce(input)
        }),
      )
  }

  onClose(): void {
    // Esc / 右上角关闭：按取消结算，保证调用方 Promise 一定 resolve
    this.cancelOnce()
    this.contentEl.empty()
  }
}

/** v2.5.3：自动填充前的"打字静默期"——距最近一次笔记按键小于该值就不下发（避免焦点被抢时按键落进 DSH）。 */
const TYPING_QUIET_MS = 300

/** v2.6.0：启动后自适应体检与自动检查更新的延迟（避开首屏渲染、面板探活与 iframe 加载）。 */
const STARTUP_CHECK_DELAY_MS = 12000
export default class DshHarnessPlugin extends Plugin {
  settings: DshPluginSettings = DEFAULT_SETTINGS
  service!: DshServiceManager
  /**
   * 设置页实例（v2.8.4）：适配判定不再弹窗，「重新检查适配」就是把这一页按最新事实重画一遍，
   * 因此需要持有引用。Obsidian 的 `addSettingTab` 不提供取回接口。
   */
  private settingsTab: DshSettingTab | null = null
  /** v2.9.1：远程访问配置生成互斥（生成证书 + TLS 自检约数秒，防连点重复生成、重复覆盖桌面 rootCA.pem）。 */
  private mobileGenInFlight = false
  /**
   * v2.8.8：只读触点自检的按版本缓存（键＝本机版本 + 基线版本；插件重载即清空）。
   * 只缓存"已核验全局官方安装且高于实测上界"的扫描；其余情形不跑也不留条目。
   */
  private seamScanCache: { key: string; promise: Promise<SeamScanResult> } | null = null
  /** DSH 前端桥接是否已就绪（注入脚本回报 ready 后置真）。 */
  private bridgeReady = false
  /** 启动体检定时器（适配 + 自动检查更新）；onunload 必须清掉，否则插件重载后定时器泄漏。 */
  private startupChecksTimer: number | null = null
  /** bridgeReady 对应的 iframe（面板重建后旧缓存失效，避免向无桥接的 frame 静默丢消息）。 */
  private bridgeReadyFrame: HTMLIFrameElement | null = null
  /** 「DSH 聊天框桥接到 Obsidian」= auto 时，document 级选区监听是否已注册。 */
  private autoSendRegistered = false
  /** 自动注入去抖定时器。 */
  private autoSendTimer: number | null = null
  /**
   * v2.5.3：笔记侧最近一次按键时间。自动填充会把焦点临时挪进 DSH 输入框（写入必须要 focus），
   * 若此刻用户正在笔记里打字，按键就会落进 DSH（真机反馈「框选文字想改，结果打进了聊天框」）。
   * 故距最近一次按键 < TYPING_QUIET_MS 时不下发自动填充，等真正停下来再注入。
   */
  private lastNoteKeyAt = 0
  /**
   * v2.5.3：焦点不在 DSH 面板内时**暂存**待写入的隐式行，等页面回报 `dsh-composer-focus`
   * （用户点进聊天框）再写。写入本身就要求输入框获得焦点，因此"只在焦点已在内时才写"
   * 是从结构上消除抢焦点——用户停留在笔记侧时，插件一个字都不碰聊天框。
   */
  private pendingAutoDraft: string | null = null
  /** 最近一次选区是否已由自动注入填充（空选区时据此清除聊天框，只保留最新）。 */
  private lastAutoInjected = false
  /**
   * v2.8.0（setDraft 设计 P2）：页面脚本上报「官方模型层写入可用」。
   * 为真时 `autoSendNow` **撤掉焦点门控与打字静默期**——`setDraft` 不需要输入框获得焦点，
   * 既能在用户停留在笔记侧时立即写入（框选即出现），也不会把用户正在敲的键吸进聊天框。
   * 为假（客户端半未激活、DSH 无该插槽、dom 模式）时行为与 v2.5.3 逐字一致。
   * 只接受来自当前面板 iframe 的上报，且在 `dsh-bridge-ready` 时重置（面板重建后需重新上报）。
   */
  private bridgeSetDraftCapable = false
  /** v3.3.6：最近一次桥接安装/重写结果（设置页健康状态据此展示结构化失败原因与隔离备份路径）。 */
  private lastBridgeInstallResult: BridgeInstallResult | null = null
  /** v2.5.2：最近一次下发给该 frame 的草稿文本 + frame（相同草稿不重复下发，长会话下父页 selectionchange 会高频重发）。 */
  private lastDraftFrame: HTMLIFrameElement | null = null
  private lastDraftText = ''
  /**
   * v2.8.7：被焦点门控推迟过一次选区处理的标记。
   *
   * 为什么要它：`onDocSelection` 在「焦点已在面板 iframe 内」时直接 return（v2.5.2 的防闪烁守卫），
   * 而**焦点进入 iframe 会让父文档选区清空并派发 selectionchange**——那一次往往就是用户真实的
   * 「取消框选」。丢掉它的代价是：用户之后若不再回笔记侧产生新事件（点进面板→直接点发送是最常见动线），
   * 就再也没有任何事件来补做清除，隐式行残留在聊天框里并被随消息一起发出（真机故障，遥测实锤：
   * 最后一次 fill 之后的 35 分钟里 540 条心跳、0 条 fill）。
   *
   * 两条出口，按能力位分流（详见 `onDocSelection`）：
   *  - 官方模型层写入可用（`bridgeSetDraftCapable`）：**不推迟**，当场处理——`setDraft` 不需要焦点，
   *    既不会把用户按键吸进聊天框，也没有"清空→重写"的空态，v2.5.2 那条守卫的两个前提都不成立；
   *  - 只有 DOM 路径时：仍推迟，但把这一次记为脏，等焦点交回宿主时补跑（`onDocFocusIn`）。
   */
  private selectionDirtyWhileInFrame = false
  /** v2.5.2：填充遥测（3s 粒度汇总一行写进 dsh-panel-diag.log，用于定位"聊天框闪烁/重复"）。 */
  private fillStatAt = 0
  /** v2.5.2：填充遥测（3s 一行）。v2.8.7 起按路径细分并统计失败数，见 logFill。 */
  private fillStat = { total: 0, same: 0, wrote: 0, failed: 0, composerFocus: 0, by: {} as Record<string, number> }
  /** dsh-fill-ack 等待器（fill 成功回传后 resolve；超时 resolve false）。v2.3.3 原版协议，v2.4.3 回退。 */
  private fillAckResolvers: Array<() => void> = []
  /** 桥接重建失败冷却截止（ms）：期间不再重复整页重建，避免每次发送都等 ~3s。 */
  private bridgeReloadCooldownUntil = 0
  /** openView 副作用节流（启动打点不每次打开都跑；更新检查 v2.3.0 起仅手动触发）。 */
  private lastProfilerCommit = 0
  /** 启动耗时打点器（onload → 探测 → 启动 → 就绪；写入插件数据目录）。 */
  private profiler: StartupProfiler | null = null
  /** v3.2.0：当前关联到 DSH 的 Obsidian 笔记（绝对路径）；空串=未关联。 */
  private activeNotePath = ''
  /** v3.2.0：当前笔记状态写入去抖定时器。 */
  private activeFileSyncTimer: number | null = null
  /** v3.3.0：Obsidian 面板当前显示的 DSH 会话 id（客户端半上报）；空串=未连接。 */
  private bridgeSessionId = ''
  /** v3.4.1：最近用于写入 bridge-live/active-file 的会话 id（清理 scoped 状态时仍可用）。 */
  private bridgeStateSessionId = ''
  /** v3.4.1：当前本机 DSH 监听进程 PID；用于会话级状态再按实例隔离。0=未知。 */
  private bridgeStateInstancePid = 0
  private bridgeSessionFrame: HTMLIFrameElement | null = null
  /** v3.4.1：最近一次激活的 DSH 面板 iframe（多面板时只把它当作「当前面板」）。 */
  private activeDshFrame: HTMLIFrameElement | null = null
  /** v3.3.0：bridge-live.json 心跳定时器（仅在连接会话有效期间运行）。 */
  private bridgeLiveTimer: number | null = null
  /** v3.3.0：客户端半未上报 sessionId 时的兼容模式回退定时器（旧版 path/dom 或客户端半不可用）。 */
  private bridgeSessionFallbackTimer: number | null = null
  /** v3.2.0：发给 DSH 页面的 Vault 状态（@ 原生候选源）去抖定时器与去重键。 */
  private vaultStateSyncTimer: number | null = null
  private lastVaultStateKey = ''
  /** v3.2.0：已确认可用的匹配 Node 运行时（服务启动/安装共用）。 */
  private nodeRuntime: NodeRuntime | null = null
  /** v3.2.0：一键备份与修复进行中（防重复点击）。 */
  private backupRepairRunning = false
  /** v3.2.0：用户显式结束了 DSH 进程并希望保持停止（面板不自动拉起，直到点唤醒/重启）。 */
  private dshSuspended = false

  async onload(): Promise<void> {
    this.profiler = new StartupProfiler(this.manifest.dir ?? '.')
    this.profiler.mark('onload')
    await this.loadSettings()
    applyLocale(this.settings.language, this.settings.language === 'auto' ? this.detectSystemLanguage() : undefined)
    // v3.2.0：先用上次确认的 Node 运行时（若仍存在）构建服务环境；随后后台离线探测本机/便携 Node
    this.nodeRuntime = this.cachedNodeRuntime()
    if (this.nodeRuntime !== null) applyNodeRuntimeToProcess(this.nodeRuntime)
    this.buildService()
    this.profiler.mark('settings-ready')
    void this.initNodeRuntime()

    // 注册 DeepSeek 官方鲸鱼图标（模块级 addIcon API，非 Plugin 方法——v1.0.7 曾误用 this.addIcon 导致加载崩溃）
    addIcon('dsh-logo', DSH_LOGO_SVG)

    this.registerView(DSH_VIEW_TYPE, (leaf) => new DshView(leaf, this))

    this.addRibbonIcon('dsh-logo', t('cmd.ribbon'), () => void this.openView())

    this.addCommand({
      id: 'open-dsh',
      name: t('cmd.openPanel'),
      callback: () => void this.openView(),
    })

    this.addCommand({
      id: 'send-selection-to-dsh',
      name: t('cmd.sendSelection'),
      editorCallback: (editor) => void this.sendSelectionToDsh(editor),
    })

    this.addCommand({
      id: 'reference-current-note',
      name: t('cmd.referenceCurrentNote'),
      callback: () => void this.referenceCurrentNote(),
    })

    this.addCommand({
      id: 'stop-dsh-processes',
      name: t('cmd.stopDsh'),
      callback: () => void this.openKillDshModal(),
    })

    // 编辑器右键菜单：发送选中文字（Claudian 式交互）
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        menu.addItem((item) =>
          item
            .setTitle(t('menu.sendSelection'))
            .setIcon('send')
            .onClick(() => void this.sendSelectionToDsh(editor)),
        )
      }),
    )

    // v3.2.0：监视 Obsidian 当前打开的笔记（桥接开启时写入 active-file.json 供 DSH 关联）
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
      this.scheduleActiveFileSync()
      this.scheduleVaultStateSync()
      this.rememberActiveDshFrame()
    }))
    this.registerEvent(this.app.workspace.on('file-open', () => {
      this.scheduleActiveFileSync()
      this.scheduleVaultStateSync()
    }))
    // 已打开笔记列表变化（分栏/关闭）时同步 @ 候选源
    this.registerEvent(this.app.workspace.on('layout-change', () => this.scheduleVaultStateSync()))
    // 外部修改（例如 DSH 工具写入）后刷新字数/状态，让运行时上下文与磁盘一致
    const refreshIfActive = (file: { path: string }): void => {
      const active = typeof this.app.workspace.getActiveFile === 'function' ? this.app.workspace.getActiveFile() : null
      if (active !== null && active.path === file.path) this.scheduleActiveFileSync(400)
    }
    // 极旧的 Obsidian / 测试替身可能没有 vault 事件 API：缺失时跳过监视，不阻断插件加载
    const vaultEvents = this.app.vault
    if (vaultEvents && typeof vaultEvents.on === 'function') {
      this.registerEvent(vaultEvents.on('modify', (file) => refreshIfActive(file)))
      this.registerEvent(vaultEvents.on('delete', (file) => {
        refreshIfActive(file)
        this.scheduleVaultStateSync(400)
      }))
      this.registerEvent(vaultEvents.on('rename', (file) => {
        refreshIfActive(file)
        this.scheduleVaultStateSync(400)
      }))
      this.registerEvent(vaultEvents.on('create', () => this.scheduleVaultStateSync(400)))
    }

    // 监听 DSH 面板 iframe 回传的桥接就绪消息（仅接受来自面板 iframe 的消息）
    this.registerDomEvent(window, 'message', (event: MessageEvent) => {
      const frame = this.currentFrame()
      if (!frame || event.source !== frame.contentWindow) {
        return
      }
      const data = (event.data ?? {}) as { type?: string; path?: string; key?: string; setDraft?: unknown; sd?: unknown; sessionId?: unknown }
      // 桥接总开关关闭后忽略桥接脚本的任何上报/请求（旧页面里可能还残留脚本）
      if (!this.settings.bridgeEnabled) {
        // @ 候选源在关闭瞬间也要收到 enabled:false，避免旧页面继续展示 Obsidian 候选
        if (data.type === 'dsh-vault-request') this.pushVaultState(true)
        return
      }
      if (data.type === 'dsh-bridge-ready') {
        this.bridgeReady = true
        this.bridgeReadyFrame = frame
        // v3.3.0：仅当换了新 iframe 时作废旧连接心跳；同页 ping 的 ready 不打断心跳
        if (this.bridgeSessionFrame !== null && this.bridgeSessionFrame !== frame) {
          this.bridgeSessionId = ''
          this.bridgeSessionFrame = null
          this.stopBridgeLiveHeartbeat(true)
        }
        this.scheduleBridgeSessionFallback(frame)
        // v2.5.2：桥接刚就绪 = 页面/输入框是全新的（或刚重建），去重缓存必须失效，否则该发的草稿会被挡掉
        this.lastDraftFrame = null
        this.lastDraftText = ''
        // v2.8.0：新页面里的客户端半还没挂载 → 能力归零，等它重新上报（期间退回 DOM 门控，行为不变）
        this.bridgeSetDraftCapable = false
        // 把 Vault 根路径下发给注入脚本（用于「Vault 内路径点击 → Obsidian 打开」重定向）
        this.postToFrame(frame, { type: 'dsh-open-cfg', vaultRoot: this.vaultRoot() })
        // 下发快捷键透传配置（光标在 iframe 内时仍可触发 Obsidian 全局快捷键）
        this.postToFrame(frame, { type: 'dsh-kbd-cfg', keys: this.passthroughKeys() })
        // 桥接就绪：若为自动发送模式，同步注册选区监听（面板已开才工作）
        this.syncAutoSendRegistration()
        // 桥接就绪后补写一次当前笔记关联（面板打开/重连期间可能错过 active-leaf-change）
        this.scheduleActiveFileSync(0)
        // 桥接就绪/页面重建：重置去重并下发 Vault 状态（原生 @ 候选源）
        this.lastVaultStateKey = ''
        this.pushVaultState(true)
      }
      if (data.type === 'dsh-vault-request') {
        // 客户端半挂载/重连后主动拉取（避免错过 bridge-ready 的首帧）
        this.pushVaultState(true)
      }
      if (data.type === 'dsh-bridge-client' || data.type === 'dsh-bridge-cap') {
        // v3.3.0：客户端半上报当前 DSH 会话 id → 启动连接心跳（bridge-live.json，2s 续期/10s TTL）
        const sid = typeof data.sessionId === 'string' ? data.sessionId.trim() : ''
        if (sid !== '' && (sid !== this.bridgeSessionId || frame !== this.bridgeSessionFrame)) {
          this.clearBridgeSessionFallback()
          if (this.bridgeStateSessionId !== '' && this.bridgeStateSessionId !== sid) {
            // v3.4.1：切换会话前先清掉旧会话的 scoped 心跳与当前笔记，避免残留状态串到新会话。
            this.stopBridgeLiveHeartbeat(true)
            this.clearActiveFileContext()
          }
          this.bridgeSessionId = sid
          this.bridgeSessionFrame = frame
          this.bridgeStateSessionId = sid
          this.startBridgeLiveHeartbeat()
          this.scheduleActiveFileSync(0)
        }
        // v2.8.0：页面脚本（消费方）确认官方模型层写入可用 → 撤掉焦点门控（见 autoSendNow）。
        // 只在“真”上生效：客户端半重挂/改口径时不会谎报可用（页面脚本自己会重新探测）。
        if (data.setDraft === true && !this.bridgeSetDraftCapable) {
          this.bridgeSetDraftCapable = true
          diagLog(this.diagDirs(), 'setDraft 可用：已撤掉自动填充的焦点门控（框选即出现）')
          // 期间可能已经攒下一条待写入的草稿（焦点门控留下的），现在可以立即写入
          const pending = this.pendingAutoDraft
          if (pending !== null) {
            this.pendingAutoDraft = null
            this.postDraft(frame, pending)
            this.lastAutoInjected = pending !== ''
          }
        }
      }
      if (data.type === 'dsh-composer-focus') {
        // v2.5.3：用户点进聊天框 → 把暂存的隐式行补上（此刻写入不会抢任何人的焦点）
        this.flushPendingAutoDraft(frame)
      }
      if (data.type === 'dsh-sd-fail' && typeof (data as { reason?: unknown }).reason === 'string') {
        // v2.8.7：页面走不到官方模型层写入的原因（no-api / returned-false / threw:…）。
        // 只进遥测、不打扰用户：DOM 路径在 Lexical 上做不到"整份替换"（清空常不成功→变成追加），
        // 所以这条一旦持续出现，就是"隐式行与文字越点越多"的上游信号，必须看得见。
        this.logFill(`sd-fail:${(data as { reason: string }).reason}`, false, false)
        return
      }
      if (data.type === 'dsh-fill-ack') {
        // 注入脚本确认文字已填入输入框：唤醒等待者（消除「已填入」假象）
        const resolvers = this.fillAckResolvers
        this.fillAckResolvers = []
        for (const resolve of resolvers) resolve()
        const had = (data as { had?: unknown }).had === true
        const sd = (data as { sd?: unknown }).sd === true
        const note = typeof (data as { note?: unknown }).note === 'string' ? (data as { note: string }).note : ''
        const fillOk = (data as { ok?: unknown }).ok === true
        this.logFill(note, had, fillOk)
        // v2.8.7：去重键要记「最后**生效**的文本」，而不是「最后下发的文本」。页面填不动时
        //（定向判据不成立、编辑器拒写、frame 刚重建）旧版仍认为已经填过 ⇒ 用户再框选同一段
        // 会被 postDraft 的"相同草稿"挡掉，表现为「隐式行再也不出现」——与残留合起来正是复合症状。
        if (!fillOk) {
          this.lastDraftFrame = null
          this.lastDraftText = ''
        }
        // v2.3.1：0.1.3+ 输入框为 contentEditable，填充需 focus——ACK 后把焦点还给 Obsidian 编辑器，
        // 防止框选后的键盘操作（backspace 等）被误导向 DSH 输入框（v1.9.7 同类问题）。
        // v2.5.2：**仅当填充前焦点不在 DSH 输入框内时才归还**——用户在聊天框里打字时抢回焦点会让
        // 按键落点错乱、并加剧闪烁（页面脚本已在 ACK 里回报 `had`）。
        // v2.8.0：`sd=true`＝本次是官方模型层写入，**从头到尾没有碰过焦点**，因此也不需要"归还"；
        // 反而必须跳过——否则会把焦点从用户当前所在处（笔记、侧边栏、其它窗格）抢走。
        if (!had && !sd) {
          try {
            this.app.workspace.getActiveViewOfType(MarkdownView)?.editor?.focus()
          } catch {
            // 编辑器不可用时忽略
          }
        }
      }
      if (data.type === 'dsh-open-in-obsidian' && typeof data.path === 'string' && data.path !== '') {
        // v3.3.10：打开动作独立开关（不再与选区发送模式捆绑）。
        if (this.settings.openLinksInObsidian) {
          // v2.5.0：改走 Obsidian API（openLinkText）而非 obsidian:// URI——可判定"文件不存在"并提示
          this.openVaultTarget(data.path)
        }
      }
      // v2.5.0：对话里 [[wikilink]] 的点击（页面脚本注解后回传目标；别名已在页面侧剥离）
      if (data.type === 'dsh-wikilink' && typeof (data as { target?: unknown }).target === 'string') {
        if (this.settings.openLinksInObsidian) {
          this.openVaultTarget((data as { target: string }).target)
        }
      }
      if (data.type === 'dsh-kbd-shortcut' && typeof data.key === 'string') {
        this.executePassthroughShortcut(data.key)
      }
      if (data.type === 'dsh-kbd-request') {
        // 桥接请求快捷键配置（可能因时序错过首次下发）：立即重发
        this.postToFrame(frame, { type: 'dsh-kbd-cfg', keys: this.passthroughKeys() })
      }
      if (data.type === 'dsh-ui-state' && typeof (data as { len?: unknown }).len === 'number') {
        // v2.4.4：注入脚本上报界面正文长度与 API 探测状态 → 转发给面板（白屏自动恢复 + 诊断日志）
        const len = (data as { len: number }).len
        const apiRaw = (data as { api?: unknown }).api
        const api = typeof apiRaw === 'number' ? apiRaw : undefined
        for (const leaf of this.app.workspace.getLeavesOfType(DSH_VIEW_TYPE)) {
          const v = leaf.view
          if (v instanceof DshView) v.notifyUiState(len, api)
        }
      }
    })

    this.settingsTab = new DshSettingTab(this.app, this)
    this.addSettingTab(this.settingsTab)

    // 桥接总开关关闭时不写入补丁、不注入脚本、不检查注入台账（v3.2.0）
    if (this.settings.bridgeEnabled) {
      // 静默安装 DSH 前端桥接文件（幂等；变更时提示重启 DSH）
      void this.installBridge()
      // v2.4.4：桥接注入熔断（连续框选导致的注入风暴）——加载时检查并提示一次
      this.reportInjectStormIfAny()
    } else {
      // 总开关为关闭：加载时确保补丁/链接确实处于摘除状态（幂等；失败不打扰）
      removeBridgeInstall(this.dshHomeDir(), this.settings.profile)
    }
    // DSH 版本自适应（后台非阻塞：`dsh web --help` 约 8 秒，不阻塞插件加载）
    this.ensureNoOpenAdaptive()
    // v2.6.0：启动后的两项后台体检——①本机 DSH 版本/桥接是否适配（不适配弹窗）；②按通道自动检查 DSH 更新。
    this.scheduleStartupChecks()
    // 自动发送模式：面板已开（iframe 存在）才注册选区监听（设计：面板未开不注册）
    this.syncAutoSendRegistration()
  }

  /**
   * 桥接补丁条目的安装形态（v2.8.0）：由「填充写入方式」推导。
   * `auto` → `package`（裸包名条目 + profile 下 node_modules 链接）——这是装载器认得 `client.js`
   * 的唯一形态，也是官方 `setDraft` 的唯一来源；`dom` → `path`（历史形态，行为与旧版逐字一致）。
   * v3.3.6 严格语义：链接对账失败时 `writeBridgeFiles` 返回结构化 failed，不改补丁、不静默降级。
   */
  private bridgeInstallMode(): BridgeInstallMode {
    return installModeFor(normalizeBridgeInputMode(this.settings.bridgeInputMode))
  }


  /** 写入桥接文件；变更时提示需重启 DSH 服务生效。 */
  private installBridge(): void {
    if (!this.settings.bridgeEnabled) return
    const result = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, this.settings.profile, this.bridgeInstallMode())
    this.lastBridgeInstallResult = result
    if (result.status === 'failed') {
      console.warn('[dsh-harness] 桥接安装失败:', this.describeBridgeInstallFailure(result))
      return
    }
    // patch 新增（changed）或插件脚本重写/自愈（pluginRewritten）都要提示
    if (result.changed || result.pluginRewritten || result.healed === true) {
      new Notice(t('notice.bridgeInstalled'), 10000)
    }
  }

  /**
   * DSH 或插件更新后自动重写桥接文件：确保磁盘桥接代码与插件当前源码一致
   * （DSH 新版本可能改变注入机制；writeBridgeFiles 内置内容哈希保险，内容一致时不重写、幂等）。
   * 若桥接已安装但内容有变，提示重启 DSH 服务生效。
   */
  private rewriteBridgeAfterUpdate(): void {
    if (!this.settings.bridgeEnabled) return
    if (!isBridgeInstalled(this.dshHomeDir(), this.settings.profile)) return
    const result = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, this.settings.profile, this.bridgeInstallMode())
    this.lastBridgeInstallResult = result
    if (result.status === 'failed') {
      console.warn('[dsh-harness] 更新后桥接重写失败:', this.describeBridgeInstallFailure(result))
      return
    }
    if (result.changed || result.pluginRewritten || result.healed === true) {
      new Notice(t('notice.bridgeRewritten'), 10000)
    }
  }

  // ==================== v2.6.0：profile 选择、适配判定与启动体检 ====================

  /** 本机已有的 DSH profile 目录名（设置页下拉用）；`web` 与当前值恒在列内。 */
  listDshProfiles(): string[] {
    const names = listProfiles(this.dshHomeDir())
    if (!names.includes('web')) names.unshift('web')
    if (!names.includes(this.settings.profile)) names.push(this.settings.profile)
    return names
  }

  /**
   * 设置页请求切换 profile：**先弹确认再执行**（会重建服务、改写默认启动命令）。
   * 校验（白名单 + 内置模板名）在这里做一次给用户即时反馈，`applyProfileChange` 内再守一次——
   * 后者是非 UI 路径（迁移/脚本）的兜底，两处共用 `src/profile.ts` 同一事实源。
   */
  requestProfileChange(nextRaw: string): void {
    const raw = (nextRaw ?? '').trim().toLowerCase()
    if (raw === '' || raw === this.settings.profile) return
    if (!VALID_PROFILE_RE.test(raw)) {
      new Notice(t('settings.profile.invalid', { name: raw }), 10000)
      return
    }
    if (isReservedProfile(raw)) {
      new Notice(t('settings.profile.reserved', { name: raw }), 12000)
      return
    }
    new ConfirmModal(this.app, {
      title: t('modal.profileSwitchTitle'),
      body: t('modal.profileSwitchBody', { from: this.settings.profile, to: raw }),
      danger: t('modal.profileSwitchDanger'),
      confirmText: t('modal.profileSwitchConfirm'),
      onConfirm: () => this.applyProfileChange(raw),
    }).open()
  }

  /** 桥接两级健康度：文件层（补丁装没装）+ 页面层（DSH 实际吐出的 HTML 有没有桥接脚本）。 */
  async getBridgeHealth(): Promise<BridgeHealth> {
    if (!isBridgeInstalled(this.dshHomeDir(), this.settings.profile)) return 'not-installed'
    // 服务没在跑时不据页面判桥接坏（自动启动会拉起；此时判 'unknown' 免误报）
    const ep = this.endpoint()
    const auth = await probePanelNeedsAuth(ep)
    if (auth === 'unknown') return 'unknown'
    const token = this.launchToken()
    const probe = await probeBridgeInjected(ep, token)
    if (probe === 'injected') return 'live'
    if (probe === 'missing') return 'not-live'
    return 'unknown'
  }

  /** 当前启动日志里的 token（无日志/无 token 时返回空串，探针会退到裸路径）。 */
  private launchToken(): string {
    const url = this.service?.getLaunchUrl() ?? ''
    if (url === '') return ''
    try {
      return new URL(url).searchParams.get('token') ?? ''
    } catch {
      return ''
    }
  }

  /**
   * 等启动 token 就绪（v2.8.6；重装后启动校验 / 复制 token 链接等路径共用）。
   * token 每进程新生成、由启动输出打印后才可从日志解析（见 service-manager.parseLaunchUrl）。
   * 服务刚起来时日志可能还没写出这一行；这里最多等 waitMs（每 800ms 重读一次），超时返回空串。
   */
  private async awaitLaunchToken(waitMs = 10000): Promise<string> {
    const deadline = Date.now() + waitMs
    for (;;) {
      const token = this.launchToken()
      if (token !== '') return token
      if (Date.now() >= deadline) return ''
      await new Promise((resolve) => window.setTimeout(resolve, 800))
    }
  }

  /**
   * 适配快照（设置页状态横幅、当前适配状态行与「DSH版本适配说明」共用；不产生任何 UI 副作用）。
   *
   * v2.8.4：按用户指示**取消「本机 DSH 不适配」的全部弹窗**——判定照旧产出，但只写成快照，
   * 由设置页两行文字与 DSH 状态横幅静默呈现；启动流程里不再有任何模态框。
   * 本函数**永不抛错**：体检绝不能把插件加载或设置页渲染带下水；读不到时返回 null。
   */
  async getCompatSnapshot(): Promise<CompatSnapshot | null> {
    try {
      const info = await this.getDshVersionInfo()
      // 未核验来源（PATH 上的 `dsh` 可能由第三方 dsh 包提供）一律按 unknown：只展示版本，不拿它判适配
      const level: DshCompatLevel = info.verified ? judgeDshCompat(info.version) : 'unknown'
      const bridge = await this.getBridgeHealth()
      return {
        version: info.version,
        level,
        bridge,
        issue: compatIssue(level, bridge),
        verified: info.verified,
        // A2：0.1.7 起跨版本会话只报告不改写（静态 catalog 无法离线校验），如实标注能力差异
        repairLimited: info.verified ? repairCapabilityLimited(info.version) : false,
        // v2.8.8：高于实测上界时自动跑只读触点自检（缓存命中即回；不参与等级判定，绝不弹窗）
        seamScan: await this.seamScanFor(info, level),
      }
    } catch (err) {
      console.warn('[dsh-harness] 适配体检失败:', err)
      return null
    }
  }

  /**
   * v2.8.8：按快照上下文取触点自检结果。不适用（非「高于上界」/非已核验全局安装/找不到安装根）→ null。
   * 扫描异步进行且按版本缓存——设置页首行先显示判定文字，自检完成前 `seamScan` 走同一条缓存 Promise，
   * 完成后「重新检查适配」或重开设置页即可看到结论；开机预热（`prewarmSeamScan`）通常已把缓存备好。
   */
  async seamScanFor(info: { version: string; source: string; verified: boolean }, level: DshCompatLevel): Promise<SeamScanResult | null> {
    if (!seamScanApplicable({ verified: info.verified, source: info.source, level })) return null
    const key = `${info.version}|${COMPAT_BASELINE_VERSION}`
    if (this.seamScanCache?.key === key) return this.seamScanCache.promise
    const promise = runSeamScan(info.version)
    this.seamScanCache = { key, promise }
    return promise
  }

  /**
   * v2.8.8：开机后台预热触点自检（用户机制定案的"插件启动时自动"环节）。
   * 只在已核验全局官方安装且版本高于实测上界时真正扫描；结果只进缓存，无任何 UI 副作用。
   */
  private async prewarmSeamScan(): Promise<void> {
    try {
      const info = await this.getDshVersionInfo()
      const level: DshCompatLevel = info.verified ? judgeDshCompat(info.version) : 'unknown'
      await this.seamScanFor(info, level)
    } catch (err) {
      console.warn('[dsh-harness] 触点自检预热失败:', err)
    }
  }

  /**
   * 启动后的后台动作（延后执行，避开首屏渲染与面板探活）：按通道自动检查 DSH 更新；
   * v2.8.8 追加第三项——只读触点自检预热（仅当本机高于实测上界才真正扫描；不弹窗、不改判定）。
   * v2.8.4：适配体检不再挂在这里——它不弹窗了，就没有"开机跑一次"的意义，改由设置页按需读取。
   */
  private scheduleStartupChecks(): void {
    this.startupChecksTimer = window.setTimeout(() => {
      this.startupChecksTimer = null
      void this.autoCheckDshUpdate()
      void this.prewarmSeamScan()
    }, STARTUP_CHECK_DELAY_MS)
  }

  /** 自动检查 DSH 更新（v2.6.0 重开）：只检查+弹确认框，绝不静默安装（更新会先结束全部 DSH 进程）。 */
  private async autoCheckDshUpdate(): Promise<void> {
    if (this.isExternalConnection()) return
    if (!this.settings.autoCheckUpdates) return
    const gateMs = Math.max(1, this.settings.autoCheckIntervalHours) * 60 * 60 * 1000
    if (Date.now() - this.settings.lastAutoUpdateAtMs < gateMs) return
    this.settings.lastAutoUpdateAtMs = Date.now()
    await this.saveSettings()
    try {
      const result = await this.detectUpdate()
      if (result && result.state === 'behind') {
        this.askUpdate(result)
      } else if (result) {
        diagLog(this.diagDirs(), `auto-update: ${result.state} (${this.settings.updateChannel})`)
      }
    } catch (err) {
      console.warn('[dsh-harness] 自动检查更新失败:', err)
    }
  }

  /**
   * 当前连接端点（v2.9.0）：设置 → `ServiceEndpoint` 的**唯一**派生点。
   * 探活、netstat 端口占用识别、Node 侧 HTTP(S) 请求、iframe 首载、postMessage targetOrigin、启动后桥接校验
   * 全部从这里取，不再各自拼 `127.0.0.1:<port>`。
   */
  private endpoint(): ServiceEndpoint {
    return endpointFromSettings(this.settings)
  }

  /** 设置页「连接地址」行与视图诊断行用的人类可读端点串（IPv6 带方括号）。 */
  dshEndpointLabel(): string {
    return endpointLabel(this.endpoint())
  }

  /**
   * 「测试连接」（v2.9.0）：只读诊断，**不改任何设置、不重启服务**。
   * ① 先 TCP 探活（`service.probe()`）判断地址:端口有没有人监听；
   * ② 再按当前端点发一次 `GET /`（https 按设置里的证书 PEM 严格校验）：
   *    2xx–4xx 视为「连得上」（DSH ≥0.1.2 的裸 `GET /` 恒 401，属正常——面板需要启动 token）；
   *    连接被拒 / 超时 / TLS 证书错误 分别归类，供设置页给不同提示。
   * `detail`：kind='ok'/'http' 时是 HTTP 状态码；kind='tls' 时是原始错误文本（含 Node 的 code=…）。
   */
  async testServiceConnection(): Promise<ServiceConnectionResult> {
    const ep = this.endpoint()
    const listening = await this.service.probe().catch(() => false)
    try {
      const res = await endpointRequest(ep, { path: '/', method: 'GET', timeoutMs: 4000 })
      if (res.status >= 200 && res.status < 500) return { ok: true, kind: 'ok', detail: String(res.status) }
      return { ok: false, kind: 'http', detail: String(res.status) }
    } catch (err) {
      const fail = classifyConnectFailure(err)
      // TCP 探活都连不上时，底层给别的错误码也按「服务未启动」呈现（用户要的是可操作结论）
      const kind = !listening && fail.kind === 'other' ? 'refused' : fail.kind
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, kind, detail }
    }
  }

  /**
   * 「远程访问配置」一键执行（v2.9.1，§4）：
   * ① `generateCerts()` 检测本机局域网 IPv4、生成自签证书/私钥，并把 `rootCA.pem` 复制到桌面；
   * ② 把服务地址（局域网 IP）/ 协议（https）/ 证书路径 / 私钥路径写进设置并落盘；
   * ③ 重建 ServiceManager 让新端点立即生效——**不自动重启服务**（重启由 Done 弹窗的 CTA 显式触发）。
   * 失败原样返回错误码/原始 message（`no-lan-address` / `desktop-missing` 由弹窗映射成本地化文案）；
   * v2.9.2 追加两种「自定义启动命令冲突」预检（生成证书之前就返回，设置与文件都不动）：
   * `custom-host`＝命令里写死的 `--host` 与检测到的局域网 IP 不一致；`custom-tls`＝命令里已写
   * `--tls-cert/--tls-key`（会覆盖本次生成的新证书，手机与插件必然对不上）。
   * 生成期间用 `mobileGenInFlight` 互斥，重复调用直接返回 `busy`。
   */
  async generateMobileAccessConfig(): Promise<
    { ok: true; result: GeneratedCerts; trust: TrustInstallResult } | { ok: false; error: string }
  > {
    if (this.mobileGenInFlight) return { ok: false, error: 'busy' }
    this.mobileGenInFlight = true
    try {
      const lan = detectLanIPv4()
      if (lan === null) return { ok: false, error: 'no-lan-address: no LAN IPv4 interface found' }
      const command = String(this.settings.startupCommand ?? '')
      const commandHost = hostFlagInCommand(command)
      if (commandHost !== null) {
        const normalized = normalizeServiceHost(commandHost)
        if (!normalized.ok || normalized.host !== lan.toLowerCase()) return { ok: false, error: 'custom-host' }
      }
      if (hasTlsFlagsInCommand(command)) return { ok: false, error: 'custom-tls' }
      const result = await generateCerts({ hosts: ['localhost', '127.0.0.1', '::1', lan] })
      // 电脑端自动信任（v2.9.2）：Windows 装进当前用户 Root（免管理员），Obsidian 内嵌面板立即不再报证书不受信任；
      // macOS 返回 skipped，由 Done 弹窗给手动钥匙串步骤。失败不阻断生成，只把错误交给弹窗展示。
      const trust = trustRootCertificate(result.rootCaPath)
      this.settings.serviceHost = result.host
      this.settings.serviceScheme = 'https'
      this.settings.tlsCertPath = result.certPath
      this.settings.tlsKeyPath = result.keyPath
      // 自签单证书本身即校验锚点；清掉之前可能设置的独立 CA，避免旧 CA 与新证书不匹配
      this.settings.tlsCaPath = ''
      await this.saveSettings()
      this.reconfigureService()
      refreshSettingTab(this.settingsTab)
      return { ok: true, result, trust }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.mobileGenInFlight = false
    }
  }

  /**
   * 「远程访问配置 · 恢复默认端点」（v2.9.1，§11；v2.9.3 起自动重启并刷新面板）：
   * 回退为 127.0.0.1 / http / 清空证书、私钥与独立 CA 路径，落盘、重建 ServiceManager，然后**自动重启服务**
   * 并刷新面板——旧实例仍绑在局域网 IP 上，不重启的话面板/浏览器看到的还是旧地址。
   * **不删除**证书文件与桌面 `rootCA.pem`，也不撤销系统/手机里已安装的证书信任。
   * 外部浏览器里**已经打开**的页面无法由插件改写 URL，需用户手动关闭后重新打开。
   */
  async resetMobileAccessSettings(): Promise<void> {
    Object.assign(this.settings, resetEndpointSettings())
    await this.saveSettings()
    this.reconfigureService()
    refreshSettingTab(this.settingsTab)
    await this.doRestart()
  }

  /** v3.3.10：设置里的安装目录优先，其次默认候选；所有「找已有 DSH 仓库」路径共用。 */
  private repoCandidates(): string[] {
    return dshRepoCandidates(this.settings.startupCwd, this.settings.installDir, homedir())
  }

  /** 依据当前设置构造 ServiceManager。 */
  private buildService(): void {
    const basePath =
      (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? ''
    // v2.6.0：profile 参与默认命令生成（用户自定义 startupCommand 原样保留，不被改写）
    let userCommand = this.settings.startupCommand
    // v2.8.7：内置非 Web 档名（acp / headless / sdk / sdk-minimal）不服务 Web GUI、永不监听端口。
    // 设置页已拒绝保存这类命令，这里再兜一层（手改 data.json、旧配置升级）：命中就回退默认 Web 命令，
    // 同时把原因说出来——否则用户只会看到"DSH 起不来"，而真相藏在自己填的档名里。
    const badProfile = nonWebProfileInCommand(userCommand)
    if (badProfile !== null) {
      const msg = t('settings.command.nonWebFallback', { p: badProfile })
      diagLog(this.diagDirs(), msg)
      new Notice(msg, 14000)
      userCommand = ''
    }
    const ep = this.endpoint()
    // 脏 data.json 里 startupCommand 可能是 null（旧版靠 `userCommand || …` 兜住，这里保留同样的兜底语义）
    const customCommand = typeof userCommand === 'string' ? userCommand : ''
    // v2.9.2：端点参数对**两类命令一视同仁**——用户自定义命令保留原有参数，只补缺失的
    // `--host` / `--tls-cert` / `--tls-key`（已有同名参数不覆盖）。旧行为「自定义命令原样使用」会让
    // 设置里的服务地址/协议/TLS 静默失效（典型：一键检测配置写入的 `dsh web --port {port} --no-open`），
    // 表现为 DSH 仍绑 127.0.0.1 明文、插件按 https/局域网 IP 探活 ⇒「拉不起服务」。
    // 注意保持短路：detectStartupCommand 会探 PATH，自定义命令路径上不该白跑。
    let baseCommand: string
    if (customCommand !== '') {
      baseCommand = customCommand
    } else {
      const pathCli = detectStartupCommand(this.settings.profile)
      if (pathCli !== '') baseCommand = pathCli
      // 现有源码仓库优先，避免抢占既有 pnpm 工作流。
      else if (this.resolveRepoDir() !== null) baseCommand = `pnpm dsh ${repoStartupTail(this.settings.profile)}`
      else baseCommand = `pnpm dsh ${repoStartupTail(this.settings.profile)}`
    }
    const startupCommand = applyEndpointFlags(baseCommand, ep, this.settings.tlsKeyPath)
    // 注意：此处不做 `--no-open` 支持探测——`dsh web --help` 实测约 8 秒，绝不能在同步加载/启动路径执行。
    // DSH 更新后的命令自适应由 onload 的后台探测（probeNoOpenSupportAsync）处理，见 ensureNoOpenAdaptive。
    const startupCwd = this.settings.startupCwd || basePath
    // 诊断：端点与最终命令（自定义命令 vs 自动附加 flag 的分歧，只能在这行看出来）
    diagLog(this.diagDirs(), `service: endpoint=${endpointLabel(ep)} cmd=${startupCommand}`)

    // v3.2.0：匹配的 Node 运行时注入（PATH 前置 + DSH_NODE_EXECUTABLE；POSIX 便携版补 NPM_CONFIG_PREFIX）
    const runtime = this.nodeRuntime !== null && existsSync(this.nodeRuntime.nodeExe) ? this.nodeRuntime : null
    const extraEnv: Record<string, string> = { DSH_HOME: this.dshHomeDir() }
    // v3.3.0：桥接运行时状态目录（%TEMP%，按 home+profile 哈希）；同时嵌入桥接源码（writeBridgeFiles）
    extraEnv.DSH_OBSIDIAN_BRIDGE_STATE_DIR = bridgeStateDir(this.dshHomeDir(), this.settings.profile)
    if (runtime !== null) {
      extraEnv.DSH_NODE_EXECUTABLE = runtime.nodeExe
      if (runtime.managed && process.platform !== 'win32') extraEnv.NPM_CONFIG_PREFIX = dirname(runtime.binDir)
    }
    // v3.2.2：Obsidian 主进程 PID（renderer 的 process.ppid）；Windows 下交给 ServiceManager 注入父进程守护，
    // 关闭「进程独立常驻」时即使 onunload 未触发，DSH 也会在宿主退出后自行优雅退出。
    const watchParentPid =
      process.platform === 'win32' && Number.isInteger(process.ppid) && process.ppid > 0 ? process.ppid : undefined
    this.service = new DshServiceManager({
      endpoint: ep,
      startupCommand,
      startupCwd,
      profile: this.settings.profile,
      // v3.2.0：DSH_HOME 独立数据目录（设置 > 环境变量 > ~/.dsh）；显式传给子进程，
      // 保证插件侧读写的 profile/桥接/备份目录与 DSH 进程实际使用的一致。
      extraEnv,
      ...(runtime !== null ? { prependPath: runtime.binDir } : {}),
      autoStart: this.settings.autoStart,
      detached: this.settings.detached,
      external: this.settings.connectionMode === 'external',
      externalLaunchUrl: this.settings.externalLaunchUrl,
      ...(watchParentPid !== undefined ? { watchParentPid } : {}),
      readyTimeoutMs: this.settings.readyTimeoutSec * 1000,
      // v2.8.7：spawn 失败的完整诊断（code/syscall/实际命令）落进事件日志，
      // 这样外部用户只需发 `dsh-panel-diag.log` 就能定位，而不是"报错"两个字加一张截图。
      onSpawnFailure: (detail: string): void => {
        diagLog(this.diagDirs(), `spawn 失败：${detail}`)
      },
    })
    // v2.8.11：后台预热登录 shell PATH（POSIX；Windows 空操作，立即返回）。
    // 让随后的**同步**探测（detectStartupCommand / hasBin / isDshInstalled）也能看到 nvm alias/default
    // 与用户自定义 PATH —— 这些只能从登录 shell 拿，静态 extras 猜不到。fire-and-forget，不阻塞加载。
    prewarmLoginShellPath()
  }

  /**
   * DSH 版本自适应（后台、非阻塞）：`dsh web --help` 实测约 8 秒，放到定时器里异步执行。   * 双向处理 `--no-open`：
   * - 当前 dsh 支持（rc.7+）且启动命令缺 flag → 自动补上（避免启动/重启服务时自动拉起浏览器）；
   * - 不支持且命令含 flag → 自动移除并保存（避免 unknown option 启动失败）。
   * 探测结果在 service-manager 内缓存，后续 `dshSupportsNoOpen()` 直接命中缓存、零开销。
   */
  private ensureNoOpenAdaptive(): void {
    if (this.isExternalConnection()) return
    window.setTimeout(() => {
      probeNoOpenSupportAsync((supported) => {
        const next = applyNoOpenAdaptive(this.settings.startupCommand || '', supported)
        if (next === null) return
        this.settings.startupCommand = next
        void this.saveSettings()
        new Notice(supported ? t('notice.noOpenAdded') : t('notice.noOpenRemoved'), 8000)
      })
    }, 500)
  }

  /** 设置变更后重建 ServiceManager，使新配置立即生效。 */
  reconfigureService(): void {
    this.service?.dispose()
    this.buildService()
  }

  /** v3.4.0：当前是否为「外部 DSH」模式（只连不管）。 */
  isExternalConnection(): boolean {
    return this.settings.connectionMode === 'external'
  }

  /** v3.4.1：连接方式切换入口；托管 → 外部 DSH 先扫描，并用下拉框选择外部实例（或确认未发现）。 */
  requestConnectionModeChange(mode: ConnectionMode): void {
    if (mode === this.settings.connectionMode) return
    if (mode === 'managed') {
      void this.applyConnectionModeChange(mode)
      return
    }
    // 下拉先回到当前值；确认后才落盘。取消（关闭弹窗）时设置页保持托管状态。
    refreshSettingTab(this.settingsTab)
    void this.openExternalSwitchDialog()
  }

  /** 扫描本机 DSH：排除本插件托管的端口，剩余外部 DSH 作为下拉选项；一个都没有时也明确告知。 */
  private async openExternalSwitchDialog(): Promise<void> {
    let found: number[] = []
    try {
      found = await this.scanLocalDshPorts()
    } catch {
      found = []
    }
    const candidates: { port: number; pids: number[]; current: boolean }[] = []
    let currentManagedPort: number | null = null
    for (const port of found) {
      let owners: number[] = []
      try {
        owners = portOwnerPids(port)
      } catch {
        owners = []
      }
      let managed: Set<number>
      try {
        managed = new Set(managedPidsForPort(port))
      } catch {
        managed = new Set()
      }
      if (owners.some((pid) => managed.has(pid))) {
        if (port === this.settings.port) currentManagedPort = port
        continue
      }
      candidates.push({ port, pids: owners, current: port === this.settings.port })
    }
    new ExternalSwitchModal(this.app, { candidates, currentManagedPort }, (port) => {
      void this.applyConnectionModeChange('external', port)
    }).open()
  }

  /** v3.4.0：切换托管/外部连接；v3.4.1 切到外部 DSH 前先停止当前端口上的受管实例。 */
  async applyConnectionModeChange(mode: ConnectionMode, targetPort: number | null = null): Promise<void> {
    if (mode === this.settings.connectionMode) return
    if (mode === 'external') {
      // 不把刚由本插件拉起的托管实例继续挂在 3080 上充当“外部 DSH”。
      // restartManaged 只结束本插件登记的当前端口受管进程；端口本就属于外部 DSH 时不会误杀。
      try {
        await this.service.restartManaged()
      } catch (err) {
        new Notice(t('notice.connectionSwitchFailed', { err: err instanceof Error ? err.message : String(err) }), 12000)
        refreshSettingTab(this.settingsTab)
        return
      }
    }
    if (mode === 'external' && targetPort !== null) {
      this.settings.serviceHost = '127.0.0.1'
      this.settings.serviceScheme = 'http'
      this.settings.port = targetPort
      const parsed = parseExternalLaunchUrl(this.settings.externalLaunchUrl)
      if (
        this.settings.externalLaunchUrl.trim() !== '' &&
        (parsed === null || parsed.scheme !== 'http' || parsed.port !== targetPort || parsed.host.toLowerCase() !== '127.0.0.1')
      ) {
        this.settings.externalLaunchUrl = ''
      }
    }
    this.settings.connectionMode = mode
    this.dshSuspended = false
    await this.saveSettings()
    this.resetAuthState()
    this.reconfigureService()
    await this.refreshView()
    refreshSettingTab(this.settingsTab)
    new Notice(t(mode === 'external' ? 'notice.connectionExternal' : 'notice.connectionManaged'), 8000)
  }

  /**
   * v3.4.0：保存外部实例的带 token 启动链接；能从链接解析出地址时同步服务端点。
   * 这样 iframe 首载地址、探活与桥接请求指向同一个外部实例，不会出现「填了链接却连旧端口」。
   */
  async applyExternalLaunchUrl(raw: string): Promise<void> {
    const value = String(raw ?? '').trim()
    const parsed = parseExternalLaunchUrl(value)
    if (value !== '' && parsed === null) {
      new Notice(t('settings.externalUrl.invalid'), 10000)
      return
    }
    if (parsed !== null) {
      const host = normalizeServiceHost(parsed.host)
      if (!host.ok) {
        new Notice(t('settings.externalUrl.invalid'), 10000)
        return
      }
      this.settings.serviceHost = host.host
      this.settings.serviceScheme = parsed.scheme
      this.settings.port = parsed.port
    }
    this.settings.externalLaunchUrl = value
    await this.saveSettings()
    this.resetAuthState()
    this.reconfigureService()
    await this.refreshView()
    refreshSettingTab(this.settingsTab)
  }

  /**
   * v3.4.0：扫描本机 DSH 进程持有的回环端口，再以 HTTP 探测确认它确实回应 DSH 页面。
   * 只读发现，不启动、不结束任何进程；仅返回端口，不修改设置。
   */
  async scanLocalDshPorts(): Promise<number[]> {
    let ports: number[] = []
    try {
      ports = await discoverDshListenerPorts()
    } catch {
      ports = []
    }
    const candidates = [...new Set([...ports, this.settings.port])]
      .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535)
      .sort((a, b) => a - b)
    const found: number[] = []
    for (const port of candidates) {
      const ep: ServiceEndpoint = { scheme: 'http', host: '127.0.0.1', port }
      const probe = await probePanelNeedsAuth(ep).catch(() => 'unknown' as const)
      if (probe !== 'unknown') found.push(port)
    }
    return found
  }

  /** v3.4.0：应用扫描/选择的结果；端点变化时清掉不匹配的旧 token，避免拿 A 实例 token 连 B。 */
  async selectExternalDshPort(port: number): Promise<void> {
    this.settings.serviceHost = '127.0.0.1'
    this.settings.serviceScheme = 'http'
    this.settings.port = port
    const parsed = parseExternalLaunchUrl(this.settings.externalLaunchUrl)
    if (
      this.settings.externalLaunchUrl.trim() !== '' &&
      (parsed === null || parsed.scheme !== 'http' || parsed.port !== port || parsed.host.toLowerCase() !== '127.0.0.1')
    ) {
      this.settings.externalLaunchUrl = ''
    }
    await this.saveSettings()
    this.resetAuthState()
    this.reconfigureService()
    await this.refreshView()
    refreshSettingTab(this.settingsTab)
    new Notice(t('notice.externalSelected', { port: String(port) }), 10000)
  }

  /**
   * v3.4.0：设置页「扫描本机 DSH」。
   * 单个候选直接应用；多个候选弹出选择器（显示端口/PID），不再自动挑第一个。
   */
  async discoverExternalDsh(): Promise<void> {
    const found = await this.scanLocalDshPorts()
    if (found.length === 0) {
      new Notice(t('notice.externalScanNone'), 10000)
      return
    }
    if (found.length === 1) {
      await this.selectExternalDshPort(found[0])
      return
    }
    const candidates = found.map((port) => ({
      port,
      pids: portOwnerPids(port),
      current: port === this.settings.port,
    }))
    new ExternalDshPickerModal(this.app, candidates, (port) => {
      void this.selectExternalDshPort(port)
    }).open()
  }

  /**
   * v3.4.0：DSH 状态栏「当前操作对象」数据——展示模式（托管/每库独立/外部）、端点、
   * 在线状态与（回环端点在线时）端口占用 PID，以及 DSH_HOME 与 Profile。
   */
  async describeCurrentConnection(): Promise<string> {
    const external = this.isExternalConnection()
    const isolated = !external && this.settings.vaultIsolation
    let online = false
    try {
      online = await this.service.probe()
    } catch {
      online = false
    }
    let pids: number[] = []
    if (online && isLoopbackHost(this.settings.serviceHost)) {
      try {
        pids = portOwnerPids(this.settings.port)
      } catch {
        pids = []
      }
    }
    const mode = t(
      external
        ? 'settings.connection.summary.external'
        : isolated
          ? 'settings.connection.summary.isolated'
          : 'settings.connection.summary.managed',
    )
    const status = !online
      ? t(external ? 'settings.connection.summary.externalOffline' : 'settings.connection.summary.offline')
      : pids.length > 0
        ? t('settings.connection.summary.pid', { pids: pids.join(', ') })
        : t('settings.connection.summary.online')
    return t('settings.connection.summary', {
      mode,
      endpoint: this.dshEndpointLabel(),
      status,
      home: shortenHomePath(this.dshHomeDir()),
      profile: this.settings.profile,
    })
  }

  /**
   * v2.6.0：profile 设置项的变更副作用链（设置页防抖后调用）。
   * ① 白名单校验（非法值 → 提示并保持旧值）；② 与旧值相同 → 直接返回；
   * ③ 落盘；④ 代建 profile（`--from-default-profile web` 的 dump 分支，
   * 只创建不 boot；失败中止不装桥接——避免"无桥接白屏"假成功）；⑤ 装桥接到新 profile 目录；
   * ⑥ 重建 ServiceManager；⑦ 端口/自定义命令的共存性提示（只提示不改写用户命令）。
   */
  async applyProfileChange(nextRaw: string): Promise<void> {
    const raw = nextRaw.trim().toLowerCase()
    if (raw === '') return
    if (!VALID_PROFILE_RE.test(raw)) {
      new Notice(t('settings.profile.invalid', { name: raw }), 10000)
      return
    }
    // DSH 内置模板档（acp/headless/sdk/sdk-minimal）：会启动另一种应用形态且不可代建，落盘前拦下（v2.6.0 沙盒 S2.4 抓出）
    if (isReservedProfile(raw)) {
      new Notice(t('settings.profile.reserved', { name: raw }), 12000)
      return
    }
    const next = raw
    if (next === this.settings.profile) return
    // 旧 profile 的 active-file 状态不应带到新 profile
    this.bridgeSessionId = ''
    this.stopBridgeLiveHeartbeat(true)
    this.clearActiveFileContext()
    this.settings.profile = next
    await this.saveSettings()
    // ④ 代建 profile（web 免建）；失败 → 提示并保持新设置（用户可修正后重新保存）
    const ensured = await ensureProfile(this.dshHomeDir(), next)
    if (ensured.kind === 'failed') {
      new Notice(t('notice.profileCreateFail', { profile: next, err: ensured.error }), 15000)
      return
    }
    if (ensured.kind === 'created') {
      new Notice(t('notice.profileCreated', { profile: next }), 10000)
    }
    // ⑤ 桥接装进新 profile（幂等；条目/包目录都在 profiles/<p>/ 下）；桥接总开关关闭时不写
    if (this.settings.bridgeEnabled) {
      const bridge = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, next, this.bridgeInstallMode())
      this.lastBridgeInstallResult = bridge
      if (bridge.status === 'failed') {
        new Notice(t('settings.bridge.rewrite.fail', { err: this.describeBridgeInstallFailure(bridge) }), 12000)
      }
    }
    // ⑥ 重建服务（新默认命令随之生成——仅当用户未自定义命令）
    this.reconfigureService()
    this.scheduleActiveFileSync(0)
    // ⑦ 共存性提示
    if (next !== 'web') {
      if (this.settings.port === 3080) {
        new Notice(t('settings.profile.warnPort'), 12000)
      }
      const cmd = this.settings.startupCommand
      if (cmd !== '' && !cmd.includes('--profile')) {
        new Notice(t('settings.profile.warnCmdMismatch'), 12000)
      }
      new Notice(t('notice.profileSwitched', { profile: next }), 12000)
    }
  }

  onunload(): void {
    // v3.2.2 诊断：区分「插件卸载/重载 → dispose 回收」与「宿主退出 → DSH 父进程守护退出」两条路径
    diagLog(this.diagDirs(), 'onunload: dispose service')
    // 未触发的启动体检直接作废（插件重载后由新一轮 onload 重新排程，避免重复联网检查与双份弹窗）
    if (this.startupChecksTimer !== null) {
      window.clearTimeout(this.startupChecksTimer)
      this.startupChecksTimer = null
    }
    this.unregisterAutoSend()
    if (this.activeFileSyncTimer !== null) {
      window.clearTimeout(this.activeFileSyncTimer)
      this.activeFileSyncTimer = null
    }
    if (this.vaultStateSyncTimer !== null) {
      window.clearTimeout(this.vaultStateSyncTimer)
      this.vaultStateSyncTimer = null
    }
    this.lastVaultStateKey = ''
    this.bridgeSessionId = ''
    this.stopBridgeLiveHeartbeat(true)
    this.clearActiveFileContext()
    this.service?.dispose()
  }

  async openView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(DSH_VIEW_TYPE)
    if (existing.length > 0) {
      await this.app.workspace.revealLeaf(existing[0])
    } else {
      const leaf = this.app.workspace.getRightLeaf(false)
      if (!leaf) return
      await leaf.setViewState({ type: DSH_VIEW_TYPE, active: true })
      await this.app.workspace.revealLeaf(leaf)
    }
    // 启动打点：面板就绪后提交完整记录（节流：10s 内不重复写盘）
    this.profiler?.mark('panel-ready')
    const now = Date.now()
    if (now - this.lastProfilerCommit > 10000) {
      this.lastProfilerCommit = now
      this.profiler?.commit(true)
    }
    // 主动下发快捷键透传配置（不依赖 bridge-ready 时序；若桥接尚未就绪，其 keydown 请求会再触发下发）
    const frame = this.currentFrame()
    if (frame) {
      this.activeDshFrame = frame
      this.postToFrame(frame, { type: 'dsh-kbd-cfg', keys: this.passthroughKeys() })
    }
    // 打开面板后同步自动发送监听注册（面板已开才符合注册条件）
    this.syncAutoSendRegistration()
    // v3.2.0：面板打开后关联当前笔记（iframe/桥接就绪后会再同步一次）
    this.scheduleActiveFileSync(0)
    this.scheduleVaultStateSync(0)
    // v2.3.0：取消「打开面板自动检测更新」——DSH ≥0.1.2 认证未适配前，自动弹窗会把用户引向不可用版本；
    // 更新检查改为仅在设置页手动点「检查更新」时进行（弹窗含红字不兼容警告）。
  }

  /** 刷新已打开的面板视图（用于设置变更后重载界面）。 */
  async refreshView(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(DSH_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof DshView) {
        await view.refresh()
      }
    }
  }

  /** 一键检测本机 DSH 并应用启动配置。 */
  async detectAndApplyConfig(): Promise<void> {
    const result = detectDshConfig(
      { cwd: this.settings.startupCwd },
      { profile: this.settings.profile, candidates: this.repoCandidates() },
    )
    if (result.found) {
      this.settings.startupCommand = result.startupCommand
      this.settings.startupCwd = result.startupCwd
      await this.saveSettings()
      this.reconfigureService()
      new Notice(result.message)
    } else {
      new Notice(result.message, 8000)
    }
  }

  /**
   * 在 Obsidian 中打开一个库内目标（v2.5.0）。来源有两种：
   * ① 对话里被注解的 `[[wikilink]]`（别名已在页面脚本剥离，可能带 `#标题` 锚点、省略 `.md`）；
   * ② 消息里的绝对/相对路径（既有「Vault 内路径点击」）。
   * 解析优先用 Obsidian 自己的 wikilink 解析（`getFirstLinkpathDest`），失败再按路径查找；
   * 两者都失败 → 明确提示"未找到"（Issue 要求的"笔记不存在时给出提示"，旧实现走 obsidian:// URI 是静默失败）。
   */
  private openVaultTarget(target: string): boolean {
    const raw = target.trim().replace(/^\[\[|\]\]$/g, '')
    if (raw === '') return false
    if (this.app.metadataCache.getFirstLinkpathDest(raw, '') !== null) {
      void this.app.workspace.openLinkText(raw, '', false)
      return true
    }
    const norm = raw.replace(/\\/g, '/')
    const base = this.vaultRoot().replace(/\\/g, '/').replace(/\/+$/, '')
    const rel = base !== '' && norm.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? norm.slice(base.length + 1) : norm
    if (this.app.vault.getAbstractFileByPath(rel) !== null) {
      void this.app.workspace.openLinkText(rel, '', false)
      return true
    }
    new Notice(t('notice.linkNotFound', { target: raw }), 8000)
    return false
  }

  /** 用系统默认浏览器打开任意 URL（electron shell.openExternal，失败降级新标签页）。 */
  openInBrowser(url: string): void {
    try {
      // Obsidian 渲染进程提供 require('electron')；openExternal 交由系统默认浏览器
      const requireFn = (window as unknown as { require?: (module: string) => unknown }).require
      if (requireFn) {
        const electron = requireFn('electron') as { shell?: { openExternal: (u: string) => Promise<unknown> } }
        if (electron.shell) {
          void electron.shell.openExternal(url)
          return
        }
      }
    } catch {
      // electron 不可用时降级为新标签页
    }
    window.open(url, '_blank')
  }

  /** 在系统默认浏览器中打开 DSH Web GUI（DSH ≥0.1.2 优先使用启动输出里的带 token 认证链接）。 */
  openDshInBrowser(): void {
    const authUrl = this.service?.getLaunchUrl() ?? ''
    this.openInBrowser(authUrl !== '' ? authUrl : `${endpointOrigin(this.endpoint())}/`)
  }

  /**
   * 复制带 token 的启动链接（v2.9.2，手机访问用）。
   *
   * 为什么需要专门按钮：DSH 的 token 链接在浏览器里会先 200/303 种下登录 cookie 再跳转，
   * **跳转后地址栏里的 `?token=` 会消失**——从地址栏复制往往得到裸地址，手机打开就是
   * “dsh web authentication required; reopen the URL printed by dsh web.”。这里直接复制
   * 启动日志里打印的原始链接（服务刚启动、日志尚未打印时最多等 3 秒）。
   */
  async copyDshTokenUrl(): Promise<boolean> {
    await this.awaitLaunchToken(3000)
    const url = this.service?.getLaunchUrl() ?? ''
    if (url === '') {
      new Notice(t('notice.tokenMissing'), 12000)
      return false
    }
    const copied = await copyTextToClipboard(url)
    new Notice(copied ? t('notice.tokenCopied') : t('notice.tokenCopyFail'), copied ? 12000 : 18000)
    return copied
  }

  /** 面板 iframe 首载地址（v2.3.2）：有启动认证链接时带 token+ob=1 走嵌入适配器，否则普通地址。 */
  dshEmbedFrameUrl(): string {
    return embedFrameUrl(this.service?.getLaunchUrl() ?? '', endpointOrigin(this.endpoint()))
  }

  // ---- v3.2.1：备份与修复拆成两个独立功能（一键备份 / 从备份修复）----

  /** 设置页「一键备份」入口：先确认（会短暂停服），再执行；只备份、不修复。 */
  openBackupOnlyModal(): void {
    if (this.backupRepairRunning) {
      new Notice(t('settings.backupRepair.btnBusy'), 6000)
      return
    }
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const home = this.dshHomeDir()
    new BackupOnlyConfirmModal(this.app, {
      home,
      profile: this.settings.profile,
      backupDirPreview: defaultManualBackupDir(home),
      onConfirm: () => void this.runBackupOnly(),
    }).open()
  }

  /** 设置页「从备份修复」入口：列出已有备份供回填，用户确认目录后再执行。 */
  openRepairFromBackupModal(): void {
    if (this.backupRepairRunning) {
      new Notice(t('settings.backupRepair.btnBusy'), 6000)
      return
    }
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const home = this.dshHomeDir()
    // v3.4.2：自动发现手动与自动备份（同父目录 + 用户主目录 + 各盘根的一层子目录；含手动复制的 .dsh/dsh 布局）
    void listDshBackups(home, { scanRoots: defaultBackupScanRoots(home) })
      .then((backups) => {
        // 默认优先填最新一份手动持久备份，其次任何一份备份
        const preferred = backups.find((info) => info.kind === 'manual' || info.protected) ?? backups[0]
        new RepairFromBackupModal(this.app, {
          home,
          profile: this.settings.profile,
          backups,
          defaultDir: preferred?.dir ?? '',
          onConfirm: (dir) => void this.runRepairFromBackup(dir),
        }).open()
      })
      .catch((err: unknown) => {
        new Notice(t('err.failed') + '：' + (err instanceof Error ? err.message : String(err)), 10000)
      })
  }

  /** 端口探活（失败按离线处理）。 */
  private async probeOnline(): Promise<boolean> {
    try {
      return await this.service.probe()
    } catch {
      return false
    }
  }

  /**
   * 备份/修复前的停服（快照一致）：只结束**当前端口的受管实例**并重建 ServiceManager。
   * v3.4.1：不再 killAllDshProcesses——多实例时不得波及其它 Vault/外部 DSH。
   */
  private async stopDshForMaintenance(): Promise<void> {
    if (this.isExternalConnection()) throw new Error(t('notice.externalNoManage'))
    const outcome = await this.service.restartManaged()
    if (outcome === 'external') throw new Error(t('maintenance.notManaged'))
    this.service?.dispose()
    this.buildService()
    this.resetAuthState()
  }

  /** 备份/修复后的恢复：原先在线或开启了自动启动则拉起（显式启动，不受 autoStart 限制），并刷新面板。 */
  private async restartDshAfterMaintenance(wasOnline: boolean): Promise<string> {
    let restartError = ''
    try {
      this.reconfigureService()
      this.resetAuthState()
      if (wasOnline || this.settings.autoStart) {
        const state = await this.service.ensureOnline(true)
        if (state.kind !== 'online') restartError = state.message
      }
      await this.refreshView()
      if (!this.settings.bridgeEnabled) this.clearActiveFileContext()
      else this.scheduleActiveFileSync(0)
    } catch (err) {
      restartError = err instanceof Error ? err.message : String(err)
    }
    return restartError
  }

  /** 进度回调 → 统一文案与百分比（阶段区间与后端实际顺序一致）。 */
  private backupRepairProgressView(p: DshRepairProgress): { text: string; percent: number } {
    const current = String(p.current ?? 0)
    const total = String(p.total ?? 0)
    switch (p.phase) {
      case 'backup':
        return { text: t('backupRepair.phase.backup'), percent: 8 }
      case 'restore':
        return { text: t('backupRepair.phase.restore'), percent: 9 }
      case 'session-check': {
        const ratio = p.total !== undefined && p.total > 0 ? (p.current ?? 0) / p.total : 0
        return { text: t('backupRepair.phase.sessionCheck', { current, total }), percent: 10 + Math.min(20, Math.round(ratio * 20)) }
      }
      case 'session-repair': {
        const ratio = p.total !== undefined && p.total > 0 ? (p.current ?? 0) / p.total : 0
        return { text: t('backupRepair.phase.sessionRepair', { current, total }), percent: 30 + Math.min(40, Math.round(ratio * 40)) }
      }
      case 'session-recheck':
        return { text: t('backupRepair.phase.sessionRecheck'), percent: 72 }
      case 'config':
        return { text: t('backupRepair.phase.config'), percent: 82 }
      case 'done':
        return { text: t('backupRepair.phase.done'), percent: 96 }
      default:
        return { text: t('backupRepair.phase.config'), percent: 82 }
    }
  }

  /**
   * 一键备份执行体（只备份，不修复）：
   * 停服 → 持久手动备份（不被轮换覆盖）→ 重启服务 → 结果弹窗（目录 + 内容统计 + 后续用途）。
   * 备份失败也尽力把停掉的服务拉回，避免用户留在离线状态。
   */
  async runBackupOnly(): Promise<void> {
    if (this.backupRepairRunning) return
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    this.backupRepairRunning = true
    const home = this.dshHomeDir()
    const progress = new TaskProgressModal(this.app, {
      title: t('backupOnly.progressTitle'),
      description: t('backupOnly.progressDesc'),
      initialStatus: t('backupRepair.phase.stop'),
    })
    progress.open()
    const wasOnline = await this.probeOnline()
    let result: BackupResult | null = null
    let error = ''
    try {
      progress.update(t('backupRepair.phase.stop'), 2)
      await this.stopDshForMaintenance()
      progress.update(t('backupOnly.phase.copy'), 20)
      result = await backupManualDshData(home)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    progress.update(t('backupRepair.phase.restart'), 90)
    const restartError = await this.restartDshAfterMaintenance(wasOnline)
    progress.done()
    progress.close()
    this.backupRepairRunning = false
    new BackupOnlyResultModal(this.app, {
      result,
      error,
      restartError,
      onCopy: (text) => void copyTextToClipboard(text),
    }).open()
    refreshSettingTab(this.settingsTab)
  }

  /**
   * 「从备份修复」执行体：
   * 停服 → 先为当前状态新建一份保险备份 → 以用户指定备份为恢复来源修复聊天记录/配置 → 重启 → 结果弹窗。
   * 指定的备份会作为配置恢复的首选来源；其余历史备份仅作后备。
   */
  async runRepairFromBackup(restoreFromBackupDir: string): Promise<void> {
    if (this.backupRepairRunning) return
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    this.backupRepairRunning = true
    const home = this.dshHomeDir()
    const profile = this.settings.profile
    const progress = new TaskProgressModal(this.app, {
      title: t('backupRepair.progressTitle'),
      description: t('backupRepair.progressDesc'),
      initialStatus: t('backupRepair.phase.stop'),
    })
    progress.open()
    const wasOnline = await this.probeOnline()
    let result: BackupRepairResult | null = null
    let thrown = ''
    try {
      progress.update(t('backupRepair.phase.stop'), 2)
      await this.stopDshForMaintenance()
      result = await backupAndRepairDshData({
        home,
        profile,
        restoreFromBackupDir,
        ensureBridge: this.settings.bridgeEnabled,
        bridgeVersion: this.manifest.version,
        bridgeInstallMode: this.bridgeInstallMode(),
        onProgress: (p) => {
          const view = this.backupRepairProgressView(p)
          progress.update(view.text, view.percent)
        },
      })
    } catch (err) {
      thrown = err instanceof Error ? err.message : String(err)
    }

    // 无论修复结果如何，服务已停：恢复重启（原在线或开了自动启动时），否则至少刷新面板
    progress.update(t('backupRepair.phase.restart'), 97)
    const restartError = await this.restartDshAfterMaintenance(wasOnline)

    if (result === null) {
      const err = thrown !== '' ? thrown : t('err.failed')
      result = {
        ok: false,
        home,
        profile,
        backupDir: '',
        sourceBackupDir: restoreFromBackupDir,
        backup: null,
        sessions: null,
        config: null,
        error: err,
        warnings: [],
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      }
    }
    if (restartError !== '') {
      result.warnings.push(t('notice.restartFailed', { msg: restartError }))
      result.ok = false
    }

    progress.done()
    progress.close()
    this.backupRepairRunning = false
    new BackupRepairResultModal(this.app, result).open()
    refreshSettingTab(this.settingsTab)
  }

  /** 重连 DSH 服务：刷新所有已打开面板（重新探活并渲染）。 */
  async reconnectDsh(): Promise<void> {
    this.dshSuspended = false
    // 用户显式点「重连服务」：离线时启动这一次（不受 autoStart 开关限制）
    if (this.isDshInstalled()) {
      try {
        await this.service.ensureOnline(true)
      } catch {
        // 失败由 refreshView 展示原因
      }
    }
    await this.refreshView()
    const online = this.isDshInstalled() ? await this.service.probe() : false
    new Notice(online ? t('notice.reconnected') : t('notice.notRunning'), 6000)
  }

  // ---- 框选文字发送到 DSH（Claudian 式交互：选中 → 发送 → 智能体自动处理；隐式桥接注入，不发送原文）----

  /**
   * 把选中文字送进 DSH：生成桥接隐式信息行（位置/字数/路径，不显示原文）注入聊天框；
   * 桥接未就绪时降级为直接发送隐式行。
   * @param editor - 当前编辑器（提供选区位置）
   */
  async sendSelectionToDsh(editor: Editor | null): Promise<void> {
    if (!this.settings.bridgeEnabled) {
      new Notice(t('notice.bridgeMasterOff'), 6000)
      return
    }
    if (this.settings.selectionSendMode === 'off') {
      new Notice(t('notice.bridgeOff'), 6000)
      return
    }
    const raw = (editor ? editor.getSelection() : '').trim()
    if (raw === '') {
      new Notice(t('notice.selectFirst'))
      return
    }
    // 生成注入文本：隐式信息行 + 隐式 prompt（含精确位置/字数/路径；不注入原文）
    const message = this.bridgeSendText(editor)
    if (message === '') {
      new Notice(t('notice.sendNoFile'), 6000)
      return
    }
    // 热路径：桥接已就绪且 frame 未变 → 跳过 probe/openView 直接注入（零等待）
    const hotFrame = this.hotReadyFrame()
    if (hotFrame) {
      await this.fillDraftAndNotify(hotFrame, message)
      return
    }
    const online = await this.service.probe()
    if (!online) {
      new Notice(t('notice.startingPanel'), 6000)
      await this.openView()
      // 等待服务就绪（最多 8s；openView 已触发启动），就绪后继续握手；否则提示稍后重试
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        if (await this.service.probe()) break
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
      }
      if (!(await this.service.probe())) {
        new Notice(t('notice.notRunning'), 6000)
        return
      }
    }
    await this.openView() // 确保面板存在（拿到 iframe 引用）
    const frame = this.currentFrame()
    if (frame && (await this.ensureBridgeReady(frame))) {
      await this.fillDraftAndNotify(frame, message)
      return
    }
    // 桥接未就绪：重建面板并轮询重试握手一次，仍失败才降级直发。
    if (isBridgeInstalled(this.dshHomeDir(), this.settings.profile) && (await this.reloadPanelAndWaitForBridge())) {
      const frame2 = this.currentFrame()
      if (frame2) {
        await this.fillDraftAndNotify(frame2, message)
        return
      }
    }
    // 降级：直接发送隐式行（v2.3.1：携带启动输出捕获的认证链接，应对 0.1.2+ 的 /api 会话认证）
    const authUrl = this.service?.getLaunchUrl() ?? ''
    const ep = this.endpoint()
    const target = await resolveTargetSession(ep, undefined, authUrl)
    if (!target.ok) {
      new Notice(t('notice.sendFailed', { err: target.error }), 8000)
      return
    }
    const sent = await sendTextToSession(ep, target.value, message, undefined, authUrl)
    if (!sent.ok) {
      new Notice(t('notice.sendFailed', { err: sent.error }), 8000)
      return
    }
    new Notice(t('notice.bridgeFallback'), 8000)
  }

  /** 桥接已就绪且 frame 未变（热路径）时返回该 frame，否则 null。 */
  private hotReadyFrame(): HTMLIFrameElement | null {
    const frame = this.currentFrame()
    if (!frame || !this.bridgeReady || this.bridgeReadyFrame !== frame) return null
    return frame
  }

  /** 向面板注入隐式行并等待 ACK：确认填入成功才提示「已填入」，否则提示页面仍在加载。v2.3.3 原版，v2.4.3 回退。 */
  private async fillDraftAndNotify(frame: HTMLIFrameElement, text: string): Promise<void> {
    // v2.5.2：手动路径也要覆盖去重缓存，否则随后的自动注入会被"相同草稿"挡掉（该发的不发）
    this.lastDraftFrame = frame
    this.lastDraftText = text
    this.postToFrame(frame, { type: 'dsh-fill-draft', text })
    this.lastAutoInjected = text !== ''
    const acked = await this.waitFillAck(1500)
    new Notice(acked ? t('notice.filled') : t('notice.fillPending'), 6000)
  }

  /** 等待注入脚本回传 dsh-fill-ack（fill 成功后），超时返回 false。 */
  private waitFillAck(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let timer = 0
      const done = (): void => {
        window.clearTimeout(timer)
        resolve(true)
      }
      timer = window.setTimeout(() => {
        this.fillAckResolvers = this.fillAckResolvers.filter((r) => r !== done)
        resolve(false)
      }, timeoutMs)
      this.fillAckResolvers.push(done)
    })
  }

  /** 由编辑器选区生成注入文本（仅隐式信息行；编辑指令由桥接插件的 pre-step 钩子隐藏注入，不占用聊天框）。 */
  private bridgeSendText(editor: Editor | null): string {
    return this.bridgeMessageFor(editor)
  }

  /** 由编辑器选区生成桥接隐式信息行（路径 + 精确行:列 + 字数）；无选区/无活动文件时返回空。 */
  private bridgeMessageFor(editor: Editor | null): string {
    try {
      if (!editor || !editor.somethingSelected()) {
        return ''
      }
      const from = editor.getCursor('from')
      const to = editor.getCursor('to')
      const selected = editor.getSelection()
      const file = this.app.workspace.getActiveFile()
      if (!file) return ''
      const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? ''
      const full = base === '' ? file.path : join(base, file.path)
      return buildBridgeMessage(full, { fromLine: from.line, fromCh: from.ch, toLine: to.line, toCh: to.ch }, countWords(selected))
    } catch {
      // 位置获取失败：返回空（调用方据此兜底，不发送）
      return ''
    }
  }

  /**
   * 同步「自动发送」选区监听注册：仅当「选区发送（Obsidian → DSH）」= auto 且
   * DSH 面板已打开（iframe 存在）时注册 document 级选区监听（设计：面板未开不注册）。
   * 在设置变更、面板打开、桥接就绪时调用。
   */
  syncAutoSendRegistration(): void {
    const want = this.settings.bridgeEnabled && this.settings.selectionSendMode === 'auto' && this.currentFrame() !== null
    if (want === this.autoSendRegistered) return
    if (want) {
      document.addEventListener('mouseup', this.onDocSelection)
      document.addEventListener('keyup', this.onDocSelection)
      document.addEventListener('selectionchange', this.onDocSelection)
      // v2.8.7：焦点从面板交回宿主时，补跑被 DOM 路径推迟过一次的那次选区处理（与选区监听同生命周期）
      document.addEventListener('focusin', this.onDocFocusIn)
      // v2.5.3：记录笔记侧按键时刻（捕获阶段，不受其它监听 stopPropagation 影响）
      document.addEventListener('keydown', this.onNoteKey, true)
      this.autoSendRegistered = true
    } else {
      this.unregisterAutoSend()
    }
  }

  /** 无条件移除选区监听（onunload / 模式切换时调用）。 */
  private unregisterAutoSend(): void {
    if (!this.autoSendRegistered) return
    document.removeEventListener('mouseup', this.onDocSelection)
    document.removeEventListener('keyup', this.onDocSelection)
    document.removeEventListener('selectionchange', this.onDocSelection)
    document.removeEventListener('focusin', this.onDocFocusIn)
    document.removeEventListener('keydown', this.onNoteKey, true)
    this.autoSendRegistered = false
    // v2.5.3：退出自动模式/卸载时丢弃暂存草稿（避免下次开启时突然写入一份陈旧内容）
    this.pendingAutoDraft = null
    // v2.8.7：被推迟过一次的那次选区处理一并作废（模式已关，不该在下次开启时突然补一发）
    this.selectionDirtyWhileInFrame = false
    if (this.autoSendTimer !== null) {
      window.clearTimeout(this.autoSendTimer)
      this.autoSendTimer = null
    }
  }

  // ---- v3.2.0：当前打开笔记监视（桥接开启且面板打开时生效）----

  /** 去抖同步当前笔记（active-leaf-change / file-open / 面板就绪时调用）。 */
  scheduleActiveFileSync(delayMs = 250): void {
    if (this.activeFileSyncTimer !== null) {
      window.clearTimeout(this.activeFileSyncTimer)
      this.activeFileSyncTimer = null
    }
    this.activeFileSyncTimer = window.setTimeout(() => {
      this.activeFileSyncTimer = null
      void this.syncActiveFileContext()
    }, Math.max(0, delayMs))
  }

  /**
   * 把当前 Obsidian 笔记的路径与体量写入 active-file.json（不写正文）。
   * 仅当桥接开启、DSH 面板已打开且当前文件是文本笔记时写入；不满足即清空状态。
   * v3.3.2：无论「自动关联当前笔记」开/关都监视当前笔记（供保持注入或按需注入使用）；
   * 该开关只写入 autoAssoc 标志，由 DSH 侧决定保持注入还是仅显式提及时注入。
   */
  private async syncActiveFileContext(): Promise<void> {
    if (!this.settings.bridgeEnabled || this.currentFrame() === null) {
      this.clearActiveFileContext()
      this.lastVaultStateKey = ''
      this.pushVaultState(true)
      return
    }
    const file = this.app.workspace.getActiveFile()
    if (!file || !isActiveFileExtension(file.extension)) {
      this.clearActiveFileContext()
      return
    }
    const base = this.vaultRoot()
    const abs = base === '' ? file.path : join(base, file.path)
    try {
      let text = ''
      const view = this.app.workspace.getActiveViewOfType(MarkdownView)
      if (view && view.file?.path === file.path && view.editor) {
        text = view.editor.getValue()
      } else {
        text = await this.app.vault.cachedRead(file)
      }
      const state = makeActiveFileState({
        path: abs,
        relPath: file.path,
        vaultRoot: base,
        name: file.name,
        text,
        allowWrite: this.settings.activeNoteAllowWrite,
        autoAssoc: this.settings.activeFileContext,
      })
      const home = this.dshHomeDir()
      const profile = this.settings.profile
      const scopeId = this.bridgeSessionId !== '' ? this.bridgeSessionId : undefined
      const written = writeActiveFileState(home, profile, state, scopeId, this.bridgeStateInstancePid || undefined)
      if (!written.ok) {
        diagLog(this.diagDirs(), `active-file 写入失败：${written.error ?? 'unknown'}`)
        return
      }
      // 兼容旧版桥接宿主：仍写 legacy 全局文件；新版宿主优先读会话级 scoped 文件。
      writeActiveFileState(home, profile, state)
      this.activeNotePath = abs
    } catch {
      this.clearActiveFileContext()
    }
  }

  /** 清空当前笔记关联（关面板/关桥接/卸载时调用）。 */
  clearActiveFileContext(): void {
    this.activeNotePath = ''
    const home = this.dshHomeDir()
    const profile = this.settings.profile
    clearActiveFileState(home, profile)
    const sid = this.bridgeStateSessionId || this.bridgeSessionId
    if (sid !== '') {
      clearActiveFileState(home, profile, sid, this.bridgeStateInstancePid || undefined)
      if (this.bridgeStateInstancePid > 0) clearActiveFileState(home, profile, sid)
    }
  }

  /** v3.4.1：当前端口的 DSH 监听进程 PID（仅回环地址可读）；用于状态文件二级隔离。 */
  private resolveBridgeInstancePid(): number {
    if (!isLoopbackHost(this.settings.serviceHost)) return 0
    try {
      return portOwnerPids(this.settings.port)[0] ?? 0
    } catch {
      return 0
    }
  }

  /** v3.3.0：写入一次连接心跳（当前面板会话 + Vault 根）。 */
  private writeBridgeLiveNow(): void {
    if (!this.settings.bridgeEnabled || this.bridgeSessionId === '' || this.currentFrame() === null || this.currentFrame() !== this.bridgeSessionFrame) return
    const state = makeBridgeLiveState({ sessionId: this.bridgeSessionId, vaultRoot: this.vaultRoot() })
    const home = this.dshHomeDir()
    const profile = this.settings.profile
    const written = writeBridgeLiveState(home, profile, state, this.bridgeSessionId, this.bridgeStateInstancePid || undefined)
    if (!written.ok) {
      diagLog(this.diagDirs(), `bridge-live 写入失败：${written.error ?? 'unknown'}`)
      return
    }
    // 兼容旧版桥接宿主（尚未重启加载新桥接时仍读 legacy 全局文件）。
    writeBridgeLiveState(home, profile, state)
  }

  private clearBridgeSessionFallback(): void {
    if (this.bridgeSessionFallbackTimer !== null) {
      window.clearTimeout(this.bridgeSessionFallbackTimer)
      this.bridgeSessionFallbackTimer = null
    }
  }

  /**
   * v3.3.0 兼容回退：客户端半未上报 sessionId 时（旧版 dom/path 模式、或客户端半加载失败），
   * 延迟后以通配会话 `*` 建立心跳，保留旧版全局注入功能（不做会话过滤）；一旦客户端半上报真实
   * sessionId 立即切换为会话级门控。auto 模式等待 8s，dom/path 模式 1.5s。
   */
  private scheduleBridgeSessionFallback(frame: HTMLIFrameElement): void {
    this.clearBridgeSessionFallback()
    if (!this.settings.bridgeEnabled || this.bridgeSessionId !== '' || this.currentFrame() !== frame) return
    const delay = this.bridgeInstallMode() === 'path' ? 1500 : 8000
    this.bridgeSessionFallbackTimer = window.setTimeout(() => {
      this.bridgeSessionFallbackTimer = null
      if (!this.settings.bridgeEnabled || this.bridgeSessionId !== '' || this.currentFrame() !== frame) return
      this.bridgeSessionId = '*'
      this.bridgeSessionFrame = frame
      this.startBridgeLiveHeartbeat()
      this.scheduleActiveFileSync(0)
      diagLog(this.diagDirs(), 'bridge-live: 客户端半未上报 sessionId，使用兼容模式（旧版 path/dom 或客户端半不可用）')
    }, delay)
  }

  /** v3.3.0：开始/重启连接心跳；仅在桥接开启、面板 iframe 存在且已上报 sessionId 时运行。 */
  private startBridgeLiveHeartbeat(): void {
    if (this.bridgeLiveTimer !== null) {
      window.clearInterval(this.bridgeLiveTimer)
      this.bridgeLiveTimer = null
    }
    if (!this.settings.bridgeEnabled || this.bridgeSessionId === '' || this.currentFrame() === null || this.currentFrame() !== this.bridgeSessionFrame) {
      this.stopBridgeLiveHeartbeat(true)
      return
    }
    this.bridgeStateSessionId = this.bridgeSessionId
    this.bridgeStateInstancePid = this.resolveBridgeInstancePid()
    this.writeBridgeLiveNow()
    this.bridgeLiveTimer = window.setInterval(() => {
      if (!this.settings.bridgeEnabled || this.bridgeSessionId === '' || this.currentFrame() === null || this.currentFrame() !== this.bridgeSessionFrame) {
        this.stopBridgeLiveHeartbeat(true)
        return
      }
      this.writeBridgeLiveNow()
    }, BRIDGE_LIVE_HEARTBEAT_MS)
  }

  /** v3.3.0：停止连接心跳并（默认）清除 bridge-live.json；面板关闭/卸载/切桥接时调用。 */
  stopBridgeLiveHeartbeat(clear = true): void {
    this.clearBridgeSessionFallback()
    if (this.bridgeLiveTimer !== null) {
      window.clearInterval(this.bridgeLiveTimer)
      this.bridgeLiveTimer = null
    }
    if (clear) {
      const home = this.dshHomeDir()
      const profile = this.settings.profile
      clearBridgeLiveState(home, profile)
      const sid = this.bridgeStateSessionId
      if (sid !== '') {
        clearBridgeLiveState(home, profile, sid, this.bridgeStateInstancePid || undefined)
        if (this.bridgeStateInstancePid > 0) clearBridgeLiveState(home, profile, sid)
      }
    }
  }

  /** 当前关联的笔记绝对路径（面板提示/调试用）；未关联返回空串。 */
  getActiveNotePath(): string {
    return this.activeNotePath
  }

  /** 设置页切换「自动关联当前笔记」后立即同步。 */
  refreshActiveFileContext(): void {
    this.scheduleActiveFileSync(0)
    this.pushVaultState(true)
  }

  // ---- v3.2.0：原生 @ 候选源（Obsidian 侧状态下发）----

  /** 把 Obsidian 文件对象收敛为 Vault 内文本笔记输入；非文本/无路径返回 null。 */
  private vaultFileInputOf(file: { path?: unknown; basename?: unknown; extension?: unknown } | null | undefined): VaultFileInput | null {
    if (!file || typeof file.path !== 'string' || file.path === '') return null
    const path = file.path
    const ext = typeof file.extension === 'string' && file.extension !== ''
      ? file.extension
      : (path.includes('.') ? path.slice(path.lastIndexOf('.') + 1) : '')
    if (!isActiveFileExtension(ext)) return null
    return { relPath: path, ...(typeof file.basename === 'string' && file.basename !== '' ? { basename: file.basename } : {}) }
  }

  /** 全库文本笔记目录（供 @ 菜单输入关键词时搜索；最多 5000 条，由 buildVaultStatePayload 截断）。 */
  private vaultNoteInputs(): VaultFileInput[] {
    const files = typeof this.app.vault.getFiles === 'function' ? this.app.vault.getFiles() : []
    const out: VaultFileInput[] = []
    for (const f of files) {
      const input = this.vaultFileInputOf(f)
      if (input !== null) out.push(input)
    }
    return out
  }

  /** 当前已打开的 Markdown 叶子（去重，最多 40 条）。 */
  private openVaultNoteInputs(): VaultFileInput[] {
    const leaves = typeof this.app.workspace.getLeavesOfType === 'function' ? this.app.workspace.getLeavesOfType('markdown') : []
    const out: VaultFileInput[] = []
    const seen = new Set<string>()
    for (const leaf of leaves) {
      const file = (leaf.view as unknown as { file?: { path?: unknown; basename?: unknown; extension?: unknown } }).file
      const input = this.vaultFileInputOf(file)
      if (input === null || seen.has(input.relPath)) continue
      seen.add(input.relPath)
      out.push(input)
      if (out.length >= 40) break
    }
    return out
  }

  /** 构造当前 Vault 状态（不含正文）。桥接关闭时发送空状态。 */
  private buildVaultState(): ReturnType<typeof buildVaultStatePayload> {
    if (!this.settings.bridgeEnabled) {
      return buildVaultStatePayload({
        enabled: false,
        vaultRoot: '',
        active: null,
        open: [],
        notes: [],
        attach: false,
        allowWrite: false,
      })
    }
    const activeFile = typeof this.app.workspace.getActiveFile === 'function' ? this.app.workspace.getActiveFile() : null
    return buildVaultStatePayload({
      enabled: true,
      vaultRoot: this.vaultRoot(),
      active: this.vaultFileInputOf(activeFile),
      open: this.openVaultNoteInputs(),
      notes: this.vaultNoteInputs(),
      attach: this.settings.activeFileContext,
      allowWrite: this.settings.activeNoteAllowWrite,
    })
  }

  /** 去抖向上行 Vault 状态（切换/打开笔记、文件增删改名、布局变化）。 */
  scheduleVaultStateSync(delayMs = 250): void {
    if (this.vaultStateSyncTimer !== null) {
      window.clearTimeout(this.vaultStateSyncTimer)
      this.vaultStateSyncTimer = null
    }
    this.vaultStateSyncTimer = window.setTimeout(() => {
      this.vaultStateSyncTimer = null
      this.pushVaultState()
    }, Math.max(0, delayMs))
  }

  /** 向面板 iframe 发送当前 Vault 状态（供客户端半注册原生 `@` 候选源）。 */
  pushVaultState(force = false): void {
    const frame = this.currentFrame()
    if (!frame) return
    const state = this.buildVaultState()
    const key = JSON.stringify({ ...state, updatedAt: 0 })
    if (!force && key === this.lastVaultStateKey) return
    this.lastVaultStateKey = key
    this.postToFrame(frame, { type: 'dsh-vault-state', state })
  }

  /**
   * 命令「引用当前笔记（@ 到 DSH）」：把当前笔记的 DSH 原生文件 mention（`@"绝对路径"`）
   * 填入聊天框（不自动发送，用户再写要求）。桥接不可用时只提示，不静默发消息。
   * 这样无需依赖 DSH 客户端半的原生 @ 工作区索引，也能在任意会话工作区用 @ 引用 Vault 笔记。
   */
  async referenceCurrentNote(): Promise<void> {
    if (!this.settings.bridgeEnabled) {
      new Notice(t('notice.bridgeMasterOff'), 6000)
      return
    }
    const file = this.app.workspace.getActiveFile()
    if (!file || !isActiveFileExtension(file.extension)) {
      new Notice(t('notice.referenceNoFile'), 6000)
      return
    }
    const base = this.vaultRoot()
    const abs = base === '' ? file.path : join(base, file.path)
    const mention = formatVaultMention(abs)
    if (mention === '') {
      new Notice(t('notice.referenceBadPath'), 8000)
      return
    }
    const text = `${mention} `
    const hot = this.hotReadyFrame()
    if (hot) {
      await this.fillDraftAndNotify(hot, text)
      return
    }
    await this.openView()
    const frame = this.currentFrame()
    if (frame && (await this.ensureBridgeReady(frame, 2500))) {
      await this.fillDraftAndNotify(frame, text)
      return
    }
    if (isBridgeInstalled(this.dshHomeDir(), this.settings.profile) && (await this.reloadPanelAndWaitForBridge())) {
      const frame2 = this.currentFrame()
      if (frame2) {
        await this.fillDraftAndNotify(frame2, text)
        return
      }
    }
    new Notice(t('notice.referenceBridgeNotReady'), 10000)
  }

  // ---- v3.2.0：匹配 DSH engines.node 的 Node 运行时（自动准备；随一键配置/重装/更新，不设独立 UI 入口）----

  /** 读取上次持久化的 Node 运行时（仅接受结构完整且可执行文件仍存在的记录）。 */
  private cachedNodeRuntime(): NodeRuntime | null {
    const r = this.settings.nodeRuntime
    if (r === undefined || r === null || typeof r !== 'object') return null
    if (typeof r.nodeExe !== 'string' || r.nodeExe === '' || typeof r.binDir !== 'string' || r.binDir === '') return null
    if (typeof r.version !== 'string' || r.version === '') return null
    if (!existsSync(r.nodeExe)) return null
    // 兼容上界变化（如 0.2.2 → 0.3.0）后，旧持久化 Node 可能已不满足新 engines：不能继续注入
    try {
      const { range } = this.nodeRequirementInfo()
      if (!satisfiesNodeRange(r.version, range)) return null
    } catch {
      return null
    }
    return r
  }

  /** 当前默认目标 DSH 版本对应的 Node 需求（安装树能读 engines 时优先，回退离线表）。 */
  private nodeRequirementInfo(): { dshVersion: string; range: string } {
    const engines = readDshNodeEngines(this.settings.installDir || '')
    const requirement = nodeRequirementForDsh(DSH_ADAPTED_MAX_TESTED, { engines })
    return { dshVersion: DSH_ADAPTED_MAX_TESTED, range: requirement.range }
  }

  /**
   * 启动后的离线 Node 解析：复用已持久化/便携/本机满足范围的 Node，不联网下载。
   * 只有解析结果发生变化时才重建离线服务；服务已在线时不打断（token 会丢）。
   */
  private async initNodeRuntime(): Promise<void> {
    try {
      const r = await ensureNodeRuntime({
        dshVersion: DSH_ADAPTED_MAX_TESTED,
        installDir: this.settings.installDir || undefined,
        offline: true,
      })
      if (!r.ok || r.runtime === undefined) {
        // 离线解析不到满足当前范围的本机/便携 Node：若内存里还留着旧 runtime（不满足新范围），
        // 清掉并记录，避免后续服务继续用不匹配的 Node 启动。
        const cur = this.nodeRuntime
        if (cur !== null) {
          try {
            const { range } = this.nodeRequirementInfo()
            if (!satisfiesNodeRange(cur.version, range)) {
              this.nodeRuntime = null
              diagLog(this.diagDirs(), `Node runtime v${cur.version} 不满足 ${range}，已停用；请重新运行一键配置/重装 DSH`)
            }
          } catch {
            // 忽略
          }
        }
        return
      }
      const prev = this.nodeRuntime
      const changed = prev === null || prev.nodeExe !== r.runtime.nodeExe || prev.version !== r.runtime.version
      this.nodeRuntime = r.runtime
      this.settings.nodeRuntime = r.runtime
      applyNodeRuntimeToProcess(r.runtime)
      if (changed) {
        await this.saveSettings()
        try {
          if (!(await this.service.probe())) this.buildService()
        } catch {
          // 探活失败时保持现状
        }
      }
    } catch {
      // 离线解析失败不影响启动；一键配置/重装 DSH 时会联网准备匹配的 Node
    }
  }

  /** v2.5.3：笔记侧按键打点（只记时刻，不拦截事件）。 */
  private readonly onNoteKey = (): void => {
    this.lastNoteKeyAt = Date.now()
  }

  /** 选区事件（去抖 150ms）：有选区自动注入隐式行；新选区替换旧内容；空选区清除。 */
  private readonly onDocSelection = (): void => {
    const frame = this.currentFrame()
    if (frame !== null && document.activeElement === frame) {
      // v2.5.2 的防闪烁守卫：焦点在面板内时不能走 DOM 写入（它必须 el.focus()，会把用户正在敲的键
      // 吸进聊天框，且"全选→删除→重写"的空态会被高频选区事件刷成持续闪烁）。
      // v2.8.7：但这次事件**不能再被整个丢掉**——焦点进 iframe 时父文档选区已被清空，这一次往往就是
      // 用户真实的「取消框选」；能力位为真（官方模型层写入，不需焦点、无空态）时当场处理，
      // 只有 DOM 路径才推迟到焦点交回宿主时补跑（见 onDocFocusIn 与 selectionDirtyWhileInFrame 的注释）。
      if (this.bridgeSetDraftCapable) this.scheduleAutoSend()
      else this.selectionDirtyWhileInFrame = true
      return
    }
    this.selectionDirtyWhileInFrame = false
    this.scheduleAutoSend()
  }

  /**
   * v2.8.7：焦点从面板 iframe 交回宿主任意元素 → 补跑被 DOM 路径推迟过一次的那次选区处理。
   * 走同一条去抖链路，不会与紧随其后的 selectionchange 抢跑两次。
   */
  private readonly onDocFocusIn = (): void => {
    if (!this.selectionDirtyWhileInFrame) return
    const frame = this.currentFrame()
    if (frame !== null && document.activeElement === frame) return
    this.selectionDirtyWhileInFrame = false
    this.scheduleAutoSend()
  }

  /** 去抖调度一次自动注入判定（150ms 合并，避免连续框选刷出多次写入）。 */
  private scheduleAutoSend(): void {
    if (this.autoSendTimer !== null) {
      window.clearTimeout(this.autoSendTimer)
    }
    this.autoSendTimer = window.setTimeout(() => {
      this.autoSendTimer = null
      this.autoSendNow()
    }, 150)
  }

  /** 自动发送实际注入（仅 Markdown 编辑器；桥接未就绪/面板已关时跳过）。v2.3.3 原版，v2.4.3 回退。 */
  private autoSendNow(): void {
    const frame = this.currentFrame()
    if (!frame || !this.settings.bridgeEnabled || !this.bridgeReady || this.settings.selectionSendMode !== 'auto') {
      return
    }
    // v2.8.0（setDraft 设计 P2）：`noFocusWrite`＝页面脚本已确认官方 `setDraft` 可用。
    // 这条路是 Lexical **模型层**写入，**不需要输入框获得焦点**，因此下面两道"防抢焦点"的门控
    // 都不再必要（它们存在的唯一理由就是 DOM 路径必须 el.focus()）：
    //  · 打字静默期：不会把用户正在敲的键吸进聊天框 → 无需等待；
    //  · 焦点必须已在面板内：可以在用户停留在笔记侧时直接写入 → **框选即出现**。
    // 两者任一不成立时（客户端半未激活 / DSH 无该插槽 / dom 模式），下面逻辑与 v2.5.3 逐字一致。
    const noFocusWrite = this.bridgeSetDraftCapable
    // v2.5.3：用户正在笔记里打字（距最近一次按键 < TYPING_QUIET_MS）→ 本次自动注入跳过。
    // 自动填充写入时需要把焦点临时挪进 DSH 输入框，若此刻用户在敲键盘，按键就落进了聊天框。
    if (!noFocusWrite && Date.now() - this.lastNoteKeyAt < TYPING_QUIET_MS) return
    const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor
    if (!editor) return
    const focused = document.activeElement === frame
    if (!editor.somethingSelected()) {
      // 空选区：仅当先前由自动注入填充过才清除（避免误清用户手输内容）
      if (this.lastAutoInjected) {
        if (focused || noFocusWrite) {
          this.postDraft(frame, '')
          this.lastAutoInjected = false
        } else {
          // 焦点不在面板：延后到用户进入聊天框再清（此刻不需要动它，也就不会抢焦点）
          this.pendingAutoDraft = ''
        }
      }
      return
    }
    const message = this.bridgeSendText(editor)
    if (message === '') return
    if (!focused && !noFocusWrite) {
      // v2.5.3：焦点在笔记侧 → 只记下待写入内容，等 focusin 再写（避免把用户正在敲的键吸进 DSH）
      this.pendingAutoDraft = message
      return
    }
    this.postDraft(frame, message)
    this.lastAutoInjected = true
  }

  /** v2.5.3：页面回报"焦点进入输入框"→ 把暂存的隐式行补上（此刻输入框本来就有焦点，无需抢）。 */
  private flushPendingAutoDraft(frame: HTMLIFrameElement): void {
    const pending = this.pendingAutoDraft
    if (pending === null) return
    this.pendingAutoDraft = null
    this.postDraft(frame, pending)
    this.lastAutoInjected = pending !== ''
  }

  /**
   * v2.5.2：下发草稿（相同 frame + 相同文本不重复下发）。
   * 长会话下面板一侧会高频触发选区事件，重复下发同一份草稿会让页面反复"清空→重写"聊天框（表现为持续闪烁）。
   */
  private postDraft(frame: HTMLIFrameElement, text: string): void {
    if (this.lastDraftFrame === frame && this.lastDraftText === text) return
    this.lastDraftFrame = frame
    this.lastDraftText = text
    this.postToFrame(frame, { type: 'dsh-fill-draft', text })
  }

  /**
   * v2.5.2：填充遥测——每 3s 汇总一行写进诊断日志。
   * v2.8.7：细分到**每条路径**（`same` 幂等跳过 / `setdraft` 模型层成功 / `setdraft-dom` 模型层没过
   * 退 DOM / `field`、`edit` DOM 路径 / `superseded` 被新链作废）并统计失败数。
   * 为什么必须细分：本轮排"多次框选后越点越乱、最后一片空白"时，只有 total/wrote 两个数，
   * 完全看不出走的哪条路、有没有回滚、有没有链交叠——等于没有证据。
   */
  private logFill(note: string, had: boolean, ok: boolean): void {
    const s = this.fillStat
    const key = note === '' ? 'unknown' : note
    s.total += 1
    s.by[key] = (s.by[key] ?? 0) + 1
    if (key === 'same') s.same += 1
    else s.wrote += 1
    if (!ok) s.failed += 1
    if (had) s.composerFocus += 1
    const now = Date.now()
    if (now - this.fillStatAt < 3000) return
    this.fillStatAt = now
    const paths = Object.keys(s.by)
      .sort()
      .map((k) => `${k}:${String(s.by[k] ?? 0)}`)
      .join(' ')
    diagLog(
      this.diagDirs(),
      `fill 3s: total=${String(s.total)} same=${String(s.same)} wrote=${String(s.wrote)} failed=${String(s.failed)} composerFocus=${String(s.composerFocus)} paths=[${paths}]`,
    )
    this.fillStat = { total: 0, same: 0, wrote: 0, failed: 0, composerFocus: 0, by: {} }
  }

  /** 诊断日志候选目录（与 DshView 同一套规则：vault 插件目录 → manifest.dir → 临时目录）。 */
  private diagDirs(): string[] {
    let base: string | undefined
    try {
      base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.()
    } catch {
      base = undefined
    }
    return diagDirCandidates(base, this.app.vault.configDir, this.manifest.id, this.manifest.dir)
  }

  /** v3.4.1：记录最近激活的 DSH 面板；切回 Markdown 编辑时仍沿用上一次激活的 DSH 面板。 */
  private rememberActiveDshFrame(): void {
    try {
      const view = this.app.workspace.getActiveViewOfType(DshView)
      const frame = view?.getFrame() ?? null
      if (frame) this.activeDshFrame = frame
    } catch {
      // 旧 Obsidian / 测试替身没有 getActiveViewOfType 时退回 first-leaf 行为
    }
  }

  /** 当前 DSH 面板的 iframe：最近激活且仍存在的面板优先，其次当前激活面板，最后第一个。 */
  private currentFrame(): HTMLIFrameElement | null {
    const frames: HTMLIFrameElement[] = []
    for (const leaf of this.app.workspace.getLeavesOfType(DSH_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof DshView) {
        const frame = view.getFrame()
        if (frame) frames.push(frame)
      }
    }
    if (this.activeDshFrame !== null && frames.includes(this.activeDshFrame)) return this.activeDshFrame
    try {
      const active = this.app.workspace.getActiveViewOfType(DshView)?.getFrame() ?? null
      if (active !== null && frames.includes(active)) return active
    } catch {
      // 无 getActiveViewOfType 时退回第一个面板
    }
    return frames[0] ?? null
  }

  /** 向面板 iframe 发送消息（限定 targetOrigin 为本机 DSH 端口）。 */
  private postToFrame(frame: HTMLIFrameElement, payload: Record<string, unknown>): void {
    const win = frame.contentWindow
    if (!win) {
      return
    }
    try {
      win.postMessage(payload, endpointOrigin(this.endpoint()))
    } catch {
      // 跨源/状态异常时静默（降级路径会兜底）
    }
  }

  /** 等待桥接就绪：先 ping，收到 ready 或超时返回（ready 状态与 frame 身份绑定，面板重建后自动失效）。 */
  private async ensureBridgeReady(frame: HTMLIFrameElement, timeoutMs = 1500): Promise<boolean> {
    if (this.bridgeReady && this.bridgeReadyFrame === frame) {
      return true
    }
    this.bridgeReady = false
    this.bridgeReadyFrame = null
    this.postToFrame(frame, { type: 'dsh-bridge-ping' })
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !this.bridgeReady) {
      await new Promise((resolve) => window.setTimeout(resolve, 100))
    }
    return this.bridgeReady && this.bridgeReadyFrame === frame
  }

  /** 桥接未就绪时重建面板 iframe（加载带桥接脚本的新页面）并轮询等待握手就绪。 */
  private async reloadPanelAndWaitForBridge(totalMs = 3000): Promise<boolean> {
    // 失败冷却：30s 内不重复整页重建（避免每次发送都等重建+轮询）
    if (Date.now() < this.bridgeReloadCooldownUntil) {
      return false
    }
    await this.refreshView()
    const deadline = Date.now() + totalMs
    while (Date.now() < deadline) {
      const frame = this.currentFrame()
      if (frame && (await this.ensureBridgeReady(frame, 600))) {
        return true
      }
      await new Promise((resolve) => window.setTimeout(resolve, 200))
    }
    // 重建+轮询仍失败：进入 30s 冷却，期间不再重复重建
    this.bridgeReloadCooldownUntil = Date.now() + 30000
    return false
  }

  /** 桥接状态摘要（设置页展示请求形态/实际形态/链接健康/结构化失败与隔离备份路径）。 */
  getBridgeStatus(): {
    enabled: boolean
    installed: boolean
    ready: boolean
    requestedMode: BridgeInstallMode
    actualMode: 'package' | 'path' | 'none'
    packageMode: boolean
    linkState: BridgeLinkState
    needsRepair: boolean
    healthText: string
    conflictPath: string
    backupPath?: string
    reason?: string
    stage?: string
    code?: string
    detail?: string
  } {
    const home = this.dshHomeDir()
    const profile = this.settings.profile
    const paths = bridgeInstallPaths(home, profile)
    const inspection = inspectBridgeLink(paths.packageDir, paths.linkPath)
    const requestedMode = this.bridgeInstallMode()
    const last = this.lastBridgeInstallResult
    const lastFailed = last !== null && last.status === 'failed' ? last : null
    let reason: string | undefined
    let stage: string | undefined
    let code: string | undefined
    let detail: string | undefined
    let conflictPath = paths.linkPath
    let backupPath: string | undefined
    let needsRepair = false
    const linkStages: readonly string[] = ['inspect', 'quarantine', 'remove-link', 'create-link', 'verify']

    if (requestedMode === 'package') {
      if (inspection.state === 'legacy-copy') {
        reason = 'legacy-copy'
        stage = 'inspect'
        code = 'LEGACY_COPY'
        detail = inspection.detail
        needsRepair = true
      } else if (inspection.state === 'foreign-link') {
        reason = 'foreign-link'
        stage = inspection.stage ?? 'inspect'
        code = inspection.code ?? 'FOREIGN_LINK'
        detail = inspection.detail
        needsRepair = true
      } else if (inspection.state === 'occupied') {
        reason = 'occupied'
        stage = inspection.stage ?? 'inspect'
        code = inspection.code ?? 'OCCUPIED'
        detail = inspection.detail
        needsRepair = true
      } else if (inspection.state === 'error') {
        reason = inspection.reason ?? 'io'
        stage = inspection.stage ?? 'inspect'
        code = inspection.code ?? 'UNKNOWN'
        detail = inspection.detail
        needsRepair = true
      } else if (inspection.state === 'broken-own-link') {
        reason = 'broken-link'
        stage = 'inspect'
        code = 'BROKEN_OWN_LINK'
        detail = inspection.detail
        needsRepair = true
      } else if (inspection.state === 'absent' && this.settings.bridgeEnabled) {
        reason = 'missing'
        stage = 'inspect'
        code = 'LINK_MISSING'
        detail = inspection.detail
        needsRepair = true
      }
    }
    if (this.settings.bridgeEnabled && reason === undefined && paths.actualMode !== requestedMode) {
      reason = 'mode-mismatch'
      stage = 'inspect'
      code = `ACTUAL_${paths.actualMode.toUpperCase()}_REQUESTED_${requestedMode.toUpperCase()}`
      detail = `requested ${requestedMode}, actual ${paths.actualMode}`
      needsRepair = true
    }

    if (lastFailed !== null) {
      reason = lastFailed.reason ?? reason
      stage = lastFailed.stage ?? stage
      code = lastFailed.code ?? code
      detail = lastFailed.detail ?? detail
      conflictPath = lastFailed.conflictPath ?? conflictPath
      backupPath = lastFailed.backupPath ?? backupPath
      needsRepair = needsRepair || (lastFailed.stage !== undefined && linkStages.includes(lastFailed.stage))
    } else if (last !== null && last.healed === true && last.backupPath !== undefined && paths.packageMode) {
      backupPath = last.backupPath
    }

    const healedSelf = last !== null && last.healed === true && paths.packageMode && lastFailed === null
    const healthText = this.bridgeLinkHealthText({
      reason,
      stage,
      code,
      detail,
      conflictPath,
      ...(backupPath !== undefined ? { backupPath } : {}),
      healed: healedSelf,
    })
    return {
      enabled: this.settings.bridgeEnabled,
      installed: paths.installed,
      ready: this.bridgeReady,
      requestedMode,
      actualMode: paths.actualMode,
      packageMode: paths.packageMode,
      linkState: paths.linkState,
      needsRepair,
      healthText,
      conflictPath,
      ...(backupPath !== undefined ? { backupPath } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(stage !== undefined ? { stage } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(detail !== undefined ? { detail } : {}),
    }
  }

  /** 结构化失败的本地化描述（设置页/通知共用；保留阶段与实际系统码）。 */
  describeBridgeInstallFailure(result: BridgeInstallResult): string {
    const reason = this.bridgeLinkReasonText(result.reason)
    const detail = result.detail ?? ''
    if (result.stage === undefined && result.code === undefined) {
      return detail !== '' ? detail : reason
    }
    return t('settings.bridge.link.failureDetail', {
      reason,
      stage: result.stage ?? '',
      code: result.code ?? '',
      detail,
    })
  }

  private bridgeLinkReasonText(reason?: string): string {
    switch (reason) {
      case 'occupied':
        return t('settings.bridge.link.reason.occupied')
      case 'foreign-link':
        return t('settings.bridge.link.reason.foreignLink')
      case 'broken-link':
        return t('settings.bridge.link.reason.brokenLink')
      case 'permission':
        return t('settings.bridge.link.reason.permission')
      case 'missing':
        return t('settings.bridge.link.reason.missing')
      case 'legacy-copy':
        return t('settings.bridge.link.reason.legacyCopy')
      case 'patch':
        return t('settings.bridge.link.reason.patch')
      case 'mode-mismatch':
        return t('settings.bridge.link.reason.modeMismatch')
      case 'io':
        return t('settings.bridge.link.reason.io')
      default:
        return t('settings.bridge.link.reason.io')
    }
  }

  private bridgeLinkHealthText(info: {
    reason?: string
    stage?: string
    code?: string
    detail?: string
    conflictPath?: string
    backupPath?: string
    healed: boolean
  }): string {
    const lines: string[] = []
    if (info.reason !== undefined) {
      lines.push(
        t('settings.bridge.link.issueLine', {
          reason: this.bridgeLinkReasonText(info.reason),
          stage: info.stage ?? '',
          code: info.code ?? '',
        }),
      )
      if (info.detail !== undefined && info.detail !== '') {
        lines.push(t('settings.bridge.link.detailLine', { detail: info.detail }))
      }
      if (info.conflictPath !== undefined && info.conflictPath !== '') {
        lines.push(t('settings.bridge.link.conflictLine', { path: info.conflictPath }))
      }
    }
    if (info.healed) {
      lines.push(t('settings.bridge.link.healedLine', { path: info.backupPath ?? '' }))
    } else if (info.backupPath !== undefined && info.backupPath !== '') {
      lines.push(t('settings.bridge.link.backupLine', { path: info.backupPath }))
    }
    return lines.join('\n')
  }

  /** 设置页「重新写入」入口（统一记录最近结果，供健康状态展示）。 */
  rewriteBridgeFilesNow(): BridgeInstallResult {
    const result = writeBridgeFiles(
      this.dshHomeDir(),
      this.manifest.version,
      this.settings.profile,
      this.bridgeInstallMode(),
    )
    this.lastBridgeInstallResult = result
    return result
  }

  /** 设置页确认后的「修复桥接链接」：整体隔离占用项 → 重建链接 → 重试桥接写入。 */
  requestBridgeLinkRepair(): void {
    const s = this.getBridgeStatus()
    if (s.requestedMode !== 'package') return
    new ConfirmModal(this.app, {
      title: t('settings.bridge.link.repair.confirmTitle'),
      body: t('settings.bridge.link.repair.confirmBody', { path: s.conflictPath }),
      danger: t('settings.bridge.link.repair.confirmDanger'),
      confirmText: t('settings.bridge.link.repair.confirmBtn'),
      onConfirm: () => this.repairBridgeLink(),
    }).open()
  }

  private async repairBridgeLink(): Promise<void> {
    const wasEnabled = this.settings.bridgeEnabled
    if (!wasEnabled) {
      this.settings.bridgeEnabled = true
      await this.saveSettings()
    }
    const r = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, this.settings.profile, 'package', {
      allowQuarantineUnknown: true,
    })
    this.lastBridgeInstallResult = r
    if (r.status === 'failed') {
      if (!wasEnabled) {
        this.settings.bridgeEnabled = false
        await this.saveSettings()
      }
      new Notice(t('settings.bridge.link.repair.fail', { err: this.describeBridgeInstallFailure(r) }), 12000)
      refreshSettingTab(this.settingsTab)
      return
    }
    if (!wasEnabled) {
      this.scheduleActiveFileSync(0)
      this.lastVaultStateKey = ''
      this.pushVaultState(true)
    }
    new Notice(t('settings.bridge.link.repair.updated'), 10000)
    refreshSettingTab(this.settingsTab)
  }

  /**
   * 关闭桥接（用户主动点总开关触发）：先弹窗说明「关闭即失去哪些插件功能」，
   * 确认后才摘除补丁与包链接；取消时什么都不做，总开关保持开启。
   */
  requestDisableBridge(): void {
    new BridgeDisableModal(this.app, async () => {
      await this.applyBridgeEnabled(false)
    }).open()
  }

  /**
   * 应用桥接总开关（v3.2.0）。
   * - 关闭：落盘设置 false → 摘除补丁条目与 node_modules 链接 → 停用宿主侧全部桥接入口；
   *   DSH 服务内存里仍加载着旧插件，需重启服务彻底卸载（界面提示）。
   * - 开启：落盘 true → 写回桥接文件 → 提示重启；若写入失败则回退为关闭，避免「看起来开了但没装」。
   */
  async applyBridgeEnabled(enabled: boolean): Promise<void> {
    if (this.settings.bridgeEnabled === enabled) return
    if (!enabled) {
      this.settings.bridgeEnabled = false
      await this.saveSettings()
      const r = removeBridgeInstall(this.dshHomeDir(), this.settings.profile)
      if (r.error !== undefined && !r.removedEntry) {
        // 补丁条目没摘掉：回退开关，避免下次启动仍加载桥接而界面声称已关闭
        this.settings.bridgeEnabled = true
        await this.saveSettings()
        new Notice(t('settings.bridge.rewrite.fail', { err: r.error }), 12000)
        refreshSettingTab(this.settingsTab)
        return
      }
      this.bridgeReady = false
      this.bridgeReadyFrame = null
      this.lastDraftFrame = null
      this.lastDraftText = ''
      this.lastAutoInjected = false
      this.unregisterAutoSend()
      this.bridgeSessionId = ''
      this.stopBridgeLiveHeartbeat(true)
      this.clearActiveFileContext()
      // 清掉可能残留的待写入草稿与选区守卫
      this.pendingAutoDraft = null
      this.selectionDirtyWhileInFrame = false
      this.lastBridgeInstallResult = null
      new Notice(r.error !== undefined ? t('settings.bridge.rewrite.fail', { err: r.error }) : t('notice.bridgeDisabled'), 10000)
      refreshSettingTab(this.settingsTab)
      return
    }
    this.settings.bridgeEnabled = true
    await this.saveSettings()
    const r = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, this.settings.profile, this.bridgeInstallMode())
    this.lastBridgeInstallResult = r
    if (r.status === 'failed') {
      this.settings.bridgeEnabled = false
      await this.saveSettings()
      new Notice(t('settings.bridge.rewrite.fail', { err: this.describeBridgeInstallFailure(r) }), 12000)
      refreshSettingTab(this.settingsTab)
      return
    }
    new Notice(t('notice.bridgeEnabled'), 10000)
    this.scheduleActiveFileSync(0)
    this.lastVaultStateKey = ''
    this.pushVaultState(true)
    refreshSettingTab(this.settingsTab)
  }

  /** 主动探测桥接是否已加载（设置页展示用）：向面板发 ping 并短暂等待 ready。 */
  async probeBridgeReady(): Promise<boolean> {
    const frame = this.currentFrame()
    if (!frame) {
      return false
    }
    return this.ensureBridgeReady(frame, 800)
  }

  /**
   * 生效的 DSH 主目录（v3.2.0）：插件设置 `dshHome` > 环境变量 DSH_HOME > 默认 `~/.dsh`。
   * 所有 profile/桥接/备份/清理/会话路径都必须走这里，保证与启动 DSH 时注入的 DSH_HOME 一致。
   */
  dshHomeDir(): string {
    return resolveDshHome(this.settings.dshHome)
  }

  /**
   * 用户点击「应用并重启」切换 DSH_HOME：先校验、弹确认（会重启服务、新目录不共享旧数据），
   * 确认后落盘并切换。
   */
  requestDshHomeChange(nextRaw: string): void {
    if (this.settings.vaultIsolation) {
      new Notice(t('settings.dshHome.isolationBlocked'), 10000)
      return
    }
    const raw = String(nextRaw ?? '').trim()
    const nextSetting = raw === '' ? '' : expandDshHomePath(raw)
    if (nextSetting !== '' && (nextSetting.includes('\0') || (existsSync(nextSetting) && !statSync(nextSetting).isDirectory()))) {
      new Notice(t('settings.dshHome.fail', { err: t('settings.dshHome.invalid') }), 10000)
      return
    }
    const cur = this.dshHomeDir()
    const next = resolveDshHome(nextSetting)
    if (nextSetting === this.settings.dshHome || next === cur) {
      new Notice(t('settings.dshHome.same'), 6000)
      return
    }
    new ConfirmModal(this.app, {
      title: t('settings.dshHome.confirmTitle'),
      body: t('settings.dshHome.confirmBody', { cur, next }),
      danger: t('settings.dshHome.warn'),
      confirmText: t('settings.dshHome.apply'),
      onConfirm: async () => {
        await this.applyDshHomeChange(nextSetting)
      },
    }).open()
  }

  /**
   * 应用 DSH_HOME 切换：保存设置 → 新目录确保 profile/桥接 → 重建服务并重启 → 刷新面板。
   * 前置步骤（profile/桥接落盘）失败时回退设置，避免插件与 DSH 进程指向不同目录。
   */
  async applyDshHomeChange(nextSetting: string): Promise<{ ok: boolean; error?: string }> {
    if (this.settings.vaultIsolation) {
      const msg = t('settings.dshHome.isolationBlocked')
      new Notice(msg, 10000)
      return { ok: false, error: msg }
    }
    const prevSetting = this.settings.dshHome
    const prevHome = this.dshHomeDir()
    const nextHome = resolveDshHome(nextSetting)
    if (nextHome === prevHome) {
      new Notice(t('settings.dshHome.same'), 6000)
      return { ok: true }
    }
    let wasOnline = false
    try {
      wasOnline = await this.service.probe()
    } catch {
      wasOnline = false
    }
    this.settings.dshHome = nextSetting
    await this.saveSettings()
    try {
      if (this.settings.profile !== 'web') {
        const ensured = await ensureProfile(nextHome, this.settings.profile)
        if (ensured.kind === 'failed') throw new Error(ensured.error)
      }
      if (this.settings.bridgeEnabled) {
        const bridge = writeBridgeFiles(nextHome, this.manifest.version, this.settings.profile, this.bridgeInstallMode())
        this.lastBridgeInstallResult = bridge
        if (bridge.status === 'failed') throw new Error(this.describeBridgeInstallFailure(bridge))
      }
      this.reconfigureService()
      this.resetAuthState()
      if (wasOnline || this.settings.autoStart) {
        await this.doRestart()
      } else {
        await this.refreshView()
      }
      this.scheduleActiveFileSync(0)
      new Notice(t('settings.dshHome.done', { path: nextHome }), 10000)
      refreshSettingTab(this.settingsTab)
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.settings.dshHome = prevSetting
      await this.saveSettings()
      this.reconfigureService()
      new Notice(t('settings.dshHome.fail', { err: msg }), 12000)
      refreshSettingTab(this.settingsTab)
      return { ok: false, error: msg }
    }
  }

  /**
   * v3.4.0：可选的每库隔离。开启时把当前库切换到独立 DSH_HOME（`~/.dsh-obsidian/vaults/<key>`）
   * 与一个空闲回环端口，并复制原目录的通用凭据/设置；关闭时恢复开启前的 DSH_HOME 与端口。
   * 仅托管模式可用；外部实例的连接方式不改变它自己管理的数据。
   */
  async setVaultIsolation(enabled: boolean): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.vaultIsolationExternal'), 10000)
      return
    }
    if (enabled === this.settings.vaultIsolation) return
    const root = this.vaultRoot()
    const prevSetting = this.settings.dshHome
    const prevHome = resolveDshHome(prevSetting)
    const prevPort = this.settings.port

    if (enabled) {
      if (String(root ?? '').trim() === '') {
        new Notice(t('notice.vaultIsolationFail', { err: t('notice.vaultIsolationNoVault') }), 12000)
        return
      }
      let port = 0
      try {
        port = await pickVaultIsolationPort(root)
      } catch (err) {
        new Notice(t('notice.vaultIsolationFail', { err: err instanceof Error ? err.message : String(err) }), 12000)
        return
      }
      const targetHome = vaultIsolationHome(root)
      this.settings.vaultIsolation = true
      this.settings.vaultIsolationPrevDshHome = prevSetting
      this.settings.vaultIsolationPrevPort = prevPort
      this.settings.dshHome = targetHome
      this.settings.port = port
      try {
        seedVaultIsolationHome(prevHome, targetHome)
        await this.saveSettings()
        if (this.settings.profile !== 'web') {
          const ensured = await ensureProfile(targetHome, this.settings.profile)
          if (ensured.kind === 'failed') throw new Error(ensured.error)
        }
        if (this.settings.bridgeEnabled) {
          const bridge = writeBridgeFiles(targetHome, this.manifest.version, this.settings.profile, this.bridgeInstallMode())
          this.lastBridgeInstallResult = bridge
          if (bridge.status === 'failed') throw new Error(this.describeBridgeInstallFailure(bridge))
        }
        this.reconfigureService()
        this.resetAuthState()
        this.dshSuspended = false
        const state = await this.service.ensureOnline(true)
        if (state.kind !== 'online') throw new Error(state.message)
        await this.refreshView()
        this.scheduleActiveFileSync(0)
        refreshSettingTab(this.settingsTab)
        new Notice(t('notice.vaultIsolationOn', { home: targetHome, port: String(port) }), 12000)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.settings.vaultIsolation = false
        this.settings.vaultIsolationPrevDshHome = ''
        this.settings.vaultIsolationPrevPort = 0
        this.settings.dshHome = prevSetting
        this.settings.port = prevPort
        await this.saveSettings()
        this.reconfigureService()
        this.resetAuthState()
        await this.refreshView()
        refreshSettingTab(this.settingsTab)
        new Notice(t('notice.vaultIsolationFail', { err: msg }), 12000)
      }
      return
    }

    const restoreHome = this.settings.vaultIsolationPrevDshHome
    const restorePort = this.settings.vaultIsolationPrevPort > 0 ? this.settings.vaultIsolationPrevPort : 3080
    this.settings.vaultIsolation = false
    this.settings.dshHome = restoreHome
    this.settings.port = restorePort
    await this.saveSettings()
    try {
      const home = resolveDshHome(restoreHome)
      if (this.settings.profile !== 'web') {
        const ensured = await ensureProfile(home, this.settings.profile)
        if (ensured.kind === 'failed') throw new Error(ensured.error)
      }
      if (this.settings.bridgeEnabled) {
        const bridge = writeBridgeFiles(home, this.manifest.version, this.settings.profile, this.bridgeInstallMode())
        this.lastBridgeInstallResult = bridge
        if (bridge.status === 'failed') throw new Error(this.describeBridgeInstallFailure(bridge))
      }
      this.reconfigureService()
      this.resetAuthState()
      this.dshSuspended = false
      const state = await this.service.ensureOnline(true)
      if (state.kind !== 'online') throw new Error(state.message)
      this.settings.vaultIsolationPrevDshHome = ''
      this.settings.vaultIsolationPrevPort = 0
      await this.saveSettings()
      await this.refreshView()
      this.scheduleActiveFileSync(0)
      refreshSettingTab(this.settingsTab)
      new Notice(t('notice.vaultIsolationOff', { port: String(restorePort) }), 10000)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.settings.vaultIsolation = true
      this.settings.dshHome = vaultIsolationHome(root)
      this.settings.port = prevPort
      await this.saveSettings()
      this.reconfigureService()
      this.resetAuthState()
      await this.refreshView()
      refreshSettingTab(this.settingsTab)
      new Notice(t('notice.vaultIsolationFail', { err: msg }), 12000)
    }
  }

  /**
   * v2.4.4：桥接注入熔断提示。
   * 背景：桥接曾按 step 重复注入「编辑指令」（上下文压缩后去重失效 → 自增强循环），
   * 真机后果是单会话 11.8MB / 面板 DOM 279 万字并最终拖垮 DSH。改造后桥接用 DSH 原生
   * `agent.inbox` 一次性投递 + 本地台账去重，并在单会话注入超过上限时停止注入、留下 storm 标记。
   * 这里在插件加载时读取该标记：提示用户一次并清除（不循环弹窗）。
   */
  private reportInjectStormIfAny(): void {
    try {
      const dir = bridgeStateDir(this.dshHomeDir(), this.settings.profile)
      // v2.8.7：「台账不存在」与「台账读坏了」是两回事——后者意味着注入去重与限流已静默失效，
      // 而 loadLedger 只会退回空台账、看上去一切正常；必须在诊断日志里留一行，否则真机遇到
      // 注入风暴时插件和日志都会说"没投过"。
      const health = inspectLedger(dir)
      if (health.exists && !health.parseOk) {
        diagLog(this.diagDirs(), 'inject-ledger 无法解析：注入去重/限流已失效（桥接侧同时留了 ledger-corrupt 记录）')
      }
      const storm = readStorm(dir)
      if (storm === null) return
      clearStorm(dir)
      new Notice(t('notice.injectStormStopped', { n: String(INJECT_LIMITS.maxSessionInjections) }), 15000)
    } catch {
      // 读取失败不影响加载
    }
  }

  /**
   * 用户显式结束 DSH 进程的入口（v3.2.0）：先枚举当前 DSH 进程与端口状态，再弹确认框。
   * 仅枚举/弹窗，不杀进程；用户确认后由 killDshProcessesAction 执行。
   */
  async openKillDshModal(): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    let processes: DshProcessInfo[] = []
    try {
      processes = await listDshProcesses()
    } catch {
      processes = []
    }
    let online = false
    try {
      online = await this.service.probe()
    } catch {
      online = false
    }
    if (processes.length === 0 && !online) {
      new Notice(t('notice.noDshProcesses'), 6000)
      return
    }
    new KillDshModal(this.app, {
      port: this.settings.port,
      online,
      processes,
      onKill: (scope) => void this.killDshProcessesAction(scope),
    }).open()
  }

  /** 是否处于「用户已手动结束 DSH，保持停止」状态（面板渲染据此不自动拉起）。 */
  isDshSuspended(): boolean {
    return this.dshSuspended
  }

  /** 面板「唤醒干活」/用户显式恢复：清除保持停止标记并刷新面板（autoStart 开时即拉起）。 */
  async resumeDshService(): Promise<void> {
    this.dshSuspended = false
    // 显式点「唤醒干活」：即使关闭了「离线时自动启动」，也启动这一次（避免按钮空转）。
    if (!this.settings.autoStart && this.isDshInstalled()) {
      try {
        await this.service.ensureOnline(true)
      } catch {
        // 失败原因由随后的面板刷新（renderAsleep）展示
      }
    }
    await this.refreshView()
  }

  /** 启动行为变更（v3.2.0）：只更新当前 ServiceManager 的内存选项，不 dispose/不杀正在运行的 DSH。 */
  applyStartupBehaviorChange(): void {
    this.service?.updateRuntimeOptions({
      autoStart: this.settings.autoStart,
      detached: this.settings.detached,
      readyTimeoutMs: Math.max(60, this.settings.readyTimeoutSec) * 1000,
    })
  }

  /**
   * 结束 DSH 进程（用户确认后执行）：
   * - `port`：仅结束当前端口的 DSH（精确端口 + DSH 身份校验）；端口未被 DSH 占用时不误杀；
   * - `all`：复用升级前的全机杀逻辑（命令行白名单，绝不误杀无关 Node），会连带桌面版等外部实例。
   * 成功后进入「保持停止」：不自动拉起；面板显示「已手动结束」，点唤醒/重启才恢复。
   */
  async killDshProcessesAction(scope: 'port' | 'all'): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const progress = new TaskProgressModal(this.app, {
      title: t('kill.progressTitle'),
      description: t('kill.progressDesc'),
      initialStatus: t('kill.progressStop'),
    })
    progress.open()
    let killed = 0
    let wasOnline = false
    try {
      wasOnline = await this.service.probe()
    } catch {
      wasOnline = false
    }
    try {
      progress.update(t('kill.progressStop'), 40)
      if (scope === 'all') {
        const targets = await killDshProcesses()
        killed = targets.length
        // 兜底清理端口占用者（若包装层未被全机杀命中）
        this.killPortProcess()
        const free = await this.service.waitPortFree(10000)
        if (killed === 0 && !wasOnline) {
          progress.close()
          new Notice(t('kill.none'), 6000)
          return
        }
        if (wasOnline && free === false) {
          progress.fail()
          progress.close()
          new Notice(t('kill.portFail'), 12000)
          return
        }
      } else {
        const pids = portOwnerPids(this.settings.port)
        if (pids.length === 0 && !wasOnline) {
          progress.close()
          new Notice(t('kill.none'), 6000)
          return
        }
        this.killPortProcess()
        const free = await this.service.waitPortFree(10000)
        killed = pids.length
        if (free === false) {
          progress.fail()
          progress.close()
          new Notice(t('kill.portFail'), 12000)
          return
        }
      }
      this.dshSuspended = true
      this.service?.dispose()
      this.resetAuthState()
      this.buildService()
      this.bridgeSessionId = ''
      this.stopBridgeLiveHeartbeat(true)
      this.clearActiveFileContext()
      await this.refreshView()
      progress.done()
      progress.close()
      if (scope === 'all') new Notice(t('kill.doneAll', { n: String(killed) }), 10000)
      else new Notice(t('kill.donePort'), 10000)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      progress.fail(msg)
      progress.close()
      new Notice(msg, 12000)
    } finally {
      refreshSettingTab(this.settingsTab)
    }
  }

  /**
   * 重启 DSH 服务（v2.6.0 作用域化）：只终止**本插件拉起/登记**的残留进程后重新启动，
   * 不再全机杀 DSH——多 profile 协同（如 desktop 版 web@3080）下，点重启不影响外部实例。
   * 端口被「非受管 DSH 进程」占用（升级前的无注册表旧实例、或撞端口的外部实例）时弹确认框，
   * 由用户显式授权后才按旧语义清理该端口占用者（绝不静默杀）。
   */
  async restartDshService(): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const progress = new TaskProgressModal(this.app, {
      title: t('restart.progressTitle'),
      description: t('restart.progressDesc'),
      initialStatus: t('restart.progressStopping'),
    })
    progress.open()
    let outcome: 'ok' | 'external'
    try {
      progress.update(t('restart.progressStopping'), 15)
      outcome = await this.service.restartManaged()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      progress.fail(t('notice.restartFailed', { msg }))
      return
    }
    if (outcome === 'external') {
      progress.close()
      new ConfirmModal(this.app, {
        title: t('restart.foreignTitle'),
        body: t('restart.foreignBody', { port: this.settings.port }),
        confirmText: t('restart.foreignConfirm'),
        onConfirm: async () => {
          killPortOwner(this.settings.port)
          await this.doRestart()
        },
      }).open()
      return
    }
    try {
      const state = await this.doRestart(progress)
      if (state.kind === 'online') {
        progress.done(t('restart.progressDone'))
        progress.close()
      } else {
        // 失败时保留弹窗与原因；doRestart 已发失败 Notice
        progress.fail(t('notice.restartFailed', { msg: state.message }))
      }
    } catch (err) {
      progress.fail(err instanceof Error ? err.message : String(err))
      return
    }
  }

  /** 重启执行体（作用域杀之后）：重建 ServiceManager → 清认证缓存 → 拉起 → 刷新面板。 */
  private async doRestart(progress?: TaskProgressModal): Promise<DshServiceState> {
    this.dshSuspended = false
    this.service?.dispose()
    this.buildService()
    this.resetAuthState()
    progress?.update(t('restart.progressStarting'), 60)
    const state = await this.service.ensureOnline(true)
    progress?.update(t('restart.progressStarting'), 95)
    await this.refreshView()
    new Notice(
      state.kind === 'online' ? t('notice.restarted') : t('notice.restartFailed', { msg: state.message }),
      state.kind === 'online' ? 6000 : 10000,
    )
    return state
  }

  /**
   * v2.9.5 内嵌界面不可用时的兜底（用户第 3 项要求）：回退到本插件**已实测适配**的 DSH 版本。
   *
   * 只在用户于「内嵌界面暂不可用」页主动点「回退到适配版本 DSH」后进入，且先弹确认框列出目标版本与
   * 操作后果（会结束本机 DSH 进程、安装期间面板短暂离线）——升级/降级属需要显式同意的操作，与更新
   * 确认同一形态；环境类判定本身仍然不弹窗（[[用户偏好]]第 22 条）。
   *
   * 复用升级通道 `updateGlobalCli`：结束本机 DSH 进程 → `npm i -g @deepseek-ai/dsh@<version>`（官方源失败
   * 自动切 npmmirror）→ 重启服务并刷新面板；失败时尽力把原服务拉回，不把用户留在离线状态。
   * 目标版本由 `compat.fallbackTargetFor()` 统一计算：高于上界→上界；已在上界内→严格更低的最高已测版本
   * （真正的回退）；目标恰等于当前版本时不做无意义重装，只提示重载/重启。
   */
  async fallbackToAdaptedDsh(): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const range = adaptedRangeLabel()
    const current = (await this.getDshVersion()).trim()
    const target = fallbackTargetFor(current)
    if (current !== '' && compareVersions(current, target) === 0) {
      new Notice(t('view.blocked.fallbackSame', { v: target }), 12000)
      return
    }
    const shownCurrent = current === '' ? t('up.unknown') : current
    new ConfirmModal(this.app, {
      title: t('view.blocked.fallback', { v: target }),
      body: `${t('view.blocked.fallbackConfirmBody', { v: target })}\n\n${t('view.blocked.fallbackHint', { cur: shownCurrent, v: target, range })}`,
      confirmText: t('view.blocked.fallbackConfirm'),
      onConfirm: async () => {
        new Notice(t('view.blocked.fallbackRunning', { v: target }), 12000)
        // v3.4.2：回退也是换 DSH 版本（改全局 CLI），与其他更新路径一样先自动备份（自动备份只留最新一份）
        if (!(await this.backupBeforeUpgrade())) return
        const r = await this.updateGlobalCli(target)
        if (r.ok) {
          // 回退成功后的收尾（2026-12-14）：`updateGlobalCli` 只负责装包、重启服务并刷新面板，
          // 而桥接文件、认证缓存、以及「插件按哪个版本做适配」这几件事仍停在旧版本视角。这里按顺序补齐：
          // ① 先按插件当前源码把桥接落到磁盘（内容哈希幂等；与更新流程同一顺序，避免服务先起、脚本还旧）；
          // ② 清掉上一进程的 token 缓存；③ 再刷新一次面板（updateGlobalCli 已刷过，重复调用无副作用）；
          // ④ 最后延时重载插件自身，让它按回退后的版本重新走一遍适配与桥接安装。
          this.rewriteBridgeAfterUpdate()
          this.resetAuthState()
          await this.refreshView()
          new Notice(t('view.blocked.fallbackDone', { v: target }), 8000)
          // **必须**经 setTimeout：disablePlugin 会卸载当前插件（含本回调所在的实例），同步调用会在
          // 这条栈还没返回时就把自己拆掉，后续代码（Notice、刷新）全部丢失。延时 1200ms 让这一拍先走完。
          window.setTimeout(() => { this.reloadSelf() }, 1200)
        } else {
          new Notice(t('view.blocked.fallbackFail', { err: r.message, v: target }), 15000)
        }
      },
    }).open()
  }

  /**
   * 重载插件自身（2026-12-14）：`disablePlugin` 后再 `enablePlugin`，让插件按**回退后的** DSH 版本
   * 重新走一遍适配判定与桥接安装（桥接文件里有按版本挑的注入路径，onload 才会重新落盘/自愈）。
   *
   * 静默契约：拿不到插件管理器（未来 API 变动）或卸载/重载抛错都**跳过**——回退本身已经完成、
   * 面板也已刷新，这里失败不影响用户，不得弹错误框、也不得干扰已发出的 Notice。
   */
  private reloadSelf(): void {
    // 2026-12-14：未开「离线自动启动」时不重载。插件卸载会经由 `ServiceManager.dispose()` 结束
    // 本插件拉起的 DSH 进程树，而 autoStart=false 时 onload 不会把它拉回来——刚回退装好的服务
    // 会停在离线态，比不重载更糟。此时回退结果已由 updateGlobalCli + refreshView 生效。
    if (!this.settings.autoStart) return
    try {
      const manager = (this.app as unknown as {
        plugins?: {
          disablePlugin?: (id: string) => Promise<void> | void
          enablePlugin?: (id: string) => Promise<void> | void
        }
      }).plugins
      const disable = manager?.disablePlugin
      const enable = manager?.enablePlugin
      if (disable === undefined || enable === undefined) return
      // disable 之后本插件实例已卸载：enable 由 Obsidian 侧接管新实例，这里只负责把两步排成序
      void Promise.resolve(disable.call(manager, this.manifest.id))
        .then(() => enable.call(manager, this.manifest.id))
        .catch(() => undefined)
    } catch {
      // 静默跳过（见上方契约）
    }
  }

  /** 结束监听 DSH 端口的进程（复用 service-manager 的安全实现：精确端口匹配 + DSH 身份校验，避免误杀无关进程）。 */
  private killPortProcess(): void {
    killPortOwner(this.settings.port)
  }

  /**
   * 结束机器上所有 DSH 进程（v2.4.0）：仅升级/重装路径调用（v2.6.0 起常规「重启服务」改走作用域重启）。
   * 目的：①释放 koffi.node 等原生依赖的文件锁（否则 npm 就地升级会 EBUSY 半途夭折，
   * 留下新旧混合的依赖树）；②避免旧实例继续占用端口或写会话。命令行为白名单匹配，不误杀无关 node。
   * v2.6.0：多 profile 共存提示——全机杀会连带停止 desktop 版等外部实例（升级前明示）。
   */
  private async killAllDshProcesses(): Promise<number> {
    // 升级/重装/备份修复等内部流程结束后会重新拉起服务：清除「用户手动结束」的保持停止标记
    this.dshSuspended = false
    new Notice(t('notice.killAllForUpgrade'), 10000)
    let killed: { pid: number }[] = []
    try {
      killed = await killDshProcesses()
    } catch {
      return 0
    }
    // v2.4.4：等端口真正释放后再返回——否则紧随其后的 ensureOnline() 会把"正在死去的旧进程"判为
    // online、不拉起新服务，面板随之白屏（真机症状：设置里重启服务 → 白屏 → 刷新报错 → 再重启才正常）。
    try {
      const free = await this.service?.waitPortFree(12000)
      if (free === false) {
        // 超时仍被占用：再补一次端口占用者清理（精确端口 + DSH 身份校验，不误杀无关进程）
        this.killPortProcess()
        await this.service?.waitPortFree(5000)
      }
    } catch {
      // 忽略：探活失败不影响后续 ensureOnline 自行判断
    }
    if (killed.length > 0) {
      new Notice(t('notice.dshProcessesKilled', { n: String(killed.length) }), 8000)
    }
    return killed.length
  }

  /**
   * 丢弃认证缓存（v2.4.0）：DSH 升级/重启后 launch token 会换新，
   * 旧的认证 URL 与 cookie 会让面板与直发请求命中 `dsh web authentication required`。
   */
  private resetAuthState(): void {
    this.service?.clearLaunchUrl()
    resetDshApiSession()
  }

  /**
   * DSH 升级/重装前的**全量**备份（v2.9.8 扩面）：聊天记录 + 插件（profiles/plugins）+ 注册技能
   * + 附件 + 凭据/设置/.env 一起保底，且只保留最新一份（旧备份自动轮换）。
   * 返回 false 表示备份失败——调用方应中止升级（会话格式随版本漂移，备份是唯一的通用兜底；
   * 2026-11-16 事故：只备份 sessions 导致「更新后插件全丢」无法回滚）。
   */
  private async backupBeforeUpgrade(): Promise<boolean> {
    const home = this.dshHomeDir()
    try {
      const r = await backupBeforeUpgrade(home)
      if (r === null) {
        new Notice(t('notice.backupNone'), 6000)
        return true
      }
      const pruned = r.pruned.length > 0 ? ' ' + t('notice.backupPruned', { n: String(r.pruned.length) }) : ''
      new Notice(
        t('notice.backupDone', {
          n: String(r.totalFiles),
          size: formatBytes(r.totalBytes),
          dir: r.backupDir,
          items: String(r.items.length),
        }) + pruned,
        12000,
      )
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      new Notice(t('notice.backupFail', { err: msg }), 15000)
      return false
    }
  }

  /**
   * 升级后只读预检（v2.4.0）：把「磁盘上的会话数」与「新版能列出的会话数」对照。
   * 只报告，不改写任何会话文件——修复需用户显式同意（见变更日志与诊断报告）。
   */
  private async precheckSessionsAfterUpgrade(): Promise<void> {
    try {
      const home = this.dshHomeDir()
      const onDisk = countSessionLogs(home)
      const listed = await listSessions(this.endpoint(), this.service?.getLaunchUrl() ?? '')
      if (!listed.ok) {
        new Notice(t('notice.sessionPrecheckFail', { err: listed.error }), 15000)
        return
      }
      const n = listed.value.items.length
      if (onDisk > 0 && n < onDisk) {
        // 只提示、不自动改盘：修复由用户在设置页「备份与修复」中显式发起
        new Notice(t('notice.sessionPrecheckWarn', { listed: String(n), files: String(onDisk) }), 20000)
      } else {
        new Notice(t('notice.sessionPrecheckOk', { n: String(n) }), 6000)
      }
    } catch {
      // 预检失败不阻断升级流程
    }
  }

  /**
   * 一键安装 DSH 本体到指定目录并自动配置启动项；onStep 回调安装进度（step + 可选 percent）；返回是否成功。
   * @param cliSpec 显式钉住全局 CLI 安装目标（如回退/指定版本）；缺省按实测适配上界（`DSH_ADAPTED_MAX_TESTED`）安装
   * @param opts.forceCli 重装时强制对齐目标版本（即使全局残留别的版本）
   */
  /**
   * v3.4.1：一键配置会触发全局安装/补装流程，先明确告知会结束本机全部 DSH 实例并要求确认。
   * 更新与清理重装已有各自的确认弹窗，此入口只补一键配置的缺口。
   */
  async confirmGlobalInstall(): Promise<boolean> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return false
    }
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const done = (value: boolean): void => {
        if (settled) return
        settled = true
        resolve(value)
      }
      new ConfirmModal(this.app, {
        title: t('modal.globalInstall.title'),
        body: t('modal.globalInstall.body'),
        danger: t('modal.globalInstall.danger'),
        confirmText: t('modal.globalInstall.confirm'),
        onConfirm: () => done(true),
        onCancel: () => done(false),
      }).open()
    })
  }

  async installAndConfigure(
    dir: string,
    onStep?: (step: string, percent?: number) => void,
    cliSpec?: string,
    opts?: { forceCli?: boolean; skipBackup?: boolean },
  ): Promise<{ ok: boolean; message?: string }> {
    if (this.isExternalConnection()) {
      const message = t('notice.externalNoManage')
      new Notice(message, 10000)
      return { ok: false, message }
    }
    new Notice(t('notice.installing'))
    // 安装/升级前结束所有 DSH 进程（释放 koffi.node 等文件锁；全新安装时为空操作）
    await this.killAllDshProcesses()
    // 已有历史时先备份会话目录（失败即中止）
    // v3.4.2：runCleanReinstall 已在更早步骤做过全量备份（并在装完后用它恢复）；
    // 这里若再做自动备份，会按「自动备份只留最新一份」轮换掉那份正在用的备份（装完恢复落空）。
    // → 重装流程传 skipBackup，避免自己覆盖自己的恢复来源。
    if (opts?.skipBackup !== true && !(await this.backupBeforeUpgrade())) return { ok: false }
    const r = await installDsh(dir, {
      cloneUrl: this.settings.installUrl || DEFAULT_DSH_REPO_URL,
      onStep,
      cliSpec,
      forceCli: opts?.forceCli === true,
    })
    // Node 在克隆/构建/CLI 之前就已准备好：即使后续步骤失败也落盘运行时，重试不再重复下载；
    // 若成功，后续 buildService 会用这个已校验的 Node。
    if (r.node !== undefined) {
      this.nodeRuntime = r.node
      this.settings.nodeRuntime = r.node
      applyNodeRuntimeToProcess(r.node)
      await this.saveSettings()
    }
    if (r.ok && r.dir) {
      this.settings.installDir = r.dir
      // v3.2.0：全局 CLI 形态优先把 Vault 根作为 DSH 工作区（原生 @ 文件引用与相对路径读写直接落在库内）；
      // 仓库形态仍以仓库目录为工作目录（pnpm dsh 必须在仓库里解析）。
      const vault = this.vaultRoot()
      this.settings.startupCwd = r.cliOk === true && vault !== '' ? vault : r.dir
      // 全局 CLI 可用则用全局形态；CLI 安装失败才回退仓库形态（启动命令由 startupCommandForInstall 决定）
      this.settings.startupCommand = startupCommandForInstall(r.cliOk === true, this.settings.profile)
      await this.saveSettings()
      this.reconfigureService()
      new Notice(r.message, 8000)
      return { ok: true, message: r.message }
    }
    new Notice(r.message, 10000)
    return { ok: false, message: r.message }
  }

  /**
   * 一键配置：
   * 1. 已检测到官方 DSH 源码仓库（安装目录优先 + 默认候选）→ 跳过路径询问，复用并补齐依赖/CLI；
   * 2. 已有官方 npm 全局 CLI 且版本不在已知不兼容区间 → 直接应用启动配置（不重克隆/重装）；
   * 3. 否则询问意向路径后执行安装。
   * v3.3.10：已撤回 Windows 桌面版自带 CLI 的自动探测/复用（见 3.3.10 待改事项 D 项）。
   */
  async installWithPathPrompt(onStep?: (step: string, percent?: number) => void): Promise<InstallAttemptResult> {
    if (this.isExternalConnection()) {
      return { status: 'failed', message: t('notice.externalNoManage') }
    }
    const detected = locateDshRepoDir(this.repoCandidates())
    // 已有 DSH 仓库：无需询问路径，直接复用（installDsh 会补齐缺失依赖与全局 CLI）
    if (detected) {
      const installed = await this.installAndConfigure(detected, onStep)
      return installed.ok
        ? { status: 'installed', message: installed.message ?? '' }
        : { status: 'failed', message: installed.message ?? '' }
    }
    // 已有官方全局 CLI（npm 全局清单可核验 + PATH 可执行）：只应用启动配置，不重复装。
    const pathCli = detectStartupCommand(this.settings.profile)
    const globalVersion = readGlobalDshVersion()
    if (
      pathCli !== '' &&
      globalVersion !== '' &&
      !isKnownIncompatibleDsh(globalVersion) &&
      (await getCliDshVersion()) === globalVersion
    ) {
      this.settings.startupCommand = pathCli
      const vault = this.vaultRoot()
      if (vault !== '') this.settings.startupCwd = vault
      await this.saveSettings()
      this.reconfigureService()
      const message = t('notice.globalCliReused', { v: globalVersion })
      new Notice(message, 8000)
      return { status: 'reused', message }
    }
    const def = this.settings.installDir || join(homedir(), 'deepseek-harness')
    return new Promise((resolve) => {
      new InstallPathModal(this.app, {
        title: t('modal.installTitle'),
        defaultPath: def,
        onConfirm: (dir) => {
          const d = dir.trim()
          if (!d) {
            new Notice(t('notice.installDirEmpty'), 6000)
            resolve({ status: 'cancelled' })
            return
          }
          this.settings.installDir = d
          void (async () => {
            try {
              await this.saveSettings()
              const installed = await this.installAndConfigure(d, onStep)
              resolve(
                installed.ok
                  ? { status: 'installed', message: installed.message ?? '' }
                  : { status: 'failed', message: installed.message ?? '' },
              )
            } catch (err) {
              resolve({ status: 'failed', message: err instanceof Error ? err.message : String(err) })
            }
          })()
        },
        onCancel: () => resolve({ status: 'cancelled' }),
      }).open()
    })
  }

  /**
   * 卸载并重装 DSH（保留聊天记录）：停服 → 备份聊天记录/凭据/设置/技能 → 卸载运行物与插件注册
   * （+ 可选删仓库源码）→ 卸载全局 CLI → 重新下载安装（复用一键配置，启动命令全局 CLI 优先）→
   * 恢复校验 + 启动健康校验。破坏性操作：调用方需先经 CleanReinstallModal 强确认。
   * @param backupDir - 备份目录（默认 ~/.dsh-backup-<时间戳>）
   * @param deleteRepo - 是否同时删除仓库源码目录（需重新克隆，较耗时）
   */
  async runCleanReinstall(backupDir: string, deleteRepo: boolean): Promise<{ ok: boolean; message: string }> {
    if (this.isExternalConnection()) return { ok: false, message: t('notice.externalNoManage') }
    const modal = new InstallProgressModal(this.app, {
      mode: 'reinstall',
      steps: [
        ['backup', t('cleanup.step.backup')],
        ['wipe', t('cleanup.step.wipe')],
        ['cli', t('cleanup.step.cli')],
        ['install', t('cleanup.step.install')],
        ['verify', t('cleanup.step.verify')],
      ],
    })
    modal.open()
    const home = this.dshHomeDir()
    try {
      // ⓪ 目标版本：v3.2.0 起重装固定安装「实测适配上界」DSH（DSH_ADAPTED_MAX_TESTED），
      //    不再按 `@latest` 或当前版本推断——避免把用户带到未适配的新版或旧版。
      // ① 停服（防文件锁；v2.4.0 起结束所有 DSH 进程，含其它实例，避免混合依赖树）
      new Notice(t('notice.restarting'), 6000)
      await this.killAllDshProcesses()
      this.service?.dispose()
      this.buildService()
      this.resetAuthState()
      // ② 全量备份：聊天记录 + 插件 + 注册技能 + 配置（失败即抛错中止，原文件不动）
      modal.update(15, t('cleanup.step.backup'))
      const backup = await backupDshData(home, backupDir)
      // ③ 卸载运行物与插件注册（白名单删除；数据已在 ② 全量备份，⑦ 装回）
      modal.update(30, t('cleanup.step.wipe'))
      await wipeDshRuntime(home)
      // ④ 卸载全局 CLI（尽力而为；重装强制对齐实测适配上界，见 installer.ensureCli）
      modal.update(40, t('cleanup.step.cli'))
      const cliNote = await uninstallGlobalCli()
      // ⑤ 可选：删除仓库源码目录（仅当确为 DSH 仓库，防误删）
      let repoDeleted = ''
      if (deleteRepo) {
        const repo = this.settings.installDir || locateDshRepoDir(this.repoCandidates())
        if (repo && isDshRepo(repo)) {
          try {
            const { rm } = await import('node:fs/promises')
            await rm(repo, { recursive: true, force: true })
            repoDeleted = t('cleanup.repoDeleted', { dir: repo })
          } catch (err) {
            repoDeleted = t('cleanup.repoDeleteFail', { err: err instanceof Error ? err.message : String(err) })
          }
        }
      }
      // ⑥ 重新下载安装（复用一键配置；CLI 强制对齐实测适配上界，Node 自动准备，启动命令全局 CLI 优先）
      modal.update(50, t('cleanup.step.install'))
      const target = this.settings.installDir || locateDshRepoDir(this.repoCandidates()) || join(homedir(), 'deepseek-harness')
      const installed = await this.installAndConfigure(
        target,
        (step, pct) => modal.update(50 + (pct ?? 0) * 0.4, step),
        undefined,
        { forceCli: true, skipBackup: true },
      )
      if (!installed.ok) {
        modal.fail(installed.message)
        modal.close()
        return { ok: false, message: t('cleanup.fail', { err: installed.message || t('err.failed'), dir: backupDir }) }
      }
      // ⑦ 先恢复全量数据（聊天记录/插件/注册技能/设置），再写桥接——顺序反了的话，
      // 恢复出来的 cordis.patch.yml 会把刚 upsert 的桥接条目覆盖掉（v2.9.8）
      modal.update(92, t('cleanup.step.verify'))
      const restored = await restoreDshData(backupDir, home)
      let bridgeInstallDetail = ''
      if (this.settings.bridgeEnabled) {
        const bridgeWrite = writeBridgeFiles(this.dshHomeDir(), this.manifest.version, this.settings.profile, this.bridgeInstallMode())
        this.lastBridgeInstallResult = bridgeWrite
        if (bridgeWrite.status === 'failed') bridgeInstallDetail = this.describeBridgeInstallFailure(bridgeWrite)
      }
      const state = await this.service.ensureOnline(true)
      await this.refreshView()
      // 启动健康判据（v3.2.0）：服务在线；桥接开启时页面确实注入桥接脚本。
      // 不再依赖 dsh-fix / AED 的启动校验链。
      let bootOk = state.kind === 'online'
      let bootDetail = ''
      if (bootOk && this.settings.bridgeEnabled) {
        const token = await this.awaitLaunchToken(6000)
        const probe = await probeBridgeInjected(this.endpoint(), token)
        bootOk = probe === 'injected'
        if (!bootOk) bootDetail = probe
      }
      modal.done()
      // 立即关进度弹窗，随后由调用方弹结果弹窗（避免两个 Modal 叠在一起）
      modal.close()
      const parts = [
        t('cleanup.done', {
          files: String(backup.totalFiles),
          bytes: formatBytes(backup.totalBytes),
          dir: backupDir,
          items: String(restored.restored.length),
          links: String(restored.linksRestored),
        }),
        backup.pruned.length > 0 ? t('notice.backupPruned', { n: String(backup.pruned.length) }) : '',
        restored.linksFailed.length > 0 ? t('cleanup.linksFailed', { list: restored.linksFailed.slice(0, 5).join('、') }) : '',
        repoDeleted,
        cliNote,
        state.kind !== 'online' ? t('notice.restartFailed', { msg: state.message }) : '',
        bridgeInstallDetail !== '' ? t('cleanup.bootFail', { detail: bridgeInstallDetail }) : '',
        bootOk ? '' : t('cleanup.bootFail', { detail: bootDetail }),
      ]
      return { ok: state.kind === 'online' && bootOk && bridgeInstallDetail === '', message: parts.filter(Boolean).join(' ') }
    } catch (err) {
      modal.fail()
      modal.close()
      return { ok: false, message: t('cleanup.fail', { err: err instanceof Error ? err.message : String(err), dir: backupDir }) }
    }
  }

  /** 弹出「卸载并重装 DSH」危险确认弹窗（红色按钮入口由设置页调用）。 */
  openCleanReinstallModal(): void {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    new CleanReinstallModal(this.app, {
      defaultBackupDir: defaultCleanupBackupDir(this.dshHomeDir()),
      repoDir: this.settings.installDir || locateDshRepoDir(this.repoCandidates()) || '',
      onConfirm: (backupDir, deleteRepo) => {
        void this.runCleanReinstall(backupDir, deleteRepo).then((result) => {
          new CleanupResultModal(this.app, result).open()
          refreshSettingTab(this.settingsTab)
        })
      },
    }).open()
  }

  /** DSH 是否已安装（PATH 有 dsh，或检测到官方仓库目录）。 */
  isDshInstalled(): boolean {
    if (this.isExternalConnection()) return true
    if (detectStartupCommand(this.settings.profile)) {
      return true
    }
    return locateDshRepoDir(this.repoCandidates()) !== null
  }

  /** DSH 状态摘要（设置页横幅/面板提示用）。 */
  async getDshStatus(): Promise<{ installed: boolean; version: string; online: boolean }> {
    const installed = this.isDshInstalled()
    const online = installed ? await this.service.probe() : false
    const version = installed ? await this.getDshVersion() : t('up.unknown')
    return { installed, version, online }
  }

  /**
   * 读取当前 DSH 版本与其**可信度**（v2.6.0）：
   * - 全局 CLI 形态优先读官方包 manifest（`<npm root -g>/@deepseek-ai/dsh/package.json`，身份已核验）；
   *   读不到才退回 `dsh --version`——PATH 上的 `dsh` 可能由第三方包提供（实测存在 `@x1a0f3n9/dsh-*` 社区包，
   *   与官方共用 0.1.5-rc.x 号段（官方 rc.3 于 2026-09-22 发布，第三方同名 rc.3 于 09-18）），故标记为未核验；
   * - 仓库形态只在 `locateDshRepoDir` 命中（身份已核验）时读版本，**不再退回未验证的 startupCwd**——
   *   旧写法会把任意项目（含第三方 dsh 包）的 package.json 版本当成 DSH 版本。
   */
  async getDshVersionInfo(): Promise<{ version: string; source: DshVersionSource; verified: boolean }> {
    // v3.4.0：外部实例的版本不凭本地 CLI/仓库猜测——版本号不能证明它是同一个进程。
    if (this.isExternalConnection()) return { version: t('up.unknown'), source: 'none', verified: false }
    if (this.startupUsesGlobalCli()) {
      const manifest = readGlobalDshVersion()
      if (manifest !== '') return { version: manifest, source: 'official-manifest', verified: true }
      const cli = await getCliDshVersion()
      if (cli !== '') return { version: cli, source: 'cli', verified: false }
      return { version: t('up.unknown'), source: 'none', verified: false }
    }
    const dir = locateDshRepoDir(this.repoCandidates())
    if (!dir) return { version: t('up.unknown'), source: 'none', verified: false }
    const version = await getLocalDshVersion(dir)
    return { version, source: 'repo', verified: version !== t('up.unknown') }
  }

  /** 读取当前 DSH 版本（展示用；判定请用 getDshVersionInfo 的 verified）。 */
  async getDshVersion(): Promise<string> {
    return (await this.getDshVersionInfo()).version
  }

  /** 检查 DSH 更新（按启动形态：全局 CLI 走 npm、仓库走 git，均按设置里的更新通道）；发现新版本时询问用户是否更新。 */
  async checkUpdates(): Promise<void> {
    if (this.isExternalConnection()) {
      new Notice(t('notice.externalNoManage'), 10000)
      return
    }
    const result = await this.detectUpdate()
    if (result && result.state === 'behind') {
      this.askUpdate(result)
    } else if (result) {
      new Notice(result.message, 8000)
    }
  }

  /**
   * 按当前通道检测一次更新（手动按钮与启动自动检查共用；返回 null=没有仓库目录）。
   * v2.9.4：两种形态的结果都要过「官方发布节奏」门禁——npm/git 先于官方 GitHub release
   * 收到预发布时不得提示升级，更新目标以官方最新 release 为准（见 `gateByRelease`）。
   */
  private async detectUpdate(): Promise<UpdateCheckResult | null> {
    const raw = this.startupUsesGlobalCli()
      ? await checkCliUpdate(undefined, this.settings.updateChannel)
      : await this.checkRepoUpdate()
    if (raw === null) return null
    return gateByRelease(raw, this.settings.updateChannel)
  }

  /** 仓库形态的更新检查（无仓库目录时返回 null）。 */
  private async checkRepoUpdate(): Promise<UpdateCheckResult | null> {
    const dir = this.resolveRepoDir()
    if (!dir) return null
    return checkDshUpdates(dir, undefined, { mirrorUrl: this.updateMirrorUrl(), channel: this.settings.updateChannel })
  }

  /** 启动形态对应的检查目标目录（仓库形态用）。**只返回身份已核验的仓库**，不再退回未验证的 startupCwd。 */
  private resolveRepoDir(): string | null {
    return locateDshRepoDir(this.repoCandidates())
  }

  /** 弹出确认对话框；确认后按启动形态执行更新（全局 CLI → npm i -g；仓库 → git pull --ff-only）。 */
  private askUpdate(info: UpdateCheckResult): void {
    // 预览版（rc）更新：v2.8.8 用户定案——弹窗只陈述「非正式版」事实，不再放"不稳定/可能崩溃/建议等正式版"劝退句；确认后照常更新。
    // v2.4.0：放开钉住——已知不兼容（0.1.2–0.1.4）红字劝退；「更新会先结束所有 DSH 进程」的操作后果预告保留（这是事实陈述，非劝退）。
    // v2.8.8：适配句由 compat 判定等级生成（区间/上界取 compat.ts 常量）——登记新 DSH 版本文字自动跟上，
    //          高于实测上界的版本如实标注「尚未登记实测」并预告开机只读触点自检（自检结论仍在设置页静默呈现）。
    const isPrerelease = info.prerelease === true
    const target = classifyDshTarget(info.remoteVersion ?? '')
    const level = judgeDshCompat(info.remoteVersion ?? '')
    const range = adaptedRangeLabel()
    const killNote = t('modal.updateKillNote')
    const danger =
      target === 'known-incompatible' ? `${t('modal.authDanger', { range })}\n\n${killNote}` : killNote
    const body = isPrerelease ? t('modal.updatePrereleaseBody', { msg: info.message }) : t('modal.updateBody', { msg: info.message })
    // hash/master 等读不出版本号的（level='unknown'）不下适配结论——与设置页同一口径（只展示不判定）
    const note =
      level === 'tested' || level === 'within-line' ? t('modal.updateAdaptedNote', { range })
        : level === 'untested-newer' ? t('modal.updateNewerNote', { range, max: DSH_ADAPTED_MAX_TESTED })
          : level === 'legacy' ? t('modal.updateLegacyNote')
            : ''
    const bodyWithNote = note === '' ? body : `${body}\n\n${note}`
    new ConfirmModal(this.app, {
      title: isPrerelease ? t('modal.updatePrereleaseTitle') : t('modal.updateTitle'),
      body: bodyWithNote,
      danger,
      confirmText: target === 'known-incompatible' ? t('modal.updateAnyway') : t('modal.updateConfirm'),
      viewLink: { text: t('modal.updateViewChanges'), url: this.getDshReleasesUrl() },
      onConfirm: async () => {
        // 先按插件当前源码把桥接落到磁盘（内容哈希保险幂等），再更新再重启服务——
        // 顺序反了的话：服务先起来加载的仍是旧桥接，磁盘上才是新的，用户得再重启一次（历史「重启两次」坑）。
        this.rewriteBridgeAfterUpdate()
        new Notice(t('notice.updating'), 6000)
        // 升级前先备份会话目录（失败即中止，避免不可逆的会话格式漂移）
        if (!(await this.backupBeforeUpgrade())) return
        const repoDir = this.resolveRepoDir()
        if (!this.startupUsesGlobalCli() && !repoDir) {
          new Notice(t('up.noRepo'), 10000)
          return
        }
        const r = this.startupUsesGlobalCli()
          ? await this.updateGlobalCli(info.remoteVersion)
          : await pullDshUpdates(repoDir ?? '', undefined, { mirrorUrl: this.updateMirrorUrl() })
        // 更新成功后：再补一次桥接重写（DSH 新版可能改变注入机制；幂等）并重建面板 iframe
        if (r.ok) {
          this.rewriteBridgeAfterUpdate()
          this.resetAuthState()
          await this.refreshView()
          void this.precheckSessionsAfterUpgrade()
        }
        // 仓库更新 ≠ 运行版本更新：启动命令走全局 CLI 时补一句提示，避免「更新了没生效」的误解
        const hint = r.ok && this.startupUsesGlobalCli() ? ' ' + t('up.repoOnlyHint') : ''
        new Notice(r.message + hint, r.ok ? 6000 : 10000)
      },
    }).open()
  }

  /**
   * 更新全局 CLI（带状态弹窗）：先停止 DSH 服务释放文件锁（koffi.node 被运行进程占用会导致 npm EBUSY），
   * 再 `npm i -g @deepseek-ai/dsh@<版本>`（npmmirror 优先），成功后重启服务。
   * @param target 检查阶段定出的目标版本号；缺省退回 `latest` 标签（宁装错版本不如装两个版本）。
   */
  private async updateGlobalCli(target?: string): Promise<{ ok: boolean; message: string }> {
    if (this.isExternalConnection()) {
      return { ok: false, message: t('notice.externalNoManage') }
    }
    const modal = new UpdatingModal(this.app)
    modal.open()
    try {
      await this.killAllDshProcesses()
      this.service?.dispose()
      this.buildService()
      this.resetAuthState()
      // v3.2.0：目标 DSH 可能要求更高的 Node；更新前先把匹配运行时准备好，否则装完也起不来。
      const node = await ensureNodeRuntime({
        dshVersion: target !== undefined && target !== '' ? target : DSH_ADAPTED_MAX_TESTED,
        installDir: this.settings.installDir || undefined,
      })
      if (!node.ok || node.runtime === undefined) {
        modal.fail(node.message)
        const restored = await this.service.ensureOnline()
        if (restored.kind === 'online') await this.refreshView()
        return {
          ok: false,
          message: restored.kind === 'online' ? `${node.message}（已恢复原服务）` : `${node.message} ${t('notice.restartFailed', { msg: restored.message })}`,
        }
      }
      this.nodeRuntime = node.runtime
      this.settings.nodeRuntime = node.runtime
      applyNodeRuntimeToProcess(node.runtime)
      await this.saveSettings()
      this.buildService()
      const r = await pullCliUpdate(undefined, target)
      if (!r.ok) {
        modal.fail(r.message)
        // 失败恢复：npm 更新失败时服务已被停，尽力拉回原版本服务，避免 DSH 离线
        const state = await this.service.ensureOnline()
        const recovered = state.kind === 'online'
        if (recovered) await this.refreshView()
        return {
          ok: false,
          message: recovered ? `${r.message}（已恢复原服务）` : `${r.message} ${t('notice.restartFailed', { msg: state.message })}`,
        }
      }
      modal.setStatus(t('up.cliRestarting'))
      const state = await this.service.ensureOnline()
      modal.close()
      if (state.kind === 'online') {
        await this.refreshView()
        // v2.9.8：更新后回读版本——npm 退出码为 0 不等于真是目标版本（11-13 事故：
        // 300s 超时砍掉 npm 后重试并发写全局树，界面说「已更新」而版本没动）
        const info = await this.getDshVersionInfo()
        if (target !== undefined && target !== '' && info.verified && info.version !== target) {
          modal.fail(t('up.versionNotChanged', { got: info.version, want: target }))
          return { ok: false, message: t('up.versionNotChanged', { got: info.version, want: target }) }
        }
        return { ok: true, message: r.message }
      }
      return { ok: false, message: r.message + ' ' + t('notice.restartFailed', { msg: state.message }) }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      modal.fail(msg)
      // 异常路径（如杀进程/重启抛错）同样尽力恢复旧服务
      void this.service.ensureOnline()
      return { ok: false, message: msg }
    }
  }

  /** 启动命令是否走全局 CLI（而非仓库 pnpm/npm 源码）：决定「仓库更新 ≠ 运行版本更新」提示。 */
  private startupUsesGlobalCli(): boolean {
    const cmd = (this.settings.startupCommand || detectStartupCommand()).trim().toLowerCase()
    return cmd.startsWith('dsh')
  }

  /** DSH GitHub releases 页面地址（供「查看更新内容/更新日志」使用）。 */
  getDshReleasesUrl(): string {
    const base = this.settings.installUrl || DEFAULT_DSH_REPO_URL
    return base.replace(/\.git$/, '') + '/releases'
  }

  /** 插件自身 GitHub releases 页面地址（插件更新日志）。 */
  getPluginReleasesUrl(): string {
    return `https://github.com/hjxcloud-tech/dsh-harness/releases`
  }

  /** 插件 GitHub 主页地址（使用反馈欢迎留言）。 */
  getPluginRepoUrl(): string {
    return `https://github.com/hjxcloud-tech/dsh-harness`
  }

  /** 插件在 Obsidian 官方商店的页面地址（检查更新/查看最新版本用）。 */
  getPluginStoreUrl(): string {
    return `https://community.obsidian.md/plugins/dsh-harness`
  }

  /** 检查插件自身更新：查插件 GitHub Release 最新版本，与本地比较——已最新弹提示；有新版弹确认框，确认后打开 Obsidian 商店页（应用内更新入口在 Obsidian 设置 → 第三方插件）。 */
  async checkPluginUpdates(): Promise<void> {
    const { remote, reachable } = await checkPluginUpdate()
    if (!reachable || remote === null) {
      new Notice(t('pluginUpdate.checkFail'), 8000)
      return
    }
    const local = this.manifest.version ?? ''
    if (compareVersions(local, remote) >= 0) {
      new Notice(t('pluginUpdate.latest', { v: local }), 6000)
      return
    }
    // 有新版：弹确认框，确认后打开商店页并提示应用内更新
    new ConfirmModal(this.app, {
      title: t('pluginUpdate.updateTitle'),
      body: t('pluginUpdate.updateBody', { local, remote }),
      confirmText: t('pluginUpdate.goStore'),
      onConfirm: () => {
        this.openInBrowser(this.getPluginStoreUrl())
        new Notice(t('pluginUpdate.storeHint'), 8000)
      },
    }).open()
  }

  /** 展示插件更新日志（内置弹窗，不跳转 GitHub）。 */
  showPluginChangelog(): void {
    new PluginChangelogModal(this.app).open()
  }

  /**
   * 读取 Obsidian 快捷键配置（对应设置页「选项 → 快捷键」），合并三个数据源：
   * ① commands.listCommands() 的 command.hotkeys（自定义快捷键，commandId 可用）
   * ② hotkeyManager.getDefaultHotkeys()（内置默认快捷键表，如 Ctrl+; → properties 命令）
   * ③ hotkeyManager.getHotkeys()（回退）
   * 返回 [组合键, commandId] 列表，如 ['ctrl+;', 'properties:add']。同键自定义优先（后写覆盖）。
   */
  passthroughKeyMap(): Array<{ key: string; commandId: string }> {
    const map = new Map<string, string>()
    const push = (hk: { modifiers?: string[]; key?: string } | undefined, commandId: string): void => {
      // Obsidian 'Mod' = Cmd(macOS)/Ctrl(其他)；统一归一，无修饰单键不透传
      const key = hk ? hotkeyToPassthroughKey(hk) : null
      if (key !== null) map.set(key, commandId)
    }
    // ② 内置默认快捷键（先填，自定义后覆盖）
    try {
      const defs = ((this.app as unknown as { hotkeyManager?: { getDefaultHotkeys?: () => Record<string, { hotkeys?: Array<{ modifiers?: string[]; key?: string }> }> } }).hotkeyManager?.getDefaultHotkeys?.() ?? {}) as Record<string, { hotkeys?: Array<{ modifiers?: string[]; key?: string }> }>
      for (const [commandId, entry] of Object.entries(defs)) {
        for (const hk of entry?.hotkeys ?? []) push(hk, commandId)
      }
    } catch {
      // 忽略
    }
    // ① 自定义快捷键（覆盖默认）
    try {
      const cmds = ((this.app as unknown as { commands?: { listCommands?: () => Array<{ id?: string; hotkeys?: Array<{ modifiers?: string[]; key?: string }> }> } }).commands?.listCommands?.() ?? []) as Array<{ id?: string; hotkeys?: Array<{ modifiers?: string[]; key?: string }> }>
      for (const cmd of cmds) {
        if (!cmd || typeof cmd.id !== 'string' || !cmd.id || !Array.isArray(cmd.hotkeys)) continue
        for (const hk of cmd.hotkeys) push(hk, cmd.id)
      }
    } catch {
      // 忽略
    }
    // ③ 回退：hotkeyManager.getHotkeys()
    if (map.size === 0) {
      try {
        const hotkeys = ((this.app as unknown as { hotkeyManager?: { getHotkeys?: () => Array<{ modifiers?: string[]; key?: string }> } }).hotkeyManager?.getHotkeys?.() ?? []) as Array<{ modifiers?: string[]; key?: string }>
        for (const hk of hotkeys) push(hk, '')
      } catch {
        // 忽略
      }
    }
    return [...map.entries()].map(([key, commandId]) => ({ key, commandId }))
  }

  /** 快捷键透传配置：从快捷键配置生成全部组合键列表（'ctrl+o' / 'ctrl+;' 等）。 */
  passthroughKeys(): string[] {
    if (!this.settings.shortcutPassthrough) return []
    return this.passthroughKeyMap().map((e) => e.key)
  }

  /** 把 iframe 内捕获的快捷键映射为 Obsidian 命令并执行：按组合键反查 commandId（来自命令自身的 hotkeys）。 */
  executePassthroughShortcut(key: string): void {
    try {
      const wanted = key.toLowerCase()
      const map = this.passthroughKeyMap()
      // 临时诊断：DevTools 排查快捷键透传（观察收到的 key 与匹配结果）
      console.warn('[dsh-harness] passthrough key =', key, '| 总快捷键数 =', map.length, '| 含目标 =', map.some((e) => e.key === wanted))
      const hit = map.find((e) => e.key === wanted)
      if (hit && hit.commandId !== '') {
        // @ts-expect-error -- obsidian.d.ts 1.13.1 未导出 commands 属性；运行时存在（executeCommandById 常用）
        void (this.app.commands as { executeCommandById?: (id: string) => void }).executeCommandById?.(hit.commandId)
        return
      }
      if (hit) {
        console.warn('[dsh-harness] 命中快捷键但缺 commandId（hotkeyManager 回退路径）：', wanted)
        return
      }
      console.warn('[dsh-harness] no matching hotkey for', wanted)
    } catch (err) {
      console.warn('[dsh-harness] passthrough error:', err)
    }
  }

  /** 更新用的只读镜像：设置项优先；留空时仅对 GitHub 直连地址补一次 gh-proxy，已是镜像则不再套娃。 */
  private updateMirrorUrl(): string | undefined {
    const configured = this.settings.updateMirrorUrl.trim()
    if (configured !== '') return configured
    const base = this.settings.installUrl || DEFAULT_DSH_REPO_URL
    return ghProxyMirrorFor(base) ?? undefined
  }

  async loadSettings(): Promise<void> {
    // Obsidian 在 data.json 不存在时返回 null（不是 undefined）；先归一为空对象，避免读取迁移标记时抛错。
    const data = ((await this.loadData()) ?? {}) as Partial<DshPluginSettings>
    // v3.3.4：旧版（无迁移标记）默认开启自动关联；升级后首次加载强制关闭一次，之后尊重用户选择
    const needsActiveFileDefaultOff = data.activeFileContextMigratedOff !== true
    this.settings = { ...DEFAULT_SETTINGS, ...data }
    // v2.6.0：profile 归一（旧 data.json 无该键 → 默认 web；非法值退回 web）
    this.settings.profile = normalizeProfile(this.settings.profile)
    // v3.2.0：DSH_HOME 与桥接总开关归一（旧 data.json 无键 → 默认 ~/.dsh / 开启）
    this.settings.dshHome = String(this.settings.dshHome ?? '').trim()
    this.settings.bridgeEnabled = this.settings.bridgeEnabled !== false
    this.settings.activeNoteAllowWrite = this.settings.activeNoteAllowWrite !== false
    // v3.2.0：持久化的 Node 运行时结构校验（脏 data.json 不阻断；失败则由离线/在线解析重建）
    const nr = this.settings.nodeRuntime as unknown
    if (
      nr === null ||
      typeof nr !== 'object' ||
      typeof (nr as { nodeExe?: unknown }).nodeExe !== 'string' ||
      (nr as { nodeExe: string }).nodeExe === '' ||
      typeof (nr as { binDir?: unknown }).binDir !== 'string' ||
      (nr as { binDir: string }).binDir === '' ||
      typeof (nr as { version?: unknown }).version !== 'string' ||
      (nr as { version: string }).version === ''
    ) {
      delete this.settings.nodeRuntime
    }
    // v2.6.0：更新通道与自动检查的归一（旧 data.json 无这些键 → 默认值；脏值也归默认）
    this.settings.updateChannel = normalizeUpdateChannel(this.settings.updateChannel)
    this.settings.autoCheckUpdates = this.settings.autoCheckUpdates !== false
    this.settings.autoCheckIntervalHours = Number.isFinite(this.settings.autoCheckIntervalHours)
      ? Math.max(MIN_AUTO_CHECK_HOURS, Math.round(this.settings.autoCheckIntervalHours))
      : DEFAULT_SETTINGS.autoCheckIntervalHours
    this.settings.lastAutoUpdateAtMs = Number.isFinite(this.settings.lastAutoUpdateAtMs) ? this.settings.lastAutoUpdateAtMs : 0
    // v2.9.0：连接端点四项归一（旧 data.json 无这些键 → 默认值；脏值直接归一，下次保存即落盘）：
    // serviceHost 非法回 127.0.0.1；serviceScheme 仅 https 生效、其余按 http；TLS 路径 trim。
    // 归一后必须保证 `endpointFromSettings(this.settings)` 与这里的判据一致，否则设置页显示与真实连接会分叉。
    const hostCheck = normalizeServiceHost(this.settings.serviceHost)
    this.settings.serviceHost = hostCheck.ok ? hostCheck.host : DEFAULT_SERVICE_HOST
    this.settings.serviceScheme = String(this.settings.serviceScheme ?? '').trim().toLowerCase() === 'https' ? 'https' : 'http'
    this.settings.tlsCertPath = String(this.settings.tlsCertPath ?? '').trim()
    this.settings.tlsKeyPath = String(this.settings.tlsKeyPath ?? '').trim()
    this.settings.tlsCaPath = String(this.settings.tlsCaPath ?? '').trim()
    // v2.8.4：适配提示框全部取消 ⇒ 「启动时检查适配」开关与弹窗冷却台账都没有读者了。
    // data.json 里残留的这两个键必须显式清掉——`{...DEFAULT_SETTINGS, ...data}` 会把它们原样带回，
    // 并随下一次 saveSettings 永久留在盘上，让"已删除的设置项"在文件里阴魂不散。
    const stale = this.settings as DshPluginSettings & { checkCompatOnStartup?: unknown; compatAlerts?: unknown }
    if ('checkCompatOnStartup' in stale || 'compatAlerts' in stale) {
      delete stale.checkCompatOnStartup
      delete stale.compatAlerts
      await this.saveSettings()
    }
    // v3.3.10：旧单字段 bridgeToObsidian（方向名标反）拆成「选区发送模式 + 打开链接」。
    // 仅在旧字段存在或新字段有脏值时才迁移写盘；全新安装不因缺字段额外写盘。
    const legacyBridge = data as typeof data & {
      bridgeToObsidian?: unknown
      selectionSendMode?: unknown
      openLinksInObsidian?: unknown
    }
    if (bridgeInteractionMigrationNeeded(legacyBridge)) {
      const migratedBridge = normalizeBridgeInteractionSettings(legacyBridge)
      this.settings.selectionSendMode = migratedBridge.selectionSendMode
      this.settings.openLinksInObsidian = migratedBridge.openLinksInObsidian
      delete (this.settings as unknown as { bridgeToObsidian?: unknown }).bridgeToObsidian
      await this.saveSettings()
    }
    // v2.8.0：填充写入方式归一（旧 data.json 无该键 → 默认 auto；脏值也归 auto）
    this.settings.bridgeInputMode = normalizeBridgeInputMode(this.settings.bridgeInputMode)
    if (needsActiveFileDefaultOff) {
      this.settings.activeFileContext = false
      this.settings.activeFileContextMigratedOff = true
      await this.saveSettings()
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  /** 读取最近启动打点记录（设置页诊断区）。 */
  getStartupRecords(): import('./startup-profiler').StartupRecord[] {
    return this.profiler?.readRecords() ?? []
  }

  /**
   * 「重新检查适配」（设置页按钮）：v2.8.4 起**不弹任何框**——把设置页整页按最新事实重画一遍，
   * 状态横幅的适配标记与「当前适配状态」两行同时更新（判定本身在 `getCompatSnapshot` 里，无缓存）。
   */
  recheckCompat(): void {
    refreshSettingTab(this.settingsTab)
  }

  /**
   * 「DSH 版本适配说明」弹窗（插件信息栏的超链接）。
   * v2.8.4：这是适配判定**唯一**还会出现的对话框，且只在用户主动点链接时打开——
   * 插件自己任何时刻都不再弹「不适配」提示。要点用 bullets 逐条列，本机判定如实写在正文。
   */
  async showCompatExplanation(): Promise<void> {
    const range = adaptedRangeLabel()
    const snap: CompatSnapshot = (await this.getCompatSnapshot()) ?? {
      version: t('up.unknown'),
      level: 'unknown',
      bridge: 'unknown',
      issue: null,
      seamScan: null,
    }
    const bullets = [
      t('compat.explain.bulletRange', { range }),
      t('compat.explain.bulletBad'),
      t('compat.explain.bulletLegacy'),
      t('compat.explain.bulletNewer'),
      t('compat.explain.bulletBridge'),
      t('compat.explain.bulletSilent'),
    ]
    // A2：0.1.7 起跨版本会话（v3 及更早）由 DSH 打开时按官方迁移链升级，插件只报告不改写——
    // 这不是不兼容，但要让用户知道「修复按钮对这类会话不动笔」是有意为之。
    if (snap.repairLimited === true) bullets.push(t('compat.repairLimited'))
    // v2.8.8：高于上界时把只读触点自检的结论并列在此（点开才看，同样不弹窗、不构成登记）
    const seamLine = seamLineFor(snap.seamScan)
    if (seamLine !== '') bullets.push(seamLine)
    new CompatNoticeModal(this.app, {
      title: t('compat.explain.title'),
      body: t(`compat.verdict.${snap.issue ?? 'ok'}`, { v: snap.version }),
      bullets,
      detail: t('compat.detail', {
        v: snap.version,
        range,
        profile: this.settings.profile,
        port: String(this.settings.port),
      }),
      actions: [{ label: t('settings.compat.recheck'), cta: true, onClick: () => {
        this.recheckCompat()
        // 原地重开一次，让用户看到重新检查后的结论（而不是弹窗内容不变、只刷新背后设置页）
        void this.showCompatExplanation()
      } }],
      closeLabel: t('compat.explain.close'),
    }).open()
  }

  /** 检测 Obsidian 界面语言（getLanguage()，zh* → 中文，其余/不可用 → English）。 */
  detectSystemLanguage(): Locale {
    try {
      const lang = (getLanguage as (() => string) | undefined)?.() ?? ''
      if (lang && lang.toLowerCase().startsWith('zh')) return 'zh'
    } catch {
      // 旧版本无 getLanguage 时按英文处理
    }
    return 'en'
  }

  /** Vault 根路径（DSH 工作区通常即此；用于路径点击的 Vault 内判定）。 */
  private vaultRoot(): string {
    return (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? ''
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
