// Which computer writes the files (EA13b, docs/plans/ea13-devices-in-sync.md,
// §6): the rule every computer decides by, and two computers' roles over one
// folder handing it over as you move between them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentFolder } from './folder.js'
import { ROLE_STALE_MS, ROLE_WAIT_MS, WriterRole, decideRole, lineageStands, listDevices, type RoleHooks, type RoleState, type Tenure } from './role.js'
import { workspaceLineage, type Lineage } from './lineage.js'
import { present } from '@aleph/shared'

const T = Date.UTC(2026, 10, 5, 12)
const OLD: Lineage = { seed: '11', at: T - 3_600_000 }
const NEW: Lineage = { seed: '22', at: T - 60_000 }

const tenure = (since: number, more: Partial<Tenure> = {}): Tenure => ({ since, yielded: null, files: {}, trash: null, heard: {}, ...more })
const state = (more: Partial<RoleState> = {}): RoleState => ({ kind: 'desktop', seen: T, used: 0, writes: null, ...more })

describe('decideRole', () => {
  it('takes the role alone, with nothing to check', () => {
    expect(decideRole('a', state(), new Map(), T)).toEqual({ do: 'take', from: null })
  })

  it('keeps it while no fresh computer was used later, an open with no gesture included', () => {
    const mine = state({ used: T - 5000, writes: tenure(T - 60_000) })
    expect(decideRole('b', mine, new Map([['a', state({ used: T - 9000 })]]), T)).toEqual({ do: 'write' })
    const idle = state({ writes: tenure(T - 60_000) })
    expect(decideRole('b', idle, new Map([['a', state()]]), T)).toEqual({ do: 'write' })
    expect(decideRole('a', state(), new Map([['b', idle]]), T)).toEqual({ do: 'none' })
  })

  it('yields to a computer used later, which waits for it, then takes it from it', () => {
    const holder = state({ used: T - 9000, writes: tenure(T - 60_000) })
    const other = state({ used: T - 1000 })
    expect(decideRole('a', holder, new Map([['b', other]]), T)).toEqual({ do: 'yield', to: 'b' })
    expect(decideRole('b', other, new Map([['a', holder]]), T)).toEqual({ do: 'wait', on: 'a' })
    const yielded = { ...holder, writes: { ...present(holder.writes), yielded: T } }
    expect(decideRole('b', other, new Map([['a', yielded]]), T)).toEqual({ do: 'take', from: 'a' })
    expect(decideRole('a', yielded, new Map([['b', other]]), T)).toEqual({ do: 'none' })
  })

  it('takes it from a writer gone quiet, which drops it when it wakes', () => {
    const asleep = state({ seen: T - ROLE_STALE_MS, used: T - 9000, writes: tenure(T - 600_000) })
    const other = state({ used: T - 300_000 })
    expect(decideRole('b', other, new Map([['a', asleep]]), T)).toEqual({ do: 'take', from: 'a' })
    // Waking before the other took it: it slept past what it held all the same.
    expect(decideRole('a', asleep, new Map([['b', other]]), T)).toEqual({ do: 'drop' })
  })

  it('leaves the role to the later of two that took it at once', () => {
    const a = state({ writes: tenure(T - 2000) })
    const b = state({ writes: tenure(T - 1000) })
    expect(decideRole('a', a, new Map([['b', b]]), T)).toEqual({ do: 'drop' })
    expect(decideRole('b', b, new Map([['a', a]]), T)).toEqual({ do: 'write' })
  })

  it('counts no phone, nor a computer that closed', () => {
    const phone = state({ kind: 'phone', used: T })
    const closed = state({ seen: 0, used: T, writes: tenure(T - 5000, { yielded: T - 1000 }) })
    const mine = state({ used: T - 9000, writes: tenure(T - 60_000) })
    expect(
      decideRole(
        'a',
        mine,
        new Map([
          ['p', phone],
          ['c', closed],
        ]),
        T,
      ),
    ).toEqual({ do: 'write' })
    expect(decideRole('a', state(), new Map([['c', closed]]), T)).toEqual({ do: 'take', from: 'c' })
  })

  it('checks nothing when the last tenure was its own', () => {
    const mine = state({ writes: tenure(T - 5000, { yielded: T - 1000 }) })
    const other = state({ writes: tenure(T - 60_000, { yielded: T - 30_000 }) })
    expect(decideRole('a', mine, new Map([['b', other]]), T)).toEqual({ do: 'take', from: null })
  })

  it('reads one order for two used at the same moment: the smaller id', () => {
    expect(decideRole('a', state({ used: T }), new Map([['b', state({ used: T })]]), T)).toEqual({ do: 'take', from: null })
    expect(decideRole('b', state({ used: T }), new Map([['a', state({ used: T })]]), T)).toEqual({ do: 'none' })
  })

  describe("a document apart from the workspace's (#1378)", () => {
    it("a computer whose document is newer than another's in the folder never takes the role, past ROLE_WAIT_MS too", () => {
      const writer = state({ used: T - 9000, writes: tenure(T - 600_000, { yielded: T - 300_000 }), lineage: OLD })
      const apart = state({ used: T - 1000, lineage: NEW })
      expect(decideRole('b', apart, new Map([['a', writer]]), T, OLD)).toEqual({ do: 'none' })
      // The writer long gone quiet: still none.
      const gone = { ...writer, seen: T - 10 * ROLE_WAIT_MS }
      expect(decideRole('b', apart, new Map([['a', gone]]), T + 10 * ROLE_WAIT_MS, OLD)).toEqual({ do: 'none' })
      // Alone with the older lineage's base.
      expect(decideRole('b', apart, new Map(), T, OLD)).toEqual({ do: 'none' })
    })

    it('a writer that finds its own document apart drops the role', () => {
      const holder = state({ used: T - 1000, writes: tenure(T - 60_000), lineage: NEW })
      expect(decideRole('b', holder, new Map([['a', state({ lineage: OLD })]]), T, OLD)).toEqual({ do: 'drop' })
    })

    it('the writer keeps the role from a computer used later whose document is apart', () => {
      const writer = state({ used: T - 9000, writes: tenure(T - 600_000), lineage: OLD })
      const apart = state({ used: T - 1000, lineage: NEW })
      expect(decideRole('a', writer, new Map([['b', apart]]), T, OLD)).toEqual({ do: 'write' })
      // And a computer of the workspace's lineage that isn't due it reads the apart one as no claim.
      const idle = state({ used: T - 9000, lineage: OLD })
      expect(decideRole('c', idle, new Map([['b', apart]]), T, OLD)).toEqual({ do: 'take', from: null })
    })

    it('two computers on one lineage pass the role as before', () => {
      const holder = state({ used: T - 9000, writes: tenure(T - 60_000), lineage: OLD })
      const other = state({ used: T - 1000, lineage: OLD })
      expect(decideRole('a', holder, new Map([['b', other]]), T, OLD)).toEqual({ do: 'yield', to: 'b' })
      expect(decideRole('b', other, new Map([['a', holder]]), T, OLD)).toEqual({ do: 'wait', on: 'a' })
    })

    describe("the workspace's lineage (#1435)", () => {
      it("is the whole base's, else the oldest that stands", () => {
        expect(workspaceLineage(NEW, [OLD])).toEqual(NEW)
        expect(workspaceLineage(null, [NEW, OLD])).toEqual(OLD)
        expect(workspaceLineage(null, [null])).toBeNull()
      })

      it('stands for a computer that runs, or whose file names a base; never for a phone', () => {
        expect(lineageStands({ name: 'a', kind: 'desktop', seen: T - ROLE_STALE_MS + 1000 }, T)).toBe(true)
        expect(lineageStands({ name: 'a', kind: 'desktop', seen: 0 }, T)).toBe(false)
        expect(lineageStands({ name: 'a', kind: 'desktop', seen: T - ROLE_STALE_MS }, T)).toBe(false)
        expect(lineageStands({ name: 'a', kind: 'desktop', seen: 0, base: 'v1' }, T)).toBe(true)
        expect(lineageStands({ name: 'p', kind: 'phone', seen: T, base: 'v1' }, T)).toBe(false)
      })
    })
  })
})

