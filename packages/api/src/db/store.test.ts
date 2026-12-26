import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from './open.js'
import { makeStore } from './store.js'

const ANA = 'a'.repeat(64)
const BEA = 'b'.repeat(64)
const LAPTOP = 'c'.repeat(64)
const PHONE = 'd'.repeat(64)
const AT = '2026-12-23T10:15:00Z'
const LATER = '2026-12-24T10:15:00Z'

/** A document's bytes, a zero byte among them. */
const bytes = (text: string) => new TextEncoder().encode(`{"of":"${text}"}\u0000.`)

let db = openDatabase(':memory:')
let store = makeStore(db)

beforeEach(() => {
  db = openDatabase(':memory:')
  store = makeStore(db)
  store.addAuthor(ANA, AT)
  store.addAuthor(BEA, AT)
})

const block = (id: string, over: Partial<Parameters<typeof store.putBlock>[0]> = {}) => ({
  author: ANA,
  id,
  state: 'published' as const,
  signedAt: AT,
  fingerprint: 'e'.repeat(64),
  signer: ANA,
  device: LAPTOP,
  document: bytes(id),
  receivedAt: LATER,
  ...over,
})

const name = (of: string, over: Partial<Parameters<typeof store.putName>[0]> = {}) => ({
  name: of,
  author: ANA,
  state: 'current' as const,
  claimedAt: AT,
  document: bytes(of),
  receivedAt: LATER,
  ...over,
})

describe('the store’s authors', () => {
  it('hold what they were added with, and nobody else', () => {
    expect(store.authorRow(ANA)).toEqual({ author: ANA, blocks: 0, bytes: 0, notBefore: null, release: null, registeredAt: AT })
    expect(store.authorRow(LAPTOP)).toBeUndefined()
  })

  it('count their own blocks and bytes, a request to unpublish among them', () => {
    store.putBlock(block('one'))
    store.putBlock(block('two', { state: 'unpublished', fingerprint: null }))
    store.putBlock(block('three', { author: BEA }))
    expect(store.countHeld(ANA)).toEqual({ blocks: 2, bytes: bytes('one').length + bytes('two').length })
    expect(store.authorRow(ANA)).toMatchObject({ blocks: 2, bytes: bytes('one').length + bytes('two').length })
    expect(store.authorRow(BEA)).toMatchObject({ blocks: 0, bytes: 0 })
    store.deleteBlocksOf(ANA)
    store.countHeld(ANA)
    expect(store.authorRow(ANA)).toMatchObject({ blocks: 0, bytes: 0 })
  })

  it('count everything stored for a key but its removals: its blocks, card, claims, release and statements', () => {
    store.putBlock(block('one'))
    store.putProfile({ author: ANA, issuedAt: AT, fingerprint: 'e'.repeat(64), signer: ANA, device: LAPTOP, document: bytes('card'), receivedAt: LATER })
    store.putName(name('ana'))
    store.putName(name('old', { state: 'former' }))
    store.setAuthorRelease(ANA, bytes('release'), LATER)
    store.putRemoval(ANA, PHONE, bytes('removal'), AT)
    store.putDevice(ANA, LAPTOP, bytes('statement'), AT)
    // What another key holds, and what is kept under another person, is left out.
    store.putName(name('bea', { author: BEA }))
    store.putRemoval(BEA, PHONE, bytes('other'), AT)
    store.putDevice(BEA, LAPTOP, bytes('other'), AT)
    const held = ['one', 'card', 'ana', 'old', 'release', 'statement'].reduce((sum, of) => sum + bytes(of).length, 0)
    expect(store.countHeld(ANA)).toEqual({ blocks: 1, bytes: held })
    expect(store.authorRow(ANA)).toMatchObject({ blocks: 1, bytes: held })
    // A key with no author row has its statements counted all the same.
    expect(store.countHeld(PHONE)).toEqual({ blocks: 0, bytes: 0 })
    store.putDevice(PHONE, LAPTOP, bytes('member'), AT)
    expect(store.countHeld(PHONE)).toEqual({ blocks: 0, bytes: bytes('member').length })
  })

  it('keep the request by which one left, and its time', () => {
    store.setAuthorRelease(ANA, bytes('release'), LATER)
    expect(store.authorRow(ANA)).toMatchObject({ release: bytes('release'), notBefore: LATER })
    expect(store.authorRow(BEA)).toMatchObject({ release: null, notBefore: null })
  })
})

