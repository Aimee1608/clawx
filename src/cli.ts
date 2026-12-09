#!/usr/bin/env node
/**
 * `clawx` CLI entry.
 *
 * Subcommands:
 *   xclaw start             Hub mode (poll agent-platform short-connection webhook)
 *   xclaw start --ws        WSClient long-connection directly to Feishu
 *   xclaw daemon start      Run as pm2-managed background process
 *   xclaw daemon stop       Stop + remove the pm2-managed process
 *   xclaw daemon status     Show pm2 status for clawx
 *   xclaw daemon logs       Tail pm2 logs (Ctrl-C to exit)
 *   xclaw web               Open the web UI in the default browser
 *   clawx mcp-server        Start the clawx-manager MCP server on stdio
 *                             (consumed by the bot's claude subprocess via --mcp-config)
 *   xclaw install-skill     Copy the clawx-manager skill to ~/.claude/skills/
 *   clawx uninstall-skill   Remove the installed clawx-manager skill
 *   xclaw doctor            Run environment diagnostics (claude CLI, HUB reachability, token)
 *   xclaw version           Print version
 *   xclaw help              Print usage
 *
 * CLI flags (override env + config file):
 *   --cwd <path>              Override CLAUDE_CWD
 *   --lark-app-id <id>        Override LARK_APP_ID
 *   --lark-app-secret <sec>   Override LARK_APP_SECRET
 *   -h, --help                Print usage
 *   -v, --version             Print version
 */
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { ensureProxyEnv } from './proxy-env.js'
import { resolveNewSessionAgentSelection } from './config.js'
import { isValidEffort, EFFORT_LEVELS } from './agent-backend.js'

export interface CliOverrides {
  claudeCwd?: string
  larkAppId?: string
  larkAppSecret?: string
}

function readOwnVersion(): string {
  try {
    // Resolve package.json relative to the compiled cli.js in dist/.
    const here = path.dirname(fileURLToPath(import.meta.url))
    const candidates = [
      path.resolve(here, '../package.json'), // dist/cli.js → ../package.json (npm install layout)
      path.resolve(here, '../../package.json'), // src/cli.ts under tsx watch
    ]
    for (const c of candidates) {
      try {
        const pkg = JSON.parse(readFileSync(c, 'utf8')) as { version?: string }
        if (pkg.version) return pkg.version
      } catch {
        /* try next */
      }
    }
  } catch {
    /* ignore */
  }
  return 'unknown'
}

function printUsage(): void {
  process.stdout.write(
    [
      'clawx — persistent Claude Code sessions over terminal / Lark / web.',
      '  · solo — single agent (tmux session)   · room — multi-agent (Agent Teams + Lark)',
      '',
      'Usage:',
      '  xclaw init                          First-run interactive setup',
      '                                          (Lark app, chat_id, workspace…)',
      '  xclaw start [flags...]              Run in foreground (default)',
      '  xclaw daemon start [flags]          Run as pm2-managed background process',
      '  xclaw daemon stop                   Stop + remove pm2 process',
      '  xclaw daemon status                 Show pm2 status',
      '  xclaw daemon logs                   Tail pm2 logs',
      '  xclaw tmux [cwd]                    Create a tmux+claude session via the',
      '                                          local daemon, then attach this terminal',
      '                                          to it (third entry point alongside the',
      '                                          Lark /new-tmux command and the web tab).',
      '  xclaw tmux --resume <uuid> [cwd]    Same, but spawn `claude --resume <uuid>`',
      '                                          so a prior conversation continues. cwd is',
      '                                          auto-detected from the jsonl when omitted.',
      '  xclaw tmux [cwd] --label "..."      Set the Lark thread title for this session.',
      '                                          Strongly recommended when you keep many',
      '                                          long-lived sessions in the same group.',
      '  xclaw tmux [cwd] --group <name>     Create the thread in a named group',
      '                                          (config tmuxThreadChats); omit for default.',
      '  xclaw tmux --agent codex [cwd]      Create a tmux+Codex session. Omit',
      '                                          --agent to use config defaultAgent (fallback: Claude).',
      '  xclaw solo [cwd] --effort <level>   Set claude reasoning depth for this',
      '                                          session: low|medium|high|xhigh|max|ultracode',
      '                                          (claude only; codex ignores it).',
      '  xclaw tmux ls                       List sessions (● alive / ✗ dead).',
      '  xclaw tmux kill <sid>               Kill a session + drop its store record.',
      '  xclaw tmux prune                    Remove all dead (zombie) session records.',
      '  xclaw solo [...]                    Alias for `xclaw tmux` (single-agent).',
      '  xclaw kill <id>                     Kill any session OR room by id (solo + room).',
      '  xclaw room [cwd] --template <name>  Multi-agent room (Agent Teams + Lark topic).',
      '  xclaw room ls|revive|kill|templates Manage rooms (templates = list templates).',
      '  xclaw install-tmux-hook             Register the Stop hook in',
      '                                          ~/.claude/settings.json',
      '  xclaw solo --agent antigravity [cwd] Start an Antigravity (agy) session.',
      '  xclaw solo --agent codex:<profile> [cwd] Start Codex with a named profile (or agentAliases entry).',
      '  xclaw install-antigravity-hook     Register Antigravity callbacks.',
      '  xclaw install-codex-hook            Register Codex hooks in ~/.codex/hooks.json',
      '  xclaw web                           Open web UI in browser',
      '  xclaw doctor                        Run environment diagnostics',
      '  xclaw version',
      '  xclaw help',
      '',
      'Flags:',
      '  --cwd <path>             Override CLAUDE_CWD env',
      '  --lark-app-id <id>       Override LARK_APP_ID env',
      '  --lark-app-secret <s>    Override LARK_APP_SECRET env',
      '  -h, --help               Print this help',
      '  -v, --version            Print version',
      '',
      'Config resolution (priority high → low):',
      '  1. CLI flags',
      '  2. Process env (including .env in CWD if present)',
      '  3. ~/.config/clawx/config.json',
      '  4. Built-in defaults',
      '',
    ].join('\n'),
  )
}

