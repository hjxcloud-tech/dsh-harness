import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  BRIDGE_ENTRY_ID,
  BRIDGE_FILENAME,
  BRIDGE_LINE_STRIP_RE,
  BRIDGE_PACKAGE_NAME,
  bridgeEditInjectSource,
  bridgeModulePath,
  bridgePackageDir,
  bridgePackageManifest,
  bridgeClientSource,
  bridgePluginSource,
  bridgeScriptSource,
  embedFrameUrl,
  hotkeyToPassthroughKey,
  isBridgeInstalled,
  isObsidianReadablePath,
  INTRUDED_SOURCE,
  kbdMatch,
  kbdLocalOnly,
  mergeFillText,
  parseBridgeLine,
  parseWikilinks,
  planRichBridgeEdit,
  PROFILE_MANIFEST_VERSION,
  removeDshFixDisable,
  resolveVaultPath,
  SAME_ORIGIN_SOURCE,
  TARGETED_OK_SOURCE,
  upsertBridgeEntry,
  WIKILINK_SOURCE,
  webProfileDir,
  writeBridgeFiles,
} from '../src/bridge'
import { tempDir } from './temp-track'

function tempHome(): string {
  return tempDir('dsh-bridge-test-')
}

describe('bridgeScriptSource', () => {
  it('包含消息类型与输入框选择器', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('dsh-fill-draft')
    expect(s).toContain('dsh-bridge-ping')
    expect(s).toContain('dsh-bridge-ready')
    expect(s).toContain('textarea[data-phase]')
  })
  it('fill 成功后回传 ACK（消除「已填入」假象）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('dsh-fill-ack')
    // ACK 在 setter+input 事件之后发送（填入成功才回）——v2.5.2 起统一走 fillAck()，故按调用点断言顺序
    expect(s.indexOf("fillAck(true,false,hadFocus,'field')")).toBeGreaterThan(s.indexOf("dispatchEvent(new Event('input'"))
  })
  it('v2.5.2：幂等短路（目标与当前一致即不写）+ ACK 携带 had/note（插件据此不抢焦点、写遥测）', () => {
    const s = bridgeScriptSource()
    // v2.8.0：ACK 追加 `sd`（本次是否走了官方模型层写入）——插件据此跳过"归还焦点"（焦点从未被碰过）
    expect(s).toContain(
      "function fillAck(ok,sep,had,note,sd){try{reportCap()}catch(_){};try{window.parent.postMessage({type:'dsh-fill-ack',ok:!!ok,sep:!!sep,had:!!had,note:note||'',sd:!!sd},'*')}catch(_){}}",
    )
    expect(s).toContain("if(normWs(cur)===normWs(merged)){fillAck(true,(cur||'').indexOf('\\n')>=0,false,'same');return}")
    expect(s).toContain("var hadFocus=false;try{hadFocus=document.activeElement===el||el.contains(document.activeElement)}catch(_){}")
    expect(s).toContain("fillAck(ok,sep,hadFocus,'edit')")
  })
  it('textarea 未挂载时自适应重试（先密后疏：100ms×10 → 400ms×5，最长 ~3s）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('setTimeout(go,100)')
    expect(s).toContain('setTimeout(go,400)')
    expect(s).not.toContain('setTimeout(go,200)')
  })
  it('v2.3.1/v2.4.0 双形态填入：textarea 不抢焦点；contentEditable focus+insertText 且**校验+降级**（ACK 后插件归还焦点）', () => {
    const s = bridgeScriptSource()
    // textarea/input：原生 setter，绝不 focus（框选后键盘操作留在 Obsidian）
    expect(s).toMatch(/function fieldSet[^}]*d\.set\.call\(el,val\)/)
    expect(s).not.toMatch(/function fieldSet[^}]*focus/)
    // contentEditable（0.1.3+；0.1.5 为 Lexical）：**v2.4.0 原版**（2026-09-11 按用户要求回退到此版）——
    // 分阶段「清空 → 写入」（有正文时 行 → insertParagraph → 正文 保证真换行），并带 noFlash 免闪蓝。
    // 唯一与 v2.4.0 的差别：**插件侧失败重试已移除**（它是重复插入的放大器）。
    expect(s).toContain('function editFill(el,merged,line,cur,cb,job)')
    expect(s).toContain("var rest=(merged===line)?'':((merged.indexOf(line)===0)?merged.slice(line.length)")
    expect(s).toContain('function clearAll(done)')
    expect(s).toContain('function write(done)')
    expect(s).toContain("fireInput('insertParagraph')") // 行与正文之间造真段落
    expect(s).toContain('function noFlash(on)')
    expect(s).toContain('.dsh-nf-sel::selection{background:transparent')
    expect(s).toContain('function stripBridge(s)')
    expect(s).toContain("(el.innerText||el.textContent||'')")
    // 只有追加模型（v2.4.3 中间版）不得残留
    expect(s).not.toContain('function editWrite(')
    expect(s).not.toContain('function editSet(')
    // ack 带 ok/sep（脚本自报结果）+ v2.5.2 的 had/note；插件侧不再据此重试
    expect(s).toContain("type:'dsh-fill-ack',ok:!!ok,sep:!!sep,had:!!had,note:note||''")
    // pick 双查询：textarea 优先，contentEditable 兜底
    expect(s).toContain('textarea[data-phase]')
    expect(s).toContain('[contenteditable="true"]')
    // v2.4.4：界面健康上报（父页据此判定"白屏"并自动整视图重渲染）
    expect(s).toContain("type:'dsh-ui-state'")
    // v2.8.7：采样条件化 + 自适应节奏（长会话下不再无条件每 2.5s 合成整棵 body 文本并打一次大 RPC）
    expect(s).toContain('uiSchedule(len<20||uiTickN<=48?2500:15000)')
    expect(s).toContain('Math.abs(len-uiLastLen)>=2048||uiApi!==uiLastApi')
    expect(s).not.toContain('setInterval(uiTick')
  })
  it('v2.5.1 四点修复：焦点毫秒级归还 + 用户改动守卫 + 整串覆盖兜底仅在未被打断时执行 + 编辑键不外发', () => {
    const s = bridgeScriptSource()
    // ① 焦点：记录注入前的焦点元素，写入后立刻归还；结束时再还一次
    expect(s).toContain('var prevFocus=null;try{prevFocus=document.activeElement}')
    expect(s).toContain('function refocus(){')
    expect(s).toContain('function finish(ok){if(dead())return;noFlash(false);refocus();cb(ok)}')
    // ② 守卫：**按内容比对**（不是事件计数）——事件计数会把编辑器自身的合成事件误判成用户输入，
    //    导致整次填充在写入前就被放弃（真机症状：重新框选/取消框选，隐式行不自动变更）
    expect(s).not.toContain('function watchEdits(el)')
    expect(s).not.toContain('__dshEditSeq')
    expect(s).toContain('function intruded(){var nt=normWs(txt());if(nt===\'\')return false;')
    expect(s).toContain("if(want.indexOf(nt)>=0)return false;if(base!==''&&base.indexOf(nt)>=0)return false;return true}")
    expect(s).toContain('var want=normWs(merged);var base=normWs(cur);')
    expect(s).toContain("if(intruded())return done('stale')")
    // v2.8.7：clearAll 真的会清空输入框——此后每条失败出口都必须先把用户的原文字放回再报失败，
    // 否则就是「有文字时反复注入几次，文字不见了」（旧形状：stale 直接 finish(false)）。
    expect(s).toContain("if(r2==='stale')return failClosed()")
    expect(s).toContain('var keep=stripBridge(cur2)')
    expect(s).toContain('function restore(userText,done){')
    expect(s).toContain('setTimeout(function(){if(applied())return finish(true);failClosed()},220)')
    expect(s).not.toContain("if(r2==='stale')return finish(false)")
    // ③ textContent 整串覆盖（dom）仍不保留；兜底改为「未被打断时 selAll+insertText 整串替换」——
    //    这是唯一能覆盖"清空失败/插入被拒"的路径，且被内容守卫挡住旧快照场景
    expect(s).not.toContain('function dom(t)')
    expect(s).not.toContain('dom(merged)')
    // v2.8.7：这两条失败出口改为先 restore 用户原文字再报失败（failClosed），
    // 但"只在未被打断时才做整串覆盖"的原意不变（intruded 判定仍在最前）。
    expect(s).toContain('if(intruded())return failClosed();wf();selAll();put(function(){exec(\'delete\')});setTimeout(function(){')
    expect(s).toContain("if(intruded())return failClosed();wf();selAll();put(function(){exec('insertText',merged)});")
    // 清空失败不再直接放弃（旧版 return finish(false) 会让"隐式行不变"）
    expect(s).not.toContain('if(cleared===false)return finish(false)')
    // ①附：让出焦点后光标复原位置兜底（仅开头塌缩才挪到末尾）
    expect(s).toContain('function caretEnd(){')
    expect(s).toContain('if(!r.collapsed||r.startOffset!==0||!el.contains(r.startContainer))return;')
    expect(s).toContain("wf();caretEnd();put(function(){exec('insertText',rest)})")
    // ④ 编辑键不外发 + kbd 请求 5s 节流
    expect(s).toContain('function editKey(e)')
    // v2.8.7：编辑键**静默留在页面内**，不再每次按键打 console.log（旧版每键 1–2 条 + kbdList() 现拼串，
    // 打字快时刷满控制台又占输入路径）；命中透传与配置未下发时才留痕。
    expect(s).toContain('if(editKey(e)){return}')
    expect(s).not.toContain("logKbd('editKey local")
    expect(s).not.toContain("logKbd('keydown ctrl=")
    expect(s).toContain("logKbd('MATCH '+kbdKeys[i]+' -> post')")
    expect(s).toContain("if(t-(window.__dshKbdReqAt||0)<5000)return")
  })
  // ---- v2.8.7：用户所报三症状的锁（有文字时丢字 / 不换行显示 / 取消后留空行）----
  it('v2.8.7 分行判据改块结构（不再依赖"全文有没有换行"），旧 separated() 退役', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('function lineOwnBlock(root)')
    expect(s).toContain("normWs(stripBridge(b.innerText||b.textContent||''))===''")
    // 用户自己的文字带换行时，`txt().indexOf('\n')>=0` 恒真 → 粘在同一行也被判成功（症状 2 根因）
    expect(s).not.toContain('function separated()')
    expect(s).not.toContain('separated()')
  })

  it('v2.8.7 取消框选：吃掉同一文本节点里紧跟的换行，再清掉留下的前导空行（只清空白，不删正文）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain("if(after.charAt(0)==='\\n'){var cut=1;")
    expect(s).toContain('r.setEnd(n,m.index+m[0].length+cut)')
    const at = s.indexOf("if(line===''){")
    expect(at).toBeGreaterThan(-1)
    const branch = s.slice(at, s.indexOf('if(r){', at))
    // 成功出口交给 trimLead（它会先判断是否真有前导空行，再决定要不要动 DOM）
    expect(branch).toContain("if(targetedOk())return trimLead(done,'ok')")
    // 绝不 selAll+delete 兜底：那会连用户正文一起删（上一批我写过这种危险代码）
    expect(branch).not.toContain("selAll()")
    expect(s).toContain("rg.selectNodeContents(el);rg.setEnd(first,0)")
    expect(s).toContain("if(!(/^\\s*\\n/.test(t0)||t0.charAt(0)==='\\u200b')){return done(result)}")
  })

  it('v2.8.7 定向路径：没独占一块就补段落分隔；补不上只报 nosep，成功出口统一走 trimLead', () => {
    const s = bridgeScriptSource()
    const at = s.indexOf('if(r){wf();selRange(r);')
    expect(at).toBeGreaterThan(-1)
    const branch = s.slice(at, s.indexOf('wf();toStart()', at))
    expect(branch).toContain("if(targetedOk())return trimLead(done,'ok')")
    expect(branch).toContain("if(!lineOwnBlock(el)){put(function(){fireInput('insertParagraph')})}")
    expect(branch).toContain("if(!lineOwnBlock(el))return done('nosep');trimLead(done,'ok')")
    // 嵌套两层 setTimeout 必须各自闭合（少闭一层＝整段脚本语法错误＝桥接彻底不工作）
    expect(branch).toContain("trimLead(done,'ok')},90)},90);return}")
  })

  it('v2.5.3 定向替换：只改隐式行那一小段（不清空全文＝不再闪烁），失败才退回整串重写且**重读当前内容**', () => {
    const s = bridgeScriptSource()
    // 共享事实源：隐式行正则源串由 TS 侧 BRIDGE_LINE_STRIP_RE 生成（不再各处抄一遍）
    expect(s).toContain('var BRIDGE_SRC=' + JSON.stringify(BRIDGE_LINE_STRIP_RE.source) + ';')
    expect(s).toContain('function countBridge(t){')
    expect(s).toContain('function lineRange(root){')
    // 三条定向分支
    expect(s).toContain('function targetedOk(){return bridgeOk(txt(),line,restBefore)}')
    expect(s).toContain(TARGETED_OK_SOURCE)
    expect(s).toContain("if(line===''){if(!r)return done('none');wf();selRange(r);put(function(){exec('delete')});")
    expect(s).toContain('if(r){wf();selRange(r);put(function(){exec(\'insertText\',line)});')
    expect(s).toContain('wf();toStart();put(function(){exec(\'insertText\',line)});')
    // 收口：先定向，成功后**根本不进**清空路径；失败才 fullRewrite
    expect(s).toContain("targeted(function(tr){if(tr==='ok'||tr==='nosep')return finish(true);fullRewrite()})}")
    // 退回整串路径前必须重读当前内容（绝不回写本次开始时的陈旧快照）
    expect(s).toContain('function fullRewrite(){if(dead())return;var cur2=txt();var merged2=mergeFill(cur2,line);')
    expect(s).toContain('if(normWs(cur2)===normWs(merged2))return finish(true);')
    expect(s).toContain('merged=merged2;cur=cur2;want=normWs(merged2);base=normWs(cur2);')
    // 旧版"每次都先清空全文"的收口不得残留
    expect(s).not.toContain('clearAll(function(){write(function(r){')
    // 结构性不抢焦点：页面在焦点进入输入框时回报父页（插件据此才写入）
    expect(s).toContain("window.parent.postMessage({type:'dsh-composer-focus'},'*')")
    expect(s).toContain("document.addEventListener('focusin',function(e){")
  })
  it('v2.5.3 bridgeOk 真值表：行外内容逐字不变才算成功（丢字/复制/漏插/被用户改动一律判失败）', () => {
    const make = new Function(
      'countBridge',
      'normWs',
      'stripBridge',
      `${TARGETED_OK_SOURCE}; return bridgeOk`,
    ) as (t: string, line: string, restBefore: string) => boolean
    const normWs = (s: unknown): string => String(s ?? '').replace(/\s+/g, '')
    const countBridge = (t: string): number => {
      const re = new RegExp(BRIDGE_LINE_STRIP_RE.source, 'g')
      let n = 0
      while (re.exec(String(t ?? ''))) n += 1
      return n
    }
    const stripBridge = (s: string): string => String(s ?? '').replace(BRIDGE_LINE_STRIP_RE, '')
    const ok = make(countBridge, normWs, stripBridge)
    const a = '[ BRIDGES is delivering packages for you…… · 12 words · L2:1-L2:9 · D:\\vault\\a.md · ]'
    const b = '[ BRIDGES is delivering packages for you…… · 7 words · L9:1-L10:3 · D:\\vault\\b.md · ]'
    // 换行成功：行被替换、用户文字原样
    expect(ok(`${b}\n用户文字`, b, normWs(stripBridge(`${a}\n用户文字`)))).toBe(true)
    // 换行时编辑器顺手吃掉了用户文字 → 失败（必须退回整串路径）
    expect(ok(b, b, '用户文字')).toBe(false)
    // 换行变成两条（复制）→ 失败
    expect(ok(`${b}\n${a}\n用户文字`, b, '用户文字')).toBe(false)
    // 写入期间用户又打了字 → 失败（不得覆盖用户内容）
    expect(ok(`${b}\n用户文字XYZ`, b, '用户文字')).toBe(false)
    // 首次注入：行确实插进来了
    expect(ok(`${a}\n用户文字`, a, '用户文字')).toBe(true)
    // 首次注入但行没进去 → 失败
    expect(ok('用户文字', a, '用户文字')).toBe(false)
    // 取消框选：只剩用户文字
    expect(ok('用户文字', '', `${a}\n用户文字`.replace(BRIDGE_LINE_STRIP_RE, '').replace(/\s+/g, ''))).toBe(true)
    // 取消框选却把用户文字一起弄没了 → 失败
    expect(ok('', '', '用户文字')).toBe(false)
    // 取消框选但行还在 → 失败
    expect(ok(`${a}\n用户文字`, '', '用户文字')).toBe(false)
  })
  it('v2.3.2/v2.4.0 嵌入认证适配器（页面侧）：fetch/WebSocket/XHR/EventSource 四路都补凭证；无 token 惰性', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('__DSH_EMBED_TOKEN__')
    expect(s).toContain("h.authorization='Bearer '+ET")
    expect(s).toContain("'token='+encodeURIComponent(ET)")
    // 仅 ET 非空才包装（<0.1.2 页面零影响）；判据源串必须**紧跟**在 if(ET){ 之后内联
    // （不锚定内部函数名：v2.8.2 起首函数是 bridgeOrigin 而不是 bridgeUrl）
    expect(s).toContain(`if(ET){${SAME_ORIGIN_SOURCE}`)
    // v2.8.1：命中判据是同源解析（见下面 SAME_ORIGIN_SOURCE 真值表），旧的字面量 '/api' 判据必须绝迹
    expect(s).toContain(SAME_ORIGIN_SOURCE)
    expect(s).not.toContain("if(s.indexOf('/api')>=0)")
    expect(s).not.toContain("String(this.__dshBridgeUrl||'').indexOf('/api')")
    expect(s).not.toContain("m.url.indexOf('/api')>=0")
    // fetch input 归一化必须含 .href（DSH 前端传 URL 对象——白屏事故回归）
    expect(s).toContain('String(i.href||i.url||i)')
    // v2.4.0：0.1.5 的文件上传进度与侧栏文档预览走 XHR，旧代码只补 fetch 会漏挂 → 401
    expect(s).toContain('window.XMLHttpRequest&&window.XMLHttpRequest.prototype')
    expect(s).toContain("this.setRequestHeader('authorization','Bearer '+ET)")
    // EventSource（HMR 等）无法带 header → 与 WebSocket 一样补 query token
    expect(s).toContain('window.EventSource')
    expect(s).toContain('EES.prototype=OE.prototype')
  })
  it('v2.3.2/v2.4.0/v2.8.1 页面补丁真机回归：stub 执行——fetch（URL 对象/字符串/Headers）与 XHR 都补 Bearer；同源才注入', () => {
    const captured: { url: unknown; init?: Record<string, unknown> }[] = []
    const xhrHeaders: string[] = []
    const XhrStub = function (this: Record<string, unknown>): void {
      // 构造器留空：只验证原型被打补丁后的行为
    } as unknown as { prototype: Record<string, unknown> }
    XhrStub.prototype = {
      open: (_method: string, _url: string) => undefined,
      send: () => undefined,
      setRequestHeader: (key: string, value: string) => {
        xhrHeaders.push(`${key}=${value}`)
      },
    }
    const locationStub = { origin: 'http://127.0.0.1:3199', href: 'http://127.0.0.1:3199/' }
    const windowStub: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      __DSH_EMBED_TOKEN__: 'TOK123',
      parent: null,
      location: locationStub,
      addEventListener: () => undefined,
      fetch: (input: unknown, init?: Record<string, unknown>) => {
        captured.push({ url: input, init })
        return Promise.resolve({})
      },
      XMLHttpRequest: XhrStub,
    }
    const documentStub = {
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => undefined,
      body: { addEventListener: () => undefined },
    }
    // location 必须显式传入：v2.8.1 的同源判据要读 location.origin/href（真实页面里是全局）
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(
      windowStub, documentStub, class {}, locationStub,
    )
    const patched = windowStub.fetch as (i: unknown, n?: Record<string, unknown>) => Promise<unknown>
    // ① URL 对象（DSH 前端真实形态）
    void patched(new URL('http://127.0.0.1:3199/api/session/list'), { headers: { 'content-type': 'application/json' } })
    const h1 = captured[0].init?.headers as Record<string, string>
    expect(h1.authorization).toBe('Bearer TOK123')
    expect(h1['content-type']).toBe('application/json') // 原 header 未丢失
    // ② 字符串 input（带前导斜杠的旧形态）
    void patched('/api/host.describe', {})
    expect((captured[1].init?.headers as Record<string, string>).authorization).toBe('Bearer TOK123')
    // ③ **事故载荷**（v2.8.1 修复本体）：DSH 0.1.7 通用 RPC 通道传的是 `api/<endpoint>`，
    //    **没有前导斜杠**——旧的 s.indexOf('/api') 判据在这里返回 -1，整批 RPC 漏挂凭据 ⇒ 全 401、面板白屏
    void patched('api/settings/describe', { method: 'POST' })
    expect((captured[2].init?.headers as Record<string, string>).authorization).toBe('Bearer TOK123')
    // ④ 非 /api 但同源（/open-in-app/* 实测同样 401）：判据是同源，不做路径白名单
    void patched('open-in-app/apps', {})
    expect((captured[3].init?.headers as Record<string, string>).authorization).toBe('Bearer TOK123')
    // ⑤ 同源静态资源：一并注入（服务端不认也无副作用）——这是「不做路径白名单」的代价，明示以免被当成 bug
    void patched('/assets/logo.png', { headers: { accept: '*/*' } })
    const h5 = captured[4].init?.headers as Record<string, string>
    expect(h5.authorization).toBe('Bearer TOK123')
    expect(h5.accept).toBe('*/*')
    // ⑥ **安全不变量**：跨源一律不带凭据（绝对 URL 与协议相对形态都要挡住）
    void patched('https://evil.example/api/x', {})
    expect((captured[5].init?.headers as Record<string, string> | undefined)?.authorization).toBeUndefined()
    void patched('//evil.example/api/x', {})
    expect((captured[6].init?.headers as Record<string, string> | undefined)?.authorization).toBeUndefined()
    // ⑦ Headers 实例形态（forEach 复制路径）
    const hd = { forEach: (fn: (v: string, k: string) => void) => fn('application/json', 'content-type') }
    void patched('http://127.0.0.1:3199/api/x', { headers: hd })
    const h7 = captured[7].init?.headers as Record<string, string>
    expect(h7['content-type']).toBe('application/json')
    expect(h7.authorization).toBe('Bearer TOK123')
    // ⑧ XHR（0.1.5 文件上传进度 / 侧栏文档预览）：同源请求在 send 前补 Authorization
    const XhrCtor = windowStub.XMLHttpRequest as new () => { open: (m: string, u: string) => void; send: () => void }
    const apiXhr = new XhrCtor()
    apiXhr.open('POST', 'http://127.0.0.1:3199/api/file/upload')
    apiXhr.send()
    expect(xhrHeaders).toEqual(['authorization=Bearer TOK123'])
    // ⑨ XHR 无前导斜杠形态（同一事故的 XHR 分支）
    const relXhr = new XhrCtor()
    relXhr.open('POST', 'api/file/upload')
    relXhr.send()
    expect(xhrHeaders).toHaveLength(2)
    // ⑩ 跨源 XHR：不注入
    const evilXhr = new XhrCtor()
    evilXhr.open('GET', 'https://evil.example/api/x')
    evilXhr.send()
    expect(xhrHeaders).toHaveLength(2)
  })
  it('v2.8.1 bridgeSameOrigin/bridgePath 真值表（页面脚本内联同一份源串）：相对/绝对/跨源/ws/blob/空串', () => {
    const locationStub = { origin: 'http://127.0.0.1:3080', href: 'http://127.0.0.1:3080/?token=T&ob=1' }
    const made = new Function('location', `${SAME_ORIGIN_SOURCE}; return { bridgeSameOrigin, bridgePath }`)(
      locationStub,
    ) as { bridgeSameOrigin: (s: unknown) => boolean; bridgePath: (s: unknown) => string }
    // 同源：相对无斜杠（事故形态）、前导斜杠、绝对 URL、URL 对象、带 query
    expect(made.bridgeSameOrigin('api/settings/describe')).toBe(true)
    expect(made.bridgeSameOrigin('open-in-app/apps')).toBe(true)
    expect(made.bridgeSameOrigin('/api/session/list')).toBe(true)
    expect(made.bridgeSameOrigin('/assets/logo.png')).toBe(true)
    expect(made.bridgeSameOrigin('http://127.0.0.1:3080/api/x')).toBe(true)
    expect(made.bridgeSameOrigin(new URL('http://127.0.0.1:3080/api/x'))).toBe(true)
    expect(made.bridgeSameOrigin('/api/x?token=abc')).toBe(true)
    // 跨源：绝对 URL、协议相对、不同端口、不同主机名写法、非 http 协议
    expect(made.bridgeSameOrigin('https://evil.example/api/x')).toBe(false)
    expect(made.bridgeSameOrigin('//evil.example/api/x')).toBe(false)
    expect(made.bridgeSameOrigin('http://127.0.0.1:3999/api/x')).toBe(false)
    expect(made.bridgeSameOrigin('http://localhost:3080/api/x')).toBe(false)
    // ws/wss **必须判同源**：WebSocket 分支用的就是这条判据（不是"调用方另行判定"——
    // v2.8.1 曾这么以为，于是 WS 分支判跨源、query token 不追、remote.mux 握手 401，真机回归）。
    // 原因：URL.origin 对 ws: 原样带 'ws://'，与页面 'http://' 永不相等 ⇒ 归一化后再比。
    expect(made.bridgeSameOrigin('ws://127.0.0.1:3080/api/remote.mux')).toBe(true)
    expect(made.bridgeSameOrigin(new URL('ws://127.0.0.1:3080/api/remote.mux'))).toBe(true)
    // wss 归一为 https：与 http 页面仍不同源（安全不变量不放宽）
    expect(made.bridgeSameOrigin('wss://127.0.0.1:3080/api/x')).toBe(false)
    expect(made.bridgeSameOrigin('ws://evil.example/api/x')).toBe(false)
    expect(made.bridgeSameOrigin('ws://127.0.0.1:3999/api/x')).toBe(false)
    // blob: 的 origin 委托给内层 URL ⇒ 归一化不误伤它
    expect(made.bridgeSameOrigin('blob:http://127.0.0.1:3080/abc')).toBe(true)
    expect(made.bridgeSameOrigin('data:text/plain,x')).toBe(false)
    // 空/畸形：不得误判为同源（空串会解析成文档自身）
    expect(made.bridgeSameOrigin('')).toBe(false)
    expect(made.bridgeSameOrigin(undefined)).toBe(false)
    expect(made.bridgeSameOrigin(null)).toBe(false)
    // bridgePath：解析后的 pathname（供上传 Worker 的精确路由判定用）；非同源返回空串
    expect(made.bridgePath('api/session/uploadFileBinary')).toBe('/api/session/uploadFileBinary')
    expect(made.bridgePath('/open-in-app/apps')).toBe('/open-in-app/apps')
    expect(made.bridgePath('https://evil.example/api/session/uploadFile')).toBe('')
  })
  it('v2.8.2 WebSocket 行为级：真构造一个 WebSocket，断言同源 ws 追加 query token、跨源不追加（v2.8.1 回归本体）', () => {
    // 为什么必须**行为级**：v2.8.1 给 WS 分支只留了字符串断言（`toContain('window.WebSocket')`），
    // 从未真的 `new` 过一个 WebSocket，于是「URL.origin 对 ws: 自带 'ws://' 前缀 ⇒ 与页面 origin 永不相等」
    // 这个坑一路全绿活到真机。字符串断言只能证明"代码在那儿"，证明不了"它算对了"。
    const wsUrls: string[] = []
    const WsStub = function (this: Record<string, unknown>, url: string): void {
      wsUrls.push(String(url))
    } as unknown as { CONNECTING: number; prototype: Record<string, unknown> }
    WsStub.prototype = {}
    WsStub.CONNECTING = 0
    const locationStub = { origin: 'http://127.0.0.1:3199', href: 'http://127.0.0.1:3199/?token=T&ob=1' }
    const windowStub: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      __DSH_EMBED_TOKEN__: 'TOK123',
      parent: null,
      location: locationStub,
      addEventListener: () => undefined,
      WebSocket: WsStub,
    }
    const documentStub = {
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => undefined,
      body: { addEventListener: () => undefined },
    }
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(
      windowStub, documentStub, class {}, locationStub,
    )
    const Ws = windowStub.WebSocket as new (u: string) => unknown
    // ① **事故载荷**：会话主通道 ws://127.0.0.1:3199/...（origin 字面量是 'ws://…'）
    new Ws('ws://127.0.0.1:3199/api/remote.mux')
    expect(wsUrls[0]).toBe('ws://127.0.0.1:3199/api/remote.mux?token=TOK123')
    // ② 已带 query ⇒ 用 & 追加
    new Ws('ws://127.0.0.1:3199/api/x?a=1')
    expect(wsUrls[1]).toBe('ws://127.0.0.1:3199/api/x?a=1&token=TOK123')
    // ③ 安全不变量：跨源 ws 绝不带凭据
    new Ws('ws://evil.example/api/remote.mux')
    expect(wsUrls[2]).toBe('ws://evil.example/api/remote.mux')
    // ④ 异端口的本机服务同样不带（token 只属于本机 DSH 服务）
    new Ws('ws://127.0.0.1:3999/api/remote.mux')
    expect(wsUrls[3]).toBe('ws://127.0.0.1:3999/api/remote.mux')
  })
  it('v2.3.2 嵌入认证适配器（服务端）：包裹 requestRejection/authorizeIndex，条件化且可探测失效；.mjs 语法有效', async () => {
    const p = bridgePluginSource()
    expect(p).toContain('embedPatchAuth')
    expect(p).toContain('requestRejection')
    expect(p).toContain('authorizeIndex')
    // 关键安全不变量的文字证据：只覆盖 401 判定（fence 403 原样）、index 必须 ob=1+token（浏览器 303 路径不动）
    expect(p).toContain('if (verdict !== 401) return verdict')
    expect(p).toContain("sp.get(EMBED_MARKER_QUERY) === '1'")
    // 防重复打补丁 + 探测失败自动失效
    expect(p).toContain('__dshEmbedPatched')
    expect(p).toContain("typeof conn.authenticatedUrl !== 'function'")
    const { transformSync } = await import('esbuild')
    expect(() => transformSync(p, { loader: 'js' })).not.toThrow()
  })
  it('v2.8.12 嵌入认证适配器：DSH 0.2.1-rc.2 起补包 admit()（/api 与 WS 升级的直连鉴权门），401-only 且保留 fence 403', () => {
    const p = bridgePluginSource()
    // 0.2.1-rc.2 的 /api 路由直接调 connection.admit(req)，不再经 requestRejection——
    // 只包 requestRejection 会让嵌入模式（ob=1 直发 index、无 cookie）全 401，聊天/工作区/插件管理器
    // 与 apply 期调 remote 的 cot-translation 一起 failed。因此必须同时包 admit。
    expect(p).toContain("typeof conn.admit === 'function' ? proto.admit : null")
    expect(p).toContain('if (!origRejection && !origAdmit && !origIndex) return')
    expect(p).toContain('const admission = origAdmit.call(this, req)')
    // 只覆盖 401：正常放行（有 peer）、fence 403、disposed 401 均原样返回
    expect(p).toContain('if (!admission || admission.rejection !== 401) return admission')
    expect(p).toContain('if (this.disposed === true) return admission')
    // 两路凭据（Bearer 头、query token）放行结果与官方 cookie 路径同权
    expect(p).toContain("{ peer: this.browserPeer }")
    expect(p).toContain("if (embedHeader(req, 'authorization') === 'Bearer ' + token) return { peer: this.browserPeer }")
    expect(p).toContain("if (sp && sp.get(EMBED_TOKEN_QUERY) === token) return { peer: this.browserPeer }")
  })
  it('v2.9.5 authorizeIndex 兼容 Fetch Request（绝对 URL）：仅 GET /?token&ob=1 直发 index', async () => {
    // DSH 0.2.2 把 index 静态兜底改成 Fetch API 资源：serveStatic(request, …) 把 Fetch 的 Request
    // 直接交给 connection.authorizeIndex，req.url 变成**绝对 URL**。旧判据（砍掉 ? 后与 '/' 比较）
    // 在绝对 URL 下恒假 ⇒ ob=1 快速通道静默失效 ⇒ 303 + SameSite=Strict cookie ⇒ 跨站 iframe 401。
    // 这里做**行为级**用例：把生成的插件模块真 import 进来、用假 conn 走 apply 注入，
    // 再按 0.2.2 的真实请求形态调用被包裹的 authorizeIndex（不是字符串断言）。
    const { transformSync } = await import('esbuild')
    // 生成物是 ESM：先用 esbuild 转成 CJS，再用真实 require 求值（避免 vitest/vite 去解析临时文件的 import）。
    const cjs = transformSync(bridgePluginSource(), { loader: 'js', format: 'cjs' }).code
    const req = createRequire(import.meta.url)
    const mod = { exports: {} as Record<string, unknown> }
    new Function('require', 'module', 'exports', cjs)(req, mod, mod.exports)
    const plugin = mod.exports as { apply: (ctx: unknown) => void }
    class FakeConn {
      readonly disposed = false
      readonly browserPeer = { id: 'peer' }
      authenticatedUrl(base: string): string {
        return `${base}?token=TK`
      }
      requestRejection(_req: unknown): number {
        return 401
      }
      admit(_req: unknown): { rejection: number } {
        return { rejection: 401 }
      }
      authorizeIndex(_req: unknown, _res: unknown): boolean {
        return false
      }
    }
    const conn = new FakeConn()
    plugin.apply({
      inject: (deps: string[], fn: (c: unknown) => void): void => {
        if (deps.includes('connection')) fn({ connection: conn })
      },
      effect: (): void => undefined,
      on: (): void => undefined,
    })
    // 0.2.2 形态：Fetch Request 的绝对 URL（本次真机故障形态）
    expect(conn.authorizeIndex({ method: 'GET', url: 'http://127.0.0.1:3080/?token=TK&ob=1', headers: {} }, {})).toBe(true)
    // 旧版 node:http 形态：相对 URL 必须继续成立（修 A 不能坏 B）
    expect(conn.authorizeIndex({ method: 'GET', url: '/?token=TK&ob=1', headers: {} }, {})).toBe(true)
    // 安全不变量：无 ob / token 不符 / 非根路径 / 非 GET 一律交回官方判定（浏览器 303 流程不受影响）
    expect(conn.authorizeIndex({ method: 'GET', url: 'http://127.0.0.1:3080/?token=TK', headers: {} }, {})).toBe(false)
    expect(conn.authorizeIndex({ method: 'GET', url: 'http://127.0.0.1:3080/?token=OTHER&ob=1', headers: {} }, {})).toBe(false)
    expect(conn.authorizeIndex({ method: 'GET', url: 'http://127.0.0.1:3080/api/x?token=TK&ob=1', headers: {} }, {})).toBe(false)
    expect(conn.authorizeIndex({ method: 'POST', url: 'http://127.0.0.1:3080/?token=TK&ob=1', headers: {} }, {})).toBe(false)
  })
  describe('v3.1.0 DSH 0.3.0 事件级嵌入适配器（embedPatchAuthV3）', () => {
    /** 用假 ctx/conn/httpCtx 跑一遍生成插件的 apply，返回装上的监听器与被注入的 index 变换。 */
    async function activate(ready: () => boolean): Promise<{
      authorize: ((req: unknown, policy?: unknown) => unknown)[]
      request: ((req: unknown, res: unknown, next: () => Promise<void>) => Promise<unknown> | unknown)[]
      onOptions: Record<string, unknown>
      webServer: { getOrigin: () => string; readResource: (r: Request, p: unknown) => Promise<Response>; tapIndex: (f: (h: string) => string) => () => void }
      entryUrl: ((base: string, entries: { label?: string; url: string }[]) => void)[]
      conn: { browserPeer: { id: string; signal: { aborted: boolean } }; disposed: boolean; admit: (facts: { headers?: Record<string, unknown> }) => unknown }
    }> {
      const { transformSync } = await import('esbuild')
      const cjs = transformSync(bridgePluginSource(), { loader: 'js', format: 'cjs' }).code
      const req = createRequire(import.meta.url)
      const mod = { exports: {} as Record<string, unknown> }
      new Function('require', 'module', 'exports', cjs)(req, mod, mod.exports)
      const plugin = mod.exports as { apply: (ctx: unknown) => void }

      const authorize: ((r: unknown, p?: unknown) => unknown)[] = []
      const request: ((r: unknown, res: unknown, next: () => Promise<void>) => Promise<unknown> | unknown)[] = []
      const entryUrl: ((base: string, entries: { label?: string; url: string }[]) => void)[] = []
      const taps: ((h: string) => string)[] = []
      const onOptions: Record<string, unknown> = {}
      const webServer = {
        getOrigin: (): string => 'http://127.0.0.1:3081',
        tapIndex: (fn: (h: string) => string): (() => void) => {
          taps.push(fn)
          return () => undefined
        },
        // 与 0.3.0 的 readResource 对齐：命中 fallback 资源后返回渲染过的 index（tapIndex 已生效）
        readResource: async (r: Request): Promise<Response> => {
          const html = '<!doctype html><html><head><title>t</title></head><body></body></html>'
          return new Response(taps.reduce((acc, fn) => fn(acc), html), {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
          })
        },
      }
      const httpCtx = {
        webServer,
        on: (name: string, handler: (...args: never[]) => unknown, options?: unknown): void => {
          onOptions[name] = options
          if (name === 'webserver/authorize') authorize.push(handler as never)
          else if (name === 'webserver/request') request.push(handler as never)
          else if (name === 'webserver/entry-url') entryUrl.push(handler as never)
        },
        // 模拟 token 插件的官方收集器：就绪后才 push 带 token 的登录链接
        emit: (name: string, base: string, entries: { label?: string; url: string }[]): void => {
          if (name !== 'webserver/entry-url' || !ready()) return
          entries.push({ label: 'dsh web', url: `${base}?token=TK3` })
        },
        effect: (fn: () => unknown): void => {
          fn()
        },
      }
      // 0.3.0 的 connection 没有 authenticatedUrl（这正是 V3 分支的触发条件）；admit 仍在，桥接
      // 拿它做 Host 闸：非 loopback Host 判 403（伪造 Host / DNS rebinding），loopback 则通过到认证层
      // 返回 401（embedHostAccepted 已先拿掉 cookie/authorization，所以这里总是 401）。
      const baseConn = {
        browserPeer: { id: 'peer', signal: { aborted: false } },
        disposed: false,
        admit: (facts: { headers?: Record<string, unknown> }): unknown => {
          const raw = (facts && facts.headers) || {}
          const host = String(raw.host || '')
          const hostname = host.replace(/:\d+$/, '')
          if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(hostname)) return { rejection: 403 }
          return { rejection: 401 }
        },
      }
      // conn.admit 必须位于原型上：V3 补丁与旧分支一样包 proto.admit；也贴近真实 Cordis 服务实例。
      const conn = Object.assign(Object.create({ admit: baseConn.admit }), {
        browserPeer: baseConn.browserPeer,
        disposed: baseConn.disposed,
      })
      plugin.apply({
        inject: (deps: string[], fn: (c: unknown) => void): void => {
          if (deps.includes('connection')) fn({ connection: conn })
          if (deps.includes('webServer')) fn(httpCtx)
        },
        effect: (): void => undefined,
        on: (): void => undefined,
      })
      return { authorize, request, onOptions, webServer, entryUrl, conn }
    }

    /** 假 ServerResponse：记录状态/头/体，供断言直发路径。 */
    function fakeResponse(): { statusCode: number; headers: Record<string, string>; body: Buffer | undefined; headersSent: boolean; ended: boolean; destroyed: boolean; writeHead: (s: number, h?: Record<string, string>) => void; end: (b?: Buffer) => void; destroy: () => void } {
      return {
        statusCode: 0,
        headers: {},
        body: undefined,
        headersSent: false,
        ended: false,
        destroyed: false,
        writeHead(status: number, headers?: Record<string, string>): void {
          this.statusCode = status
          this.headers = headers ?? {}
          this.headersSent = true
        },
        end(body?: Buffer): void {
          this.body = body
          this.ended = true
        },
        destroy(): void {
          this.destroyed = true
        },
      }
    }

    it('生成的插件源码里 V3 分支齐备，旧分支标记一个不少', () => {
      const p = bridgePluginSource()
      // V3 三件事：取 token（entry-url 收集）、准入放行（authorize + prepend）、index 直发（request + readResource）
      expect(p).toContain('function embedTokenV3(')
      expect(p).toContain("httpCtx.emit('webserver/entry-url'")
      expect(p).toContain('function embedPatchAuthV3(')
      expect(p).toContain("httpCtx.on('webserver/authorize'")
      expect(p).toContain("httpCtx.on('webserver/request'")
      expect(p).toContain('{ prepend: true })')
      expect(p).toContain('server.readResource(new Request(target, { method: request.method, headers: headers }), peer)')
      // 凭据判据：Bearer / ob=1+query / 仅 upgrade 的裸 query；全部全等比较（不许 startsWith/正则放宽）
      expect(p).toContain('function embedCredentialMatch(')
      expect(p).toContain("if (embedHeader(req, 'authorization') === 'Bearer ' + token) return true")
      expect(p).toContain('if (!sp || sp.get(EMBED_TOKEN_QUERY) !== token) return false')
      expect(p).toContain("if (sp.get(EMBED_MARKER_QUERY) === '1') return true")
      expect(p).toContain("if (req && req.transport === 'upgrade') return true")
      // Host 闸（0.3.0-rc.2 实测）：伪造 Host + 合法 Bearer 曾能绕过 fence，必须用 conn.admit 的 Host 判据兜住
      expect(p).toContain('function embedHostAccepted(')
      expect(p).toContain("if (!conn || typeof conn.admit !== 'function') return false")
      expect(p).toContain("if (policy === 'anonymous') return undefined")
      expect(p).toContain('if (!embedHostAccepted(request, conn)) return undefined')
      expect(p).toContain('if (!embedHostAccepted(request, conn)) return next()')
      // 特性探测而非版本号比较
      expect(p).toContain('typeof conn.authenticatedUrl !== \'function\'')
      expect(p).toContain("typeof server.readResource !== 'function'")
      expect(p).toContain("if (typeof conn.admit !== 'function') return false")
      // 取不到 token 必须留痕（不静默）
      expect(p).toContain("embedLog('v3 token unavailable')")
      // 0.2.x 旧分支原样保留：三包裹与防重复标记仍在
      expect(p).toContain('__dshEmbedPatched')
      expect(p).toContain('requestRejection')
      expect(p).toContain('authorizeIndex')
      expect(p).toContain("const admission = origAdmit.call(this, req)")
      // v3.4.2：直接调用 connection.admit() 的插件路由（dsh-market）同样认嵌入 Bearer（401-only）
      expect(p).toContain('__dshEmbedAdmitPatched')
      expect(p).toContain('const origAdmitV3 = proto.admit')
      expect(p).toContain('if (!admission || admission.rejection !== 401) return admission')
      expect(p).toContain('if (embedCredentialMatch(req, token)) return { peer: this.browserPeer || peer }')
    })

    it('准入事件：ob=1+token / Bearer / WS 升级 query 放行；缺凭据、错凭据、伪造 Host、匿名路由一律放回原判', async () => {
      const { authorize, onOptions, conn } = await activate(() => true)
      expect(authorize).toHaveLength(1)
      // 必须 prepend：否则 connection 的栅栏先返回 deny，桥接永远轮不到
      expect(onOptions['webserver/authorize']).toEqual({ prepend: true })
      const handler = authorize[0]
      const allow = { kind: 'allow', peer: { id: 'peer', signal: { aborted: false } } }
      const trusted = { host: '127.0.0.1:3081' }
      // ① ob=1 + token 全等（0.3.0 的 WebAuthRequest：url 是 URL 对象）
      expect(handler({ url: new URL('http://127.0.0.1:3081/?token=TK3&ob=1'), headers: trusted, method: 'GET', transport: 'http' }, 'required')).toEqual(allow)
      // ② Bearer 全等（/api 与 WS 升级靠这条）
      expect(handler({ url: new URL('http://127.0.0.1:3081/api/session/list'), headers: { ...trusted, authorization: 'Bearer TK3' }, method: 'POST', transport: 'http' }, 'required')).toEqual(allow)
      // ②b A4：跨站头下 Bearer 同样放行（Host 闸保留；Origin/Sec-Fetch-Site 不参与凭据路径）
      expect(handler({ url: new URL('http://127.0.0.1:3081/api/session/list'), headers: { ...trusted, authorization: 'Bearer TK3', origin: 'app://obsidian.md', 'sec-fetch-site': 'cross-site' }, method: 'POST', transport: 'http' }, 'required')).toEqual(allow)
      // ③ WS 升级：浏览器 WebSocket 不能带 Authorization，桥接脚本只能追 query token（无 ob）；
      // 0.3.0-rc.2 实测不修这条会 401（dsh-client-remote-connection 的 /api/remote.mux 升级）。
      expect(handler({ url: new URL('http://x/api/remote.mux?token=TK3'), headers: trusted, method: 'GET', transport: 'upgrade' }, 'required')).toEqual(allow)
      // ④ 缺失 / 错误 / 少了 ob 的 HTTP / 错误凭据 —— 一律 undefined，让 connection 的 401/403 原判生效
      expect(handler({ url: new URL('http://x/'), headers: trusted, method: 'GET', transport: 'http' }, 'required')).toBeUndefined()
      expect(handler({ url: new URL('http://x/?token=OTHER&ob=1'), headers: trusted, method: 'GET', transport: 'http' }, 'required')).toBeUndefined()
      expect(handler({ url: new URL('http://x/?token=TK3'), headers: trusted, method: 'GET', transport: 'http' }, 'required')).toBeUndefined()
      // 0.3.0：HTTP API 的裸 query token 不再是凭据（旧 0.2.x 的 query 通道只在 upgrade 传输上保留）
      expect(handler({ url: new URL('http://x/api/session/list?token=TK3'), headers: trusted, method: 'POST', transport: 'http' }, 'required')).toBeUndefined()
      expect(handler({ url: new URL('http://x/api/x'), headers: { ...trusted, authorization: 'Bearer OTHER' }, method: 'POST', transport: 'http' }, 'required')).toBeUndefined()
      // ⑤ 伪造 Host + 合法凭据（Bearer / WS query / ob=1）→ 仍 undefined（落回上游 fence 403；Host 闸兜住）
      expect(handler({ url: new URL('http://x/api/session/list'), headers: { host: 'evil.test', authorization: 'Bearer TK3' }, method: 'POST', transport: 'http' }, 'required')).toBeUndefined()
      expect(handler({ url: new URL('http://x/api/remote.mux?token=TK3'), headers: { host: 'evil.test' }, method: 'GET', transport: 'upgrade' }, 'required')).toBeUndefined()
      expect(handler({ url: new URL('http://x/?token=TK3&ob=1'), headers: { host: 'evil.test' }, method: 'GET', transport: 'http' }, 'required')).toBeUndefined()
      // ⑥ 匿名路由不插队；connection 已 disposed 时也不放行
      expect(handler({ url: new URL('http://x/connect?token=TK3'), headers: { ...trusted, authorization: 'Bearer TK3' }, method: 'GET', transport: 'http' }, 'anonymous')).toBeUndefined()
      conn.disposed = true
      expect(handler({ url: new URL('http://x/api/session/list'), headers: { ...trusted, authorization: 'Bearer TK3' }, method: 'POST', transport: 'http' }, 'required')).toBeUndefined()
    })

    it('v3.4.2 直接调用 connection.admit 的插件路由（dsh-market）也认嵌入 Bearer：401-only 且保留 403 栅栏', async () => {
      const { conn, authorize } = await activate(() => true)
      expect(authorize).toHaveLength(1)
      const trusted = { host: '127.0.0.1:3081' }
      // dsh-market 的 refuseUnadmitted 走 admissionFacts(request) → connection.admit(facts)：
      // 只有 Host 栅栏已通过才会得到 401，桥接在此按同一 Bearer 放行并返回同一 browserPeer。
      expect(conn.admit({ headers: { ...trusted, authorization: 'Bearer TK3' } })).toEqual({ peer: conn.browserPeer })
      // 无凭据 / 错凭据：原判 401 原样返回（普通浏览器仍需 cookie）
      expect(conn.admit({ headers: trusted })).toEqual({ rejection: 401 })
      expect(conn.admit({ headers: { ...trusted, authorization: 'Bearer OTHER' } })).toEqual({ rejection: 401 })
      // 伪造 Host + 合法 Bearer：403 栅栏优先，不得被凭据覆盖
      expect(conn.admit({ headers: { host: 'evil.test', authorization: 'Bearer TK3' } })).toEqual({ rejection: 403 })
      // 连接已 disposed：即使 Bearer 全等也保持 401
      conn.disposed = true
      expect(conn.admit({ headers: { ...trusted, authorization: 'Bearer TK3' } })).toEqual({ rejection: 401 })
    })

    it('请求事件：GET/HEAD 的 ob=1+token 直发渲染结果（200 且注入桥接），其余一律 next()', async () => {
      const { request, onOptions } = await activate(() => true)
      expect(request).toHaveLength(1)
      expect(onOptions['webserver/request']).toEqual({ prepend: true })
      const handler = request[0]
      const trusted = { host: '127.0.0.1:3081' }
      // GET：直发 200，body 含桥接脚本与本次进程的 embed token（证明 tapIndex 注入仍在链上）
      const res = fakeResponse()
      let nextCalls = 0
      await handler({ method: 'GET', url: '/?token=TK3&ob=1', headers: trusted }, res, async () => { nextCalls++ })
      expect(nextCalls).toBe(0)
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toContain('text/html')
      const html = String(res.body)
      expect(html).toContain('__DSH_OBSIDIAN_BRIDGE__')
      expect(html).toContain('__DSH_EMBED_TOKEN__')
      expect(html).toContain('TK3')
      // 跨站首屏导航（A2/A3 的真实形态）：Origin app://obsidian.md + Sec-Fetch-Site: cross-site 仍直发 200
      const cross = fakeResponse()
      await handler({ method: 'GET', url: '/?token=TK3&ob=1', headers: { ...trusted, origin: 'app://obsidian.md', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' } }, cross, async () => { nextCalls++ })
      expect(cross.statusCode).toBe(200)
      expect(nextCalls).toBe(0)
      // HEAD：同状态同头，但不写 body
      const head = fakeResponse()
      await handler({ method: 'HEAD', url: '/?token=TK3&ob=1', headers: trusted }, head, async () => { nextCalls++ })
      expect(head.statusCode).toBe(200)
      expect(head.ended).toBe(true)
      expect(head.body).toBeUndefined()
      expect(nextCalls).toBe(0)
      // 回归红线：无 ob=1（浏览器 303 流程）、token 不符、非根路径、非 GET/HEAD、伪造 Host、缺 Host 都交回后继
      for (const [req] of [
        [{ method: 'GET', url: '/?token=TK3', headers: trusted }],
        [{ method: 'GET', url: '/?token=OTHER&ob=1', headers: trusted }],
        [{ method: 'GET', url: '/api/session/list?token=TK3&ob=1', headers: trusted }],
        [{ method: 'POST', url: '/?token=TK3&ob=1', headers: trusted }],
        [{ method: 'GET', url: '/?token=TK3&ob=1', headers: { host: 'evil.test' } }],
        [{ method: 'GET', url: '/?token=TK3&ob=1', headers: {} }],
      ] as [{ method: string; url: string; headers: Record<string, string> }][]) {
        const skipped = fakeResponse()
        await handler(req, skipped, async () => { nextCalls++ })
        expect(skipped.headersSent).toBe(false)
      }
      expect(nextCalls).toBe(6)
    })

    it('取 token 的时序：收集器比桥接晚就绪时，靠启动广播 entry-url 二次收集后仍装上（0.3.0 实测时序）', async () => {
      // 实测：桥接在 patch 层、比 web 组合先 apply，激活瞬间 `webserver/entry-url` 上还没有 token
      // 插件的收集器（entries=0）。这里复刻该时序：首次 emit 收集器未就绪 → 不装、不闲；
      // 等 CLI 广播 entry-url（=就绪信号）后在本轮 emit 结束重取一次。
      let ready = false
      const { authorize, request, entryUrl } = await activate(() => ready)
      expect(authorize).toHaveLength(0)
      expect(request).toHaveLength(0)
      expect(entryUrl).toHaveLength(1)
      ready = true
      entryUrl[0]('http://127.0.0.1:3081', [])
      // 就绪信号里不能同步再收集（token 插件的监听器排在本插件之后），转 microtask 后成功
      await new Promise<void>((resolve) => { queueMicrotask(() => resolve()) })
      await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
      expect(authorize).toHaveLength(1)
      expect(request).toHaveLength(1)
    })
  })
  it('v2.9.0 embedFrameUrl(launchUrl, fallbackOrigin)：有启动链接加 ob=1；无链接回落到 fallbackOrigin + "/"', () => {
    expect(embedFrameUrl('', 'http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080/')
    expect(embedFrameUrl('  ', 'http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080/')
    expect(embedFrameUrl('http://127.0.0.1:3080/?token=abc', 'http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080/?token=abc&ob=1')
    expect(embedFrameUrl('http://127.0.0.1:3080/', 'http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080/?ob=1')
  })
  it('v2.9.0 embedFrameUrl 回落支持 IPv6 与 https（自定义服务地址 / 协议）', () => {
    // IPv6 的 origin 由调用方（endpointOrigin）带方括号给出，这里只负责拼结尾斜杠
    expect(embedFrameUrl('', 'http://[::1]:3080')).toBe('http://[::1]:3080/')
    expect(embedFrameUrl('', 'https://[::1]:3443')).toBe('https://[::1]:3443/')
    expect(embedFrameUrl('', 'https://192.168.1.5:3080')).toBe('https://192.168.1.5:3080/')
    // 启动链接优先：https 认证链接同样只追加 ob=1
    expect(embedFrameUrl('https://[::1]:3443/?token=abc', 'http://[::1]:3443')).toBe('https://[::1]:3443/?token=abc&ob=1')
  })
  it('注入脚本不含控制字符（回归：labelPrefixed 的 \\b 曾编译成退格字节 0x08 导致标签跳过失效）', () => {
    const s = bridgeScriptSource()
    // eslint-disable-next-line no-control-regex
    expect(s).not.toMatch(/[\x00-\x08\x0b-\x1f]/)
    expect(s).toContain('delete)\\b/i')
    expect(s).not.toContain('delete)\x08')
  })
  it('包含路径点击重定向的消息与解析标记', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('dsh-open-in-obsidian')
    expect(s).toContain('dsh-open-cfg')
    expect(s).toContain('resolveTxt')
    expect(s).toContain('obsidian')
    // v2.9.6：路径来源三处都要认——title（产物 chip）、data-*（审查栏文件选择器）、
    // aria-describedby（改动文件卡片的隐藏绝对路径说明）
    expect(s).toContain('pathOf')
    expect(s).toContain('getAttribute')
    expect(s).toContain('aria-describedby')
    expect(s).toContain('describedPath')
    expect(s).toContain('clickPath')
  })
  it('不包含会破坏 HTML 注入的片段', () => {
    const s = bridgeScriptSource()
    expect(s).not.toContain('</script>')
    expect(s).not.toContain('${')
  })
  it('可解析（new Function 不抛错）——防单行压缩导致 ASI 语法错误', () => {
    // 回归：曾因 `})` 与 `try{` 同行无分号导致整段脚本解析失败、从不执行
    expect(() => new Function(bridgeScriptSource())).not.toThrow()
  })
  it('esbuild 级语法校验（捕获 IIFE 包装下 new Function 盲区：`)` 与 `identifier` 粘连类 ASI 错）', async () => {
    // 回归：logKbd('...') 后直接接 document.addEventListener 无分号 → ")document" 被解析为调用
    const { transformSync } = await import('esbuild')
    expect(() => transformSync(bridgeScriptSource(), { loader: 'js' })).not.toThrow()
  })
  it('执行后置位桥接标记并注册 message/click 监听（最小 window/document stub）', () => {
    const listeners: Record<string, (e: unknown) => void> = {}
    const windowStub: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      parent: null,
      location: { origin: 'http://127.0.0.1:3080', href: 'http://127.0.0.1:3080/' },
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners[type] = fn
      },
      HTMLTextAreaElement: { prototype: { value: '' } },
    }
    const documentStub = {
      querySelector: () => null,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners[type] = fn
      },
      body: { addEventListener: () => undefined },
    }
    const EventStub = class {}
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(
      windowStub,
      documentStub,
      EventStub,
      windowStub.location,
    )
    expect(windowStub.__DSH_OBSIDIAN_BRIDGE__).toBe(true)
    expect(typeof listeners.message).toBe('function')
    // 快捷键透传：keydown 监听必须注册（防 ASI 语法错误回归——曾导致整段脚本解析失败）
    expect(typeof listeners.keydown).toBe('function')
  })
  /**
   * v2.9.6：跑一遍页面脚本并捕获消息/点击通道。
   * 为什么要真跑：点击路由的判据是「路径候选 → resolveTxt → readable」三段串联，
   * 只做字符串断言无法发现候选来源漏配（本次事故形态）。
   */
  function runClickableBridge(): {
    fireMessage: (data: unknown) => void
    fireClick: (target: unknown) => { posted: unknown[]; prevented: boolean }
  } {
    const winListeners: Array<{ type: string; fn: (e: unknown) => void }> = []
    const docListeners: Array<{ type: string; fn: (e: unknown) => void }> = []
    let posted: unknown[] = []
    const parent = { postMessage: (m: unknown): void => { posted.push(m) } }
    const body = { tagName: 'BODY' }
    const described = { textContent: 'D:\\vault\\03 area\\a.md' }
    const win: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      parent,
      location: { origin: 'http://127.0.0.1:3080', href: 'http://127.0.0.1:3080/' },
      addEventListener: (type: string, fn: (e: unknown) => void): void => {
        winListeners.push({ type, fn })
      },
    }
    const doc = {
      body,
      head: { appendChild: (): void => undefined },
      querySelector: (): null => null,
      querySelectorAll: (): unknown[] => [],
      createElement: (): Record<string, unknown> => ({ style: {}, appendChild: (): void => undefined }),
      getElementById: (id: string): unknown => (id === ':r1:' ? described : null),
      addEventListener: (type: string, fn: (e: unknown) => void): void => {
        docListeners.push({ type, fn })
      },
    }
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(win, doc, class {}, win.location)
    return {
      fireMessage: (data: unknown): void => {
        for (const l of winListeners) if (l.type === 'message') l.fn({ source: parent, data })
      },
      fireClick: (target: unknown): { posted: unknown[]; prevented: boolean } => {
        posted = []
        let prevented = false
        const event = {
          target,
          preventDefault: (): void => { prevented = true },
          stopPropagation: (): void => undefined,
        }
        for (const l of docListeners) if (l.type === 'click') l.fn(event)
        return { posted: [...posted], prevented }
      },
    }
  }
  it('v2.9.6 点击「改动文件卡片」→ 用 aria-describedby 的绝对路径转发 Obsidian（旧版只看 title/textContent，点击被吞成 DSH「第 N 轮改动」侧栏）', () => {
    const bridge = runClickableBridge()
    bridge.fireMessage({ type: 'dsh-open-cfg', vaultRoot: 'D:\\vault' })
    // 真实形态：可见文本只有「已编辑 <文件名> +288 -0」，路径在 aria-describedby 指的隐藏说明里
    const target = {
      tagName: 'BUTTON',
      textContent: '已编辑 a.md\n+288\n-0',
      getAttribute: (k: string): string | null => (k === 'aria-describedby' ? ':r1:' : null),
      parentElement: { tagName: 'BODY' },
    }
    const r = bridge.fireClick(target)
    expect(r.prevented).toBe(true)
    expect(r.posted).toContainEqual({ type: 'dsh-open-in-obsidian', path: 'D:/vault/03 area/a.md' })
  })
  it('v2.9.6 回归：title 属性 / 可见文本路径 / data-review-file 三条旧来源仍照常转发', () => {
    const bridge = runClickableBridge()
    bridge.fireMessage({ type: 'dsh-open-cfg', vaultRoot: 'D:\\vault' })
    const byTitle = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '',
      getAttribute: (k: string): string | null => (k === 'title' ? 'D:\\vault\\b.md' : null),
      parentElement: { tagName: 'BODY' },
    })
    expect(byTitle.posted).toContainEqual({ type: 'dsh-open-in-obsidian', path: 'D:/vault/b.md' })
    const byText = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '03 area/c.md',
      getAttribute: (): null => null,
      parentElement: { tagName: 'BODY' },
    })
    expect(byText.posted).toContainEqual({ type: 'dsh-open-in-obsidian', path: 'D:/vault/03 area/c.md' })
    const byData = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '',
      getAttribute: (k: string): string | null => (k === 'data-review-file' ? '03 area/c.md' : null),
      parentElement: { tagName: 'BODY' },
    })
    expect(byData.posted).toContainEqual({ type: 'dsh-open-in-obsidian', path: 'D:/vault/03 area/c.md' })
  })
  it('v2.9.6 反例：卡片里只有「已编辑 xxx.md」而无路径来源时不拦截（不能把所有按钮点击都吞掉）', () => {
    const bridge = runClickableBridge()
    bridge.fireMessage({ type: 'dsh-open-cfg', vaultRoot: 'D:\\vault' })
    const r = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '已编辑 a.md\n+288\n-0',
      getAttribute: (): null => null,
      parentElement: { tagName: 'BODY' },
    })
    expect(r.prevented).toBe(false)
    expect(r.posted).toEqual([])
  })
  it('v2.9.6 反例：aria-haspopup 控件（审查栏文件下拉，title 恰是文件路径）必须留给 DSH 开菜单', () => {
    const bridge = runClickableBridge()
    bridge.fireMessage({ type: 'dsh-open-cfg', vaultRoot: 'D:\\vault' })
    const r = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '',
      getAttribute: (k: string): string | null => (k === 'aria-haspopup' ? 'menu' : k === 'title' ? '03 area/b.md' : null),
      parentElement: { tagName: 'BODY' },
    })
    expect(r.prevented).toBe(false)
    expect(r.posted).toEqual([])
  })
  it('v2.9.6 审查栏「在侧边栏打开」按钮：从所在审查栏的 data-review-file 反查目标并转发 Obsidian', () => {
    const bridge = runClickableBridge()
    bridge.fireMessage({ type: 'dsh-open-cfg', vaultRoot: 'D:\\vault' })
    const box = { querySelector: (): unknown => ({ getAttribute: (k: string): string | null => (k === 'data-review-file' ? '03 area/d.md' : null) }) }
    const r = bridge.fireClick({
      tagName: 'BUTTON',
      textContent: '',
      getAttribute: (k: string): string | null => (k === 'data-review-tool' ? 'open-file' : null),
      closest: (): unknown => box,
      parentElement: { tagName: 'BODY' },
    })
    expect(r.prevented).toBe(true)
    expect(r.posted).toContainEqual({ type: 'dsh-open-in-obsidian', path: 'D:/vault/03 area/d.md' })
  })
})

