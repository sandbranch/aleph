// Publishing and unpublishing (the N3 plan's sections 4.6 and 4.15), each rule beside the
// test that holds it. The first two groups are the rows of section 4.6's table, one test a
// row. Ana, Bea and the shared node `bookshops` hold names, and the clock shows `AT`.

import { laterProfile, makePublishGrant, signAs, signHandleRelease } from '@aleph/identity'
import type { InstanceLimits, SignedHandleRelease, SignedProfile } from '@aleph/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blockOf, cardOf, claimNames, claimOf, forcedBlockOf, newInstance, tombstoneOf } from '../test-support/documents.js'
import { AT, day, DOMAIN, MINUTE, stamp } from '../test-support/instance.js'
import { ana, anaDesktop, anaLaptop, bea, beaLaptop, beasGrant, bookshops, cai, caiLaptop, removalOf, VOUCHED, type Device } from '../test-support/parties.js'
import { bytesOf } from './documents.js'

let { store, signers, names, blocks } = newInstance()

/** A fresh instance with the three names claimed, which then holds its callers to `limits`. */
function start(limits: Partial<InstanceLimits> = {}): void {
  const made = newInstance()
  claimNames(made)
  ;({ store, signers, names, blocks } = newInstance(limits, made.store))
}

beforeEach(() => {
  start()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const write = (body: unknown) => blocks.write(body, AT)
const publish = (...list: unknown[]) => write({ publish: list })
const unpublish = (...list: unknown[]) => write({ unpublish: list })
const card = (signed: unknown) => write({ profile: signed })

const published = (...results: string[]) => ({ ok: true, value: { published: results, unpublished: [] } })
const unpublished = (...results: string[]) => ({ ok: true, value: { published: [], unpublished: results } })
const profiled = (result: string) => ({ ok: true, value: { published: [], unpublished: [], profile: result } })
const refused = (code: string, item?: object) => ({ ok: false, error: item === undefined ? { code } : { code, item } })
const itemOfList = (list: 'publish' | 'unpublish', index = 0) => ({ list, index })
const inPublish = itemOfList('publish')
const inUnpublish = itemOfList('unpublish')
const inProfile = { list: 'profile' }

/** The stored bytes at an address, whatever is there. */
const heldAt = (id: string, author = ana) => store.blockAt(author.key, id)?.document
const readBack = (id: string) => blocks.read(ana.key, id)
const served = (signed: unknown) => ({ ok: true, value: bytesOf(signed) })
const remove = (device: Device) => signers.storeRemoval({ person: device.owner.key, device: device.key }, removalOf(device, day(13)), AT)

function release(at: number): SignedHandleRelease {
  return signHandleRelease({ domain: DOMAIN, author: ana.key, releasedAt: at }, anaDesktop.seed, anaDesktop.proof)
}

/** Ana leaves at the 20th and takes her name back on the 21st, which sets the floor at the 20th. */
function leaveAndComeBack(): void {
  expect(names.leave(ana.key, release(day(20)), AT)).toMatchObject({ ok: true })
  expect(names.claim('ana', claimOf('ana', { at: day(21) }), AT)).toMatchObject({ ok: true })
}

/** Ana's version of the 12th, and one signed after it. */
const version = blockOf('row')
const later = blockOf('row', { at: day(14), content: 'A later list' })
/** The same body as `version`, signed by Ana's other computer. */
const resigned = blockOf('row', { by: anaLaptop })

describe('a block that arrives', () => {
  it('signed at or before the floor, whatever is held, is `stale`', async () => {
    await publish(version)
    leaveAndComeBack()
    expect(await publish(blockOf('row', { at: day(19) }))).toEqual(refused('stale', inPublish))
    expect(await publish(blockOf('row', { at: day(20) }))).toEqual(refused('stale', inPublish))
    expect(heldAt('row')).toBeUndefined()
    expect(await publish(blockOf('row', { at: day(21) }))).toEqual(published('stored'))
  })

  it('with nothing held at its address, is stored', async () => {
    expect(await publish(version)).toEqual(published('stored'))
    expect(readBack('row')).toEqual(served(version))
    expect(store.blockAt(ana.key, 'row')).toMatchObject({
      state: 'published',
      signedAt: stamp(12),
      signer: ana.key,
      device: anaDesktop.key,
      receivedAt: '2026-12-24T12:00:00Z',
    })
  })

  it('over a block signed earlier, replaces it', async () => {
    await publish(version)
    expect(await publish(later)).toEqual(published('stored'))
    expect(readBack('row')).toEqual(served(later))
  })

  it('signed at the same time with the same fingerprint and the same bytes, is `unchanged`', async () => {
    await publish(version)
    expect(await publish(version)).toEqual(published('unchanged'))
  })

  it('signed at the same time with the same fingerprint and another signer’s proof, replaces the document: `resigned`', async () => {
    await publish(version)
    expect(await publish(resigned)).toEqual(published('resigned'))
    expect(readBack('row')).toEqual(served(resigned))
    expect(store.blockAt(ana.key, 'row')?.device).toBe(anaLaptop.key)
  })

  it('signed by the computer that signed what is held, with other unsigned bytes, is `unchanged` and changes nothing', async () => {
    await publish(version)
    expect(await publish({ ...version, note: 'added on the way' })).toEqual(published('unchanged'))
    expect(readBack('row')).toEqual(served(version))
  })

  it('signed at the same time with another fingerprint, is a `conflict`', async () => {
    await publish(version)
    expect(await publish(blockOf('row', { content: 'Another list' }))).toEqual(refused('conflict', inPublish))
    expect(readBack('row')).toEqual(served(version))
  })

  it('over a block signed later, is `stale`', async () => {
    await publish(later)
    expect(await publish(version)).toEqual(refused('stale', inPublish))
    expect(readBack('row')).toEqual(served(later))
  })

  it('over a tombstone signed earlier, takes its place', async () => {
    await unpublish(tombstoneOf('row', { at: day(11) }))
    expect(await publish(version)).toEqual(published('stored'))
    expect(readBack('row')).toEqual(served(version))
  })

  it.each([
    ['at the same time', 12],
    ['later', 14],
  ])('over a tombstone signed %s, is `stale`', async (_when, of) => {
    await unpublish(tombstoneOf('row', { at: day(of) }))
    expect(await publish(version)).toEqual(refused('stale', inPublish))
    expect(readBack('row')).toMatchObject({ ok: false, error: { code: 'unpublished' } })
  })
})

describe('a tombstone that arrives', () => {
  const tombstone = tombstoneOf('row')

  it('signed at or before the floor, whatever is held, is `stale`', async () => {
    leaveAndComeBack()
    await publish(blockOf('row', { at: day(22) }))
    expect(await unpublish(tombstoneOf('row', { at: day(20) }))).toEqual(refused('stale', inUnpublish))
    expect(await unpublish(tombstoneOf('other', { at: day(20) }))).toEqual(refused('stale', inUnpublish))
    expect(store.blockAt(ana.key, 'row')?.state).toBe('published')
  })

  it('with nothing held at its address, is stored', async () => {
    expect(await unpublish(tombstone)).toEqual(unpublished('unpublished'))
    expect(store.blockAt(ana.key, 'row')).toMatchObject({ state: 'unpublished', fingerprint: null, signedAt: stamp(12) })
    expect(heldAt('row')).toEqual(bytesOf(tombstone))
  })

  it.each([
    ['earlier', 11],
    ['at the same time', 12],
  ])('over a block signed %s, takes its place', async (_when, of) => {
    await publish(blockOf('row', { at: day(of) }))
    expect(await unpublish(tombstone)).toEqual(unpublished('unpublished'))
    expect(heldAt('row')).toEqual(bytesOf(tombstone))
    expect(readBack('row')).toEqual({ ok: false, error: { code: 'unpublished', tombstone } })
  })

  it('over a block signed later, is `stale`', async () => {
    await publish(later)
    expect(await unpublish(tombstone)).toEqual(refused('stale', inUnpublish))
    expect(readBack('row')).toEqual(served(later))
  })

  it('over a tombstone signed earlier, replaces it', async () => {
    await unpublish(tombstoneOf('row', { at: day(11) }))
    expect(await unpublish(tombstone)).toEqual(unpublished('unpublished'))
    expect(heldAt('row')).toEqual(bytesOf(tombstone))
  })

  it('over a tombstone signed at the same time, is `unchanged`, and the first is kept', async () => {
    await unpublish(tombstone)
    expect(await unpublish(tombstoneOf('row', { by: anaLaptop }))).toEqual(unpublished('unchanged'))
    expect(heldAt('row')).toEqual(bytesOf(tombstone))
  })

  it('over a tombstone signed later, is `stale`', async () => {
    await unpublish(tombstoneOf('row', { at: day(14) }))
    expect(await unpublish(tombstone)).toEqual(refused('stale', inUnpublish))
  })
})

describe('what a write checks', () => {
  it('refuses a tampered block and stores nothing', async () => {
    expect(await publish({ ...version, block: { ...version.block, content: 'Changed' } })).toEqual(refused('bad-signature', inPublish))
    expect(heldAt('row')).toBeUndefined()
  })

  it('refuses a block signed by a computer whose removal it holds', async () => {
    remove(anaDesktop)
    expect(await publish(version)).toEqual(refused('removed', inPublish))
    expect(heldAt('row')).toBeUndefined()
  })

  it('refuses a shared node’s version from someone with no grant, and stores it with the grant', async () => {
    expect(await publish(forcedBlockOf('shelf', { author: bookshops, by: beaLaptop }))).toEqual(refused('no-grant', inPublish))
    expect(await publish(blockOf('shelf', { author: bookshops, by: beaLaptop, grant: beasGrant }))).toEqual(published('stored'))
  })

  it('refuses a block whose author has no name here, before it judges the next one', async () => {
    const unnamed = blockOf('row', { author: cai, by: caiLaptop })
    expect(await publish(unnamed)).toEqual(refused('not-registered', inPublish))
    expect(await publish(unnamed, { ...version, sig: 'a'.repeat(128) })).toEqual(refused('not-registered', inPublish))
  })

  it('refuses a document dated more than five minutes ahead, and takes one four minutes ahead', async () => {
    expect(await publish(blockOf('row', { at: AT + 6 * MINUTE }))).toEqual(refused('ahead-of-clock', inPublish))
    expect(await unpublish(tombstoneOf('row', { at: AT + 6 * MINUTE }))).toEqual(refused('ahead-of-clock', inUnpublish))
    expect(await card(cardOf('Ana Lima', { at: AT + 6 * MINUTE }))).toEqual(refused('ahead-of-clock', inProfile))
    expect(await publish(blockOf('row', { at: AT + 4 * MINUTE }))).toEqual(published('stored'))
  })

  it('refuses a block over the largest document, and takes one of exactly that size', async () => {
    const size = bytesOf(version).byteLength
    start({ block_bytes: size - 1 })
    expect(await publish(version)).toEqual(refused('too-large', inPublish))
    start({ block_bytes: size })
    expect(await publish(version)).toEqual(published('stored'))
  })

  it('refuses a block whose unread grant holds text that isn’t well formed, and stores nothing', async () => {
    expect(await publish({ ...version, grant: { ...beasGrant, note: '\ud800' } })).toEqual(refused('malformed', inPublish))
    expect(heldAt('row')).toBeUndefined()
  })

  it('asks the check first, then the form and size, then the clock, then the name', async () => {
    const tampered = { ...version, sig: 'a'.repeat(128) }
    start({ block_bytes: 10 })
    expect(await publish(tampered)).toEqual(refused('bad-signature', inPublish))
    expect(await publish(blockOf('row', { at: AT + 6 * MINUTE }))).toEqual(refused('too-large', inPublish))
    start()
    const ahead = blockOf('row', { at: AT + 6 * MINUTE })
    expect(await publish({ ...ahead, grant: { ...beasGrant, note: '\ud800' } })).toEqual(refused('malformed', inPublish))
    expect(await publish(blockOf('row', { author: cai, by: caiLaptop, at: AT + 6 * MINUTE }))).toEqual(refused('ahead-of-clock', inPublish))
  })

  it('judges the blocks first, then the requests to unpublish, then the card', async () => {
    const bad = { ...version, sig: 'a'.repeat(128) }
    const badTombstone = { ...tombstoneOf('x'), sig: 'a'.repeat(128) }
    const badCard = { ...cardOf('Ana Lima'), sig: 'a'.repeat(128) }
    expect(await write({ publish: [bad], unpublish: [badTombstone], profile: badCard })).toEqual(refused('bad-signature', inPublish))
    expect(await write({ publish: [version], unpublish: [badTombstone], profile: badCard })).toEqual(refused('bad-signature', inUnpublish))
    expect(await write({ publish: [version], profile: badCard })).toEqual(refused('bad-signature', inProfile))
    expect(heldAt('row')).toBeUndefined()
  })
})

describe('the shape of a request', () => {
  it.each([null, 'a write', [], {}, { publish: [] }, { publish: [], unpublish: [] }])('refuses %j as `malformed`', async (body) => {
    expect(await write(body)).toEqual(refused('malformed'))
  })

  it.each([{ publish: {} }, { publish: null }, { unpublish: 'row' }])('refuses %j beside a good list', async (body) => {
    expect(await write({ publish: [version], ...body })).toEqual(refused('malformed'))
    expect(heldAt('row')).toBeUndefined()
  })

  it.each([
    ['two blocks', { publish: [version, later] }],
    ['a block and a tombstone', { publish: [version], unpublish: [tombstoneOf('row', { at: day(14) })] }],
    ['two tombstones', { unpublish: [tombstoneOf('row'), tombstoneOf('row', { at: day(14) })] }],
  ])('refuses one address twice: %s', async (_what, body) => {
    expect(await write(body)).toEqual(refused('malformed'))
    expect(heldAt('row')).toBeUndefined()
  })

  it('takes one id under two authors', async () => {
    expect(await publish(version, blockOf('row', { author: bookshops, by: beaLaptop, grant: beasGrant }))).toEqual(published('stored', 'stored'))
  })

  it('takes 1,000 documents and no more', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => blockOf(`row-${i}`))
    expect(await publish(...many)).toEqual(refused('malformed'))
    expect(heldAt('row-0')).toBeUndefined()
    expect(await publish(...many.slice(1))).toMatchObject({ ok: true })
  })

  it('takes as many documents as the settings say, the card counted as one', async () => {
    start({ items_per_write: 2 })
    const two = [blockOf('a'), blockOf('b')]
    expect(await write({ publish: two, profile: cardOf('Ana Lima') })).toEqual(refused('malformed'))
    expect(await publish(...two, blockOf('c'))).toEqual(refused('malformed'))
    expect(await publish(...two)).toEqual(published('stored', 'stored'))
  })
})

