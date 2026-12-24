// The unit-test guard (packages/desktop/scripts/vitest-guarded.sh): the runs
// that wait are served in the order they came, a waiter that died leaves no
// ticket in the way, a second run takes slot 2 only when memory allows, and the
// full suite runs alone (macedotavares/aleph-backlog#1895). The full suite goes
// a shard at a time, each on the workers the Mac has to spare as it starts,
// with the line served between shards (macedotavares/aleph-backlog#1965). A run
// that makes no progress is stopped, so that it gives its slot back
// (macedotavares/aleph-backlog#1997). Each case copies the script into a
// temporary folder beside a fake vitest that holds its slot until the test
// releases it, and points the script at a lock root in that folder, so the
// Mac's own lock is never read or written.

import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT = path.join(root, 'packages/desktop/scripts/vitest-guarded.sh')

// Asked to list, it prints the files the test gave it, as vitest does. Run, it
// takes its last argument for its name, writes what it was given and when it
// starts and ends, and waits for its release file, whose number is its exit
// status. A file the test calls \`heavy.test.ts\` holds 200 MB on two workers.
// `stuck.test.ts` hangs: it prints nothing, uses next to no CPU, and neither it
// nor its child heeds SIGTERM. `chatty.test.ts` prints for 10 s, and
// `busy.test.ts` works for 10 s and prints nothing.
// A run a failed case left behind ends once its folder is gone.
const FAKE_VITEST = `#!/bin/bash
if [ "$1" = list ]; then sed 's/^/[main] /' "$GUARD_FILES"; exit; fi
for name; do :; done
workers=""
files=()
for arg; do
  case "$arg" in run) ;; --maxWorkers=*) workers=\${arg#*=} ;; --*) ;; *) files+=("$arg") ;; esac
done
echo "workers $workers \${files[*]}" >> "$GUARD_TRACE"
echo "start $name" >> "$GUARD_TRACE"
if [ "$name" = heavy.test.ts ] && [ "$workers" = 2 ]; then perl -e 'my $held = "a" x 200_000_000; sleep 30'; fi
if [ "$name" = stuck.test.ts ]; then
  trap '' TERM
  while [ -d "$GUARD_RELEASE" ] && [ ! -e "$GUARD_RELEASE/$name" ]; do sleep 1; done &
  echo "pids $$ $!" >> "$GUARD_TRACE"
  wait
  exit 1
fi
if [ "$name" = chatty.test.ts ]; then
  for ((i = 0; i < 50; i++)); do echo "working $i"; sleep 0.2; done
  echo "end $name" >> "$GUARD_TRACE"
  exit 0
fi
if [ "$name" = busy.test.ts ]; then
  perl -e '$end = time + 10; 1 while time < $end'
  echo "end $name" >> "$GUARD_TRACE"
  exit 0
fi
until [ -e "$GUARD_RELEASE/$name" ]; do [ -d "$GUARD_RELEASE" ] || exit; sleep 0.05; done
echo "end $name" >> "$GUARD_TRACE"
exit $(($(cat "$GUARD_RELEASE/$name")))
`

