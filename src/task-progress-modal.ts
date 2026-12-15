/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Obsidian APIs are fully typed by the local tsconfig; the review scanner runs without full type resolution and flags them as any. */
import { App, Modal } from 'obsidian'
import { t } from './i18n'

/**
 * 通用任务进度弹窗（v3.2.0）：用于「下载适配 Node」与「一键备份与修复」等需要等待的操作。
 * 显示标题、说明、当前状态、进度、已用时与「关闭窗口不会中断任务」提示；具体阶段文案由调用方传入（已 i18n）。
 * 弹窗可关闭，但关闭只隐藏界面，后台任务继续，结果会在完成后另行弹出。
 */
export class TaskProgressModal extends Modal {
  private bar: HTMLElement | null = null
  private statusEl: HTMLElement | null = null
  private pctEl: HTMLElement | null = null
  private elapsedEl: HTMLElement | null = null
  private hintEl: HTMLElement | null = null
  private lastPercent = -1
  private finished = false
  private startedAt = 0
  private tickId: number | null = null

  constructor(
    app: App,
    private readonly opts: {
      title: string
      description?: string
      initialStatus?: string
      /** 底部提示（关闭窗口/保持 Obsidian 打开等）；缺省为通用提示。 */
      hint?: string
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.empty()
    contentEl.addClass('dsh-install-modal')
    contentEl.createEl('h3', { text: this.opts.title })
    if (this.opts.description !== undefined && this.opts.description !== '') {
      contentEl.createEl('p', { cls: 'dsh-detail', text: this.opts.description })
    }
    const box = contentEl.createDiv({ cls: 'dsh-progress' })
    this.bar = box.createDiv({ cls: 'dsh-progress-bar' })
    const meta = contentEl.createDiv({ cls: 'dsh-progress-meta' })
    this.pctEl = meta.createSpan({ cls: 'dsh-progress-text', text: '0%' })
    this.elapsedEl = meta.createSpan({ cls: 'dsh-progress-elapsed', text: this.elapsedText(0) })
    this.statusEl = contentEl.createEl('p', { cls: 'dsh-detail dsh-task-status', text: this.opts.initialStatus ?? '' })
    this.hintEl = contentEl.createEl('p', { cls: 'dsh-modal-hint', text: this.opts.hint ?? t('modal.taskCloseHint') })
    this.startedAt = Date.now()
    this.tick()
  }

  onClose(): void {
    this.stopTick()
    this.contentEl.empty()
  }

  private elapsedText(sec: number): string {
    return t('modal.elapsed', { sec: String(sec) })
  }

  private tick(): void {
    if (this.elapsedEl === null) return
    const sec = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000))
    this.elapsedEl.textContent = this.elapsedText(sec)
    this.tickId = window.setTimeout(() => this.tick(), 1000)
  }

  private stopTick(): void {
    if (this.tickId !== null) {
      window.clearTimeout(this.tickId)
      this.tickId = null
    }
  }

  /** 更新进度（percent 缺省/NaN 时不改百分比，只更新状态文案）。 */
  update(status: string, percent?: number): void {
    if (this.finished) return
    if (this.statusEl !== null) this.statusEl.textContent = status
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      const pct = Math.max(0, Math.min(100, Math.round(percent)))
      if (pct !== this.lastPercent) {
        this.lastPercent = pct
        this.bar?.setCssProps({ width: `${pct}%` })
        if (this.pctEl !== null) this.pctEl.textContent = `${pct}%`
      }
    }
  }

  /** 成功收尾（进度 100%）；由调用方随后关闭弹窗。 */
  done(status?: string): void {
    this.finished = true
    this.stopTick()
    this.bar?.setCssProps({ width: '100%' })
    if (this.pctEl !== null) this.pctEl.textContent = '100%'
    if (status !== undefined && this.statusEl !== null) this.statusEl.textContent = status
    if (this.hintEl !== null) this.hintEl.textContent = t('modal.taskDoneHint')
  }

  /** 失败收尾（进度条保持当前值；状态写失败原因）。 */
  fail(status?: string): void {
    this.finished = true
    this.stopTick()
    if (this.statusEl !== null) {
      if (status !== undefined && status !== '') this.statusEl.textContent = status
      this.statusEl.addClass('dsh-task-failed')
    }
    if (this.hintEl !== null) this.hintEl.textContent = t('modal.taskDoneHint')
  }
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Obsidian-API exemption for non-type-aware review scans */
