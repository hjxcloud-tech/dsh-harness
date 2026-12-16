#!/usr/bin/env node
/**
 * v3.2.2 真机端到端验证：真实 Obsidian + 当前构建的插件 + 真实 DSH（独立 DSH_HOME）。
 *
 * 用法：node scripts/verify-obsidian-parent-exit-e2e.mjs [--keep]
 * 环境：Windows、Obsidian.exe、可用的全局 dsh；本脚本只使用隔离 user-data-dir / vault /
 * DSH_HOME 与端口 3197（detached=false）/3198（detached=true），不触碰用户正在使用的 vault 与 3080。
 *
 * 场景 A（detached=false）：打开 DSH 面板 → 等 DSH 就绪并 armed(mode=watch) → 调 CloseMainWindow
 *   模拟点击窗口关闭 → 断言 Obsidian 主进程退出后 DSH node、cmd 全部退出、端口关闭、守护日志记录
 *   parent-exit-detected / emit-SIGTERM / exit code=0，且 onunload 未触发（非 taskkill 路径）。
 * 场景 B（detached=true）：同样关闭 Obsidian → 断言 DSH 仍存活、端口仍可连、守护无退出事件。
 * 结束后清理测试进程（--keep 不删临时目录，便于查看日志）。
 */
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const project = path.resolve(here, '..')
const vaultRoot = path.resolve(project, '..', '..')
const keep = process.argv.includes('--keep')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const root = path.join(process.env.TEMP || '/tmp', 'dsh-obsidian-exit-e2e', stamp)
const OBSIDIAN = process.env.OBSIDIAN_EXE || 'D:\\Software\\OB\\Obsidian\\Obsidian.exe'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const guardLogFile = path.join(process.env.TEMP || '/tmp', 'dsh-obsidian-parent-guard.log')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail ? ' — ' + detail : ''}`)
}
function step(message) {
  console.log(`\n=== ${message} ===`)
}

function isAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Boolean(error && error.code === 'EPERM')
  }
}

function probePort(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    setTimeout(() => done(false), timeoutMs)
  })
}

function ps(script) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    })
  } catch (error) {
    return String((error && error.stdout) || (error && error.message) || '')
  }
}

function listProcesses() {
  const out = ps(
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('Obsidian.exe','wscript.exe','cmd.exe','node.exe') } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
  )
  try {
    const value = JSON.parse(out.trim())
    return Array.isArray(value) ? value : [value]
  } catch {
    return []
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function taskkill(pid) {
  if (!pid) return
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } catch {
    // 已退出
  }
}

function killTree(rootPid) {
  if (!rootPid) return
  taskkill(rootPid)
}

function copyPluginAssets(targetDir) {
  fs.mkdirSync(path.join(targetDir, '.obsidian', 'plugins', 'dsh-harness'), { recursive: true })
  for (const file of ['main.js', 'manifest.json', 'styles.css']) {
    fs.copyFileSync(path.join(project, file), path.join(targetDir, '.obsidian', 'plugins', 'dsh-harness', file))
  }
}

function makeScenario(name, port, detached, cdpPort) {
  const dir = path.join(root, name)
  const vault = path.join(dir, 'vault')
  const userData = path.join(dir, 'userdata')
  const home = path.join(dir, 'home')
  fs.mkdirSync(userData, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  copyPluginAssets(vault)
  // 以本机现有插件 data.json 为字段模板（nodeRuntime 等），仅覆盖隔离测试所需键。
  let template = {}
  try {
    template = JSON.parse(fs.readFileSync(path.join(vaultRoot, '.obsidian', 'plugins', 'dsh-harness', 'data.json'), 'utf8'))
  } catch {
    template = {}
  }
  const nodeExe = process.execPath
  const nodeBinDir = path.dirname(nodeExe)
  const data = {
    ...template,
    port,
    serviceHost: '127.0.0.1',
    serviceScheme: 'http',
    tlsCertPath: '',
    tlsKeyPath: '',
    startupCommand: 'dsh web --port {port} --no-open',
    startupCwd: vault,
    dshHome: home,
    profile: 'web',
    autoStart: true,
    detached,
    readyTimeoutSec: 300,
    bridgeEnabled: false,
    activeFileContext: false,
    openPanelOnSend: false,
    autoCheckUpdates: false,
    nodeRuntime: {
      ...(template.nodeRuntime || {}),
      version: process.version.replace(/^v/, ''),
      nodeExe,
      binDir: nodeBinDir,
      npmExe: path.join(nodeBinDir, 'npm.cmd'),
      managed: true,
      source: 'managed',
    },
  }
  fs.writeFileSync(path.join(vault, '.obsidian', 'plugins', 'dsh-harness', 'data.json'), JSON.stringify(data, null, 2), 'utf8')
  fs.writeFileSync(path.join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify(['dsh-harness']), 'utf8')
  fs.writeFileSync(path.join(vault, '.obsidian', 'app.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(vault, 'hello.md'), '# parent guard e2e\n', 'utf8')
  const id = crypto.randomBytes(8).toString('hex')
  fs.writeFileSync(
    path.join(userData, 'obsidian.json'),
    // updateDisabled：隔离测试实例不自动下载/安装 Obsidian 更新（否则更新提示/自动重启会干扰关闭动作）
    JSON.stringify({ vaults: { [id]: { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }),
    'utf8',
  )
  return { name, port, detached, cdpPort, dir, vault, userData, home, child: null }
}

async function openCdpPage(cdpPort) {
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      // 还没起来
    }
  }
  return null
}

async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  try {
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP evaluate timeout')), 20000)
      ws.onmessage = (event) => {
        let message
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (message.id === 1) {
          clearTimeout(timer)
          resolve(message)
        }
      }
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
    if (reply.result && reply.result.exceptionDetails) {
      const details = reply.result.exceptionDetails
      return { error: (details.exception && details.exception.description) || details.text || 'exception' }
    }
    return reply.result && reply.result.result ? reply.result.result.value : undefined
  } finally {
    ws.close()
  }
}

async function waitPluginReady(cdpPort) {
  let lastDebug = ''
  // 有界等待（约 23 秒）：沙盒/受管环境若打不开插件就失败退出，不无限重试
  for (let i = 0; i < 45; i++) {
    await sleep(500)
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (!page) continue
      const raw = await evaluate(
        page.webSocketDebuggerUrl,
        "JSON.stringify({ ready: typeof app !== 'undefined' && !!app.plugins && !!app.plugins.plugins && !!app.plugins.plugins['dsh-harness'], version: typeof app !== 'undefined' && app.plugins.plugins['dsh-harness'] ? app.plugins.plugins['dsh-harness'].manifest.version : '', pid: typeof process !== 'undefined' ? process.pid : null, ppid: typeof process !== 'undefined' ? process.ppid : null, type: typeof process !== 'undefined' ? process.type : null })",
      )
      if (typeof raw === 'string') {
        const info = JSON.parse(raw)
        if (info.ready) return { ...info, wsUrl: page.webSocketDebuggerUrl }
        lastDebug = raw
        // 隔离 vault 首次打开时 Obsidian 会询问是否信任仓库作者并启用插件；
        // 这是测试自建的 vault（仅含当前构建的 dsh-harness），由脚本点击「信任仓库作者并启用插件」。
        const trusted = await evaluate(
          page.webSocketDebuggerUrl,
          "(function(){var bs=Array.prototype.slice.call(document.querySelectorAll('button'));var b=bs.find(function(x){return /信任仓库作者并启用插件|Trust author and enable plugins|Trust author/i.test(x.textContent||'')});if(b){b.click();return 'clicked:'+String(b.textContent||'').trim()}return 'none'})()",
        )
        if (typeof trusted === 'string' && trusted.startsWith('clicked:')) {
          console.log(`  [waitPluginReady:${cdpPort}] ${trusted}`)
        }
      } else {
        lastDebug = JSON.stringify(raw)
      }
    } catch (error) {
      lastDebug = String((error && error.message) || error)
      // 继续等
    }
    if (i > 0 && i % 20 === 0) console.log(`  [waitPluginReady:${cdpPort}] ${lastDebug.slice(0, 200)}`)
  }
  console.log(`  [waitPluginReady:${cdpPort}] 超时：${lastDebug.slice(0, 300)}`)
  return null
}

function relevantProcesses(procs, port) {
  const byPid = new Map(procs.map((p) => [p.ProcessId, p]))
  const result = new Set()
  // 只取「本场景 DSH 的进程树」：从命令行含 --port <port> 的 cmd/node 向上找到
  // dsh-launch-*.vbs 的 wscript 树根为止（不越过 wscript 继续上溯到 Obsidian/测试脚本，
  // 否则会把用户当前 3080 的 DSH 也卷进“相关进程”）。随后展开树根的所有后代。
  const addWithAncestors = (proc) => {
    let cur = proc
    for (let depth = 0; cur && depth < 6; depth++) {
      result.add(cur.ProcessId)
      if (cur.Name === 'wscript.exe') break
      cur = byPid.get(cur.ParentProcessId)
    }
  }
  for (const proc of procs) {
    if (proc.CommandLine && proc.CommandLine.includes(`--port ${port}`)) addWithAncestors(proc)
  }
  const expand = (pid) => {
    if (!byPid.has(pid)) return
    for (const proc of procs) if (proc.ParentProcessId === pid) expand(proc.ProcessId)
  }
  for (const pid of [...result]) expand(pid)
  return procs.filter((p) => result.has(p.ProcessId))
}

async function closeObsidian(scenario, mainPid) {
  const result = ps(`(Get-Process -Id ${mainPid}).CloseMainWindow()`).trim()
  const closedAt = Date.now()
  let exited = false
  for (let i = 0; i < 80; i++) {
    await sleep(250)
    if (!isAlive(mainPid) || (scenario.child && scenario.child.exitCode !== null)) {
      exited = true
      break
    }
  }
  return { result, exited, closedAt }
}

let activeScenario = null
const allScenarios = []

async function runScenario({ name, port, detached, cdpPort, expectExit, expectedMode }) {
  step(`场景 ${name}：detached=${String(detached)}，端口 ${port}，CDP ${cdpPort}`)
  const scenario = makeScenario(name, port, detached, cdpPort)
  allScenarios.push(scenario)
  activeScenario = scenario
  const child = spawn(OBSIDIAN, [`--user-data-dir=${scenario.userData}`, `--remote-debugging-port=${cdpPort}`], {
    stdio: 'ignore',
    windowsHide: false,
    // cwd 放测试目录：万一插件按相对路径写启动日志，产物也只落在临时目录，不污染源码仓库
    cwd: scenario.dir,
  })
  scenario.child = child
  const mainPid = child.pid
  await sleep(800)
  const info = await waitPluginReady(cdpPort)
  check(`${name}: 隔离 Obsidian 加载当前构建插件`, Boolean(info), info ? `renderer pid=${info.pid} ppid=${info.ppid} plugin=${info.version}` : 'CDP/插件未就绪')
  if (!info) return false
  check(`${name}: renderer 的 process.ppid 即 Obsidian 主进程 PID`, info.ppid === mainPid && info.type === 'renderer', `ppid=${info.ppid} main=${mainPid} type=${info.type}`)
  const openResult = await evaluate(info.wsUrl, "app.plugins.plugins['dsh-harness'].openView().then(() => 'ok').catch((e) => 'ERR ' + e.message)")
  check(`${name}: 打开 DSH 面板（触发自动启动）`, openResult === 'ok', String(openResult))
  let ready = false
  let before = []
  let related = []
  let dshNode = null
  let dshCmd = null
  let wscript = null
  let guardArmedLine = ''
  // 有界等待（最多约 60 秒）；未就绪立即判失败并交给清理
  for (let i = 0; i < 120; i++) {
    await sleep(500)
    if (await probePort(port)) {
      ready = true
      break
    }
  }
  check(`${name}: 真实 DSH 在隔离 DSH_HOME 下就绪（端口可连）`, ready)
  if (!ready) return false
  // 给守护日志一点落盘时间并确认确实是本场景的 DSH 主进程
  for (let i = 0; i < 20; i++) {
    before = listProcesses()
    related = relevantProcesses(before, port)
    dshNode = related.find((p) => p.Name === 'node.exe' && p.CommandLine && p.CommandLine.includes('--port ' + port) && p.CommandLine.includes('bin.js'))
    dshCmd = related.find((p) => p.Name === 'cmd.exe' && p.CommandLine && p.CommandLine.includes('--port ' + port))
    const nodePid = dshNode ? String(dshNode.ProcessId) : ''
    guardArmedLine = readText(guardLogFile)
      .split(/\r?\n/)
      .find((line) => nodePid !== '' && line.includes('pid=' + nodePid + ' ') && line.includes('armed ')) || ''
    if (guardArmedLine !== '') break
    await sleep(250)
  }
  wscript = related.find((p) => p.Name === 'wscript.exe')
  check(`${name}: 进程树为 Obsidian 主进程 ${mainPid} → wscript → cmd → node（DSH）`, Boolean(mainPid && wscript && dshCmd && dshNode), related.map((p) => `${p.ProcessId}:${p.Name}`).join(' | '))
  check(`${name}: 守护日志 armed（mode=${expectedMode}，parentPid=${mainPid}）`, guardArmedLine.includes(`mode=${expectedMode}`) && guardArmedLine.includes(`parentPid=${mainPid} `), guardArmedLine)
  check(`${name}: 隔离 DSH_HOME 实际生效（profiles/web 已生成）`, fs.existsSync(path.join(scenario.home, 'profiles', 'web')), path.join(scenario.home, 'profiles', 'web'))
  const diagFile = path.join(scenario.vault, '.obsidian', 'plugins', 'dsh-harness', 'dsh-panel-diag.log')
  const diagBefore = readText(diagFile)
  const record = {
    name,
    mainPid,
    rendererPid: info.pid,
    port,
    dshNodePid: dshNode && dshNode.ProcessId,
    dshCmdPid: dshCmd && dshCmd.ProcessId,
    wscriptPid: wscript && wscript.ProcessId,
    guardLogAtReady: guardArmedLine,
    processTree: related.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name })),
    diagBefore,
  }
  scenario.record = record
  scenario.relatedBefore = related

  const closed = await closeObsidian(scenario, mainPid)
  check(`${name}: CloseMainWindow 发出且 Obsidian 主进程退出`, closed.result.includes('True') && closed.exited, `CloseMainWindow=${closed.result} exited=${closed.exited}`)
  const elapsedAfterClose = () => Date.now() - closed.closedAt

  if (expectExit) {
    let goneAll = false
    for (let i = 0; i < 100; i++) {
      await sleep(150)
      const portOpen = await probePort(port, 250)
      if (!isAlive(record.dshNodePid) && !isAlive(record.dshCmdPid) && !portOpen) {
        goneAll = true
        break
      }
    }
    const sinceClose = elapsedAfterClose()
    const guardLines = readText(guardLogFile).split(/\r?\n/).filter((line) => line.includes('pid=' + String(record.dshNodePid) + ' '))
    const guardText = guardLines.join('\n')
    const diagAfter = readText(diagFile)
    record.elapsedMsAfterObsidianGone = sinceClose
    record.guardLogAfter = guardText
    record.diagAfter = diagAfter
    check(`${name}: DSH node 已退出`, !isAlive(record.dshNodePid), `pid=${record.dshNodePid}`)
    check(`${name}: 隐藏控制台 cmd 已退出`, !isAlive(record.dshCmdPid), `pid=${record.dshCmdPid}`)
    check(`${name}: DSH 端口 ${port} 已释放`, !(await probePort(port, 300)))
    check(`${name}: 无受测进程树残留`, record.processTree.every((p) => !isAlive(p.pid)), record.processTree.map((p) => `${p.pid}:${p.name}`).join(','))
    check(`${name}: 守护日志记录优雅退出（parent-exit-detected + emit-SIGTERM + exit code=0）`, guardText.includes('parent-exit-detected') && guardText.includes('emit-SIGTERM listeners=1') && guardText.includes('exit code=0'), guardLines.slice(-3).join(' || '))
    check(`${name}: onunload 未触发（非 taskkill 路径，由父进程守护完成退出）`, !diagAfter.includes('onunload: dispose service'), diagAfter.slice(-160).replace(/\r?\n/g, ' | '))
  } else {
    // detached=true：等过几个守护轮询周期后确认仍存活
    await sleep(2500)
    const guardLines = readText(guardLogFile).split(/\r?\n/).filter((line) => line.includes('pid=' + String(record.dshNodePid) + ' '))
    const guardText = guardLines.join('\n')
    record.guardLogAfter = guardText
    record.portStillOpen = await probePort(port)
    record.nodeStillAlive = isAlive(record.dshNodePid)
    record.cmdStillAlive = isAlive(record.dshCmdPid)
    check(`${name}: detached=true 关闭 Obsidian 后 DSH node 仍存活`, record.nodeStillAlive, `pid=${record.dshNodePid}`)
    check(`${name}: detached=true 关闭 Obsidian 后端口仍可连`, record.portStillOpen, `port=${port}`)
    check(`${name}: 守护未触发退出（无 parent-exit-detected / emit-SIGTERM）`, !guardText.includes('parent-exit-detected') && !guardText.includes('emit-SIGTERM'), guardLines.slice(-2).join(' || '))
  }
  return results.every((r) => r.ok || !r.name.startsWith(name + ':'))
}

async function cleanupScenario(scenario) {
  if (!scenario) return
  const record = scenario.record || {}
  // 先结束测试用 Obsidian（只按本次启动的主 PID 的进程树）
  if (scenario.child && scenario.child.exitCode === null) taskkill(scenario.child.pid)
  // 再结束本场景的 DSH 树：优先 wscript 树根，其次 cmd / node 的已知 PID
  for (const pid of [record.wscriptPid, record.dshCmdPid, record.dshNodePid]) {
    if (pid && isAlive(pid)) killTree(pid)
  }
  // 兜底：清理命令行明确带本场景 port 的 cmd/node（不会匹配 user 3080 或本脚本自身）
  const after = listProcesses()
  for (const p of after) {
    if (p.CommandLine && p.CommandLine.includes('--port ' + scenario.port) && (p.Name === 'node.exe' || p.Name === 'cmd.exe')) {
      taskkill(p.ProcessId)
    }
  }
  await sleep(300)
}

async function main() {
  console.log(`root=${root}`)
  console.log(`project=${project}`)
  console.log(`obsidian=${OBSIDIAN}`)
  console.log(`guardLog=${guardLogFile}`)
  fs.mkdirSync(root, { recursive: true })
  // 记录开始时用户 3080 的 DSH 主进程，结束时校验未受影响
  const beforeUser = listProcesses()
    .filter((p) => p.Name === 'node.exe' && p.CommandLine && p.CommandLine.includes('--port 3080'))
    .map((p) => p.ProcessId)
  const userObsidian = listProcesses()
    .filter((p) => p.Name === 'Obsidian.exe' && (!p.CommandLine || !p.CommandLine.includes('--type=')))
    .map((p) => p.ProcessId)
  try {
    const firstOk = await runScenario({ name: 'detached-off', port: 3197, detached: false, cdpPort: 9333, expectExit: true, expectedMode: 'watch' })
    await cleanupScenario(allScenarios[allScenarios.length - 1])
    if (firstOk) {
      await runScenario({ name: 'detached-on', port: 3198, detached: true, cdpPort: 9334, expectExit: false, expectedMode: 'detach' })
    } else {
      console.log('第一场景未通过（插件未就绪或 DSH 未退出），跳过 detached=true 场景以免继续占用桌面。')
    }
  } catch (error) {
    console.error('E2E exception:', error)
    results.push({ name: 'unexpected exception', ok: false, detail: String(error && error.stack || error) })
  } finally {
    for (const scenario of allScenarios) await cleanupScenario(scenario)
    await sleep(800)
    const endProcesses = listProcesses()
    check('收尾：端口 3197/3198 无残留 DSH 进程', !endProcesses.some((p) => p.CommandLine && /--port 319[78]\b/.test(p.CommandLine)), '')
    check('收尾：用户正在运行的 3080 DSH 未受影响', beforeUser.every((pid) => isAlive(pid)), `pids=${beforeUser.join(',')}`)
    check('收尾：用户原有 Obsidian 主进程未受影响', userObsidian.every((pid) => isAlive(pid)), `pids=${userObsidian.join(',')}`)
  }
  const summary = {
    time: new Date().toISOString(),
    root,
    guardLogFile,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    scenarios: allScenarios.map((s) => ({
      name: s.name,
      port: s.port,
      detached: s.detached,
      vault: s.vault,
      home: s.home,
      guardLogAtReady: s.record && s.record.guardLogAtReady,
      guardLogAfter: s.record && s.record.guardLogAfter,
      elapsedMsAfterObsidianGone: s.record && s.record.elapsedMsAfterObsidianGone,
      diagAfter: s.record && s.record.diagAfter,
      processTree: s.record && s.record.processTree,
    })),
  }
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.log(`\n===== SUMMARY: ${summary.passed} passed, ${summary.failed} failed =====`)
  console.log(`result=${path.join(root, 'result.json')}`)
  if (!keep) {
    // 只在全部通过且未要求保留时清理临时目录；失败时保留证据
    if (summary.failed === 0) {
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        // 占用时留给系统清理
      }
    }
  }
  process.exit(summary.failed === 0 ? 0 : 1)
}

await main()
