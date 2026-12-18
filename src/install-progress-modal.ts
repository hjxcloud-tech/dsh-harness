/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Obsidian APIs are fully typed by the local tsconfig; the review scanner runs without full type resolution and flags them as any. */
import { App, Modal } from 'obsidian'
import { checkDeps } from './installer'
import { t } from './i18n'

/**
 * 「一键配置 DSH」安装进度弹窗。
 *
 * 展示 7 个步骤（git / Node.js / pnpm / 克隆仓库 / 安装依赖 / 构建 / 全局 CLI）：
 * - 打开时用 checkDeps() 预检依赖，已具备的步骤直接打勾 ✓；
 * - 安装过程中由 installDsh 的 onStep(step, percent) 驱动：按 percent 区间定位当前阶段，
 *   进行中的步骤显示 spinner，完成后打勾 ✓，失败打叉 ✗；
 * - 顶部进度条实时反映整体进度（0–100）。
 */
export class InstallProgressModal extends Modal {
  private readonly rows = new Map<string, { row: HTMLElement; mark: HTMLElement }>()
  private bar!: HTMLElement
  private pctText!: HTMLElement
  private elapsedEl!: HTMLElement
  private currentEl!: HTMLElement
  private failEl!: HTMLElement
  private hintEl!: HTMLElement
  private lastPercent = -1
  private finished = false
  private startedAt = 0
  private tickId: number | null = null

  constructor(
    app: App,
    private readonly opts: {
      /** 自定义阶段列表（如卸载重装）；缺省为一次安装的 7 步。 */
      steps?: Array<[string, string]>
      /** reinstall：按重装阶段文案/百分比映射，而不是安装阶段。 */
      mode?: 'install' | 'reinstall'
    } = {},
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.empty()
    contentEl.addClass('dsh-install-modal')

    contentEl.createEl('h3', { text: t('modal.installProgressTitle') })
    contentEl.createEl('p', { cls: 'dsh-detail', text: t('modal.installProgressDesc') })
    this.currentEl = contentEl.createDiv({ cls: 'dsh-progress-current', text: t('modal.installProgressIdle') })

    // 步骤清单（顺序与 installDsh 阶段一致）
    const order: Array<[string, string]> = this.opts.steps ?? [
      ['git', t('install.step.git')],
      ['node', t('install.step.node')],
      ['pnpm', t('install.step.pnpm')],
      ['clone', t('install.step.clone')],
      ['deps', t('install.step.deps')],
      ['build', t('install.step.build')],
      ['cli', t('install.step.cli')],
    ]
    const list = contentEl.createDiv({ cls: 'dsh-install-steps' })
    for (const [key, label] of order) {
      const row = list.createDiv({ cls: 'dsh-install-step' })
      const mark = row.createSpan({ cls: 'dsh-install-mark', text: '○' })
      row.createSpan({ cls: 'dsh-install-label', text: label })
      this.rows.set(key, { row, mark })
    }

    // 进度条
    const barBox = contentEl.createDiv({ cls: 'dsh-progress' })
    this.bar = barBox.createDiv({ cls: 'dsh-progress-bar' })
    const meta = contentEl.createDiv({ cls: 'dsh-progress-meta' })
    this.pctText = meta.createSpan({ cls: 'dsh-progress-text', text: '0%' })
    this.elapsedEl = meta.createSpan({ cls: 'dsh-progress-elapsed', text: t('modal.elapsed', { sec: '0' }) })
    this.hintEl = contentEl.createEl('p', { cls: 'dsh-modal-hint', text: t('modal.installProgressHint') })
    this.failEl = contentEl.createEl('p', { cls: 'dsh-modal-fail', text: '' })
    this.failEl.hide()
    this.startedAt = Date.now()
    this.tick()

    // 打开即预检依赖：已具备的步骤直接打勾 ✓
    const deps = checkDeps()
    this.markDone('git', deps.git)
    this.markDone('node', deps.node)
    this.markDone('pnpm', deps.pnpm)
  }

  onClose(): void {
    this.stopTick()
    this.contentEl.empty()
  }

