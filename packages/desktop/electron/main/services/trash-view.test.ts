// The Trash view (TV1, docs/plans/trash-view.md), from the index (EA4,
// docs/plans/ea4-trash-from-the-index.md): a trashed block keeps its rows
// across a relaunch, its trash file brings them to a fresh index, and the
// view lists them with no History; Restore brings the block back to the
// file; Delete for good forgets it; a block with nothing to show is left out
// and dropped at the next open; duplicates from one place show as one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nameALoadGives, readFolderText, writeFolderText } from '../org-sync/test-support.js'
import { GONE_KEYS, KEPT_FOR_STUBS } from '../org-sync/compact.js'
import { addTag, deleteTag } from './tag-edits.js'
import { createBlock } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { findOrCreateTagBlock } from './tag-blocks.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { createPropertyDefinition } from './property-definitions.js'
import { setTagColor } from './tag-colors.js'
import { setTagExtends } from './tag-extends.js'
import { setBlockView } from './views.js'
import { createPlacement } from './placement-edits.js'
import { getBlockReferences } from './references.js'
import { getChildren } from './child-rows.js'
import { countBlockMentions } from './complete-rows.js'
import { LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import { dissolveLibraryNode } from './library-dissolve.js'
import { restoreBlock, trashBlock } from './trash.js'
import { deleteForGood, emptyTrash, readTrashWindows } from './trash-view.js'
import { rebindValue, removeValue, hideBlockField } from './value-removal.js'
import { updateBlock } from './block-edits.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { setAssetWidth } from './asset-widths.js'
import { setCoverPosition } from './node-looks.js'
import { pruneWorkspaceIndexes } from '../workspace-index.js'
import { createWorkspaceSession, type WorkspaceSession } from '../workspace-session.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const HOME = '00000000-0000-0000-0000-000000000008'
const NOTE = 'ae000000-0000-4000-a000-000000000001'
const CHILD = 'ae000000-0000-4000-a000-000000000002'
const OTHER = 'ae000000-0000-4000-a000-000000000003'
const h = (lvl: number, title: string, id: string) =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-08 Thu 09:00]\n:END:\n`
const ORG =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME) +
  h(3, 'A note worth keeping', NOTE) +
  h(4, 'with a row under it', CHILD) +
  h(3, 'Another', OTHER)

let root: string
let org: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-trash-view-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), ORG)
  org = join(root, 'workspace', 'home.org')
})

afterEach(() => {
  session?.close()
  session = null
  rmSync(root, { recursive: true, force: true })
})

/** A session with no History: the Trash never reads one. */
function start(): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1')
  s.open({ path: org, dir: join(root, 'workspace'), status: 'ready' })
  session = s
  return s
}

/** Close, writing what is pending, and open again. */
function relaunch(): WorkspaceSession {
  session?.close()
  session = null
  return start()
}

const trashFile = () => join(root, 'workspace', '.aleph', 'trash.org')
const held = (s: WorkspaceSession, id: string) => present(s.getCtx()).db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined

describe('the Trash view', () => {
  it('lists a trashed block after a relaunch with its rows, from the index, and restores it', () => {
    let s = start()
    trashBlock(present(s.getCtx()), NOTE)
    s.flush()
    expect(readFolderText(join(root, 'workspace'))).not.toContain(NOTE)
    expect(readFileSync(trashFile(), 'utf8')).toContain(`:ID: ${NOTE}`)
    s = relaunch()
    const ctx = present(s.getCtx())
    // Held across the open, rows and all.
    expect(held(s, NOTE)).toBe(true)
    expect(held(s, CHILD)).toBe(true)

    const entries = present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows
    expect(entries).toHaveLength(1)
    expect(present(entries[0]).ids).toEqual([NOTE])
    expect(present(entries[0]).entry.block.content).toBe('A note worth keeping')
    expect(present(entries[0]).entry.ancestors.map(a => a.blockId)).toContain(HOME)
    expect(getChildren(ctx, NOTE).map(c => c.block.id)).toEqual([CHILD])

    // The list keeps an id the index no longer holds: no foreign key (v44).
    expect(ctx.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trash'").pluck().get()).not.toMatch(/REFERENCES/)
    restoreBlock(ctx, NOTE)
    s.flush()
    const text = readFolderText(join(root, 'workspace'))
    expect(text).toContain(`:ID: ${NOTE}`)
    expect(text).toContain(`:ID: ${CHILD}`)
    expect(text.indexOf(NOTE)).toBeLessThan(text.indexOf(OTHER))
    expect(readFileSync(trashFile(), 'utf8')).toBe('')
  })

  it('forgets a block deleted for good, and empties', () => {
    let s = start()
    trashBlock(present(s.getCtx()), NOTE)
    trashBlock(present(s.getCtx()), OTHER)
    s.flush()
    s = relaunch()
    const ctx = present(s.getCtx())
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([OTHER, NOTE])
    deleteForGood(ctx, [NOTE])
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([OTHER])
    expect(ctx.db.prepare('SELECT 1 FROM blocks WHERE id IN (?, ?)').get(NOTE, CHILD)).toBeUndefined()
    expect(ctx.db.prepare('SELECT block_id FROM trash').pluck().all()).toEqual([OTHER])
    emptyTrash(ctx)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows).toEqual([])
    s.flush()
    expect(readFileSync(trashFile(), 'utf8')).toBe('')
  })

  it('shows a tagged row deleted everywhere under the page it stood on, and Restore puts it back there, after a relaunch too', () => {
    let s = start()
    addTag(present(s.getCtx()), NOTE, 'tarefa')
    dissolveLibraryNode(present(s.getCtx()), NOTE)
    s.flush()
    s = relaunch()
    const ctx = present(s.getCtx())
    const entry = present(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.find(e => e.ids[0] === NOTE))
    // The page it was deleted from, ahead of the Library that also held it.
    expect(entry.entry.ancestors.map(a => a.blockId)).toContain(HOME)
    expect(entry.entry.ancestors.map(a => a.blockId)).not.toContain(LIBRARY_BLOCK_ID)
    restoreBlock(ctx, NOTE)
    expect(getChildren(ctx, HOME).map(c => c.block.id)).toContain(NOTE)
  })

  // Backlog #1853: a load stamps its placements at its own time, so places
  // read in one millisecond share it, and the time alone named no place
  // first; SQLite then gave them in its index's order, by parent id, and the
  // path showed the place made second.
  it('shows the place a node was made in first when its places share one time', () => {
    const PAGE = 'fe000000-0000-4000-a000-000000000001'
    const SHARED = 'fe000000-0000-4000-a000-000000000002'
    writeFolderText(
      join(root, 'workspace'),
      h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
        h(2, 'Home', HOME) +
        h(3, 'A page made later', PAGE) +
        h(4, 'A note in two places', SHARED) +
        `*** [[id:${SHARED}][A note in two places]]\n`,
    )
    const ctx = present(start().getCtx())
    ctx.db.prepare('UPDATE placements SET created_at = 1 WHERE block_id = ?').run(SHARED)
    trashBlock(ctx, SHARED)
    const entry = present(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.find(e => e.ids[0] === SHARED))
    expect(entry.entry.ancestors.map(a => a.blockId).at(-1)).toBe(PAGE)
  })

  it('names the Library as the place of a node whose only place it was', () => {
    const s = start()
    const ctx = present(s.getCtx())
    addTag(ctx, NOTE, 'tarefa')
    // Its row on Home taken out, a tagged node keeps the Library alone.
    ctx.db.prepare('DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(NOTE, HOME)
    dissolveLibraryNode(ctx, NOTE)
    const entry = present(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.find(e => e.ids[0] === NOTE))
    expect(entry.entry.ancestors.map(a => a.blockId)).toContain(LIBRARY_BLOCK_ID)
  })

  it("lists a trashed block's rows under it, for the view to open", () => {
    const s = start()
    const ctx = present(s.getCtx())
    trashBlock(ctx, NOTE)
    expect(getChildren(ctx, HOME).map(c => c.block.id)).not.toContain(NOTE)
    expect(getChildren(ctx, NOTE).map(c => c.block.id)).toEqual([CHILD])
  })

  it('leaves out a block with nothing to show, which the next open drops', () => {
    let s = start()
    let ctx = present(s.getCtx())
    // A block with no place: a field's own value block, trashed when its
    // value went; and an id the index never held.
    ctx.db.prepare("INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, '4', NULL, 1, 1)").run('ae000000-0000-4000-a000-000000000077')
    const insert = ctx.db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)')
    insert.run('ae000000-0000-4000-a000-000000000077', Date.now())
    insert.run('ae000000-0000-4000-a000-000000000099', Date.now())
    trashBlock(ctx, OTHER)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([OTHER])
    s = relaunch()
    ctx = present(s.getCtx())
    expect(ctx.db.prepare('SELECT block_id FROM trash').pluck().all()).toEqual([OTHER])
    expect(held(s, 'ae000000-0000-4000-a000-000000000077')).toBe(false)
  })

  // 2026-10-15, 00:01: a trashed row held a place of twelve Library nodes,
  // and Empty trash took every row under them (TASKS.md, Org file & data
  // integrity). A node with a place elsewhere is not the trashed block's,
  // and nor is anything under it.
  it('Delete for good keeps the rows of a node the trashed block only held a place of', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const holder = createBlock(ctx, 'testing', null, HOME, 'zz')
    createPlacement(ctx, NOTE, holder.block.id, 'a0', { isReference: true })
    trashBlock(ctx, holder.block.id)
    deleteForGood(ctx, [holder.block.id])
    expect(ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(holder.block.id)).toBeUndefined()
    expect(getChildren(ctx, NOTE).map(c => c.block.id)).toEqual([CHILD])
    s.flush()
    expect(readFolderText(join(root, 'workspace'))).toContain(`:ID: ${CHILD}`)
  })

  // Backlog #1971: the node Delete for good makes again for the texts still
  // linking it takes the label of the link a load reads first, in the files'
  // order. A row made since the open stands last in the index's rows.
  it('Delete for good names a node two texts still link after the link the files hold first, as a load does', () => {
    const s = start()
    const ctx = present(s.getCtx())
    updateBlock(ctx, CHILD, `with a row under it, about [[id:${OTHER}][a later link]]`, null)
    const before = ctx.db.prepare('SELECT position FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(NOTE, HOME) as string
    createBlock(ctx, `See [[id:${OTHER}][the first link]]`, null, HOME, '', { before })
    trashBlock(ctx, OTHER)
    deleteForGood(ctx, [OTHER])
    expect(ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(OTHER)).toBe('the first link')
    s.flush()
    expect(nameALoadGives(readFolderText(join(root, 'workspace')), OTHER)).toBe('the first link')
  })

  it('Empty trash keeps them too after a relaunch, the place it held kept as a placement line', () => {
    let s = start()
    let ctx = present(s.getCtx())
    const holder = createBlock(ctx, 'testing', null, HOME, 'zz')
    createPlacement(ctx, NOTE, holder.block.id, 'a0', { isReference: true })
    trashBlock(ctx, holder.block.id)
    s.flush()
    // The note lives in the org file; the trash file holds the place.
    expect(readFileSync(trashFile(), 'utf8')).toContain(`[[ref:${NOTE}]`)
    s = relaunch()
    ctx = present(s.getCtx())
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([holder.block.id])
    expect(getChildren(ctx, holder.block.id).map(c => c.block.id)).toEqual([NOTE])
    emptyTrash(ctx)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows).toEqual([])
    expect(getChildren(ctx, NOTE).map(c => c.block.id)).toEqual([CHILD])
    s.flush()
    const text = readFolderText(join(root, 'workspace'))
    expect(text).toContain(`:ID: ${NOTE}`)
    expect(text).toContain(`:ID: ${CHILD}`)
  })

  // V2, EA4: the folder carries the trash. A workspace that left the recents
  // lost its index; opened again, its Trash is the folder's `trash.org`.
  it('lists, restores and empties from the folder’s trash file, in a fresh index', () => {
    let s = start()
    trashBlock(present(s.getCtx()), NOTE)
    trashBlock(present(s.getCtx()), OTHER)
    s.flush()
    // The first session closes at once, before its document writes a base: its device file names a lineage no base
    // holds, and the fresh index on this computer seeds, writes the files and the base (#1433, #1435).
    session?.close()
    session = null
    pruneWorkspaceIndexes(join(root, 'app'), [])
    s = start()
    const ctx = present(s.getCtx())
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0]).sort()).toEqual([NOTE, OTHER])
    expect(getChildren(ctx, NOTE).map(c => c.block.id)).toEqual([CHILD])
    restoreBlock(ctx, NOTE)
    emptyTrash(ctx)
    s.flush()
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows).toEqual([])
    const text = readFolderText(join(root, 'workspace'))
    expect(text).toContain(`:ID: ${NOTE}`)
    expect(text).toContain(`:ID: ${CHILD}`)
    expect(text).not.toContain(`:ID: ${OTHER}`)
    expect(readFileSync(trashFile(), 'utf8')).toBe('')
    expect(existsSync(join(root, 'workspace', '.aleph', 'trash.json'))).toBe(false)
  })

  it('takes the widths and covers’ places of what Delete for good and Empty trash delete', () => {
    let s = start()
    let ctx = present(s.getCtx())
    setAssetWidth(ctx, NOTE, 'assets/a.png', 300)
    setAssetWidth(ctx, CHILD, 'assets/c.png', 100)
    setAssetWidth(ctx, OTHER, 'assets/b.png', 200)
    setCoverPosition(ctx, NOTE, 'assets/a.png', 30)
    setCoverPosition(ctx, OTHER, 'assets/b.png', 70)
    trashBlock(ctx, NOTE)
    trashBlock(ctx, OTHER)
    s = relaunch()
    ctx = present(s.getCtx())
    const widths = () => ctx.db.prepare('SELECT block_id FROM asset_widths ORDER BY 1').pluck().all()
    const covers = () => ctx.db.prepare('SELECT block_id FROM cover_positions ORDER BY 1').pluck().all()
    // In the trash, each keeps its width and its cover's place for a restore, the rows under it too.
    expect(widths()).toEqual([NOTE, CHILD, OTHER])
    expect(covers()).toEqual([NOTE, OTHER])
    deleteForGood(ctx, [NOTE])
    expect(widths()).toEqual([OTHER])
    expect(covers()).toEqual([OTHER])
    emptyTrash(ctx)
    expect(widths()).toEqual([])
    expect(covers()).toEqual([])
  })

  it('leaves an empty node out, and shows duplicates from one place as one', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const empty = createBlock(ctx, '', null, HOME, 'zz')
    const a = createBlock(ctx, 'Call Ana', null, HOME, 'zza')
    const b = createBlock(ctx, 'Call Ana', null, HOME, 'zzb')
    trashBlock(ctx, empty.block.id)
    trashBlock(ctx, a.block.id)
    trashBlock(ctx, b.block.id)
    const entries = present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows
    expect(entries).toHaveLength(1)
    expect(present(entries[0]).ids.sort()).toEqual([a.block.id, b.block.id].sort())
  })

  it('lists a row trashed under a trashed one with it, and one under a live row of its own', () => {
    const s = start()
    const ctx = present(s.getCtx())
    // CHILD goes first, then NOTE above it: CHILD is NOTE's, listed under it.
    trashBlock(ctx, CHILD)
    trashBlock(ctx, NOTE)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([NOTE])
    // A row under OTHER, which lives on: an entry of its own.
    const under = createBlock(ctx, 'under another', null, OTHER, 'a0')
    trashBlock(ctx, under.block.id)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([under.block.id, NOTE])
  })

  // 2026-10-22: deleting a tag put two fields it bound in the trash, listed
  // inside the tag, where Restore couldn't reach them.
  it('lists a field in the trash as an entry of its own, even under a trashed tag', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const tags = createBlock(ctx, 'a tag', null, HOME, 'zz')
    const field = createBlock(ctx, 'a field', null, HOME, 'zzz')
    ctx.db.prepare("INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, 'text', 0, 0, 0)").run(field.block.id)
    createPlacement(ctx, field.block.id, tags.block.id, 'a0', { isReference: true })
    trashBlock(ctx, field.block.id)
    trashBlock(ctx, tags.block.id)
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([tags.block.id, field.block.id])
  })

  // 2026-10-22: deleting a tag put the fields its Fields bound in the trash.
  it('deleting a tag leaves the fields it binds, bound to the other tags, after a relaunch too', () => {
    let s = start()
    let ctx = present(s.getCtx())
    const field = createPropertyDefinition(ctx, 'subject', 'free', false)
    for (const tag of ['kept', 'gone']) {
      findOrCreateTagBlock(ctx, tag, Date.now())
      addTagProperty(ctx, tag, field.id)
    }
    // A row that carried the tag, with a value in its field.
    const carrier = createBlock(ctx, 'Lunch notes', null, HOME, 'zz')
    addTag(ctx, carrier.block.id, 'gone')
    const subject = present(getBlockProperties(ctx, carrier.block.id).find(p => p.propertyId === field.id))
    addPropertyValue(ctx, subject, 'Ana', null)
    // A value's text: its label, or its node's when the label follows the node (empty).
    const shown = (v: { value: string; refBlockId: string | null }) =>
      v.value !== '' || v.refBlockId === null ? v.value : (ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(v.refBlockId) as string)
    const kept = () => getBlockProperties(ctx, carrier.block.id).find(p => p.propertyId === field.id)?.values.map(shown)
    deleteTag(ctx, 'gone')
    const bound = () => ctx.db.prepare('SELECT tag FROM tag_properties WHERE property_id = ? ORDER BY tag').pluck().all(field.id)
    expect(bound()).toEqual(['kept'])
    expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(field.id)).toBeUndefined()
    // The row keeps the field and its value, as the delete's confirmation says.
    expect(kept()).toEqual(['Ana'])
    s = relaunch()
    ctx = present(s.getCtx())
    expect(present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.entry.block.content)).toEqual(['gone'])
    expect(bound()).toEqual(['kept'])
    expect(kept()).toEqual(['Ana'])
    expect(readFolderText(join(root, 'workspace'))).toContain(`:ID: ${field.id}`)
  })

  // A row inside a trashed block is the trash's: a search, References and a
  // reference count leave it out, after a relaunch as before it.
  it('holds the rows under a trashed block, and lets them go with a restore', () => {
    let s = start()
    let ctx = present(s.getCtx())
    const held = () => ctx.db.prepare('SELECT block_id, root_id FROM trash WHERE root_id IS NOT NULL').all()
    trashBlock(ctx, NOTE)
    expect(held()).toEqual([{ block_id: CHILD, root_id: NOTE }])
    s = relaunch()
    ctx = present(s.getCtx())
    expect(held()).toEqual([{ block_id: CHILD, root_id: NOTE }])
    restoreBlock(ctx, NOTE)
    expect(held()).toEqual([])
    expect(ctx.db.prepare('SELECT COUNT(*) FROM trash').pluck().get()).toBe(0)
  })

  // The case EA4 settled (your answer of 2026-10-22, the thorough option): a
  // meeting's notes go to the trash, a row under them mentioning Ana. Until
  // EA4 the next open dropped the row; since, the trash holds it, and Ana's
  // References and count leave it out from the delete on.
  it('leaves a row the trash holds out of References and the reference count, across a relaunch', () => {
    let s = start()
    let ctx = present(s.getCtx())
    const mentions = createBlock(ctx, `Lunch with [[id:${OTHER}][Another]]`, null, CHILD, 'a0')
    const listed = () => getBlockReferences(ctx, OTHER, 50, 0, 50, 0, 50, 0, null).mentionedIn.map(m => m.block.id)
    expect(countBlockMentions(ctx, OTHER)).toBe(1)
    expect(listed()).toEqual([mentions.block.id])
    trashBlock(ctx, NOTE)
    expect(countBlockMentions(ctx, OTHER)).toBe(0)
    expect(listed()).toEqual([])
    s = relaunch()
    ctx = present(s.getCtx())
    expect(countBlockMentions(ctx, OTHER)).toBe(0)
    expect(listed()).toEqual([])
    restoreBlock(ctx, NOTE)
    expect(countBlockMentions(ctx, OTHER)).toBe(1)
  })

  // Delete for good runs with the foreign keys off, and left a field's or a
  // tag's own rows after its block, in the index and so in the shared record
  // (2026-11-30).
  it('Delete for good of a field and a tag leaves no row naming either', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const field = createPropertyDefinition(ctx, 'rating', 'free', false).id
    const kept = findOrCreateTagBlock(ctx, 'kept', Date.now())
    addTagProperty(ctx, 'kept', field)
    addTag(ctx, NOTE, 'kept')
    addPropertyValue(ctx, { id: 'held', blockId: NOTE, propertyId: field }, 'Another', OTHER)
    addTag(ctx, CHILD, 'kept')
    hideBlockField(ctx, CHILD, field)
    setBlockView(ctx, HOME, { sort: { by: 'field', propertyId: field, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
    const gone = findOrCreateTagBlock(ctx, 'gone', Date.now())
    setTagColor(ctx, gone, 'red')
    setTagExtends(ctx, gone, ['kept'])
    expect(kept).not.toBe(gone)
    trashBlock(ctx, field)
    trashBlock(ctx, gone)
    deleteForGood(ctx, [field, gone])
    expect(ctx.db.pragma('foreign_key_check')).toEqual([])
  })

  // This item happened because a table's key was left out silently.
  it('every foreign key to a block or a field is one Delete for good settles', () => {
    const s = start()
    const db = present(s.getCtx()).db
    const keys = db
      .prepare(
        `SELECT m.name || '.' || k."from" FROM sqlite_master m, pragma_foreign_key_list(m.name) k
          WHERE m.type = 'table' AND k."table" IN ('blocks', 'property_definitions')`,
      )
      .pluck()
      .all() as string[]
    expect(keys.sort()).toEqual([...GONE_KEYS, ...KEPT_FOR_STUBS].sort())
  })
})

// Backlog 01a1fc71-9433 (Properties & tags, 2026-11-21): a Template row's
// Delete leaves the copies you typed under where they are, and emptying the
// Trash of the row left them naming a block gone for good, in the index and
// in the file. The tie goes with the row; the copy keeps its text and rows.
describe('a Template row deleted for good', () => {
  const STAMP = '[2026-11-01 Sun 09:00]'
  const node = (lvl: number, title: string, id: string, extra = '') =>
    `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
  const TAG = 'tt000000-0000-4000-a000-0000000000c1'
  const TEMPLATE = 'tt000000-0000-4000-a000-0000000000c2'
  const WEBSITE = 'tt000000-0000-4000-a000-0000000000c3'
  const SHOP = 'tt000000-0000-4000-a000-0000000000c4'
  const TEXT =
    node(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    node(2, 'Home', HOME) +
    node(3, 'Website  :proj:', WEBSITE) +
    node(3, 'Shop  :proj:', SHOP) +
    node(3, 'A note worth keeping', NOTE) +
    node(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
    node(3, 'proj', TAG) +
    node(4, 'Template', TEMPLATE, ':KIND: template\n')

  beforeEach(() => { writeFolderText(join(root, 'workspace'), TEXT) })

  const copyUnder = (s: WorkspaceSession, parent: string, source: string) =>
    present(s.getCtx()).db
      .prepare('SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id WHERE p.parent_id = ? AND b.template_source_id = ?')
      .pluck()
      .get(parent, source) as string
  const marks = (s: WorkspaceSession, id: string) =>
    present(s.getCtx()).db.prepare('SELECT template_tag AS tag, template_source_id AS source FROM blocks WHERE id = ?').get(id) as {
      tag: string | null
      source: string | null
    }
  const trashedIn = (s: WorkspaceSession, id: string) => present(s.getCtx()).db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined

  /** A row with a row under it in the Template, and a second row that stays; the Shop's copy built on. */
  function setUp(s: WorkspaceSession) {
    const ctx = present(s.getCtx())
    const row = createBlock(ctx, 'Checklist', null, TEMPLATE, 'a0').block.id
    const inner = createBlock(ctx, 'A step', null, row, 'a0').block.id
    const stays = createBlock(ctx, 'Budget', null, TEMPLATE, 'b0').block.id
    const websiteCopy = copyUnder(s, WEBSITE, row)
    const shopCopy = copyUnder(s, SHOP, row)
    const shopInner = copyUnder(s, shopCopy, inner)
    const shopStays = copyUnder(s, SHOP, stays)
    const mine = createBlock(ctx, 'A row of mine', null, shopCopy, 'z0').block.id
    return { row, inner, stays, websiteCopy, shopCopy, shopInner, shopStays, mine }
  }

  for (const [how, forGood] of [
    ['Delete for good', (s: WorkspaceSession, row: string) => { deleteForGood(present(s.getCtx()), [row]) }],
    ['Empty Trash', (s: WorkspaceSession) => { emptyTrash(present(s.getCtx())) }],
  ] as const) {
    it(`${how}: the copies still naming it lose the tie, keeping their text and rows`, () => {
      const s = start()
      const ctx = present(s.getCtx())
      const { row, inner, stays, websiteCopy, shopCopy, shopInner, shopStays, mine } = setUp(s)
      expect(marks(s, shopCopy)).toEqual({ tag: 'proj', source: row })

      trashBlock(ctx, row)
      // The untouched copy went with the row; the one built on stays.
      expect(trashedIn(s, websiteCopy)).toBe(true)
      expect(trashedIn(s, shopCopy)).toBe(false)
      // So did the untouched copy of the row under it, inside the Shop's copy.
      expect(trashedIn(s, shopInner)).toBe(true)

      forGood(s, row)
      expect(held(s, row)).toBe(false)
      // The untouched copy is a Trash entry of its own: Empty takes it, and
      // a Delete for good of the row alone leaves it there, untied.
      for (const copy of [websiteCopy, shopInner]) {
        const emptied = how === 'Empty Trash'
        expect(emptied ? held(s, copy) : marks(s, copy)).toEqual(emptied ? false : { tag: null, source: null })
      }
      // The copy and its rows stand, untied.
      expect(marks(s, shopCopy)).toEqual({ tag: null, source: null })
      expect(getChildren(ctx, SHOP).map(c => c.block.content)).toContain('Checklist')
      expect(getChildren(ctx, shopCopy).map(c => c.block.id)).toEqual([mine])
      // A copy whose source lives keeps its tie.
      expect(marks(s, shopStays)).toEqual({ tag: 'proj', source: stays })

      s.flush()
      const text = readFolderText(join(root, 'workspace'))
      expect(text).toContain(`:ID: ${shopCopy}`)
      expect(text).toContain(`:ID: ${mine}`)
      expect(text).not.toContain(row)
      expect(text).not.toContain(inner)
      expect(text).toContain(`:TEMPLATE_SOURCE: ${stays}`)
      // And a load keeps it so.
      const r = relaunch()
      expect(marks(r, shopCopy)).toEqual({ tag: null, source: null })
      expect(marks(r, shopStays)).toEqual({ tag: 'proj', source: stays })
    })
  }

  it('emptying other entries clears nothing', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const { row, shopCopy, shopStays, stays } = setUp(s)
    trashBlock(ctx, NOTE)
    emptyTrash(ctx)
    expect(held(s, NOTE)).toBe(false)
    expect(marks(s, shopCopy)).toEqual({ tag: 'proj', source: row })
    expect(marks(s, shopStays)).toEqual({ tag: 'proj', source: stays })
  })
})

