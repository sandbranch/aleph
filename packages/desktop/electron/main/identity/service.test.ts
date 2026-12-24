import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLOCK_SKEW_MS, REQUEST_LIFE_MS, type DeviceRecord, type DeviceRequest, type PublicKeyHex } from '@aleph/shared'
import {
  checkSigned,
  codeKey,
  makeDeviceStatement,
  makeHolder,
  makeRequest,
  publicKeyOf,
  requestWordOf,
  sealOf,
  signBytes,
  signingBytes,
  verifyStatement,
  wordsOf,
} from '@aleph/identity'
import { SYNC_GRACE_MS } from './asking'
import { folderCarrier } from './folder-carrier'
import { closeScans, keptScans } from './folder-scan'
import { readKnown, readState, UNREADABLE } from './store'
import {
  approveNew,
  asks,
  deviceAsking,
  filesIn,
  identityFolder,
  otherThan,
  personOf,
  plant,
  restart,
  seedOfText,
  setUp,
  sharedWorld,
  signedBy,
  viewIn,
} from './test-support'

// Each test stands two or three computers of one person on temp folders: an
// app data folder each, and one folder for the workspace they share, which a
// sync service would keep the same on each. The service's clock is the test's.

// Fixed test values: hashes of fixed texts, never a real key.
const OTHER_PERSON = seedOfText('aleph test person 2')
const PLANTED_DEVICE = seedOfText('aleph test planted device')
const PASSPHRASE = 'ana-test-passphrase'
const SOME_WORDS = ['abandon', 'ability', 'able', 'about']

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

