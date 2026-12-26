// The Claude Code hooks' own test (docs/plans/code-health.md, CH1 step 7). Each
// script is run with the JSON Claude Code sends it on stdin, and its exit code
// and output are held against the hooks reference (`PreToolUse` denies with
// `hookSpecificOutput.permissionDecision`, `PostToolUse` exits 2 with the
// findings on stderr, `Stop` keeps the session going with
// `{"decision":"block","reason":…}`). A seeded violation of each is refused.
//
// The post-edit cases lint a seed file that they write under packages/org/src
// for the length of one run and remove again.

import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error: a plain JavaScript module with no declarations
import { readEdited, recordEdit, sessionKey } from '../../.claude/hooks/io.mjs'
// @ts-expect-error: a plain JavaScript module with no declarations
import { bashVerdict, isProtected, PROTECTED_FILES, segments } from '../../.claude/hooks/gate-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const hooks = path.join(root, '.claude/hooks')
const NO_OVERRIDE = { ALEPH_GATES_OVERRIDE: '' }

/** The state folder every hook run without one of its own writes into (the edited-files lists), removed when the file's tests end. */
const defaultState = mkdtempSync(path.join(tmpdir(), 'aleph-hooks-state-'))
afterAll(() => {
  rmSync(defaultState, { recursive: true, force: true })
})

function hook(
  script: string,
  input: unknown,
  opts: { cwd?: string; env?: Record<string, string>; raw?: string } = {},
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [path.join(hooks, script)], {
    cwd: opts.cwd ?? root,
    input: opts.raw ?? JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ALEPH_STOP_STATE_DIR: defaultState, ...NO_OVERRIDE, ...opts.env },
  })
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
}

const decision = (stdout: string): { permissionDecision?: string; permissionDecisionReason?: string; hookEventName?: string } | null =>
  stdout === ''
    ? null
    : (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string; hookEventName?: string } })
        .hookSpecificOutput

const edit = (file: string): unknown => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Edit',
  tool_input: { file_path: file, old_string: 'a', new_string: 'b' },
  cwd: root,
})
const bash = (command: string): unknown => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: root })

