// The six seeds of the walk apart that failed on 2026-12-24 (backlog #55,
// `DEVICES_SEEDS=40`, the load check at each round), each shrunk to the
// fewest moves that still fail. Each case is `it.fails`: it passes while its
// cause stands, and flips to failing once the cause is fixed, at which point
// the fix's commit turns it into a plain `it`. Four of them fail on one
// computer: the walk found them across two, but the cause is in the write
// itself. Seed by seed, `DEVICES_SEED=<n>` walks one alone in devices.test.ts.

import { describe, expect, it } from 'vitest'
import { LIBRARY_BLOCK_ID } from '@aleph/shared'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { addPropertyValue } from '../services/block-properties.js'
import { clipPassage } from '../services/clippings.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { pasteRows, undoPasteRows } from '../services/paste-rows.js'
import { createPlacement } from '../services/placement-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { setBlockKind } from '../services/search.js'
import { fieldRowId } from '../services/tag-fields.js'
import { trashBlock } from '../services/trash.js'
import { deleteForGood } from '../services/trash-view.js'
import { differences, documentState, indexState } from './test-support.js'
import { DIRECTOR, HOME, placementOf } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** A new row at the end of `parent`'s rows on `d`. */
const row = (d: Device, text: string, parent: string): string => createBlock(d.ctx, text, null, parent, positionAfterLast(d.ctx.db, parent)).block.id

/** A node made on `d` as `holder`'s director, the value naming it: a node living in a field alone. */
function valueNode(d: Device, holder: string, text: string): string {
  const node = createBlock(d.ctx, text, null, null, '').block.id
  addPropertyValue(d.ctx, { id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR }, text, node)
  return node
}

/** The block whose text is `text` on `d`. */
const idOf = (d: Device, text: string): string => d.ctx.db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().get(text) as string

