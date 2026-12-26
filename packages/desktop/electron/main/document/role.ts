// Which computer writes the org files (EA13b, docs/plans/ea13-devices-in-sync.md,
// §6, question 3): the one in use. Each computer's `device.json` in the folder
// says when it last ran (`seen`), when you last made a write in its window
// (`used`), and its time as the writer (`writes`): the files it wrote or took
// in, and how far its index had taken each device's log. Every computer
// decides alike from them (`decideRole`).
//
// The writer keeps the role while no fresh computer was used after it, and
// yields to one that was. The computer used last takes it once no fresh one
// holds it, after checking that the folder holds what the last writer named
// and its index has taken what that writer's had; after ROLE_WAIT_MS it
// takes it anyway. A writer that finds another took the role (it slept, or
// two opened at once) drops it. The others write nothing shared: their saves
// go into their logs, which the writer takes.
//
// A writer yields in phases, a tick each at least (E103,
// docs/plans/e103-role-handover.md): its own last writes land through the
// saves and the catch-up it runs every day (`writing`); then its files are
// sealed, the tenure still open so the other keeps waiting, while History's
// versions go into the folder's copy in a child process (`versions`); then
// the role passes. A gesture on it meanwhile calls the hand-over off.
//
// A computer whose document is apart (backlog #1378, #1435, `lineage.ts`: its
// lineage is not the workspace's) never takes the role, however long it waits,
// and a writer that finds itself apart drops it: writing the files from its
// index would take the others' edits out of them. The writer never yields to
// such a computer. It takes the role once it has joined the workspace's
// document again (`rejoin.ts`).

import type { WorkspaceDevice } from '@aleph/shared'
import type { DeviceFile, DocumentFolder, Rejoined } from './folder.js'
import { lineageOf, workspaceLineage, type Lineage } from './lineage.js'
import { present, now as clockNow } from '@aleph/shared'

/** A running computer says so this often. */
const ROLE_BEAT_MS = 30_000

/** A computer silent this long is asleep, quit or offline: it holds nothing. */
export const ROLE_STALE_MS = 120_000

/** Whether a desktop runs: it said so within ROLE_STALE_MS. */
const deviceRuns = (s: { kind: DeviceFile['kind']; seen?: number }, now: number): boolean =>
  s.kind === 'desktop' && (s.seen ?? 0) > 0 && now - (s.seen ?? 0) < ROLE_STALE_MS

/**
 * Whether a device's lineage counts toward the workspace's (#1435): a computer's whose file names a base, or one that
 * runs. A lineage no base holds, of a computer that closed, crashed or lost its app data before its first base, can be
 * joined by nobody, and counts for nothing.
 */
export function lineageStands(f: DeviceFile, now: number): boolean {
  return f.kind === 'desktop' && (f.base !== undefined || deviceRuns(f, now))
}

/** The longest a computer due the role waits for what the last writer named. */
export const ROLE_WAIT_MS = 120_000

/** A computer's time as the writer, as its `device.json` says. */
export interface Tenure {
  since: number
  /** When it gave the role up, to a computer used later or at its close; null while it writes. */
  yielded: number | null
  /** Each org file it wrote or took in, by its path in the folder: its blob, null for one it removed. */
  files: Record<string, string | null>
  /** The trash file's hash as it last wrote or took it in; null for none. */
  trash: string | null
  /** Each of `.aleph/`'s JSON copies it wrote or took in (EA13c, §9), by its name: its hash. */
  copies?: Record<string, string>
  /** The version of History its last bundle in the folder holds (EA13c, §10): the next writer holds it before it takes the role. */
  history?: string
  /** How far its index had taken each device's log, its own included: the day and the end of its last whole record. */
  heard: Record<string, [day: string, end: number]>
  /** Files its saves wrote from an index that held a base (EA13d, question 10): a computer new to the workspace that finds both reads only what the logs changed past it. */
  held?: Held
}

/** Files a save wrote, by their signature (`filesSignature`), and the base whose every update the index that wrote them held. */
export interface Held {
  files: string
  base: string
}

/** A computer's part in the role. */
export interface RoleState {
  kind: DeviceFile['kind']
  /** When it last said it runs; 0 once it closed. */
  seen: number
  /** When you last made a write in its window; 0 for never. */
  used: number
  writes: Tenure | null
  /** The lineage of its document, as its file names it (#1378); none for a phone or a file that names none. */
  lineage?: Lineage | null
}

