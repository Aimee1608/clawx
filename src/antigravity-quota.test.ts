import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createAntigravityQuotaClient, formatAntigravityQuota } from './antigravity-quota.js'
import { buildBotReplyCard } from './seed-text.js'

const now = Date.parse('2026-11-30T09:30:00Z')
const quota = {
  'gemini-5h': { remaining_fraction: 0.72825485, reset_time: '2026-11-30T13:03:29Z' },
  'gemini-weekly': { remaining_fraction: 0.14143193, reset_time: '2026-12-03T07:01:01Z' },
  '3p-5h': { remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
  '3p-weekly': { remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
}

describe('Antigravity quota signatures', () => {
  it('将官方额度比例和重置时间写入最终回复签名', () => {
    const signature = formatAntigravityQuota(quota, 'gemini-4-neon-high', now)
    expect(signature).toBe('剩余额度：5h 72.83%（3小时34分后重置） / 周14.14%（12月3日 15:01 北京时间重置）')
    const card = buildBotReplyCard({ text: '处理完成', agentKind: 'antigravity', model: 'gemini-4-neon-high', quotaSummary: signature }) as any
    expect(card.body.elements[0].content).toBe('处理完成')
    expect(card.body.elements.at(-1).content).toContain(`Antigravity · gemini-4-neon-high\n${signature}`)
    const intermediate = buildBotReplyCard({ text: '处理中', agentKind: 'antigravity', quotaSummary: signature, intermediate: true }) as any
    expect(JSON.stringify(intermediate)).not.toContain('剩余额度')
  })

  it.each(['claude-sonnet-5-5-high', 'gpt-oss-120b-medium'])('为 %s 选择独立的第三方额度池', (model) => {
    expect(formatAntigravityQuota(quota, model, now)).toBe('剩余额度：5h 100% / 周100%')
  })

  it('不会把缺失、异常或已过期的额度显示成正常余量', () => {
    expect(formatAntigravityQuota({}, 'gemini-4-neon-high', now)).toBe('额度暂不可用')
    expect(formatAntigravityQuota(quota, undefined, now)).toBe('额度暂不可用')
    expect(formatAntigravityQuota({ 'gemini-5h': { remaining_fraction: 1.1 }, 'gemini-weekly': { disabled: true } }, 'gemini', now))
      .toBe('剩余额度：5h 未知 / 周不可用')
    expect(formatAntigravityQuota(quota, 'gemini', Date.parse('2026-11-30T14:00:00Z')))
      .toBe('剩余额度：5h 待刷新（重置时间待刷新） / 周14.14%（12月3日 15:01 北京时间重置）')
    expect(formatAntigravityQuota({ 'gemini-5h': { remaining_fraction: 0 } }, 'gemini', now))
      .toBe('剩余额度：5h 0% / 周未知')
  })

  it('并发回复共用一次查询，缓存到期后更新', async () => {
    let clock = now
    const query = vi.fn().mockResolvedValue(quota)
    const client = createAntigravityQuotaClient({ query, now: () => clock })
    const replies = await Promise.all([client.signature('gemini'), client.signature('claude')])
    expect(replies[0]).toContain('72.83%')
    expect(replies[1]).toContain('100%')
    expect(query).toHaveBeenCalledTimes(1)
    clock += 29_000
    await client.signature('gemini')
    expect(query).toHaveBeenCalledTimes(1)
    clock += 1000
    query.mockResolvedValue({ 'gemini-5h': { remaining_fraction: 0.5 } })
    expect(await client.signature('gemini')).toContain('5h 50%')
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('额度重置早于缓存到期时立即重查', async () => {
    let clock = now
    const query = vi.fn().mockResolvedValue({ 'gemini-5h': { remaining_fraction: 0, reset_time: new Date(now + 1000).toISOString() } })
    const client = createAntigravityQuotaClient({ query, now: () => clock })
    await client.signature('gemini')
    clock += 1000
    query.mockResolvedValue(quota)
    expect(await client.signature('gemini')).toContain('72.83%')
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('查询失败不阻断回复，不继续展示旧余量，退避后可恢复', async () => {
    let clock = now
    const query = vi.fn().mockResolvedValueOnce(quota).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(quota)
    const client = createAntigravityQuotaClient({ query, now: () => clock })
    await client.signature('gemini')
    clock += 30_000
    expect(await client.signature('gemini')).toBe('额度暂不可用')
    const card = buildBotReplyCard({ text: '原始回复', agentKind: 'antigravity', quotaSummary: await client.signature('gemini') }) as any
    expect(card.body.elements[0].content).toBe('原始回复')
    expect(query).toHaveBeenCalledTimes(2)
    clock += 15_000
    expect(await client.signature('gemini')).toContain('72.83%')
  })

  it('状态栏采集只保存额度字段，文件仅当前用户可读写', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-quota-test-'))
    try {
      const snapshot = path.join(directory, 'quota snapshot.json')
      const collector = fileURLToPath(new URL('./antigravity-quota-status.ts', import.meta.url))
      execFileSync(process.execPath, ['--import', 'tsx', collector, snapshot], { input: JSON.stringify({
        email: 'private@example.com', cwd: '/private', quota: { ...quota, private: { token: 'secret' } },
      }) })
      expect(JSON.parse(fs.readFileSync(snapshot, 'utf8'))).toEqual(quota)
      expect(fs.statSync(snapshot).mode & 0o777).toBe(0o600)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
