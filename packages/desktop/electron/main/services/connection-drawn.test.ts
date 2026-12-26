// The nodes a day draws from its tag's Template, as a connection reads and
// writes them (backlog #1737, `connection-drawn.ts`): `today` and `read_node`
// list them where the day shows them, marked drawn, under the ids their
// copies will take; a write that names one makes its copy first, through the
// copying's own writer, in one step with the write. So the Alfred step
// (`scripts/alfred-log-search.py`) finds the Template's "Searches" and writes
// under it, and makes no second one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { dayBlockId, present } from '@aleph/shared'
import { drawer } from '../../../test-support/org-headings.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { settingsFromIndex, writeSettingsToIndex } from '../workspace-settings.js'
import { settleCalendarTags } from './calendar-tags.js'
import { getChildren } from './child-rows.js'
import { applyStepOps, runTool, TOOLS, type ToolAnswer } from './connection-tools.js'
import type { Ctx } from './context.js'
import { drawnTemplateOf } from './drawn-template.js'

const JOURNAL = 'ab000000-0000-4000-a000-000000000001'
const SEARCHES = 'ab000000-0000-4000-a000-000000000003'
const TOMORROW = 'ab000000-0000-4000-a000-000000000004'
const PINNED = 'ab000000-0000-4000-a000-000000000005'
const DAY = dayBlockId(2026, 9, 25)

