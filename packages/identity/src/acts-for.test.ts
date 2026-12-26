import { createHash } from 'node:crypto'
import type { PublicKeyHex, SignerProof } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { checkActsFor, checkOwnKey } from './acts-for.js'
import { publicKeyOf } from './keys.js'
import { makeDeviceStatement, makePublishGrant, makeRemoval, signAs } from './statements.js'

// The parties of the plan's vectors (docs/plans/n2-signed-block.md, 4.9): each seed is the
// SHA-256 of a fixed text, and every name and text here is invented.
const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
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

/** The proof that `device` signs as `person`, vouched for with `person`'s seed. */
const proofOf = (person: Uint8Array, device: Uint8Array): SignerProof => ({
  device: publicKeyOf(device),
  statement: makeDeviceStatement(person, publicKeyOf(device), VOUCHED),
})

// Any body and any purpose a device signs: the rule doesn't read either.
const body = { note: 'Second-hand shops by the river' }
const PURPOSE = 'profile'

/** What `device` of `person` signed for `author`, with `grant` beside it when one is given. */
function input(author: PublicKeyHex, person: Uint8Array, device: Uint8Array, grant?: unknown): Parameters<typeof checkActsFor>[0] {
  const signed = { purpose: PURPOSE, body, sig: signAs(PURPOSE, body, device), signer: proofOf(person, device), author }
  return grant === undefined ? signed : { ...signed, grant }
}

const byAna = input(ANA, ana, anaDesktop)
const beaGrant = makePublishGrant(bookshops, BEA, VOUCHED)

/** A copy of a signature with its last character changed. */
const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

describe('checkActsFor', () => {
  it('passes a device of the author’s own person, naming the person and the device', () => {
    expect(checkActsFor(byAna, [])).toEqual({ ok: true, signer: ANA, device: publicKeyOf(anaDesktop) })
  })

  it('passes a device of a person who holds the author’s grant, naming that person', () => {
    expect(checkActsFor(input(BOOKSHOPS, bea, beaLaptop, beaGrant), [])).toEqual({ ok: true, signer: BEA, device: publicKeyOf(beaLaptop) })
  })

  it('gives checkSigned’s reasons back as they are', () => {
    const statement = { ...byAna.signer.statement, sig: broken(byAna.signer.statement.sig) }
    expect(checkActsFor({ ...byAna, signer: { ...byAna.signer, statement } }, [])).toEqual({ ok: false, reason: 'bad-statement' })
    expect(checkActsFor({ ...byAna, signer: { ...byAna.signer, device: publicKeyOf(anaLaptop) } }, [])).toEqual({ ok: false, reason: 'wrong-device' })
    expect(checkActsFor({ ...byAna, sig: broken(byAna.sig) }, [])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkActsFor(byAna, [makeRemoval(ana, publicKeyOf(anaDesktop), REMOVED)])).toEqual({ ok: false, reason: 'removed' })
  })

  it('answers bad-signature for a signature made for another purpose', () => {
    expect(checkActsFor({ ...byAna, purpose: 'block' }, [])).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers removed for a grant holder’s removed device, removed by that holder', () => {
    expect(checkActsFor(input(BOOKSHOPS, bea, beaLaptop, beaGrant), [makeRemoval(bea, publicKeyOf(beaLaptop), REMOVED)])).toEqual({
      ok: false,
      reason: 'removed',
    })
  })

  it('answers no-grant for a device of another person with no grant beside it', () => {
    expect(checkActsFor(input(BOOKSHOPS, cai, caiLaptop), [])).toEqual({ ok: false, reason: 'no-grant' })
    // A device of Ana's, vouched for by Cai, speaks for Cai alone.
    expect(
      checkActsFor({ ...byAna, signer: { device: publicKeyOf(anaDesktop), statement: makeDeviceStatement(cai, publicKeyOf(anaDesktop), VOUCHED) } }, []),
    ).toEqual({
      ok: false,
      reason: 'no-grant',
    })
  })

  it.each([
    ['a grant to another person', () => beaGrant],
    ['a grant signed by a key that isn’t the author’s', () => makePublishGrant(cai, CAI, VOUCHED)],
    ['a device statement in the grant’s place', () => makeDeviceStatement(bookshops, CAI, VOUCHED)],
    [
      'a grant with one character changed',
      () => ({ ...makePublishGrant(bookshops, CAI, VOUCHED), sig: broken(makePublishGrant(bookshops, CAI, VOUCHED).sig) }),
    ],
    ['a grant of null', () => null],
    ['a grant that is text', () => 'grant'],
  ])('answers bad-grant for %s', (_name, grant) => {
    expect(checkActsFor(input(BOOKSHOPS, cai, caiLaptop, grant()), [])).toEqual({ ok: false, reason: 'bad-grant' })
  })

  it('reads no grant beside the author’s own device, even a broken one', () => {
    expect(checkActsFor({ ...byAna, grant: 'not a grant' }, [])).toMatchObject({ ok: true, signer: ANA })
  })

  it('answers bad-statement for an input that is not an object, and never throws', () => {
    for (const value of [null, undefined, 'input', 7, [byAna]] as unknown[]) {
      expect(checkActsFor(value as Parameters<typeof checkActsFor>[0], []), String(value)).toEqual({ ok: false, reason: 'bad-statement' })
    }
  })
})

describe('checkOwnKey', () => {
  it('passes a device of the author’s own person, naming the person and the device', () => {
    expect(checkOwnKey(byAna, [])).toEqual({ ok: true, signer: ANA, device: publicKeyOf(anaDesktop) })
  })

  it.each([
    ['no grant', undefined],
    ['a valid grant from the author', beaGrant],
    ['a broken grant', { ...beaGrant, sig: broken(beaGrant.sig) }],
  ])('answers wrong-author for a device of another person, with %s beside it', (_name, grant) => {
    expect(checkOwnKey(input(BOOKSHOPS, bea, beaLaptop, grant), [])).toEqual({ ok: false, reason: 'wrong-author' })
  })

  it('gives each of checkSigned’s four reasons back under its own name', () => {
    const statement = { ...byAna.signer.statement, sig: broken(byAna.signer.statement.sig) }
    expect(checkOwnKey({ ...byAna, signer: { ...byAna.signer, statement } }, [])).toEqual({ ok: false, reason: 'bad-statement' })
    expect(checkOwnKey({ ...byAna, signer: { ...byAna.signer, device: publicKeyOf(anaLaptop) } }, [])).toEqual({ ok: false, reason: 'wrong-device' })
    expect(checkOwnKey({ ...byAna, sig: broken(byAna.sig) }, [])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkOwnKey(byAna, [makeRemoval(ana, publicKeyOf(anaDesktop), REMOVED)])).toEqual({ ok: false, reason: 'removed' })
  })

  it('answers bad-statement for an input that is not an object, and never throws', () => {
    for (const value of [null, undefined, 'input', 7, [byAna]] as unknown[]) {
      expect(checkOwnKey(value as Parameters<typeof checkOwnKey>[0], []), String(value)).toEqual({ ok: false, reason: 'bad-statement' })
    }
  })
})