async function main(): Promise<void> {
  const rawCmd = process.argv[2]
  // Must run before any module that may reach api.anthropic.com — pins
  // every downstream subprocess (claude CLI, claude-agent-sdk query)
  // to mihomo regardless of the launching shell's env.
  if (rawCmd !== 'codex-hook' && rawCmd !== 'antigravity-hook') ensureProxyEnv()

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: false,
    options: {
      ws: { type: 'boolean' }, // accepted for backwards-compat, ignored
      cwd: { type: 'string' },
      'lark-app-id': { type: 'string' },
      'lark-app-secret': { type: 'string' },
      resume: { type: 'string' }, // xclaw tmux --resume <claudeUuid>
      label: { type: 'string' }, // xclaw tmux --label "标题"
      group: { type: 'string' }, // xclaw tmux --group <name> → topic group
      agent: { type: 'string' }, // xclaw tmux --agent <claude|codex>
      effort: { type: 'string' }, // xclaw solo --effort <low|…|ultracode> (claude only)
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })

  if (values.help) {
    printUsage()
    return
  }
  if (values.version) {
    process.stdout.write(`${readOwnVersion()}\n`)
    return
  }

  const cmd = positionals[0] ?? 'help'

  const overrides: CliOverrides = {
    claudeCwd: typeof values.cwd === 'string' ? values.cwd : undefined,
    larkAppId: typeof values['lark-app-id'] === 'string' ? values['lark-app-id'] : undefined,
    larkAppSecret:
      typeof values['lark-app-secret'] === 'string' ? values['lark-app-secret'] : undefined,
  }

  switch (cmd) {
    case 'start': {
      // Hub mode was removed in the tmux-only refactor (see
      // commit history). All invocations now go through WS mode.
      // `--ws` is accepted but ignored for backwards-compat.
      const mod = await import('./ws-main.js')
      await mod.runWs(overrides)
      return
    }
    case 'daemon': {
      const sub = positionals[1] ?? 'status'
      const daemon = await import('./daemon.js')
      switch (sub) {
        case 'start':
          await daemon.daemonStart({ overrides })
          return
        case 'stop':
          await daemon.daemonStop()
          return
        case 'status':
          await daemon.daemonStatus()
          return
        case 'logs':
          await daemon.daemonLogs()
          return
        default:
          process.stderr.write(`Unknown daemon subcommand: ${sub}\n`)
          printUsage()
          process.exit(2)
      }
      return
    }
    case 'web': {
      const port = Number(process.env.CLAWX_WEB_PORT) || 8124
      const url = `http://127.0.0.1:${port}`
      try {
        const opener = (await import('open')).default
        await opener(url)
        process.stdout.write(`opened ${url}\n`)
      } catch (err: any) {
        process.stdout.write(`open ${url} (browser launch failed: ${err?.message})\n`)
      }
      return
    }
    case 'tmux-hook': {
      // Stop-hook shim. Reads stdin JSON, filters by tmux-sessions.json,
      // POSTs to the local daemon. See src/tmux-hook.ts for the rationale.
      const mod = await import('./tmux-hook.js')
      await mod.runTmuxHook()
      return
    }
    case 'antigravity-hook': {
      const mod = await import('./antigravity-hook.js')
      await mod.runAntigravityHook()
      return
    }
    case 'install-antigravity-hook': {
      const mod = await import('./install-antigravity-hook.js')
      mod.runInstallAntigravityHook(process.argv.includes('--remove') ? '--remove' : positionals[1])
      return
    }
    case 'codex-hook': {
      const mod = await import('./codex-hook.js')
      await mod.runCodexHook()
      return
    }
    case 'agent-mcp-server': {
      // stdio MCP server consumed by the DM agent's `claude --mcp-config`.
      // Exposes list/create/kill/send/capture tools that call back to the
      // daemon's tmux-sessions HTTP API. Stays alive until stdin closes.
      const mod = await import('./agent-mcp-server.js')
      await mod.runAgentMcpServer()
      return
    }
    case 'solo': // alias: single-agent session (room = multi-agent)
    case 'tmux': {
      // `xclaw tmux [cwd] [--resume <uuid>] [--label "..."]` —
      // creates a new tmux session (with Lark thread when configured)
      // via the local daemon, then exec's `tmux attach` so the user's
      // terminal becomes the live REPL. Third entry point alongside
      // Feishu /new-tmux and the web tab.
      //
      // With --resume <uuid>, the new pane runs `claude --resume <uuid>`
      // so the previous conversation context survives a killed pane.
      // cwd defaults to whatever is encoded in that uuid's jsonl.
      // --label sets the title shown in the Lark thread seed message.
      const mod = await import('./cli-tmux.js')
      // Admin subcommands: `xclaw tmux <ls|kill|prune>`. Anything else
      // in that slot is treated as a cwd → create-session (backwards
      // compatible with `xclaw tmux [cwd]`).
      const sub = positionals[1]
      if (sub === 'ls' || sub === 'kill' || sub === 'prune') {
        await mod.runTmuxAdmin(sub, positionals[2])
        return
      }
      const cwd = mod.resolveCwdArg(positionals[1])
      const resumeUuid = typeof values.resume === 'string' ? values.resume : undefined
      const label = typeof values.label === 'string' ? values.label : undefined
      const group = typeof values.group === 'string' ? values.group : undefined
      const selection = resolveNewSessionAgentSelection(values.agent)
      if (!selection) {
        process.stderr.write('Unknown --agent. Use `claude`, `codex`, `codex:<profile>`, `antigravity` (`agy`), or a configured agentAlias.\n')
        process.exit(2)
      }
      const { agentKind: agent, codexProfile, agentAlias } = selection
      // --effort: claude adaptive-reasoning depth for this session only.
      let effort = typeof values.effort === 'string' ? values.effort.trim() : undefined
      if (effort) {
        if (!isValidEffort(effort)) {
          process.stderr.write(`✗ 未知 --effort "${effort}"。可选: ${EFFORT_LEVELS.join(' / ')}\n`)
          process.exit(2)
        }
        if (agent !== 'claude') {
          process.stderr.write('⚠️  --effort 仅对 claude 生效，当前后端忽略。\n')
          effort = undefined
        }
      }
      await mod.runTmux({ cwd, resumeUuid, label, group, agent, codexProfile, agentAlias, effort })
      return
    }
    case 'room': {
      // Multi-agent room (Agent Teams + Feishu topic bridge). Self-parses
      // its own argv slice, independent of this CLI's option schema.
      const mod = await import('./room/cli.js')
      await mod.runRoomCli(process.argv.slice(3))
      return
    }
    case 'kill': {
      // Unified teardown by id, so callers don't have to remember whether
      // an id is a solo session (sid) or a room (rid). Probe rooms first —
      // killRoomById is side-effect-free on a miss — then fall back to the
      // daemon-owned solo session (runTmuxAdmin prints the not-found error
      // when neither owns the id). `xclaw solo kill` / `xclaw room kill`
      // stay as the explicit per-kind forms.
      const id = positionals[1]
      if (!id) {
        process.stderr.write('✗ usage: xclaw kill <sid|rid>\n')
        process.exit(1)
      }
      const roomMod = await import('./room/cli.js')
      if (await roomMod.killRoomById(id)) return
      const tmuxMod = await import('./cli-tmux.js')
      await tmuxMod.runTmuxAdmin('kill', id)
      return
    }
    case 'install-tmux-hook': {
      const mod = await import('./install-tmux-hook.js')
      mod.runInstallTmuxHook(positionals[1])
      return
    }
    case 'install-codex-hook': {
      const mod = await import('./install-codex-hook.js')
      mod.runInstallCodexHook(positionals[1])
      return
    }
    case 'init': {
      // First-run interactive setup. Walks the operator through the
      // per-user values that the daemon refuses to start without:
      // Lark app credentials, the topic group chat_id, default
      // workspace, progress reaction emoji. Idempotent — re-running
      // shows current values as defaults.
      const mod = await import('./init.js')
      await mod.runInit()
      return
    }
    case 'doctor': {
      const mod = await import('./doctor.js')
      await mod.runDoctor(overrides)
      return
    }
    case 'version': {
      process.stdout.write(`${readOwnVersion()}\n`)
      return
    }
    case 'help':
    case undefined: {
      printUsage()
      return
    }
    default: {
      process.stderr.write(`Unknown command: ${cmd}\n\n`)
      printUsage()
      process.exit(2)
    }
  }
}

main().catch((err) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.stack : String(err)}\n`)
  process.exit(1)
})