describe('two computers over one folder', () => {
  let root: string
  let clock: { now: number }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-role-'))
    // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
    mkdirSync(join(root, 'folder'))
    writeFileSync(join(root, 'folder', 'home.org'), '')
    clock = { now: T }
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  interface Computer {
    role: WriterRole
    log: string[]
    /** What `ready` says: the files and logs are here, or the folder's History is still being read; each tenure it was asked about; the base its document holds. */
    here: { ready: boolean | 'reading'; asked: Tenure[]; base: string | null }
    /** The phases its hand-over answers, one a tick, then `done` (E103). */
    phases: Array<'writing' | 'versions' | 'done'>
  }

  function computer(
    id: string,
    opts: { lineage?: Lineage | null; base?: string | null; baseLineage?: Lineage | null; heard?: Tenure['heard'] } = {},
  ): Computer {
    const log: string[] = []
    const here: Computer['here'] = { ready: true, asked: [], base: opts.base ?? null }
    const lineage = opts.lineage ?? null
    const base = here.base
    const phases: Computer['phases'] = []
    const hooks: RoleHooks = {
      flush: () => log.push('flush'),
      handOver: () => {
        const at = phases.shift() ?? 'done'
        log.push(`hand over: ${at}`)
        return at
      },
      kept: () => log.push('kept'),
      ready: (t) => {
        here.asked.push(t)
        return here.ready
      },
      took: (from) => log.push(`took ${from === null ? 'nothing' : Object.keys(from.files).join(',') || 'none'}`),
      left: () => log.push('left'),
      heard: () => opts.heard ?? {},
      held: () => null,
      lineage: () => lineage,
      baseLineage: () => opts.baseLineage ?? null,
      base: () => here.base,
      rejoined: () => ({ rejoined: null }),
    }
    // Its device file, as its document's open writes it.
    const folder = new DocumentFolder(join(root, 'folder'), id)
    folder.writeDevice({
      name: id,
      kind: 'desktop',
      ...(lineage === null ? {} : { seed: lineage.seed, seededAt: lineage.at }),
      ...(base === null ? {} : { base }),
    })
    return { role: new WriterRole(folder, id, hooks, () => clock.now), log, here, phases }
  }

  /** Time passes in polls of 5 s, each awake computer ticking at each. */
  const pass = (ms: number, ...awake: Computer[]) => {
    for (let t = 0; t < ms; t += 5000) {
      clock.now += Math.min(5000, ms - t)
      for (const c of awake) c.role.tick()
    }
  }

  it('passes the role at a gesture, once the writer has yielded and named its files', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    expect(a.role.writing).toBe(true)
    expect(b.role.writing).toBe(false)
    a.role.wrote(new Map([['calendar/2026-11.org', 'blob-1']]))
    // You turn to the other computer.
    pass(5000, a, b)
    b.role.gesture()
    b.role.tick()
    expect(b.role.writing).toBe(false)
    a.role.tick()
    expect(a.role.writing).toBe(false)
    expect(a.log).toEqual(['took nothing', 'hand over: done', 'left'])
    // What the writer named is in the folder, and the index has taken its log.
    b.role.tick()
    expect(b.role.writing).toBe(true)
    expect(b.log).toEqual(['took calendar/2026-11.org'])
    expect(b.role.named('calendar/2026-11.org', 'blob-1')).toBe(true)
    // And back: the first computer, used again, takes it once the second yields.
    pass(5000, a, b)
    a.role.gesture()
    pass(10_000, a, b)
    expect(a.role.writing).toBe(true)
    expect(b.role.writing).toBe(false)
  })

  it('names in its file how far its log holds what it wrote apart, at each write of it (#1952)', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    a.role.wrote(new Map([['calendar/2026-11.org', 'blob-1']]))
    pass(60_000, a, b)
    expect(new DocumentFolder(join(root, 'folder'), 'b').readDevice('a')?.rejoined).toBeNull()
  })

  it('knows the trash file a writer named: its own, and the other computer’s once it has the role', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    a.role.wrote(new Map(), 'trash-1')
    expect(a.role.namedTrash('trash-1')).toBe(true)
    expect(a.role.namedTrash('trash-2')).toBe(false)
    // The role passes to the second computer, whose own tenure has named no trash.
    pass(5000, a, b)
    b.role.gesture()
    b.role.tick()
    a.role.tick()
    b.role.tick()
    expect(b.role.writing).toBe(true)
    expect(b.role.namedTrash('trash-1')).toBe(true)
    expect(b.role.namedTrash('trash-2')).toBe(false)
  })

  // The hand-over in phases (E103, docs/plans/e103-role-handover.md): the
  // writer's last writes, then History's versions with the files sealed, then
  // the role passes.
  it('hands over in phases: writes while its last writes land, writes nothing while History’s versions go, and yields once they are named', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    pass(5000, a, b)
    a.phases.push('writing', 'writing', 'versions', 'versions')
    b.role.gesture()
    a.role.tick()
    expect([a.role.writing, a.role.holding, a.role.handingOver]).toEqual([true, true, true])
    b.role.tick()
    expect(b.role.writing).toBe(false)
    a.role.tick()
    expect(a.role.writing).toBe(true)
    // Its last writes landed: the files are sealed while History's versions go, and it still holds the role.
    a.role.tick()
    expect([a.role.writing, a.role.holding, a.role.handingOver]).toEqual([false, true, true])
    const here = new DocumentFolder(join(root, 'folder'), 'a')
    expect(present(listDevices(a.role, here, 'a', clock.now)[0]).writes).toBe(true)
    b.role.tick()
    expect(b.role.writing).toBe(false)
    a.role.tick()
    expect(a.role.holding).toBe(true)
    // The versions are named: it yields.
    a.role.tick()
    expect([a.role.writing, a.role.holding, a.role.handingOver]).toEqual([false, false, false])
    expect(a.log).toEqual(['took nothing', 'hand over: writing', 'hand over: writing', 'hand over: versions', 'hand over: versions', 'hand over: done', 'left'])
    b.role.tick()
    expect(b.role.writing).toBe(true)
  })

  it('writes its file only at a beat while a hand-over waits', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    pass(5000, a, b)
    a.phases.push(...Array<'versions'>(40).fill('versions'))
    b.role.gesture()
    const writes = vi.spyOn(DocumentFolder.prototype, 'writeDevice')
    try {
      // Twenty ticks a second apart, as the folder's watch calls them, then a minute of polls.
      for (let n = 0; n < 20; n++) {
        clock.now += 1000
        a.role.tick()
      }
      expect(writes.mock.contexts.filter((f) => (f as DocumentFolder).device === 'a').length).toBeLessThanOrEqual(1)
      writes.mockClear()
      pass(60_000, a)
      expect(a.role.holding).toBe(true)
      expect(writes.mock.contexts.filter((f) => (f as DocumentFolder).device === 'a').length).toBeLessThanOrEqual(2)
    } finally {
      writes.mockRestore()
    }
  })

  it('a gesture during the hand-over keeps the role, and it writes again', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    pass(5000, a, b)
    a.phases.push('versions', 'versions')
    b.role.gesture()
    a.role.tick()
    expect(a.role.writing).toBe(false)
    // You turn back to the first before its versions are named.
    clock.now += 1000
    a.role.gesture()
    a.role.tick()
    expect([a.role.writing, a.role.holding, a.role.handingOver]).toEqual([true, true, false])
    expect(a.log).toEqual(['took nothing', 'hand over: versions', 'kept'])
    b.role.tick()
    expect(b.role.writing).toBe(false)
    pass(10_000, a, b)
    expect(a.role.writing).toBe(true)
    expect(b.role.writing).toBe(false)
  })

  it('a History hand-over past the wait passes the role with what it named', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    pass(5000, a, b)
    a.phases.push(...Array<'versions'>(40).fill('versions'))
    b.role.gesture()
    pass(ROLE_WAIT_MS - 5000, a, b)
    expect(a.role.holding).toBe(true)
    expect(b.role.writing).toBe(false)
    pass(10_000, a, b)
    expect(a.role.holding).toBe(false)
    expect(a.log.at(-1)).toBe('left')
    expect(b.role.writing).toBe(true)
  })

  it('the taker waits while History reads the copy in, past the wait, and takes once it holds the version', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.role.tick()
    pass(5000, a, b)
    b.here.ready = 'reading'
    b.role.gesture()
    pass(ROLE_WAIT_MS + 30_000, a, b)
    expect(a.role.holding).toBe(false)
    expect(b.role.writing).toBe(false)
    b.here.ready = true
    b.role.tick()
    expect(b.role.writing).toBe(true)
  })

  it('waits for what the writer named, and takes the role anyway after the wait', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    b.here.ready = false
    pass(5000, a, b)
    b.role.gesture()
    pass(ROLE_WAIT_MS - 5000, a, b)
    expect(a.role.writing).toBe(false)
    expect(b.role.writing).toBe(false)
    pass(10_000, a, b)
    expect(b.role.writing).toBe(true)
  })

  it('takes the role from a writer that went quiet, which drops it when it wakes', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    pass(5000, a, b)
    b.role.gesture()
    // The writer sleeps: it says nothing for two minutes.
    pass(ROLE_STALE_MS, b)
    expect(b.role.writing).toBe(true)
    // Or it was cut off, and wrote a file the other never saw.
    a.role.wrote(new Map([['calendar/2026-11.org', 'blob-cut-off']]))
    a.role.tick()
    expect(a.role.writing).toBe(false)
    expect(a.log.at(-1)).toBe('left')
    // It keeps that file named, and the writer reads its tenure as one beside its own.
    expect(b.role.alongside().map((t) => t.files)).toEqual([{ 'calendar/2026-11.org': 'blob-cut-off' }])
    expect(b.role.namedBy('blob-cut-off')).toMatchObject({ own: false })
  })

  it('gives the role up at its close, to the computer left open', () => {
    const a = computer('a')
    const b = computer('b')
    a.role.tick()
    a.role.gesture()
    pass(5000, a, b)
    expect(b.role.writing).toBe(false)
    a.role.close()
    expect(a.log.at(-1)).toBe('flush')
    b.role.tick()
    expect(b.role.writing).toBe(true)
  })

  it('leaves the role to the later of two that met for the first time each holding it', () => {
    const a = computer('a')
    a.role.tick()
    // The other's first open, before this one said it runs: it finds no writer.
    const b = computer('b')
    pass(1000, b)
    expect(a.role.writing).toBe(true)
    expect(b.role.writing).toBe(true)
    pass(5000, a, b)
    expect(a.role.writing).toBe(false)
    expect(b.role.writing).toBe(true)
  })

  it('beats while open beside another, and writes its file no more often than that when nothing changes', () => {
    const a = computer('a')
    computer('b')
    a.role.tick()
    const folder = new DocumentFolder(join(root, 'folder'), 'b')
    const seen = () => present(folder.readDevice('a')).seen
    const first = seen()
    pass(25_000, a)
    expect(seen()).toBe(first)
    pass(5000, a)
    expect(seen()).toBe(clock.now)
  })

  it('writes nothing into its file while alone in the folder, and all it holds once another comes', () => {
    const a = computer('a')
    const folder = new DocumentFolder(join(root, 'folder'), 'b')
    a.role.tick()
    a.role.wrote(new Map([['home.org', 'blob-1']]))
    pass(60_000, a)
    expect(folder.readDevice('a')).toEqual({ name: 'a', kind: 'desktop' })
    computer('b')
    pass(5000, a)
    expect(folder.readDevice('a')?.writes?.files).toEqual({ 'home.org': 'blob-1' })
  })

  it('takes the role at once beside the file of a computer that closed before its first base, its logs of another lineage left out (#1435)', () => {
    const d1 = computer('d1', { lineage: OLD, base: null, heard: { d1: ['2026-11/05', 10] } })
    d1.role.tick()
    d1.role.wrote(new Map([['home.org', 'blob-1']]))
    d1.role.close()
    const d2 = computer('d2', { lineage: NEW, base: null })
    d2.role.tick()
    expect(d2.role.apart).toBe(false)
    expect(d2.role.writing).toBe(true)
    expect(d2.here.asked.at(-1)?.heard).toEqual({})
  })

  it('a computer back with a lineage no base holds, beside a whole base of another, is apart (#1435)', () => {
    const d1 = computer('d1', { lineage: OLD, base: null, baseLineage: NEW })
    d1.role.tick()
    expect(d1.role.apart).toBe(true)
    expect(d1.role.writing).toBe(false)
  })

  it('beside a running computer still seeding an older lineage, still apart (#1390)', () => {
    const d1 = computer('d1', { lineage: OLD, base: null })
    d1.role.tick()
    const d2 = computer('d2', { lineage: NEW, base: null })
    d2.role.tick()
    d1.role.tick()
    d2.role.tick()
    expect(d2.role.apart).toBe(true)
    expect(d2.role.writing).toBe(false)
  })

  it('beside a closed computer whose file names a base still away, still apart', () => {
    const d1 = computer('d1', { lineage: OLD, base: 'v1' })
    d1.role.tick()
    d1.role.close()
    const d2 = computer('d2', { lineage: NEW, base: null, baseLineage: null })
    d2.role.tick()
    expect(d2.role.apart).toBe(true)
    expect(d2.role.writing).toBe(false)
  })

  it('a computer whose document holds no base says it runs at each beat while alone, and that it closed (#1435)', () => {
    const a = computer('a', { lineage: OLD, base: null })
    const folder = new DocumentFolder(join(root, 'folder'), 'b')
    a.role.tick()
    expect(folder.readDevice('a')?.seen).toBe(clock.now)
    pass(30_000, a)
    expect(folder.readDevice('a')?.seen).toBe(clock.now)
    a.role.close()
    expect(folder.readDevice('a')?.seen).toBe(0)
  })

  it('a computer that wrote its file alone stops beating once its document holds a base, and at its close says so: its tenure ended (#1435)', () => {
    const a = computer('a', { lineage: OLD, base: null })
    const folder = new DocumentFolder(join(root, 'folder'), 'b')
    a.role.tick()
    expect(a.role.writing).toBe(true)
    const first = folder.readDevice('a')?.seen
    // Its document's base, written after its first tick: a quiet beat writes nothing more (nothing for nothing).
    a.here.base = 'v1'
    pass(30_000, a)
    expect(folder.readDevice('a')?.seen).toBe(first)
    a.role.close()
    expect(folder.readDevice('a')).toMatchObject({ seen: 0, base: 'v1' })
    expect(folder.readDevice('a')?.writes?.yielded).toBe(clock.now)
  })
})

