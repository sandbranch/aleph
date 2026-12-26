import { createHash } from 'node:crypto'
import type { DeviceRemoval, PublicKeyHex, PublishedBlock, PublishGrant, SignedBlock, SignerProof } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { publicKeyOf } from './keys.js'
import { checkSignedBlock, fingerprintOf, publishedBlock, signBlock } from './signed-block.js'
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
const NONE: { removals: readonly DeviceRemoval[] } = { removals: [] }

/** The proof that `device` signs as `person`, vouched for with `person`'s seed. */
const proofOf = (person: Uint8Array, device: Uint8Array): SignerProof => ({
  device: publicKeyOf(device),
  statement: makeDeviceStatement(person, publicKeyOf(device), VOUCHED),
})

const times = { createdAt: at('2026-12-10T09:00:00Z'), updatedAt: at('2026-12-10T09:30:00Z'), publishedAt: at('2026-12-23T10:15:00Z') }
const row = publishedBlock({ id: '019b4f2a-7c00-7000-8000-000000000001', author: ANA, content: 'Book the ferry', ...times })
const page = publishedBlock({
  id: '019b4f2a-7c00-7000-8000-000000000002',
  author: ANA,
  content: 'Reading list for *January*, see [[id:019b4f2a-7c00-7000-8000-000000000009][the shelf]]',
  children: ['019b4f2a-7c00-7000-8000-000000000003', '019b4f2a-7c00-7000-8000-000000000004'],
  properties: [{ name: 'Rating', values: [{ type: 'number', raw: '4.5' }] }],
  ...times,
})
const shelf = publishedBlock({ id: '019b4f2a-7c00-7000-8000-000000000005', author: BOOKSHOPS, content: 'Second-hand shops by the river', ...times })

const anaDesktopProof = proofOf(ana, anaDesktop)
const signedRow = signBlock(row, anaDesktop, anaDesktopProof)
const beaGrant = makePublishGrant(bookshops, BEA, VOUCHED)
const signedShelf = signBlock(shelf, beaLaptop, proofOf(bea, beaLaptop), beaGrant)

/** A body signed as it stands, with N1's `signAs`, so that a check refuses it for its shape alone. */
function signedAsItStands(body: Record<string, unknown>, seed = anaDesktop, signer = anaDesktopProof): Record<string, unknown> {
  return { block: body, sig: signAs('block', body, seed), signer }
}

/** `signed` with its block's field changed after signing. */
const tampered = (signed: SignedBlock, change: Record<string, unknown>): unknown => ({ ...signed, block: { ...signed.block, ...change } })

/** A shared node's block signed by Cai's computer, with `grant` beside it when one is given. */
function byCai(grant?: unknown): Record<string, unknown> {
  const signed: Record<string, unknown> = { block: shelf, sig: signAs('block', shelf, caiLaptop), signer: proofOf(cai, caiLaptop) }
  return grant === undefined ? signed : { ...signed, grant }
}

/** A copy of a signature or statement text with its last character changed. */
const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

describe('publishedBlock', () => {
  it('leaves out an empty kind, an empty children, a property with no values and a null refBlockId', () => {
    const block = publishedBlock({
      id: 'trip-notes',
      author: ANA,
      content: 'Pack the tent',
      kind: '',
      children: [],
      properties: [
        { name: 'Empty', values: [] },
        { name: 'Place', values: [{ type: 'free', raw: 'Harbour', refBlockId: null }] },
      ],
      ...times,
    })
    expect(block).toEqual({
      v: 1,
      id: 'trip-notes',
      author: ANA,
      content: 'Pack the tent',
      properties: [{ name: 'Place', values: [{ type: 'free', raw: 'Harbour' }] }],
      created_at: '2026-12-10T09:00:00Z',
      updated_at: '2026-12-10T09:30:00Z',
      published_at: '2026-12-23T10:15:00Z',
    })
    const bare = publishedBlock({ id: 'a', author: ANA, content: '', kind: null, properties: [{ name: 'Empty', values: [] }], ...times })
    expect(Object.keys(bare).sort()).toEqual(['author', 'content', 'created_at', 'id', 'published_at', 'updated_at', 'v'])
  })

  it('writes a value as its type, its raw text and its refBlockId, and nothing else', () => {
    const value = { type: 'date', raw: '2027-01-08', refBlockId: 'day-1', dateConstant: 'today' } as const
    const block = publishedBlock({ id: 'a', author: ANA, content: 'Ferry', kind: 'quote', properties: [{ name: 'When', values: [value] }], ...times })
    expect(block.kind).toBe('quote')
    expect(block.properties).toEqual([{ name: 'When', values: [{ type: 'date', raw: '2027-01-08', refBlockId: 'day-1' }] }])
  })

  it('cuts each time down to the whole second', () => {
    const block = publishedBlock({ id: 'a', author: ANA, content: 'Ferry', createdAt: 1798020900999, updatedAt: 1798020900999, publishedAt: 1798020900999 })
    expect([block.created_at, block.updated_at, block.published_at]).toEqual(['2026-12-23T10:15:00Z', '2026-12-23T10:15:00Z', '2026-12-23T10:15:00Z'])
  })

  it('throws on an id with a space, naming the field', () => {
    expect(() => publishedBlock({ id: 'two words', author: ANA, content: 'Ferry', ...times })).toThrow('publishedBlock: id is not')
  })
})