describe('device approval', () => {
  it('A sets up and confirms, B asks, A approves with B’s words, and each lists both while B holds no person key', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const none = viewIn(await b.service.state(), 'none')
    expect(none.folderIdentity).toEqual({ person: personOf(a), madeOn: 'Ana’s desktop' })

    const device = await approveNew(a, b)

    const onA = viewIn(await a.service.state(), 'ready')
    const onB = viewIn(await b.service.state(), 'ready')
    for (const view of [onA, onB]) expect(view.devices.map((row) => row.name).sort()).toEqual(['Ana’s desktop', 'Ana’s laptop'])
    expect(onB.person).toBe(onA.person)
    expect(onB.devices[0]).toMatchObject({ device, thisDevice: true, removedAt: null })
    expect(onA).not.toHaveProperty('requests')
    expect(onB).toMatchObject({ holdsKey: false, holders: 1, sheetConfirmed: true, canShare: true })
    expect(existsSync(join(b.dir, 'person.sealed'))).toBe(false)
    expect(existsSync(join(b.dir, 'request.sealed'))).toBe(false)
    expect(filesIn(identityFolder(ws, 'requests'))).toEqual([])
    expect(filesIn(identityFolder(ws, onA.person, 'devices'))).toHaveLength(2)
  })

  it('wrong words cost a try, and the fifth wrong answer kills the request', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    for (let left = 4; left >= 0; left--) expect(await a.service.approve(otherThan(words))).toEqual({ ok: false, reason: 'wrong-words', triesLeft: left })
    expect(await a.service.approve(words)).toEqual({ ok: false, reason: 'expired' })
    await b.service.tick()
    expect(viewIn(await b.service.view(), 'none').request).not.toBeNull()
  })

  it('takes the five words in any case and with spaces around them, answers the name of the computer approved, and refuses four', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    expect(words).toHaveLength(5)
    expect(await a.service.approve(words.slice(1))).toEqual({ ok: false, reason: 'word-count' })
    expect(await a.service.approve(words.map((word) => ` ${word.toUpperCase()} `))).toEqual({ ok: true, name: 'Ana’s laptop' })
  })

  it('an expired request can’t be approved, and its author deletes it from the folder', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    now += 31 * 60_000
    expect(await a.service.approve(words)).toEqual({ ok: false, reason: 'expired' })
    expect(viewIn(await b.service.state(), 'none').request).toMatchObject({ words, expired: true })
    expect(filesIn(identityFolder(ws, 'requests'))).toEqual([])
  })

  it('an unconfirmed sheet can’t approve', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a, false)
    const words = await asks(b)
    expect(await a.service.approve(words)).toEqual({ ok: false, reason: 'sheet-unconfirmed' })
  })

  it('a planted request with a forged proof never passes, whatever words are typed', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const device = publicKeyOf(PLANTED_DEVICE)
    const made = makeRequest(PLANTED_DEVICE, await codeKey(SOME_WORDS, device), { name: 'Bea’s laptop', platform: 'mac' }, now)
    // A proof that is no HMAC of any words, under a signature that verifies.
    const unsigned = { v: made.v, device, name: made.name, platform: made.platform, requested_at: made.requested_at, proof: 'ab'.repeat(32) }
    const forged: DeviceRequest = { ...unsigned, sig: signBytes(PLANTED_DEVICE, signingBytes('device-request', unsigned)) }
    const word = requestWordOf(device)
    plant(ws, ['requests', `${word}.json`], forged)
    expect(await a.service.approve([word, ...SOME_WORDS])).toEqual({ ok: false, reason: 'wrong-words', triesLeft: 4 })
    expect(await a.service.approve(otherThan([word, ...SOME_WORDS]))).toEqual({ ok: false, reason: 'wrong-words', triesLeft: 3 })
    expect(readKnown(a.dir).devices).toHaveLength(1)
  })

  it('a request whose signature fails, or that is filed under a word other than its device’s, is never approved', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const device = publicKeyOf(PLANTED_DEVICE)
    const made = makeRequest(PLANTED_DEVICE, await codeKey(SOME_WORDS, device), { name: 'Bea’s laptop', platform: 'mac' }, now)
    const word = requestWordOf(device)
    plant(ws, ['requests', `${word}.json`], { ...made, name: 'Ana’s laptop' })
    const elsewhere = word === 'zoo' ? 'abandon' : 'zoo'
    plant(ws, ['requests', `${elsewhere}.json`], made)
    expect(await a.service.approve([word, ...SOME_WORDS])).toEqual({ ok: false, reason: 'unknown-device' })
    expect(await a.service.approve([elsewhere, ...SOME_WORDS])).toEqual({ ok: false, reason: 'unknown-device' })
  })

  it('a planted approval, signed by another person’s key and so without a valid seal, is never accepted', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const device = deviceAsking(ws, await asks(b))
    const other = publicKeyOf(OTHER_PERSON)
    const statement = makeDeviceStatement(OTHER_PERSON, device, now)
    const sealed: DeviceRecord = { v: 1, statement, name: 'Bea’s desktop', platform: 'mac', seal: sealOf(statement, await codeKey(SOME_WORDS, device)) }
    plant(ws, [other, 'devices', `${device}.json`], sealed)
    // Under the person's own folder too, and once with no seal at all.
    plant(ws, [personOf(a), 'devices', `${device}.json`], { ...sealed, seal: null })
    await b.service.tick()
    expect(viewIn(await b.service.state(), 'none').request).not.toBeNull()
    expect(readState(b.dir)).toBeNull()
  })

  it('a file planted at the record’s path is written over, so the approval still lands', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    const device = deviceAsking(ws, words)
    plant(ws, [personOf(a), 'devices', `${device}.json`], { v: 1, note: 'not a record' })
    expect(await a.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    await b.service.tick()
    expect(viewIn(await b.service.state(), 'ready').person).toBe(personOf(a))
  })

  it('a tick writes a valid copy over a known document’s file that stopped verifying', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const own = readState(a.dir)
    const device = own === null || own === UNREADABLE ? '' : own.device
    plant(ws, [personOf(a), 'devices', `${device}.json`], '{ "v": 1, ')
    plant(ws, [personOf(a), 'holders', `${device}.json`], { ...makeHolder(OTHER_PERSON, device, now), issuer: personOf(a) })
    await a.service.tick()
    expect(folderCarrier(ws).record(personOf(a), device)).not.toBeNull()
    expect(folderCarrier(ws).holder(personOf(a), device)).not.toBeNull()
  })

  it('a device approved twice is told so, a removed device is refused approval, and a computer without the key can’t approve', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    expect(await a.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    // The laptop hasn't taken its approval yet, so its request is still in the folder.
    expect(await a.service.approve(words)).toEqual({ ok: false, reason: 'exists' })
    expect(await a.service.remove(deviceAsking(ws, words))).toEqual({ ok: true })
    expect(await a.service.approve(words)).toEqual({ ok: false, reason: 'unknown-device' })
    const c = computer('Ana’s tablet')
    await approveNew(a, c)
    expect(await c.service.approve(await asks(computer('Ana’s phone')))).toEqual({ ok: false, reason: 'not-holder' })
  })
})

