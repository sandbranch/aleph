// The walk's fixed cases: the writer's own (`writer-workspace.ts`) and the
// write paths the test audit found in no walk (docs/test-audit.md, section
// 11, W1 to W12): the connection's ops, the Library's dissolve, a place's
// quiet, the places a row is made in, a kept page. Every test that walks the
// writer's workspace iterates `SCENARIOS`, so a path added here is held by
// each of them after each step: the saves, the change sets, the kept lists,
// the Graph, the document, the semantic index.

import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import {
  FAVORITES_BLOCK_ID,
  FILE_FORMULA_OPTIONS,
  FORMULA_KIND,
  formatOrgLink,
  newBlockId,
  present,
  textToContent,
  type BlockKind,
  type NamedHere,
  type WorkspaceOp,
} from '@aleph/shared'
import { addTag, addTagToBlocks, removeTag, putTagBackOnBlocks, removeTagFromBlocks } from '../electron/main/services/tag-edits.js'
import { setFieldOnBlocks, undoSetFieldOnBlocks } from '../electron/main/services/selection-fields.js'
import { createBlock, setTaskState, setBlockNote, updateBlock } from '../electron/main/services/block-edits.js'
import { addTagProperty, reorderTagProperties } from '../electron/main/services/tag-schema.js'
import { findOrCreateTagBlock } from '../electron/main/services/tag-blocks.js'
import { addPropertyValue, getBlockProperties, reorderPropertyValues } from '../electron/main/services/block-properties.js'
import { bindTypedFieldRow, unbindTypedFieldRow } from '../electron/main/services/typed-field-rows.js'
import { createPropertyDefinition, updatePropertyDefinition, deletePropertyDefinition } from '../electron/main/services/property-definitions.js'
import { createLinkTarget, linkUnlinkedMention } from '../electron/main/services/mention-links.js'
import { applyStepOps } from '../electron/main/services/connection-tools.js'
import type { Ctx } from '../electron/main/services/context.js'
import { dissolveLibraryNode, undissolveLibraryNode } from '../electron/main/services/library-dissolve.js'
import { createPlacement, movePlacement } from '../electron/main/services/placement-edits.js'
import { getOrCreateDate } from '../electron/main/services/calendar-dates.js'
import { runMigrations, seedIfNeeded } from '../electron/main/db/index.js'
import { applyRestoreReceipt, restoreVersion } from '../electron/main/history/restore.js'
import { loadWorkspace } from '../electron/main/org-sync/load.js'
import { serializeWorkspace } from '../electron/main/org-sync/sync.js'
import { convertToClone, reifyPlacementToWrapper } from '../electron/main/services/clones.js'
import { applyOutlineEdit } from '../electron/main/services/outline-edit.js'
import { moveFilling } from '../electron/main/services/field-from-parent.js'
import { rebindValue, removeValue, restoreRemovedValue, hideBlockField, unhideBlockField } from '../electron/main/services/value-removal.js'
import { restoreFromTrash, unrestoreFromTrash } from '../electron/main/services/trash-relink.js'
import { applyChildTags, setTagChildTag } from '../electron/main/services/tag-children.js'
import { restoreBlocks, trashBlock, trashBlocks } from '../electron/main/services/trash.js'
import { deleteForGood, emptyTrash } from '../electron/main/services/trash-view.js'
import { setDatePropertyValue } from '../electron/main/services/date-values.js'
import { promoteAdhocKey, unpromoteAdhocKey } from '../electron/main/services/adhoc-properties.js'
import { keepOtherDeviceText } from '../electron/main/services/text-copy.js'
import { clearGraphPositions } from '../electron/main/services/graph-kept.js'
import { fillFieldDefault } from '../electron/main/services/field-defaults.js'
import { fileCapture } from '../electron/main/services/quick-capture.js'
import { setOwnTagRole } from '../electron/main/services/own-roles.js'
import { setTagFieldSetting } from '../electron/main/services/tag-field-settings.js'
import { restoreTaskFields, setTagTask, undoTagTask } from '../electron/main/services/tag-tasks.js'
import { undoRepeat } from '../electron/main/services/task-repeat.js'
import { clearTemplateMarks, replaceTag, restoreTemplateMarks } from '../electron/main/services/tag-replace.js'
import { noteCopyTakenOut, restoreTemplateDeclines } from '../electron/main/services/template-declines.js'
import { positionAfterLast } from '../electron/main/services/positions.js'
import { addTagSlotRow } from '../electron/main/services/tag-containers.js'
import { fieldRowId } from '../electron/main/services/tag-fields.js'
import { setBlockView } from '../electron/main/services/views.js'
import { deleteRendering } from '../electron/main/services/delete-rendering.js'
import { pinBlock } from '../electron/main/services/favorites.js'
import { setBlockKind } from '../electron/main/services/search.js'
import { blockLabel } from '../electron/main/services/code-blocks.js'
import { makeKeptPage } from '../electron/main/services/keep-page.js'
import { namePlaceHere, setPlaceQuiet, stampMadeAt } from '../electron/main/services/places.js'
import {
  DAY,
  DETAIL,
  DIRECTOR,
  DONE,
  FILM,
  HOME,
  MENTION,
  NOTE_TAG,
  PERSON,
  PROJECT,
  SHARED,
  STATUS,
  STEP,
  TASK,
  TODO,
  WRITE,
  placementOf,
  storedFormula,
  BASE_SCENARIOS,
  type Check,
} from './writer-workspace.js'

const STUDIO = { lat: 41.15, lon: -8.61, accuracy: 0 }

/** The id of the place a naming made. */
function named(answer: NamedHere): string {
  if (answer.kind !== 'made') throw new Error(`no place was made: ${answer.kind}`)
  return answer.id
}