describe('a write is all or nothing', () => {
  it('stores none of three blocks when the third is refused by its check, and names it', async () => {
    const tampered = { ...blockOf('c'), sig: 'a'.repeat(128) }
    expect(await publish(blockOf('a'), blockOf('b'), tampered)).toEqual(refused('bad-signature', itemOfList('publish', 2)))
    expect(heldAt('a')).toBeUndefined()
  })

  it('stores none of three blocks when the third is refused by what is held', async () => {
    await publish(blockOf('c', { at: day(14) }))
    expect(await publish(blockOf('a'), blockOf('b'), blockOf('c'))).toEqual(refused('stale', itemOfList('publish', 2)))
    expect(heldAt('a')).toBeUndefined()
    expect(heldAt('b')).toBeUndefined()
    expect(store.authorRow(ana.key)?.blocks).toBe(1)
  })

  it('lands a parent’s new version and its dropped row’s tombstone together', async () => {
    await publish(blockOf('list', { children: ['a', 'b'] }), blockOf('a'), blockOf('b'))
    const parent = blockOf('list', { children: ['a'], at: day(14) })
    expect(await write({ publish: [parent], unpublish: [tombstoneOf('b', { at: day(14) })] })).toEqual({
      ok: true,
      value: { published: ['stored'], unpublished: ['unpublished'] },
    })
    expect(readBack('list')).toEqual(served(parent))
    expect(readBack('b')).toMatchObject({ error: { code: 'unpublished' } })
  })

  it('keeps the statement of each computer whose document it accepted', async () => {
    await publish(resigned)
    expect(signers.devicesOf(ana.key)).toMatchObject({
      value: { statements: expect.arrayContaining([anaDesktop.proof.statement, anaLaptop.proof.statement]) as unknown },
    })
  })
})

