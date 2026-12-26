import { createHash } from 'node:crypto'
import type { DeviceRemoval, PublicKeyHex, SignerProof } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { publicKeyOf, signBytes } from './keys.js'
import { checkSignedChange, signChange } from './change.js'
import { signingBytes } from './shapes.js'
import { publishedBlock, signBlock } from './signed-block.js'
import { makeDeviceStatement, makeRemoval, signAs } from './statements.js'

// The parties of the plan's vectors (docs/plans/n2-signed-block.md, 4.9): each seed is the
// SHA-256 of a fixed text, and the room and the bytes are invented.
const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const at = (stamp: string): number => Date.parse(stamp)

const ana = seedOfText('aleph test person 1')
const anaDesktop = seedOfText('aleph test device 1')
const anaLaptop = seedOfText('aleph test device 2')
const cai = seedOfText('aleph test person 3')
const [ANA, CAI] = [ana, cai].map(publicKeyOf) as [PublicKeyHex, PublicKeyHex]

const VOUCHED = at('2026-12-01T09:00:00Z')
const REMOVED = at('2026-12-20T09:00:00Z')
const NONE: { removals: readonly DeviceRemoval[] } = { removals: [] }
const ROOM = 'trip-plan-0123456789abcdef'
const update = new Uint8Array(89).map((_, i) => (i * 7) % 256)
const otherUpdate = update.map((byte, i) => (i === 40 ? byte ^ 1 : byte))

/** The proof that `device` signs as `person`, vouched for with `person`'s seed. */
const proofOf = (person: Uint8Array, device: Uint8Array): SignerProof => ({
  device: publicKeyOf(device),
  statement: makeDeviceStatement(person, publicKeyOf(device), VOUCHED),
})

const anaDesktopProof = proofOf(ana, anaDesktop)
const signed = signChange({ room: ROOM, author: ANA, bytes: update }, anaDesktop, anaDesktopProof)
// Cai vouches for Ana's desktop key: both signatures verify, and the person is Cai.
const caiVouches: SignerProof = { device: publicKeyOf(anaDesktop), statement: makeDeviceStatement(cai, publicKeyOf(anaDesktop), VOUCHED) }

/** A body signed as it stands, with N1's `signAs`, so that a check refuses it for its shape alone. */
function signedAsItStands(body: Record<string, unknown>): Record<string, unknown> {
  return { change: body, sig: signAs('change', body, anaDesktop), signer: anaDesktopProof }
}

/** A copy of a signature with its last character changed. */
const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

describe('signChange', () => {
  it('writes the room, the author and the SHA-256 of the bytes, and signs that body for the purpose change', () => {
    const body = { v: 1, room: ROOM, author: ANA, digest: sha256(update) }
    expect(signed).toEqual({ change: body, sig: signBytes(anaDesktop, signingBytes('change', body)), signer: anaDesktopProof })
  })

  it('throws when the shape check finds a problem, naming the field', () => {
    expect(() => signChange({ room: 'trip/plan', author: ANA, bytes: update }, anaDesktop, anaDesktopProof)).toThrow('signChange: change.room is not')
    expect(() => signChange({ room: ROOM, author: ANA.toUpperCase(), bytes: update }, anaDesktop, anaDesktopProof)).toThrow('signChange: change.author is not')
  })

  it('throws when the seed isn’t the proof’s device, since a reader would answer bad-signature', () => {
    expect(() => signChange({ room: ROOM, author: ANA, bytes: update }, anaLaptop, anaDesktopProof)).toThrow(
      'signChange: a reader would refuse the signed change (bad-signature).',
    )
  })

  it('throws when the author isn’t the proof’s person, since a reader would answer wrong-author', () => {
    expect(() => signChange({ room: ROOM, author: CAI, bytes: update }, anaDesktop, anaDesktopProof)).toThrow(
      'signChange: a reader would refuse the signed change (wrong-author).',
    )
  })
})

