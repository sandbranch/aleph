// The Graph's places in 64 files (EA14d, part 5, docs/plans/ea14-the-graph-at-a-million.md):
// a group's text and what a read leaves out, each group as the index holds
// it (a node's own place over its layout's), a changed file taken as its
// group's layout, and the session's writes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { GRAPH_NODE_WORDS, PLACE_GROUPS, placeGroup, present } from '@aleph/shared'
import { openDatabase } from './db/index.js'
import { loadWorkspace } from './org-sync/load.js'
import { writeFolderText } from './org-sync/test-support.js'
import { hashText } from './org-file-state.js'
import { writeGraphPositions } from './services/graph.js'
import { openGraph, settleGraph, takeGraphDelta } from './services/graph-kept.js'
import { saveGraphPlaces } from './services/graph-place-saves.js'
import type { Ctx } from './services/context.js'
import { PlacesCopy, parsePlaces, placesFile, placesHere, placesText, placesThread, readPlaceFiles, renderPlaceGroups, takePlaces } from './graph-places.js'
import { HeldGraph } from '../../src/lib/held-graph.js'
import { readRecords, recordFile, WorkspaceCopies } from './workspace-files.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil as until } from '../../test-support/session-waits.js'
import { askCloudForFile } from './platform.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./platform.js', async (original) => ({ ...(await original<typeof import('./platform.js')>()), askCloudForFile: vi.fn() }))

const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const id = (n: number) => `aa000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const h = (lvl: number, title: string, i: string) => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${i}\n:CREATED: [2026-10-20 Tue 09:00]\n:END:\n`
/** Rows 1 to 40, each a node: tagged, and linked to the next. */
const N = 40
let rows = ''
for (let i = 1; i <= N; i++) rows += h(3, `Row ${i} [[id:${id((i % N) + 1)}][next]] :t:`, id(i))
const ORG = h(1, 'Root', ROOT) + h(2, 'Home', HOME) + rows
/** A block the graph draws no node for. */
const PLAIN = 'bb000000-0000-4000-a000-000000000001'
const ORG_WITH_PLAIN = ORG + h(3, 'Plain', PLAIN)

let root: string
const dbs: Database[] = []
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-graph-places-'))
  // The workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(root, 'home.org'), '')
})

afterEach(() => {
  session?.close()
  session = null
  for (const db of dbs.splice(0)) if (db.open) db.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.mocked(askCloudForFile).mockReset()
  vi.useRealTimers()
})

const fileOf = (g: number) => join(root, '.aleph', placesFile(g))
const put = (g: number, text: string) => {
  mkdirSync(join(root, '.aleph', 'graph-places'), { recursive: true })
  writeFileSync(fileOf(g), text)
}
const json = (g: number) => JSON.parse(readFileSync(fileOf(g), 'utf8')) as Record<string, [number, number]>

function index(org = ORG_WITH_PLAIN): { db: Database; ctx: Ctx } {
  const db = openDatabase(join(root, 'index'))
  loadWorkspace(db, org)
  settleGraph(db)
  // The graph built by the load goes out, as a session's first change set takes it: a window's places are saved after.
  takeGraphDelta(db)
  dbs.push(db)
  return { db, ctx: { db, requestOrgSync: () => {} } }
}

/** Every node slot and its id. */
const nodes = (db: Database) => db.prepare('SELECT slot, id FROM graph_nodes ORDER BY slot').raw().all() as Array<[number, string]>

/** A run of the whole graph's places, as a window saves them: each node at `at(id)`; `seq`, the change set its copy holds. */
function saveLayout(ctx: Ctx, at: (i: string) => [number, number], seq = 0): void {
  const all = nodes(ctx.db)
  saveGraphPlaces(ctx, { seq, slots: all.map(([s]) => s), x: all.map(([, i]) => at(i)[0]), y: all.map(([, i]) => at(i)[1]), whole: true }, 0)
}