// #journal's Template: Searches, then Tomorrow with Pinned under it. The day holds one row of its own.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2026
**** 2026-09 September
***** 2026-09-25 Friday
****** written today
** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** journal
${drawer(JOURNAL)}**** Template
${drawer('ab000000-0000-4000-a000-000000000002', ':KIND: template\n')}***** Searches
${drawer(SEARCHES)}***** Tomorrow
${drawer(TOMORROW)}****** Pinned
${drawer(PINNED)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

interface Row {
  id: string
  text: string
  drawn?: true
  rows?: Row[]
}

let dir: string
let db: Database

beforeEach(() => {
  // Noon on the day, so `today` names it whatever the clock says.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 25, 12, 0))
  dir = mkdtempSync(join(tmpdir(), 'aleph-connection-drawn-'))
  db = openDatabase(dir)
  loadWorkspace(db, ORG)
  writeSettingsToIndex(db, { ...settingsFromIndex(db), calendarTags: { year: null, month: null, day: JOURNAL } }, Date.now())
  settleCalendarTags(db)
})

afterEach(() => {
  vi.useRealTimers()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })
const call = (name: string, args: Record<string, unknown>) => runTool(ctx(), 'Alfred', name, args)
const rowsOf = (answer: ToolAnswer) => (JSON.parse(answer.text) as { rows: Row[] }).rows
const today = async () => rowsOf(await call('today', {}))
const shape = (rows: Row[]): unknown[] => rows.map((r) => [r.text, ...(r.drawn ? ['drawn'] : []), ...(r.rows ? [shape(r.rows)] : [])])
const own = (parent: string) => getChildren(ctx(), parent).map((r) => r.block.content)
const drawnSources = () => (drawnTemplateOf(ctx(), DAY)?.rows ?? []).map((r) => r.sourceId)
const markOf = (id: string) => db.prepare('SELECT template_source_id AS source, template_tag AS tag FROM blocks WHERE id = ?').get(id)
const undo = (answer: ToolAnswer) => applyStepOps(ctx(), present(answer.step).undo, null)
const redo = (answer: ToolAnswer) => applyStepOps(ctx(), present(answer.step).redo, 'Alfred')

/** What the Alfred step does: the row named Searches among today's, made at the end when there is none, and the search under it. */
async function alfred(entry: string): Promise<ToolAnswer> {
  const find = async () => (await today()).find((r) => r.text === 'Searches')?.id
  let parent = await find()
  if (parent === undefined) {
    await call('add_nodes', { parent: 'today', nodes: [{ text: 'Searches' }] })
    parent = await find()
  }
  return call('add_nodes', { parent: present(parent), nodes: [{ text: entry }] })
}

/** The index is what a load of the files it writes builds. */
function loadsAlike(): void {
  const written = serializeWorkspace(db)
  const againDir = mkdtempSync(join(tmpdir(), 'aleph-connection-drawn-again-'))
  const again = openDatabase(againDir)
  try {
    loadWorkspace(again, written)
    expect(serializeWorkspace(again)).toBe(written)
  } finally {
    again.close()
    rmSync(againDir, { recursive: true, force: true })
  }
}

describe('the nodes a day draws from its tag’s Template, through a connection (#1737)', () => {
  it('lists them where the day shows them, marked drawn, under the same ids at every read, and writes nothing', async () => {
    const before = serializeWorkspace(db)
    const rows = await today()
    expect(shape(rows)).toEqual([['Searches', 'drawn'], ['Tomorrow', 'drawn', [['Pinned', 'drawn']]], ['written today']])
    const page = rowsOf(await call('read_node', { id: '2026-09-25' }))
    expect(page.map((r) => r.id)).toEqual(rows.map((r) => r.id))
    expect(serializeWorkspace(db)).toBe(before)
    expect(own(DAY)).toEqual(['written today'])
  })

  it('puts an Alfred search under the Searches the Template gives the day, made the day’s own copy, and makes no second one', async () => {
    await alfred('olive oil')
    await alfred('tide tables')
    expect(own(DAY)).toEqual(['Searches', 'written today'])
    const copy = present(getChildren(ctx(), DAY)[0]).block.id
    expect(markOf(copy)).toEqual({ source: SEARCHES, tag: 'journal' })
    expect(own(copy)).toEqual(['olive oil', 'tide tables'])
    expect(drawnSources()).toEqual([TOMORROW, PINNED])
    expect(shape(await today())).toEqual([['Searches', [['olive oil'], ['tide tables']]], ['Tomorrow', 'drawn', [['Pinned', 'drawn']]], ['written today']])
    expect(serializeWorkspace(db)).toContain(`:TEMPLATE_SOURCE: ${SEARCHES}`)
    loadsAlike()
  })

  it('undoes the search and the copy as one step, the Template’s node drawn again, and redoes both', async () => {
    const drawnId = present((await today()).find((r) => r.text === 'Searches')).id
    const step = await alfred('olive oil')
    expect(step.step?.label).toBe('Alfred: a node under Searches')
    undo(step)
    expect(own(DAY)).toEqual(['written today'])
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
    expect((await today()).find((r) => r.text === 'Searches')).toEqual({ id: drawnId, text: 'Searches', drawn: true })
    redo(step)
    expect(own(DAY)).toEqual(['Searches', 'written today'])
    expect(markOf(drawnId)).toEqual({ source: SEARCHES, tag: 'journal' })
    expect(own(drawnId)).toEqual(['olive oil'])
    loadsAlike()
  })

  it('makes the copy of a drawn node any write names, with the drawn nodes above it, and a delete keeps it out of the day until its undo', async () => {
    const rows = await today()
    const tomorrow = present(rows.find((r) => r.text === 'Tomorrow'))
    await call('edit_node', { id: tomorrow.id, text: 'Tomorrow: call the plumber' })
    expect(own(DAY)).toEqual(['Searches', 'Tomorrow: call the plumber', 'written today'])
    expect(markOf(tomorrow.id)).toEqual({ source: TOMORROW, tag: 'journal' })
    expect(drawnSources()).toEqual([PINNED])
    const pinned = present(tomorrow.rows?.[0]).id
    const deleted = await call('delete_node', { id: pinned })
    expect(drawnSources()).toEqual([])
    expect(own(tomorrow.id)).toEqual([])
    loadsAlike()
    // Its undo draws it again; its redo keeps it out again.
    undo(deleted)
    expect(drawnSources()).toEqual([PINNED])
    redo(deleted)
    expect(drawnSources()).toEqual([])
    loadsAlike()
  })

  it('refuses a read that names a drawn node, saying where it shows, and a write refused takes its copy back', async () => {
    const searches = present((await today()).find((r) => r.text === 'Searches')).id
    await expect(call('read_node', { id: searches })).rejects.toThrow(/drawn/)
    await expect(call('set_property', { id: searches, property: 'Nothing like it', value: { list: true } })).rejects.toThrow(/value or node is needed/)
    expect(own(DAY)).toEqual(['written today'])
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
  })

  it('lists what a day not made yet draws without making it, and a write naming one makes the day and the copy under the id read before', async () => {
    // The next morning: the app ran overnight, and nothing made the day.
    vi.setSystemTime(new Date(2026, 8, 26, 9, 0))
    const next = dayBlockId(2026, 9, 26)
    const blocks = () => db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()
    const before = blocks()
    const rows = await today()
    expect(shape(rows)).toEqual([
      ['Searches', 'drawn'],
      ['Tomorrow', 'drawn', [['Pinned', 'drawn']]],
    ])
    expect(rowsOf(await call('read_node', { id: '2026-09-26' })).map((r) => r.id)).toEqual(rows.map((r) => r.id))
    expect(blocks()).toBe(before)
    const searches = present(rows[0]).id
    const step = await alfred('olive oil')
    expect(own(next)).toEqual(['Searches'])
    expect(markOf(searches)).toEqual({ source: SEARCHES, tag: 'journal' })
    expect(own(searches)).toEqual(['olive oil'])
    expect(shape(await today())).toEqual([
      ['Searches', [['olive oil']]],
      ['Tomorrow', 'drawn', [['Pinned', 'drawn']]],
    ])
    loadsAlike()
    // Its undo takes the copy away and leaves the day, as add_nodes leaves a day it made; the row is drawn again under its id.
    undo(step)
    expect(own(next)).toEqual([])
    expect((await today())[0]).toEqual({ id: searches, text: 'Searches', drawn: true })
    redo(step)
    expect(own(searches)).toEqual(['olive oil'])
  })

  it('lists only the day’s own nodes when its level gives no tag', async () => {
    writeSettingsToIndex(db, { ...settingsFromIndex(db), calendarTags: { year: null, month: null, day: null } }, Date.now())
    settleCalendarTags(db)
    expect(shape(await today())).toEqual([['written today']])
  })
})

const HOME = '00000000-0000-0000-0000-000000000008'
const madeIds = (answer: ToolAnswer) => (JSON.parse(answer.text) as { made: Array<{ id: string }> }).made.map((m) => m.id)

describe('a write at the first place of a day, and a read of a day’s copy, as the window shows them (#1833)', () => {
  it('puts a node added first above the first drawn node, that node made the day’s copy alone, one step with the write', async () => {
    const searches = present((await today()).find((r) => r.text === 'Searches')).id
    const step = await call('add_nodes', { parent: 'today', at: 'first', nodes: [{ text: 'call the bakery' }] })
    expect(own(DAY)).toEqual(['call the bakery', 'Searches', 'written today'])
    expect(markOf(searches)).toEqual({ source: SEARCHES, tag: 'journal' })
    expect(drawnSources()).toEqual([TOMORROW, PINNED])
    expect(shape(await today())).toEqual([['call the bakery'], ['Searches'], ['Tomorrow', 'drawn', [['Pinned', 'drawn']]], ['written today']])
    loadsAlike()
    // Its undo takes the node away, then the copy for good, and the row is drawn again under its id; its redo brings the copy back first.
    undo(step)
    expect(own(DAY)).toEqual(['written today'])
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
    expect((await today())[0]).toEqual({ id: searches, text: 'Searches', drawn: true })
    redo(step)
    expect(own(DAY)).toEqual(['call the bakery', 'Searches', 'written today'])
    expect(markOf(searches)).toEqual({ source: SEARCHES, tag: 'journal' })
    expect(drawnSources()).toEqual([TOMORROW, PINNED])
    loadsAlike()
  })

  it('makes no copy for a node added last, which goes below every drawn node', async () => {
    await call('add_nodes', { parent: 'today', at: 'last', nodes: [{ text: 'water the plants' }] })
    expect(own(DAY)).toEqual(['written today', 'water the plants'])
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
    expect(shape(await today())).toEqual([['Searches', 'drawn'], ['Tomorrow', 'drawn', [['Pinned', 'drawn']]], ['written today'], ['water the plants']])
  })

  it('puts a node moved first onto the day, and a search node added first, above the first drawn node too', async () => {
    // The tools that take a place, each read by the code that finds where it puts a node (`PLACED_UNDER`).
    const placing = TOOLS.filter((t) => 'at' in (t.inputSchema as { properties: object }).properties).map((t) => t.name)
    expect(placing).toEqual(['add_nodes', 'move_node', 'add_search_node'])
    const parcel = present(madeIds(await call('add_nodes', { parent: HOME, nodes: [{ text: 'pick up the parcel' }] }))[0])
    const moved = await call('move_node', { id: parcel, to: 'today', at: 'first' })
    expect(own(DAY)).toEqual(['pick up the parcel', 'Searches', 'written today'])
    expect(drawnSources()).toEqual([TOMORROW, PINNED])
    undo(moved)
    expect(own(DAY)).toEqual(['written today'])
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
    await call('add_search_node', { parent: '2026-09-25', at: 'first', title: 'Journal days', query: { kind: 'tag', tags: ['journal'] } })
    expect(own(DAY)).toEqual(['Journal days', 'Searches', 'written today'])
    expect(drawnSources()).toEqual([TOMORROW, PINNED])
    loadsAlike()
  })

  it('puts a node added first under a drawn node, or under its copy, above the node drawn under it, made a copy', async () => {
    const tomorrow = present((await today()).find((r) => r.text === 'Tomorrow')).id
    const step = await call('add_nodes', { parent: tomorrow, at: 'first', nodes: [{ text: 'book the ferry' }] })
    expect(own(DAY)).toEqual(['Searches', 'Tomorrow', 'written today'])
    expect(own(tomorrow)).toEqual(['book the ferry', 'Pinned'])
    expect(drawnSources()).toEqual([])
    undo(step)
    expect(drawnSources()).toEqual([SEARCHES, TOMORROW, PINNED])
    // The copy of Tomorrow made by a write that leaves Pinned drawn, then a node added first under the copy.
    await call('edit_node', { id: tomorrow, text: 'Tomorrow: call the plumber' })
    expect(drawnSources()).toEqual([PINNED])
    await call('add_nodes', { parent: tomorrow, at: 'first', nodes: [{ text: 'book the ferry' }] })
    expect(own(tomorrow)).toEqual(['book the ferry', 'Pinned'])
    expect(drawnSources()).toEqual([])
    loadsAlike()
  })

  it('lists the nodes drawn under a day’s copy in a read of the copy, under the ids a read of the day gives them, after a restart too', async () => {
    const tomorrow = present((await today()).find((r) => r.text === 'Tomorrow'))
    const pinned = present(tomorrow.rows?.[0]).id
    await call('edit_node', { id: tomorrow.id, text: 'Tomorrow: call the plumber' })
    const read = async (id: string) => rowsOf(await call('read_node', { id }))
    expect(await read(tomorrow.id)).toEqual([{ id: pinned, text: 'Pinned', drawn: true }])
    expect(present((await today()).find((r) => r.id === tomorrow.id)).rows).toEqual([{ id: pinned, text: 'Pinned', drawn: true }])
    // A restart: the ids kept for the session go, and both reads give the row new ones, the same in each.
    db.close()
    db = openDatabase(dir)
    const again = present(present((await today()).find((r) => r.id === tomorrow.id)).rows?.[0])
    expect(again).toMatchObject({ text: 'Pinned', drawn: true })
    expect(again.id).not.toBe(pinned)
    expect(await read(tomorrow.id)).toEqual([{ id: again.id, text: 'Pinned', drawn: true }])
  })
})

describe('a write refused after it made a day leaves the workspace as it was (#1859)', () => {
  // The next morning: nothing made the day, nor a month or a year after the last days of one.
  const morning = (y: number, m: number, d: number) => vi.setSystemTime(new Date(y, m - 1, d, 9, 0))
  const trash = () => db.prepare('SELECT block_id, trashed_at, root_id FROM trash ORDER BY block_id').all()
  const blocks = () => db.prepare('SELECT id FROM blocks ORDER BY id').pluck().all()
  const stands = () => ({ files: serializeWorkspace(db), trash: trash(), blocks: blocks() })
  /** The workspace before a call that is refused, and after it with the words it was refused with. */
  const around = async (refused: () => Promise<unknown>) => {
    const before = stands()
    const error = await refused().then(
      () => 'not refused',
      (e: unknown) => (e as Error).message,
    )
    return { before, after: stands(), error }
  }

  it('makes no day for a search put first that can’t run, and draws the same nodes under the same ids after', async () => {
    morning(2026, 9, 26)
    const ids = (await today()).map((r) => r.id)
    const refused = await around(() =>
      call('add_search_node', { parent: 'today', at: 'first', title: 'Late', query: { kind: 'property', key: 'Status', op: 'near', values: ['Late'] } }),
    )
    expect(refused.error).toMatch(/op/)
    expect(refused.after).toEqual(refused.before)
    expect((await today()).map((r) => r.id)).toEqual(ids)
    // The same call put right makes the day, and its undo leaves the day made.
    const step = await call('add_search_node', { parent: 'today', at: 'first', title: 'Journal days', query: { kind: 'tag', tags: ['journal'] } })
    const day = dayBlockId(2026, 9, 26)
    expect(own(day)).toEqual(['Journal days', 'Searches'])
    undo(step)
    expect(own(day)).toEqual([])
    expect(blocks()).toContain(day)
    loadsAlike()
  })

  it('makes no day, month or year for a refused write that names a node the new day draws', async () => {
    morning(2027, 1, 1)
    const searches = present((await today()).find((r) => r.text === 'Searches')).id
    const refused = await around(() => call('set_property', { id: searches, property: 'Nothing like it', value: { list: true } }))
    expect(refused.error).toMatch(/value or node is needed/)
    expect(refused.after).toEqual(refused.before)
  })

  it('makes no day for a node that can’t be moved there, first or last', async () => {
    morning(2026, 9, 26)
    const loose = present(madeIds(await call('add_nodes', { parent: HOME, nodes: [{ text: 'pick up the parcel' }] }))[0])
    for (const at of ['first', 'last']) {
      const refused = await around(() => call('move_node', { id: loose, to: 'today', at, from: DAY }))
      expect(refused.error).toMatch(/has 0 places under/)
      expect(refused.after).toEqual(refused.before)
    }
  })

  it('leaves a day in the Trash as it stood there, with what was under it', async () => {
    morning(2026, 9, 26)
    const day = dayBlockId(2026, 9, 26)
    await call('add_nodes', { parent: 'today', nodes: [{ text: 'water the plants' }] })
    await call('delete_node', { id: day })
    const refused = await around(() => call('add_nodes', { parent: 'today', at: 'first', nodes: [{ text: 'call the bakery', task: 'maybe' }] }))
    expect(refused.error).toMatch(/task takes one of/)
    expect(refused.after).toEqual(refused.before)
  })
})