describe('device removal', () => {
  it('B is removed: B sees it, and A and a third computer refuse what B signed before and after', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const c = computer('Ana’s tablet')
    await setUp(a)
    const removed = await approveNew(a, b)
    await approveNew(a, c)
    const person = personOf(a)
    const before = await signedBy(b, 'test-note', { text: 'Bea’s note, before' })
    expect(checkSigned(before, readKnown(c.dir).removals)).toEqual({ ok: true, person })

    now += 60_000
    expect(await a.service.remove(removed)).toEqual({ ok: true })
    await b.service.tick()
    await c.service.tick()
    expect(viewIn(await b.service.state(), 'removed')).toMatchObject({ canShare: false })
    // A removed computer can claim any time in what it signs.
    const after = await signedBy(b, 'test-note', { text: 'Bea’s note, after', written: '2020-01-01T00:00:00Z' })
    for (const dir of [a.dir, c.dir]) {
      for (const signed of [before, after]) expect(checkSigned(signed, readKnown(dir).removals)).toEqual({ ok: false, reason: 'removed' })
    }
    const row = viewIn(await a.service.state(), 'ready').devices.find((device) => device.device === removed)
    expect(row?.removedAt).toBe('2026-12-23T10:01:00Z')
  })

  it('the computer in use can’t remove itself, a computer without the key can’t remove, and removing twice is a no-op', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const device = await approveNew(a, b)
    const own = readState(a.dir)
    expect(own === null || own === UNREADABLE ? null : await a.service.remove(own.device)).toEqual({ ok: false, reason: 'unknown-device' })
    expect(await b.service.remove(device)).toEqual({ ok: false, reason: 'not-holder' })
    expect(await a.service.remove(publicKeyOf(PLANTED_DEVICE))).toEqual({ ok: false, reason: 'unknown-device' })
    expect(await a.service.remove(device)).toEqual({ ok: true })
    expect(await a.service.remove(device)).toEqual({ ok: true })
    expect(readKnown(a.dir).removals).toHaveLength(1)
  })

  it('a removed computer asks again with a new device key', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const removed = await approveNew(a, b)
    await a.service.remove(removed)
    await b.service.tick()
    const words = await asks(b)
    expect(words).toHaveLength(5)
    expect(readState(b.dir)).toBeNull()
    const device = deviceAsking(ws, words)
    expect(device).not.toBe(removed)
    expect(await a.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    await b.service.tick()
    expect(viewIn(await b.service.state(), 'ready').devices.find((row) => row.thisDevice)?.device).toBe(device)
  })
})

