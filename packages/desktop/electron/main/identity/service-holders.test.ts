import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkSigned, makeRemoval, wordsOf } from '@aleph/identity'
import { holderOf, recordOf } from './documents'
import { closeScans, keptScans } from './folder-scan'
import { openSealed, readKnown, readState, UNREADABLE, writeSealed } from './store'
import {
  approveNew,
  asks,
  deviceAsking,
  identityFolder,
  personOf,
  plant,
  restart,
  seedOfText,
  setUp,
  sharedWorld,
  signedBy,
  viewIn,
  type TestComputer,
} from './test-support'

// Holding the person's key (docs/plans/n1-review2-fixes.md, section 4.5,
// findings 3 and 9): each row says whether its computer holds the key, a
// removed computer that holds it keeps it until its person says otherwise,
// and the key counts only with this computer's holder statement and only when
// it makes the person `state.json` names. Fixed test values: hashes of fixed
// texts, never a real key.

const OTHER_PERSON = seedOfText('aleph test person 2')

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

const personSealed = (computer: TestComputer): string => join(computer.dir, 'person.sealed')

function deviceOf(computer: TestComputer): string {
  const state = readState(computer.dir)
  if (state === null || state === UNREADABLE) throw new Error('no identity')
  return state.device
}

/** Every file under `dir`, by its path below it. */
function filesUnder(dir: string, below = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path, join(below, name)) : [join(below, name)]
  })
}

/**
 * The review's probe 4: the laptop keeps the key too and is removed on the
 * desktop, and someone with the laptop's files signs a removal of the desktop
 * and plants it. The desktop is then a removed computer that holds the key.
 */
