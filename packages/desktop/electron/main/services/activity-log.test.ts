// The activity log: what it writes, with the page on screen; repeats folded
// into one event; a placement read before the call removes it; idle
// stretches from the samples; the switch; and retention.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { Database as Db } from 'better-sqlite3'
import { ACTIVITY_DB_FILENAME, migrateActivityDb, openActivityDb } from '../db/activity/index.js'
import { v01 } from '../db/activity/v01.js'
import { v02 } from '../db/activity/v02.js'
import { v03 } from '../db/activity/v03.js'
import type { PreferenceStore, Preferences } from '../preferences.js'
import { createActivityLog, IDLE_FLOOR_MS } from './activity-log.js'
import { present } from '@aleph/shared'

const DAY = 24 * 60 * 60 * 1000

interface Row {
  at: number
  kind: string
  block: string | null
  page: string | null
  detail: Record<string, unknown> | null
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setup(start = 1_000_000_000_000, recordActivity = true) {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-activity-'))
  dirs.push(dir)
  const db = openActivityDb(dir)
  let t = start
  let prefs: Preferences = { recordActivity, keymap: {}, connections: { mcp: false, api: false, token: null, claudeDesktopEntry: null }, places: { on: false, precision: 'neighbourhood' }, map: { detail: 'unasked', world: 'unasked' }, features: { graph: true, map: true }, updates: { auto: true } }
  const preferences: PreferenceStore = { get: () => prefs, set: p => { prefs = { ...prefs, ...p } } }
  const index = new Database(':memory:')
  index.exec('CREATE TABLE placements (id TEXT PRIMARY KEY, block_id TEXT NOT NULL, parent_id TEXT)')
  index.exec('CREATE TABLE blocks (id TEXT PRIMARY KEY, content TEXT NOT NULL, type TEXT)')
  // Read on a connection of its own, as a reader outside the app would: the
  // log's closes with it.
  const rows = (): Row[] => {
    const reader = new Database(join(dir, ACTIVITY_DB_FILENAME), { readonly: true })
    try {
      return (reader.prepare('SELECT at, kind, block, page, detail FROM activity_events ORDER BY id').all() as Array<Omit<Row, 'detail'> & { detail: string | null }>)
        .map(r => ({ ...r, detail: r.detail === null ? null : (JSON.parse(r.detail) as Record<string, unknown>) }))
    } finally {
      reader.close()
    }
  }
  return {
    db,
    index,
    rows,
    open: () => createActivityLog(db, { preferences, now: () => t }),
    tick: (ms: number) => { t += ms },
    now: () => t,
    prefs: () => prefs,
  }
}

/** A write call, as the dispatcher makes it: read before, logged after it returns. */
function call(log: ReturnType<ReturnType<typeof setup>['open']>, index: Db, channel: string, args: Record<string, unknown>, result?: unknown) {
  log.beforeCall(index, channel, args)?.(result)
}

describe('the activity log', () => {
  it('opens with an event, and stamps each event with the page on screen', () => {
    const s = setup()
    const log = s.open()
    log.report({ kind: 'view', at: s.now(), via: 'hoist', block: 'page-a', stack: ['home'], pathFrom: 0 })
    s.tick(1000)
    call(log, s.index, 'update_block', { id: 'row-1', content: 'x' })
    log.report({ kind: 'row', at: s.now() - 500, ms: 500, block: 'row-1', placement: 'p-1' })
    expect(s.rows().map(r => [r.kind, r.block, r.page])).toEqual([
      ['open', null, null],
      ['view', 'page-a', 'page-a'],
      ['action', 'row-1', 'page-a'],
      ['row', 'row-1', 'page-a'],
    ])
    expect(present(s.rows()[1]).detail).toEqual({ via: 'hoist', stack: ['home'], pathFrom: 0 })
    expect(present(s.rows()[2]).detail).toEqual({ channel: 'update_block' })
    expect(present(s.rows()[3]).detail).toEqual({ ms: 500, placement: 'p-1' })
  })

  it('logs no read, and no upkeep', () => {
    const s = setup()
    const log = s.open()
    call(log, s.index, 'get_block', { id: 'a' })
    call(log, s.index, 'settle_labels', { id: 'a' })
    call(log, s.index, 'get_or_create_today', {})
    expect(s.rows().map(r => r.kind)).toEqual(['open'])
  })

  it('folds a repeat of the last action into it: typing in a row is one event', () => {
    const s = setup()
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a' })
    s.tick(2000)
    call(log, s.index, 'update_block', { id: 'a' })
    s.tick(2000)
    call(log, s.index, 'update_block', { id: 'a' })
    const last = s.now()
    s.tick(1000)
    call(log, s.index, 'update_block', { id: 'b' })
    const actions = s.rows().filter(r => r.kind === 'action')
    expect(actions.map(r => [r.block, r.detail])).toEqual([
      ['a', { channel: 'update_block', n: 3, last }],
      ['b', { channel: 'update_block' }],
    ])
  })

  it('starts again after another event, or a long pause', () => {
    const s = setup()
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a' })
    log.report({ kind: 'row', at: s.now(), ms: 10, block: 'a', placement: null })
    call(log, s.index, 'update_block', { id: 'a' })
    s.tick(60_000)
    call(log, s.index, 'update_block', { id: 'a' })
    expect(s.rows().filter(r => r.kind === 'action')).toHaveLength(3)
  })

  it('logs no save of the text a row already holds', () => {
    const s = setup()
    s.index.prepare('INSERT INTO blocks VALUES (?, ?, NULL)').run('a', 'Same')
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a', content: 'Same', blockType: null })
    expect(s.rows().filter(r => r.kind === 'action')).toEqual([])
    call(log, s.index, 'update_block', { id: 'a', content: 'Other', blockType: null })
    expect(s.rows().filter(r => r.kind === 'action')).toHaveLength(1)
  })

  it('marks a save that changes only its links\' labels', () => {
    const s = setup()
    s.index.prepare('INSERT INTO blocks VALUES (?, ?, NULL)').run('a', '1:1 [[id:p][Joana]]')
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a', content: '1:1 [[id:p][Irene Duarte]]', blockType: null })
    call(log, s.index, 'update_block', { id: 'b', content: 'x', blockType: null })
    call(log, s.index, 'update_block', { id: 'a', content: '1:1 with [[id:p][Joana]]', blockType: null })
    expect(s.rows().filter(r => r.kind === 'action').map(r => r.detail)).toEqual([
      { channel: 'update_block', labels: true },
      { channel: 'update_block' },
      { channel: 'update_block' },
    ])
  })

  it('names the nodes a save links anew, across the saves it folds (TR3)', () => {
    const s = setup()
    s.index.prepare('INSERT INTO blocks VALUES (?, ?, NULL)').run('a', 'See [[id:p][P]]')
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a', content: 'See [[id:p][P]] and [[id:q][Q]]', blockType: null })
    s.index.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('See [[id:p][P]] and [[id:q][Q]]', 'a')
    s.tick(2000)
    call(log, s.index, 'update_block', { id: 'a', content: 'See [[id:p][P]], [[id:q][Q]], [[id:r][R]]', blockType: null })
    expect(s.rows().filter(r => r.kind === 'action').map(r => r.detail?.['linked'])).toEqual([['q', 'r']])
  })

  it('folds a save that only relabels into none that edits', () => {
    const s = setup()
    s.index.prepare('INSERT INTO blocks VALUES (?, ?, NULL)').run('a', '1:1 [[id:p][Joana]]')
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a', content: '1:1 [[id:p][Irene Duarte]]', blockType: null })
    s.index.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('1:1 [[id:p][Irene Duarte]]', 'a')
    s.tick(2000)
    call(log, s.index, 'update_block', { id: 'a', content: '1:1 with [[id:p][Irene Duarte]]', blockType: null })
    expect(s.rows().filter(r => r.kind === 'action').map(r => r.detail)).toEqual([
      { channel: 'update_block', labels: true },
      { channel: 'update_block' },
    ])
  })

  it('marks the writes an undo replays, and folds none across its ends', () => {
    const s = setup()
    const log = s.open()
    call(log, s.index, 'update_block', { id: 'a' })
    const start = s.now()
    log.report({ kind: 'history', at: start, step: 'undo', phase: 'start' })
    call(log, s.index, 'update_block', { id: 'a' })
    s.tick(10)
    log.report({ kind: 'history', at: start, step: 'undo', phase: 'end', ms: 10 })
    call(log, s.index, 'update_block', { id: 'a' })
    expect(s.rows().filter(r => r.kind !== 'open').map(r => [r.kind, r.at, r.detail])).toEqual([
      ['action', start, { channel: 'update_block' }],
      ['action', start, { channel: 'update_block', step: 'undo' }],
      ['history', start, { step: 'undo', ms: 10 }],
      ['action', start + 10, { channel: 'update_block' }],
    ])
  })

  it('reads a placement before the call removes it', () => {
    const s = setup()
    s.index.prepare('INSERT INTO placements VALUES (?, ?, ?)').run('p-9', 'block-9', 'parent-9')
    const log = s.open()
    const logged = log.beforeCall(s.index, 'delete_rendering', { placementId: 'p-9' })
    s.index.prepare('DELETE FROM placements').run()
    logged?.({})
    const action = present(s.rows().find(r => r.kind === 'action'))
    expect([action.block, action.detail]).toEqual(['block-9', { channel: 'delete_rendering', parent: 'parent-9' }])
  })

  it('records what a call made, from its result', () => {
    const s = setup()
    const log = s.open()
    call(log, s.index, 'create_block', { content: '', parentId: 'home', position: 'a0' }, {
      block: { id: 'new-1' },
      placement: { parentId: 'home' },
    })
    call(log, s.index, 'paste_rows', { request: {} }, { rows: [{ placementId: 'p1', blockId: 'r1' }, { placementId: 'p2', blockId: 'r2' }] })
    const actions = s.rows().filter(r => r.kind === 'action')
    expect(actions.map(r => [r.block, r.detail])).toEqual([
      ['new-1', { channel: 'create_block', parent: 'home', made: ['new-1'] }],
      ['r1', { channel: 'paste_rows', made: ['r1', 'r2'] }],
    ])
  })

  it('turns idle samples into one stretch, ended at the input', () => {
    const s = setup()
    const log = s.open()
    log.idleSample(2)
    s.tick(5000)
    log.idleSample(7)
    s.tick(5000)
    log.idleSample(12) // idle since 12 s ago
    const since = s.now() - 12_000
    s.tick(5000)
    log.idleSample(17)
    s.tick(5000)
    log.idleSample(3) // input 3 s ago
    const input = s.now() - 3000
    const idle = s.rows().filter(r => r.kind === 'idle')
    expect(idle.map(r => [r.at, r.detail])).toEqual([[since, { ms: input - since }]])
  })

  it('records nothing idle under the floor, and ends a stretch when the window loses focus', () => {
    const s = setup()
    const log = s.open()
    log.idleSample(IDLE_FLOOR_MS / 1000 - 1)
    s.tick(1000)
    log.idleSample(0)
    expect(s.rows().filter(r => r.kind === 'idle')).toEqual([])
    log.idleSample(15)
    const since = s.now() - 15_000
    s.tick(4000)
    log.windowFocus(false)
    const kinds = s.rows().map(r => [r.kind, r.detail])
    expect(kinds.slice(-2)).toEqual([['idle', { ms: 19_000 }], ['window', { focused: false }]])
    expect(present(s.rows().find(r => r.kind === 'idle')).at).toBe(since)
  })

  it('writes nothing while off, and marks the switch', () => {
    const s = setup()
    const log = s.open()
    log.setRecording(false)
    expect(s.prefs().recordActivity).toBe(false)
    log.report({ kind: 'view', at: s.now(), via: 'hoist', block: 'a' })
    call(log, s.index, 'update_block', { id: 'a' })
    log.windowFocus(true)
    log.setRecording(true)
    expect(s.rows().map(r => [r.kind, r.detail])).toEqual([
      ['open', null],
      ['system', { what: 'recording-off' }],
      ['system', { what: 'recording-on' }],
    ])
  })

  it('records nothing at all when it opens off', () => {
    const s = setup(undefined, false)
    const log = s.open()
    log.report({ kind: 'view', at: s.now(), via: 'hoist', block: 'a' })
    log.close()
    expect(s.rows()).toEqual([])
  })

  it('drops events older than 14 days when it opens', () => {
    const s = setup()
    s.db.prepare('INSERT INTO activity_events (at, kind) VALUES (?, ?), (?, ?)').run(
      s.now() - 15 * DAY, 'view',
      s.now() - 13 * DAY, 'view',
    )
    s.open()
    expect(s.rows().map(r => r.at)).toEqual([s.now() - 13 * DAY, s.now()])
  })

  it('ends an open idle stretch at close, and records the close', () => {
    const s = setup()
    const log = s.open()
    log.idleSample(20)
    s.tick(1000)
    log.close()
    const rows = s.rows()
    expect(rows.slice(-2).map(r => [r.kind, r.detail])).toEqual([['idle', { ms: 21_000 }], ['close', null]])
  })
})

describe('the log of an earlier build', () => {
  it('keeps its events under the new name, and drops what walks kept', () => {
    const db = new Database(':memory:')
    for (const m of [v01, v02, v03]) m(db)
    db.pragma('user_version = 3')
    db.prepare("INSERT INTO walk_events (at, kind, block) VALUES (1, 'view', 'a')").run()
    migrateActivityDb(db)
    expect(db.prepare('SELECT at, kind, block FROM activity_events').all()).toEqual([{ at: 1, kind: 'view', block: 'a' }])
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all()
    expect(tables).toEqual(['activity_events'])
  })
})

// What the weekly review reads of the log: each page's days and its time on them.
describe('visits', () => {
  const HOUR = 60 * 60 * 1000
  const MIN = 60 * 1000
  const ZONE = 'UTC'
  // 2026-09-14, a Monday, at noon.
  const NOON = Date.UTC(2026, 8, 14, 12)
  const FROM = Date.UTC(2026, 8, 14)
  const TO = Date.UTC(2026, 8, 21)

  function on(log: ReturnType<ReturnType<typeof setup>['open']>, s: ReturnType<typeof setup>, block: string, section?: string) {
    log.report({ kind: 'view', at: s.now(), via: 'link', block, ...(section === undefined ? {} : { section }) })
  }

  it('adds up the stretches of one day, each to the next view', () => {
    const s = setup(NOON)
    const log = s.open()
    on(log, s, 'a')
    s.tick(MIN)
    on(log, s, 'b')
    s.tick(2 * MIN)
    on(log, s, 'a')
    s.tick(3 * MIN)
    on(log, s, 'c')
    expect(log.visits(FROM, TO, ZONE)).toEqual([
      { page: 'a', days: [{ day: '2026-09-14', ms: 4 * MIN }] },
      { page: 'b', days: [{ day: '2026-09-14', ms: 2 * MIN }] },
    ])
  })

  it('counts each day a page was open, and the one still on screen up to now', () => {
    const s = setup(NOON)
    const log = s.open()
    on(log, s, 'a')
    s.tick(5000)
    on(log, s, 'b')
    s.tick(24 * HOUR)
    log.windowFocus(false)
    on(log, s, 'a')
    s.tick(HOUR)
    log.windowFocus(true)
    s.tick(MIN)
    expect(log.visits(FROM, TO, ZONE).find((p) => p.page === 'a')?.days).toEqual([
      { day: '2026-09-14', ms: 5000 },
      { day: '2026-09-15', ms: MIN },
    ])
  })

  it('leaves out idle time, a locked screen and a window without focus', () => {
    const s = setup(NOON)
    const log = s.open()
    on(log, s, 'a')
    // Idle from the first minute to the eleventh.
    s.tick(2 * MIN)
    log.idleSample(60)
    s.tick(10 * MIN)
    log.idleSample(0)
    s.tick(MIN)
    log.system('lock')
    s.tick(HOUR)
    log.system('unlock')
    s.tick(MIN)
    log.windowFocus(false)
    s.tick(HOUR)
    log.windowFocus(true)
    s.tick(MIN)
    on(log, s, 'graph', 'graph')
    s.tick(HOUR)
    // One minute before the idle stretch, then 1 + 1 + 1 after it.
    expect(log.visits(FROM, TO, ZONE)).toEqual([{ page: 'a', days: [{ day: '2026-09-14', ms: 4 * MIN }] }])
  })

  it('cuts a stretch over midnight in the zone asked for', () => {
    // 23:30 in Lisbon, an hour ahead of UTC in September.
    const s = setup(Date.UTC(2026, 8, 14, 22, 30))
    const log = s.open()
    on(log, s, 'a')
    s.tick(HOUR)
    log.pageGone({ window: 'main', reason: 'crashed', exitCode: 1, answer: 'reload' })
    expect(log.visits(FROM, TO, 'Europe/Lisbon')).toEqual([
      { page: 'a', days: [{ day: '2026-09-14', ms: 30 * MIN }, { day: '2026-09-15', ms: 30 * MIN }] },
    ])
    // A page opened before the week counts only its time inside it.
    expect(log.visits(Date.UTC(2026, 8, 14, 23), TO, 'Europe/Lisbon')).toEqual([{ page: 'a', days: [{ day: '2026-09-15', ms: 30 * MIN }] }])
  })

  it('knows no page while recording was off, and none after a launch that found no close', () => {
    const s = setup(NOON)
    const log = s.open()
    on(log, s, 'a')
    s.tick(MIN)
    log.setRecording(false)
    s.tick(HOUR)
    log.setRecording(true)
    s.tick(HOUR)
    on(log, s, 'b')
    s.tick(MIN)
    log.system('unlock')
    s.tick(5 * HOUR)
    // A second launch, with no close before it.
    const again = s.open()
    s.tick(HOUR)
    expect(again.visits(FROM, TO, ZONE)).toEqual([
      { page: 'a', days: [{ day: '2026-09-14', ms: MIN }] },
      { page: 'b', days: [{ day: '2026-09-14', ms: MIN }] },
    ])
  })
})
