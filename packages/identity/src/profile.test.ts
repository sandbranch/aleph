import { createHash } from 'node:crypto'
import type { DeviceRemoval, ProfileBody, PublicKeyHex, SignedProfile, SignerProof } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from './canonical-json.js'
import { publicKeyOf, signBytes } from './keys.js'
import { checkSignedProfile, laterProfile, makeProfile, signProfile } from './profile.js'
import { signingBytes } from './shapes.js'
import { publishedBlock, signBlock } from './signed-block.js'
import { makeDeviceStatement, makePublishGrant, makeRemoval, signAs } from './statements.js'

// The parties of the plan's vectors (docs/plans/n2-signed-block.md, 4.9): each seed is the
// SHA-256 of a fixed text, and every name and text here is invented.
const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const at = (stamp: string): number => Date.parse(stamp)

const ana = seedOfText('aleph test person 1')
const anaDesktop = seedOfText('aleph test device 1')
const anaLaptop = seedOfText('aleph test device 2')
const bea = seedOfText('aleph test person 2')
const beaLaptop = seedOfText('aleph test device 3')
const cai = seedOfText('aleph test person 3')
const caiLaptop = seedOfText('aleph test device 4')
const bookshops = seedOfText('aleph test node 1')
const [ANA, BEA, CAI, BOOKSHOPS] = [ana, bea, cai, bookshops].map(publicKeyOf) as [PublicKeyHex, PublicKeyHex, PublicKeyHex, PublicKeyHex]

const VOUCHED = at('2026-12-01T09:00:00Z')
const REMOVED = at('2026-12-20T09:00:00Z')
const ISSUED = at('2026-12-23T10:15:00Z')
const NONE: { removals: readonly DeviceRemoval[] } = { removals: [] }

/** The proof that `device` signs as `person`, vouched for with `person`'s seed. */
const proofOf = (person: Uint8Array, device: Uint8Array): SignerProof => ({
  device: publicKeyOf(device),
  statement: makeDeviceStatement(person, publicKeyOf(device), VOUCHED),
})

const anaDesktopProof = proofOf(ana, anaDesktop)
const card = makeProfile({ author: ANA, name: 'Ana Lima', issuedAt: ISSUED })
const signedCard = signProfile(card, anaDesktop, anaDesktopProof)
const beaGrant = makePublishGrant(bookshops, BEA, VOUCHED)
const shopsCard = makeProfile({ author: BOOKSHOPS, name: 'Bookshops by the river', issuedAt: ISSUED })

/** A body signed as it stands, with N1's `signAs`, so that a check refuses it for its shape alone. */
function signedAsItStands(body: Record<string, unknown>, seed = anaDesktop, signer = anaDesktopProof): Record<string, unknown> {
  return { profile: body, sig: signAs('profile', body, seed), signer }
}

/** `signed` with its body's field changed after signing. */
const tampered = (signed: SignedProfile, change: Record<string, unknown>): unknown => ({ ...signed, profile: { ...signed.profile, ...change } })

/** The shared node's card signed by Cai's computer, with `grant` beside it when one is given. */
function byCai(grant?: unknown): Record<string, unknown> {
  const signed = signedAsItStands({ ...shopsCard }, caiLaptop, proofOf(cai, caiLaptop))
  return grant === undefined ? signed : { ...signed, grant }
}

/** A copy of a signature with its last character changed. */
const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

const fingerprintOf = (profile: ProfileBody): string => sha256(canonicalJson(profile))

