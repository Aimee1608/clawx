export type AgentKind = 'claude' | 'codex' | 'antigravity'

export interface AgentSelection {
  agentKind: AgentKind
  codexProfile?: string
  agentAlias?: string
}

const CODEX_PROFILE_RE = /^[A-Za-z0-9_-]{1,64}$/

export function normalizeAgentKind(v: unknown): AgentKind | null {
  if (v === undefined || v === null || v === '') return 'claude'
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  if (!s || s === 'claude') return 'claude'
  if (s === 'codex') return 'codex'
  if (s === 'antigravity' || s === 'agy') return 'antigravity'
  return null
}

export function normalizeCodexProfile(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return CODEX_PROFILE_RE.test(s) ? s : undefined
}

export function parseAgentSelection(v: unknown): AgentSelection | null {
  if (v === undefined || v === null || v === '') return { agentKind: 'claude' }
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('codex:')) {
    const profile = normalizeCodexProfile(trimmed.slice('codex:'.length))
    return profile ? { agentKind: 'codex', codexProfile: profile } : null
  }
  const agentKind = normalizeAgentKind(lower)
  return agentKind ? { agentKind } : null
}

export function formatAgentSpec(kind: AgentKind | undefined, codexProfile?: string, agentAlias?: string): string {
  if (agentAlias?.trim()) return agentAlias.trim()
  const k = kind ?? 'claude'
  if (k === 'codex' && codexProfile?.trim()) return `codex:${codexProfile.trim()}`
  return k
}

export function agentDisplayName(kind: AgentKind | undefined, codexProfile?: string): string {
  if (kind === 'antigravity') return 'Antigravity'
  if (kind === 'codex') return codexProfile?.trim() ? `Codex (${codexProfile.trim()})` : 'Codex'
  return 'Claude'
}

export function agentIdLabel(kind: AgentKind | undefined): string {
  return kind ?? 'claude'
}

/** Valid `claude --effort` values (adaptive-reasoning depth), shallow →
 * deep. `ultracode` needs Claude Code v2.1.203+. Claude-only — codex has
 * its own reasoning knobs and ignores this. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export function isValidEffort(v: unknown): v is EffortLevel {
  return typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v)
}