describe('the store’s names', () => {
  it('round-trip, and are listed for their author', () => {
    store.putName(name('zed', { state: 'former' }))
    store.putName(name('ana'))
    store.putName(name('bea', { author: BEA }))
    expect(store.nameRow('ana')).toEqual(name('ana'))
    expect(store.nameRow('nobody')).toBeUndefined()
    expect(store.namesOf(ANA)).toEqual([name('ana'), name('zed', { state: 'former' })])
  })

  it('are stored over the row the name had', () => {
    store.putName(name('ana'))
    store.putName(name('ana', { claimedAt: LATER, document: bytes('again') }))
    expect(store.namesOf(ANA)).toEqual([name('ana', { claimedAt: LATER, document: bytes('again') })])
  })

  it('hold one current name for an author, and refuse a second', () => {
    store.putName(name('ana'))
    expect(() => {
      store.putName(name('ana-lima'))
    }).toThrow('UNIQUE constraint failed: handles.author')
    expect(store.namesOf(ANA)).toEqual([name('ana')])
  })

  it('change their state one at a time, or all of an author’s at once', () => {
    store.putName(name('ana'))
    store.putName(name('bea', { author: BEA }))
    store.setNameState('ana', 'former')
    expect(store.nameRow('ana')?.state).toBe('former')
    store.putName(name('ana-lima'))
    store.setAllNamesReleased(ANA)
    expect(store.namesOf(ANA).map((row) => row.state)).toEqual(['released', 'released'])
    expect(store.nameRow('bea')?.state).toBe('current')
  })
})

describe('the store’s blocks', () => {
  it('round-trip with their documents byte for byte, the zero byte included', () => {
    store.putBlock(block('one'))
    const read = store.blockAt(ANA, 'one')
    expect(read).toEqual({ ...block('one'), bytes: bytes('one').length })
    expect(read?.document).toContain(0)
    expect(store.blockAt(BEA, 'one')).toBeUndefined()
  })

  it('replace what was at their address', () => {
    store.putBlock(block('one'))
    const unpublished = block('one', { state: 'unpublished', fingerprint: null, signedAt: LATER, device: PHONE, document: bytes('gone') })
    store.putBlock(unpublished)
    expect(store.blockAt(ANA, 'one')).toEqual({ ...unpublished, bytes: bytes('gone').length })
  })

  it('refuse an author the instance does not have', () => {
    expect(() => {
      store.putBlock(block('one', { author: LAPTOP }))
    }).toThrow('FOREIGN KEY')
  })

  it('answer every one of 1,000 ids at once', () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `row-${i}`)
    for (const id of ids) store.putBlock(block(id))
    expect(
      store
        .blocksIn(ANA, [...ids, 'missing'])
        .map((row) => row.id)
        .toSorted(),
    ).toEqual(ids.toSorted())
    expect(store.blocksIn(BEA, ids)).toEqual([])
    expect(store.blocksIn(ANA, [])).toEqual([])
  })

  it('are listed in pages, each published row once', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `row-${String(i).padStart(3, '0')}`)
    for (const id of ids.toReversed()) store.putBlock(block(id))
    store.putBlock(block('row-100-unpublished', { state: 'unpublished', fingerprint: null }))
    store.putBlock(block('other', { author: BEA }))
    const pages: string[][] = []
    for (let after: string | undefined; pages.length < 3; after = pages.at(-1)?.at(-1)) {
      pages.push(store.listPublished(ANA, after, 100, undefined).map((row) => row.id))
    }
    expect(pages.map((page) => page.length)).toEqual([100, 100, 50])
    expect(pages.flat()).toEqual(ids)
  })

  it('are listed with what a summary holds, from one device when it is named', () => {
    store.putBlock(block('one'))
    store.putBlock(block('two', { device: PHONE }))
    expect(store.listPublished(ANA, undefined, 100, PHONE)).toEqual([{ id: 'two', fingerprint: 'e'.repeat(64), signedAt: AT, signer: ANA, device: PHONE }])
  })

  it('are deleted for one author, who is told how many there were', () => {
    store.putBlock(block('one'))
    store.putBlock(block('two'))
    store.putBlock(block('three', { author: BEA }))
    expect(store.deleteBlocksOf(ANA)).toBe(2)
    expect(store.blockAt(ANA, 'one')).toBeUndefined()
    expect(store.blockAt(BEA, 'three')).toBeDefined()
  })
})

