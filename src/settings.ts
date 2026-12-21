import { App, Notice, PluginSettingTab, Setting, setIcon } from 'obsidian'
import { dshRepoCandidates, locateDshRepoDir } from './detector'
import { seamLineFor } from './compat-diff'
import { DEFAULT_DSH_REPO_URL } from './installer'
import { BridgeInfoModal } from './bridge-info-modal'
import { InstallProgressModal } from './install-progress-modal'
import { MobileAccessHelpModal, MobileAccessIntroModal, MobileAccessResetModal } from './mobile-access-modal'
import { applyLocale, t, type LanguageSetting } from './i18n'
import { type BridgeInputMode, type SelectionSendMode } from './bridge-mode'
import { isReservedProfile, normalizeProfile, nonWebProfileInCommand, VALID_PROFILE_RE } from './profile'
import { DEFAULT_SERVICE_HOST, endpointFromSettings, endpointLabel, hasTlsFlagsInCommand, hostFlagInCommand, httpsSwitchNeedsPair, isLoopbackHost, normalizeServiceHost, tlsErrorKind, type ServiceScheme } from './service-endpoint'
import { DEFAULT_UPDATE_CHANNEL, normalizeUpdateChannel, type UpdateChannel } from './updater'
import { markDestructive, refreshSettingTab, showSliderValueBubble } from './ui-compat'
import { shortenHomePath } from './dsh-home'
import type { NodeRuntime } from './node-runtime'
import type DshHarnessPlugin from './main'

export { isReservedProfile, normalizeProfile, VALID_PROFILE_RE }
export { DEFAULT_UPDATE_CHANNEL, normalizeUpdateChannel }
export type { UpdateChannel }

/** v3.4.0：托管（插件拉起并管理）或连接已有 DSH（外部实例，只连不管）。 */
export type ConnectionMode = 'managed' | 'external'

export interface DshPluginSettings {
  /** v3.4.0：托管模式（默认，历史行为）或连接已有 DSH 外部实例。 */
  connectionMode: ConnectionMode
  /** v3.4.0：外部实例的 `dsh web` 带 token 启动链接（可留空；留空时回退同端口启动日志）。 */
  externalLaunchUrl: string
  /** v3.4.0：为当前库启用独立 DSH 实例（独立 DSH_HOME 与端口）。 */
  vaultIsolation: boolean
  /** v3.4.0：开启每库隔离前的 DSH_HOME 设置（关闭时恢复）。 */
  vaultIsolationPrevDshHome: string
  /** v3.4.0：开启每库隔离前的端口（关闭时恢复）。 */
  vaultIsolationPrevPort: number
  port: number
  /**
   * v2.9.0：DSH 监听的本机地址（IPv4/IPv6 字面量或 localhost）。
   * 与 port/scheme/tls 一起经 `endpointFromSettings` 收敛成唯一事实源 `ServiceEndpoint`：
   * 探活、netstat 端口占用识别、Node 侧 HTTP(S) 请求、iframe 首载、postMessage targetOrigin 全按它工作。
   */
  serviceHost: string
  /** v2.9.0：连接协议；https 需 tlsCertPath + tlsKeyPath 成对（DSH ≥ 0.2.1-rc.2 原生 TLS）。 */
  serviceScheme: ServiceScheme
  /** v2.9.0：TLS 证书 PEM **文件路径**（https 时作 DSH `--tls-cert`；未填独立 CA 时也作插件校验锚点）。 */
  tlsCertPath: string
  /** v2.9.0：TLS 私钥 PEM **文件路径**（仅用于给插件生成的默认命令追加 `--tls-key`）。 */
  tlsKeyPath: string
  /**
   * v3.2.0：独立 CA 证书 PEM **文件路径**（可选）。仅用于插件自身 HTTPS 校验，不传给 DSH；
   * 适配 mkcert 等 leaf 与 rootCA 分离的证书；留空＝沿用 tlsCertPath 作校验锚点。
   */
  tlsCaPath: string
  startupCommand: string
  startupCwd: string
  /**
   * v3.2.0：DSH_HOME 数据目录。留空 = 跟随环境变量或默认 `~/.dsh`；填入独立目录时，
   * 本插件拉起的 DSH 使用该目录（sessions/storages/profiles/已装插件全部隔离）。
   */
  dshHome: string
  /**
   * v3.2.0：最近一次确认可用的匹配 Node 运行时（便携或本机）。持久化以便下次启动立即注入
   * 服务环境；失效/不满足新 DSH 范围时由 `ensureNodeRuntime` 重新解析。
   */
  nodeRuntime?: NodeRuntime
  /**
   * v2.6.0：DSH profile 名（补丁层/桥接/启动命令的归属）。默认 web（与历史行为逐字一致）；
   * 非 web 时插件代建 profile（基于 web 模板）、把桥接装入该 profile，并以
   * `dsh --profile <p> --port {port} --no-open` 主程序形态拉起——支持与 desktop 版 web 实例跨端口共存。
   */
  profile: string
  autoStart: boolean
  detached: boolean
  readyTimeoutSec: number
  zoom: number
  installDir: string
  installUrl: string
  /** DSH 更新的只读镜像地址；留空自动用 gh-proxy 兜底。 */
  updateMirrorUrl: string
  /** 插件界面语言：auto 跟随 Obsidian / zh / en。 */
  language: LanguageSetting
  /**
   * v3.3.10：选区发送（Obsidian → DSH）三选项：off 关闭 / auto 自动发送 / rightClick 仅右键或命令发送。
   * 旧字段名 `bridgeToObsidian` 方向标反，升级时自动迁移（见 bridge-mode.ts）。
   */
  selectionSendMode: SelectionSendMode
  /** v3.3.10：DSH → Obsidian 的打开动作开关（库内路径、[[双链]]、改动文件与产物卡片）。 */
  openLinksInObsidian: boolean
  /**
   * v3.2.0：桥接总开关。关闭后不写入桥接补丁、不注入脚本，并摘除当前 profile 的桥接条目；
   * 框选发送、当前笔记关联、DSH→Obsidian 跳转与快捷键透传均不可用。
   */
  bridgeEnabled: boolean
  /**
   * v3.2.0：自动关联当前打开的笔记。面板打开时监视 Obsidian 当前笔记，把路径/字数写入
   * 桥接包目录的 active-file.json；DSH 每轮对话据此知道当前文章，可直接要求修改。
   */
  activeFileContext: boolean
  /** v3.3.4：一次性迁移标记——旧版默认开启，升级后首次加载自动关闭一次并置真，之后尊重用户选择。 */
  activeFileContextMigratedOff: boolean
  /**
   * v3.2.0：允许 DSH 在当前会话内写入当前笔记所在的 Vault（仅当前会话的 fs 工具）。
   * 开启后桥接在 pre-step 调 `sandboxPolicy.registerWritableRoot(session, vaultRoot)`；
   * 关闭时沿用 DSH 默认权限（工作区外可能被拒或需要审批）。
   */
  activeNoteAllowWrite: boolean
  /**
   * 桥接填充的写入方式（v2.8.0 / setDraft 设计 P1+P2）：`auto`＝优先官方 `setDraft`
   * （Lexical 模型层写入，**不需要输入框焦点** ⇒ 框选后隐式行立即出现、且不抢用户键盘焦点）；
   * `dom`＝只用 v2.5.3 的 DOM 定向替换（写入必须临时持有焦点）。
   * auto 会把桥接以**裸包名（package 模式）**安装——这是装载器认得 `client.js` 的唯一形态；
   * v3.3.6 严格语义：链接对账失败时安装返回结构化 failed（不改补丁、不静默降级）；官方接口不可达时页面行为退回 DOM 路径。
   */
  bridgeInputMode: BridgeInputMode
  /** 面板底部垫高（px）：Obsidian 状态栏可能遮挡面板底部内容，垫高避免遮挡。 */
  bottomPadPx: number
  /** 光标在 iframe 内时是否透传 Obsidian 全局快捷键（遍历 Obsidian 当前快捷键设置）。 */
  shortcutPassthrough: boolean
  /**
   * 更新通道（v2.6.0 重开自动更新）：`stable`=只认正式版；`preview`=正式版+beta+rc（默认，跟随官方主推）；
   * `dev`=再加 alpha。DSH 长期只发预发布，旧策略「仅正式版」等于把更新关掉。
   */
  updateChannel: UpdateChannel
  /** 启动后自动检查 DSH 更新（发现新版本弹确认框；绝不静默安装——更新会先结束全部 DSH 进程）。 */
  autoCheckUpdates: boolean
  /** 自动检查的节流间隔（小时）：避免每次启动都联网检测。 */
  autoCheckIntervalHours: number
  /** 上次自动检查更新的时间戳（ms），内部状态。 */
  lastAutoUpdateAtMs: number
}

