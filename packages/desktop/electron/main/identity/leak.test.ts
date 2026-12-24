import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seedOf } from '@aleph/identity'
import { chooseStore, type KeyStore } from './key-store'
import { closeScans, keptScans } from './folder-scan'
import { openSealed, readKeystore, UNREADABLE } from './store'
import { FakeSafeStorage, testComputer, viewIn, type TestComputer } from './test-support'

// No secret reaches the workspace's folder, a file in app data, or a log
// (docs/plans/n1-identity.md, section 6): the whole life of an identity runs
// with the console captured, then every file and every captured line is read
// for the seeds, the sheet's words, the approval words and the passphrase.
// Of the five words a new computer shows, the first is public (it names the
// request's file), so the run looked for is the four secret words after it.

const PASSPHRASE = 'ana-test-passphrase'
const T0 = Date.parse('2026-12-23T10:00:00Z')
const roots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  closeScans()
  expect(keptScans()).toBe(0)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

/** A seed as raw bytes and in each text form it could take. */
function seedForms(seed: Uint8Array): { raw: Buffer; texts: string[] } {
  const raw = Buffer.from(seed)
  return { raw, texts: [raw.toString('hex'), raw.toString('base64'), raw.toString('base64url'), raw.toString('latin1')] }
}

/** Text with every run of characters that aren't letters as one space, so a run of words reads the same whatever separates them. */
const lettersOnly = (text: string): string => ` ${text.toLowerCase().replace(/[^a-z]+/g, ' ')} `

/** Every run of `size` neighbouring words of `words`, as `lettersOnly` writes them. */
function runsOf(words: readonly string[], size: number): string[] {
  const runs: string[] = []
  for (let start = 0; start + size <= words.length; start++) runs.push(` ${words.slice(start, start + size).join(' ')} `)
  return runs
}

interface Secrets {
  seeds: Array<{ name: string; raw: Buffer; texts: string[] }>
  runs: Array<{ name: string; run: string }>
  passphrase: string
}

/** What `bytes` gives away of `secrets`, by name. */
function leaksIn(bytes: Buffer, secrets: Secrets): string[] {
  const text = bytes.toString('utf8')
  const letters = lettersOnly(text)
  const found = new Set<string>()
  for (const seed of secrets.seeds) {
    if (bytes.includes(seed.raw) || seed.texts.some((form) => text.includes(form))) found.add(seed.name)
  }
  for (const { name, run } of secrets.runs) if (letters.includes(run)) found.add(name)
  if (text.includes(secrets.passphrase)) found.add('the passphrase')
  return [...found]
}

async function deviceSeed(computer: { dir: string }, store: KeyStore): Promise<Uint8Array> {
  const opened = await openSealed(computer.dir, 'device', store)
  if (!opened.ok) throw new Error(`the device key did not open: ${opened.reason}`)
  const seed = opened.secret.use((bytes) => new Uint8Array(bytes))
  opened.secret.wipe()
  return seed
}

/** The passphrase store a computer recorded, unlocked as the app would unlock it at its next start. */
async function recordedStore(computer: TestComputer): Promise<KeyStore> {
  const recorded = readKeystore(computer.dir)
  const store = await chooseStore({ recorded: recorded === UNREADABLE ? null : recorded, safeStorage: new FakeSafeStorage(), platform: 'darwin', env: {} })
  const unlocked = await store.unlock(PASSPHRASE)
  if (!unlocked.ok) throw new Error(`unlock refused: ${unlocked.reason}`)
  return store
}

describe('what leaves the key store', () => {
  it('no seed, no run of the sheet’s words, no approval words and no passphrase reaches a file or a log', async () => {
    const lines: string[] = []
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args))
      })
    }
    const root = mkdtempSync(join(tmpdir(), 'aleph-identity-leak-'))
    roots.push(root)
    const ws = join(root, 'workspace')
    mkdirSync(ws)
    let now = T0
    const options = { root, workspace: () => ws, clock: () => now }
    const a = testComputer({ ...options, name: 'Ana’s desktop', passphrase: true })
    const b = testComputer({ ...options, name: 'Ana’s laptop' })
    const c = testComputer({ ...options, name: 'Ana’s new desktop', passphrase: true })

    // Set-up and the check of the sheet.
    const made = await a.service.create(PASSPHRASE)
    if (!made.ok) throw new Error(made.reason)
    const asked = await a.service.challenge()
    if (!asked.ok) throw new Error(asked.reason)
    expect(await a.service.confirmSheet(asked.ask.map((place) => made.words[place - 1] ?? ''))).toEqual({ ok: true })
    await a.service.tick()
    // Asking and approving.
    expect(await b.service.ask()).toEqual({ ok: true })
    const request = viewIn(await b.service.view(), 'none').request
    expect(await a.service.approve(request?.words ?? [])).toEqual({ ok: true, name: 'Ana’s laptop' })
    await b.service.tick()
    const device = viewIn(await b.service.state(), 'ready').devices.find((row) => row.thisDevice)?.device ?? ''
    // Removing, then recovering on a third computer.
    now += 60_000
    expect(await a.service.remove(device)).toEqual({ ok: true })
    expect(await c.service.recover(made.words.join(' '), PASSPHRASE, false)).toEqual({ ok: true })
    for (const computer of [a, b, c]) await computer.service.tick()

    const person = seedOf(made.words.join(' '))
    if (!(person instanceof Uint8Array)) throw new Error('the sheet does not read')
    const secrets: Secrets = {
      seeds: [
        { name: 'the person’s seed', ...seedForms(person) },
        { name: 'the first device’s seed', ...seedForms(await deviceSeed(a, await recordedStore(a))) },
        { name: 'the approved device’s seed', ...seedForms(await deviceSeed(b, b.store)) },
        { name: 'the recovered device’s seed', ...seedForms(await deviceSeed(c, await recordedStore(c))) },
      ],
      runs: [
        ...runsOf(made.words, 4).map((run) => ({ name: 'four neighbouring words of the sheet', run })),
        { name: 'the approval words', run: runsOf(request?.words.slice(1) ?? [], 4)[0] ?? '' },
      ],
      passphrase: PASSPHRASE,
    }
    expect(request?.words).toHaveLength(5)

    // The folder holds what the flows wrote: a record of each computer, and the removal.
    const files = filesUnder(root)
    expect(files.filter((file) => file.startsWith(ws)).length).toBeGreaterThanOrEqual(4)
    const leaks = files
      .map((file) => ({ file: file.slice(root.length), leaks: leaksIn(readFileSync(file), secrets) }))
      .filter((entry) => entry.leaks.length > 0)
    expect(leaks).toEqual([])
    expect(lines.filter((line) => leaksIn(Buffer.from(line), secrets).length > 0)).toEqual([])
  })
})
