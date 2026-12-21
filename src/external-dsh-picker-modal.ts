import { App, Modal, Setting } from 'obsidian'
import { t } from './i18n'

export interface ExternalDshCandidate {
  port: number
  pids: number[]
  current: boolean
}

/** v3.4.0：扫描到多个本机 DSH 时，让用户选择当前库要连接的外部实例。 */
export class ExternalDshPickerModal extends Modal {
  constructor(
    app: App,
    private readonly candidates: ExternalDshCandidate[],
    private readonly onChoose: (port: number) => void,
  ) {
    super(app)
  }

  onOpen(): void {
    this.contentEl.empty()
    this.contentEl.createEl('h2', { text: t('modal.externalPick.title') })
    this.contentEl.createEl('p', {
      text: t('modal.externalPick.desc', { n: String(this.candidates.length) }),
    })
    for (const c of this.candidates) {
      new Setting(this.contentEl)
        .setName(t('modal.externalPick.item', { port: String(c.port) }))
        .setDesc(c.pids.length > 0 ? t('modal.externalPick.pids', { pids: c.pids.join(', ') }) : t('modal.externalPick.nopid'))
        .addButton((b) =>
          b
            .setButtonText(c.current ? t('modal.externalPick.currentBtn') : t('modal.externalPick.chooseBtn'))
            .setCta()
            .onClick(() => {
              this.close()
              this.onChoose(c.port)
            }),
        )
    }
    new Setting(this.contentEl).addButton((b) =>
      b.setButtonText(t('modal.externalPick.cancel')).onClick(() => this.close()),
    )
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

/**
 * v3.4.1：切换托管 → 外部 DSH 的选择弹窗。
 * 扫描到的本机外部实例用一个下拉框选择；没有外部 DSH 时明确说“未发现”，仍可切换为空外部模式。
 */
export class ExternalSwitchModal extends Modal {
  private selected: number | null = null

  constructor(
    app: App,
    private readonly opts: {
      candidates: ExternalDshCandidate[]
      currentManagedPort: number | null
    },
    private readonly onConfirm: (port: number | null) => void,
  ) {
    super(app)
    this.selected = opts.candidates[0]?.port ?? null
  }

  onOpen(): void {
    this.contentEl.empty()
    this.contentEl.createEl('h2', { text: t('modal.externalSwitch.title') })
    this.contentEl.createEl('p', { text: t('modal.externalSwitch.body') })
    if (this.opts.currentManagedPort !== null) {
      this.contentEl.createEl('p', {
        text: t('modal.externalSwitch.managedNote', { port: String(this.opts.currentManagedPort) }),
      })
    }
    if (this.opts.candidates.length > 0) {
      new Setting(this.contentEl)
        .setName(t('modal.externalSwitch.pick'))
        .setDesc(t('modal.externalSwitch.pickDesc', { n: String(this.opts.candidates.length) }))
        .addDropdown((d) => {
          for (const c of this.opts.candidates) {
            const pids = c.pids.length > 0 ? c.pids.join(', ') : '—'
            d.addOption(
              String(c.port),
              t('modal.externalSwitch.option', {
                port: String(c.port),
                pid: pids,
                current: c.current ? t('modal.externalSwitch.currentMark') : '',
              }),
            )
          }
          d.setValue(String(this.selected))
          d.onChange((v) => {
            this.selected = Number(v)
          })
        })
      this.contentEl.createEl('p', { cls: 'dsh-modal-danger', text: t('modal.externalSwitch.danger') })
      new Setting(this.contentEl)
        .addButton((b) => b.setButtonText(t('modal.externalPick.cancel')).onClick(() => this.close()))
        .addButton((b) =>
          b
            .setButtonText(t('modal.externalSwitch.confirmPick'))
            .setCta()
            .onClick(() => {
              if (this.selected === null) return
              const port = this.selected
              this.close()
              this.onConfirm(port)
            }),
        )
    } else {
      this.contentEl.createEl('p', { text: t('modal.externalSwitch.none') })
      if (this.opts.currentManagedPort !== null) {
        this.contentEl.createEl('p', { cls: 'dsh-modal-danger', text: t('modal.externalSwitch.danger') })
      }
      new Setting(this.contentEl)
        .addButton((b) => b.setButtonText(t('modal.externalPick.cancel')).onClick(() => this.close()))
        .addButton((b) =>
          b
            .setButtonText(t('modal.externalSwitch.confirmNone'))
            .onClick(() => {
              this.close()
              this.onConfirm(null)
            }),
        )
    }
  }

  onClose(): void {
    this.contentEl.empty()
  }
}