/** Every group's places from the files in `root`, by id. */
function filed(): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {}
  for (let g = 0; g < PLACE_GROUPS; g++) if (existsSync(fileOf(g))) Object.assign(out, json(g))
  return out
}

describe('a group’s text', () => {
  it('is sorted by id, one a line, in whole units, and reads back', () => {
    const text = placesText([
      ['tag:zeta', 1.4, -2.6],
      [id(1), -0.2, 3],
    ])
    expect(text).toBe(`{\n  "${id(1)}": [0, 3],\n  "tag:zeta": [1, -3]\n}\n`)
    expect(parsePlaces(text)).toEqual([
      [id(1), 0, 3],
      ['tag:zeta', 1, -3],
    ])
    expect(placesText([])).toBe('{}\n')
  })

  it('leaves out what it can’t hold, and reads another file’s shape as none of its own', () => {
    expect(parsePlaces(`{"${id(1)}": [1, 2], "tag:": [1, 2], "x": [1, 2], "${id(2)}": [1], "${id(3)}": [1, 1e999], "tag:t": [3, 4]}`)).toEqual([
      [id(1), 1, 2],
      ['tag:t', 3, 4],
    ])
    expect(placesText([['not-a-uuid', 1, 2]])).toBe('{}\n')
    expect(parsePlaces(`{"${id(1)}": [1,`)).toBeNull()
    expect(parsePlaces('[1, 2]')).toBeNull()
    expect(parsePlaces('{"name": "Notes", "emoji": "📓"}')).toBeNull()
    expect(parsePlaces('{}\n')).toEqual([])
  })
})

describe('each group as the index holds it', () => {
  it('holds a node’s own place over its layout’s, and the own places of nodes not drawn, each in its group', () => {
    const { db, ctx } = index()
    saveLayout(ctx, i => [i.length, 1])
    // A drag after the run: its own place.
    writeGraphPositions(ctx, [
      [id(1), 100, 200],
      [PLAIN, 7, 8],
    ])
    settleGraph(db)
    const all = Object.fromEntries(renderPlaceGroups(db, [...Array(PLACE_GROUPS).keys()]).flatMap(([, text]) => present(parsePlaces(text)).map(([i, x, y]) => [i, [x, y]])))
    expect(all[id(1)]).toEqual([100, 200])
    expect(all[id(2)]).toEqual([id(2).length, 1])
    expect(all[PLAIN]).toEqual([7, 8])
    for (const [g, text] of renderPlaceGroups(db, [placeGroup(id(1)), placeGroup(PLAIN)])) {
      for (const [i] of present(parsePlaces(text))) expect(placeGroup(i)).toBe(g)
    }
    expect(Object.keys(all).length).toBe(nodes(db).length + 1)
  })

  it('drops the own places of the nodes a run places, and keeps the rest', () => {
    const { db, ctx } = index()
    writeGraphPositions(ctx, [
      [id(1), 100, 200],
      [id(2), 300, 400],
    ])
    settleGraph(db)
    const all = nodes(db).filter(([, i]) => i !== id(2))
    saveGraphPlaces(ctx, { seq: 0, slots: all.map(([s]) => s), x: all.map(() => 5), y: all.map(() => 6), whole: true }, 0)
    expect(db.prepare('SELECT node_id FROM graph_node_positions ORDER BY node_id').pluck().all()).toEqual([id(2)])
    expect(db.prepare('SELECT COUNT(*) FROM graph_layout').pluck().get()).toBe(all.length)
  })
})

