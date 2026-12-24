import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLOCK_SKEW_MS, REQUEST_LIFE_MS, type DeviceRecord, type PublicKeyHex } from '@aleph/shared'
import { checkSigned, makeDeviceStatement, makeRequest, publicKeyOf, requestWordOf, sealOf } from '@aleph/identity'
import { APPROVAL_WINDOW_MS } from './asking'
import type { Context } from './context'
import { NAME_BUDGET } from './folder-carrier'
import { closeScans, keptScans } from './folder-scan'
import { readKnown } from './store'
import { tick } from './tick'
import {
  approveNew,
  asks,
  deviceAsking,
  filesIn,
  identityFolder,
  otherThan,
  personOf,
  plant,
  seedOfText,
  setUp,
  sharedWorld,
  signedBy,
  viewIn,
  type TestComputer,
} from './test-support'

// What a computer of the person learns from a folder that someone who can
// write to it has filled with names (docs/plans/n1-review2-fixes.md, section
// 4.2): a device approved elsewhere and its removal, found by a listing that
// goes on where it stopped, and the removal a check needs, found by its path.
// And what a waiting computer finds (section 4.3): its approval, by the one
// path it can name, and what it gives up with its request. And what a
// computer that approves finds (section 4.4): the request at the word its
// person typed, whatever else `requests/` holds.

// The device seeds a new request is made with, when a test queues them; else the package's own.
const seeds = vi.hoisted(() => ({ next: [] as Uint8Array[] }))
vi.mock('@aleph/identity', async (original) => {
  const real = await original<typeof import('@aleph/identity')>()
  return { ...real, newSeed: () => seeds.next.shift() ?? real.newSeed() }
})

// Each path of the folder the service examines and each file it reads.
const files = vi.hoisted(() => ({ examined: [] as string[], read: [] as string[] }))
vi.mock('./folder-file.js', async (original) => {
  const real = await original<typeof import('./folder-file.js')>()
  return {
    ...real,
    fileAt: (path: string) => {
      files.examined.push(path)
      return real.fileAt(path)
    },
    readFileAt: (path: string) => {
      files.read.push(path)
      return real.readFileAt(path)
    },
  }
})

const T0 = Date.parse('2026-12-23T10:00:00Z')
const TICK_MS = 5000
let now = T0
const clock = (): number => now

/** The empty files planted in the person's `devices/`: more than one pass's names, fewer than two. */
const FLOOD = 5000
/** How many keys a later computer tries for one whose record the folder lists past the first pass's names. */
const KEY_TRIES = 40
/** A flooded world takes some seconds to make: 5,000 files, and keys made and checked for three or four computers. */
const FLOODED_MS = 60_000
/** The most folders planted in the identity folder's root to put the person folder past the first pass's names. */
const ROOT_FLOOD_LIMIT = 30_000
/** Whole ticks of two or three computers, run under the Mac's load. */
const TICKS_MS = 30_000
/** The requests planted in `requests/`, each under its own key's word (the review's probe 2). */
const PLANTED_REQUESTS = 500
/** The most keys tried for one whose word is a given word: about 2,048 are needed. */
const WORD_TRIES = 50_000
/** The code key planted requests are made under: no words are behind it, so no typed words prove one. */
const PLANTED_CODE = seedOfText('aleph test planted code key')
/** Four words for an approval that isn't the laptop's. */
const SOME_WORDS = ['abandon', 'ability', 'able', 'about']

const roots: string[] = []
const world = (): ReturnType<typeof sharedWorld> => sharedWorld(roots, clock)
afterEach(() => {
  vi.restoreAllMocks()
  seeds.next.length = 0
  files.examined.length = 0
  files.read.length = 0
  closeScans()
  expect(keptScans()).toBe(0)
  now = T0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  // A root flooded with up to 30,000 folders takes some seconds to remove.
}, FLOODED_MS)

/** Plants `FLOOD` empty files in `dir`, named like nothing the folder holds. */
function flood(dir: string): void {
  for (let n = 0; n < FLOOD; n++) writeFileSync(join(dir, `x${String(n).padStart(5, '0')}`), '')
}

/**
 * `computer` asks with a key whose record the folder `devices` lists past the
 * first `NAME_BUDGET` names, so a listing that starts over at each pass never
 * reaches it. The listing's order is the file system's: the record's place is
 * tried with an empty file of its name. Answers the words.
 */