/** The cases no walk held, each named for its audit finding. */
const GAP_SCENARIOS: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after a place named, made quiet, and a row stamped with where it was made (audit W7, W9)',
    (ctx, check) => {
      const studio = named(namePlaceHere(ctx, { name: 'Studio' }, STUDIO, 100, null))
      check('a place named')
      // Outside the studio's reach, or naming would ask which place is meant.
      const room = named(namePlaceHere(ctx, { name: 'Back room' }, { ...STUDIO, lat: STUDIO.lat + 0.01 }, 20, studio))
      check('a place named within it')
      setPlaceQuiet(ctx, studio, true)
      check('quiet')
      const row = createBlock(ctx, 'Sketched here', null, HOME, 'zz')
      stampMadeAt(ctx, [row.block.id], room)
      check('a row stamped with the place it was made in')
      setPlaceQuiet(ctx, studio, false)
      check('not quiet')
    },
  ],
  [
    'after a page kept from a link, and the same link kept again (audit W9)',
    (ctx, check) => {
      makeKeptPage(ctx, {
        url: 'https://example.com/a',
        title: 'On [[keeping]] pages',
        blocks: [
          { level: 0, text: 'An opening.' },
          { level: 2, text: 'Why' },
          { level: 0, text: 'Because links rot.' },
        ],
        copy: 'assets/On keeping pages.html',
        picture: null,
        archived: ['https://archive.example/a'],
      })
      check('a page kept')
      makeKeptPage(ctx, { url: 'https://example.com/a', title: 'On keeping pages', blocks: null, copy: null, archived: [] })
      check('the same address kept again')
    },
  ],
  [
    'after a Library row named by a value and a mention dissolved, and brought back (audit W4)',
    (ctx, check) => {
      const target = createLinkTarget(ctx, 'A node made from a mention').block.id
      check('a link target made, filed in the Library')
      const director = getBlockProperties(ctx, FILM).find((p) => p.propertyId === DIRECTOR)
      addPropertyValue(ctx, director ?? { id: 'w4', blockId: FILM, propertyId: DIRECTOR }, 'A node made from a mention', target)
      updateBlock(ctx, MENTION, `Lunch, then [[id:${target}][a node made from a mention]]`, null)
      check('named by a value and a mention')
      const receipt = dissolveLibraryNode(ctx, target)
      check('dissolved: its value and its mention made plain')
      undissolveLibraryNode(ctx, receipt)
      check('brought back')
      updateBlock(ctx, MENTION, 'Lunch', null)
      check('the mention gone')
    },
  ],
  [
    "after a phone's captures filed, one of them twice (audit W3)",
    (ctx, check) => {
      const draft = {
        id: 'fa000000-0000-4000-a000-0000000000c1',
        content: 'Call the framer',
        note: 'before Friday',
        tags: ['task'],
        task: 'todo' as const,
        createdAt: Date.UTC(2026, 9, 20, 9, 14),
      }
      fileCapture(ctx, draft, { day: '2026-10-20', id: draft.id, createdAt: draft.createdAt })
      check('a capture filed under its day')
      fileCapture(ctx, draft, { day: '2026-10-20', id: draft.id, createdAt: draft.createdAt })
      check('the same capture sent again lands nothing')
      const later = {
        ...draft,
        id: 'fa000000-0000-4000-a000-0000000000c2',
        content: 'Book the train [[id:' + PROJECT + '][Project]]',
        note: '',
        tags: [],
        task: null,
        createdAt: Date.UTC(2026, 9, 18, 18, 2),
      }
      fileCapture(ctx, later, { day: '2026-10-18', id: later.id, createdAt: later.createdAt })
      check('a capture from an earlier day, the day made in date order')
    },
  ],
  [
    'after a field bound by a typed row and unbound, its tag columns reordered, its values reordered, its default filled, and a hidden field shown again (audit W5)',
    (ctx, check) => {
      const slot = addTagSlotRow(ctx, TASK, 'fields')
      check("an empty row in the tag's Fields")
      updateBlock(ctx, slot.row.block.id, 'effort', null)
      const bound = bindTypedFieldRow(ctx, slot.row.block.id)
      check('the typed row bound to a new field')
      if (bound === null) throw new Error('the typed row bound nothing')
      reorderTagProperties(ctx, 'task', [bound.defId, STATUS])
      check("the tag's columns reordered")
      updatePropertyDefinition(ctx, bound.defId, { defaultValue: 'small' })
      check('a default set')
      fillFieldDefault(ctx, bound.defId)
      check('the default filled on the tagged rows')
      unbindTypedFieldRow(ctx, bound)
      check('the binding undone')
      const list = createPropertyDefinition(ctx, 'ingredients', 'free', true).id
      const row = fieldRowId(PROJECT, list)
      const first = addPropertyValue(ctx, { id: row, blockId: PROJECT, propertyId: list }, 'flour', null)
      const second = addPropertyValue(ctx, { id: row, blockId: PROJECT, propertyId: list }, 'water', null)
      check('two values')
      reorderPropertyValues(ctx, row, [second.id, first.id])
      check('the values reordered')
      const hidden = hideBlockField(ctx, WRITE, STATUS)
      check('a field hidden')
      unhideBlockField(ctx, hidden)
      check('and shown again by its undo')
    },
  ],
  [
    'after a tick undone through its fields and a repeating tick undone (audit W6)',
    (ctx, check) => {
      setTagTask(ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
      check('the checkbox mapped onto a field')
      const ticked = setTaskState(ctx, WRITE, 'done')
      check('ticked, the field set')
      restoreTaskFields(ctx, ticked.fields)
      setTaskState(ctx, WRITE, 'todo')
      check('the tick undone')
      ctx.db.prepare("UPDATE blocks SET planning = 'SCHEDULED: <2026-09-30 Wed +1w>' WHERE id = ?").run(STEP)
      setTaskState(ctx, STEP, 'todo')
      check('a repeating task')
      const repeated = setTaskState(ctx, STEP, 'done')
      check('ticked: its dates moved on')
      if (repeated.repeat === null) throw new Error('the tick did not repeat')
      undoRepeat(ctx, repeated.repeat)
      check('the repeat undone')
    },
  ],
  [
    "after a tag with a Template and a role replaced, its copies' marks cleared and put back, its role handed on and back, and a copy taken out and brought back (audit W6)",
    (ctx, check) => {
      const proj = findOrCreateTagBlock(ctx, 'proj', Date.UTC(2026, 8, 30, 12))
      const slot = addTagSlotRow(ctx, proj, 'template')
      updateBlock(ctx, slot.row.block.id, 'Checklist', null)
      addTag(ctx, STEP, 'proj')
      addTag(ctx, PROJECT, 'proj')
      check('a tag with a Template on two rows')
      const copies = ctx.db.prepare('SELECT id FROM blocks WHERE template_source_id = ? ORDER BY rowid').pluck().all(slot.row.block.id) as string[]
      const [kept, taken] = copies
      if (kept === undefined || taken === undefined) throw new Error('the Template made no copies')
      updateBlock(ctx, kept, 'Checklist, edited', null)
      check('one copy edited')
      noteCopyTakenOut(ctx, taken)
      deleteRendering(ctx, ctx.db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(taken) as string)
      check('another taken out')
      restoreTemplateDeclines(ctx, PROJECT, [slot.row.block.id])
      check("the record put back, as a tag's undo does")
      setOwnTagRole(ctx, 'places', proj)
      check('the tag given a role')
      const replaced = replaceTag(ctx, 'proj', 'task')
      check('the tag replaced: the role handed on, the edited copy kept as its own')
      restoreTemplateMarks(ctx, replaced.marksCleared)
      check('the marks put back')
      setOwnTagRole(ctx, 'places', null)
      check('the role taken away')
      clearTemplateMarks(ctx, [kept])
      check("a copy's marks cleared")
    },
  ],
  [
    'after a page restored from a version, the restore undone and done again (audit W2)',
    (ctx, check) => {
      // The version: the workspace as the files hold it now, read into an index of its own.
      const version = new Database(':memory:')
      try {
        version.pragma('foreign_keys = ON')
        runMigrations(version)
        seedIfNeeded(version)
        loadWorkspace(version, serializeWorkspace(ctx.db))
        updateBlock(ctx, STEP, 'A step, rewritten', null)
        createBlock(ctx, 'Added since', null, PROJECT, 'zz')
        deleteRendering(ctx, placementOf(ctx.db, DETAIL, STEP))
        setBlockNote(ctx, PROJECT, 'A note written since.')
        check('the page changed since the version')
        const receipt = restoreVersion(ctx, version, PROJECT)
        check('restored: text back, the removed row back, the row added since kept')
        applyRestoreReceipt(ctx, receipt, 'before')
        check('the restore undone')
        applyRestoreReceipt(ctx, receipt, 'after')
        check('the restore done again')
      } finally {
        version.close()
      }
    },
  ],
  [
    'after an edit of several ops made at the key, and the row it made trashed and restored by another (audit W11)',
    (ctx, check) => {
      const at = Date.UTC(2026, 9, 1, 9)
      const slot = (block: string, parent: string) =>
        ctx.db.prepare('SELECT id, position FROM placements WHERE block_id = ? AND parent_id = ?').get(block, parent) as { id: string; position: string }
      const made = { blockId: newBlockId(at), placementId: randomUUID() }
      const step = slot(STEP, PROJECT)
      applyOutlineEdit(ctx, {
        ops: [
          { kind: 'create', ...made, parentId: PROJECT, position: 'zz', content: 'Made at the key', at, task: 'todo' },
          { kind: 'text', blockId: STEP, content: 'A step, retitled', before: 'A step', at },
          { kind: 'task', blockId: WRITE, before: 'todo', after: 'done', at },
          { kind: 'move', placementId: step.id, blockId: STEP, from: { parentId: PROJECT, position: step.position }, to: { parentId: HOME, position: 'a0' } },
        ],
      })
      check('an edit of four ops: a row made, a text, a tick, a move')
      applyOutlineEdit(ctx, { ops: [{ kind: 'trash', blockId: made.blockId, placementId: made.placementId, parentId: PROJECT }] })
      check('the row made trashed at the key')
      applyOutlineEdit(ctx, { ops: [{ kind: 'restore', blockId: made.blockId, placementId: made.placementId, parentId: PROJECT, position: 'zz' }] })
      check('and restored by its undo')
    },
  ],
  [
    'after a move that fills a field from the row above and is undone, a value rebound to a node brought back from the Trash, and a row made under a tag whose rows take a child tag (audit W12)',
    (ctx, check) => {
      updatePropertyDefinition(ctx, STATUS, { fromParent: true })
      const project = getBlockProperties(ctx, PROJECT).find((p) => p.propertyId === STATUS)
      addPropertyValue(ctx, project ?? { id: 'w12a', blockId: PROJECT, propertyId: STATUS }, 'Done', DONE)
      check('a field set to fill from the row above')
      const moved = moveFilling(ctx, placementOf(ctx.db, WRITE, HOME), PROJECT, 'zz', false, false, { fill: 'token-1' })
      check('a row moved under a parent holding a value: filled')
      moveFilling(ctx, moved.id, HOME, 'a1', false, false, { unfill: 'token-1' })
      check('moved back: the fill taken away')
      const value = addPropertyValue(ctx, { id: 'w12b', blockId: STEP, propertyId: STATUS }, 'Done', DONE)
      trashBlock(ctx, TODO)
      check('an option trashed')
      rebindValue(ctx, value.id, TODO, 'Todo', true, { back: 'Todo' })
      check('a value rebound to it: the option brought back from the Trash')
      setTagChildTag(ctx, TASK, NOTE_TAG)
      const child = createBlock(ctx, 'A row under a task', null, WRITE, 'zz')
      applyChildTags(ctx, WRITE, child.block.id)
      check('a row made under a tagged row, given the child tag after')
    },
  ],
  [
    "after a tag's Template made, edited, added to and nested under, its tag put on rows, taken off and put on again, and a Template row taken away (audit W10)",
    (ctx, check) => {
      const proj = findOrCreateTagBlock(ctx, 'proj', Date.UTC(2026, 8, 30, 12))
      const slot = addTagSlotRow(ctx, proj, 'template')
      const first = slot.row.block.id
      updateBlock(ctx, first, 'Checklist', null)
      check("a Template row, in the tag's Template")
      addTag(ctx, STEP, 'proj')
      addTag(ctx, PROJECT, 'proj')
      check('the tag put on two rows: a copy on each')
      updateBlock(ctx, first, 'Checklist, second draft', null)
      check("the Template row's text edited: the copies follow")
      const second = createBlock(ctx, 'Sign-off', null, slot.containerId, positionAfterLast(ctx.db, slot.containerId)).block.id
      check('a Template row added after the copies: the carriers get one')
      createBlock(ctx, 'Sub item', null, first, 'a0')
      check('a row nested under a Template row: copied under each copy')
      removeTag(ctx, STEP, 'proj')
      check('the tag taken off a row')
      addTag(ctx, STEP, 'proj')
      check('and put on again')
      deleteRendering(ctx, placementOf(ctx.db, second, slot.containerId))
      check('a Template row taken away')
    },
  ],
  [
    'after the connection runs a step of ops, and another undoes it (audit W1)',
    (ctx, check) => {
      const steps: WorkspaceOp[] = [
        { op: 'add', parent: HOME, text: 'Made by an app', as: 'made', tags: ['task'], note: 'a note' },
        { op: 'add', parent: '$made', text: 'Its first row', created: '2026-09-01 08:30' },
        { op: 'text', id: PROJECT, text: 'Project, retitled' },
        { op: 'note', id: PROJECT, note: 'Why this matters.' },
        { op: 'tag', id: PROJECT, tag: 'task' },
        { op: 'untag', id: WRITE, tag: 'task' },
        { op: 'tick', id: WRITE, on: '2026-09-30 17:00' },
        { op: 'untick', id: WRITE },
        { op: 'define', tag: 'task', field: 'effort', type: 'free', multi: false, options: ['small', 'large'] },
      ]
      applyStepOps(ctx, steps, 'Notes app')
      check('a step of ops run as an app')
      const made = ctx.db.prepare("SELECT id FROM blocks WHERE content = 'Made by an app'").pluck().get() as string
      applyStepOps(
        ctx,
        [
          { op: 'field', id: made, field: 'effort', value: 'small' },
          { op: 'unfield', id: made, field: 'effort' },
        ],
        'Notes app',
      )
      check('a field written and cleared')
      applyStepOps(ctx, [{ op: 'trash', id: made }], null)
      check('its row trashed, as an undo does')
      applyStepOps(ctx, [{ op: 'bring-back', id: made }], 'Notes app')
      check('and brought back, as a redo does')
    },
  ],
  [
    'after the connection gives a row one link to a node in another place, undone and redone (backlog #1914)',
    (ctx, check) => {
      const row = newBlockId()
      applyStepOps(ctx, [{ op: 'add', parent: PROJECT, text: 'Someone to call', id: row }], 'Notes app')
      check('a row made by an app')
      // The step edit_node records: the row made a place of the node it now links to, as its blur makes it.
      const redo: WorkspaceOp[] = [
        { op: 'text', id: row, text: formatOrgLink(PERSON, 'Ana') },
        { op: 'clone', id: row },
      ]
      const undo: WorkspaceOp[] = [
        { op: 'remove', id: PERSON, from: PROJECT },
        { op: 'bring-back', id: row },
        { op: 'text', id: row, text: 'Someone to call' },
      ]
      applyStepOps(ctx, redo, 'Notes app')
      check('its text made one link to a node in another place, and the row a place of it')
      applyStepOps(ctx, undo, null)
      check('undone: the place taken away, and the row back')
      applyStepOps(ctx, redo, 'Notes app')
      check('and redone')
    },
  ],
  [
    'after a row another row links to given one link to a node in another place, as its blur leaves it (backlog #1948)',
    (ctx, check) => {
      const row = createBlock(ctx, 'Someone to call', null, PROJECT, 'zz').block.id
      createBlock(ctx, `Ask ${formatOrgLink(row, 'Someone to call')} about lunch`, null, HOME, 'zz')
      check('a row, and a row that links to it')
      updateBlock(ctx, row, formatOrgLink(PERSON, 'Ana'), null)
      check('its text made one link to a node in another place')
      convertToClone(ctx, placementOf(ctx.db, row, PROJECT), PERSON)
      check('its blur')
    },
  ],
]