describe('a group’s file taken', () => {
  it('becomes its group’s layout where it changed since recorded; own places stand over it', () => {
    const { db, ctx } = index()
    saveLayout(ctx, () => [1, 1])
    writeGraphPositions(ctx, [[id(1), 100, 200]])
    settleGraph(db)
    const g1 = placeGroup(id(1))
    const g2 = placeGroup(id(2))
    // Another computer's layout: every node of both groups at 9, 9, row 2's group without row 2.
    const groupIds = (g: number) => nodes(db).map(([, i]) => i).filter(i => placeGroup(i) === g)
    put(g1, placesText(groupIds(g1).map(i => [i, 9, 9])))
    if (g2 !== g1) put(g2, placesText(groupIds(g2).filter(i => i !== id(2)).map(i => [i, 9, 9])))
    const taken = takePlaces(db, readPlaceFiles(root), undefined, readRecords(db), 10)
    expect(taken.sort()).toEqual([...new Set([g1, g2])].sort())
    const place = (i: string) =>
      db
        .prepare('SELECT COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot WHERE n.id = ?')
        .raw()
        .get(i) as [number | null, number | null]
    expect(place(id(1))).toEqual([100, 200])
    expect(g2 !== g1 ? place(id(2)) : [null, null]).toEqual([null, null])
    const others = groupIds(g1).filter(i => i !== id(1))
    expect(others.map(place)).toEqual(others.map(() => [9, 9]))
    // Each recorded: taken again, nothing changes.
    expect(readRecords(db).get(placesFile(g1))?.sha256).toBe(hashText(readFileSync(fileOf(g1), 'utf8')))
    expect(takePlaces(db, readPlaceFiles(root), undefined, readRecords(db), 11)).toEqual([])
  })

  it('takes a file another computer named, and leaves one nobody named to the computer that writes', () => {
    const { db, ctx } = index()
    saveLayout(ctx, () => [1, 1])
    const g = placeGroup(id(3))
    const text = placesText(nodes(db).map(([, i]) => i).filter(i => placeGroup(i) === g).map(i => [i, 4, 4]))
    put(g, text)
    const found = new Map([[g, present(readPlaceFiles(root).get(g))]])
    expect(takePlaces(db, found, { named: () => false, leave: true }, readRecords(db), 1)).toEqual([])
    expect(readRecords(db).has(placesFile(g))).toBe(false)
    expect(takePlaces(db, found, { named: (name, sha) => name === placesFile(g) && sha === hashText(text), leave: true }, readRecords(db), 2)).toEqual([g])
  })

  it('forgets the record of a file gone or unreadable, so the next write puts it back', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = index()
    recordFile(db, placesFile(0), 'gone', 1)
    recordFile(db, placesFile(1), 'bad', 1)
    put(1, '{"x":')
    takePlaces(db, readPlaceFiles(root), undefined, readRecords(db), 2)
    expect(readRecords(db).has(placesFile(0))).toBe(false)
    expect(readRecords(db).has(placesFile(1))).toBe(false)
  })

  it('keeps the record of a group’s file iCloud keeps online only, and takes nothing from it (#1400)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { db } = index()
    put(2, placesText([[id(2), 5, 5]]))
    recordFile(db, placesFile(2), 'as it was', 1)
    evict(fileOf(2))
    expect(takePlaces(db, readPlaceFiles(root), undefined, readRecords(db), Date.now())).toEqual([])
    expect(readRecords(db).get(placesFile(2))).toEqual({ sha256: 'as it was', writtenAt: 1 })
    download(fileOf(2))
  })
})