describe('v2.6.0 面板内上传修复（B 主：Worker 消息补 token；A 兜底：__DSH_FILE_UPLOAD__ 钩子）', () => {
  /** 造一个 window stub（默认 iframe 形态：top!==self；带嵌入 token 与可捕获的 fetch）。 */
  function makeWin(over: Record<string, unknown> = {}): Record<string, unknown> {
    const win: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      __DSH_EMBED_TOKEN__: 'TOK123',
      parent: null,
      location: { origin: 'http://127.0.0.1:3199', href: 'http://127.0.0.1:3199/' },
      addEventListener: () => undefined,
      fetch: () => Promise.resolve({ status: 200, text: () => Promise.resolve('{}') }),
      top: { frameElement: null }, // ≠ self ⇒ iframe 场景
      ...over,
    }
    win.self = over.self !== undefined ? over.self : win
    return win
  }
  const documentStub = {
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    body: { addEventListener: () => undefined },
    getElementById: () => null,
    createTreeWalker: undefined,
  }
  const runBridge = (win: Record<string, unknown>): void => {
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(win, documentStub, class {}, win.location)
  }

  it('字符串断言：两段齐全、插在补丁 fetch 之后与 WebSocket 之前，且在 if(ET) 门内', () => {
    const s = bridgeScriptSource()
    expect(s).toContain("o.name==='dsh-file-upload'")
    expect(s).toContain('w.__dshUp=1')
    expect(s).toContain("bridgePath(m.url).indexOf('/api/session/uploadFile')===0")
    // v2.8.1：同一类事故的 Worker 分支——原来的 m.url.indexOf('/api') 既漏挂相对形态，又没做同源检查
    expect(s).toContain('bridgeSameOrigin(m.url)')
    expect(s).toContain('__DSH_FILE_UPLOAD__={fetch:window.fetch.bind(window)}')
    expect(s).toContain('window.top!==window.self')
    // 回归护栏：**不得再用 this.name 当闸门**——Chromium 里 `new Worker(u,{name}).name` 实测读回 null，
    // v2.6.0 的整段上传补丁正是因此从未执行（上传一直 401 而页面里看不到任何报错）。
    expect(s).not.toContain("this.name==='dsh-file-upload'")
    // A 兜底绑定的必须是已挂 Bearer 的补丁 fetch
    expect(s.indexOf('window.fetch=function')).toBeLessThan(s.indexOf('__DSH_FILE_UPLOAD__'))
    expect(s.indexOf('__DSH_FILE_UPLOAD__')).toBeLessThan(s.indexOf('var OW=window.WebSocket'))
    expect(s.indexOf('if(ET){')).toBeLessThan(s.indexOf('dsh-file-upload'))
  })

  it('B：经构造包装的上传 Worker——Bearer 头 + URL token 注入，body/transfer 原样透传', () => {
    type Msg = { url?: string; body?: unknown; headers?: Record<string, string> }
    const orig: Array<{ msg: Msg; transfer: unknown }> = []
    function WorkerStub(this: Record<string, unknown>, _u: unknown, _o?: unknown) {
      void _u
      void _o
    }
    WorkerStub.prototype = {
      postMessage(m: unknown, t: unknown) {
        orig.push({ msg: m as Msg, transfer: t })
      },
    }
    const win = makeWin({ Worker: WorkerStub })
    runBridge(win)
    const Ctor = win.Worker as unknown as new (u: string, o?: { name?: string }) => {
      postMessage: (m: unknown, t?: unknown) => void
      __dshUp?: number
      name?: unknown
    }
    // ① 具名实例：构造期打标记；注意 `.name` 在这里刻意保持读不到（等同 Chromium 真实行为）
    const up = new Ctor('blob:http://127.0.0.1:3199/x', { name: 'dsh-file-upload' })
    expect(up.__dshUp).toBe(1)
    expect(up.name).toBeUndefined()
    up.postMessage({ url: 'http://127.0.0.1:3199/api/session/uploadFileBinary?sessionId=s1', body: 'BLOB' })
    expect(String(orig[0]?.msg?.url)).toBe(
      'http://127.0.0.1:3199/api/session/uploadFileBinary?sessionId=s1&token=TOK123',
    )
    expect(orig[0]?.msg?.headers).toEqual({ authorization: 'Bearer TOK123' })
    expect(orig[0]?.msg?.body).toBe('BLOB')
    expect(orig[0]?.transfer).toBeUndefined()
    // ② 流分支：transfer 透传，原 headers 保留（DSH 传的是 content-type: application/octet-stream）
    const stream = { __stream: true }
    const up2 = new Ctor('blob:x', { name: 'dsh-file-upload' })
    up2.postMessage(
      { url: 'http://127.0.0.1:3199/api/session/uploadFileBinary', headers: { 'content-type': 'application/octet-stream' } },
      [stream],
    )
    expect(String(orig[1]?.msg?.url)).toContain('uploadFileBinary?token=TOK123')
    expect(orig[1]?.msg?.headers).toEqual({
      'content-type': 'application/octet-stream',
      authorization: 'Bearer TOK123',
    })
    expect(orig[1]?.transfer).toEqual([stream])
    // ③ **形态兜底**：即使构造时没带 options.name（DSH 哪天改写法），上传形态的消息照样补凭据
    const shapeless = new Ctor('blob:x')
    shapeless.postMessage({ url: 'http://127.0.0.1:3199/api/session/uploadFileBinary?sessionId=s2', headers: {} })
    expect(orig[2]?.msg?.headers).toEqual({ authorization: 'Bearer TOK123' })
    // ④ 调用方已自带凭据 → 不覆盖
    up.postMessage({ url: 'http://127.0.0.1:3199/api/session/uploadFileBinary?x=1', headers: { authorization: 'Bearer OTHER' } })
    expect(orig[3]?.msg?.headers).toEqual({ authorization: 'Bearer OTHER' })
    // ⑤ 其它 Worker 的普通 /api 消息与静态资源：一律不动（不误伤 HMR / 别的后台任务）
    const other = new Ctor('blob:x')
    other.postMessage({ url: 'http://127.0.0.1:3199/api/session/list' })
    expect(String(orig[4]?.msg?.url)).not.toContain('token=')
    expect(orig[4]?.msg?.headers).toBeUndefined()
    up.postMessage({ url: 'http://127.0.0.1:3199/assets/a.js' })
    expect(String(orig[5]?.msg?.url)).toBe('http://127.0.0.1:3199/assets/a.js')
    expect(orig[5]?.msg?.headers).toBeUndefined()
    // ⑥ v2.8.1 回归（同一事故的 Worker 分支）：**无前导斜杠**的相对上传 URL 照样补凭据
    const relUp = new Ctor('blob:x')
    relUp.postMessage({ url: 'api/session/uploadFileBinary?sessionId=s3', headers: {} })
    expect(String(orig[6]?.msg?.url)).toContain('uploadFileBinary?sessionId=s3&token=TOK123')
    expect(orig[6]?.msg?.headers).toEqual({ authorization: 'Bearer TOK123' })
    // ⑦ 跨源 URL 即使路径命中上传路由也绝不带凭据（同源闸门）：消息**原样透传**（headers 保持调用方原值）
    const evilUp = new Ctor('blob:x', { name: 'dsh-file-upload' })
    evilUp.postMessage({ url: 'https://evil.example/api/session/uploadFileBinary', headers: {} })
    expect(String(orig[7]?.msg?.url)).not.toContain('token=')
    expect(orig[7]?.msg?.headers).toEqual({})
    // ⑧ 原型与实例身份不被破坏（DSH 用 `typeof Worker==='function'` 与 `instanceof` 判定）
    expect(win.Worker).not.toBe(WorkerStub)
    expect(up instanceof (WorkerStub as unknown as new () => unknown)).toBe(true)
  })

  it('补丁脚本内不再假设「query token 能过上传路由」（v2.6.0 的错误前提，实测 401）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain("h.authorization='Bearer '+ET")
    expect(s).toContain('if(h.authorization===undefined&&h.Authorization===undefined)')
  })

  it('A 兜底：iframe 无 Worker——设官方钩子，且载体确为补过 Bearer 的 fetch（绑定次序回归）', async () => {
    const calls: Array<{ input: unknown; init?: Record<string, unknown> }> = []
    const win = makeWin({
      Worker: undefined,
      fetch: (input: unknown, init?: Record<string, unknown>) => {
        calls.push({ input, init })
        return Promise.resolve({ status: 200, text: () => Promise.resolve('{}') })
      },
    })
    runBridge(win)
    const hook = win.__DSH_FILE_UPLOAD__ as { fetch: (i: unknown, n?: Record<string, unknown>) => Promise<unknown> }
    expect(typeof hook?.fetch).toBe('function')
    await hook.fetch('http://127.0.0.1:3199/api/session/uploadFileBinary?sessionId=s1', { method: 'POST' })
    const hdr = calls[0]?.init?.headers as Record<string, string>
    expect(hdr.authorization).toBe('Bearer TOK123')
  })

  it('顶层页（系统浏览器）零影响：不包 Worker 原型、不挂官方钩子', () => {
    let seen: unknown = null
    function WorkerStub(this: Record<string, unknown>) {
      void this
    }
    WorkerStub.prototype = {
      postMessage(m: unknown) {
        seen = m
      },
    }
    const win = makeWin({ top: undefined, Worker: WorkerStub })
    win.top = win // top===self：系统浏览器场景
    runBridge(win)
    expect(win.__DSH_FILE_UPLOAD__).toBeUndefined()
    const inst = Object.create(WorkerStub.prototype as object) as { name: string; postMessage: (m: unknown) => void }
    inst.name = 'dsh-file-upload'
    const msg = { url: 'http://127.0.0.1:3199/api/session/uploadFileBinary?sessionId=s1' }
    inst.postMessage(msg)
    // 对象同一性即证据：原型未被打补丁——补丁会浅拷贝改写 message，同一实例必为不同对象
    expect(seen).toBe(msg)
  })

  it('无 ET（<0.1.2 或非桥接拉起）：A/B 段整体惰性跳过', () => {
    const win = makeWin({ __DSH_EMBED_TOKEN__: '' })
    runBridge(win)
    expect(win.__DSH_FILE_UPLOAD__).toBeUndefined()
  })
})

