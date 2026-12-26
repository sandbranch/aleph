// The budgets' rules (EA15c, docs/plans/ea15-the-budgets.md, decisions 4 to
// 13 and 15), each held on runs made up for it: what a gesture counts, the
// slack a count gets, the ceilings at each size, a count that grows with the
// workspace, a large table read whole, the answer and the hold, the memory
// line to a million, a gesture with no budget, and the ceilings `--set`
// writes.
import { describe, expect, it } from 'vitest'
import { present, type AuditFile, type AuditMain, type AuditRenderer, type AuditSql } from '@aleph/shared'
import {
  budgetsFrom,
  budgetsOnly,
  check,
  countsOf,
  highestLive,
  MILLION_CEILING,
  projected,
  slack,
  TARGET_MS,
  timesOf,
  wholeReadsOf,
  type Budget,
  type Budgets,
  type Counts,
  type MeasuredRun,
  type RunOf,
} from '../audit/budget-check.js'

const WS = '/var/folders/xy/T/aleph-audit-a1b2c3/workspace'
const APPDATA = '/var/folders/xy/T/aleph-audit-a1b2c3/userdata'

const sql = (text: string, scopes: Record<string, number>, whole?: string[]): AuditSql => ({
  sql: text,
  db: 'index.db',
  count: Object.values(scopes).reduce((n, v) => n + v, 0),
  ms: 1,
  changes: 0,
  rows: 1,
  scopes,
  ...(whole === undefined ? {} : { whole }),
})

const file = (op: AuditFile['op'], path: string, bytes: number, count = 1): AuditFile => ({ op, path, count, bytes, ms: 0, scopes: { 'org-save': count } })

interface Made {
  calls?: number
  trips?: number
  statements?: number
  files?: number
  bytes?: number
  renders?: number
  answer?: number | null
  hold?: number
  felt?: number
  live?: { main: number; window: number }
  sql?: AuditSql[]
  timedOut?: boolean
}

/** A gesture measured with the counts given: each file written once, the bytes split over them. */
function made(gesture: string, m: Made = {}): MeasuredRun {
  const files = m.files ?? 0
  const bytes = m.bytes ?? 0
  const main: AuditMain = {
    calls: { create_block: { count: m.calls ?? 10, ms: 1, bytesIn: 0, bytesOut: 0 } },
    trips: { 'aleph:invoke': { count: m.trips ?? 10, ms: 1, bytesIn: 0, bytesOut: 0 } },
    sql: m.sql ?? [sql('SELECT 1', { 'ipc:create_block': m.statements ?? 100 })],
    files: Array.from({ length: files }, (_, i) => file('land', `${WS}/library/2026-${String(i + 1).padStart(2, '0')}.org`, i === 0 ? bytes - Math.floor(bytes / files) * (files - 1) : Math.floor(bytes / files))),
    git: {},
    sends: {},
    scopes: {},
    span: 100,
    held: m.hold ?? 20,
  }
  const window: AuditRenderer = {
    commits: { count: 3, rendered: m.renders ?? 200, mounted: 0, unmounted: 0, byComponent: {} },
    bumps: {},
    notified: {},
    longTasks: { count: 0, ms: 0, longest: 0 },
    longFrames: { count: 0, ms: 0, blocking: 0, longest: 0 },
    felt: m.felt ?? 400,
    firstCommit: 10,
    lastCommit: 20,
    input: 1,
    firstChange: m.answer === undefined ? 5 : m.answer,
    span: 100,
  }
  return {
    gesture,
    main,
    window,
    memory: { resident: {}, heap: { main: 50, window: 120 }, ...(m.live === undefined ? { live: { main: 20, window: 150 } } : { live: m.live }) },
    ...(m.timedOut === true ? { timedOut: true } : {}),
  }
}

const run = (label: string, blocks: number, results: MeasuredRun[]): RunOf => ({ label, blocks, started: '2026-11-27T05:26:00.000Z', results })

const COUNTS0: Counts = { calls: 10, trips: 10, statements: 100, files: 0, bytes: 0, renders: 200 }

const budget = (b: Partial<Budget> = {}): Budget => ({ ceiling: { ...COUNTS0, ...(b.ceiling ?? {}) }, ...b, ...(b.ceiling === undefined ? {} : { ceiling: { ...COUNTS0, ...b.ceiling } }) })