  /** 每秒刷新「已用时」；关闭窗口或完成时停止（后台安装本身不受影响）。 */
  private tick(): void {
    if (this.elapsedEl === undefined) return
    const sec = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000))
    this.elapsedEl.textContent = t('modal.elapsed', { sec: String(sec) })
    this.tickId = window.setTimeout(() => this.tick(), 1000)
  }

  private stopTick(): void {
    if (this.tickId !== null) {
      window.clearTimeout(this.tickId)
      this.tickId = null
    }
  }

  /** 安装进度回调（installDsh onStep 的包装）：按 percent 定位阶段并更新。 */
  update(percent: number, stepText: string): void {
    if (this.finished) return
    const pct = Math.max(0, Math.min(100, Math.round(percent ?? 0)))
    if (stepText !== '') this.currentEl.textContent = stepText
    if (pct !== this.lastPercent) {
      this.lastPercent = pct
      // 商店审核规则禁静态 style 赋值：进度条宽度用 setCssProps（Obsidian 官方 API）
      this.bar.setCssProps({ width: `${pct}%` })
      this.pctText.textContent = `${pct}%`
    }
    // 优先按步骤文案定位（重装/安装的百分比映射不同）；文案缺失时再退回 percent 区间。
    if (pct >= 100) {
      this.done()
    } else if (this.opts.mode === 'reinstall') {
      if (!this.activateByReinstallText(stepText)) {
        if (pct < 20) this.activate('backup')
        else if (pct < 35) this.activate('wipe')
        else if (pct < 45) this.activate('cli')
        else if (pct < 90) this.activate('install')
        else this.activate('verify')
      }
    } else if (!this.activateByStepText(stepText)) {
      if (pct > 0 && pct < 30) {
      this.activateByDepName(stepText) // 依赖阶段：8/16/24 → git/node/pnpm（按文本里的依赖名）
      } else if (pct >= 30 && pct < 65) {
        this.activate('clone')
      } else if (pct >= 65 && pct < 75) {
        this.activate('deps')
      } else if (pct >= 75 && pct < 92) {
        this.activate('build')
      } else if (pct >= 92) {
        this.activate('cli')
      }
    }
  }

  /** 全部完成：剩余步骤打勾。 */
  done(): void {
    this.finished = true
    this.stopTick()
    if (this.currentEl !== undefined) this.currentEl.textContent = t('modal.installProgressDone')
    if (this.hintEl !== undefined) this.hintEl.textContent = t('modal.installProgressDoneHint')
    for (const key of this.rows.keys()) this.markDone(key, true)
    this.bar.setCssProps({ width: '100%' })
    this.pctText.textContent = '100%'
  }

  /** 失败：当前阶段打叉（未开始步骤保持 ○，用户可重试）；可选传入失败原因。 */
  fail(reason?: string): void {
    this.finished = true
    this.stopTick()
    if (this.currentEl !== undefined) this.currentEl.textContent = t('modal.installProgressFailedTitle')
    let marked = false
    for (const { mark, row } of this.rows.values()) {
      if (mark.textContent === '●') {
        mark.textContent = '✗'
        mark.addClass('dsh-install-mark-fail')
        row.addClass('dsh-install-step-fail')
        marked = true
      }
    }
    if (!marked) {
      for (const { mark, row } of this.rows.values()) {
        if (mark.textContent === '○') {
          mark.textContent = '✗'
          mark.addClass('dsh-install-mark-fail')
          row.addClass('dsh-install-step-fail')
          break
        }
      }
    }
    if (this.failEl !== undefined) {
      this.failEl.setText(reason !== undefined && reason !== '' ? reason : t('modal.installProgressFail'))
      this.failEl.show()
    }
    if (this.hintEl !== undefined) this.hintEl.textContent = t('modal.installProgressFailHint')
  }

  private markDone(key: string, ok: boolean): void {
    const entry = this.rows.get(key)
    if (!entry) return
    entry.mark.textContent = ok ? '✓' : '○'
    entry.row.addClass(ok ? 'dsh-install-step-done' : '')
    if (ok) entry.mark.addClass('dsh-install-mark-ok')
  }

  private activate(key: string): void {
    for (const [k, { mark, row }] of this.rows) {
      if (k === key) {
        mark.textContent = '●'
        mark.addClass('dsh-install-mark-active')
        row.addClass('dsh-install-step-active')
      } else if (mark.textContent === '●') {
        // 前一个进行中的步骤在此阶段切换时视为完成
        mark.textContent = '✓'
        mark.removeClass('dsh-install-mark-active')
        mark.addClass('dsh-install-mark-ok')
        row.addClass('dsh-install-step-done')
        row.removeClass('dsh-install-step-active')
      }
    }
  }

  /** 依赖阶段：install.autoDep 的 step 文本含依赖名（git/node/pnpm）。 */
  private activateByDepName(stepText: string): void {
    const lower = stepText.toLowerCase()
    if (lower.includes('git')) this.activate('git')
    else if (lower.includes('node')) this.activate('node')
    else if (lower.includes('pnpm')) this.activate('pnpm')
  }

  /** 按 onStep 文案识别阶段（安装/重装/更新三套百分比映射不同，文案更可靠）。 */
  private activateByStepText(stepText: string): boolean {
    const s = String(stepText ?? '').toLowerCase()
    if (s === '') return false
    if (/node(\.js)?|nodejs|便携\s*node|portable\s*node/.test(s)) { this.activate('node'); return true }
    if (/\bgit\b/.test(s)) { this.activate('git'); return true }
    if (/\bpnpm\b/.test(s)) { this.activate('pnpm'); return true }
    if (/全局\s*cli|global\s*cli|\bcli\b|命令行/.test(s)) { this.activate('cli'); return true }
    if (/构建|\bbuild\b/.test(s)) { this.activate('build'); return true }
    if (/依赖|dependenc/.test(s)) { this.activate('deps'); return true }
    if (/克隆|clone|下载|download|镜像|mirror/.test(s)) { this.activate('clone'); return true }
    return false
  }

  /** 卸载重装阶段映射：只识别外层阶段文案；内层安装步骤（Node/依赖/构建/CLI）统一归入「重新安装」。 */
  private activateByReinstallText(stepText: string): boolean {
    const s = String(stepText ?? '').toLowerCase()
    if (s === '') return false
    if (/恢复|校验|verify|restore|boot/.test(s)) { this.activate('verify'); return true }
    if (/全量备份|backing up|^备份/.test(s)) { this.activate('backup'); return true }
    if (/卸载.*(文件|插件)|wipe|清理|uninstalling dsh files|files.*plugin|plugin registrations/.test(s)) { this.activate('wipe'); return true }
    if (/卸载全局|uninstall.*global/.test(s)) { this.activate('cli'); return true }
    if (/重新下载|重新安装|re-download|reinstall/.test(s)) { this.activate('install'); return true }
    return false
  }
}