describe('makeProfile', () => {
  it('writes the format’s version, the author, the name and the time cut down to the whole second', () => {
    expect(makeProfile({ author: ANA, name: 'Ana Lima', issuedAt: 1798020900999 })).toEqual({
      v: 1,
      author: ANA,
      name: 'Ana Lima',
      issued_at: '2026-12-23T10:15:00Z',
    })
  })

  it('writes the name in NFC, so a name typed in NFD makes the card a reader accepts', () => {
    const made = makeProfile({ author: ANA, name: 'Jose\u0301 Lima', issuedAt: ISSUED })
    expect(made.name).toBe('Jos\u00e9 Lima')
    expect(checkSignedProfile(signProfile(made, anaDesktop, anaDesktopProof), NONE)).toMatchObject({ ok: true })
  })

  it('leaves the name out when none is given', () => {
    expect(Object.keys(makeProfile({ author: ANA, issuedAt: ISSUED })).sort()).toEqual(['author', 'issued_at', 'v'])
  })

  it.each([
    ['', 'is not 1 to 64 characters'],
    ['ana@aleph.example', 'holds an @'],
    ['Ana\u202eLima', 'holds a control or format character'],
    [' Ana', 'starts or ends with white space'],
  ])('throws on the name %j, naming the rule', (name, rule) => {
    expect(() => makeProfile({ author: ANA, name, issuedAt: ISSUED })).toThrow(`makeProfile: name ${rule}`)
  })

  it('throws on an author that is not a key', () => {
    expect(() => makeProfile({ author: ANA.toUpperCase(), name: 'Ana', issuedAt: ISSUED })).toThrow('makeProfile: author is not')
  })
})

describe('signProfile', () => {
  it('signs the body for the purpose profile, and holds a grant only when one is given', () => {
    expect(signedCard).toEqual({ profile: card, sig: signBytes(anaDesktop, signingBytes('profile', card)), signer: anaDesktopProof })
    expect(signProfile(shopsCard, beaLaptop, proofOf(bea, beaLaptop), beaGrant).grant).toEqual(beaGrant)
  })

  it('throws when the seed isn’t the proof’s device, since a reader would answer bad-signature', () => {
    expect(() => signProfile(card, anaLaptop, anaDesktopProof)).toThrow('signProfile: a reader would refuse the signed card (bad-signature).')
  })

  it('throws for another key’s card with no grant, since a reader would answer no-grant', () => {
    expect(() => signProfile(shopsCard, beaLaptop, proofOf(bea, beaLaptop))).toThrow('signProfile: a reader would refuse the signed card (no-grant).')
  })
})

