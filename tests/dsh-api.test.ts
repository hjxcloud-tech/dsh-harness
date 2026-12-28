import { beforeEach, describe, expect, it } from 'vitest'
import {
  endpointFor,
  listSessions,
  newRpcId,
  pickRecentSession,
  resetDshApiSession,
  resolveTargetSession,
  sendTextToSession,
  testEndpoint,
  type DshResult,
  type DshTransport,
} from '../src/dsh-api'
import type { ServiceEndpoint } from '../src/service-endpoint'

/** v2.9.0：RPC 客户端首参统一为端点（默认回环 http:3080，与原用例端口一致）。 */
const ep = testEndpoint(3080)

/** 假 HTTP 传输：按队列返回预置响应，记录请求参数（v2.3.1：含 get 与 headers 记录）。 */
function fakeTransport(responses: { status?: number; text?: string; setCookie?: string }[]): {
  transport: DshTransport
  calls: { path: string; body: string; headers?: Record<string, string> }[]
  getCalls: { path: string }[]
  endpoints: ServiceEndpoint[]
} {
  const calls: { path: string; body: string; headers?: Record<string, string> }[] = []
  const getCalls: { path: string }[] = []
  const endpoints: ServiceEndpoint[] = []
  const transport: DshTransport = {
    post: async (endpoint, path, body, headers) => {
      endpoints.push(endpoint)
      calls.push({ path, body, headers })
      const r = responses.shift() ?? { status: 200, text: '{}' }
      return { status: r.status ?? 200, text: r.text ?? '', setCookie: r.setCookie ?? '' }
    },
    get: async (endpoint, path) => {
      endpoints.push(endpoint)
      getCalls.push({ path })
      const r = responses.shift() ?? { status: 200, text: '' }
      return { status: r.status ?? 200, text: r.text ?? '', setCookie: r.setCookie ?? '' }
    },
  }
  return { transport, calls, getCalls, endpoints }
}

/** 标准 server-response 成功体 */
function okResponse(value: unknown): { status: number; text: string } {
  return { text: serverResponse(true, value) }
}

beforeEach(() => {
  resetDshApiSession()
})

function serverResponse(ok: boolean, valueOrError: unknown): string {
  return JSON.stringify(
    ok
      ? { type: 'server-response', rpcId: 'r', result: { ok: true, value: valueOrError } }
      : { type: 'server-response', rpcId: 'r', result: { ok: false, error: valueOrError } },
  )
}

describe('newRpcId', () => {
  it('返回非空字符串且两次调用不同', () => {
    const a = newRpcId()
    const b = newRpcId()
    expect(typeof a).toBe('string')
    expect(a.length).toBeGreaterThan(0)
    expect(a).not.toBe(b)
  })
})

describe('pickRecentSession', () => {
  it('跳过 blank 会话，返回最近的可用会话', () => {
    const items = [
      { sessionId: 'blank-session', updatedAt: 100, running: false, blank: true },
      { sessionId: 'recent', updatedAt: 50, running: false, blank: false },
      { sessionId: 'older', updatedAt: 10, running: false, blank: false },
    ]
    expect(pickRecentSession(items)).toBe('recent')
  })
  it('全部 blank 或空列表时返回 null', () => {
    expect(pickRecentSession([{ sessionId: 'a', updatedAt: 1, running: false, blank: true }])).toBeNull()
    expect(pickRecentSession([])).toBeNull()
  })
})

