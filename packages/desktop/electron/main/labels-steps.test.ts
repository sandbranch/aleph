// A rename's catch-up, a holder a step (EA15b part 2e,
// docs/plans/ea15-the-budgets.md): its steps render and write nothing, and
// one save lands what they rendered a second after the first of them, at
// eight files ahead, at their end, or with any other save: a write's, a
// reload's of a file edited outside Aleph (F10), the quit's.
//
// A case fails on the app's own check of the saves (`divergence()`, `org-write-divergence.log`): the files the saves
// wrote against a full render of the folder, one serializer on both sides, so a change to what it writes, made alike
// on both, passes the check (test audit MD11). What the serializer writes is held by the cases that write an expected
// text: org's round trips (leaner-files, properties-outline, drawer-times) and org-sync's serialize-canonical,
// bare-link-lines, row-ids-and-times and emacs-roundtrip.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, splitWrittenMark, splitWrittenMarkBytes } from '@aleph/org'
import { writeFolderText } from './org-sync/test-support.js'
import { updateBlock } from './services/block-edits.js'
import { workspaceIndexDir, workspaceKey } from './workspace-index.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { createGit } from './history/git.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { holderLabels } from '../../test-support/org-text.js'
import { blobOfBytes } from './org-file-state.js'
import { LastWritten } from './workspace-folder.js'
import { GIT } from '../../test-support/session-waits.js'
import { present } from '@aleph/shared'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
/** A file a case makes large, read as 30 MiB (E107); null: every file at its recorded size. */
const tune = vi.hoisted(() => ({ big: null as string | null }))
// A holder a step, so a catch-up of a few dozen holders takes many steps.
vi.mock('./org-sync/org-writer.js', async importOriginal => {
  const real = await importOriginal<typeof import('./org-sync/org-writer.js')>()
  const { readOrgFileRecords } = await import('./org-file-state.js')
  return {
    ...real,
    OrgWriter: class extends real.OrgWriter {
      constructor(db: ConstructorParameters<typeof real.OrgWriter>[0], whole?: string | null, base?: (path: string) => string | null, held?: number) {
        const costs = { ...real.STEP_COSTS, maxHolders: 1, firstHolders: 1 }
        const big = tune.big
        super(db, whole, base, held, big === null ? { costs } : { costs, sizeOf: path => (path === big ? 30 * 1_048_576 : (readOrgFileRecords(db).get(path)?.size ?? 0)) })
      }
    },
  }
})