describe('checkSignedProfile', () => {
  it('passes a signed card, naming its author, its signer’s person, its device and its fingerprint', () => {
    // The canonical text written out by hand: members sorted, no white space.
    const canonical = `{"author":"${ANA}","issued_at":"2026-12-23T10:15:00Z","name":"Ana Lima","v":1}`
    expect(canonicalJson(card)).toBe(canonical)
    const check = { ok: true, author: ANA, signer: ANA, device: publicKeyOf(anaDesktop), fingerprint: sha256(canonical) }
    expect(checkSignedProfile(signedCard, NONE)).toEqual(check)
    const text = JSON.stringify(signedCard)
    expect(checkSignedProfile(JSON.parse(text), NONE)).toEqual(check)
  })

  it('passes a card with no name, which says the author shows none', () => {
    const noName = signProfile(makeProfile({ author: ANA, issuedAt: ISSUED }), anaDesktop, anaDesktopProof)
    expect(checkSignedProfile(noName, NONE)).toMatchObject({ ok: true, author: ANA })
  })

  it('keeps and verifies a field it doesn’t know', () => {
    const body = { ...card, pronouns: 'she/her' }
    expect(checkSignedProfile(signedAsItStands(body), NONE)).toMatchObject({ ok: true, fingerprint: sha256(canonicalJson(body)) })
    expect(checkSignedProfile({ ...signedAsItStands(body), profile: { ...body, pronouns: 'they/them' } }, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it.each([
    ['the name', tampered(signedCard, { name: 'Ana Lima Silva' })],
    ['the name taken away', { ...signedCard, profile: { v: 1, author: ANA, issued_at: card.issued_at } }],
    ['the time', tampered(signedCard, { issued_at: '2026-12-24T10:15:00Z' })],
    ['the author', tampered(signedCard, { author: CAI })],
    ['a field added', tampered(signedCard, { pronouns: 'she/her' })],
  ])('answers bad-signature for %s changed after signing', (_name, changed) => {
    expect(checkSignedProfile(changed, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature for a block’s signature offered as a card’s', () => {
    expect(checkSignedProfile({ ...signedCard, sig: signAs('block', card, anaDesktop) }, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
    const times = { createdAt: at('2026-12-10T09:00:00Z'), updatedAt: at('2026-12-10T09:30:00Z'), publishedAt: ISSUED }
    const block = signBlock(publishedBlock({ id: 'a', author: ANA, content: 'Book the ferry', ...times }), anaDesktop, anaDesktopProof)
    expect(checkSignedProfile({ ...signedCard, sig: block.sig }, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers checkSigned’s reason for a broken statement and for a proof that names another device', () => {
    const statement = { ...anaDesktopProof.statement, sig: broken(anaDesktopProof.statement.sig) }
    expect(checkSignedProfile({ ...signedCard, signer: { ...anaDesktopProof, statement } }, NONE)).toEqual({ ok: false, reason: 'bad-statement' })
    expect(checkSignedProfile({ ...signedCard, signer: { ...anaDesktopProof, device: publicKeyOf(anaLaptop) } }, NONE)).toEqual({
      ok: false,
      reason: 'wrong-device',
    })
  })

  it('answers removed for a removed device’s card, with an issued_at before the removal too, and passes it when no removal is known', () => {
    const byLaptop = signProfile(makeProfile({ author: ANA, name: 'Ana Lima', issuedAt: at('2026-12-15T09:00:00Z') }), anaLaptop, proofOf(ana, anaLaptop))
    const removal = makeRemoval(ana, publicKeyOf(anaLaptop), REMOVED)
    expect(checkSignedProfile(byLaptop, { removals: [removal] })).toEqual({ ok: false, reason: 'removed' })
    expect(checkSignedProfile(byLaptop, NONE)).toMatchObject({ ok: true, device: publicKeyOf(anaLaptop) })
  })

  it('answers no-grant for a card by Ana’s device beside a statement in which another person vouches for it', () => {
    const caiVouches: SignerProof = { device: publicKeyOf(anaDesktop), statement: makeDeviceStatement(cai, publicKeyOf(anaDesktop), VOUCHED) }
    expect(checkSignedProfile({ ...signedCard, signer: caiVouches }, NONE)).toEqual({ ok: false, reason: 'no-grant' })
  })

  it('passes a grant holder’s card for a shared node’s key, naming the holder as its signer', () => {
    const signed = signProfile(shopsCard, beaLaptop, proofOf(bea, beaLaptop), beaGrant)
    expect(checkSignedProfile(signed, NONE)).toEqual({
      ok: true,
      author: BOOKSHOPS,
      signer: BEA,
      device: publicKeyOf(beaLaptop),
      fingerprint: fingerprintOf(shopsCard),
    })
    expect(checkSignedProfile(signed, { removals: [makeRemoval(bea, publicKeyOf(beaLaptop), REMOVED)] })).toEqual({ ok: false, reason: 'removed' })
  })

  it('answers no-grant for someone who was never a member, and bad-grant for a grant that isn’t theirs from the author', () => {
    expect(checkSignedProfile(byCai(), NONE)).toEqual({ ok: false, reason: 'no-grant' })
    expect(checkSignedProfile(byCai(beaGrant), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
    expect(checkSignedProfile(byCai(makePublishGrant(cai, CAI, VOUCHED)), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
    expect(checkSignedProfile(byCai(makeDeviceStatement(bookshops, CAI, VOUCHED)), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
    const grant = makePublishGrant(bookshops, CAI, VOUCHED)
    expect(checkSignedProfile(byCai({ ...grant, sig: broken(grant.sig) }), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
    expect(checkSignedProfile(byCai(grant), NONE)).toMatchObject({ ok: true, signer: CAI })
  })

  it('ignores a stray grant beside a person’s own card', () => {
    expect(checkSignedProfile({ ...signedCard, grant: makePublishGrant(cai, ANA, VOUCHED) }, NONE)).toMatchObject({ ok: true, signer: ANA })
  })

  it('answers unknown-version for a signed body with v 2, which the shape check alone would call malformed', () => {
    expect(checkSignedProfile(signedAsItStands({ ...card, v: 2 }), NONE)).toEqual({ ok: false, reason: 'unknown-version' })
    expect(checkSignedProfile(signedAsItStands({ ...card, v: 0 }), NONE)).toEqual({ ok: false, reason: 'unknown-version' })
    // The version is read before the name's rules.
    expect(checkSignedProfile(signedAsItStands({ ...card, v: 2, name: 'ana@aleph.example' }), NONE)).toEqual({ ok: false, reason: 'unknown-version' })
  })

  it.each([
    ['null', null],
    ['a string', 'Ana Lima'],
    ['a number', 7],
    ['a list', [signedCard]],
    ['an object with no profile', { sig: signedCard.sig, signer: signedCard.signer }],
    ['a profile that is null', { ...signedCard, profile: null }],
    ['a profile that is a list', { ...signedCard, profile: [card] }],
    ['a profile with no v', signedAsItStands({ author: ANA, name: 'Ana Lima', issued_at: card.issued_at })],
    ['a profile whose v is a string', signedAsItStands({ ...card, v: '1' })],
    ['a profile whose v is a fraction', signedAsItStands({ ...card, v: 1.5 })],
  ])('answers malformed for %s, and never throws', (_name, value) => {
    expect(checkSignedProfile(value, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  // Each body is signed as it stands, so its signature is good and only its shape refuses it.
  it.each([
    ['a name with an @', { ...card, name: 'ana@aleph.example' }],
    ['a name with a direction override', { ...card, name: 'Ana\u202eLima' }],
    ['a name in NFD', { ...card, name: 'Jose\u0301' }],
    ['a name of 65 characters', { ...card, name: 'a'.repeat(65) }],
    ['a name of null', { ...card, name: null }],
    ['an author in capitals', { ...card, author: ANA.toUpperCase() }],
    ['an issued_at with milliseconds', { ...card, issued_at: '2026-12-23T10:15:00.000Z' }],
    ['an unknown field holding a fraction', { ...card, weight: 0.5 }],
  ])('answers malformed for %s, though its signature is good', (_name, body) => {
    expect(checkSignedProfile(signedAsItStands(body), NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers malformed for a sig or a signer of the wrong form, before reading the signature', () => {
    expect(checkSignedProfile({ ...signedCard, sig: signedCard.sig.toUpperCase() }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedProfile({ ...signedCard, signer: { device: signedCard.signer.device } }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedProfile({ ...signedAsItStands({ ...card, name: '@ana' }), sig: broken(signedCard.sig) }, NONE)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('answers malformed for a body that has no canonical form', () => {
    // Without a canonical form there are no bytes, and the signature check would answer bad-signature.
    for (const mood of ['\ud800', undefined]) {
      expect(checkSignedProfile({ ...signedCard, profile: { ...card, mood } }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    }
  })
})

describe('laterProfile', () => {
  const cardAt = (name: string, stamp: string): SignedProfile =>
    signProfile(makeProfile({ author: ANA, name, issuedAt: at(stamp) }), anaDesktop, anaDesktopProof)

  it('picks the later issued_at, whichever order the two are given in, even when its fingerprint is the lower', () => {
    const earlier = cardAt('Ana Lima', '2026-12-23T10:15:00Z')
    // A later card whose fingerprint is lower than the earlier one's, so the time alone decides.
    const later = Array.from({ length: 64 }, (_, i) => cardAt(`Ana Lima ${i}`, '2026-12-23T10:15:01Z')).find(
      (candidate) => fingerprintOf(candidate.profile) < fingerprintOf(earlier.profile),
    )
    if (later === undefined) throw new Error('No later card with a lower fingerprint among 64.')
    expect(laterProfile(earlier, later)).toBe(later)
    expect(laterProfile(later, earlier)).toBe(later)
  })

  it('picks, of two cards of the same second, the one whose fingerprint is higher, whichever order they are given in', () => {
    const [one, two] = [cardAt('Ana Lima', '2026-12-23T10:15:00Z'), cardAt('Ana L.', '2026-12-23T10:15:00Z')]
    const higher = fingerprintOf(one.profile) > fingerprintOf(two.profile) ? one : two
    expect(laterProfile(one, two)).toBe(higher)
    expect(laterProfile(two, one)).toBe(higher)
  })
})