/** What a computer does next about the role. */
export type RoleStep =
  /** It holds the role and keeps it. */
  | { do: 'write' }
  /** It holds the role, and `to` was used later: its saves written, it gives it up. */
  | { do: 'yield'; to: string }
  /** Another took the role while it held it: it stops at once. */
  | { do: 'drop' }
  /** It takes the role, once what `from`'s tenure named is here; `from` null with none to check. */
  | { do: 'take'; from: string | null }
  /** It is due the role, and `on` still holds it. */
  | { do: 'wait'; on: string }
  /** Another computer is due the role. */
  | { do: 'none' }

const holds = (s: RoleState): s is RoleState & { writes: Tenure } => s.writes !== null && s.writes.yielded === null

/**
 * Whether `a` (with id `ai`) is due the role before `b`: used later, or as
 * late and holding it, or as late with the smaller id, so every computer
 * reads one order and an open with no gesture moves nothing.
 */
const dueBefore = (a: RoleState, ai: string, b: RoleState, bi: string): boolean => a.used > b.used || (a.used === b.used && !holds(b) && (holds(a) || ai < bi))

/** Whether `a` took the role after `b`, by the same order. */
const tookAfter = (a: Tenure, ai: string, b: Tenure, bi: string): boolean => a.since > b.since || (a.since === b.since && ai < bi)

/**
 * What `me` does about the role, from its own state and the others' as their
 * files say. `mine.seen` is when it last said it runs, before this step: a
 * computer that slept past ROLE_STALE_MS has lost what it held. `workspace`
 * is the workspace's lineage (`workspaceLineage`, #1378, #1435): a computer
 * whose document is of another is apart, takes no role and is yielded to by
 * none.
 */
export function decideRole(me: string, mine: RoleState, others: ReadonlyMap<string, RoleState>, now: number, workspace: Lineage | null = null): RoleStep {
  const fresh = (s: RoleState) => deviceRuns(s, now)
  const apart = (s: RoleState) => s.lineage != null && workspace !== null && s.lineage.seed !== workspace.seed
  if (holds(mine)) {
    if (apart(mine)) return { do: 'drop' }
    if (now - mine.seen >= ROLE_STALE_MS && others.size > 0) return { do: 'drop' }
    for (const [id, o] of others) if (holds(o) && tookAfter(o.writes, id, mine.writes, me)) return { do: 'drop' }
    for (const [id, o] of others) if (fresh(o) && dueBefore(o, id, mine, me) && !apart(o)) return { do: 'yield', to: id }
    return { do: 'write' }
  }
  if (apart(mine)) return { do: 'none' }
  for (const [id, o] of others) if (fresh(o) && dueBefore(o, id, mine, me) && !apart(o)) return { do: 'none' }
  // The one that holds it, the last to have taken it; else the last that held it.
  let holder: string | null = null
  let last: string | null = null
  for (const [id, o] of others) {
    if (o.writes === null) continue
    if (holds(o)) {
      if (holder === null || tookAfter(o.writes, id, present(present(others.get(holder)).writes), holder)) holder = id
    } else if (last === null || tookAfter(o.writes, id, present(present(others.get(last)).writes), last)) last = id
  }
  if (holder !== null) return fresh(present(others.get(holder))) ? { do: 'wait', on: holder } : { do: 'take', from: holder }
  // A tenure of this computer's own that ended after the others' names nothing it lacks.
  if (last !== null && mine.writes !== null && tookAfter(mine.writes, me, present(present(others.get(last)).writes), last)) return { do: 'take', from: null }
  return { do: 'take', from: last }
}

/**
 * The devices that share the workspace, this computer first, the others as
 * their files say, the one heard from last first (EA13c, Settings ›
 * Workspace's Devices group). A device's file says when it last ran while
 * it runs, and nothing once it closed: then its file's time is when.
 */