describe('identity recovery', () => {
  it('a fresh computer recovers from the 24 words: the same person, old signatures pass, and its own statement verifies on A', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const person = personOf(a)
    const old = await signedBy(a, 'test-note', { text: 'Ana’s note' })

    const c = computer('Ana’s new desktop')
    const typed = words.map((word, index) => `${index + 1}. ${word.toUpperCase()}`).join('\n')
    expect(await c.service.recover(typed, null, false)).toEqual({ ok: true })
    const onC = viewIn(await c.service.state(), 'ready')
    expect(onC).toMatchObject({ person, holdsKey: true, sheetConfirmed: true, canShare: true })
    expect(onC.devices.map((row) => row.name)).toEqual(['Ana’s new desktop', 'Ana’s desktop'])
    expect(checkSigned(old, readKnown(c.dir).removals)).toEqual({ ok: true, person })

    const state = readState(c.dir)
    expect(state !== null && state !== UNREADABLE && verifyStatement(state.statement)).toBe(true)
    await a.service.tick()
    expect(checkSigned(await signedBy(c, 'test-note', { text: 'from the new desktop' }), readKnown(a.dir).removals)).toEqual({ ok: true, person })
    expect(viewIn(await a.service.state(), 'ready')).toMatchObject({ holders: 2 })
  })

  it('refuses a sheet with the wrong count of words, an unknown word or a failed checksum', async () => {
    const { computer } = world()
    const c = computer('Ana’s new desktop')
    const zeros = wordsOf(new Uint8Array(32))
    expect(await c.service.recover(zeros.slice(1).join(' '), null, false)).toEqual({ ok: false, reason: 'word-count' })
    expect(await c.service.recover([...zeros.slice(0, 23), 'abandn'].join(' '), null, false)).toEqual({
      ok: false,
      reason: 'unknown-word',
      word: 24,
      text: 'abandn',
    })
    expect(await c.service.recover([...zeros.slice(0, 23), 'abandon'].join(' '), null, false)).toEqual({ ok: false, reason: 'checksum' })
    expect(readState(c.dir)).toBeNull()
  })

  it('“Keep my key here too” makes an approved computer a holder with the right words, and refuses another identity’s', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const words = await setUp(a)
    await approveNew(a, b)
    expect(await b.service.recover(wordsOf(OTHER_PERSON).join(' '), null, false)).toEqual({ ok: false, reason: 'other-identity' })
    expect(existsSync(join(b.dir, 'person.sealed'))).toBe(false)
    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    expect(viewIn(await b.service.state(), 'ready')).toMatchObject({ holdsKey: true, holders: 2, person: personOf(a) })
    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: false, reason: 'exists' })
    // A holder now: it approves a third computer.
    const c = computer('Ana’s tablet')
    await approveNew(b, c)
    expect(viewIn(await c.service.state(), 'ready').person).toBe(personOf(a))
  })
})

describe('the holders of the key', () => {
  it('every computer counts the holders alike, and a removal ends one', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const c = computer('Ana’s tablet')
    const words = await setUp(a)
    const laptop = await approveNew(a, b)
    await approveNew(a, c)
    for (const each of [a, b, c]) expect(viewIn(await each.service.state(), 'ready').holders).toBe(1)

    expect(await b.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    for (const each of [b, a, c]) await each.service.tick()
    for (const each of [a, b, c]) expect(viewIn(await each.service.state(), 'ready').holders).toBe(2)

    expect(await a.service.remove(laptop)).toEqual({ ok: true })
    for (const each of [a, c]) await each.service.tick()
    for (const each of [a, c]) expect(viewIn(await each.service.state(), 'ready').holders).toBe(1)
  })

  it('a holder statement signed by another person, or offered at another device’s path, counts for nothing', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const laptop = await approveNew(a, b)
    const forged = makeHolder(OTHER_PERSON, laptop, now)
    plant(ws, [personOf(a), 'holders', `${laptop}.json`], forged)
    plant(ws, [personOf(a), 'holders', `${publicKeyOf(PLANTED_DEVICE)}.json`], makeHolder(OTHER_PERSON, publicKeyOf(PLANTED_DEVICE), now))
    for (const each of [a, b]) await each.service.tick()
    for (const each of [a, b]) expect(viewIn(await each.service.state(), 'ready').holders).toBe(1)
  })
})

describe('the sheet', () => {
  it('shows the same words again on a holder, and checks three of them', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a, false)
    expect(await a.service.sheet()).toEqual({ ok: true, words })
    expect(await a.service.confirmSheet(['one', 'two', 'three'])).toEqual({ ok: false, reason: 'expired' })
    const asked = await a.service.challenge()
    const ask = asked.ok ? asked.ask : []
    expect(ask).toHaveLength(3)
    const answers = ask.map((place) => words[place - 1] ?? '')
    const wrong = [...answers.slice(0, 2), 'zzzz']
    expect(await a.service.confirmSheet(wrong)).toEqual({ ok: false, reason: 'wrong-words', word: ask[2] })
    expect(await a.service.confirmSheet(answers.slice(0, 2))).toEqual({ ok: false, reason: 'word-count' })
    expect(await a.service.confirmSheet(answers.map((word) => ` ${word.slice(0, 4).toUpperCase()}`))).toEqual({ ok: true })
    expect(viewIn(await a.service.state(), 'ready')).toMatchObject({ sheetConfirmed: true, canShare: true })
  })

  it('refuses a second identity where one stands, and the sheet where the key isn’t', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    await approveNew(a, b)
    expect(await a.service.create(null)).toEqual({ ok: false, reason: 'exists' })
    expect(await b.service.sheet()).toEqual({ ok: false, reason: 'not-holder' })
    expect(await b.service.challenge()).toEqual({ ok: false, reason: 'not-holder' })
    expect(await b.service.ask()).toEqual({ ok: false, reason: 'exists' })
  })
})