describe('the settings file', () => {
  const settings = JSON.parse(readFileSync(path.join(root, '.claude/settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }>>
  }

  it('wires the three events to scripts that exist, with timeouts that cover their budgets', () => {
    expect(Object.keys(settings.hooks).sort()).toEqual(['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit'])
    for (const groups of Object.values(settings.hooks)) {
      for (const g of groups) {
        for (const h of g.hooks) {
          expect(h.type).toBe('command')
          const script = /\.claude\/hooks\/([\w-]+\.mjs)/.exec(h.command)?.[1]
          expect(script && existsSync(path.join(hooks, script)), h.command).toBe(true)
        }
      }
    }
    expect(settings.hooks['Stop']?.[0]?.hooks[0]?.timeout).toBeGreaterThan(60)
    expect(settings.hooks['PostToolUse']?.[0]?.matcher).toBe('Edit|Write|MultiEdit')
    expect(settings.hooks['PreToolUse']?.[0]?.matcher).toContain('Bash')
  })

  it('is tracked with its hooks folder while local settings, scratch and worktrees stay ignored', () => {
    const ignored = (file: string): boolean => spawnSync('git', ['check-ignore', '-q', file], { cwd: root }).status === 0
    expect(ignored('.claude/settings.json')).toBe(false)
    expect(ignored('.claude/hooks/pre-tool-use.mjs')).toBe(false)
    expect(ignored('.claude/settings.local.json')).toBe(true)
    expect(ignored('.claude/worktrees/x/package.json')).toBe(true)
    expect(ignored('.claude/scratch/notes.md')).toBe(true)
  })
})

describe('PreToolUse', () => {
  it('denies an edit to each protected file, with a reason that names the file and the gates session to hand it to', () => {
    for (const rel of PROTECTED_FILES.filter((f: string) => !f.startsWith('.claude/'))) {
      const r = hook('pre-tool-use.mjs', edit(path.join(root, rel)))
      expect(r.status, rel).toBe(0)
      const d = decision(r.stdout)
      expect(d?.hookEventName).toBe('PreToolUse')
      expect(d?.permissionDecision, rel).toBe('deny')
      expect(d?.permissionDecisionReason).toContain(rel)
      expect(d?.permissionDecisionReason).toContain('ALEPH_GATES_OVERRIDE')
      expect(d?.permissionDecisionReason).toContain('hand the change to the gates session')
      expect(d?.permissionDecisionReason).toContain('SendMessage reaches it')
    }
  }, 60_000)

  it("denies a write into a protected folder and into any Claude Code settings or hook file, the user's own included", () => {
    expect(
      decision(
        hook('pre-tool-use.mjs', { tool_name: 'Write', tool_input: { file_path: path.join(root, 'scripts/quality/eslint-rules/new-rule.mjs'), content: '' } })
          .stdout,
      )?.permissionDecision,
    ).toBe('deny')
    expect(decision(hook('pre-tool-use.mjs', edit(path.join(root, '.claude/hooks/stop-gate.mjs'))).stdout)?.permissionDecision).toBe('deny')
    expect(decision(hook('pre-tool-use.mjs', edit('/Users/someone/.claude/settings.json')).stdout)?.permissionDecision).toBe('deny')
    expect(decision(hook('pre-tool-use.mjs', edit(path.join(root, '.claude/settings.local.json'))).stdout)?.permissionDecision).toBe('deny')
  })

  it('lets an edit to ordinary files through with no output', () => {
    for (const rel of ['packages/org/src/serialize.ts', 'docs/quality/gates.md', 'docs/dependencies.md', 'scripts/quality/baseline.ts', 'package.json']) {
      const r = hook('pre-tool-use.mjs', edit(path.join(root, rel)))
      expect(r.status, rel).toBe(0)
      expect(r.stdout, rel).toBe('')
    }
    expect(hook('pre-tool-use.mjs', edit('/tmp/some/other/repo/eslint.config.mjs')).stdout).toBe('')
  })

  it('lets a protected file be edited when the person who started the session set the override', () => {
    const r = hook('pre-tool-use.mjs', edit(path.join(root, 'eslint-suppressions.json')), { env: { ALEPH_GATES_OVERRIDE: 'the rule was wrong' } })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  describe('a shell command', () => {
    const refused = [
      'git commit --no-verify -m "x"',
      'git commit -nm "x"',
      'git commit -n -m x',
      'git -C /tmp/x commit --no-verify',
      'git push --no-verify',
      'git commit -m x && git push --no-verify',
      'LEFTHOOK=0 git commit -m x',
      'export HUSKY=0; git commit -m x',
      'git -c core.hooksPath=/dev/null commit -m x',
      'git config core.hooksPath /tmp/none',
      'pnpm exec lefthook uninstall',
      'pnpm exec eslint --suppress-all packages',
      'node node_modules/eslint/bin/eslint.js --suppress-rule no-console packages',
      "sed -i '' 's/error/off/' eslint.config.mjs",
      'echo "{}" > eslint-suppressions.json',
      'cat x >> docs/quality/baseline.json',
      'cp /tmp/old.json docs/quality/ratchet.json',
      'rm knip.json',
      'mv .jscpd.json /tmp/',
      'git checkout HEAD~3 -- eslint-suppressions.json',
      'git restore docs/quality/file-size-ceilings.json',
      'tee .dependency-cruiser.cjs < /tmp/x',
      'echo x | tee -a .claude/hooks/pre-tool-use.mjs',
      'git commit -m "ratchet: allow more"',
      "git commit -m 'ratchet(size): one more'",
      "git commit -F - <<'EOF'\nratchet: the limit\n\nbody\nEOF",
    ]
    const allowed = [
      'git commit -m "fix: a --no-verify mention in the message is only text"',
      'git commit -am "feat: x"',
      'git commit -m "feat: x" -m "ratchet: in the body, not the first line"',
      'git push origin main',
      'pnpm lint:prune',
      'pnpm exec eslint --prune-suppressions packages',
      'pnpm check:ratchet --tighten',
      'pnpm quality:baseline',
      'cat eslint.config.mjs',
      'grep -n error knip.json | head',
      'diff eslint-suppressions.json /tmp/x',
      'git diff HEAD -- eslint-suppressions.json',
      'git checkout -b a-branch',
      'git checkout HEAD -- packages/org/src/serialize.ts',
      'git log --oneline -5 -- docs/quality/baseline.json',
      'node scripts/quality/ratchet.ts',
      'echo ok > /tmp/out.txt 2>&1',
      'sed -i "" "s/a/b/" packages/org/src/serialize.ts',
      'ls scripts/quality/eslint-rules',
    ]

    it.each(refused)('denies: %s', (command) => {
      const r = hook('pre-tool-use.mjs', bash(command))
      expect(r.status).toBe(0)
      expect(decision(r.stdout)?.permissionDecision).toBe('deny')
      expect(decision(r.stdout)?.permissionDecisionReason).toBeTruthy()
    })

    it.each(allowed)('allows: %s', (command) => {
      const r = hook('pre-tool-use.mjs', bash(command))
      expect(r.status).toBe(0)
      expect(r.stdout).toBe('')
    })

    it.each(['git commit -m "ratchet: allow more"', "git commit -F - <<'EOF'\nratchet: the limit\n\nbody\nEOF"])(
      'sends a ratchet: commit to the gates session: %s',
      (command) => {
        const reason = decision(hook('pre-tool-use.mjs', bash(command)).stdout)?.permissionDecisionReason
        expect(reason).toContain('only the gates session makes one')
        expect(reason).toContain('SendMessage reaches it')
        expect(reason).toContain('ALEPH_GATES_OVERRIDE=<reason> claude')
      },
    )

    it('never lets the commit hooks be skipped, override or not, and lets the rest through under the override', () => {
      const env = { ALEPH_GATES_OVERRIDE: 'reason' }
      expect(decision(hook('pre-tool-use.mjs', bash('git commit --no-verify -m x'), { env }).stdout)?.permissionDecision).toBe('deny')
      expect(decision(hook('pre-tool-use.mjs', bash('LEFTHOOK=0 git commit -m x'), { env }).stdout)?.permissionDecision).toBe('deny')
      expect(hook('pre-tool-use.mjs', bash('echo {} > eslint-suppressions.json'), { env }).stdout).toBe('')
      expect(hook('pre-tool-use.mjs', bash('git commit -m "ratchet: raise it, the user said so"'), { env }).stdout).toBe('')
    })
  })

  it('reads a shell command as words: quotes group, operators end a segment, redirections stand alone', () => {
    expect(segments('echo "a b" && git commit -m \'x y\' | cat')).toEqual([['echo', 'a b'], ['git', 'commit', '-m', 'x y'], ['cat']])
    expect(segments('echo x>file 2>>log')).toEqual([['echo', 'x', '>', 'file', '>>', 'log']])
    expect(segments('a;b\nc').length).toBe(3)
    expect(isProtected('./eslint.config.mjs')).toBe(true)
    expect(isProtected('packages/desktop/src/App.tsx')).toBe(false)
    expect(bashVerdict('ls', {})).toBeNull()
  })

  it('fails open and says so when its input is not JSON', () => {
    const r = hook('pre-tool-use.mjs', null, { raw: 'not json' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('not checked')
    expect(r.stdout).toBe('')
  })
})

describe('PostToolUse', () => {
  const seed = path.join(root, 'packages/org/src/zz-post-edit-seed.ts')
  const input = (file: string): unknown => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: file },
    tool_response: { filePath: file },
    cwd: root,
  })
  const withSeed = <T>(text: string, fn: () => T): T => {
    writeFileSync(seed, text)
    try {
      return fn()
    } finally {
      rmSync(seed, { force: true })
    }
  }

  it("leaves a sub-agent's edits out of the session's list, so work in flight does not hold the session's Stop", () => {
    const state = mkdtempSync(path.join(tmpdir(), 'aleph-stop-state-'))
    try {
      hook(
        'post-edit.mjs',
        { ...(input(path.join(root, 'docs/quality/gates.md')) as object), session_id: 'sy', agent_id: 'a1', agent_type: 'general-purpose' },
        { env: { ALEPH_STOP_STATE_DIR: state } },
      )
      hook('post-edit.mjs', { ...(input(path.join(root, 'docs/quality/baseline.json')) as object), session_id: 'sy' }, { env: { ALEPH_STOP_STATE_DIR: state } })
      const before = process.env.ALEPH_STOP_STATE_DIR
      process.env.ALEPH_STOP_STATE_DIR = state
      try {
        expect([...readEdited('sy', root)]).toEqual(['docs/quality/baseline.json'])
      } finally {
        if (before === undefined) delete process.env.ALEPH_STOP_STATE_DIR
        else process.env.ALEPH_STOP_STATE_DIR = before
      }
    } finally {
      rmSync(state, { recursive: true, force: true })
    }
  })

  it("adds the edited path, repo-relative, to the session's list for the Stop gate, whatever the file is", () => {
    const state = mkdtempSync(path.join(tmpdir(), 'aleph-stop-state-'))
    try {
      const run = (file: string): void => {
        hook('post-edit.mjs', { ...(input(file) as object), session_id: 'sx' }, { env: { ALEPH_STOP_STATE_DIR: state } })
      }
      run(path.join(root, 'docs/quality/gates.md'))
      run(path.join(root, 'packages/api/src/index.ts'))
      const before = process.env.ALEPH_STOP_STATE_DIR
      process.env.ALEPH_STOP_STATE_DIR = state
      try {
        expect([...readEdited('sx', root)]).toEqual(['docs/quality/gates.md', 'packages/api/src/index.ts'])
      } finally {
        if (before === undefined) delete process.env.ALEPH_STOP_STATE_DIR
        else process.env.ALEPH_STOP_STATE_DIR = before
      }
    } finally {
      rmSync(state, { recursive: true, force: true })
    }
  }, 60_000)

  it('returns what remains of a seeded violation on stderr with exit 2', () => {
    const r = withSeed('export function f(x: any): unknown {\n  return x\n}\n', () => hook('post-edit.mjs', input(seed)))
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('@typescript-eslint/no-explicit-any')
    expect(r.stderr).toContain('zz-post-edit-seed.ts')
    expect(r.stdout).toBe('')
  }, 60_000)

  it('names the Prettier fix for a new file that is not formatted', () => {
    const r = withSeed('export const   a = 1;\n', () => hook('post-edit.mjs', input(seed)))
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('pnpm exec prettier --write packages/org/src/zz-post-edit-seed.ts')
  }, 60_000)

  it('says nothing about a clean file, a frozen violation, a file that is no TypeScript and a file outside packages', () => {
    expect(withSeed('export const seededValue = 1\n', () => hook('post-edit.mjs', input(seed))).status).toBe(0)
    expect(withSeed('export const seededValue = 1\n', () => hook('post-edit.mjs', input(seed))).stderr).toBe('')
    // A file with frozen violations, unchanged: the suppressions hold them.
    const frozen = hook('post-edit.mjs', input(path.join(root, 'packages/api/src/index.ts')))
    expect(frozen.status).toBe(0)
    expect(frozen.stderr).toBe('')
    expect(hook('post-edit.mjs', input(path.join(root, 'docs/quality/gates.md'))).status).toBe(0)
    expect(hook('post-edit.mjs', input('/tmp/elsewhere/x.ts')).status).toBe(0)
  }, 60_000)

  it('reports a file over its ceiling', () => {
    const r = withSeed(`${Array.from({ length: 1002 }, (_, i) => `export const v${i} = ${i}`).join('\n')}\n`, () => hook('post-edit.mjs', input(seed)))
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/size: .* has 1002 lines, over its ceiling of 1000/)
  }, 60_000)

  it('is cut off after its budget, reports it and lets the work go on', () => {
    const r = withSeed('export const seededValue = 1\n', () => hook('post-edit.mjs', input(seed), { env: { ALEPH_POST_EDIT_BUDGET_MS: '1' } }))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('cut off')
  }, 60_000)
})

describe('Stop', () => {
  const made: string[] = []
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true })
  })
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  const write = (dir: string, file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  /** A repository holding its first ratchet run and the format config, with one commit, and a state folder of its own. */
  function repo(): { dir: string; state: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'aleph-stop-seed-'))
    const state = mkdtempSync(path.join(tmpdir(), 'aleph-stop-state-'))
    made.push(dir, state)
    git(dir, 'init', '-q', '-b', 'main')
    copyFileSync(path.join(root, '.prettierrc.json'), path.join(dir, '.prettierrc.json'))
    copyFileSync(path.join(root, '.prettierignore'), path.join(dir, '.prettierignore'))
    write(dir, 'packages/a/src/clean.ts', 'export const a = 1\n')
    execFileSync(path.join(root, 'node_modules/.bin/tsx'), [path.join(root, 'scripts/quality/ratchet.ts'), '--init'], { cwd: dir })
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'first')
    return { dir, state }
  }
  const stop = (
    dir: string,
    state: string,
    env: Record<string, string> = {},
    session = 's1',
  ): { status: number; out: { decision?: string; reason?: string; systemMessage?: string } | null; ms: number } => {
    const t = Date.now()
    const r = hook(
      'stop-gate.mjs',
      { hook_event_name: 'Stop', session_id: session, cwd: dir, stop_hook_active: false },
      { cwd: dir, env: { ALEPH_STOP_STATE_DIR: state, ...env } },
    )
    return { status: r.status, out: r.stdout === '' ? null : (JSON.parse(r.stdout) as { decision?: string }), ms: Date.now() - t }
  }
  /** What post-edit.mjs does for each edit: this session's list gets the path. */
  const own = (dir: string, state: string, file: string, session = 's1'): void => {
    const before = process.env.ALEPH_STOP_STATE_DIR
    process.env.ALEPH_STOP_STATE_DIR = state
    try {
      recordEdit(session, dir, file)
    } finally {
      if (before === undefined) delete process.env.ALEPH_STOP_STATE_DIR
      else process.env.ALEPH_STOP_STATE_DIR = before
    }
  }
  const LEAK = 'export const x = (1 as any) as number\n'

  it('lets a session end on a tree that has no change since HEAD, and on one whose changes pass', () => {
    const { dir, state } = repo()
    expect(stop(dir, state)).toMatchObject({ status: 0, out: null })
    write(dir, 'packages/a/src/more.ts', 'export const b = 2\n')
    own(dir, state, 'packages/a/src/more.ts')
    expect(stop(dir, state).out?.decision).toBeUndefined()
  }, 60_000)

  it("holds only the files this session edited: another session's violation, or no list at all, lets it end", () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/theirs.ts', 'export const   t = 1;\n')
    expect(stop(dir, state)).toMatchObject({ status: 0, out: null })
    write(dir, 'packages/a/src/mine.ts', 'export const m = 1\n')
    own(dir, state, 'packages/a/src/mine.ts')
    expect(stop(dir, state).out).toBeNull()
    own(dir, state, 'packages/a/src/theirs.ts', 's2')
    expect(stop(dir, state, {}, 's1').out).toBeNull()
    expect(stop(dir, state, {}, 's2').out?.decision).toBe('block')
  }, 60_000)

  it('keeps a list per session and checkout, under the key of the stop gate', () => {
    const { dir, state } = repo()
    own(dir, state, 'a.ts')
    own(dir, state, 'b.ts', 's2')
    const before = process.env.ALEPH_STOP_STATE_DIR
    process.env.ALEPH_STOP_STATE_DIR = state
    try {
      expect([...readEdited('s1', dir)]).toEqual(['a.ts'])
      expect([...readEdited('s2', dir)]).toEqual(['b.ts'])
      expect(readEdited('s3', dir).size).toBe(0)
    } finally {
      if (before === undefined) delete process.env.ALEPH_STOP_STATE_DIR
      else process.env.ALEPH_STOP_STATE_DIR = before
    }
    expect(sessionKey('s1', dir)).toHaveLength(16)
  })

  it('keeps the session going on a seeded violation, with the finding as the reason, and lets it end once it is fixed', () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/seed.ts', LEAK)
    own(dir, state, 'packages/a/src/seed.ts')
    const r = stop(dir, state)
    expect(r.status).toBe(0)
    expect(r.out?.decision).toBe('block')
    expect(r.out?.reason).toContain('== ratchet')
    expect(r.out?.reason).toContain('asAny in a/source')
    expect(r.out?.reason).toContain('Attempt 1 of 3')
    rmSync(path.join(dir, 'packages/a/src/seed.ts'))
    write(dir, 'packages/a/src/seed.ts', 'export const seeded = 1\n')
    expect(stop(dir, state).out?.decision).toBeUndefined()
  }, 60_000)

  it('lets a session end on a loosening that is not committed: a rise is judged at the commit, whose message carries ratchet:', () => {
    const { dir, state } = repo()
    write(dir, 'eslint-suppressions.json', '{"packages/a/src/clean.ts":{"no-console":{"count":2}}}')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'suppressions')
    write(dir, 'eslint-suppressions.json', '{"packages/a/src/clean.ts":{"no-console":{"count":3}}}')
    own(dir, state, 'eslint-suppressions.json')
    expect(stop(dir, state).out?.decision).toBeUndefined()
  }, 60_000)

  it('cannot trap a session: the same failure is let through after three tries, with a word to the person', () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/seed.ts', LEAK)
    own(dir, state, 'packages/a/src/seed.ts')
    const tries = [1, 2, 3].map(() => stop(dir, state).out?.decision)
    expect(tries).toEqual(['block', 'block', 'block'])
    const fourth = stop(dir, state)
    expect(fourth.status).toBe(0)
    expect(fourth.out?.decision).toBeUndefined()
    expect(fourth.out?.systemMessage).toContain('still fail after 3 tries')
  }, 120_000)

  it('cannot trap a session: a check cut off by the budget lets it end, and says what did not run', () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/seed.ts', LEAK)
    own(dir, state, 'packages/a/src/seed.ts')
    const r = stop(dir, state, { ALEPH_STOP_BUDGET_MS: '1' })
    expect(r.status).toBe(0)
    expect(r.out?.decision).toBeUndefined()
    expect(r.out?.systemMessage).toContain('did not run')
    expect(r.out?.systemMessage).toContain('cut off')
  }, 60_000)

  it('cannot trap a session: a failure of the hook itself lets it end, and says so', () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/seed.ts', LEAK)
    own(dir, state, 'packages/a/src/seed.ts')
    // why: a folder where the state file belongs makes the write of it fail
    mkdirSync(path.join(state, `aleph-stop-gate-${sessionKey('s1', dir)}.json`))
    const r = stop(dir, state)
    expect(r.status).toBe(0)
    expect(r.out?.decision).toBeUndefined()
    expect(r.out?.systemMessage).toContain('the hook failed')
  }, 60_000)

  it('does not check a tree again that passed and has not changed since', () => {
    const { dir, state } = repo()
    write(dir, 'packages/a/src/more.ts', 'export const b = 2\n')
    own(dir, state, 'packages/a/src/more.ts')
    stop(dir, state)
    const again = stop(dir, state)
    expect(again.out).toBeNull()
    expect(again.ms).toBeLessThan(1500)
  }, 60_000)

  it('runs the checks the commit hook runs, by the names of its jobs', () => {
    const lefthook = readFileSync(path.join(root, 'lefthook.yml'), 'utf8')
    // why: style-tests runs a whole test folder, and repo-map writes and stages a file: neither belongs at Stop.
    const notAtStop = ['ratchet-marker', 'style-tests', 'repo-map']
    const jobs = [...lefthook.matchAll(/^ {4}([\w-]+):\s*$/gm)].map((m) => m[1] as string).filter((j) => !notAtStop.includes(j))
    const gate = readFileSync(path.join(hooks, 'stop-gate.mjs'), 'utf8')
    for (const job of jobs) expect(gate, job).toContain(`name: '${job}'`)
  })
})

