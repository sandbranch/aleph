// The rules of names (the N3 plan's section 4.7), each beside the test that holds it. The
// refusals run in the plan's order, so several tests give a document two faults and read
// which one is named.

import { makeProfile, signAs, signHandleClaim, signHandleRelease, signProfile } from '@aleph/identity'
import type { PublishGrant } from '@aleph/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../db/open.js'
import { makeStore } from '../db/store.js'
import {
  ana,
  anaDesktop,
  anaLaptop,
  bea,
  beaLaptop,
  beasGrant,
  bookshops,
  cai,
  caiLaptop,
  removalOf,
  type Device,
  type Party,
} from '../test-support/parties.js'
import { AT, day, DOMAIN, MINUTE, settings, stamp } from '../test-support/instance.js'
import { bytesOf } from './documents.js'
import { makeHandles } from './handles.js'
import type { InstanceSettings } from './settings.js'
import { makeSigners } from './signers.js'

function instance(over: Partial<InstanceSettings> = {}, store = makeStore(openDatabase(':memory:'))) {
  const signers = makeSigners(store, settings(over).limits)
  return { store, signers, names: makeHandles(store, signers, settings(over)) }
}

let { store, signers, names } = instance()

beforeEach(() => {
  ;({ store, signers, names } = instance())
})

interface Claimed {
  name?: string
  author?: Party
  by?: Device
  at?: number
  domain?: string
  grant?: PublishGrant
}

const claimOf = ({ name = 'ana', author = ana, by = anaDesktop, at = day(10), domain = DOMAIN, grant }: Claimed = {}) =>
  signHandleClaim({ name, domain, author: author.key, claimedAt: at }, by.seed, by.proof, grant)

/** Claims a name, sending it to the path of that name. */
const claim = (of: Claimed = {}) => names.claim(of.name ?? 'ana', claimOf(of), AT)

const releaseBy = (by: Device = anaDesktop, at = day(20), domain = DOMAIN, author: Party = ana) =>
  signHandleRelease({ domain, author: author.key, releasedAt: at }, by.seed, by.proof)
const leave = (by: Device = anaDesktop, at = day(20)) => names.leave(ana.key, releaseBy(by, at), AT)

const refused = (code: string, extra: object = {}) => ({ ok: false, error: { code, ...extra } })
const claimed = (result: string, name = 'ana', author: Party = ana) => ({ ok: true, value: { result, name, author: author.key } })
const known = (name: string, author: Party = ana) => ({ ok: true, value: { names: { [name]: author.key } } })
const nobody = { ok: true, value: { names: {} } }

/** What `readAuthor` answers of Ana. */
function anaNow() {
  const answer = names.author(ana.key)
  if (!answer.ok) throw new Error(`no answer for Ana: ${answer.error.code}`)
  return answer.value
}

/** A card of Ana's, stored as the write of step 7 will store it. */
function storeCard(by: Device = anaDesktop) {
  const card = signProfile(makeProfile({ author: ana.key, name: 'Ana Lima', issuedAt: day(10) }), by.seed, by.proof)
  store.putProfile({
    author: ana.key,
    issuedAt: stamp(10),
    fingerprint: 'e'.repeat(64),
    signer: ana.key,
    device: by.key,
    document: bytesOf(card),
    receivedAt: stamp(10),
  })
  return card
}

const storeBlock = (author: Party, id: string) => {
  store.putBlock({
    author: author.key,
    id,
    state: 'published',
    signedAt: stamp(10),
    fingerprint: 'e'.repeat(64),
    signer: author.key,
    device: anaDesktop.key,
    document: bytesOf({ id }),
    receivedAt: stamp(10),
  })
  store.countHeld(author.key)
}

