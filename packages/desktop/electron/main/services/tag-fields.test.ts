// A block's fields are read from its tags (P3,
// docs/plans/p3-tag-changes-without-a-row-per-block.md): a row is stored
// only for a value, a tag field × took off one block is a hidden mark the
// file records, and a tag's Template reaches its blocks in bulk.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { generateKeyBetween, hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { markIndexDirty } from '../org-file-state.js'
import { openWorkspaceIndex, type LaunchPath } from '../open-workspace.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderFolder, renderWorkspace, serializeWorkspace } from '../org-sync/sync.js'
import { saveFolder, writeFolderText } from '../org-sync/test-support.js'
import {
  addTag,
  removeTag,
} from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addTagProperty, getTagSchema, removeSchemaProperty, removeTagProperty, reorderTagProperties } from './tag-schema.js'
import { syncTagTemplate } from './tag-blocks.js'
import { addPropertyValue, getBlockProperties, removePropertyValue, showBlockField } from './block-properties.js'
import { hideBlockField, unhideBlockField } from './value-removal.js'
import { createPropertyDefinition, deletePropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import { restoreBlock, trashBlock } from './trash.js'
import { deleteForGood } from './trash-view.js'
import { loadFiles } from '../org-sync/load-files.js'
import { renderTrash } from '../org-sync/trash-render.js'
import type { Ctx } from './context.js'
import { fieldRowId } from './tag-fields.js'
import { setTagExtends } from './tag-extends.js'
import { writtenLabel } from './labels.js'
import { writtenValues } from '../../../test-support/org-text.js'

const STAMP = '[2026-10-05 Mon 12:00]'
const HOME = '00000000-0000-0000-0000-000000000008'
const BOOK_TAG = 'fa000000-0000-4000-a000-000000000001'
const MEDIA_TAG = 'fa000000-0000-4000-a000-000000000002'
const AUTHOR = 'fb000000-0000-4000-a000-000000000001'
const RATING = 'fb000000-0000-4000-a000-000000000002'
const YEAR = 'fb000000-0000-4000-a000-000000000003'
const DUNE = 'fd000000-0000-4000-a000-000000000001'
const EMMA = 'fd000000-0000-4000-a000-000000000002'
const NOTE = 'fd000000-0000-4000-a000-000000000003'
const TEMPLATE = 'fe000000-0000-4000-a000-000000000003'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// Two books, one with a note under it and a rating; #book binds author and
// rating and has an empty Template; #media binds year.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME) +
  h(3, 'Dune  :book:', DUNE, ':rating: 5\n') +
  h(4, 'My note', NOTE) +
  h(3, 'Emma  :book:', EMMA) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'book', BOOK_TAG) +
  h(4, 'Fields', 'fe000000-0000-4000-a000-000000000001', ':KIND: fields\n') +
  `***** [[ref:${AUTHOR}][author]]\n` +
  `***** [[ref:${RATING}][rating]]\n` +
  h(4, 'Template', TEMPLATE, ':KIND: template\n') +
  h(3, 'media', MEDIA_TAG) +
  h(4, 'Fields', 'fe000000-0000-4000-a000-000000000002', ':KIND: fields\n') +
  `***** [[ref:${YEAR}][year]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'author', AUTHOR, ':TYPE: free\n:MULTI: false\n') +
  h(3, 'rating', RATING, ':TYPE: free\n:MULTI: false\n') +
  h(3, 'year', YEAR, ':TYPE: free\n:MULTI: false\n')

function withCtx<T>(fn: (ctx: Ctx) => T, source = SOURCE): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-tag-fields-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, source)
    return fn({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `act` in a session, the file written as the flusher writes it, then the
 * next open, which keeps the index; `check` reads that one.
 */
function nextOpen<T>(act: (ctx: Ctx) => void, check: (ctx: Ctx, path: LaunchPath) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-tag-fields-open-'))
  const folder = join(root, 'w')
  // The trash file reaches the load, as the app's open passes it: a field in the trash is named by its id (#1376).
  const opts = { load: (db: Database, content: string, trash: string) => { loadWorkspace(db, content, { trash }) }, loadVersion: 'b', zone: hostTimeZone() }
  const open = () => {
    const opened = openWorkspaceIndex(join(root, 'index'), folder, opts)
    if (!opened.ok) throw opened.error
    return opened
  }
  try {
    writeFolderText(folder, SOURCE)
    const first = open().db
    act({ db: first, requestOrgSync: () => { markIndexDirty(first) } })
    saveFolder(first, folder, join(root, 'index'), renderFolder(first))
    first.close()
    const again = open()
    try {
      return check({ db: again.db, requestOrgSync: () => {} }, again.path)
    } finally {
      again.db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** Each field a block reads: definition, source and values, hidden ones marked. */
function fields(ctx: Ctx, blockId: string): string[] {
  const name = new Map([[AUTHOR, 'author'], [RATING, 'rating'], [YEAR, 'year']])
  return getBlockProperties(ctx, blockId).map(p => {
    // Each label as shown: one that follows its node is stored empty (EA15b part 2).
    const values = p.values.map(v => writtenLabel(ctx.db, v.id) ?? v.value).join(',')
    return `${name.get(p.propertyId ?? '') ?? p.key} ${p.source}${p.hidden === true ? ' hidden' : ''}${values !== '' ? ` = ${values}` : ''}`
  })
}

const field = (ctx: Ctx, blockId: string, propertyId: string) =>
  present(getBlockProperties(ctx, blockId).find(p => p.propertyId === propertyId))

const storedRows = (ctx: Ctx) =>
  ctx.db.prepare('SELECT block_id, property_id FROM block_properties ORDER BY 1, 2').all()

describe('a block reads its fields from its tags', () => {
  it('with no row stored for an empty one', () => {
    withCtx((ctx) => {
      expect(fields(ctx, EMMA)).toEqual(['author tag', 'rating tag'])
      expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating tag = 5'])
      expect(storedRows(ctx)).toEqual([{ block_id: DUNE, property_id: RATING }])
    })
  })

  it('so binding, unbinding and Extends write no row', () => {
    withCtx((ctx) => {
      const before = storedRows(ctx)
      addTagProperty(ctx, 'book', YEAR)
      expect(fields(ctx, EMMA)).toEqual(['author tag', 'rating tag', 'year tag'])
      removeTagProperty(ctx, 'book', YEAR)
      expect(fields(ctx, EMMA)).toEqual(['author tag', 'rating tag'])
      setTagExtends(ctx, BOOK_TAG, ['media'])
      // Inherited fields first.
      expect(fields(ctx, EMMA)).toEqual(['year tag', 'author tag', 'rating tag'])
      expect(storedRows(ctx)).toEqual(before)
    })
  })

  it('and the first value stores the row under the id the read gave out', () => {
    withCtx((ctx) => {
      const author = field(ctx, EMMA, AUTHOR)
      expect(author.id).toBe(fieldRowId(EMMA, AUTHOR))
      addPropertyValue(ctx, author, 'Jane Austen', null)
      expect(field(ctx, EMMA, AUTHOR)).toMatchObject({ id: author.id, source: 'tag' })
      expect(fields(ctx, EMMA)).toEqual(['author tag = Jane Austen', 'rating tag'])
      expect(writtenValues(serializeWorkspace(ctx.db), EMMA).map(v => [v.definition, v.title])).toEqual([[AUTHOR, 'Jane Austen']])
    })
  })

  it('an emptied row stays for the session and is gone at the next open', () => {
    nextOpen(
      (ctx) => {
        const rating = field(ctx, DUNE, RATING)
        removePropertyValue(ctx, present(rating.values[0]).id)
        expect(storedRows(ctx)).toEqual([{ block_id: DUNE, property_id: RATING }])
      },
      (ctx, path) => {
        expect(path).toBe('kept')
        expect(storedRows(ctx)).toEqual([])
        expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating tag'])
      },
    )
  })

  it('a field unbound with a value reads "no longer in tag schema", then ad hoc after the next open', () => {
    nextOpen(
      (ctx) => {
        removeTagProperty(ctx, 'book', RATING)
        expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating trashed = 5'])
        expect(fields(ctx, EMMA)).toEqual(['author tag'])
      },
      (ctx) => { expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating adhoc = 5']) },
    )
  })

  it('in the order of the tag\'s Fields, on every block', () => {
    withCtx((ctx) => {
      reorderTagProperties(ctx, 'book', [RATING, AUTHOR])
      expect(fields(ctx, DUNE)).toEqual(['rating tag = 5', 'author tag'])
      expect(fields(ctx, EMMA)).toEqual(['rating tag', 'author tag'])
    })
  })
})

// `get_tag_schema` and `remove_schema_property`, the IPC read and the write
// by a field's name, held before services/blocks.ts was split
// (docs/plans/split-blocks.md, Gaps to fill first).
describe('a field taken off a tag\'s schema by its name', () => {
  it('leaves the schema without it, and its holders\' values as the remove leaves them', () => {
    withCtx((ctx) => {
      const schema = () => getTagSchema(ctx, 'book').map(p => p.propertyId)
      const yearLines = () => serializeWorkspace(ctx.db).split(`[[ref:${YEAR}][year]]`).length - 1
      expect(schema()).toEqual([AUTHOR, RATING])
      expect(yearLines()).toBe(1)

      addTagProperty(ctx, 'book', YEAR)
      expect(schema()).toEqual([AUTHOR, RATING, YEAR])
      expect(yearLines()).toBe(2)
      addPropertyValue(ctx, field(ctx, EMMA, YEAR), '1815', null)

      expect(removeSchemaProperty(ctx, 'book', 'year').map(p => p.propertyId)).toEqual([AUTHOR, RATING])
      expect(schema()).toEqual([AUTHOR, RATING])
      // #book's Fields lose the binding; #media's stays.
      expect(yearLines()).toBe(1)
      expect(fields(ctx, EMMA)).toEqual(['author tag', 'rating tag', 'year trashed = 1815'])
      expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating tag = 5'])

      // A name no definition holds leaves the schema as it is.
      expect(removeSchemaProperty(ctx, 'book', 'colour').map(p => p.propertyId)).toEqual([AUTHOR, RATING])
    })
  })
})

describe('× hides a tag field on one block', () => {
  it('takes its values, keeps it in the tray, and "+ field" shows it again', () => {
    withCtx((ctx) => {
      addPropertyValue(ctx, field(ctx, DUNE, AUTHOR), 'Frank Herbert', null)
      hideBlockField(ctx, DUNE, AUTHOR)
      expect(fields(ctx, DUNE)).toEqual(['rating tag = 5', 'author tag hidden'])
      expect(fields(ctx, EMMA)).toEqual(['author tag', 'rating tag'])
      expect(storedRows(ctx)).toEqual([{ block_id: DUNE, property_id: RATING }])
      const written = serializeWorkspace(ctx.db)
      // Hiding it took values off the node, which stamps its edited time.
      expect(written.replace(/^:UPDATED: .*\n/gm, '')).toContain(`:ID: ${DUNE}\n:CREATED: ${STAMP}\n:HIDDEN: author\n:END:\n`)
      expect(writtenValues(written, DUNE).map(v => v.definition)).toEqual([RATING])
      showBlockField(ctx, DUNE, AUTHOR)
      expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating tag = 5'])
      expect(serializeWorkspace(ctx.db)).not.toContain(':HIDDEN:')
    })
  })

  it('undo puts the field back as it was, values and all, and redo takes it off again', () => {
    withCtx((ctx) => {
      addPropertyValue(ctx, field(ctx, DUNE, AUTHOR), 'Frank Herbert', null)
      const before = serializeWorkspace(ctx.db)
      const receipt = hideBlockField(ctx, DUNE, AUTHOR)
      expect(receipt.hidden).toBe(true)
      // Each value with its node, whose text the label follows (empty): the undo puts both back.
      const text = (id: unknown) => ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)
      expect(receipt.values.map(v => [v['value'], text(v['ref_block_id'])])).toEqual([['', 'Frank Herbert']])
      unhideBlockField(ctx, receipt)
      expect(serializeWorkspace(ctx.db)).toBe(before)
      expect(ctx.db.prepare('SELECT COUNT(*) FROM block_hidden_fields').pluck().get()).toBe(0)
      hideBlockField(ctx, DUNE, AUTHOR)
      expect(fields(ctx, DUNE)).toEqual(['rating tag = 5', 'author tag hidden'])
    })
  })

  it('stays hidden through a load of the written file', () => {
    const text = withCtx((ctx) => {
      hideBlockField(ctx, DUNE, AUTHOR)
      return serializeWorkspace(ctx.db)
    })
    withCtx((ctx) => {
      expect(fields(ctx, DUNE)).toEqual(['rating tag = 5', 'author tag hidden'])
      expect(serializeWorkspace(ctx.db)).toBe(text)
    }, text)
  })

  it('moves with a rename and with a slug collision', () => {
    withCtx((ctx) => {
      hideBlockField(ctx, DUNE, AUTHOR)
      updatePropertyDefinition(ctx, AUTHOR, { name: 'writer' })
      expect(serializeWorkspace(ctx.db)).toContain(':HIDDEN: writer\n')
      updatePropertyDefinition(ctx, YEAR, { name: 'Writer' })
      const text = serializeWorkspace(ctx.db)
      // Two names that slug alike: each key carries as much of its id as
      // tells it from the other's, here all of it.
      expect(text).toContain(`:HIDDEN: writer@${AUTHOR}\n`)
      withCtx((reloaded) => {
        // The helper names fields by id: the key found the right definition.
        expect(fields(reloaded, DUNE)).toEqual(['rating tag = 5', 'author tag hidden'])
      }, text)
    })
  })

  it('stays hidden when the tag comes off and goes back on', () => {
    withCtx((ctx) => {
      hideBlockField(ctx, DUNE, AUTHOR)
      removeTag(ctx, DUNE, 'book')
      expect(fields(ctx, DUNE)).toEqual(['rating trashed = 5'])
      expect(serializeWorkspace(ctx.db)).toContain(':HIDDEN: author\n')
      addTag(ctx, DUNE, 'book')
      expect(fields(ctx, DUNE)).toEqual(['rating tag = 5', 'author tag hidden'])
    })
  })

  it('a field no tag binds just goes', () => {
    withCtx((ctx) => {
      removeTagProperty(ctx, 'book', RATING)
      hideBlockField(ctx, DUNE, RATING)
      expect(fields(ctx, DUNE)).toEqual(['author tag'])
      expect(ctx.db.prepare('SELECT COUNT(*) FROM block_hidden_fields').pluck().get()).toBe(0)
    })
  })

  it('a value written to it shows it again', () => {
    withCtx((ctx) => {
      const author = field(ctx, DUNE, AUTHOR)
      hideBlockField(ctx, DUNE, AUTHOR)
      addPropertyValue(ctx, author, 'Frank Herbert', null)
      expect(fields(ctx, DUNE)).toEqual(['author tag = Frank Herbert', 'rating tag = 5'])
      expect(serializeWorkspace(ctx.db)).not.toContain(':HIDDEN:')
    })
  })

  it('a mark on a definition in the trash stays at the next open', () => {
    // The file names the field in the trash by its id, and a load reads it back (backlog #1376).
    nextOpen(
      (ctx) => {
        hideBlockField(ctx, DUNE, AUTHOR)
        deletePropertyDefinition(ctx, AUTHOR)
        expect(serializeWorkspace(ctx.db)).toContain(`:HIDDEN: prop@${AUTHOR}\n`)
      },
      (ctx) => { expect(ctx.db.prepare('SELECT block_id, property_id FROM block_hidden_fields').raw().all()).toEqual([[DUNE, AUTHOR]]) },
    )
  })
})

// A field in the Trash kept its name on the rows that held it: a new field of that name was refused on them, and a
// rename onto the name failed with SQLite's own error (backlog #1374). A row is one per definition now, and a node's
// names count its live fields only.
describe('a field in the Trash leaves its name free on its rows', () => {
  /** The node's field rows, `[key, definition]`, in a fixed order. */
  const rowsOf = (ctx: Ctx, blockId: string) =>
    (ctx.db.prepare('SELECT key, property_id FROM block_properties WHERE block_id = ?').raw().all(blockId) as Array<[string, string | null]>)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const sorted = (rows: Array<[string, string | null]>) => rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const venueOn = (ctx: Ctx, blockId: string, value: string): string => {
    const id = createPropertyDefinition(ctx, 'Venue', 'free', false).id
    addPropertyValue(ctx, { id: fieldRowId(blockId, id), blockId, propertyId: id }, value, null)
    return id
  }
  const valuesOf = (ctx: Ctx, blockId: string, propertyId: string) =>
    present(getBlockProperties(ctx, blockId).find(p => p.propertyId === propertyId)).values.map(v => writtenLabel(ctx.db, v.id) ?? v.value)

  it('a new field of its name takes a value on a row that held it, and a load of the files reads both', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-trashed-field-name-'))
    try {
      withCtx((ctx) => {
        const first = venueOn(ctx, DUNE, 'Cinema Nova')
        trashBlock(ctx, first)
        const second = venueOn(ctx, DUNE, 'Teatro Sul')
        expect(rowsOf(ctx, DUNE)).toEqual(sorted([['Venue', first], ['rating', RATING], ['Venue', second]]))
        expect(fields(ctx, DUNE)).toEqual(['author tag', 'rating tag = 5', 'Venue adhoc = Teatro Sul'])
        const { text, written } = renderWorkspace(ctx.db)
        const loaded = openDatabase(join(root, 'loaded'))
        try {
          loadFiles(loaded, text, { zone: hostTimeZone(), trash: renderTrash(ctx.db, written).text, now: Date.now() })
          expect(rowsOf({ db: loaded, requestOrgSync: () => {} }, DUNE)).toEqual(rowsOf(ctx, DUNE))
          restoreBlock({ db: loaded, requestOrgSync: () => {} }, first)
          expect(valuesOf({ db: loaded, requestOrgSync: () => {} }, DUNE, first)).toEqual(['Cinema Nova'])
        } finally {
          loaded.close()
        }
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a field renamed onto its name, by its settings or its row, keeps its values', () => {
    withCtx((ctx) => {
      addPropertyValue(ctx, field(ctx, DUNE, AUTHOR), 'Frank Herbert', null)
      trashBlock(ctx, venueOn(ctx, DUNE, 'Cinema Nova'))
      updatePropertyDefinition(ctx, AUTHOR, { name: 'Venue' })
      expect(valuesOf(ctx, DUNE, AUTHOR)).toEqual(['Frank Herbert'])
      updateBlock(ctx, AUTHOR, 'author', null)
      updateBlock(ctx, AUTHOR, 'Venue', null)
      expect(field(ctx, DUNE, AUTHOR).key).toBe('Venue')
    })
  })

  it('a rename onto the name of a loose field one of its nodes holds is refused, by its settings and by its row', () => {
    const loose = SOURCE.replace(':rating: 5\n', ':rating: 5\n:Venue: Cinema Nova\n')
    withCtx((ctx) => {
      addPropertyValue(ctx, field(ctx, DUNE, AUTHOR), 'Frank Herbert', null)
      const words = 'Can’t rename this property to “Venue”. A node that holds it has another property called “Venue”.'
      expect(() => updatePropertyDefinition(ctx, AUTHOR, { name: 'Venue' })).toThrow(words)
      expect(() => updateBlock(ctx, AUTHOR, 'Venue', null)).toThrow(words)
      expect(ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(AUTHOR)).toBe('author')
      expect(fields(ctx, DUNE)).toEqual(['author tag = Frank Herbert', 'rating tag = 5', 'Venue adhoc = Cinema Nova'])
    }, loose)
  })

  it('deleted for good, it joins the live field of its name on a node holding both, its values after the live one’s', () => {
    withCtx((ctx) => {
      const first = venueOn(ctx, DUNE, 'Cinema Nova')
      trashBlock(ctx, first)
      const third = venueOn(ctx, EMMA, 'Odeon')
      trashBlock(ctx, third)
      const second = venueOn(ctx, DUNE, 'Teatro Sul')
      deleteForGood(ctx, [first, third])
      expect(rowsOf(ctx, DUNE)).toEqual(sorted([['rating', RATING], ['Venue', second]]))
      expect(valuesOf(ctx, DUNE, second)).toEqual(['Teatro Sul', 'Cinema Nova'])
      // A node holding no live field of its name keeps it as a field of its own.
      expect(rowsOf(ctx, EMMA)).toEqual([['Venue', null]])
    })
  })
})

describe('a Template row reaches every tagged block', () => {
  const children = (ctx: Ctx, parentId: string) =>
    ctx.db
      .prepare(
        'SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id ' +
          'WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position, p.rowid',
      )
      .pluck()
      .all(parentId) as string[]
  const copyOf = (ctx: Ctx, parentId: string, sourceId: string) =>
    ctx.db
      .prepare('SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.template_source_id = ?')
      .pluck()
      .get(parentId, sourceId) as string

  it('first among a block\'s rows, and in the Template\'s order after that', () => {
    withCtx((ctx) => {
      const agenda = createBlock(ctx, 'Agenda', null, TEMPLATE, 'a0')
      expect(children(ctx, DUNE)).toEqual(['Agenda', 'My note'])
      expect(children(ctx, EMMA)).toEqual(['Agenda'])
      createBlock(ctx, 'Minutes', null, TEMPLATE, generateKeyBetween('a0', null))
      expect(children(ctx, DUNE)).toEqual(['Agenda', 'Minutes', 'My note'])
      createBlock(ctx, 'Intro', null, TEMPLATE, generateKeyBetween(null, 'a0'))
      expect(children(ctx, DUNE)).toEqual(['Intro', 'Agenda', 'Minutes', 'My note'])
      // A row under a Template row reaches the copies of it.
      createBlock(ctx, 'Item', null, agenda.block.id, 'a0')
      expect(children(ctx, copyOf(ctx, EMMA, agenda.block.id))).toEqual(['Item'])
      const marks = ctx.db.prepare("SELECT DISTINCT template_tag FROM blocks WHERE template_source_id IS NOT NULL").pluck().all()
      expect(marks).toEqual(['book'])
    })
  })

  it('a copy left empty takes its row\'s text, and nothing is copied twice', () => {
    withCtx((ctx) => {
      const agenda = createBlock(ctx, 'Agenda', null, TEMPLATE, 'a0')
      const copy = copyOf(ctx, DUNE, agenda.block.id)
      ctx.db.prepare("UPDATE blocks SET content = '' WHERE id = ?").run(copy)
      syncTagTemplate(ctx, 'book', Date.now())
      expect(children(ctx, DUNE)).toEqual(['Agenda', 'My note'])
    })
  })

  it('the new rows are in the full-text index', () => {
    withCtx((ctx) => {
      createBlock(ctx, 'Quarterly agenda', null, TEMPLATE, 'a0')
      const found = (table: string) =>
        ctx.db.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${table} MATCH 'quarterly'`).pluck().get()
      // The Template row and its two copies.
      expect(found('search_words')).toBe(3)
      // And the index keeps step after: an edit to a copy is found.
      updateBlock(ctx, copyOf(ctx, EMMA, ctx.db.prepare("SELECT id FROM blocks WHERE content = 'Quarterly agenda' AND template_source_id IS NULL").pluck().get() as string), 'Yearly agenda', null)
      expect(found('search_words')).toBe(2)
    })
  })
})