describe('the devices Settings › Workspace lists (EA13c)', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-devices-list-'))
    mkdirSync(join(root, 'folder'))
    writeFileSync(join(root, 'folder', 'home.org'), '')
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('lists this computer first, then the others by when they were last heard from, marking the one that writes the files', () => {
    const at = (device: string) => new DocumentFolder(join(root, 'folder'), device)
    const here = at('here')
    here.writeDevice({ name: 'Maya’s MacBook Air', kind: 'desktop' })
    // Open and writing, a beat ago.
    at('imac').writeDevice({ name: 'Maya’s iMac', kind: 'desktop', seen: T - 20_000, used: T - 60_000, writes: tenure(T - 600_000) })
    // Closed: its file's time says when.
    at('laptop').writeDevice({
      name: 'The other laptop',
      kind: 'desktop',
      seen: 0,
      used: T - 3_600_000,
      writes: tenure(T - 7_200_000, { yielded: T - 3_600_000 }),
    })
    utimesSync(join(root, 'folder', '.aleph', 'devices', 'laptop', 'device.json'), new Date(T - 3_600_000), new Date(T - 3_600_000))
    // Asleep past two minutes, still holding a tenure: it writes nothing now.
    at('sleeper').writeDevice({ name: 'Asleep', kind: 'desktop', seen: T - ROLE_STALE_MS - 1, used: 0, writes: tenure(T - 900_000) })
    const role = new WriterRole(
      here,
      'Maya’s MacBook Air',
      {
        flush: () => {},
        handOver: () => 'done',
        kept: () => {},
        ready: () => true,
        took: () => {},
        left: () => {},
        heard: () => ({}),
        held: () => null,
        lineage: () => null,
        baseLineage: () => null,
        base: () => null,
        rejoined: () => ({}),
      },
      () => T,
    )
    const list = listDevices(role, here, 'Maya’s MacBook Air', T)
    expect(list.map((d) => [d.name, d.self, d.open, d.writes, d.heardAt])).toEqual([
      ['Maya’s MacBook Air', true, true, false, T],
      ['Maya’s iMac', false, true, true, T - 20_000],
      ['Asleep', false, false, false, T - ROLE_STALE_MS - 1],
      ['The other laptop', false, false, false, T - 3_600_000],
    ])
  })

  it('knows the trash file another computer named, by its hash (MC9)', () => {
    const at = (device: string) => new DocumentFolder(join(root, 'folder'), device)
    const here = at('here')
    here.writeDevice({ name: 'This computer', kind: 'desktop' })
    at('imac').writeDevice({ name: 'The iMac', kind: 'desktop', seen: T - 20_000, used: T - 60_000, writes: tenure(T - 600_000, { trash: 'hash-imac' }) })
    const role = new WriterRole(
      here,
      'This computer',
      {
        flush: () => {},
        handOver: () => 'done',
        kept: () => {},
        ready: () => true,
        took: () => {},
        left: () => {},
        heard: () => ({}),
        held: () => null,
        lineage: () => null,
        baseLineage: () => null,
        base: () => null,
        rejoined: () => ({}),
      },
      () => T,
    )
    // Its file is read when the role looks for another writer.
    expect(role.anotherWrites()).toBe(true)
    expect(role.namedTrash('hash-imac')).toBe(true)
    expect(role.namedTrash('hash-other')).toBe(false)
  })
})
