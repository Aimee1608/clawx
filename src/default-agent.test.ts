import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultAgent, resolveNewSessionAgent, resolveNewSessionAgentSelection } from './config.js'
import { buildBotReplyCard, formatSeedText } from './seed-text.js'
import { startWebServer } from './web.js'
import { SessionStore } from './session-store.js'
import { TmuxSessionStore } from './tmux-session-store.js'
import type { TmuxOrchestrator, CreateOptions } from './tmux-orchestrator.js'

let directory: string
let configPath: string
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clawx-default-agent-'))
  vi.stubEnv('XDG_CONFIG_HOME', directory)
  vi.stubEnv('CLAWX_BRAND', 'clawx')
  vi.stubEnv('CLAWX_DEFAULT_AGENT', '')
  fs.mkdirSync(path.join(directory, 'clawx'))
  configPath = path.join(directory, 'clawx', 'config.json')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('default agent configuration', () => {
  it('falls back to Claude and respects configuration, environment, then explicit selection', () => {
    expect(getDefaultAgent()).toBe('claude')
    fs.writeFileSync(configPath, JSON.stringify({ defaultAgent: 'codex' }))
    expect(getDefaultAgent()).toBe('codex')
    expect(resolveNewSessionAgent(undefined)).toBe('codex')
    expect(resolveNewSessionAgent('claude')).toBe('claude')
    vi.stubEnv('CLAWX_DEFAULT_AGENT', 'claude')
    expect(getDefaultAgent()).toBe('claude')
    expect(resolveNewSessionAgent('codex')).toBe('codex')
    expect(resolveNewSessionAgent('invalid')).toBeNull()
    expect(resolveNewSessionAgent('agy')).toBe('antigravity')
    expect(resolveNewSessionAgentSelection('codex:work')).toEqual({ agentKind: 'codex', codexProfile: 'work' })
    expect(resolveNewSessionAgentSelection('codex:bad/name')).toBeNull()
    expect(resolveNewSessionAgentSelection('invalid')).toBeNull()
  })

  it('reports invalid configured defaults rather than silently choosing a backend', () => {
    fs.writeFileSync(configPath, JSON.stringify({ defaultAgent: 'invalid' }))
    expect(() => getDefaultAgent()).toThrow(/must be claude, codex or antigravity/)
  })

  it('applies configuration changes to new sessions and rejects invalid API updates', async () => {
    fs.writeFileSync(configPath, JSON.stringify({
      defaultAgent: 'codex',
      machineName: 'keep',
      agentAliases: { 'codex-work': { agent: 'codex', codexProfile: 'work' } },
    }))
    const store = new TmuxSessionStore({ persistPath: path.join(directory, 'tmux.json') })
    const create = vi.fn(async (opts: CreateOptions) => store.upsert({
      sessionId: opts.sessionId, tmuxName: opts.sessionId, cwd: opts.cwd,
      agentKind: opts.agentKind,
      ...(opts.codexProfile ? { codexProfile: opts.codexProfile } : {}),
      ...(opts.agentAlias ? { agentAlias: opts.agentAlias } : {}),
      createdAt: new Date().toISOString(),
    }))
    const orchestrator = { create } as unknown as TmuxOrchestrator
    const server = startWebServer({ port: 0, host: '127.0.0.1', sessionStore: new SessionStore(),
      claudeCwd: directory, mode: 'ws', instanceId: 'test', tmuxSessionStore: store,
      tmuxOrchestrator: orchestrator })
    await once(server, 'listening')
    const address = server.address() as { port: number }
    const request = (url: string, body?: object) => fetch(`http://127.0.0.1:${address.port}${url}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    try {
      expect((await (await request('/api/config')).json()).config.defaultAgent).toBe('codex')
      const first = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'first', withThread: false })).json()
      expect(first.entry.agentKind).toBe('codex')
      const explicit = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'explicit', agent: 'claude', withThread: false })).json()
      expect(explicit.entry.agentKind).toBe('claude')
      const profile = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'profile', agent: 'codex:work', withThread: false })).json()
      expect(profile.entry).toMatchObject({ agentKind: 'codex', codexProfile: 'work' })
      const alias = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'alias', agent: 'codex-work', withThread: false })).json()
      expect(alias.entry).toMatchObject({ agentKind: 'codex', codexProfile: 'work', agentAlias: 'codex-work' })
      expect(formatSeedText({ cwd: directory, sessionId: 'alias', agentKind: 'codex', codexProfile: 'work', agentAlias: 'codex-work', creator: 'cli' })).toContain('🤖 agent: codex-work')
      expect(formatSeedText({ cwd: directory, sessionId: 'profile', agentKind: 'codex', codexProfile: 'work', creator: 'cli' })).toContain('🤖 agent: codex:work')
      const card = buildBotReplyCard({ text: 'ok', agentKind: 'codex', codexProfile: 'work', model: 'gpt-5', cwd: directory }) as any
      expect(card.body.elements[1].content).toContain('Codex (work)')
      expect((await request('/api/config', { defaultAgent: 'claude' })).status).toBe(200)
      const next = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'next', withThread: false })).json()
      expect(next.entry.agentKind).toBe('claude')
      expect(store.get('first')?.agentKind).toBe('codex')
      expect((await request('/api/config', { defaultAgent: 'antigravity' })).status).toBe(200)
      const agy = await (await request('/api/tmux-sessions', { cwd: directory, sessionId: 'agy', withThread: false })).json()
      expect(agy.entry.agentKind).toBe('antigravity')
      for (const defaultAgent of ['invalid', '', 1, null]) {
        expect((await request('/api/config', { defaultAgent })).status).toBe(400)
      }
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({ defaultAgent: 'antigravity', machineName: 'keep' })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

it('streams startup progress before returning the created session', async () => {
  const store = new TmuxSessionStore({ persistPath: path.join(directory, 'stream.json') })
  let finishCreate!: () => void
  const gate = new Promise<void>((resolve) => { finishCreate = resolve })
  const orchestrator = { create: async (opts: CreateOptions) => {
    opts.onProgress?.('正在启动 codex，第 1/2 次')
    await gate
    return store.upsert({ sessionId: opts.sessionId, tmuxName: opts.sessionId,
      cwd: opts.cwd, agentKind: 'codex', createdAt: new Date().toISOString() })
  } } as unknown as TmuxOrchestrator
  const server = startWebServer({ port: 0, host: '127.0.0.1', sessionStore: new SessionStore(),
    claudeCwd: directory, mode: 'ws', instanceId: 'test', tmuxSessionStore: store,
    tmuxOrchestrator: orchestrator })
  await once(server, 'listening')
  try {
    const address = server.address() as { port: number }
    const response = await fetch(`http://127.0.0.1:${address.port}/api/tmux-sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: directory, sessionId: 'stream-test', agent: 'codex', withThread: false, progress: true }),
    })
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    const reader = response.body!.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    expect(first).toContain('正在启动 codex，第 1/2 次')
    expect(store.entries()).toHaveLength(0)
    finishCreate()
    let remaining = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      remaining += new TextDecoder().decode(value)
    }
    const result = remaining.trim().split('\n').map((line) => JSON.parse(line)).find((event) => event.type === 'result')
    expect(result.result).toMatchObject({ ok: true, entry: { sessionId: 'stream-test' } })
  } finally {
    finishCreate()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
