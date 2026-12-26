// The org writer's workspace, its cases and its random walk (P2,
// docs/plans/p2-saves-write-what-changed.md), shared with the change sets'
// test (EA6, docs/plans/ea6-every-write-says-what-it-changed.md): every
// write the writer is held to after each step, a change set is held to as
// well. Each case drives the services and calls `check` after each step.

import type { Database } from 'better-sqlite3'
import { vi } from 'vitest'
import {
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  FILE_FORMULA_OPTIONS,
  FORMULA_KIND,
  LIBRARY_BLOCK_ID,
  dayBlockId,
  formulaStoredText,
  monthBlockId,
  present,
  textToContent,
  yearBlockId,
  type PasteReceipt,
  type RelabelReceipt,
} from '@aleph/shared'
import { getBlock } from '../electron/main/services/block-reads.js'
import { getOrCreateDate } from '../electron/main/services/calendar-dates.js'
import { cloneAsTheAppDoes } from './walk-clones.js'
import { placeOnDay } from '../electron/main/services/place-on-day.js'
import { addTag, deleteTag, removeTag, renameTag } from '../electron/main/services/tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from '../electron/main/services/block-edits.js'
import { addTagProperty, removeTagProperty, updateTagPropertyRequired } from '../electron/main/services/tag-schema.js'
import { addPropertyValue, getBlockProperties, removePropertyValue, showBlockField } from '../electron/main/services/block-properties.js'
import { createPropertyDefinition, updatePropertyDefinition } from '../electron/main/services/property-definitions.js'
import type { Ctx } from '../electron/main/services/context.js'
import { setCodeHeader } from '../electron/main/services/code-blocks.js'
import { clipPassage } from '../electron/main/services/clippings.js'
import { deleteRendering } from '../electron/main/services/delete-rendering.js'
import { createSourceSearch } from '../electron/main/services/node-sources.js'
import { createFieldFormula } from '../electron/main/services/field-formula.js'
import { rebindValue, removeValue, hideBlockField } from '../electron/main/services/value-removal.js'
import { restoreFromTrash } from '../electron/main/services/trash-relink.js'
import { dissolveLibraryNode } from '../electron/main/services/library-dissolve.js'
import { fieldRowId } from '../electron/main/services/tag-fields.js'
import { convertToClone } from '../electron/main/services/clones.js'
import { restoreRemovedRow } from '../electron/main/services/removed-rows.js'
import { createPlacement, movePlacement, removePlacement } from '../electron/main/services/placement-edits.js'
import { pinBlock, unpinBlock } from '../electron/main/services/favorites.js'
import { duplicateRows, pasteRows, redoPasteRows, undoPasteRows } from '../electron/main/services/paste-rows.js'
import { copyRows } from '../electron/main/services/rows-clipboard.js'
import { setBlockKind } from '../electron/main/services/search.js'
import { setSearchQuery } from '../electron/main/services/search-queries.js'
import { setTagColor } from '../electron/main/services/tag-colors.js'
import { setClippingsTag } from '../electron/main/services/tag-clippings.js'
import { setTagChildTag } from '../electron/main/services/tag-children.js'
import { replaceTag } from '../electron/main/services/tag-replace.js'
import { restoreLabels, settleLabels } from '../electron/main/services/labels.js'
import { makeMainName, setOtherNames } from '../electron/main/services/other-names.js'
import { setNodeCover, setNodeIcon } from '../electron/main/services/node-looks.js'
import { setTagExtends } from '../electron/main/services/tag-extends.js'
import { setTagFieldSetting } from '../electron/main/services/tag-field-settings.js'
import { restoreBlock, trashBlock } from '../electron/main/services/trash.js'
import { deleteForGood } from '../electron/main/services/trash-view.js'
import { setTagTask } from '../electron/main/services/tag-tasks.js'
import { setRowBuilding, setTagTextBy } from '../electron/main/services/tag-text.js'
import { settleBuilds, stepBuilds } from '../electron/main/services/built-settle.js'
import { setBlockView } from '../electron/main/services/views.js'
import { keepTrail, replaceTrailPath } from '../electron/main/services/trail-keep.js'

export const STAMP = '[2026-09-30 Wed 12:00]'
export const ROOT = '00000000-0000-0000-0000-000000000001'
export const HOME = '00000000-0000-0000-0000-000000000008'
export const TAGS = '00000000-0000-0000-0000-000000000004'
export const PROPS = '00000000-0000-0000-0000-000000000005'
export const TASK = 'fa000000-0000-4000-a000-000000000001'
export const NOTE_TAG = 'fa000000-0000-4000-a000-000000000002'
export const STATUS = 'fb000000-0000-4000-a000-000000000001'
export const DIRECTOR = 'fb000000-0000-4000-a000-000000000002'
export const TODO = 'fc000000-0000-4000-a000-000000000001'
export const DONE = 'fc000000-0000-4000-a000-000000000003'
export const PROJECT = 'fd000000-0000-4000-a000-000000000001'
export const STEP = 'fd000000-0000-4000-a000-000000000002'
export const DETAIL = 'fd000000-0000-4000-a000-000000000003'
export const PERSON = 'fd000000-0000-4000-a000-000000000004'
export const MENTION = 'fd000000-0000-4000-a000-000000000005'
export const WRITE = 'fd000000-0000-4000-a000-000000000006'
export const FILM = 'fd000000-0000-4000-a000-000000000007'
export const SHARED = 'fd000000-0000-4000-a000-000000000008'
export const SEARCH = 'fd000000-0000-4000-a000-000000000009'
// The calendar's ids are their dates' (EA13a), as every day a session makes takes.
export const YEAR = yearBlockId(2026)
export const MONTH = monthBlockId(2026, 9)
export const DAY = dayBlockId(2026, 9, 30)
export const DAY_ROW = 'fe100000-0000-4000-a000-000000000004'
export const FIELDS = 'fe000000-0000-4000-a000-000000000001'
export const OPTIONS = 'fe000000-0000-4000-a000-000000000002'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`
/** A year, a month or a day of the calendar, whose id holds its date: Aleph writes it no times. */
const dated = (lvl: number, title: string, id: string) => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:END:\n`

