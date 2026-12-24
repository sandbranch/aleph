// The fields Aleph fills in, and "Required" on an empty required field, in the
// phone's snapshot (backlog #1774, ./snapshot-fields.ts): a field set by a
// variable names it, each tag lists the fields a node carrying it has with
// their Required, and a node names the tags a Calendar level gives it and the
// fields × took off it. The phone's rule over them (`FieldTable.swift`) gives
// the fields the Mac's Properties table lists, in its order.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { hostTimeZone, present, snapshotProblems, type GraphSnapshot } from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { getBlockProperties } from '../services/block-properties.js'
import { hideBlockField } from '../services/value-removal.js'
import { createBlock, setTaskState } from '../services/block-edits.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { settleCalendarTags } from '../services/calendar-tags.js'
import type { Ctx } from '../services/context.js'
import { settingsFromIndex, writeSettingsToIndex } from '../workspace-settings.js'
import { loadWorkspace } from './load.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot } from './snapshot.js'
import { writeFolderText } from './test-support.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const JOB = 'f7000000-0000-4000-a000-000000000001'
const CLIENT_JOB = 'f7000000-0000-4000-a000-000000000002'
const JOURNAL = 'f7000000-0000-4000-a000-000000000003'
const STAGE = 'f7000000-0000-4000-a000-000000000011'
const MADE = 'f7000000-0000-4000-a000-000000000012'
const FINISHED = 'f7000000-0000-4000-a000-000000000013'
const TOUCHED = 'f7000000-0000-4000-a000-000000000014'
const BUDGET = 'f7000000-0000-4000-a000-000000000015'
const MOOD = 'f7000000-0000-4000-a000-000000000016'
const FENCE = 'f7000000-0000-4000-a000-000000000021'
const ROOF = 'f7000000-0000-4000-a000-000000000022'
const BOTH = 'f7000000-0000-4000-a000-000000000023'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`
const ref = (id: string, name: string) => `***** [[ref:${id}][${name}]]\n`

// #job gives stage, Required, and three dates Aleph fills in, Made marked
// Required too; #client_job extends it and gives budget, Required; #journal,
// chosen for every day, gives mood, Required.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, 'TODO Paint the fence  :job:', FENCE) +
  h(3, 'TODO Fix the roof  :client_job:', ROOF) +
  h(3, 'Write it up  :job:journal:', BOTH) +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'job', JOB) +
  h(4, 'Fields', 'f7000000-0000-4000-a000-000000000031', ':KIND: fields\n:REQUIRED: stage made\n') +
  ref(STAGE, 'stage') +
  ref(MADE, 'made') +
  ref(FINISHED, 'finished') +
  ref(TOUCHED, 'touched') +
  h(3, 'client_job', CLIENT_JOB, ':EXTENDS: job\n') +
  h(4, 'Fields', 'f7000000-0000-4000-a000-000000000032', ':KIND: fields\n:REQUIRED: budget\n') +
  ref(BUDGET, 'budget') +
  h(3, 'journal', JOURNAL) +
  h(4, 'Fields', 'f7000000-0000-4000-a000-000000000033', ':KIND: fields\n:REQUIRED: mood\n') +
  ref(MOOD, 'mood') +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'stage', STAGE, ':TYPE: free\n:MULTI: false\n') +
  h(3, 'made', MADE, ':TYPE: date\n:MULTI: false\n:SET_BY: created\n') +
  h(3, 'finished', FINISHED, ':TYPE: date\n:MULTI: false\n:SET_BY: done\n') +
  h(3, 'touched', TOUCHED, ':TYPE: date\n:MULTI: false\n:SET_BY: edited\n') +
  h(3, 'budget', BUDGET, ':TYPE: number\n:MULTI: false\n') +
  h(3, 'mood', MOOD, ':TYPE: free\n:MULTI: false\n')

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The workspace opened from its folder: the roof done, Touched taken off the fence, #journal chosen for every day and a day written on. */
function workspace(): { db: Database; ctx: Ctx; day: string } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-fields-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, SOURCE)
  const load = (db: Database, content: string, trash: string) => {
    loadWorkspace(db, content, { trash })
  }
  const opened = openWorkspaceIndex(join(root, 'index'), folder, { load, loadVersion: 'b', zone: hostTimeZone() })
  if (!opened.ok) throw opened.error
  const ctx: Ctx = { db: opened.db, requestOrgSync: () => {} }
  setTaskState(ctx, ROOF, 'done')
  hideBlockField(ctx, FENCE, TOUCHED)
  writeSettingsToIndex(ctx.db, { ...settingsFromIndex(ctx.db), calendarTags: { year: null, month: null, day: JOURNAL } }, Date.now())
  settleCalendarTags(ctx.db)
  const { dayId } = getOrCreateDate(ctx, 2026, 10, 20)
  createBlock(ctx, 'Written on the day', null, dayId, 'a0')
  return { db: opened.db, ctx, day: dayId }
}

const snapshotOf = (ctx: Ctx): GraphSnapshot => present(buildSnapshot(ctx, loadSerializeData(ctx.db)))

/**
 * The fields the phone lists a node's tags giving it, from the snapshot alone
 * (`FieldTable.swift`): a Calendar level's tag first, then its own, each field
 * once, Required when any of its tags requires it; one × took off is left out
 * while it holds no value.
 */
function phoneLists(s: GraphSnapshot, id: string): Array<[string, boolean]> {
  const node = present(s.nodes[id])
  const out = new Map<string, boolean>()
  for (const tag of [...(node.implied ?? []), ...(node.tags ?? [])]) {
    for (const f of s.tags[tag]?.fields ?? []) out.set(f.field, (out.get(f.field) ?? false) || f.required === true)
  }
  const held = new Set((node.fields ?? []).map((f) => f.field))
  return [...out].filter(([field]) => held.has(field) || !(node.hidden ?? []).includes(field))
}

/** The fields the Mac's Properties table lists a node's tags giving it, with their Required, in its order. */
const macLists = (ctx: Ctx, id: string): Array<[string, boolean]> =>
  getBlockProperties(ctx, id)
    .filter((p) => p.source === 'tag' && p.hidden !== true)
    .map((p) => [present(p.propertyId), p.isRequired === true])

describe('the fields Aleph fills in, on the phone (backlog #1774)', () => {
  it('names the variable that fills a field in, and none on a field you fill', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      expect(s.fields[MADE]).toEqual({ name: 'made', label: 'Made', type: 'date', multi: false, dateShow: 'both', setBy: 'created' })
      expect(s.fields[FINISHED]?.setBy).toBe('done')
      expect(s.fields[TOUCHED]?.setBy).toBe('edited')
      expect(s.fields[STAGE]).toEqual({ name: 'stage', label: 'Stage', type: 'free', multi: false })
      // What the phone works the values out from: the node's own times, and the roof's tick.
      expect(present(s.nodes[ROOF]).closedAt).toBeTypeOf('number')
      expect(present(s.nodes[FENCE]).closedAt).toBeUndefined()
      expect(snapshotProblems(s)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('lists the fields each tag gives, the inherited first, Required by the nearest binding and never on a field Aleph fills in', () => {
    const { db, ctx } = workspace()
    try {
      const s = snapshotOf(ctx)
      const own = [{ field: STAGE, required: true }, { field: MADE }, { field: FINISHED }, { field: TOUCHED }]
      expect(s.tags['job']?.fields).toEqual(own)
      expect(s.tags['client_job']?.fields).toEqual([...own, { field: BUDGET, required: true }])
      expect(s.tags['journal']?.fields).toEqual([{ field: MOOD, required: true }])
    } finally {
      db.close()
    }
  })

  it('names the tag a Calendar level gives a day and the fields × took off a node, and the phone lists what the Mac lists', () => {
    const { db, ctx, day } = workspace()
    try {
      const s = snapshotOf(ctx)
      expect(present(s.nodes[day]).implied).toEqual(['journal'])
      expect(present(s.nodes[day]).tags).toBeUndefined()
      expect(present(s.nodes[FENCE]).hidden).toEqual([TOUCHED])
      expect(present(s.nodes[ROOF]).hidden).toBeUndefined()
      for (const id of [FENCE, ROOF, BOTH, day]) expect(phoneLists(s, id), id).toEqual(macLists(ctx, id))
      expect(phoneLists(s, FENCE)).toEqual([
        [STAGE, true],
        [MADE, false],
        [FINISHED, false],
      ])
    } finally {
      db.close()
    }
  })
})
