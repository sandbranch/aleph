import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceRecord } from '@aleph/shared'
import { makeDeviceStatement, newSeed, publicKeyOf, wordsOf } from '@aleph/identity'
import { closeScans, keptScans } from './folder-scan'
import { readState, UNREADABLE } from './store'
import { approveNew, filesIn, identityFolder, personOf, plant, restart, seedOfText, setUp, sharedWorld, viewIn, type TestComputer } from './test-support'

// A recovery held against what the computer knows (docs/plans/n1-review2-fixes.md,
// section 4.6, DF6): the typed key against the person `state.json` names, else
// against the open workspace's folder, and nothing is written before the
// person chooses to go on. Fixed test values: hashes of fixed texts.

const BEA = seedOfText('aleph test person 2')
const CAI = seedOfText('aleph test person 3')
const BEA_WORDS = wordsOf(BEA).join(' ')
const BEA_KEY = publicKeyOf(BEA)
const CAI_WORDS = wordsOf(CAI).join(' ')
const CAI_KEY = publicKeyOf(CAI)

const T0 = Date.parse('2026-12-23T10:00:00Z')
let now = T0
const clock = (): number => now

const roots: string[] = []
const world = (): ReturnType<typeof sharedWorld> => sharedWorld(roots, clock)
afterEach(() => {
  vi.restoreAllMocks()
  closeScans()
  expect(keptScans()).toBe(0)
  now = T0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** The person folders of the workspace's identity folder. */
const personsIn = (ws: string): string[] => filesIn(identityFolder(ws)).filter((name) => /^[0-9a-f]{64}$/.test(name))

/** What this computer's app data holds that a recovery writes, byte for byte. */
const filesOf = (computer: TestComputer): Record<string, string | null> =>
  Object.fromEntries(
    ['person.sealed', 'device.sealed', 'state.json', 'known.json', 'keystore.json'].map((name) => {
      const path = join(computer.dir, name)
      return [name, existsSync(path) ? readFileSync(path, 'utf8') : null]
    }),
  )

/** A record of `seed`'s person for a device of its own, as anyone could plant it, signed by that person. */
function recordFor(seed: Uint8Array, name: string): DeviceRecord {
  const device = publicKeyOf(newSeed())
  return { v: 1, statement: makeDeviceStatement(seed, device, now), name, platform: 'mac', seal: null }
}

describe('a computer whose keys can’t be read, or that was removed, holds the typed key against its own identity', () => {
  it('another identity’s words write nothing and answer both keys, however the keys became unreadable', async () => {
    const { ws, computer, options } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const person = personOf(a)
    // The review's probe 5: a damaged `device.sealed`, and a valid sheet that is not Ana's.
    writeFileSync(join(a.dir, 'device.sealed'), '{}')
    const damaged = await restart(a, options('Ana’s desktop'), a.safeStorage)
    expect(await damaged.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    const before = filesOf(a)
    expect(await damaged.recover(BEA_WORDS, null, false)).toEqual({
      ok: false,
      reason: 'other-identity',
      other: { typed: BEA_KEY, expected: person, of: 'computer' },
    })
    expect(filesOf(a)).toEqual(before)
    expect(personsIn(ws)).toEqual([person])
  })

  it('goes on with the same call when the person says so: the typed identity starts here, and no key is marked earlier', async () => {
    const { ws, computer, options } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const person = personOf(a)
    writeFileSync(join(a.dir, 'device.sealed'), '{}')
    const damaged = await restart(a, options('Ana’s desktop'), a.safeStorage)
    expect(await damaged.recover(BEA_WORDS, null, false)).toMatchObject({ ok: false, reason: 'other-identity' })
    expect(await damaged.recover(BEA_WORDS, null, true)).toEqual({ ok: true })
    expect(personOf(a)).toBe(BEA_KEY)
    const state = readState(a.dir)
    expect(state !== null && state !== UNREADABLE && state.earlier).toEqual([])
    const view = viewIn(await damaged.state(), 'ready')
    expect(view).toMatchObject({ person: BEA_KEY, holdsKey: true })
    expect(view.devices.filter((row) => row.earlier)).toEqual([])
    expect(personsIn(ws).sort()).toEqual([person, BEA_KEY].sort())
  })

  it('its own identity’s words still recover it, and keep the earlier key marked', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const before = readState(a.dir)
    if (before === null || before === UNREADABLE) throw new Error('no identity')
    const reset = await restart(a, options('Ana’s desktop'))
    expect(await reset.recover(words.join(' '), null, false)).toEqual({ ok: true })
    const recovered = viewIn(await reset.state(), 'ready')
    expect(recovered.person).toBe(before.person)
    expect(recovered.devices.map((row) => [row.thisDevice, row.earlier])).toEqual([
      [true, false],
      [false, true],
    ])
  })

  it('a removed computer recovers with its own person’s words and a new device key, and another identity’s words write nothing', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const words = await setUp(a)
    const laptop = await approveNew(a, b)
    expect(await a.service.remove(laptop)).toEqual({ ok: true })
    await b.service.tick()
    expect(viewIn(await b.service.state(), 'removed').holdsKey).toBe(false)
    const before = filesOf(b)
    expect(await b.service.recover(BEA_WORDS, null, false)).toEqual({
      ok: false,
      reason: 'other-identity',
      other: { typed: BEA_KEY, expected: personOf(a), of: 'computer' },
    })
    expect(filesOf(b)).toEqual(before)
    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    const ready = viewIn(await b.service.state(), 'ready')
    expect(ready.person).toBe(personOf(a))
    expect(ready.devices.find((row) => row.thisDevice)?.device).not.toBe(laptop)
  })

  it('a removed computer that holds the key keeps it until the person goes on, and `other` true then replaces it with the typed identity’s', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const words = await setUp(a)
    const laptop = await approveNew(a, b)
    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    // Another computer of Ana's removes the laptop's first key and the laptop learns of it.
    await a.service.tick()
    expect(await a.service.remove(laptop)).toEqual({ ok: true })
    await b.service.tick()
    const removed = viewIn(await b.service.state(), 'removed')
    expect(removed.holdsKey).toBe(true)
    const before = filesOf(b)
    expect(await b.service.recover(BEA_WORDS, null, false)).toMatchObject({ ok: false, reason: 'other-identity', other: { of: 'computer' } })
    expect(filesOf(b)).toEqual(before)
    expect(await b.service.recover(BEA_WORDS, null, true)).toEqual({ ok: true })
    expect(personOf(b)).toBe(BEA_KEY)
  })
})

