// The activity log: what Aleph records as you move through the workspace, in
// a rolling log beside the index. Local, never in the file. Recent reads it;
// the log is kept generous, so a reader can change with the data already
// there.

/**
 * How a view was reached: one word per way in. The jumps (`link`, `search`,
 * `pin`, `graph-node`, `clause`) are told apart by where they started.
 */
export type ActivityVia =
  /** The view the window opens on. */
  | 'launch'
  /** A row on the page opened: its bullet, Cmd+. on it. */
  | 'hoist'
  /** A path you can see: a References entry, or a crumb on its path. */
  | 'reference'
  /** A link or a value in a row, or Cmd+. with no row: where the node lives. */
  | 'link'
  /** Cmd+F. */
  | 'search'
  /** A pinned node in the sidebar. */
  | 'pin'
  /** A node in the sidebar's Recent. */
  | 'recent'
  /** A node in the graph. */
  | 'graph-node'
  /** A place's pin on the Map (docs/plans/map-section.md). */
  | 'map-pin'
  /** A node a search node's clause names. */
  | 'clause'
  /** A node picked by chance: Random node, from the palette or its key. */
  | 'random'
  /** A crumb on the page's own path, or the key that goes up a level. */
  | 'up'
  | 'back'
  | 'forward'
  /** The sidebar, Cmd+1–9, Schema's segments. */
  | 'section'
  /** A day to the next, Today, the date picker. */
  | 'day'
  /** A tag chip, to its tag's page. */
  | 'tag'
  /** Show in graph. */
  | 'graph'
  /** The page followed its node to where Move to… sent it. */
  | 'follow'
  /** A tab chosen, opened or closed (W1). */
  | 'tab'

/**
 * What the renderer reports. The main process adds the page on screen and
 * records it; it records the rest itself (the writes, the window's focus,
 * idle time, the workspace opening and closing).
 *
 * A span (`row`, `history`) is one report, sent when it ends: `at` is its
 * start and `ms` its length. Times are milliseconds since the epoch.
 */
export type ActivityReport =
  | {
      kind: 'view'
      at: number
      via: ActivityVia
      /** The page's node: the hoisted block, a section's anchor, the graph's focus. */
      block: string | null
      section?: string
      /** The place the page shows the block through, root first. */
      stack?: string[]
      /** Where the path above the page starts in `stack`. */
      pathFrom?: number
    }
  /** An Alt+click peek into a link, opened or closed in place. */
  | { kind: 'peek'; at: number; block: string; host: string; open: boolean }
  /** A row held the caret for `ms`. */
  | { kind: 'row'; at: number; ms: number; block: string; placement: string | null; title?: boolean }
  /**
   * An undo or a redo, reported as it starts and as it ends, so the writes it
   * replays between are marked as its own. The log keeps one span, at the end.
   */
  | { kind: 'history'; at: number; step: 'undo' | 'redo'; phase: 'start' }
  | { kind: 'history'; at: number; step: 'undo' | 'redo'; phase: 'end'; ms: number }

/** Every kind of event in the log, the main process's own included. */
export type ActivityEventKind =
  | ActivityReport['kind']
  /** A write call returned (`detail.channel`). */
  | 'action'
  /** The window gained or lost focus (`detail.focused`). */
  | 'window'
  /** No input for `detail.ms`, from 10 s up, while the window had focus. */
  | 'idle'
  /** The screen locked or unlocked, the machine slept or woke (`detail.what`). */
  | 'system'
  /**
   * A window's page process ended (`detail.window`, `detail.reason` and
   * `detail.exitCode` as Electron gives them), and the window loaded its page
   * again or stopped on the plain page (`detail.answer`: `reload` or `stop`).
   */
  | 'gone'
  /** The workspace opened or closed: a launch, a quit, a switch. */
  | 'open'
  | 'close'

/** Days the log keeps. Older events go when the workspace opens. */
export const ACTIVITY_RETENTION_DAYS = 14
