import {
  BLOCK_PURPOSE,
  HANDLE_PURPOSE,
  PROFILE_PURPOSE,
  RELEASE_PURPOSE,
  UNPUBLISH_PURPOSE,
  type DeviceRemoval,
  type DocumentCheck,
  type PublishGrant,
  type SignerProof,
} from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from './canonical-json.js'
import {
  checkSignedHandleClaim,
  checkSignedHandleRelease,
  checkSignedTombstone,
  signHandleClaim,
  signHandleRelease,
  signTombstone,
} from './instance-documents.js'
import { digestOf } from './shapes.js'
import { makePublishGrant, signAs } from './statements.js'
import { asItStands, broken, desktop, keys, laptop, proofOf, removalOf, seeds, VOUCHED, type PartyName } from './vector-parties.js'

// The instance's three signed documents and their checks, with the parties of the vectors.
// Every name and text is invented.

interface By {
  seed: Uint8Array
  proof: SignerProof
}

/** A moment with a part of a second, which each maker cuts off. */
const AT = Date.parse('2026-12-23T10:15:00.750Z')
const STAMP = '2026-12-23T10:15:00Z'

const byBea: By = { seed: seeds['bea-laptop'], proof: proofOf('bea', 'bea-laptop') }
const byCai: By = { seed: seeds['cai-laptop'], proof: proofOf('cai', 'cai-laptop') }
const beaGrant = makePublishGrant(seeds.bookshops, keys.bea, VOUCHED)

/** One of the three documents: its member, purpose, check and maker, and a change for each field of its body. */
interface Document {
  member: string
  purpose: string
  check: (value: unknown, known: { removals: readonly DeviceRemoval[] }) => DocumentCheck
  sign: (author: PartyName, by: By, grant?: PublishGrant) => object
  body: Record<string, unknown>
  changes: Record<string, unknown>
  /** A value of the body that its shape refuses, though a device signs it. */
  misshapen: Record<string, unknown>
}

const TOMBSTONE: Document = {
  member: 'tombstone',
  purpose: UNPUBLISH_PURPOSE,
  check: checkSignedTombstone,
  sign: (author, by, grant) => signTombstone({ id: 'reading-list', author: keys[author], unpublishedAt: AT }, by.seed, by.proof, grant),
  body: { v: 1, id: 'reading-list', author: keys.ana, unpublished_at: STAMP },
  changes: { id: 'walking-list', author: keys.bea, unpublished_at: '2026-12-23T10:15:01Z' },
  misshapen: { id: 'two words' },
}
const CLAIM: Document = {
  member: 'claim',
  purpose: HANDLE_PURPOSE,
  check: checkSignedHandleClaim,
  sign: (author, by, grant) => signHandleClaim({ name: 'ana', domain: 'aleph.example', author: keys[author], claimedAt: AT }, by.seed, by.proof, grant),
  body: { v: 1, name: 'ana', domain: 'aleph.example', author: keys.ana, claimed_at: STAMP },
  changes: { name: 'bea', domain: 'other.example', author: keys.bea, claimed_at: '2026-12-23T10:15:01Z' },
  misshapen: { name: 'Ana' },
}
const RELEASE: Document = {
  member: 'release',
  purpose: RELEASE_PURPOSE,
  check: checkSignedHandleRelease,
  sign: (author, by) => signHandleRelease({ domain: 'aleph.example', author: keys[author], releasedAt: AT, movedTo: 'other.example' }, by.seed, by.proof),
  body: { v: 1, domain: 'aleph.example', author: keys.ana, released_at: STAMP, moved_to: 'other.example' },
  changes: { domain: 'third.example', author: keys.bea, released_at: '2026-12-23T10:15:01Z', moved_to: 'third.example' },
  misshapen: { moved_to: 'other.example/x' },
}

const nothing = { removals: [] }
const refusal = (reason: string): object => ({ ok: false, reason })

