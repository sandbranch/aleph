// The Library files itself (O7, docs/plans/o7-home-and-library.md).
//
// Each row of the filing table, each trigger that re-runs it, the guards
// that keep the user's writes out of the Library, what a delete decides,
// deleting a Library row (and its undo), and the load pass on a file written
// before O7.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { getBlock } from './block-reads.js'
import { addTag, removeTag } from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import { createLinkTarget } from './mention-links.js'
import { FAVORITES_BLOCK_ID, generateKeyBetween, present } from '@aleph/shared'
import type { Ctx } from './context.js'
import { deleteRendering, deleteRenderings } from './delete-rendering.js'
import { dissolveLibraryNode, libraryNodeUsage, undissolveLibraryNode } from './library-dissolve.js'
import {
  creationKey,
  libraryOrphans,
  libraryOrphansAmong,
  reconcileFilingInOrder,
  reconcileFilingInOrderSteps,
  refileInLibrary,
  refileInLibrarySteps,
  sortLibrary,
} from './library-filing.js'
import { createPlacement, movePlacement, removePlacement } from './placement-edits.js'
import { pinBlock, unpinBlock } from './favorites.js'
import { getChildren } from './child-rows.js'
import { restoreBlock, restoreBlocks, trashBlock, trashBlocks } from './trash.js'
import { withoutPropertyDrawers } from '../org-sync/test-support.js'

const STAMP = '[2026-09-26 Sat 09:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const HOME = '00000000-0000-0000-0000-000000000008'
const PROPERTIES = '00000000-0000-0000-0000-000000000005'
const PERSON = 'ee000000-0000-4000-a000-000000000001'
const LONELY = 'ee000000-0000-4000-a000-000000000002'
const LINKED = 'ee000000-0000-4000-a000-000000000003'
const VALUE = 'ee000000-0000-4000-a000-000000000004'
const STALE = 'ee000000-0000-4000-a000-000000000005'
const STATUS = 'ee000000-0000-4000-a000-000000000006'
const TASK = 'ee000000-0000-4000-a000-000000000007'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// Home holds the user's rows. The Library holds a tagged node, an orphan, a
// link target, a node used as a property value, and — written before O7 —
// an untagged node with one place outside it.
const SOURCE = `* Root
${drawer(ROOT)}** Home
${drawer(HOME)}*** Alpha
*** Beta
*** Holder
**** Mentions [[id:${LINKED}][Linked]]
*** [[id:${STALE}][Stale]]
*** Task
${drawer(TASK, `:status: [[id:${VALUE}][Value]]\n`)}** Library
${drawer(LIBRARY)}*** Person  :person:
${drawer(PERSON)}*** Lonely
${drawer(LONELY)}*** Linked
${drawer(LINKED)}*** Value
${drawer(VALUE)}*** Stale
${drawer(STALE)}**** stale child
** Properties
${drawer(PROPERTIES)}*** status
${drawer(STATUS, ':TYPE: free\n:MULTI: false\n')}`

function withCtx<T>(fn: (ctx: Ctx) => T, source = SOURCE): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-library-filing-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, source)
      return fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const idOf = (ctx: Ctx, content: string) =>
  ctx.db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().get(content) as string

const inLibrary = (ctx: Ctx, blockId: string) =>
  (ctx.db
    .prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?')
    .pluck()
    .get(blockId, LIBRARY) as number) > 0

const placementUnder = (ctx: Ctx, blockId: string, parentId: string) =>
  ctx.db
    .prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?')
    .pluck()
    .get(blockId, parentId) as string

const isTrashed = (ctx: Ctx, blockId: string) =>
  (ctx.db.prepare('SELECT COUNT(*) FROM trash WHERE block_id = ?').pluck().get(blockId) as number) > 0

const libraryContents = (ctx: Ctx) => getChildren(ctx, LIBRARY).map(c => c.block.content)

describe('the load pass on a file written before O7', () => {
  it('drops the entry of an untagged node with one place outside, and keeps the rest', () => {
    withCtx(ctx => {
      expect(inLibrary(ctx, STALE)).toBe(false)
      // The node lives on in Home, children and all.
      expect(getChildren(ctx, HOME).map(c => c.block.id)).toContain(STALE)
      expect(getChildren(ctx, STALE).map(c => c.block.content)).toEqual(['stale child'])
      expect(libraryContents(ctx)).toEqual(['Person', 'Lonely', 'Linked', 'Value'])
    })
  })

  it('writes the node where it lives once its entry is gone', () => {
    const text = withCtx(ctx => serializeWorkspace(ctx.db))
    // One place: written there in full, and no link line anywhere.
    expect(withoutPropertyDrawers(text)).toContain('*** Stale\n**** stale child\n*** Task')
    expect(text).not.toContain('[[id:' + STALE)
  })
})

