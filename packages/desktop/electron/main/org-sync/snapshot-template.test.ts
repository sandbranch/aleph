// A day's Template rows on the phone (backlog #1586, part 5,
// ./snapshot-template.ts): the snapshot names the tag each Calendar level
// gives, each copy's Template row and the Template rows a day keeps out. The
// phone's rule over them (`DrawnTemplate.swift`), written out here, draws on
// each day the rows the Mac draws (`drawnTemplateOf`), where the Mac shows
// them: on a day with none of its rows made, with one made, with one deleted,
// with rows of its own, with a view that sorts them, on a day that carries
// the tag as its own, and on a day whose view hides a ticked copy, which the
// snapshot names in the day's `hiddenRows`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newBlockId, present, snapshotProblems, type BlockWithPlacement, type DrawnTemplate, type GraphSnapshot } from '@aleph/shared'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { createBlock, setTaskState } from '../services/block-edits.js'
import { getChildren } from '../services/child-rows.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { drawnTemplateOf } from '../services/drawn-template.js'
import { applyOutlineEdit } from '../services/outline-edit.js'
import { addTag } from '../services/tag-edits.js'
import { setBlockView } from '../services/views.js'
import type { Ctx } from '../services/context.js'
import { createWorkspaceSession } from '../workspace-session.js'
import { writeWorkspaceSettings } from '../workspace-settings.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot } from './snapshot.js'
import { writeFolderText } from './test-support.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const STAMP = '[2026-09-20 Sun 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const ENTRY_TAG = 'f8000000-0000-4000-a000-000000000001'
const BASE_TAG = 'f8000000-0000-4000-a000-000000000002'
const FIRST = 'f8000000-0000-4000-a000-000000000004'
const UNDER_FIRST = 'f8000000-0000-4000-a000-000000000005'
const SEARCH = 'f8000000-0000-4000-a000-000000000006'
const SECOND = 'f8000000-0000-4000-a000-000000000007'
const BASE_ROW = 'f8000000-0000-4000-a000-000000000009'
const QUERY = { filter: { kind: 'text', text: 'plumber' } }

// #entry, chosen for every day, extends #base. Its Template: "What happened"
// with "Who was there" under it, the search "Plumbing", then "Tomorrow".
// #base's: "Weather".
const ORG =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, 'Call the plumber', 'f8000000-0000-4000-a000-000000000020') +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'entry', ENTRY_TAG, ':EXTENDS: base\n') +
  h(4, 'Template', 'f8000000-0000-4000-a000-000000000003', ':KIND: template\n') +
  h(5, 'What happened', FIRST) +
  h(6, 'Who was there', UNDER_FIRST) +
  h(5, 'Plumbing', SEARCH, `:KIND: search\n:QUERY: ${JSON.stringify(QUERY)}\n`) +
  h(5, 'Tomorrow', SECOND) +
  h(3, 'base', BASE_TAG) +
  h(4, 'Template', 'f8000000-0000-4000-a000-000000000008', ':KIND: template\n') +
  h(5, 'Weather', BASE_ROW) +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005')

let root: string
let folder: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-template-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  writeWorkspaceSettings(folder, { calendarTags: { year: null, month: null, day: ENTRY_TAG } })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** A session on the folder, `act` run in it, then closed. */
function inSession<T>(act: (ctx: Ctx) => T): T {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1')
  s.open({ path: join(folder, 'home.org'), dir: folder, status: 'ready' as const })
  try {
    return act(present(s.getCtx()))
  } finally {
    s.close()
  }
}

const snapshotOf = (ctx: Ctx): GraphSnapshot => present(buildSnapshot(ctx, loadSerializeData(ctx.db)))

/** Makes the copy of the Template row `sourceId` that the day draws, under `parentId`, as a gesture on it does. */
function make(ctx: Ctx, day: string, sourceId: string, parentId: string): string {
  const drawn = present(drawnTemplateOf(ctx, day))
  const row = present(drawn.rows.find((r) => r.sourceId === sourceId)).row
  const at = Date.now()
  const op = {
    kind: 'drawn' as const,
    nodeId: day,
    sourceId,
    blockId: newBlockId(at),
    placementId: crypto.randomUUID(),
    parentId,
    position: row.placement.position,
    at,
  }
  applyOutlineEdit(ctx, { ops: [op] })
  return op.placementId
}