describe('the view in each state', () => {
  it('none, with no workspace open: nothing to ask through', async () => {
    const { computer } = world()
    const c = computer('Ana’s desktop', { workspace: () => null })
    expect(await c.service.state()).toEqual({
      available: true,
      status: 'none',
      keyStore: 'system',
      locked: false,
      workspaceOpen: false,
      folderIdentity: null,
      request: null,
    })
    expect(await c.service.ask()).toEqual({ ok: false, reason: 'no-workspace' })
  })

  it('none, with no identity in the workspace', async () => {
    const { computer } = world()
    expect(await computer('Ana’s desktop').service.state()).toMatchObject({ status: 'none', workspaceOpen: true, folderIdentity: null, request: null })
  })

  it('none, waiting, then the request runs out, then it is cancelled', async () => {
    const { ws, computer } = world()
    const b = computer('Ana’s laptop')
    const words = await asks(b)
    expect(viewIn(await b.service.state(), 'none').request).toEqual({ words, expiresAt: '2026-12-23T10:30:00Z', expired: false })
    expect(filesIn(identityFolder(ws, 'requests'))).toHaveLength(1)
    now += 31 * 60_000
    expect(viewIn(await b.service.state(), 'none').request).toEqual({ words, expiresAt: '2026-12-23T10:30:00Z', expired: true })
    expect(filesIn(identityFolder(ws, 'requests'))).toEqual([])
    expect(await b.service.cancelAsk()).toEqual({ ok: true })
    expect(viewIn(await b.service.state(), 'none').request).toBeNull()
    expect(filesIn(b.dir).filter((name) => name.endsWith('.sealed'))).toEqual([])
  })

  it('ready, one holder, sheet unconfirmed', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a, false)
    const view = viewIn(await a.service.state(), 'ready')
    expect(view).toMatchObject({ keyStore: 'system', locked: false, holdsKey: true, holders: 1, sheetConfirmed: false, canShare: false })
    const state = readState(a.dir)
    const device = state === null || state === UNREADABLE ? null : state.device
    expect(view.devices).toEqual([
      { device, name: 'Ana’s desktop', platform: 'mac', approvedAt: '2026-12-23T10:00:00Z', thisDevice: true, removedAt: null, earlier: false, holdsKey: true },
    ])
  })

  it('ready, no key here: it can’t approve the request that waits in the folder, and the holder can', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    await approveNew(a, b)
    const words = await asks(computer('Ana’s tablet'))
    expect(viewIn(await b.service.state(), 'ready')).toMatchObject({ holdsKey: false, holders: 1 })
    expect(await b.service.approve(words)).toEqual({ ok: false, reason: 'not-holder' })
    expect(await a.service.approve(words)).toEqual({ ok: true, name: 'Ana’s tablet' })
  })

  it('locked, with a passphrase: the devices show, actions wait for the passphrase, and a wrong one is told apart', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop', { passphrase: true })
    expect(await a.service.create(null)).toEqual({ ok: false, reason: 'locked' })
    expect(await a.service.create('short')).toEqual({ ok: false, reason: 'weak-passphrase' })
    const made = await a.service.create(PASSPHRASE)
    expect(made.ok).toBe(true)
    const restarted = await restart(a, options('Ana’s desktop'))
    expect(viewIn(await restarted.state(), 'ready')).toMatchObject({ keyStore: 'passphrase', locked: true, devices: [{ name: 'Ana’s desktop' }] })
    expect(await restarted.sheet()).toEqual({ ok: false, reason: 'locked' })
    expect(await restarted.unlock('not the passphrase')).toEqual({ ok: false, reason: 'wrong-passphrase' })
    expect(await restarted.unlock(PASSPHRASE)).toEqual({ ok: true })
    expect(viewIn(await restarted.state(), 'ready').locked).toBe(false)
    expect(await restarted.sheet()).toEqual(made)
  })

  it('none, locked: a computer that asked with a passphrase shows its request once the store is unlocked', async () => {
    const { computer, options } = world()
    const b = computer('Ana’s laptop', { passphrase: true })
    expect(viewIn(await b.service.state(), 'none').locked).toBe(false)
    expect(await b.service.ask()).toEqual({ ok: false, reason: 'locked' })
    expect(await b.service.unlock(PASSPHRASE)).toEqual({ ok: true })
    const words = await asks(b)
    const restarted = await restart(b, options('Ana’s laptop'))
    expect(viewIn(await restarted.state(), 'none')).toMatchObject({ keyStore: 'passphrase', locked: true, request: null })
    expect(await restarted.unlock(PASSPHRASE)).toEqual({ ok: true })
    expect(viewIn(await restarted.state(), 'none')).toMatchObject({ locked: false, request: { words, expired: false } })
  })

  it('unreadable: a damaged state, or keys sealed by another computer’s store; the sheet brings it back', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const c = computer('Ana’s copied desktop')
    cpSync(a.dir, c.dir, { recursive: true })
    expect(await c.service.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    expect(await c.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    expect(viewIn(await c.service.state(), 'ready').person).toBe(personOf(a))

    writeFileSync(join(a.dir, 'state.json'), '{ "v": 1, "person": ')
    expect(await a.service.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    // Asking would forget a key that may open again: the sheet is the way out.
    expect(await a.service.ask()).toEqual({ ok: false, reason: 'key-store' })
    expect(existsSync(join(a.dir, 'person.sealed'))).toBe(true)
  })

  it('after a key store reset, the sheet brings the identity back and the earlier key is listed and marked until it is removed', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const before = readState(a.dir)
    if (before === null || before === UNREADABLE) throw new Error('no identity')
    // A reset key store: a new store can't open what the first one sealed.
    const reset = await restart(a, options('Ana’s desktop'))
    expect(await reset.state()).toEqual({ available: true, status: 'unreadable', keyStore: 'system' })
    expect(await reset.recover(words.join(' '), null, false)).toEqual({ ok: true })

    const recovered = viewIn(await reset.state(), 'ready')
    expect(recovered.devices.map((row) => [row.thisDevice, row.earlier])).toEqual([
      [true, false],
      [false, true],
    ])
    expect(recovered.devices[0]?.device).not.toBe(before.device)
    expect(recovered.devices[1]?.device).toBe(before.device)
    // The earlier key holds the key, and counts no longer: it may be gone for good, so this computer is told it holds the key alone.
    expect(recovered.devices[1]?.holdsKey).toBe(true)
    expect(recovered.holders).toBe(1)

    expect(await reset.remove(before.device)).toEqual({ ok: true })
    const removed = viewIn(await reset.state(), 'ready').devices.find((row) => row.device === before.device)
    expect(removed?.earlier).toBe(false)
    expect(removed?.removedAt).toBe('2026-12-23T10:00:00Z')
    expect(viewIn(await reset.state(), 'ready').holders).toBe(1)
  })

  it('a computer whose data was copied from another marks that computer’s key after its recovery, and the other lists itself unmarked', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const words = await setUp(a)
    const c = computer('Ana’s copied desktop')
    cpSync(a.dir, c.dir, { recursive: true })
    expect(await c.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    await c.service.tick()
    await a.service.tick()
    const desktop = viewIn(await a.service.state(), 'ready').devices.find((row) => row.thisDevice)
    expect(viewIn(await c.service.state(), 'ready').devices.find((row) => row.device === desktop?.device)).toMatchObject({ earlier: true })
    expect(desktop).toMatchObject({ earlier: false })
    expect(viewIn(await a.service.state(), 'ready').devices.every((row) => !row.earlier)).toBe(true)
  })

  it('a sheet of another identity marks no earlier key', async () => {
    const { computer, options } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const other = computer('Bea’s desktop')
    const otherWords = await setUp(other)
    const reset = await restart(a, options('Ana’s desktop'))
    // Held against the computer's own identity, these words stop first; going on starts the typed identity with nothing kept of the other.
    expect(await reset.recover(otherWords.join(' '), null, false)).toMatchObject({ ok: false, reason: 'other-identity' })
    expect(await reset.recover(otherWords.join(' '), null, true)).toEqual({ ok: true })
    const state = readState(a.dir)
    expect(state !== null && state !== UNREADABLE && state.earlier).toEqual([])
    expect(viewIn(await reset.state(), 'ready').devices.filter((row) => row.earlier)).toEqual([])
  })

  it('unavailable while the system store doesn’t answer, and ready again when it does', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    a.safeStorage.available = false
    expect(await a.service.state()).toEqual({ available: true, status: 'unavailable', keyStore: 'system' })
    expect(await a.service.sheet()).toEqual({ ok: false, reason: 'unavailable' })
    a.safeStorage.available = true
    expect(viewIn(await a.service.state(), 'ready').status).toBe('ready')
  })

  it('a tick says when the view changed, and a stopped service answers as if identity were off', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    expect(await a.service.tick()).toBe(true)
    expect(await a.service.tick()).toBe(false)
    await a.service.create(null)
    expect(await a.service.tick()).toBe(true)
    a.service.stop()
    expect(await a.service.state()).toEqual({ available: false })
    expect(await a.service.ask()).toEqual({ ok: false, reason: 'unavailable' })
  })
})