export function listDevices(role: WriterRole, folder: DocumentFolder, name: string, now: number): WorkspaceDevice[] {
  // Its tenure open, its files sealed while it hands over too: the others' lists say the same.
  const self: WorkspaceDevice = { id: role.id, name, kind: 'desktop', self: true, heardAt: now, open: true, writes: role.holding }
  const others: WorkspaceDevice[] = []
  for (const id of folder.others()) {
    const f = folder.readDevice(id)
    if (f === null) continue
    const seen = f.seen ?? 0
    const open = seen > 0 && now - seen < ROLE_STALE_MS
    const heardAt = seen > 0 ? seen : folder.deviceWrittenAt(id)
    const writes = open && f.kind === 'desktop' && f.writes != null && f.writes.yielded === null
    others.push({ id, name: f.name, kind: f.kind, self: false, heardAt, open, writes })
  }
  others.sort((a, b) => (b.heardAt ?? 0) - (a.heardAt ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return [self, ...others]
}

/** Whether a tenure named `path` with `blob` (null: removed): a writer's write, or a file it took in. */
export function namedIn(tenure: Tenure, path: string, blob: string | null): boolean {
  return Object.hasOwn(tenure.files, path) && tenure.files[path] === blob
}

/** What the session does for the role. */
export interface RoleHooks {
  /**
   * At the close: the saves still waiting, written now, holding the
   * process, the last files of a tenure that ends. A save that would write
   * a file changed outside Aleph is left unwritten: the next writer reads
   * the file, and the edit held here goes by this computer's log.
   */
  flush(): void
  /**
   * The role given up to a computer used later, asked at each tick until it
   * answers `done` (E103). `writing`: its last writes are landing through
   * the saves and the catch-up, and no other device's log is taken
   * meanwhile. `versions`: nothing is left to write, and History's versions
   * go into the folder's copy in a child process while the files are
   * sealed. `done`: the version is named, and the role can pass.
   */
  handOver(): 'writing' | 'versions' | 'done'
  /** A gesture on this computer called the hand-over off: it writes the files again. */
  kept(): void
  /**
   * Whether the folder holds what `tenure` named, and the index has taken
   * what it had: the role can pass. `reading` while the folder's History is
   * read in, in a child process: the role waits, whatever the wait.
   */
  ready(tenure: Tenure): boolean | 'reading'
  /** The role taken: what `from` named recorded as written, and the files held back written. */
  took(from: Tenure | null): void
  /** The role given up or lost: nothing shared is written from now. */
  left(): void
  /** How far this computer's index has taken each device's log, its own included. */
  heard(): Tenure['heard']
  /** The last files a save wrote from an index that held a base, and the base; null for none. */
  held(): Held | null
  /** This computer's document's lineage (#1378); null for none. */
  lineage(): Lineage | null
  /** The lineage of the base a computer joins, whole in the folder; null for none. */
  baseLineage(): Lineage | null
  /** The version of the base this computer's document holds; null while it holds none (#1435). */
  base(): string | null
  /** How far its log holds what it wrote apart, once it joined again (#1952), as its file names it. */
  rejoined(): { rejoined?: Rejoined | null }
}

/**
 * This computer's part in the role, kept in its `device.json`, and the steps
 * it takes as the others' files change. The session asks `writing` before it
 * writes anything shared, and calls `tick` at its poll.
 */
export class WriterRole {
  private mine: RoleState
  private others = new Map<string, RoleState>()
  /** When it started waiting for the role, or null. */
  private waitingSince: number | null = null
  private lastWrite = 0
  /** A change to this computer's file that waits for the next tick: written at most once a second. */
  private owed = false
  private closed = false
  /** Its hand-over under way: since when, and since when its versions go (E103). */
  private handing: { since: number; versionsSince: number | null } | null = null
  /** Its files sealed while History's versions go: the tenure is open, and it writes nothing shared. */
  private sealed = false
  /** Whether this computer wrote its file this session: from then on it keeps it current, alone too, to its close (#1435). */
  private told = false
  /** The workspace's lineage at the last read (#1378, #1435): a document of another is apart. */
  private workspace: Lineage | null = null

  constructor(
    private readonly folder: DocumentFolder,
    private readonly name: string,
    private readonly hooks: RoleHooks,
    private readonly now: () => number = clockNow,
  ) {
    const was = folder.readDevice(folder.device)
    let writes = was?.writes ?? null
    // A tenure a session left without its close ended when it last ran, unless that was a moment ago.
    if (writes !== null && writes.yielded === null && now() - (was?.seen ?? 0) >= ROLE_STALE_MS) writes = { ...writes, yielded: was?.seen ?? 0 }
    this.mine = { kind: 'desktop', seen: was?.seen ?? 0, used: was?.used ?? 0, writes }
  }

  get id(): string {
    return this.folder.device
  }

  /** Whether this computer writes the files now. */
  get writing(): boolean {
    return !this.closed && holds(this.mine) && !this.sealed
  }

  /** Whether its tenure is open: it writes the files, or hands them over. */
  get holding(): boolean {
    return !this.closed && holds(this.mine)
  }

  /** Whether it is handing the role over (E103). */
  get handingOver(): boolean {
    return this.handing !== null
  }

  /** The other computers' states, as their files said at the last tick. */
  get states(): ReadonlyMap<string, RoleState> {
    return this.others
  }

  /** Whether a writer named `path` with `blob`: this computer's own tenure, or another's. */
  named(path: string, blob: string | null): boolean {
    if (this.mine.writes !== null && namedIn(this.mine.writes, path, blob)) return true
    for (const o of this.others.values()) if (o.writes !== null && namedIn(o.writes, path, blob)) return true
    return false
  }

  /** Whether a writer named the copy `name` (`settings.json`, a group of `graph-places/`, …) with `hash`. */
  namedCopy(name: string, hash: string): boolean {
    for (const s of [this.mine, ...this.others.values()]) if (s.writes?.copies?.[name] === hash) return true
    return false
  }

  /** What the writers named, as an open reads the folder against it (`openWorkspaceIndex`'s `named`); `leave` when another computer writes the files. */
  openNamed(leave: boolean): {
    file(path: string, blob: string | null): boolean
    trash(hash: string): boolean
    copy(name: string, hash: string): boolean
    leave: boolean
  } {
    return { file: (path, blob) => this.named(path, blob), trash: (hash) => this.namedTrash(hash), copy: (name, hash) => this.namedCopy(name, hash), leave }
  }

  /** Whether a writer named the trash file with `hash`. */
  namedTrash(hash: string | null): boolean {
    if (this.mine.writes !== null && this.mine.writes.trash === hash) return true
    for (const o of this.others.values()) if (o.writes !== null && o.writes.trash === hash) return true
    return false
  }

  /**
   * The tenures of the other computers that wrote the files while this one
   * did: cut off from it, or opened within the sync's delay (§6). None while
   * it doesn't write. Their files are read again first.
   */
  alongside(): Tenure[] {
    const mine = this.mine.writes
    if (mine === null || !holds(this.mine)) return []
    this.read()
    const out: Tenure[] = []
    for (const o of this.others.values()) if (o.writes !== null && (o.writes.yielded === null || o.writes.yielded > mine.since)) out.push(o.writes)
    return out
  }

  /**
   * The computer that named a file with `blob`, under any path: a sync
   * service's copy of a version a log holds (#1845). `own` when it is this
   * computer's tenure, looked at first; `heard`, how far that tenure's index
   * had taken each device's log, which a copy's rows are held past. Null for
   * a version nobody named.
   */
  namedBy(blob: string): { own: boolean; heard: Tenure['heard'] } | null {
    for (const [own, s] of [[true, this.mine] as const, ...[...this.others.values()].map((o) => [false, o] as const)]) {
      if (s.writes !== null && Object.values(s.writes.files).includes(blob)) return { own, heard: s.writes.heard }
    }
    return null
  }

  /** Whether another fresh computer holds the role now, as the files say: the open leaves an edit outside Aleph to it. */
  anotherWrites(): boolean {
    this.read()
    const now = this.now()
    for (const o of this.others.values()) if (holds(o) && o.kind === 'desktop' && o.seen > 0 && now - o.seen < ROLE_STALE_MS) return true
    return false
  }

  /** The others' files read again. */
  private read(): void {
    const now = this.now()
    const next = new Map<string, RoleState>()
    const standing: Array<Lineage | null> = []
    for (const id of this.folder.others()) {
      const f = this.folder.readDevice(id)
      if (f === null) continue
      const lineage = f.kind === 'desktop' ? lineageOf(f) : null
      next.set(id, { kind: f.kind, seen: f.seen ?? 0, used: f.used ?? 0, writes: f.writes ?? null, lineage })
      if (lineageStands(f, now)) standing.push(lineage)
    }
    this.others = next
    this.mine.lineage = this.hooks.lineage()
    this.workspace = workspaceLineage(this.hooks.baseLineage(), [this.mine.lineage, ...standing])
  }

  /** Whether this computer's document is apart from the workspace's, as the last read found it (#1378). */
  get apart(): boolean {
    return this.mine.lineage != null && this.workspace !== null && this.mine.lineage.seed !== this.workspace.seed
  }

  /**
   * A tenure as this computer checks it before taking the role (#1435): how far it heard logs of another lineage left
   * out, since this document never takes them (#1391); the files carry what they hold.
   */
  private ofMyLineage(t: Tenure): Tenure {
    const mine = this.mine.lineage
    if (mine == null) return t
    const heard = Object.fromEntries(
      Object.entries(t.heard).filter(([id]) => {
        const l = this.others.get(id)?.lineage
        return l == null || l.seed === mine.seed
      }),
    )
    return { ...t, heard }
  }

  /** You made a write in this computer's window: it says so at once, so a writer elsewhere yields. */
  gesture(): void {
    if (this.closed) return
    this.mine.used = this.now()
    // The writer's own gesture tells the others nothing they act on: its next save or beat carries it.
    if (!holds(this.mine)) this.write()
  }

  /** What this computer's tenure wrote or took in: named in its file, with how far its index had taken the logs. */
  wrote(files: ReadonlyMap<string, string | null>, trash?: string | null): void {
    if (!holds(this.mine)) return
    for (const [path, blob] of files) this.mine.writes.files[path] = blob
    if (trash !== undefined) this.mine.writes.trash = trash
    this.mine.writes.heard = this.hooks.heard()
    const held = this.hooks.held()
    if (held === null) delete this.mine.writes.held
    else this.mine.writes.held = held
    this.write()
  }

  /**
   * After an open, while this computer holds the role (a session that ended
   * without its close): each file its tenure names, named again as the open
   * recorded the folder, what it adopted by a writer's name or by its mark
   * included. A tenure names what the folder holds, which the next writer
   * waits for (#1845).
   */
  opened(records: ReadonlyMap<string, string>, trash: string | null): void {
    if (!holds(this.mine)) return
    const stale = new Map<string, string | null>()
    for (const [path, blob] of Object.entries(this.mine.writes.files)) {
      const now = records.get(path) ?? null
      if (now !== blob) stale.set(path, now)
    }
    if (stale.size > 0 || this.mine.writes.trash !== trash) this.wrote(stale, trash)
  }

  /** A copy in `.aleph/` this computer's tenure wrote or took in: named in its file. */
  wroteCopy(name: string, hash: string): void {
    this.wroteCopies([[name, hash]])
  }

  /** Copies this computer's tenure wrote or took in, named in its file in one write: the Graph's places' groups (EA14d, part 5). */
  wroteCopies(copies: ReadonlyArray<readonly [name: string, hash: string]>): void {
    if (!holds(this.mine)) return
    const now = copies.filter(([name, hash]) => present(this.mine.writes).copies?.[name] !== hash)
    if (now.length === 0) return
    this.mine.writes.copies = { ...this.mine.writes.copies, ...Object.fromEntries(now) }
    this.write()
  }

  /** A bundle of History this computer's tenure wrote, or found current: the version it holds, named in its file. */
  wroteHistory(head: string): void {
    if (!holds(this.mine) || this.mine.writes.history === head) return
    this.mine.writes = { ...this.mine.writes, history: head }
    this.write()
  }

  /** The step the files call for, and a beat when one is due. */
  tick(): void {
    if (this.closed) return
    this.read()
    const now = this.now()
    const step = decideRole(this.id, this.mine, this.others, now, this.workspace)
    switch (step.do) {
      case 'write':
      case 'none':
        this.waitingSince = null
        // A gesture here called the hand-over off.
        if (this.handing !== null) {
          this.handing = null
          this.sealed = false
          this.hooks.kept()
        }
        break
      case 'wait':
        this.waitingSince ??= now
        break
      case 'yield': {
        this.handing ??= { since: now, versionsSince: null }
        const at = this.hooks.handOver()
        if (at !== 'writing') {
          this.sealed = true
          this.handing.versionsSince ??= now
        }
        // Its last writes landing, or History's versions going within the wait.
        if (at !== 'done' && (at === 'writing' || now - (this.handing.versionsSince ?? 0) < ROLE_WAIT_MS)) break
        this.handing = null
        this.sealed = false
        this.mine.writes = { ...present(this.mine.writes), yielded: this.now(), heard: this.hooks.heard() }
        this.hooks.left()
        console.log(
          at === 'done'
            ? `[role] ${this.name} gives the files to another computer, used since`
            : `[role] ${this.name} gives the files over with History’s versions named so far: its hand-over passed two minutes`,
        )
        break
      }
      case 'drop':
        // Its tenure ends now, its files still named: what it wrote while
        // the other wrote too is read there as its writes (§6).
        this.handing = null
        this.sealed = false
        this.mine.writes = { ...present(this.mine.writes), yielded: now, heard: this.hooks.heard() }
        this.hooks.left()
        console.log(
          this.apart
            ? `[role] ${this.name}'s document is apart from the workspace's; it writes no shared file until it has joined it`
            : `[role] another computer writes the files now; ${this.name} stops`,
        )
        break
      case 'take': {
        const from = step.from === null ? null : (this.others.get(step.from)?.writes ?? null)
        this.waitingSince ??= now
        const ready = from === null ? true : this.hooks.ready(this.ofMyLineage(from))
        // History's copy still being read in: the wait doesn't run out on it.
        if (ready === 'reading') break
        if (!ready && now - this.waitingSince < ROLE_WAIT_MS) break
        this.waitingSince = null
        this.mine.writes = { since: now, yielded: null, files: {}, trash: null, copies: {}, heard: this.hooks.heard() }
        // Written before the files it holds back: a writer elsewhere that slept reads it first.
        this.flushFile()
        this.hooks.took(from)
        console.log(`[role] ${this.name} writes the files`)
        return
      }
    }
    // A hand-over under way says nothing new until it ends: its file is written at a beat, or when something is owed.
    const yielded = step.do === 'yield' && this.handing === null
    if (yielded || step.do === 'drop' || this.owed || now - this.lastWrite >= ROLE_BEAT_MS) this.flushFile()
    // Alone, it says it runs all the same: a computer that slept reads itself as having slept only by another's.
    else this.mine.seen = now
  }

  /** At the close: a tenure ends, and the others read this computer as gone. */
  close(): void {
    if (this.closed) return
    if (holds(this.mine)) {
      this.hooks.flush()
      this.mine.writes = { ...this.mine.writes, yielded: this.now(), heard: this.hooks.heard() }
    }
    this.flushFile(0)
    this.closed = true
  }

  /** This computer's file written now, or at the next tick when it was written within the second. */
  private write(): void {
    if (this.now() - this.lastWrite < 1000) this.owed = true
    else this.flushFile()
  }

  /** Whether another computer shares the folder: alone, nobody reads this one's file, and nothing is written. */
  private shared(): boolean {
    for (const o of this.others.values()) if (o.kind === 'desktop') return true
    return false
  }

  /** Whether this computer's document has a lineage and holds no base of it yet (#1435). */
  private unbased(): boolean {
    return this.hooks.lineage() !== null && this.hooks.base() === null
  }

  /** This computer's file written, saying it runs (`seen` now, or 0 at its close); kept for later while it is alone. */
  private flushFile(seen = this.now()): void {
    this.mine.seen = seen
    // Alone, a computer beats into its file only while its document holds no base (#1435): one opening beside it reads
    // it running, and its lineage stands until its base is written or it closes. Once it has written, its close writes
    // the file again, saying its tenure ended; a quiet open that never wrote leaves the folder as it is.
    if (!this.shared() && !this.unbased() && !(seen === 0 && this.told)) {
      this.owed = true
      return
    }
    this.lastWrite = this.now()
    this.owed = false
    this.told = true
    try {
      const l = this.hooks.lineage()
      const base = this.hooks.base()
      this.folder.writeDevice({
        name: this.name,
        kind: 'desktop',
        seen: this.mine.seen,
        used: this.mine.used,
        writes: this.mine.writes,
        ...(l === null ? {} : { seed: l.seed, seededAt: l.at }),
        ...(base === null ? {} : { base }),
        ...this.hooks.rejoined(),
      })
    } catch (err) {
      console.error('[role] the device file could not be written:', err)
    }
  }
}
