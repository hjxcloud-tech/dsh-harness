/**
 * 嵌入认证适配器隔离验证（一次性脚本，非发布物；v2.3.2 引入，2026-12-14 按 DSH 0.3.0 校正）：
 * ① 用当前 bridge.ts 真源把桥接写入隔离 home；
 * ② 拉起指定 DSH 版本，等 stdout 打印认证 URL；
 * ③ HTTP/WS 探测矩阵（11 项）：
 *    - 面板路径 GET /?token&ob=1 → 200（普通 + 跨站 iframe 头）且注入 __DSH_EMBED_TOKEN__ / __DSH_BOOT__；
 *    - 浏览器路径 GET /?token（无 ob）→ 303 + Set-Cookie；ob≠1 不得直发 200；
 *    - 未认证 GET / → 401 + 认证页（0.3.0 是 Remote 登录页 HTML；旧版是 authentication required 文本）；
 *    - 无凭据跨站 GET / → 403 forbidden；API 无凭据 → 401；API Bearer → 200（含跨站头，A4）；
 *    - API query token 口径：0.3.0 裸 query → 401（旧 0.2.x 的 HTTP query 通道已停用），ob=1+query → 200；
 *    - WS /api/remote.mux 升级：带 query token → 101；无凭据 → 401/403；跨站无凭据 → 403；
 *    - fence 优先：伪造 Host（无凭据 / 合法 Bearer / ob=1+query / WS query token）→ 一律 403。
 *    - 直接 connection.admit 的自定义路由（dsh-market 形态，v3.4.2）：无凭据 401、Bearer 200、
 *      ob=1+token 200、错凭据 401、伪造 Host 403。
 * ④ plain 模式（无 browser-auth 的旧版）：适配器应静默、页面照常 200。
 *
 * 0.3.0-rc.2 实测校正（2026-12-14）：未认证 GET / 的 body 由 Remote 的登录页接管（401 HTML，
 * 带 id="auth-card"/id="token-form"，无 boot/桥接数据）；API 凭据改为 cookie 体系，裸 query token
 * 不再作 HTTP 凭据（WS 升级仍只能靠 query token，因浏览器 WebSocket 不能带 Authorization）；
 * WS 的 `Sec-WebSocket-Key` 必须是合法 16 字节 base64，否则网关会先回 400（不能据此判定鉴权失败）。
 *
 * 用法：node scripts/verify-embed.mjs <bin.js 路径> <隔离 home> <mode:auth|plain>
 */
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'