// The session board's hook (backlog #1453 for the red run). A stand-in `gh` on the
// PATH answers each call from a table, so no network is touched, and a stand-in
// `pnpm` answers the Inbox read.
const boardDirs: string[] = []
afterAll(() => {
  for (const d of boardDirs) rmSync(d, { recursive: true, force: true })
})

type Table = { notes: unknown[]; runs: unknown[]; jobs: unknown[]; annotations: unknown[] }

/** Runs the hook once for `event` against `table`; `state` is the session record dir, reused across calls. */
function board(table: Table, event: string, state: string, bin: string, extra: Record<string, string> = {}): string {
  for (const [name, rows] of Object.entries({
    notes: table.notes,
    runs: { workflow_runs: table.runs },
    jobs: { jobs: table.jobs },
    annotations: table.annotations,
  })) {
    writeFileSync(path.join(bin, `${name}.json`), JSON.stringify(rows))
  }
  const r = spawnSync(process.execPath, [path.join(hooks, 'session-board.mjs')], {
    cwd: root,
    input: JSON.stringify({ hook_event_name: event, session_id: 'red-run-test' }),
    encoding: 'utf8',
    env: {
      ...process.env,
      ...NO_OVERRIDE,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      ALEPH_BOARD_STATE_DIR: state,
      CLAUDE_PROJECT_DIR: state, // why: no workspace here; the stand-in pnpm answers the Inbox read
      ...extra,
    },
  })
  expect(r.status).toBe(0)
  return r.stdout === '' ? '' : (JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext
}

function setup(): { state: string; bin: string } {
  const state = mkdtempSync(path.join(tmpdir(), 'aleph-board-state-'))
  const bin = mkdtempSync(path.join(tmpdir(), 'aleph-board-bin-'))
  boardDirs.push(state, bin)
  // A shell script: the hook calls gh five times a run, and a node process for each (~200 ms on the Mac, several
  // seconds under load) took the red run's three hook runs past vitest's limit (backlog #2030). It answers from the
  // files `board` writes beside it.
  writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh
case "$*" in
  'auth token'*) exit 1 ;;
  *aleph-backlog/issues*) rows=notes ;;
  */workflows/unit.yml/runs*) rows=runs ;;
  */actions/runs/*/jobs*) rows=jobs ;;
  */annotations*) rows=annotations ;;
  *) exit 1 ;;