/**
 * What the Mac shows on a day, each row a line indented by its depth: the
 * day's rows with the rows it draws, each list as `withDrawnRows` merges
 * them (by position, the list's own first at a tie; the drawn rows first in a
 * list a view orders). A drawn row is marked `~`.
 */
function macShows(ctx: Ctx, day: string): string[] {
  const drawn: DrawnTemplate | null = drawnTemplateOf(ctx, day)
  const drawnRows = drawn?.rows.map((r) => r.row) ?? []
  const drawnIds = new Set(drawnRows.map((r) => r.block.id))
  const out: string[] = []
  const walk = (parent: string, depth: number): void => {
    // The list's rows in the order it shows them: by the rank a view gave each, or as they are.
    const stored: BlockWithPlacement[] = drawnIds.has(parent) ? [] : getChildren(ctx, parent).sort((a, b) => (a.view?.rank ?? 0) - (b.view?.rank ?? 0))
    const mine = drawnRows.filter((r) => r.placement.parentId === parent)
    const list = stored.some((r) => r.view !== undefined)
      ? [...mine, ...stored]
      : [...stored, ...mine]
          .map((row, i) => ({ row, i }))
          .sort((a, b) => (a.row.placement.position < b.row.placement.position ? -1 : a.row.placement.position > b.row.placement.position ? 1 : a.i - b.i))
          .map((x) => x.row)
    for (const r of list) {
      out.push(`${'  '.repeat(depth)}${drawnIds.has(r.block.id) ? '~' : ''}${r.block.content}`)
      walk(r.block.id, depth + 1)
    }
  }
  walk(day, 0)
  return out
}

// --- the phone's rule, as `DrawnTemplate.swift` writes it ---------------------

/** A Template row that seeds, and the rows under it that do. */
interface Seed {
  id: string
  title: string
  under: Seed[]
}

/** A row of a list the phone shows: one the snapshot holds, or one drawn, with the order it was drawn in. */
type Entry = { held: string } | { drawn: Seed; made: number }

const CONTAINERS = new Set(['fields', 'template', 'options'])

/** The rows under `id` that seed: no field, no container, no row without text but a search. */
function seedOf(s: GraphSnapshot, id: string): Seed[] {
  return (s.nodes[id]?.rows ?? []).flatMap((r) => {
    const n = s.nodes[r.id]
    if (n === undefined || Object.hasOwn(s.fields, r.id) || CONTAINERS.has(n.kind ?? '')) return []
    if (n.title === '' && n.kind !== 'search') return []
    return [{ id: r.id, title: n.title, under: seedOf(s, r.id) }]
  })
}

/** The tag and the tags it extends, farthest first, each once at its nearest. */
function lineage(s: GraphSnapshot, tag: string): string[] {
  const met = [{ tag, depth: 0 }]
  const seen = new Set([tag])
  for (const { tag: t, depth } of met) {
    for (const up of s.tags[t]?.extends ?? []) {
      if (seen.has(up) || s.tags[up] === undefined) continue
      seen.add(up)
      met.push({ tag: up, depth: depth + 1 })
    }
  }
  return met
    .map((m, i) => ({ ...m, i }))
    .sort((a, b) => b.depth - a.depth || a.i - b.i)
    .map((m) => m.tag)
}

const DAY = '#day'