async function asksListedLate(ws: string, devices: string, computer: TestComputer): Promise<string[]> {
  for (let attempt = 1; ; attempt++) {
    const words = await asks(computer)
    const name = `${deviceAsking(ws, words)}.json`
    writeFileSync(join(devices, name), '')
    const place = readdirSync(devices).indexOf(name)
    rmSync(join(devices, name))
    // A file system that lists new names first never puts it late: the test then holds the fix alone.
    if (place >= NAME_BUDGET || attempt === KEY_TRIES) return words
    const cancelled = await computer.service.cancelAsk()
    if (!cancelled.ok) throw new Error(`cancel refused: ${cancelled.reason}`)
  }
}

/** Ana's desktop, with a tablet and a laptop it approved, the tablet up to date, and the person's `devices/` flooded. */
async function floodedWorld(): Promise<{ ws: string; computer: (name: string) => TestComputer; desk: TestComputer; tablet: TestComputer; devices: string }> {
  const { ws, computer } = world()
  const desk = computer('Ana’s desktop')
  await setUp(desk)
  const tablet = computer('Ana’s tablet')
  await approveNew(desk, tablet)
  await approveNew(desk, computer('Ana’s laptop'))
  await tablet.service.tick()
  const devices = identityFolder(ws, personOf(desk), 'devices')
  flood(devices)
  return { ws, computer, desk, tablet, devices }
}

/** `desk` approves `later` with `words`, both tick, and `desk` removes it and ticks. Answers the later computer's key. */
async function approveThenRemove(ws: string, desk: TestComputer, later: TestComputer, words: string[]): Promise<PublicKeyHex> {
  const device = deviceAsking(ws, words)
  const approved = await desk.service.approve(words)
  if (!approved.ok) throw new Error(`approve refused: ${approved.reason}`)
  await later.service.tick()
  await desk.service.tick()
  const removed = await desk.service.remove(device)
  if (!removed.ok) throw new Error(`remove refused: ${removed.reason}`)
  await desk.service.tick()
  return device
}

/**
 * Plants `FLOOD` folders in the identity folder's root, then more, a thousand
 * at a time, until the root lists `person` past the first `NAME_BUDGET` names,
 * so a listing of the root that starts over at each pass never reaches it.
 * A file system that keeps it early holds the fix alone.
 */
function floodRoot(root: string, person: PublicKeyHex): void {
  const name = (n: number): string => `x${createHash('sha256').update(String(n)).digest('hex').slice(0, 16)}`
  for (let n = 0; n < ROOT_FLOOD_LIMIT; n++) {
    mkdirSync(join(root, name(n)))
    if (n + 1 >= FLOOD && (n + 1) % 1000 === 0 && readdirSync(root).indexOf(person) >= NAME_BUDGET) return
  }
}

const approvalAt = (ws: string, device: PublicKeyHex): string => identityFolder(ws, 'approvals', `${device}.json`)
const deviceKeyOf = (computer: TestComputer): string => join(computer.dir, 'device.sealed')

/** Ana's desktop, set up, and her laptop, asking and approved on the desktop, not yet ticked. */
async function approvedNotTaken(): Promise<{ ws: string; desk: TestComputer; laptop: TestComputer; device: PublicKeyHex; words: string[] }> {
  const { ws, computer } = world()
  const desk = computer('Ana’s desktop')
  await setUp(desk)
  const laptop = computer('Ana’s laptop')
  const words = await asks(laptop)
  const device = deviceAsking(ws, words)
  const approved = await desk.service.approve(words)
  if (!approved.ok) throw new Error(`approve refused: ${approved.reason}`)
  return { ws, desk, laptop, device, words }
}

/** A request signed by `seed`'s own key, as anyone who can write to the folder could make and plant at its word's path. Answers its word. */
function plantRequest(ws: string, seed: Uint8Array, name: string): string {
  const request = makeRequest(seed, PLANTED_CODE, { name, platform: 'mac' }, now)
  const word = requestWordOf(request.device)
  // A new file, so its stat differs from whatever stood at the path.
  rmSync(identityFolder(ws, 'requests', `${word}.json`), { force: true })
  plant(ws, ['requests', `${word}.json`], request)
  return word
}

