import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { applyLocale, getLocale, i18nPair, I18N_KEYS, resolveLocale, t } from '../src/i18n'

describe('i18n', () => {
  it('默认中文；t() 返回 zh 文案', () => {
    applyLocale('zh')
    expect(getLocale()).toBe('zh')
    expect(t('settings.language.title')).toBe('界面语言')
  })

  it('applyLocale("en") 切换英文文案', () => {
    applyLocale('en')
    expect(getLocale()).toBe('en')
    expect(t('settings.language.title')).toBe('Language')
    expect(t('settings.section.send')).toBe('Bridge')
  })

  it('切换回中文后文案恢复', () => {
    applyLocale('zh')
    expect(t('settings.section.send')).toBe('桥接')
  })

  it('{name} 占位符用 vars 替换', () => {
    applyLocale('zh')
    expect(t('install.found', { dir: 'D:\\dsh' })).toBe('检测到已安装的 DSH 仓库：D:\\dsh')
    expect(t('settings.status.installedVer', { v: 'abc1234' })).toBe('已安装（abc1234） · 服务运行中 ✓')
    applyLocale('en')
    expect(t('install.cloneFailed', { err: 'boom' })).toContain('boom')
  })

  it('resolveLocale：显式 zh/en 直接生效', () => {
    expect(resolveLocale('zh')).toBe('zh')
    expect(resolveLocale('en')).toBe('en')
  })

  it('resolveLocale("auto")：检测端传入 zh → 中文，非中英/缺省 → English', () => {
    expect(resolveLocale('auto', 'zh')).toBe('zh')
    expect(resolveLocale('auto', 'en')).toBe('en')
    expect(resolveLocale('auto')).toBe('en') // 未传检测结果（检测端不可用）按英文
  })

  it('未收录的 key 原样返回（便于发现漏译）', () => {
    expect(t('missing.key.xyz')).toBe('missing.key.xyz')
  })
})