/** What the phone shows on the day `iso`, as `macShows` writes it. */
function phoneShows(s: GraphSnapshot, iso: string): string[] {
  const dayId = s.days[iso]
  const lists = new Map<string, Entry[]>()
  const listOf = (parent: string): Entry[] => {
    let list = lists.get(parent)
    if (list === undefined) {
      const of = parent === DAY ? dayId : parent
      list = (of === undefined ? [] : (s.nodes[of]?.rows ?? [])).map((r) => ({ held: r.id }))
      lists.set(parent, list)
    }
    return list
  }
  const tag = s.calendarTags?.day
  const own = dayId === undefined ? [] : (s.nodes[dayId]?.tags ?? [])
  if (tag !== undefined && !own.includes(tag)) {
    const keptOut = new Set(dayId === undefined ? [] : (s.nodes[dayId]?.templateDeleted ?? []))
    let made = 0
    for (const t of lineage(s, tag)) {
      const holder = s.nodes[present(s.tags[t]).id]
      const template = holder?.rows?.find((r) => s.nodes[r.id]?.kind === 'template')
      if (template === undefined) continue
      let level = [{ parent: DAY, rows: seedOf(s, template.id) }]
      while (level.length > 0) {
        const next: typeof level = []
        for (const { parent, rows } of level) {
          const list = listOf(parent)
          let after: string | null = null
          let run: Seed[] = []
          const place = (): void => {
            const at = after === null ? 0 : list.findIndex((e) => 'held' in e && e.held === after) + 1
            list.splice(at, 0, ...run.map((drawn) => ({ drawn, made: made++ })))
            run = []
          }
          for (const row of rows) {
            const copy = list.find((e): e is { held: string } => 'held' in e && s.nodes[e.held]?.templateSource === row.id)
            if (copy === undefined) {
              // A copy the list's view hides is a copy still: neither drawn nor shown, and the rows around it go where they would without it.
              const hidden = s.nodes[parent === DAY ? (dayId ?? '') : parent]?.hiddenRows ?? []
              if (!keptOut.has(row.id) && !hidden.some((id) => s.nodes[id]?.templateSource === row.id)) run.push(row)
              continue
            }
            place()
            after = copy.held
            if (row.under.length > 0) next.push({ parent: copy.held, rows: row.under })
          }
          place()
        }
        level = next
      }
    }
  }
  const out: string[] = []
  const show = (entries: Entry[], ordered: boolean, depth: number): void => {
    const shown = ordered
      ? [...entries.filter((e) => 'drawn' in e).sort((a, b) => ('made' in a && 'made' in b ? a.made - b.made : 0)), ...entries.filter((e) => 'held' in e)]
      : entries
    for (const e of shown) {
      if ('drawn' in e) {
        out.push(`${'  '.repeat(depth)}~${e.drawn.title}`)
        show(
          e.drawn.under.map((drawn) => ({ drawn, made: 0 })),
          false,
          depth + 1,
        )
      } else {
        out.push(`${'  '.repeat(depth)}${present(s.nodes[e.held]).title}`)
        const view = s.nodes[e.held]?.view
        show(listOf(e.held), view?.sort !== undefined || view?.group !== undefined || (view?.show?.length ?? 0) > 0, depth + 1)
      }
    }
  }
  const dayView = dayId === undefined ? undefined : s.nodes[dayId]?.view
  show(listOf(DAY), dayView?.sort !== undefined || dayView?.group !== undefined || (dayView?.show?.length ?? 0) > 0, 0)
  return out
}