// The calls that change many rows at once, and the ones undoing them (audit W26): each walk holds the saves, the
// change sets, the kept lists, the Graph, the document and the devices to them after each step.
const MANY_ROWS: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after rows trashed in one call, some brought back in one call, and the trash emptied (audit W26)',
    (ctx, check) => {
      const rows = ['one', 'two', 'three'].map((text, i) => createBlock(ctx, `Row ${text}`, null, HOME, `zz${String(i)}`).block.id)
      check('three rows made')
      trashBlocks(ctx, rows)
      check('three rows trashed in one call')
      restoreBlocks(ctx, rows.slice(0, 2))
      check('two brought back in one call')
      trashBlocks(ctx, rows.slice(0, 2))
      check('the two trashed again in one call')
      emptyTrash(ctx)
      check('the trash emptied')
    },
  ],
  [
    'after a tag taken off many rows in one call and put back on them in one call (audit W26)',
    (ctx, check) => {
      const rows = ['one', 'two', 'three'].map((text, i) => createBlock(ctx, `Row ${text}`, null, HOME, `zz${String(i)}`).block.id)
      for (const id of rows) addTag(ctx, id, 'idea')
      check('a tag on three rows')
      const taken = removeTagFromBlocks(ctx, 'idea', rows)
      check('the tag taken off all three in one call')
      putTagBackOnBlocks(
        ctx,
        'idea',
        rows.map((blockId, i) => ({ blockId, ...(taken[i] === undefined ? {} : { boxes: taken[i] }) })),
      )
      check('the tag put back on all three in one call')
    },
  ],
  [
    'after a tag put on many rows in one call, and a property set on them and undone in one call each (backlog #112)',
    (ctx, check) => {
      const rows = ['one', 'two', 'three'].map((text, i) => createBlock(ctx, `Trip ${text}`, null, HOME, `zy${String(i)}`).block.id)
      addTagToBlocks(ctx, 'voyage', rows.slice(0, 2))
      check('a tag on two rows in one call')
      const mode = createPropertyDefinition(ctx, 'Mode', 'free', false).id
      addTagProperty(ctx, 'voyage', mode)
      const first = present(rows[0])
      addPropertyValue(ctx, { id: fieldRowId(first, mode), blockId: first, propertyId: mode }, 'row', null)
      check('a value on the first')
      const set = setFieldOnBlocks(ctx, { propertyId: mode, blockIds: rows, value: 'sail', refBlockId: null })
      check('a property set on the two that have it')
      undoSetFieldOnBlocks(ctx, set)
      check('the property set undone')
    },
  ],
  [
    'after a tag’s checkbox setting undone from its receipt (audit W26)',
    (ctx, check) => {
      const set = setTagTask(ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
      check('the checkbox mapped onto a field')
      undoTagTask(ctx, TASK, set)
      check('the setting undone')
      const cleared = setTagTask(ctx, TASK, null)
      check('the setting cleared')
      undoTagTask(ctx, TASK, cleared)
      check('the clearing undone')
    },
  ],
  [
    'after a value removed and brought back, and a field deleted (audit W26)',
    (ctx, check) => {
      const status = getBlockProperties(ctx, WRITE).find((p) => p.propertyId === STATUS)
      if (status === undefined) throw new Error('no status row')
      addPropertyValue(ctx, status, 'Done', DONE)
      const done = getBlockProperties(ctx, WRITE).find((p) => p.propertyId === STATUS)?.values[0]
      if (done === undefined) throw new Error('the value was not made')
      const removed = removeValue(ctx, done.id, true)
      check('a value removed')
      restoreRemovedValue(ctx, status, done.value, done.refBlockId, removed.trashed ?? '')
      check('the removal undone')
      const due = createPropertyDefinition(ctx, 'due', 'free', false)
      check('a field made')
      deletePropertyDefinition(ctx, due.id)
      check('the field deleted')
    },
  ],
  [
    'after a mention linked, a place made a wrapper, and the Graph’s places cleared (audit W26)',
    (ctx, check) => {
      updateBlock(ctx, STEP, 'Lunch with Ana soon', null)
      check('a row naming Ana')
      linkUnlinkedMention(ctx, STEP, PERSON)
      check('the mention linked')
      // A wrapper with nothing under it is read back as a place of its node, so one row goes under it.
      const wrapper = reifyPlacementToWrapper(ctx, placementOf(ctx.db, DETAIL, HOME))
      createBlock(ctx, 'Under the wrapper', null, wrapper.block.id, 'a0')
      check('a place made a wrapper, with a row under it')
      clearGraphPositions(ctx)
      check('the Graph’s places cleared')
    },
  ],
  [
    'after fields holding values go to the Trash, a field is made again under one’s name, and that one comes back (backlog #1366)',
    (ctx, check) => {
      // A name with no slug, which the files once named `prop@<id>`; a name #task binds, which a list sorts by.
      // Each value names a node: a value of its own text loads back as a block with an id (saved-files-load).
      const star = createPropertyDefinition(ctx, '⭐', 'free', false).id
      const venue = createPropertyDefinition(ctx, 'Venue', 'free', false).id
      addTagProperty(ctx, 'task', venue)
      addPropertyValue(ctx, { id: fieldRowId(STEP, star), blockId: STEP, propertyId: star }, 'Done', DONE)
      addPropertyValue(ctx, { id: fieldRowId(WRITE, venue), blockId: WRITE, propertyId: venue }, 'Todo', TODO)
      addPropertyValue(ctx, { id: fieldRowId(PROJECT, venue), blockId: PROJECT, propertyId: venue }, 'Done', DONE)
      setBlockView(ctx, HOME, {
        sort: { by: 'field', propertyId: venue, desc: false },
        groupPropertyId: null,
        hideDone: false,
        showFields: [star],
        showPath: false,
      })
      check('two fields holding values, a list sorted by one and showing the other')
      deletePropertyDefinition(ctx, star)
      trashBlock(ctx, venue)
      check('both fields in the Trash')
      const again = createPropertyDefinition(ctx, 'Venue', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(PERSON, again), blockId: PERSON, propertyId: again }, 'Todo', TODO)
      check('a field made again under the name of one in the Trash')
      trashBlock(ctx, again)
      restoreBlocks(ctx, [venue])
      check('the new one in the Trash, the first one back')
    },
  ],
  [
    'after a field holding a value goes to the Trash, a live field takes its name, and the first one comes back under the next free name (backlog #1375)',
    (ctx, check) => {
      const room = createPropertyDefinition(ctx, 'Room', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(WRITE, room), blockId: WRITE, propertyId: room }, 'Todo', TODO)
      trashBlock(ctx, room)
      check('a field holding a value in the Trash')
      const again = createPropertyDefinition(ctx, 'Room', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(PERSON, again), blockId: PERSON, propertyId: again }, 'Done', DONE)
      check('a live field made under its name')
      restoreBlocks(ctx, [room])
      check('the first one back as Room 2')
    },
  ],
  [
    'after a field holding a value goes to the Trash, a field of its name takes a value on that row, another is renamed onto the name there, and the first is deleted for good (backlog #1374)',
    (ctx, check) => {
      const hall = createPropertyDefinition(ctx, 'Hall', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(WRITE, hall), blockId: WRITE, propertyId: hall }, 'Todo', TODO)
      trashBlock(ctx, hall)
      check('a field holding a value in the Trash')
      const again = createPropertyDefinition(ctx, 'Hall', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(WRITE, again), blockId: WRITE, propertyId: again }, 'Done', DONE)
      check('a field of its name holding a value on the same row')
      trashBlock(ctx, again)
      const stage = createPropertyDefinition(ctx, 'Stage', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(WRITE, stage), blockId: WRITE, propertyId: stage }, 'Todo', TODO)
      updatePropertyDefinition(ctx, stage, { name: 'Hall' })
      check('both in the Trash, a third field renamed onto their name on that row')
      deleteForGood(ctx, [hall])
      check('the first deleted for good, joined to the live field of its name')
    },
  ],
]