describe('词典机检（双语齐全 + 占位符一致，v2.6.0 批量新增文案后的护栏）', () => {
  const varsOf = (s: string): string[] => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort()

  it('每个键都是 [中文, English] 两条非空文案', () => {
    const bad = I18N_KEYS.filter((k) => {
      const pair = i18nPair(k)
      return !pair || pair.length !== 2 || pair.some((s) => typeof s !== 'string' || s.trim() === '')
    })
    expect(bad, `缺译或空文案：${bad.join(', ')}`).toEqual([])
  })

  it('同一键中英两侧的 {placeholder} 集合一致（少一个花括号就是运行时漏参）', () => {
    const bad = I18N_KEYS.filter((k) => {
      const pair = i18nPair(k)
      return pair ? varsOf(pair[0]).join(',') !== varsOf(pair[1]).join(',') : false
    })
    expect(bad, `占位符不一致：${bad.join(', ')}`).toEqual([])
  })

  it('适配自检 / profile 选择 / 更新通道三处文案键齐备（缺一处设置页就显示裸键名）', () => {
    const required = [
      'settings.profile.pick', 'settings.profile.pickDesc', 'settings.profile.newName', 'settings.profile.create', 'settings.profile.reserved',
      'settings.updateChannel.title', 'settings.updateChannel.stable', 'settings.updateChannel.preview', 'settings.updateChannel.dev',
      'settings.autoCheck.title', 'settings.autoCheckInterval.title',
      'settings.compat.state.title', 'settings.compat.recheck', 'settings.compat.state.reading',
      'settings.pluginVersion.compatLink', 'compat.explain.title', 'compat.explain.close', 'compat.explain.bulletRange',
      'settings.section.service', 'settings.section.profile', 'settings.section.update', 'settings.section.compat',
      'compat.verdict.ok', 'compat.verdict.unknown', 'compat.verdict.incompatible', 'compat.verdict.legacy', 'compat.verdict.untested',
      'compat.verdict.bridge-not-installed', 'compat.verdict.bridge-not-live',
      'compat.detail', 'compat.repairLimited',
      // v2.8.8 只读触点自检（compatLine 行尾与「DSH版本适配说明」共用 seamLineFor）
      'compat.seams.intact', 'compat.seams.moved', 'compat.seams.gone', 'compat.seams.extra',
      'compat.seams.skipped', 'compat.seams.failed', 'compat.seams.reason.noRoot', 'compat.seams.reason.treeShape',
      'modal.profileSwitchTitle', 'modal.profileSwitchConfirm',
    ]
    const missing = required.filter((k) => i18nPair(k) === undefined)
    expect(missing, `缺键：${missing.join(', ')}`).toEqual([])
  })

  it('v2.8.4 取消弹窗后，弹窗专用键不得复活（复活就意味着有人又把适配提示做成了模态框）', () => {
    for (const dead of [
      'compat.title.incompatible', 'compat.title.bridgeNotLive', 'compat.body.untested',
      'compat.danger.bridgeNotLive', 'compat.act.restartService', 'compat.act.rewriteBridge',
      'compat.muteToday', 'compat.muted', 'compat.ok',
      'settings.compat.title', 'settings.compat.desc',
    ]) {
      expect(i18nPair(dead), `弹窗专用键 ${dead} 应已删除`).toBeUndefined()
    }
  })

  it('compat.tone.* 的判定符号一律**后置**（与同栏「服务运行中 ✓」同构，用户定案）', () => {
    applyLocale('zh')
    const tones = ['ok', 'incompatible', 'legacy', 'untested', 'bridge-not-installed', 'bridge-not-live', 'unknown']
    for (const name of tones) {
      const pair = i18nPair(`compat.tone.${name}`)
      expect(pair, `缺键 compat.tone.${name}`).toBeTruthy()
      if (!pair) continue
      for (const text of pair) {
        const s = text.trim()
        expect(s.match(/^[✓✗⚠?]/), `${name} 符号不应前置：${s}`).toBeNull()
        expect(s.match(/[✓✗⚠?]$/), `${name} 结尾应有判定符号：${s}`).toBeTruthy()
      }
    }
    // 横幅拼接后的观感：`已安装（x） · 服务运行中 ✓ · 已适配 ✓`
    expect(t('settings.status.installedVer', { v: '0.1.5-rc.2' })).toContain('服务运行中 ✓')
    expect(t('compat.tone.ok')).toBe('已适配 ✓')
  })

  it('v3.2.0 设置页分区与卡片标题键齐备（基础→快捷→桥接→服务运行；服务内按启动/端点/远程/覆盖分组）', () => {
    for (const key of [
      'settings.section.basic', 'settings.section.service', 'settings.section.quick', 'settings.section.send',
      'settings.section.profile', 'settings.section.update', 'settings.section.compat',
      'settings.service.group.behavior', 'settings.service.group.endpoint', 'settings.service.group.remote',
      'settings.service.group.overrides', 'settings.quick.group.control', 'settings.quick.group.maintain',
      'settings.bridge.group.switch', 'settings.bridge.group.note', 'settings.bridge.group.interaction',
    ]) {
      expect(i18nPair(key), `缺键 ${key}`).toBeTruthy()
    }
  })

  it('设置页：删除「服务运行」说明文字；「桥接」下新增功能与原理说明', () => {
    expect(i18nPair('settings.section.service.desc'), '服务运行说明文字应已删除').toBeUndefined()
    const pair = i18nPair('settings.section.send.desc')
    expect(pair, '桥接说明键应存在').toBeTruthy()
    expect(pair?.[0]).toContain('桥接')
    expect(pair?.[0]).toContain('官方补丁层')
    expect(pair?.[0]).toContain('约 10 秒')
    expect(pair?.[1]).toContain('official patch layer')
    expect(pair?.[1]).toContain('about 10 seconds')
  })

  it('设置页：卸载并重装说明精简，破坏性提示独立成句并使用指定文案', () => {
    const desc = i18nPair('settings.cleanup.desc')?.[0] ?? ''
    expect(desc).toContain('全量备份')
    expect(desc).not.toContain('破坏性')
    const warning = i18nPair('settings.cleanup.warning')
    expect(warning?.[0]).toBe('该操作具破坏性，请确定先让AI尝试修复并确保聊天及配置得到备份。')
    expect(warning?.[1]).toContain('destructive')
    expect(i18nPair('cleanup.modal.suggest')).toBeUndefined()
  })

  it('设置页：删除启动行为「当前：…」摘要；桥接说明弹窗更新为连接感知版本', () => {
    expect(i18nPair('settings.startup.summary')).toBeUndefined()
    expect(i18nPair('settings.startup.on')).toBeUndefined()
    expect(i18nPair('settings.startup.off')).toBeUndefined()
    const intro = i18nPair('bridge.help.intro')?.[0] ?? ''
    expect(intro).toContain('不修改 DSH 源码')
    expect(intro).toContain('约 10 秒')
    const fn = i18nPair('bridge.help.fn')?.[0] ?? ''
    expect(fn).toContain('当前笔记关联开启时')
    expect(fn).toContain('输入 @ 仍默认推荐当前笔记')
    expect(fn).toContain('模型可能自行猜测')
    expect(fn.split('\n').length).toBeLessThanOrEqual(5)
    expect(fn.length).toBeLessThan(520)
    const loc = i18nPair('bridge.help.location')?.[0] ?? ''
    expect(loc).toContain('系统临时目录')
    const safety = i18nPair('bridge.help.safety')?.[0] ?? ''
    expect(safety).toContain('系统临时状态目录')
    expect(i18nPair('bridge.help.path.switch')).toBeTruthy()
  })

  it('「结束 DSH 进程」标题不再带「（保持停止）」后缀（设置项与命令面板一致）', () => {
    expect(i18nPair('settings.killDsh.title')?.[0]).toBe('结束 DSH 进程')
    expect(i18nPair('cmd.stopDsh')?.[0]).toBe('结束 DSH 进程')
    expect(i18nPair('settings.killDsh.title')?.[1]).toBe('Stop DSH processes')
    expect(i18nPair('cmd.stopDsh')?.[1]).toBe('Stop DSH processes')
  })

  it('v3.3.2 说明精简：当前笔记/写权限/桥接功能只留功能、AI 影响与关键行为', () => {
    const pair = i18nPair('settings.activeFile.desc')
    expect(pair?.[0]).toContain('开启：')
    expect(pair?.[0]).toContain('绝对路径（不含正文）')
    expect(pair?.[0]).toContain('AI 更容易找对文件')
    expect(pair?.[0]).toContain('无关任务时也会看到该路径')
    expect(pair?.[0]).toContain('会一定程度分散AI注意力')
    expect(pair?.[0]).toContain('关闭：不常驻')
    expect(pair?.[0]).toContain('输入 @ 仍默认推荐当前笔记')
    expect(pair?.[0]?.length ?? 999).toBeLessThan(200)
    expect(pair?.[1]).toContain('unrelated tasks in that session also see the path')
    expect(pair?.[1]).toContain('distract AI to some extent')
    expect(pair?.[1]).toContain('typing @ still recommends the current note first')
    expect(pair?.[1]?.length ?? 999).toBeLessThan(480)
    const allow = i18nPair('settings.activeNoteAllowWrite.desc')
    expect(allow?.[0]).toContain('允许面板当前连接的 DSH 会话直接写入当前 Vault')
    expect(allow?.[0]).toContain('AI 修改或新建文件时可直接落盘')
    expect(allow?.[0]).toContain('与「自动关联当前笔记」独立')
    expect(allow?.[0]?.length ?? 999).toBeLessThan(180)
    expect(allow?.[1]).toContain('independent of “Associate the current note”')
    expect(allow?.[1]?.length ?? 999).toBeLessThan(380)
    const bridge = i18nPair('settings.section.send.desc')
    expect(bridge?.[0]).toContain('官方补丁层加载')
    expect(bridge?.[0]).toContain('约 10 秒失效')
    expect(bridge?.[0]?.length ?? 999).toBeLessThan(180)
    expect(bridge?.[1]).toContain('official patch layer')
    expect(bridge?.[1]).toContain('about 10 seconds after disconnect')
    expect(bridge?.[1]?.length ?? 999).toBeLessThan(380)
  })

  it('v2.9.0 服务地址 / 协议 / TLS / 测试连接文案齐备（缺键设置页会显示裸键名）', () => {
    for (const key of [
      'settings.host.title', 'settings.host.desc', 'settings.host.invalid', 'settings.host.lanWarn',
      'settings.scheme.title', 'settings.scheme.desc', 'settings.scheme.http', 'settings.scheme.https',
      'settings.tlsCert.title', 'settings.tlsKey.title',
      'settings.tlsCa.title', 'settings.tlsCa.desc', 'settings.tlsCa.placeholder',
      'settings.tls.trustHint', 'settings.tls.missingWarn', 'settings.tls.needPair',
      'settings.section.send.desc',
      'settings.conn.title', 'settings.conn.test', 'settings.conn.testing', 'settings.conn.ok', 'settings.conn.http',
      'settings.conn.refused', 'settings.conn.timeout', 'settings.conn.tlsUntrusted', 'settings.conn.tlsChainUntrusted', 'settings.conn.tlsAltname',
      'settings.conn.tlsExpired', 'settings.conn.tlsOther', 'settings.conn.other',
      'diag.endpoint',
    ]) {
      expect(i18nPair(key), `缺键 ${key}`).toBeTruthy()
    }
  })

  it('v3.3.3 服务运行与 Profile 说明精简：只保留功能语义，不教参数/内部实现', () => {
    const keys = [
      'settings.host.desc', 'settings.port.desc', 'settings.scheme.desc',
      'settings.tlsCa.desc',
      'settings.tls.trustHint', 'settings.tls.missingWarn', 'settings.tls.needPair',
      'settings.command.hint', 'settings.command.hostMismatch', 'settings.cwd.desc',
      'settings.autoStart.desc', 'settings.detached.desc', 'settings.readyTimeout.desc',
      'settings.endpoint.summary', 'settings.mobile.desc',
      'settings.profile.pickDesc', 'settings.profile.newNameDesc', 'settings.profile.desc',
      'settings.dshHome.desc', 'settings.dshHome.warn', 'settings.profile.warnPort', 'settings.profile.warnCmdMismatch',
    ]
    for (const key of keys) {
      const pair = i18nPair(key)
      expect(pair, `缺键 ${key}`).toBeTruthy()
      expect(pair?.[0]?.length ?? 999, `${key} 中文长度`).toBeLessThan(110)
      expect(pair?.[1]?.length ?? 999, `${key} 英文长度`).toBeLessThan(260)
      expect(pair?.[0] ?? '', `${key} 中文不应教命令行参数`).not.toContain('--tls-cert')
    }
    expect(i18nPair('settings.scheme.desc')?.[0]).toBe('服务协议：HTTP 或 HTTPS；HTTPS 需填写证书与私钥。')
    expect(i18nPair('settings.host.desc')?.[0]).toContain('默认仅本机可访问')
    expect(i18nPair('settings.dshHome.desc')?.[0]).toContain('{current}')
    expect(i18nPair('settings.readyTimeout.desc')?.[0]).toContain('{s}')
    expect(i18nPair('settings.command.hint.endpoint')).toBeUndefined()
  })

  it('v2.9.0 离线文案改用 {addr}：中文 api.notRunning 仍含「DSH 服务未运行」，超时 / 进程退出措辞不变', () => {
    applyLocale('zh')
    // 端点化后错误文案统一带具体地址（不再写死 127.0.0.1:{port}）
    expect(t('api.notRunning', { addr: 'http://[::1]:3080', port: '3080' })).toContain('DSH 服务未运行')
    expect(t('api.notRunning', { addr: 'http://[::1]:3080' })).toContain('http://[::1]:3080')
    expect(t('svc.offline', { addr: 'http://192.168.1.5:3080' })).toContain('http://192.168.1.5:3080')
    expect(t('svc.stopped', { addr: 'http://192.168.1.5:3080' })).toContain('进程退出')
    expect(t('svc.timeout', { sec: '60' })).toContain('超时')
    expect(t('svc.exited', { code: '1' })).toContain('进程已退出')
    applyLocale('en')
    expect(t('api.notRunning', { addr: 'https://127.0.0.1:3443' })).toContain('not running')
  })

  it('v3.3.9 PEM 证书/私钥路径仅保留标题；有额外语义的 CA 说明继续保留', () => {
    const settings = readFileSync(join(process.cwd(), 'src', 'settings.ts'), 'utf8')
    expect(settings).not.toContain("t('settings.tlsCert.desc')")
    expect(settings).not.toContain("t('settings.tlsKey.desc')")
    expect(settings).toContain("t('settings.tlsCa.desc')")
    expect(i18nPair('settings.tlsCert.desc')).toBeUndefined()
    expect(i18nPair('settings.tlsKey.desc')).toBeUndefined()
    expect(i18nPair('settings.tlsCa.desc')).toBeTruthy()
  })
})