// A value taken out of its field names the row and the field it came from
// (docs/plans/restore-puts-links-back.md, backlog #68).
describe('a value taken out of its field', () => {
  const DRAFT = 'ae000000-0000-4000-a000-000000000011'
  const ANA = 'ae000000-0000-4000-a000-000000000012'
  const WHO = 'ae000000-0000-4000-a000-000000000013'
  const SECOND = 'ae000000-0000-4000-a000-000000000014'
  const field = (lvl: number, title: string, id: string, extra: string) =>
    `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-08 Thu 09:00]\n${extra}:END:\n`
  const TEXT =
    h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    h(2, 'Home', HOME) +
    field(3, 'Draft', DRAFT, `:attendees: [[id:${ANA}][Ana]]\n`) +
    h(3, 'Ana', ANA) +
    field(3, 'Second draft', SECOND, `:attendees: [[id:${ANA}][Ana]]\n`) +
    h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    field(3, 'attendees', WHO, ':TYPE: free\n:MULTI: true\n')

  beforeEach(() => { writeFolderText(join(root, 'workspace'), TEXT) })

  /** A value made in the holder's field, as the value cell makes one: a node with no place, then the value. */
  function madeIn(s: WorkspaceSession, holder: string, text: string): { node: string; value: string } {
    const ctx = present(s.getCtx())
    const node = createBlock(ctx, text, null, null, '').block.id
    const f = present(getBlockProperties(ctx, holder).find(p => p.propertyId === WHO))
    return { node, value: addPropertyValue(ctx, { id: f.id, blockId: holder, propertyId: WHO }, text, node).id }
  }
  const entries = (s: WorkspaceSession) => present(readTrashWindows(present(s.getCtx()), [[0, Number.MAX_SAFE_INTEGER]])[0]).rows
  const entryOf = (s: WorkspaceSession, node: string) => present(entries(s).find(e => e.ids.includes(node)))
  const named = (s: WorkspaceSession, node: string) => {
    const from = present(entryOf(s, node).from)
    return { path: from.ancestors.map(a => a.blockId).slice(-2), field: from.field, rowLive: from.rowLive }
  }

  it('names the row and the field a removed value came from, after a relaunch and from the trash file in a fresh index', () => {
    let s = start()
    const { node, value } = madeIn(s, DRAFT, 'Second thoughts')
    removeValue(present(s.getCtx()), value, true)
    const expected = { path: [HOME, DRAFT], field: 'attendees', rowLive: true }
    expect(named(s, node)).toEqual(expected)
    // The entry's own path is the Library's still: Restore files it there.
    expect(entryOf(s, node).entry.ancestors.map(a => a.blockId)).toEqual([LIBRARY_BLOCK_ID])
    s.flush()
    expect(readFileSync(trashFile(), 'utf8')).toContain(`:TRASHED_FIELD: [[id:${DRAFT}]] [[id:${WHO}]]`)
    s = relaunch()
    expect(named(s, node)).toEqual(expected)
    session?.close()
    session = null
    pruneWorkspaceIndexes(join(root, 'app'), [])
    s = start()
    expect(named(s, node)).toEqual(expected)
  })

  it('shows a rename of the row and of the field at the next read', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const { node, value } = madeIn(s, DRAFT, 'Second thoughts')
    removeValue(ctx, value, true)
    updateBlock(ctx, DRAFT, 'Final draft', null)
    updatePropertyDefinition(ctx, WHO, { name: 'people' })
    const from = present(entryOf(s, node).from)
    expect(from.field).toBe('people')
    expect(present(from.ancestors.at(-1)).content).toBe('Final draft')
  })

  it('names them for a typed value a pick replaced', () => {
    const s = start()
    const { node, value } = madeIn(s, DRAFT, 'Second thoughts')
    rebindValue(present(s.getCtx()), value, ANA, 'Ana', false, { entered: 'Second thoughts' })
    expect(named(s, node)).toEqual({ path: [HOME, DRAFT], field: 'attendees', rowLive: true })
  })

  it('keeps two values of one text from two rows as two entries', () => {
    const s = start()
    const one = madeIn(s, DRAFT, '4')
    const two = madeIn(s, SECOND, '4')
    removeValue(present(s.getCtx()), one.value, true)
    removeValue(present(s.getCtx()), two.value, true)
    expect(entries(s).filter(e => e.entry.block.content === '4')).toHaveLength(2)
    expect(named(s, one.node).path).toEqual([HOME, DRAFT])
    expect(named(s, two.node).path).toEqual([HOME, SECOND])
  })

  it('names a row in the Trash with its crumbs closed, and the Library once the row is gone for good', () => {
    const s = start()
    const ctx = present(s.getCtx())
    const { node, value } = madeIn(s, DRAFT, 'Second thoughts')
    removeValue(ctx, value, true)
    trashBlock(ctx, DRAFT)
    expect(named(s, node)).toEqual({ path: [HOME, DRAFT], field: 'attendees', rowLive: false })
    deleteForGood(ctx, [DRAFT])
    expect(entryOf(s, node).from).toBeNull()
    expect(entryOf(s, node).entry.ancestors.map(a => a.blockId)).toEqual([LIBRARY_BLOCK_ID])
  })
})