// The last write paths no walk ran (audit W26): a Date value set, a key left by a field gone for good made a field
// and undone, and another computer's text kept beside a row, as a row being typed in keeps it.
const LAST_PATHS: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after a Date value set to a moment, then to a day repeating weekly (audit W26)',
    (ctx, check) => {
      const when = createPropertyDefinition(ctx, 'When', 'date', false).id
      // As the window makes one: an empty value from the field's + row, then the day its picker sets.
      const value = addPropertyValue(ctx, { id: fieldRowId(STEP, when), blockId: STEP, propertyId: when }, '', null).id
      setDatePropertyValue(ctx, value, '2026-11-05')
      check('a Date value on a row')
      setDatePropertyValue(ctx, value, '2026-11-06T09:30')
      check('the value set to a moment')
      setDatePropertyValue(ctx, value, '2026-11-07', '+1w')
      check('the value set to a day, repeating weekly')
    },
  ],
  [
    'after a field gone for good leaves its key on a row, the key is made a field, and that is undone (audit W26)',
    (ctx, check) => {
      const mood = createPropertyDefinition(ctx, 'Mood', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(WRITE, mood), blockId: WRITE, propertyId: mood }, 'Todo', TODO)
      check('a field holding a value')
      deletePropertyDefinition(ctx, mood)
      emptyTrash(ctx)
      check('the field gone for good, its key left on the row')
      const promoted = promoteAdhocKey(ctx, 'Mood')
      check('the key made a field')
      unpromoteAdhocKey(ctx, promoted)
      check('the key a field no more')
    },
  ],
  [
    'after another computer’s text kept beside a row (audit W26)',
    (ctx, check) => {
      keepOtherDeviceText(ctx, STEP, 'Lunch, as the other computer has it')
      check('the other text kept beside the row')
    },
  ],
  // A value made in its field, as a cell makes one, so its node has one id on every computer: the film's director,
  // seeded from its own line, has another on each, and a row made under it is the writer's alone (W14).
  [
    'after a value with one row, the row deleted, and the value’s text written over with a link (backlog #70)',
    (ctx, check) => {
      const director = createBlock(ctx, 'A director', null, null, '').block.id
      const value = addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'A director', director).id
      const row = createBlock(ctx, 'a row under the value', null, director, 'a0').block.id
      check('a row under the value')
      deleteRendering(ctx, placementOf(ctx.db, row, director))
      check('its row deleted, in the Trash')
      updateBlock(ctx, director, `[[id:${PROJECT}][Project]]`, null)
      check('the value’s text written over with a link')
      // A text that is one link binds the value to its node, here with no text handed over: the old node goes to the Trash with its row.
      const left = rebindValue(ctx, value, PROJECT, 'Project', false)
      check('the value bound to the link’s node, as leaving the cell binds it')
      // The cell's one step, the typing and the rebind, undone as it replays backwards (backlog #1928): the value
      // bound back to its node exactly, the node holding the link still, then the typing taken back.
      rebindValue(ctx, value, director, '', left.trashed !== null, { back: left.replaced ?? null, exact: true })
      updateBlock(ctx, director, 'A director', null)
      check('undone: the value back on its node, as it was before the typing')
    },
  ],
  [
    'after a value with one row, the row deleted, a link typed over the value and the cell left, undone, done again and restored (backlog #70)',
    (ctx, check) => {
      const director = createBlock(ctx, 'A director', null, null, '').block.id
      const value = addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'A director', director).id
      const row = createBlock(ctx, 'a row under the value', null, director, 'a0').block.id
      check('a row under the value')
      deleteRendering(ctx, placementOf(ctx.db, row, director))
      updateBlock(ctx, director, `[[id:${PROJECT}][Project]]`, null)
      check('its row deleted, the value’s text written over with a link')
      // As leaving the cell does (`PropertyValueOutlineItem`'s blur), the text it held when entered handed over, as a pick hands it.
      const left = rebindValue(ctx, value, PROJECT, 'Project', false, { entered: 'A director' })
      check('the cell left: the old value in the Trash as it was entered, its row under it')
      // Undone and done again as the cell's one step replays, the typing in it (backlog #1928).
      rebindValue(ctx, value, director, '', true, { back: left.replaced ?? null, exact: true })
      updateBlock(ctx, director, 'A director', null)
      check('undone: the old value back in its field')
      updateBlock(ctx, director, `[[id:${PROJECT}][Project]]`, null)
      rebindValue(ctx, value, PROJECT, 'Project', false, { entered: 'A director' })
      check('done again')
      restoreFromTrash(ctx, director)
      check('the old value restored to the Library, its row still in the Trash')
    },
  ],
  // The Trash's Restore puts back what a Delete everywhere made plain, and a
  // value's entry keeps its row and field (docs/plans/restore-puts-links-back.md).
  [
    'after a node deleted everywhere, a mention edited, its Restore from the Trash, undone and done again',
    (ctx, check) => {
      const one = createBlock(ctx, `See [[id:${SHARED}][A shared node]] first`, null, HOME, 'zx').block.id
      createBlock(ctx, `And [[id:${SHARED}][A shared node]] again`, null, HOME, 'zy')
      addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'A shared node', SHARED)
      check('two mentions and a value of a Library node')
      dissolveLibraryNode(ctx, SHARED)
      check('deleted everywhere, its record on its trash row')
      updateBlock(ctx, one, 'See A shared node first, edited', null)
      check('a mention edited since')
      const r = restoreFromTrash(ctx, SHARED)
      check('restored, the unchanged mention and the value pointed back')
      unrestoreFromTrash(ctx, { blockId: SHARED, relinked: r.relinked, from: r.from })
      check('the Restore undone, the record back')
      restoreFromTrash(ctx, SHARED)
      check('restored again')
    },
  ],
  [
    'after a value made in its field and removed to the Trash, its Restore undone and done again, and a typed value a pick replaced',
    (ctx, check) => {
      const node = createBlock(ctx, 'A director who went', null, null, '').block.id
      const value = addPropertyValue(ctx, { id: fieldRowId(PROJECT, DIRECTOR), blockId: PROJECT, propertyId: DIRECTOR }, 'A director who went', node).id
      check('a value made in its field')
      removeValue(ctx, value, true)
      check('removed to the Trash, its row and field kept')
      const r = restoreFromTrash(ctx, node)
      check('restored to the Library')
      unrestoreFromTrash(ctx, { blockId: node, relinked: r.relinked, from: r.from })
      check('the Restore undone, its row and field back')
      restoreFromTrash(ctx, node)
      check('restored again')
      const typed = createBlock(ctx, 'Typed before a pick', null, null, '').block.id
      const second = addPropertyValue(ctx, { id: fieldRowId(STEP, DIRECTOR), blockId: STEP, propertyId: DIRECTOR }, 'Typed before a pick', typed).id
      check('a second value typed in its field')
      rebindValue(ctx, second, PERSON, 'Ana', false, { entered: 'Typed before a pick' })
      check('a pick replaced it, its node in the Trash with its row and field')
    },
  ],
]