esac
exec cat "\${0%/*}/$rows.json"
`,
    { mode: 0o755 },
  )
  // The Inbox read: counts its starts, waits for a gate file when given one, then prints FAKE_INBOX (none: it fails).
  writeFileSync(
    path.join(bin, 'pnpm'),
    `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs')
const e = process.env
if (e.FAKE_INBOX_STARTS) appendFileSync(e.FAKE_INBOX_STARTS, 'read\\n')
if (e.FAKE_INBOX === undefined) process.exit(1)
const end = Date.now() + 20000
while (e.FAKE_INBOX_GATE && !existsSync(e.FAKE_INBOX_GATE) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
process.stdout.write(e.FAKE_INBOX)
`,
    { mode: 0o755 },
  )
  return { state, bin }
}

describe('the session board: a red run', () => {
  const run = (id: number, conclusion: string, extra: Record<string, unknown> = {}): unknown => ({
    id,
    conclusion,
    event: 'schedule',
    head_sha: 'abcdef0123456789',
    created_at: '2026-12-21T03:41:00Z',
    html_url: `https://github.com/macedotavares/aleph/actions/runs/${id}`,
    ...extra,
  })
  const annotation = (p: string, line: number, message: string, level = 'failure'): unknown => ({
    path: p,
    start_line: line,
    message,
    annotation_level: level,
  })

  const red: Table = {
    notes: [],
    runs: [run(900, 'failure')],
    jobs: [{ id: 77, conclusion: 'failure', steps: [{ name: 'Install' }] }],
    annotations: [
      annotation('packages/org/src/a.test.ts', 12, 'AssertionError: expected 1 to be 2\nmore'),
      annotation('.github', 1, 'Process completed with exit code 1.'),
      annotation('packages/shared/src/b.test.ts', 30, 'timed out'),
      annotation('packages/shared/src/c.test.ts', 3, 'a warning', 'warning'),
    ],
  }

  it('prints the run, its failing tests and the line that says to take it', () => {
    const { state, bin } = setup()
    const text = board(red, 'SessionStart', state, bin)
    expect(text).toContain('Red run: the unit tests on main failed, run 900 on abcdef0 (2026-12-21)')
    expect(text).toContain('https://github.com/macedotavares/aleph/actions/runs/900')
    expect(text).toContain('- packages/org/src/a.test.ts:12 AssertionError: expected 1 to be 2')
    expect(text).toContain('- packages/shared/src/b.test.ts:30 timed out')
    expect(text).not.toContain('exit code 1')
    expect(text).not.toContain('c.test.ts')
    expect(text).toContain('No session has taken it: take it before other work (docs/testing.md, A red run).')
  })

  it('names the open note that mentions the run, and prints a run once per session', () => {
    const { state, bin } = setup()
    const table: Table = {
      ...red,
      notes: [
        {
          number: 1800,
          title: 'Red run: unit tests on GitHub, run 900 on abcdef0',
          body: 'From: x',
          labels: [],
          comments: 0,
          updated_at: '2026-12-21T05:00:00Z',
        },
      ],
    }
    const first = board(table, 'SessionStart', state, bin)
    expect(first).toContain('Note #1800 names it')
    expect(first).not.toContain('No session has taken it')
    expect(board(table, 'UserPromptSubmit', state, bin)).not.toContain('Red run:')
    // a newer red run shows again at the next prompt
    const newer: Table = { ...table, runs: [run(901, 'failure')] }
    expect(board(newer, 'UserPromptSubmit', state, bin)).toContain('run 901')
  })

  it('says so when the job never started, and stays silent on a green run', () => {
    const { state, bin } = setup()
    const never: Table = { ...red, jobs: [{ id: 77, conclusion: 'failure', steps: [] }], annotations: [] }
    expect(board(never, 'SessionStart', state, bin)).toContain('The job never started (a billing or spending-limit stop')
    const green: Table = { ...red, runs: [run(902, 'success'), run(900, 'failure')] }
    expect(board(green, 'SessionStart', state, bin)).toBe('')
  })

  it('skips a cancelled run and a pull request, and reads the one before', () => {
    const { state, bin } = setup()
    const table: Table = { ...red, runs: [run(905, 'cancelled'), run(904, 'failure', { event: 'pull_request' }), run(900, 'failure')] }
    expect(board(table, 'SessionStart', state, bin)).toContain('run 900')
  })
})