describe('the walk apart: seeds that fail a load of the files (#55)', () => {
  // Seed 2. A row in the Trash stands under a value node. The other computer
  // writes the node's text with a link, so the value is written as its own
  // line. The computer that takes it makes the value a new block with a new
  // id and deletes the old one (`Applier.writeFields` and `indexValue`,
  // document/applier.ts). The delete used to take the trashed row's place
  // with it, so the index kept a row in the Trash that no file held. Since
  // the cloud branch joined main (2026-12-25), the row keeps its entry in the
  // Trash on both computers, with its place in the Library, and a load of the
  // files matches the index. The new block stays: backlog #2008, parked for
  // a plan, has the devices document record a line value's block id.
  it('keeps a row in the Trash from under a value the other computer writes as its own line (seed 2)', async () => {
    await withDevices(
      (a, b) => {
        const holder = row(a, 'A film', HOME)
        const node = valueNode(a, holder, 'A director')
        const under = row(a, 'A row under the director', node)
        settled(a)
        exchange([a, b])
        trashBlock(a.ctx, under)
        settled(a)
        exchange([a, b])
        updateBlock(b.ctx, node, `Directed by [[id:${holder}][the film]]`, null)
        settled(b)
        exchange([a, b])
        const inTrash = (d: Device) => d.ctx.db.prepare('SELECT count(*) FROM trash WHERE block_id = ?').pluck().get(under)
        expect({ load: loadsAsSaved(a.ctx.db), a: inTrash(a), b: inTrash(b) }).toEqual({ load: [], a: 1, b: 1 })
      },
      [true, false],
    )
  }, 60_000)

  // Seed 13 (#2009). One computer undoes a paste, which takes its rows away
  // for good, as the other deletes a row of that paste. The merge keeps the
  // other's trash entry for a block gone on both. The trash table has no
  // foreign key, so `holdsTargets` (document/applier.ts) wrote the entry into
  // the index, and the drop of the block left the deleting computer's entry
  // in place. The check now holds a trash row to its block as to a declared
  // key, and a drop takes the block's trash row with it.
  it('holds no trash entry for a row the other computer took away for good (seed 13)', async () => {
    await withDevices(
      (a, b) => {
        const { receipt } = pasteRows(a.ctx, { target: { kind: 'end', parentId: HOME }, payload: null, text: '- A pasted row\n  - A row under it' })
        settled(a)
        exchange([a, b])
        const pasted = idOf(b, 'A pasted row')
        const under = idOf(b, 'A row under it')
        undoPasteRows(a.ctx, receipt)
        settled(a)
        deleteRendering(b.ctx, placementOf(b.ctx.db, under, pasted))
        settled(b)
        exchange([a, b])
        // Neither index holds a trash row naming a block it lacks.
        const stray = (d: Device) => d.ctx.db.prepare('SELECT block_id FROM trash WHERE block_id NOT IN (SELECT id FROM blocks)').pluck().all()
        expect({ load: loadsAsSaved(a.ctx.db), a: stray(a), b: stray(b) }).toEqual({ load: [], a: [], b: [] })
      },
      [true, false],
    )
  }, 60_000)

  // Seed 14. A row in the Trash stands under a value node, and then the
  // value's holder goes to the Trash. The holder's entry writes its
  // Properties with the node and the trashed row under it, and
  // `trashEntries` (org-sync/trash-render.ts) walks up from the trashed row
  // through placements alone: it stops at the node, which has none, and
  // counts the row as an entry of its own. The trash file writes its heading
  // twice (the file's rule 3), and a load reads the second as a new block in
  // the Library. Fixed by #2010: the walk up passes through the node to its
  // holders, as a path does.
  it('writes a trashed row under a value node once in the trash file, when the holder goes too (seed 14)', async () => {
    await withDevices(
      (a) => {
        const holder = row(a, 'A film', HOME)
        const node = valueNode(a, holder, 'A director')
        const under = row(a, 'A row under the director', node)
        settled(a)
        trashBlock(a.ctx, under)
        settled(a)
        trashBlock(a.ctx, holder)
        settled(a)
        expect(loadsAsSaved(a.ctx.db)).toEqual([])
      },
      [true, false],
    )
  }, 60_000)

  // Seed 16. A row stands in two places, one under a value node, so the
  // Library files it. The value's holder goes to the Trash with the row
  // above it, so the place under the node is dead and a load leaves the row
  // out of the Library. `reconcileBelow` (services/library-filing.ts) walks
  // down placements from the trashed row and takes the nodes the values
  // below name, but stops there: the rows under those nodes keep their
  // Library mark in the index. Fixed by #2011: the walk goes down through
  // value nodes, as the other walks below do.
  it('takes a row out of the Library once its place under a value node goes to the Trash (seed 16)', async () => {
    await withDevices(
      (a) => {
        const deleted = row(a, 'A row to delete', HOME)
        const holder = row(a, 'A film', deleted)
        const node = valueNode(a, holder, 'A director')
        const clone = row(a, 'A row in two places', row(a, 'Another row', HOME))
        createPlacement(a.ctx, clone, node, positionAfterLast(a.ctx.db, node))
        settled(a)
        trashBlock(a.ctx, deleted)
        settled(a)
        const filed = a.ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(clone, LIBRARY_BLOCK_ID) !== undefined
        expect({ load: loadsAsSaved(a.ctx.db), filed }).toEqual({ load: [], filed: false })
      },
      [true, false],
    )
  }, 60_000)

  // Seed 20. The other computer gives a value node a file link and a
  // clipping, and adds a second value to the holder's field, so the holder's
  // values are written again here. `Applier.indexValue` (document/applier.ts)
  // stores a value the record holds with no label as the node's text,
  // "Paper [[file:...][paper.pdf]]" (`stripOrgLinks` keeps a file link), where
  // the computer that wrote it stores '' (a value following its node). Once
  // the node is renamed there, the label stored here no longer follows the
  // node: this computer's index reads a label of its own, which its document
  // doesn't hold.
  it.fails(
    "keeps a value's label following its node after the other computer renames the node (seed 20)",
    async () => {
      await withDevices(
        (a, b) => {
          const holder = row(a, 'A film', HOME)
          const node = valueNode(a, holder, 'A director')
          settled(a)
          exchange([a, b])
          updateBlock(b.ctx, node, 'Paper [[file:assets/paper-0.pdf][paper.pdf]]', null)
          clipPassage(b.ctx, node, 'A passage', '(1 . 0.5)', 'assets/paper-0.pdf')
          valueNode(b, holder, 'Another director')
          settled(b)
          exchange([a, b])
          updateBlock(b.ctx, node, 'A renamed director', null)
          settled(b)
          exchange([a, b])
          expect(differences(documentState(a.doc.store), indexState(a.ctx.db))).toEqual([])
        },
        [true, false],
      )
    },
    60_000,
  )

  // Seed 37. A code block's text links a node deleted for good: a code
  // block's links are no links, so nothing stands in for the node. Turned
  // back to text, its link is live. `setBlockKind` (services/search.ts) makes
  // the code one line and leaves the link to a block gone. A load of the
  // files makes the node again as a stub named by the link's label, filed in
  // the Library, as `stubLinksToGone` (org-sync/links-to-gone.ts) does for a
  // merge and for Delete for good, so the index lacks the stub the load has.
  // Fixed by #2013: `setBlockKind` makes the stub. Its undo turns the block
  // back to code, and the stub stays in the Library, as a load of the files
  // the change wrote keeps it.
  it('makes a stub for a link to a node gone for good when a code block turns back to text, which its undo leaves (seed 37)', async () => {
    await withDevices(
      (a) => {
        const gone = row(a, 'A row to lose', HOME)
        const code = row(a, 'A row', HOME)
        trashBlock(a.ctx, gone)
        deleteForGood(a.ctx, [gone])
        setBlockKind(a.ctx, code, 'code')
        updateBlock(a.ctx, code, `line 1\n  * star\n[[id:${gone}][x]]\n`, null)
        settled(a)
        setBlockKind(a.ctx, code, null)
        settled(a)
        expect(loadsAsSaved(a.ctx.db)).toEqual([])
        expect(a.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(gone)).toBe('x')
        // The outline's undo of the change (apply-command.ts, `setBlockKind`).
        setBlockKind(a.ctx, code, 'code')
        settled(a)
        expect(loadsAsSaved(a.ctx.db)).toEqual([])
        expect(a.ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(gone, LIBRARY_BLOCK_ID)).toBeDefined()
      },
      [true, false],
    )
  }, 60_000)

  // Seed 2, round 57 (#2074). One computer links a row with a label of its
  // own while the other takes that row away for good. The merge's upkeep
  // makes the row again as a node named by the label (`stubLinksToGone`,
  // org-sync/links-to-gone.ts), so the index now reads the link as following
  // its node. The shared record keeps the label as the row's own: the take
  // deleted the row's projection when it dropped it (`Applier.project`), and
  // the translator's loop over blocks whose names changed skips a block with
  // no projection, so the linking row is never read again.
  it.fails(
    "reads a row's link again once its node is made again under the link's label (seed 2)",
    async () => {
      await withDevices(
        (a, b) => {
          const { receipt } = pasteRows(b.ctx, { target: { kind: 'end', parentId: HOME }, payload: null, text: '- A pasted row' })
          settled(b)
          exchange([a, b])
          const pasted = idOf(a, 'A pasted row')
          const linking = row(a, 'A row', HOME)
          updateBlock(a.ctx, linking, `[[id:${pasted}][x]] under`, null)
          settled(a)
          undoPasteRows(b.ctx, receipt)
          settled(b)
          exchange([a, b])
          // The pasted row is made again on a, named by the link's label.
          expect(a.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(pasted)).toBe('x')
          expect(differences(documentState(a.doc.store), indexState(a.ctx.db))).toEqual([])
        },
        [true, false],
      )
    },
    60_000,
  )
})