describe('the replays a write refuses', () => {
  it('refuses the same block after an unpublish, and stores a version signed later', async () => {
    await publish(version)
    await unpublish(tombstoneOf('row'))
    expect(await publish(version)).toEqual(refused('stale', inPublish))
    expect(await publish(later)).toEqual(published('stored'))
  })

  it('refuses a block signed before the release, once its author has left and come back', async () => {
    await publish(version)
    leaveAndComeBack()
    expect(await publish(version)).toEqual(refused('stale', inPublish))
    expect(heldAt('row')).toBeUndefined()
  })

  it('withholds a block once its computer is removed, and serves it again signed by another', async () => {
    await publish(version)
    remove(anaDesktop)
    const removal = removalOf(anaDesktop, day(13))
    expect(readBack('row')).toEqual({ ok: false, error: { code: 'withheld', removal } })
    expect(blocks.list(ana.key, {})).toMatchObject({ value: { blocks: [{ id: 'row', withheld: true }] } })
    // The old copy can't be sent again, and the other computer's signature of the same body can.
    expect(await publish(version)).toEqual(refused('removed', inPublish))
    expect(await publish(resigned)).toEqual(published('resigned'))
    expect(readBack('row')).toEqual(served(resigned))
    expect(blocks.list(ana.key, {})).not.toHaveProperty('value.blocks.0.withheld')
  })
})