/**
 * DSH 更新执行中的状态弹窗：转圈 + 阶段文本；失败时显示错误（保持打开），成功由调用方关闭。
 */
export class UpdatingModal extends Modal {
  private statusEl!: HTMLElement
  /** 阶段文本（不含计时）；计时每秒追加在它后面。 */
  private baseText = ''
  private startedAt = 0
  private tickId: number | null = null

  constructor(app: App) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.empty()
    contentEl.addClass('dsh-install-modal')
    contentEl.createEl('h3', { text: t('up.cliUpdatingTitle') })
    const box = contentEl.createDiv({ cls: 'dsh-updating' })
    box.createDiv({ cls: 'dsh-spinner' })
    this.baseText = t('up.cliUpdating')
    this.statusEl = box.createEl('p', { cls: 'dsh-detail', text: this.baseText })
    // v3.0.1：显示已用时——安装本身要写约 1 GB / 9 万文件（实测 8–12 分钟），
    // 没有计时用户会以为卡死；也让「慢」有可核对的事实依据。
    this.startedAt = Date.now()
    this.renderTick()
  }

  /** 每秒把「已用时 Ns」追加到当前阶段文本后。 */
  private renderTick(): void {
    if (this.statusEl === undefined) return
    const sec = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000))
    this.statusEl.textContent = `${this.baseText} · ${t('up.cliElapsed', { sec: String(sec) })}`
    this.tickId = window.setTimeout(() => {
      this.renderTick()
    }, 1000)
  }

  private stopTick(): void {
    if (this.tickId !== null) {
      window.clearTimeout(this.tickId)
      this.tickId = null
    }
  }

  /** 更新阶段文本（如：已停止服务 / 正在重启服务…）。 */
  setStatus(text: string): void {
    this.baseText = text
    this.statusEl.textContent = text
  }

  /** 失败：显示错误并停止转圈。 */
  fail(err: string): void {
    this.stopTick()
    this.statusEl.textContent = t('up.cliFail', { err })
    const spinner = this.statusEl.parentElement?.querySelector('.dsh-spinner')
    spinner?.addClass('dsh-spinner-fail')
  }

  onClose(): void {
    this.stopTick()
    this.contentEl.empty()
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Obsidian-API exemption for non-type-aware review scans */