describe('orphans', () => {
  it('are the Library nodes, tagged or not, with no place outside and nothing naming them', () => {
    withCtx(ctx => {
      expect([...libraryOrphans(ctx.db)].sort()).toEqual([PERSON, LONELY].sort())
      const flags = getChildren(ctx, LIBRARY).map(c => [c.block.content, c.orphan === true])
      expect(flags).toEqual([
        ['Person', true],
        ['Lonely', true],
        ['Linked', false],
        ['Value', false],
      ])
    })
  })

  it('a link target becomes one when its last mention goes, and stops being one when a mention comes back', () => {
    withCtx(ctx => {
      const mention = idOf(ctx, `Mentions [[id:${LINKED}][Linked]]`)
      updateBlock(ctx, mention, 'Mentions nothing', null)
      expect(libraryOrphans(ctx.db).has(LINKED)).toBe(true)
      updateBlock(ctx, mention, `Mentions [[id:${LINKED}][Linked]]`, null)
      expect(libraryOrphans(ctx.db).has(LINKED)).toBe(false)
    })
  })

  it('a property value keeps a node from being one, and a tag does not', () => {
    withCtx(ctx => {
      expect(libraryOrphans(ctx.db).has(PERSON)).toBe(true)
      removeTag(ctx, PERSON, 'person')
      expect(inLibrary(ctx, PERSON)).toBe(true)
      expect(libraryOrphans(ctx.db).has(PERSON)).toBe(true)
      expect(libraryOrphans(ctx.db).has(VALUE)).toBe(false)
    })
  })

  it('a tagged node a mention names is no orphan, and becomes one when the mention goes', () => {
    withCtx(ctx => {
      const mention = idOf(ctx, `Mentions [[id:${LINKED}][Linked]]`)
      updateBlock(ctx, mention, `Mentions [[id:${PERSON}][Person]]`, null)
      expect(libraryOrphans(ctx.db).has(PERSON)).toBe(false)
      expect(libraryOrphansAmong(ctx.db, [PERSON, LINKED])).toEqual(new Set([LINKED]))
      updateBlock(ctx, mention, 'Mentions nothing', null)
      expect(libraryOrphans(ctx.db).has(PERSON)).toBe(true)
    })
  })
})

describe('the filing table', () => {
  it('a second place files a node; down to one place, the entry goes', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      expect(inLibrary(ctx, alpha)).toBe(false)
      const second = createPlacement(ctx, alpha, idOf(ctx, 'Holder'), 'z0', { isReference: true })
      expect(inLibrary(ctx, alpha)).toBe(true)
      removePlacement(ctx, second.id)
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('a pin is a bookmark, never a place', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      pinBlock(ctx, alpha)
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('a row that is only a link to a node counts as one of its places', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      const beta = idOf(ctx, 'Beta')
      updateBlock(ctx, beta, `[[id:${alpha}][Alpha]]`, null)
      expect(inLibrary(ctx, alpha)).toBe(true)
      updateBlock(ctx, beta, 'Beta', null)
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('keeps the entry of a node whose one place is a row standing for it', () => {
    // Without its own placement it would have nowhere to be written.
    withCtx(ctx => {
      updateBlock(ctx, idOf(ctx, 'Beta'), `[[id:${LONELY}][Lonely]]`, null)
      expect(inLibrary(ctx, LONELY)).toBe(true)
    })
  })

  it('tagging files a node and untagging lets it go', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      addTag(ctx, alpha, 'person')
      expect(inLibrary(ctx, alpha)).toBe(true)
      removeTag(ctx, alpha, 'person')
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('a trashed parent takes its places with it, and restoring brings them back', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      const holder = idOf(ctx, 'Holder')
      createPlacement(ctx, alpha, holder, 'z0', { isReference: true })
      expect(inLibrary(ctx, alpha)).toBe(true)
      trashBlock(ctx, holder)
      expect(inLibrary(ctx, alpha)).toBe(false)
      restoreBlock(ctx, holder)
      expect(inLibrary(ctx, alpha)).toBe(true)
    })
  })

  it('a node made from an @-mention is filed as a link target', () => {
    withCtx(ctx => {
      const made = createLinkTarget(ctx, 'Brand new')
      expect(made.placement.parentId).toBe(LIBRARY)
      expect(libraryContents(ctx).at(-1)).toBe('Brand new')
    })
  })
})

describe('no manual writes to the Library', () => {
  it('refuses a new row, a new placement and a move into it', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      expect(() => createBlock(ctx, 'x', null, LIBRARY, 'z0')).toThrow(/Library files itself/)
      expect(() => createPlacement(ctx, alpha, LIBRARY, 'z0')).toThrow(/Library files itself/)
      expect(() => movePlacement(ctx, placementUnder(ctx, alpha, HOME), LIBRARY, 'z0')).toThrow(/Library files itself/)
    })
  })

  it('lets an orphan move out to Home, and undo put it back', () => {
    withCtx(ctx => {
      const pid = placementUnder(ctx, LONELY, LIBRARY)
      const libraryPos = ctx.db.prepare('SELECT position FROM placements WHERE id = ?').pluck().get(pid) as string
      movePlacement(ctx, pid, HOME, 'z9')
      expect(inLibrary(ctx, LONELY)).toBe(false)
      movePlacement(ctx, pid, LIBRARY, libraryPos, false, true)
      expect(libraryContents(ctx)).toEqual(['Person', 'Lonely', 'Linked', 'Value'])
    })
  })

  it('a tagged node moved out is filed again, and undo leaves one entry', () => {
    withCtx(ctx => {
      const pid = placementUnder(ctx, PERSON, LIBRARY)
      const libraryPos = ctx.db.prepare('SELECT position FROM placements WHERE id = ?').pluck().get(pid) as string
      movePlacement(ctx, pid, HOME, 'z9')
      expect(inLibrary(ctx, PERSON)).toBe(true)
      movePlacement(ctx, pid, LIBRARY, libraryPos, false, true)
      const entries = ctx.db
        .prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?')
        .pluck()
        .get(PERSON) as number
      expect(entries).toBe(1)
      expect(libraryContents(ctx)[0]).toBe('Person')
    })
  })
})

