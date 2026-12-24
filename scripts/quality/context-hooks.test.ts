// The context hooks' own test (docs/plans/ch2-readmes-and-repo-map.md, step H1).
// `new-file-reminder.mjs` tells a session that creates a file in a lib/, utils/ or
// services/ folder to search first; `session-scoreboard.mjs` puts the ratchet's
// scoreboard in front of a session at its start; `wip-reminder.mjs` tells a cloud
// session to push work GitHub hasn't had for 20 minutes (docs/plans/lighter-process.md,
// item 3), and `findRoot` finds Aleph's checkout from the folder above it (item 4).
// Each script is run with the JSON
// Claude Code sends it on stdin. Neither refuses anything: a hook that cannot do
// its work is silent.
//
// The reminder cases name paths under the real repository and write nothing.
// The scoreboard cases run in a throwaway directory with a fake `tsx`, the
// work-in-progress cases in a throwaway repository.

import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error: a plain JavaScript module with no declarations
import { findRoot, sessionKey } from '../../.claude/hooks/io.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const hooks = path.join(root, '.claude/hooks')

function hook(
  script: string,
  input: unknown,
  opts: { raw?: string; cwd?: string; env?: Record<string, string> } = {},
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [path.join(hooks, script)], {
    cwd: opts.cwd ?? root,
    input: opts.raw ?? JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ALEPH_GATES_OVERRIDE: '', ...opts.env },
  })
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
}

interface Context {
  hookSpecificOutput: { hookEventName: string; additionalContext: string }
}
const context = (stdout: string): Context['hookSpecificOutput'] => (JSON.parse(stdout) as Context).hookSpecificOutput

const write = (file: string, tool = 'Write'): unknown => ({
  hook_event_name: 'PreToolUse',
  tool_name: tool,
  tool_input: { file_path: path.join(root, file), content: 'x' },
  cwd: root,
})

describe('new-file-reminder', () => {
  for (const folder of ['lib', 'utils', 'services']) {
    it(`reminds a session that creates a file in ${folder}/, and does not refuse`, () => {
      const r = hook('new-file-reminder.mjs', write(`packages/org/src/${folder}/zzz-new.ts`))
      expect(r.status).toBe(0)
      const c = context(r.stdout)
      expect(c.hookEventName).toBe('PreToolUse')
      expect(c.additionalContext).toContain('pnpm find-similar')
      expect(c.additionalContext).toContain('docs/repo-map.md')
      expect(r.stdout).not.toContain('permissionDecision')
    })
  }

  it('reminds for a .tsx file too', () => {
    const r = hook('new-file-reminder.mjs', write('packages/desktop/src/lib/zzz-new.tsx'))
    expect(context(r.stdout).additionalContext).toContain('pnpm find-similar')
  })

  const silent: Array<[string, unknown]> = [
    ['a file that exists', write('packages/desktop/src/lib/ipc.ts')],
    ['a folder with another name', write('packages/org/src/hooks/new.ts')],
    ['a test file', write('packages/org/src/lib/new.test.ts')],
    ['a declaration file', write('packages/org/src/lib/new.d.ts')],
    ['a markdown file', write('packages/org/src/lib/new.md')],
    ['a path outside packages/', write('scripts/lib/new.ts')],
    ['an Edit on a new path', write('packages/org/src/lib/zzz-new.ts', 'Edit')],
  ]
  for (const [title, input] of silent) {
    it(`stays silent for ${title}`, () => {
      const r = hook('new-file-reminder.mjs', input)
      expect(r.status).toBe(0)
      expect(r.stdout).toBe('')
    })
  }

  it('stays silent when stdin is empty', () => {
    const r = hook('new-file-reminder.mjs', null, { raw: '' })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })
})

