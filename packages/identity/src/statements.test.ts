import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DeviceHolder, DeviceRemoval, DeviceStatement, PublicKeyHex } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { publicKeyOf, signBytes } from './keys.js'
import { bodyOf, RESERVED_PURPOSES, signingBytes } from './shapes.js'
import { checkSigned, makeDeviceStatement, makeHolder, makeRemoval, signAs, verifyStatement, type DeviceSigned } from './statements.js'

// The documents were made by this package and are held here so that another implementation (the
// phone's Swift) can be held to the same bytes. Every seed is the SHA-256 of a fixed text.
interface Party {
  text: string
  seed: string
  public: string
}
interface Documents {
  person: Party
  device: Party
  statement: { document: DeviceStatement; signing_bytes: string }
  removal: { document: DeviceRemoval; signing_bytes: string }
  holder: { document: DeviceHolder; signing_bytes: string }
}
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures/identity-vectors.json'), 'utf8')) as {
  documents: Documents
}
const { documents } = fixture

const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const at = (stamp: string): number => Date.parse(stamp)

const ana = seedOfText('aleph test person 1')
const other = seedOfText('aleph test person 2')
const laptop = seedOfText('aleph test device 1')
const desktop = seedOfText('aleph test device 2')
const LAPTOP = publicKeyOf(laptop)
const DESKTOP = publicKeyOf(desktop)
const APPROVED = '2026-12-23T10:15:00Z'
// Written out here, so that a purpose dropped from the code's list fails a test.
const RESERVED = ['device', 'device-removal', 'device-holder', 'publish-grant', 'device-request', 'device-request-proof', 'device-approval-seal']
const REMOVED = '2026-12-23T11:00:00Z'

const approval = makeDeviceStatement(ana, LAPTOP, at(APPROVED))
const removal = makeRemoval(ana, LAPTOP, at(REMOVED))
const holder = makeHolder(ana, LAPTOP, at('2026-12-23T10:20:00Z'))

/** What the laptop signs: a body of a purpose of a later stage, with the time it claims. */
function signedByLaptop(claimed: string, statement: unknown = approval): DeviceSigned {
  const body = { text: 'A note by Bea', signed_at: claimed }
  return { purpose: 'test-note', body, sig: signAs('test-note', body, laptop), signer: { device: LAPTOP, statement: statement as DeviceStatement } }
}

describe('the fixture', () => {
  it('reproduces: the seeds, the keys, the statement, the removal, the holder statement and their signing bytes', () => {
    expect(hexOf(ana)).toBe(documents.person.seed)
    expect(hexOf(laptop)).toBe(documents.device.seed)
    expect(publicKeyOf(ana)).toBe(documents.person.public)
    expect(LAPTOP).toBe(documents.device.public)
    expect(approval).toEqual(documents.statement.document)
    expect(removal).toEqual(documents.removal.document)
    expect(hexOf(signingBytes('device', bodyOf(approval, 'sig')))).toBe(documents.statement.signing_bytes)
    expect(hexOf(signingBytes('device-removal', bodyOf(removal, 'sig')))).toBe(documents.removal.signing_bytes)
    expect(verifyStatement(documents.statement.document)).toBe(true)
    expect(verifyStatement(documents.removal.document)).toBe(true)
    expect(holder).toEqual(documents.holder.document)
    expect(hexOf(signingBytes('device-holder', bodyOf(holder, 'sig')))).toBe(documents.holder.signing_bytes)
    expect(verifyStatement(documents.holder.document)).toBe(true)
  })

  it('refuses to make signing bytes for a purpose that is not a string of one line', () => {
    // A list or an object would be printed into the purpose line by a template string, and a newline would move the body.
    for (const purpose of [['device'], { toString: () => 'device' }, 7, null, 'device\nnote']) {
      expect(() => signingBytes(purpose as string, { text: 'A note by Bea' }), String(purpose)).toThrow('A purpose is a string of one line.')
    }
  })

  it('writes the signing bytes as the prefix, the purpose and the canonical JSON, one per line', () => {
    const text = Buffer.from(documents.statement.signing_bytes, 'hex').toString('utf8')
    expect(text).toBe(
      `aleph-sig-v1\ndevice\n{"issued_at":"${APPROVED}","issuer":"${documents.person.public}","purpose":"device","subject":"${documents.device.public}","v":1}`,
    )
  })
})

