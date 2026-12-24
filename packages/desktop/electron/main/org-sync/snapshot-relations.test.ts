// A page's relations on the phone (backlog #1801, ./snapshot-relations.ts):
// each holder's field names the heading it lists under on the page of the
// node it names, as `sectionsByField` answers on the Mac, a node placed
// twice or more outside the Library and Favorites lists its places'
// parents, the oldest parent first (a done task its list hides is named in
// that list's `hiddenRows`, backlog #1819), and a place carries its
// coordinates.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { HOME_BLOCK_ID, hostTimeZone, present, snapshotProblems, type GraphSnapshot } from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import type { Ctx } from '../services/context.js'
import { pinBlock } from '../services/favorites.js'
import { createPlacement } from '../services/placement-edits.js'
import { loadWorkspace } from './load.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot } from './snapshot.js'
import { writeFolderText } from './test-support.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const id = (n: number) => `f1801000-0000-4000-a000-${String(n).padStart(12, '0')}`
const GARDEN = id(1)
const NOTE = id(2)
const PRUNE = id(3)
const SHED = id(4)
const MOOD_ROW = id(5)
const LOOSE = id(6)
const SEEDS = id(7)
const BED_B = id(8)
const BED_C = id(9)
const COMPOST = id(10)
const TOPIC = id(21)
const SITE = id(22)
const WITHIN = id(23)
const MOOD = id(24)
const CHORE = id(31)
const PICNIC = id(11)
const ERRANDS = id(12)
const LETTER = id(13)
const WATER = id(14)
const WEEK = id(15)

const drawer = (at: string, extra = '') => `:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const h = (lvl: number, title: string, at: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n${drawer(at, extra)}`
const garden = '[[id:' + GARDEN + '][Garden]]'

// On the garden's page: a note lists under its field's own heading, a chore
// under the heading #chore gives the field, the shed under Parts, a mood row
// in "Appears as", and a row whose key no definition names in "Appears as" too.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME_BLOCK_ID) +
  h(3, 'Garden', GARDEN) +
  h(3, 'A note on the hedges', NOTE, `:topic: ${garden}\n`) +
  h(3, 'Prune the roses  :chore:', PRUNE, `:site: ${garden}\n`) +
  h(3, 'Shed', SHED, `:within: ${garden}\n`) +
  h(3, 'A calm morning', MOOD_ROW, `:mood: ${garden}\n`) +
  h(3, 'A loose row', LOOSE, `:loose: ${garden}\n`) +
  h(3, 'Seed list', SEEDS) +
  h(3, 'Bed B', BED_B) +
  h(3, 'Bed C', BED_C).replace(STAMP, '[2026-09-29 Tue 12:00]') +
  `*** [[id:${COMPOST}][Compost bin]]\n` +
  h(3, 'Picnic spot', PICNIC, ':GEO: 38.7486,-9.1452\n:RADIUS: 200\n') +
  h(3, 'Errands', ERRANDS, ':FILTER: hide-done\n') +
  h(4, 'DONE Post the letter', LETTER) +
  h(4, 'DONE Water the beds', WATER) +
  h(3, 'Week', WEEK) +
  `**** [[id:${WATER}][Water the beds]]\n` +
  h(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  h(3, 'Compost bin', COMPOST) +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'chore', CHORE) +
  h(4, 'Fields', id(32), ':KIND: fields\n') +
  `***** [[ref:${SITE}][site]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'topic', TOPIC, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: Notes on it\n') +
  h(3, 'site', SITE, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: Sites\n:INVERSE_FOR: #chore "Chores"\n') +
  h(3, 'within', WITHIN, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:PART_OF: t\n') +
  h(3, 'mood', MOOD, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n')

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The workspace opened from its folder: the seed list placed in Bed C, then in Bed B a day older, and pinned. */
function workspace(): { db: Database; ctx: Ctx } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-relations-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, SOURCE)
  const load = (db: Database, content: string, trash: string) => {
    loadWorkspace(db, content, { trash })
  }
  const opened = openWorkspaceIndex(join(root, 'index'), folder, { load, loadVersion: 'b', zone: hostTimeZone() })
  if (!opened.ok) throw opened.error
  const ctx: Ctx = { db: opened.db, requestOrgSync: () => {} }
  // Bed C is the older bed, and its place the later one: the order is by the parents' age, which a load reads back
  // (backlog #1816), and never by when a place was made.
  const later = Date.now() + 2 * 86_400_000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(later)
  createPlacement(ctx, SEEDS, BED_C, 'a0')
  vi.setSystemTime(later - 86_400_000)
  createPlacement(ctx, SEEDS, BED_B, 'a0')
  vi.useRealTimers()
  pinBlock(ctx, SEEDS)
  return { db: opened.db, ctx }
}

const snapshotOf = (ctx: Ctx): GraphSnapshot => present(buildSnapshot(ctx, loadSerializeData(ctx.db)))
const sectionOf = (s: GraphSnapshot, holder: string) => present(s.nodes[holder]).fields?.find((f) => f.values.includes(GARDEN))

describe('a page’s relations, on the phone (backlog #1801)', () => {
  it('names the heading each holder’s field lists it under, as the Mac does', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      expect(sectionOf(s, NOTE)?.section).toBe('Notes on it')
      expect(sectionOf(s, PRUNE)?.section).toBe('Chores')
      expect(sectionOf(s, SHED)?.section).toBe('Parts')
      // A field with no heading, and a key with no definition, list in "Appears as": no section.
      expect(sectionOf(s, MOOD_ROW)).toBeDefined()
      expect(sectionOf(s, MOOD_ROW)?.section).toBeUndefined()
      expect(present(s.nodes[LOOSE]).fields?.[0]?.field).toBe('key:loose')
      expect(present(s.nodes[LOOSE]).fields?.[0]?.section).toBeUndefined()
      expect(snapshotProblems(s)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('lists a node’s places by their parents’ age, leaving out Favorites, and none for a node in the Library and one place', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      expect(present(s.nodes[SEEDS]).places).toEqual([BED_C, HOME_BLOCK_ID, BED_B])
      expect(present(s.nodes[COMPOST]).places).toBeUndefined()
      expect(present(s.nodes[GARDEN]).places).toBeUndefined()
      expect(snapshotProblems(s)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('names a done task its list hides in that list’s hidden rows, with places only beside a second place', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      // Errands hides done tasks: its rows leave both out, and its hidden rows name them, in the file's order.
      expect(present(s.nodes[ERRANDS]).rows ?? []).toEqual([])
      expect(present(s.nodes[ERRANDS]).hiddenRows).toEqual([LETTER, WATER])
      // One place: the hidden rows say it, so no key says it again (backlog #1819).
      expect(present(s.nodes[LETTER]).places).toBeUndefined()
      // Two places, one hidden: both, as any node with two (their parents were made at one time).
      expect([...(present(s.nodes[WATER]).places ?? [])].sort()).toEqual([ERRANDS, WEEK].sort())
      expect(snapshotProblems(s)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('gives a place its coordinates, latitude then longitude, and a node with none no key', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      expect(present(s.nodes[PICNIC]).coordinates).toEqual([38.7486, -9.1452])
      expect(present(s.nodes[GARDEN]).coordinates).toBeUndefined()
      expect(snapshotProblems(s)).toEqual([])
    } finally {
      db.close()
    }
  })
})
