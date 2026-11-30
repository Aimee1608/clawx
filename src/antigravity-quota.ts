import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createTmuxMgr } from './tmux-mgr.js'
import { log } from './logger.js'

interface QuotaBucket {
  remaining_fraction?: number
  reset_time?: string
  disabled?: boolean
}

export type AntigravityQuota = Record<string, QuotaBucket>

function remaining(bucket: QuotaBucket | undefined, now: number): string {
  if (bucket?.disabled) return '不可用'
  const reset = Date.parse(bucket?.reset_time ?? '')
  if (reset > 0 && reset <= now) return '待刷新'
  const fraction = bucket?.remaining_fraction
  return typeof fraction === 'number' && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
    ? `${Number((fraction * 100).toFixed(2))}%` : '未知'
}

function resetIn(bucket: QuotaBucket | undefined, now: number): string {
  const reset = Date.parse(bucket?.reset_time ?? '')
  if (!Number.isFinite(reset) || reset <= 0 || bucket?.disabled) return ''
  if (reset <= now) return '（重置时间待刷新）'
  const minutes = Math.ceil((reset - now) / 60_000)
  const hours = Math.floor(minutes / 60)
  return `（${hours ? `${hours}小时${minutes % 60}分` : `${minutes}分钟`}后重置）`
}

function resetAt(bucket: QuotaBucket | undefined, now: number): string {
  const reset = Date.parse(bucket?.reset_time ?? '')
  if (!Number.isFinite(reset) || reset <= 0 || bucket?.disabled) return ''
  if (reset <= now) return '（重置时间待刷新）'
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(reset)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `（${values.month}月${values.day}日 ${values.hour}:${values.minute} 北京时间重置）`
}

export function formatAntigravityQuota(quota: AntigravityQuota, model?: string, now = Date.now()): string {
  const group = /^(claude|gpt)/i.test(model ?? '') ? '3p' : /^gemini/i.test(model ?? '') ? 'gemini' : undefined
  if (!group) return '额度暂不可用'
  const fiveHour = quota[`${group}-5h`]
  const weekly = quota[`${group}-weekly`]
  if (!fiveHour && !weekly) return '额度暂不可用'
  return `剩余额度：5h ${remaining(fiveHour, now)}${resetIn(fiveHour, now)} / 周${remaining(weekly, now)}${resetAt(weekly, now)}`
}

const shQ = (value: string) => `'${value.replace(/'/g, "'\\''")}'`

export async function queryAntigravityQuota(command = 'agy'): Promise<AntigravityQuota> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'xclaw-agy-quota-'))
  const snapshot = path.join(directory, 'quota.json')
  const name = `xclaw-quota-${randomUUID()}`
  const mgr = createTmuxMgr()
  const collector = fileURLToPath(new URL('./antigravity-quota-status.js', import.meta.url))
  const settings = JSON.stringify({ statusLine: { type: 'command', command: `${shQ(process.execPath)} ${shQ(collector)} ${shQ(snapshot)}` } })
  try {
    await mgr.newSession({ name, cwd: directory,
      cmd: `unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY grpc_proxy GRPC_PROXY; exec ${shQ(command)} --settings ${shQ(settings)}` })
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      try {
        const quota = JSON.parse(await fs.readFile(snapshot, 'utf8')) as AntigravityQuota
        if (quota && typeof quota === 'object' && ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly'].some((key) => quota[key])) return quota
      } catch {}
      await delay(150)
    }
    throw new Error('Antigravity quota lookup timed out')
  } finally {
    await mgr.killSession(name).catch(() => {})
    await fs.rm(directory, { recursive: true, force: true })
  }
}

export function createAntigravityQuotaClient(options: {
  command?: string
  query?: () => Promise<AntigravityQuota>
  now?: () => number
} = {}): { signature(model?: string): Promise<string> } {
  const now = options.now ?? Date.now
  const query = options.query ?? (() => queryAntigravityQuota(options.command))
  let cached: AntigravityQuota | undefined
  let expiresAt = 0
  let pending: Promise<void> | undefined
  return {
    async signature(model) {
      if (now() >= expiresAt) {
        pending ??= query().then((quota) => {
          cached = quota
          const resets = Object.values(quota).map((bucket) => Date.parse(bucket?.reset_time ?? '')).filter((reset) => reset > now())
          expiresAt = Math.min(now() + 30_000, ...resets)
        }).catch(() => {
          cached = undefined
          expiresAt = now() + 15_000
          log.warn('Antigravity quota lookup unavailable')
        }).finally(() => { pending = undefined })
        await pending
      }
      return cached ? formatAntigravityQuota(cached, model, now()) : '额度暂不可用'
    },
  }
}