/**
 * What the load walk found once the Trash's Restore joined it (2026-12-23,
 * docs/plans/restore-puts-links-back.md): after each case's last step the
 * index held what a load of the files it saved doesn't build. All four are
 * fixed and pass everywhere: Delete everywhere's plain node keeps a value's
 * own label (backlog #1809) and a code block's lines (#1810), a pin taken
 * off a row whose one place is under a deleted row leaves it in the Trash
 * with that row (#1811), and a node living in one field alone keeps the own
 * label its holder's value shows it under (#1862, the long walk's seed 15).
 */
const WALK_FINDS: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after a value labelled other than its node, the node deleted everywhere',
    (ctx, check) => {
      addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'Another name for it', SHARED)
      check('a value naming the node under another label')
      dissolveLibraryNode(ctx, SHARED)
      check('deleted everywhere: the plain node holds the node’s name, the value its own label')
    },
  ],
  [
    'after a code block of three lines, named by a value, deleted everywhere',
    (ctx, check) => {
      setBlockKind(ctx, SHARED, 'code')
      updateBlock(ctx, SHARED, 'first line\n  * a list item\nlast line\n', null)
      addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'first line\n  * a list item\nlast line\n', SHARED)
      check('a value naming a code block')
      dissolveLibraryNode(ctx, SHARED)
      check('deleted everywhere: the plain node holds the three lines, as a row')
    },
  ],
  [
    'after a pinned row under a deleted row, a pinned row under it placed there too, and the first one’s pin taken away',
    (ctx, check) => {
      const row = createBlock(ctx, 'A row its pin keeps', null, STEP, 'zz').block.id
      pinBlock(ctx, row)
      const under = createBlock(ctx, 'A tagged row under it', null, row, 'a0').block.id
      addTag(ctx, under, 'task')
      const further = createBlock(ctx, 'A pinned row further down', null, under, 'a0').block.id
      pinBlock(ctx, further)
      createPlacement(ctx, further, row, 'a1')
      check('a row under the step, kept by its pin, with rows under it')
      trashBlock(ctx, STEP)
      check('the step deleted, the row kept by its pin')
      deleteRendering(ctx, placementOf(ctx.db, row, FAVORITES_BLOCK_ID))
      check('its pin taken away: its one place is under the deleted step')
    },
  ],
  // A node with no place of its own is written in full under its first holder, whose value's own label its heading
  // can't hold: the drawer keeps it as `:VALUE_LABEL:` (#1862).
  [
    'after a value typed in its field, picked by another row under a label of its own, and taken out of the first (#1862)',
    (ctx, check) => {
      const field = (holder: string) => ({ id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR })
      const kettle = createBlock(ctx, 'Kettle', null, null, '').block.id
      const typed = addPropertyValue(ctx, field(STEP), 'Kettle', kettle).id
      addPropertyValue(ctx, field(DETAIL), 'The old kettle', kettle)
      check('a value typed in its field, and picked by another row under a label of its own')
      removeValue(ctx, typed, true)
      check('the typed value taken out: the node lives in the other row’s field alone, under that label')
    },
  ],
  // A value with no row of its own lives under the holder whose id sorts first outside its own subtree: a row under
  // it that holds it is passed over until it moves out, and with no holder outside left the Library files it (#1993, #1994).
  [
    'after a value held by a row under it, its first holder cleared, that row moved out, and the last holder outside cleared (#1993)',
    (ctx, check) => {
      const field = (holder: string) => ({ id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR })
      const first = addPropertyValue(ctx, field(STEP), 'Brief', null)
      const brief = present(first.refBlockId)
      const inside = createBlock(ctx, 'Part of the brief', null, brief, 'a0')
      const insideValue = addPropertyValue(ctx, field(inside.block.id), 'Brief', brief).id
      const detail = addPropertyValue(ctx, field(DETAIL), 'Brief', brief).id
      check('a value held by its first holder, a row under it and another row')
      removeValue(ctx, first.id, true)
      check('its first holder cleared: the row under it is passed over, though its id sorts first')
      movePlacement(ctx, inside.placement.id, DAY, 'zz')
      check('that row moved to a day: the value lives under it now')
      addPropertyValue(ctx, field(createBlock(ctx, 'Another part', null, brief, 'a1').block.id), 'Brief', brief)
      removeValue(ctx, detail, true)
      removeValue(ctx, insideValue, true)
      check('the last holder outside cleared: the Library files it')
    },
  ],
  // A field's drawer writes the tags with a heading of their own before those with a switch alone, and a load
  // numbers them so, whatever order they came in. The join walk met a merge that numbered them otherwise (#1940).
  [
    'after a field switched on for a tag alone, given a heading on another tag, and the first given a heading too (#1940)',
    (ctx, check) => {
      setTagFieldSetting(ctx, STATUS, 'idea', { partOf: true })
      check('a switch alone on a tag')
      setTagFieldSetting(ctx, STATUS, 'note', { inverseName: 'Meetings' })
      check('a heading on another tag, which the drawer writes first')
      setTagFieldSetting(ctx, STATUS, 'idea', { inverseName: 'Ideas' })
      check('the first given a heading too, after the other’s')
    },
  ],
  // A day the files leave out, which a place in the Trash names, is in no record of what the files leave out: the next
  // open keeps it for the row to go back to. A later save that left its month's file alone read it as written, so the
  // trashed day after it named it as its neighbour (#1944, the walk's seed 1). A link to the empty day writes it with no
  // write to the day, and the trash file has to hear it (#1944, the widened walk's seed 0).
  [
    'after a day’s one row trashed, the day after it trashed, a row elsewhere trashed, and a link to the empty day typed and taken away (#1944)',
    (ctx, check) => {
      const day = (d: number) => getOrCreateDate(ctx, 2026, 10, d).dayId
      const rowOn = (d: number, text: string) => createBlock(ctx, text, null, day(d), 'a0').block.id
      rowOn(3, 'Plan the week')
      const errand = rowOn(4, 'Return the books')
      rowOn(5, 'Review the notes')
      const draft = createBlock(ctx, 'A draft', null, HOME, 'zz').block.id
      const note = createBlock(ctx, 'A note', null, HOME, 'zz1').block.id
      check('three days with a row each')
      trashBlock(ctx, errand)
      check('a day’s one row to the Trash: the files leave the day out, the Trash keeps its date')
      trashBlock(ctx, day(5))
      check('the day after it to the Trash, after the day before the empty one')
      trashBlock(ctx, draft)
      check('a row elsewhere to the Trash, its month’s file left alone: the day still after the day before the empty one')
      updateBlock(ctx, note, `See [[id:${day(4)}][4 October]]`, null)
      check('a link to the empty day: the files hold the day again, and the trashed day goes back after it')
      updateBlock(ctx, note, 'A note', null)
      check('the link taken away: the files leave the day out again')
    },
  ],
]

