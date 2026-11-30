import fs from 'node:fs'

let raw = ''
for await (const chunk of process.stdin) {
  raw += chunk.toString()
  if (raw.length > 262_144) process.exit(1)
}
const input = JSON.parse(raw)
const quota: Record<string, unknown> = {}
for (const key of ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly']) {
  const bucket = input?.quota?.[key]
  if (!bucket || typeof bucket !== 'object') continue
  quota[key] = { remaining_fraction: bucket.remaining_fraction, reset_time: bucket.reset_time, disabled: bucket.disabled }
}
if (Object.keys(quota).length && process.argv[2]) {
  const destination = process.argv[2]
  const temporary = `${destination}.${process.pid}`
  fs.writeFileSync(temporary, JSON.stringify(quota), { mode: 0o600 })
  fs.renameSync(temporary, destination)
}
