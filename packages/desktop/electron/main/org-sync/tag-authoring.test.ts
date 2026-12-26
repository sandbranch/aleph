// A tag's Fields and Template, made from inside the app.
//
// docs/plans/tag-property-creation.md, stage S3: C1 (labelled add rows), C2
// (a plain row under a tag goes into Template, whatever its name) and C4
// (tag names are canonical, and a rename is a rename). A tag has its Fields
// from the start (2026-10-13).

import { describe, expect, it } from 'vitest'
import { generateKeyBetween, present } from '@aleph/shared'
import { addTag, renameTag } from '../services/tag-edits.js'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { getTagContainer } from '../services/tag-blocks.js'
import { movePlacement } from '../services/placement-edits.js'
import { getChildren } from '../services/child-rows.js'
import { addTagSlotRow } from '../services/tag-containers.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import type { Ctx } from '../services/context.js'
import { loadWorkspace } from './load.js'
import { serializeWorkspace } from './sync.js'
import { withoutPropertyDrawers } from './test-support.js'
import { withIndex } from '../../../test-support/with-index.js'

const LIBRARY = '00000000-0000-0000-0000-000000000002'
const TAGS = '00000000-0000-0000-0000-000000000004'
const PROPERTIES = '00000000-0000-0000-0000-000000000005'
const AUTHOR = 'a1000000-0000-4000-a000-000000000001'
const BOOK = 'bb000000-0000-4000-a000-000000000001'
const RECIPE = 'bb000000-0000-4000-a000-000000000002'
const FIELDS = 'cc000000-0000-4000-a000-000000000001'
const TEMPLATE = 'cc000000-0000-4000-a000-000000000002'
const SWEPT = 'cc000000-0000-4000-a000-000000000003'
const NOTE = 'aa000000-0000-4000-a000-000000000001'
const PASTA = 'aa000000-0000-4000-a000-000000000002'
const STAMP = '[2026-09-24 Thu 09:00]'

/**
 * `book` has Fields binding `author`, and a Template holding a plain block
 * named "Fields" — the shape ACME.org's `etiqueta` was left in. `recipe` is
 * bare, and `Pasta` carries it. Tag blocks get an :ID: here only so the
 * tests can name them; the serializer drops it.
 */