/** A record of `device` under a person key the attacker made, sealed with `words`, as one who searched the words from the request's proof could. */
async function forgedApproval(ws: string, device: PublicKeyHex, words: readonly string[], issued: number): Promise<PublicKeyHex> {
  const statement = makeDeviceStatement(OTHER_PERSON, device, issued)
  plant(ws, [publicKeyOf(OTHER_PERSON), 'devices', `${device}.json`], {
    v: 1,
    statement,
    name: 'Bea’s desktop',
    platform: 'mac',
    seal: sealOf(statement, await codeKey(words, device)),
  })
  return publicKeyOf(OTHER_PERSON)
}

/** A name that sorts before any real key, as `n` in 64 hex digits. */
const lowKey = (n: number): string => n.toString(16).padStart(64, '0')

describe('the waiting computer’s cut-off', () => {
  const CUT_OFF = REQUEST_LIFE_MS + CLOCK_SKEW_MS + SYNC_GRACE_MS

  it('takes no approval past its cut-off by its own clock, though the record claims a time inside the request’s life, and drops its words', async () => {
    const { ws, computer } = world()
    const b = computer('Ana’s laptop')
    const words = await asks(b)
    const device = deviceAsking(ws, words)
    const asked = now
    // Ten days later, the attacker has searched the four words from the request's proof, and backdates its approval.
    now += 10 * 24 * 3_600_000
    await forgedApproval(ws, device, words.slice(1), asked + 60_000)
    expect(viewIn(await b.service.state(), 'none').request).toEqual({ words: [], expiresAt: '2026-12-23T10:30:00Z', expired: true })
    expect(readState(b.dir)).toBeNull()
    expect(existsSync(join(b.dir, 'request.sealed'))).toBe(false)
    expect(filesIn(identityFolder(ws, 'requests'))).toEqual([])
    expect(await b.service.ask()).toEqual({ ok: true })
    expect(viewIn(await b.service.state(), 'none').request).toMatchObject({ expired: false })
  })

  it('takes no approval past its cut-off after a restart either, when the app was closed as it passed', async () => {
    const { ws, computer, options } = world()
    // A passphrase store, since a restarted fake system store can't open what the first one sealed.
    const b = computer('Ana’s laptop', { passphrase: true })
    expect(await b.service.unlock(PASSPHRASE)).toEqual({ ok: true })
    const words = await asks(b)
    const device = deviceAsking(ws, words)
    await forgedApproval(ws, device, words.slice(1), now + 60_000)
    now += CUT_OFF + 1000
    const restarted = await restart(b, options('Ana’s laptop'))
    expect(await restarted.unlock(PASSPHRASE)).toEqual({ ok: true })
    expect(viewIn(await restarted.state(), 'none').request).toMatchObject({ words: [], expired: true })
    expect(readState(b.dir)).toBeNull()
    expect(existsSync(join(b.dir, 'request.sealed'))).toBe(false)
  })

  it('still takes an approval made while the request was alive and brought late by a slow sync, until the cut-off', async () => {
    const { computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    const words = await asks(b)
    now += REQUEST_LIFE_MS - 60_000
    expect(await a.service.approve(words)).toEqual({ ok: true, name: 'Ana’s laptop' })
    now += 60_000 + CLOCK_SKEW_MS + SYNC_GRACE_MS - 1000
    expect(viewIn(await b.service.state(), 'ready').person).toBe(personOf(a))
  })
})

describe('the request in the folder', () => {
  it('is written again at each tick while it is alive: after a failed first write, after the file is deleted, and when asked again', async () => {
    const { ws, computer } = world()
    const b = computer('Ana’s laptop')
    const requests = identityFolder(ws, 'requests')
    mkdirSync(requests, { recursive: true })
    chmodSync(requests, 0o500)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await b.service.ask()).toEqual({ ok: true })
      expect(filesIn(requests)).toEqual([])
    } finally {
      chmodSync(requests, 0o700)
    }
    await b.service.tick()
    const [word] = viewIn(await b.service.view(), 'none').request?.words ?? []
    const file = `${word ?? ''}.json`
    expect(filesIn(requests)).toEqual([file])
    rmSync(join(requests, file))
    await b.service.tick()
    expect(filesIn(requests)).toEqual([file])
    rmSync(join(requests, file))
    expect(await b.service.ask()).toEqual({ ok: true })
    expect(filesIn(requests)).toEqual([file])
    // Once it ran out, it is deleted and stays deleted.
    now += REQUEST_LIFE_MS + 1000
    await b.service.tick()
    await b.service.tick()
    expect(filesIn(requests)).toEqual([])
  })
})