describe('session-scoreboard', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  function project(opts: { ratchetJson: boolean; tsx: string | null }): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'aleph-scoreboard-'))
    dirs.push(dir)
    mkdirSync(path.join(dir, '.git'))
    if (opts.ratchetJson) {
      mkdirSync(path.join(dir, 'docs/quality'), { recursive: true })
      writeFileSync(path.join(dir, 'docs/quality/ratchet.json'), '{}')
    }
    if (opts.tsx !== null) {
      mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true })
      writeFileSync(path.join(dir, 'node_modules/.bin/tsx'), opts.tsx)
      chmodSync(path.join(dir, 'node_modules/.bin/tsx'), 0o755)
    }
    return dir
  }
  const input = (cwd: string, event = 'SessionStart'): unknown => ({ hook_event_name: event, source: 'startup', cwd })
  const TABLE = '#!/bin/sh\nprintf "counter  now  ceiling\\nasAny    3    4\\n"\n'

  it('puts the table and the rule in front of a session at its start', () => {
    const dir = project({ ratchetJson: true, tsx: TABLE })
    const r = hook('session-scoreboard.mjs', input(dir))
    expect(r.status).toBe(0)
    const c = context(r.stdout)
    expect(c.hookEventName).toBe('SessionStart')
    expect(c.additionalContext).toContain('counter  now  ceiling')
    expect(c.additionalContext).toContain('asAny    3    4')
    expect(c.additionalContext).toContain('ratchet:')
  })

  it('is silent with no ratchet.json', () => {
    const r = hook('session-scoreboard.mjs', input(project({ ratchetJson: false, tsx: TABLE })))
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('is silent with no tsx to run', () => {
    const r = hook('session-scoreboard.mjs', input(project({ ratchetJson: true, tsx: null })))
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('is silent when the scoreboard fails', () => {
    const r = hook('session-scoreboard.mjs', input(project({ ratchetJson: true, tsx: '#!/bin/sh\nexit 1\n' })))
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('is silent on any other event', () => {
    const dir = project({ ratchetJson: true, tsx: TABLE })
    const r = hook('session-scoreboard.mjs', input(dir, 'UserPromptSubmit'))
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('gives the real repository its scoreboard', () => {
    const r = hook('session-scoreboard.mjs', input(root))
    expect(r.status).toBe(0)
    expect(context(r.stdout).additionalContext).toContain('files over the limit')
  })
})

describe('wip-reminder', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  /** A throwaway checkout on `branch`, its one commit on a remote branch, and a state folder of its own. */
  function checkout(branch: string): { dir: string; state: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'aleph-wip-'))
    const state = mkdtempSync(path.join(tmpdir(), 'aleph-wip-state-'))
    dirs.push(dir, state)
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('init', '-q', '-b', branch)
    writeFileSync(path.join(dir, 'a.txt'), 'a\n')
    git('add', 'a.txt')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'a')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    return { dir, state }
  }
  const CLOUD = { CLAUDE_CODE_REMOTE: 'true' }
  const input = (cwd: string): unknown => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 's1', cwd })
  const stateFile = (state: string, dir: string): string => path.join(state, `aleph-wip-${sessionKey('s1', dir) as string}.json`)
  const run = (dir: string, state: string, env: Record<string, string> = CLOUD): ReturnType<typeof hook> =>
    hook('wip-reminder.mjs', input(dir), { cwd: dir, env: { ...env, ALEPH_STOP_STATE_DIR: state } })

  it('says to commit and push once a changed file has waited 20 minutes, and not again within the next 20', () => {
    const { dir, state } = checkout('claude/x')
    writeFileSync(path.join(dir, 'a.txt'), 'b\n')
    expect(run(dir, state).stdout).toBe('')
    const since = Date.now() - 21 * 60_000
    writeFileSync(stateFile(state, dir), JSON.stringify({ looked: since, since }))
    const r = run(dir, state)
    expect(r.status).toBe(0)
    const c = context(r.stdout)
    expect(c.hookEventName).toBe('PostToolUse')
    expect(c.additionalContext).toContain('Commit and push your work in progress now')
    expect(c.additionalContext).toContain('1 changed file')
    const after = JSON.parse(readFileSync(stateFile(state, dir), 'utf8')) as { looked: number }
    writeFileSync(stateFile(state, dir), JSON.stringify({ ...after, looked: after.looked - LOOK }))
    expect(run(dir, state).stdout).toBe('')
  })

  it('counts a commit on no remote as work GitHub lacks', () => {
    const { dir, state } = checkout('claude/x')
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'b'], { cwd: dir })
    const since = Date.now() - 21 * 60_000
    writeFileSync(stateFile(state, dir), JSON.stringify({ looked: since, since }))
    expect(context(run(dir, state).stdout).additionalContext).toContain('1 commit on no remote')
  })

  it('forgets the wait once the work is pushed', () => {
    const { dir, state } = checkout('claude/x')
    const since = Date.now() - 21 * 60_000
    writeFileSync(stateFile(state, dir), JSON.stringify({ looked: since, since }))
    expect(run(dir, state).stdout).toBe('')
    expect(JSON.parse(readFileSync(stateFile(state, dir), 'utf8'))).not.toHaveProperty('since')
  })

  it('is silent on the Mac, and on a branch that is not a claude/ branch', () => {
    for (const [branch, env] of [
      ['claude/x', { CLAUDE_CODE_REMOTE: '' }],
      ['main', CLOUD],
    ] as const) {
      const { dir, state } = checkout(branch)
      writeFileSync(path.join(dir, 'a.txt'), 'b\n')
      const since = Date.now() - 21 * 60_000
      writeFileSync(stateFile(state, dir), JSON.stringify({ looked: since, since }))
      expect(run(dir, state, env).stdout).toBe('')
    }
  })

  it("finds Aleph's checkout from the folder above it, where a cloud session with two repositories starts", () => {
    const above = mkdtempSync(path.join(tmpdir(), 'aleph-above-'))
    dirs.push(above)
    mkdirSync(path.join(above, 'aleph', '.git'), { recursive: true })
    expect(findRoot(above)).toBe(path.join(above, 'aleph'))
    expect(findRoot(path.join(above, 'aleph', 'docs', 'x.md'))).toBe(path.join(above, 'aleph'))
    const none = mkdtempSync(path.join(tmpdir(), 'aleph-none-'))
    dirs.push(none)
    expect(findRoot(none)).toBeNull()
  })
})

const LOOK = 60_000

describe('the settings wiring', () => {
  const settings = JSON.parse(readFileSync(path.join(root, '.claude/settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>
  }

  it('runs the scoreboard at the session start', () => {
    const commands = settings.hooks.SessionStart?.[0]?.hooks.map((h) => h.command) ?? []
    expect(commands.some((c) => c.includes('session-scoreboard.mjs'))).toBe(true)
  })

  it('runs the reminder before a Write', () => {
    const group = settings.hooks.PreToolUse?.find((g) => g.matcher === 'Write')
    expect(group?.hooks.some((h) => h.command.includes('new-file-reminder.mjs'))).toBe(true)
  })

  it('runs the work-in-progress reminder after every tool', () => {
    const group = settings.hooks.PostToolUse?.find((g) => g.matcher === '*')
    expect(group?.hooks.some((h) => h.command.includes('wip-reminder.mjs'))).toBe(true)
  })
})