describe('a statement', () => {
  it('fails when any field changes, when a field is added, and when its purpose is relabelled', () => {
    const changes: Record<string, unknown> = {
      v: 2,
      purpose: 'device-removal',
      issuer: publicKeyOf(other),
      subject: DESKTOP,
      issued_at: '2026-12-23T10:15:01Z',
      sig: signBytes(ana, new Uint8Array([1])),
    }
    for (const [name, value] of Object.entries(changes)) {
      expect(verifyStatement({ ...approval, [name]: value }), name).toBe(false)
    }
    expect(verifyStatement({ ...approval, note: 'added' })).toBe(false)
    expect(verifyStatement({ ...removal, purpose: 'device' })).toBe(false)
    expect(verifyStatement({ ...holder, purpose: 'device' })).toBe(false)
    expect(verifyStatement({ ...approval, purpose: 'device-holder' })).toBe(false)
  })

  it('covers a field added later, so the issuer may sign one', () => {
    const body = { ...bodyOf(approval, 'sig'), note: 'added' }
    expect(verifyStatement({ ...body, sig: signBytes(ana, signingBytes('device', body)) })).toBe(true)
  })

  it('refuses a malformed shape, even when the issuer signed it, and never throws', () => {
    const signedBody = (body: Record<string, unknown>): Record<string, unknown> => ({ ...body, sig: signBytes(ana, signingBytes('device', body)) })
    const base = bodyOf(approval, 'sig')
    expect(verifyStatement(signedBody({ ...base, v: 2 }))).toBe(false)
    expect(verifyStatement(signedBody({ ...base, subject: LAPTOP.toUpperCase() }))).toBe(false)
    expect(verifyStatement(signedBody({ ...base, issued_at: '2026-12-23T10:15:00.000Z' }))).toBe(false)
    expect(verifyStatement(signedBody({ ...base, issued_at: '2026-02-30T10:15:00Z' }))).toBe(false)
    for (const junk of [null, undefined, 'statement', 7, [], { ...approval, sig: 7 }, { ...approval, note: '\ud800' }]) {
      expect(() => verifyStatement(junk)).not.toThrow()
      expect(verifyStatement(junk)).toBe(false)
    }
  })

  it('takes its time from the argument, in whole seconds', () => {
    expect(makeDeviceStatement(ana, LAPTOP, at(APPROVED) + 999).issued_at).toBe(APPROVED)
    expect(() => makeDeviceStatement(ana, 'not a key', at(APPROVED))).toThrow('A device key is 64 lowercase hex characters.')
  })
})

describe('signAs', () => {
  it('refuses every reserved purpose, the publishing grant’s among them, and signs any other', () => {
    for (const purpose of RESERVED) {
      expect(() => signAs(purpose, { text: 'A note by Bea' }, laptop), purpose).toThrow(`A device never signs under the format's own purpose "${purpose}".`)
    }
    expect(RESERVED_PURPOSES).toEqual(new Set(RESERVED))
    expect(signAs('test-note', { text: 'A note by Bea' }, laptop)).toBe(signBytes(laptop, signingBytes('test-note', { text: 'A note by Bea' })))
  })
})

