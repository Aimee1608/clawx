import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTmuxOrchestrator } from './tmux-orchestrator.js'
import { TmuxSessionStore } from './tmux-session-store.js'

let tmpFile: string
beforeEach(() => {
  vi.useFakeTimers()
  tmpFile = path.join(os.tmpdir(), `clawx-test-orch-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  try {
    fs.rmSync(tmpFile, { force: true })
  } catch {
    /* ignore */
  }
})

/** `aliveByAttempt[i]` = 第 i 次 spawn 之后 hasSession 的返回值。 */
function fakeMgr(aliveByAttempt: boolean[]) {
  let attempt = -1
  const calls = { newSession: 0, killSession: 0 }
  const mgr = {
    async newSession() {
      attempt++
      calls.newSession++
    },
    async hasSession() {
      return aliveByAttempt[attempt] ?? false
    },
    async killSession() {
      calls.killSession++
    },
    async sendKeys() {},
    async sendKey() {},
    async capturePane() {
      return '› Ask Codex to do anything\n GPT-6-Astra high · /tmp'
    },
    async listSessions() {
      return []
    },
    async setSessionOption() {},
    async renameWindow() {},
  }
  return { mgr: mgr as any, calls }
}

function makeOrch(aliveByAttempt: boolean[]) {
  const store = new TmuxSessionStore({ persistPath: tmpFile })
  const { mgr, calls } = fakeMgr(aliveByAttempt)
  // codex: create() 跳过 claude 专属的 acceptStartupDialogs 30s 轮询
  const orch = createTmuxOrchestrator({ store, mgr })
  return { orch, store, calls, mgr }
}

const createCodex = (orch: any) =>
  orch.create({ sessionId: 'sid-1', cwd: '/tmp', agentKind: 'codex' })

describe('create() 存活校验', () => {
  it('uses the configured default when the Feishu caller omits agentKind', async () => {
    vi.stubEnv('CLAWX_DEFAULT_AGENT', 'codex')
    const { orch } = makeOrch([true])
    const pending = orch.create({ sessionId: 'sid-1', cwd: '/tmp' })
    await vi.advanceTimersByTimeAsync(12_000)
    expect((await pending).agentKind).toBe('codex')
  })

  it('进程稳住时一次就成功,不重试', async () => {
    const { orch, store, calls } = makeOrch([true])
    const p = createCodex(orch)
    await vi.advanceTimersByTimeAsync(12_000)
    const entry = await p
    expect(entry.sessionId).toBe('sid-1')
    expect(calls.newSession).toBe(1)
    expect(store.get('sid-1')).toBeTruthy()
  })

  it('启动即退出时自动重试一次,第二次活下来即成功', async () => {
    const { orch, store, calls } = makeOrch([false, true])
    const p = createCodex(orch)
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(p).resolves.toBeTruthy()
    expect(calls.newSession).toBe(2)
    expect(calls.killSession).toBeGreaterThanOrEqual(1)
    expect(store.get('sid-1')).toBeTruthy()
  })

  it('releases a ready interface after two stable seconds without a fixed ten-second wait', async () => {
    const { orch } = makeOrch([true])
    let ready = false
    const pending = createCodex(orch).then((entry: unknown) => { ready = true; return entry })
    await vi.advanceTimersByTimeAsync(2000)
    expect(ready).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ready).toBe(true)
    await pending
  })

  it.each(['GPT-6.1 Terra high', 'GPT-6.1 Sol default', 'GPT-6-Astra high'])(
    'recognizes the ready footer for %s without retrying',
    async (footer) => {
      const { orch, mgr, calls } = makeOrch([true])
      mgr.capturePane = async () => `>_ OpenAI Codex (v0.162.1)\n› Ask Codex to do anything\n  ${footer} · /tmp  ⚠ 2 warnings · f2 to view`
      let ready = false
      const pending = createCodex(orch).then((entry: unknown) => { ready = true; return entry })
      await vi.advanceTimersByTimeAsync(3000)
      expect(ready).toBe(true)
      expect(calls.newSession).toBe(1)
      await pending
    },
  )

  it('catches a process that dies after the old two-second check', async () => {
    const { orch, store, calls, mgr } = makeOrch([true, true])
    const started = Date.now()
    mgr.hasSession = async () => calls.newSession > 1 || Date.now() - started < 5500
    mgr.capturePane = async () => calls.newSession > 1 ? '› Ask Codex\nGPT-6-Astra high · /tmp' : '› Ask Codex'
    const pending = createCodex(orch)
    await vi.advanceTimersByTimeAsync(20_000)
    expect((await pending).sessionId).toBe('sid-1')
    expect(calls.newSession).toBe(2)
    expect(store.get('sid-1')).toBeDefined()
  })

  it('does not call a loading banner ready and keeps diagnostics after the last failure', async () => {
    const { orch, store, calls, mgr } = makeOrch([true, true])
    mgr.capturePane = async () => '› Ask Codex to do anything'
    const messages: string[] = []
    const pending = orch.create({ sessionId: 'sid-1', cwd: '/tmp', agentKind: 'codex', onProgress: (message) => messages.push(message) }).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(130_000)
    expect(messages.some((m) => m.includes('第 1/2 次'))).toBe(true)
    expect(messages.some((m) => m.includes('第 2/2 次'))).toBe(true)
    expect(messages.some((m) => m.includes('已等待 5 秒'))).toBe(true)
    expect((await pending).message).toMatch(/60 秒内未就绪/)
    expect(calls.newSession).toBe(2)
    expect(calls.killSession).toBe(1)
    expect(store.get('sid-1')).toBeUndefined()
  })

  it('两次都启动即退出时抛错,且不留下 store 记录', async () => {
    const { orch, store, calls } = makeOrch([false, false])
    const p = createCodex(orch).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    const err = await p
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/启动即退出/)
    expect(calls.newSession).toBe(2)
    // 关键回归:失败必须清干净,否则用户拿到一个"建好了"的空壳会话
    expect(store.get('sid-1')).toBeUndefined()
  })
})

describe('投递确认 watchdog', () => {
  function makeSendOrch(opts: { onSendKeys?: (orch: any) => void } = {}) {
    const store = new TmuxSessionStore({ persistPath: tmpFile })
    const warned: Array<{ sessionId: string; text: string }> = []
    let orch: any
    const mgr = {
      async newSession() {},
      async hasSession() {
        return true
      },
      async killSession() {},
      async sendKeys() {
        opts.onSendKeys?.(orch)
      },
      async sendKey() {},
      async capturePane() {
        return '❯ \n  ⏵⏵ bypass permissions on'
      },
      async listSessions() {
        return []
      },
      async setSessionOption() {},
      async renameWindow() {},
    }
    orch = createTmuxOrchestrator({
      store,
      mgr: mgr as any,
      deliveryConfirmMs: 1000,
      onDeliveryUnconfirmed: (info) => warned.push({ sessionId: info.sessionId, text: info.text }),
    })
    store.upsert({
      sessionId: 'sid-1',
      tmuxName: 'clawx-sid-1',
      cwd: '/tmp',
      agentKind: 'claude',
      createdAt: new Date().toISOString(),
    } as any)
    return { orch, warned, mgr, store }
  }

  it('turn-done 兜底:turn-start 丢了也不该警告已被回复的消息', async () => {
    const { orch, warned } = makeSendOrch()
    await orch.send('sid-1', 'hi', 'lark')
    // turn-start 从未到达(hook 丢了),但这一轮正常跑完
    orch.confirmDelivered('sid-1')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warned).toEqual([])
  })

  it('turn-start 在 sendKeys 期间到达也能取消(arm 早于 send 的竞态)', async () => {
    const { orch, warned } = makeSendOrch({
      onSendKeys: (o) => o.confirmTurnStarted('sid-1'),
    })
    await orch.send('sid-1', 'hi', 'lark')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warned).toEqual([])
  })

  it('真的没人认领时仍然警告', async () => {
    const { orch, warned } = makeSendOrch()
    await orch.send('sid-1', 'hi', 'lark')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warned).toHaveLength(1)
    expect(warned[0]!.text).toBe('hi')
  })

  it.each(['esc to cancel', 'Press up to edit queued messages'])('agy 排队不会被补 Enter 或误报失败：%s', async (footer) => {
    const { orch, warned, mgr, store } = makeSendOrch()
    store.upsert({ ...store.get('sid-1')!, agentKind: 'antigravity' })
    mgr.capturePane = async () => `▸ 继续处理图片\n>\n${footer}  accept-edits · Gemini 4 Neon · high`
    const sendKeys = vi.spyOn(mgr, 'sendKeys')
    await orch.send('sid-1', '继续处理图片', 'lark')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sendKeys).toHaveBeenCalledTimes(1)
    expect(warned).toEqual([])
    expect(await orch.peekReplState('sid-1')).toBe('generating')
    orch.confirmTurnStarted('sid-1')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warned).toEqual([])
  })

  it('agy 回到空闲后，仍未提交的输入会重试并告警', async () => {
    const { orch, warned, mgr, store } = makeSendOrch()
    store.upsert({ ...store.get('sid-1')!, agentKind: 'antigravity' })
    mgr.capturePane = async () => '>\nesc to cancel  accept-edits · Gemini 4 Neon · high'
    await orch.send('sid-1', 'hi', 'lark')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warned).toEqual([])
    mgr.capturePane = async () => '> hi\n? for shortcuts  accept-edits · Gemini 4 Neon · high'
    await vi.advanceTimersByTimeAsync(2000)
    expect(warned).toHaveLength(1)
  })
})

describe('发送不带 Ctrl-U(clearFirst 已停用)', () => {
  function makeMgr() {
    const calls: Array<{ text: string; clearFirst?: boolean; pressEnter?: boolean }> = []
    const mgr = {
      async newSession() {},
      async hasSession() {
        return true
      },
      async killSession() {},
      async sendKeys(o: any) {
        calls.push({ text: o.text, clearFirst: o.clearFirst, pressEnter: o.pressEnter })
      },
      async sendKey() {},
      async capturePane() {
        return '❯ '
      },
      async listSessions() {
        return []
      },
      async setSessionOption() {},
      async renameWindow() {},
    }
    const store = new TmuxSessionStore({ persistPath: tmpFile })
    store.upsert({
      sessionId: 'sid-1',
      tmuxName: 'clawx-sid-1',
      cwd: '/tmp',
      agentKind: 'claude',
      createdAt: new Date().toISOString(),
    } as any)
    const orch = createTmuxOrchestrator({ store, mgr: mgr as any, deliveryConfirmMs: 1000 })
    return { orch, calls }
  }

  // clearFirst 已停用(见 tmux-mgr.ts 注释):撞限额的会话上出现过一次
  // 消息被吞,无法复现也无法排除是它引起的。这两条锁定"当前不发 C-u"。
  it('send 真实文本时不发 C-u', async () => {
    const { orch, calls } = makeMgr()
    await orch.send('sid-1', 'hello', 'lark')
    expect(calls[0]).toMatchObject({ text: 'hello', pressEnter: true })
    expect(calls[0]!.clearFirst).toBeFalsy()
  })

  it('/model 同样不发 C-u', async () => {
    const { orch, calls } = makeMgr()
    await orch.switchModel('sid-1', 'opus')
    const modelCall = calls.find((c) => c.text.startsWith('/model'))
    expect(modelCall!.clearFirst).toBeFalsy()
  })

  it('watchdog 补 Enter 时绝不清 — 它要提交的正是那份残留', async () => {
    const { orch, calls } = makeMgr()
    await orch.send('sid-1', 'hello', 'lark')
    await vi.advanceTimersByTimeAsync(1_500)
    const nudge = calls.find((c) => c.text === '' && c.pressEnter)
    expect(nudge).toBeTruthy()
    expect(nudge!.clearFirst).toBeFalsy()
  })
})

describe('codexProfile 启动与续接', () => {
  it('launches codex with -p profile and preserves codexProfile and agentAlias on resume', async () => {
    const cmds: string[] = []
    let alive = true
    const mgr = {
      async newSession(o: { cmd: string }) {
        cmds.push(o.cmd)
        alive = true
      },
      async hasSession() {
        return alive
      },
      async killSession() {
        alive = false
      },
      async sendKeys() {},
      async sendKey() {},
      async capturePane() {
        return '› Ask Codex to do anything\n  custom-model-2.1 high · /tmp'
      },
      async listSessions() {
        return []
      },
      async setSessionOption() {},
      async renameWindow() {},
    }
    const store = new TmuxSessionStore({ persistPath: tmpFile })
    const orch = createTmuxOrchestrator({ store, mgr: mgr as any, codexCmd: 'codex' })

    const createPromise = orch.create({
      sessionId: 'sid-profile',
      cwd: '/tmp',
      agentKind: 'codex',
      codexProfile: 'work',
      agentAlias: 'codex-work',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const entry = await createPromise
    expect(entry.codexProfile).toBe('work')
    expect(entry.agentAlias).toBe('codex-work')
    expect(cmds[0]).toContain("exec 'codex' -p 'work' -c check_for_update_on_startup=false --cd '/tmp'")

    store.patch('sid-profile', { agentSessionId: '01a25951-0000-0000-0000-000000000001' })
    alive = false
    const resumePromise = orch.create({
      sessionId: 'sid-profile',
      cwd: '/tmp',
      agentKind: 'codex',
      resumeUuid: '01a25951-0000-0000-0000-000000000001',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const resumed = await resumePromise
    expect(resumed.codexProfile).toBe('work')
    expect(resumed.agentAlias).toBe('codex-work')
    expect(cmds[1]).toContain("exec 'codex' -p 'work' -c check_for_update_on_startup=false resume '01a25951-0000-0000-0000-000000000001'")
  })
})
