import { App, Modal, Setting } from 'obsidian'
import { t } from './i18n'
import { markDestructive } from './ui-compat'

/**
 * 桥接说明弹窗（v3.2.0）：只由用户点设置页「桥接说明」链接时打开。
 * 展示安装位置概览（不列具体完整路径——每台机器的 DSH_HOME/Profile 不同）、
 * 桥接功能清单与无病毒/无攻击性声明。
 */
function bulletLines(key: string, vars?: Record<string, string | number>): string[] {
  return t(key, vars)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

export class BridgeInfoModal extends Modal {
  constructor(
    app: App,
    private readonly enabled: boolean,
    private readonly installed: boolean,
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-aed-modal')
    contentEl.createEl('h3', { text: t('bridge.help.title') })
    contentEl.createEl('p', { text: t('bridge.help.intro'), cls: 'dsh-modal-detail' })

    contentEl.createEl('p', { text: t('bridge.help.paths.title'), cls: 'dsh-symptoms-title' })
    const paths = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    paths.createEl('li', { text: t('bridge.help.location') })
    paths.createEl('li', {
      text: t('bridge.help.path.switch', {
        state: this.enabled ? t('bridge.help.state.on') : t('bridge.help.state.off'),
        installed: this.installed ? t('bridge.help.state.installed') : t('bridge.help.state.notInstalled'),
      }),
    })

    contentEl.createEl('p', { text: t('bridge.help.fn.title'), cls: 'dsh-symptoms-title' })
    const fnList = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    for (const line of bulletLines('bridge.help.fn')) fnList.createEl('li', { text: line })

    contentEl.createEl('p', { text: t('bridge.help.safety.title'), cls: 'dsh-symptoms-title' })
    const safety = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    for (const line of bulletLines('bridge.help.safety')) safety.createEl('li', { text: line })
    contentEl.createEl('p', { text: t('bridge.help.safety.note'), cls: 'dsh-modal-detail' })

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

/**
 * 关闭桥接确认弹窗（v3.2.0）：用户主动点总开关关闭时出现，必须先看到「失去哪些插件功能」；
 * 只有确认后才摘除补丁/链接。取消时总开关保持开启（由设置页调用方复位 UI）。
 */
export class BridgeDisableModal extends Modal {
  private busy = false

  constructor(
    app: App,
    private readonly onConfirm: () => void | Promise<void>,
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.addClass('dsh-aed-modal')
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: t('bridge.disable.title') })
    contentEl.createEl('p', { text: t('bridge.disable.intro'), cls: 'dsh-modal-detail' })
    contentEl.createEl('p', { text: t('bridge.disable.loseTitle'), cls: 'dsh-symptoms-title dsh-modal-danger' })
    const list = contentEl.createEl('ul', { cls: 'dsh-modal-bullets' })
    for (const line of bulletLines('bridge.disable.lose')) list.createEl('li', { text: line, cls: 'dsh-modal-danger' })
    contentEl.createEl('p', { text: t('bridge.disable.note'), cls: 'dsh-modal-detail' })

    const s = new Setting(contentEl)
    s.addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
    s.addButton((b) =>
      markDestructive(b)
        .setButtonText(t('bridge.disable.confirm'))
        .onClick(async () => {
          if (this.busy) return
          this.busy = true
          b.setDisabled(true)
          try {
            await this.onConfirm()
            this.close()
          } finally {
            this.busy = false
            b.setDisabled(false)
          }
        }),
    )
  }

  onClose(): void {
    this.contentEl.empty()
  }
}