import { dirname, join, parse, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { tempDir } from './tmp-track.mjs'

const require = createRequire(import.meta.url)

const [, , binPath, homeArg, mode] = process.argv
if (!binPath || !homeArg || !['auth', 'plain'].includes(mode)) {
  console.error('usage: node scripts/verify-embed.mjs <bin.js> <home> <auth|plain>')
  process.exit(2)
}
const HOME = homeArg
// 隔离护栏（v3.4.2）：本脚本会往 home/profiles/web 写桥接与探针，绝不能把真实用户主目录、
// 真实 DSH_HOME 或盘根当隔离目录。2026-12-25 曾误传 C:\Users\Lenovo，向遗留 home 写入了探针与桥接。
const resolvedHome = resolve(HOME)
const protectedHomes = [resolve(homedir()), process.env.DSH_HOME ? resolve(process.env.DSH_HOME) : '']
if (protectedHomes.includes(resolvedHome) || parse(resolvedHome).root === resolvedHome) {
  console.error('refusing to use the user home, DSH_HOME or a drive root as the isolated home: ' + resolvedHome)
  process.exit(2)
}
mkdirSync(HOME, { recursive: true })

// ---- 1. 用当前插件真源写桥接（隔离 home）----
const bundleDir = tempDir('dsh-embed-verify-')
const outFile = join(bundleDir, 'bridge.cjs')
await build({
  entryPoints: ['src/bridge.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: outFile,
})
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bridge = require(outFile)
process.env.DSH_HOME = HOME
const install = bridge.writeBridgeFiles(HOME, '2.4.0')
if (install.error) {
  console.error('writeBridgeFiles failed:', install.error)
  process.exit(3)
}
// v2.4.0 新布局：独立包目录（package.json + index.mjs），补丁条目指向 index.mjs
const pkgDir = join(HOME, 'profiles', 'web', 'dsh-obsidian-bridge')
const pluginFile = join(pkgDir, 'index.mjs')
if (!readFileSync(pluginFile, 'utf8').includes('embedPatchAuth')) {
  console.error('bridge index.mjs missing embedPatchAuth')
  process.exit(3)
}
const pkgManifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
if (typeof pkgManifest.version !== 'string' || pkgManifest.version === '') {
  console.error('bridge package.json missing version')
  process.exit(3)
}
const patchText = readFileSync(join(HOME, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
if (!patchText.includes('dsh-obsidian-bridge/index.mjs')) {
  console.error('patch entry does not point at the packaged module')
  process.exit(3)
}
// 0.3.0 直接准入探针：注册一条 auth:'anonymous' 的自定义路由，由插件自己调用 connection.admit()
// （与 dsh-market 的 refuseUnadmitted 闸相同形态）；只有桥接 V3 也包住 conn.admit 时 Bearer 才会 200。
const probeDir = join(HOME, 'profiles', 'web', 'dsh-admit-probe')
mkdirSync(probeDir, { recursive: true })
writeFileSync(join(probeDir, 'package.json'), JSON.stringify({
  name: 'dsh-admit-probe',
  version: '0.0.0',
  private: true,
  type: 'module',
  main: './index.mjs',
}, null, 2))
const probeSource = [
  "export const name = 'dsh-admit-probe'",
  'export function apply(ctx) {',
  "  ctx.inject(['connection', 'connection.authentication', 'webServer'], (scope) => {",
  '    scope.webServer.register({',
  "      kind: 'exact',",
  "      path: '/dsh-admit-probe',",
  "      auth: 'anonymous',",
  '      handler(request, response) {',
  '        let status = 403',
  '        try {',
  "          const host = request.headers.host ?? 'localhost'",
  '          const facts = {',
  "            method: request.method ?? 'GET',",
  '            headers: request.headers,',
  '            socket: request.socket,',
  "            url: new URL(request.url ?? '/', 'http://' + host).href,",
  '          }',
  '          const admission = scope.connection.admit(facts)',
  '          status = admission !== undefined && admission.rejection === undefined && admission.peer !== undefined ? 200 : (typeof admission?.rejection === \'number\' ? admission.rejection : 403)',
  '        } catch (error) {',
  '          response.writeHead(500)',
  "          response.end('probe error: ' + String(error instanceof Error ? error.message : error))",
  '          return',
  '        }',
  "        response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })",
  "        response.end(status === 200 ? 'admitted' : 'rejected:' + String(status))",
  '      },',
  '    })',
  '  })',
  '}',
].join('\n')
writeFileSync(join(probeDir, 'index.mjs'), probeSource)
const patchFile = join(HOME, 'profiles', 'web', 'cordis.patch.yml')
if (!readFileSync(patchFile, 'utf8').includes('dsh-admit-probe')) {
  appendFileSync(patchFile, '- insert:\n    - id: dsh-admit-probe\n      name: ' + pathToFileURL(join(probeDir, 'index.mjs')).href + '\n')
}
console.log(`[setup] bridge packaged (v${String(pkgManifest.version)}), embedPatchAuth present (home=${HOME})`)

// ---- 2. 拉起服务，等认证 URL ----
const PORT = mode === 'auth' ? 3199 : 3299
const child = spawn(process.execPath, [binPath, 'web', '--port', String(PORT), '--no-open'], {
  env: { ...process.env, DSH_HOME: HOME },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let stdoutBuf = ''
function tcpUp() {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port: PORT })
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => resolve(false))
  })
}
child.stdout.on('data', (buf) => { stdoutBuf += buf.toString() })
child.stderr.on('data', (buf) => { stdoutBuf += buf.toString() })
const launchUrl = mode === 'auth'
  ? await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for launch url: ' + stdoutBuf.slice(0, 300))), 120000)
      const poll = setInterval(() => {
        const m = /dsh web: (http:\/\/\S+?token=\S+)/.exec(stdoutBuf)
        if (m) { clearTimeout(timer); clearInterval(poll); resolve(m[1]) }
      }, 250)
      child.on('exit', (code) => { clearTimeout(timer); clearInterval(poll); reject(new Error(`server exited ${String(code)}: ${stdoutBuf.slice(0, 400)}`)) })
    })
  : await (async () => {
      const deadline = Date.now() + 120000
      while (Date.now() < deadline) {
        if (await tcpUp()) return ''
        await new Promise((r) => setTimeout(r, 1000))
      }
      throw new Error('server never came up: ' + stdoutBuf.slice(0, 400))
    })()
