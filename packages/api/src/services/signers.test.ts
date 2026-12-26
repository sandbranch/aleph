import { canonicalJson, makeDeviceStatement, makeRemoval } from '@aleph/identity'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../db/open.js'
import { makeStore } from '../db/store.js'
import { AT, LIMITS, MINUTE } from '../test-support/instance.js'
import { ana, anaDesktop, anaLaptop, bea, beaLaptop, removalOf, VOUCHED } from '../test-support/parties.js'
import { bytesOf } from './documents.js'
import { makeSigners } from './signers.js'

let store = makeStore(openDatabase(':memory:'))
let signers = makeSigners(store, LIMITS)

beforeEach(() => {
  store = makeStore(openDatabase(':memory:'))
  signers = makeSigners(store, LIMITS)
  // Ana is known as an author, and Bea by a computer that signed something kept here.
  store.addAuthor(ana.key, '2026-12-23T10:00:00Z')
  signers.noteDevice(beaLaptop.proof, AT)
})

const refused = (code: string) => ({ ok: false, error: { code } })
const stored = { ok: true, value: { result: 'stored' } }
const laptop = { person: ana.key, device: anaLaptop.key }
const removal = removalOf(anaLaptop, AT - 60 * MINUTE)

describe('storing a removal', () => {
  it('stores a known person’s removal once, and keeps the first', () => {
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(stored)
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual({ ok: true, value: { result: 'unchanged' } })
    expect(signers.storeRemoval(laptop, removalOf(anaLaptop, AT), AT)).toEqual({ ok: true, value: { result: 'unchanged' } })
    expect(signers.removalsFor({ signer: anaLaptop.proof })).toEqual([removal])
  })

  it('takes one for a person known only by a computer that signed here', () => {
    expect(signers.storeRemoval({ person: bea.key, device: beaLaptop.key }, removalOf(beaLaptop, AT), AT)).toEqual(stored)
  })

  it('refuses one for a person nobody has seen', () => {
    store = makeStore(openDatabase(':memory:'))
    signers = makeSigners(store, LIMITS)
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(refused('not-registered'))
    expect(store.removalAt(ana.key, anaLaptop.key)).toBeUndefined()
  })

  it.each([
    ['another device', { person: ana.key, device: anaDesktop.key }],
    ['another person', { person: bea.key, device: anaLaptop.key }],
  ])('refuses one whose path names %s', (_what, path) => {
    expect(signers.storeRemoval(path, removal, AT)).toEqual(refused('address-mismatch'))
  })

  it('refuses a statement of another purpose, and a removal whose signature fails', () => {
    const vouching = makeDeviceStatement(ana.seed, anaLaptop.key, VOUCHED)
    expect(signers.storeRemoval(laptop, vouching, AT)).toEqual(refused('bad-statement'))
    expect(signers.storeRemoval(laptop, { ...removal, issued_at: '2026-12-02T09:00:00Z' }, AT)).toEqual(refused('bad-statement'))
    expect(store.removalAt(ana.key, anaLaptop.key)).toBeUndefined()
  })

  it.each([null, 'a removal', {}])('refuses %j, which has no statement’s shape', (body) => {
    expect(signers.storeRemoval(laptop, body, AT)).toEqual(refused('malformed'))
  })

  it('refuses one that a reader would lose part of, though its signature holds', () => {
    const held = JSON.parse('{ "__proto__": 1 }') as object
    expect(signers.storeRemoval(laptop, { ...removal, ...held }, AT)).toEqual(refused('malformed'))
  })

  it('refuses one dated more than five minutes ahead, and takes one five minutes ahead', () => {
    expect(signers.storeRemoval(laptop, removalOf(anaLaptop, AT + 6 * MINUTE), AT)).toEqual(refused('ahead-of-clock'))
    expect(signers.storeRemoval(laptop, removalOf(anaLaptop, AT + 5 * MINUTE), AT)).toEqual(stored)
  })
})