export const DEFAULT_SETTINGS: DshPluginSettings = {
  connectionMode: 'managed',
  externalLaunchUrl: '',
  vaultIsolation: false,
  vaultIsolationPrevDshHome: '',
  vaultIsolationPrevPort: 0,
  port: 3080,
  serviceHost: DEFAULT_SERVICE_HOST,
  serviceScheme: 'http',
  tlsCertPath: '',
  tlsKeyPath: '',
  tlsCaPath: '',
  startupCommand: '',
  startupCwd: '',
  dshHome: '',
  profile: 'web',
  autoStart: true,
  detached: true,
  readyTimeoutSec: 300,
  zoom: 0.6,
  installDir: '',
  installUrl: DEFAULT_DSH_REPO_URL,
  updateMirrorUrl: '',
  language: 'auto',
  selectionSendMode: 'auto',
  openLinksInObsidian: true,
  bridgeEnabled: true,
  activeFileContext: false,
  activeFileContextMigratedOff: true,
  activeNoteAllowWrite: true,
  bridgeInputMode: 'auto',
  bottomPadPx: 20,
  shortcutPassthrough: true,
  updateChannel: DEFAULT_UPDATE_CHANNEL,
  autoCheckUpdates: true,
  autoCheckIntervalHours: 24,
  lastAutoUpdateAtMs: 0,
}

/** 自动检查节流允许的最小间隔（小时）：防止填 0 变成每次启动都联网。 */
export const MIN_AUTO_CHECK_HOURS = 1

/** v2.9.1：远程访问配置会整体覆盖的四项端点设置 + 清空独立 CA 路径（v3.2.0）。 */
export type EndpointSettings = Pick<DshPluginSettings, 'serviceHost' | 'serviceScheme' | 'tlsCertPath' | 'tlsKeyPath' | 'tlsCaPath'>

/**
 * 「恢复默认」的回退（纯函数，§11）：回环地址 + http + 清空 TLS 证书/私钥/CA 路径。
 * **只回退设置**——证书文件、桌面 rootCA.pem、系统与手机里已安装的证书信任都不动；
 * 落盘、重建 ServiceManager 与刷新设置页由 `main.resetMobileAccessSettings()` 负责。
 */
export function resetEndpointSettings(): EndpointSettings {
  return { serviceHost: DEFAULT_SERVICE_HOST, serviceScheme: 'http', tlsCertPath: '', tlsKeyPath: '', tlsCaPath: '' }
}

/** 当前端点设置是否已经是默认值（决定「恢复默认」按钮是弹确认框还是直接 Notice）。 */
export function isDefaultEndpointSettings(s: EndpointSettings): boolean {
  return (
    s.serviceHost === DEFAULT_SERVICE_HOST &&
    s.serviceScheme === 'http' &&
    s.tlsCertPath.trim() === '' &&
    s.tlsKeyPath.trim() === '' &&
    s.tlsCaPath.trim() === ''
  )
}

export function startupCommandHint(): string {
  // v3.3.3：启动命令说明只保留功能，不再追加端点参数与版本号教学
  return t('settings.command.hint')
}

/** 「测试连接」结果（与 `main.testServiceConnection` 同形；只诊断，不改任何设置）。 */
export interface ServiceConnectionResult {
  ok: boolean
  kind: 'ok' | 'refused' | 'timeout' | 'tls' | 'http' | 'other'
  /** kind='ok'/'http' 时是 HTTP 状态码；kind='tls' 时是原始错误文本（含 code）；其余是原始错误文本。 */
  detail: string
}

/**
 * 「测试连接」结果 → 可读文案（设置页 Notice 用）。
 *
 * TLS 失败按 `tlsErrorKind` 细分成「未受信任 / 证书链未受信任 / SAN 不含该地址 / 已过期」四条不同提示，
 * 并附上原始 code（如 `DEPTH_ZERO_SELF_SIGNED_CERT`）——README 故障排查表就是按 code 对照写的。
 */
function connectionTestMessage(result: ServiceConnectionResult, addr: string): string {
  switch (result.kind) {
    case 'ok':
      return t('settings.conn.ok', { addr, status: result.detail })
    case 'http':
      return t('settings.conn.http', { addr, status: result.detail })
    case 'refused':
      return t('settings.conn.refused', { addr })
    case 'timeout':
      return t('settings.conn.timeout', { addr })
    case 'other':
      return t('settings.conn.other', { addr, err: result.detail })
    case 'tls': {
      const code = /code=([A-Z0-9_]+)/.exec(result.detail)?.[1] ?? 'TLS'
      const tlsKind = tlsErrorKind({ message: result.detail })
      if (tlsKind === 'chain') return t('settings.conn.tlsChainUntrusted', { addr, code })
      if (tlsKind === 'untrusted') return t('settings.conn.tlsUntrusted', { addr, code })
      if (tlsKind === 'altname') return t('settings.conn.tlsAltname', { addr, code })
      if (tlsKind === 'expired') return t('settings.conn.tlsExpired', { addr, code })
      return t('settings.conn.tlsOther', { addr, code, err: result.detail })
    }
  }
}

export class DshSettingTab extends PluginSettingTab {
  /** 文本/滑杆控件防抖定时器（避免逐键/逐格触发保存与服务重建）。 */
  private saveTimer: number | null = null
  /** profile 新建文本框的草稿（点「新建并切换」才生效——逐字符切档会反复重启服务）。 */
  private profileDraft: string = ''
  /** DSH_HOME 文本框的草稿（点「应用并重启」才生效）。 */
  private dshHomeDraft: string = ''
  /** 外部 DSH 启动链接草稿（点「应用」才生效）。 */
  private externalLaunchDraft: string = ''
  /** 「诊断 → 连接地址」行：端点相关控件变更后就地刷新它的展示串（不整页重画，避免打断输入）。 */
  private connRowSetting: Setting | null = null
  /** 顶部 DSH 状态栏刷新（端点变化后就地重读，不重画整个设置页）。 */
  private refreshStatusBar: (() => void) | null = null

  constructor(app: App, private readonly plugin: DshHarnessPlugin) {
    super(app, plugin)
  }