describe('resolveVaultPath（路径点击的 Vault 内判定，与注入脚本同逻辑）', () => {
  const ROOT = 'D:\\Software\\Obsidian'
  it('相对路径按 Vault 根解析为规范绝对路径', () => {
    expect(resolveVaultPath('06 skill&agent/dsh-obsidian/README.md', ROOT)).toBe(
      'D:/Software/Obsidian/06 skill&agent/dsh-obsidian/README.md',
    )
  })
  it('Vault 内绝对路径（含反斜杠）判定在 Vault 内', () => {
    expect(resolveVaultPath('D:\\Software\\Obsidian\\协作记忆.md', ROOT)).toBe(
      'D:/Software/Obsidian/协作记忆.md',
    )
  })
  it('Vault 外绝对路径返回 null（取消打开）', () => {
    expect(resolveVaultPath('D:\\deepseek-harness\\packages\\x.ts', ROOT)).toBeNull()
    expect(resolveVaultPath('C:\\Windows\\System32\\x.dll', ROOT)).toBeNull()
  })
  it('处理 . 与 .. 段', () => {
    expect(resolveVaultPath('a/../b.md', ROOT)).toBe('D:/Software/Obsidian/b.md')
    expect(resolveVaultPath('06 skill&agent/./x.md', ROOT)).toBe('D:/Software/Obsidian/06 skill&agent/x.md')
  })
  it('根路径大小写不敏感（Windows）', () => {
    expect(resolveVaultPath('d:\\software\\obsidian\\a.md', 'D:\\Software\\Obsidian')).toBe(
      'd:/software/obsidian/a.md',
    )
  })
  it('空文本/超长文本返回 null', () => {
    expect(resolveVaultPath('', ROOT)).toBeNull()
    expect(resolveVaultPath('x'.repeat(301), ROOT)).toBeNull()
    expect(resolveVaultPath('', '')).toBeNull()
  })
})

