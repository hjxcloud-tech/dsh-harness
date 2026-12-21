/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Obsidian APIs are fully typed by the local tsconfig; the review scanner runs without full type resolution and flags them as any. */
import { ItemView, Notice, WorkspaceLeaf } from 'obsidian'
import type DshHarnessPlugin from './main'
import { checkDeps, installDependency } from './installer'
import { InstallProgressModal } from './install-progress-modal'
import { getLocale, t } from './i18n'
import { diagBeat, diagDirCandidates, diagLog } from './diag'
import { adaptedRangeLabel, fallbackTargetFor, judgeDshCompat } from './compat'
import { probeEmbedAdmission, type EmbedAdmission } from './service-manager'

export const DSH_VIEW_TYPE = 'dsh-harness-view'

/** 运行期探活间隔（毫秒）：面板打开时周期性探测 DSH 服务，崩溃后自动显示错误。 */
const MONITOR_INTERVAL_MS = 4000

/**
 * 冷启动就绪等待的时间预算（v2.4.0）：0.1.5 装了大量插件时冷启动常超过 60s，
 * 按次数（旧 6s×5≈30s）会在服务真正就绪前放弃，表现为"重启后必白屏、需手动刷新"。
 */
const READY_BUDGET_MS = 120000

/**
 * 可嵌入等待预算（v2.4.0）：0.1.2+ 冷启动期间每 800ms 轮询启动 token，最多等这么久。
 * 期间只显示插件自己的 loading 界面（不渲染 iframe），避免用户看到 401 白屏或"新页面"。
 */
const EMBED_WAIT_MS = 60000

/**
 * 白屏自动恢复窗口（v2.4.4，毫秒）：窗口内按探测结果最多自动重刷 4 次。
 *
 * v2.8.4：**删掉了原来配在旁边的"打开面板 8 秒后无条件整视图重刷一次"兜底**。真机诊断日志
 * （`.obsidian/plugins/dsh-harness/dsh-panel-diag.log`，2026-09-24 起多轮）给出的证据是：
 *   15:31:13.854 renderFrame …… 面板开始加载
 *   15:31:18.985 ui-state len=36555  ← 5 秒就完全就绪了
 *   15:31:23.399 renderFrame fullRefreshes=1   ← 8 秒兜底把已经好的面板刷没
 *   15:31:23.411 renderFrame fullRefreshes=1   ← 同一毫秒级还连刷两次
 *   15:31:28.536 ui-state len=36533  ← 又恢复了
 * 即：它救不到白屏（白屏由下面的 `notifyUiState` 探测与 `scheduleReadyCheck` 的 src 重载负责），
 * 只把每次启动都变成"看得见的一次闪断重连"。三个按需机制（尺寸就绪重载、重绘轻推、白屏探测）
 * 全部保留，覆盖面不减。
 */
const UI_RECOVERY_MS = 120000

/**
 * 免重载的重绘轻推时刻（v2.4.4，毫秒）：Electron 里跨域 iframe 偶发"已加载但不绘制"，
 * 一次 1px 尺寸变化即可强制合成器重排——比整视图重渲染温和（不闪 loading、不丢状态）。
 */
const REPAINT_NUDGE_DELAYS = [2500, 4500, 7000, 10000]

/** 复制文本到剪贴板：Clipboard API 优先，失败降级 Electron clipboard（本插件仅桌面端）。successNotice 为空时用默认「命令已复制」。 */
async function copyText(text: string, successNotice?: string): Promise<void> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      new Notice(successNotice ?? t('view.copy.copied'))
      return
    }
  } catch {
    // Clipboard API 不可用时走 Electron 剪贴板（execCommand 已弃用，不再使用）
  }
  try {
    const requireFn = (window as unknown as { require?: (module: string) => unknown }).require
    const electron = requireFn
      ? requireFn('electron') as { clipboard?: { writeText: (t: string) => void } }
      : undefined
    if (electron?.clipboard) {
      electron.clipboard.writeText(text)
      new Notice(successNotice ?? t('view.copy.copied'))
      return
    }
  } catch {
    // Electron 剪贴板也不可用时报失败
  }
  new Notice(t('view.copy.failed'))
}

/** 把技术性错误消息转成用户能看懂的话（中/英消息均识别）。 */
function humanize(message: string): string {
  if (message.includes('未找到 DSH 仓库') || message.includes('DSH repo not found')) {
    return t('hz.notFound')
  }
  if (message.includes('无法连接 GitHub') || message.includes('Cannot reach GitHub')) {
    return t('hz.github')
  }
  if (message.includes('进程已退出') || message.includes('Process exited')) {
    return t('hz.exited')
  }
  if (message.includes('超时') || message.includes('Timed out')) {
    return t('hz.timeout')
  }
  if (message.includes('已关闭自动启动') || message.includes('auto-start is off')) {
    return t('hz.noAuto')
  }
  return message
}