describe('claiming a name', () => {
  it('registers it, and wellKnown answers the key', () => {
    expect(claim()).toEqual(claimed('claimed'))
    expect(names.wellKnown('ana')).toEqual(known('ana'))
    expect(anaNow()).toEqual({ author: ana.key, blocks: 0, name: 'ana', claim: claimOf() })
    expect(store.authorRow(ana.key)?.registeredAt).toBe('2026-12-24T12:00:00Z')
    expect(store.nameRow('ana')).toMatchObject({ claimedAt: stamp(10), receivedAt: '2026-12-24T12:00:00Z' })
  })

  it('keeps the statement of the computer that signed it', () => {
    claim()
    expect(signers.devicesOf(ana.key)).toMatchObject({ value: { statements: [anaDesktop.proof.statement] } })
  })

  it('refuses what the document’s check refuses, under the check’s own reason', () => {
    const signed = claimOf()
    const send = (value: unknown) => names.claim('ana', value, AT)
    expect(send({ ...signed, claim: { ...signed.claim, v: 2 } })).toEqual(refused('unknown-version'))
    expect(send({ ...signed, claim: { ...signed.claim, name: 'Ana' } })).toEqual(refused('malformed'))
    expect(send({ ...signed, claim: { ...signed.claim, claimed_at: stamp(11) } })).toEqual(refused('bad-signature'))
    // Bea signs for Ana's key, with no grant and then with a grant of another key.
    const byBea = { claim: signed.claim, sig: signAs('handle', signed.claim, beaLaptop.seed), signer: beaLaptop.proof }
    expect(send(byBea)).toEqual(refused('no-grant'))
    expect(send({ ...byBea, grant: beasGrant })).toEqual(refused('bad-grant'))
    expect(store.nameRow('ana')).toBeUndefined()
  })

  it('refuses a claim by a computer whose removal it holds', () => {
    signers.noteDevice(anaDesktop.proof, AT)
    signers.storeRemoval({ person: ana.key, device: anaDesktop.key }, removalOf(anaDesktop, day(5)), AT)
    expect(claim()).toEqual(refused('removed'))
    expect(claim({ by: anaLaptop })).toEqual(claimed('claimed'))
  })

  it('refuses a claim sent to the path of another name, before it looks at the domain or the clock', () => {
    const elsewhere = claimOf({ domain: 'other.example', at: AT + 60 * MINUTE })
    expect(names.claim('ana-lima', elsewhere, AT)).toEqual(refused('address-mismatch'))
    expect(store.nameRow('ana-lima')).toBeUndefined()
    expect(store.nameRow('ana')).toBeUndefined()
  })

  it('refuses a claim made for another instance, before it looks at the clock', () => {
    expect(claim({ domain: 'other.example', at: AT + 60 * MINUTE })).toEqual(refused('wrong-domain'))
    expect(claim({ domain: 'aleph.example:8443' })).toEqual(refused('wrong-domain'))
    expect(store.nameRow('ana')).toBeUndefined()
  })

  it('refuses a claim dated more than five minutes ahead, and takes one five minutes ahead', () => {
    expect(claim({ at: AT + 6 * MINUTE })).toEqual(refused('ahead-of-clock'))
    expect(claim({ at: AT + 5 * MINUTE })).toEqual(claimed('claimed'))
  })

  it('refuses a reserved name, one its holder claimed before it was reserved among them', () => {
    expect(claim({ name: 'admin' })).toEqual(refused('name-reserved'))
    claim()
    const later = instance({ reservedNames: ['ana'] }, store).names
    // Reserved is answered before the name's holder is looked at.
    expect(later.claim('ana', claimOf({ at: day(11) }), AT)).toEqual(refused('name-reserved'))
    expect(later.claim('ana', claimOf({ author: bea, by: beaLaptop }), AT)).toEqual(refused('name-reserved'))
  })

  it('never gives a name to a second key: while it is held, after a rename and after its holder left', () => {
    const byBea = () => claim({ author: bea, by: beaLaptop, at: day(23) })
    claim()
    expect(byBea()).toEqual(refused('name-taken'))
    claim({ name: 'ana-lima', at: day(11) })
    expect(byBea()).toEqual(refused('name-taken'))
    expect(leave()).toMatchObject({ ok: true })
    expect(byBea()).toEqual(refused('name-taken'))
    expect(claim({ name: 'ana-lima', author: bea, by: beaLaptop, at: day(23) })).toEqual(refused('name-taken'))
    expect(store.authorRow(bea.key)).toBeUndefined()
  })

  it('gives a first name under `listed` only to a key on the list, and leaves no row for one refused', () => {
    expect(claim({ name: 'cai', author: cai, by: caiLaptop })).toEqual(refused('registration-closed'))
    expect(store.authorRow(cai.key)).toBeUndefined()
    expect(signers.devicesOf(cai.key)).toMatchObject({ value: { statements: [] } })
  })

  it('gives a first name under `open` to any key', () => {
    ;({ store, signers, names } = instance({ registration: 'open', registrationKeys: [] }))
    expect(claim({ name: 'cai', author: cai, by: caiLaptop })).toEqual(claimed('claimed', 'cai', cai))
  })

  it('asks the list only for a first name, so a key taken off it can still rename', () => {
    claim()
    const later = instance({ registrationKeys: [] }, store).names
    expect(later.claim('ana-lima', claimOf({ name: 'ana-lima', at: day(11) }), AT)).toEqual(claimed('renamed', 'ana-lima'))
  })

  it('lets a member with the grant claim a name for a shared node’s key, and that member’s removal is then taken', () => {
    expect(claim({ name: 'bookshops', author: bookshops, by: beaLaptop, grant: beasGrant })).toEqual(claimed('claimed', 'bookshops', bookshops))
    // Bea has no name here: her computer's statement is what makes her known.
    const removal = removalOf(beaLaptop, day(22))
    expect(signers.storeRemoval({ person: bea.key, device: beaLaptop.key }, removal, AT)).toEqual({ ok: true, value: { result: 'stored' } })
  })
})