// The board's Inbox read runs in the background and fills a copy every session
// shares, so the hook never waits on loading the workspace (6 to 10 s on a busy
// Mac, longer than the hook's own limit).
describe('the session board: the Inbox', () => {
  const quiet: Table = { notes: [], runs: [], jobs: [], annotations: [] }
  const copy = (state: string): string => path.join(state, 'inbox.json')
  const lock = (state: string): string => path.join(state, 'inbox.lock')
  const writeCopy = (state: string, ageMs: number, rows: Record<string, string> | null): void =>
    writeFileSync(copy(state), JSON.stringify({ read: Date.now() - ageMs, rows }))
  const readCopy = (state: string): { rows: Record<string, string> | null } | null => {
    try {
      return JSON.parse(readFileSync(copy(state), 'utf8')) as { rows: Record<string, string> | null }
    } catch {
      return null // why: the background read has not finished
    }
  }
  /** Waits for the background read, which outlives the hook by design. */
  async function until(done: () => boolean): Promise<void> {
    const end = Date.now() + 20_000
    while (!done()) {
      if (Date.now() > end) throw new Error('the background read never finished')
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  it("names a fresh copy's rows once, and starts no read", () => {
    const { state, bin } = setup()
    const starts = path.join(state, 'starts.txt')
    writeCopy(state, 0, { '01a1b2c3': 'an invented row' })
    const first = board(quiet, 'SessionStart', state, bin, { FAKE_INBOX_STARTS: starts })
    expect(first).toContain('Inbox: 1 row(s) the user wrote that this session has not seen.')
    expect(first).toContain('- 01a1b2c3 an invented row')
    expect(board(quiet, 'UserPromptSubmit', state, bin, { FAKE_INBOX_STARTS: starts })).not.toContain('Inbox:')
    expect(existsSync(starts)).toBe(false)
  })

  it('reads in the background, one read at a time, and names its rows at the next look', async () => {
    const { state, bin } = setup()
    const gate = path.join(state, 'gate')
    const starts = path.join(state, 'starts.txt')
    const env = { FAKE_INBOX: '01d4e5f6 a row read in the background\n', FAKE_INBOX_GATE: gate, FAKE_INBOX_STARTS: starts }
    try {
      expect(board(quiet, 'SessionStart', state, bin, env)).not.toContain('Inbox:')
      await until(() => existsSync(starts))
      // the hook came back while the read waits on the gate, and a second look starts no second read
      expect(readCopy(state)).toBeNull()
      expect(board(quiet, 'UserPromptSubmit', state, bin, env)).not.toContain('Inbox:')
    } finally {
      writeFileSync(gate, '')
    }
    await until(() => readCopy(state) !== null && !existsSync(lock(state)))
    expect(readFileSync(starts, 'utf8')).toBe('read\n')
    expect(board(quiet, 'UserPromptSubmit', state, bin, env)).toContain('- 01d4e5f6 a row read in the background')
  }, 30_000)

  it('names no rows from a stale copy, and a failed read leaves the rows unknown', async () => {
    const { state, bin } = setup()
    writeCopy(state, 11 * 60_000, { '01a1b2c3': 'a row filed since' })
    expect(board(quiet, 'SessionStart', state, bin)).not.toContain('Inbox:')
    await until(() => readCopy(state)?.rows === null && !existsSync(lock(state)))
  }, 30_000)

  it("takes back a killed read's lock", async () => {
    const { state, bin } = setup()
    writeFileSync(lock(state), '')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock(state), old, old)
    board(quiet, 'SessionStart', state, bin, { FAKE_INBOX: '01a1b2c3 a row after a killed read\n' })
    await until(() => readCopy(state)?.rows?.['01a1b2c3'] === 'a row after a killed read' && !existsSync(lock(state)))
  }, 30_000)
})