/**
 * A row's kind changed while a value names it under a label of its own that
 * the row's name under the new kind equals: the label follows the row from
 * then on, stored empty, as a load of the files reads it (backlog #1730). By
 * the kind alone, as the writer's walk and a code block's menu change it, and
 * with the text in one write, as the window makes a formula and unmakes it.
 */
const KIND_CHANGES: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after values labelled as the name a row takes when its kind changes, by its kind alone and with its text (#1730)',
    (ctx, check) => {
      const field = (holder: string) => ({ id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR })
      const made = (text: string, kind: string | null) => {
        const id = createBlock(ctx, text, null, HOME, 'zz').block.id
        if (kind !== null) setBlockKind(ctx, id, kind)
        return id
      }
      const kindAndText = (id: string, content: string, before: BlockKind | null, after: BlockKind | null) => {
        const was = ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
        applyOutlineEdit(ctx, { ops: [{ kind: 'text', blockId: id, content, before: was, at: Date.now(), rowKind: { before, after } }] })
      }
      // Each row keeps the kind it ends with, so a load of the files at the end reads every label.
      const condition = made(storedFormula('=IF(x="203";1;0)'), null)
      addPropertyValue(ctx, field(STEP), 'IF(x="203";1;0)', condition)
      const rate = made('Rate =1+2', FORMULA_KIND)
      addPropertyValue(ctx, field(DETAIL), 'Rate =1+2', rate)
      const share = made('Share =1/2', null)
      addPropertyValue(ctx, field(PROJECT), 'Share', share)
      const total = made('Total =3', FORMULA_KIND)
      addPropertyValue(ctx, field(PERSON), 'Sum', total)
      check('four values, each labelled as the name its row takes when its kind changes')
      setBlockKind(ctx, condition, FORMULA_KIND)
      check('a plain row holding a formula’s text made a formula by its kind alone: its label is its name')
      setBlockKind(ctx, rate, null)
      check('a formula made a plain row by its kind alone: its label is its name')
      kindAndText(share, 'Share =1/2', null, FORMULA_KIND)
      check('a plain row made a formula with its text as it stands, in one write')
      kindAndText(total, 'Sum', FORMULA_KIND, null)
      check('a formula made a plain row with a new text, in one write')
    },
  ],
]