describe.each([
  ['a request to unpublish', TOMBSTONE],
  ['a claim of a name', CLAIM],
  ['a request to leave', RELEASE],
])('%s', (_name, document) => {
  const { member, purpose, check, sign, body, changes, misshapen } = document
  const signed = sign('ana', desktop) as { sig: string; signer: SignerProof } & Record<string, unknown>
  const verdict = (value: unknown, removals: DeviceRemoval[] = []): DocumentCheck => check(value, { removals })

  it('is made with its times cut to the second and its grant left out when none is given', () => {
    expect(signed).toEqual({ [member]: body, sig: signAs(purpose, body, desktop.seed), signer: desktop.proof })
    expect(Object.keys(signed)).toEqual([member, 'sig', 'signer'])
  })

  it('passes, naming the author, the person and the device, with the body’s fingerprint', () => {
    expect(verdict(signed)).toEqual({ ok: true, author: keys.ana, signer: keys.ana, device: keys['ana-desktop'], fingerprint: digestOf(canonicalJson(body)) })
  })

  it.each(Object.entries(changes))('answers bad-signature when %s changes after signing', (field, value) => {
    expect(verdict({ ...signed, [member]: { ...body, [field]: value } })).toEqual(refusal('bad-signature'))
  })

  it('has a change for every field of its body but the version', () => {
    expect(Object.keys(changes)).toEqual(Object.keys(body).filter((field) => field !== 'v'))
  })

  it('answers bad-signature when a field is added after signing', () => {
    expect(verdict({ ...signed, [member]: { ...body, note: 'added' } })).toEqual(refusal('bad-signature'))
  })

  it.each([UNPUBLISH_PURPOSE, HANDLE_PURPOSE, RELEASE_PURPOSE, BLOCK_PURPOSE, PROFILE_PURPOSE].filter((other) => other !== purpose))(
    'answers bad-signature for its body signed with the purpose %s',
    (other) => {
      expect(verdict(asItStands(member, other, body))).toEqual(refusal('bad-signature'))
    },
  )

  it('answers removed for a removed device’s document, which passes while no removal is known', () => {
    const byLaptop = sign('ana', laptop)
    expect(verdict(byLaptop).ok).toBe(true)
    expect(verdict(byLaptop, [removalOf('ana', 'ana-laptop')])).toEqual(refusal('removed'))
  })

  it('answers bad-statement and wrong-device for a proof that doesn’t hold', () => {
    const statement = { ...signed.signer.statement, sig: broken(signed.signer.statement.sig) }
    expect(verdict({ ...signed, signer: { ...signed.signer, statement } })).toEqual(refusal('bad-statement'))
    expect(verdict({ ...signed, signer: { ...signed.signer, device: keys['ana-laptop'] } })).toEqual(refusal('wrong-device'))
  })

  it('answers unknown-version for a body of version 2, signed', () => {
    expect(verdict(asItStands(member, purpose, { ...body, v: 2 }))).toEqual(refusal('unknown-version'))
  })

  it.each(['1', 1.5, null, undefined])('answers malformed for a version of %j, which is no integer', (v) => {
    expect(verdict({ ...signed, [member]: { ...body, v } })).toEqual(refusal('malformed'))
  })

  it('answers malformed for a body its shape refuses, though the signature is good', () => {
    expect(verdict(asItStands(member, purpose, { ...body, ...misshapen }))).toEqual(refusal('malformed'))
  })

  it('answers malformed for a body with no canonical form, and never throws', () => {
    expect(verdict({ ...signed, [member]: { ...body, note: undefined } })).toEqual(refusal('malformed'))
  })

  it.each([null, undefined, 'a document', 7, [signed]])('answers malformed for %j, and never throws', (value) => {
    expect(check(value, nothing)).toEqual(refusal('malformed'))
  })

  it.each([null, 'a body', [body], undefined])('answers malformed for a body that is %j', (other) => {
    expect(verdict({ ...signed, [member]: other })).toEqual(refusal('malformed'))
  })

  it('is not made with a seed that isn’t the proof’s device', () => {
    expect(() => sign('ana', { seed: laptop.seed, proof: desktop.proof })).toThrow(/a reader would refuse the signed .* \(bad-signature\)\./)
  })
})