const budgets = (gestures: Record<string, Budget>): Budgets => ({
  measured: { small: { blocks: 10_000, started: '' }, grown: { blocks: 28_000, started: '' } },
  memory: { million: MILLION_CEILING, why: 'made up' },
  gestures,
})

const rulesOf = (r: ReturnType<typeof check>) => r.failures.map(f => f.rule)

describe('countsOf, a gesture\'s six counts (decisions 4 to 6)', () => {
  it('sums calls, trips and renders, and leaves the ticking jobs\' and the snapshot\'s statements out', () => {
    const m = made('Tab', {
      calls: 7,
      trips: 4,
      renders: 321,
      sql: [
        sql('SELECT a', { 'ipc:indent': 40, 'watch-poll': 9, 'activity-sample': 3 }),
        sql('SELECT b', { 'org-save': 25, 'captures-poll': 2, snapshot: 120 }),
      ],
    })
    expect(countsOf(m)).toEqual({ calls: 7, trips: 4, statements: 65, files: 0, bytes: 0, renders: 321 })
  })

  it('counts a file where it lands in the folder, once, and leaves out a temporary name, app data and the snapshot', () => {
    const m = made('Tab')
    m.main.files = [
      // A save: written beside the index, renamed into the folder.
      file('write', `${APPDATA}/workspaces/k/stage/2026.org.tmp`, 9000),
      file('rename', `${APPDATA}/workspaces/k/stage/2026.org.tmp`, 0),
      file('land', `${WS}/calendar/2026.org`, 9000),
      // Written in the folder under a temporary name, then renamed: the name is left out.
      file('write', `${WS}/library/.2026-03.org.tmp`, 4000),
      file('rename', `${WS}/library/.2026-03.org.tmp`, 0),
      file('land', `${WS}/library/2026-03.org`, 4000),
      // An append and the write under it: counted once.
      file('append', `${WS}/.aleph/document/log-1`, 300),
      file('write', `${WS}/.aleph/document/log-1`, 300),
      // The phone's snapshot, its own.
      file('land', `${WS}/.aleph/snapshot.json`, 50_000),
      // Read only: no count.
      file('read', `${WS}/home.org`, 7000),
    ]
    const c = countsOf(m)
    expect(c.files).toBe(3)
    expect(c.bytes).toBe(9000 + 4000 + 300)
  })
})

describe('slack, the room a count gets (decision 7)', () => {
  it('is the larger of the floor and the share of the ceiling, and none for files', () => {
    expect(slack('statements', 1000)).toBe(30)
    expect(slack('statements', 5000)).toBe(50)
    expect(slack('calls', 10)).toBe(2)
    expect(slack('calls', 100)).toBe(5)
    expect(slack('renders', 1000)).toBe(80)
    expect(slack('bytes', 10_000)).toBe(512)
    expect(slack('files', 64)).toBe(0)
  })
})

describe('check, the ceilings (decisions 7 and 9)', () => {
  it('passes counts within their slack, and notes a count under its ceiling by more', () => {
    const b = budgets({ Home: budget({ ceiling: { ...COUNTS0, renders: 1000 } }) })
    const ok = check(b, run('budget-small', 10_000, [made('Home', { statements: 125, renders: 1070 })]), run('budget-grown', 28_000, [made('Home', { statements: 120, renders: 1060 })]))
    expect(ok.failures).toEqual([])
    const low = check(b, run('budget-small', 10_000, [made('Home', { renders: 800 })]), run('budget-grown', 28_000, [made('Home', { renders: 805 })]))
    expect(low.failures).toEqual([])
    expect(low.notes.some(n => n.includes('Home') && n.includes('renders'))).toBe(true)
  })

  it('fails a count past its ceiling and its slack, naming the gesture, the count, the size and the ceiling', () => {
    const b = budgets({ Tab: budget({ ceiling: { ...COUNTS0, statements: 1000, files: 3, bytes: 300_000 } }) })
    const r = check(
      b,
      run('budget-small', 10_000, [made('Tab', { statements: 1040, files: 3, bytes: 300_000 })]),
      run('budget-grown', 28_000, [made('Tab', { statements: 1000, files: 3, bytes: 300_000 })]),
    )
    expect(r.failures).toHaveLength(1)
    const f = present(r.failures[0])
    expect(f.rule).toBe('count')
    expect(f.gesture).toBe('Tab')
    expect(f.message).toContain('statements')
    expect(f.message).toContain('small')
    expect(f.message).toContain('1000')
    expect(f.message).toContain('1040')
    // A file more fails: files have no slack.
    const more = check(b, run('budget-small', 10_000, [made('Tab', { statements: 1000, files: 4, bytes: 300_000 })]), run('budget-grown', 28_000, [made('Tab', { statements: 1000, files: 4, bytes: 300_000 })]))
    expect(rulesOf(more)).toEqual(['count', 'count'])
  })

  it('holds the grown size to its own ceiling when the file keeps one', () => {
    const b = budgets({ 'a day': budget({ ceiling: { ...COUNTS0, statements: 288 }, grown: { statements: 314 } }) })
    const small = run('budget-small', 10_000, [made('a day', { statements: 288 })])
    expect(check(b, small, run('budget-grown', 28_000, [made('a day', { statements: 320 })])).failures).toEqual([])
    const over = check(b, small, run('budget-grown', 28_000, [made('a day', { statements: 350 })]))
    expect(rulesOf(over)).toEqual(['count'])
    expect(present(over.failures[0]).message).toContain('grown')
  })
})