/**
 * Labels whose characters form Org's markup, which Aleph writes as plain
 * text (backlog #1836): a formula, a plain row holding a formula's text and a
 * row whose text holds `*…*` typed as text, each mentioned from a row, named
 * by a value and placed by a link line, and values whose labels of their own
 * are such text. A load reads each label as written.
 */
const LABEL_MARKUP: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after labels whose characters form Org markup, each mentioned, valued and placed (#1836)',
    (ctx, check) => {
      const nodes: ReadonlyArray<readonly [text: string, kind: BlockKind | null, holder: string]> = [
        [storedFormula('=IF(x="203";1;0)'), FORMULA_KIND, STEP],
        [storedFormula('=IF(x="203";1;0)'), null, DETAIL],
        [textToContent('a *starred* word and C++ vs +C+', FILE_FORMULA_OPTIONS), null, PROJECT],
      ]
      for (const [text, kind, holder] of nodes) {
        const id = createBlock(ctx, text, null, HOME, 'zz').block.id
        if (kind !== null) setBlockKind(ctx, id, kind)
        const label = blockLabel(text, kind)
        createBlock(ctx, `see ${formatOrgLink(id, label)} here`, null, HOME, 'zz')
        addPropertyValue(ctx, { id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR }, label, id)
        createPlacement(ctx, id, PERSON, 'zz')
      }
      check('three labels holding markers, each in a mention, a value and a link line')
      for (const own of ['=IF(x="203";1;0)', 'a *starred* word', 'C++ vs +C+']) {
        addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, own, PERSON)
      }
      check('three values naming one row, each with a label of its own holding markers')
    },
  ],
]