const NODE = 'cb000000-0000-4000-a000-000000000001'
const FIELD = 'cb000000-0000-4000-a000-000000000002'
const OTHER = 'cb000000-0000-4000-a000-000000000004'
const page = (m: number, n: number) => `cb000000-0000-4000-a${String(m).padStart(3, '0')}-${String(n).padStart(12, '0')}`
const drawer = (id: string, created: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`
const AT = '[2026-01-05 Mon 09:00]'
const MONTHS = 6
const PER = 12
/** The Library's months a case may hold: six, or nine in the case of eight files ahead. */
const FILES = Array.from({ length: 9 }, (_, m) => `library/2026-0${m + 1}.org`)

/** The node on Home, a row beside it, and `months` months of Library pages, `per` a month, each naming the node. */
function source(months = MONTHS, per = PER): string {
  const value = `:fase: [[id:${NODE}][Phase 1]]\n`
  let text = `* Root\n${drawer(ROOT_BLOCK_ID, AT)}** Home\n${drawer(HOME_BLOCK_ID, AT)}`
  text += `*** Phase 1\n${drawer(NODE, '[2025-12-01 Mon 09:00]')}*** Another row\n${drawer(OTHER, AT)}`
  text += `** Library\n${drawer(LIBRARY_BLOCK_ID, AT)}`
  // A day the month holds: past the 28th, the days again an hour later.
  const made = (m: number, n: number) => `[2026-0${String(m)}-${String((n % 28) + 1).padStart(2, '0')} Thu ${String(10 + Math.floor(n / 28))}:00]`
  for (let m = 1; m <= months; m++) for (let n = 0; n < per; n++) text += `*** Page ${m}.${n}\n${drawer(page(m, n), made(m, n), value)}`
  return text + `** Properties\n${drawer(PROPERTIES_BLOCK_ID, AT)}*** fase\n${drawer(FIELD, AT, ':TYPE: free\n')}`
}

let root: string
let session: WorkspaceSession | null = null
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-labels-steps-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), source())
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
})
afterEach(() => {
  session?.close()
  session = null
  tune.big = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})
const folder = () => join(root, 'workspace')
const app = () => join(root, 'app')
function start(): WorkspaceSession {
  const s = createWorkspaceSession(app(), 'build-1', undefined, undefined, undefined, GIT)
  s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
  session = s
  return s
}
async function settle(s: WorkspaceSession): Promise<void> {
  await vi.advanceTimersByTimeAsync(70_000)
  updateBlock(present(s.getCtx()), OTHER, 'Another row, typed', null)
  await vi.advanceTimersByTimeAsync(1_500)
}
const read = (path: string) => splitWrittenMark(readFileSync(join(folder(), path), 'utf8')).body
/** The labels the holders' lines give the node (docs/plans/fields-as-rows.md). */
const labelsIn = (text: string) => holderLabels(text, 'fase', NODE)
/** How many holders the folder's files show with the new name. */
const written = () =>
  FILES.filter(path => existsSync(join(folder(), path))).reduce((n, path) => n + labelsIn(read(path)).filter(l => l === 'Phase 1 — Local').length, 0)
const git = () => createGit(GIT, join(app(), 'workspaces', workspaceKey(folder()), HISTORY_REPO))
const settled = (s: WorkspaceSession) => present(present(s.getCtx()).history).settled()
const versions = () => git().runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '')
/** Each version that holds a file half caught up: a holder's label that is not its node's name in that version (`labels-catch-up.test.ts`). */
function halfVersions(): string[] {
  const g = git()
  const half: string[] = []
  for (const commit of versions()) {
    const paths = g.runSync(['ls-tree', '-r', '--name-only', commit]).split('\n').filter(p => p.endsWith('.org'))
    const texts = paths.map(path => g.runSync(['cat-file', 'blob', `${commit}:${path}`]))
    const name = texts.map(t => new RegExp(`^\\*+ (.*)\\n:PROPERTIES:\\n:ID: ${NODE}$`, 'mu').exec(t)?.[1]).find(n => n !== undefined)
    if (name === undefined) continue
    if (texts.some(t => labelsIn(t).some(label => label !== name))) half.push(commit)
  }
  return half
}
/** Each file of the last version whose blob is not the folder's file's: History took it from elsewhere than what the folder holds. */
const apartFromFolder = () =>
  git()
    .runSync(['ls-tree', '-r', 'main'])
    .split('\n')
    .filter(line => line.endsWith('.org'))
    .map(line => /^\d+ blob (?<blob>[0-9a-f]+)\t(?<path>.+)$/u.exec(line)?.groups ?? {})
    .filter(({ blob, path }) => path === undefined || blob !== blobOfBytes(splitWrittenMarkBytes(readFileSync(join(folder(), path))).body))
const behind = (s: WorkspaceSession) => present(s.getCtx()).db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get() as number
const divergence = () => existsSync(join(workspaceIndexDir(app(), folder()), 'org-write-divergence.log'))

describe("a rename's catch-up renders in steps, and one save lands them (EA15b part 2e)", () => {
  it('writes nothing for a second of steps, then every holder they rendered at once; the rest when the steps end', { timeout: 30_000 }, async () => {
    const s = start()
    await settled(s)
    await settle(s)
    await vi.advanceTimersByTimeAsync(40_000)
    await settled(s)
    const before = versions().length
    // What History reads of Aleph's copies whole, from here on.
    const readWhole = vi.spyOn(LastWritten.prototype, 'readAll')
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(written()).toBe(0)
    // Steps of one holder, 20 ms apart: none lands for a second.
    await vi.advanceTimersByTimeAsync(900)
    expect(written()).toBe(0)
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    const first = written()
    expect(first).toBeGreaterThan(40)
    expect(first).toBeLessThan(72)
    expect(behind(s)).toBe(1)
    // A row left now, with the files half caught up: its version waits for the catch-up's end.
    present(present(s.getCtx()).cutVersion)()
    await settled(s)
    expect(versions()).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(written()).toBe(72)
    expect(behind(s)).toBe(0)
    await settled(s)
    expect(versions()).toHaveLength(before + 1)
    expect(halfVersions()).toEqual([])
    // Its months landed from their parts: git read them where Aleph's copies lie, no heap whole, each the folder's file byte for byte (E107).
    expect(readWhole).not.toHaveBeenCalled()
    expect(apartFromFolder()).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('lands before the second once eight files are ahead', async () => {
    writeFolderText(folder(), source(9, 2))
    const s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    // Two holders a month, a holder a step: the eighth month's first holder is the fifteenth step, 300 ms in.
    await vi.advanceTimersByTimeAsync(280)
    expect(written()).toBe(0)
    await vi.advanceTimersByTimeAsync(60)
    expect(written()).toBe(15)
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(written()).toBe(18)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('a write between steps takes what they rendered with its own save', async () => {
    const s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(400)
    expect(written()).toBe(0)
    // A holder already rendered, typed in: its save writes it with the name, and every holder rendered so far.
    updateBlock(present(s.getCtx()), page(1, 0), 'Page 1.0, typed', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read('library/2026-01.org')).toContain('* Page 1.0, typed\n')
    const after = written()
    expect(after).toBeGreaterThan(10)
    expect(after).toBeLessThan(40)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(written()).toBe(72)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  // F10: a catch-up's save asks the folder first, as every other save does.
  it("a catch-up's save leaves an edit made outside Aleph moments before it in the file", async () => {
    const s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    // Twenty steps or so in: January's holders are rendered, and none is written.
    await vi.advanceTimersByTimeAsync(400)
    expect(written()).toBe(0)
    const january = join(folder(), 'library/2026-01.org')
    writeFileSync(january, readFileSync(january, 'utf8').replace('* Page 1.3\n', '* Page 1.3, edited in Emacs\n'))
    await vi.advanceTimersByTimeAsync(8_000)
    expect(read('library/2026-01.org')).toContain('* Page 1.3, edited in Emacs\n')
    const db = present(s.getCtx()).db
    expect(db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(page(1, 3))).toBe('Page 1.3, edited in Emacs')
    expect(written()).toBe(72)
    expect(behind(s)).toBe(0)
    expect(new Set(db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().all(NODE))).toEqual(new Set(['']))
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE content LIKE '%(conflict%'").pluck().get()).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('a quit with rows rendered and not written lands them, and the next launch writes the rest', { timeout: 30_000 }, async () => {
    let s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(400)
    expect(written()).toBe(0)
    await s.quit(0)
    session = null
    expect(written()).toBeGreaterThan(10)
    expect(divergence()).toBe(false)
    s = start()
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(written()).toBe(72)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })
})

/** The session's context, open. */
function ctxOf(s: WorkspaceSession): NonNullable<ReturnType<WorkspaceSession['getCtx']>> {
  const ctx = s.getCtx()
  if (ctx === null) throw new Error('the session holds no workspace')
  return ctx
}
const JANUARY = 'library/2026-01.org'
const FEBRUARY = 'library/2026-02.org'
/** The holders a file shows with the new name. */
const renamedIn = (path: string) => labelsIn(read(path)).filter(l => l === 'Phase 1 — Local').length
/** A file's identity on disk: a write changes it. */
const stamp = (path: string) => {
  const s = statSync(join(folder(), path))
  return [s.ino, s.size, s.mtimeMs].join(':')
}
/** A tick of `tick`: the time since it began, and for January and February the renamed holders and whether the file was written. */
interface Tick {
  ms: number
  jan: number
  feb: number
  janWritten: boolean
  febWritten: boolean
}

/**
 * Advance in 20 ms ticks up to `limit` ms, or until no node is behind,
 * recording January and February at each; `each` runs after a tick is
 * recorded.
 */
async function tick(s: WorkspaceSession, limit: number, each: (now: Tick, ticks: readonly Tick[]) => Promise<void> | void = () => {}): Promise<Tick[]> {
  const ticks: Tick[] = []
  let was = { jan: stamp(JANUARY), feb: stamp(FEBRUARY) }
  for (let ms = 20; ms <= limit; ms += 20) {
    await vi.advanceTimersByTimeAsync(20)
    const now = { jan: stamp(JANUARY), feb: stamp(FEBRUARY) }
    const t = { ms, jan: renamedIn(JANUARY), feb: renamedIn(FEBRUARY), janWritten: now.jan !== was.jan, febWritten: now.feb !== was.feb }
    was = now
    ticks.push(t)
    await each(t, ticks)
    if (session === null || behind(s) === 0) break
  }
  return ticks
}

/** January small and February large, 80 pages each; the session settled and the node renamed a second ago. */
async function renamedWithLargeFebruary(): Promise<{ s: WorkspaceSession; before: number }> {
  tune.big = FEBRUARY
  // The six months `beforeEach` wrote go: these two months alone.
  rmSync(folder(), { recursive: true, force: true })
  mkdirSync(folder(), { recursive: true })
  writeFolderText(folder(), source(2, 80))
  const s = start()
  await settled(s)
  await settle(s)
  await vi.advanceTimersByTimeAsync(40_000)
  await settled(s)
  const before = versions().length
  updateBlock(ctxOf(s), NODE, 'Phase 1 — Local', null)
  await vi.advanceTimersByTimeAsync(1_000)
  return { s, before }
}

/** When January's holders all show the new name: its last write. */
const januaryDone = (ticks: readonly Tick[]) => ticks.find(t => t.jan === 80)?.ms ?? null

describe("a large month in a rename's catch-up lands at the end of its steps (E107, the user's answer of 2026-12-02)", () => {
  it('a large month waits past the second and lands once at the end of its steps; the small month before it lands first', { timeout: 60_000 }, async () => {
    const { s, before } = await renamedWithLargeFebruary()
    const ticks = await tick(s, 10_000)
    const febWrites = ticks.filter(t => t.febWritten)
    expect(febWrites).toHaveLength(1)
    const febAt = febWrites[0]?.ms ?? 0
    expect(ticks.find(t => t.ms === febAt - 20)?.feb ?? 0).toBe(0)
    expect(febWrites[0]?.feb).toBe(80)
    const janLast = Math.max(...ticks.filter(t => t.janWritten).map(t => t.ms))
    expect(febAt - janLast).toBeGreaterThanOrEqual(1_000)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    await settled(s)
    expect(versions()).toHaveLength(before + 1)
    expect(halfVersions()).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('a word typed on Home during a large month\'s steps is saved, and the month waits for its end', { timeout: 60_000 }, async () => {
    const { s } = await renamedWithLargeFebruary()
    /** When the word was typed, and the first tick at which Home holds it. */
    const seen = { typedAt: null as number | null, savedAt: null as number | null }
    const ticks = await tick(s, 10_000, (now, all) => {
      const done = januaryDone(all)
      if (seen.typedAt === null && done !== null && now.ms >= done + 300) {
        seen.typedAt = now.ms
        updateBlock(ctxOf(s), OTHER, 'Another row, typed again', null)
      }
      if (seen.savedAt === null && read('home.org').includes('Another row, typed again')) seen.savedAt = now.ms
    })
    expect(seen.typedAt).not.toBeNull()
    const febWrites = ticks.filter(t => t.febWritten)
    expect(febWrites).toHaveLength(1)
    const febAt = febWrites[0]?.ms ?? 0
    expect(ticks.find(t => t.ms === febAt - 20)?.feb ?? 0).toBe(0)
    expect(febWrites[0]?.feb).toBe(80)
    expect(seen.savedAt).not.toBeNull()
    expect(seen.savedAt ?? Infinity).toBeLessThan(febAt)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it("a quit during a large month's steps lands what they rendered, and the next launch writes the rest", { timeout: 60_000 }, async () => {
    let { s } = await renamedWithLargeFebruary()
    let quit = false
    await tick(s, 10_000, async (now, all) => {
      const done = januaryDone(all)
      if (quit || done === null || now.ms < done + 300) return
      quit = true
      await s.quit(0)
      session = null
    })
    expect(quit).toBe(true)
    expect(renamedIn(JANUARY)).toBe(80)
    expect(renamedIn(FEBRUARY)).toBeGreaterThanOrEqual(1)
    expect(renamedIn(FEBRUARY)).toBeLessThanOrEqual(79)
    s = start()
    expect(behind(s)).toBe(1)
    await tick(s, 10_000)
    expect(renamedIn(FEBRUARY)).toBe(80)
    expect(behind(s)).toBe(0)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })
})