async function removedHolder() {
  const { ws, computer } = world()
  const desktop = computer('Ana’s desktop')
  const laptop = computer('Ana’s laptop')
  const words = await setUp(desktop)
  const laptopKey = await approveNew(desktop, laptop)
  expect(await laptop.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
  for (const each of [laptop, desktop]) await each.service.tick()
  now += 60_000
  expect(await desktop.service.remove(laptopKey)).toEqual({ ok: true })
  const person = personOf(desktop)
  const desktopKey = deviceOf(desktop)
  const opened = await openSealed(laptop.dir, 'person', laptop.store)
  if (!opened.ok) throw new Error('the laptop’s key did not open')
  const planted = opened.secret.use((seed) => makeRemoval(seed, desktopKey, now))
  opened.secret.wipe()
  plant(ws, [person, 'removals', `${desktopKey}.json`], planted)
  await desktop.service.tick()
  return { ws, computer, desktop, laptop, words, person, desktopKey, laptopKey, planted }
}

describe('a removed computer that holds the key', () => {
  it('keeps the key: its view says it holds it, and asking again is refused and deletes nothing', async () => {
    const { desktop } = await removedHolder()
    expect(viewIn(await desktop.service.state(), 'removed')).toMatchObject({ holdsKey: true })
    expect(await desktop.service.ask()).toEqual({ ok: false, reason: 'exists' })
    expect(existsSync(personSealed(desktop))).toBe(true)
    expect(viewIn(await desktop.service.state(), 'removed')).toMatchObject({ holdsKey: true })
  }, 30_000)

  it('“Use this computer again” vouches for a new device key with the key it holds', async () => {
    const { desktop, laptop, person, desktopKey, planted } = await removedHolder()
    expect(await desktop.service.rejoin()).toEqual({ ok: true })
    const view = viewIn(await desktop.service.state(), 'ready')
    expect(view).toMatchObject({ holdsKey: true, person })
    const device = deviceOf(desktop)
    expect(device).not.toBe(desktopKey)
    const known = readKnown(desktop.dir)
    expect(
      recordOf(
        known.devices.find((record) => record.statement.subject === device),
        person,
        device,
      ),
    ).not.toBeNull()
    expect(
      holderOf(
        known.holders.find((holder) => holder.subject === device),
        person,
        device,
      ),
    ).not.toBeNull()
    expect(view.devices.find((row) => row.thisDevice)).toMatchObject({ device, holdsKey: true })
    // What it signs now passes, with every removal either computer knows and the planted one.
    await laptop.service.tick()
    const removals = [...readKnown(desktop.dir).removals, ...readKnown(laptop.dir).removals, planted]
    expect(checkSigned(await signedBy(desktop, 'test-note', { text: 'Ana’s note' }), removals)).toEqual({ ok: true, person })
  }, 30_000)

  it('“Forget my key here” deletes its copy of the key, and the computer can then ask again', async () => {
    const { desktop } = await removedHolder()
    expect(await desktop.service.forgetKey()).toEqual({ ok: true })
    expect(existsSync(personSealed(desktop))).toBe(false)
    expect(viewIn(await desktop.service.state(), 'removed')).toMatchObject({ holdsKey: false })
    expect(await desktop.service.ask()).toEqual({ ok: true })
  }, 30_000)

  it('“Use this computer again” and “Forget my key here” are refused anywhere else', async () => {
    const { computer } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    const fresh = computer('Ana’s new desktop')
    await setUp(desktop)
    const laptopKey = await approveNew(desktop, laptop)
    expect(await desktop.service.remove(laptopKey)).toEqual({ ok: true })
    await laptop.service.tick()
    viewIn(await laptop.service.state(), 'removed')
    // One that stands, one removed without the key, one with no identity.
    for (const each of [desktop, laptop, fresh]) {
      expect(await each.service.rejoin()).toEqual({ ok: false, reason: 'not-holder' })
      expect(await each.service.forgetKey()).toEqual({ ok: false, reason: 'not-holder' })
    }
    expect(existsSync(personSealed(desktop))).toBe(true)
  }, 30_000)
})

describe('who holds the key', () => {
  it('both computers mark the laptop’s row once it keeps the key too, and a removal unmarks it', async () => {
    const { computer } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    const words = await setUp(desktop)
    const laptopKey = await approveNew(desktop, laptop)
    const row = async (on: TestComputer) => viewIn(await on.service.state(), 'ready').devices.find((each) => each.device === laptopKey)
    expect(await row(desktop)).toMatchObject({ holdsKey: false })
    expect(await laptop.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    for (const each of [laptop, desktop]) await each.service.tick()
    for (const each of [desktop, laptop]) expect(await row(each)).toMatchObject({ holdsKey: true })
    expect((await row(desktop))?.removedAt).toBeNull()
    expect(viewIn(await desktop.service.state(), 'ready').devices.find((each) => each.thisDevice)).toMatchObject({ holdsKey: true })
    expect(await desktop.service.remove(laptopKey)).toEqual({ ok: true })
    expect(await row(desktop)).toMatchObject({ holdsKey: false })
  }, 30_000)

  it('a key left by another seed, with no holder statement of this computer, is not held, and is never used', async () => {
    const { computer } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    await setUp(desktop)
    // A set-up that stopped part-way, or a file put there: a person key of another seed, sealed with this computer's own store.
    expect(await writeSealed(laptop.dir, 'person', laptop.store, OTHER_PERSON)).toEqual({ ok: true })
    const left = readFileSync(personSealed(laptop))
    await approveNew(desktop, laptop)
    expect(viewIn(await laptop.service.state(), 'ready')).toMatchObject({ holdsKey: false })
    expect(await laptop.service.sheet()).toEqual({ ok: false, reason: 'not-holder' })
    expect(readFileSync(personSealed(laptop)).equals(left)).toBe(true)
  }, 30_000)

  it('a holder whose key file is swapped for another seed’s signs nothing with it', async () => {
    const { ws, computer } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    const tablet = computer('Ana’s tablet')
    await setUp(desktop)
    const laptopKey = await approveNew(desktop, laptop)
    expect(await writeSealed(desktop.dir, 'person', desktop.store, OTHER_PERSON)).toEqual({ ok: true })
    const words = await asks(tablet)
    const before = filesUnder(identityFolder(ws))
    expect(await desktop.service.approve(words)).toEqual({ ok: false, reason: 'key-store' })
    expect(await desktop.service.remove(laptopKey)).toEqual({ ok: false, reason: 'key-store' })
    expect(await desktop.service.sheet()).toEqual({ ok: false, reason: 'key-store' })
    const asked = await desktop.service.challenge()
    expect(asked.ok).toBe(true)
    expect(await desktop.service.confirmSheet(wordsOf(OTHER_PERSON).slice(0, 3))).toEqual({ ok: false, reason: 'key-store' })
    expect(filesUnder(identityFolder(ws))).toEqual(before)
    expect(readKnown(desktop.dir).removals).toEqual([])
  }, 30_000)

  it('on a recovered computer, its earlier key holds the key and stops counting toward the holders', async () => {
    const { computer, options } = world()
    const desktop = computer('Ana’s desktop')
    const words = await setUp(desktop)
    const earlier = deviceOf(desktop)
    const reset = await restart(desktop, options('Ana’s desktop'))
    expect(await reset.recover(words.join(' '), null, false)).toEqual({ ok: true })
    const view = viewIn(await reset.state(), 'ready')
    expect(view.devices.find((row) => row.device === earlier)).toMatchObject({ earlier: true, holdsKey: true })
    // The earlier key may be gone for good, so this computer counts as the one holder: the page shows "Your key is on this computer alone".
    expect(view.holders).toBe(1)
  }, 30_000)
})

describe('making a new identity', () => {
  it('is refused on a removed computer and on one whose keys can’t be read', async () => {
    const { computer, options } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    await setUp(desktop)
    const laptopKey = await approveNew(desktop, laptop)
    expect(await desktop.service.remove(laptopKey)).toEqual({ ok: true })
    await laptop.service.tick()
    viewIn(await laptop.service.state(), 'removed')
    expect(await laptop.service.create(null)).toEqual({ ok: false, reason: 'exists' })
    const reset = await restart(desktop, options('Ana’s desktop'))
    expect(await reset.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    expect(await reset.create(null)).toEqual({ ok: false, reason: 'exists' })
    expect(personOf(desktop)).toBe(personOf(laptop))
  }, 30_000)
})

describe('the approval in the folder', () => {
  it('is never handed to a computer removed before it took it', async () => {
    const { ws, computer } = world()
    const desktop = computer('Ana’s desktop')
    const laptop = computer('Ana’s laptop')
    await setUp(desktop)
    const words = await asks(laptop)
    const laptopKey = deviceAsking(ws, words)
    expect(await desktop.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    expect(await desktop.service.remove(laptopKey)).toEqual({ ok: true })
    await desktop.service.tick()
    expect(existsSync(identityFolder(ws, 'approvals', `${laptopKey}.json`))).toBe(false)
    await laptop.service.tick()
    expect(viewIn(await laptop.service.state(), 'none').request).not.toBeNull()
  }, 30_000)
})