// A project with a step and a detail under it, the detail also placed under
// Home with no Library entry (a clone whose home is the earliest place); a
// person mentioned from another row; a node filed in the Library and placed
// under Home; a film whose director is a value written as its own line
// (`ownLine`); a #task with a status field, a #note extending it; a search
// node naming a relation target; a day with a row in it; a pin.
export const SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Library', LIBRARY_BLOCK_ID) +
  h(3, 'A shared node', SHARED) +
  h(2, 'Home', HOME) +
  h(3, 'Project', PROJECT) +
  h(4, 'A step', STEP) +
  h(5, 'A detail', DETAIL) +
  `*** [[id:${DETAIL}][A detail]]\n` +
  `*** [[id:${SHARED}][A shared node]]\n` +
  h(3, 'Ana', PERSON) +
  h(3, `Lunch with [[id:${PERSON}][Ana]]`, MENTION) +
  h(3, 'TODO Write the thing  :task:', WRITE, `:status: [[id:${TODO}][Todo]]\n`) +
  h(3, 'In the Mood for Love', FILM, `:director: Directed by [[id:${PERSON}][Ana]]\n`) +
  h(3, 'Open tasks', SEARCH, `:KIND: search\n:QUERY: {"filter":{"kind":"relation","relation":"descendant-of","target":"${PROJECT}"}}\n`) +
  h(2, 'Calendar', DAYS_BLOCK_ID) +
  dated(3, '2026', YEAR) +
  dated(4, '2026-09 September', MONTH) +
  dated(5, '2026-09-30 Wednesday', DAY) +
  h(6, 'Something happened', DAY_ROW) +
  h(2, 'Favorites', FAVORITES_BLOCK_ID) +
  `*** [[id:${PROJECT}][Project]]\n` +
  h(2, 'Tags', TAGS) +
  h(3, 'task', TASK, ':COLOR: teal\n') +
  h(4, 'Fields', FIELDS, ':KIND: fields\n') +
  `***** [[ref:${STATUS}][status]]\n` +
  h(3, 'note', NOTE_TAG, ':EXTENDS: task\n') +
  h(2, 'Properties', PROPS) +
  h(3, 'status', STATUS, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n') +
  h(4, 'Options', OPTIONS, ':KIND: options\n') +
  h(5, 'Todo', TODO) +
  h(5, 'Done', DONE) +
  h(3, 'director', DIRECTOR, ':TYPE: free\n:MULTI: false\n')

export const placementOf = (db: Database, blockId: string, parentId: string) =>
  db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, parentId) as string

export const valueBlockOf = (db: Database, holder: string) =>
  db
    .prepare(
      'SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
        'WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL',
    )
    .pluck()
    .get(holder) as string

/** The writer's cases: each drives the services, and calls `check` after each step. */
export type Check = (label: string) => void

/** A formula's text as Aleph stores it (FX2): capitals, `;`, a point, and Org's escape. */
export const storedFormula = (typed: string): string => formulaStoredText(typed, FILE_FORMULA_OPTIONS)

