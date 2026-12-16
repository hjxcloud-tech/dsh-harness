import { App, Modal, Setting, type ButtonComponent } from 'obsidian'
import { t } from './i18n'
import { markDestructive } from './ui-compat'

/**
 * 卸载并重装 DSH 的危险确认弹窗（v2.2.0）：
 * 红字风险说明 + 「建议先试非破坏性修复」提示 + 备份目录输入 + 可选删仓库源码 +
 * 复选框强确认（勾选前红色 CTA 禁用）。
 */
export class CleanReinstallModal extends Modal {
  private confirmed = false
  private backupDir: string
  private deleteRepo = false
  private confirmBtn: ButtonComponent | null = null

  constructor(
    app: App,
    private readonly opts: {
      defaultBackupDir: string
      /** 仓库源码目录；为空则不显示「删除仓库」选项。 */
      repoDir: string
      onConfirm: (backupDir: string, deleteRepo: boolean) => void
    },
  ) {
    super(app)
    this.backupDir = opts.defaultBackupDir
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-cleanup-modal')
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: t('cleanup.modal.title') })
    contentEl.createEl('p', { text: t('cleanup.modal.warn'), cls: 'dsh-cleanup-warn' })
    contentEl.createEl('p', { text: t('cleanup.modal.keepTitle'), cls: 'dsh-symptoms-title' })
    const keep = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    for (const line of t('cleanup.modal.keep').split('\n').map((l) => l.trim()).filter((l) => l !== '')) {
      keep.createEl('li', { text: line })
    }
    contentEl.createEl('p', { text: t('settings.cleanup.warning'), cls: 'dsh-cleanup-warn' })
    contentEl.createEl('p', { text: t('cleanup.modal.duration'), cls: 'dsh-modal-detail' })

    new Setting(contentEl)
      .setName(t('cleanup.modal.backupDir'))
      .addText((txt) =>
        txt.setValue(this.backupDir).onChange((v) => {
          this.backupDir = v.trim() || this.opts.defaultBackupDir
        }),
      )

    if (this.opts.repoDir) {
      new Setting(contentEl)
        .setName(t('cleanup.modal.deleteRepo', { dir: this.opts.repoDir }))
        .addToggle((tg) =>
          tg.setValue(false).onChange((v) => {
            this.deleteRepo = v
          }),
        )
    }

    new Setting(contentEl)
      .setName(t('cleanup.modal.confirmCheck'))
      .addToggle((tg) =>
        tg.setValue(false).onChange((v) => {
          this.confirmed = v
          this.confirmBtn?.setDisabled(!v)
        }),
      )

    const s = new Setting(contentEl)
    s.addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
    s.addButton((b) => {
      this.confirmBtn = markDestructive(b)
        .setButtonText(t('cleanup.modal.confirm'))
        .setDisabled(true)
        .onClick(() => {
          this.close()
          this.opts.onConfirm(this.backupDir, this.deleteRepo)
        })
      return this.confirmBtn
    })
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

/** 卸载并重装结果弹窗：必须让用户看到结果、备份目录与启动校验是否通过；失败时保留原因。 */
export class CleanupResultModal extends Modal {
  constructor(
    app: App,
    private readonly result: { ok: boolean; message: string },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-aed-modal')
    contentEl.createEl('h3', { text: t(this.result.ok ? 'cleanup.result.titleOk' : 'cleanup.result.titleFail') })
    contentEl.createEl('p', { text: this.result.message, cls: this.result.ok ? 'dsh-modal-detail' : 'dsh-modal-danger' })
    contentEl.createEl('p', { text: t('cleanup.result.hint'), cls: 'dsh-modal-hint' })
    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText(t('bridge.help.close'))
        .setCta()
        .onClick(() => this.close()),
    )
  }

  onClose(): void {
    this.contentEl.empty()
  }
}