describe('the session’s places', () => {
  function copies(db: Database, role?: ConstructorParameters<typeof PlacesCopy>[4]): WorkspaceCopies {
    const c = new WorkspaceCopies(db, root, undefined, heard => new PlacesCopy(db, root, placesHere(() => db), heard, role))
    c.install()
    return c
  }
  /** The places' writes run to their end: they yield a task between groups. */
  const settle = async () => {
    for (let i = 0; i < PLACE_GROUPS + 8; i++) await new Promise(resolve => setImmediate(resolve))
  }

  it('writes the groups a second after their change, only where their text changed, and at the close', async () => {
    // The wait faked; the writes' yields between groups real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { db, ctx } = index()
    const c = copies(db)
    // The open's settle: groups with places get a file; none here yet.
    vi.advanceTimersByTime(1000)
    await settle()
    expect(existsSync(join(root, '.aleph', 'graph-places'))).toBe(false)
    saveLayout(ctx, i => [i.charCodeAt(30), 2])
    await settle()
    vi.advanceTimersByTime(999)
    await settle()
    expect(existsSync(join(root, '.aleph', 'graph-places'))).toBe(false)
    vi.advanceTimersByTime(1)
    await settle()
    const groups = new Set(nodes(db).map(([, i]) => placeGroup(i)))
    expect(readdirSync(join(root, '.aleph', 'graph-places')).length).toBe(groups.size)
    expect(filed()[id(5)]).toEqual([id(5).charCodeAt(30), 2])
    // A drag writes its node's group alone.
    const before = new Map([...groups].map(g => [g, readFileSync(fileOf(g), 'utf8')]))
    writeGraphPositions(ctx, [[id(5), 50, 60]])
    settleGraph(db)
    c.flushLayout()
    await settle()
    for (const g of groups) {
      const now = readFileSync(fileOf(g), 'utf8')
      expect(now !== before.get(g), `group ${g}`).toBe(g === placeGroup(id(5)))
    }
    // The close writes what waits.
    writeGraphPositions(ctx, [[id(6), 70, 80]])
    c.close()
    expect(filed()[id(6)]).toEqual([70, 80])
  })

  // E84: a drop's settle writes its neighbours as layout places. They mark no
  // group, so the drop writes the groups of what a person placed alone; the
  // close, or a switch, writes the rest.
  it('writes a drop’s own places a second after, and its neighbours’ layout places at the close', async () => {
    const { db, ctx } = index()
    const c = copies(db)
    saveLayout(ctx, () => [1, 1])
    c.flushLayout()
    await settle()
    const groups = [...new Set(nodes(db).map(([, i]) => placeGroup(i)))]
    const before = new Map(groups.map(g => [g, readFileSync(fileOf(g), 'utf8')]))
    const hand = nodes(db).filter(([, i]) => i === id(5))
    const neighbours = nodes(db)
      .filter(([, i]) => i !== id(5))
      .slice(0, 30)
    expect(new Set(neighbours.map(([, i]) => placeGroup(i))).size).toBeGreaterThan(5)
    const moved = [...hand, ...neighbours]
    const drop = { seq: 0, slots: moved.map(([s]) => s), x: moved.map(() => 50), y: moved.map(() => 60), hand: hand.map(([s]) => s) }
    expect(saveGraphPlaces(ctx, drop, 0)).toBe(31)
    settleGraph(db)
    c.flushLayout()
    await settle()
    for (const g of groups) {
      const now = readFileSync(fileOf(g), 'utf8')
      expect(now !== before.get(g), `group ${String(g)}`).toBe(g === placeGroup(id(5)))
    }
    expect(filed()[id(5)]).toEqual([50, 60])
    // A switch, as the close: every group holding a neighbour carries its new place.
    c.flushPlacesNow()
    const now = filed()
    for (const [, i] of neighbours) expect(now[i], `node ${i}`).toEqual([50, 60])
    // Nothing waits after it: the next flush writes no file again.
    const after = new Map(groups.map(g => [g, readFileSync(fileOf(g), 'utf8')]))
    c.flushPlacesNow()
    for (const g of groups) expect(readFileSync(fileOf(g), 'utf8')).toBe(after.get(g))
    c.close()
  })

  it('takes a group’s file changed outside before writing it: the file wins, the index’s own places over it', async () => {
    const { db, ctx } = index()
    const c = copies(db)
    saveLayout(ctx, () => [1, 1])
    c.flushLayout()
    await settle()
    const g = placeGroup(id(7))
    const group = Object.keys(json(g))
    put(g, placesText(group.map(i => [i, 3, 3])))
    writeGraphPositions(ctx, [[id(7), 70, 70]])
    settleGraph(db)
    c.flushLayout()
    await settle()
    const now = json(g)
    for (const i of group) expect(now[i]).toEqual(i === id(7) ? [70, 70] : [3, 3])
    c.close()
  })

  it('writes nothing while another computer writes the files, and writes what it changed once it takes the role', async () => {
    const { db, ctx } = index()
    let writes = false
    const wrote: string[] = []
    const c = copies(db, { writes: () => writes, named: () => false, wroteAll: all => wrote.push(...all.map(([n]) => n)) })
    saveLayout(ctx, () => [2, 2])
    c.flushLayout()
    await settle()
    expect(existsSync(join(root, '.aleph', 'graph-places'))).toBe(false)
    writes = true
    c.taken()
    await settle()
    expect(filed()[id(1)]).toEqual([2, 2])
    expect(wrote.length).toBe(new Set(nodes(db).map(([, i]) => placeGroup(i))).size)
    c.close()
  })

  it('takes a group another computer wrote at a check, and leaves one changed here first', async () => {
    const { db, ctx } = index()
    const writes = false
    const c = copies(db, { writes: () => writes, named: () => true, wroteAll: () => {} })
    const g = placeGroup(id(8))
    const group = nodes(db).map(([, i]) => i).filter(i => placeGroup(i) === g)
    put(g, placesText(group.map(i => [i, 6, 6])))
    expect(c.checkPlaces()).toEqual([g])
    expect(present(renderPlaceGroups(db, [g])[0])[1]).toBe(placesText(group.map(i => [i, 6, 6])))
    // A run here while another computer writes: its groups are ahead, and a file the writer names leaves them.
    saveLayout(ctx, () => [1, 1])
    c.flushLayout()
    await settle()
    put(g, placesText(group.map(i => [i, 8, 8])))
    expect(c.checkPlaces()).toEqual([])
    expect((JSON.parse(present(renderPlaceGroups(db, [g])[0])[1]) as Record<string, number[]>)[id(8)]).toEqual([1, 1])
    c.close()
  })

  it('writes nothing beside a group’s file iCloud keeps online only, and writes it once it is back (#1400)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { db, ctx } = index()
    const c = copies(db)
    saveLayout(ctx, () => [1, 1])
    c.flushLayout()
    await settle()
    const g = placeGroup(id(9))
    expect(json(g)[id(9)]).toEqual([1, 1])
    writeGraphPositions(ctx, [[id(9), 90, 90]])
    settleGraph(db)
    evict(fileOf(g))
    c.flushPlacesNow()
    expect(existsSync(fileOf(g))).toBe(false)
    expect(existsSync(placeholderOf(fileOf(g)))).toBe(true)
    download(fileOf(g))
    c.taken()
    c.flushPlacesNow()
    expect(json(g)[id(9)]).toEqual([90, 90])
    c.close()
  })

  it('stops hearing once closed', async () => {
    const { db, ctx } = index()
    const c = copies(db)
    c.close()
    writeGraphPositions(ctx, [[id(1), 1, 2]])
    await settle()
    c.flushLayout()
    expect(existsSync(join(root, '.aleph', 'graph-places'))).toBe(false)
    expect(db.prepare("SELECT COUNT(*) FROM sqlite_temp_master WHERE type = 'trigger'").pluck().get()).toBe(0)
  })
})