export const BASE_SCENARIOS: ReadonlyArray<readonly [name: string, run: (ctx: Ctx, check: Check) => void]> = [
  ['reads nothing and writes the same text when nothing changed', (_ctx, check) => { check('nothing') }],
  [
    'after text, a note, a task state',
    (ctx, check) => {
      updateBlock(ctx, STEP, 'A first step', null)
      check('text')
      setBlockNote(ctx, PROJECT, 'Why this matters.')
      check('note')
      setTaskState(ctx, WRITE, 'done')
      check('task')
    },
  ],
  [
    'after other names set, renamed through, swapped and taken by the main name',
    (ctx, check) => {
      setOtherNames(ctx, SHARED, ['shared', 'the "shared" one'], [])
      check('names set')
      updateBlock(ctx, SHARED, 'A shared node, renamed', null, { labels: 'later' })
      settleLabels(ctx, SHARED)
      check('renamed with names')
      makeMainName(ctx, SHARED, 'shared')
      check('make main')
      updateBlock(ctx, SHARED, 'the "shared" one', null)
      check('main name took another')
      setOtherNames(ctx, SHARED, [], [])
      check('names cleared')
    },
  ],
  [
    'after an icon set, changed and cleared',
    (ctx, check) => {
      setNodeIcon(ctx, PROJECT, '🧭')
      check('icon set')
      setNodeIcon(ctx, PROJECT, '🏕️')
      check('icon changed')
      setNodeIcon(ctx, PROJECT, null)
      check('icon cleared')
    },
  ],
  [
    'after a cover set, changed and cleared',
    (ctx, check) => {
      setNodeCover(ctx, PROJECT, 'assets/ridge-at-dawn.jpg')
      check('cover set')
      setNodeCover(ctx, PROJECT, 'assets/river bend.png')
      check('cover changed')
      setNodeCover(ctx, PROJECT, null)
      check('cover cleared')
    },
  ],
  [
    'after the text of a block shown in several places',
    (ctx, check) => {
      updateBlock(ctx, DETAIL, 'A renamed detail', null)
      check('clone text')
      updateBlock(ctx, SHARED, 'A renamed shared node', null)
      check('Library node text')
    },
  ],
  [
    'after rows added, moved, indented and reordered',
    (ctx, check) => {
      const row = createBlock(ctx, 'A new row', null, HOME, 'zz')
      check('new row')
      movePlacement(ctx, row.placement.id, PROJECT, 'zz')
      check('moved under another row')
      movePlacement(ctx, placementOf(ctx.db, STEP, PROJECT), HOME, 'a0')
      check('moved up a level with its subtree')
      movePlacement(ctx, placementOf(ctx.db, PERSON, HOME), HOME, 'a00')
      check('reordered')
    },
  ],
  [
    'after clones made and removed, pins, and a block filed in the Library',
    (ctx, check) => {
      createPlacement(ctx, PERSON, PROJECT, 'zz')
      check('clone')
      pinBlock(ctx, STEP)
      check('pin')
      unpinBlock(ctx, STEP)
      check('unpin')
      deleteRendering(ctx, placementOf(ctx.db, PERSON, PROJECT))
      check('clone removed')
      addTag(ctx, STEP, 'task')
      check('tagged, so filed')
    },
  ],
  [
    "after a pinned row's first place goes to the trash, its heading where another place is",
    (ctx, check) => {
      // Its places in the order made: under a parent, the pin, under Project.
      const parent = createBlock(ctx, 'A parent', null, HOME, 'zz')
      const row = createBlock(ctx, 'Pinned, and placed twice', null, parent.block.id, 'a0')
      pinBlock(ctx, row.block.id)
      createPlacement(ctx, row.block.id, PROJECT, 'zz')
      check('pinned and placed twice')
      // The parent in the trash: the pin and Project's place are reached,
      // and the heading is Project's, a pin being a link while another is (EA13d).
      deleteRendering(ctx, parent.placement.id)
      check("the first place's parent trashed")
      restoreBlock(ctx, parent.block.id)
      check('restored')
    },
  ],
  [
    'after a subtree holding a clone goes to the trash and comes back',
    (ctx, check) => {
      deleteRendering(ctx, placementOf(ctx.db, STEP, PROJECT))
      check('trashed')
      restoreBlock(ctx, STEP)
      check('restored')
      deleteRendering(ctx, placementOf(ctx.db, PROJECT, HOME))
      check('a pinned block trashed')
    },
  ],
  [
    'after rows Aleph takes away for good, and their undo',
    (ctx, check) => {
      const row = createBlock(ctx, `[[id:${PERSON}][Ana]]`, null, PROJECT, 'zz')
      check('a row of one link')
      const swapped = convertToClone(ctx, row.placement.id, PERSON)
      check('swapped for its node, the row gone for good')
      restoreRemovedRow(ctx, present(swapped.removed))
      removePlacement(ctx, swapped.placement.id)
      check('the swap undone')
      const blank = createBlock(ctx, '', null, HOME, 'zz')
      check('an empty row')
      deleteRendering(ctx, blank.placement.id)
      check('the empty row gone for good')
      restoreBlock(ctx, blank.block.id)
      check('the empty row made again')
    },
  ],
  [
    'after days visited, written in and linked to',
    (ctx, check) => {
      getOrCreateDate(ctx, 2026, 10, 1)
      check('an empty day')
      const { dayId } = getOrCreateDate(ctx, 2026, 10, 2)
      const row = createBlock(ctx, 'A row on a day', null, dayId, 'a0')
      check('a row on a new day')
      const { dayId: linked } = getOrCreateDate(ctx, 2026, 10, 3)
      updateBlock(ctx, MENTION, `Lunch with [[id:${PERSON}][Ana]] on [[id:${linked}][Saturday]]`, null)
      check('a day linked to')
      updateBlock(ctx, MENTION, `Lunch with [[id:${PERSON}][Ana]]`, null)
      check('the link gone')
      deleteRendering(ctx, row.placement.id)
      check('the day emptied')
      deleteRendering(ctx, placementOf(ctx.db, DAY_ROW, DAY))
      check('the old day emptied')
      // Bring back on… (backlog #128): the node placed last on a day, the day
      // made when it has no page; a day it stands on already takes nothing.
      placeOnDay(ctx, STEP, 2026, 10, 4)
      check('a node brought back on a new day')
      placeOnDay(ctx, STEP, 2026, 9, 30)
      check('a node brought back on the old day')
      if (placeOnDay(ctx, STEP, 2026, 10, 4) !== null) throw new Error('a node placed twice on one day')
      check('a node brought back on a day it stands on')
    },
  ],
  [
    'after tags added, removed, renamed, coloured, extended and deleted',
    (ctx, check) => {
      addTag(ctx, PROJECT, 'task')
      check('add')
      removeTag(ctx, WRITE, 'task')
      check('remove')
      setTagColor(ctx, TASK, 'red')
      check('colour')
      setClippingsTag(ctx, TASK)
      check('the clippings tag')
      setClippingsTag(ctx, null)
      check('no clippings tag')
      setTagChildTag(ctx, TASK, NOTE_TAG)
      check('a child tag')
      setTagChildTag(ctx, TASK, null)
      check('no child tag')
      // Text · Formula writes the tag's `=THIS` row; Typed keeps it, hidden (backlog #31).
      setTagTextBy(ctx, TASK, 'formula')
      check('text built by a formula')
      setTagTextBy(ctx, TASK, 'typed')
      check('text typed again')
      setTagExtends(ctx, NOTE_TAG, [])
      check('extends cleared')
      setTagExtends(ctx, NOTE_TAG, ['task'])
      check('extends again')
      setTagFieldSetting(ctx, STATUS, 'task', { inverseName: 'Tarefas de equipa', partOf: true })
      check('a field set apart on a tag')
      setTagFieldSetting(ctx, STATUS, 'note', { inverseName: '' })
      check('a field listed under no heading on a tag')
      renameTag(ctx, 'task', 'todo')
      check('rename')
      replaceTag(ctx, 'todo', 'note')
      check('replace')
      deleteTag(ctx, 'note')
      check('delete')
    },
  ],
  [
    'after values, and a value written as its own line',
    (ctx, check) => {
      const status = present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === STATUS))
      addPropertyValue(ctx, status, 'Done', DONE)
      check('a ref value')
      removePropertyValue(ctx, present(status.values[0]).id)
      check('a value removed')
      const director = valueBlockOf(ctx.db, FILM)
      updateBlock(ctx, director, `Shot by [[id:${PERSON}][Ana]]`, null)
      check('the own-line value edited')
      updateBlock(ctx, STEP, `See [[id:${director}][the director]]`, null)
      check('the own-line value linked to')
      updateBlock(ctx, STEP, 'A step', null)
      check('the link gone again')
      createPlacement(ctx, director, HOME, 'zz')
      check('the own-line value placed')
    },
  ],
  [
    'after definitions renamed, retyped, made to collide, and Required',
    (ctx, check) => {
      updatePropertyDefinition(ctx, DIRECTOR, { name: 'directed by' })
      check('rename')
      updatePropertyDefinition(ctx, STATUS, { valuesMode: 'freeform' })
      check('values mode')
      createPropertyDefinition(ctx, 'Directed By!', 'free', false)
      check('a slug collision')
      updateTagPropertyRequired(ctx, 'task', STATUS, true)
      check('required')
    },
  ],
  [
    'after a field hidden, renamed while hidden, made to collide, and shown (P3)',
    (ctx, check) => {
      hideBlockField(ctx, WRITE, STATUS)
      check('hidden')
      updatePropertyDefinition(ctx, STATUS, { name: 'state' })
      check('renamed while hidden')
      updatePropertyDefinition(ctx, DIRECTOR, { name: 'State' })
      check('a slug collision while hidden')
      removeTag(ctx, WRITE, 'task')
      check('the tag off, the mark kept')
      addTag(ctx, WRITE, 'task')
      showBlockField(ctx, WRITE, STATUS)
      check('shown')
    },
  ],
  [
    'after a search node made and its query changed',
    (ctx, check) => {
      setSearchQuery(ctx, SEARCH, { filter: { kind: 'relation', relation: 'links-to', target: PERSON } })
      check('query')
      const row = createBlock(ctx, 'People', null, HOME, 'zz')
      setBlockKind(ctx, row.block.id, 'search')
      check('kind')
    },
  ],
  [
    'after a view set, its field renamed and made to collide, the field trashed, and the view cleared (V1)',
    (ctx, check) => {
      setBlockView(ctx, HOME, { sort: { by: 'field', propertyId: STATUS, desc: true }, groupPropertyId: DIRECTOR, hideDone: true, showFields: null, showPath: false })
      check('a view')
      setBlockView(ctx, SEARCH, { sort: { by: 'created', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
      check('a search node sorted')
      updatePropertyDefinition(ctx, STATUS, { name: 'state' })
      check('its field renamed')
      updatePropertyDefinition(ctx, DIRECTOR, { name: 'State' })
      check('a slug collision')
      setBlockView(ctx, DAY, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })
      check('a day hides done tasks')
      setBlockView(ctx, SEARCH, { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: null, hideDone: false, showFields: [DIRECTOR, STATUS], showPath: true })
      check('a search node shows fields and paths')
      setBlockView(ctx, DAY, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false, layout: 'document' })
      check('a day reads as a document (docs/plans/document-view.md)')
      setBlockView(ctx, SEARCH, { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: null, hideDone: false, showFields: [DIRECTOR, STATUS], showPath: true, layout: 'document' })
      check("a search node's results read as a document")
      setBlockView(ctx, SEARCH, {
        sort: { by: 'field', propertyId: STATUS, desc: false },
        groupPropertyId: null,
        hideDone: false,
        showFields: [DIRECTOR, STATUS],
        showPath: true,
        layout: 'cards',
        cardPicture: { source: 'field', propertyId: DIRECTOR, fit: true },
      })
      check("a search node's results as cards, their pictures from a field, fitted (docs/plans/page-icons-and-covers.md)")
      setBlockView(ctx, DAY, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false, layout: 'outline' })
      check('a day back to the outline')
      updatePropertyDefinition(ctx, STATUS, { name: 'stage' })
      check('a shown field renamed')
      trashBlock(ctx, DIRECTOR)
      check('its group field trashed, a field shown')
      deleteForGood(ctx, [DIRECTOR])
      check('its group field deleted for good')
      setBlockView(ctx, HOME, null)
      check('cleared')
    },
  ],
  [
    'after a tag with a colour, and the field its checkbox maps onto, deleted for good',
    (ctx, check) => {
      setTagTask(ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
      check('mapped')
      setTagColor(ctx, NOTE_TAG, 'red')
      trashBlock(ctx, NOTE_TAG)
      deleteForGood(ctx, [NOTE_TAG])
      check('the tag deleted for good')
      trashBlock(ctx, STATUS)
      deleteForGood(ctx, [STATUS])
      check('its checkbox field deleted for good')
    },
  ],
  [
    'after a value takes children, loses them, and is shared (FD5)',
    (ctx, check) => {
      const director = valueBlockOf(ctx.db, FILM)
      const child = createBlock(ctx, 'a note on the director', null, director, 'a0')
      check('a first child under a value')
      createBlock(ctx, 'and another', null, director, 'a1')
      check('a second')
      const status = getBlockProperties(ctx, WRITE).find(p => p.propertyId === DIRECTOR)
      addPropertyValue(ctx, status ?? { id: 'w', blockId: WRITE, propertyId: DIRECTOR }, 'Directed by Ana', director)
      check('shared with a second holder')
      updateBlock(ctx, child.block.id, 'renamed', null)
      check('its child edited')
      deleteRendering(ctx, placementOf(ctx.db, child.block.id, director))
      check('a child deleted')
    },
  ],
  [
    'after a value following a row made a formula with no name, then turned back to a plain row (#1654)',
    (ctx, check) => {
      const status = present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === STATUS))
      addPropertyValue(ctx, status, 'Done', DONE)
      check('a value following the option')
      setBlockKind(ctx, DONE, FORMULA_KIND)
      updateBlock(ctx, DONE, storedFormula(`=IF([[id:${STEP}][x]]="203";1;0)`), null)
      check('the option a formula with no name, its body the name')
      setBlockKind(ctx, DONE, null)
      check('the formula a plain row again, its escaped text the name')
    },
  ],
  [
    'after a value following a row whose name holds markup typed as text (#1654)',
    (ctx, check) => {
      const status = present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === STATUS))
      addPropertyValue(ctx, status, 'Done', DONE)
      check('a value following the option')
      updateBlock(ctx, DONE, textToContent('Done =as typed= and *so*', FILE_FORMULA_OPTIONS), null)
      check('the option renamed with markup as text, Org’s escape in its name')
    },
  ],
  [
    'after a value whose whole text is one link, with no rows, then one, then none again (#69)',
    (ctx, check) => {
      const director = valueBlockOf(ctx.db, FILM)
      updateBlock(ctx, director, `[[id:${PERSON}][Ana]]`, null)
      check('the value a link alone')
      const row = createBlock(ctx, 'a note under the link', null, director, 'a0')
      check('a row under the link')
      deleteRendering(ctx, placementOf(ctx.db, row.block.id, director))
      check('its row deleted, the link left alone')
    },
  ],
  [
    'after a field takes nodes: its search written, a node made in its cell, picked by a second holder, renamed, and both values removed (2026-11-24)',
    (ctx, check) => {
      updatePropertyDefinition(ctx, DIRECTOR, { valuesMode: 'nodes' })
      check('Values turned to nodes')
      createSourceSearch(ctx, DIRECTOR)
      check('its empty search written under it')
      const made = createBlock(ctx, 'Wong', null, null, 'a0').block.id
      const first = addPropertyValue(ctx, { id: 'n1', blockId: STEP, propertyId: DIRECTOR }, 'Wong', made)
      check('a node made in the cell, living in its field')
      const second = addPropertyValue(ctx, { id: 'n2', blockId: PROJECT, propertyId: DIRECTOR }, 'Wong', made)
      check('picked by a second holder')
      updateBlock(ctx, made, 'Chen Ka-wing', null)
      check('renamed in its cell')
      removeValue(ctx, first.id, true)
      check('one value removed')
      removeValue(ctx, second.id, true)
      check('its last value removed, the node in the Trash')
      updatePropertyDefinition(ctx, DIRECTOR, { valuesMode: 'freeform' })
      check('Values back to freeform, the search kept')
    },
  ],
  [
    // A node with no name taken as a value is written with an empty label on
    // its holder's line, which the catch-up writes once it is named; one
    // taken while its name is typed is written with the name at the typing's
    // end (backlog #91, `labels-catch-up.test.ts` for a save in between).
    'after nodes with no name taken as values and named: one in the Library named after, one on Home taken while its name is typed (backlog #91)',
    (ctx, check) => {
      const made = createBlock(ctx, '', null, null, 'a0').block.id
      addTag(ctx, made, 'note')
      addPropertyValue(ctx, { id: 'e1', blockId: STEP, propertyId: DIRECTOR }, '', made)
      check('a value naming a node with no name, filed in the Library')
      updateBlock(ctx, made, 'Wo', null, { labels: 'later' })
      updateBlock(ctx, made, 'Wong', null, { labels: 'later' })
      settleLabels(ctx, made)
      check('named, its typing done')
      const typed = createBlock(ctx, '', null, HOME, 'zz').block.id
      updateBlock(ctx, typed, 'Chen', null, { labels: 'later' })
      addPropertyValue(ctx, { id: 'e2', blockId: PROJECT, propertyId: DIRECTOR }, '', typed)
      settleLabels(ctx, typed)
      check('a row on Home taken as a value while its name is typed')
    },
  ],
  [
    'after a property set by a formula: its formula row written and typed, then Set by back to You, the row kept (FX4)',
    (ctx, check) => {
      updatePropertyDefinition(ctx, DIRECTOR, { setBy: 'formula' })
      const formula = createFieldFormula(ctx, DIRECTOR)
      check('Set by turned to Formula, its = written last under the definition')
      updateBlock(ctx, present(formula).block.id, storedFormula(`=[@[[id:${STATUS}][status]]]&"!"`), null)
      check('its formula typed, reading a property of each holder')
      updatePropertyDefinition(ctx, DIRECTOR, { setBy: null })
      check('Set by back to You: the formula row stays, hidden')
    },
  ],
  [
    'after a code block made, its code and header changed, cloned, and turned back (C3)',
    (ctx, check) => {
      setBlockKind(ctx, STEP, 'code')
      check('kind')
      updateBlock(ctx, STEP, `def f():\n    return 1\n* star\n[[id:${PERSON}][Ana]]`, null)
      check('code')
      setCodeHeader(ctx, STEP, 'python')
      check('header')
      createPlacement(ctx, STEP, HOME, 'zz')
      check('cloned')
      updateBlock(ctx, STEP, '\n  print(2)', null)
      check('the first line changed, which names the clone')
      setBlockKind(ctx, STEP, null)
      check('turned back')
    },
  ],
  [
    'after formula rows: made, named, linked, cloned, named by a mention and a value, renamed, and turned back (FX2)',
    (ctx, check) => {
      setBlockKind(ctx, STEP, FORMULA_KIND)
      updateBlock(ctx, STEP, 'Rent =800', null)
      check('a named formula')
      setBlockKind(ctx, DETAIL, FORMULA_KIND)
      updateBlock(ctx, DETAIL, storedFormula(`=IF([[id:${STEP}][Rent]]="800";1;0)`), null)
      check('an unnamed formula with an IF over a link, escaped for Org')
      createPlacement(ctx, STEP, HOME, 'zz')
      check('cloned: its line names it by its name')
      updateBlock(ctx, MENTION, `Pay [[id:${STEP}][Rent]] on the first`, null)
      check('mentioned by its name')
      const field = getBlockProperties(ctx, WRITE).find(p => p.propertyId === DIRECTOR)
      addPropertyValue(ctx, field ?? { id: 'r', blockId: WRITE, propertyId: DIRECTOR }, 'Rent', STEP)
      check('a value naming it')
      relabelRenameOf(ctx, STEP, 'Housing =800')
      check('renamed: its mention and its value follow its name')
      updateBlock(ctx, STEP, 'Housing =850', null)
      check('its formula changed, its name kept')
      setBlockKind(ctx, STEP, null)
      check('turned back into a plain row')
    },
  ],
  [
    // Found by the writer's walk in the jobs process (FX2 step 6): the year's file held its Properties outline and the
    // join put it after the months' files, where the one text holds it first (`outlineFirst`, @aleph/org's folder.ts).
    "after a value on the calendar's year, its tag given first: its Properties outline before its months",
    (ctx, check) => {
      addTag(ctx, YEAR, 'task')
      check('the year tagged')
      const status = getBlockProperties(ctx, YEAR).find(p => p.propertyId === STATUS)
      addPropertyValue(ctx, status ?? { id: 'y', blockId: YEAR, propertyId: STATUS }, 'Done', DONE)
      check('a value on the year')
    },
  ],
  [
    'after clippings from a PDF: made in page order, one trashed and back, the last one gone, a quote turned back (MD2)',
    (ctx, check) => {
      updateBlock(ctx, PROJECT, 'Reading [[file:assets/paper.pdf][the paper]]', null)
      check('the row holds a PDF')
      const third = clipPassage(ctx, PROJECT, 'From page three.', '(3 . 0.4213)', 'assets/paper.pdf')
      check('the first clipping, and the row\'s :NOTER_DOCUMENT:')
      const first = clipPassage(ctx, PROJECT, 'From page one, with a * star.', '1', 'assets/paper.pdf')
      check('a clipping before it')
      trashBlock(ctx, first.block.id)
      check('one trashed')
      restoreBlock(ctx, first.block.id)
      check('and back')
      updateBlock(ctx, third.block.id, 'The passage, edited.', null)
      check('a passage edited')
      createPlacement(ctx, third.block.id, HOME, 'zz')
      check('a clipping cloned')
      setBlockKind(ctx, third.block.id, null)
      check('a quote turned back, its place gone')
      trashBlock(ctx, first.block.id)
      check('the last clipping gone: no :NOTER_DOCUMENT:')
    },
  ],
  [
    'after a copy, a paste, a cut pasted, a Duplicate and an undo (docs/plans/rows-on-the-clipboard.md)',
    (ctx, check) => {
      const copied = (blockId: string, parentId: string, mode: 'copy' | 'cut' = 'copy') =>
        JSON.stringify(copyRows(ctx, { rows: [{ placementId: placementOf(ctx.db, blockId, parentId), blockId }], mode }).payload)
      const pasted = pasteRows(ctx, { target: { kind: 'end', parentId: HOME }, payload: copied(PROJECT, HOME), text: '' })
      check('pasted')
      const cut = copied(PERSON, HOME, 'cut')
      deleteRendering(ctx, placementOf(ctx.db, PERSON, HOME))
      check('cut')
      pasteRows(ctx, { target: { kind: 'end', parentId: PROJECT }, payload: cut, text: '' })
      check('the cut pasted')
      duplicateRows(ctx, { rows: [{ placementId: placementOf(ctx.db, STEP, PROJECT), blockId: STEP }] })
      check('duplicated')
      undoPasteRows(ctx, pasted.receipt)
      check('the paste undone')
    },
  ],
  [
    'after a trail kept, its ends renamed and put back, its path replaced, and the Keep undone (TQ3)',
    (ctx, check) => {
      const kept = keepTrail(ctx, {
        from: MENTION,
        to: PERSON,
        path: { stops: [MENTION, PERSON], hops: [{ kind: 'link', reason: 'mentions' }] },
      })
      check('kept')
      const receipt = relabelRenameOf(ctx, PERSON, 'Ana Lima')
      check('an end renamed')
      restoreLabels(ctx, receipt)
      updateBlock(ctx, PERSON, 'Ana', null, { labels: 'keep' })
      check('the rename undone')
      replaceTrailPath(ctx, {
        trailId: kept.trailId,
        path: { stops: [MENTION, PERSON], hops: [{ kind: 'meaning', reason: 'close in meaning', score: 0.91 }] },
      })
      check('the path replaced')
      undoPasteRows(ctx, kept.pasted.receipt)
      check('the Keep undone')
    },
  ],
  [
    'after a row carrying two tags whose text formulas come and go (docs/plans/built-text.md, D8)',
    (ctx, check) => {
      // What the drain and the steps settle, at once.
      const settle = () => {
        settleBuilds(ctx.db)
        while (stepBuilds(ctx.db, Infinity).more);
      }
      const formula = (tag: string, on: boolean) =>
        ctx.db.prepare(on ? 'INSERT INTO tag_text_formulas (tag_id) VALUES (?)' : 'DELETE FROM tag_text_formulas WHERE tag_id = ?').run(tag)
      // Task first, the later name: the Graph colours a node by its first tag by name, the order the file keeps and a
      // load reads, so the order they were added in changes nothing a rebuild doesn't (backlog #1741).
      addTag(ctx, PERSON, 'task')
      addTag(ctx, PERSON, 'note')
      check('a row with two tags')
      formula(TASK, true)
      settle()
      check('one of them builds its text')
      // Stopped with a heading of its own, as the menu's undo leaves it, and built again (D6).
      setRowBuilding(ctx, PERSON, false, 'Ana, written by hand')
      settle()
      check('its building stopped, its heading as written')
      setRowBuilding(ctx, PERSON, true, null)
      settle()
      check('built again from its typed text')
      formula(NOTE_TAG, true)
      settle()
      check('the other gains a formula: the row’s file names the tag that builds it')
      formula(NOTE_TAG, false)
      settle()
      check('and loses it')
    },
  ],
]

