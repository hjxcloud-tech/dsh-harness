/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Node builtin APIs are fully typed by the local tsconfig; the review scanner runs without Node type declarations and flags them as any. */
/**
 * v3.2.2：DSH 父进程守护（Windows「关闭独立常驻后直接关闭 Obsidian，DSH 残留」修复）。
 *
 * 背景：detached=false 时插件经 wscript + 临时 VBS 以隐藏控制台拉起 DSH。直接关闭 Obsidian
 * 时 wscript 随宿主 Job 被回收，而 WScript.Shell.Run 拉起的 cmd.exe → node.exe 不随 Job 退出，
 * 且 onunload 未必触发，于是 DSH 成为孤儿进程。本模块把一段纯 CJS 守护脚本通过
 * NODE_OPTIONS=--require 预加载进 DSH 主进程：
 *   - detached=false（watch）：每 500ms 检查 Obsidian 主进程 PID；消失后
 *     process.emit('SIGTERM') 复用 DSH 自身的优雅退出处理器（释放端口、dispose 应用与子进程），
 *     无监听器或超时则兜底退出；
 *   - detached=true（detach）：不动作，DSH 继续常驻；
 *   - 模式写在一个状态文件里，运行期间切换「进程独立常驻」时改写该文件即可热生效，无需重启 DSH。
 *
 * 设计文档：docs/v3.2.2-父进程守护设计文档.md
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 守护模式：watch＝随宿主退出（detached=false）；detach＝独立常驻（detached=true）。 */
export type ParentGuardMode = 'watch' | 'detach'

/** 守护日志的默认文件名（%TEMP% 下，追加写入；每次退出通常只增数行）。 */
export const PARENT_GUARD_LOG_NAME = 'dsh-obsidian-parent-guard.log'

/** 状态文件里只写 `watch` / `detach`。 */
export const PARENT_GUARD_WATCH: ParentGuardMode = 'watch'
export const PARENT_GUARD_DETACH: ParentGuardMode = 'detach'

/**
 * 守护脚本源码（纯 CJS，只用 node:fs；由 NODE_OPTIONS=--require 预加载）。
 *
 * 不匹配 DSH 入口的 Node 进程（pnpm、DSH 工具 runner 等）直接返回；DSH 子进程经
 * `scrubbedParentEnv()` 剥离 `DSH_*` 环境变量后也拿不到守卫 PID，不会误启用。
 * 文案与字段为诊断日志约定，改动时同步更新 docs/v3.2.2-父进程守护设计文档.md 与测试。
 */