const SOURCE = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Library
:PROPERTIES:
:ID: ${LIBRARY}
:CREATED: ${STAMP}
:END:
*** A note
:PROPERTIES:
:ID: ${NOTE}
:CREATED: ${STAMP}
:END:
*** Pasta  :recipe:
:PROPERTIES:
:ID: ${PASTA}
:CREATED: ${STAMP}
:END:
** Tags
:PROPERTIES:
:ID: ${TAGS}
:CREATED: ${STAMP}
:END:
*** book
:PROPERTIES:
:ID: ${BOOK}
:CREATED: ${STAMP}
:END:
**** Fields
:PROPERTIES:
:ID: ${FIELDS}
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${AUTHOR}][author]]
**** Template
:PROPERTIES:
:ID: ${TEMPLATE}
:CREATED: ${STAMP}
:KIND: template
:END:
***** Fields
:PROPERTIES:
:ID: ${SWEPT}
:CREATED: ${STAMP}
:END:
****** publisher
*** recipe
:PROPERTIES:
:ID: ${RECIPE}
:CREATED: ${STAMP}
:END:
** Properties
:PROPERTIES:
:ID: ${PROPERTIES}
:CREATED: ${STAMP}
:END:
*** author
:PROPERTIES:
:ID: ${AUTHOR}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:END:
`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  return withIndex(SOURCE, fn)
}

function names(ctx: Ctx, parentId: string): string[] {
  return getChildren(ctx, parentId).map(c => c.block.content)
}

function bindings(ctx: Ctx, tag: string): string[] {
  return (
    ctx.db
      .prepare(
        'SELECT b.content FROM tag_properties tp JOIN blocks b ON b.id = tp.property_id ' +
          'WHERE tp.tag = ? ORDER BY tp.position',
      )
      .pluck()
      .all(tag) as string[]
  )
}

function kindOf(ctx: Ctx, id: string): string | null {
  return ctx.db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(id) as string | null
}

/** A row typed on `parentId`, as the outliner makes one: empty, then named. */
function typeOn(ctx: Ctx, parentId: string, name: string, children: string[] = []) {
  const last = ctx.db.prepare('SELECT MAX(position) FROM placements WHERE parent_id = ?').pluck().get(parentId) as
    | string
    | null
  const row = createBlock(ctx, '', null, parentId, generateKeyBetween(last, null))
  updateBlock(ctx, row.block.id, name, null)
  let key: string | null = null
  for (const c of children) {
    key = generateKeyBetween(key, null)
    const child = createBlock(ctx, '', null, row.block.id, key)
    updateBlock(ctx, child.block.id, c, null)
  }
  return row
}

describe('+ Add property / + Add template content (C1)', () => {
  it('a tag the file gives no Fields takes them at load', () => {
    const text = withCtx(ctx => serializeWorkspace(ctx.db))
    expect(withoutPropertyDrawers(text)).toMatch(/\n\*\*\* recipe\n\*\*\*\* Fields\n\*\* /)
  })

  it('+ Add property adds a row in Fields; + Add template content makes Template on first use', () => {
    const [field, first, second] = withCtx((ctx) => {
      const field = addTagSlotRow(ctx, RECIPE, 'fields')
      updateBlock(ctx, field.row.block.id, 'servings', null)
      const a = addTagSlotRow(ctx, RECIPE, 'template')
      const b = addTagSlotRow(ctx, RECIPE, 'template')
      return [field, a, b] as const
    })
    expect(field.containerCreated).toBe(false)
    expect(first.containerCreated).toBe(true)
    expect(second.containerCreated).toBe(false)
    expect(second.containerId).toBe(first.containerId)
  })

  it('refuses a block that is not a tag', () => {
    withCtx((ctx) => {
      expect(() => addTagSlotRow(ctx, NOTE, 'fields')).toThrow(/Not a tag/)
    })
  })
})

describe('a row made on a tag (C2)', () => {
  // No row is typed on a tag (docs/plans/tag-page-config-only.md): one made
  // there goes into Template at once, empty or named, whatever its name.
  it('goes into Template at once, empty or named, "Fields" and "Template" too', () => {
    const [onTag, template, bound, kind] = withCtx((ctx) => {
      createBlock(ctx, '', null, RECIPE, 'a5')
      const fields = typeOn(ctx, RECIPE, 'Fields', ['servings'])
      typeOn(ctx, RECIPE, 'Template')
      return [
        names(ctx, RECIPE),
        names(ctx, present(getTagContainer(ctx, RECIPE, 'template'))),
        bindings(ctx, 'recipe'),
        kindOf(ctx, fields.block.id),
      ] as const
    })
    expect(onTag).toEqual(['Fields', 'Template'])
    expect(template).toEqual(['', 'Fields', 'Template'])
    expect(bound).toEqual([])
    expect(kind).toBeNull()
  })

  it('seeds the tagged blocks from Template', () => {
    withCtx((ctx) => {
      typeOn(ctx, RECIPE, 'Ingredients')
      expect(names(ctx, present(getTagContainer(ctx, RECIPE, 'template')))).toEqual(['Ingredients'])
      expect(names(ctx, PASTA)).toEqual(['Ingredients'])
    })
  })
})

describe('moves onto a tag', () => {
  it('a named row Tabbed under a tag goes into its Template, "Fields" and "Template" too', () => {
    withCtx((ctx) => {
      // Typed at tag level, beside the tags, then moved under `recipe`.
      for (const name of ['Fields', 'Template']) {
        const row = typeOn(ctx, TAGS, name)
        movePlacement(ctx, present(row.placement).id, RECIPE, 'a5')
      }
      // A row at tag level is a tag, so its name is stored lowercase.
      expect(names(ctx, present(getTagContainer(ctx, RECIPE, 'template')))).toEqual(['fields', 'template'])
      expect(names(ctx, present(getTagContainer(ctx, RECIPE, 'fields')))).toEqual([])
    })
  })

  it('a block dragged onto a tag goes into its Template', () => {
    withCtx((ctx) => {
      const pid = present(getChildren(ctx, LIBRARY).find(c => c.block.id === NOTE)).placement.id
      movePlacement(ctx, pid, RECIPE, 'a5')
      expect(names(ctx, present(getTagContainer(ctx, RECIPE, 'template')))).toEqual(['A note'])
    })
  })

  it('refuses Shift+Tab out of Template or Fields, a field or a row not named yet', () => {
    withCtx((ctx) => {
      const swept = present(getChildren(ctx, TEMPLATE)[0]).placement.id
      expect(() => movePlacement(ctx, swept, BOOK, 'zz')).toThrow(/stay in its Fields or Template/)
      const field = present(getChildren(ctx, FIELDS)[0]).placement.id
      expect(() => movePlacement(ctx, field, BOOK, 'zz')).toThrow(/stay in its Fields or Template/)
      const unnamed = addTagSlotRow(ctx, BOOK, 'fields').row.placement.id
      expect(() => movePlacement(ctx, unnamed, BOOK, 'zz')).toThrow(/stay in its Fields or Template/)
    })
  })

  // A tag can hold a second Template: a restore brings one back beside the
  // one made meanwhile, and a file edited outside Aleph or two computers
  // each making one leave the same. The window rings at Shift+Tab on a row
  // of either; the move refused it only from the first, and the row went
  // into the first Template (backlog #155, the configuration walk at 0xc10c).
  it('refuses Shift+Tab out of a second Template too, writing nothing', () => {
    const second = 'cc000000-0000-4000-a000-000000000004'
    const row = 'cc000000-0000-4000-a000-000000000005'
    const text = SOURCE.replace(
      '*** recipe\n',
      `**** Template\n:PROPERTIES:\n:ID: ${second}\n:CREATED: ${STAMP}\n:KIND: template\n:END:\n` +
        `***** Index\n:PROPERTIES:\n:ID: ${row}\n:CREATED: ${STAMP}\n:END:\n` +
        '*** recipe\n',
    )
    withIndex(text, (ctx) => {
      expect(kindOf(ctx, second)).toBe('template')
      const placementId = getChildren(ctx, second).find((c) => c.block.id === row)?.placement.id ?? ''
      expect(() => movePlacement(ctx, placementId, BOOK, 'zz')).toThrow(/stay in its Fields or Template/)
      expect(names(ctx, second)).toEqual(['Index'])
      expect(names(ctx, TEMPLATE)).toEqual(['Fields'])
    })
  })
})

describe('a Template restored beside the live one', () => {
  // Deleted, then content added to the tag, which made a new Template, then
  // restored: the tag held two, and only the first fed its blocks. It joins
  // the live one (backlog #155, your answer of 2026-12-07).
  it('joins it: its rows move in after the live rows, and it goes', () => {
    withCtx((ctx) => {
      const first = addTagSlotRow(ctx, RECIPE, 'template')
      updateBlock(ctx, first.row.block.id, 'Ingredients', null)
      trashBlock(ctx, first.containerId)
      const second = addTagSlotRow(ctx, RECIPE, 'template')
      updateBlock(ctx, second.row.block.id, 'Steps', null)
      expect(second.containerId).not.toBe(first.containerId)

      expect(restoreBlock(ctx, first.containerId)).toEqual({ joinedInto: second.containerId })
      expect(kindOf(ctx, first.containerId)).toBeUndefined()
      expect(getTagContainer(ctx, RECIPE, 'template')).toBe(second.containerId)
      expect(names(ctx, second.containerId)).toEqual(['Steps', 'Ingredients'])
      // Each row reaches the tagged block once: its copy back from the trash, and the other's.
      expect(names(ctx, PASTA).sort()).toEqual(['Ingredients', 'Steps'])
    })
  })
})

describe('tag names (C4)', () => {
  it('a tag row cannot take another tag’s name', () => {
    withCtx((ctx) => {
      expect(() => updateBlock(ctx, RECIPE, 'book', null)).toThrow(/Tag "book" already exists/)
    })
  })

  it('a rename moves carriers, template copies and the tag row itself', () => {
    withCtx((ctx) => {
      addTag(ctx, NOTE, 'book')
      // Undo's direction: the row still carries the old name.
      renameTag(ctx, 'book', 'novel')
      expect(names(ctx, TAGS)).toContain('novel')
      const tags = ctx.db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(NOTE)
      expect(tags).toEqual(['novel'])
      const marks = ctx.db
        .prepare("SELECT COUNT(*) FROM blocks WHERE template_tag = 'book'")
        .pluck()
        .get()
      expect(marks).toBe(0)
    })
  })
})

describe('the file is stable', () => {
  it('is byte-stable after authoring through every path', () => {
    const [once, twice] = withCtx((ctx) => {
      addTagSlotRow(ctx, RECIPE, 'template')
      typeOn(ctx, RECIPE, 'Fields', ['servings'])
      const first = serializeWorkspace(ctx.db)
      loadWorkspace(ctx.db, first)
      return [first, serializeWorkspace(ctx.db)] as const
    })
    expect(twice).toBe(once)
  })
})
