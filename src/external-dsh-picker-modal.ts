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