describe('a computer with an identity that stands', () => {
  it('keeps its key here too with its own person’s words, and answers another’s with no way past it', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const words = await setUp(a)
    await approveNew(a, b)
    const before = filesOf(b)
    for (const other of [false, true]) {
      expect(await b.service.recover(BEA_WORDS, null, other)).toEqual({ ok: false, reason: 'other-identity' })
      expect(filesOf(b)).toEqual(before)
    }
    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    expect(existsSync(join(b.dir, 'person.sealed'))).toBe(true)
  })
})

describe('a computer with no identity holds the typed key against the workspace', () => {
  it('a workspace that holds Ana’s identity answers another identity’s words with both keys, and takes Ana’s', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const fresh = computer('Ana’s tablet')
    expect(await fresh.service.recover(BEA_WORDS, null, false)).toEqual({
      ok: false,
      reason: 'other-identity',
      other: { typed: BEA_KEY, expected: personOf(a), of: 'workspace' },
    })
    expect(readState(fresh.dir)).toBeNull()
    expect(filesIn(fresh.dir)).toEqual([])
    expect(personsIn(ws)).toEqual([personOf(a)])
    expect(await fresh.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    expect(personOf(fresh)).toBe(personOf(a))
  })

  it('goes on at the person’s word, and the typed identity starts here', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const fresh = computer('Bea’s desktop')
    expect(await fresh.service.recover(BEA_WORDS, null, false)).toMatchObject({ ok: false, reason: 'other-identity' })
    expect(await fresh.service.recover(BEA_WORDS, null, true)).toEqual({ ok: true })
    expect(personOf(fresh)).toBe(BEA_KEY)
  })

  it('takes the words of an identity that has a record in the workspace, though another one has too', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const record = recordFor(BEA, 'Bea’s desktop')
    plant(ws, [BEA_KEY, 'devices', `${record.statement.subject}.json`], record)
    const fresh = computer('Bea’s laptop')
    expect(await fresh.service.recover(BEA_WORDS, null, false)).toEqual({ ok: true })
    expect(personOf(fresh)).toBe(BEA_KEY)
  })

  it('names no single identity when the workspace holds two, and still stops', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const record = recordFor(BEA, 'Bea’s desktop')
    plant(ws, [BEA_KEY, 'devices', `${record.statement.subject}.json`], record)
    const fresh = computer('Cai’s desktop')
    expect(await fresh.service.recover(CAI_WORDS, null, false)).toEqual({
      ok: false,
      reason: 'other-identity',
      other: { typed: CAI_KEY, expected: null, of: 'workspace' },
    })
    expect(readState(fresh.dir)).toBeNull()
  })

  it('takes any valid sheet in a workspace with no identity, and with no workspace open', async () => {
    const { computer } = world()
    const empty = computer('Bea’s desktop')
    expect(await empty.service.recover(BEA_WORDS, null, false)).toEqual({ ok: true })
    expect(personOf(empty)).toBe(BEA_KEY)
    const closed = computer('Cai’s desktop', { workspace: () => null })
    expect(await closed.service.recover(CAI_WORDS, null, false)).toEqual({ ok: true })
    expect(personOf(closed)).toBe(CAI_KEY)
  })
})

describe('keys that can’t be read are read again', () => {
  it('a damaged device key put back reads as ready at the next ask for the state, with no restart', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const file = join(a.dir, 'device.sealed')
    const sealed = readFileSync(file, 'utf8')
    writeFileSync(file, '{}')
    const restarted = await restart(a, options('Ana’s desktop'), a.safeStorage)
    expect(await restarted.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    writeFileSync(file, sealed)
    expect(viewIn(await restarted.state(), 'ready').person).toBe(personOf(a))
  })

  it('the timer’s ticks don’t open the key store again after it refused', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    writeFileSync(join(a.dir, 'device.sealed'), '{}')
    const restarted = await restart(a, options('Ana’s desktop'), a.safeStorage)
    const opened = (): number => a.safeStorage.calls.filter((call) => call === 'decryptStringAsync').length
    const first = opened()
    await restarted.tick()
    const afterFirst = opened()
    expect(afterFirst - first).toBeLessThanOrEqual(1)
    for (let i = 0; i < 4; i++) await restarted.tick()
    expect(opened()).toBe(afterFirst)
  })
})