describe('a write that fails part of the way', () => {
  /** An instance over the same database whose last write of a claim or a release fails. */
  const failing = () =>
    instance(
      {},
      {
        ...store,
        putDevice: () => {
          throw new Error('the disk is full')
        },
      },
    ).names

  it('leaves nothing of a claim behind', () => {
    expect(() => failing().claim('ana', claimOf(), AT)).toThrow('disk is full')
    expect(store.nameRow('ana')).toBeUndefined()
    expect(store.authorRow(ana.key)).toBeUndefined()
  })

  it('leaves the author where they were when a release fails', () => {
    claim()
    storeBlock(ana, 'one')
    expect(() => failing().leave(ana.key, releaseBy(), AT)).toThrow('disk is full')
    expect(anaNow()).toMatchObject({ name: 'ana', blocks: 1 })
    expect(store.blockAt(ana.key, 'one')).toBeDefined()
  })
})

describe('renaming', () => {
  beforeEach(() => {
    claim()
  })

  it('keeps the former name resolving to the key, with the name of today beside it', () => {
    expect(claim({ name: 'ana-lima', at: day(11) })).toEqual(claimed('renamed', 'ana-lima'))
    expect(names.resolve('ana')).toEqual({ ok: true, value: { name: 'ana', domain: DOMAIN, author: ana.key, current: 'ana-lima', claim: claimOf() } })
    expect(names.resolve('ana-lima')).toMatchObject({ value: { current: 'ana-lima', claim: claimOf({ name: 'ana-lima', at: day(11) }) } })
    expect(names.wellKnown('ana')).toEqual(known('ana'))
    expect(anaNow()).toMatchObject({ name: 'ana-lima', former_names: ['ana'] })
  })

  it('refuses a claim signed no later than the current one, so an old claim sent again does not rename back', () => {
    claim({ name: 'ana-lima', at: day(11) })
    expect(claim()).toEqual(refused('stale'))
    expect(claim({ name: 'ana-new', at: day(11) })).toEqual(refused('stale'))
    expect(anaNow().name).toBe('ana-lima')
    expect(store.nameRow('ana-new')).toBeUndefined()
  })

  it('keeps the latest claim of the current name, and answers `unchanged` either way', () => {
    expect(claim()).toEqual(claimed('unchanged'))
    expect(claim({ at: day(12) })).toEqual(claimed('unchanged'))
    expect(claim({ at: day(11) })).toEqual(claimed('unchanged'))
    expect(anaNow().claim).toEqual(claimOf({ at: day(12) }))
    // So the claim of the 12th also bars a rename signed before it.
    expect(claim({ name: 'ana-lima', at: day(11) })).toEqual(refused('stale'))
  })

  it('holds one author to five names, former ones among them, and lets them go back to one', () => {
    for (const [i, name] of ['two', 'three', 'four', 'five'].entries()) {
      expect(claim({ name: `ana-${name}`, at: day(11 + i) })).toMatchObject({ value: { result: 'renamed' } })
    }
    expect(claim({ name: 'ana-six', at: day(16) })).toEqual(refused('too-many-names'))
    expect(store.nameRow('ana-six')).toBeUndefined()
    expect(claim({ at: day(16) })).toEqual(claimed('renamed'))
    expect(anaNow()).toMatchObject({ name: 'ana', former_names: ['ana-five', 'ana-four', 'ana-three', 'ana-two'] })
  })

  it('keeps the claim in force after its computer is removed', () => {
    signers.storeRemoval({ person: ana.key, device: anaDesktop.key }, removalOf(anaDesktop, day(12)), AT)
    expect(names.resolve('ana')).toMatchObject({ ok: true, value: { claim: claimOf() } })
    expect(names.wellKnown('ana')).toEqual(known('ana'))
  })
})

