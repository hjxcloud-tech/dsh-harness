import { describe, expect, it, vi } from 'vitest'
import {
  discoverDshListenerPorts,
  parseExternalLaunchUrl,
  parseLsofListeners,
  parseSsListeners,
} from '../src/external-dsh'

describe('parseExternalLaunchUrl（v3.4.0）', () => {
  it('解析 http 启动链接并取出 scheme/host/port/token', () => {
    expect(parseExternalLaunchUrl('http://127.0.0.1:3080/?token=abc123')).toEqual({
      scheme: 'http',
      host: '127.0.0.1',
      port: 3080,
      token: 'abc123',
    })
  })
  it('https 缺省端口取 443；无 token/非 http 协议返回 null', () => {
    expect(parseExternalLaunchUrl('https://localhost/?token=t')).toMatchObject({ scheme: 'https', port: 443 })
    expect(parseExternalLaunchUrl('http://127.0.0.1:3080/')).toBeNull()
    expect(parseExternalLaunchUrl('ftp://127.0.0.1/?token=t')).toBeNull()
    expect(parseExternalLaunchUrl('   ')).toBeNull()
    expect(parseExternalLaunchUrl('not a url')).toBeNull()
  })
})

describe('本机监听表解析（v3.4.0）', () => {
  it('ss -ltnp：只返回带 pid 的 LISTEN 端口，支持 IPv6 多 pid', () => {
    const text = [
      'State Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'LISTEN 0 4096 127.0.0.1:3080 0.0.0.0:* users:(("node",pid=1234,fd=20))',
      'LISTEN 0 4096 [::1]:4444 [::]:* users:(("node",pid=5678,fd=21))',
      'ESTAB 0 0 127.0.0.1:50000 1.2.3.4:443 users:(("node",pid=999,fd=1))',
    ].join('\n')
    expect(parseSsListeners(text)).toEqual([
      { port: 3080, pid: 1234 },
      { port: 4444, pid: 5678 },
    ])
  })

  it('lsof：读取 TCP 后的本地地址与 pid；非 LISTEN 行忽略', () => {
    const text = [
      'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME',
      'node 1234 me 20u IPv4 0x1 0t0 TCP 127.0.0.1:3080 (LISTEN)',
      'node 5678 me 21u IPv6 0x2 0t0 TCP [::1]:4444 (LISTEN)',
      'node 9999 me 22u IPv4 0x3 0t0 TCP 127.0.0.1:50000->1.2.3.4:443 (ESTABLISHED)',
    ].join('\n')
    expect(parseLsofListeners(text)).toEqual([
      { port: 3080, pid: 1234 },
      { port: 4444, pid: 5678 },
    ])
  })
})

describe('discoverDshListenerPorts（v3.4.0）', () => {
  const netstat = [
    '  TCP    127.0.0.1:3080         0.0.0.0:0              LISTENING       111',
    '  TCP    127.0.0.1:4444         0.0.0.0:0              LISTENING       222',
    '  TCP    127.0.0.1:9999         0.0.0.0:0              LISTENING       333',
  ].join('\r\n')

  it('Windows：仅保留 DSH 白名单 PID 持有且去重排序的端口', async () => {
    const run = vi.fn(async () => netstat)
    const ports = await discoverDshListenerPorts({
      platform: 'win32',
      listProcesses: async () => [
        { pid: 111, name: 'node', command: 'node .../dsh web' },
        { pid: 222, name: 'node', command: 'node .../dsh web' },
      ],
      run,
    })
    expect(ports).toEqual([3080, 4444])
    expect(run).toHaveBeenCalledWith('netstat', ['-ano'], 10000)
  })

  it('没有 DSH 进程时不查监听表；Linux 走 ss 解析', async () => {
    const run = vi.fn(async () => '')
    expect(await discoverDshListenerPorts({ platform: 'linux', listProcesses: async () => [], run })).toEqual([])
    expect(run).not.toHaveBeenCalled()
    const ss = 'LISTEN 0 4096 127.0.0.1:3080 0.0.0.0:* users:(("node",pid=111,fd=20))'
    expect(
      await discoverDshListenerPorts({
        platform: 'linux',
        listProcesses: async () => [{ pid: 111, name: 'node', command: 'node .../dsh web' }],
        run: async () => ss,
      }),
    ).toEqual([3080])
  })
})