describe('the store’s devices and removals', () => {
  it('keep the first statement of a device', () => {
    expect(store.putDevice(ANA, LAPTOP, bytes('first'), AT)).toBe(true)
    expect(store.putDevice(ANA, LAPTOP, bytes('second'), LATER)).toBe(false)
    store.putDevice(ANA, PHONE, bytes('phone'), LATER)
    expect(store.devicesOf(ANA)).toEqual([bytes('first'), bytes('phone')])
    expect(store.devicesOf(BEA)).toEqual([])
  })

  it('know a person who is an author, or whose device they have seen', () => {
    expect(store.personKnown(ANA)).toBe(true)
    expect(store.personKnown(PHONE)).toBe(false)
    store.putDevice(PHONE, LAPTOP, bytes('member'), AT)
    expect(store.personKnown(PHONE)).toBe(true)
  })

  it('keep the first removal of a device', () => {
    expect(store.removalAt(ANA, LAPTOP)).toBeUndefined()
    expect(store.putRemoval(ANA, LAPTOP, bytes('first'), AT)).toBe(true)
    expect(store.putRemoval(ANA, LAPTOP, bytes('second'), LATER)).toBe(false)
    store.putRemoval(ANA, PHONE, bytes('phone'), LATER)
    expect(store.removalAt(ANA, LAPTOP)).toEqual(bytes('first'))
    expect(store.removalsOf(ANA)).toEqual([bytes('first'), bytes('phone')])
    expect(store.removalsOf(BEA)).toEqual([])
  })
})

describe('the store’s cards', () => {
  const card = (over: Partial<Parameters<typeof store.putProfile>[0]> = {}) => ({
    author: ANA,
    issuedAt: AT,
    fingerprint: 'e'.repeat(64),
    signer: ANA,
    device: LAPTOP,
    document: bytes('card'),
    receivedAt: LATER,
    ...over,
  })

  it('keep one for each author, the last one stored, until it is deleted', () => {
    expect(store.profileOf(ANA)).toBeUndefined()
    store.putProfile(card())
    store.putProfile(card({ author: BEA }))
    const later = card({ issuedAt: LATER, device: PHONE, document: bytes('later') })
    store.putProfile(later)
    expect(store.profileOf(ANA)).toEqual(later)
    store.deleteProfile(ANA)
    expect(store.profileOf(ANA)).toBeUndefined()
    expect(store.profileOf(BEA)).toEqual(card({ author: BEA }))
  })
})

describe('the store’s transactions', () => {
  it('keep what a run wrote when its answer is ok', () => {
    const answer = store.transaction(() => {
      store.putBlock(block('one'))
      return { ok: true, stored: 1 }
    })
    expect(answer).toEqual({ ok: true, stored: 1 })
    expect(store.blockAt(ANA, 'one')).toBeDefined()
  })

  it('leave no row behind when the answer is not ok', () => {
    const answer = store.transaction(() => {
      store.putBlock(block('one'))
      return { ok: false }
    })
    expect(answer).toEqual({ ok: false })
    expect(store.blockAt(ANA, 'one')).toBeUndefined()
  })

  it('leave no row behind when the run throws, and take the next write', () => {
    expect(() =>
      store.transaction(() => {
        store.putBlock(block('one'))
        throw new Error('stopped half way')
      }),
    ).toThrow('stopped half way')
    expect(store.blockAt(ANA, 'one')).toBeUndefined()
    store.transaction(() => {
      store.putBlock(block('two'))
      return { ok: true }
    })
    expect(store.blockAt(ANA, 'two')).toBeDefined()
  })

  it('report the run’s own error when SQLite has already ended the transaction', () => {
    expect(() =>
      store.transaction(() => {
        db.exec('ROLLBACK')
        throw new Error('the disk is full')
      }),
    ).toThrow('the disk is full')
  })

  it('end with the database closed', () => {
    store.close()
    expect(() => store.authorRow(ANA)).toThrow('statement has been finalized')
  })
})
