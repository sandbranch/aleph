// The file that runs in production (the N3 plan's D28): the bundle is made, started on its own
// in a folder with no `node_modules`, asked who it is and stopped, and it refuses to start
// without its address. Every value is invented.

import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'

const PACKAGE = path.resolve(import.meta.dirname, '..')
/** How long the started file has to answer. */
const START_MS = 10_000

const folder = mkdtempSync(path.join(tmpdir(), 'aleph-bundle-'))
const bundle = path.join(folder, 'instance.mjs')
let running: ChildProcess | undefined

/** A port nothing listens on now, for the instance to take. */
async function freePort(): Promise<number> {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo
  probe.close()
  await once(probe, 'close')
  return port
}

/** Stops the instance by its pid, and waits until it has ended. */
async function stop(): Promise<void> {
  if (running?.exitCode !== null || running.signalCode !== null) return
  const ended = once(running, 'exit')
  running.kill('SIGTERM')
  await ended
}

/** Waits for `/health` at `origin`, and fails with what the instance printed when it never answers. */
async function healthy(origin: string, printed: () => string): Promise<void> {
  const until = performance.now() + START_MS
  while (performance.now() < until) {
    // why: a refused connection is what a server that hasn't begun to listen answers.
    const answer = await fetch(`${origin}/health`).catch(() => undefined)
    if (answer?.ok === true) return
    await pause(50)
  }
  throw new Error(`The instance didn't answer within ${START_MS} ms:\n${printed()}`)
}

beforeAll(() => {
  execFileSync(process.execPath, ['scripts/bundle.mjs', bundle], { cwd: PACKAGE })
})

afterAll(async () => {
  await stop()
  rmSync(folder, { recursive: true, force: true })
})

it(
  'starts from the one file and says which domain it serves',
  async () => {
    const port = await freePort()
    const origin = `http://127.0.0.1:${port}`
    let printed = ''
    running = spawn(process.execPath, [bundle], {
      cwd: folder,
      env: {
        PORT: String(port),
        HOST: '127.0.0.1',
        ALEPH_PUBLIC_ORIGIN: `http://localhost:${port}`,
        ALEPH_DATA_DIR: path.join(folder, 'data'),
        ALEPH_SOURCE_URL: 'https://example.org/source',
      },
    })
    for (const stream of [running.stdout, running.stderr]) stream?.on('data', (text: Buffer) => (printed += text.toString()))

    await healthy(origin, () => printed)
    const answer = await fetch(`${origin}/v1/instance`)

    expect(await answer.json()).toMatchObject({ domain: `localhost:${port}` })
    await stop()
  },
  2 * START_MS,
)

it('refuses to start without its public address, and names the variable', () => {
  const run = spawnSync(process.execPath, [bundle], {
    cwd: folder,
    env: { ALEPH_DATA_DIR: path.join(folder, 'refused'), ALEPH_SOURCE_URL: 'https://example.org/source' },
    encoding: 'utf8',
    timeout: START_MS,
  })

  expect(run.status).toBe(1)
  expect(run.stderr).toContain("ALEPH_PUBLIC_ORIGIN isn't set.")
})