describe('the second look between the phases', () => {
  /** A clock that moves `by` milliseconds at each reading. */
  const clock = (by: number) => {
    let read = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (read += by))
  }

  it('refuses a write whose signer was removed while the two phases were apart', async () => {
    clock(0)
    const hundred = Array.from({ length: 100 }, (_, i) => blockOf(`row-${i}`))
    setImmediate(() => remove(anaDesktop))
    expect(await publish(...hundred)).toEqual(refused('removed', inPublish))
    expect(heldAt('row-0')).toBeUndefined()
  })

  it('refuses a write whose author left while the two phases were apart', async () => {
    clock(0)
    setImmediate(() => names.leave(ana.key, release(day(11)), AT))
    expect(await publish(version)).toEqual(refused('not-registered', inPublish))
    expect(heldAt('row')).toBeUndefined()
  })

  it('gives way in phase one each time 8 ms have passed, so a removal is seen by the next check', async () => {
    clock(4)
    const turns = vi.spyOn(globalThis, 'setImmediate')
    setImmediate(() => remove(anaDesktop))
    turns.mockClear()
    const rows = Array.from({ length: 6 }, (_, i) => blockOf(`row-${i}`))
    // Two readings of 4 ms make 8, so the first turn comes after the second block.
    expect(await publish(...rows)).toEqual(refused('removed', itemOfList('publish', 2)))
    expect(turns).toHaveBeenCalledTimes(1)
  })

  it('counts the 8 ms from its last turn', async () => {
    clock(4)
    const turns = vi.spyOn(globalThis, 'setImmediate')
    const rows = Array.from({ length: 6 }, (_, i) => blockOf(`row-${i}`))
    expect(await publish(...rows)).toMatchObject({ ok: true })
    // A turn after every second block, and the one between the phases.
    expect(turns).toHaveBeenCalledTimes(4)
  })
})