/**
 * A typed value's node, with a row under it, placed under a row and taken
 * away again (backlog #1879, docs/plans/value-placement-lines.md). The node
 * lives in its field alone, its heading and its row under its holder's
 * Properties outline. A place under a row has the Library file it, and its
 * heading with its row moves there. The place deleted, the heading and its
 * row come back under the holder's Properties outline.
 */
const VALUE_PLACED: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  [
    'after a typed value’s node, with a row under it, placed under a row and its place taken away (#1879)',
    (ctx, check) => {
      const node = createBlock(ctx, 'A slow first act', null, null, '').block.id
      addPropertyValue(ctx, { id: fieldRowId(STEP, DIRECTOR), blockId: STEP, propertyId: DIRECTOR }, 'A slow first act', node)
      createBlock(ctx, 'the kitchen scene', null, node, 'a0')
      check('a typed value with a row under it, living in its field alone')
      createPlacement(ctx, node, PROJECT, 'zz')
      check('its node placed under a row: the heading and its row in the Library')
      deleteRendering(ctx, placementOf(ctx.db, node, PROJECT))
      check('the place taken away: the heading and its row back under the holder’s Properties outline')
    },
  ],
  [
    'after a row under a typed value’s node tagged, then pinned: one heading each time (#1930)',
    (ctx, check) => {
      const node = createBlock(ctx, 'A long last shot', null, null, '').block.id
      addPropertyValue(ctx, { id: fieldRowId(STEP, DIRECTOR), blockId: STEP, propertyId: DIRECTOR }, 'A long last shot', node)
      const row = createBlock(ctx, 'the station scene', null, node, 'a0').block.id
      check('a row under a typed value')
      addTag(ctx, row, 'task')
      check('the row tagged: its heading in the Library, a line under the value')
      removeTag(ctx, row, 'task')
      check('the tag taken off: its heading back under the value')
      pinBlock(ctx, row)
      check('the row pinned: its heading under the value, a line in Favorites')
    },
  ],
  [
    'after a typed value’s node made a formula, then a code block: the value goes by its node’s label (#1930)',
    (ctx, check) => {
      const node = createBlock(ctx, 'The running cost', null, null, '').block.id
      addPropertyValue(ctx, { id: fieldRowId(STEP, DIRECTOR), blockId: STEP, propertyId: DIRECTOR }, 'The running cost', node)
      check('a typed value')
      setBlockKind(ctx, node, FORMULA_KIND)
      updateBlock(ctx, node, storedFormula('Cost =40*3'), null)
      check('the value made a formula with a name')
      updateBlock(ctx, node, storedFormula(`=IF([[id:${STEP}][x]]="3";1;0)`), null)
      check('the formula with no name, holding a link')
      setBlockKind(ctx, node, 'code')
      updateBlock(ctx, node, 'total = 40 * 3\n', null)
      check('the value made a code block')
    },
  ],
]

/** The writer's cases, then the gaps' and the many-row calls'. */
export const SCENARIOS = [
  ...BASE_SCENARIOS,
  ...GAP_SCENARIOS,
  ...MANY_ROWS,
  ...LAST_PATHS,
  ...WALK_FINDS,
  ...KIND_CHANGES,
  ...LABEL_MARKUP,
  ...VALUE_PLACED,
] as const