describe('the limits a removal is held to', () => {
  const size = bytesOf(removal).byteLength

  /** A removal of Ana's device number `n`, each of another device. */
  const removeNumber = (n: number) => {
    const device = n.toString(16).padStart(64, '0')
    return signers.storeRemoval({ person: ana.key, device }, makeRemoval(ana.seed, device, AT), AT)
  }

  it('takes a removal when its person’s bytes are full, and counts none of them', () => {
    const held = store.countHeld(ana.key).bytes
    signers = makeSigners(store, { ...LIMITS, bytes_per_author: 1 })
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(stored)
    expect(store.countHeld(ana.key).bytes).toBe(held)
  })

  it('refuses the removal past the number one person may hold, and answers one it holds as `unchanged`', () => {
    for (let n = 1; n <= 100; n++) expect(removeNumber(n)).toEqual(stored)
    expect(removeNumber(101)).toEqual(refused('over-quota'))
    expect(store.removalsOf(ana.key)).toHaveLength(100)
    expect(removeNumber(100)).toEqual({ ok: true, value: { result: 'unchanged' } })
  })

  it('holds a person with no name here to the same number, each person on their own', () => {
    signers = makeSigners(store, { ...LIMITS, removals_per_person: 1 })
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(stored)
    expect(signers.storeRemoval({ person: bea.key, device: beaLaptop.key }, removalOf(beaLaptop, AT), AT)).toEqual(stored)
    expect(signers.storeRemoval({ person: bea.key, device: anaLaptop.key }, makeRemoval(bea.seed, anaLaptop.key, AT), AT)).toEqual(refused('over-quota'))
    expect(store.removalsOf(bea.key)).toHaveLength(1)
    // What is already held stays held under a number the operator lowered.
    signers = makeSigners(store, { ...LIMITS, removals_per_person: 0 })
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual({ ok: true, value: { result: 'unchanged' } })
  })

  it('refuses one over the largest document', () => {
    signers = makeSigners(store, { ...LIMITS, block_bytes: size - 1 })
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(refused('too-large'))
    signers = makeSigners(store, { ...LIMITS, block_bytes: size })
    expect(signers.storeRemoval(laptop, removal, AT)).toEqual(stored)
  })
})

describe('reading what the instance holds of a person', () => {
  it('lists the statements seen and the removals held', () => {
    signers.noteDevice(anaDesktop.proof, AT)
    signers.noteDevice(anaLaptop.proof, AT + 1000)
    signers.storeRemoval(laptop, removal, AT)
    expect(signers.devicesOf(ana.key)).toEqual({
      ok: true,
      value: { person: ana.key, statements: [anaDesktop.proof.statement, anaLaptop.proof.statement], removals: [removal] },
    })
  })

  it('answers empty lists for someone it never saw', () => {
    expect(signers.devicesOf(anaLaptop.key)).toEqual({ ok: true, value: { person: anaLaptop.key, statements: [], removals: [] } })
  })

  it('reads a stored removal back byte for byte, by the signer’s key', () => {
    signers.storeRemoval(laptop, removal, AT)
    expect(signers.removalOf(laptop)).toEqual({ ok: true, value: new TextEncoder().encode(canonicalJson(removal)) })
    expect(signers.removalOf({ person: ana.key, device: anaDesktop.key })).toEqual(refused('not-found'))
    expect(signers.removalOf({ person: bea.key, device: anaLaptop.key })).toEqual(refused('not-found'))
  })

  it('says which computers were removed, and whose removals a document is checked with', () => {
    signers.storeRemoval(laptop, removal, AT)
    expect(signers.isRemoved(ana.key, anaLaptop.key)).toBe(true)
    expect(signers.isRemoved(ana.key, anaDesktop.key)).toBe(false)
    expect(signers.removalsFor({ signer: anaDesktop.proof })).toEqual([removal])
    expect(signers.removalsFor({ signer: beaLaptop.proof })).toEqual([])
    for (const value of [null, 'text', {}, { signer: null }, { signer: { statement: { issuer: 7 } } }]) expect(signers.removalsFor(value)).toEqual([])
  })
})