describe('in a session', () => {
  const ws = () => join(root, 'workspace')
  const groupFile = (i: string) => join(ws(), '.aleph', placesFile(placeGroup(i)))
  function start(): WorkspaceSession {
    mkdirSync(ws(), { recursive: true })
    if (!existsSync(join(ws(), 'home.org'))) writeFolderText(ws(), ORG)
    const s = createWorkspaceSession(join(root, 'app'), 'build-1')
    s.open({ path: join(ws(), 'home.org'), dir: ws(), status: 'ready' })
    session = s
    return s
  }

  it('writes a drag’s place into its group a second after, and a run’s still waiting at quit', async () => {
    const s = start()
    const ctx = present(s.getCtx())
    writeGraphPositions(ctx, [[id(1), 1, 2]])
    await until(() => existsSync(groupFile(id(1))))
    expect((JSON.parse(readFileSync(groupFile(id(1)), 'utf8')) as Record<string, number[]>)[id(1)]).toEqual([1, 2])
    // A window whose copy holds every change set so far.
    saveLayout(ctx, () => [3, 4], Number.MAX_SAFE_INTEGER)
    s.close()
    session = null
    expect((JSON.parse(readFileSync(groupFile(id(2)), 'utf8')) as Record<string, number[]>)[id(2)]).toEqual([3, 4])
  })

  // E84: a drop's neighbour is a layout place in the index at once, reaches
  // its group's file at the close, and a relaunch on the kept index holds it.
  it('keeps a drop’s neighbour in the index, writes it into its group at the close, and holds it through a relaunch', async () => {
    const ctxOf = (s: WorkspaceSession): Ctx => {
      const ctx = s.getCtx()
      if (ctx === null) throw new Error('no workspace open')
      return ctx
    }
    const slotOf = (db: Database, i: string) => db.prepare('SELECT slot FROM graph_nodes WHERE id = ?').pluck().get(i) as number
    const fileHolds = (i: string) => (JSON.parse(readFileSync(groupFile(i), 'utf8')) as Record<string, [number, number]>)[i]
    let s = start()
    let ctx = ctxOf(s)
    // A window whose copy holds every change set so far.
    const seq = Number.MAX_SAFE_INTEGER
    saveLayout(ctx, () => [3, 4], seq)
    // A neighbour in another group than the node dragged.
    const neighbour = Array.from({ length: N }, (_, n) => id(n + 1)).find(i => placeGroup(i) !== placeGroup(id(1))) ?? ''
    await until(() => existsSync(groupFile(id(1))) && existsSync(groupFile(neighbour)))
    expect(fileHolds(neighbour)).toEqual([3, 4])
    const drop = { seq, slots: [slotOf(ctx.db, id(1)), slotOf(ctx.db, neighbour)], x: [10, 20], y: [11, 21], hand: [slotOf(ctx.db, id(1))] }
    expect(saveGraphPlaces(ctx, drop, 0)).toBe(2)
    // The first flush after the drop writes the dragged node's group, and nothing for the neighbour's.
    await until(() => fileHolds(id(1))?.[0] === 10)
    await sleep(100)
    expect(fileHolds(id(1))).toEqual([10, 11])
    expect(fileHolds(neighbour)).toEqual([3, 4])
    s.close()
    session = null
    expect(fileHolds(neighbour)).toEqual([20, 21])
    // The index is kept: the neighbour's layout place and the window's chunk hold it.
    s = start()
    ctx = ctxOf(s)
    const slot = slotOf(ctx.db, neighbour)
    expect(ctx.db.prepare('SELECT x, y FROM graph_layout WHERE slot = ?').raw().get(slot)).toEqual([20, 21])
    expect(ctx.db.prepare('SELECT 1 FROM graph_node_positions WHERE node_id = ?').get(neighbour)).toBeUndefined()
    const window = new HeldGraph(openGraph(ctx, 0))
    expect([window.places[slot * GRAPH_NODE_WORDS + 2], window.places[slot * GRAPH_NODE_WORDS + 3]]).toEqual([20, 21])
  })

  it('opens with a layout another computer wrote, and keeps it through a relaunch', () => {
    mkdirSync(ws(), { recursive: true })
    writeFolderText(ws(), ORG)
    // The folder's files from another computer, before this one ever opened it.
    const byGroup = new Map<number, Array<[string, number, number]>>()
    for (let i = 1; i <= N; i++) {
      const g = placeGroup(id(i))
      byGroup.set(g, [...(byGroup.get(g) ?? []), [id(i), i, -i]])
    }
    mkdirSync(join(ws(), '.aleph', 'graph-places'), { recursive: true })
    for (const [g, places] of byGroup) writeFileSync(join(ws(), '.aleph', placesFile(g)), placesText(places))
    const placeOf = (db: Database, i: string) =>
      db.prepare('SELECT l.x, l.y FROM graph_nodes n JOIN graph_layout l ON l.slot = n.slot WHERE n.id = ?').raw().get(i)
    let s = start()
    expect(placeOf(present(s.getCtx()).db, id(5))).toEqual([5, -5])
    s.close()
    s = start()
    expect(placeOf(present(s.getCtx()).db, id(5))).toEqual([5, -5])
  })
})