describe('the limits of a write', () => {
  const size = (...signed: unknown[]) => signed.reduce<number>((sum, one) => sum + bytesOf(one).byteLength, 0)

  it('refuses more addresses than an author may use, tombstones among them, and stores nothing', async () => {
    start({ blocks_per_author: 2 })
    const three = [blockOf('a'), blockOf('b'), blockOf('c')]
    expect(await publish(...three)).toEqual(refused('over-quota'))
    expect(heldAt('a')).toBeUndefined()
    expect(await write({ publish: [blockOf('a'), blockOf('b')], unpublish: [tombstoneOf('c')] })).toEqual(refused('over-quota'))
    expect(await publish(blockOf('a'), blockOf('b'))).toEqual(published('stored', 'stored'))
    // A new version takes no new address.
    expect(await publish(blockOf('a', { at: day(14) }))).toEqual(published('stored'))
    expect(await unpublish(tombstoneOf('c'))).toEqual(refused('over-quota'))
  })

  it('holds each author to the limit on their own', async () => {
    start({ blocks_per_author: 1 })
    expect(await publish(version, blockOf('row', { author: bookshops, by: beaLaptop, grant: beasGrant }))).toEqual(published('stored', 'stored'))
  })

  it('refuses a write that would take its author over the quota, and takes one that reaches it', async () => {
    await publish(version)
    const held = store.countHeld(ana.key).bytes
    start({ bytes_per_author: held - 1 })
    expect(await publish(version)).toEqual(refused('over-quota'))
    expect(heldAt('row')).toBeUndefined()
    expect(store.authorRow(ana.key)?.bytes).toBe(held - size(version))
    start({ bytes_per_author: held })
    expect(await publish(version)).toEqual(published('stored'))
    expect(store.authorRow(ana.key)?.bytes).toBe(held)
  })

  it('counts the card', async () => {
    await publish(version)
    const held = store.countHeld(ana.key).bytes
    start({ bytes_per_author: held })
    await publish(version)
    expect(await card(cardOf('Ana Lima'))).toEqual(refused('over-quota'))
    expect(store.profileOf(ana.key)).toBeUndefined()
  })

  it('counts the statement noted for a member toward the member', async () => {
    const grant = makePublishGrant(bookshops.seed, cai.key, VOUCHED)
    const shelf = blockOf('shelf', { author: bookshops, by: caiLaptop, grant })
    start({ bytes_per_author: 4000 })
    // Cai's own quota is taken up by what is already kept under his key.
    store.putDevice(cai.key, 'f'.repeat(64), new Uint8Array(3900), stamp(10))
    expect(await publish(shelf)).toEqual(refused('over-quota'))
    expect(store.devicesOf(cai.key)).toHaveLength(1)
    expect(heldAt('shelf', bookshops)).toBeUndefined()
  })
})