/** A rename of `id` to `text`, its labels following at once; what they changed. */
export function relabelRenameOf(ctx: Ctx, id: string, text: string): RelabelReceipt {
  updateBlock(ctx, id, text, null, { labels: 'later' })
  const receipt = settleLabels(ctx, id)
  if (receipt === null) throw new Error(`no labels followed the rename of ${id}`)
  return receipt
}

/** Mulberry32: the same walk on every run. */
export function seeded(start = 0x5eed): () => number {
  let seed = start
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The random walk's operations on `ctx`, picking with `random`. `at.n` is
 * the step, for the texts they write. With `calendar: false` it leaves the
 * Calendar's years, months and days where they are, as the app does: the
 * walk's workspace gives them ids of its own, which the walk would
 * otherwise pick like any row's. `live` lists the rows it picks from.
 */
export function walkOps(
  ctx: Ctx,
  random: () => number,
  /**
   * `trash: false` leaves out the steps that put a row in the trash or take one out (a rendering deleted, a
   * block restored, a cut): a walk of two devices where one writes while its takes land (EA15b part 7,
   * `devices.test.ts`), until a trashed row's value line reads alike in the index and in the document (found
   * 2026-11-27). `formulas: false` leaves out the formula rows' steps (FX2), and `restores: false` the Trash's
   * Restore steps (a node deleted everywhere, a Restore, a value taken out of its field; #50): a walk whose
   * counts were tuned to its path before them keeps that path.
   */
  opts: { calendar?: boolean; tagSettings?: boolean; trash?: boolean; formulas?: boolean; restores?: boolean } = {},
): { ops: Array<() => void>; at: { n: number }; pick: <T>(xs: readonly T[]) => T; live: () => string[]; clipboardSteps: () => number } {
  const calendar =
    opts.calendar === false
      ? ` AND b.id NOT IN (SELECT p1.block_id FROM placements p1 WHERE p1.parent_id = '${DAYS_BLOCK_ID}'
           UNION SELECT p2.block_id FROM placements p2 JOIN placements p1 ON p2.parent_id = p1.block_id WHERE p1.parent_id = '${DAYS_BLOCK_ID}'
           UNION SELECT p3.block_id FROM placements p3 JOIN placements p2 ON p3.parent_id = p2.block_id
                   JOIN placements p1 ON p2.parent_id = p1.block_id WHERE p1.parent_id = '${DAYS_BLOCK_ID}')`
      : ''
  const at = { n: 0 }
  // An empty list yields undefined, as the walk's refused operations expect: it must not throw here.
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T
  // Every list the walk picks from is in the order its rows came, so
  // the seed makes the same walk each run: by id, which a new row
  // takes at random, each run walked another path, and its clipboard
  // steps fell under the floor below about one run in eight.
  const live = () =>
    ctx.db // A node living in a field alone has no place: it joins by its value.
      .prepare(
        'SELECT b.id FROM blocks b LEFT JOIN placements p ON p.block_id = b.id ' +
          "WHERE b.id NOT IN (SELECT block_id FROM trash) AND b.kind IS NULL AND (p.parent_id IN (SELECT id FROM blocks WHERE kind IS NULL) " +
          'OR (p.id IS NULL AND b.id IN (SELECT ref_block_id FROM block_property_values WHERE ref_block_id IS NOT NULL))) ' +
          'AND b.id NOT IN (SELECT id FROM property_definitions) AND b.id NOT IN (SELECT block_id FROM placements WHERE parent_id = ?) ' +
          `AND b.id NOT LIKE ?${calendar} ORDER BY b.rowid, p.rowid`,
      )
      .pluck()
      .all(TAGS, '00000000-0000-0000-0000-%') as string[]
  const placements = () =>
    ctx.db
      .prepare(
        'SELECT p.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
          "WHERE b.id NOT IN (SELECT block_id FROM trash) AND b.id NOT LIKE '00000000-0000-0000-0000-%' AND p.parent_id != ? " +
          `AND b.id NOT IN (SELECT id FROM property_definitions)${calendar} ORDER BY p.rowid`,
      )
      .pluck()
      .all(TAGS) as string[]
  const trashed = () => ctx.db.prepare('SELECT block_id FROM trash ORDER BY rowid').pluck().all() as string[]
  const pastes: PasteReceipt[] = []
  /** The paste the last undo took away, which the step redoes next. */
  let undone: PasteReceipt | undefined
  // The clipboard steps that went through, so a walk that only ever refuses them fails.
  let clipboardSteps = 0
  const ops: Array<() => void> = [
    () => updateBlock(ctx, pick(live()), `Text ${at.n}`, null),
    () => updateBlock(ctx, pick(live()), `Link to [[id:${pick(live())}][x]] ${at.n}`, null),
    () => createBlock(ctx, `Row ${at.n}`, null, pick([HOME, ...live()]), `n${String(at.n).padStart(5, '0')}`),
    () => movePlacement(ctx, pick(placements()), pick([HOME, ...live()]), `m${String(at.n).padStart(5, '0')}`),
    // A year, a month or a day is never cloned, as in the app (backlog #1944, `./walk-clones.ts`).
    () => { cloneAsTheAppDoes(ctx, pick(live()), pick([HOME, ...live()]), `c${String(at.n).padStart(5, '0')}`) },
    ...(opts.trash === false ? [] : [() => deleteRendering(ctx, pick(placements())), () => restoreBlock(ctx, pick(trashed()))]),
    () => addTag(ctx, pick(live()), pick(['task', 'note', 'idea'])),
    () => removeTag(ctx, pick(live()), pick(['task', 'note', 'idea'])),
    () => setBlockNote(ctx, pick(live()), random() < 0.5 ? '' : `Note ${at.n}`),
    // Other names (docs/plans/other-names.md): set, and swapped with the text.
    () => setOtherNames(ctx, pick(live()), random() < 0.3 ? [] : [`Name ${at.n}`, `Other ${at.n}`], []),
    () => {
      const id = pick(live())
      const names = getBlock(ctx, id).aliases ?? []
      if (names.length > 0) makeMainName(ctx, id, pick(names))
    },
    () => setTaskState(ctx, pick(live()), pick(['todo', 'done', null] as const)),
    () => pinBlock(ctx, pick(live())),
    () => {
      const { dayId } = getOrCreateDate(ctx, 2026, 10, 1 + Math.floor(random() * 5))
      if (random() < 0.5) createBlock(ctx, `Day row ${at.n}`, null, dayId, `d${String(at.n).padStart(5, '0')}`)
    },
    () => {
      const rows = getBlockProperties(ctx, pick(live())).filter(p => p.propertyId === STATUS)
      if (rows.length > 0) addPropertyValue(ctx, present(rows[0]), pick(['Todo', 'Done']), pick([TODO, DONE]))
    },
    // "Status" slugs as "status" does: the two keys carry their ids. A name
    // another field has is refused (EA13d).
    () => updatePropertyDefinition(ctx, DIRECTOR, { name: pick(['director', 'directed by', 'Status']) }),
    () => { setTagColor(ctx, TASK, pick(['red', 'teal', 'blue'])) },
    () => { setClippingsTag(ctx, random() < 0.5 ? TASK : null) },
    () => { setTagChildTag(ctx, TASK, random() < 0.5 ? NOTE_TAG : null) },
    // A tag replaced by another (docs/plans/tag-deletion.md); a pick of
    // one tag twice, or of one gone, is refused.
    () => {
      try {
        replaceTag(ctx, pick(['note', 'idea']), pick(['note', 'idea', 'task']))
      } catch {
        // Refused: nothing written.
      }
    },
    () => hideBlockField(ctx, pick(live()), STATUS),
    () => { showBlockField(ctx, pick(live()), STATUS) },
    () => (random() < 0.5 ? addTagProperty : removeTagProperty)(ctx, 'note', DIRECTOR),
    // A field's heading and part-of switch per tag (docs/plans/inverse-by-tag.md);
    // a walk that reads none of it leaves it out, its path as it was.
    ...(opts.tagSettings === false
      ? []
      : [
          () => {
            const inverseName = pick([undefined, null, '', 'Reuniões de equipa', 'Parts'])
            const partOf = pick([undefined, null, true, false])
            setTagFieldSetting(ctx, pick([STATUS, DIRECTOR]), pick(['task', 'note', 'idea']), {
              ...(inverseName === undefined ? {} : { inverseName }),
              ...(partOf === undefined ? {} : { partOf }),
            })
          },
        ]),
    // Code blocks (C3): made, written, named a language, and turned back.
    () => {
      const id = pick(live())
      setBlockKind(ctx, id, 'code')
      updateBlock(ctx, id, `line ${at.n}\n  * star\n[[id:${(pick(live()) as string | undefined) ?? id}][x]]\n`, null) // itself when it was the last live row
      if (random() < 0.5) setCodeHeader(ctx, id, pick(['python', 'sh :results output', null]))
    },
    () => {
      const codes = ctx.db
        .prepare("SELECT id FROM blocks WHERE kind = 'code' AND id NOT IN (SELECT block_id FROM trash) ORDER BY rowid")
        .pluck()
        .all() as string[]
      if (codes.length > 0) setBlockKind(ctx, pick(codes), null)
    },
    // Formula rows (FX2): made with a name, or with none and a link, which
    // Org's escape guards; their formula or name changed; turned back.
    ...(opts.formulas === false
      ? []
      : [
          () => {
            const id = pick(live())
            setBlockKind(ctx, id, FORMULA_KIND)
            const text = random() < 0.5 ? `Total ${at.n} =SUM(ABOVE)` : `=IF([[id:${pick(live())}][x]]="${at.n}";1;0)`
            updateBlock(ctx, id, storedFormula(text), null)
          },
          () => {
            const formulas = ctx.db
              .prepare(`SELECT id FROM blocks WHERE kind = '${FORMULA_KIND}' AND id NOT IN (SELECT block_id FROM trash) ORDER BY rowid`)
              .pluck()
              .all() as string[]
            if (formulas.length === 0) return
            if (random() < 0.5) setBlockKind(ctx, pick(formulas), null)
            else updateBlock(ctx, pick(formulas), storedFormula(`Share ${at.n} =${at.n}/2`), null)
          },
        ]),
    // Clippings (MD2): a row given a PDF, a passage clipped under it in
    // page order, a quote turned back.
    () => {
      const host = pick(live())
      if (random() < 0.3) updateBlock(ctx, host, `Paper ${at.n} [[file:assets/paper-${at.n % 3}.pdf][paper.pdf]]`, null)
      clipPassage(ctx, host, `Passage ${at.n}\n* star [[id:${pick(live())}][x]]`, `(${1 + (at.n % 4)} . 0.${at.n % 10})`, `assets/paper-${at.n % 3}.pdf`)
    },
    () => {
      const quotes = ctx.db
        .prepare("SELECT id FROM blocks WHERE kind = 'quote' AND id NOT IN (SELECT block_id FROM trash) ORDER BY rowid")
        .pluck()
        .all() as string[]
      if (quotes.length > 0) setBlockKind(ctx, pick(quotes), null)
    },
    // Rows on the clipboard: copied, cut and pasted, as clones, duplicated, undone.
    () => {
      const placement = pick(placements())
      const blockId = ctx.db.prepare('SELECT block_id FROM placements WHERE id = ?').pluck().get(placement) as string
      const mode = random() < 0.3 && opts.trash !== false ? 'cut' : 'copy'
      const payload = JSON.stringify(copyRows(ctx, { rows: [{ placementId: placement, blockId }], mode }).payload)
      if (mode === 'cut') deleteRendering(ctx, placement)
      pastes.push(
        pasteRows(ctx, { target: { kind: 'end', parentId: pick([HOME, ...live()]) }, payload, text: '', asClones: random() < 0.2 })
          .receipt,
      )
      clipboardSteps++
    },
    () => {
      const placement = pick(placements())
      const blockId = ctx.db.prepare('SELECT block_id FROM placements WHERE id = ?').pluck().get(placement) as string
      pastes.push(duplicateRows(ctx, { rows: [{ placementId: placement, blockId }] }).receipt)
      clipboardSteps++
    },
    // Undone, and made again by a redo the next time this step comes up: an
    // undo takes the rows a paste made away for good (take-away.ts), so a
    // save writes them gone, and a later one writes them back.
    () => {
      if (undone !== undefined) {
        pastes.push(redoPasteRows(ctx, undone))
        undone = undefined
        clipboardSteps++
        return
      }
      const receipt = pastes.pop()
      if (receipt !== undefined) undoPasteRows(ctx, receipt)
      if (receipt !== undefined) clipboardSteps++
      undone = receipt
    },
    () =>
      pastes.push(
        pasteRows(ctx, {
          target: { kind: 'end', parentId: pick([HOME, ...live()]) },
          payload: null,
          text: `- pasted ${at.n}\n  - [[id:${pick(live())}][x]] under\n- next ${at.n}`,
        }).receipt,
      ),
    // The Trash's Restore of a node deleted everywhere, and a value taken out
    // of its field (docs/plans/restore-puts-links-back.md).
    ...(opts.trash === false || opts.restores === false
      ? []
      : [
          () => {
            const filed = ctx.db
              .prepare('SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY rowid')
              .pluck()
              .all(LIBRARY_BLOCK_ID) as string[]
            if (filed.length > 0) dissolveLibraryNode(ctx, pick(filed))
          },
          () => restoreFromTrash(ctx, pick(trashed())),
          () => {
            const holder = pick(live())
            const text = `Went ${at.n}`
            const node = createBlock(ctx, text, null, null, '').block.id
            const value = addPropertyValue(ctx, { id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR }, text, node).id
            if (random() < 0.5) removeValue(ctx, value, true)
            else rebindValue(ctx, value, PERSON, 'Ana', false, { entered: text })
          },
        ]),
  ]
  return { ops, at, pick, live, clipboardSteps: () => clipboardSteps }
}

/**
 * Runs the main process's side of an edit with the clock at the time its ops carry (1_800_000_000_000 + step): the
 * window stamps a row's edited time from the edit, the main process from its clock, a millisecond apart at a real key.
 */
export function atTheirTime<T>(time: number, run: () => T): T {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(time)
  try {
    return run()
  } finally {
    vi.useRealTimers()
  }
}
