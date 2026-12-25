import { App, Modal, Notice, Setting } from 'obsidian'
import { t } from './i18n'
import { formatBytes, probeBackupDir, type BackupDirInfo, type BackupDirProbe, type BackupResult } from './cleanup'
import type { BackupRepairResult } from './backup-repair'

/** 多行文案拆成条目（与其它说明弹窗一致：\n 分点，弹窗渲染成 li/ol）。 */
function bulletLines(key: string, vars?: Record<string, string | number>): string[] {
  return t(key, vars)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** 备份目录列表里每一项的时间显示（manifest.createdAt 优先，取不到的显示「未知时间」）。 */
function backupTimeLabel(info: BackupDirInfo): string {
  if (info.createdAt === '') return t('backupRepair.backup.timeUnknown')
  const date = new Date(info.createdAt)
  if (Number.isNaN(date.getTime())) return info.createdAt
  return date.toLocaleString()
}

/** 备份类型徽标：手动持久 / 升级前 / 全量 / 旧版（只有 sessions 的旧备份）。 */
function backupKindLabel(info: BackupDirInfo): string {
  if (info.kind === 'manual' || info.protected) return t('backupRepair.backup.kindManual')
  if (info.kind === 'pre-upgrade') return t('backupRepair.backup.kindPreUpgrade')
  if (info.kind === 'legacy') return t('backupRepair.backup.kindLegacy')
  return t('backupRepair.backup.kindFull')
}

/* -------------------------------------------------------------------------- */
/* 一键备份（只备份，不修复）                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 「一键备份」确认弹窗（v3.2.1，从原「备份并修复」拆出）：只创建持久全量备份，不修改任何数据。
 * 备份期间会短暂停服，保证快照一致；确认后才执行。
 */
export class BackupOnlyConfirmModal extends Modal {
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
    contentEl.createEl('h3', { text: t('backupOnly.confirmTitle') })
    contentEl.createEl('p', { text: t('backupOnly.confirmLead'), cls: 'dsh-modal-lead' })
    contentEl.createEl('p', {
      text: t('backupOnly.confirmIntro', {
        home: this.opts.home,
        profile: this.opts.profile,
        dir: this.opts.backupDirPreview,
      }),
      cls: 'dsh-modal-detail',
    })
    contentEl.createEl('p', { text: t('backupOnly.confirmStepsTitle'), cls: 'dsh-symptoms-title' })
    const steps = contentEl.createEl('ol', { cls: 'dsh-modal-bullets' })
    for (const line of bulletLines('backupOnly.confirmSteps')) steps.createEl('li', { text: line })
    contentEl.createEl('p', { text: t('backupOnly.confirmWarn'), cls: 'dsh-symptoms-title dsh-modal-danger' })
    new Setting(contentEl)
      .addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t('backupOnly.confirmBtn'))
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

/** 「一键备份」结果弹窗：备份目录、内容统计与后续用途；失败时保留原因。 */
export class BackupOnlyResultModal extends Modal {
  constructor(
    app: App,
    private readonly opts: {
      result: BackupResult | null
      error?: string
      /** 备份完成但服务没能重启时的提示（不改变备份成功的事实）。 */
      restartError?: string
      onCopy: (text: string) => void
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    const r = this.opts.result
    const ok = r !== null && (this.opts.error === undefined || this.opts.error === '')
    contentEl.addClass('dsh-aed-modal')
    contentEl.createEl('h3', { text: t(ok ? 'backupOnly.result.title' : 'backupOnly.result.failTitle') })
    if (this.opts.error !== undefined && this.opts.error !== '') {
      contentEl.createEl('p', { text: t('backupOnly.result.error', { err: this.opts.error }), cls: 'dsh-modal-danger' })
    }
    if (r !== null) {
      contentEl.createEl('p', { text: t('backupOnly.result.dir', { dir: r.backupDir }), cls: 'dsh-modal-detail dsh-modal-path' })
      contentEl.createEl('p', {
        text: t('backupOnly.result.stats', {
          items: String(r.items.length),
          files: String(r.totalFiles),
          size: formatBytes(r.totalBytes),
          links: String(r.links),
        }),
        cls: 'dsh-modal-detail',
      })
      contentEl.createEl('p', { text: t('backupOnly.result.hint'), cls: 'dsh-modal-hint' })
    }
    if (this.opts.restartError !== undefined && this.opts.restartError !== '') {
      contentEl.createEl('p', {
        text: t('notice.restartFailed', { msg: this.opts.restartError }),
        cls: 'dsh-modal-fail',
      })
    }
    const row = new Setting(contentEl)
    if (r !== null) {
      row.addButton((b) =>
        b.setButtonText(t('backupOnly.result.copy')).onClick(() => {
          this.opts.onCopy(r.backupDir)
          new Notice(t('backupOnly.result.copied'), 4000)
        }),
      )
    }
    row.addButton((b) =>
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

/* -------------------------------------------------------------------------- */
/* 从备份修复（用户指定备份作为恢复来源）                                       */
/* -------------------------------------------------------------------------- */

/**
 * 「从备份修复」弹窗（v3.2.1）：
 * - 顶部输入框填备份目录（可点下方检测到的备份回填）；
 * - 确认前做本地校验（存在、是目录、含备份条目），非法不关闭、就地给原因；
 * - 修复仍会先为当前状态新建一份保险备份，再以所选备份为恢复来源。
 */
export class RepairFromBackupModal extends Modal {
  private input: HTMLInputElement | null = null
  private errorEl: HTMLElement | null = null
  private probeHintEl: HTMLElement | null = null
  private rows: HTMLElement[] = []

  constructor(
    app: App,
    private readonly opts: {
      home: string
      profile: string
      /** 已检测到的备份（时间倒序）；空列表时提示先做一键备份。 */
      backups: readonly BackupDirInfo[]
      /** 默认填入的目录（通常是最新手动备份）。 */
      defaultDir: string
      onConfirm: (dir: string) => void
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-aed-modal')
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: t('repairFromBackup.title') })
    contentEl.createEl('p', { text: t('repairFromBackup.lead'), cls: 'dsh-modal-lead' })
    contentEl.createEl('p', {
      text: t('repairFromBackup.context', { home: this.opts.home, profile: this.opts.profile }),
      cls: 'dsh-modal-detail',
    })
    contentEl.createEl('label', { text: t('repairFromBackup.dirLabel'), cls: 'dsh-field-label' })
    this.input = contentEl.createEl('input', {
      type: 'text',
      value: this.opts.defaultDir,
      cls: 'dsh-path-input',
      placeholder: t('repairFromBackup.placeholder'),
    })
    this.input.addEventListener('input', () => this.paintProbeHint())
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.submit()
    })
    this.probeHintEl = contentEl.createEl('p', { cls: 'dsh-modal-hint', text: '' })
    this.errorEl = contentEl.createEl('p', { cls: 'dsh-modal-fail', text: '' })
    this.errorEl.hide()

    this.renderBackups(contentEl)
    contentEl.createEl('p', { text: t('repairFromBackup.hint'), cls: 'dsh-modal-hint' })

    new Setting(contentEl)
      .addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t('repairFromBackup.confirm'))
          .setCta()
          .onClick(() => this.submit()),
      )
    this.paintProbeHint()
  }

  onClose(): void {
    this.input = null
    this.errorEl = null
    this.probeHintEl = null
    this.rows = []
    this.contentEl.empty()
  }

  /** 检测到的备份列表：点击整行回填输入框（最多显示 8 条，避免弹窗过长）。 */
  private renderBackups(contentEl: HTMLElement): void {
    contentEl.createEl('p', { text: t('repairFromBackup.listTitle'), cls: 'dsh-symptoms-title' })
    const list = contentEl.createDiv({ cls: 'dsh-backup-list' })
    if (this.opts.backups.length === 0) {
      list.createEl('p', { text: t('repairFromBackup.listEmpty'), cls: 'dsh-modal-detail' })
      return
    }
    for (const info of this.opts.backups.slice(0, 8)) {
      const row = list.createDiv({ cls: 'dsh-backup-pick' })
      row.createDiv({ cls: 'dsh-backup-name', text: info.name })
      const meta: string[] = [backupTimeLabel(info), backupKindLabel(info)]
      if (info.manifest !== null) {
        meta.push(t('repairFromBackup.entryCount', {
          files: String(info.manifest.totalFiles),
          size: formatBytes(info.manifest.totalBytes),
        }))
      }
      row.createDiv({ cls: 'dsh-backup-meta', text: meta.join(' · ') })
      row.addEventListener('click', () => {
        if (this.input === null) return
        this.input.value = info.dir
        this.markSelected(row)
        this.paintProbeHint()
        this.errorEl?.hide()
      })
      this.rows.push(row)
    }
  }

  private markSelected(selected: HTMLElement): void {
    for (const row of this.rows) {
      if (row === selected) row.addClass('is-selected')
      else row.removeClass('is-selected')
    }
  }

  /** 输入后即时反馈：可用 → 简述该备份能做什么；不可用 → 只提示（不打断输入）。 */
  private paintProbeHint(): void {
    if (this.probeHintEl === null || this.input === null) return
    const raw = this.input.value.trim()
    if (raw === '') {
      this.probeHintEl.setText(t('repairFromBackup.probe.empty'))
      return
    }
    const probe = probeBackupDir(raw)
    if (!probe.ok) {
      this.probeHintEl.setText(this.probeMessage(probe))
      return
    }
    const used = probe.usableForConfig
      ? t('repairFromBackup.probe.configAndSessions')
      : t('repairFromBackup.probe.sessionsOnly')
    this.probeHintEl.setText(t('repairFromBackup.probe.ok', { used }))
  }

  private probeMessage(probe: BackupDirProbe): string {
    switch (probe.reason) {
      case 'missing':
        return t('repairFromBackup.err.missing', { dir: probe.dir })
      case 'notDir':
        return t('repairFromBackup.err.notDir', { dir: probe.dir })
      case 'emptyDir':
        return t('repairFromBackup.err.emptyDir', { dir: probe.dir })
      case 'notBackup':
        return t('repairFromBackup.err.notBackup', { dir: probe.dir })
      default:
        return t('repairFromBackup.err.empty')
    }
  }

  private submit(): void {
    if (this.input === null) return
    const probe = probeBackupDir(this.input.value)
    if (!probe.ok) {
      const message = this.probeMessage(probe)
      if (this.errorEl !== null) {
        this.errorEl.setText(message)
        this.errorEl.show()
      }
      this.input.focus()
      return
    }
    this.close()
    this.opts.onConfirm(probe.dir)
  }
}

/* -------------------------------------------------------------------------- */
/* 修复结果                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * 「从备份修复」结果弹窗：恢复来源、本次保险备份目录、聊天记录/配置修复计数、警告与错误。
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
    if (r.sourceBackupDir !== undefined && r.sourceBackupDir !== '') {
      contentEl.createEl('p', {
        text: t('backupRepair.result.source', { dir: r.sourceBackupDir }),
        cls: 'dsh-modal-detail dsh-modal-path',
      })
    }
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
      if (r.historyRestore !== undefined) {
        sessions.createEl('li', {
          text: t('backupRepair.result.historyDone', {
            sessions: String(r.historyRestore.sessionsCopied),
            caches: String(r.historyRestore.cachesCopied),
            added: String(r.historyRestore.workspaceSessionsAdded),
          }),
        })
      }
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
