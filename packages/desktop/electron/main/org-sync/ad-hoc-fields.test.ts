// A field given to any node by hand (Add property…, docs/plans/ad-hoc-keys.md,
// backlog #3), with no tag behind it.
//
// The window holds such a field until its first value: `getEmptyField` gives
// its shape, and the value written through its address makes its row, `adhoc`
// when no tag of the node binds the definition. Left empty, nothing is stored
// and nothing reaches the file (the user's answer of 2026-12-20).

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { addPropertyValue, getBlockProperties, getEmptyField } from '../services/block-properties.js'
import { hideBlockField, unhideBlockField } from '../services/value-removal.js'
import type { Ctx } from '../services/context.js'
import { loadWorkspace } from './load.js'
import { serializeWorkspace } from './sync.js'
import { writtenValues } from '../../../test-support/org-text.js'
import { writtenLabel } from '../services/labels.js'
import { present, type FilterNode } from '@aleph/shared'
import { executeSearchQuery } from '../services/search.js'
import { getBlockReferences } from '../services/references.js'
import { updateBlock } from '../services/block-edits.js'
import { removePlacement } from '../services/placement-edits.js'

const PLAIN = 'ab000000-0000-4000-a000-000000000001'
const TAGGED = 'ab000000-0000-4000-a000-000000000002'
const ROW = 'ab000000-0000-4000-a000-000000000003'
const UNDER_ROW = 'ab000000-0000-4000-a000-000000000004'
const WALK = 'ab000000-0000-4000-a000-000000000005'
const STATUS = 'a2000000-0000-4000-a000-000000000001'
const RATING = 'a2000000-0000-4000-a000-000000000002'
const TAG_RECIPE = 'a3000000-0000-4000-a000-000000000001'
const STAMP = '[2026-12-20 Sun 09:00]'