describe('check, a count that grows with the workspace (decision 9)', () => {
  const small = run('budget-small', 10_000, [made('the Graph', { statements: 718, files: 33 })])
  const grown = run('budget-grown', 28_000, [made('the Graph', { statements: 6762, files: 64 })])
  const ceilings = { ceiling: { ...COUNTS0, statements: 718, files: 33 }, grown: { statements: 6762, files: 64 } }

  it('fails a count apart by more than a quarter until the file names its reason', () => {
    const none = check(budgets({ 'the Graph': budget({ ...ceilings, grows: { statements: '', files: '' } }) }), small, grown)
    expect(rulesOf(none)).toEqual(['grows', 'grows'])
    expect(none.failures.map(f => f.message).join(' ')).toContain('statements')
    const named = check(budgets({ 'the Graph': budget({ ...ceilings, grows: { statements: 'Every node.', files: 'The 64 places files.' } }) }), small, grown)
    expect(named.failures).toEqual([])
  })

  it('reads a difference within a quarter as no growth, and notes a reason that no longer holds', () => {
    // A day shows a few rows more on the grown copy: 9% apart, its own ceiling, no reason needed.
    const day = check(
      budgets({ 'a day': budget({ ceiling: { ...COUNTS0, statements: 288 }, grown: { statements: 314 }, grows: { renders: 'Once, more rows.' } }) }),
      run('budget-small', 10_000, [made('a day', { statements: 288 })]),
      run('budget-grown', 28_000, [made('a day', { statements: 314 })]),
    )
    expect(day.failures).toEqual([])
    expect(day.notes.some(n => n.includes('a day') && n.includes('renders'))).toBe(true)
  })
})

describe('wholeReadsOf and check, a large table read whole (decision 8)', () => {
  it('fails a read of a large table whole, and passes the walk by change and a read the file names', () => {
    const m = made('delete the tag on the most rows', {
      sql: [
        sql('SELECT id FROM blocks WHERE template_tag = ?', { 'ipc:delete_tag': 2 }, ['blocks: SCAN blocks']),
        sql('SELECT id FROM blocks ORDER BY updated_at DESC', { 'ipc:recent_blocks': 1 }, ['blocks: SCAN b USING INDEX idx_blocks_updated_at']),
        sql('SELECT block_id FROM block_tags WHERE tag = ?\n  UNION SELECT id FROM blocks WHERE template_tag = ?', { 'ipc:delete_tag': 1 }, ['blocks: SCAN blocks']),
        // A ticking job's read is no gesture's.
        sql('SELECT count(*) FROM placements', { 'activity-sample': 4 }, ['placements: SCAN placements']),
      ],
    })
    const reads = { 'SELECT block_id FROM block_tags WHERE tag = ? UNION SELECT id FROM blocks WHERE template_tag': 'E82, made up.' }
    const left = wholeReadsOf(m, reads)
    expect(left.map(w => w.sql)).toEqual(['SELECT id FROM blocks WHERE template_tag = ?'])
    expect(present(left[0]).whole).toEqual(['blocks: SCAN blocks'])
    const r = check(
      budgets({ 'delete the tag on the most rows': budget({ reads }) }),
      run('budget-small', 10_000, [m]),
      run('budget-grown', 28_000, [made('delete the tag on the most rows', { statements: 4 })]),
    )
    expect(rulesOf(r)).toEqual(['whole'])
    expect(present(r.failures[0]).message).toContain('template_tag')
  })

  it('notes a named read no run made', () => {
    const r = check(
      budgets({ Home: budget({ reads: { 'SELECT id FROM blocks ORDER BY id': 'made up' } }) }),
      run('budget-small', 10_000, [made('Home')]),
      run('budget-grown', 28_000, [made('Home')]),
    )
    expect(r.failures).toEqual([])
    expect(r.notes.some(n => n.includes('Home') && n.includes('SELECT id FROM blocks ORDER BY id'))).toBe(true)
  })
})