describe('leaving', () => {
  beforeEach(() => {
    claim()
    claim({ name: 'ana-lima', at: day(11) })
    storeBlock(ana, 'one')
    storeBlock(ana, 'two')
  })

  it('deletes the author’s blocks and card, releases every name and keeps the release', () => {
    claim({ name: 'bea', author: bea, by: beaLaptop })
    storeBlock(bea, 'three')
    storeCard()
    signers.storeRemoval({ person: ana.key, device: anaLaptop.key }, removalOf(anaLaptop, day(12)), AT)
    expect(leave()).toEqual({ ok: true, value: { result: 'released', blocks_removed: 2 } })
    expect(store.blockAt(ana.key, 'one')).toBeUndefined()
    expect(store.profileOf(ana.key)).toBeUndefined()
    const release = releaseBy()
    for (const name of ['ana', 'ana-lima']) {
      expect(names.resolve(name)).toEqual(refused('released', { release }))
      expect(names.wellKnown(name)).toEqual(nobody)
    }
    expect(anaNow()).toEqual({ author: ana.key, blocks: 0, release })
    // The floor is the release's time, and removals stay.
    expect(store.authorRow(ana.key)).toMatchObject({ notBefore: stamp(20), blocks: 0 })
    // What is left is counted: the claims of both names, the release, the statement and the removal.
    expect(store.authorRow(ana.key)?.bytes).toBe(store.countHeld(ana.key).bytes)
    expect(signers.isRemoved(ana.key, anaLaptop.key)).toBe(true)
    expect(store.blockAt(bea.key, 'three')).toBeDefined()
    expect(names.wellKnown('bea')).toEqual(known('bea', bea))
  })

  it('keeps the statement of the computer that signed the release', () => {
    leave(anaLaptop)
    // Both were first seen in the same second, so neither comes first.
    const answer = signers.devicesOf(ana.key)
    expect(answer.ok && answer.value.statements).toHaveLength(2)
    expect(answer).toMatchObject({ value: { statements: expect.arrayContaining([anaDesktop.proof.statement, anaLaptop.proof.statement]) as unknown } })
  })

  it('answers the same release as `unchanged` when another of the author’s computers signed it, and keeps the first', () => {
    leave()
    expect(leave(anaLaptop)).toEqual({ ok: true, value: { result: 'unchanged', blocks_removed: 0 } })
    expect(anaNow().release).toEqual(releaseBy())
  })

  it('answers the same release sent again as `unchanged`, and another one as nothing to leave', () => {
    leave()
    expect(leave()).toEqual({ ok: true, value: { result: 'unchanged', blocks_removed: 0 } })
    expect(leave(anaDesktop, day(21))).toEqual(refused('not-found'))
    expect(anaNow().release).toEqual(releaseBy())
  })

  it('refuses a release from a key that has no name here', () => {
    expect(names.leave(cai.key, releaseBy(caiLaptop, day(20), DOMAIN, cai), AT)).toEqual(refused('not-found'))
  })

  it('refuses a release signed by a member who holds the grant', () => {
    claim({ name: 'bookshops', author: bookshops, by: beaLaptop, grant: beasGrant })
    const body = { v: 1, domain: DOMAIN, author: bookshops.key, released_at: stamp(20) }
    const byBea = { release: body, sig: signAs('handle-release', body, beaLaptop.seed), signer: beaLaptop.proof, grant: beasGrant }
    expect(names.leave(bookshops.key, byBea, AT)).toEqual(refused('wrong-author'))
    expect(names.wellKnown('bookshops')).toEqual(known('bookshops', bookshops))
  })

  it('refuses what the document’s check refuses, a removed computer’s release among them', () => {
    const signed = releaseBy()
    expect(names.leave(ana.key, { ...signed, release: { ...signed.release, released_at: stamp(21) } }, AT)).toEqual(refused('bad-signature'))
    signers.storeRemoval({ person: ana.key, device: anaDesktop.key }, removalOf(anaDesktop, day(12)), AT)
    expect(names.leave(ana.key, signed, AT)).toEqual(refused('removed'))
    expect(anaNow().name).toBe('ana-lima')
  })

  it('refuses a release of another key than the path’s, before the domain and the clock', () => {
    const elsewhere = releaseBy(anaDesktop, AT + 60 * MINUTE, 'other.example')
    expect(names.leave(bea.key, elsewhere, AT)).toEqual(refused('address-mismatch'))
  })

  it('refuses a release made for another instance, before the clock', () => {
    expect(names.leave(ana.key, releaseBy(anaDesktop, AT + 60 * MINUTE, 'other.example'), AT)).toEqual(refused('wrong-domain'))
    expect(anaNow().name).toBe('ana-lima')
  })

  it('refuses a release dated more than five minutes ahead, and takes one five minutes ahead', () => {
    expect(leave(anaDesktop, AT + 6 * MINUTE)).toEqual(refused('ahead-of-clock'))
    expect(leave(anaDesktop, AT + 5 * MINUTE)).toMatchObject({ ok: true, value: { result: 'released' } })
  })

  it('refuses a release signed no later than the current claim, and deletes nothing', () => {
    expect(leave(anaDesktop, day(11))).toEqual(refused('stale'))
    expect(leave(anaDesktop, day(10))).toEqual(refused('stale'))
    expect(anaNow()).toMatchObject({ name: 'ana-lima', blocks: 2 })
    expect(store.blockAt(ana.key, 'one')).toBeDefined()
  })
})