describe('deleteRendering', () => {
  it('detaches a rendering when another place remains', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      const second = createPlacement(ctx, alpha, idOf(ctx, 'Holder'), 'z0', { isReference: true })
      expect(deleteRendering(ctx, second.id)).toEqual({ kind: 'detached', isReference: true, unpinned: null })
      expect(isTrashed(ctx, alpha)).toBe(false)
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('takes a selection in one call: each row as its own Delete would, one already gone answering null', () => {
    withCtx(ctx => {
      const [alpha, beta, holder] = ['Alpha', 'Beta', 'Holder'].map(n => idOf(ctx, n)) as [string, string, string]
      const second = createPlacement(ctx, alpha, holder, 'z0', { isReference: true })
      // A placement gone since the window read it answers null.
      const ids = [second.id, placementUnder(ctx, beta, HOME), placementUnder(ctx, holder, HOME), 'gone-since']
      expect(deleteRenderings(ctx, ids)).toEqual([
        { kind: 'detached', isReference: true, unpinned: null },
        { kind: 'trashed' },
        { kind: 'trashed' },
        null,
      ])
      expect(isTrashed(ctx, alpha)).toBe(false)
      expect([beta, holder].map(id => isTrashed(ctx, id))).toEqual([true, true])
      // Undone and redone as one run each; a block not in the trash is skipped.
      restoreBlocks(ctx, [holder, beta, alpha])
      expect([beta, holder].map(id => isTrashed(ctx, id))).toEqual([false, false])
      trashBlocks(ctx, [beta, holder])
      expect([beta, holder].map(id => isTrashed(ctx, id))).toEqual([true, true])
    })
  })

  it("trashes a node at its last place", () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({ kind: 'trashed' })
      expect(isTrashed(ctx, alpha)).toBe(true)
    })
  })

  it('trashes a tagged node at its last place when nothing names it (2026-11-14)', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      addTag(ctx, alpha, 'person')
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({ kind: 'trashed' })
      expect(isTrashed(ctx, alpha)).toBe(true)
    })
  })

  it('keeps a tagged node something names, in the Library, and says what names it', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      addTag(ctx, alpha, 'person')
      updateBlock(ctx, idOf(ctx, 'Beta'), `Beta, see [[id:${alpha}][Alpha]]`, null)
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({
        kind: 'detached', isReference: false, unpinned: null, staysNamed: { values: 0, mentions: 1 },
      })
      expect(isTrashed(ctx, alpha)).toBe(false)
      expect(inLibrary(ctx, alpha)).toBe(true)
    })
  })

  it('keeps a node that other text mentions, filed as a link target', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      updateBlock(ctx, idOf(ctx, 'Beta'), `Beta, see [[id:${alpha}][Alpha]]`, null)
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({
        kind: 'detached', isReference: false, unpinned: null, staysNamed: { values: 0, mentions: 1 },
      })
      expect(isTrashed(ctx, alpha)).toBe(false)
      expect(inLibrary(ctx, alpha)).toBe(true)
      expect(libraryOrphans(ctx.db)).not.toContain(alpha)
    })
  })

  it('a mention from inside the node goes with it', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      createBlock(ctx, `back to [[id:${alpha}][Alpha]]`, null, alpha, 'a0')
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({ kind: 'trashed' })
      expect(isTrashed(ctx, alpha)).toBe(true)
    })
  })

  it('a node a property value uses keeps its children and note through the next launch', () => {
    const GAMMA = 'ee000000-0000-4000-a000-000000000008'
    const source = SOURCE.replace(
      '*** Task\n',
      `*** Gamma\n${drawer(GAMMA)}Gamma's note\n**** gamma child\n*** Task\n`,
    ).replace(`:status: [[id:${VALUE}][Value]]`, `:status: [[id:${GAMMA}][Gamma]]`)
    const text = withCtx(ctx => {
      expect(deleteRendering(ctx, placementUnder(ctx, GAMMA, HOME))).toEqual({
        kind: 'detached', isReference: false, unpinned: null, staysNamed: { values: 1, mentions: 0 },
      })
      expect(inLibrary(ctx, GAMMA)).toBe(true)
      return serializeWorkspace(ctx.db)
    }, source)
    withCtx(ctx => {
      expect(getBlock(ctx, GAMMA).note).toBe("Gamma's note")
      expect(getChildren(ctx, GAMMA).map(c => c.block.content)).toEqual(['gamma child'])
      expect(libraryOrphans(ctx.db).has(GAMMA)).toBe(false)
    }, text)
  })

  it('putting the place back takes the Library entry away again', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      updateBlock(ctx, idOf(ctx, 'Beta'), `Beta, see [[id:${alpha}][Alpha]]`, null)
      deleteRendering(ctx, placementUnder(ctx, alpha, HOME))
      createPlacement(ctx, alpha, HOME, 'a0', { isReference: false })
      expect(inLibrary(ctx, alpha)).toBe(false)
    })
  })

  it('trashes an emptied node even when mentioned', () => {
    withCtx(ctx => {
      const alpha = idOf(ctx, 'Alpha')
      updateBlock(ctx, idOf(ctx, 'Beta'), `Beta, see [[id:${alpha}][Alpha]]`, null)
      updateBlock(ctx, alpha, '', null)
      expect(deleteRendering(ctx, placementUnder(ctx, alpha, HOME))).toEqual({ kind: 'trashed' })
    })
  })

  // A clipping names its PDF by `:NOTER_DOCUMENT:`, which the PDF's row
  // lists as its Clippings: one that outlives the delete keeps the row in
  // the Library, as a mention from outside does (TASKS.md, 2026-10-18).
  describe('a PDF row its clippings name', () => {
    const PDF = 'ee000000-0000-4000-a000-000000000009'
    const UNDER = 'ee000000-0000-4000-a000-00000000000a'
    const ELSEWHERE = 'ee000000-0000-4000-a000-00000000000b'
    const clip = (id: string, passage: string) =>
      `${drawer(id, ':KIND: quote\n:NOTER_PAGE: 3\n:NOTER_DOCUMENT: assets/paper.pdf\n')}#+begin_quote\n${passage}\n#+end_quote\n`
    const withPdf = (elsewhere: string) =>
      SOURCE.replace(
        '*** Task\n',
        `*** [[file:assets/paper.pdf][paper.pdf]]\n${drawer(PDF, ':NOTER_DOCUMENT: assets/paper.pdf\n')}` +
          `**** \n${clip(UNDER, 'a passage under it')}${elsewhere}*** Task\n`,
      )

    it('files the row in the Library, its clippings under it, when a clipping lives on elsewhere', () => {
      withCtx(ctx => {
        expect(deleteRendering(ctx, placementUnder(ctx, PDF, HOME))).toEqual({ kind: 'detached', isReference: false, unpinned: null })
        expect(inLibrary(ctx, PDF)).toBe(true)
        expect(isTrashed(ctx, PDF)).toBe(false)
        expect(getChildren(ctx, PDF).map(c => c.block.id)).toEqual([UNDER])
        expect(libraryOrphans(ctx.db).has(PDF)).toBe(false)
      }, withPdf(`*** \n${clip(ELSEWHERE, 'a passage kept on Home')}`))
    })

    it('counts a tagged clipping filed in the Library, linked under the row', () => {
      const source = withPdf(`**** [[id:${ELSEWHERE}][a tagged passage]]\n`).replace(
        '** Properties\n',
        `*** :person:\n${clip(ELSEWHERE, 'a tagged passage')}** Properties\n`,
      )
      withCtx(ctx => {
        expect(inLibrary(ctx, ELSEWHERE)).toBe(true)
        expect(deleteRendering(ctx, placementUnder(ctx, PDF, HOME)).kind).toBe('detached')
        expect(inLibrary(ctx, PDF)).toBe(true)
      }, source)
    })

    it('trashes the row when its clippings are all under it', () => {
      withCtx(ctx => {
        expect(deleteRendering(ctx, placementUnder(ctx, PDF, HOME))).toEqual({ kind: 'trashed' })
        expect(isTrashed(ctx, PDF)).toBe(true)
      }, withPdf(''))
    })

    it('trashes the row once its PDF link is erased from its text', () => {
      withCtx(ctx => {
        updateBlock(ctx, PDF, '', null)
        expect(deleteRendering(ctx, placementUnder(ctx, PDF, HOME))).toEqual({ kind: 'trashed' })
      }, withPdf(`*** \n${clip(ELSEWHERE, 'a passage kept on Home')}`))
    })
  })

  // A pin is no place: taken off a row whose other place is under a deleted
  // row, it leaves the row in the Trash with that row, and a row under it
  // placed elsewhere too leaves the Library, as a load of the files reads
  // them; put back, as an undo puts it, both come back (backlog #1811).
  describe('a pin taken off a row under a deleted row', () => {
    const pinnedUnderDeleted = (ctx: Ctx) => {
      const alpha = idOf(ctx, 'Alpha')
      const kept = createBlock(ctx, 'A row its pin keeps', null, alpha, 'a0').block.id
      pinBlock(ctx, kept)
      const below = createBlock(ctx, 'A row under it', null, kept, 'a0').block.id
      createPlacement(ctx, below, idOf(ctx, 'Beta'), 'a0')
      expect(inLibrary(ctx, below)).toBe(true)
      trashBlock(ctx, alpha)
      expect(isTrashed(ctx, kept)).toBe(false)
      return { alpha, kept, below }
    }
    const heldUnder = (ctx: Ctx, blockId: string) => ctx.db.prepare('SELECT root_id FROM trash WHERE block_id = ?').pluck().get(blockId)

    it('leaves the row in the Trash with its deleted parent, and the row under it out of the Library', () => {
      withCtx(ctx => {
        const { alpha, kept, below } = pinnedUnderDeleted(ctx)
        const pin = ctx.db.prepare('SELECT id, position FROM placements WHERE block_id = ? AND parent_id = ?').get(kept, FAVORITES_BLOCK_ID) as {
          id: string
          position: string
        }
        expect(deleteRendering(ctx, pin.id)).toEqual({ kind: 'detached', isReference: false, unpinned: null })
        expect(heldUnder(ctx, kept)).toBe(alpha)
        expect(inLibrary(ctx, below)).toBe(false)
        expect(isTrashed(ctx, below)).toBe(false)
        // The undo puts the pin back under its id.
        createPlacement(ctx, kept, FAVORITES_BLOCK_ID, pin.position, { isReference: false, placementId: pin.id })
        expect(isTrashed(ctx, kept)).toBe(false)
        expect(inLibrary(ctx, below)).toBe(true)
      })
    })

    it('does the same when the row is unpinned', () => {
      withCtx(ctx => {
        const { alpha, kept, below } = pinnedUnderDeleted(ctx)
        unpinBlock(ctx, kept)
        expect(heldUnder(ctx, kept)).toBe(alpha)
        expect(inLibrary(ctx, below)).toBe(false)
      })
    })
  })

  it('refuses a Library row: that is a dissolve', () => {
    withCtx(ctx => {
      expect(() => deleteRendering(ctx, placementUnder(ctx, LONELY, LIBRARY))).toThrow(/dissolve/)
    })
  })
})