const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// An untagged row holding a row with one of its own, a row holding Mood, a key no definition names,
// and a #recipe row whose tag binds Rating.
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** A loose idea
${drawer(PLAIN)}**** Status:: first draft
${drawer(ROW)}***** a point under it
${drawer(UNDER_ROW)}*** An evening walk
${drawer(WALK)}**** Properties
:PROPERTIES:
:KIND: properties
:END:
***** Mood
****** calm
*** Lentil soup  :recipe:
${drawer(TAGGED)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** recipe
${drawer(TAG_RECIPE)}**** Fields
${drawer('a3000000-0000-4000-a000-000000000002', ':KIND: fields\n')}***** [[id:${RATING}][Rating]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** Status
${drawer(STATUS, ':TYPE: free\n:MULTI: true\n')}*** Rating
${drawer(RATING, ':TYPE: free\n:MULTI: true\n')}`

async function withCtxAsync<T>(fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-ad-hoc-fields-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, SOURCE)
    return await fn({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-ad-hoc-fields-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      return fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('getEmptyField', () => {
  it('gives an untagged node the property’s empty field, ad hoc, with nothing stored', () => {
    const [field, stored] = withCtx((ctx) => [getEmptyField(ctx, PLAIN, STATUS), getBlockProperties(ctx, PLAIN)] as const)
    expect(field).toMatchObject({ blockId: PLAIN, propertyId: STATUS, key: 'Status', source: 'adhoc', fromTag: null, values: [] })
    expect(stored).toEqual([])
  })

  it('says a tag’s field is the tag’s', () => {
    const field = withCtx((ctx) => getEmptyField(ctx, TAGGED, RATING))
    expect(field).toMatchObject({ source: 'tag', fromTag: 'recipe' })
  })

  it('gives nothing for a property that isn’t there', () => {
    expect(withCtx((ctx) => getEmptyField(ctx, PLAIN, 'a2000000-0000-4000-a000-0000000000ff'))).toBeNull()
  })
})

describe('a field given by hand', () => {
  it('takes its row with its first value, ad hoc, and comes back from the file', () => {
    const [before, text, after] = withCtx((ctx) => {
      // Each field as `[definition, source, its values as shown]` (a value follows its node, EA15b part 2).
      const shape = () => getBlockProperties(ctx, PLAIN).map((p) => [p.propertyId, p.source, p.values.map((v) => writtenLabel(ctx.db, v.id) ?? v.value)])
      const field = present(getEmptyField(ctx, PLAIN, STATUS))
      addPropertyValue(ctx, { id: field.id, blockId: PLAIN, propertyId: STATUS }, 'draft', null)
      const read = shape()
      const written = serializeWorkspace(ctx.db)
      loadWorkspace(ctx.db, written)
      return [read, written, shape()] as const
    })
    expect(before).toEqual([[STATUS, 'adhoc', ['draft']]])
    expect(writtenValues(text, PLAIN).map((v) => [v.property, v.title])).toEqual([['Status', 'draft']])
    expect(after).toEqual([[STATUS, 'adhoc', ['draft']]])
  })

  it('left empty, writes nothing', () => {
    const text = withCtx((ctx) => {
      getEmptyField(ctx, PLAIN, STATUS)
      return serializeWorkspace(ctx.db)
    })
    expect(writtenValues(text, PLAIN)).toEqual([])
  })
})

// `name::` typed in a row (step 2): the row itself becomes the value, as
// `recordRowIntoField` writes it: its text the rest, its place in the outline
// gone, then a value naming it.
describe('a row typed into a field', () => {
  it('is the value under its id, with its rows, and comes back from the file', () => {
    const [text, values, under, places] = withCtx((ctx) => {
      updateBlock(ctx, ROW, 'first draft', null)
      const placement = ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(ROW, PLAIN) as string
      removePlacement(ctx, placement)
      const field = present(getEmptyField(ctx, PLAIN, STATUS))
      addPropertyValue(ctx, { id: field.id, blockId: PLAIN, propertyId: STATUS }, 'first draft', ROW)
      const written = serializeWorkspace(ctx.db)
      loadWorkspace(ctx.db, written)
      const read = getBlockProperties(ctx, PLAIN).flatMap((p) => p.values.map((v) => [p.propertyId, p.source, v.refBlockId]))
      const rows = ctx.db.prepare('SELECT block_id FROM placements WHERE parent_id = ?').pluck().all(ROW)
      // Its one place is the field: no row in the outline, and none in the Library.
      const places = ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(ROW)
      return [written, read, rows, places] as const
    })
    expect(writtenValues(text, PLAIN).map((v) => [v.property, v.title, v.id])).toEqual([['Status', 'first draft', ROW]])
    expect(values).toEqual([[STATUS, 'adhoc', ROW]])
    expect(under).toEqual([UNDER_ROW])
    expect(places).toBe(0)
  })
})

// Searches over every key (step 3): a clause on a key no definition names
// finds the nodes holding it ad hoc.
describe('a clause on a bare key', () => {
  const found = (filter: FilterNode) => withCtxAsync(async (ctx) => (await executeSearchQuery(ctx, PLAIN, { filter })).map((r) => r.block.id))

  it('finds its holders by value, and by holding it', async () => {
    expect(await found({ kind: 'property', key: 'Mood', op: 'eq', values: [{ type: 'free', raw: 'calm' }] })).toEqual([WALK])
    expect(await found({ kind: 'property', key: 'Mood', op: 'exists', values: [] })).toEqual([WALK])
    expect(await found({ kind: 'property', key: 'Mood', op: 'eq', values: [{ type: 'free', raw: 'restless' }] })).toEqual([])
  })

  it('finds nothing for a key nothing holds', async () => {
    expect(await found({ kind: 'property', key: 'Weather', op: 'exists', values: [] })).toEqual([])
  })
})

// A property's References (step 4): "Held by" lists the nodes holding it
// with no tag giving it; a tag's field is the tag's, under "Used by tags".
describe('Held by', () => {
  it('lists the nodes holding the property ad hoc, not those a tag gives it to', () => {
    const [status, rating] = withCtx((ctx) => {
      addPropertyValue(ctx, { id: present(getEmptyField(ctx, PLAIN, STATUS)).id, blockId: PLAIN, propertyId: STATUS }, 'draft', null)
      addPropertyValue(ctx, { id: present(getEmptyField(ctx, TAGGED, RATING)).id, blockId: TAGGED, propertyId: RATING }, 'five', null)
      const held = (id: string) => getBlockReferences(ctx, id, 50, 0, 50, 0, 50, 0, null).heldBy.map((e) => e.block.id)
      return [held(STATUS), held(RATING)] as const
    })
    expect(status).toEqual([PLAIN])
    expect(rating).toEqual([])
  })
})

// "Remove from this block" on a key no property defines: found by its name, and one undo brings it back.
describe('a bare key taken off a block', () => {
  it('goes with its values, and comes back with them', () => {
    const [before, after, back] = withCtx((ctx) => {
      const keys = () => getBlockProperties(ctx, WALK).map((p) => [p.key, p.values.length])
      const before = keys()
      const receipt = hideBlockField(ctx, WALK, null, 'Mood')
      const after = keys()
      unhideBlockField(ctx, receipt)
      return [before, after, keys()] as const
    })
    expect(before).toEqual([['Mood', 1]])
    expect(after).toEqual([])
    expect(back).toEqual([['Mood', 1]])
  })
})