  /** 防抖执行保存+副作用（默认 500ms）；连续输入只触发最后一次。 */
  private scheduleSave(effect: () => void, ms = 500): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null
      effect()
    }, ms)
  }

  /** 就地刷新「连接地址」行（端点四项任一变更后调用；只改 desc，不重画整页）。 */
  private refreshEndpointRow(): void {
    this.connRowSetting?.setDesc(endpointLabel(endpointFromSettings(this.plugin.settings)))
    this.refreshStatusBar?.()
  }

  display(): void {
    const { containerEl } = this
    containerEl.empty()
    this.refreshStatusBar = null
    this.dshHomeDraft = this.plugin.settings.dshHome
    this.externalLaunchDraft = this.plugin.settings.externalLaunchUrl
    // 设置页容器类名：styles.css 据此对全部行控件强制上下居中（按钮/输入框/下拉框）
    containerEl.addClass('dsh-settings-tab')

    // ---- v3.2.0 设置页布局：先按展示顺序建好分区/卡片容器，各块只向对应容器追加行；
    //      这样代码顺序与页面顺序解耦，后续调整分组不再搬大段代码。 ----
    const overviewEl = containerEl.createDiv({ cls: 'dsh-settings-overview' })
    const addSection = (key: string, descKey?: string): HTMLDivElement => {
      const el = containerEl.createDiv({ cls: 'dsh-settings-section' })
      new Setting(el).setName(t(key)).setHeading()
      if (descKey !== undefined) el.createDiv({ cls: 'dsh-settings-lead', text: t(descKey) })
      return el
    }
    const addCard = (parent: HTMLElement, titleKey?: string): HTMLDivElement => {
      const el = parent.createDiv({ cls: 'dsh-settings-card' })
      if (titleKey !== undefined) el.createDiv({ cls: 'dsh-card-title', text: t(titleKey) })
      return el
    }
    const basicCard = addCard(addSection('settings.section.basic'))
    const quickEl = addSection('settings.section.quick', 'settings.section.quick.desc')
    const quickControlCard = addCard(quickEl, 'settings.quick.group.control')
    const quickMaintCard = addCard(quickEl, 'settings.quick.group.maintain')
    const bridgeEl = addSection('settings.section.send', 'settings.section.send.desc')
    const bridgeSwitchCard = addCard(bridgeEl, 'settings.bridge.group.switch')
    const bridgeNoteCard = addCard(bridgeEl, 'settings.bridge.group.note')
    const bridgeInteractCard = addCard(bridgeEl, 'settings.bridge.group.interaction')
    const serviceEl = addSection('settings.section.service')
    const serviceConnectionCard = addCard(serviceEl, 'settings.service.group.connection')
    const serviceStartupCard = addCard(serviceEl, 'settings.service.group.behavior')
    const serviceOverridesCard = addCard(serviceEl, 'settings.service.group.overrides')
    const serviceEndpointCard = addCard(serviceEl, 'settings.service.group.endpoint')
    serviceEndpointCard.createDiv({ cls: 'dsh-card-summary', text: t('settings.endpoint.summary') })
    // 远程访问并入服务端点卡片：先在卡片末尾占位（随后在端点字段之后移到末尾）
    const serviceRemoteBlock = serviceEndpointCard.createDiv({ cls: 'dsh-settings-subblock' })
    serviceRemoteBlock.createDiv({ cls: 'dsh-card-subtitle', text: t('settings.service.group.remote') })
    const profileCard = addCard(addSection('settings.section.profile', 'settings.section.profile.desc'))
    const updateCard = addCard(addSection('settings.section.update', 'settings.section.update.desc'))
    const compatCard = addCard(addSection('settings.section.compat'))
    const diagCard = addCard(addSection('settings.diag.title'))

    // 已有 DSH 时自动填入检测到的安装目录（仅当设置为空）
    const detectedDir = locateDshRepoDir(
      dshRepoCandidates(this.plugin.settings.startupCwd, this.plugin.settings.installDir),
    )
    if (!this.plugin.settings.installDir && detectedDir) {
      this.plugin.settings.installDir = detectedDir
      void this.plugin.saveSettings()
    }

    // ---- 状态横幅 ----
    const statusSetting = new Setting(overviewEl)
      .setName(t('settings.status.title'))
      .setDesc(t('settings.status.reading'))
      .setClass('dsh-bridge-status-row')
      .addButton((b) => {
        b.setButtonText(t('settings.status.check')).onClick(async () => {
          b.setDisabled(true)
          b.setButtonText(t('settings.status.checking'))
          await this.plugin.checkUpdates()
          b.setDisabled(false)
          b.setButtonText(t('settings.status.check'))
        })
        if (this.plugin.settings.connectionMode === 'external') b.setDisabled(true)
        return b
      })
    // 统一构建 descEl：状态文本 + 「更新日志」超链接（append，避免被覆盖）
    statusSetting.descEl.empty()
    const renderStatus = (label: string): void => {
      statusSetting.descEl.createSpan({ text: label })
      statusSetting.descEl.createSpan({ text: ' · ' })
      const link = statusSetting.descEl.createEl('a', {
        cls: 'dsh-changelog-link',
        text: t('settings.status.changelog'),
        href: '#',
      })
      link.addEventListener('click', (e) => {
        e.preventDefault()
        this.plugin.openInBrowser(this.plugin.getDshReleasesUrl())
      })
    }
    // 横幅 = DSH 状态 + 适配判定（v2.6.0 需求①：本机版本与插件是否适配，一眼可见，不必点开设置找）
    // v2.8.4：适配判定**只在这里静默呈现**（连同下面「当前适配状态」一行），插件不再弹任何提示框。
    const refreshStatus = (): void => {
      renderStatus(t('settings.status.reading'))
      void Promise.all([this.plugin.getDshStatus(), this.plugin.getCompatSnapshot(), this.plugin.describeCurrentConnection()]).then(([s, c, target]) => {
        let text: string
        const external = this.plugin.settings.connectionMode === 'external'
        if (external) {
          text = s.online ? t('settings.status.externalOnline') : t('settings.status.externalOffline')
        } else if (!s.installed) {
          text = t('settings.status.notInstalled')
        } else if (s.online) {
          text = s.version !== t('up.unknown') ? t('settings.status.installedVer', { v: s.version }) : t('settings.status.installed')
        } else {
          text = t('settings.status.stopped')
        }
        const tone = !c
          ? t('compat.tone.unknown')
          : c.issue === null
            ? t(c.level === 'unknown' ? 'compat.tone.unknown' : 'compat.tone.ok')
            : t(`compat.tone.${c.issue}`)
        // 此处若设置页已被重新 display，statusSetting 已从 DOM 移除；仍允许旧 Promise 无害写入旧节点。
        statusSetting.descEl.empty()
        renderStatus(`${text} · ${tone}`)
        if (target !== '') {
          const lines = target.split('\n')
          const targetEl = statusSetting.descEl.createDiv({ cls: 'dsh-status-target' })
          targetEl.createSpan({ text: t('settings.status.targetLabel', { summary: lines[0] ?? '' }) })
          if ((lines[1] ?? '') !== '') targetEl.createDiv({ text: lines[1] })
        }
      })
    }
    this.refreshStatusBar = refreshStatus
    refreshStatus()

    // ---- 插件信息（DSH 状态下一栏）----
    const pluginVersionSetting = new Setting(overviewEl)
      .setName(t('settings.pluginVersion.title'))
      .setDesc(t('settings.status.reading'))
      .setClass('dsh-bridge-status-row')
      .addButton((b) =>
        b.setButtonText(t('settings.pluginVersion.check')).onClick(() => {
          void this.plugin.checkPluginUpdates()
        }),
      )
    pluginVersionSetting.descEl.empty()
    const renderPluginVersion = (): void => {
      // 第一行：版本 + 更新日志 + DSH版本适配说明（两个链接并列）
      pluginVersionSetting.descEl.createSpan({ text: t('settings.pluginVersion.installed', { v: this.plugin.manifest.version }) })
      pluginVersionSetting.descEl.createSpan({ text: ' · ' })
      const link = pluginVersionSetting.descEl.createEl('a', {
        cls: 'dsh-changelog-link',
        text: t('settings.pluginVersion.changelog'),
        href: '#',
      })
      link.addEventListener('click', (e) => {
        e.preventDefault()
        this.plugin.showPluginChangelog()
      })
      // v2.6.0：「DSH版本适配说明」超链接紧跟「更新日志」之后——适配区间与本机判定都在弹窗里说，
      // 不再占信息栏一整行（用户定案：信息栏只留链接，说明点开看）。
      pluginVersionSetting.descEl.createSpan({ text: ' · ' })
      const compatLink = pluginVersionSetting.descEl.createEl('a', {
        cls: 'dsh-changelog-link',
        text: t('settings.pluginVersion.compatLink'),
        href: '#',
      })
      compatLink.addEventListener('click', (e) => {
        e.preventDefault()
        void this.plugin.showCompatExplanation()
      })
      // 第二行：GitHub 主页网址原文超链接 + 使用反馈欢迎留言
      pluginVersionSetting.descEl.createEl('br')
      const repoLink = pluginVersionSetting.descEl.createEl('a', {
        cls: 'dsh-changelog-link',
        text: t('settings.pluginVersion.repoLink'),
        href: '#',
      })
      repoLink.addEventListener('click', (e) => {
        e.preventDefault()
        this.plugin.openInBrowser(this.plugin.getPluginRepoUrl())
      })
      pluginVersionSetting.descEl.createSpan({ text: ` ${t('settings.pluginVersion.repoHint')}` })
    }
    renderPluginVersion()

    // ---- 基础设置：界面语言 / 服务安装与版本 ----
    new Setting(basicCard)
      .setName(t('settings.language.title'))
      .setDesc(t('settings.language.desc'))
      .addDropdown((d) =>
        d
          .addOption('auto', t('settings.language.auto'))
          .addOption('zh', t('settings.language.zh'))
          .addOption('en', t('settings.language.en'))
          .setValue(this.plugin.settings.language)
          .onChange(async (v) => {
            this.plugin.settings.language = v as LanguageSetting
            await this.plugin.saveSettings()
            applyLocale(
              this.plugin.settings.language,
              this.plugin.settings.language === 'auto' ? this.plugin.detectSystemLanguage() : undefined,
            )
            refreshSettingTab(this)
          }),
      )

    new Setting(basicCard)
      .setName(t('settings.install.title'))
      .setDesc(t('settings.install.desc'))
      .setClass('dsh-config-row')
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addButton((b) =>
        b.setButtonText(t('settings.install.btn')).onClick(async () => {
          b.setDisabled(true)
          if (!(await this.plugin.confirmGlobalInstall())) {
            b.setDisabled(false)
            return
          }
          // 安装进度弹窗：步骤打勾（依赖已具备预标 ✓）+ 实时进度条
          const modal = new InstallProgressModal(this.app)
          modal.open()
          try {
            const result = await this.plugin.installWithPathPrompt((step, percent) => modal.update(percent ?? 0, step))
            if (result.status === 'installed') {
              modal.done()
              window.setTimeout(() => modal.close(), 3000)
            } else if (result.status === 'failed') {
              modal.fail(result.message)
            } else {
              // 取消路径或复用桌面版内置 CLI：都不属于安装失败，不标红。
              modal.close()
            }
          } catch (err) {
            modal.fail(err instanceof Error ? err.message : String(err))
          } finally {
            b.setDisabled(false)
            b.setButtonText(t('settings.install.btn'))
          }
        }),
      )

    new Setting(basicCard)
      .setName(t('settings.detect.title'))
      .setDesc(t('settings.detect.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
            .addButton((b) =>
        b.setButtonText(t('settings.detect.btn')).onClick(async () => {
          b.setDisabled(true)
          b.setButtonText(t('settings.detect.progress'))
          await this.plugin.detectAndApplyConfig()
          b.setDisabled(false)
          b.setButtonText(t('settings.detect.btn'))
        }),
      )

    new Setting(basicCard)
      .setName(t('settings.installDir.title'))
      .setDesc(t('settings.installDir.desc'))
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.installDir).onChange((v) => {
          this.plugin.settings.installDir = v.trim()
          this.scheduleSave(() => void this.plugin.saveSettings())
        }),
      )

    // v2.3.0：移除「自动检查更新」开关——DSH ≥0.1.2 认证未适配前不再自动打扰，更新检查仅在设置页手动触发

    const zoomSetting = new Setting(basicCard)
      .setName(t('settings.zoom.title'))
      .setDesc(t('settings.zoom.desc', { z: this.plugin.settings.zoom.toFixed(2) }))
      .addSlider((s) =>
        s
          .setLimits(0.5, 2.0, 0.05)
          .setValue(this.plugin.settings.zoom)
          .onChange((v) => {
            this.plugin.settings.zoom = v
            zoomSetting.setDesc(t('settings.zoom.desc', { z: v.toFixed(2) }))
            // 拖动节流：松开停顿后才保存 + 重载面板（避免逐格整页重载 iframe）
            this.scheduleSave(() => {
              void this.plugin.saveSettings()
              void this.plugin.refreshView?.()
            })
          }),
      )

    const bottomPadSetting = new Setting(basicCard)
      .setName(t('settings.bottomPad.title'))
      .setDesc(t('settings.bottomPad.desc', { px: this.plugin.settings.bottomPadPx }))
      .addSlider((s) =>
        s
          .setLimits(0, 30, 1)
          .setValue(this.plugin.settings.bottomPadPx)
          .onChange((v) => {
            this.plugin.settings.bottomPadPx = v
            bottomPadSetting.setDesc(t('settings.bottomPad.desc', { px: String(v) }))
            this.scheduleSave(() => {
              void this.plugin.saveSettings()
              void this.plugin.refreshView?.()
            })
          }),
      )

    // ---- 快捷操作（服务控制 / 备份与维护）----
    new Setting(quickControlCard)
      .setName(t('settings.reconnect.title'))
      .setDesc(t('settings.reconnect.desc'))
            .addButton((b) =>
        b.setButtonText(t('settings.reconnect.btn')).onClick(async () => {
          b.setDisabled(true)
          await this.plugin.reconnectDsh()
          b.setDisabled(false)
        }),
      )

    new Setting(quickControlCard)
      .setName(t('settings.bridge.restart.title'))
      .setDesc(t('settings.bridge.restart.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
            .addButton((b) =>
        b.setButtonText(t('settings.bridge.restart.btn')).onClick(async () => {
          b.setDisabled(true)
          b.setButtonText(t('settings.bridge.restart.progress'))
          await this.plugin.restartDshService()
          b.setDisabled(false)
          b.setButtonText(t('settings.bridge.restart.btn'))
          void this.plugin.probeBridgeReady().then(() => refreshBridgeStatus())
        }),
      )

    // v3.2.0：显式结束 DSH 进程并保持停止（用户要求「要有杀 dsh 进程的功能」）。
    new Setting(quickControlCard)
      .setName(t('settings.killDsh.title'))
      .setDesc(t('settings.killDsh.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addButton((b) =>
        markDestructive(b)
          .setButtonText(t('settings.killDsh.btn'))
          .onClick(() => {
            void this.plugin.openKillDshModal()
          }),
      )

    new Setting(quickControlCard)
      .setName(t('settings.browser.title'))
      .setDesc(t('settings.browser.desc'))
            .addButton((b) =>
        b.setButtonText(t('settings.browser.btn')).onClick(() => {
          this.plugin.openDshInBrowser()
        }),
      )
      .addButton((b) =>
        b.setButtonText(t('settings.browser.copyToken')).onClick(() => {
          void this.plugin.copyDshTokenUrl()
        }),
      )

    // v3.2.1：备份与修复拆成两个独立入口——「一键备份」只备份；「从备份修复」用用户指定的备份作恢复来源。
    new Setting(quickMaintCard)
      .setName(t('settings.backup.title'))
      .setDesc(t('settings.backup.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addButton((b) =>
        b.setButtonText(t('settings.backup.btn')).setCta().onClick(() => {
          this.plugin.openBackupOnlyModal()
        }),
      )

    new Setting(quickMaintCard)
      .setName(t('settings.repair.title'))
      .setDesc(t('settings.repair.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addButton((b) =>
        b.setButtonText(t('settings.repair.btn')).onClick(() => {
          this.plugin.openRepairFromBackupModal()
        }),
      )

    // 卸载并重装 DSH（保留聊天记录）：红色破坏性按钮，弹强确认
    const cleanupSetting = new Setting(quickMaintCard)
      .setName(t('settings.cleanup.title'))
      .setDesc(t('settings.cleanup.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(this.plugin.settings.connectionMode === 'external')
    // 破坏性操作提示单独成段、标红（不混在普通说明里）
    cleanupSetting.descEl.createDiv({ cls: 'dsh-settings-danger-note', text: t('settings.cleanup.warning') })
    cleanupSetting.addButton((b) =>
      markDestructive(b)
        .setButtonText(t('settings.cleanup.btn'))
        .onClick(() => {
          this.plugin.openCleanReinstallModal()
        }),
    )

    const bridgeEnabled = this.plugin.settings.bridgeEnabled
    // v3.2.0：总开关。关闭必须先经 BridgeDisableModal 明确列出「失去哪些功能」，
    // 用户确认后才摘除补丁/链接；取消时把开关拨回开启（界面与实际不一致最危险）。
    const bridgeToggle = new Setting(bridgeSwitchCard)
      .setName(t('settings.bridge.toggle.title'))
      .setDesc(t('settings.bridge.toggle.desc'))
      .setClass('dsh-bridge-status-row')
      .addToggle((tEl) =>
        tEl.setValue(bridgeEnabled).onChange(async (v) => {
          if (!v) {
            // 先复位视觉态：只有确认弹窗里点了「确认关闭桥接」才真正关闭
            tEl.setValue(true)
            this.plugin.requestDisableBridge()
            return
          }
          await this.plugin.applyBridgeEnabled(true)
        }),
      )
    // 说明链接挂在行名右侧（沿用 AED/远程访问的 link + info 图标双名回退写法）
    const bridgeHelpLink = bridgeToggle.nameEl.createEl('a', {
      cls: 'dsh-aed-symptoms-link',
      text: t('settings.bridge.help.link'),
      href: '#',
    })
    const bridgeHelpIcon = bridgeHelpLink.createSpan({ cls: 'dsh-aed-symptoms-icon' })
    setIcon(bridgeHelpIcon, 'help-circle')
    if (bridgeHelpIcon.childElementCount === 0) setIcon(bridgeHelpIcon, 'circle-help')
    bridgeHelpLink.insertBefore(bridgeHelpIcon, bridgeHelpLink.firstChild)
    bridgeHelpLink.addEventListener('click', (e) => {
      e.preventDefault()
      const st = this.plugin.getBridgeStatus()
      new BridgeInfoModal(this.app, st.enabled, st.installed).open()
    })

    const bridgeStatus = new Setting(bridgeSwitchCard)
      .setName(t('settings.bridge.status.title'))
      .setDesc(bridgeEnabled ? t('settings.status.reading') : t('settings.bridge.status.disabled'))
      .setClass('dsh-bridge-status-row')
    if (bridgeEnabled) {
      bridgeStatus.addButton((b) =>
        b.setButtonText(t('settings.bridge.rewrite.btn')).onClick(() => {
          const r = this.plugin.rewriteBridgeFilesNow()
          if (r.status === 'failed') {
            new Notice(t('settings.bridge.rewrite.fail', { err: this.plugin.describeBridgeInstallFailure(r) }), 8000)
            refreshBridgeStatus()
            return
          }
          new Notice(
            r.changed || r.pluginRewritten || r.healed === true
              ? t('settings.bridge.rewrite.updated')
              : t('settings.bridge.rewrite.ready'),
            6000,
          )
          refreshBridgeStatus()
        }),
      )
    }
    const repairLinkSetting = new Setting(bridgeSwitchCard)
      .setName(t('settings.bridge.link.repair.title'))
      .setDesc(t('settings.bridge.link.repair.desc'))
      .setClass('dsh-bridge-status-row')
      .addButton((b) =>
        b.setButtonText(t('settings.bridge.link.repair.btn')).onClick(() => {
          this.plugin.requestBridgeLinkRepair()
        }),
      )
    const refreshBridgeStatus = (): void => {
      const s = this.plugin.getBridgeStatus()
      const base = !s.enabled
        ? t('settings.bridge.status.disabled')
        : s.installed
          ? s.ready
            ? t('settings.bridge.status.installedReady')
            : t('settings.bridge.status.installedNotReady')
          : t('settings.bridge.status.notInstalled')
      // 多行状态描述（\n 换行 + 编号功能列表）
      bridgeStatus.descEl.addClass('dsh-bridge-status')
      const lines = [base]
      if (s.healthText !== '') lines.push(s.healthText)
      bridgeStatus.descEl.textContent = lines.join('\n')
      repairLinkSetting.settingEl.style.display = s.needsRepair && s.requestedMode === 'package' ? '' : 'none'
    }
    refreshBridgeStatus()
    // 主动探测一次桥接是否已加载（关闭时不探测：旧页面残余脚本不应影响状态）
    if (bridgeEnabled) void this.plugin.probeBridgeReady().then(() => refreshBridgeStatus())

    // v3.2.0：自动关联当前打开的笔记（路径+字数写入 active-file.json，不写正文）
    new Setting(bridgeNoteCard)
      .setName(t('settings.activeFile.title'))
      .setDesc(t('settings.activeFile.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(!bridgeEnabled)
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.activeFileContext).onChange(async (v) => {
          this.plugin.settings.activeFileContext = v
          await this.plugin.saveSettings()
          this.plugin.refreshActiveFileContext()
        }),
      )

    // v3.2.0：允许 DSH 写入当前 Vault（仅当前会话的 fs 工具；用于直接改文章）
    new Setting(bridgeNoteCard)
      .setName(t('settings.activeNoteAllowWrite.title'))
      .setDesc(t('settings.activeNoteAllowWrite.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(!bridgeEnabled)
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.activeNoteAllowWrite).onChange(async (v) => {
          this.plugin.settings.activeNoteAllowWrite = v
          await this.plugin.saveSettings()
          this.plugin.refreshActiveFileContext()
        }),
      )

    // v3.3.10：交互按方向呈现，不再用方向相反的旧标题。
    // 1) Obsidian → DSH：选区发送（三选项：关闭 / 自动发送 / 仅右键或命令发送）。
    new Setting(bridgeInteractCard)
      .setName(t('settings.bridge.selectionSend.title'))
      .setDesc(t('settings.bridge.selectionSend.desc'))
      .setClass('dsh-bridge-mode-row')
      .setDisabled(!bridgeEnabled)
      .addDropdown((dd) =>
        dd
          .addOption('off', t('settings.bridge.selectionSend.off'))
          .addOption('auto', t('settings.bridge.selectionSend.auto'))
          .addOption('rightClick', t('settings.bridge.selectionSend.rightClick'))
          .setValue(this.plugin.settings.selectionSendMode)
          .onChange(async (v) => {
            this.plugin.settings.selectionSendMode = v as SelectionSendMode
            await this.plugin.saveSettings()
            // 模式变更后同步选区监听注册（仅 auto 且面板已开才注册）
            this.plugin.syncAutoSendRegistration()
          }),
      )

    // 2) DSH → Obsidian：点击库内路径/双链/改动与产物卡片时在 Obsidian 打开（与选区发送相互独立）。
    new Setting(bridgeInteractCard)
      .setName(t('settings.bridge.openLinks.title'))
      .setDesc(t('settings.bridge.openLinks.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(!bridgeEnabled)
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.openLinksInObsidian).onChange(async (v) => {
          this.plugin.settings.openLinksInObsidian = v
          await this.plugin.saveSettings()
        }),
      )

    // 3) 快捷键：光标在 DSH 面板内时是否透传 Obsidian 全局快捷键（编辑键留在 DSH 内）。
    new Setting(bridgeInteractCard)
      .setName(t('settings.passthrough.title'))
      .setDesc(t('settings.passthrough.desc'))
      .setClass('dsh-bridge-status-row')
      .setDisabled(!bridgeEnabled)
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.shortcutPassthrough).onChange(async (v) => {
          this.plugin.settings.shortcutPassthrough = v
          await this.plugin.saveSettings()
          void this.plugin.refreshView?.()
        }),
      )

    // v2.8.3：删掉「填充写入方式」下拉开关（用户指示）。
    // 理由：它不是用户能判断的选项——`auto` 本身就已「官方 setDraft 可用则用、不可用静默退回 DOM」，
    // 而 `dom` 只是排障用的内部态；把它摆进设置页等于要求用户替我们承担版本兼容判断。
    // 内部字段 settings.bridgeInputMode 仍保留（默认 auto，决定补丁条目形态 package/path），
    // 需要排障时由代码或 data.json 设置，不再对用户暴露。

    // ---- 服务运行：启动行为 → 启动命令 → 服务端点（远程访问并入服务端点卡片）----
    // ---- 远程访问配置（整合在服务端点卡片内；复用当前服务端点，不改动启动行为）----
    // 行名右侧同样挂「手机远程访问示例」链接（复制 AED 的 link + setIcon 双名回退写法），
    // 主动点才弹帮助说明；行内两个按钮：生成并填入（预检弹窗 → main.generateMobileAccessConfig）、
    // 恢复默认端点（已是默认值直接 Notice，否则确认弹窗 → main.resetMobileAccessSettings）。
    const mobileRow = new Setting(serviceRemoteBlock)
      .setName(t('settings.mobile.title'))
      .setDesc(t('settings.mobile.desc'))
      .setClass('dsh-bridge-status-row')
      .addButton((b) =>
        b.setButtonText(t('settings.mobile.btn')).onClick(() => {
          new MobileAccessIntroModal(this.app, this.plugin).open()
        }),
      )
      .addButton((b) =>
        b.setButtonText(t('settings.mobile.resetBtn')).onClick(() => {
          if (isDefaultEndpointSettings(this.plugin.settings)) {
            new Notice(t('reset.alreadyDefault'), 6000)
            return
          }
          new MobileAccessResetModal(this.app, {
            certPath: this.plugin.settings.tlsCertPath,
            keyPath: this.plugin.settings.tlsKeyPath,
            caPath: this.plugin.settings.tlsCaPath,
            onConfirm: async () => {
              await this.plugin.resetMobileAccessSettings()
              new Notice(t('reset.done'), 8000)
            },
          }).open()
        }),
      )
    const mobileHelpLink = mobileRow.nameEl.createEl('a', {
      cls: 'dsh-aed-symptoms-link',
      text: t('settings.mobile.helpLink'),
      href: '#',
    })
    const mobileHelpIcon = mobileHelpLink.createSpan({ cls: 'dsh-aed-symptoms-icon' })
    setIcon(mobileHelpIcon, 'help-circle')
    if (mobileHelpIcon.childElementCount === 0) setIcon(mobileHelpIcon, 'circle-help')
    mobileHelpLink.insertBefore(mobileHelpIcon, mobileHelpLink.firstChild)
    mobileHelpLink.addEventListener('click', (e) => {
      e.preventDefault()
      new MobileAccessHelpModal(this.app).open()
    })

    // v2.9.0 端点顺序：先选「连哪个地址」，再端口、协议，TLS 两项紧随协议；启动命令/运行开关属高级项，统一后置。
    // 连接地址 / 协议 / TLS 与端口一起决定 endpoint（探活、HTTP 请求、iframe、postMessage 全按它工作）。
    new Setting(serviceEndpointCard)
      .setName(t('settings.host.title'))
      .setDesc(t('settings.host.desc'))
      .addText((tEl) => {
        const applyHost = (raw: string): void => {
          const check = normalizeServiceHost(raw)
          if (!check.ok) {
            new Notice(t('settings.host.invalid'), 10000)
            tEl.setValue(this.plugin.settings.serviceHost)
            return
          }
          this.plugin.settings.serviceHost = check.host
          this.scheduleSave(() => {
            void this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
            paintServiceWarnings()
            this.refreshEndpointRow()
          })
        }
        tEl.setValue(this.plugin.settings.serviceHost).onChange((v) => {
          // 逐字符输入必然经过非法中间态（"192." / "fe80:"）：输入过程中不打扰，
          // 合法值即时落盘（防抖），非法值等失焦 / 回车时统一校验回填。
          if (!normalizeServiceHost(v).ok) return
          applyHost(v)
        })
        tEl.inputEl.addEventListener('blur', () => {
          if (!normalizeServiceHost(tEl.getValue()).ok) applyHost(tEl.getValue())
        })
        tEl.inputEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !normalizeServiceHost(tEl.getValue()).ok) applyHost(tEl.getValue())
        })
      })

    new Setting(serviceEndpointCard)
      .setName(t('settings.port.title'))
      .setDesc(t('settings.port.desc'))
      .addText((tEl) =>
        tEl.setValue(String(this.plugin.settings.port)).onChange((v) => {
          const n = Number(v)
          if (Number.isInteger(n) && n > 0 && n <= 65535) {
            this.plugin.settings.port = n
            // 防抖：避免逐键重建服务（reconfigureService 会 dispose 运行中的 DSH）
            this.scheduleSave(() => {
              void this.plugin.saveSettings()
              this.plugin.reconfigureService?.()
              this.refreshEndpointRow()
            })
          }
        }),
      )

    new Setting(serviceEndpointCard)
      .setName(t('settings.scheme.title'))
      .setDesc(t('settings.scheme.desc'))
      .addDropdown((d) =>
        d
          .addOption('http', t('settings.scheme.http'))
          .addOption('https', t('settings.scheme.https'))
          .setValue(this.plugin.settings.serviceScheme)
          .onChange(async (v) => {
            const next: ServiceScheme = v === 'https' ? 'https' : 'http'
            // 插件自己生成默认命令时才会追加 --tls-*：这时缺证书/私钥切 https 必然连不上，直接拒绝并回滚
            if (
              httpsSwitchNeedsPair({
                scheme: next,
                startupCommand: this.plugin.settings.startupCommand,
                tlsCertPath: this.plugin.settings.tlsCertPath,
                tlsKeyPath: this.plugin.settings.tlsKeyPath,
              })
            ) {
              new Notice(t('settings.tls.needPair'), 12000)
              d.setValue(this.plugin.settings.serviceScheme)
              return
            }
            this.plugin.settings.serviceScheme = next
            await this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
            paintServiceWarnings()
            this.refreshEndpointRow()
          }),
      )

    new Setting(serviceEndpointCard)
      .setName(t('settings.tlsCert.title'))
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.tlsCertPath).onChange((v) => {
          this.plugin.settings.tlsCertPath = v.trim()
          this.scheduleSave(() => {
            void this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
            paintServiceWarnings()
            this.refreshEndpointRow()
          })
        }),
      )

    new Setting(serviceEndpointCard)
      .setName(t('settings.tlsKey.title'))
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.tlsKeyPath).onChange((v) => {
          this.plugin.settings.tlsKeyPath = v.trim()
          this.scheduleSave(() => {
            void this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
            paintServiceWarnings()
            this.refreshEndpointRow()
          })
        }),
      )

    // v3.2.0：独立 CA 路径（可选）——解决 mkcert 等 leaf / rootCA 分离场景；仅用于插件自身 HTTPS 校验
    new Setting(serviceEndpointCard)
      .setName(t('settings.tlsCa.title'))
      .setDesc(t('settings.tlsCa.desc'))
      .addText((tEl) =>
        tEl
          .setPlaceholder(t('settings.tlsCa.placeholder'))
          .setValue(this.plugin.settings.tlsCaPath)
          .onChange((v) => {
            this.plugin.settings.tlsCaPath = v.trim()
            this.scheduleSave(() => {
              void this.plugin.saveSettings()
              this.plugin.reconfigureService?.()
              paintServiceWarnings()
              this.refreshEndpointRow()
            })
          }),
      )

    // 条件提示行（局域网暴露 / 自签名信任根 / 缺证书对）：随设置变化重画，不整页刷新（避免打断输入）
    const serviceWarnEl = serviceEndpointCard.createDiv({ cls: 'setting-item-description dsh-settings-warning' })
    const paintServiceWarnings = (): void => {
      serviceWarnEl.empty()
      const s = this.plugin.settings
      const warnings: string[] = []
      if (!isLoopbackHost(s.serviceHost)) warnings.push(t('settings.host.lanWarn'))
      // v2.9.2：自定义启动命令里写死的 --host 与「服务地址」不一致时，插件探活必然连不上（静默失效点之一）
      const commandHost = hostFlagInCommand(s.startupCommand)
      if (commandHost !== null) {
        const normalized = normalizeServiceHost(commandHost)
        if (!normalized.ok || normalized.host !== s.serviceHost.toLowerCase()) {
          warnings.push(t('settings.command.hostMismatch', { cmd: commandHost, host: s.serviceHost }))
        }
      }
      if (s.serviceScheme === 'https') {
        warnings.push(t('settings.tls.trustHint'))
        const cmdOwnsTls = hasTlsFlagsInCommand(s.startupCommand)
        if (!cmdOwnsTls && (s.tlsCertPath.trim() === '' || s.tlsKeyPath.trim() === '')) {
          warnings.push(t('settings.tls.missingWarn'))
        }
      }
      for (const text of warnings) serviceWarnEl.createDiv({ text })
    }
    paintServiceWarnings()
    // v3.2.0 最终布局：远程访问作为服务端点卡内的子块，排在端点字段与警告之后、测试连接之前
    serviceEndpointCard.appendChild(serviceRemoteBlock)

    // v3.4.0：连接方式——托管（默认）或连接已有 DSH（外部实例，只连不管）。
    const connectionMode = this.plugin.settings.connectionMode
    new Setting(serviceConnectionCard)
      .setName(t('settings.connection.title'))
      .setDesc(t('settings.connection.desc', { port: String(this.plugin.settings.port) }))
      .addDropdown((d) =>
        d
          .addOption('managed', t('settings.connection.managed'))
          .addOption('external', t('settings.connection.external'))
          .setValue(connectionMode)
          .onChange((v) => {
            this.plugin.requestConnectionModeChange(v === 'external' ? 'external' : 'managed')
          }),
      )
    if (connectionMode === 'external') {
      new Setting(serviceConnectionCard)
        .setName(t('settings.externalUrl.title'))
        .setDesc(t('settings.externalUrl.desc'))
        .addText((tEl) =>
          tEl
            .setPlaceholder(t('settings.externalUrl.placeholder'))
            .setValue(this.plugin.settings.externalLaunchUrl)
            .onChange((v) => {
              this.externalLaunchDraft = v.trim()
            }),
        )
        .addButton((b) =>
          b.setButtonText(t('settings.externalUrl.apply')).onClick(() => {
            void this.plugin.applyExternalLaunchUrl(this.externalLaunchDraft)
          }),
        )
      new Setting(serviceConnectionCard)
        .setName(t('settings.externalScan.title'))
        .setDesc(t('settings.externalScan.desc'))
        .addButton((b) =>
          b.setButtonText(t('settings.externalScan.btn')).onClick(async () => {
            b.setDisabled(true)
            await this.plugin.discoverExternalDsh()
            b.setDisabled(false)
          }),
        )
    }

    // 启动行为（启动行为卡置顶：自动启动 / 独立常驻 / 等待时间；不显示「当前：…」摘要）
    new Setting(serviceStartupCard)
      .setName(t('settings.autoStart.title'))
      .setDesc(t('settings.autoStart.desc'))
      .setDisabled(connectionMode === 'external')
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.autoStart).onChange(async (v) => {
          this.plugin.settings.autoStart = v
          await this.plugin.saveSettings()
          // 只更新启动行为，不 dispose/不杀正在运行的任务（v3.2.0）
          this.plugin.applyStartupBehaviorChange()
        }),
      )

    new Setting(serviceStartupCard)
      .setName(t('settings.detached.title'))
      .setDesc(t('settings.detached.desc'))
      .setDisabled(connectionMode === 'external')
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.detached).onChange(async (v) => {
          this.plugin.settings.detached = v
          await this.plugin.saveSettings()
          this.plugin.applyStartupBehaviorChange()
        }),
      )

    const readyTimeoutSetting = new Setting(serviceStartupCard)
      .setName(t('settings.readyTimeout.title'))
      .setDesc(t('settings.readyTimeout.desc', { s: String(this.plugin.settings.readyTimeoutSec) }))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addSlider((s) =>
        s
          .setLimits(60, 600, 30)
          .setValue(this.plugin.settings.readyTimeoutSec)
          .onChange((v) => {
            this.plugin.settings.readyTimeoutSec = v
            readyTimeoutSetting.setDesc(t('settings.readyTimeout.desc', { s: String(v) }))
            this.scheduleSave(() => {
              void this.plugin.saveSettings()
              this.plugin.applyStartupBehaviorChange()
            })
          }),
      )

    // 高级覆盖：留空由插件生成命令（自动附加端点/TLS 参数），填写则原样使用
    new Setting(serviceOverridesCard)
      .setName(t('settings.command.title'))
      .setDesc(startupCommandHint())
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.startupCommand).onChange((v) => {
          const cmd = v.trim()
          // v2.8.7：自定义启动命令是**原样使用**的（main.buildService 只在为空时才生成默认命令），
          // 所以必须挡在这里：填成 `dsh --profile acp`（或 headless/sdk）后插件确实能 spawn 成功，
          // 但那一档不服务 Web GUI、永不监听端口 ⇒ 现象只是"DSH 起不来"，用户看不出是自己填的档名。
          const bad = nonWebProfileInCommand(cmd)
          if (bad !== null) {
            new Notice(t('settings.command.nonWeb', { p: bad, port: String(this.plugin.settings.port) }), 14000)
            tEl.setValue(this.plugin.settings.startupCommand)
            return
          }
          this.plugin.settings.startupCommand = cmd
          this.scheduleSave(() => {
            void this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
          })
        }),
      )

    new Setting(serviceOverridesCard)
      .setName(t('settings.cwd.title'))
      .setDesc(t('settings.cwd.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.startupCwd).onChange((v) => {
          this.plugin.settings.startupCwd = v.trim()
          this.scheduleSave(() => {
            void this.plugin.saveSettings()
            this.plugin.reconfigureService?.()
          })
        }),
      )


    // ---- DSH Profile（多档共存）----
    // **下拉选已有 + 文本框建新名**，两条路都先弹确认框（切换会重建服务并改写启动命令，
    // 逐字符触发会反复重启，故不在 onChange 里直接落盘）。
    new Setting(profileCard)
      .setName(t('settings.profile.pick'))
      .setDesc(t('settings.profile.pickDesc'))
      .addDropdown((d) => {
        const current = this.plugin.settings.profile
        const names = this.plugin.listDshProfiles()
        if (!names.includes(current)) names.unshift(current)
        for (const name of names) d.addOption(name, name === 'web' ? `web（${t('settings.profile.default')}）` : name)
        d.setValue(current).onChange((v) => {
          void this.plugin.requestProfileChange(v)
        })
      })
    new Setting(profileCard)
      .setName(t('settings.profile.newName'))
      .setDesc(t('settings.profile.newNameDesc'))
      .addText((tEl) => {
        tEl.setPlaceholder(t('settings.profile.newNamePlaceholder'))
        tEl.onChange((v) => {
          this.profileDraft = v.trim().toLowerCase()
        })
      })
      .addButton((b) =>
        b.setButtonText(t('settings.profile.create')).onClick(() => {
          void this.plugin.requestProfileChange(this.profileDraft ?? '')
        }),
      )

    // v3.2.0：DSH_HOME 独立数据目录（方案 1）——显式设置后 sessions/storages/profiles 全部隔离。
    new Setting(profileCard)
      .setName(t('settings.dshHome.title'))
      .setDesc(
        t('settings.dshHome.desc', {
          current: shortenHomePath(this.plugin.dshHomeDir()),
        }),
      )
      .setDisabled(this.plugin.settings.vaultIsolation)
      .addText((tEl) => {
        tEl
          .setPlaceholder(t('settings.dshHome.placeholder'))
          .setValue(this.plugin.settings.dshHome)
          .onChange((v) => {
            this.dshHomeDraft = v
          })
      })
      .addButton((b) =>
        b.setButtonText(t('settings.dshHome.apply')).onClick(() => {
          this.plugin.requestDshHomeChange(this.dshHomeDraft)
        }),
      )

    // v3.4.0：可选的每库隔离——自动派生独立 DSH_HOME 与空闲端口；默认关闭，行为不变。
    new Setting(profileCard)
      .setName(t('settings.vaultIsolation.title'))
      .setDesc(t('settings.vaultIsolation.desc'))
      .setDisabled(connectionMode === 'external')
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.vaultIsolation).onChange(async (v) => {
          tEl.setDisabled(true)
          await this.plugin.setVaultIsolation(v)
          refreshSettingTab(this)
        }),
      )

    // ---- 更新与安装源（策略在前，源/镜像在后）----
    new Setting(updateCard)
      .setName(t('settings.updateChannel.title'))
      .setDesc(t('settings.updateChannel.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addDropdown((d) => {
        d.addOption('stable', t('settings.updateChannel.stable'))
        d.addOption('preview', t('settings.updateChannel.preview'))
        d.addOption('dev', t('settings.updateChannel.dev'))
        d.setValue(this.plugin.settings.updateChannel).onChange(async (v) => {
          this.plugin.settings.updateChannel = v === 'stable' || v === 'dev' ? v : 'preview'
          await this.plugin.saveSettings()
        })
      })

    new Setting(updateCard)
      .setName(t('settings.autoCheck.title'))
      .setDesc(t('settings.autoCheck.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addToggle((tEl) =>
        tEl.setValue(this.plugin.settings.autoCheckUpdates).onChange(async (v) => {
          this.plugin.settings.autoCheckUpdates = v
          await this.plugin.saveSettings()
        }),
      )

    new Setting(updateCard)
      .setName(t('settings.autoCheckInterval.title'))
      .setDesc(t('settings.autoCheckInterval.desc', { h: String(this.plugin.settings.autoCheckIntervalHours) }))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addSlider((s) => {
        // 气泡走 ui-compat：1.13 起原成员是空实现（值恒显在滑杆旁），旧版仍需要它
        showSliderValueBubble(s.setLimits(1, 168, 1).setValue(this.plugin.settings.autoCheckIntervalHours))
        return s.onChange(async (v) => {
          this.plugin.settings.autoCheckIntervalHours = Math.max(MIN_AUTO_CHECK_HOURS, Math.round(v))
          await this.plugin.saveSettings()
        })
      })

    new Setting(updateCard)
      .setName(t('settings.updateMirror.title'))
      .setDesc(t('settings.updateMirror.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.updateMirrorUrl).onChange((v) => {
          this.plugin.settings.updateMirrorUrl = v.trim()
          this.scheduleSave(() => void this.plugin.saveSettings())
        }),
      )

    new Setting(updateCard)
      .setName(t('settings.installUrl.title'))
      .setDesc(t('settings.installUrl.desc'))
      .setDisabled(this.plugin.settings.connectionMode === 'external')
      .addText((tEl) =>
        tEl.setValue(this.plugin.settings.installUrl).onChange((v) => {
          this.plugin.settings.installUrl = v.trim() || DEFAULT_DSH_REPO_URL
          this.scheduleSave(() => void this.plugin.saveSettings())
        }),
      )

    // ---- 适配自检（本机 DSH 版本 / 桥接是否真生效）----
    // v2.8.4：删掉「启动时检查适配」开关——判定不再驱动弹窗，这个开关就没有作用对象了。
    // 结论只写在本页两行文字里（顶部状态横幅 + 下面的「当前适配状态」），细节走「DSH版本适配说明」链接。
    const compatLine = new Setting(compatCard)
      .setName(t('settings.compat.state.title'))
      .setDesc(t('settings.compat.state.reading'))
    // 判定文案键直接用 compatIssue() 的返回值（同一套字符串，不另立映射表）
    const paintCompatState = (): void => {
      compatLine.setDesc(t('settings.compat.state.reading'))
      void this.plugin.getCompatSnapshot().then((s) => {
        if (s === null) {
          compatLine.setDesc(t('compat.verdict.unknown'))
          return
        }
        const base = t(`compat.verdict.${s.issue ?? 'ok'}`, { v: s.version })
        // v2.8.8：高于实测上界时追加只读触点自检结论（同一缓存，开机预热后通常秒回；仍只是文字，不弹窗）
        const seam = seamLineFor(s.seamScan)
        compatLine.setDesc(seam === '' ? base : `${base} · ${seam}`)
      })
    }
    compatLine.addButton((b) =>
      b.setButtonText(t('settings.compat.recheck')).onClick(() => {
        paintCompatState()
      }),
    )
    paintCompatState()

    // 「连接地址」+「测试连接」（v2.9.0）：把插件**实际会连的**端点摊开给用户看，
    // 并提供一次只读连通性诊断（TCP 探活 + GET /；不改任何设置、不重启服务）。
    // 典型用途：用户已在终端自行拉起 DSH，但插件「识别不了」——一眼看出插件连的是不是那个地址/协议。
    this.connRowSetting = new Setting(serviceEndpointCard)
      .setName(t('settings.conn.title'))
      .setDesc(endpointLabel(endpointFromSettings(this.plugin.settings)))
      .addButton((b) =>
        b.setButtonText(t('settings.conn.test')).onClick(async () => {
          b.setDisabled(true)
          b.setButtonText(t('settings.conn.testing'))
          const addr = endpointLabel(endpointFromSettings(this.plugin.settings))
          const result = await this.plugin.testServiceConnection()
          new Notice(connectionTestMessage(result, addr), 14000)
          b.setDisabled(false)
          b.setButtonText(t('settings.conn.test'))
        }),
      )


    new Setting(diagCard)
      .setName(t('settings.diag.startup.title'))
      .setDesc(t('settings.diag.startup.desc'))
      .addButton((b) =>
        b.setButtonText(t('settings.diag.refresh')).onClick(() => {
          renderDiag()
        }),
      )

    const diagEl = diagCard.createDiv({ cls: 'dsh-diag-log' })
    const renderDiag = (): void => {
      const records = this.plugin.getStartupRecords()
      diagEl.empty()
      if (records.length === 0) {
        diagEl.setText(t('settings.diag.empty'))
        return
      }
      const lines: string[] = []
      for (const rec of records.slice(-5).reverse()) {
        const when = new Date(rec.ts).toLocaleTimeString()
        const phases = Object.entries(rec.phases)
          .map(([k, v]) => `${k}: ${v}ms`)
          .join(' · ')
        lines.push(`${when} ${rec.ok ? '✓' : '✗'} ${phases}${rec.error ? ' — ' + rec.error : ''}`)
      }
      diagEl.setText(lines.join('\n'))
    }
    renderDiag()
  }
}