describe('isObsidianReadablePath（Vault 内但不可读格式 → 不打开）', () => {
  it('文本/代码/媒体/PDF 可读', () => {
    expect(isObsidianReadablePath('a.md')).toBe(true)
    expect(isObsidianReadablePath('b/README.md')).toBe(true)
    expect(isObsidianReadablePath('c.ts')).toBe(true)
    expect(isObsidianReadablePath('d.json')).toBe(true)
    expect(isObsidianReadablePath('e.pdf')).toBe(true)
    expect(isObsidianReadablePath('f.png')).toBe(true)
    expect(isObsidianReadablePath('g.mp4')).toBe(true)
    expect(isObsidianReadablePath('D:/x/y.txt')).toBe(true)
  })
  it('二进制/办公/归档等不可读', () => {
    expect(isObsidianReadablePath('a.docx')).toBe(false)
    expect(isObsidianReadablePath('b.xlsx')).toBe(false)
    expect(isObsidianReadablePath('c.zip')).toBe(false)
    expect(isObsidianReadablePath('d.exe')).toBe(false)
    expect(isObsidianReadablePath('e.dll')).toBe(false)
    expect(isObsidianReadablePath('f.db')).toBe(false)
    expect(isObsidianReadablePath('g.wasm')).toBe(false)
    expect(isObsidianReadablePath('无扩展名')).toBe(false)
  })
})