describe('a limit lowered below what an author holds', () => {
  const shelf = blockOf('shelf', { content: 'A shelf of poetry, travel writing and field guides, bought over many years'.repeat(8) })

  /** Ana holds two blocks and a card, and the operator then lowers her limits to `limits`. */
  async function lowered(limits: Partial<InstanceLimits>): Promise<void> {
    await write({ publish: [version, shelf], profile: cardOf('Ana Lima') })
    ;({ store, signers, names, blocks } = newInstance(limits, store))
  }

  it('takes a request to unpublish, and refuses what adds bytes', async () => {
    await lowered({ bytes_per_author: 1 })
    const held = store.countHeld(ana.key).bytes
    expect(await publish(blockOf('new'))).toEqual(refused('over-quota'))
    expect(await publish(blockOf('row', { at: day(14), content: 'A list of bookshops, and of the two cafés beside them' }))).toEqual(refused('over-quota'))
    expect(heldAt('row')).toEqual(bytesOf(version))
    expect(store.authorRow(ana.key)?.bytes).toBe(held)
    // What leaves her bytes where they were, or lower, is taken.
    expect(await publish(version)).toEqual(published('unchanged'))
    expect(await unpublish(tombstoneOf('shelf', { at: day(14) }))).toEqual(unpublished('unpublished'))
    expect(store.authorRow(ana.key)?.bytes).toBeLessThan(held)
  })

  it('takes a request to unpublish from a computer new here, though it and the statement are larger than the block', async () => {
    await lowered({ bytes_per_author: 1 })
    const before = store.countHeld(ana.key).bytes
    const request = tombstoneOf('row', { at: day(14), by: anaLaptop })
    expect(bytesOf(request).byteLength + bytesOf(anaLaptop.proof.statement).byteLength).toBeGreaterThan(bytesOf(version).byteLength)
    // A request at an address she doesn't hold takes nothing away, and neither does one sent beside a new block.
    expect(await unpublish(tombstoneOf('never', { at: day(14), by: anaLaptop }))).toEqual(refused('over-quota'))
    expect(await write({ publish: [blockOf('new')], unpublish: [request] })).toEqual(refused('over-quota'))
    expect(await unpublish(request)).toEqual(unpublished('unpublished'))
    expect(store.authorRow(ana.key)?.bytes).toBeGreaterThan(before)
  })

  it('takes a new version at an address she uses, and refuses a new address', async () => {
    await lowered({ blocks_per_author: 1 })
    expect(await publish(blockOf('new'))).toEqual(refused('over-quota'))
    expect(await publish(later)).toEqual(published('stored'))
    expect(await unpublish(tombstoneOf('shelf', { at: day(14) }))).toEqual(unpublished('unpublished'))
  })

  it('lets her leave, judged once her blocks and card are deleted', async () => {
    await lowered({ bytes_per_author: 1, blocks_per_author: 1 })
    expect(names.leave(ana.key, release(day(20)), AT)).toEqual({ ok: true, value: { result: 'released', blocks_removed: 2 } })
  })
})