/** A seed made from fixed texts whose device key's word is `word`. */
function seedWithWord(word: string, label: string): Uint8Array {
  for (let n = 0; n < WORD_TRIES; n++) {
    const seed = seedOfText(`aleph test ${label} ${n}`)
    if (requestWordOf(publicKeyOf(seed)) === word) return seed
  }
  throw new Error(`no key of ${WORD_TRIES} has the word ${word}`)
}

/** Ana's desktop, set up, and her laptop, asking. */
async function laptopAsking(): Promise<{ ws: string; computer: (name: string) => TestComputer; desk: TestComputer; laptop: TestComputer; words: string[] }> {
  const { ws, computer } = world()
  const desk = computer('Ana’s desktop')
  await setUp(desk)
  const laptop = computer('Ana’s laptop')
  return { ws, computer, desk, laptop, words: await asks(laptop) }
}

const knowsDevice = (computer: TestComputer, device: PublicKeyHex): boolean =>
  readKnown(computer.dir).devices.some((record) => record.statement.subject === device)
const knowsRemoval = (computer: TestComputer, device: PublicKeyHex): boolean => readKnown(computer.dir).removals.some((removal) => removal.subject === device)

describe('a folder flooded with names', () => {
  it(
    'lets a computer of the person learn a device approved elsewhere, and its removal, within 3 ticks',
    async () => {
      const { ws, computer, desk, tablet, devices } = await floodedWorld()
      const later = computer('Ana’s later laptop')
      const device = await approveThenRemove(ws, desk, later, await asksListedLate(ws, devices, later))
      for (let tick = 0; tick < 3; tick++) {
        now += TICK_MS
        await tablet.service.tick()
      }
      expect([knowsDevice(tablet, device), knowsRemoval(tablet, device)]).toEqual([true, true])
    },
    FLOODED_MS,
  )

  it(
    'refuses what a removed device signs, on a computer that has not ticked since the removal, through the removal looked up by its path',
    async () => {
      const { ws, computer, desk, tablet } = await floodedWorld()
      const later = computer('Ana’s later laptop')
      await approveThenRemove(ws, desk, later, await asks(later))
      const signed = await signedBy(later, 'block', { text: 'Signed after its removal' })
      // What the tablet knows lacks the removal: it hasn't looked at the folder since.
      expect(checkSigned(signed, readKnown(tablet.dir).removals)).toEqual({ ok: true, person: personOf(desk) })
      expect(checkSigned(signed, await tablet.service.removalsFor(signed.signer))).toEqual({ ok: false, reason: 'removed' })
    },
    FLOODED_MS,
  )

  it('lets a computer of the person learn a removal whose device’s record was deleted from the folder', async () => {
    const { ws, computer } = world()
    const desk = computer('Ana’s desktop')
    await setUp(desk)
    const tablet = computer('Ana’s tablet')
    await approveNew(desk, tablet)
    await tablet.service.tick()
    const later = computer('Ana’s later laptop')
    const device = await approveThenRemove(ws, desk, later, await asks(later))
    rmSync(identityFolder(ws, personOf(desk), 'devices', `${device}.json`))
    now += TICK_MS
    await tablet.service.tick()
    expect([knowsDevice(tablet, device), knowsRemoval(tablet, device)]).toEqual([false, true])
  })

  it('gives a signer whose proof holds no keys the removals this computer knows, and looks nothing up', async () => {
    const { computer } = world()
    const desk = computer('Ana’s desktop')
    await setUp(desk)
    const signed = await signedBy(desk, 'block', { text: 'Ana’s note' })
    const known = readKnown(desk.dir).removals
    for (const signer of [
      { ...signed.signer, device: '../../x' },
      { ...signed.signer, statement: { ...signed.signer.statement, issuer: '..' } },
      { device: signed.signer.device },
    ]) {
      expect(await desk.service.removalsFor(signer as typeof signed.signer)).toEqual(known)
    }
    expect(await computer('Ana’s laptop').service.removalsFor(signed.signer)).toEqual([])
  })
})