describe('deleting a Library row', () => {
  // Alpha, placed in Home and under Holder, with a child of its own and a
  // child it shares with Beta; mentioned once; used as a property value.
  function setUp(ctx: Ctx) {
    const alpha = idOf(ctx, 'Alpha')
    const holder = idOf(ctx, 'Holder')
    createPlacement(ctx, alpha, holder, 'z0', { isReference: true })
    const own = createBlock(ctx, 'own child', null, alpha, 'a0')
    const shared = createBlock(ctx, 'shared child', null, alpha, 'a1')
    createPlacement(ctx, shared.block.id, idOf(ctx, 'Beta'), 'a0')
    const mention = createBlock(ctx, `see [[id:${alpha}][Alpha]] here`, null, HOME, 'z5')
    ctx.db.prepare('UPDATE block_property_values SET ref_block_id = ? WHERE ref_block_id = ?').run(alpha, VALUE)
    return { alpha, holder, own: own.block.id, shared: shared.block.id, mention: mention.block.id }
  }

  it('counts what it touches', () => {
    withCtx(ctx => {
      const { alpha } = setUp(ctx)
      expect(libraryNodeUsage(ctx, alpha)).toEqual({ places: 2, mentions: 1, values: 1 })
    })
  })

  it('Delete everywhere: the node to the Trash with its own rows and its places, a shared row left, mentions and values as text', () => {
    withCtx(ctx => {
      const { alpha, holder, own, shared, mention } = setUp(ctx)
      // A row that stands for Alpha, with a row of its own under it.
      const stand = createBlock(ctx, `[[id:${alpha}][Alpha]]`, null, idOf(ctx, 'Beta'), 'z0')
      const local = createBlock(ctx, 'typed under the stand-in', null, stand.block.id, 'a0')
      const receipt = dissolveLibraryNode(ctx, alpha)
      expect(isTrashed(ctx, alpha)).toBe(true)
      // Gone from its pages, and every place it held kept with it in the
      // Trash, so its entry can show where it stood (2026-11-15).
      for (const parent of [HOME, holder]) expect(getChildren(ctx, parent).some(c => c.block.content === 'Alpha')).toBe(false)
      const places = ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(alpha) as string[]
      expect(places).toEqual(expect.arrayContaining([HOME, holder, LIBRARY]))
      // Its own row goes with it; the shared one stays where else it stands.
      expect(getChildren(ctx, idOf(ctx, 'Beta')).map(c => c.block.id)).toContain(shared)
      expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(own)).toBeDefined()
      // The stand-in goes to the Trash, its row with it.
      expect(receipt.standIns).toEqual([stand.block.id])
      expect(isTrashed(ctx, stand.block.id)).toBe(true)
      expect(getChildren(ctx, idOf(ctx, 'Beta')).some(c => c.block.id === local.block.id)).toBe(false)
      expect(getBlock(ctx, mention).content).toBe('see Alpha here')
      const valueRef = ctx.db.prepare('SELECT ref_block_id FROM block_property_values WHERE id = ?').pluck().get(present(receipt.values[0]).valueId) as string
      expect(getBlock(ctx, valueRef).content).toBe('Alpha')
    })
  })

  it('undo of Delete everywhere puts the node, its places, its stand-in, its mentions and its value back', () => {
    withCtx(ctx => {
      const { alpha } = setUp(ctx)
      createBlock(ctx, `[[id:${alpha}][Alpha]]`, null, idOf(ctx, 'Beta'), 'z0')
      const before = serializeWorkspace(ctx.db)
      const receipt = dissolveLibraryNode(ctx, alpha)
      undissolveLibraryNode(ctx, receipt)
      expect(isTrashed(ctx, alpha)).toBe(false)
      expect(serializeWorkspace(ctx.db)).toBe(before)
    })
  })

  // What it changed is kept for the Trash's Restore (docs/plans/restore-puts-links-back.md).
  const unlinkedOf = (ctx: Ctx, id: string) =>
    ctx.db.prepare('SELECT unlinked FROM trash WHERE block_id = ? AND root_id IS NULL').pluck().get(id) as string | null | undefined

  it('Delete everywhere keeps what it changed on the node’s trash row; one that changed nothing keeps no record', () => {
    withCtx(ctx => {
      const { alpha, mention } = setUp(ctx)
      const receipt = dissolveLibraryNode(ctx, alpha)
      const task = idOf(ctx, 'Task')
      const plainId = present(receipt.values[0]).plainId
      expect(unlinkedOf(ctx, alpha)).toBe(
        JSON.stringify({ mentions: [{ blockId: mention, before: `see [[id:${alpha}][Alpha]] here` }], values: [{ holderId: task, plainId }] }),
      )
    })
    withCtx(ctx => {
      dissolveLibraryNode(ctx, LONELY)
      expect(isTrashed(ctx, LONELY)).toBe(true)
      expect(unlinkedOf(ctx, LONELY)).toBeNull()
    })
  })

  it('undo of Delete everywhere leaves no record', () => {
    withCtx(ctx => {
      const { alpha } = setUp(ctx)
      const receipt = dissolveLibraryNode(ctx, alpha)
      undissolveLibraryNode(ctx, receipt)
      expect(unlinkedOf(ctx, alpha)).toBeUndefined()
      expect(ctx.db.prepare('SELECT COUNT(*) FROM trash WHERE unlinked IS NOT NULL').pluck().get()).toBe(0)
    })
  })

  it('Restore from the Trash puts a node deleted everywhere back on every page it stood on', () => {
    withCtx(ctx => {
      const { alpha, holder } = setUp(ctx)
      dissolveLibraryNode(ctx, alpha)
      restoreBlock(ctx, alpha)
      for (const parent of [HOME, holder]) expect(getChildren(ctx, parent).some(c => c.block.id === alpha)).toBe(true)
      expect(inLibrary(ctx, alpha)).toBe(true)
    })
  })

  it('an orphan goes without leaving anything', () => {
    withCtx(ctx => {
      expect(libraryNodeUsage(ctx, LONELY)).toEqual({ places: 0, mentions: 0, values: 0 })
      const receipt = dissolveLibraryNode(ctx, LONELY)
      expect(receipt).toEqual({ blockId: LONELY, standIns: [], mentions: [], values: [] })
      expect(isTrashed(ctx, LONELY)).toBe(true)
    })
  })

  it('the Home anchor sits first under Root', () => {
    withCtx(ctx => {
      expect(present(getChildren(ctx, ROOT)[0]).block.id).toBe(HOME)
    })
  })
})