describe('the card', () => {
  const first = cardOf('Ana Lima', { at: day(12) })
  const shown = () => {
    const answer = names.author(ana.key)
    return answer.ok ? answer.value.profile : undefined
  }

  it('is stored alone, and a later one replaces it', async () => {
    expect(await card(first)).toEqual(profiled('stored'))
    expect(shown()).toEqual(first)
    const second = cardOf('Ana L.', { at: day(14) })
    expect(await card(second)).toEqual(profiled('stored'))
    expect(shown()).toEqual(second)
  })

  it('rides a write of blocks', async () => {
    expect(await write({ publish: [version], profile: first })).toEqual({ ok: true, value: { published: ['stored'], unpublished: [], profile: 'stored' } })
  })

  it('answers `stale` to an earlier one and `unchanged` to the same bytes', async () => {
    await card(first)
    expect(await card(cardOf('Ana L.', { at: day(11) }))).toEqual(refused('stale', inProfile))
    expect(await card(first)).toEqual(profiled('unchanged'))
    expect(await card({ ...first, note: 'added on the way' })).toEqual(profiled('unchanged'))
    expect(shown()).toEqual(first)
  })

  it('keeps, of two signed in the same second, the one with the higher fingerprint, whichever arrives first', async () => {
    const [a, b] = [cardOf('Ana Lima'), cardOf('Ana L.')]
    const winner: SignedProfile = laterProfile(a, b)
    const loser = winner === a ? b : a
    await card(loser)
    expect(await card(winner)).toEqual(profiled('stored'))
    expect(shown()).toEqual(winner)
    start()
    await card(winner)
    expect(await card(loser)).toEqual(refused('stale', inProfile))
    expect(shown()).toEqual(winner)
  })

  it('answers `resigned` to the same card signed by another computer, and serves that one once the first is removed', async () => {
    await card(first)
    const again = cardOf('Ana Lima', { at: day(12), by: anaLaptop })
    expect(await card(again)).toEqual(profiled('resigned'))
    remove(anaDesktop)
    expect(shown()).toEqual(again)
  })

  it('is refused for an author with no name here', async () => {
    expect(await card(cardOf('Cai', { author: cai, by: caiLaptop }))).toEqual(refused('not-registered', inProfile))
  })

  it('is refused from a removed computer, and a stored one drops out once its computer is removed', async () => {
    await card(first)
    remove(anaDesktop)
    expect(shown()).toBeUndefined()
    expect(await card(cardOf('Ana L.', { at: day(14) }))).toEqual(refused('removed', inProfile))
  })

  it('signed at or before the floor is `stale` once its author is back', async () => {
    leaveAndComeBack()
    expect(await card(cardOf('Ana Lima', { at: day(20) }))).toEqual(refused('stale', inProfile))
    expect(await card(cardOf('Ana Lima', { at: day(21) }))).toEqual(profiled('stored'))
  })

  it('is refused when its grant does not let the signer speak', async () => {
    const body = cardOf('Shelf', { author: bookshops, by: beaLaptop, grant: beasGrant }).profile
    const bare = { profile: body, sig: signAs('profile', body, beaLaptop.seed), signer: beaLaptop.proof }
    expect(await card(bare)).toEqual(refused('no-grant', inProfile))
    expect(await card({ ...bare, grant: makePublishGrant(bookshops.seed, bea.key, VOUCHED) })).toEqual(profiled('stored'))
  })
})

