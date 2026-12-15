import { App, Modal, Setting } from 'obsidian'
import { t } from './i18n'
import type { BackupRepairResult } from './backup-repair'

/** 多行文案拆成条目（与其它说明弹窗一致：\n 分点，弹窗渲染成 li）。 */
function bulletLines(key: string, vars?: Record<string, string | number>): string[] {
  return t(key, vars)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/**
 * 「一键备份并修复」确认弹窗（v3.2.0）：用户主动点按钮后出现，交代清楚会做什么、会中断什么。
 * 确认后才停服、备份、修复；取消不做任何写入。
 */
export class BackupRepairConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly opts: {
      home: string
      profile: string
      /** 预计的持久备份目录（仅展示；实际目录以结果为准，同秒重名会自动追加 -2/-3）。 */
      backupDirPreview: string
      onConfirm: () => void
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-aed-modal')
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: t('backupRepair.confirmTitle') })
    contentEl.createEl('p', { text: t('backupRepair.confirmLead'), cls: 'dsh-modal-lead' })
    contentEl.createEl('p', {
      text: t('backupRepair.confirmIntro', { home: this.opts.home, profile: this.opts.profile, dir: this.opts.backupDirPreview }),
      cls: 'dsh-modal-detail',
    })
    contentEl.createEl('p', { text: t('backupRepair.confirmStepsTitle'), cls: 'dsh-symptoms-title' })
    const steps = contentEl.createEl('ol', { cls: 'dsh-modal-bullets' })
    for (const line of bulletLines('backupRepair.confirmSteps')) steps.createEl('li', { text: line })
    contentEl.createEl('p', { text: t('backupRepair.confirmWarn'), cls: 'dsh-symptoms-title dsh-modal-danger' })
    new Setting(contentEl)
      .addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t('backupRepair.confirmBtn'))
          .setCta()
          .onClick(() => {
            this.close()
            this.opts.onConfirm()
          }),
      )
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

/**
 * 「一键备份并修复」结果弹窗（v3.2.0）：持久备份目录、聊天记录/配置修复计数、警告与错误。
 * 不自动关闭——用户需要看到备份路径与哪些项被拒绝/跳过。
 */
export class BackupRepairResultModal extends Modal {
  constructor(
    app: App,
    private readonly result: BackupRepairResult,
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    const r = this.result
    contentEl.addClass('dsh-aed-modal')
    contentEl.createEl('h3', { text: t(r.ok ? 'backupRepair.result.title' : 'backupRepair.result.failTitle') })
    if (r.error !== undefined && r.error !== '') {
      contentEl.createEl('p', { text: t('backupRepair.result.error', { err: r.error }), cls: 'dsh-modal-danger' })
    }
    contentEl.createEl('p', { text: t('backupRepair.result.home', { home: r.home, profile: r.profile }), cls: 'dsh-modal-detail' })
    contentEl.createEl('p', {
      text: t('backupRepair.result.backup', { dir: r.backupDir || t('backupRepair.result.noBackup') }),
      cls: 'dsh-modal-detail dsh-modal-path',
    })
    if (r.backup !== null) {
      contentEl.createEl('p', {
        text: t('backupRepair.result.backupStats', {
          files: String(r.backup.totalFiles),
          size: `${(r.backup.totalBytes / 1024 / 1024).toFixed(1)} MB`,
          links: String(r.backup.links),
          items: String(r.backup.items.length),
        }),
        cls: 'dsh-modal-detail',
      })
    }

    contentEl.createEl('p', { text: t('backupRepair.result.sessionsTitle'), cls: 'dsh-symptoms-title' })
    const sessions = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    if (r.sessions === null || r.sessions === undefined) {
      sessions.createEl('li', { text: t('backupRepair.result.sessionsNone') })
    } else {
      const s = r.sessions
      sessions.createEl('li', { text: t('backupRepair.result.sessionsDone', { checked: String(s.checked), fixed: String(s.fixed), skipped: String(s.skipped), failed: String(s.failed), broken: String(s.stillBroken) }) })
      if (s.error !== undefined && s.error !== '') sessions.createEl('li', { text: t('backupRepair.result.sessionsError', { err: s.error }), cls: 'dsh-modal-danger' })
    }

    contentEl.createEl('p', { text: t('backupRepair.result.configTitle'), cls: 'dsh-symptoms-title' })
    const config = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    if (r.config === null || r.config === undefined) {
      config.createEl('li', { text: t('backupRepair.result.configNone') })
    } else {
      const c = r.config
      config.createEl('li', { text: t('backupRepair.result.configDone', { fixed: String(c.fixed), restored: String(c.restored), reported: String(c.reported), refused: String(c.refused) }) })
      const notable = c.items.filter((it) => it.status === 'fixed' || it.status === 'restored' || it.status === 'refused')
      for (const it of notable.slice(0, 12)) {
        const action = it.actions.includes('restore-from-backup') ? t('backupRepair.result.actionRestored') : it.status === 'refused' ? t('backupRepair.result.actionRefused') : t('backupRepair.result.actionFixed')
        config.createEl('li', { text: `${it.path} · ${action}` })
      }
      if (notable.length > 12) {
        config.createEl('li', { text: t('backupRepair.result.more', { n: String(notable.length - 12) }) })
      }
    }

    if (r.warnings.length > 0) {
      contentEl.createEl('p', { text: t('backupRepair.result.warningsTitle'), cls: 'dsh-symptoms-title' })
      const warn = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
      for (const line of r.warnings.slice(0, 12)) warn.createEl('li', { text: line })
      if (r.warnings.length > 12) {
        warn.createEl('li', { text: t('backupRepair.result.more', { n: String(r.warnings.length - 12) }) })
      }
    }
    if (!r.ok) {
      contentEl.createEl('p', { text: t('backupRepair.result.failNext'), cls: 'dsh-modal-hint' })
    }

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