describe('check, the time a gesture takes (decision 10)', () => {
  it('fails an answer or a hold past 250 ms, never the felt time, and times no wait', () => {
    expect(timesOf(made('Tags', { answer: 3, hold: 14, felt: 649 }))).toEqual({ answer: 3, hold: 14, felt: 649 })
    const b = budgets({ Tags: budget(), undo: budget(), open: budget({ waits: { answer: 'A launch, made up.', hold: 'A launch, made up.' } }) })
    const r = check(
      b,
      run('budget-small', 10_000, [made('Tags', { felt: 2000 }), made('undo', { answer: TARGET_MS + 1 }), made('open', { answer: 900, hold: 400 })]),
      run('budget-grown', 28_000, [made('Tags', { felt: 2000 }), made('undo', { hold: TARGET_MS + 50 }), made('open', { answer: 900, hold: 400 })]),
    )
    expect(rulesOf(r)).toEqual(['time', 'time'])
    expect(r.failures.every(f => f.gesture === 'undo')).toBe(true)
    expect(r.failures.map(f => f.message).join(' ')).toMatch(/answer.*small|small.*answer/)
    expect(r.failures.map(f => f.message).join(' ')).toMatch(/hold.*grown|grown.*hold/)
  })

  it('leaves untimed only the time a wait names, times one whose reason is empty, and notes a wait no longer needed', () => {
    const b = budgets({
      reload: budget({ waits: { answer: 'The watch waits for quiet, made up.' } }),
      blank: budget({ waits: { answer: ' ', hold: '' } }),
      quick: budget({ waits: { answer: 'Made up.' } }),
    })
    const times = (answer: number, hold: number) => [made('reload', { answer, hold }), made('blank', { answer, hold }), made('quick', { answer: 40, hold: 10 })]
    const r = check(b, run('budget-small', 10_000, times(480, 120)), run('budget-grown', 28_000, times(800, 300)))
    // The reload's answer is untimed and its hold is not; the blank reasons time both.
    expect(r.failures.map(f => [f.gesture, f.message.split(' ')[0]])).toEqual([['reload', 'hold'], ['blank', 'answer'], ['blank', 'answer'], ['blank', 'hold']])
    expect(r.notes).toContain(`quick: its answer is within ${TARGET_MS} ms at both sizes; its wait can go`)
    expect(r.notes.some(n => n.startsWith('reload:') && n.includes('wait can go'))).toBe(false)
  })
})

describe('check, a scope held to a time of its own (backlog #173)', () => {
  const days = 'ipc:list_calendar_days'
  /** A gesture whose days read took `ms` of wall time and ran `syncMs` of it. */
  const read = (ms: number, syncMs?: number): MeasuredRun => {
    const m = made('open, index kept', { answer: 900, hold: 400 })
    m.main.scopes = { [days]: { count: 1, ms, ...(syncMs === undefined ? {} : { syncMs }) } }
    return m
  }
  const held = budgets({ 'open, index kept': budget({ waits: { answer: 'A launch, made up.', hold: 'A launch, made up.' }, holds: { [days]: TARGET_MS } }) })
  const at = (m: MeasuredRun, size: 'small' | 'grown') => run(`budget-${size}`, size === 'small' ? 10_000 : 28_000, [m])

  it('reads the time the scope ran and never its wait, in a gesture that waits too', () => {
    const r = check(held, at(read(900, 1), 'small'), at(read(1300, TARGET_MS), 'grown'))
    expect(r.failures).toEqual([])
    const over = check(held, at(read(900, 1), 'small'), at(read(1300, TARGET_MS + 1), 'grown'))
    expect(rulesOf(over)).toEqual(['time'])
    expect(present(over.failures[0]).message).toContain(days)
    expect(present(over.failures[0]).message).toContain('grown')
  })

  it('fails a run that read no synchronous time, and notes a scope no run ran', () => {
    expect(rulesOf(check(held, at(read(900), 'small'), at(read(900, 1), 'grown')))).toEqual(['time'])
    const none = check(held, at(made('open, index kept'), 'small'), at(made('open, index kept'), 'grown'))
    expect(none.failures).toEqual([])
    expect(none.notes.some(n => n.includes(days) && n.includes('holds'))).toBe(true)
  })

  it('is kept by the file `--set` writes', () => {
    const b = budgetsFrom(at(read(900, 1), 'small'), at(read(900, 1), 'grown'), held)
    expect(present(b.gestures['open, index kept']).holds).toEqual({ [days]: TARGET_MS })
  })
})