describe('names planted in the folder', () => {
  it('empty folders named like person keys, listed first, don’t hide the approval from the waiting computer', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    await setUp(a)
    for (let n = 0; n < 16; n++) mkdirSync(identityFolder(ws, lowKey(n)), { recursive: true })
    await approveNew(a, b)
    expect(viewIn(await b.service.state(), 'ready').person).toBe(personOf(a))
  })

  it('files named like keys in the removals and holders folders don’t hide a later removal or holder statement', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    const b = computer('Ana’s laptop')
    const c = computer('Ana’s tablet')
    const words = await setUp(a)
    const laptop = await approveNew(a, b)
    await approveNew(a, c)
    for (const folder of ['removals', 'holders']) for (let n = 0; n < 210; n++) plant(ws, [personOf(a), folder, `${lowKey(n)}.json`], {})
    expect(await c.service.recover(words.join(' '), null, false)).toEqual({ ok: true })
    expect(await a.service.remove(laptop)).toEqual({ ok: true })
    for (const each of [a, c, a]) await each.service.tick()
    const onC = viewIn(await c.service.state(), 'ready')
    expect(onC.devices.find((row) => row.device === laptop)?.removedAt).toBe('2026-12-23T10:00:00Z')
    expect(viewIn(await a.service.state(), 'ready').holders).toBe(2)
  })

  it('a backdated record under another person’s key doesn’t choose the computer the folder’s identity was made on', async () => {
    const { ws, computer } = world()
    const a = computer('Ana’s desktop')
    await setUp(a)
    const planted = makeDeviceStatement(OTHER_PERSON, publicKeyOf(PLANTED_DEVICE), Date.parse('2020-01-01T00:00:00Z'))
    plant(ws, [publicKeyOf(OTHER_PERSON), 'devices', `${planted.subject}.json`], {
      v: 1,
      statement: planted,
      name: 'Mallory’s desktop',
      platform: 'mac',
      seal: null,
    })
    expect(viewIn(await computer('Ana’s laptop').service.state(), 'none').folderIdentity).toEqual({ person: null, madeOn: null })
  })
})