describe('resolveTargetSession', () => {
  it('有可用会话时直接用最近会话，不新建', async () => {
    const { transport, calls } = fakeTransport([
      { text: serverResponse(true, { items: [{ sessionId: 's1', updatedAt: 1, running: false, blank: false }] }) },
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r).toEqual({ ok: true, value: 's1' })
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('/api/session.list')
  })
  it('无可用会话时调用 session.create 新建', async () => {
    const { transport, calls } = fakeTransport([
      { text: serverResponse(true, { items: [] }) },
      { text: serverResponse(true, { sessionId: 'new-session' }) },
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r).toEqual({ ok: true, value: 'new-session' })
    expect(calls.map((c) => c.path)).toEqual(['/api/session.list', '/api/session.create'])
  })
  it('list 失败时透传错误', async () => {
    const { transport } = fakeTransport([
      { text: serverResponse(false, { code: 'internal', message: 'boom' }) },
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toBe('boom')
      expect(r.code).toBe('internal')
    }
  })
  it('连接被拒（ECONNREFUSED）时返回可读错误', async () => {
    const transport: DshTransport = {
      post: async () => {
        const e = new Error('connect ECONNREFUSED 127.0.0.1:3080') as Error & { code: string }
        e.code = 'ECONNREFUSED'
        throw e
      },
      get: async () => ({ status: 0, text: '' }),
    }
    const r: DshResult<string> = await resolveTargetSession(ep, transport)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('DSH 服务未运行')
    }
  })
})

describe('v2.3.1 端点形态自适应（点分 0.1.2- / 斜杠 0.1.3+）', () => {
  it('endpointFor：点分/斜杠两种形态', () => {
    expect(endpointFor('session.list', 'dot')).toBe('session.list')
    expect(endpointFor('session.list', 'slash')).toBe('session/list')
  })
  it('点分 404 → 自动切斜杠并缓存（body method 同步）', async () => {
    const { transport, calls } = fakeTransport([
      { status: 404, text: '' },
      okResponse({ items: [{ sessionId: 's1', updatedAt: 1, running: false, blank: false }] }),
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r).toEqual({ ok: true, value: 's1' })
    expect(calls.map((c) => c.path)).toEqual(['/api/session.list', '/api/session/list'])
    expect(JSON.parse(calls[1].body).method).toBe('session/list')
    // 已缓存斜杠形态：下一次直接走斜杠（无点分探测；空列表→create 也走斜杠）
    const t2 = fakeTransport([okResponse({ items: [] }), okResponse({ sessionId: 'n' })])
    const r2 = await resolveTargetSession(ep, t2.transport)
    expect(r2.ok).toBe(true)
    expect(t2.calls.map((c) => c.path)).toEqual(['/api/session/list', '/api/session/create'])
  })
  it('两种形态均 404 → 返回 HTTP 404 错误', async () => {
    const { transport } = fakeTransport([{ status: 404, text: '' }, { status: 404, text: '' }])
    const r = await resolveTargetSession(ep, transport)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('404')
  })
})

describe('v3.4.3 DSH 0.4.0-rc.1 网关 args 契约', () => {
  it('resolveTargetSession：list / create 都发送 args 包装（参数名 _request / request）', async () => {
    const { transport, calls } = fakeTransport([
      okResponse({ items: [] }),
      okResponse({ sessionId: 'new-session' }),
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r).toEqual({ ok: true, value: 'new-session' })
    expect((JSON.parse(calls[0].body) as { payload: unknown }).payload).toEqual({ args: { _request: {} } })
    expect((JSON.parse(calls[1].body) as { payload: unknown }).payload).toEqual({ args: { request: {} } })
  })
  it('gateway/internal 缺 args 时回退旧 list / create 平铺载荷', async () => {
    const argsError = {
      text: serverResponse(false, {
        code: 'gateway/internal',
        message: 'Remote payload must contain exactly one plain-object args field',
      }),
    }
    const { transport, calls } = fakeTransport([argsError, okResponse({ items: [] }), argsError, okResponse({ sessionId: 'legacy-new' })])
    const r = await resolveTargetSession(ep, transport)
    expect(r).toEqual({ ok: true, value: 'legacy-new' })
    expect(calls).toHaveLength(4)
    expect((JSON.parse(calls[1].body) as { payload: unknown }).payload).toEqual({})
    expect((JSON.parse(calls[3].body) as { payload: unknown }).payload).toEqual({})
  })
  it('非 args 类业务错误不触发回退，原样透传', async () => {
    const { transport, calls } = fakeTransport([
      { text: serverResponse(false, { code: 'gateway/internal', message: 'boom' }) },
    ])
    const r = await resolveTargetSession(ep, transport)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('boom')
    expect(calls).toHaveLength(1)
  })
})

describe('v2.3.1 会话认证（0.1.2+ /api 也要 cookie；Node 直连不受 SameSite 限制）', () => {
  const AUTH_URL = 'http://127.0.0.1:3080/?token=abc123'
  it('401 + authUrl → token 交换 Set-Cookie → 带 cookie 重试成功', async () => {
    const { transport, calls, getCalls } = fakeTransport([
      { status: 401, text: '' }, // 首次 post：缺 cookie
      {
        status: 303,
        text: '',
        setCookie: 'dsh-auth-XYZ=v1.aaa.bbb; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict',
      }, // get token 交换
      okResponse({ items: [{ sessionId: 's9', updatedAt: 1, running: false, blank: false }] }), // 重试 post
    ])
    const r = await resolveTargetSession(ep, transport, AUTH_URL)
    expect(r).toEqual({ ok: true, value: 's9' })
    expect(getCalls.map((c) => c.path)).toEqual(['/?token=abc123'])
    expect(calls[1].headers?.cookie).toBe('dsh-auth-XYZ=v1.aaa.bbb')
  })
  it('cookie 会话缓存：后续请求直接带，不再交换', async () => {
    const t1 = fakeTransport([
      { status: 401, text: '' },
      { status: 303, text: '', setCookie: 'dsh-auth-A=v1.x.y; Path=/' },
      okResponse({ items: [] }),
      okResponse({ sessionId: 'n1' }),
    ])
    const r = await resolveTargetSession(ep, t1.transport, AUTH_URL)
    expect(r.ok).toBe(true)
    const t2 = fakeTransport([okResponse({ items: [{ sessionId: 's', updatedAt: 1, running: false, blank: false }] })])
    const r2 = await resolveTargetSession(ep, t2.transport, AUTH_URL)
    expect(r2.ok).toBe(true)
    expect(t2.getCalls).toHaveLength(0) // 不再交换
    expect(t2.calls[0].headers?.cookie).toBe('dsh-auth-A=v1.x.y')
  })
  it('401 且无 authUrl → 认证专属错误文案', async () => {
    const { transport } = fakeTransport([{ status: 401, text: '' }])
    const r = await resolveTargetSession(ep, transport, '')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('会话认证')
  })
})

describe('sendTextToSession', () => {
  it('按协议构造 session.prompt 请求（mode=queue，原文直发）', async () => {
    const { transport, calls } = fakeTransport([
      { text: serverResponse(true, { accepted: true }) },
    ])
    const r = await sendTextToSession(ep, 's1', '选中的文字', transport)
    expect(r.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('/api/session.prompt')
    const body = JSON.parse(calls[0].body) as {
      type: string
      method: string
      payload: {
        args: {
          request: {
            requestId: string
            sessionId: string
            mode: string
            content: { type: string; text: string }[]
          }
        }
      }
    }
    expect(body.type).toBe('client-request')
    expect(body.method).toBe('session.prompt')
    expect(body.payload.args.request).toMatchObject({
      sessionId: 's1',
      mode: 'queue',
      content: [{ type: 'text', text: '选中的文字' }],
    })
    expect(typeof body.payload.args.request.requestId).toBe('string')
    expect(body.payload.args.request.requestId.length).toBeGreaterThan(0)
  })
  it('v3.4.3 网关要求 args 包装时：prompt 回退旧平铺载荷仍携带 requestId', async () => {
    const { transport, calls } = fakeTransport([
      {
        text: serverResponse(false, {
          code: 'gateway/internal',
          message: 'Remote payload must contain exactly one plain-object args field',
        }),
      },
      { text: serverResponse(true, { accepted: true }) },
    ])
    const r = await sendTextToSession(ep, 's1', 'x', transport)
    expect(r.ok).toBe(true)
    expect(calls).toHaveLength(2)
    const first = JSON.parse(calls[0].body) as { payload: { args: { request: { requestId: string } } } }
    const second = JSON.parse(calls[1].body) as { payload: { requestId?: string; sessionId?: string; mode?: string } }
    expect(typeof first.payload.args.request.requestId).toBe('string')
    expect(second.payload.requestId).toBe(first.payload.args.request.requestId)
    expect(second.payload.sessionId).toBe('s1')
    expect(second.payload.mode).toBe('queue')
  })
  it('业务失败（如 session-not-found）返回错误信息', async () => {
    const { transport } = fakeTransport([
      { text: serverResponse(false, { code: 'session-not-found', message: '会话不存在' }) },
    ])
    const r = await sendTextToSession(ep, 'missing', 'x', transport)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('session-not-found')
      expect(r.error).toBe('会话不存在')
    }
  })
  it('非 200 状态码映射为 HTTP 错误', async () => {
    const { transport } = fakeTransport([{ status: 415, text: 'content type must be application/json' }])
    const r = await sendTextToSession(ep, 's1', 'x', transport)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('415')
    }
  })
  it('无法解析的响应返回可读错误', async () => {
    const { transport } = fakeTransport([{ text: 'not json' }])
    const r = await sendTextToSession(ep, 's1', 'x', transport)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('无法解析')
    }
  })
})

describe('listSessions（v2.4.0：升级后预检）', () => {
  it('新形态 payload {args:{_request:{}}} 成功返回列表', async () => {
    const { transport, calls } = fakeTransport([okResponse({ items: [{ sessionId: 's1', blank: false }] })])
    const r = await listSessions(ep, '', transport)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.items).toHaveLength(1)
    expect((JSON.parse(calls[0].body) as { payload: unknown }).payload).toEqual({ args: { _request: {} } })
  })
  it('新形态失败时退回空对象 payload（旧版形态）', async () => {
    const { transport, calls } = fakeTransport([
      { status: 400, text: '' },
      okResponse({ items: [] }),
    ])
    const r = await listSessions(ep, '', transport)
    expect(r.ok).toBe(true)
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect((JSON.parse(calls[1].body) as { payload: unknown }).payload).toEqual({})
  })
  it('两种形态都失败时返回错误（不抛错）', async () => {
    const { transport } = fakeTransport([
      { status: 400, text: '' },
      { status: 401, text: 'authentication required' },
    ])
    const r = await listSessions(ep, '', transport)
    expect(r.ok).toBe(false)
  })
})

/**
 * v2.9.0：RPC 客户端首参由端口改为端点（scheme/host/port/证书）。
 * 传输实现（endpointRequest）由 service-endpoint 承担；这里锁「端点原样下传」这条契约，
 * 保证自定义 host / https 证书路径不会在中途被丢掉。
 */
describe('v2.9.0 端点作为传输首参', () => {
  it('自定义端点原样传给传输层（https + IPv6 + 证书路径）', async () => {
    const custom: ServiceEndpoint = { scheme: 'https', host: '::1', port: 8443, caCertPath: 'C:\\certs\\ca.pem' }
    const { transport, endpoints } = fakeTransport([okResponse({ items: [] }), okResponse({ sessionId: 'n' })])
    const r = await resolveTargetSession(custom, transport)
    expect(r.ok).toBe(true)
    expect(endpoints[0]).toEqual(custom)
    expect(endpoints).toHaveLength(2) // list → create 两次都带同一端点
    expect(endpoints[1]).toEqual(custom)
  })

  it('testEndpoint 由本模块 re-export（测试统一从 dsh-api 导入）', () => {
    expect(testEndpoint(3080)).toEqual({ scheme: 'http', host: '127.0.0.1', port: 3080 })
    expect(testEndpoint(8443, '::1')).toEqual({ scheme: 'http', host: '::1', port: 8443 })
  })

  it('非默认端点连接被拒 → 仍返回可读的「服务未运行」', async () => {
    const transport: DshTransport = {
      post: async () => {
        const e = new Error('connect ECONNREFUSED 192.168.1.5:3100') as Error & { code: string }
        e.code = 'ECONNREFUSED'
        throw e
      },
      get: async () => ({ status: 0, text: '' }),
    }
    const r: DshResult<string> = await resolveTargetSession({ scheme: 'http', host: '192.168.1.5', port: 3100 }, transport)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('DSH 服务未运行')
  })
})