describe('the memory line to a million (decision 11)', () => {
  it('carries each process\'s highest live heap through the two sizes, and fails past the ceiling or with none read', () => {
    const small = run('budget-small', 10_000, [made('Home', { live: { main: 16, window: 150 } }), made('relaunch', { live: { main: 26, window: 184 } })])
    const grown = run('budget-grown', 28_000, [made('Home', { live: { main: 22, window: 160 } }), made('relaunch', { live: { main: 43, window: 187 } })])
    expect(highestLive(small, 'main')).toEqual({ mb: 26, gesture: 'relaunch' })
    // 26 MB at 10k and 43 at 28k: 17 MB a 18k blocks, carried to a million.
    expect(projected({ blocks: 10_000, mb: 26 }, { blocks: 28_000, mb: 43 })).toBeCloseTo(26 + (17 / 18_000) * 990_000, 6)
    const b = budgets({ Home: budget(), relaunch: budget() })
    expect(check(b, small, grown).failures).toEqual([])
    const heavy = run('budget-grown', 28_000, [made('Home', { live: { main: 22, window: 160 } }), made('relaunch', { live: { main: 60, window: 187 } })])
    const r = check(b, small, heavy)
    expect(rulesOf(r)).toEqual(['memory'])
    expect(present(r.failures[0]).message).toContain('main')
    // A run that read no live heap fails, for each process.
    const bare = (g: string) => {
      const m = made(g)
      delete present(m.memory).live
      return m
    }
    const none = check(b, run('budget-small', 10_000, [bare('Home'), bare('relaunch')]), grown)
    expect(rulesOf(none)).toEqual(['memory', 'memory'])
  })
})

describe('check, the catalogue (decision 13)', () => {
  it('fails a gesture with no budget, a budget either run did not measure, and a gesture that never went quiet', () => {
    const b = budgets({ Home: budget(), Tags: budget(), 'the Map': budget() })
    const r = check(
      b,
      run('budget-small', 10_000, [made('Home'), made('Tags', { timedOut: true }), made('the Map'), made('a new view')]),
      run('budget-grown', 28_000, [made('Home'), made('Tags')]),
    )
    expect(rulesOf(r).every(x => x === 'catalogue')).toBe(true)
    const said = r.failures.map(f => `${String(f.gesture)}: ${f.message}`)
    expect(said.some(s => s.startsWith('a new view'))).toBe(true)
    expect(said.some(s => s.startsWith('the Map') && s.includes('grown'))).toBe(true)
    expect(said.some(s => s.startsWith('Tags') && s.includes('quiet'))).toBe(true)
  })
})

