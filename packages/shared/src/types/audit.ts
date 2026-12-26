// What the efficiency audit counts (docs/plans/efficiency-audit.md, EA1).
//
// The counters run only with `ALEPH_AUDIT=1`, in the main process and in
// each window. A probe resets them, runs a gesture, and takes both: the
// main process's from `globalThis.__alephAudit`, a window's from
// `window.__alephAudit`. Every count is what happened since the last take.

/** Who did the work: `ipc:<channel>` for a call, or a background job's name. */
export type AuditScope = string

/** One kind of call or statement, summed. */
export interface AuditTally {
  count: number
  ms: number
}

export interface AuditScopeTally extends AuditTally {
  /**
   * Of `ms`, the time the scope's code ran on the main process's thread,
   * its waits left out, summed (backlog #173). Runs from before it lack it.
   */
  syncMs?: number
}

export interface AuditIpcCall extends AuditTally {
  /** The arguments' size, JSON, summed. */
  bytesIn: number
  /** The answers' size, JSON, summed. */
  bytesOut: number
}

export interface AuditSql extends AuditTally {
  sql: string
  /** The database file's name: `index.db`, `activity.db`, a version's scratch index. */
  db: string
  /** Rows a `run` changed, summed: a write that changes nothing shows as 0. */
  changes: number
  /** Rows `all` and `iterate` returned, summed. */
  rows: number
  /** The runs per scope that made them. */
  scopes: Record<AuditScope, number>
  /** The tables its plan reads whole (`SCAN t`), if any. */
  scans?: string[]
  /**
   * Of those, the large tables no gesture may read whole, each as
   * `<table>: <the plan's line>` (`db/whole-scans.ts`, EA15). Runs from
   * before EA15 lack it.
   */
  whole?: string[]
}

export interface AuditFile {
  /**
   * `land` is a rename counted at its destination, with the size the file
   * has there (EA15c): a save writes beside the index and renames into the
   * folder, so its file is counted where it lands. `rename` is the same
   * rename at its source, with 0 bytes.
   */
  op: 'write' | 'append' | 'rename' | 'land' | 'copy' | 'remove' | 'read' | 'stat' | 'list'
  /** The path, with the workspace folder and the app's data folder named as `<workspace>` and `<appdata>`. */
  path: string
  count: number
  bytes: number
  ms: number
  scopes: Record<AuditScope, number>
}

export interface AuditMain {
  /** Calls through `aleph:invoke` and `aleph:invoke_many`, by channel. */
  calls: Record<string, AuditIpcCall>
  /** Round trips, by IPC channel: `aleph:invoke_many` is one for many calls. */
  trips: Record<string, AuditIpcCall>
  sql: AuditSql[]
  files: AuditFile[]
  /** History's git commands, by subcommand. */
  git: Record<string, AuditTally & { bytes: number; scopes: Record<AuditScope, number> }>
  /** Messages to the windows, by channel. */
  sends: Record<string, { count: number; bytes: number }>
  /** Each scope's own time: an IPC handler's, a background job's. */
  scopes: Record<AuditScope, AuditScopeTally>
  /** The span the take covers, in ms. */
  span: number
  /**
   * The longest the main process's event loop was held at once over the
   * span, ms (EA15): how long a key or a click waited for it at worst. Runs
   * from before EA15 lack it.
   */
  held?: number
}

export interface AuditCommits {
  /** React commits. */
  count: number
  /** Components whose function ran, summed over the commits. */
  rendered: number
  mounted: number
  unmounted: number
  /** Renders by component name; the production build's names are short. */
  byComponent: Record<string, number>
}

export interface AuditRenderer {
  commits: AuditCommits
  /**
   * Data-version bumps by topic: `*` for a refresh of everything,
   * `children:` for the lists named, other topics by their name.
   */
  bumps: Record<string, number>
  /** Callbacks notified, by topic: how far a bump reached. */
  notified: Record<string, number>
  /** Long tasks (over 50 ms): their count and summed time. */
  longTasks: AuditTally & { longest: number }
  /** Long animation frames: their count, time and blocking time. */
  longFrames: AuditTally & { blocking: number; longest: number }
  /**
   * The felt time, in ms: from the take's start, the gesture's input, to the
   * last change the page showed (a change to its elements, the end of an
   * animation that ends, a frame of the Graph's canvas). 0 when nothing
   * changed. The frame that shows a change follows it within one.
   */
  felt: number
  /**
   * The first and the last React commit, in ms from the take's start; null
   * with none. A row's gesture answers in its first commit, and a last one
   * well after it is something landing late (EA6: a row's gestures answer at
   * once, and land once).
   */
  firstCommit: number | null
  lastCommit: number | null
  /**
   * When the gesture's first key or press reached the window, in ms from
   * the take's start; null with none. The first commit less this is the
   * window's answer to it, the harness's own steps left out. A key a probe
   * sends is stamped as the browser takes it, so a main process busy before
   * then shows in the first commit alone.
   */
  input: number | null
  /**
   * The gesture's answer, in ms from the take's start (EA15c): the first
   * change the page showed after the gesture's first key or press, or the
   * first since the take's start when it had none; null with no change. A
   * letter typed changes the page with no React commit, so the first commit
   * can come long after the answer. Runs from before EA15c lack it.
   */
  firstChange?: number | null
  span: number
}