describe('a day’s Template rows on the phone (backlog #1586, part 5)', () => {
  it('names the tag each level gives, each copy’s Template row and the rows a day keeps out, each a node the snapshot holds', () => {
    inSession((ctx) => {
      const { dayId } = getOrCreateDate(ctx, 2026, 10, 21)
      const copied = make(ctx, dayId, SECOND, dayId)
      const deleted = make(ctx, dayId, FIRST, dayId)
      deleteRendering(ctx, deleted)
      const s = snapshotOf(ctx)
      expect(snapshotProblems(s)).toEqual([])
      expect(s.calendarTags).toEqual({ day: 'entry' })
      const copy = present(getChildren(ctx, dayId).find((r) => r.placement.id === copied)).block.id
      expect(s.nodes[copy]?.templateSource).toBe(SECOND)
      expect(s.nodes[dayId]?.templateDeleted).toEqual([FIRST])
      // Nothing else carries either.
      const sources = Object.entries(s.nodes).filter(([, n]) => n.templateSource !== undefined)
      expect(sources.map(([id]) => id)).toEqual([copy])
      expect(Object.values(s.nodes).filter((n) => n.templateDeleted !== undefined)).toHaveLength(1)
    })
  })

  it('names the rows a view hides from a list, in the file’s order', () => {
    inSession((ctx) => {
      const { dayId } = getOrCreateDate(ctx, 2026, 10, 21)
      const first = createBlock(ctx, 'Fed the cat', null, dayId, 'a0').block.id
      createBlock(ctx, 'Wrote to the bank', null, dayId, 'a1')
      const third = createBlock(ctx, 'Swept the porch', null, dayId, 'a2').block.id
      setTaskState(ctx, third, 'done')
      setTaskState(ctx, first, 'done')
      expect(snapshotOf(ctx).nodes[dayId]?.hiddenRows).toBeUndefined()
      setBlockView(ctx, dayId, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })
      const s = snapshotOf(ctx)
      expect(snapshotProblems(s)).toEqual([])
      expect(s.nodes[dayId]?.rows?.map((r) => s.nodes[r.id]?.title)).toEqual(['Wrote to the bank'])
      expect(s.nodes[dayId]?.hiddenRows).toEqual([first, third])
    })
  })

  it('leaves the key out when no level gives a tag', () => {
    writeWorkspaceSettings(folder, { calendarTags: { year: null, month: null, day: null } })
    inSession((ctx) => {
      expect(snapshotOf(ctx).calendarTags).toBeUndefined()
    })
  })

  it('draws on every day what the Mac draws, where the Mac shows it', () => {
    inSession((ctx) => {
      const day = (d: number) => getOrCreateDate(ctx, 2026, 10, d).dayId
      // The 20th: nothing made. The 21st: "Tomorrow" made. The 22nd:
      // "What happened" made and deleted. The 23rd: a row of its own. The
      // 24th: "What happened" made alone, "Who was there" drawn under it. The
      // 25th: rows of its own sorted by their text. The 26th: the tag its own.
      const empty = day(20)
      const one = day(21)
      make(ctx, one, SECOND, one)
      const gone = day(22)
      deleteRendering(ctx, make(ctx, gone, FIRST, gone))
      const own = day(23)
      createBlock(ctx, 'Written on the day', null, own, 'a0')
      const under = day(24)
      make(ctx, under, FIRST, under)
      const sorted = day(25)
      createBlock(ctx, 'Zinnias planted', null, sorted, 'a0')
      createBlock(ctx, 'Apples picked', null, sorted, 'a1')
      setBlockView(ctx, sorted, {
        sort: { by: 'text', propertyId: null, desc: false },
        groupPropertyId: null,
        hideDone: false,
        showFields: null,
        showPath: false,
      })
      const tagged = day(26)
      addTag(ctx, tagged, 'entry')
      // The 27th hides done tasks, and "Tomorrow" was made a task there and ticked.
      const ticked = day(27)
      const placed = make(ctx, ticked, SECOND, ticked)
      setTaskState(ctx, present(getChildren(ctx, ticked).find((r) => r.placement.id === placed)).block.id, 'done')
      setBlockView(ctx, ticked, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })

      const s = snapshotOf(ctx)
      expect(snapshotProblems(s)).toEqual([])
      // A day with nothing on it yet, which the snapshot holds no node for, draws as one written on.
      expect(s.days['2026-10-19']).toBeUndefined()
      const shows = (iso: string, id: string) => {
        const phone = phoneShows(s, iso)
        expect(phone, iso).toEqual(macShows(ctx, id))
        return phone
      }
      // Each Template's rows go ahead of the rows the day holds, the farthest tag's after the nearer's.
      expect(shows('2026-10-19', empty)).toEqual(['~What happened', '  ~Who was there', '~Plumbing', '~Tomorrow', '~Weather'])
      expect(shows('2026-10-20', empty)).toEqual(['~What happened', '  ~Who was there', '~Plumbing', '~Tomorrow', '~Weather'])
      // A row made stands in its place, and the rows above it in its Template go ahead of it.
      expect(shows('2026-10-21', one)).toEqual(['~What happened', '  ~Who was there', '~Plumbing', '~Weather', 'Tomorrow'])
      // A row deleted draws no more, nor the rows under it.
      expect(shows('2026-10-22', gone)).toEqual(['~Plumbing', '~Tomorrow', '~Weather'])
      expect(shows('2026-10-23', own)).toEqual(['~What happened', '  ~Who was there', '~Plumbing', '~Tomorrow', '~Weather', 'Written on the day'])
      // A row made alone draws the rows under it in it, and the rows after it after it.
      expect(shows('2026-10-24', under)).toEqual(['~Weather', 'What happened', '  ~Who was there', '~Plumbing', '~Tomorrow'])
      // A list a view orders shows the drawn rows first, in the order they were drawn.
      expect(shows('2026-10-25', sorted)).toEqual([
        '~Weather',
        '~What happened',
        '  ~Who was there',
        '~Plumbing',
        '~Tomorrow',
        'Apples picked',
        'Zinnias planted',
      ])
      // The tag its own: its rows are made, and none is drawn.
      expect(shows('2026-10-26', tagged)).toEqual(['Weather', 'What happened', '  Who was there', 'Plumbing', 'Tomorrow'])
      // A ticked copy the day's view hides is neither shown nor drawn again.
      expect(shows('2026-10-27', ticked)).toEqual(['~What happened', '  ~Who was there', '~Plumbing', '~Weather'])
    })
  })
})