describe('fingerprintOf', () => {
  it('is the SHA-256 of the body’s canonical JSON, whatever order its fields were given in', () => {
    const reordered = JSON.parse(
      `{"published_at":"2026-12-23T10:15:00Z","content":"Book the ferry","v":1,"updated_at":"2026-12-10T09:30:00Z",` +
        `"id":"019b4f2a-7c00-7000-8000-000000000001","created_at":"2026-12-10T09:00:00Z","author":"${ANA}"}`,
    ) as PublishedBlock
    // The canonical text written out by hand: members sorted, no white space.
    const canonical =
      `{"author":"${ANA}","content":"Book the ferry","created_at":"2026-12-10T09:00:00Z","id":"019b4f2a-7c00-7000-8000-000000000001",` +
      `"published_at":"2026-12-23T10:15:00Z","updated_at":"2026-12-10T09:30:00Z","v":1}`
    expect(fingerprintOf(row)).toBe(sha256(canonical))
    expect(fingerprintOf(reordered)).toBe(fingerprintOf(row))
    expect(fingerprintOf(row)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('checkSignedBlock, a block that passes', () => {
  it('passes a signed block, with its author, its signer’s person, its device and its fingerprint', () => {
    expect(checkSignedBlock(signedRow, NONE)).toEqual({ ok: true, author: ANA, signer: ANA, device: publicKeyOf(anaDesktop), fingerprint: fingerprintOf(row) })
    expect(checkSignedBlock(signBlock(page, anaDesktop, anaDesktopProof), NONE)).toMatchObject({ ok: true, fingerprint: fingerprintOf(page) })
  })

  it('passes the same body signed by a second device of the same person, with the same fingerprint and another sig', () => {
    const again = signBlock(row, anaLaptop, proofOf(ana, anaLaptop))
    expect(again.sig).not.toBe(signedRow.sig)
    expect(checkSignedBlock(again, NONE)).toEqual({ ok: true, author: ANA, signer: ANA, device: publicKeyOf(anaLaptop), fingerprint: fingerprintOf(row) })
  })

  it('passes a block parsed from its JSON text, and keeps and verifies a field it doesn’t know', () => {
    const text = JSON.stringify(signedRow)
    expect(checkSignedBlock(JSON.parse(text), NONE)).toMatchObject({ ok: true })
    const unknown = signedAsItStands({ ...row, mood: 'calm', extra: { depth: 1 } })
    expect(checkSignedBlock(unknown, NONE)).toMatchObject({ ok: true, author: ANA })
  })
})

describe('checkSignedBlock, step 1 and 2: the value and its version', () => {
  it.each([
    ['null', null],
    ['a string', 'block'],
    ['a number', 7],
    ['a list', [signedRow]],
    ['an object with no block', { sig: signedRow.sig, signer: signedRow.signer }],
    ['a block that is a list', { ...signedRow, block: [row] }],
    ['a block with no v', { ...signedRow, block: { ...row, v: undefined } }],
    ['a block whose v is a string', signedAsItStands({ ...row, v: '1' })],
    ['a block whose v is a fraction', signedAsItStands({ ...row, v: 1.5 })],
  ])('answers malformed for %s, and never throws', (_name, value) => {
    expect(checkSignedBlock(value, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers unknown-version for a signed body with v 2, which the shape check alone would call malformed', () => {
    expect(checkSignedBlock(signedAsItStands({ ...row, v: 2 }), NONE)).toEqual({ ok: false, reason: 'unknown-version' })
    expect(checkSignedBlock(signedAsItStands({ ...row, v: 0 }), NONE)).toEqual({ ok: false, reason: 'unknown-version' })
  })
})

describe('checkSignedBlock, step 3: the shape and the canonical form', () => {
  // Each body is signed as it stands, so its signature is good and only its shape refuses it.
  it.each([
    ['a body with no author', (({ author: _author, ...rest }) => rest)(row)],
    ['an id with a space', { ...row, id: 'two words' }],
    ['a time with milliseconds', { ...row, published_at: '2026-12-23T10:15:00.000Z' }],
    ['an unknown field holding a fraction', { ...row, weight: 0.5 }],
    ['an author in capitals', { ...row, author: ANA.toUpperCase() }],
    ['a kind set to null', { ...row, kind: null }],
    ['one id twice in children', { ...row, children: ['a', 'a'] }],
    ['children as an empty list', { ...row, children: [] }],
  ])('answers malformed for %s, though its signature is good', (_name, body) => {
    expect(checkSignedBlock(signedAsItStands(body), NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers malformed for a grant that is not an object, and a sig or signer of the wrong form', () => {
    expect(checkSignedBlock({ ...signedRow, grant: 'yes' }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedBlock({ ...signedRow, sig: signedRow.sig.toUpperCase() }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedBlock({ ...signedRow, signer: { device: signedRow.signer.device } }, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('answers malformed for a body that has no canonical form', () => {
    // The shape check refuses a lone surrogate and lets an undefined member through; without the
    // canonical form there are no bytes, and the signature check would answer bad-signature.
    expect(checkSignedBlock({ ...signedRow, block: { ...row, content: 'Book the \ud800 ferry' } }, NONE)).toEqual({ ok: false, reason: 'malformed' })
    expect(checkSignedBlock({ ...signedRow, block: { ...row, mood: undefined } }, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })
})

describe('checkSignedBlock, step 4: the device’s signature', () => {
  it.each([
    ['content', { content: 'Book the ferry!' }],
    ['author', { author: CAI }],
    ['published_at', { published_at: '2026-12-23T10:15:01Z' }],
  ])('answers bad-signature when %s changes after signing', (_name, change) => {
    expect(checkSignedBlock(tampered(signedRow, change), NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature when children or an unknown field changes after signing', () => {
    const signedPage = signBlock(page, anaDesktop, anaDesktopProof)
    const children = [...(page.children ?? []), '019b4f2a-7c00-7000-8000-000000000006']
    expect(checkSignedBlock(tampered(signedPage, { children }), NONE)).toEqual({ ok: false, reason: 'bad-signature' })
    const unknown = signedAsItStands({ ...row, mood: 'calm' })
    expect(checkSignedBlock({ ...unknown, block: { ...row, mood: 'tired' } }, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-signature for a body signed with the purpose change', () => {
    expect(checkSignedBlock({ ...signedRow, sig: signAs('change', row, anaDesktop) }, NONE)).toEqual({ ok: false, reason: 'bad-signature' })
  })

  it('answers bad-statement for a statement with a changed signature, and for a removal in the statement’s place', () => {
    const statement = { ...anaDesktopProof.statement, sig: broken(anaDesktopProof.statement.sig) }
    expect(checkSignedBlock({ ...signedRow, signer: { ...anaDesktopProof, statement } }, NONE)).toEqual({ ok: false, reason: 'bad-statement' })
    const removal = makeRemoval(ana, publicKeyOf(anaDesktop), REMOVED)
    expect(checkSignedBlock({ ...signedRow, signer: { ...anaDesktopProof, statement: removal } }, NONE)).toEqual({ ok: false, reason: 'bad-statement' })
  })

  it('answers wrong-device when the proof names another device than the statement', () => {
    expect(checkSignedBlock({ ...signedRow, signer: { ...anaDesktopProof, device: publicKeyOf(anaLaptop) } }, NONE)).toEqual({
      ok: false,
      reason: 'wrong-device',
    })
  })
})

describe('checkSignedBlock, step 4: a removed device', () => {
  const byLaptop = signBlock(row, anaLaptop, proofOf(ana, anaLaptop))
  const removal = makeRemoval(ana, publicKeyOf(anaLaptop), REMOVED)

  it('answers removed for a removed device’s block, with a published_at before the removal too', () => {
    expect(checkSignedBlock(byLaptop, { removals: [removal] })).toEqual({ ok: false, reason: 'removed' })
    const backdated = signBlock(
      publishedBlock({ ...times, id: row.id, author: ANA, content: row.content, publishedAt: at('2026-12-15T09:00:00Z') }),
      anaLaptop,
      proofOf(ana, anaLaptop),
    )
    expect(checkSignedBlock(backdated, { removals: [removal] })).toEqual({ ok: false, reason: 'removed' })
  })

  it('passes the same block when no removal is known', () => {
    expect(checkSignedBlock(byLaptop, NONE)).toMatchObject({ ok: true, device: publicKeyOf(anaLaptop) })
  })

  it('takes no notice of a removal signed by another person, or of one whose signature is broken', () => {
    const byStranger = makeRemoval(cai, publicKeyOf(anaLaptop), REMOVED)
    const brokenRemoval = { ...removal, sig: broken(removal.sig) }
    expect(checkSignedBlock(byLaptop, { removals: [byStranger, brokenRemoval] })).toMatchObject({ ok: true })
  })

  it('answers removed for a shared node’s version when the member’s device was removed', () => {
    const beaRemoval = makeRemoval(bea, publicKeyOf(beaLaptop), REMOVED)
    expect(checkSignedBlock(signedShelf, { removals: [beaRemoval] })).toEqual({ ok: false, reason: 'removed' })
  })
})

describe('checkSignedBlock, steps 5 and 6: the author and the grant', () => {
  it('answers no-grant for a block signed by Ana’s device beside a statement in which another person vouches for it', () => {
    // Both signatures verify. Only the comparison of the signer's person with `author` refuses it.
    const swapped: SignerProof = { device: publicKeyOf(anaDesktop), statement: makeDeviceStatement(cai, publicKeyOf(anaDesktop), VOUCHED) }
    expect(checkSignedBlock({ ...signedRow, signer: swapped }, NONE)).toEqual({ ok: false, reason: 'no-grant' })
  })

  it('passes a shared node’s version with the member’s grant beside it, naming the member as the signer', () => {
    expect(checkSignedBlock(signedShelf, NONE)).toEqual({
      ok: true,
      author: BOOKSHOPS,
      signer: BEA,
      device: publicKeyOf(beaLaptop),
      fingerprint: fingerprintOf(shelf),
    })
  })

  it('answers no-grant for someone who was never a member', () => {
    expect(checkSignedBlock(byCai(), NONE)).toEqual({ ok: false, reason: 'no-grant' })
  })

  it('answers bad-grant for a grant to another person', () => {
    expect(checkSignedBlock(byCai(beaGrant), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
  })

  it('answers bad-grant for a grant signed by a key that isn’t the author’s', () => {
    expect(checkSignedBlock(byCai(makePublishGrant(cai, CAI, VOUCHED)), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
  })

  it('answers bad-grant for a device statement from the author’s key in the grant’s place', () => {
    expect(checkSignedBlock(byCai(makeDeviceStatement(bookshops, CAI, VOUCHED)), NONE)).toEqual({ ok: false, reason: 'bad-grant' })
  })

  it('answers bad-grant for a grant with one changed character', () => {
    const grant: PublishGrant = { ...beaGrant, sig: broken(beaGrant.sig) }
    expect(checkSignedBlock({ ...signedShelf, grant }, NONE)).toEqual({ ok: false, reason: 'bad-grant' })
    expect(checkSignedBlock({ ...signedShelf, grant: { ...beaGrant, issued_at: '2026-12-01T09:00:01Z' } }, NONE)).toEqual({ ok: false, reason: 'bad-grant' })
  })

  it('ignores a stray grant beside a person’s own block, even one that would be refused', () => {
    for (const grant of [makePublishGrant(bookshops, ANA, VOUCHED), makePublishGrant(cai, CAI, VOUCHED), { ...beaGrant, sig: broken(beaGrant.sig) }]) {
      expect(checkSignedBlock({ ...signedRow, grant }, NONE)).toMatchObject({ ok: true, author: ANA, signer: ANA })
    }
  })
})

describe('signBlock and makePublishGrant', () => {
  it('signBlock throws when the seed isn’t the proof’s device', () => {
    expect(() => signBlock(row, anaLaptop, anaDesktopProof)).toThrow('signBlock: a reader would refuse the signed block (bad-signature).')
  })

  it('answers malformed for a stray grant that hasn’t a grant’s shape', () => {
    expect(checkSignedBlock({ ...signedRow, grant: {} }, NONE)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('signBlock throws for another key’s block without a grant, and holds a grant only when one is given', () => {
    expect(() => signBlock(shelf, beaLaptop, proofOf(bea, beaLaptop))).toThrow('(no-grant)')
    expect('grant' in signedRow).toBe(false)
    expect(signedShelf.grant).toEqual(beaGrant)
  })

  it('makePublishGrant writes a statement of purpose publish-grant from the author’s key to the person, in whole seconds', () => {
    expect(makePublishGrant(bookshops, BEA, VOUCHED + 999)).toMatchObject({
      v: 1,
      purpose: 'publish-grant',
      issuer: BOOKSHOPS,
      subject: BEA,
      issued_at: '2026-12-01T09:00:00Z',
    })
    expect(() => makePublishGrant(bookshops, 'not a key', VOUCHED)).toThrow('A person key is 64 lowercase hex characters.')
  })
})