/**
 * 引用侧护栏（v2.8.6）：上面几项机检都只看词典内部，抓不到「代码引用了一个不存在的键」——
 * t() 对未收录键**原样返回**，界面于是显示裸键名。本轮补「会话修复」按钮文案时发现
 * `settings.repair.btn` 自始就没进词典：设置页那颗按钮一直显示字面量 settings.repair.btn。
 * 故反向扫描 src/*.ts 里所有 t('…') 字面量引用，逐个断言键存在。
 */
describe('引用侧机检（代码用到的键必须在词典里，v2.8.6）', () => {
  const srcDir = join(process.cwd(), 'src')
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts') && f !== 'i18n.ts' && !f.endsWith('.d.ts'))

  it('src 下每个 t("key") 字面量都能取到双语文案（漏译＝界面显示裸键名）', () => {
    const refs = new Map<string, string>()
    for (const f of files) {
      const code = readFileSync(join(srcDir, f), 'utf8')
      for (const m of code.matchAll(/\bt\(\s*'([a-zA-Z0-9_.\-]+)'/g)) {
        const k = m[1]
        if (k !== undefined && !refs.has(k)) refs.set(k, f)
      }
    }
    expect(refs.size).toBeGreaterThan(100) // 扫描本身要有覆盖面（防正则失效变成空集中过）
    const missing = [...refs.entries()]
      .filter(([k]) => i18nPair(k) === undefined)
      .map(([k, f]) => `${k}（${f}）`)
    expect(missing, `引用了词典里不存在的键：${missing.join('、')}`).toEqual([])
  })

  it('模板拼接的键族各自仍有多个同族键（整族被删会立刻显形）', () => {
    for (const family of ['compat.tone.', 'compat.verdict.', 'backupRepair.phase.']) {
      const hits = I18N_KEYS.filter((k) => k.startsWith(family))
      expect(hits.length, `键族 ${family}* 只剩 ${String(hits.length)} 个`).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('v3.2.1：备份与修复拆成两个独立功能（一键备份 / 从备份修复）', () => {
  it('两个设置行与各自弹窗文案键齐备', () => {
    for (const key of [
      'settings.backup.title', 'settings.backup.desc', 'settings.backup.btn',
      'settings.repair.title', 'settings.repair.desc', 'settings.repair.btn',
      'backupOnly.confirmTitle', 'backupOnly.confirmLead', 'backupOnly.confirmIntro', 'backupOnly.confirmStepsTitle',
      'backupOnly.confirmSteps', 'backupOnly.confirmWarn', 'backupOnly.confirmBtn',
      'backupOnly.progressTitle', 'backupOnly.progressDesc', 'backupOnly.phase.copy',
      'backupOnly.result.title', 'backupOnly.result.failTitle', 'backupOnly.result.error', 'backupOnly.result.dir',
      'backupOnly.result.stats', 'backupOnly.result.hint', 'backupOnly.result.copy', 'backupOnly.result.copied',
      'repairFromBackup.title', 'repairFromBackup.lead', 'repairFromBackup.context', 'repairFromBackup.dirLabel',
      'repairFromBackup.placeholder', 'repairFromBackup.listTitle', 'repairFromBackup.listEmpty',
      'repairFromBackup.entryCount', 'repairFromBackup.probe.empty', 'repairFromBackup.probe.ok',
      'repairFromBackup.probe.configAndSessions', 'repairFromBackup.probe.sessionsOnly',
      'repairFromBackup.err.empty', 'repairFromBackup.err.missing', 'repairFromBackup.err.notDir',
      'repairFromBackup.err.emptyDir', 'repairFromBackup.err.notBackup',
      'repairFromBackup.hint', 'repairFromBackup.confirm',
      'backupRepair.backup.timeUnknown', 'backupRepair.backup.kindManual', 'backupRepair.backup.kindPreUpgrade',
      'backupRepair.backup.kindFull', 'backupRepair.backup.kindLegacy', 'backupRepair.result.source',
    ]) {
      expect(i18nPair(key), `缺键 ${key}`).toBeTruthy()
    }
  })

  it('旧的合并入口键已删除（防止设置页/弹窗又引用回来）', () => {
    for (const dead of ['settings.backupRepair.title', 'settings.backupRepair.desc', 'settings.backupRepair.btn', 'backupRepair.confirmTitle']) {
      expect(i18nPair(dead), `应已删除 ${dead}`).toBeUndefined()
    }
  })
})

/**
 * v2.9.1「远程访问配置」：设置页一行 + 帮助/预检/成功三个弹窗 + 恢复默认确认弹窗。
 * 键名与 spec §6/§11 逐一对齐；长句分条数、风险/限制措辞、示例步骤与结果可操作性都在这里钉死。
 */
describe('v2.9.1 远程访问配置 / 手机远程访问示例 / 恢复默认（键齐备 + 文案约束）', () => {
  const keys = [
    // 设置页行
    'settings.mobile.title', 'settings.mobile.desc', 'settings.mobile.helpLink',
    'settings.mobile.btn', 'settings.mobile.btnBusy', 'settings.mobile.resetBtn',
    // 帮助弹窗（示例式：场景 / 前置 / 会替你做的事 / 示例步骤 / 示例结果 / 边界与风险）
    'mobile.help.title', 'mobile.help.intro', 'mobile.help.sceneTitle', 'mobile.help.scene',
    'mobile.help.requires', 'mobile.help.keepAwake', 'mobile.help.does.title', 'mobile.help.does',
    'mobile.help.tokenTitle', 'mobile.help.tokenFlow',
    'mobile.help.resultTitle', 'mobile.help.result',
    'mobile.help.limits.title', 'mobile.help.limits',
    // 预检弹窗
    'mobile.intro.title', 'mobile.intro.riskTitle', 'mobile.intro.risk',
    'mobile.intro.stepsTitle', 'mobile.intro.steps', 'mobile.intro.note', 'mobile.intro.confirm',
    // 成功弹窗
    'mobile.done.title', 'mobile.done.files', 'mobile.done.rootCa', 'mobile.done.windows',
    'mobile.done.windowsAuto', 'mobile.done.trustFail',
    'mobile.done.iosTitle', 'mobile.done.ios', 'mobile.done.androidTitle', 'mobile.done.android',
    'mobile.done.nextToken', 'mobile.done.restart', 'mobile.done.later', 'mobile.done.laterHint',
    // 错误（main 错误码/原始 message 的本地化映射）
    'mobile.err.noLan', 'mobile.err.desktop', 'mobile.err.customHost', 'mobile.err.customTls', 'mobile.err.gen', 'mobile.err.busy',
    // 恢复默认（§11）
    'reset.title', 'reset.body', 'reset.confirm', 'reset.done', 'reset.alreadyDefault',
    // v2.9.2：启动命令与端点不一致告警 + 复制 token 链接
    'settings.command.hostMismatch', 'settings.browser.copyToken',
    'notice.tokenCopied', 'notice.tokenMissing', 'notice.tokenCopyFail',
  ]

  it('§6/§11 新增键全部齐备（缺一个设置页或弹窗就显示裸键名）', () => {
    const missing = keys.filter((k) => i18nPair(k) === undefined)
    expect(missing, `缺键：${missing.join(', ')}`).toEqual([])
  })

  it('长句按 \\n 分条且中英条数一致（弹窗逐条渲染成 li/ol，行数不一致就有一侧丢内容）', () => {
    const expected: Record<string, number> = {
      'mobile.help.scene': 2,
      'mobile.help.does': 5,
      'mobile.help.tokenFlow': 6,
      'mobile.help.result': 2,
      'mobile.help.limits': 3,
      'mobile.intro.risk': 6,
      'mobile.intro.steps': 4,
      'mobile.done.ios': 6,
      'mobile.done.android': 5,
      'reset.body': 7,
    }
    for (const [key, count] of Object.entries(expected)) {
      const pair = i18nPair(key)
      expect(pair, `缺键 ${key}`).toBeTruthy()
      if (!pair) continue
      for (const side of pair) {
        const lines = side.split('\n').filter((line) => line.trim() !== '')
        expect(lines.length, `${key} 的分条数`).toBe(count)
      }
    }
  })

  it('设置页行名与帮助链接已改为「远程访问配置 / 手机远程访问示例」（功能名不再叫「手机访问配置」）', () => {
    const [zhTitle, enTitle] = i18nPair('settings.mobile.title') ?? ['', '']
    expect(zhTitle).toBe('远程访问配置')
    expect(enTitle).toBe('Remote access setup')
    expect(zhTitle).not.toContain('手机访问配置')
    const [zhLink, enLink] = i18nPair('settings.mobile.helpLink') ?? ['', '']
    expect(zhLink).toBe('手机远程访问示例')
    expect(enLink).toBe('Phone remote-access example')
    // 帮助弹窗标题同时点明「远程访问配置」与「手机远程访问示例」两个定位
    const [zhHelpTitle, enHelpTitle] = i18nPair('mobile.help.title') ?? ['', '']
    expect(zhHelpTitle).toContain('远程访问配置')
    expect(zhHelpTitle).toContain('手机远程访问示例')
    expect(enHelpTitle).toMatch(/remote access setup/i)
    expect(enHelpTitle).toMatch(/phone remote-access example/i)
    // 行描述写清远程访问受众：同一局域网内的手机 / 平板 / 其它电脑
    const [zhDesc, enDesc] = i18nPair('settings.mobile.desc') ?? ['', '']
    expect(zhDesc).toContain('局域网')
    expect(zhDesc).toMatch(/手机|平板|电脑/)
    expect(enDesc).toMatch(/LAN/)
    expect(enDesc).toMatch(/phones|tablets|computers/i)
    // 生成 / 成功弹窗标题随功能名同步改名，避免同一功能出现两个名字
    for (const key of ['mobile.intro.title', 'mobile.done.title', 'mobile.done.nextToken']) {
      const pair = i18nPair(key)
      expect(pair, `缺键 ${key}`).toBeTruthy()
      for (const side of pair ?? []) expect(side).not.toContain('手机访问配置')
    }
    expect(i18nPair('mobile.intro.title')?.[0]).toContain('远程访问配置')
    expect(i18nPair('mobile.done.title')?.[0]).toContain('远程访问配置')
  })

  it('示例场景写明「在客厅用手机继续电脑上正在跑的会话」，且不夹带「不想装 Obsidian」旧诉求', () => {
    const [zh, en] = i18nPair('mobile.help.scene') ?? ['', '']
    expect(zh).toContain('客厅')
    expect(zh).toMatch(/手机/)
    expect(zh).toMatch(/同一个家庭 Wi-Fi|同一 Wi-Fi/)
    expect(en).toMatch(/living room/i)
    expect(en).toMatch(/same home Wi-Fi/i)
    const scenes = (i18nPair('mobile.help.scene') ?? ['', '']).join('\\n')
    expect(scenes).not.toMatch(/Obsidian/i)
  })

  it('示例结果写明「与电脑相同的 DSH 界面」、cookie 记住登录、之后可用不带 token 的地址', () => {
    const [zh, en] = i18nPair('mobile.help.result') ?? ['', '']
    expect(zh).toContain('相同的 DSH 界面')
    expect(zh).toContain('cookie')
    expect(zh).toMatch(/不带 token 的地址/)
    expect(en).toMatch(/same DSH interface/i)
    expect(en).toContain('cookie')
    expect(en).toMatch(/tokenless address/i)
  })

  it('示例边界与风险保留必须的技术事实：自签证书 / rootCA.pem / 同一局域网 / 恢复默认端点不撤销信任', () => {
    const requires = (i18nPair('mobile.help.requires') ?? ['', '']).join('\\n')
    expect(requires).toContain('0.2.1-rc.2')
    expect(requires).toMatch(/局域网/)
    const does = (i18nPair('mobile.help.does') ?? ['', '']).join('\\n')
    expect(does).toMatch(/自签证书/)
    expect(does).toContain('rootCA.pem')
    const limits = (i18nPair('mobile.help.limits') ?? ['', '']).join('\\n')
    expect(limits).toMatch(/内嵌面板/)
    expect(limits).toContain('恢复默认端点')
    expect(limits).toMatch(/不会移除.*证书信任/)
    // token 等同钥匙：示例步骤末条必须写明不外传
    const tokenFlow = (i18nPair('mobile.help.tokenFlow') ?? ['', '']).join('\\n')
    expect(tokenFlow).toMatch(/token 链接等同于这台电脑的钥匙/)
  })

  it('风险文案覆盖四类后果：局域网暴露 / token 等同钥匙 / 私钥勿外发 / 覆盖四项设置', () => {
    const pair = i18nPair('mobile.intro.risk')
    expect(pair).toBeTruthy()
    for (const side of pair ?? []) {
      expect(side).toMatch(/局域网|subnet|LAN/)
      expect(side.toLowerCase()).toContain('token')
      expect(side).toMatch(/私钥|private key/i)
      expect(side).toMatch(/覆盖|overwrit/i)
    }
  })

  it('恢复默认写清「只回退设置、不删证书、不撤销信任」（避免用户以为点了就断开信任）', () => {
    const [zh, en] = i18nPair('reset.body') ?? ['', '']
    expect(zh).toContain('不会删除')
    expect(zh).toContain('信任')
    expect(en).toMatch(/not deleted/i)
    expect(en).toMatch(/trust/i)
    // v2.9.3：回退后自动重启服务、面板回默认地址；外部浏览器旧页面需手动关掉（插件改不了别人标签页）
    expect(zh).toMatch(/自动重启服务/)
    expect(en).toMatch(/restarts the service automatically/i)
    expect(zh).toMatch(/浏览器里已打开的旧页面/)
    expect(en).toMatch(/external browser tab/i)
    const [zhDone, enDone] = i18nPair('reset.done') ?? ['', '']
    expect(zhDone).toMatch(/自动重启|已切回 127\.0\.0\.1/)
    expect(enDone).toMatch(/restarted automatically|back on 127\.0\.0\.1/i)
    // 已是默认端点时给出的是「无需恢复」结论，而不是再弹一次确认
    expect(i18nPair('reset.alreadyDefault')?.[0]).toContain('默认')
    // 用户定案：按钮与标题叫「恢复默认端点」（不是笼统的「恢复默认设置」）
    expect(i18nPair('settings.mobile.resetBtn')?.[0]).toContain('端点')
    expect(i18nPair('reset.title')?.[0]).toContain('端点')
  })

  it('示例期间要求电脑保持运行且不睡眠（手机远程访问的前提）', () => {
    const [zh, en] = i18nPair('mobile.help.keepAwake') ?? ['', '']
    expect(zh).toMatch(/睡眠|休眠/)
    expect(zh).toMatch(/保持开机|持续运行|DSH 服务/)
    expect(en).toMatch(/sleep/i)
    expect(en).toMatch(/powered on|running/i)
  })

  it('示例步骤覆盖生成 → 信任 rootCA.pem → 重启 → 复制 token 链接 → 手机打开（在流程内，而不是只给网址）', () => {
    const [zh, en] = i18nPair('mobile.help.tokenFlow') ?? ['', '']
    // 第 1 步必须在电脑上点「生成并填入」（示例的起点）
    expect(zh).toContain('生成并填入')
    expect(en).toMatch(/Generate & fill/)
    // token 获取路径两条：插件「在浏览器打开 DSH」的地址栏 / 启动日志 dsh web: 行
    expect(zh).toContain('在浏览器打开 DSH')
    expect(zh).toContain('dsh web:')
    expect(zh).toContain('dsh-web-out-')
    expect(en).toMatch(/Open DSH in browser/i)
    expect(en).toContain('dsh web:')
    expect(en).toContain('dsh-web-out-')
    // token 获取路径两条：插件「在浏览器打开 DSH」的地址栏 / 启动日志 dsh web: 行
    expect(zh).toContain('在浏览器打开 DSH')
    expect(zh).toContain('dsh web:')
    expect(zh).toContain('dsh-web-out-')
    expect(en).toMatch(/Open DSH in browser/i)
    expect(en).toContain('dsh web:')
    expect(en).toContain('dsh-web-out-')
    // token 会随进程重启变化，必须提示重新获取
    expect(zh).toMatch(/重新生成/)
    expect(en).toMatch(/regenerated/i)
    // 流程必须把手机侧（同 Wi-Fi / 安装 CA / 打开链接）包含进去
    expect(zh).toMatch(/相同的 Wi-Fi|同一 Wi-Fi/)
    expect(zh).toContain('rootCA.pem')
    expect(zh).toMatch(/证书信任设置/)
    expect(en).toMatch(/same Wi-Fi/i)
    expect(en).toContain('rootCA.pem')
    expect(en).toMatch(/Certificate Trust Settings/i)
    // v2.9.2：优先「复制 token 链接」按钮；并明确浏览器跳转后地址栏会丢 token（手机 401 的根因）
    expect(zh).toContain('复制 token 链接')
    expect(en).toMatch(/Copy token link/i)
    expect(zh).toMatch(/地址栏.*token|丢.*token/)
    expect(en).toMatch(/drops the token|address bar/i)
  })

  it('iOS / 安卓两套步骤具体可操作（真实系统菜单关键字，且互不复制）', () => {
    const [zhIos, enIos] = i18nPair('mobile.done.ios') ?? ['', '']
    const [zhAndroid, enAndroid] = i18nPair('mobile.done.android') ?? ['', '']
    expect(zhIos).toContain('证书信任设置')
    expect(enIos).toMatch(/Certificate Trust Settings/i)
    expect(zhAndroid).toMatch(/CA 证书|安装证书/)
    expect(enAndroid).toMatch(/CA certificate/i)
    // 两端都要交代「同一 Wi-Fi」与 token 链接（token 链接由 mobile.done.nextToken 单独说明）
    for (const side of [zhIos, zhAndroid]) expect(side).toContain('Wi-Fi')
    for (const side of [enIos, enAndroid]) expect(side).toContain('Wi-Fi')
    expect(i18nPair('mobile.done.nextToken')?.[0]).toContain('token')
  })
})

/**
 * v2.9.5 内嵌面板「回退到适配版本」按钮（view.ts / main.ts 引用）：9 个键逐字固定，
 * 中英两侧占位符必须一致——少一个 {v}/{cur}/{range}/{err} 运行时就会露出花括号。
 */
describe('v2.9.5 回退到适配版本 DSH（view.blocked.fallback* 键齐备 + 占位符一致）', () => {
  const varsOf = (s: string): string => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort().join(',')

  it('9 个键齐备，且中英两侧占位符集合一致', () => {
    const keys = [
      'view.blocked.fallback', 'view.blocked.fallbackHint', 'view.blocked.fallbackConfirmBody',
      'view.blocked.fallbackConfirm', 'view.blocked.fallbackCancel', 'view.blocked.fallbackRunning',
      'view.blocked.fallbackFail', 'view.blocked.fallbackSame', 'view.blocked.fallbackDone',
    ]
    const missing = keys.filter((k) => i18nPair(k) === undefined)
    expect(missing, `缺键：${missing.join(', ')}`).toEqual([])
    for (const key of keys) {
      const pair = i18nPair(key)
      if (!pair) continue
      expect(varsOf(pair[0]), `${key} 中英占位符不一致`).toBe(varsOf(pair[1]))
    }
  })

  it('关键占位符落在正确键上（{v} 版本号 / {cur} 当前版本 / {range} 适配区间 / {err} 错误）', () => {
    const expectVars = (key: string, expected: string[]): void => {
      for (const side of i18nPair(key) ?? []) {
        const vars = (side.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).map((v) => v.slice(1, -1)).sort()
        expect(vars).toEqual([...expected].sort())
      }
    }
    expectVars('view.blocked.fallback', ['v'])
    expectVars('view.blocked.fallbackHint', ['cur', 'range', 'v'])
    expectVars('view.blocked.fallbackConfirmBody', ['v'])
    expectVars('view.blocked.fallbackRunning', ['v'])
    expectVars('view.blocked.fallbackFail', ['err', 'v'])
    expectVars('view.blocked.fallbackSame', ['v'])
    expectVars('view.blocked.fallbackDone', ['v'])
    // 两个无占位符的按钮：确认回退 / 取消（取消复用 modal.cancel 的语义）
    expect(i18nPair('view.blocked.fallbackConfirm')?.[0]).toContain('回退')
    expect(i18nPair('view.blocked.fallbackCancel')?.[0]).toBe('取消')
  })
})
