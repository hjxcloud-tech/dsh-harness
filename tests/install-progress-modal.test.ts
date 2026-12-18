import { describe, expect, it } from 'vitest'
import { InstallProgressModal } from '../src/install-progress-modal'
import { t } from '../src/i18n'

function fakeModalForFail(): any {
  const modal: any = Object.create(InstallProgressModal.prototype)
  modal.finished = false
  modal.tickId = null
  modal.currentEl = { textContent: t('modal.installProgressIdle') }
  const mark = { textContent: '●', addClass: () => undefined }
  const row = { addClass: () => undefined }
  modal.rows = new Map([['node', { row, mark }]])
  modal.failEl = {
    textContent: '',
    shown: false,
    setText(value: string) { this.textContent = value },
    show() { this.shown = true },
  }
  modal.hintEl = { textContent: '' }
  return modal
}

describe('v3.3.9 InstallProgressModal.fail', () => {
  it('失败后顶部不再停在“准备中…”，并显示具体原因', () => {
    const modal = fakeModalForFail()
    const reason = '目录已存在但不是 DSH 仓库：C:\\Users\\Yang\\AppData\\Local\\Programs\\DeepSeek Harness'

    modal.fail(reason)

    expect(modal.finished).toBe(true)
    expect(modal.currentEl.textContent).toBe(t('modal.installProgressFailedTitle'))
    expect(modal.currentEl.textContent).not.toBe(t('modal.installProgressIdle'))
    expect(modal.failEl.textContent).toBe(reason)
    expect(modal.failEl.shown).toBe(true)
    expect(modal.hintEl.textContent).toBe(t('modal.installProgressFailHint'))
    expect(modal.rows.get('node').mark.textContent).toBe('✗')
  })

  it('未传原因时仍显示通用失败文案', () => {
    const modal = fakeModalForFail()
    modal.fail()
    expect(modal.currentEl.textContent).toBe(t('modal.installProgressFailedTitle'))
    expect(modal.failEl.textContent).toBe(t('modal.installProgressFail'))
  })
})