export class DshView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly plugin: DshHarnessPlugin) {
    super(leaf)
  }

  /** 运行期探活定时器：DSH 服务崩溃后自动切到错误视图（显示原因 + 重连）。 */
  private monitorTimer: number | null = null
  /** 当前渲染的 iframe（供插件发送 postMessage / 校验消息来源）。 */
  private frame: HTMLIFrameElement | null = null
  /** 可见性监听回调：系统睡眠/失焦恢复后强制重渲染 iframe。 */
  private onVisibilityChange: (() => void) | null = null
  /** v2.3.1 冷启动守卫：就绪检查定时器与重试计数（每次 refresh 归零）。 */
  private readyTimers: number[] = []
  private autoReloads = 0
  /** 当前 iframe 使用的嵌入地址（v2.4.0）：用于检测 token 换新并立即重载。 */
  private frameUrl = ''
  /** 冷启动等待的时间预算截止（v2.4.0）：按时间而非次数判定，0.1.5 冷启动可能 >60s。 */
  private readyDeadline = 0
  /** v2.4.0 冷启动等待横幅（代替白屏；就绪/超时后移除）。 */
  private waitCard: HTMLElement | null = null
  /** v2.4.3：整视图重渲染兜底次数（每次打开视图重置），防止守卫与 refresh 互相触发。 */
  private fullRefreshes = 0
  /** v2.8.4：`refresh()` 是否正在跑（异步链路的互斥标记，杜绝同一轮里连刷两次）。 */
  private refreshing = false
  /** v2.8.4：互斥期间被拒绝的 refresh 请求——跑完这一轮后补一次，不丢事件。 */
  private refreshQueued = false
  /** v2.4.4：注入脚本上报"界面空白"的起始时间（0 = 当前不空白）。 */
  private uiBlankSince = 0
  /** v2.4.4：白屏自动恢复截止时间（超过则不再自动重刷，避免长期抖动）。 */
  private uiRecoveryDeadline = 0
  /** v2.4.4：是否收到过注入脚本的"界面状态"上报（没有 ⇒ 服务里跑的是旧脚本，需重启服务）。 */
  private uiStateSeen = false
  /** v2.3.1 认证拦截引导卡（已持有 token 仍起不来 = 典型 0.1.2+ 面板不可用态时覆盖显示）。 */
  private blockedCard: HTMLElement | null = null

  /** 当前 iframe 元素（可能未渲染完成）。 */
  getFrame(): HTMLIFrameElement | null {
    return this.frame
  }

  getViewType(): string {
    return DSH_VIEW_TYPE
  }

  getDisplayText(): string {
    return 'DeepSeek Harness'
  }

  getIcon(): string {
    return 'dsh-logo'
  }

  async onOpen(): Promise<void> {
    this.fullRefreshes = 0
    this.uiBlankSince = 0
    this.uiStateSeen = false
    this.addAction('refresh-cw', t('view.action.reconnect'), () => void this.refresh())
    this.addAction('external-link', t('view.action.openBrowser'), () => this.plugin.openDshInBrowser())
    // 睡眠/失焦恢复：iframe 内嵌的 DSH GUI 自带 WebSocket 自动重连（ConnectionController 退避重连），
    // 普通切窗（visibility 短暂隐藏再恢复）时连接大概率仍存活，无需重建 iframe；
    // 仅在 iframe 已不存在（如 monitor 探测离线后已切到「睡着了」视图）时重建。
    // 睡眠唤醒后若 iframe 空白，可点标题栏「重连」按钮，或等 monitor 探活兜底。
    this.onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      if (this.frame === null) {
        void this.refresh()
        return
      }
      // 由隐藏转可见：跨域 iframe 可能没重绘 → 轻推一次（不重载，避免打断已就绪的面板）
      this.nudgeRepaint(this.frame)
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    await this.refresh()
  }

  // 新版 obsidian.d.ts（1.13.1）中 View.onClose 为 Promise<void>，须保持返回类型兼容
  onClose(): Promise<void> {
    this.stopMonitor()
    // v3.2.0：面板关闭后不再向 DSH 提供当前笔记关联（下一次打开会重新写入）
    this.plugin.stopBridgeLiveHeartbeat(true)
    this.plugin.clearActiveFileContext()
    if (this.onVisibilityChange !== null) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
      this.onVisibilityChange = null
    }
    // 视图关闭不回收进程：进程生命周期由插件 onunload 管理
    return Promise.resolve()
  }

  /** 停止运行期探活定时器与冷启动就绪检查。 */
  private stopMonitor(): void {
    if (this.monitorTimer !== null) {
      window.clearInterval(this.monitorTimer)
      this.monitorTimer = null
    }
    for (const id of this.readyTimers) window.clearTimeout(id)
    this.readyTimers = []
  }

  /**
   * v2.3.1 冷启动守卫：TCP 监听 ≠ 页面就绪（dsh 源码冷启动 20–60s），iframe 可能在服务
   * 半就绪时加载成空白。桥接握手（tapIndex 注入随 index 页一起到达）超时未就绪 → 自动重载。
   *
   * v2.4.0 加固（修「重启服务后必白屏、要手动刷新一次」）：
   * ① 认证链接（token）一变就立即用新链接重载并重置预算——冷启动时先加载的是裸地址（0.1.2+ 必 401 白屏），
   *    服务打印 token 后必须换到带 token 的嵌入地址；
   * ② 预算从"次数"（6s×5≈30s）改为**时间**（2 分钟）+ 退避：0.1.5 装了大量插件时冷启动常超过 30s，
   *    次数预算会提前放弃、只能手动刷新；
   * ③ 等待期盖一条顶部横幅（而不是让用户对着 401 白屏）；只有"已持有 token 仍起不来"（真正的认证拦截）
   *    或超时后才盖认证引导卡。
   */
  private scheduleReadyCheck(delayMs: number): void {
    const id = window.setTimeout(() => {
      this.readyTimers = this.readyTimers.filter((t) => t !== id)
      if (!this.frame) return
      // v3.2.0：桥接关闭时不等待桥接握手（页面里没有注入脚本，等下去只会误盖「不可用」卡）。
      if (!this.plugin.getBridgeStatus().enabled) {
        this.removeBlockedHint()
        this.removeWaitBanner()
        return
      }
      if (this.plugin.getBridgeStatus().ready) {
        this.removeBlockedHint()
        this.removeWaitBanner()
        return
      }
      const freshUrl = this.plugin.dshEmbedFrameUrl()
      // token 换新（冷启动打印出来 / 服务重启换了 token）：立即切到带 token 的嵌入地址并重置预算
      if (freshUrl !== this.frameUrl) {
        this.frameUrl = freshUrl
        this.autoReloads = 0
        this.readyDeadline = Date.now() + READY_BUDGET_MS
        this.frame.src = `${freshUrl}#r${String(Date.now())}`
        this.scheduleReadyCheck(3000)
        return
      }
      // 超时仍起不来：盖认证引导卡（含「在浏览器打开」），停止重试
      if (Date.now() > this.readyDeadline) {
        this.removeWaitBanner()
        void this.renderBlockedHint()
        return
      }
      // 仍在冷启动/半就绪：盖**全覆盖**等待层（挡住 0.1.2+ 裸地址的 401 文本，不再白屏），
      // 并定期重载重试（cache-bust），直到桥接就绪或超时
      this.renderWaitBanner()
      this.autoReloads += 1
      if (this.autoReloads % 3 === 0) {
        this.frame.src = `${freshUrl}#r${String(Date.now())}`
      }
      // 注：这里只做 src 重载，不整视图重渲染——白屏的整视图重刷由 `notifyUiState`（注入脚本上报正文长度）
      // 按需负责。v2.8.4 起 renderFrame 里那次"8 秒无条件重刷"已删除，两处互不叠加，不会形成刷新循环。
      const backoff = Math.min(3000 + this.autoReloads * 1500, 12000)
      this.scheduleReadyCheck(backoff)
    }, delayMs)
    this.readyTimers.push(id)
  }

  /** 冷启动等待层（全覆盖，挡住 401/空白；就绪后移除）。 */
  private renderWaitBanner(): void {
    if (this.waitCard !== null || !this.contentEl.isConnected) return
    const card = this.contentEl.createDiv({ cls: 'dsh-wait-card' })
    card.createEl('h3', { text: t('view.wait.title') })
    card.createEl('p', { text: t('view.wait.desc') })
    const retry = card.createEl('button', { text: t('view.blocked.retry') })
    retry.addEventListener('click', () => {
      this.removeWaitBanner()
      void this.refresh()
    })
    this.waitCard = card
  }

  /** 移除等待层/引导卡。 */
  private removeWaitBanner(): void {
    if (this.waitCard === null) return
    this.waitCard.remove()
    this.waitCard = null
  }

  /**
   * v2.9.7：拿不到启动令牌的引导卡（取代"永久停在服务启动中"）。
   *
   * 为什么会走到这里（2026-11-10 真机事故）：端口上的 DSH 在线且要求认证，但它的登录令牌
   * 只存在于**该进程自己的**启动输出里（内存随机生成、不落盘），插件无从取得——
   * 典型情形是实例由插件之外启动（手工 `dsh web`、旧常驻进程、桌面版）。
   * 此时面板既不能内嵌（裸地址必 401），也永远不会自己好；必须给用户可操作的出口：
   * 由插件接管（重启服务）／先在浏览器用／重试。
   */
  private renderTokenBlockedCard(): void {
    if (this.waitCard !== null || !this.contentEl.isConnected) return
    const external = this.plugin.isExternalConnection()
    const card = this.contentEl.createDiv({ cls: 'dsh-blocked-card' })
    card.createEl('h3', { text: t(external ? 'view.externalToken.title' : 'view.token.title') })
    card.createEl('p', {
      text: t(external ? 'view.externalToken.desc' : 'view.token.desc', { addr: this.plugin.dshEndpointLabel() }),
    })
    card.createEl('p', { cls: 'dsh-detail', text: t(external ? 'view.externalToken.hint' : 'view.token.hint') })
    const actions = card.createDiv({ cls: 'dsh-blocked-actions' })
    if (!external) {
      const restart = actions.createEl('button', { cls: 'mod-cta', text: t('view.token.restart') })
      restart.addEventListener('click', () => {
        void this.plugin.restartDshService()
      })
    }
    const browser = actions.createEl('button', { text: t('view.blocked.openBrowser') })
    browser.addEventListener('click', () => this.plugin.openDshInBrowser())
    const retry = actions.createEl('button', { text: t('view.blocked.retry') })
    retry.addEventListener('click', () => {
      this.removeWaitBanner()
      void this.refresh()
    })
    this.waitCard = card
  }

  /**
   * 容器尺寸由 0 变为可用后重载一次 iframe（v2.4.0）。
   * 场景：视图刚打开/叶子尚未显示时文档已加载完成，但 0 尺寸下不会绘制 →
   * 表现为「DSH 加载完成后白屏，手动刷新一次才显示」。最多等 15s，仅在尺寸就绪的瞬间重载一次。
   */
  private reloadWhenSized(frame: HTMLIFrameElement): void {
    const deadline = Date.now() + 15000
    const tick = (): void => {
      if (this.frame !== frame) return
      if (this.contentEl.clientWidth >= 2 && this.contentEl.clientHeight >= 2) {
        this.frameUrl = this.plugin.dshEmbedFrameUrl()
        frame.src = `${this.frameUrl}#r${String(Date.now())}`
        this.autoReloads = 0
        this.readyDeadline = Date.now() + READY_BUDGET_MS
        this.scheduleReadyCheck(3000)
        return
      }
      if (Date.now() > deadline) return
      window.setTimeout(tick, 300)
    }
    window.setTimeout(tick, 300)
  }

  /**
   * 跨域 iframe 重绘轻推（v2.4.0）：Electron 里嵌 cross-origin iframe 偶发"已加载但不绘制"，
   * 做一次 1px 级尺寸变化即可强制合成器重排（比整页重载温和，不会丢已就绪的面板状态）。
   * 用 CSS 类切换而非直接写 `style`（官方审核规则 obsidianmd/no-static-styles-assignment）。
   */
  private nudgeRepaint(frame: HTMLIFrameElement): void {
    try {
      frame.addClass('dsh-frame-nudge')
      window.setTimeout(() => {
        frame.removeClass('dsh-frame-nudge')
      }, 60)
    } catch {
      // 元素已销毁：忽略
    }
  }

  /** 移除认证拦截引导卡。 */
  private removeBlockedHint(): void {
    if (this.blockedCard === null) return
    this.blockedCard.remove()
    this.blockedCard = null
  }

  /**
   * v2.3.1：认证拦截引导卡——0.1.2+ 的 Strict cookie 令内嵌面板无法登录（插件端无解，已实测），
   * 与其让用户对着 401 文本发懵，盖一张引导卡：一键「在浏览器打开 DSH」（自动携带认证链接）。
   *
   * v2.9.5：追加「回退到适配版本 DSH」——DSH 升到插件尚未跟上的版本时（如 0.2.2 把 index 鉴权改走
   * Fetch API 导致内嵌 401），用户可在这一页一键装回本插件**已实测适配**的版本，不必自己去终端 `npm i -g`。
   * 目标是 `compat.fallbackTargetFor()` 算出的已测版本：高于上界→上界；已在区间内→严格更低的最高已测版本
   * （真正的回退）。这是用户主动发起的操作，确认后执行（环境类判定本身仍然不弹窗）。
   *
   * 2026-12-14：加可选 `reason`。首屏准入预检（`probeAdmission`）探到 403 时，问题根本不在认证，
   * 旧文案「浏览器会话认证未生效」会把用户引去换 token/改端口——所以 403 与 401 各用一套标题与说明，
   * 并在「DSH 高于实测上界」时补一句版本关系（回退目标就是那个上界）。
   */
  private async renderBlockedHint(reason?: 'fence' | 'auth'): Promise<void> {
    if (this.blockedCard !== null || !this.contentEl.isConnected) return
    const card = this.contentEl.createDiv({ cls: 'dsh-blocked-card' })
    // 文案一律用字面量 t('…')：i18n 单测会反向扫描 src 里所有字面量引用，拼变量就漏检
    const title = reason === 'fence'
      ? t('view.blocked.fenceTitle')
      : reason === 'auth' ? t('view.blocked.authTitle') : t('view.blocked.title')
    const desc = reason === 'fence'
      ? t('view.blocked.fenceDesc')
      : reason === 'auth' ? t('view.blocked.authDesc') : t('view.blocked.desc')
    card.createEl('h3', { text: title })
    card.createEl('p', { text: desc })
    const range = adaptedRangeLabel()
    let current = ''
    try {
      current = (await this.plugin.getDshVersionInfo()).version
    } catch {
      // 读不到版本：仍允许一键回退（对未知/开发版同样有意义）
    }
    // 目标版本由 compat 的纯函数给出（高于上界→上界；已在区间内→严格更低的最高已测版本）
    const target = fallbackTargetFor(current)
    // 异步等待期间视图可能已被重渲染/关闭：此时放弃这张卡，避免把按钮挂到脱离文档的节点上
    if (this.blockedCard !== null || !this.contentEl.isConnected) {
      card.remove()
      return
    }
    const shownCurrent = current === '' ? t('up.unknown') : current
    // 高于实测上界时先点明版本关系：403 fence 的成因就在这里，只说「回退」用户不知道为什么要退
    if (reason === 'fence' && judgeDshCompat(current) === 'untested-newer') {
      card.createEl('p', { cls: 'dsh-detail', text: t('view.blocked.newerHint', { cur: shownCurrent, range, v: target }) })
    }
    card.createEl('p', {
      cls: 'dsh-detail',
      text: t('view.blocked.fallbackHint', { cur: shownCurrent, v: target, range }),
    })
    const actions = card.createDiv({ cls: 'dsh-blocked-actions' })
    const browser = actions.createEl('button', { cls: 'mod-cta', text: t('view.blocked.openBrowser') })
    browser.addEventListener('click', () => this.plugin.openDshInBrowser())
    const fallback = actions.createEl('button', { text: t('view.blocked.fallback', { v: target }) })
    fallback.addEventListener('click', () => void this.plugin.fallbackToAdaptedDsh())
    const retry = actions.createEl('button', { text: t('view.blocked.retry') })
    retry.addEventListener('click', () => {
      this.removeBlockedHint()
      void this.refresh()
    })
    this.blockedCard = card
  }

  /**
   * 启动运行期探活：面板在线时周期性 TCP 探测。
   * 服务中途崩溃/断开 → 切到「睡着了」视图；定时器保持运行，
   * 服务恢复在线后自动重渲染 iframe（无需手动点「唤醒干活」）。
   */
  private startMonitor(): void {
    this.stopMonitor()
    this.monitorTimer = window.setInterval(() => {
      void this.plugin.service.probe().then((online) => {
        if (online) {
          // 服务已恢复：若当前未显示 iframe（沉睡/空白/加载中），自动刷新回在线视图
          if (this.frame === null) void this.refresh()
          return
        }
        // 服务离线：仅当面板仍显示 iframe 时才切换（避免重复清空已沉睡视图）
        if (this.frame !== null) {
          this.renderAsleep(t('view.monitor.disconnected', { msg: this.plugin.service.describeOffline() }))
        }
      })
    }, MONITOR_INTERVAL_MS)
  }

  async refresh(): Promise<void> {
    // v2.8.4 并发守卫：`refresh()` 是异步的（探活/等 token/等尺寸），入口就把 `this.frame` 置空，
    // 于是运行期探活回调里那句 `if (this.frame === null) void this.refresh()` 会在同一轮里再排一个 refresh，
    // 两条链各自渲染一次——真机诊断日志的实锤：`15:31:23.399 renderFrame` 与 `15:31:23.411 renderFrame`
    // 相隔 12ms 连打两次。这里改为"正在刷就打标，刷完补一次"，任何时刻最多只有一条渲染链在跑。
    if (this.refreshing) {
      this.refreshQueued = true
      return
    }
    this.refreshing = true
    try {
      await this.doRefresh()
    } finally {
      this.refreshing = false
      if (this.refreshQueued) {
        this.refreshQueued = false
        void this.refresh()
      }
    }
  }

  /** refresh 的实际流程（只由带并发守卫的 `refresh()` 调用）。 */
  private async doRefresh(): Promise<void> {
    this.stopMonitor()
    this.autoReloads = 0
    this.frame = null
    this.contentEl.empty()
    // 清空后旧卡片的 DOM 已不存在，引用必须一并复位：否则下一轮「已有一张卡」的守卫
    // （renderBlockedHint / renderWaitBanner 开头那句）会把新卡直接挡掉——首屏准入预检
    // 连刷两轮时表现为一直转圈、再也出不来卡片（2026-12-14）。
    this.blockedCard = null
    this.waitCard = null
    this.renderLoading()
    // 用户显式结束 DSH 后保持停止：不探测/不自动拉起，直接显示「已手动结束」视图
    // （点「唤醒干活」→ main.resumeDshService 清除标记后才按 autoStart 重新启动）。
    if (this.plugin.isDshSuspended()) {
      if (!this.plugin.isDshInstalled()) this.renderInstallPrompt()
      else this.renderAsleep('', true)
      return
    }
    const state = await this.plugin.service.ensureOnline()
    if (state.kind === 'online') {
      // v2.4.0：在线 ≠ 面板可嵌入。0.1.2+ 需要启动认证链接（token）才能内嵌——
      // 拿不到就先**只保留插件自己的 loading 界面**（不渲染 iframe，避免白屏/401 文本）。
      // v2.4.4（真机日志实锤的两条）：① 探测三态，'unknown'（服务刚重启时 GET 会失败）也按需等待，
      // 绝不再因"探测失败"就当无需认证；② 需要认证而地址仍无 token 时**直接不渲染**（裸地址必 401 白屏）。
      const probe = await this.plugin.service.panelNeedsAuth()
      // v3.4.0：外部实例且没有 token 时不等 120 秒——直接进入可操作的引导卡。
      if (probe !== 'open' && !(this.plugin.isExternalConnection() && !this.plugin.dshEmbedFrameUrl().includes('token='))) {
        await this.waitEmbedReady()
      }
      if (!this.plugin.dshEmbedFrameUrl().includes('token=')) {
        // v2.9.7：先试上一份日志的 token（若当前服务仍接受它）——拉起失败把日志写成错误文本时，
        // 在跑的那个进程的 token 往往只在留档里。
        const resolved = await this.plugin.service.resolveLaunchUrl()
        if (!resolved.includes('token=')) {
          const again = await this.plugin.service.panelNeedsAuth()
          if (again === 'auth') {
            diagLog(this.diagDirs(), 'skip render: service needs auth but no launch token (not launched by plugin?)')
            this.renderTokenBlockedCard()
            return
          }
        }
      }
      // v2.4.4：容器还是 0×0 时渲染会让 SPA 在 0 视口里启动（DOM 有内容但不绘制 → 白屏，日志实测 size=0x0）
      await this.waitForSize()
      // 首屏准入预检（2026-12-14）：渲染前先用与 iframe 完全相同的跨站请求头问一次服务端。
      // 拿到 403（准入层 fence）或 401 就**不渲染 iframe**，直接盖引导卡——否则用户看到的是一张
      // 403/401 白页，要等 READY_BUDGET_MS（120 秒）超时才出现出口。'ok'/'unknown' 一律照常渲染：
      // 探测失败不能阻断正常启动。
      const admission = await this.probeAdmission()
      if (admission === 'fence' || admission === 'auth') {
        await this.renderBlockedHint(admission)
        return
      }
      this.renderFrame()
      return
    }
    if (!this.plugin.isDshInstalled()) {
      this.renderInstallPrompt()
      return
    }
    this.renderAsleep(state.kind === 'failed' ? state.message : '')
    // 离线视图也保持探活：服务恢复在线后自动回到 iframe 视图
    this.startMonitor()
  }

  /**
   * 等待可嵌入条件（v2.4.0）：0.1.2+ 必须等启动 token 打印出来（冷启动 20–60s）。
   * 期间界面停留在插件的 loading 态；超时后照常渲染（由冷启动守卫继续兜底）。
   */
  private async waitEmbedReady(): Promise<void> {
    const deadline = Date.now() + EMBED_WAIT_MS
    while (Date.now() < deadline) {
      if (!this.contentEl.isConnected) return
      if (this.plugin.dshEmbedFrameUrl().includes('token=')) {
        // v2.4.4：token 打印出来 ≠ 前端资源已可服务——立刻加载 iframe 会拿到未预热的白页。
        // 这里多等 1.5s 让 HTTP 层就绪（真机日志实测：立刻加载会得到空白页，随后由白屏探测才刷回来）。
        await new Promise((resolve) => window.setTimeout(resolve, 1500))
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 800))
    }
  }

  /**
   * 等待容器具备非 0 尺寸（v2.4.4）：真机日志显示首帧曾以 `size=0x0` 创建 iframe，
   * SPA 在 0 视口里启动后即便 DOM 有内容也不绘制（白屏、手动刷新才好）。最多等 5s，超时照常渲染。
   */
  private async waitForSize(): Promise<void> {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (!this.contentEl.isConnected) return
      if (this.contentEl.clientWidth >= 2 && this.contentEl.clientHeight >= 2) return
      await new Promise((resolve) => window.setTimeout(resolve, 150))
    }
  }

  /**
   * 首屏准入预检（2026-12-14）：用与 iframe 相同的跨站请求头，先向服务端要一次准入答案。
   *
   * launchUrl 优先取 `resolveLaunchUrl()`（当前日志/留档里仍被服务接受的那个 token 链接），取不到再退
   * `dshEmbedFrameUrl()`（iframe 真正要打开的地址，已带 ob=1），两者都拿不到才用 null（请求 `/`）。
   * 无论结果如何都记一行诊断——面板白屏类问题事后只能靠日志复盘「到底是 fence、auth，还是根本没探成」。
   */
  private async probeAdmission(): Promise<EmbedAdmission> {
    let launchUrl: string | null = null
    try {
      const resolved = await this.plugin.service.resolveLaunchUrl()
      if (resolved !== '') launchUrl = resolved
    } catch {
      launchUrl = null
    }
    if (launchUrl === null) {
      try {
        const frameUrl = this.plugin.dshEmbedFrameUrl()
        if (frameUrl !== '') launchUrl = frameUrl
      } catch {
        launchUrl = null
      }
    }
    const admission = await probeEmbedAdmission(this.plugin.service.endpoint, launchUrl)
    // 版本与适配等级跟判定同批落日志：DSH 高于实测上界（untested-newer）正是 403 fence 最常见的成因
    let version = '?'
    try {
      const info = await this.plugin.getDshVersionInfo()
      if (info.version !== '' && info.version !== t('up.unknown')) version = info.version
    } catch {
      version = '?'
    }
    diagLog(this.diagDirs(), `preflight admission=${admission} version=${version} level=${judgeDshCompat(version)}`)
    return admission
  }

  private renderLoading(): void {
    this.contentEl.addClass('dsh-view')
    const box = this.contentEl.createDiv({ cls: 'dsh-status' })
    box.createDiv({ cls: 'dsh-spinner' })
    box.createEl('p', { text: t('view.loading.title') })
    box.createEl('p', { cls: 'dsh-detail', text: t('view.loading.detail') })
  }

  private renderFrame(): void {
    this.contentEl.empty()
    // 引导卡/等待横幅随 contentEl 一起被清空：复位引用，允许下一轮需要时重新渲染
    this.blockedCard = null
    this.waitCard = null
    this.contentEl.addClass('dsh-view')
    const zoom = this.plugin.settings.zoom
    // 底部视觉垫高（px，设置项 0–30，默认 20）：避免 DSH 界面底部内容（统计行）被 Obsidian 状态栏遮挡。
    // 容器按 1/zoom 反算布局尺寸后 scale(zoom)，视觉高度 = 100% - pad，底部留出空隙。
    const bottomPadPx = this.plugin.settings.bottomPadPx
    const wrapper = this.contentEl.createDiv({ cls: 'dsh-zoom' })
    wrapper.style.width = `calc(100% / ${zoom})`
    wrapper.style.height = `calc(100% / ${zoom} - ${bottomPadPx / zoom}px)`
    wrapper.style.transform = `scale(${zoom})`
    const frame = wrapper.createEl('iframe', { cls: 'dsh-frame' })
    this.frameUrl = this.plugin.dshEmbedFrameUrl()
    frame.src = this.frameUrl
    // 诊断：记录每次渲染的关键事实（token 尾巴 / 容器尺寸 / 是否带 ob=1），用于定位真机白屏
    diagLog(
      this.diagDirs(),
      `renderFrame endpoint=${this.plugin.dshEndpointLabel()} token=…${this.frameUrl.slice(-8)} ob=${String(this.frameUrl.includes('ob=1'))} size=${String(this.contentEl.clientWidth)}x${String(this.contentEl.clientHeight)} fullRefreshes=${String(this.fullRefreshes)}`,
    )
    frame.setAttribute('allow', 'clipboard-read; clipboard-write')
    this.frame = frame
    // v2.4.0 白屏修复（「首次打开、DSH 加载完成后白屏，手动刷新才好」）：
    // 视图刚开时容器常常还是 0 尺寸/未布局，此时文档虽加载完成也不会绘制；
    // 另在 Electron 里跨域 iframe 偶发不重绘。两者都用"尺寸就绪后重载一次 + 加载后轻推重绘"兜住。
    const zeroSized = this.contentEl.clientWidth < 2 || this.contentEl.clientHeight < 2
    let nudged = false
    frame.addEventListener('load', () => {
      if (nudged) return
      nudged = true
      window.setTimeout(() => {
        if (this.frame !== frame || this.plugin.getBridgeStatus().ready) return
        this.nudgeRepaint(frame)
      }, 400)
    })
    if (zeroSized) this.reloadWhenSized(frame)
    // 运行期探活：服务中途崩溃时自动切到错误视图
    this.startMonitor()
    // v2.3.1/v2.4.0：冷启动守卫——6s 后检查桥接握手；按时间预算持续等待（不再按次数提前放弃），
    // token 变化立即换链接，等待期用顶部横幅代替白屏
    this.autoReloads = 0
    this.readyDeadline = Date.now() + READY_BUDGET_MS
    if (this.plugin.getBridgeStatus().enabled) this.scheduleReadyCheck(6000)
    else {
      this.removeBlockedHint()
      this.removeWaitBanner()
    }
    // v2.4.4：白屏自动恢复。判据=注入脚本上报的"界面正文长度"（见 notifyUiState），
    // 只在真的空白时重刷；v2.8.4 起**不再有**"打开 8 秒后无条件重刷一次"的兜底（理由见文件顶部注释）。
    this.uiBlankSince = 0
    this.uiRecoveryDeadline = Date.now() + UI_RECOVERY_MS
    // v2.4.4：先做**免重载**的重绘轻推（不闪 loading、不丢状态）——若是绘制问题，这一步就够了。
    for (const delay of REPAINT_NUDGE_DELAYS) {
      window.setTimeout(() => {
        if (this.frame !== frame) return
        this.nudgeRepaint(frame)
      }, delay)
    }
    // v2.4.4：旧注入脚本自检——桥接已握手但一直没上报"界面状态" ⇒ 服务进程里仍是旧脚本
    //（新脚本要重启 DSH 服务才会被加载），此时白屏自动恢复没有探测能力，必须明确告知用户。
    if (this.plugin.getBridgeStatus().enabled) {
      window.setTimeout(() => {
        if (this.frame !== frame || this.uiStateSeen) return
        if (!this.plugin.getBridgeStatus().ready) return
        new Notice(t('notice.bridgeScriptStale'), 12000)
      }, 10000)
    }
  }

  /**
   * v2.4.4：注入脚本上报的界面正文长度 → 判定"白屏"并自动整视图重渲染。
   * 为什么用功能探测而非定时：用户实测白屏在打开面板后 4–5s 出现（DSH 自己的重连界面转白），
   * 而修好它的操作（设置里「重连」= `refreshView()` → `view.refresh()`）与定时刷新同路径，
   * 差别只在"刷的时机"——定时容易扑空，探测则只在真的空白时刷，并可在窗口内一直重试。
   * 判定：连续 ≥3s 正文长度 <20 视为白屏；窗口 `UI_RECOVERY_MS` 内最多重刷 4 次。
   */
  notifyUiState(len: number, api?: number): void {
    this.uiStateSeen = true
    // v2.8.7：周期采样走**心跳通道**（dsh-panel-heart.log），不再挤占事件日志的 64KB 窗口；
    // 判定用的 auto-recovery / renderFrame 等低频事件仍留在事件通道（见本文件其它 diagLog）。
    diagBeat(
      this.diagDirs(),
      `ui-state len=${String(len)} api=${String(api)} blankMs=${this.uiBlankSince === 0 ? '0' : String(Date.now() - this.uiBlankSince)} fullRefreshes=${String(this.fullRefreshes)}`,
    )
    if (!this.contentEl.isConnected) return
    if (Date.now() > this.uiRecoveryDeadline) return
    if (len >= 20) {
      this.uiBlankSince = 0
      return
    }
    if (this.uiBlankSince === 0) {
      this.uiBlankSince = Date.now()
      return
    }
    if (Date.now() - this.uiBlankSince < 3000) return
    if (this.fullRefreshes >= 4) return
    this.uiBlankSince = 0
    this.fullRefreshes += 1
    diagLog(this.diagDirs(), `auto-recovery refresh #${String(this.fullRefreshes)} (blank ≥3s)`)
    void this.refresh()
  }

  /** 诊断日志候选目录（vault 推算 → manifest.dir → 临时目录）。 */
  private diagDirs(): string[] {
    const adapter = this.app.vault.adapter as unknown as { basePath?: string }
    return diagDirCandidates(adapter.basePath, this.app.vault.configDir, this.plugin.manifest.id, this.plugin.manifest.dir)
  }

  /** 未安装 DSH 时的一键安装引导（含依赖检测与一键安装）。 */
  private renderInstallPrompt(): void {
    this.contentEl.empty()
    this.contentEl.addClass('dsh-view')
    const box = this.contentEl.createDiv({ cls: 'dsh-status' })
    box.createEl('h3', { text: t('view.install.title') })
    box.createEl('p', { text: t('view.install.desc') })

    const deps = checkDeps()
    const depBox = box.createDiv({ cls: 'dsh-dep' })
    const mark = (ok: boolean): string => (ok ? t('view.install.mark.ok') : t('view.install.mark.missing'))
    depBox.createEl('p', { text: `git：${mark(deps.git)}` })
    depBox.createEl('p', { text: `Node.js：${mark(deps.node)}` })
    depBox.createEl('p', { text: `pnpm：${mark(deps.pnpm)}` })

    const btn = box.createEl('button', { cls: 'dsh-cta', text: t('view.install.btn') })
    // 安装进度经 InstallProgressModal 弹窗展示（步骤打勾 + 进度条），引导页不再内嵌进度条
    btn.addEventListener('click', () => void this.installAndRefresh(btn))

    if (!deps.git || !deps.node || !deps.pnpm) {
      box.createEl('p', { cls: 'dsh-detail', text: t('view.install.depsHint') })
      const miss = box.createDiv({ cls: 'dsh-actions' })
      if (!deps.git) {
        const b = miss.createEl('button', { text: t('view.install.git') })
        b.addEventListener('click', () => void this.installDep('git', b))
      }
      if (!deps.node) {
        const b = miss.createEl('button', { text: t('view.install.node') })
        b.addEventListener('click', () => void this.installDep('node', b))
      }
      if (!deps.pnpm) {
        const b = miss.createEl('button', { text: t('view.install.pnpm') })
        b.addEventListener('click', () => void this.installDep('pnpm', b))
      }
    }
  }

  /** 一键安装缺失依赖并刷新依赖状态。 */
  private async installDep(dep: 'git' | 'node' | 'pnpm', btn: HTMLElement): Promise<void> {
    btn.setAttribute('disabled', '')
    const orig = btn.textContent ?? ''
    btn.textContent = t('view.install.installing')
    const r = await installDependency(dep)
    btn.removeAttribute('disabled')
    btn.textContent = orig
    if (r.ok) {
      new Notice(t('view.install.done'), 8000)
      this.renderInstallPrompt()
    } else {
      new Notice(r.message, 10000)
    }
  }

  /** DSH 睡着了（等待重连/已手动结束）界面：插件名 + 状态说明 + 小提示 + 三按钮（唤醒干活 / 问问AI / 更多设置）。 */
  private renderAsleep(message: string, suspended = false): void {
    this.contentEl.empty()
    this.contentEl.addClass('dsh-view')
    // 注意：Obsidian 的 removeClass/addClass 返回 void，不能链式调用（曾因此抛 TypeError 导致本视图空白）
    this.contentEl.removeClass('dsh-lang-zh')
    this.contentEl.removeClass('dsh-lang-en')
    this.contentEl.addClass('dsh-lang-' + getLocale())
    this.frame = null
    const box = this.contentEl.createDiv({ cls: 'dsh-status' })
    // 内容主体：垂直居中在页面视线中间
    const main = box.createDiv({ cls: 'dsh-asleep-main' })
    // 状态指示点：accent 呼吸（服务离线，等待唤醒）
    main.createDiv({ cls: 'dsh-asleep-dot' })
    main.createEl('h2', { cls: 'dsh-asleep-name', text: t('view.asleep.name') })
    const external = this.plugin.isExternalConnection()
    main.createEl('p', {
      cls: 'dsh-asleep-status',
      text: t(external ? 'view.asleep.externalStatus' : suspended ? 'view.asleep.suspended' : 'view.asleep.status'),
    })
    if (message !== '' && !suspended) {
      main.createEl('p', { cls: 'dsh-asleep-reason', text: t('view.asleep.reason', { msg: humanize(message) }) })
    }

    // 主操作：托管模式唤醒实例；外部 DSH 模式只重新探测，不启动任何进程。
    const primary = main.createDiv({ cls: 'dsh-actions dsh-asleep-primary' })
    if (external) {
      const retry = primary.createEl('button', { cls: 'dsh-cta', text: t('view.asleep.externalRetry') })
      retry.addEventListener('click', () => void this.refresh())
    } else {
      const wake = primary.createEl('button', { cls: 'dsh-cta', text: t('view.asleep.wake') })
      wake.addEventListener('click', () => void this.plugin.resumeDshService())
    }

    // 次要操作：问问AI / 更多设置
    const secondary = main.createDiv({ cls: 'dsh-actions dsh-asleep-secondary' })
    const askAi = secondary.createEl('button', { text: t('view.asleep.askAi') })
    askAi.addEventListener('click', () => void this.askAiAboutError(message, ''))
    const more = secondary.createEl('button', { text: t('view.asleep.more') })
    more.addEventListener('click', () => {
      const settingApi = (this.app as unknown as {
        setting: { open: () => void; openTabById: (id: string) => void }
      }).setting
      settingApi.open()
      settingApi.openTabById('dsh-harness')
    })

    // 小提示（放最下，贴底）
    box.createEl('p', {
      cls: 'dsh-detail dsh-asleep-hint',
      text: t(external ? 'view.asleep.externalHint' : 'view.asleep.hint'),
    })
  }
  private async askAiAboutError(message: string, cmdText: string): Promise<void> {
    const diag =
      t('diag.header') + '\n' +
      t('diag.error') + (message || humanize(message)) + '\n' +
      t('diag.hint') + humanize(message) + '\n' +
      t('diag.endpoint') + this.plugin.dshEndpointLabel() + '\n' +
      t('diag.cwd') + (this.plugin.settings.startupCwd || '—') + '\n' +
      t('diag.command') + (cmdText.trim() !== '' ? cmdText : '—')
    // 网页版不支持 URL 预填：复制诊断 + 打开站点手动粘贴（Ctrl+V）
    await copyText(diag, t('notice.askAiCopied'))
    this.plugin.openInBrowser('https://chat.deepseek.com/')
  }

  /** 一键安装：先询问安装路径（用户意向），确认后执行并刷新视图；进度经 InstallProgressModal 弹窗展示。 */
  private async installAndRefresh(btn: HTMLElement): Promise<void> {
    btn.setAttribute('disabled', '')
    btn.textContent = t('view.install.preparing')
    if (!(await this.plugin.confirmGlobalInstall())) {
      btn.removeAttribute('disabled')
      btn.textContent = t('view.install.btn')
      return
    }
    const modal = new InstallProgressModal(this.app)
    modal.open()
    const report = (step: string, percent?: number): void => {
      modal.update(percent ?? 0, step)
    }
    void this.plugin.installWithPathPrompt(report).then((result) => {
      btn.removeAttribute('disabled')
      if (result.status === 'installed') {
        modal.done()
        window.setTimeout(() => modal.close(), 3000)
        btn.textContent = t('view.install.starting')
        void this.refresh()
      } else if (result.status === 'reused') {
        modal.close()
        btn.textContent = t('view.install.btn')
        void this.refresh()
      } else if (result.status === 'cancelled') {
        modal.close()
        btn.textContent = t('view.install.btn')
      } else {
        modal.fail(result.message)
        btn.textContent = t('view.install.btn')
      }
    }).catch((err: unknown) => {
      btn.removeAttribute('disabled')
      btn.textContent = t('view.install.btn')
      modal.fail(err instanceof Error ? err.message : String(err))
    })
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Obsidian-API exemption for non-type-aware review scans */