describe.each([
  ['a request to unpublish', TOMBSTONE],
  ['a claim of a name', CLAIM],
])('who may sign %s for a shared node', (_name, { member, purpose, check, sign, body }) => {
  const shared = { ...body, author: keys.bookshops }
  const byStranger = asItStands(member, purpose, shared, byCai)

  it('is a member who holds its grant, whose document the maker puts the grant beside', () => {
    const signed = sign('bookshops', byBea, beaGrant)
    expect(signed).toHaveProperty('grant', beaGrant)
    expect(check(signed, nothing)).toMatchObject({ ok: true, author: keys.bookshops, signer: keys.bea, device: keys['bea-laptop'] })
  })

  it('is no one without a grant', () => {
    expect(check(byStranger, nothing)).toEqual(refusal('no-grant'))
    expect(() => sign('bookshops', byBea)).toThrow(/\(no-grant\)/)
  })

  it('is no one with another person’s grant', () => {
    expect(check({ ...byStranger, grant: beaGrant }, nothing)).toEqual(refusal('bad-grant'))
  })

  it('refuses a grant that is not an object by its shape', () => {
    expect(check({ ...sign('bookshops', byBea, beaGrant), grant: 'a grant' }, nothing)).toEqual(refusal('malformed'))
  })
})

describe('who may sign a request to leave', () => {
  const shared = asItStands('release', RELEASE_PURPOSE, { ...RELEASE.body, author: keys.bookshops }, byBea)

  it.each([
    ['no grant', shared],
    ['the author’s grant', { ...shared, grant: beaGrant }],
    ['a broken grant', { ...shared, grant: { ...beaGrant, sig: broken(beaGrant.sig) } }],
  ])('is not a member, with %s beside the request', (_name, signed) => {
    expect(checkSignedHandleRelease(signed, nothing)).toEqual(refusal('wrong-author'))
  })

  it('is the author’s own device, whatever travels beside the request', () => {
    expect(checkSignedHandleRelease({ ...RELEASE.sign('ana', desktop), grant: 'not a grant' }, nothing)).toMatchObject({ ok: true, signer: keys.ana })
  })

  it('refuses to be made by a member', () => {
    expect(() => RELEASE.sign('bookshops', byBea)).toThrow(/signHandleRelease: a reader would refuse the signed request to leave \(wrong-author\)\./)
  })

  it('leaves moved_to out when no new place is given', () => {
    const signed = signHandleRelease({ domain: 'aleph.example', author: keys.ana, releasedAt: AT }, desktop.seed, desktop.proof)
    expect(Object.keys(signed.release)).toEqual(['v', 'domain', 'author', 'released_at'])
    expect(checkSignedHandleRelease(signed, nothing).ok).toBe(true)
  })
})

describe('a maker', () => {
  const author = keys.ana

  it.each<[string, () => object, RegExp]>([
    [
      'signTombstone',
      () => signTombstone({ id: 'two words', author, unpublishedAt: AT }, desktop.seed, desktop.proof),
      /^signTombstone: tombstone\.id is not /,
    ],
    [
      'signHandleClaim',
      () => signHandleClaim({ name: 'Ana', domain: 'aleph.example/x', author, claimedAt: AT }, desktop.seed, desktop.proof),
      /^signHandleClaim: claim\.name is not .*; claim\.domain is not /,
    ],
    [
      'signHandleRelease',
      () => signHandleRelease({ domain: 'aleph.example', author, releasedAt: AT, movedTo: '' }, desktop.seed, desktop.proof),
      /^signHandleRelease: release\.moved_to is not /,
    ],
  ])('%s throws with the list of the shape check’s problems', (_name, make, sentence) => {
    expect(make).toThrow(sentence)
  })
})