describe('checkSignedChange', () => {
  it('passes a signed change with its bytes, naming its author and its device', () => {
    expect(checkSignedChange(signed, update, NONE)).toEqual({ ok: true, author: ANA, device: publicKeyOf(anaDesktop) })
    const text = JSON.stringify(signed)
    expect(checkSignedChange(JSON.parse(text), update, NONE)).toMatchObject({ ok: true })
  })

  it('keeps and verifies a field it doesn’t know', () => {
    const body = { ...signed.change, kind: 'loro' }
    expect(checkSignedChange(signedAsItStands(body), update, NONE)).toMatchObject({ ok: true, author: ANA })
    expect(checkSignedChange({ ...signedAsItStands(body), change: { ...body, kind: 'other' } }, update, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it.each([
    ['null', null],
    ['a string', 'change'],
    ['a number', 7],
    ['a list', [signed]],
    ['an object with no change', { sig: signed.sig, signer: signed.signer }],
    ['a change that is null', { ...signed, change: null }],
    ['a change that is a list', { ...signed, change: [signed.change] }],
    ['a change with no v', signedAsItStands({ room: ROOM, author: ANA, digest: sha256(update) })],
    ['a change whose v is a string', signedAsItStands({ ...signed.change, v: '1' })],
    ['a change whose v is a fraction', signedAsItStands({ ...signed.change, v: 1.5 })],
  ])('answers malformed for %s, and never throws', (_name, value) => {
    expect(checkSignedChange(value, update, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers unknown-version for a signed body with v 2, which the shape check alone would call malformed', () => {
    expect(checkSignedChange(signedAsItStands({ ...signed.change, v: 2 }), update, NONE)).toEqual({ ok: false, reason: 'unknown-version' })
    expect(checkSignedChange(signedAsItStands({ ...signed.change, v: 0 }), update, NONE)).toEqual({ ok: false, reason: 'unknown-version' })
  })

  // Each body is signed as it stands, so its signature is good and only its shape refuses it.
  it.each([
    ['a room with a slash', { ...signed.change, room: 'trip/plan' }],
    ['an author in capitals', { ...signed.change, author: ANA.toUpperCase() }],
    ['a digest cut short', { ...signed.change, digest: signed.change.digest.slice(1) }],
    ['an unknown field holding a fraction', { ...signed.change, weight: 0.5 }],
  ])('answers malformed for %s, though its signature is good', (_name, body) => {
    expect(checkSignedChange(signedAsItStands(body), update, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers malformed for a sig or a signer of the wrong form', () => {
    expect(checkSignedChange({ ...signed, sig: signed.sig.toUpperCase() }, update, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedChange({ ...signed, signer: { device: signed.signer.device } }, update, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers malformed for a body that has no canonical form', () => {
    // Without a canonical form there are no bytes, and the signature check would answer bad-signature.
    for (const mood of ['\ud800', undefined]) {
      expect(checkSignedChange({ ...signed, change: { ...signed.change, mood } }, update, NONE)).toEqual({ ok: false, reason: 'malformed' })
    }
  })

  it('answers bad-signature for a room changed after signing', () => {
    expect(checkSignedChange({ ...signed, change: { ...signed.change, room: 'other-room' } }, update, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature for the change’s body signed with the block purpose', () => {
    expect(checkSignedChange({ ...signed, sig: signAs('block', signed.change, anaDesktop) }, update, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature for a block’s signature offered as a change’s', () => {
    const times = { createdAt: at('2026-12-10T09:00:00Z'), updatedAt: at('2026-12-10T09:30:00Z'), publishedAt: at('2026-12-23T10:15:00Z') }
    const block = signBlock(publishedBlock({ id: 'a', author: ANA, content: 'Book the ferry', ...times }), anaDesktop, anaDesktopProof)
    expect(checkSignedChange({ ...signed, sig: block.sig }, update, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers checkSigned’s reason for a broken statement and for a proof that names another device', () => {
    const statement = { ...anaDesktopProof.statement, sig: broken(anaDesktopProof.statement.sig) }
    expect(checkSignedChange({ ...signed, signer: { ...anaDesktopProof, statement } }, update, NONE)).toEqual({ ok: false, reason: 'bad-statement' })
    expect(checkSignedChange({ ...signed, signer: { ...anaDesktopProof, device: publicKeyOf(anaLaptop) } }, update, NONE)).toEqual({
      ok: false,
      reason: 'wrong-device',
    })
  })

  it('answers removed for a removed device’s change, and passes it when no removal is known', () => {
    const byLaptop = signChange({ room: ROOM, author: ANA, bytes: update }, anaLaptop, proofOf(ana, anaLaptop))
    const removal = makeRemoval(ana, publicKeyOf(anaLaptop), REMOVED)
    expect(checkSignedChange(byLaptop, update, { removals: [removal] })).toEqual({ ok: false, reason: 'removed' })
    expect(checkSignedChange(byLaptop, update, NONE)).toMatchObject({ ok: true, device: publicKeyOf(anaLaptop) })
    // The signature is read before the bytes.
    expect(checkSignedChange(byLaptop, otherUpdate, { removals: [removal] })).toEqual({ ok: false, reason: 'removed' })
  })

  it('answers wrong-author for a statement in which another person vouches for the device', () => {
    expect(checkSignedChange({ ...signed, signer: caiVouches }, update, NONE)).toEqual({ ok: false, reason: 'wrong-author' })
    // The author is read before the bytes.
    expect(checkSignedChange({ ...signed, signer: caiVouches }, otherUpdate, NONE)).toEqual({ ok: false, reason: 'wrong-author' })
    // And a device can't sign under another person's name. `signChange` refuses to make one, so it is signed as it stands.
    const forCai = signedAsItStands({ ...signed.change, author: CAI })
    expect(checkSignedChange(forCai, update, NONE)).toEqual({ ok: false, reason: 'wrong-author' })
  })

  it('answers bad-digest for other bytes than the signed ones', () => {
    for (const bytes of [otherUpdate, update.subarray(1), new Uint8Array()]) {
      expect(checkSignedChange(signed, bytes, NONE)).toEqual({ ok: false, reason: 'bad-digest' })
    }
  })
})