export const PARENT_GUARD_SOURCE = String.raw`'use strict';
/* dsh-harness v3.2.2 parent guard (preloaded via NODE_OPTIONS=--require). */
(function () {
  var fs = require('node:fs');
  var logFile = String(process.env.DSH_OBSIDIAN_GUARD_LOG || '');
  function log(message) {
    if (!logFile) return;
    try {
      fs.appendFileSync(logFile, new Date().toISOString() + ' [parent-guard] pid=' + process.pid + ' ' + message + '\r\n');
    } catch (_) { /* 日志写失败不影响退出逻辑 */ }
  }
  // 只包装 DSH CLI 入口：全局/局部安装 lib/bin.js，或源码仓库 apps/cli/src|lib/bin.ts|js。
  var entry = String(process.argv[1] || '').replace(/\\/g, '/');
  var isDshEntry = /\/@deepseek-ai\/dsh\/lib\/bin\.js$/i.test(entry) || /\/apps\/cli\/(?:src|lib)\/bin\.(?:ts|js)$/i.test(entry);
  if (!isDshEntry) return;
  var parentPid = Number(process.env.DSH_OBSIDIAN_GUARD_PID || 0);
  if (!Number.isInteger(parentPid) || parentPid <= 0) return;
  var stateFile = String(process.env.DSH_OBSIDIAN_GUARD_STATE || '');
  var initialMode = process.env.DSH_OBSIDIAN_GUARD_MODE === 'watch' ? 'watch' : 'detach';
  var intervalMs = Number(process.env.DSH_OBSIDIAN_GUARD_INTERVAL_MS || 500);
  if (!Number.isFinite(intervalMs) || intervalMs < 50) intervalMs = 500;
  function readMode() {
    if (stateFile !== '') {
      try {
        var m = fs.readFileSync(stateFile, 'utf8').trim();
        if (m === 'watch' || m === 'detach') return m;
      } catch (_) { /* 状态文件缺失时回退启动模式 */ }
    }
    return initialMode;
  }
  function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (error) { return Boolean(error && error.code === 'EPERM'); }
  }
  var lastMode = '';
  var goneAt = 0;
  var notified = false;
  function tick() {
    if (notified) return;
    var mode = readMode();
    if (mode !== lastMode) {
      lastMode = mode;
      log('mode=' + mode + ' parentPid=' + parentPid);
    }
    if (mode !== 'watch' || alive(parentPid)) {
      if (mode !== 'watch' || !goneAt) goneAt = 0;
    } else {
      if (goneAt === 0) {
        goneAt = Date.now();
        log('parent-exit-detected parentPid=' + parentPid + ' -> shutdown');
      }
      var listeners = process.listenerCount('SIGTERM');
      if (listeners > 0) {
        notified = true;
        log('emit-SIGTERM listeners=' + listeners);
        try {
          process.emit('SIGTERM', 'SIGTERM');
        } catch (error) {
          log('emit-SIGTERM-error ' + String((error && error.message) || error));
        }
        // DSH 自己的优雅退出最多等待 5s；再留 3s 余量，仍未退出则兜底结束当前进程。
        var fallback = setTimeout(function () {
          log('fallback-exit code=0');
          process.exit(0);
        }, 8000);
        if (fallback.unref) fallback.unref();
        return;
      }
      if (Date.now() - goneAt > 8000) {
        notified = true;
        log('listener-missing fallback-exit code=0');
        process.exit(0);
      }
    }
    var next = setTimeout(tick, intervalMs);
    if (next.unref) next.unref();
  }
  log('armed ppid=' + process.ppid + ' parentPid=' + parentPid + ' mode=' + readMode());
  process.on('exit', function (code) { log('exit code=' + String(code)); });
  var first = setTimeout(tick, Math.min(intervalMs, 300));
  if (first.unref) first.unref();
})();
`

const SCRIPT_HASH = createHash('sha256').update(PARENT_GUARD_SOURCE, 'utf8').digest('hex').slice(0, 12)

/** 守护脚本落盘路径（内容寻址：源码变更即换文件名，避免覆盖尚在运行的旧脚本）。 */
export function guardScriptPath(baseDir: string = tmpdir()): string {
  return join(baseDir, `dsh-obsidian-parent-guard-${SCRIPT_HASH}.cjs`)
}

/** 已确认在当前进程生命周期内落盘成功且内容一致的脚本缓存。 */
let cachedScriptPath = ''

/**
 * 确保守护脚本已写到临时目录；成功返回脚本绝对路径，失败返回空串（此时调用方应放弃注入，
 * 绝不能让 NODE_OPTIONS 指向不存在的文件而破坏 DSH 启动）。
 */
