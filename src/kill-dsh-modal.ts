import { App, Modal, Setting } from 'obsidian'
import { t } from './i18n'
import { markDestructive } from './ui-compat'

/**
 * 「结束 DSH 进程」确认弹窗（v3.2.0）。
 *
 * 提供两个作用域：
 * - 仅结束当前端口的 DSH：精确端口 + DSH 身份校验，不影响其它 profile/桌面实例；
 * - 结束本机全部 DSH 进程：复用既有升级前全机杀逻辑（白名单匹配命令行，绝不误杀无关 node），
 *   会连带结束桌面版/外部实例，因此必须红字说明并确认。
 * 结束后插件保持「已手动停止」：不自动拉起；点击面板「唤醒干活」或设置页「重启服务」才恢复。
 */
export class KillDshModal extends Modal {
  constructor(
    app: App,
    private readonly opts: {
      port: number
      online: boolean
      processes: ReadonlyArray<{ pid: number; command: string }>
      onKill: (scope: 'port' | 'all') => void
    },
  ) {
    super(app)
  }

  onOpen(): void {
    const { contentEl } = this
    const n = this.opts.processes.length
    contentEl.addClass('dsh-aed-modal')
    contentEl.addClass('dsh-confirm-modal')
    contentEl.createEl('h3', { text: t('kill.title') })
    contentEl.createEl('p', { text: t('kill.intro', { n: String(n), port: String(this.opts.port) }), cls: 'dsh-modal-detail' })
    if (n > 0) {
      const pids = this.opts.processes.slice(0, 8).map((p) => String(p.pid)).join('、')
      contentEl.createEl('p', {
        text: t('kill.pids', { pids: n > 8 ? `${pids}…` : pids }),
        cls: 'dsh-modal-detail',
      })
    }
    contentEl.createEl('p', { text: t('kill.warn'), cls: 'dsh-symptoms-title dsh-modal-danger' })

    const s = new Setting(contentEl)
    s.addButton((b) => b.setButtonText(t('modal.cancel')).onClick(() => this.close()))
    if (this.opts.online || n > 0) {
      s.addButton((b) =>
        b
          .setCta()
          .setButtonText(t('kill.portBtn', { port: String(this.opts.port) }))
          .onClick(() => {
            this.close()
            this.opts.onKill('port')
          }),
      )
    }
    if (n > 0) {
      s.addButton((b) =>
        markDestructive(b)
          .setButtonText(t('kill.allBtn', { n: String(n) }))
          .onClick(() => {
            this.close()
            this.opts.onKill('all')
          }),
      )
    }
  }

  onClose(): void {
    this.contentEl.empty()
  }
}