// A load files a page among pages it hasn't sorted yet (EA12a): the key the
// filing finds between those of its time's neighbours can be one a page made
// later already holds. The sort gives each page a key of its own, or two
// sharing one stand in the order they went in (the reload walk's seed 62).
describe('the Library in the order its pages were made', () => {
  const made = (id: string, stamp: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
  const MADE = `* Root
${drawer(ROOT)}** Home
${drawer(HOME)}** Library
${drawer(LIBRARY)}*** First
${made('ef000000-0000-4000-a000-000000000001', '[2026-09-30 Wed 11:00]')}*** Late
${made('ef000000-0000-4000-a000-000000000002', '[2026-10-28 Wed 12:00]')}*** Middle
${made('ef000000-0000-4000-a000-000000000003', '[2026-10-01 Thu 08:00]')}*** Early
${made('ef000000-0000-4000-a000-000000000004', '[2026-09-30 Wed 11:00]')}`

  const library = (ctx: Ctx) =>
    ctx.db
      .prepare('SELECT b.content AS content, p.position AS position FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position, p.rowid')
      .all(LIBRARY) as Array<{ content: string; position: string }>

  it('gives each page a key of its own when the filing left two sharing one', () => {
    withCtx(ctx => {
      expect(library(ctx).map(p => p.content)).toEqual(['First', 'Early', 'Middle', 'Late'])
      // Early filed between First and Middle while Late still stood there.
      const setKey = ctx.db.prepare('UPDATE placements SET position = ? WHERE parent_id = ? AND block_id = (SELECT id FROM blocks WHERE content = ?)')
      for (const [content, key] of [['First', 'a0'], ['Late', 'a1'], ['Middle', 'a2'], ['Early', 'a1']]) setKey.run(key, LIBRARY, content)
      sortLibrary(ctx.db)
      const pages = library(ctx)
      expect(pages.map(p => p.content)).toEqual(['First', 'Early', 'Middle', 'Late'])
      expect(new Set(pages.map(p => p.position)).size).toBe(pages.length)
    }, MADE)
  })

  it('writes nothing to a list already in order', () => {
    withCtx(ctx => {
      const before = library(ctx)
      sortLibrary(ctx.db)
      expect(library(ctx)).toEqual(before)
    }, MADE)
  })
})

// A reload that places many pages in the Library anew refiles them in one
// run (E55): the pages that stay are read once into a temp table, and each
// moving page finds its neighbours there, where each neighbour query took
// the moving pages as a list and read the blocks by their time. Both forms
// give every page the same key. A refile of a few pages keeps the list form.
describe('a refile of many pages', () => {
  const made = (id: string, stamp: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
  const pageId = (i: number) => `ef100000-0000-4000-a000-${String(i).padStart(12, '0')}`
  const PAGES = 400
  // Three pages a minute over a few hours, so a time is shared and a time is alone.
  const stampOf = (i: number) => {
    const minute = Math.floor(i / 3) + (i % 7 === 0 ? 1 : 0)
    return `[2026-10-0${1 + (Math.floor(minute / 600) % 9)} Thu ${String(8 + (Math.floor(minute / 60) % 10)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}]`
  }
  const MANY =
    `* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}** Library\n${drawer(LIBRARY)}` +
    Array.from({ length: PAGES }, (_, i) => `*** Page ${i}\n${made(pageId(i), stampOf(i))}`).join('')

  const positions = (ctx: Ctx) =>
    new Map(
      (
        ctx.db
          .prepare('SELECT block_id AS id, position FROM placements WHERE parent_id = ? ORDER BY block_id')
          .all(LIBRARY) as Array<{ id: string; position: string }>
      ).map(row => [row.id, row.position]),
    )

  /** 300 of the pages (or the first `most` of them) moved to keys elsewhere in the list, as a text placing them anew would: the same on every index. */
  const scatter = (ctx: Ctx, most = PAGES): string[] => {
    let seed = 20261122
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const keys = (
      ctx.db.prepare('SELECT position FROM placements WHERE parent_id = ? ORDER BY position, rowid').pluck().all(LIBRARY) as string[]
    ).filter((key, i, all) => i === 0 || key !== all[i - 1])
    const setKey = ctx.db.prepare('UPDATE placements SET position = ? WHERE parent_id = ? AND block_id = ?')
    const moved: string[] = []
    for (let i = 0; i < PAGES; i++) {
      if (i % 4 === 3) continue
      if (moved.length === most) break
      moved.push(pageId(i))
      // One in five keeps its key, which may still stand in the order.
      if (next() < 0.2) continue
      const at = Math.floor(next() * keys.length)
      setKey.run(next() < 0.1 ? present(keys[at]) : generateKeyBetween(present(keys[at]), keys[at + 1] ?? null), LIBRARY, pageId(i))
    }
    return moved
  }

  /** The refile with its moving pages given as a list, as it ran before E55. */
  const refileByList = (ctx: Ctx, blockIds: readonly string[]) => {
    const pages = ctx.db
      .prepare(
        'SELECT p.id AS placement, p.position AS position, b.created_at AS created, b.id AS id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
          'WHERE p.parent_id = ? AND p.block_id IN (SELECT value FROM json_each(?)) ORDER BY b.created_at, p.position, p.rowid',
      )
      .all(LIBRARY, JSON.stringify(blockIds)) as Array<{ placement: string; position: string; created: number; id: string }>
    const moving = pages.map(p => p.id)
    const setPosition = ctx.db.prepare('UPDATE placements SET position = ? WHERE id = ?')
    let placed: string | null = null
    for (const page of pages) {
      placed = creationKey(ctx.db, page.created, page.position, moving, placed)
      if (placed !== page.position) setPosition.run(placed, page.placement)
    }
  }

  /** The text of every statement prepared on `ctx`'s index from here on. */
  const prepared = (ctx: Ctx): string[] => {
    const texts: string[] = []
    const prepare = ctx.db.prepare.bind(ctx.db)
    ctx.db.prepare = ((sql: string) => {
      texts.push(sql)
      return prepare(sql)
    })
    return texts
  }

  it('300 pages refiled take the positions the list form gives them on a twin index', () => {
    const byList = withCtx(ctx => {
      const moved = scatter(ctx)
      expect(moved.length).toBe(300)
      const scattered = positions(ctx)
      refileByList(ctx, moved)
      const after = positions(ctx)
      // The scatter left work to do: most of the moved pages took another key.
      expect([...after].filter(([id, key]) => scattered.get(id) !== key).length).toBeGreaterThan(100)
      return after
    }, MANY)
    withCtx(ctx => {
      const moved = scatter(ctx)
      refileInLibrary(ctx.db, moved)
      expect(positions(ctx)).toEqual(byList)
      // The table is the run's own: empty after it, and a second run finds the list settled.
      expect(ctx.db.prepare('SELECT COUNT(*) FROM temp.refile_moving').pluck().get()).toBe(0)
      expect(ctx.db.prepare('SELECT COUNT(*) FROM temp.refile_staying').pluck().get()).toBe(0)
      refileInLibrary(ctx.db, moved)
      expect(positions(ctx)).toEqual(byList)
    }, MANY)
  })

  it('a refile of many pages reads no neighbour from the blocks by their time', () => {
    const inOneGo = withCtx(ctx => {
      const moved = scatter(ctx)
      const texts = prepared(ctx)
      refileInLibrary(ctx.db, moved)
      expect(texts.length).toBeGreaterThan(0)
      // Read so, a neighbour query walks past every moving page's rows before it meets a page that stays (E55).
      expect(texts.filter(sql => /FROM blocks b WHERE b\.created_at [<>] @created/u.test(sql))).toEqual([])
      return positions(ctx)
    }, MANY)
    // In steps: the moving pages, the Library's read, then 50 pages placed a step.
    withCtx(ctx => {
      const moved = scatter(ctx)
      let yields = 0
      for (const _ of refileInLibrarySteps(ctx.db, moved)) yields++
      expect(yields).toBeGreaterThanOrEqual(8)
      expect(positions(ctx)).toEqual(inOneGo)
    }, MANY)
  })

  it('a refile of 20 pages takes the list form', () => {
    const byList = withCtx(ctx => {
      const moved = scatter(ctx, 20)
      expect(moved.length).toBe(20)
      const scattered = positions(ctx)
      refileByList(ctx, moved)
      const after = positions(ctx)
      expect([...after].filter(([id, key]) => scattered.get(id) !== key).length).toBeGreaterThan(5)
      return after
    }, MANY)
    withCtx(ctx => {
      const moved = scatter(ctx, 20)
      const texts = prepared(ctx)
      refileInLibrary(ctx.db, moved)
      // Of the Library it reads its neighbours alone: the table would read every page of it.
      expect(texts.filter(sql => sql.includes('refile_staying'))).toEqual([])
      expect(positions(ctx)).toEqual(byList)
    }, MANY)
  })

  it('a refile rolled back with its transaction leaves the next one a table to fill', () => {
    withCtx(ctx => {
      const moved = scatter(ctx)
      const scattered = positions(ctx)
      ctx.db.exec('BEGIN')
      refileInLibrary(ctx.db, moved)
      ctx.db.exec('ROLLBACK')
      expect(positions(ctx)).toEqual(scattered)
      refileInLibrary(ctx.db, moved)
      expect([...positions(ctx)].filter(([id, key]) => scattered.get(id) !== key).length).toBeGreaterThan(100)
    }, MANY)
  })
})

// A reload files the blocks it touched a chunk a step (EA15b part 4b): the
// steps make the writes of the one go, in its order.
describe('the filing of the blocks a reload touched', () => {
  /** Every table's rows, a Library entry named by its block: its id and its time are the run's own. */
  const everyTable = (ctx: Ctx): Record<string, string[]> => {
    const names = ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[]
    const entries = ctx.db.prepare('SELECT id, block_id AS block, created_at AS created FROM placements WHERE parent_id = ?').all(LIBRARY) as Array<{
      id: string
      block: string
      created: number
    }>
    const out: Record<string, string[]> = {}
    for (const name of names) {
      out[name] = (ctx.db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>).map(row => {
        if (name === 'placements' && row['parent_id'] === LIBRARY) row = { ...row, created_at: 0 }
        let text = JSON.stringify(row)
        for (const entry of entries) text = text.replaceAll(entry.id, `the entry of ${entry.block}`)
        return text
      })
    }
    return out
  }

  /** The filing left to do: every Library entry gone, and Alpha, a plain row of Home, given one marked as a reference. */
  const unsettle = (ctx: Ctx): string[] => {
    ctx.db.prepare('DELETE FROM placements WHERE parent_id = ?').run(LIBRARY)
    ctx.db
      .prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, 1)')
      .run('ef200000-0000-4000-a000-000000000001', idOf(ctx, 'Alpha'), LIBRARY, 'a0', 0)
    return ctx.db.prepare('SELECT id FROM blocks ORDER BY rowid').pluck().all() as string[]
  }

  it('the filing in steps leaves what the filing in one go leaves', () => {
    // One index for both, the one go rolled back: a second load would give the rows with no drawer other ids.
    withCtx(ctx => {
      const ids = unsettle(ctx)
      const before = everyTable(ctx)
      ctx.db.exec('BEGIN')
      reconcileFilingInOrder(ctx.db, ids)
      // There was filing to do: the tagged node and the link target are filed again, and Alpha's entry is gone.
      expect(inLibrary(ctx, PERSON)).toBe(true)
      expect(inLibrary(ctx, LINKED)).toBe(true)
      expect(inLibrary(ctx, idOf(ctx, 'Alpha'))).toBe(false)
      const inOneGo = everyTable(ctx)
      expect(inOneGo).not.toEqual(before)
      ctx.db.exec('ROLLBACK')
      expect(everyTable(ctx)).toEqual(before)

      const n = ids.length
      expect(n).toBeGreaterThanOrEqual(8)
      let yields = 0
      for (const _ of reconcileFilingInOrderSteps(ctx.db, ids, 2)) yields++
      expect(yields).toBe(Math.floor(n / 8) + Math.floor(n / 2))
      expect(everyTable(ctx)).toEqual(inOneGo)
    })
  })
})