describe('coming back after leaving', () => {
  beforeEach(() => {
    claim()
    leave()
  })

  it('takes only a claim signed after the release, and keeps the release and its floor', () => {
    expect(claim()).toEqual(refused('stale'))
    expect(claim({ name: 'ana-lima', at: day(20) })).toEqual(refused('stale'))
    expect(claim({ name: 'ana-lima', at: day(21) })).toEqual(claimed('claimed', 'ana-lima'))
    expect(store.authorRow(ana.key)).toMatchObject({ notBefore: stamp(20), release: bytesOf(releaseBy()) })
    expect(anaNow()).toEqual({ author: ana.key, blocks: 0, name: 'ana-lima', claim: claimOf({ name: 'ana-lima', at: day(21) }) })
    // The name left behind stays released until it is claimed again.
    expect(names.resolve('ana')).toEqual(refused('released', { release: releaseBy() }))
    expect(names.wellKnown('ana')).toEqual(nobody)
    expect(claim({ at: day(22) })).toEqual(claimed('renamed'))
    expect(names.wellKnown('ana')).toEqual(known('ana'))
  })

  it('refuses the old release sent again once the author is back', () => {
    claim({ at: day(21) })
    expect(leave()).toEqual(refused('stale'))
    expect(names.wellKnown('ana')).toEqual(known('ana'))
  })
})