describe('a waiting computer’s approval', () => {
  it(
    'is taken at the next tick, whatever the identity folder’s root holds',
    async () => {
      const { ws, desk, laptop } = await approvedNotTaken()
      floodRoot(identityFolder(ws), personOf(desk))
      now += TICK_MS
      await laptop.service.tick()
      expect(viewIn(await laptop.service.view(), 'ready').status).toBe('ready')
    },
    FLOODED_MS,
  )

  it(
    'is not taken from a record of another person’s planted at its path, which the approver’s next tick writes over',
    async () => {
      const { ws, desk, laptop, device } = await approvedNotTaken()
      const statement = makeDeviceStatement(seedOfText('aleph test person Bea'), device, now)
      const planted: DeviceRecord = { v: 1, statement, name: 'Ana’s laptop', platform: 'mac', seal: sealOf(statement, seedOfText('aleph test code key')) }
      rmSync(approvalAt(ws, device))
      plant(ws, ['approvals', `${device}.json`], planted)
      now += TICK_MS
      await laptop.service.tick()
      expect(viewIn(await laptop.service.view(), 'none').request).not.toBeNull()
      await desk.service.tick()
      await laptop.service.tick()
      expect(viewIn(await laptop.service.view(), 'ready').status).toBe('ready')
    },
    TICKS_MS,
  )

  it(
    'is gone from the folder once its computer took it, and stays gone',
    async () => {
      const { ws, desk, laptop, device } = await approvedNotTaken()
      expect(existsSync(approvalAt(ws, device))).toBe(true)
      for (let tick = 0; tick < 3; tick++) {
        now += TICK_MS
        await laptop.service.tick()
        await desk.service.tick()
        expect(existsSync(approvalAt(ws, device))).toBe(false)
      }
      expect(viewIn(await laptop.service.view(), 'ready').status).toBe('ready')
    },
    TICKS_MS,
  )

  it(
    'is written again while its request stands, and no longer once the request is gone or its window has passed',
    async () => {
      const { ws, desk, laptop, device, words } = await approvedNotTaken()
      const request = identityFolder(ws, 'requests', `${words[0] ?? ''}.json`)
      rmSync(approvalAt(ws, device))
      now += TICK_MS
      await desk.service.tick()
      expect(existsSync(approvalAt(ws, device))).toBe(true)
      rmSync(approvalAt(ws, device))
      rmSync(request)
      await desk.service.tick()
      expect(existsSync(approvalAt(ws, device))).toBe(false)
      // The laptop finds no approval and writes its request again, so the desktop keeps the approval once more.
      await laptop.service.tick()
      await desk.service.tick()
      expect([existsSync(request), existsSync(approvalAt(ws, device))]).toEqual([true, true])
      now += APPROVAL_WINDOW_MS
      await desk.service.tick()
      expect([existsSync(request), existsSync(approvalAt(ws, device))]).toEqual([true, false])
    },
    TICKS_MS,
  )
})

describe('a request given up', () => {
  it('takes the device key it asked with at the cut-off', async () => {
    const { computer } = world()
    const laptop = computer('Ana’s laptop')
    await asks(laptop)
    expect(existsSync(deviceKeyOf(laptop))).toBe(true)
    now += APPROVAL_WINDOW_MS + TICK_MS
    await laptop.service.tick()
    expect(existsSync(deviceKeyOf(laptop))).toBe(false)
    expect(viewIn(await laptop.service.view(), 'none').request?.expired).toBe(true)
  })

  it(
    'takes the approval with it on Cancel, and an approval that a late sync brings back is never taken',
    async () => {
      const { ws, laptop, device } = await approvedNotTaken()
      const approval = readFileSync(approvalAt(ws, device), 'utf8')
      const cancelled = await laptop.service.cancelAsk()
      expect(cancelled.ok).toBe(true)
      expect(existsSync(approvalAt(ws, device))).toBe(false)
      writeFileSync(approvalAt(ws, device), approval)
      now += TICK_MS
      await laptop.service.tick()
      expect(viewIn(await laptop.service.view(), 'none').request).toBeNull()
      expect(existsSync(deviceKeyOf(laptop))).toBe(false)
    },
    TICKS_MS,
  )
})