describe('the places thread', () => {
  let scratch: string

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'aleph-places-thread-'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(scratch, { recursive: true, force: true })
  })

  /** A worker file run as the places thread: it logs each start and message to `log`, and answers by `body`. */
  function workerFile(body: string): { workerPath: string; log: string } {
    const log = join(scratch, 'log.txt')
    const workerPath = join(scratch, 'worker.mjs')
    writeFileSync(
      workerPath,
      `import { appendFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
const log = ${JSON.stringify(log)}
appendFileSync(log, 'start\\n')
parentPort.on('message', (message) => {
  appendFileSync(log, message.type + '\\n')
  ${body}
})
`,
    )
    return { workerPath, log }
  }
  const lines = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
  const open = (workerPath: string) => placesThread({ workerPath, indexPath: join(scratch, 'index.db'), db: () => null })

  it('answers a render with the texts its thread made, and hears the index built again', async () => {
    const { workerPath, log } = workerFile(
      `if (message.type === 'render') parentPort.postMessage({ id: message.id, texts: message.groups.map((g) => [g, 'text of ' + g]) })`,
    )
    const thread = open(workerPath)
    expect(await thread.render([3, 7])).toEqual([
      [3, 'text of 3'],
      [7, 'text of 7'],
    ])
    expect(await thread.render([9])).toEqual([[9, 'text of 9']])
    thread.reopened()
    await vi.waitFor(() => {
      expect(lines(log)).toEqual(['start', 'render', 'render', 'reopen'])
    })
    thread.stop()
  })

  it('makes the texts on the main process when the thread says it could not, and logs why', async () => {
    const { workerPath } = workerFile(`if (message.type === 'render') parentPort.postMessage({ id: message.id, error: 'the index is gone' })`)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const thread = open(workerPath)
    expect(await thread.render([1])).toEqual([])
    expect(logged).toHaveBeenCalledWith('[places] the places thread could not make the texts:', 'the index is gone')
    thread.stop()
  })

  it('starts a thread that exits again, three times, then makes the texts here', async () => {
    const { workerPath, log } = workerFile(`process.exit(3)`)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const thread = open(workerPath)
    for (let i = 0; i < 6; i++) expect(await thread.render([i])).toEqual([])
    expect(lines(log).filter((line) => line === 'start')).toHaveLength(4)
    expect(logged).toHaveBeenCalledWith('[places] the places thread exited with 3')
    thread.stop()
  })

  it('answers a render that was waiting when its thread exited, from here', async () => {
    const { workerPath } = workerFile(`if (message.type === 'render') process.exit(1)`)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const thread = open(workerPath)
    const waiting = [thread.render([1]), thread.render([2])]
    expect(await Promise.all(waiting)).toEqual([[], []])
    thread.stop()
  })

  it('starts no thread once stopped, and stopping it is no failure to log', async () => {
    const { workerPath, log } = workerFile(`if (message.type === 'render') parentPort.postMessage({ id: message.id, texts: [] })`)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const thread = open(workerPath)
    await thread.render([1])
    thread.stop()
    expect(await thread.render([2])).toEqual([])
    // The stopped thread's exit is heard within a moment; it is no failure.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(lines(log)).toEqual(['start', 'render'])
    expect(logged).not.toHaveBeenCalled()
  })
})