describe('checkSigned', () => {
  it('answers the person when every check holds', () => {
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z'), [])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('answers bad-statement for a statement that does not verify, or has no statement at all', () => {
    const signed = signedByLaptop('2026-12-23T10:30:00Z')
    expect(checkSigned({ ...signed, signer: { device: LAPTOP, statement: { ...approval, issued_at: '2026-12-23T09:00:00Z' } } }, [])).toEqual({
      ok: false,
      reason: 'bad-statement',
    })
    for (const signer of [null, {}, { device: LAPTOP }, { device: LAPTOP, statement: 'statement' }]) {
      expect(checkSigned({ ...signed, signer: signer as DeviceSigned['signer'] }, [])).toEqual({ ok: false, reason: 'bad-statement' })
    }
  })

  it('answers bad-statement for a statement of a version it does not know, even one the person signed', () => {
    const body = { ...bodyOf(approval, 'sig'), v: 2 }
    const unknown = { ...body, sig: signBytes(ana, signingBytes('device', body)) }
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z', unknown), [])).toEqual({ ok: false, reason: 'bad-statement' })
  })

  it('answers bad-statement for a valid removal offered as a device statement, because purposes never cross', () => {
    expect(verifyStatement(removal)).toBe(true)
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z', removal), [])).toEqual({ ok: false, reason: 'bad-statement' })
  })

  it('answers bad-statement for a holder statement offered as a device statement', () => {
    expect(verifyStatement(holder)).toBe(true)
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z', holder), [])).toEqual({ ok: false, reason: 'bad-statement' })
  })

  it('answers bad-statement for a statement of any other purpose the person signed', () => {
    const body = { ...bodyOf(approval, 'sig'), purpose: 'grant' }
    const grant = { ...body, sig: signBytes(ana, signingBytes('grant', body)) }
    expect(verifyStatement(grant)).toBe(true)
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z', grant), [])).toEqual({ ok: false, reason: 'bad-statement' })
  })

  it('answers wrong-device when the statement names another device than the signer', () => {
    const signed = signedByLaptop('2026-12-23T10:30:00Z', makeDeviceStatement(ana, DESKTOP, at(APPROVED)))
    expect(checkSigned(signed, [])).toEqual({ ok: false, reason: 'wrong-device' })
    expect(checkSigned({ ...signed, signer: { device: LAPTOP.toUpperCase(), statement: approval } }, [])).toEqual({ ok: false, reason: 'wrong-device' })
  })

  it('answers bad-signature when the body, the purpose or the signature differs from what the device signed', () => {
    const signed = signedByLaptop('2026-12-23T10:30:00Z')
    expect(checkSigned({ ...signed, body: { text: 'Another note', signed_at: '2026-12-23T10:30:00Z' } }, [])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkSigned({ ...signed, purpose: 'other-note' }, [])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkSigned({ ...signed, sig: signAs('test-note', signed.body, desktop) }, [])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkSigned({ ...signed, body: { text: '\ud800' } }, [])).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature for a device’s signature under a purpose of the format’s own documents', () => {
    // The laptop signs a body shaped like a statement, by hand, past signAs. Its signature is real,
    // and only the purpose tells it from a note: a reader must never take it as the person's word.
    const body = bodyOf(makeDeviceStatement(ana, DESKTOP, at(APPROVED)), 'sig')
    for (const purpose of RESERVED) {
      const sig = signBytes(laptop, signingBytes(purpose, body))
      const signed: DeviceSigned = { purpose, body, sig, signer: { device: LAPTOP, statement: approval } }
      expect(checkSigned(signed, []), purpose).toEqual({ ok: false, reason: 'bad-signature' })
    }
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z'), [])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('answers removed for a removed device, whatever time its body claims', () => {
    // The removal is at 11:00. The laptop signs after it, and also claims 10:30 and 1999, before it:
    // a stolen computer can claim any time, so no claimed time escapes the removal.
    for (const claimed of ['2026-12-23T12:00:00Z', '2026-12-23T10:30:00Z', '1999-01-01T00:00:00Z']) {
      expect(checkSigned(signedByLaptop(claimed), [removal]), claimed).toEqual({ ok: false, reason: 'removed' })
    }
    // The removal's own stamp is not read either: one dated long after the signature still refuses it.
    const later = makeRemoval(ana, LAPTOP, at('2030-01-01T00:00:00Z'))
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z'), [later])).toEqual({ ok: false, reason: 'removed' })
  })

  it('finds the removal anywhere in a list of other documents', () => {
    const list = [makeRemoval(ana, DESKTOP, at(REMOVED)), null, 'junk', removal] as unknown[]
    expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z'), list as DeviceRemoval[])).toEqual({ ok: false, reason: 'removed' })
  })

  it('ignores a removal whose signature fails', () => {
    const forged = { ...removal, sig: signBytes(other, signingBytes('device-removal', bodyOf(removal, 'sig'))) }
    const altered = { ...removal, issued_at: '2026-12-23T11:00:01Z' }
    expect(checkSigned(signedByLaptop('2026-12-23T12:00:00Z'), [forged, altered])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('ignores a removal signed by another person, whether it names them or the person', () => {
    const theirs = makeRemoval(other, LAPTOP, at(REMOVED))
    expect(verifyStatement(theirs)).toBe(true)
    const body = { ...bodyOf(theirs, 'sig'), issuer: publicKeyOf(ana) }
    const claimed = { ...body, sig: signBytes(other, signingBytes('device-removal', body)) }
    expect(checkSigned(signedByLaptop('2026-12-23T12:00:00Z'), [theirs, claimed as DeviceRemoval])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('ignores a removal of another device of the same person', () => {
    expect(checkSigned(signedByLaptop('2026-12-23T12:00:00Z'), [makeRemoval(ana, DESKTOP, at(REMOVED))])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('ignores a document of another purpose in the removals, even the device statement itself', () => {
    // The approval names the same issuer and device and its signature verifies: only its purpose
    // tells it from a removal, so a check that forgot the purpose would remove every device.
    const relabelled = { ...approval, purpose: 'device-removal' }
    const list = [approval, relabelled] as unknown[]
    expect(checkSigned(signedByLaptop('2026-12-23T12:00:00Z'), list as DeviceRemoval[])).toEqual({ ok: true, person: publicKeyOf(ana) })
  })

  it('answers bad-signature for a purpose that is not a string, even one that prints as a purpose', () => {
    // The laptop's real request, offered under its purpose wrapped in a list: a lookup in the set of
    // reserved purposes compares by identity and missed it, while the signing bytes printed it whole.
    const body = bodyOf(makeDeviceStatement(ana, DESKTOP, at(APPROVED)), 'sig')
    const proof = { device: LAPTOP, statement: approval }
    const offered: unknown[] = [
      { purpose: ['device-request'], body, sig: signBytes(laptop, signingBytes('device-request', body)), signer: proof },
      { purpose: { toString: () => 'test-note' }, body, sig: signAs('test-note', body, laptop), signer: proof },
    ]
    for (const signed of offered) expect(checkSigned(signed as DeviceSigned, [])).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers, and never throws, for a signed value or a list of removals of the wrong type', () => {
    for (const signed of [null, undefined, 'signed', 7, [signedByLaptop('2026-12-23T10:30:00Z')]] as unknown[]) {
      expect(checkSigned(signed as DeviceSigned, []), String(signed)).toEqual({ ok: false, reason: 'bad-statement' })
    }
    // A list that is not one can't show that no removal is known, so the check refuses as for a removal.
    for (const removals of [null, undefined, 'none', { length: 0 }] as unknown[]) {
      expect(checkSigned(signedByLaptop('2026-12-23T10:30:00Z'), removals as DeviceRemoval[]), String(removals)).toEqual({ ok: false, reason: 'removed' })
    }
  })

  it('runs its checks in order: the statement, the device, the signature, the removals', () => {
    const signed = signedByLaptop('2026-12-23T12:00:00Z')
    const broken = { ...approval, sig: removal.sig }
    const otherDevice: PublicKeyHex = DESKTOP
    expect(checkSigned({ ...signed, sig: removal.sig, signer: { device: otherDevice, statement: broken } }, [removal])).toEqual({
      ok: false,
      reason: 'bad-statement',
    })
    expect(checkSigned({ ...signed, sig: removal.sig, signer: { device: otherDevice, statement: approval } }, [removal])).toEqual({
      ok: false,
      reason: 'wrong-device',
    })
    expect(checkSigned({ ...signed, sig: removal.sig }, [removal])).toEqual({ ok: false, reason: 'bad-signature' })
    expect(checkSigned(signed, [removal])).toEqual({ ok: false, reason: 'removed' })
  })
})