describe('the operator’s limits', () => {
  /** The bytes the instance holds of Ana once `run` has made them, on an instance of its own. */
  function heldAfter(run: (of: ReturnType<typeof instance>) => void, key = ana.key): number {
    const other = instance()
    run(other)
    return other.store.countHeld(key).bytes
  }
  const narrowed = (limits: Parameters<typeof settings>[1]) => instance({ limits: settings({}, limits).limits })
  const claimAna = (of: ReturnType<typeof instance>) => of.names.claim('ana', claimOf(), AT)

  it('holds one author to the number of names the settings give', () => {
    ;({ store, signers, names } = narrowed({ names_per_author: 2 }))
    claim()
    expect(claim({ name: 'ana-two', at: day(11) })).toEqual(claimed('renamed', 'ana-two'))
    expect(claim({ name: 'ana-three', at: day(12) })).toEqual(refused('too-many-names'))
  })

  it('refuses a claim that would take its author over the quota, and stores nothing of it', () => {
    const needed = heldAfter(claimAna)
    ;({ store, signers, names } = narrowed({ bytes_per_author: needed - 1 }))
    expect(claim()).toEqual(refused('over-quota'))
    expect(store.nameRow('ana')).toBeUndefined()
    expect(store.authorRow(ana.key)).toBeUndefined()
    expect(store.devicesOf(ana.key)).toEqual([])
    ;({ store, signers, names } = narrowed({ bytes_per_author: needed }))
    expect(claim()).toEqual(claimed('claimed'))
    expect(store.authorRow(ana.key)?.bytes).toBe(needed)
  })

  it('refuses the statement of a second computer that would take its person over the quota', () => {
    const needed = heldAfter(claimAna)
    ;({ store, signers, names } = narrowed({ bytes_per_author: needed }))
    claim()
    expect(claim({ by: anaLaptop })).toEqual(refused('over-quota'))
    expect(store.devicesOf(ana.key)).toHaveLength(1)
    expect(claim()).toEqual(claimed('unchanged'))
  })

  it('counts the statement noted for a member toward the member', () => {
    const bookshopsClaim = claimOf({ name: 'bookshops', author: bookshops, by: beaLaptop, grant: beasGrant })
    const claimBookshops = (of: ReturnType<typeof instance>) => of.names.claim('bookshops', bookshopsClaim, AT)
    const needed = heldAfter(claimBookshops, bookshops.key)
    ;({ store, signers, names } = narrowed({ bytes_per_author: needed }))
    // Bea's own quota is taken up by what she already holds here.
    store.addAuthor(bea.key, stamp(10))
    store.putBlock({
      author: bea.key,
      id: 'big',
      state: 'published',
      signedAt: stamp(10),
      fingerprint: 'e'.repeat(64),
      signer: bea.key,
      device: beaLaptop.key,
      document: new Uint8Array(needed),
      receivedAt: stamp(10),
    })
    expect(names.claim('bookshops', bookshopsClaim, AT)).toEqual(refused('over-quota'))
    expect(store.devicesOf(bea.key)).toEqual([])
    expect(store.nameRow('bookshops')).toBeUndefined()
  })

  it('takes a release over a limit lowered below what an author with only names holds', () => {
    claim()
    ;({ store, signers, names } = instance({ limits: settings({}, { bytes_per_author: 1 }).limits }, store))
    const before = store.authorRow(ana.key)?.bytes ?? 0
    // From a computer the instance has not seen, whose statement is kept with the release.
    expect(leave(anaLaptop)).toEqual({ ok: true, value: { result: 'released', blocks_removed: 0 } })
    expect(store.nameRow('ana')?.state).toBe('released')
    // Both are counted on her row, so the next change is judged against what she holds.
    expect(store.authorRow(ana.key)?.bytes).toBeGreaterThan(before)
  })

  it('counts the card', () => {
    // Room for Ana's name and a second one, and not for a card beside them.
    const needed = heldAfter((of) => {
      claimAna(of)
      of.names.claim('ana-two', claimOf({ name: 'ana-two', at: day(11) }), AT)
    })
    ;({ store, signers, names } = narrowed({ bytes_per_author: needed }))
    claim()
    storeCard()
    // The write that stores a card counts it on the author's row.
    store.countHeld(ana.key)
    // A later claim of the same name takes no more room than the one it replaces.
    expect(claim({ at: day(11) })).toEqual(claimed('unchanged'))
    expect(claim({ name: 'ana-two', at: day(12) })).toEqual(refused('over-quota'))
  })

  it('refuses a claim or a release over the largest document, after the document’s check', () => {
    const claimBytes = bytesOf(claimOf()).byteLength
    ;({ store, signers, names } = narrowed({ block_bytes: claimBytes - 1 }))
    expect(claim()).toEqual(refused('too-large'))
    // The check comes first, and the size before the address.
    expect(names.claim('ana', { ...claimOf(), sig: 'a'.repeat(128) }, AT)).toEqual(refused('bad-signature'))
    expect(names.claim('other', claimOf(), AT)).toEqual(refused('too-large'))
    ;({ store, signers, names } = narrowed({ block_bytes: claimBytes }))
    expect(claim()).toEqual(claimed('claimed'))
    ;({ store, signers, names } = narrowed({ block_bytes: bytesOf(releaseBy()).byteLength - 1 }))
    expect(names.leave(ana.key, releaseBy(), AT)).toEqual(refused('too-large'))
  })
})

describe('reading names and authors', () => {
  it('answers no name for one that is unknown, and for no name asked, and never lists them', () => {
    claim()
    expect(names.wellKnown('nobody')).toEqual(nobody)
    expect(names.wellKnown('Ana')).toEqual(nobody)
    expect(names.wellKnown('')).toEqual(nobody)
    expect(names.wellKnown(undefined)).toEqual(nobody)
  })

  it('answers `not-found` for a name and an author it doesn’t hold', () => {
    expect(names.resolve('ana')).toEqual(refused('not-found'))
    expect(names.author(ana.key)).toEqual(refused('not-found'))
  })

  it('answers the author’s card, signed, with the name and in the author’s own answer', () => {
    claim()
    const card = storeCard()
    expect(anaNow().profile).toEqual(card)
    expect(names.resolve('ana')).toMatchObject({ value: { profile: card } })
  })

  it('leaves out a card whose computer was removed', () => {
    claim({ by: anaLaptop })
    storeCard()
    signers.storeRemoval({ person: ana.key, device: anaDesktop.key }, removalOf(anaDesktop, day(12)), AT)
    expect(anaNow()).not.toHaveProperty('profile')
    expect(names.resolve('ana')).not.toHaveProperty('value.profile')
  })
})