describe('bridgePluginSource', () => {
  it('是合法 ESM：真实 node 导入成功且导出 name/apply', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const file = join(dir, BRIDGE_FILENAME)
      writeFileSync(file, bridgePluginSource(), 'utf8')
      // 走真实 node 子进程（vitest 的模块加载器无法加载项目外文件）
      const script =
        `import(${JSON.stringify(pathToFileURL(file).href)}).then(m => {` +
        ` if (m.name !== 'dsh-obsidian-bridge' || typeof m.apply !== 'function') process.exit(2);` +
        ` console.log('OK') }).catch(e => { console.error(e); process.exit(1) })`
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
        timeout: 10000,
      })
      expect(out.trim()).toBe('OK')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('writeBridgeFiles', () => {
  it('首次写入：创建独立包（package.json + index.mjs）并追加补丁条目，changed=true', () => {
    const home = tempHome()
    try {
      const r = writeBridgeFiles(home, '9.9.9')
      expect(r.changed).toBe(true)
      expect(r.error).toBeUndefined()
      const dir = webProfileDir(home)
      const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
      expect(patch).toContain(BRIDGE_ENTRY_ID)
      expect(patch).toContain('file:///')
      expect(patch).toContain(bridgeModulePath(dir).replaceAll('\\', '/'))
      const pluginText = readFileSync(bridgeModulePath(dir), 'utf8')
      expect(pluginText).toContain('dsh-obsidian-bridge')
      // v3.3.0：运行时状态目录（%TEMP%）嵌入桥接源码，安装包目录不再承载状态
      expect(pluginText).toContain('const BRIDGE_EMBEDDED_STATE_DIR =')
      expect(pluginText).toContain('dsh-obsidian-bridge-state')
      // 包清单 name/version 非空（DSH 插件清单扩展的硬要求）
      const manifest = JSON.parse(readFileSync(join(bridgePackageDir(dir), 'package.json'), 'utf8')) as { name?: string; version?: string }
      expect(manifest.name).toBe(BRIDGE_PACKAGE_NAME)
      expect(manifest.version).toBe('9.9.9')
      // 旧布局文件不再产生
      expect(existsSync(join(dir, BRIDGE_FILENAME))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('旧布局迁移：根目录 .mjs + 旧补丁条目 → 独立包，旧文件备份后删除、条目指向新模块', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const legacy = join(dir, BRIDGE_FILENAME)
      writeFileSync(legacy, '// 用户手改过的旧桥接\nexport const name = "old"', 'utf8')
      const legacyUrl = `file:///${legacy.replaceAll('\\', '/')}`
      writeFileSync(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${BRIDGE_ENTRY_ID}\n      name: ${legacyUrl}\n`, 'utf8')
      const r = writeBridgeFiles(home)
      expect(r.error).toBeUndefined()
      expect(r.changed).toBe(true) // 条目迁移需要重启生效
      const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
      expect(patch).not.toContain(legacyUrl)
      expect(patch).toContain(bridgeModulePath(dir).replaceAll('\\', '/'))
      expect(existsSync(legacy)).toBe(false) // 旧文件已清理
      expect(readFileSync(`${legacy}.bak-local`, 'utf8')).toContain('用户手改过的旧桥接')
      // 再次调用幂等（条目已指向新模块）
      expect(writeBridgeFiles(home).changed).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('upsertBridgeEntry：同 id 且 name 已是目标 → 不改；name 不同 → 仅替换该行', () => {
    const url = 'file:///C:/x/index.mjs'
    const entry = `- insert:\n    - id: ${BRIDGE_ENTRY_ID}\n      name: ${url}\n`
    const same = upsertBridgeEntry(entry, entry, url)
    expect(same.changed).toBe(false)
    const other = `- insert:\n    - id: ${BRIDGE_ENTRY_ID}\n      name: file:///C:/old/legacy.mjs\n- disabled: true\n  id: other\n`
    const fixed = upsertBridgeEntry(other, entry, url)
    expect(fixed.changed).toBe(true)
    expect(fixed.content).toContain(url)
    expect(fixed.content).not.toContain('legacy.mjs')
    expect(fixed.content).toContain('id: other') // 其它条目不受影响
  })
  it('身份解析回归（复刻 dsh-plugin-package-inventory-deepseek 规则）：旧布局必须抛错，新布局在无 version 的 profile 下仍可解析', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      // 复刻上游两条规则（见 dsh-plugin-package-inventory-deepseek/lib/index.js）：
      // ① nearestManifest：从模块路径向上找最近的 package.json
      // ② identityFromManifest：非匿名时 name/version 必须非空，否则 throw
      const nearestManifest = (modulePath: string): string | undefined => {
        let current = dirname(modulePath)
        for (;;) {
          const candidate = join(current, 'package.json')
          if (existsSync(candidate)) return candidate
          const next = dirname(current)
          if (next === current) return undefined
          current = next
        }
      }
      const identityFromManifest = (manifestPath: string, allowAnonymous: boolean): { name: string; version: string } | undefined => {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; version?: unknown }
        if (allowAnonymous && manifest.name === undefined) return undefined
        if (
          typeof manifest.name !== 'string' || manifest.name.length === 0 ||
          typeof manifest.version !== 'string' || manifest.version.length === 0
        ) {
          throw new Error(`${manifestPath} must declare non-empty name and version`)
        }
        return { name: manifest.name, version: manifest.version }
      }
      // dsh initProfile 的模板：有 name、没有 version；离线模块属于 profile（allowAnonymous=true）
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true }, null, 2), 'utf8')

      // 旧布局：.mjs 直接躺在 profile 根目录 → nearestManifest 命中 profile 清单 → 抛错（REQUEST_EXTENSION 根因）
      const legacyPath = join(dir, BRIDGE_FILENAME)
      writeFileSync(legacyPath, '// legacy bridge', 'utf8')
      const legacyManifest = nearestManifest(legacyPath)
      expect(legacyManifest).toBe(join(dir, 'package.json'))
      expect(() => identityFromManifest(legacyManifest as string, true)).toThrow(/non-empty name and version/)

      // 新布局：独立包目录 → nearestManifest 命中桥接自己的清单 → 解析成功，不依赖 profile 的 version
      writeBridgeFiles(home, '9.9.9')
      const packagedManifest = nearestManifest(bridgeModulePath(dir))
      expect(packagedManifest).toBe(join(bridgePackageDir(dir), 'package.json'))
      const identity = identityFromManifest(packagedManifest as string, true)
      expect(identity).toEqual({ name: BRIDGE_PACKAGE_NAME, version: '9.9.9' })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('bridgePackageManifest：空版本回退为非空兜底值', () => {
    const parsed = JSON.parse(bridgePackageManifest('   ')) as { name?: string; version?: string }
    expect(parsed.name).toBe(BRIDGE_PACKAGE_NAME)
    expect((parsed.version ?? '').length).toBeGreaterThan(0)
  })
  it('幂等：再次写入 changed=false 且不重复追加条目', () => {
    const home = tempHome()
    try {
      writeBridgeFiles(home)
      const r2 = writeBridgeFiles(home)
      expect(r2.changed).toBe(false)
      const patch = readFileSync(join(webProfileDir(home), 'cordis.patch.yml'), 'utf8')
      // 仅一条 insert 条目（id 出现一次；文件名/注释中的同名字符串不算条目）
      expect((patch.match(/- id: dsh-obsidian-bridge/g) ?? []).length).toBe(1)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('清单缺 version：安装桥接时自动补上，且其余字段与键序原样保留', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const manifestPath = join(dir, 'package.json')
      const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
      writeFileSync(
        manifestPath,
        JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: {}, dsh: { profile: { bundles } } }, null, 2) + '\n',
        'utf8',
      )
      writeBridgeFiles(home)
      const after = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      expect(after.version).toBe(PROFILE_MANIFEST_VERSION)
      // 键序：version 紧随 name；其余字段值不变
      expect(Object.keys(after)).toEqual(['name', 'version', 'private', 'dependencies', 'dsh'])
      expect((after.dsh as { profile: { bundles: string[] } }).profile.bundles).toEqual(bundles)
      expect(after.private).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('清单已有 version：保持原值，不被改写', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const manifestPath = join(dir, 'package.json')
      writeFileSync(manifestPath, JSON.stringify({ name: 'dsh-profile-web', version: '9.9.9', private: true }) + '\n', 'utf8')
      writeBridgeFiles(home)
      expect((JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string }).version).toBe('9.9.9')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('合规清单的幂等：重复安装不产生新的写入', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const manifestPath = join(dir, 'package.json')
      writeFileSync(manifestPath, JSON.stringify({ name: 'dsh-profile-web', private: true }) + '\n', 'utf8')
      writeBridgeFiles(home)
      const first = readFileSync(manifestPath, 'utf8')
      writeBridgeFiles(home)
      expect(readFileSync(manifestPath, 'utf8')).toBe(first)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('清单不存在：不凭空创建', () => {
    const home = tempHome()
    try {
      const manifestPath = join(webProfileDir(home), 'package.json')
      writeBridgeFiles(home)
      expect(existsSync(manifestPath)).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('清单损坏：不抛错，桥接仍正常安装', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const manifestPath = join(dir, 'package.json')
      writeFileSync(manifestPath, '{ 这不是 JSON\n', 'utf8')
      const r = writeBridgeFiles(home)
      expect(r.error).toBeUndefined()
      expect(r.changed).toBe(true)
      expect(existsSync(bridgeModulePath(dir))).toBe(true)
      // 损坏的清单保持原样，不被覆盖
      expect(readFileSync(manifestPath, 'utf8')).toBe('{ 这不是 JSON\n')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('内容哈希保险：旧插件写回的旧版文件会被当前源码覆盖恢复', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      const file = bridgeModulePath(dir)
      // 先写入当前正确桥接
      writeBridgeFiles(home)
      const correct = readFileSync(file, 'utf8')
      expect(correct).toContain('pathOf')
      // 模拟内存旧插件用旧代码把文件覆盖回旧版（无 pathOf）
      writeFileSync(file, '// OLD_BRIDGE_NO_PATHOF\nexport const name = "old"', 'utf8')
      // 再次调用：因内容与当前源码不一致，应重写回正确版本
      const r = writeBridgeFiles(home)
      const restored = readFileSync(file, 'utf8')
      expect(restored).toContain('pathOf')
      expect(restored).not.toContain('OLD_BRIDGE_NO_PATHOF')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('内容哈希保险：文件已是最新时不再重复写入', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      writeBridgeFiles(home)
      const file = bridgeModulePath(dir)
      const first = readFileSync(file, 'utf8')
      writeBridgeFiles(home)
      const second = readFileSync(file, 'utf8')
      expect(second).toBe(first)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('合并已有块式条目补丁：末尾追加且保持合法', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'cordis.patch.yml'),
        '# 已有用户补丁\n- disabled: true\n  id: some-other\n',
        'utf8',
      )
      const r = writeBridgeFiles(home)
      expect(r.changed).toBe(true)
      const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
      expect(patch).toContain('- disabled: true')
      expect(patch).toContain(BRIDGE_ENTRY_ID)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  it('模板空数组（[]）时替换为块式条目', () => {
    const home = tempHome()
    try {
      const dir = webProfileDir(home)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'cordis.patch.yml'),
        '# Your patch layer for this dsh profile\n[]\n',
        'utf8',
      )
      const r = writeBridgeFiles(home)
      expect(r.changed).toBe(true)
      const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
      expect(patch).not.toMatch(/\[\s*\]/)
      expect(patch).toContain('- insert:')
      expect(patch).toContain(BRIDGE_ENTRY_ID)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('isBridgeInstalled', () => {
  it('写入后为 true，空 home 为 false', () => {
    const home = tempHome()
    try {
      expect(isBridgeInstalled(home)).toBe(false)
      writeBridgeFiles(home)
      expect(isBridgeInstalled(home)).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('kbdMatch（iframe 快捷键透传匹配，与桥接脚本同逻辑）', () => {
  it('Ctrl+O：命中仅 ctrl+o，不命中无 ctrl 或键不符', () => {
    expect(kbdMatch({ ctrlKey: true, key: 'o' }, 'ctrl+o')).toBe(true)
    expect(kbdMatch({ ctrlKey: true, key: 'O' }, 'ctrl+o')).toBe(true)
    expect(kbdMatch({ ctrlKey: false, key: 'o' }, 'ctrl+o')).toBe(false)
    expect(kbdMatch({ ctrlKey: true, key: 'p' }, 'ctrl+o')).toBe(false)
  })
  it('Ctrl+：符号键（comma）匹配', () => {
    expect(kbdMatch({ ctrlKey: true, key: ',' }, 'ctrl+,')).toBe(true)
    expect(kbdMatch({ ctrlKey: true, key: 'o' }, 'ctrl+,')).toBe(false)
  })
  it('meta（macOS Cmd）与 alt 组合', () => {
    expect(kbdMatch({ metaKey: true, key: 'o' }, 'meta+o')).toBe(true)
    expect(kbdMatch({ ctrlKey: true, metaKey: true, key: 'o' }, 'ctrl+o')).toBe(false)
    expect(kbdMatch({ altKey: true, key: 'x' }, 'alt+x')).toBe(true)
  })
  it('空 key 或空事件不匹配', () => {
    expect(kbdMatch({ ctrlKey: true, key: 'o' }, '')).toBe(false)
    expect(kbdMatch(null as never, 'ctrl+o')).toBe(false)
  })
})

describe('hotkeyToPassthroughKey（Obsidian hotkey → 透传键，Mod 归一）', () => {
  it('Mod 在 Windows/Linux 归一为 ctrl（properties 的 Mod+; → ctrl+;）', () => {
    expect(hotkeyToPassthroughKey({ modifiers: ['Mod'], key: ';' }, 'win32')).toBe('ctrl+;')
    expect(hotkeyToPassthroughKey({ modifiers: ['Mod'], key: 'o' }, 'linux')).toBe('ctrl+o')
  })
  it('Mod 在 darwin 归一为 meta', () => {
    expect(hotkeyToPassthroughKey({ modifiers: ['Mod'], key: ';' }, 'darwin')).toBe('meta+;')
  })
  it('Ctrl/Shift/Alt 组合保留', () => {
    expect(hotkeyToPassthroughKey({ modifiers: ['Ctrl', 'Shift'], key: 'p' }, 'win32')).toBe('ctrl+shift+p')
    expect(hotkeyToPassthroughKey({ modifiers: ['Alt'], key: 'ArrowLeft' }, 'win32')).toBe('alt+arrowleft')
  })
  it('无修饰单键返回 null（不干扰 DSH 输入）', () => {
    expect(hotkeyToPassthroughKey({ modifiers: [], key: 'e' }, 'win32')).toBeNull()
    expect(hotkeyToPassthroughKey({ modifiers: ['Mod'], key: ';' }, 'win32')).not.toBeNull()
  })
  it('空 key 返回 null', () => {
    expect(hotkeyToPassthroughKey({ modifiers: ['Ctrl'], key: '' }, 'win32')).toBeNull()
    expect(hotkeyToPassthroughKey(undefined as never, 'win32')).toBeNull()
  })
  it('归一后的 ctrl+; 能被 kbdMatch 匹配（端到端链路）', () => {
    const key = hotkeyToPassthroughKey({ modifiers: ['Mod'], key: ';' }, 'win32')
    expect(key).toBe('ctrl+;')
    expect(kbdMatch({ ctrlKey: true, key: ';' }, key as string)).toBe(true)
  })
})

describe('intruded（v2.5.1 hotfix：用户改动判定＝内容比对，与桥接脚本同源）', () => {
  /** 用页面脚本同源串构造判定函数（want=目标串归一文本，base=写入前归一文本，txt=当前内容）。 */
  function makeIntruded(want: string, base: string, now: string): boolean {
    const fn = new Function(
      'normWs',
      'txt',
      'want',
      'base',
      `${INTRUDED_SOURCE}; return intruded()`,
    ) as (n: (s: string) => string, t: () => string, w: string, b: string) => boolean
    const normWs = (s: string): string => String(s).replace(/\s+/g, '')
    return fn(normWs, () => now, want, base)
  }
  const lineA = '[ BRIDGES is delivering packages for you…… · 5 words · L1:1-L2:3 · D:\\vault\\a.md · ]'
  const lineB = '[ BRIDGES is delivering packages for you…… · 5 words · L9:1-L10:3 · D:\\vault\\b.md · ]'
  it('空输入框 / 本次目标串的分阶段中间态 / 写入前原内容 → 不算用户改动', () => {
    const want = `${lineB}\n用户文字`.replace(/\s+/g, '')
    const base = `${lineA}\n用户文字`.replace(/\s+/g, '')
    expect(makeIntruded(want, base, '')).toBe(false) // 清空阶段（空）
    expect(makeIntruded(want, base, lineB)).toBe(false) // 只写了行（目标串的前缀）
    expect(makeIntruded(want, base, `${lineB}\n`)).toBe(false) // 行 + 段落
    expect(makeIntruded(want, base, `${lineB}\n用户文字`)).toBe(false) // 写完（= 目标串）
    expect(makeIntruded(want, base, base)).toBe(false) // 清空失败：仍是写入前原内容
  })
  it('用户新输入的文字 → 判定为被改动（不得回写旧快照）', () => {
    const want = `${lineB}\n用户文字`.replace(/\s+/g, '')
    const base = `${lineA}\n用户文字`.replace(/\s+/g, '')
    expect(makeIntruded(want, base, `${lineB}\n用户文字新敲的字`)).toBe(true)
    expect(makeIntruded(want, base, '新敲的字')).toBe(true)
    expect(makeIntruded(want, base, `${lineA}\n用户文字新敲的字`)).toBe(true)
  })
  it('取消框选（目标串＝保留用户文字）也按同一口径判定', () => {
    const want = '用户文字'.replace(/\s+/g, '')
    const base = `${lineA}\n用户文字`.replace(/\s+/g, '')
    expect(makeIntruded(want, base, '')).toBe(false) // 清空中
    expect(makeIntruded(want, base, '\n')).toBe(false) // 只留了段落（归一后为空）
    expect(makeIntruded(want, base, '用户文字')).toBe(false) // 清干净（目标串）
    expect(makeIntruded(want, base, '用户文字又加了字')).toBe(true)
  })
  it('页面脚本内联同源（parity）：桥接脚本不含事件计数守卫，且含内容比对判定', () => {
    const s = bridgeScriptSource()
    expect(s).toContain(INTRUDED_SOURCE)
    expect(s).not.toContain('__dshEditSeq')
    expect(s).not.toContain("addEventListener('beforeinput',bump")
  })
})

describe('kbdLocalOnly（v2.5.1 编辑键不外发，与桥接脚本 editKey 同逻辑）', () => {  it('Backspace/Delete/Enter/Tab/Esc 留在 iframe（DSH 自己处理）', () => {
    for (const key of ['Backspace', 'Delete', 'Enter', 'Tab', 'Escape']) {
      expect(kbdLocalOnly({ key })).toBe(true)
      // 带 Ctrl 也必须留（Ctrl+Backspace 删词、Ctrl+Enter 等）
      expect(kbdLocalOnly({ ctrlKey: true, key })).toBe(true)
    }
  })
  it('光标/翻页键留在 iframe', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) {
      expect(kbdLocalOnly({ key })).toBe(true)
    }
  })
  it('撤销/重做/全选/复制/剪切/粘贴留在 iframe（用户报的 3 个症状的直接原因）', () => {
    for (const key of ['z', 'y', 'a', 'c', 'v', 'x', 'Z', 'Y', 'A', 'C', 'V', 'X']) {
      expect(kbdLocalOnly({ ctrlKey: true, key })).toBe(true)
      expect(kbdLocalOnly({ metaKey: true, key })).toBe(true)
    }
    expect(kbdLocalOnly({ ctrlKey: true, key: 'Insert' })).toBe(true)
  })
  it('Obsidian 全局快捷键仍走透传（Ctrl+O/P/, 等不被拦住）', () => {
    for (const key of ['o', 'p', ',', ';', 'k']) {
      expect(kbdLocalOnly({ ctrlKey: true, key })).toBe(false)
    }
    expect(kbdLocalOnly({ key: 'e' })).toBe(false)
    expect(kbdLocalOnly({ ctrlKey: true, altKey: true, key: 'ArrowLeft' })).toBe(true) // 编辑键优先
  })
  it('桥接脚本内嵌 editKey 与 TS 版判定集合一致（parity）', () => {
    const s = bridgeScriptSource()
    for (const k of ['backspace', 'delete', 'enter', 'tab', 'escape', 'insert']) {
      expect(s).toContain(`k==='${k}'`)
      expect(kbdLocalOnly({ ctrlKey: true, key: k })).toBe(true)
    }
    expect(s).toContain("if(k.indexOf('arrow')===0||k==='home'||k==='end'||k==='pageup'||k==='pagedown')return true")
    expect(s).toContain('if(!e.ctrlKey&&!e.metaKey)return false')
  })
})

describe('parseBridgeLine（BRIDGES 隐式行解析，与内联 pre-step 同逻辑）', () => {
  const line = '[ BRIDGES is delivering packages for you…… · 252 words · L2:1-L7:23 · D:\\Software\\Obsidian\\01 inbox\\20260701 2026Q2绩效考核.md · ]'
  it('跨行选区：路径/坐标/指令均正确提取', () => {
    const r = parseBridgeLine(`${line}\n在这段文字下做一句话总结`)
    expect(r).not.toBeNull()
    expect(r?.path).toBe('D:\\Software\\Obsidian\\01 inbox\\20260701 2026Q2绩效考核.md')
    expect(r?.fromLine).toBe(2)
    expect(r?.fromCh).toBe(1)
    expect(r?.toLine).toBe(7)
    expect(r?.toCh).toBe(23)
    expect(r?.instruction).toBe('在这段文字下做一句话总结')
  })
  it('单行选区', () => {
    const r = parseBridgeLine('[ BRIDGES is delivering packages for you…… · 3 words · L5:2-L5:10 · a.md · ]')
    expect(r?.fromLine).toBe(5)
    expect(r?.toLine).toBe(5)
  })
  it('无指令时 instruction 为空串', () => {
    const r = parseBridgeLine('[ BRIDGES is delivering packages for you…… · 0 words · L1:1-L1:1 · a.md · ]')
    expect(r?.instruction).toBe('')
  })
  it('非隐式行返回 null', () => {
    expect(parseBridgeLine('普通文本')).toBeNull()
    expect(parseBridgeLine('')).toBeNull()
  })
})

describe('bridgeEditInjectSource（pre-step 编辑指令注入）', () => {
  const implicitLine = '[ BRIDGES is delivering packages for you…… · 29 words · L30:273-L30:431 · D:\\vault\\a.md · ]'

  interface InjectFn {
    (i: { messages: unknown[]; pending?: unknown[]; nodes?: unknown[]; sessionKey?: string }): {
      action: string
      reason: string
      msg: Record<string, unknown> | null
    }
  }

  /**
   * 在 vm 中执行**真·内联**注入代码（不是字符串断言）：补齐 node 内置依赖，
   * 并把 `import.meta.url` 指向临时目录，让台账真的落盘（用于验证跨 step 去重）。
   */
  async function loadInject(dir: string, withLedger: boolean): Promise<InjectFn> {
    const sandbox = await loadInjectEx(dir, withLedger)
    return sandbox.bridgeEditMaybeInject as InjectFn
  }

  /** 同上，但返回整个 vm sandbox（可访问 bridgeWikilinkRule 等内部函数）。 */
  async function loadInjectEx(dir: string, withLedger: boolean, omitRename = false): Promise<Record<string, unknown>> {
    const vm = await import('node:vm')
    const url = pathToFileURL(join(dir, 'index.mjs')).href
    const src = bridgeEditInjectSource().replace(/import\.meta\.url/g, JSON.stringify(url))
    const sandbox: Record<string, unknown> = withLedger
      ? {
          crypto: globalThis.crypto,
          createHash,
          existsSync,
          mkdirSync,
          readFileSync,
          writeFileSync,
          // v2.8.7：台账改原子写（tmp + renameSync），沙箱必须提供它，否则测的是「原子写不可用」的降级路径
          ...(omitRename ? {} : { renameSync }),
          statSync,
          appendFileSync,
          join,
          dirname,
          fileURLToPath,
          console,
        }
      : {}
    vm.createContext(sandbox)
    vm.runInContext(src, sandbox, { timeout: 5000 })
    return sandbox
  }

  it('含 pre-step 注入所需标记与防重复逻辑', () => {
    const s = bridgeEditInjectSource()
    expect(s).toContain('dsh-obsidian-bridge')
    // source.form 必须落在 dsh 冻结清单内，否则 0.1.5 的会话格式迁移会拒收整个会话
    expect(s).toContain("form: 'notice'")
    // v2.7.1：v4 起 source.kind 必须是生产者自己的名字——通用 'plugin' 会被
    // dsh-session-format-v3-to-v4 的 source() 硬拒（format v4 message requires a
    // producer-owned source kind），且读写两条路径都过这道闸。
    expect(s).toContain('BRIDGE_SOURCE_KIND')
    expect(s).toContain("'plugin:dsh-obsidian-bridge'")
    expect(s).not.toContain("kind: 'plugin',")
    expect(s).toContain('summary')
    expect(s).toContain('fs read')
    expect(s).toContain('fs edit')
    expect(s).toContain('BRIDGE_PROTOCOL')
    expect(s).toContain('BRIDGE_LINE_RE')
  })
  // ---- v3.1.0：意图分诊 + 范围解析 + 写入授权矩阵（取代单一「出改写稿→问是否写入」链）----
  it('v3.1.0 注入正文含意图分诊四分支与范围规则（执行态取文）', async () => {
    const dir = tempDir('dsh-intent-triage-')
    try {
      const inject = await loadInject(dir, true)
      const req = '把这段存进 03 area/x.md'
      const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: `${req}\n${implicitLine}` }] }] })
      expect(res.action).toBe('inject')
      const parts = res.msg?.content as Array<{ type?: string; text?: string }>
      const text = String(parts?.[0]?.text ?? '')
      // 四类意图分支
      expect(text).toContain('A 取材/引用')
      expect(text).toContain('B 就地改写')
      expect(text).toContain('C 仅定位/解释')
      expect(text).toContain('D 只框选未说要做什么')
      // 范围解析：标题＝整节、截断句＝整句/整段
      expect(text).toContain('下一个同级或更高级标题')
      expect(text).toContain('扩到完整句')
      // 用户要求原样带入，且旧的无条件征询句已消失
      expect(text).toContain(req)
      expect(text).not.toContain('随后询问用户是否同意')
      expect(text).toContain('fs edit')
      expect(text).toContain('[[笔记名]]')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('v3.1.0 写入授权矩阵：明确目标直接写、含糊只给稿、未要求不写、删除先说明', () => {
    const s = bridgeEditInjectSource()
    expect(s).toContain('直接写，不再询问')
    expect(s).toContain('只给稿')
    expect(s).toContain('未要求写入 → 不写')
    expect(s).toContain('含删除语义')
    // 反问只留四类必要澄清，「是否改写」这类无效追问不得回归
    expect(s).toContain('只能反问四种情形')
  })
  it('v3.1.0 空要求渲染「（未填写）」而非伪指令；正文模板长度受限', async () => {
    const s = bridgeEditInjectSource()
    const m = /const BRIDGE_PROTOCOL = '([^']*)'/.exec(s)
    const proto = m?.[1] ?? ''
    // v3.3.0：精简注入 prompt（原版约 800+ 字符 → 现约 580 字符），语义仍须完整
    expect(proto.length).toBeGreaterThan(300)
    expect(proto.length).toBeLessThanOrEqual(650)
    const dir = tempDir('dsh-intent-empty-')
    try {
      const inject = await loadInject(dir, true)
      const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] })
      const parts = res.msg?.content as Array<{ type?: string; text?: string }>
      const text = String(parts?.[0]?.text ?? '')
      expect(text).toContain('用户要求：（未填写）')
      expect(text).not.toContain('请读取该区域内容并处理')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('注入的消息自带 id 与 role（缺任一都会让会话读不出来）', async () => {
    const s = bridgeEditInjectSource()
    expect(s).toContain('bridgeMessageId')
    expect(s).toContain("role: 'user'")
    // 真正执行生成的内联代码，取出注入结果（而非仅字符串断言）
    const dir = tempDir('dsh-inject-id-')
    try {
      const inject = await loadInject(dir, true)
      const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: '请处理 ' + implicitLine }] }] })
      expect(res.action).toBe('inject')
      const msg = res.msg
      expect(msg).not.toBeNull()
      // dsh 的 assertMessageEventShape：id 必须是非空字符串
      expect(typeof msg?.id).toBe('string')
      expect(String(msg?.id).length).toBeGreaterThan(0)
      // 落盘后成为 user/message，role 必须是 'user'
      expect(msg?.role).toBe('user')
      // 原有字段不受影响；v2.7.1 起 kind 换成生产者自己的名字（见上方用例）
      expect(msg?.source).toMatchObject({ kind: 'plugin:dsh-obsidian-bridge', form: 'notice' })
      expect(msg?.source).not.toHaveProperty('plugin')
      expect(Array.isArray(msg?.content)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('无 crypto 时 id 仍有兜底（不退化为空串）', async () => {
    const vm = await import('node:vm')
    const sandbox: Record<string, unknown> = {}
    vm.createContext(sandbox)
    vm.runInContext(
      bridgeEditInjectSource().replace(/import\.meta\.url/g, JSON.stringify('file:///nonexistent/index.mjs')),
      sandbox,
      { timeout: 5000 },
    )
    const inject = sandbox.bridgeEditMaybeInject as (i: { messages: unknown[] }) => { action: string; msg: { id?: unknown } | null }
    const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] })
    expect(typeof res.msg?.id).toBe('string')
    expect(String(res.msg?.id).length).toBeGreaterThan(0)
  })
  it('未命中隐式行时不注入', async () => {
    const dir = tempDir('dsh-inject-none-')
    try {
      const inject = await loadInject(dir, true)
      const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: '普通提问，无隐式行' }] }] })
      expect(res.action).toBe('skip')
      expect(res.msg).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  // v2.7.1：窗口去重（windowHasInject）原本只按 source.plugin 认自己的消息。
  // v4 换了 kind，且迁移重写会删掉 plugin 字段（只保留非身份字段）⇒ 两种形态都得认，
  // 否则去重静默失效（本用例此前无覆盖，属改动带出的耦合点）。
  it('回归（v2.7.1）：窗口去重同时认新 kind 与迁移前的 plugin 字段', async () => {
    const dir = tempDir('dsh-inject-window-')
    try {
      const inject = await loadInject(dir, true)
      const asked = { role: 'user', content: [{ type: 'text', text: implicitLine }] }
      // ① 本插件现在发的形态（也是 v4 迁移链给第三方插件的兜底形态）
      const newer = { role: 'user', source: { kind: 'plugin:dsh-obsidian-bridge', form: 'notice', summary: 'x' }, content: [] }
      expect(inject({ messages: [newer, asked] })).toMatchObject({ action: 'skip', reason: 'window' })
      // ② 迁移前落盘的形态（v3 及更早：带 plugin 字段）
      const legacy = { role: 'user', source: { kind: 'plugin', plugin: 'dsh-obsidian-bridge', form: 'notice', summary: 'x' }, content: [] }
      expect(inject({ messages: [legacy, asked] })).toMatchObject({ action: 'skip', reason: 'window' })
      // ③ 别家插件的来源不该拦住本插件（防误判成"窗口里已有注入"）
      const other = { role: 'user', source: { kind: 'plugin:other', form: 'notice', summary: 'x' }, content: [] }
      expect(inject({ messages: [other, asked] }).action).toBe('inject')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  // ---- v2.8.7：台账原子写 / 降级 / 损坏留痕，双链注解批量合并 ----
  it('v2.8.7 台账原子写：落盘后只剩 inject-ledger.json，无 .tmp 残留', async () => {
    const dir = tempDir('dsh-inject-atomic-')
    try {
      const inject = await loadInject(dir, true)
      expect(inject({ messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] }).action).toBe('inject')
      const files = readdirSync(dir)
      expect(files).toContain('inject-ledger.json')
      expect(files.filter((f) => f.includes('.tmp-'))).toEqual([])
      const saved = JSON.parse(readFileSync(join(dir, 'inject-ledger.json'), 'utf8')) as { items: unknown[]; sessions: Record<string, number> }
      expect(saved.items).toHaveLength(1)
      expect(Object.values(saved.sessions)).toEqual([1])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('v2.8.7 降级路径：renameSync 不可用时退回直写，跨调用去重照样生效（不静默失效）', async () => {
    const dir = tempDir('dsh-inject-norename-')
    try {
      const sandbox = await loadInjectEx(dir, true, true)
      const inject = sandbox.bridgeEditMaybeInject as InjectFn
      const step = { messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] }
      expect(inject(step).action).toBe('inject')
      // 同一 step 再问一次（模拟"窗口已被压缩清空"后的下一步）：台账必须仍然拦得住
      expect(inject(step)).toMatchObject({ action: 'skip', reason: 'ledger' })
      expect(readdirSync(dir)).toContain('inject-ledger.json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('v2.8.7 台账损坏必须留痕：ledger-corrupt 落进 inject-log.jsonl，且不抹掉 ruleSessions', async () => {
    const dir = tempDir('dsh-inject-corrupt-')
    try {
      writeFileSync(join(dir, 'inject-ledger.json'), '{"items": [ {"at": ', 'utf8') // 半截 JSON（模拟撕裂）
      const sandbox = await loadInjectEx(dir, true)
      const inject = sandbox.bridgeEditMaybeInject as InjectFn
      expect(inject({ messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] }).action).toBe('inject')
      const log = readFileSync(join(dir, 'inject-log.jsonl'), 'utf8')
      expect(log).toContain('ledger-corrupt')
      // 兜底形状必须完整：prune/load 的 catch 若少返回 ruleSessions，「每会话一次」的约定会被重复投递
      const empty = (sandbox.bridgeEmptyLedger as () => Record<string, unknown>)()
      expect(Object.keys(empty).sort()).toEqual(['items', 'ruleSessions', 'sessions', 'version'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('v2.8.7 双链注解改批量合并（不再每个 token 立刻遍历父节点）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('function wlMark(n)')
    expect(s).toContain('wlTimer=setTimeout(')
    expect(s).toContain('list[k].isConnected!==false')
    // 观测回调里不得再直接 annotate（那正是流式输出时"每个 token 一次全量扫描"的来源）
    expect(s).not.toContain('wlAnnotate(rc.target.parentNode)')
    expect(s).not.toContain('if(nd.nodeType===1)wlAnnotate(nd)')
  })

  // ---- v2.4.4：治「多次框选 → DSH 崩溃」的三层去重 + 熔断（跑真·内联代码）----
  it('回归：窗口已空（模拟上下文被压缩）时，同选区第二次不再注入 → skip/ledger', async () => {
    const dir = tempDir('dsh-inject-ledger-')
    try {
      const inject = await loadInject(dir, true)
      const step = { messages: [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }] }
      const first = inject(step)
      expect(first.action).toBe('inject')
      // 模拟 compaction/prune 把注入消息裁出窗口：messages 里不再有本插件注入
      const second = inject(step)
      expect(second).toMatchObject({ action: 'skip', reason: 'ledger' })
      const third = inject(step)
      expect(third).toMatchObject({ action: 'skip', reason: 'ledger' })
      // 台账确实落盘（跨进程/跨 step 持久）；决策日志也落盘（诊断用）
      expect(readdirSync(dir)).toContain('inject-ledger.json')
      expect(readdirSync(dir)).toContain('inject-log.jsonl')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('inbox pending / session surface 已有等价载荷 → skip/pending|surface（不重复投递）', async () => {
    const dir = tempDir('dsh-inject-pending-')
    try {
      const inject = await loadInject(dir, true)
      const messages = [{ role: 'user', content: [{ type: 'text', text: implicitLine }] }]
      const sig = '[BRIDGES 编辑指令] D:\\vault\\a.md · L30:273-L30:431'
      expect(inject({ messages, pending: [{ source: { summary: sig } }] })).toMatchObject({ action: 'skip', reason: 'pending' })
      expect(inject({ messages, nodes: [{ source: { summary: sig } }] })).toMatchObject({ action: 'skip', reason: 'surface' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('单会话注入达上限 → skip/caps 并写下 storm 标记（插件侧据此提示用户）', async () => {
    const dir = tempDir('dsh-inject-caps-')
    try {
      const inject = await loadInject(dir, true)
      let injected = 0
      for (let i = 0; i < 25; i++) {
        const line = `[ BRIDGES is delivering packages for you…… · 3 words · L${String(i + 1)}:1-L${String(i + 1)}:9 · D:\\vault\\a.md · ]`
        const res = inject({ messages: [{ role: 'user', content: [{ type: 'text', text: line }] }], sessionKey: 'cap-session' })
        if (res.action === 'inject') injected += 1
        else expect(res.reason).toBe('caps')
      }
      expect(injected).toBe(20)
      const ledger = JSON.parse(readFileSync(join(dir, 'inject-ledger.json'), 'utf8')) as { storm?: { session?: string } }
      expect(ledger.storm?.session).toBe('cap-session')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('桥接插件模板用 DSH 原生 inbox 一次性投递，并带台账/限流/node imports', () => {
    const p = bridgePluginSource()
    expect(p).toContain("agent.inbox.prepend('next-step'")
    expect(p).toContain('Array.isArray(agent.inbox.nextStep)')
    expect(p).toContain("import { createHash } from 'node:crypto'")
    expect(p).toContain("from 'node:url'")
    const s = bridgeEditInjectSource()
    expect(s).toContain('inject-ledger.json')
    expect(s).toContain('inject-log.jsonl')
    expect(s).toContain('maxSessionInjections')
    expect(s).toContain("reason: 'caps'")
    expect(s).toContain("reason: 'pending'")
    expect(s).toContain("reason: 'surface'")
    expect(s).toContain('bridgeSaveLedger')
  })
  it('生成的 source.form 落在 dsh 允许清单内', async () => {    const s = bridgeEditInjectSource()
    const m = /form: '([^']+)'/.exec(s)
    expect(m).not.toBeNull()
    expect(['instructions', 'catalog', 'snapshot', 'notice', 'relay', 'recall'])
      .toContain(m?.[1])
    // notice 形态必须带 summary
    if (m?.[1] === 'notice') expect(s).toContain('summary')
  })
  it('可解析（esbuild 级语法校验）', async () => {
    const { transformSync } = await import('esbuild')
    expect(() => transformSync(bridgeEditInjectSource(), { loader: 'js' })).not.toThrow()
  })
  it('桥接插件源码含 pre-step 注册且语法有效', async () => {
    const s = bridgePluginSource()
    expect(s).toContain("ctx.on('agent/pre-step'")
    expect(s).toContain('bridgeEditMaybeInject')
    const { transformSync } = await import('esbuild')
    expect(() => transformSync(s, { loader: 'js' })).not.toThrow()
  })
  // ---- v2.5.0：对话里的 [[wikilink]] 渲染 + 点击跳转 + 每会话一次的 Agent 约定 ----
  it('v2.5.0 编辑指令含「双链约定」；约定指令每会话只投递一次', async () => {
    const s = bridgeEditInjectSource()
    expect(s).toContain('[[笔记名]]')
    expect(s).toContain('function bridgeWikilinkRule')
    expect(bridgePluginSource()).toContain('bridgeWikilinkRule')
    const dir = tempDir('dsh-wiki-rule-')
    try {
      const sandbox = await loadInjectEx(dir, true)
      const rule = sandbox.bridgeWikilinkRule as (key: string) => {
        id?: unknown
        source?: { form?: string }
        content?: unknown
      } | null
      const first = rule('sess-A')
      expect(first).not.toBeNull()
      expect(String(first?.id ?? '').length).toBeGreaterThan(0)
      // 与编辑指令同一形态（notice + summary，落在 dsh 冻结清单内）
      expect(first?.source?.form).toBe('notice')
      expect(Array.isArray(first?.content)).toBe(true)
      // v3.3.0：双链约定同步精简（一条短句）
      const ruleText = String((first?.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? '')
      expect(ruleText.length).toBeLessThanOrEqual(100)
      expect(rule('sess-A')).toBeNull() // 同会话不重复投递
      expect(rule('sess-B')).not.toBeNull() // 新会话再投一次
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('parseWikilinks：目标/别名/路径/锚点/边界', () => {
    expect(parseWikilinks('见 [[笔记]] 与 [[文件夹/笔记|别名]]')).toEqual([
      { target: '笔记', alias: '笔记' },
      { target: '文件夹/笔记', alias: '别名' },
    ])
    expect(parseWikilinks('[[笔记#标题|看这段]]')).toEqual([{ target: '笔记#标题', alias: '看这段' }])
    expect(parseWikilinks('[[   ]]')).toEqual([]) // 空目标忽略
    expect(parseWikilinks('[[a]] 普通 [b] 与 [](x)')).toEqual([{ target: 'a', alias: 'a' }])
    expect(parseWikilinks('没有双链')).toEqual([])
    // 多行/超长目标不误判
    expect(parseWikilinks('[[a\nb]]')).toEqual([])
    expect(parseWikilinks(`[[${'x'.repeat(201)}]]`)).toEqual([])
  })
  it('v2.5.0 页面脚本：注解 [[wikilink]]、跳过代码/输入框、点击回传父页；且路径点击不再无谓吞掉', () => {
    const s = bridgeScriptSource()
    // 注解器与样式（样式必须注入 iframe 内文档——插件 styles.css 不作用于 dsh web 页面）
    expect(s).toContain('function wlAnnotate')
    expect(s).toContain('function wlSkip')
    expect(s).toContain("t==='code'||t==='pre'")
    expect(s).toContain('isContentEditable')
    expect(s).toContain('MutationObserver')
    expect(s).toContain('dsh-wl-css')
    expect(s).toContain('data-wikilink')
    // 与 TS 侧共用同一正则源（parity）
    expect(s).toContain(WIKILINK_SOURCE)
    // 点击 → 回传父页（插件侧再用 Obsidian API 打开）
    expect(s).toContain("postMessage({type:'dsh-wikilink',target:t}")
    // 回归：旧的"先 preventDefault 再解析"会吞掉 [[路径|别名]] 的点击
    expect(s).not.toContain('e.preventDefault();e.stopPropagation();var r=resolveTxt(txt);')
    // v2.9.6：解析成功判据集中在 clickPath（候选逐个 resolveTxt + readable），点击处只在拿到结果后拦截
    expect(s).toContain('if(r&&readable(r))return r')
    expect(s).toContain('if(r){e.preventDefault();e.stopPropagation();')
  })
})

describe('mergeFillText（隐式行置顶 + 保留用户输入，与内联 mergeFill 同逻辑）', () => {
  const line = '[ BRIDGES is delivering packages for you…… · 128 words · L12:5-L13:3 · D:\\vault\\a.md · ]'
  it('空框 + 隐式行 → 隐式行', () => {
    expect(mergeFillText('', line)).toBe(line)
  })
  it('框已有用户输入 + 隐式行 → 隐式行置顶、用户输入保留（不覆盖）', () => {
    expect(mergeFillText('请帮我总结这段', line)).toBe(`${line}\n请帮我总结这段`)
  })
  it('已有旧隐式行 + 用户输入，注入新隐式行 → 新行替换旧行、用户输入保留（防堆叠）', () => {
    const newLine = '[ BRIDGES is delivering packages for you…… · 7 words · L2:1-L2:8 · D:\\vault\\b.md · ]'
    const existing = `${line}\n请帮我总结这段`
    expect(mergeFillText(existing, newLine)).toBe(`${newLine}\n请帮我总结这段`)
  })
  it('空串清除：仅移除隐式行，保留用户输入', () => {
    expect(mergeFillText(`${line}\n请帮我总结这段`, '')).toBe('请帮我总结这段')
  })
  it('空串清除且框内只有用户输入（无隐式行）→ 原样保留（不误删用户文字）', () => {
    expect(mergeFillText('用户手输内容', '')).toBe('用户手输内容')
  })
  it('用户多行输入保留，删除隐式行产生的连续空行压缩为单个', () => {
    const existing = `${line}\n\n\n第一行\n\n第二行`
    expect(mergeFillText(existing, '')).toBe('第一行\n\n第二行')
  })
  it('v2.5.2 幂等短路判据：目标与当前内容归一后一致 → 不写（长会话下父页高频重发同一草稿时不再反复重写聊天框）', () => {
    const norm = (s: string): string => s.replace(/\s+/g, '')
    const skip = (cur: string, incoming: string): boolean => norm(cur) === norm(mergeFillText(cur, incoming))
    // 同一份草稿重发（隐式行已在框内）→ 跳过，绝不"清空→重写"
    expect(skip(`${line}\n请帮我总结这段`, line)).toBe(true)
    expect(skip(line, line)).toBe(true)
    expect(skip('', '')).toBe(true)
    // 目标确有变化 → 必须写
    expect(skip('请帮我总结这段', line)).toBe(false) // 还没注入
    expect(skip(`${line}\n请帮我总结这段`, '')).toBe(false) // 取消框选：需要清掉隐式行
    expect(skip(`${line}\n请帮我总结这段`, '[ BRIDGES is delivering packages for you…… · 7 words · L2:1-L2:8 · D:\\vault\\b.md · ]')).toBe(false)
  })
})

describe('v2.8.0 setDraft 快路径（官方模型层写入 ⇒ 框选即出现、不抢焦点）', () => {
  const LINE = '[ BRIDGES is delivering packages for you…… · 12 words · L2:1-L2:9 · D:\\vault\\a.md · ]'
  type Sent = Record<string, unknown> & { type?: string; text?: string; note?: string; sd?: boolean; ok?: boolean }

  /**
   * textarea/input 的 `value` 访问器。**必须做成元素的原型**（`Object.create`），
   * 光挂到 `window.HTMLTextAreaElement.prototype` 不够——`el.value` 读的是元素自己的原型链，
   * 只挂 window 上会让页面脚本读到 `''`（本轮踩到：合并基线整个算错）。
   */
  const valueProto = {
    get value(): string {
      return String((this as { _v?: string })._v ?? '')
    },
    set value(v: string) {
      ;(this as { _v?: string })._v = v
    },
  }

  /** contentEditable 输入框（DSH 0.1.3+）：DOM 路径必须 focus 它，故记次数——快路径下必须为 0。 */
  function makeEditable(initial: string): Record<string, unknown> {
    const el: Record<string, unknown> = {
      tagName: 'DIV',
      isContentEditable: true,
      disabled: false,
      offsetParent: {},
      innerText: initial,
      focusCount: 0,
      contains: () => false,
      focus() {
        el.focusCount = (el.focusCount as number) + 1
      },
    }
    return el
  }

  /** legacy textarea：DOM 路径走 fieldSet（同步、不依赖 focus），便于干净地断言"确实没走快路径"。 */
  function makeTextarea(initial: string): Record<string, unknown> {
    const el = Object.create(valueProto) as Record<string, unknown>
    el.tagName = 'TEXTAREA'
    el.readOnly = false
    el.disabled = false
    el.dispatchEvent = () => true
    el._v = initial
    return el
  }

  /** 跑一次页面脚本并模拟宿主下发一次草稿；返回捕获到的回传消息与 window。 */
  function run(opts: {
    el: Record<string, unknown>
    activeElement?: unknown
    /** 提供则等价于"客户端半已激活、官方 setDraft 可用"。 */
    setDraft?: (text: string) => boolean
  }): { sent: Sent[]; win: Record<string, unknown>; listeners: Record<string, (e: unknown) => void> } {
    const sent: Sent[] = []
    const parentStub = { postMessage: (m: Sent) => void sent.push(m), focus: () => undefined }
    const listeners: Record<string, (e: unknown) => void> = {}
    const win: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      __DSH_EMBED_TOKEN__: '', // 非空会启用嵌入认证适配器分支，与本用例无关
      top: { frameElement: null }, // ≠ self ⇒ iframe 场景（能力上报才发）
      parent: parentStub,
      location: { origin: 'http://127.0.0.1:3199', href: 'http://127.0.0.1:3199/' },
      addEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = fn),
      HTMLTextAreaElement: { prototype: valueProto },
      HTMLInputElement: { prototype: valueProto },
    }
    win.self = win
    if (opts.setDraft) win.__DSH_BRIDGE_SET_DRAFT__ = opts.setDraft
    const isField = opts.el.tagName === 'TEXTAREA' || opts.el.tagName === 'INPUT'
    const documentStub = {
      querySelector: () => (isField ? opts.el : null),
      querySelectorAll: () => (isField ? [] : [opts.el]),
      activeElement: opts.activeElement ?? {},
      addEventListener: () => undefined,
      body: { addEventListener: () => undefined },
      getElementById: () => null,
    }
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(win, documentStub, class {}, win.location)
    listeners.message?.({ source: parentStub, data: { type: 'dsh-fill-draft', text: LINE } })
    return { sent, win, listeners }
  }

  const ackOf = (sent: Sent[]): Sent | undefined => sent.filter((m) => m.type === 'dsh-fill-ack').pop()

  it('三条件齐备：调用 setDraft(合并串)、**一次也不碰焦点**、ACK 带 sd=true 且 note=setdraft', async () => {
    const el = makeEditable('')
    const calls: string[] = []
    const { sent } = run({
      el,
      setDraft: (text) => {
        calls.push(text)
        el.innerText = text // 模拟 Lexical 模型层写入落到 DOM
        return true
      },
    })
    // 同步段：官方接口已被调用一次，且**没有** el.focus()（这正是"不抢键盘焦点"的实现）
    expect(calls).toEqual([LINE])
    expect(el.focusCount).toBe(0)
    await new Promise((r) => setTimeout(r, 250))
    const ack = ackOf(sent)
    expect(ack?.note).toBe('setdraft')
    expect(ack?.sd).toBe(true)
    expect(ack?.had).toBe(false)
    expect(ack?.ok).toBe(true)
    expect(el.focusCount).toBe(0) // 全流程都未抢焦点
  })

  it('模型层写入没落到 DOM → 重读当前内容后**退回 DOM 路径**（note=setdraft-dom），不留假成功', async () => {
    const el = makeEditable('')
    const { sent } = run({ el, setDraft: () => true }) // 返回 true 但 DOM 不变（官方改口径/异步未落地）
    await new Promise((r) => setTimeout(r, 1500))
    const ack = ackOf(sent)
    expect(ack?.note).toBe('setdraft-dom')
    expect(ack?.sd).toBe(false)
    expect(el.focusCount).toBeGreaterThan(0) // 退回 DOM 路径后才会 focus
  })

  // v2.8.7（用户定案）：原来"框内已有用户文字就绝不走整体替换"的门已放开，
  // 改由「基线逐字复核 + 结构复核 + 失败回滚 sd(cur)」三道保险兜底。下面两例钉住这两半。
  it('v2.8.7 框内已有用户文字：走模型层一次写入（隐式行 + 换行 + 正文），note=setdraft', async () => {
    const el = makeEditable('用户文字')
    const calls: string[] = []
    const { sent } = run({
      el,
      setDraft: (text) => {
        calls.push(text)
        el.innerText = text // 模型层写入落到 DOM
        return true
      },
    })
    expect(calls[0]).toBe(`${LINE}\n用户文字`) // 合并语义不变：隐式行置顶、用户文字保留
    await new Promise((r) => setTimeout(r, 250))
    const ack = ackOf(sent)
    expect(ack?.note).toBe('setdraft')
    expect(ack?.sd).toBe(true)
    expect(ack?.ok).toBe(true)
    expect(el.innerText).toBe(`${LINE}\n用户文字`)
  })

  it('v2.8.7 模型层把行外内容弄丢时：复核不过**不回滚**（回滚曾造成文字重复），复查两次后交 DOM 定向路径', async () => {
    const el = makeEditable('用户文字')
    const calls: string[] = []
    const { sent } = run({
      el,
      // 官方实现哪天改成"只保留隐式行"（或读回时丢了正文），这里就复现它
      setDraft: (text) => {
        calls.push(text)
        el.innerText = LINE
        return true
      },
    })
    expect(calls[0]).toBe(`${LINE}\n用户文字`)
    await new Promise((r) => setTimeout(r, 2500))
    // 关键：绝不出现"再写一遍写前内容"的回滚调用。v2.8.7 第一次放门时加过 sd(cur) 回滚，
    // 它与下一轮链交叠后的真机结果就是"同一段字重复 2–3 遍 + 多条隐式行"（用户实测量）。
    expect(calls).toEqual([`${LINE}\n用户文字`])
    const ack = ackOf(sent)
    expect(ack?.note).toBe('setdraft-dom') // 不冒充 setdraft 成功
    expect(ack?.sd).toBe(false)
    // DOM 定向路径在 stub 里不产生真实编辑，但绝不允许把隐式行叠出第二条
    expect((((el.innerText as string) || '').match(/BRIDGES is delivering/g) ?? []).length).toBeLessThanOrEqual(1)
  })

  it('v2.8.7 链级作废令牌：新链一开，旧链的收尾直接作废（不 ACK、不 refocus、不再写）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('var fillJob=null;')
    expect(s).toContain('var job={dead:false};if(fillJob){fillJob.dead=true}fillJob=job;')
    expect(s).toContain('function dead(){return !!(job&&job.dead)}')
    // 每个写入/收尾入口都要有守卫（少一处就是交叠窗口）
    expect(s).toContain('function finish(ok){if(dead())return;')
    expect(s).toContain('function targeted(done){if(dead())return;')
    expect(s).toContain('function write(done){if(dead())return;')
    expect(s).toContain('function clearAll(done){if(dead())return;')
    expect(s).toContain('function fullRewrite(){if(dead())return;')
    expect(s).toContain('function restore(userText,done){if(dead())return;')
    expect(s).toContain('function go(){if(job.dead)return;')
    expect(s).toContain('function checkAgain(n){if(job&&job.dead)return;')
  })

  it('v2.8.7 恢复与剔除都是整份/全局语义：restore 先清空再写一次，隐式行全局剔除', () => {
    const s = bridgeScriptSource()
    // restore 不再"在当前内容上直接 insertText"（那会把用户文字插第二遍）
    // v2.8.7：清空**没成功就绝不写**（旧代码忽略 clearAll 的返回值，清空失败时 insertText
    // 等于在非空框里追加 ⇒ 隐式行与用户文字成倍叠加，真机就是三份重复）
    expect(s).toContain("clearAll(function(cleared){if(!cleared){done();return}wf();put(function(){exec('insertText',userText)});")
    expect(s).toContain('clearAll(function(cleared){if(!cleared){failClosed();return}write(')
    // 清空必须把选区限制在输入框内：document.execCommand('selectAll') 选的是整个文档
    // （聊天列表也在内），随后 delete 打不到编辑器内容 → 又变成追加
    expect(s).toContain("wf();selAll();exec('delete')")
    expect(s).not.toContain("exec('selectAll')")
    expect(s).not.toContain("wf();put(function(){fireInput('insertText',userText)});setTimeout(done,70)}")
    // 编辑指令里的隐式行必须用全局正则剔除（否则叠出的第二条会混进"用户要求"）
    // 这段在**桥接插件 .mjs**（bridgePluginSource）里，不在页面脚本里：剔隐式行必须全局，
    // 否则叠出的第二条会混进「用户要求」，模型收到一条自相矛盾的指令（真机日志实锤过）
    expect(bridgePluginSource()).toContain("text.replace(new RegExp(BRIDGE_LINE_RE.source, 'g'), '').trim()")
  })

  it('焦点已在聊天框内 → 不走快路径（DOM 定向替换只换隐式行那一小段，更安全）', () => {
    const el = makeTextarea('')
    const calls: string[] = []
    const { sent } = run({ el, activeElement: el, setDraft: (t) => (calls.push(t), true) })
    expect(calls).toEqual([])
    expect(ackOf(sent)?.note).toBe('field')
  })

  it('官方接口不存在（客户端半未激活 / dom 模式）→ 退回 DOM 路径，行为与旧版一致', () => {
    const el = makeTextarea('')
    const { sent } = run({ el })
    const ack = ackOf(sent)
    expect(ack?.note).toBe('field')
    expect(ack?.sd).toBe(false)
    expect(el._v).toBe(LINE)
  })

  it('能力上报 dsh-bridge-cap：仅当官方接口可用时向宿主申报（宿主据此撤掉焦点门控）', () => {
    const withApi = run({ el: makeTextarea(''), setDraft: () => true })
    expect(withApi.win.__dshCapSent).toBe(true)
    expect(withApi.sent.filter((m) => m.type === 'dsh-bridge-cap')).toEqual([
      expect.objectContaining({ setDraft: true }),
    ])
    const withoutApi = run({ el: makeTextarea('') })
    expect(withoutApi.win.__dshCapSent).toBeUndefined()
    expect(withoutApi.sent.filter((m) => m.type === 'dsh-bridge-cap')).toEqual([])
  })

  it('v3.4.3 冷启动兜底：客户端半晚到（轮询窗口已过）时，任意一次成功 ACK 也会补报能力', () => {
    const el = makeTextarea('')
    // 页面脚本加载时官方接口尚未就绪 → capProbe 定时器仍在等，但测试不等真实计时器；
    // 直接模拟后来客户端半挂上接口，再发一次 dsh-fill-draft（此时草稿与已填内容一致 → 幂等 same）。
    const { sent, win, listeners } = run({ el })
    expect(win.__dshCapSent).toBeUndefined()
    win.__DSH_BRIDGE_SET_DRAFT__ = () => true
    listeners.message?.({ source: win.parent, data: { type: 'dsh-fill-draft', text: LINE } })
    expect(win.__dshCapSent).toBe(true)
    expect(sent.filter((m) => m.type === 'dsh-bridge-cap')).toEqual([expect.objectContaining({ setDraft: true })])
    // 再填一次不得重复上报（宿主桥接状态按帧重置后可重新探测）。
    listeners.message?.({ source: win.parent, data: { type: 'dsh-fill-draft', text: LINE } })
    expect(sent.filter((m) => m.type === 'dsh-bridge-cap')).toHaveLength(1)
  })

  it('v3.4.3 能力探测窗口覆盖冷启动：首轮 40 次后延展到 2s 间隔（约 4.5 分钟）', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('if(capN++<40)setTimeout(capProbe,750);else if(capN<200)setTimeout(capProbe,2000)')
    expect(s).toContain('function reportCap(){')
  })

  it('源码标记：快路径插在 DOM 路径之前，三道门与 ACK 复核齐全；客户端半暴露 setDraft 能力位', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('function trySetDraft(el,cur,line,merged,hadFocus,job){')
    // v2.8.7：门从三道变两道（焦点 + 能力位），"有用户文字"那道由三道保险代替：
    // 基线逐字复核、结构复核、失败回滚 sd(cur)。旧的门②不得复活（它就是"有文字时很慢"的来源）。
    expect(s).toContain('if(hadFocus){return false}')
    // v2.8.7：走不到模型层的三种原因必须分别上报（宿主侧只有 `paths=[edit:*]` 时无法归因）
    expect(s).toContain("function sdFail(r){try{window.parent.postMessage({type:'dsh-sd-fail',reason:String(r).slice(0,140)},'*')}catch(_){}}")
    expect(s).toContain("if(typeof sd!=='function'){sdFail('no-api');return false}")
    expect(s).toContain("if(!sdOk){sdFail('returned-false');return false}")
    expect(s).toContain("catch(e){sdFail('threw:'+((e&&e.message)||e));return false}")
    expect(s).not.toContain("if(stripBridge(cur)!=='')return false;")
    expect(s).toContain('var baseUser=normWs(stripBridge(cur));')
    expect(s).toContain('okNow=bridgeOk(t,line,baseUser)&&lineOwnBlock(el)')
    // v2.8.7 修正：复核不过**不回滚**（`sd(cur)` 曾造成文字重复），改为复查两次再交 DOM 定向
    expect(s).toContain('function checkAgain(n){')
    expect(s).toContain('if(n<2){setTimeout(function(){checkAgain(n+1)},120);return}')
    expect(s).not.toContain('try{sd(cur)}catch(_){}')
    expect(s).toContain("var sd=window.__DSH_BRIDGE_SET_DRAFT__;if(typeof sd!=='function'){sdFail('no-api');return false}")
    // 快路径必须先于 DOM 两条路被尝试（否则"框选即出现"永远轮不到）
    const iTry = s.indexOf('if(trySetDraft(el,cur,text,merged,hadFocus,job))return;')
    expect(iTry).toBeGreaterThan(0)
    expect(iTry).toBeLessThan(s.indexOf("fieldSet(el,merged);fillAck(true,false,hadFocus,'field')"))
    expect(iTry).toBeLessThan(s.indexOf("fillAck(ok,sep,hadFocus,'edit')"))
    // 复核用共享判据 bridgeOk（与 DOM 路径同一事实源），且已上提到顶层（两个使用者）
    expect(s.indexOf('function bridgeOk(t,line,restBefore)')).toBeLessThan(s.indexOf('function editFill('))
    // 读文本的 txtOf 也必须上提（editFill 内的 txt() 只是它的闭包别名）——
    // 否则定时器里读文本会 ReferenceError，整条快路径静默失败（本轮实测踩到）
    expect(s.indexOf('function txtOf(node)')).toBeGreaterThan(0)
    expect(s.indexOf('function txtOf(node)')).toBeLessThan(s.indexOf('function editFill('))
    expect(s).toContain('function txt(){return txtOf(el)}')
    // 返回值契约：快路径在接口存在之后还要**校验返回值**（v2.8.7 起失败原因经 sdFail 单独上报），
    // 故客户端半的包装**必须显式 return true**（仅抛异常时 false）。
    // 若哪天改成隐式 undefined，整条 P1 会静默退回 DOM 路径而上面所有断言仍绿——
    // 正是本仓库最怕的"测了存在性、没测可用性"（A3 教训）。
    expect(s).toContain("var sdOk=false;try{sdOk=!!sd(merged)}catch(e){sdFail('threw:'+((e&&e.message)||e));return false}")
    expect(s).toContain("if(!sdOk){sdFail('returned-false');return false}")
    // 客户端半：能力位与宿主回报字段
    const c = bridgeClientSource()
    expect(c).toContain('window.__DSH_BRIDGE_SET_DRAFT__')
    expect(c).toContain('actions.setDraft(String(text)); return true')
    expect(c).toContain('setDraft: ok')
  })
})

describe('v3.3.8 富文本草稿保真（@ reference chip 不因框选/取消框选丢失）', () => {
  const RICH_LINE = '[ BRIDGES is delivering packages for you…… · 12 words · L1:1-L2:3 · D:\\deepseek-harness\\notes\\e2e.md · ]'
  const RICH_LINE_2 = '[ BRIDGES is delivering packages for you…… · 13 words · L2:1-L2:3 · D:\\deepseek-harness\\notes\\e2e-2.md · ]'
  const RICH_MENTION = '@"D:\\vault\\note.md"'
  type RichSpan = { start: number; end: number; draftRev: number }
  type RichOccurrence = {
    occurrenceId: number
    source: string
    ref: string
    offset: number
    length: number
    label: string
    appearance: string
    clipboardText: string
  }
  type RichState = { draft: string; draftRev: number; phase: string; occurrences: RichOccurrence[] }
  type RichAck = Record<string, unknown> & { type?: string; ok?: boolean; note?: string; sd?: boolean; had?: boolean; sep?: boolean }
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const lastAck = (sent: Record<string, unknown>[]): RichAck | undefined => sent.filter((m) => m.type === 'dsh-fill-ack').pop() as RichAck | undefined

  function richOccurrence(offset: number, occurrenceId = 1): RichOccurrence {
    return {
      occurrenceId,
      source: 'obsidian',
      ref: RICH_MENTION,
      offset,
      length: RICH_MENTION.length,
      label: 'note',
      appearance: 'file',
      clipboardText: RICH_MENTION,
    }
  }
  function richState(draft: string, offset: number, occurrenceId = 1): RichState {
    return { draft, draftRev: 6, phase: 'plain', occurrences: [richOccurrence(offset, occurrenceId)] }
  }
  function applyRichSpan(state: RichState, text: string, span: RichSpan): void {
    const delta = text.length - (span.end - span.start)
    state.draft = state.draft.slice(0, span.start) + text + state.draft.slice(span.end)
    for (const occurrence of state.occurrences) {
      if (occurrence.offset >= span.end) occurrence.offset += delta
    }
    state.draftRev += 1
  }

  /**
   * 模拟真实 Lexical composer 的富文本输入框与客户端半能力位：
   * - 快照为 InputState 的 draft 投影（含 `@"path"` 全文）与 occurrences；
   * - `__DSH_BRIDGE_INSERT_TEXT__` 按 span 改模型 draft（等价于真实 insertText 的 CAS 结果）；
   * - innerText 只有 label（与原故障现场一致），用来证明富文本路径不读它来重写。
   */
  function runRich(opts: {
    state: RichState
    incoming: string
    command?: boolean
    domRich?: boolean
    chipCount?: number
    omitRead?: boolean
    omitInsert?: boolean
    onInsert?: (text: string, span: RichSpan, state: RichState) => boolean
  }): {
    state: RichState
    calls: Array<{ text: string; span: RichSpan }>
    sent: Record<string, unknown>[]
    getFocusCount: () => number
    getSetDraftCalls: () => number
  } {
    const state = opts.state
    const chipCount = opts.chipCount ?? state.occurrences.length
    const sent: Record<string, unknown>[] = []
    const calls: Array<{ text: string; span: RichSpan }> = []
    const listeners: Record<string, (e: unknown) => void> = {}
    let focusCount = 0
    let setDraftCalls = 0
    const el: Record<string, unknown> = {
      tagName: 'DIV',
      isContentEditable: true,
      disabled: false,
      offsetParent: {},
      innerText: 'note\n ',
      focus() { focusCount += 1 },
      contains: () => false,
      querySelector(sel: string) {
        const wantsCommand = sel.includes('data-composer-command')
        const wantsOther = sel.includes('data-composer-chip') || sel.includes('data-composer-quote')
        if (wantsCommand && opts.command === true) return {}
        if (wantsOther && (opts.domRich ?? true) && chipCount > 0) return {}
        return null
      },
      querySelectorAll(sel: string) {
        if (sel.includes('data-composer-chip')) return new Array<Record<string, unknown>>(chipCount).fill({})
        return []
      },
    }
    const parentStub = { postMessage: (m: Record<string, unknown>) => void sent.push(m), focus: () => undefined }
    const win: Record<string, unknown> = {
      __DSH_OBSIDIAN_BRIDGE__: undefined,
      __DSH_EMBED_TOKEN__: '',
      top: { frameElement: null },
      parent: parentStub,
      location: { origin: 'http://127.0.0.1:3199', href: 'http://127.0.0.1:3199/' },
      addEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = fn),
      __DSH_BRIDGE_SET_DRAFT__: () => { setDraftCalls += 1; return true },
    }
    win.self = win
    if (opts.omitRead !== true) win.__DSH_BRIDGE_GET_INPUT__ = () => state
    if (opts.omitInsert !== true) {
      win.__DSH_BRIDGE_INSERT_TEXT__ = (text: string, span: RichSpan) => {
        calls.push({ text, span })
        if (opts.onInsert) return opts.onInsert(text, span, state)
        applyRichSpan(state, text, span)
        return true
      }
    }
    const documentStub = {
      querySelector: (sel: string) => (sel.includes('contenteditable') ? el : null),
      querySelectorAll: (sel: string) => (sel.includes('contenteditable') ? [el] : []),
      activeElement: {},
      addEventListener: () => undefined,
      body: { addEventListener: () => undefined },
      getElementById: () => null,
    }
    new Function('window', 'document', 'Event', 'location', bridgeScriptSource())(win, documentStub, class {}, win.location)
    listeners.message?.({ source: parentStub, data: { type: 'dsh-fill-draft', text: opts.incoming } })
    return { state, calls, sent, getFocusCount: () => focusCount, getSetDraftCalls: () => setDraftCalls }
  }

  it('planRichBridgeEdit（TS 侧 parity 真值表）：首次插入 / 前导空白 / 顶部替换 / 清除换行 / 同态 / 拒绝非法形态', () => {
    const base = `${RICH_MENTION} `
    expect(planRichBridgeEdit(base, RICH_LINE)).toEqual({
      kind: 'insert', start: 0, end: 0, text: `${RICH_LINE}\n`, expected: `${RICH_LINE}\n${base}`,
    })
    expect(planRichBridgeEdit(`\n${base}`, RICH_LINE)).toEqual({
      kind: 'insert', start: 0, end: 1, text: `${RICH_LINE}\n`, expected: `${RICH_LINE}\n${base}`,
    })
    const withLine = `${RICH_LINE}\n${base}`
    expect(planRichBridgeEdit(withLine, RICH_LINE_2)).toEqual({
      kind: 'replace', start: 0, end: RICH_LINE.length, text: RICH_LINE_2, expected: `${RICH_LINE_2}\n${base}`,
    })
    expect(planRichBridgeEdit(withLine, '')).toEqual({
      kind: 'clear', start: 0, end: RICH_LINE.length + 1, text: '', expected: base,
    })
    expect(planRichBridgeEdit(base, '')).toEqual({ kind: 'same', start: 0, end: 0, text: '', expected: base })
    expect(planRichBridgeEdit(`hi ${withLine}`, RICH_LINE_2)).toBeNull()
    expect(planRichBridgeEdit(`${RICH_LINE}\n${RICH_LINE_2}\n${base}`, RICH_LINE_2)).toBeNull()
  })

  it('源码标记：客户端半暴露 GET_INPUT/INSERT_TEXT；richFill 段不含任何整串覆盖写入或 focus 调用', () => {
    const c = bridgeClientSource()
    expect(c).toContain('window.__DSH_BRIDGE_GET_INPUT__ = function () { return vaultReadInput() };')
    expect(c).toContain('window.__DSH_BRIDGE_INSERT_TEXT__ = function (text, span) { return vaultInsertText(text, span) };')
    expect(c).toContain('return !!a.insertText(String(text), span)')
    const s = bridgeScriptSource()
    expect(s).toContain('function isRichDraft(el,snap)')
    expect(s).toContain('function richPlan(draft,line)')
    expect(s).toContain('function richFill(el,text,job)')
    expect(s).toContain('if(isRichDraft(el,inState)){richFill(el,text,job);return}')
    const start = s.indexOf('function richFill(el,text,job)')
    const end = s.indexOf('function trySetDraft(el,cur,line,merged,hadFocus,job)')
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const richOnly = s.slice(start, end)
    expect(richOnly).not.toContain('setDraft')
    expect(richOnly).not.toContain('clearAll')
    expect(richOnly).not.toContain('fullRewrite')
    expect(richOnly).not.toContain('focus()')
  })

  it('首次注入：只调 insertText([0,0))，保留 chip 与 occurrenceId，ACK inserttext，不抢焦点、不调用 setDraft', async () => {
    const state = richState(`${RICH_MENTION} `, 0)
    const r = runRich({ state, incoming: RICH_LINE })
    await wait(220)
    expect(r.calls).toEqual([{ text: `${RICH_LINE}\n`, span: { start: 0, end: 0, draftRev: 6 } }])
    expect(lastAck(r.sent)).toMatchObject({ type: 'dsh-fill-ack', ok: true, note: 'inserttext', sd: false, had: false })
    expect(state.draft).toBe(`${RICH_LINE}\n${RICH_MENTION} `)
    expect(state.occurrences).toHaveLength(1)
    expect(state.occurrences[0]?.occurrenceId).toBe(1)
    expect(state.occurrences[0]?.offset).toBe(RICH_LINE.length + 1)
    expect(r.getFocusCount()).toBe(0)
    expect(r.getSetDraftCalls()).toBe(0)
  })

  it('重新框选：原地替换隐式行（span 只到旧行尾），chip 与正文不动；取消框选逐字复原', async () => {
    const state = richState(`${RICH_LINE}\n${RICH_MENTION} `, RICH_LINE.length + 1)
    const r = runRich({ state, incoming: RICH_LINE_2 })
    await wait(220)
    expect(r.calls).toEqual([{ text: RICH_LINE_2, span: { start: 0, end: RICH_LINE.length, draftRev: 6 } }])
    expect(state.draft).toBe(`${RICH_LINE_2}\n${RICH_MENTION} `)
    expect(state.occurrences).toHaveLength(1)
    expect(state.occurrences[0]?.occurrenceId).toBe(1)
    expect(state.occurrences[0]?.offset).toBe(RICH_LINE_2.length + 1)
    expect(lastAck(r.sent)).toMatchObject({ ok: true, note: 'inserttext', sd: false })
    expect(r.getFocusCount()).toBe(0)
    expect(r.getSetDraftCalls()).toBe(0)

    const cleared = runRich({ state, incoming: '' })
    await wait(220)
    expect(cleared.calls).toEqual([{ text: '', span: { start: 0, end: RICH_LINE_2.length + 1, draftRev: 7 } }])
    expect(state.draft).toBe(`${RICH_MENTION} `)
    expect(state.occurrences[0]?.occurrenceId).toBe(1)
    expect(state.occurrences[0]?.offset).toBe(0)
    expect(lastAck(cleared.sent)).toMatchObject({ ok: true, note: 'inserttext', sd: false })
    expect(cleared.getSetDraftCalls()).toBe(0)
  })

  it('幂等：同一隐式行重复下发 / 无隐式行时空串清除 → ACK same，不调用 insertText 或 setDraft', async () => {
    const state = richState(`${RICH_LINE}\n${RICH_MENTION} `, RICH_LINE.length + 1)
    const sameLine = runRich({ state, incoming: RICH_LINE })
    expect(sameLine.calls).toHaveLength(0)
    expect(lastAck(sameLine.sent)).toMatchObject({ ok: true, note: 'same' })
    expect(sameLine.getSetDraftCalls()).toBe(0)
    const noLine = richState(`${RICH_MENTION} `, 0)
    const sameClear = runRich({ state: noLine, incoming: '' })
    await wait(30)
    expect(sameClear.calls).toHaveLength(0)
    expect(lastAck(sameClear.sent)).toMatchObject({ ok: true, note: 'same' })
    expect(sameClear.getSetDraftCalls()).toBe(0)
  })

  it('fail-closed：非顶部/双行/命令 chip/无读快照/无 insertText 能力 → rich-blocked，不调 setDraft、不改模型', () => {
    const base = `${RICH_MENTION} `
    const cases = [
      { label: '非顶部', state: richState(`hi ${RICH_LINE}\n${base}`, 3 + RICH_LINE.length + 1) },
      { label: '双行', state: richState(`${RICH_LINE}\n${RICH_LINE_2}\n${base}`, RICH_LINE.length + RICH_LINE_2.length + 2) },
      { label: '命令 chip', state: richState(base, 0), command: true },
      { label: '无 insertText 能力', state: richState(base, 0), omitInsert: true },
      { label: '无读快照能力', state: richState(base, 0), omitRead: true },
    ]
    for (const c of cases) {
      const before = c.state.draft
      const r = runRich({ state: c.state, incoming: RICH_LINE_2, ...c })
      expect(lastAck(r.sent), c.label).toMatchObject({ ok: false, note: 'rich-blocked', sd: false })
      expect(r.calls, c.label).toHaveLength(0)
      expect(r.getSetDraftCalls(), c.label).toBe(0)
      expect(c.state.draft, c.label).toBe(before)
    }
  })

  it('draftRev CAS 失败：重读最新快照后重试（首个 span 用旧 rev，第二个用新 rev），不重放旧 span', async () => {
    const state = richState(`${RICH_MENTION} `, 0)
    let attempts = 0
    const r = runRich({
      state,
      incoming: RICH_LINE,
      onInsert: (text, span, st) => {
        attempts += 1
        if (attempts === 1) {
          st.draftRev += 1
          return false
        }
        applyRichSpan(st, text, span)
        return true
      },
    })
    await wait(320)
    expect(attempts).toBe(2)
    expect(r.calls.map((c) => c.span.draftRev)).toEqual([6, 7])
    expect(r.calls[1]).toEqual({ text: `${RICH_LINE}\n`, span: { start: 0, end: 0, draftRev: 7 } })
    expect(state.draft).toBe(`${RICH_LINE}\n${RICH_MENTION} `)
    expect(lastAck(r.sent)).toMatchObject({ ok: true, note: 'inserttext' })
    expect(r.getSetDraftCalls()).toBe(0)
  })

  it('insertText 持续返回 false：最多重试 2 次后 ACK rich-failed，不退回 setDraft / DOM 重写', async () => {
    const state = richState(`${RICH_MENTION} `, 0)
    let attempts = 0
    const r = runRich({
      state,
      incoming: RICH_LINE,
      onInsert: () => { attempts += 1; return false },
    })
    await wait(320)
    expect(attempts).toBe(3)
    expect(r.calls).toHaveLength(3)
    expect(lastAck(r.sent)).toMatchObject({ ok: false, note: 'rich-failed', sd: false })
    expect(state.draft).toBe(`${RICH_MENTION} `)
    expect(r.getSetDraftCalls()).toBe(0)
    expect(r.getFocusCount()).toBe(0)
  })

  it('写后复核失败（draft 未达 expected / occurrenceId 集合变化）：ACK rich-failed，不冒充成功、不调 setDraft', async () => {
    const stuck = richState(`${RICH_MENTION} `, 0)
    const r1 = runRich({ state: stuck, incoming: RICH_LINE, onInsert: () => true })
    await wait(650)
    expect(r1.calls).toHaveLength(1)
    expect(lastAck(r1.sent)).toMatchObject({ ok: false, note: 'rich-failed', sd: false })
    expect(stuck.draft).toBe(`${RICH_MENTION} `)
    expect(r1.getSetDraftCalls()).toBe(0)

    const lost = richState(`${RICH_MENTION} `, 0)
    const r2 = runRich({
      state: lost,
      incoming: RICH_LINE,
      onInsert: (text, span, st) => {
        applyRichSpan(st, text, span)
        st.occurrences = []
        return true
      },
    })
    await wait(250)
    expect(r2.calls).toHaveLength(1)
    expect(lastAck(r2.sent)).toMatchObject({ ok: false, note: 'rich-failed', sd: false })
    expect(r2.getSetDraftCalls()).toBe(0)
  })
})

describe('bridgeScriptSource 合并填充标记', () => {
  it('注入脚本含 mergeFill 与 BRIDGE_LINE_RE，且不直接覆盖 value', () => {
    const s = bridgeScriptSource()
    expect(s).toContain('mergeFill')
    expect(s).toContain('BRIDGE_LINE_RE')
    // 覆盖式写法（d.set.call(el,text)）不再出现——合并后赋值
    expect(s).not.toContain('d.set.call(el,text)')
  })
})

describe('removeDshFixDisable（自愈：清除 dsh-fix 对桥接的禁用块）', () => {
  const own = '# dsh-obsidian-bridge — installed by the dsh-harness Obsidian plugin\n- insert:\n    - id: dsh-obsidian-bridge\n      name: file:///x.mjs\n'
  const dshFixBlock = '# dsh-fix: disabled entry "dsh-obsidian-bridge" at 2026-08-28T16:44:26.416Z\n- id: "dsh-obsidian-bridge"\n  disabled: true\n'
  it('移除 dsh-fix 禁用块，保留插件自身 insert 条目与其他条目', () => {
    const input = own + '\n' + dshFixBlock + '- id: auto-continue\n  disabled: true\n'
    const out = removeDshFixDisable(input)
    expect(out).not.toContain('dsh-fix: disabled entry')
    expect(out).toContain('- insert:\n    - id: dsh-obsidian-bridge')
    expect(out).toContain('- id: auto-continue') // 其他禁用条目保留
  })
  it('无 dsh-fix 禁用块时原样返回', () => {
    expect(removeDshFixDisable(own)).toBe(own)
    expect(removeDshFixDisable('')).toBe('')
  })
})