console.log(`[boot] launch url: ${launchUrl === '' ? '(plain mode: none)' : launchUrl.replace(/token=\S+/, 'token=***')}`)
let dshVersion = '?'
try { dshVersion = JSON.parse(readFileSync(join(dirname(binPath), '..', 'package.json'), 'utf8')).version ?? '?' } catch { /* 版本只用于日志 */ }
console.log(`[boot] dsh version: ${dshVersion}`)
const token = mode === 'auth' ? (new URL(launchUrl).searchParams.get('token') ?? '') : ''
if (mode === 'auth' && token === '') {
  console.error('auth mode but token not parsed from launch url')
  child.kill()
  process.exit(3)
}

// ---- 3. HTTP 探测 ----
function probe(method, path, { headers = {}, host } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: PORT, method, path, headers: { host: host ?? `127.0.0.1:${String(PORT)}`, ...headers } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
          setCookie: (Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : res.headers['set-cookie']) ?? '',
        }))
      },
    )
    req.on('error', reject)
    if (method === 'POST') req.end(JSON.stringify({ type: 'client-request', rpcId: 'verify-1', method: path.split('?')[0].split('/').slice(2).join('/'), payload: {} }))
    else req.end()
  })
}

// 原始 WebSocket 升级握手：只取 HTTP 状态行（101=握手成功，401/403=被围栏/认证拒，400=密钥无效）
// 注意 Sec-WebSocket-Key 必须是合法 16 字节 base64：不合法的 key 会被 ws 网关先回 400，
// 那是**鉴权已通过之后**的协议拒绝，不能拿它当 401/403 判据（0.3.0-rc.2 实测踩过）。
function wsHandshake(path, { headers = {}, host } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: PORT }, () => {
      const key = 'dGhlIHNhbXBsZSBub25jZQ=='
      socket.write(
        `GET ${path} HTTP/1.1\r\nhost: ${host ?? `127.0.0.1:${String(PORT)}`}\r\nupgrade: websocket\r\nconnection: upgrade\r\nsec-websocket-key: ${key}\r\nsec-websocket-version: 13\r\n` +
        Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('') + '\r\n',
      )
    })
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('ws handshake timeout')) }, 8000)
    let buf = ''
    socket.on('data', (c) => {
      buf += c.toString('latin1')
      const m = /^HTTP\/1\.[01] (\d{3})/m.exec(buf)
      if (m) { clearTimeout(timer); socket.destroy(); resolve(Number(m[1])) }
    })
    socket.on('error', (e) => { clearTimeout(timer); reject(e) })
  })
}

let failures = 0
const results = []
async function check(name, fn) {
  try {
    const okMsg = await fn()
    results.push(`PASS  ${name}${okMsg ? ' — ' + okMsg : ''}`)
  } catch (err) {
    failures += 1
    results.push(`FAIL  ${name} — ${err instanceof Error ? err.message : String(err)}`)
  }
}

const apiHeaders = { 'content-type': 'application/json' }
const crossHeaders = {
  origin: 'app://obsidian.md',
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'iframe',
}
// 认证模式先探一次根路径：0.3.0 的远程登录页（401 HTML）与旧版 401 文本是后续判定分支的依据。
const rootProbe = mode === 'auth' ? await probe('GET', '/') : null
const modernAuth = rootProbe !== null && rootProbe.text.includes('id="auth-card"') && rootProbe.text.includes('id="token-form"')
if (mode === 'auth') {
  console.log(`[probe] unauthenticated GET / → ${String(rootProbe.status)} (${modernAuth ? '0.3.0 Remote auth page' : 'legacy response'})`)
}

