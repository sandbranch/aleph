// A row made after another whose next sibling the window doesn't hold (backlog #1945): Enter's
// slow path knows only the row's own key, and the key after it on rows a load keyed in a run is
// the next row's own. `createBlock` with `after` picks the key between the row and its real next
// sibling, as the main process knows them.

import { generateKeyBetween } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { withIndex } from '../../../test-support/with-index.js'
import { createBlock } from './block-edits.js'
import { getChildren } from './child-rows.js'

const STAMP = '[2026-10-15 Thu 10:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`
const HOME = '00000000-0000-0000-0000-000000000008'
const row = (n: number) => `d3000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer(HOME)}` +
  Array.from({ length: 12 }, (_, i) => `*** Row ${i}\n${drawer(row(i + 1))}`).join('')

describe('a row made after a row, where the window holds no next sibling', () => {
  it('a load keys rows in a run, so the key after one is the next row’s own', () => {
    withIndex(SOURCE, (ctx) => {
      const rows = getChildren(ctx, HOME)
      const keys = rows.map((r) => r.placement.position)
      expect(new Set(keys).size).toBe(12)
      // Every row but the one before the run's digit rollover (a9, then b00).
      const ties = rows.slice(0, -1).filter((r, i) => generateKeyBetween(r.placement.position, null) === keys[i + 1])
      expect(ties.length).toBe(10)
    })
  })

  it('takes a key between the row and its next sibling, tying with none', () => {
    withIndex(SOURCE, (ctx) => {
      const rows = getChildren(ctx, HOME)
      const at = rows[4]
      if (at === undefined) throw new Error('no fifth row')
      // The key the window's slow path would compute with the next sibling out of its list.
      const guess = generateKeyBetween(at.placement.position, null)
      const made = createBlock(ctx, 'new', null, HOME, guess, { after: at.placement.position })
      const after = getChildren(ctx, HOME)
      expect(new Set(after.map((r) => r.placement.position)).size).toBe(13)
      expect(after.map((r) => r.block.id).indexOf(made.block.id)).toBe(5)
      expect(after[4]?.block.id).toBe(at.block.id)
      expect(after[6]?.block.id).toBe(rows[5]?.block.id)
    })
  })

  it('goes last when the row is the last, and ignores `after` when none is given', () => {
    withIndex(SOURCE, (ctx) => {
      const rows = getChildren(ctx, HOME)
      const last = rows[11]
      if (last === undefined) throw new Error('no last row')
      const made = createBlock(ctx, 'tail', null, HOME, 'zz', { after: last.placement.position })
      expect(made.placement.position > last.placement.position).toBe(true)
      expect(made.placement.position).not.toBe('zz')
      const plain = createBlock(ctx, 'plain', null, HOME, 'a0V')
      expect(plain.placement.position).toBe('a0V')
    })
  })

  it('a run of rows made one after the other, each `after` the last, lands in order between the row and its next sibling', () => {
    withIndex(SOURCE, (ctx) => {
      const rows = getChildren(ctx, HOME)
      let from = rows[2]?.placement.position ?? ''
      const made: string[] = []
      for (const text of ['one', 'two', 'three']) {
        // The window's key for a paste line: it ties with the next row's own key.
        const b = createBlock(ctx, text, null, HOME, generateKeyBetween(from, null), { after: from })
        made.push(b.block.id)
        from = b.placement.position
      }
      const after = getChildren(ctx, HOME)
      expect(new Set(after.map((r) => r.placement.position)).size).toBe(15)
      expect(after.slice(3, 6).map((r) => r.block.id)).toEqual(made)
      expect(after[2]?.block.id).toBe(rows[2]?.block.id)
      expect(after[6]?.block.id).toBe(rows[3]?.block.id)
    })
  })
})

describe('a row made before a row, where the window holds no previous sibling', () => {
  it('takes a key between the previous sibling and the row, tying with none', () => {
    withIndex(SOURCE, (ctx) => {
      const rows = getChildren(ctx, HOME)
      const at = rows[6]
      if (at === undefined) throw new Error('no seventh row')
      // The window's slow path with no previous sibling in its list: a key before the row alone.
      const guess = generateKeyBetween(null, at.placement.position)
      const made = createBlock(ctx, 'new', null, HOME, guess, { before: at.placement.position })
      const after = getChildren(ctx, HOME)
      expect(new Set(after.map((r) => r.placement.position)).size).toBe(13)
      expect(after.map((r) => r.block.id).indexOf(made.block.id)).toBe(6)
      expect(after[5]?.block.id).toBe(rows[5]?.block.id)
      expect(after[7]?.block.id).toBe(at.block.id)
    })
  })

  it('goes first when the row is the first', () => {
    withIndex(SOURCE, (ctx) => {
      const first = getChildren(ctx, HOME)[0]
      if (first === undefined) throw new Error('no first row')
      const made = createBlock(ctx, 'head', null, HOME, 'zz', { before: first.placement.position })
      expect(made.placement.position < first.placement.position).toBe(true)
      expect(getChildren(ctx, HOME)[0]?.block.id).toBe(made.block.id)
    })
  })
})