describe('reading a block', () => {
  it('answers `not-found` for an author it doesn’t hold and for an address with nothing', async () => {
    expect(blocks.read(cai.key, 'row')).toEqual(refused('not-found'))
    expect(readBack('row')).toEqual(refused('not-found'))
  })

  it('answers `released` with the release for every address of an author who left', async () => {
    await publish(version)
    names.leave(ana.key, release(day(20)), AT)
    const gone = { ok: false, error: { code: 'released', release: release(day(20)) } }
    expect(readBack('row')).toEqual(gone)
    expect(blocks.list(ana.key, {})).toEqual(gone)
  })
})

describe('listing an author’s blocks', () => {
  const ids = (query: Parameters<typeof blocks.list>[1]) => {
    const answer = blocks.list(ana.key, query)
    if (!answer.ok) throw new Error(answer.error.code)
    return { ids: answer.value.blocks.map((block) => block.id), more: answer.value.more }
  }
  /** Rows with no document worth reading, which a list doesn't open. */
  const put = (count: number) => {
    for (let i = 0; i < count; i++) {
      const id = `row-${String(i).padStart(4, '0')}`
      store.putBlock({
        author: ana.key,
        id,
        state: 'published',
        signedAt: stamp(12),
        fingerprint: 'e'.repeat(64),
        signer: ana.key,
        device: anaDesktop.key,
        document: new Uint8Array(1),
        receivedAt: stamp(12),
      })
    }
  }

  it('lists what is published by id, a page at a time, and leaves out what was unpublished', async () => {
    await publish(blockOf('c'), blockOf('a'), blockOf('b', { by: anaLaptop }), blockOf('d'))
    await unpublish(tombstoneOf('d'))
    expect(ids({ limit: '2' })).toEqual({ ids: ['a', 'b'], more: 'b' })
    expect(ids({ limit: '2', after: 'b' })).toEqual({ ids: ['c'], more: undefined })
    expect(ids({ limit: '3' })).toEqual({ ids: ['a', 'b', 'c'], more: undefined })
    expect(ids({ device: anaLaptop.key })).toEqual({ ids: ['b'], more: undefined })
  })

  it('answers what a summary says of each block', async () => {
    await publish(version)
    expect(blocks.list(ana.key, {})).toEqual({
      ok: true,
      value: {
        blocks: [{ id: 'row', fingerprint: store.blockAt(ana.key, 'row')?.fingerprint, published_at: stamp(12), signer: ana.key, device: anaDesktop.key }],
      },
    })
  })

  it('holds 100 unless asked otherwise, and never more than 1,000', () => {
    put(1001)
    expect(ids({}).ids).toHaveLength(100)
    expect(ids({ limit: '5000' }).ids).toHaveLength(1000)
  })

  it('answers `not-found` for an author it doesn’t hold', () => {
    expect(blocks.list(cai.key, {})).toEqual(refused('not-found'))
  })
})
