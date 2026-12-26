// The git Aleph ships, and how it runs (H1, docs/plans/history.md, "The git").
//
// One executable, from the build GitHub Desktop ships (dugite's download):
// the packaged app carries it in Resources/git/bin/git, `pnpm dev` and the
// tests read it from node_modules. It runs with an environment of Aleph's
// own, so nothing in the user's git config (a signing key, hooks, an
// editor) reaches the history, and it never asks for anything.

import { execFile, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { auditGit } from '../audit.js'

export interface Git {
  /**
   * Run a git command against the repo; resolves its output. `date`, in ms,
   * dates a commit it makes; otherwise git's clock does.
   */
  run(args: readonly string[], input?: string, date?: number): Promise<string>
  /** The same, holding the process until it ends: at quit and at a switch. */
  runSync(args: readonly string[], input?: string, date?: number): string
  /** The same, its output as bytes: no text is made of it whole (EA15b part 12). */
  runSyncBytes(args: readonly string[], input?: string): Buffer
  /** Stop a command still running (a repack at quit). */
  stopAll(): void
}

/**
 * Big enough for a version of a large workspace read back whole: git's
 * answer is held whole up to it. `ALEPH_GIT_MAX_OUTPUT` sets another, which
 * a test lowers to meet it.
 */
export const maxOutput = (): number => Number(process.env['ALEPH_GIT_MAX_OUTPUT'] ?? 512 * 1024 * 1024)

/** The first of `candidates` that exists, or null: history is off without one. */
export function locateGit(candidates: readonly string[]): string | null {
  for (const c of candidates) if (existsSync(c)) return c
  return null
}

function gitEnvironment(binary: string, gitDir: string, date?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_DIR: gitDir,
    // Commands git runs itself (a repack runs pack-objects) are this binary.
    GIT_EXEC_PATH: dirname(binary),
    PATH: `${dirname(binary)}:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Aleph',
    GIT_AUTHOR_EMAIL: 'history@aleph.local',
    GIT_COMMITTER_NAME: 'Aleph',
    GIT_COMMITTER_EMAIL: 'history@aleph.local',
    LC_ALL: 'C',
  }
  if (date !== undefined) {
    const stamp = `@${Math.floor(date / 1000)} +0000`
    env['GIT_AUTHOR_DATE'] = stamp
    env['GIT_COMMITTER_DATE'] = stamp
  }
  return env
}

export function createGit(binary: string, gitDir: string): Git {
  const running = new Set<ReturnType<typeof execFile>>()
  return {
    run(args, input, date) {
      const start = performance.now()
      return new Promise((resolve, reject) => {
        const child = execFile(
          binary,
          [...args],
          { env: gitEnvironment(binary, gitDir, date), maxBuffer: maxOutput(), encoding: 'utf8' },
          (err, stdout, stderr) => {
            running.delete(child)
            auditGit(args, performance.now() - start, (input?.length ?? 0) + stdout.length)
            if (err) reject(new Error(`git ${String(args[0])}: ${stderr.trim() || err.message}`))
            else resolve(stdout)
          },
        )
        running.add(child)
        if (input !== undefined) child.stdin?.end(input)
        else child.stdin?.end()
      })
    },
    runSync(args, input, date) {
      const start = performance.now()
      const out = spawnSync(binary, [...args], {
        env: gitEnvironment(binary, gitDir, date),
        input: input ?? '',
        maxBuffer: maxOutput(),
        encoding: 'utf8',
      })
      auditGit(args, performance.now() - start, (input?.length ?? 0) + (out.stdout?.length ?? 0))
      if (out.error) throw out.error
      if (out.status !== 0) throw new Error(`git ${String(args[0])}: ${out.stderr.trim()}`)
      return out.stdout
    },
    runSyncBytes(args, input) {
      const start = performance.now()
      const out = spawnSync(binary, [...args], {
        env: gitEnvironment(binary, gitDir),
        input: input ?? '',
        maxBuffer: maxOutput(),
      })
      auditGit(args, performance.now() - start, (input?.length ?? 0) + (out.stdout?.length ?? 0))
      if (out.error) throw out.error
      if (out.status !== 0) throw new Error(`git ${String(args[0])}: ${out.stderr.toString('utf8').trim()}`)
      return out.stdout
    },
    stopAll() {
      for (const child of running) child.kill()
      running.clear()
    },
  }
}