describe('the request by its words', () => {
  it(
    `approves by the five words whatever ${PLANTED_REQUESTS} requests are planted under other words, and lists none of them`,
    async () => {
      const { ws, desk, laptop, words } = await laptopAsking()
      const taken = new Set([words[0]])
      for (let n = 0; taken.size <= PLANTED_REQUESTS; n++) {
        const seed = seedOfText(`aleph test planted request ${n}`)
        if (taken.has(requestWordOf(publicKeyOf(seed)))) continue
        taken.add(plantRequest(ws, seed, 'Ana’s laptop'))
      }
      expect(filesIn(identityFolder(ws, 'requests'))).toHaveLength(PLANTED_REQUESTS + 1)
      expect(viewIn(await desk.service.state(), 'ready')).not.toHaveProperty('requests')
      expect(await desk.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
      now += TICK_MS
      await laptop.service.tick()
      expect(viewIn(await laptop.service.view(), 'ready').status).toBe('ready')
    },
    TICKS_MS,
  )

  it(
    'a request of another device planted at the laptop’s word costs the laptop’s request no try, and gives way at the laptop’s next tick',
    async () => {
      const { ws, desk, laptop, words } = await laptopAsking()
      const laptopKey = deviceAsking(ws, words)
      const seed = seedWithWord(words[0] ?? '', 'same word')
      plantRequest(ws, seed, 'Ana’s laptop')
      expect(deviceAsking(ws, words)).toBe(publicKeyOf(seed))
      expect(await desk.service.approve(words)).toEqual({ ok: false, reason: 'wrong-words', triesLeft: 4 })
      now += TICK_MS
      await laptop.service.tick()
      expect(deviceAsking(ws, words)).toBe(laptopKey)
      // The laptop's own request still has its five tries: a wrong answer leaves four.
      expect(await desk.service.approve(otherThan(words))).toEqual({ ok: false, reason: 'wrong-words', triesLeft: 4 })
      expect(await desk.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    },
    TICKS_MS,
  )

  it('asks with a key whose word no live request in the folder uses, and leaves the other computer’s request as it was', async () => {
    const { ws, computer } = world()
    const tablet = computer('Ana’s tablet')
    const tabletWords = await asks(tablet)
    const tabletKey = deviceAsking(ws, tabletWords)
    const taken = seedWithWord(tabletWords[0] ?? '', 'taken word')
    const takenKey = publicKeyOf(taken)
    seeds.next.push(taken)
    const words = await asks(computer('Ana’s laptop'))
    expect(seeds.next).toEqual([])
    expect(words[0]).not.toBe(tabletWords[0])
    expect(deviceAsking(ws, words)).not.toBe(takenKey)
    expect(deviceAsking(ws, tabletWords)).toBe(tabletKey)
    expect(filesIn(identityFolder(ws, 'requests'))).toHaveLength(2)
  })

  it('reads no file for a first word that is not a word of the list, and only its own file for one that is', async () => {
    const { ws, desk } = await laptopAsking()
    plant(ws, ['x.json'], { v: 1 })
    files.examined.length = 0
    files.read.length = 0
    for (const first of ['../../x', '../x', 'abandon/..', 'aband.on', ''])
      expect(await desk.service.approve([first, ...SOME_WORDS])).toEqual({ ok: false, reason: 'unknown-device' })
    expect([files.examined, files.read]).toEqual([[], []])
    // A capital is the person's typing: lower-cased, the word names its file and nothing else.
    const word = requestWordOf(publicKeyOf(seedOfText('aleph test no request')))
    expect(await desk.service.approve([word.toUpperCase(), ...SOME_WORDS])).toMatchObject({ ok: false })
    expect(files.examined.every((path) => path === identityFolder(ws, 'requests', `${word}.json`))).toBe(true)
  })

  it('forgets the tries of a request 35 minutes after it was made, and lists nothing to do so', async () => {
    const desk = world().computer('Ana’s desktop')
    const made = '2026-12-23T10:00:00Z'
    const kept = `${'ab'.repeat(32)} ${made}`
    const tries = new Map([
      [kept, 3],
      ['a key whose time does not read', 2],
    ])
    const ctx: Context = {
      dir: desk.dir,
      store: desk.store,
      carrier: () => null,
      clock,
      deviceName: 'Ana’s desktop',
      platform: 'mac',
      memory: { challenge: null, tries, pending: null, ranOut: null, deviceOpens: null },
    }
    now = Date.parse(made) + REQUEST_LIFE_MS + CLOCK_SKEW_MS
    await tick(ctx)
    expect([...tries.keys()]).toEqual([kept])
    now += 1000
    await tick(ctx)
    expect(tries.size).toBe(0)
  })
})