describe('budgetsFrom, the file `--set` writes (decision 12)', () => {
  const small = run('budget-small', 9_817, [made('Home', { statements: 506 }), made('the Graph', { statements: 718, files: 33, bytes: 70_000 })])
  const grown = run('budget-grown', 28_307, [made('Home', { statements: 508 }), made('the Graph', { statements: 6762, files: 64, bytes: 357_000 })])

  it('writes every ceiling as measured, keeps a count apart under grown, an empty reason for one that grows, and every reason a person wrote', () => {
    const before = budgets({
      'the Graph': budget({ grows: { statements: 'Every node, made up.' }, reads: { 'SELECT x': 'made up' } }),
      'open, index kept': budget({ waits: { answer: 'A launch, made up.', hold: 'A launch, made up.' } }),
    })
    before.memory = { million: 900, why: 'set by hand, made up' }
    const b = budgetsFrom(small, grown, before)
    expect(b.measured.small.blocks).toBe(9_817)
    expect(b.measured.grown.blocks).toBe(28_307)
    expect(b.gestures['Home']).toEqual({ ceiling: { ...COUNTS0, statements: 506 } })
    const g = present(b.gestures['the Graph'])
    expect(g.ceiling).toEqual({ ...COUNTS0, statements: 718, files: 33, bytes: 70_000 })
    expect(g.grown).toEqual({ statements: 6762, files: 64, bytes: 357_000 })
    expect(g.grows).toEqual({ statements: 'Every node, made up.', files: '', bytes: '' })
    expect(g.reads).toEqual({ 'SELECT x': 'made up' })
    // A gesture the runs no longer measure is gone with its budget.
    expect(b.gestures['open, index kept']).toBeUndefined()
    expect(b.memory).toEqual({ million: 900, why: 'set by hand, made up' })
    expect(budgetsFrom(small, grown).memory.million).toBe(MILLION_CEILING)
  })

  it('makes a file the same runs pass once the reasons are written', () => {
    const b = budgetsFrom(small, grown)
    expect(rulesOf(check(b, small, grown))).toEqual(['grows', 'grows', 'grows'])
    present(b.gestures['the Graph']).grows = { statements: 'Every node.', files: 'The places files.', bytes: 'The places files.' }
    expect(check(b, small, grown).failures).toEqual([])
  })
})

describe('budgetsOnly, the file `--set --only` writes', () => {
  const small = run('budget-small', 9_817, [made('Home', { statements: 506 }), made('a new step', { statements: 40 }), made('a new step, after', { statements: 3 }), made('Tags', { statements: 900 })])
  const grown = run('budget-grown', 28_307, [made('Home', { statements: 508 }), made('a new step', { statements: 41 }), made('a new step, after', { statements: 3 }), made('Tags', { statements: 910 })])
  const before = budgets({
    Home: budget({ ceiling: { statements: 300 }, waits: { answer: 'made up' } }),
    Tags: budget({ ceiling: { statements: 700 }, reads: { 'SELECT y': 'made up' } }),
  })
  before.measured = { small: { blocks: 9_000, started: 'then' }, grown: { blocks: 27_000, started: 'then' } }
  const text = (b: Budgets) => JSON.stringify(b, null, 2)

  it('writes the gestures named from the runs and leaves every other entry, the runs and the memory line as they were', () => {
    const b = budgetsOnly(small, grown, before, ['a new step, after', 'a new step', 'Tags'])
    // New entries go after the gesture before them in the runs' order, whatever the order named.
    expect(Object.keys(b.gestures)).toEqual(['Home', 'a new step', 'a new step, after', 'Tags'])
    expect(b.gestures['a new step']).toEqual({ ceiling: { ...COUNTS0, statements: 40 } })
    expect(b.gestures.Tags).toEqual({ ceiling: { ...COUNTS0, statements: 900 }, reads: { 'SELECT y': 'made up' } })
    expect(JSON.stringify(b.gestures.Home)).toBe(JSON.stringify(before.gestures.Home))
    expect(b.measured).toEqual(before.measured)
    expect(b.memory).toEqual(before.memory)
    // Taking the named entries out leaves the file as it was, byte for byte.
    const back = { ...b, gestures: { ...b.gestures } }
    delete back.gestures['a new step']
    delete back.gestures['a new step, after']
    back.gestures.Tags = present(before.gestures.Tags)
    expect(text(back)).toBe(text(before))
  })

  it('refuses a name neither run measured, and changes nothing', () => {
    const was = text(before)
    expect(() => budgetsOnly(small, grown, before, ['a new step', 'no such step'])).toThrow(/"no such step"/)
    expect(text(before)).toBe(was)
  })

  it('leaves `--set` without --only as it was: every entry from the runs', () => {
    expect(Object.keys(budgetsFrom(small, grown, before).gestures)).toEqual(['Home', 'a new step', 'a new step, after', 'Tags'])
    expect(budgetsFrom(small, grown, before).gestures.Home).toEqual({ ceiling: { ...COUNTS0, statements: 506 }, waits: { answer: 'made up' } })
  })
})