// Long enough for a waiter to try a dozen times at the test's pace of 50 ms.
const A_DOZEN_TRIES = 600

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what: string, check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited ${String(ms)} ms for ${what}`)
    await pause(25)
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const exited = (child: ChildProcess): Promise<number | null> =>
  child.exitCode !== null || child.signalCode !== null ? Promise.resolve(child.exitCode) : new Promise((resolve) => child.once('exit', (code) => resolve(code)))

function bench() {
  const dir = mkdtempSync(path.join(tmpdir(), 'aleph-guard-'))
  const app = path.join(dir, 'app')
  mkdirSync(path.join(app, 'scripts'), { recursive: true })
  mkdirSync(path.join(app, 'node_modules/.bin'), { recursive: true })
  mkdirSync(path.join(dir, 'release'))
  mkdirSync(path.join(dir, 'tmp'))
  copyFileSync(SCRIPT, path.join(app, 'scripts/vitest-guarded.sh'))
  writeFileSync(path.join(app, 'node_modules/.bin/vitest'), FAKE_VITEST)
  chmodSync(path.join(app, 'node_modules/.bin/vitest'), 0o755)

  const lock = path.join(dir, 'lock')
  const queue = `${lock}.queue`
  const trace = path.join(dir, 'trace')
  const runs = new Map<string, ChildProcess>()
  const free = (percent: number): void => writeFileSync(path.join(dir, 'free'), `${String(percent)}\n`)
  free(10)
  const load = (average: number): void => writeFileSync(path.join(dir, 'load'), `${String(average)}\n`)
  load(0)
  const extra: Record<string, string> = {}
  const lines = (word: string): string[] =>
    existsSync(trace)
      ? readFileSync(trace, 'utf8')
          .split('\n')
          .filter((l) => l.startsWith(`${word} `))
          .map((l) => l.slice(word.length + 1))
      : []

  return {
    lock,
    free,
    load,
    /** The seconds without progress after which the guard stops a run. */
    stallAfter(seconds: number): void {
      extra.ALEPH_VITEST_STALL_SECONDS = String(seconds)
    },
    /** The guard's log of a run, which it keeps when the run fails. */
    log: (child: ChildProcess): string => readFileSync(path.join(dir, 'tmp', `aleph-vitest-${String(child.pid)}.log`), 'utf8'),
    /** The stuck stand-in's process and its child. */
    stuckPids: (): number[] => lines('pids').flatMap((l) => l.split(' ').map(Number)),
    ended: (): string[] => lines('end'),
    /** The files the full suite lists, a shard each, with any other setting of the script. */
    suite(files: string[], settings: Record<string, string> = {}): void {
      writeFileSync(path.join(dir, 'files'), files.map((f) => `${f}\n`).join(''))
      Object.assign(extra, { ALEPH_GUARD_SHARD_FILES: '1', ...settings })
    },
    /** Runs the guard with these arguments, under a name the test knows it by. */
    run(name: string, ...args: string[]): ChildProcess {
      const child = spawn('bash', [path.join(app, 'scripts/vitest-guarded.sh'), ...args], {
        env: {
          ...process.env,
          ALEPH_GUARD_LOCK: lock,
          ALEPH_GUARD_FREE_FILE: path.join(dir, 'free'),
          ALEPH_GUARD_LOAD_FILE: path.join(dir, 'load'),
          ALEPH_GUARD_POLL: '0.05',
          TMPDIR: path.join(dir, 'tmp'),
          GUARD_TRACE: trace,
          GUARD_RELEASE: path.join(dir, 'release'),
          GUARD_FILES: path.join(dir, 'files'),
          ...extra,
        },
        stdio: 'ignore',
      })
      runs.set(name, child)
      return child
    },
    start(name: string, ...flags: string[]): ChildProcess {
      return this.run(name, ...flags, name)
    },
    release: (name: string, status = 0): void => writeFileSync(path.join(dir, 'release', name), String(status)),
    started: (): string[] => lines('start'),
    /** Each vitest run's workers and the files it was given. */
    workers: (): string[] => lines('workers'),
    tickets: (): string[] => (existsSync(queue) ? readdirSync(queue).sort() : []),
    holder: (slot: 1 | 2): number | undefined => {
      const file = path.join(slot === 1 ? lock : `${lock}.2`, 'pid')
      return existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) : undefined
    },
    async close(): Promise<void> {
      const files = existsSync(path.join(dir, 'files')) ? readFileSync(path.join(dir, 'files'), 'utf8').split('\n').filter(Boolean) : []
      for (const name of [...runs.keys(), ...files]) writeFileSync(path.join(dir, 'release', name), '')
      await Promise.race([Promise.all([...runs.values()].map(exited)), pause(5_000)])
      for (const child of runs.values()) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('the unit-test guard', () => {
  let open: ReturnType<typeof bench> | undefined
  const setUp = (): ReturnType<typeof bench> => (open = bench())
  afterEach(async () => {
    await open?.close()
    open = undefined
  })

  it('serves the runs that wait in the order they came', async () => {
    const g = setUp()
    const first = g.start('first')
    await until('the first run to start', () => g.started().length === 1)
    expect(g.holder(1)).toBe(first.pid)

    // Started one after another, each once the one before holds its ticket.
    const waiting = ['second', 'third', 'fourth']
    const runs: ChildProcess[] = []
    for (const [i, name] of waiting.entries()) {
      runs.push(g.start(name))
      await until(`${name}'s ticket`, () => g.tickets().length === i + 1)
    }

    let going = 'first'
    for (const [i, name] of waiting.entries()) {
      g.release(going)
      await until(`${name} to start`, () => g.started().length === i + 2)
      expect(g.started()).toEqual(['first', ...waiting.slice(0, i + 1)])
      expect(g.holder(1)).toBe(runs[i]?.pid)
      going = name
    }
    g.release(going)
    expect(await Promise.all([first, ...runs].map(exited))).toEqual([0, 0, 0, 0])
    expect(g.tickets()).toEqual([])
    expect(existsSync(g.lock)).toBe(false)
  }, 30_000)

  it('clears the ticket of a waiter that died, so the line moves on, and a stopped waiter takes its own ticket away', async () => {
    const g = setUp()
    g.start('holder')
    await until('the holder to start', () => g.started().length === 1)
    const dead = g.start('dead')
    await until("the dead waiter's ticket", () => g.tickets().length === 1)
    const next = g.start('next')
    await until("the next waiter's ticket", () => g.tickets().length === 2)

    // SIGKILL runs no trap, so the dead waiter's ticket stays for others to clear.
    dead.kill('SIGKILL')
    await exited(dead)
    g.release('holder')
    await until('the next waiter to start', () => g.started().length === 2)
    expect(g.started()).toEqual(['holder', 'next'])
    expect(g.holder(1)).toBe(next.pid)
    expect(g.tickets()).toEqual([])

    // Nobody else waits now, so only the stopped waiter's trap can remove its ticket.
    const stopped = g.start('stopped')
    await until("the stopped waiter's ticket", () => g.tickets().length === 1)
    stopped.kill('SIGTERM')
    expect(await exited(stopped)).toBe(143)
    expect(g.tickets()).toEqual([])
    expect(g.started()).toEqual(['holder', 'next'])
  }, 30_000)

  it('takes slot 2 only when memory allows, and runs the full suite alone', async () => {
    const g = setUp()
    g.free(30)
    const one = g.start('one')
    await until('the first run to start', () => g.started().length === 1)
    const two = g.start('two')
    await until("the second run's ticket", () => g.tickets().length === 1)
    await pause(A_DOZEN_TRIES)
    expect(g.started()).toEqual(['one'])
    expect(existsSync(`${g.lock}.2`)).toBe(false)

    g.free(40)
    await until('the second run to take slot 2', () => g.started().length === 2)
    expect(g.holder(1)).toBe(one.pid)
    expect(g.holder(2)).toBe(two.pid)

    // The full suite waits for slot 2 to empty, even with slot 1 free.
    const full = g.start('full', '--full')
    await until("the full run's ticket", () => g.tickets().length === 1)
    g.release('one')
    await exited(one)
    await pause(A_DOZEN_TRIES)
    expect(g.started()).toEqual(['one', 'two'])
    expect(existsSync(g.lock)).toBe(false)

    g.release('two')
    await until('the full run to start', () => g.started().length === 3)
    expect(g.holder(1)).toBe(full.pid)
    expect(existsSync(path.join(g.lock, 'full'))).toBe(true)

    // With memory free, a run still waits beside the full suite.
    const after = g.start('after')
    await until("the last run's ticket", () => g.tickets().length === 1)
    await pause(A_DOZEN_TRIES)
    expect(g.started()).toEqual(['one', 'two', 'full'])
    expect(existsSync(`${g.lock}.2`)).toBe(false)

    g.release('full')
    await until('the last run to start', () => g.started().length === 4)
    expect(g.holder(1)).toBe(after.pid)
    g.release('after')
    expect(await Promise.all([two, full, after].map(exited))).toEqual([0, 0, 0])
  }, 30_000)

  it('runs the full suite a shard at a time, on two workers when the Mac has them to spare, and serves the line between shards', async () => {
    const g = setUp()
    g.suite(['a.test.ts', 'b.test.ts', 'c.test.ts'])
    g.free(60)
    g.load(1000)
    const full = g.run('full', '--full', '--testTimeout=60000')
    await until('the first shard to start', () => g.started().length === 1)
    expect(g.holder(1)).toBe(full.pid)
    expect(existsSync(path.join(g.lock, 'full'))).toBe(true)

    // A run that comes during a shard goes before the next one, and the next one waits for it.
    const other = g.start('other')
    await until("the other run's ticket", () => g.tickets().length === 1)
    g.load(0)
    g.release('a.test.ts')
    await until('the other run to start', () => g.started().length === 2)
    expect(g.started()).toEqual(['a.test.ts', 'other'])
    expect(g.holder(1)).toBe(other.pid)
    await until("the full run's new ticket", () => g.tickets().length === 1)
    await pause(A_DOZEN_TRIES)
    expect(g.started()).toEqual(['a.test.ts', 'other'])
    expect(existsSync(`${g.lock}.2`)).toBe(false)

    g.release('other')
    await until('the second shard to start', () => g.started().length === 3)
    expect(g.holder(1)).toBe(full.pid)

    // Memory short of the line: the last shard goes on one worker.
    g.free(39)
    g.release('b.test.ts')
    await until('the third shard to start', () => g.started().length === 4)
    g.release('c.test.ts')
    expect(await Promise.all([full, other].map(exited))).toEqual([0, 0])
    expect(g.workers()).toEqual(['1 a.test.ts', '2 other', '2 b.test.ts', '1 c.test.ts'])
    expect(g.tickets()).toEqual([])
    expect(existsSync(g.lock)).toBe(false)
  }, 30_000)

  it("runs the shards after one that failed, and ends with that one's exit status", async () => {
    const g = setUp()
    g.suite(['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts', 'e.test.ts'], { ALEPH_GUARD_SHARD_FILES: '2' })
    g.release('d.test.ts')
    g.release('e.test.ts', 1)
    g.release('c.test.ts')
    // Three shards, the files dealt in turn: a and d, b and e, c.
    const full = g.run('full', '--full')
    expect(await exited(full)).toBe(1)
    expect(g.workers()).toEqual(['1 a.test.ts d.test.ts', '1 b.test.ts e.test.ts', '1 c.test.ts'])
  }, 30_000)

  it('stops the full suite when a shard is ended by a signal', async () => {
    const g = setUp()
    g.suite(['a.test.ts', 'b.test.ts'])
    g.release('a.test.ts', 143)
    const full = g.run('full', '--full')
    expect(await exited(full)).toBe(143)
    expect(g.started()).toEqual(['a.test.ts'])
    expect(existsSync(g.lock)).toBe(false)
  }, 30_000)

  it('runs a shard again on one worker when the watchdog stops it on two', async () => {
    const g = setUp()
    g.suite(['heavy.test.ts', 'light.test.ts'], { ALEPH_GUARD_LIMIT_KB: '100000' })
    g.free(60)
    g.release('heavy.test.ts')
    g.release('light.test.ts')
    const full = g.run('full', '--full')
    expect(await exited(full)).toBe(0)
    expect(g.workers()).toEqual(['2 heavy.test.ts', '1 heavy.test.ts', '2 light.test.ts'])
  }, 30_000)

  it('stops a run that makes no progress, its child too, names the files it held and gives its slot to the next run', async () => {
    const g = setUp()
    g.stallAfter(3)
    const stuck = g.start('stuck.test.ts')
    await until('the stuck run to start', () => g.stuckPids().length === 2)
    const next = g.start('next')
    await until("the next run's ticket", () => g.tickets().length === 1)

    await until('the next run to start', () => g.started().length === 2, 20_000)
    expect(await exited(stuck)).toBe(124)
    expect(g.holder(1)).toBe(next.pid)
    expect(g.stuckPids().filter(alive)).toEqual([])
    expect(g.log(stuck)).toContain('WATCHDOG: the run made no progress for 3 s and was stopped; it held: stuck.test.ts\n')
    g.release('next')
    expect(await exited(next)).toBe(0)
  }, 30_000)

  it('counts a shard that made no progress as a failed one, and runs the shards after it', async () => {
    const g = setUp()
    g.suite(['stuck.test.ts', 'b.test.ts'])
    g.stallAfter(3)
    g.free(60)
    g.release('b.test.ts')
    const full = g.run('full', '--full')
    expect(await exited(full)).toBe(124)
    // A stalled shard on two workers is not run again on one, as one past the memory line is.
    expect(g.workers()).toEqual(['2 stuck.test.ts', '2 b.test.ts'])
    expect(g.log(full)).toContain('it held: stuck.test.ts\n')
    expect(g.log(full)).toContain('full suite: failed in shard(s) 1 of 2\n')
  }, 30_000)

  it('never stops a run that keeps printing, or one that keeps working in silence', async () => {
    const g = setUp()
    g.stallAfter(4)
    g.free(60)
    const runs = [g.start('chatty.test.ts'), g.start('busy.test.ts')]
    expect(await Promise.all(runs.map(exited))).toEqual([0, 0])
    expect(g.ended().sort()).toEqual(['busy.test.ts', 'chatty.test.ts'])
  }, 45_000)

  it('keeps a full suite whose report must cover every file in one run on one worker', async () => {
    const g = setUp()
    g.suite(['a.test.ts', 'b.test.ts'])
    g.free(60)
    g.release('--coverage')
    const full = g.run('full', '--full', '--coverage')
    expect(await exited(full)).toBe(0)
    expect(g.workers()).toEqual(['1 '])
  }, 30_000)
})