if (mode === 'auth') {
  await check('面板：GET /?token&ob=1 → 200 + 注入 __DSH_EMBED_TOKEN__/__DSH_BOOT__（普通 + 跨站 iframe 头）', async () => {
    for (const [label, headers] of [['same-origin', {}], ['cross-site', crossHeaders]]) {
      const r = await probe('GET', `/?token=${encodeURIComponent(token)}&ob=1`, { headers })
      if (r.status !== 200) throw new Error(`${label}: status ${String(r.status)}`)
      if (!r.text.includes('__DSH_EMBED_TOKEN__="')) throw new Error(`${label}: embed token assignment not injected`)
      if (!r.text.includes('String(i.href||i.url||i)')) throw new Error(`${label}: page patch missing URL-object fix`)
      if (!r.text.includes('__DSH_BOOT__')) throw new Error(`${label}: boot markers missing`)
    }
    return '200 x2'
  })
  await check('浏览器路径：GET /?token（无 ob）→ 303 + Set-Cookie（原样）', async () => {
    const r = await probe('GET', `/?token=${encodeURIComponent(token)}`)
    if (r.status !== 303) throw new Error(`status ${String(r.status)}`)
    if (!r.setCookie.includes('dsh-auth-')) throw new Error('no dsh-auth cookie')
    return '303+cookie'
  })
  await check('ob 值不为 1 → 不得直发 200', async () => {
    const r = await probe('GET', `/?token=${encodeURIComponent(token)}&ob=9`)
    if (r.status === 200) throw new Error('served index for ob=9')
    return `status ${String(r.status)}`
  })
  await check('未认证：GET / → 401 + 认证页（0.3.0 Remote 登录页；旧版 authentication required）', async () => {
    const r = rootProbe
    if (r.status !== 401) throw new Error(`status ${String(r.status)}`)
    if (r.text.includes('__DSH_BOOT__') || r.text.includes('__DSH_EMBED_TOKEN__') || r.text.includes('__DSH_OBSIDIAN_BRIDGE__')) {
      throw new Error('401 page leaks app boot/bridge data')
    }
    if (modernAuth) return '401 + auth page (0.3.0)'
    if (!r.text.includes('authentication required')) throw new Error('401 body is neither 0.3.0 auth page nor legacy authentication-required text')
    return '401 + authentication required (legacy)'
  })
  await check('无凭据跨站 GET / → 403 forbidden（B3 红线）', async () => {
    const r = await probe('GET', '/', { headers: crossHeaders })
    if (r.status !== 403) throw new Error(`status ${String(r.status)}`)
    if (!r.text.includes('forbidden')) throw new Error(`body=${JSON.stringify(r.text.slice(0, 80))}`)
    return '403'
  })
  await check('API：Bearer 头 → 200 RPC 信封（普通 + 跨站头；A4）', async () => {
    for (const [label, headers] of [['same-origin', apiHeaders], ['cross-site', { ...apiHeaders, ...crossHeaders }]]) {
      const r = await probe('POST', '/api/session/list', { headers: { ...headers, authorization: 'Bearer ' + token } })
      if (r.status !== 200) throw new Error(`${label}: status ${String(r.status)} body=${r.text.slice(0, 120)}`)
      if (!r.text.includes('server-response')) throw new Error(`${label}: not an RPC envelope`)
    }
    return '200 x2'
  })
  await check('API：query token 口径（0.3.0 裸 query 401；ob=1+query 200；旧版裸 query 200）', async () => {
    const bare = await probe('POST', `/api/session/list?token=${encodeURIComponent(token)}`, { headers: apiHeaders })
    if (modernAuth) {
      if (bare.status !== 401) throw new Error(`bare query: status ${String(bare.status)}`)
      const marked = await probe('POST', `/api/session/list?token=${encodeURIComponent(token)}&ob=1`, { headers: apiHeaders })
      if (marked.status !== 200) throw new Error(`ob=1 query: status ${String(marked.status)}`)
      return 'bare=401 ob=1=200'
    }
    if (bare.status !== 200) throw new Error(`legacy bare query: status ${String(bare.status)}`)
    return 'legacy bare=200'
  })
  await check(modernAuth ? 'WS：/api/remote.mux 升级 + query token → 101（0.3.0 聊天通道）' : 'WS 事件通道（旧版哨兵）：Upgrade 带 query token → 非 401/403', async () => {
    if (modernAuth) {
      const code = await wsHandshake(`/api/remote.mux?token=${encodeURIComponent(token)}`)
      if (code !== 101) throw new Error(`status ${String(code)}`)
      return '101'
    }
    let code
    try { code = await wsHandshake(`/api/events.mux?token=${encodeURIComponent(token)}`) } catch { return 'SKIP (无该升级路由——事件已走 /api fetch 通道)' }
    if (code === 401 || code === 403) throw new Error(`upgrade rejected ${String(code)}`)
    return `status ${String(code)}`
  })
  await check(modernAuth ? 'WS：无凭证升级 → 401/403；跨站无凭证升级 → 403' : 'WS 事件通道（旧版哨兵）：无凭证 Upgrade → 401/403/非挂起', async () => {
    if (modernAuth) {
      const bare = await wsHandshake('/api/remote.mux')
      if (bare !== 401 && bare !== 403) throw new Error(`no-cred status ${String(bare)}`)
      const cross = await wsHandshake('/api/remote.mux', { headers: crossHeaders })
      if (cross !== 403) throw new Error(`cross-site no-cred status ${String(cross)}`)
      return `no-cred=${String(bare)} cross=${String(cross)}`
    }
    let code
    try { code = await wsHandshake('/api/events.mux') } catch { return 'SKIP (同上)' }
    if (code !== 401 && code !== 403) throw new Error(`unexpected ${String(code)}`)
    return `status ${String(code)}`
  })
  await check('API：无凭证 → 401', async () => {
    const r = await probe('POST', '/api/session/list', { headers: apiHeaders })
    if (r.status !== 401) throw new Error(`status ${String(r.status)}`)
    return '401'
  })
  await check('fence 优先：伪造 Host → 无凭据 / 合法 Bearer / ob=1+query / WS query token 均 403', async () => {
    const cases = [
      ['api no-cred', await probe('POST', '/api/session/list', { headers: apiHeaders, host: 'evil.test' })],
      ['api Bearer', await probe('POST', '/api/session/list', { headers: { ...apiHeaders, authorization: 'Bearer ' + token }, host: 'evil.test' })],
      ['api ob=1+query', await probe('POST', `/api/session/list?token=${encodeURIComponent(token)}&ob=1`, { headers: apiHeaders, host: 'evil.test' })],
    ]
    for (const [label, r] of cases) {
      if (r.status !== 403) throw new Error(`${label}: status ${String(r.status)}`)
    }
    if (modernAuth) {
      const code = await wsHandshake(`/api/remote.mux?token=${encodeURIComponent(token)}`, { host: 'evil.test' })
      if (code !== 403) throw new Error(`WS query token: status ${String(code)}`)
      return '403 x3 + WS 403'
    }
    return '403 x3'
  })
  if (modernAuth) {
    await check('直接 connection.admit 路由（dsh-market 形态）：无凭据 401 / Bearer 200 / ob=1+token 200 / 错凭据 401 / 伪造 Host 403', async () => {
      const bare = await probe('GET', '/dsh-admit-probe')
      if (bare.status !== 401) throw new Error(`no-cred: status ${String(bare.status)} body=${bare.text.slice(0, 80)}`)
      const bearer = await probe('GET', '/dsh-admit-probe', { headers: { authorization: 'Bearer ' + token } })
      if (bearer.status !== 200) throw new Error(`bearer: status ${String(bearer.status)} body=${bearer.text.slice(0, 80)}`)
      const marked = await probe('GET', `/dsh-admit-probe?token=${encodeURIComponent(token)}&ob=1`)
      if (marked.status !== 200) throw new Error(`ob=1+token: status ${String(marked.status)}`)
      const wrong = await probe('GET', '/dsh-admit-probe', { headers: { authorization: 'Bearer wrong' } })
      if (wrong.status !== 401) throw new Error(`wrong bearer: status ${String(wrong.status)}`)
      const forged = await probe('GET', '/dsh-admit-probe', { headers: { authorization: 'Bearer ' + token }, host: 'evil.test' })
      if (forged.status !== 403) throw new Error(`forged host: status ${String(forged.status)}`)
      return '401/200/200/401/403'
    })
  }
} else {
  await check('rc.2 静默：GET / → 200 且【不】含 __DSH_EMBED_TOKEN__=" 赋值', async () => {
    const r = await probe('GET', '/')
    if (r.status !== 200) throw new Error(`status ${String(r.status)}`)
    if (r.text.includes('__DSH_EMBED_TOKEN__="')) throw new Error('embed token injected on auth-less DSH')
    console.log('  (note: rc.2 index 是否含桥接脚本 ' + String(r.text.includes('__DSH_OBSIDIAN_BRIDGE__')) + ')')
    return '200, adapter silent'
  })
  await check('rc.2 API：无凭证 loopback → 200（原行为不变）', async () => {
    const r = await probe('POST', '/api/session.list', { headers: { 'content-type': 'application/json' } })
    if (r.status !== 200) throw new Error(`status ${String(r.status)} body=${r.text.slice(0, 120)}`)
    return '200'
  })
}

console.log('\n==== RESULTS (' + mode + ') ====')
for (const line of results) console.log(line)
console.log(`failures: ${String(failures)}`)
if (failures > 0) {
  const bridgeLogs = stdoutBuf.split(/\r?\n/).filter((l) => l.includes('dsh-obsidian-bridge') || l.includes('embed adapter'))
  console.log('---- server bridge logs ----')
  for (const l of bridgeLogs.slice(0, 10)) console.log(l)
  if (bridgeLogs.length === 0) console.log('(none — 桥接插件可能未加载)')
  console.log('---- server stdout (first 40 lines) ----')
  for (const l of stdoutBuf.split(/\r?\n/).slice(0, 40)) console.log(l)
}

child.kill()
try { rmSync(bundleDir, { recursive: true, force: true }) } catch {}
process.exit(failures > 0 ? 1 : 0)