export function ensureGuardScript(baseDir: string = tmpdir()): string {
  const target = guardScriptPath(baseDir)
  if (cachedScriptPath === target && existsSync(target)) return target
  try {
    if (existsSync(target) && readFileSync(target, 'utf8') === PARENT_GUARD_SOURCE) {
      cachedScriptPath = target
      return target
    }
    const temp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`
    writeFileSync(temp, PARENT_GUARD_SOURCE, 'utf8')
    try {
      renameSync(temp, target)
    } catch {
      // Windows 上目标已被另一实例写入时 rename 可能失败：内容按哈希一致，删掉自己的临时件即可。
      try {
        unlinkSync(temp)
      } catch {
        // 临时件不存在或不可删时忽略（内容寻址文件名下不影响运行）
      }
      if (!existsSync(target)) writeFileSync(target, PARENT_GUARD_SOURCE, 'utf8')
    }
    cachedScriptPath = target
    return target
  } catch {
    cachedScriptPath = ''
    return ''
  }
}

/** 把守护脚本以 `--require "…"` 追加到 NODE_OPTIONS（保留用户已有选项；已存在同一片段则去重）。 */
export function appendGuardRequire(existing: string | undefined, scriptPath: string): string {
  const forward = scriptPath.replace(/\\/g, '/')
  const clause = `--require "${forward}"`
  const prev = (existing ?? '').trim()
  if (prev === '') return clause
  if (prev.includes(clause)) return prev
  return `${prev} ${clause}`
}

function validPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0
}

export interface ParentGuardOptions {
  /** 临时文件目录（默认 os.tmpdir()；测试可指定含空格的目录）。 */
  baseDir?: string
  /** 守护日志路径（默认 `<baseDir>/dsh-obsidian-parent-guard.log`）。 */
  logFile?: string
}

/**
 * 一次服务管理生命周期的守护上下文：负责状态文件读写与环境变量生成。
 * 守护脚本是否真正生效由 DSH 进程的入口识别与子进程环境继承决定；本类只生成本次 spawn 的环境。
 */
export class ParentGuard {
  readonly parentPid: number
  readonly stateFile: string
  readonly logFile: string
  readonly scriptFile: string
  private currentMode: ParentGuardMode

  constructor(parentPid: number, initialMode: ParentGuardMode, options: ParentGuardOptions = {}) {
    if (!validPid(parentPid)) throw new Error('invalid watch parent pid')
    const baseDir = options.baseDir ?? tmpdir()
    this.parentPid = parentPid
    this.currentMode = initialMode
    this.scriptFile = ensureGuardScript(baseDir)
    this.logFile = options.logFile ?? join(baseDir, PARENT_GUARD_LOG_NAME)
    this.stateFile = join(
      baseDir,
      `dsh-obsidian-parent-guard-${String(parentPid)}-${String(process.pid)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.state`,
    )
    this.writeState()
  }

  /** 当前模式（watch＝随宿主退出；detach＝独立常驻）。 */
  get mode(): ParentGuardMode {
    return this.currentMode
  }

  /** 运行期间切换模式（由 updateRuntimeOptions 调用）；写状态文件供已启动的守护下一轮读取。 */
  setMode(mode: ParentGuardMode): void {
    this.currentMode = mode
    this.writeState()
  }

  /** 子进程退出后清理状态文件；脚本文件内容寻址可复用，不删除。 */
  clearState(): void {
    try {
      unlinkSync(this.stateFile)
    } catch {
      // 已被清理或目录不可写时忽略
    }
  }

  /**
   * 基于既有合并环境返回追加守护变量后的新对象（不修改入参）。
   * 守护脚本落盘失败时不注入任何变量，退回 3.2.1 行为，避免把 DSH 启动带崩。
   */
  applyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    if (this.scriptFile === '') return env
    this.writeState()
    const out: NodeJS.ProcessEnv = { ...env }
    out.DSH_OBSIDIAN_GUARD_PID = String(this.parentPid)
    out.DSH_OBSIDIAN_GUARD_MODE = this.currentMode
    out.DSH_OBSIDIAN_GUARD_STATE = this.stateFile
    out.DSH_OBSIDIAN_GUARD_LOG = this.logFile
    out.NODE_OPTIONS = appendGuardRequire(env.NODE_OPTIONS, this.scriptFile)
    return out
  }

  private writeState(): void {
    try {
      writeFileSync(this.stateFile, this.currentMode, 'utf8')
    } catch {
      // 状态文件不可写时守护回退到启动模式（DSH_OBSIDIAN_GUARD_MODE）；不阻断启动
    }
  }
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- restore rules after the Node-API exemption for non-type-aware review scans */
