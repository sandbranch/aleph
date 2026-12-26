// A block and what is under it (the N3 plan's section 4.4): the order of its levels, the
// rows that are left out, and where it stops.

import type { SignedBlock } from '@aleph/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { blockOf, claimNames, newInstance, tombstoneOf } from '../test-support/documents.js'
import { AT, day, stamp } from '../test-support/instance.js'
import { ana, anaDesktop, anaLaptop, cai, removalOf } from '../test-support/parties.js'
import { bytesOf, documentIn } from './documents.js'

let { store, signers, blocks, tree } = newInstance()

beforeEach(() => {
  const made = newInstance()
  claimNames(made)
  ;({ store, signers, blocks, tree } = made)
})

const row = (id: string, children: string[] = [], over: Parameters<typeof blockOf>[1] = {}) => blockOf(id, { ...over, children })

async function publish(...list: SignedBlock[]): Promise<void> {
  const answer = await blocks.write({ publish: list }, AT)
  if (!answer.ok) throw new Error(answer.error.code)
}

/** The ids of a tree's documents in their order, and whether it was cut. */
function read(id: string, limit?: number) {
  const answer = tree.tree(ana.key, id, limit)
  if (!answer.ok) throw new Error(answer.error.code)
  const ids = answer.value.documents.map((document) => (documentIn(document) as SignedBlock).block.id)
  return { ids, truncated: answer.value.truncated }
}

/** Rows put straight in the store, for a tree larger than a write is worth signing. */
function putRows(rootChildren: number): void {
  const ids = Array.from({ length: rootChildren }, (_, i) => `row-${i}`)
  for (const [id, children] of [['root', ids], ...ids.map((each) => [each, []] as const)] as const) {
    const document = bytesOf({ block: { id, children } })
    store.putBlock({
      author: ana.key,
      id,
      state: 'published',
      signedAt: stamp(12),
      fingerprint: 'e'.repeat(64),
      signer: ana.key,
      device: anaDesktop.key,
      document,
      receivedAt: stamp(12),
    })
  }
}

describe('a tree', () => {
  it('comes back level by level, in the order of the parents’ rows', async () => {
    await publish(row('root', ['b', 'a']), row('a', ['a2', 'a1']), row('b', ['b1']), row('a1'), row('a2'), row('b1', ['b2']), row('b2'))
    expect(read('root')).toEqual({ ids: ['root', 'b', 'a', 'b1', 'a2', 'a1', 'b2'], truncated: false })
  })

  it('answers the stored bytes', async () => {
    const root = row('root')
    await publish(root)
    expect(tree.tree(ana.key, 'root')).toEqual({ ok: true, value: { documents: [bytesOf(root)], truncated: false } })
  })

  it('leaves out a row that is unpublished, never sent or withheld, with the rows under it', async () => {
    await publish(row('root', ['gone', 'never', 'cut', 'kept']), row('gone', ['g1']), row('g1'), row('kept'))
    await publish(row('cut', ['c1'], { by: anaLaptop }), row('c1'))
    await blocks.write({ unpublish: [tombstoneOf('gone', { at: day(14) })] }, AT)
    signers.storeRemoval({ person: ana.key, device: anaLaptop.key }, removalOf(anaLaptop, day(13)), AT)
    expect(read('root')).toEqual({ ids: ['root', 'kept'], truncated: false })
  })

  it('ends at a block that lists itself, and at two that list each other', async () => {
    await publish(row('loop', ['loop', 'a']), row('a', ['b']), row('b', ['a', 'loop']))
    expect(read('loop')).toEqual({ ids: ['loop', 'a', 'b'], truncated: false })
  })

  it('takes a row listed by two parents once', async () => {
    await publish(row('root', ['a', 'b']), row('a', ['shared']), row('b', ['shared']), row('shared'))
    expect(read('root')).toEqual({ ids: ['root', 'a', 'b', 'shared'], truncated: false })
  })

  it('stops at the limit and says so, only when a row that could be served is left', async () => {
    await publish(row('root', ['a', 'b']), row('a', ['a1']), row('b', ['never']), row('a1', ['b1']), row('b1'))
    expect(read('root', 3)).toEqual({ ids: ['root', 'a', 'b'], truncated: true })
    expect(read('root', 5)).toEqual({ ids: ['root', 'a', 'b', 'a1', 'b1'], truncated: false })
    // Its last rows are listed and were never sent.
    await publish(row('short', ['never']))
    expect(read('short', 1)).toEqual({ ids: ['short'], truncated: false })
  })

  it('holds 200 documents unless asked otherwise, and never more than 1,000', () => {
    putRows(1100)
    expect(read('root')).toMatchObject({ truncated: true, ids: { length: 200 } })
    expect(read('root', 5000)).toMatchObject({ truncated: true, ids: { length: 1000 } })
  })

  it('is refused as a read of its first block is refused', async () => {
    await publish(row('root'))
    await blocks.write({ unpublish: [tombstoneOf('root', { at: day(14) })] }, AT)
    expect(tree.tree(ana.key, 'root')).toMatchObject({ ok: false, error: { code: 'unpublished' } })
    expect(tree.tree(ana.key, 'nothing')).toEqual({ ok: false, error: { code: 'not-found' } })
    expect(tree.tree(cai.key, 'root')).toEqual({ ok: false, error: { code: 'not-found' } })
  })
})
