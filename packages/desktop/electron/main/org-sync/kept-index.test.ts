// P1's guarantee (docs/plans/p1-index-outlives-launch.md): an index opened
// without a load writes the same files, and holds the same graph, as a
// rebuild of those files. Each case drives a session through the services,
// writes the files as a save does, and opens them twice: the kept index,
// and a fresh one built from the files. Both read one folder, so the fresh
// one finds positions and widths in its `.aleph/` (V2), and the trash in
// its `trash.org` (EA4).

import { listRowsApart } from '../../../test-support/list-rows.js'
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { markIndexDirty, readOrgFileRecords } from '../org-file-state.js'
import { openWorkspaceIndex, writeWorkspaceFiles, type LaunchPath } from '../open-workspace.js'
import {
  addTag,
  deleteTag,
  removeTag,
} from '../services/tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from '../services/block-edits.js'
import { addTagProperty, removeTagProperty } from '../services/tag-schema.js'
import { addPropertyValue, getBlockProperties, removePropertyValue } from '../services/block-properties.js'
import { createPropertyDefinition, deletePropertyDefinition, updatePropertyDefinition } from '../services/property-definitions.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { createSourceSearch } from '../services/node-sources.js'
import { removeValue, restoreRemovedValue, hideBlockField } from '../services/value-removal.js'
import type { Ctx } from '../services/context.js'
import { setCodeHeader } from '../services/code-blocks.js'
import { clipPassage } from '../services/clippings.js'
import { trashBlock } from '../services/trash.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { createPlacement, movePlacement } from '../services/placement-edits.js'
import { duplicateRows, pasteRows, undoPasteRows } from '../services/paste-rows.js'
import { copyRows } from '../services/rows-clipboard.js'
import { CODE_KIND, present, QUOTE_KIND, type PasteReceipt, hostTimeZone } from '@aleph/shared'
import { setBlockKind } from '../services/search.js'
import { setSearchQuery } from '../services/search-queries.js'
import { setBlockView } from '../services/views.js'
import { setTagExtends } from '../services/tag-extends.js'
import { fieldRowId } from '../services/tag-fields.js'
import { positionAfterLast } from '../services/positions.js'
import { keepTrail, replaceTrailPath } from '../services/trail-keep.js'
import { setDatePropertyValue } from '../services/date-values.js'
import { writeGraphPositions } from '../services/graph.js'
import { setAssetWidth } from '../services/asset-widths.js'
import { setCoverPosition } from '../services/node-looks.js'
import { deleteForGood } from '../services/trash-view.js'
import { restoreBlock } from '../services/trash.js'
import { WorkspaceCopies } from '../workspace-files.js'
import { PlacesCopy, placesHere } from '../graph-places.js'
import { settleGraph, takeGraphDelta } from '../services/graph-kept.js'
import { saveGraphPlaces } from '../services/graph-place-saves.js'
import { loadWorkspace } from './load.js'
import { corpusText, writeFolderText } from './test-support.js'
import { renderWorkspace, serializeWorkspace } from './sync.js'
import { renderTrash } from './trash-render.js'
import { loadFiles } from './load-files.js'
import { openDatabase } from '../db/index.js'
import { builtUp, calendarIds, graphDiff, graphOf, type Graph } from './test-support.js'
import { writtenValues } from '../../../test-support/org-text.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { SOURCE as WRITER_SOURCE } from '../../../test-support/writer-workspace.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const HOME = '00000000-0000-0000-0000-000000000008'
const TASK = 'fa000000-0000-4000-a000-000000000001'
const STATUS = 'fb000000-0000-4000-a000-000000000001'
const TODO = 'fc000000-0000-4000-a000-000000000001'
const DONE = 'fc000000-0000-4000-a000-000000000003'
const PROJECT = 'fd000000-0000-4000-a000-000000000001'
const STEP = 'fd000000-0000-4000-a000-000000000002'
const DETAIL = 'fd000000-0000-4000-a000-000000000003'
const PERSON = 'fd000000-0000-4000-a000-000000000004'
const MENTION = 'fd000000-0000-4000-a000-000000000005'
const WRITE = 'fd000000-0000-4000-a000-000000000006'
const TEMPLATE_ROW = 'fe000000-0000-4000-a000-000000000009'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`

// A project with a step and a detail under it; a person mentioned from
// another row; a #task with a status field, Todo and Done, a template row,
// and a task carrying it.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME) +
  h(3, 'Project', PROJECT) +
  h(4, 'A step', STEP) +
  h(5, 'A detail', DETAIL) +
  h(3, 'Ana', PERSON) +
  h(3, `Lunch with [[id:${PERSON}][Ana]]`, MENTION) +
  h(3, 'TODO Write the thing  :task:', WRITE, `:status: [[id:${TODO}][Todo]]\n`) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'task', TASK, `:COLOR: teal\n:TASK: on\n:TASK_FIELD: [[id:${STATUS}][status]]\n:TASK_DONE: [[id:${DONE}][Done]]\n:TASK_TODO: [[id:${TODO}][Todo]]\n`) +
  h(4, 'Fields', 'fe000000-0000-4000-a000-000000000001', ':KIND: fields\n') +
  `***** [[ref:${STATUS}][status]]\n` +
  h(4, 'Template', 'fe000000-0000-4000-a000-000000000003', ':KIND: template\n') +
  h(5, 'Checklist', TEMPLATE_ROW) +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'status', STATUS, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n') +
  h(4, 'Options', 'fe000000-0000-4000-a000-000000000002', ':KIND: options\n') +
  h(5, 'Todo', TODO) +
  h(5, 'Done', DONE)

/**
 * `act` on a first open, the file written as the flusher writes it, and the
 * folder's copies as the session writes them; then the kept index and a
 * fresh rebuild of that folder, side by side.
 */
function session(...acts: Array<(ctx: Ctx) => void>): {
  path: LaunchPath
  kept: Graph
  rebuilt: Graph
} {
  return sessionOf(SOURCE, ...acts)
}

/** `session`, from another first file. */
function sessionOf(source: string, ...acts: Array<(ctx: Ctx) => void>): {
  path: LaunchPath
  kept: Graph
  rebuilt: Graph
} {
  const root = mkdtempSync(join(tmpdir(), 'aleph-kept-index-'))
  const opts = { load: (db: Database, content: string, trash: string) => { loadWorkspace(db, content, { trash }) }, loadVersion: 'b', zone: hostTimeZone() }
  // The workspace folder, written from `source` (EA12a).
  const folder = join(root, 'w')
  const open = (dir: string) => {
    const opened = openWorkspaceIndex(dir, folder, opts)
    if (!opened.ok) throw opened.error
    return opened
  }
  try {
    writeFolderText(folder, source)
    for (const act of acts) {
      const db = open(join(root, 'kept')).db
      // The copies as a session writes them, the Graph's places' groups with them (EA14d, part 5).
      const copies = new WorkspaceCopies(db, folder, undefined, heard => new PlacesCopy(db, folder, placesHere(() => db), heard))
      copies.install()
      act({ db, requestOrgSync: () => { markIndexDirty(db) } })
      writeWorkspaceFiles(db, folder, join(root, 'kept'), 'b', Date.now(), readOrgFileRecords(db), false)
      copies.close()
      db.close()
    }

    const again = open(join(root, 'kept'))
    const kept = graphOf(again.db)
    // Each list's kept counts are what a count of the kept index's tables gives (EA15b part 5b).
    expect(listRowsApart(again.db, 'the kept index')).toBe('')
    // And the log of field rows to settle ends the open empty (EA15b part 6).
    expect(again.db.prepare('SELECT COUNT(*) FROM fields_owed').pluck().get()).toBe(0)
    const fresh = builtUp(open(join(root, 'rebuilt')).db) // its rows' text built, as the steps after an open build it
    const rebuilt = graphOf(fresh)
    expect(calendarIds(again.db), 'the Calendar a load makes (#1350)').toEqual(calendarIds(fresh))
    for (const db of [again.db, fresh]) db.close()
    return { path: again.path, kept, rebuilt }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** Each part of the two snapshots, with only what differs spelled out. */
function expectSame(kept: Graph, rebuilt: Graph): void {
  expect(graphDiff(kept, rebuilt)).toBe('')
}

const placementOf = (ctx: Ctx, blockId: string, parentId: string) =>
  ctx.db
    .prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?')
    .pluck()
    .get(blockId, parentId) as string

/** The Library's view as a load gives it, Created, newest first (EA12c). */
const LIBRARY_VIEW = {
  block_id: '00000000-0000-0000-0000-000000000002',
  sort_by: 'created',
  sort_property_id: null,
  sort_desc: 1,
  group_property_id: null,
  hide_done: 0,
  show_fields: null, show_path: 0,
  layout: null, card_picture: null, card_picture_property_id: null, numbered: 0,
}

describe('an index opened without a load is the one a rebuild makes', () => {
  // Each of the writer's fixed cases, on the writer's own workspace (W13): its writes, then the files, then
  // the index kept and the index a rebuild makes. One case is apart today, filed (the case's name
  // starts as listed); `it.fails` turns red when it is put right, and the entry goes.
  const APART = [
    ['after rows Aleph takes away for good', 1323],
  ] as const
  for (const [name, run] of SCENARIOS) {
    const apart = APART.some(([start]) => name.startsWith(start))
    ;(apart ? it.fails : it)(`after the writer’s case ${name}`, () => {
      const { path, kept, rebuilt } = sessionOf(WRITER_SOURCE, ctx => {
        run(ctx, () => {})
      })
      expect(path).toBe('kept')
      expectSame(kept, rebuilt)
    })
  }

  // A value given no node of its own: a load backs every value with a block, so the index holds one too (#1324).
  // Until then the kept index held the two values as bare text, and a rebuild of its files held two blocks.
  it('after values added with no node of their own', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const list = createPropertyDefinition(ctx, 'ingredients', 'free', true).id
      const field = { id: fieldRowId(PROJECT, list), blockId: PROJECT, propertyId: list }
      addPropertyValue(ctx, field, 'flour', null)
      addPropertyValue(ctx, field, 'water', null)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  // The load's clone repairs (./clone-repairs.ts) are part of what a
  // rebuild makes, so a kept index already carries them.
  it('after a load that turned a sole-link row into a clone and a day clone into a link', () => {
    const DAY = 'fd000000-0000-4000-a000-000000000010'
    const withRepairs =
      SOURCE.replace(
        h(5, 'A detail', DETAIL),
        h(5, 'A detail', DETAIL) + h(4, `[[id:${PERSON}][Ana]]`, 'fd000000-0000-4000-a000-000000000011') +
          `**** [[ref:${DAY}][24]]\n`,
      ) +
      h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
      h(3, '2026', 'fd000000-0000-4000-a000-000000000012') +
      h(4, '2026-09 September', 'fd000000-0000-4000-a000-000000000013') +
      h(5, '2026-09-24 Thursday', DAY)
    const { path, kept, rebuilt } = sessionOf(withRepairs, ctx => {
      updateBlock(ctx, STEP, 'A first step', null)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.file).toContain('Thursday, 24 September')
    expect(kept.file).not.toContain('fd000000-0000-4000-a000-000000000011')
  })

  it('after Date values: a day link from before DT1, a pick with a time and an end (DT1)', () => {
    const MEETING = 'fd000000-0000-4000-a000-000000000020'
    const DAY = 'fd000000-0000-4000-a000-000000000021'
    const HORA = 'fd000000-0000-4000-a000-000000000022'
    const dated =
      SOURCE.replace(h(3, 'Ana', PERSON), h(3, 'Ana', PERSON) + h(3, 'Meeting', MEETING, `:hora: [[id:${DAY}][2026-09-24]]\n`)) +
      h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
      h(3, '2026', 'fd000000-0000-4000-a000-000000000023') +
      h(4, '2026-09 September', 'fd000000-0000-4000-a000-000000000024') +
      h(5, '2026-09-24 Thursday', DAY) +
      h(3, 'hora', HORA, ':TYPE: date\n:MULTI: true\n')
    // The definition goes under Properties, where definitions load from.
    const source = dated.replace(h(3, 'hora', HORA, ':TYPE: date\n:MULTI: true\n'), '').replace(
      h(2, 'Properties', '00000000-0000-0000-0000-000000000005'),
      h(2, 'Properties', '00000000-0000-0000-0000-000000000005') + h(3, 'hora', HORA, ':TYPE: date\n:MULTI: true\n'),
    )
    const { path, kept, rebuilt } = sessionOf(
      source,
      ctx => {
        const field = present(getBlockProperties(ctx, MEETING).find(p => p.propertyId === HORA))
        setDatePropertyValue(ctx, present(field.values[0]).id, '2026-09-24T14:00/2026-09-24T15:30')
      },
      ctx => {
        const field = present(getBlockProperties(ctx, MEETING).find(p => p.propertyId === HORA))
        const added = addPropertyValue(ctx, field, '', null)
        setDatePropertyValue(ctx, added.id, '2026-10-01/2026-10-03')
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    // Each Date value is its node's heading in the meeting's Properties
    // outline, the stamp its title (docs/plans/fields-as-rows.md, decision 9).
    const dates = writtenValues(kept.file, MEETING)
    expect(dates.map(v => v.title)).toEqual(['<2026-09-24 Thu 14:00-15:30>', '<2026-10-01 Thu>--<2026-10-03 Sat>'])
    expect(dates.every(v => v.id !== null)).toBe(true)
  })

  it('after edits: text, a new row, a tag, a value, a task ticked', () => {
    const { path, kept, rebuilt } = session(ctx => {
      updateBlock(ctx, STEP, 'A first step', null)
      createBlock(ctx, 'A new row', null, HOME, 'zz')
      addTag(ctx, PROJECT, 'task')
      const status = present(getBlockProperties(ctx, PROJECT).find(p => p.propertyId === STATUS))
      addPropertyValue(ctx, status, 'Done', DONE)
      setTaskState(ctx, WRITE, 'done')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a field takes nodes and a node made in its cell is picked twice', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const crew = createPropertyDefinition(ctx, 'crew', 'free', true)
      updatePropertyDefinition(ctx, crew.id, { valuesMode: 'nodes' })
      createSourceSearch(ctx, crew.id)
      // A node with no row: its places are the two values.
      const made = createBlock(ctx, 'Mercury', null, null, 'a0').block.id
      addPropertyValue(ctx, { id: 'n1', blockId: STEP, propertyId: crew.id }, 'Mercury', made)
      addPropertyValue(ctx, { id: 'n2', blockId: PROJECT, propertyId: crew.id }, 'Mercury', made)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    // Free and multi are the defaults, left out (docs/plans/leaner-files.md).
    expect(kept.file).toMatch(/:ID: [^\n]+\n:CREATED: [^\n]+\n(:UPDATED: [^\n]+\n)?:VALUES: nodes\n/u)
  })

  it('after a row saved with its text ending in a space, the caret still in it (2026-11-14, #1739)', () => {
    const { path, kept, rebuilt } = session(ctx => {
      updateBlock(ctx, STEP, 'as you can imagine. ', null)
      createBlock(ctx, 'a row typed  ', null, HOME, 'zz')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.file).toContain('as you can imagine.\n')
    expect(kept.file).toContain('a row typed\n')
  })

  it('after a field value that held text, made in its field, removed to the Trash, and another one undone (2026-11-14)', () => {
    const WHO = 'fd000000-0000-4000-a000-000000000098'
    const withField =
      SOURCE.replace(h(3, 'Project', PROJECT), h(3, 'Project', PROJECT, `:participantes: [[id:${PERSON}][Ana]]\n`)) +
      h(3, 'participantes', WHO, ':TYPE: free\n:MULTI: true\n')
    const source = withField.replace(h(3, 'participantes', WHO, ':TYPE: free\n:MULTI: true\n'), '').replace(
      h(2, 'Properties', '00000000-0000-0000-0000-000000000005'),
      h(2, 'Properties', '00000000-0000-0000-0000-000000000005') + h(3, 'participantes', WHO, ':TYPE: free\n:MULTI: true\n'),
    )
    const address = (ctx: Ctx) => {
      const f = present(getBlockProperties(ctx, PROJECT).find(p => p.propertyId === WHO))
      return { id: f.id, blockId: PROJECT, propertyId: WHO }
    }
    const made = (ctx: Ctx, name: string) => {
      const node = createBlock(ctx, name, null, null, '').block.id
      return { node, value: addPropertyValue(ctx, address(ctx), name, node).id }
    }
    const { path, kept, rebuilt } = sessionOf(
      source,
      ctx => {
        const { value } = made(ctx, 'Joaquim')
        removeValue(ctx, value, true)
      },
      ctx => {
        const { node, value } = made(ctx, 'Joana')
        removeValue(ctx, value, true)
        restoreRemovedValue(ctx, address(ctx), 'Joana', node, node)
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    // The node made in its field has no place of its own: the project's
    // outline writes it in full (docs/plans/fields-as-rows.md, decision 2).
    expect(writtenValues(kept.file, PROJECT).some(v => v.title === 'Joana' && v.id !== null)).toBe(true)
  })

  it('after a block with rows under it goes to the trash', () => {
    const { path, kept, rebuilt } = session(ctx => {
      deleteRendering(ctx, placementOf(ctx, STEP, PROJECT))
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.search.detail).toEqual([])
  })

  it('after a block something links to goes to the trash', () => {
    const { path, kept, rebuilt } = session(ctx => {
      deleteRendering(ctx, placementOf(ctx, PERSON, HOME))
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a clone, and a tag taken off', () => {
    const { path, kept, rebuilt } = session(ctx => {
      createPlacement(ctx, DETAIL, HOME, 'zz')
      removeTag(ctx, WRITE, 'task')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after visiting a day and leaving it empty, and writing on another', () => {
    const { path, kept, rebuilt } = session(ctx => {
      getOrCreateDate(ctx, 2026, 9, 12)
      const { dayId } = getOrCreateDate(ctx, 2026, 9, 13)
      createBlock(ctx, 'Something happened', null, dayId, 'a0')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a tag comes off a block holding its value, then another session puts it back', () => {
    const { path, kept, rebuilt } = session(
      ctx => removeTag(ctx, WRITE, 'task'),
      ctx => addTag(ctx, WRITE, 'task'),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after an option a value points at goes to the trash', () => {
    const { path, kept, rebuilt } = session(ctx => {
      deleteRendering(ctx, placementOf(ctx, TODO, 'fe000000-0000-4000-a000-000000000002'))
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a note, a move, and a row trashed in a second session', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        setBlockNote(ctx, PROJECT, 'Why this matters.\n\nA second paragraph.')
        movePlacement(ctx, placementOf(ctx, DETAIL, STEP), PROJECT, 'zz')
      },
      ctx => deleteRendering(ctx, placementOf(ctx, STEP, PROJECT)),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.search.detail).toEqual([DETAIL])
  })

  it('after positions saved, images resized, covers moved, and rows with widths trashed, one deleted for good (V2)', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        writeGraphPositions(ctx, [
          [PERSON, 10.4, -3.6],
          ['tag:task', 1, 2],
        ])
        for (const [id, file, width, y] of [[PROJECT, 'a', 320, 30], [STEP, 'b', 200, 62.46], [DETAIL, 'c', 100, null], [MENTION, 'd', 50, 75]] as const) {
          setAssetWidth(ctx, id, `assets/${file}.png`, width)
          if (y !== null) setCoverPosition(ctx, id, `assets/${file}.png`, y)
        }
      },
      ctx => {
        deleteRendering(ctx, placementOf(ctx, STEP, PROJECT))
        trashBlock(ctx, MENTION)
      },
      ctx => { deleteForGood(ctx, [MENTION]) },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.positions).toEqual([`${PERSON} [10, -4]`, 'tag:task [1, 2]'])
    // A trashed row keeps its width and its cover's place (3b) for a restore, and so does the row under it, which
    // the trash holds with it since EA4; the row deleted for good loses them.
    expect([kept.widths, kept.covers]).toEqual([[`${PROJECT} assets/a.png 320`, `${STEP} assets/b.png 200`, `${DETAIL} assets/c.png 100`], [`${PROJECT} assets/a.png 30`, `${STEP} assets/b.png 62.5`]])
    expect(kept.trash.map(t => t.split(' ')[0]).sort()).toEqual([STEP, DETAIL].sort())
    expect(kept.trash.find(t => t.startsWith(DETAIL))).toContain(`with ${STEP}`)
  })

  it('after a run of the whole graph’s places, a drag, and a node let go with its layout place (EA14d, part 5)', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        // A window whose copy holds the graph as the open built it.
        settleGraph(ctx.db)
        takeGraphDelta(ctx.db)
        const nodes = ctx.db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
        saveGraphPlaces(ctx, { seq: 0, slots: nodes, x: nodes.map(s => s * 10), y: nodes.map(s => -s), whole: true }, 0)
        writeGraphPositions(ctx, [[PERSON, 5, 6]])
      },
      // The task leaves the graph with its tag: it keeps its layout place as its own.
      ctx => removeTag(ctx, STEP, 'task'),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.positions.length).toBeGreaterThan(3)
    expect(kept.positions).toContain(`${PERSON} [5, 6]`)
  })

  it('after a field emptied, and a tag field hidden on one block (P3)', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const status = present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === STATUS))
      removePropertyValue(ctx, present(status.values[0]).id)
      addTag(ctx, PROJECT, 'task')
      hideBlockField(ctx, PROJECT, STATUS)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.properties).toEqual([])
    expect(kept.hidden).toEqual([`${PROJECT} hides ${STATUS}`])
  })

  it('after a hidden field\'s definition goes to the trash, by a rebuild', () => {
    let rating = ''
    const { path, kept, rebuilt } = session(ctx => {
      // A field of its own: trashing `status`, which #task's checkbox maps
      // onto, settles its task setting only at the second save (TASKS.md).
      rating = createPropertyDefinition(ctx, 'rating', 'free', false).id
      addTagProperty(ctx, 'task', rating)
      hideBlockField(ctx, WRITE, rating)
      deletePropertyDefinition(ctx, rating)
    })
    // The binding to the field in the trash rebuilds (EA4); the mark stays, named by the field's id (backlog #1376).
    expect(path).toBe('rebuilt')
    expectSame(kept, rebuilt)
    expect(kept.hidden).toEqual([`${WRITE} hides ${rating}`])
  })

  it('after a value takes children (FD5)', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const value = ctx.db
        .prepare(
          'SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
            'WHERE v.ref_block_id IS NOT NULL LIMIT 1',
        )
        .pluck()
        .get() as string
      createBlock(ctx, 'under a value', null, value, 'a0')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after views set, and the field one sorts by goes to the trash (V1)', () => {
    let rating = ''
    const { kept, rebuilt } = session(ctx => {
      rating = createPropertyDefinition(ctx, 'rating', 'number', false).id
      setBlockView(ctx, PROJECT, { sort: { by: 'field', propertyId: rating, desc: true }, groupPropertyId: STATUS, hideDone: true, showFields: null, showPath: false })
      setBlockView(ctx, HOME, { sort: { by: 'field', propertyId: rating, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'cards', cardPicture: { source: 'field', propertyId: rating, fit: true } })
      deletePropertyDefinition(ctx, rating)
    })
    expectSame(kept, rebuilt)
    // Both views stay whole, a card's picture too: the files name the field in the trash by its id (backlog #1376).
    // The Library's is its default, which no file holds (EA12c).
    expect(kept.views).toEqual([
      LIBRARY_VIEW,
      { block_id: HOME, sort_by: 'field', sort_property_id: rating, sort_desc: 0, group_property_id: null, hide_done: 0, show_fields: null, show_path: 0, layout: 'cards', card_picture: 'field fit', card_picture_property_id: rating, numbered: 0 },
      { block_id: PROJECT, sort_by: 'field', sort_property_id: rating, sort_desc: 1, group_property_id: STATUS, hide_done: 1, show_fields: null, show_path: 0, layout: null, card_picture: null, card_picture_property_id: null, numbered: 0 },
    ].sort((a, b) => (a.block_id < b.block_id ? -1 : 1)))
  })

  it('after a list shows fields, and one it shows goes to the trash (:SHOW:)', () => {
    let rating = ''
    let tempo = ''
    const { kept, rebuilt } = session(ctx => {
      rating = createPropertyDefinition(ctx, 'rating', 'number', false).id
      tempo = createPropertyDefinition(ctx, 'tempo', 'number', false).id
      // Sorted by rating, showing tempo alone: rating's own place hidden.
      setBlockView(ctx, PROJECT, { sort: { by: 'field', propertyId: rating, desc: false }, groupPropertyId: null, hideDone: false, showFields: [tempo], showPath: false })
      // Showing status and rating, with paths.
      setBlockView(ctx, HOME, { sort: null, groupPropertyId: null, hideDone: false, showFields: [STATUS, rating], showPath: true })
      // Hiding the sort's own field.
      setBlockView(ctx, PERSON, { sort: { by: 'field', propertyId: rating, desc: true }, groupPropertyId: null, hideDone: false, showFields: [], showPath: false })
      deletePropertyDefinition(ctx, rating)
    })
    expectSame(kept, rebuilt)
    // Every view stays whole: the files name the field in the trash by its id (backlog #1376).
    expect(kept.views).toEqual([
      LIBRARY_VIEW,
      { block_id: HOME, sort_by: null, sort_property_id: null, sort_desc: 0, group_property_id: null, hide_done: 0, show_fields: JSON.stringify([STATUS, rating]), show_path: 1, layout: null, card_picture: null, card_picture_property_id: null, numbered: 0 },
      { block_id: PERSON, sort_by: 'field', sort_property_id: rating, sort_desc: 1, group_property_id: null, hide_done: 0, show_fields: '[]', show_path: 0, layout: null, card_picture: null, card_picture_property_id: null, numbered: 0 },
      { block_id: PROJECT, sort_by: 'field', sort_property_id: rating, sort_desc: 0, group_property_id: null, hide_done: 0, show_fields: JSON.stringify([tempo]), show_path: 0, layout: null, card_picture: null, card_picture_property_id: null, numbered: 0 },
    ].sort((a, b) => (a.block_id < b.block_id ? -1 : 1)))
  })

  it('after the definition a tag\'s checkbox maps onto goes to the trash', () => {
    const { kept, rebuilt } = session(ctx => {
      deletePropertyDefinition(ctx, STATUS)
      // The first save names none of the trashed definition's blocks: its
      // options went with the field, though only the definition is in the
      // trash (the index keeps the setting, for undo).
      expect(serializeWorkspace(ctx.db)).not.toMatch(/:TASK_(FIELD|DONE|TODO):/)
    })
    expectSame(kept, rebuilt)
  })

  // Delete for good runs with the foreign keys off, and left what a field or
  // a tag held after its block: what a load of the files never builds
  // (2026-11-30). The trash and the Delete for good are one session: a trash
  // alone ends with a rebuild at the next open, which hides the difference.
  it('after a field a tag binds, a row holds, another hides and a view sorts and groups by, deleted for good', () => {
    let rating = ''
    const { path, kept, rebuilt } = session(
      ctx => {
        rating = createPropertyDefinition(ctx, 'rating', 'free', false).id
        addTagProperty(ctx, 'task', rating)
        addPropertyValue(ctx, { id: 'held', blockId: WRITE, propertyId: rating }, 'Ana', PERSON)
        addTag(ctx, PROJECT, 'task')
        hideBlockField(ctx, PROJECT, rating)
        setBlockView(ctx, HOME, { sort: { by: 'field', propertyId: rating, desc: false }, groupPropertyId: rating, hideDone: false, showFields: null, showPath: false, layout: 'cards', cardPicture: { source: 'field', propertyId: rating, fit: false } })
      },
      ctx => {
        trashBlock(ctx, rating)
        deleteForGood(ctx, [rating])
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.properties).toContain(`${WRITE} rating - adhoc`)
  })

  it('after a tag with a colour that extends another, deleted for good', () => {
    const IDEA = 'fa000000-0000-4000-a000-000000000009'
    const PROPS_ID = '00000000-0000-0000-0000-000000000005'
    const { path, kept, rebuilt } = sessionOf(
      SOURCE.replace(h(2, 'Properties', PROPS_ID), h(3, 'idea', IDEA, ':COLOR: red\n:EXTENDS: task\n') + h(2, 'Properties', PROPS_ID)),
      ctx => {
        trashBlock(ctx, IDEA)
        deleteForGood(ctx, [IDEA])
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it("after the field a tag's checkbox maps onto, deleted for good", () => {
    const { path, kept, rebuilt } = session(ctx => {
      trashBlock(ctx, STATUS)
      deleteForGood(ctx, [STATUS])
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.settings).toContainEqual(expect.objectContaining({ tag_id: TASK, field_id: null, done_id: null, todo_id: null }))
  })

  it("after a field's Options deleted for good, the option a row names staying", () => {
    const OPTIONS = 'fe000000-0000-4000-a000-000000000002'
    const { path, kept, rebuilt } = session(ctx => {
      trashBlock(ctx, OPTIONS)
      deleteForGood(ctx, [OPTIONS])
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  // The open settles the rows the last session's writes logged (EA15b part 6,
  // migration v46): a field unbound, bound again, and a tag's Extends
  // changed each log every block.
  it('after a field holding a node is unbound from its tag, and bound again in a later session', () => {
    let rating = ''
    const unbound = session(
      ctx => {
        rating = createPropertyDefinition(ctx, 'rating', 'free', false).id
        addTagProperty(ctx, 'task', rating)
        addPropertyValue(ctx, { id: fieldRowId(WRITE, rating), blockId: WRITE, propertyId: rating }, 'Ana', PERSON)
      },
      ctx => {
        removeTagProperty(ctx, 'task', rating)
      },
    )
    expect(unbound.path).toBe('kept')
    expectSame(unbound.kept, unbound.rebuilt)
    expect(unbound.kept.properties).toContain(`${WRITE} rating ${rating} adhoc`)
    const bound = session(
      ctx => {
        rating = createPropertyDefinition(ctx, 'rating', 'free', false).id
        addPropertyValue(ctx, { id: fieldRowId(WRITE, rating), blockId: WRITE, propertyId: rating }, 'Ana', PERSON)
      },
      ctx => {
        addTagProperty(ctx, 'task', rating)
      },
    )
    expect(bound.path).toBe('kept')
    expectSame(bound.kept, bound.rebuilt)
    expect(bound.kept.properties).toContain(`${WRITE} rating ${rating} tag`)
  })

  it('after a tag stops extending the tag that gave its block a field', () => {
    const choreId = (ctx: Ctx) =>
      ctx.db.prepare("SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id WHERE p.parent_id = '00000000-0000-0000-0000-000000000004' AND b.content = 'chore'").pluck().get() as string
    const { path, kept, rebuilt } = session(
      ctx => {
        addTag(ctx, STEP, 'chore')
        setTagExtends(ctx, choreId(ctx), ['task'])
        addPropertyValue(ctx, { id: fieldRowId(STEP, STATUS), blockId: STEP, propertyId: STATUS }, 'Todo', TODO)
      },
      ctx => {
        setTagExtends(ctx, choreId(ctx), [])
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.properties).toContain(`${STEP} status ${STATUS} adhoc`)
  })

  it('after a tag is deleted, kept, the fields it bound left where they are', () => {
    const { path, kept, rebuilt } = session(ctx => {
      deleteTag(ctx, 'task')
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.trash.map(t => t.split(' ')[0])).not.toContain(STATUS)
  })

  it('after a tag is deleted from more rows than a turn of the open settles', () => {
    // 1,100 rows owe their field to the open: more than one turn (`OWED_CHUNK`, E104).
    // Each value names one node, as a value a load builds does.
    const { path, kept, rebuilt } = session(ctx => {
      ctx.db.transaction(() => {
        const stage = createPropertyDefinition(ctx, 'stage', 'free', false)
        addTagProperty(ctx, 'project', stage.id)
        const drafting = createBlock(ctx, 'Drafting', null, HOME, positionAfterLast(ctx.db, HOME)).block.id
        for (let i = 0; i < 1_100; i++) {
          const row = createBlock(ctx, `Row ${String(i)}`, null, HOME, positionAfterLast(ctx.db, HOME)).block.id
          addTag(ctx, row, 'project')
          addPropertyValue(ctx, { id: fieldRowId(row, stage.id), blockId: row, propertyId: stage.id }, 'Drafting', drafting)
        }
        deleteTag(ctx, 'project')
      })()
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after code blocks: made, given a language, tagged, cloned, copied by a template, and one undone (C3)', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        setBlockKind(ctx, STEP, 'code')
        updateBlock(ctx, STEP, `def f():\n    return "[[id:${PERSON}][Ana]]"\n\n* not a heading\n#+end_src\n`, null)
        setCodeHeader(ctx, STEP, 'python :results output')
        addTag(ctx, STEP, 'snippet')
        createPlacement(ctx, STEP, HOME, 'zz')
        setBlockKind(ctx, TEMPLATE_ROW, 'code')
        updateBlock(ctx, TEMPLATE_ROW, 'echo one\necho two', null)
        addTag(ctx, PROJECT, 'task')
      },
      ctx => {
        setBlockKind(ctx, DETAIL, 'code')
        updateBlock(ctx, DETAIL, '  x  ', null)
        setCodeHeader(ctx, DETAIL, 'sh')
        setBlockKind(ctx, DETAIL, null)
        setBlockKind(ctx, PERSON, 'code')
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.blocks.filter(b => b['kind'] === 'code').map(b => b['code_header'])).toContain('python :results output')
    // The template row's copy on the project is a code block too.
    expect(kept.blocks.filter(b => b['kind'] === 'code' && b['content'] === 'echo one\necho two')).toHaveLength(2)
  })

  it('after trails: kept, an end renamed, one turned into text, one with its path replaced (TQ3)', () => {
    const path = { stops: [MENTION, PERSON], hops: [{ kind: 'link' as const, reason: 'mentions' }] }
    const { path: opened, kept, rebuilt } = session(
      ctx => {
        keepTrail(ctx, { from: MENTION, to: PERSON, path })
        const second = keepTrail(ctx, { from: MENTION, to: PERSON, path })
        updateBlock(ctx, PERSON, 'Ana Lima', null)
        setBlockKind(ctx, second.trailId, null)
      },
      ctx => {
        const [trail] = ctx.db.prepare("SELECT id FROM blocks WHERE kind = 'trail'").pluck().all() as string[]
        replaceTrailPath(ctx, {
          trailId: present(trail),
          path: { stops: [MENTION, PERSON], hops: [{ kind: 'meaning', reason: 'close in meaning', score: 0.93 }] },
        })
      },
    )
    expect(opened).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.trails).toEqual([expect.objectContaining({ from_id: MENTION, to_id: PERSON, to_label: 'Ana Lima' })])
  })

  it('after search nodes: one turned into a code block, one into a quote, one kept', () => {
    // The file writes `:QUERY:` for a search node alone, so a load gives the
    // other two no question; the session keeps theirs for an undo.
    const { path, kept, rebuilt } = session(ctx => {
      for (const id of [STEP, DETAIL, MENTION]) {
        setBlockKind(ctx, id, 'search')
        setSearchQuery(ctx, id, { filter: { kind: 'text', text: 'ana', exact: false } })
      }
      setBlockKind(ctx, STEP, CODE_KIND)
      setBlockKind(ctx, DETAIL, QUOTE_KIND)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.queries.map(q => q['block_id'])).toEqual([MENTION])
  })

  it('after clippings from a PDF: made out of page order, one cloned, one turned back, one trashed (MD2)', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        updateBlock(ctx, PROJECT, '[[file:assets/paper.pdf][paper.pdf]]', null)
        clipPassage(ctx, PROJECT, 'From page three.', '(3 . 0.4213)', 'assets/paper.pdf')
        const first = clipPassage(ctx, PROJECT, 'From page one, with a * star and [[id:' + PERSON + '][Ana]].', '1', 'assets/paper.pdf')
        clipPassage(ctx, PROJECT, 'Lower on page three.', '(3 0.9 . 0.1)', 'assets/paper.pdf')
        createPlacement(ctx, first.block.id, HOME, 'zz')
      },
      ctx => {
        // In content order: page one, page three, lower on page three.
        const quotes = ctx.db.prepare("SELECT id FROM blocks WHERE kind = 'quote' ORDER BY content").pluck().all() as string[]
        setBlockKind(ctx, present(quotes[0]), null)
        setBlockNote(ctx, present(quotes[1]), 'A remark on it.')
        trashBlock(ctx, present(quotes[2]))
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    const turnedBack = kept.blocks.find(b => String(b['content']).startsWith('From page one'))
    expect(turnedBack).toMatchObject({ kind: null, clip_place: null })
    expect(kept.blocks.find(b => b['content'] === 'From page three.')).toMatchObject({ kind: 'quote', clip_place: '(3 . 0.4213)', note: 'A remark on it.' })
  })

  // Rows on the clipboard (docs/plans/rows-on-the-clipboard.md): what a
  // paste writes is what a load of the saved file builds.
  const copyOf = (ctx: Ctx, blockId: string, parentId: string, mode: 'copy' | 'cut' = 'copy') =>
    JSON.stringify(copyRows(ctx, { rows: [{ placementId: placementOf(ctx, blockId, parentId), blockId }], mode }).payload)

  it('after pastes of copied rows, of Org with tags and fields, and of indented text', () => {
    const { path, kept, rebuilt } = session(ctx => {
      pasteRows(ctx, { target: { kind: 'end', parentId: HOME }, payload: copyOf(ctx, PROJECT, HOME), text: '' })
      pasteRows(ctx, { target: { kind: 'end', parentId: HOME }, payload: copyOf(ctx, WRITE, HOME), text: '' })
      pasteRows(ctx, {
        target: { kind: 'end', parentId: HOME },
        payload: null,
        text: `* TODO Pasted task  :task:\n:PROPERTIES:\n:status: [[id:${TODO}][Todo]]\n:END:\n** under it\n* new [[id:${PERSON}][Ana]] and [[id:ff000000-0000-4000-a000-0000000000ff][Ghost]]  :fresh_tag:\n`,
      })
      pasteRows(ctx, { target: { kind: 'end', parentId: PROJECT }, payload: null, text: '- one\n  - two\n- three' })
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a cut pasted elsewhere, Paste as Clones, and a Duplicate', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const payload = copyOf(ctx, STEP, PROJECT, 'cut')
      deleteRendering(ctx, placementOf(ctx, STEP, PROJECT))
      pasteRows(ctx, { target: { kind: 'end', parentId: HOME }, payload, text: '' })
      pasteRows(ctx, { target: { kind: 'end', parentId: PROJECT }, payload: copyOf(ctx, PERSON, HOME), text: '', asClones: true })
      duplicateRows(ctx, { rows: [{ placementId: placementOf(ctx, WRITE, HOME), blockId: WRITE }] })
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a paste undone in a second session', () => {
    let receipt: PasteReceipt | null = null
    const { path, kept, rebuilt } = session(
      ctx => {
        receipt = pasteRows(ctx, { target: { kind: 'end', parentId: HOME }, payload: copyOf(ctx, PROJECT, HOME), text: '' }).receipt
      },
      ctx => {
        undoPasteRows(ctx, present(receipt))
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })
  // EA4 (docs/plans/ea4-trash-from-the-index.md): a trashed block keeps its
  // rows across opens, and the trash file gives a rebuild the same.
  it('after a row with rows under it goes to the trash, opened twice: kept, and listed with its rows', () => {
    const { path, kept, rebuilt } = session(
      ctx => deleteRendering(ctx, placementOf(ctx, STEP, PROJECT)),
      () => {},
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.listed).toEqual([STEP])
    expect(kept.blocks.map(b => b['id'])).toContain(DETAIL)
    expect(kept.trashFile).toContain(`:ID: ${STEP}`)
    expect(kept.trashFile).toContain(`:ID: ${DETAIL}`)
    expect(kept.file).not.toContain(STEP)
  })

  it('after two neighbours go to the trash, the second first, and one comes back in a later session', () => {
    const { path, kept, rebuilt } = session(
      ctx => {
        trashBlock(ctx, MENTION)
        trashBlock(ctx, PERSON)
      },
      ctx => restoreBlock(ctx, PERSON),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.listed).toEqual([MENTION])
    // Back where it was, before the row that went with it.
    const home = kept.children.filter(c => c.startsWith(`${HOME} > `)).map(c => c.split(' > ')[1])
    expect(home.indexOf(PERSON)).toBeLessThan(home.indexOf(MENTION))
  })

  it('after a tagged row, filed in the Library, goes to the trash with a row trashed under it first', () => {
    const { path, kept, rebuilt } = session(
      ctx => addTag(ctx, PROJECT, 'task'),
      ctx => {
        trashBlock(ctx, DETAIL)
        trashBlock(ctx, PROJECT)
      },
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    // The two entries, and the rows they hold: the step between them, and
    // the template's copy on the project.
    const entries = kept.trash.filter(t => !t.includes(' with ')).map(t => t.split(' ')[0])
    expect(entries.sort()).toEqual([PROJECT, DETAIL].sort())
    expect(kept.trash.find(t => t.startsWith(STEP))).toContain(`with ${PROJECT}`)
    expect(kept.listed).toEqual([PROJECT])
  })

  // Found by EA11's reload test (2026-10-28): the broadcast read a trashed
  // row's copies as missing, the trash holding them, and each load made them
  // again.
  it('loaded again and again, a tagged row in the trash keeps one copy of its template', () => {
    const corpus = join(import.meta.dirname, 'corpus')
    let files = { text: corpusText(), trash: readFileSync(join(corpus, 'trash.org'), 'utf8') }
    const GONE = '44444444-0000-4000-a000-000000000001'
    const root = mkdtempSync(join(tmpdir(), 'aleph-kept-index-'))
    try {
      for (let i = 0; i < 3; i++) {
        const db = openDatabase(join(root, String(i)))
        loadFiles(db, files.text, { zone: hostTimeZone(), trash: files.trash })
        const copies = db
          .prepare("SELECT COUNT(*) FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.template_tag = 'task'")
          .pluck()
          .get(GONE)
        expect(copies, `load ${i + 1}`).toBe(1)
        const out = renderWorkspace(db)
        files = { text: out.text, trash: renderTrash(db, out.written).text }
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('after a tag is deleted: rebuilt once, then kept, the tag in the trash with its colour', () => {
    const { path, kept, rebuilt } = session(
      ctx => deleteTag(ctx, 'task'),
      () => {},
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.trashFile).toContain(':COLOR: teal')
    // The tag alone: the fields its Fields bind live on (until 2026-10-22
    // the delete took them into the trash).
    expect(kept.listed).toEqual([TASK])
  })

  it('after a field goes to the trash, is kept there across an open, and comes back', () => {
    const { path, kept, rebuilt } = session(
      ctx => { trashBlock(ctx, STATUS) },
      () => {},
      ctx => restoreBlock(ctx, STATUS),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
  })

  it('after a field is deleted: rebuilt once, then kept, the definition in the trash with its options', () => {
    const { path, kept, rebuilt } = session(
      ctx => { deletePropertyDefinition(ctx, STATUS) },
      () => {},
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    // A single Free field writes :MULTI: false alone (docs/plans/leaner-files.md).
    expect(kept.trashFile).toContain(':MULTI: false\n:VALUES: fixed\n')
    expect(kept.trashFile).toContain(`:ID: ${TODO}`)
  })

  // Backlog 01a1fb66-1a50: an undo of a paste into a Template took the pasted
  // row away for good and left the copies it had seeded naming nothing.
  it('after a paste into a Template is undone, its copies gone with it', () => {
    const { path, kept, rebuilt } = session(ctx => {
      const pasted = pasteRows(ctx, {
        target: { kind: 'end', parentId: 'fe000000-0000-4000-a000-000000000003' },
        payload: null,
        text: '* Pasted step\n** Under it\n',
        asClones: false,
      })
      undoPasteRows(ctx, pasted.receipt)
    })
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.file).not.toContain('Pasted step')
    expect(kept.trashFile).not.toContain('Pasted step')
  })

  // Backlog, Properties & tags (2026-11-21): a Template row's Restore brought
  // back the row alone, its copies left in the trash.
  it('after a Template row is deleted, and restored in a later session, its copy back on the project', () => {
    const TEMPLATE = 'fe000000-0000-4000-a000-000000000003'
    let copy = ''
    const { path, kept, rebuilt } = session(
      ctx => {
        addTag(ctx, PROJECT, 'task')
        copy = ctx.db
          .prepare('SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id WHERE p.parent_id = ? AND b.template_source_id = ?')
          .pluck()
          .get(PROJECT, TEMPLATE_ROW) as string
        deleteRendering(ctx, placementOf(ctx, TEMPLATE_ROW, TEMPLATE))
        expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL').get(copy)).toBeDefined()
      },
      ctx => restoreBlock(ctx, TEMPLATE_ROW),
    )
    expect(path).toBe('kept')
    expectSame(kept, rebuilt)
    expect(kept.trash).toEqual([])
    expect(kept.children).toContain(`${PROJECT} > ${copy}`)
  })

  // Backlog #64: a node only values name, in the Trash, is made again at the open from their labels, stored empty.
  it('after a node two values name, with no row of its own, goes to the Trash: made again with its name', () => {
    let made = ''
    const { path, kept, rebuilt } = session(ctx => {
      const crew = createPropertyDefinition(ctx, 'crew', 'free', true).id
      made = createBlock(ctx, 'Mercury', null, null, 'a0').block.id
      for (const blockId of [STEP, PROJECT]) addPropertyValue(ctx, { id: `n-${blockId}`, blockId, propertyId: crew }, 'Mercury', made)
      trashBlock(ctx, made)
    })
    expect([path, kept.blocks.find(b => b.id === made)?.content, kept.trash]).toEqual(['kept', 'Mercury', []])
    expectSame(kept, rebuilt)
  })
})
