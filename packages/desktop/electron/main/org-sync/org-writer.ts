// The writer between the index and the folder of org files (P2,
// docs/plans/p2-saves-write-what-changed.md; the folder since EA12a, and by
// file since EA12b, docs/plans/ea12-the-folder-of-org-files.md, §3).
//
// Temporary triggers record the ids each write touches. A save reads those
// records, finds the files they reach (`touchedFiles`), and renders each
// alone (`HeldFile`, `./file-scope.ts`): by heading since EA15b
// (docs/plans/ea15-the-budgets.md, part 1), the headings the writes reached
// from the index and every other one from the text the last save wrote. It
// keeps no model of the workspace between saves: at 100,000 blocks the model
// and every placement's lines held 338 MB, and a save walked every heading.
//
// The triggers and their tables are temporary: they live in the connection
// that writes the index, need no migration, and go when it closes. A
// rollback takes their rows with it.
//
// An update that changes no column records nothing, and the tables read
// whole at every save record that they changed, so the session can tell a
// write that changed nothing the files hold (`changed`): it then asks for no
// save and tells no window (E5, docs/efficiency-audit.md).
//
// A value whose label follows its node writes the node's name (EA15b part
// 2, E22, docs/plans/ea15-the-budgets.md). A rename writes the node's row
// alone, and `labels_behind` lists the node (migration v40). Its holders'
// headings keep the old name until the writes pause; then the session asks
// for the catch-up a step at a time (`stepLabels`). A step renders a few
// files' holders into the files the writer keeps and writes nothing (EA15b
// part 2e): the next save, whichever asks for it, takes every file the
// steps rendered (`unsaved`), and a node leaves the list with the landing of
// the save that wrote its last holder (`landed`), so a crash or a quit
// resumes at the next launch. A step is sized to its files (`planStep`,
// EA15b part 2d): one that reads the holders' list, or a large file's copy,
// renders nothing.
//
// A save that names many blocks, or reaches many files, renders in the jobs
// process (EA15b part 3, `../save-job.ts`): `away` hands over what the
// triggers recorded and lets go of every file the writer kept, and
// `giveBack` takes it back when that save doesn't land.

import type { Database, Statement } from 'better-sqlite3'
import { HOME_FILE, LIBRARY_BLOCK_ID, ROOT_BLOCK_ID, libraryFile, monthFile, yearFile } from '@aleph/org'
import { yearsOf } from './year-files.js'
import { readMonthHeading, readYearHeading, present } from '@aleph/shared'
import { HeldFile, IndexFiles, noChanges, renderHeld, renderSteps, rendersByPages, type OrgText, type WalkChanges } from './file-scope.js'
import { FilesCarry } from './files-carry.js'
import { STEP_COSTS, fileCost, landNow, primesFirst, tooLargeForAStep, type StepCosts } from './step-costs.js'
import { readIndexZone, readOrgFileRecords } from '../org-file-state.js'
import { definitionKeys } from './serialize-data.js'
import { renderFolder } from './sync.js'
import { deferredLabels, deferredLabelsFrom } from '../services/labels.js'
import { clearBehind, recordWrittenNames, writtenName } from '../services/labels-behind.js'
import { statement } from '../db/statements.js'
import { ownFieldsBelowArm, rowsBelowArm } from '../services/node-places.js'
import { quoteIdent } from '../db/sql.js'
import { installTextByNames, uninstallTextByNames } from './built-text-names.js'

export { STEP_COSTS, type StepCosts }

const CHANGES = 'temp.org_changes'
/** Parents whose child lists changed. */
const PARENTS = 'temp.org_changed_parents'
/** The tables read whole that changed: they name no block, and stale the file. */
const GLOBALS = 'temp.org_changed_globals'
/** Blocks whose places or trash entry changed: what lies under them may be written elsewhere now. */
const MOVED = 'temp.org_moved'
/** Blocks into or out of the trash: their links stop or start counting. */
const TRASHED = 'temp.org_trashed'
/** Blocks whose links in changed: a value written on its line reads them, and so does an empty date. */
const LINKED = 'temp.org_linked'
/** Blocks whose creation time changed, with the old one: a Library page's month file. */
const REDATED = 'temp.org_redated'

type Into = typeof CHANGES | typeof PARENTS | typeof MOVED | typeof TRASHED | typeof LINKED

/**
 * The tables the files read per block, and the ids a row names: the block it
 * belongs to, a value's holder and target, a placement's block and, as a
 * list that changed, its parent; and what else each says about a block
 * elsewhere. The small tables read whole (the tags' bindings, the preamble)
 * name no block.
 */
type Named = readonly [expr: string, into: Into]
const WATCHED: ReadonlyArray<readonly [table: string, ids: (row: 'new' | 'old') => Named[]]> = [
  ['blocks', r => [[`${r}.id`, CHANGES], [`${r}.template_source_id`, LINKED]]],
  ['trash', r => [[`${r}.block_id`, CHANGES], [`${r}.block_id`, MOVED], [`${r}.block_id`, TRASHED]]],
  ['placements', r => [[`${r}.block_id`, CHANGES], [`${r}.parent_id`, PARENTS], [`${r}.block_id`, MOVED]]],
  ['block_tags', r => [[`${r}.block_id`, CHANGES]]],
  ['block_search_queries', r => [[`${r}.block_id`, CHANGES]]],
  ['block_trails', r => [[`${r}.block_id`, CHANGES], [`${r}.from_id`, LINKED], [`${r}.to_id`, LINKED]]],
  ['block_properties', r => [[`${r}.block_id`, CHANGES]]],
  ['block_hidden_fields', r => [[`${r}.block_id`, CHANGES]]],
  ['block_template_declines', r => [[`${r}.block_id`, CHANGES]]],
  ['block_views', r => [[`${r}.block_id`, CHANGES]]],
  // A built row's keys (docs/plans/built-text.md, D5).
  ['built_rows', r => [[`${r}.block_id`, CHANGES]]],
  [
    'block_property_values',
    r => [
      [`(SELECT block_id FROM main.block_properties WHERE id = ${r}.property_id)`, CHANGES],
      [`${r}.ref_block_id`, CHANGES],
      // A node with no row of its own stands in its fields: they are its places, and its heading's (#1930).
      [`(SELECT ${r}.ref_block_id WHERE NOT EXISTS (SELECT 1 FROM main.placements WHERE block_id = ${r}.ref_block_id AND parent_id IS NOT NULL))`, MOVED],
    ],
  ],
  ['block_links', r => [[`${r}.target`, LINKED]]],
  ['property_definitions', r => [[`${r}.id`, CHANGES]]],
  // A tag's settings are written on its heading, and say whether a tag
  // block the files leave out holds rows (`recordOrgFiles`).
  ['tag_colors', r => [[`${r}.tag_id`, CHANGES]]],
  ['tag_extends', r => [[`${r}.tag_id`, CHANGES], [`${r}.parent_id`, CHANGES]]],
  ['tag_tasks', r => [[`${r}.tag_id`, CHANGES]]],
  ['tag_clippings', r => [[`${r}.tag_id`, CHANGES]]],
  ['tag_text_formulas', r => [[`${r}.tag_id`, CHANGES]]],
  ['tag_children', r => [[`${r}.tag_id`, CHANGES], [`${r}.child_id`, CHANGES]]],
  // A field's heading and switch per tag, on the definition's drawer (docs/plans/inverse-by-tag.md).
  ['tag_field_settings', r => [[`${r}.property_id`, CHANGES]]],
]
/** The tables read whole at every save that name no block: the tags' bindings and the preamble. */
const READ_WHOLE = ['tag_properties', 'org_preamble'] as const
/** The files those are written in. */
const WHOLE_FILES = [HOME_FILE, 'tags.org', 'properties.org']
const EVENTS = ['insert', 'update', 'delete'] as const

/**
 * An update's condition: a column changed. One that writes what was there records nothing.
 *
 * A property row's key is its definition's name, and a live definition's
 * property heading reads the definition's: a rename moves every holder's key
 * at once, and their headings catch up by steps (v44,
 * docs/plans/fields-as-rows.md, decision 7). The row's time is written
 * nowhere. So a key moves its holder's file only for a key no live
 * definition names.
 */
function whenChanged(db: Database, table: string): string {
  const columns = db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).pluck().all(table) as string[]
  const moved = (names: readonly string[]) => names.map(c => `old."${quoteIdent(c)}" IS NOT new."${quoteIdent(c)}"`).join(' OR ')
  // A built row's file writes its line's tag, typed text and stop; where the typed text stands is the windows' (D11).
  if (table === 'built_rows') return `WHEN ${moved(['block_id', 'tag_id', 'typed', 'stopped'])}`
  if (table !== 'block_properties') return `WHEN ${moved(columns)}`
  return (
    `WHEN ${moved(columns.filter(c => c !== 'key' && c !== 'updated_at'))} OR (old."key" IS NOT new."key" AND (new.property_id IS NULL ` +
    'OR NOT EXISTS (SELECT 1 FROM main.property_definitions d WHERE d.id = new.property_id) ' +
    'OR EXISTS (SELECT 1 FROM main.trash t WHERE t.block_id = new.property_id)))'
  )
}

/** The files the writer keeps between saves, at most: the last ones written (EA12b). */
const HELD_FILES = 4
/**
 * The text the files written before the last save may hold between them, in
 * UTF-16 units (EA15b part 2c). The last save's files stay whatever their
 * length: one let go is cut again from its copy at its next save, 90 ms at
 * 106 MB.
 */
const HELD_TEXT = 64 * 1024 * 1024
/** The ids a kept file's unrendered writes may name before a fresh start costs less. */
const HELD_OWED = 50_000

/** Above this share of the index changed, a full render costs less than reading what each block reaches. */
const FULL_RENDER_SHARE = 0.25
/** Below this many blocks changed, the share isn't asked. */
const FULL_RENDER_FLOOR = 5_000

/**
 * What a step of the catch-up did: read a part of a node's holders, read
 * the copy of a large file, cut it by heading, or rendered holders into the
 * files the writer keeps (EA15b part 2e): only a step that rendered leaves
 * anything to save. `'landing'`: it did nothing, since what the steps
 * rendered of a large month lands before another month starts (E107).
 */
export type LabelStep = 'gathered' | 'read' | 'primed' | 'rendered' | 'landing'

/** A step's plan: a large file to read and cut before any step renders it, or the holders to mark by their heading's file. */
export type StepPlan = { kind: 'prime'; path: string } | { kind: 'mark'; byFile: Map<string, string[]>; taken: number }

/**
 * The next step over `next`, a node's holders still to write, each with the
 * file its heading is in (null for one no file writes): as many as the cost
 * model fits in `targetMs`, of `maxFiles` files at most. A first file the
 * writer doesn't hold, too large to read, cut and render in one step, is
 * primed first. A marking step takes one holder at least.
 */
export function planStep(
  next: Iterable<{ holder: string; file: string | null }>,
  fileOf: (path: string) => { mb: number; held: boolean; byPages?: boolean },
  costs: StepCosts,
): StepPlan {
  let ms = costs.fixedMs
  let marked = 0
  let taken = 0
  let over = false
  const byFile = new Map<string, string[]>()
  for (const { holder, file } of next) {
    // A holder no file writes (one in the trash) has nothing to catch up.
    if (file === null) {
      taken++
      continue
    }
    if (!byFile.has(file)) {
      const f = fileOf(file)
      const cost = fileCost(f, costs)
      if (byFile.size === 0) {
        if (primesFirst(f, costs)) return { kind: 'prime', path: file }
        // A file whose render alone passes the target: the step takes what it would of a small one.
        over = costs.fixedMs + cost + costs.minHolders * costs.holderMs > costs.targetMs
      } else if (byFile.size >= costs.maxFiles || ms + cost + costs.holderMs > costs.targetMs) break
      byFile.set(file, [])
      ms += cost
    }
    if (marked >= costs.maxHolders) break
    if (!over && marked >= costs.minHolders && ms + costs.holderMs > costs.targetMs) break
    present(byFile.get(file)).push(holder)
    marked++
    ms += costs.holderMs
    taken++
  }
  return { kind: 'mark', byFile, taken }
}

/** A node's catch-up: its holders in the order the steps take them, as far as the steps got, for one name. */
export interface Catching {
  /** The name the files take for it. */
  name: string | null
  /** Its holders in order of making, each once; null while the steps still read them. */
  holders: string[] | null
  /** The rows read so far, each a value's holder and when it was made. */
  gathered: Array<{ id: string; made: number }>
  /** The last value row read, or field row (`fields`). */
  after: number
  /**
   * Reading a definition's field rows, its values' done: each holder's
   * property heading writes its name (docs/plans/fields-as-rows.md, decision 7).
   */
  fields: boolean
  /** The holders whose heading's file the steps have found so far, in `holders`' order (E107). */
  resolved: number
  /**
   * The holders still to render, by the file their heading is in (E107): a
   * Library month's in the order of their pages once it is held (`sorted`).
   */
  queues: Map<string, string[]>
  /** The Library months whose queue is in the order of their pages. */
  sorted: Set<string>
  /** The steps that rendered holders of it so far: the first two take fewer (`firstHolders`). */
  steps: number
}

/**
 * The nodes a render wrote every holder of, each with the name it wrote:
 * its landing takes them off `labels_behind` (`landed`). `entry` is the
 * catch-up that got there; null after a full render.
 */
export type LabelsWritten = ReadonlyArray<{ id: string; name: string | null; entry: Catching | null }>

/** What the writes since the last render touched: the trash file renders again when they reach it (EA4). */
export interface Touched {
  blocks: string[]
  /** Parents whose child lists changed. */
  parents: string[]
  /** A table read whole changed: the tags' bindings or the preamble. */
  globals: boolean
}

/** What the triggers recorded since the last render. */
export interface Recorded {
  changed: string[]
  parents: string[]
  globals: boolean
  moved: string[]
  trashed: string[]
  linked: string[]
  redated: Array<{ id: string; was: number }>
}

/**
 * A large save's ask (EA15b part 3, `away`): what the triggers recorded, the
 * definitions' keys at the last render, and the files the save takes whatever
 * the writes reached. The jobs process renders from it (`../save-job.ts`).
 */
export interface SaveAsk {
  recorded: Recorded
  /** Each live definition's drawer key at the writer's last render; null before any. */
  keys: Array<[string, string]> | null
  /** Files the save takes whatever the writes reached. */
  forced: string[]
  /** Each block a typing defers the labels of, with the text they still read: the job's render defers them too (#1789). */
  deferred: Array<[string, string]>
}

/**
 * What one save may render on the main process (EA15b part 3, decision 21):
 * a render that reaches more hands its record back and renders nothing.
 */
export interface SaveBounds {
  /** The files a save renders here at most. */
  files: number
  /** The recorded sizes several files may come to together, in bytes. */
  bytes: number
}

/** What a render produced, and how. */
export interface RenderedOrg {
  /**
   * Each file the writes reached, as it should read now: a text (a month the
   * catch-up rendered by pages as its parts, E107), or null for one the folder
   * no longer holds. One whose text is unchanged is here too: the caller compares.
   */
  files: Map<string, OrgText | null>
  /** Every file was rendered: a file the records name and `files` doesn't is gone. */
  whole: boolean
  /** Whether the files carry a block, as a full render's `written` says. */
  carries: { has(id: string): boolean }
  /**
   * The blocks whose place in the files the writes may have changed: the
   * record of what the files leave out asks again about these alone. Null
   * after a full render, which asks about every block.
   */
  asked: string[] | null
  /**
   * The blocks whose places or trash entry changed: one the files no longer
   * carry takes what lies under it out of them too.
   */
  moved: string[]
  /** Why everything was rendered, or null for a save that rendered what the writes reached. */
  full: string | null
  /** Blocks the writes named. */
  read: number
  /** Child lists the writes changed. */
  lists: number
  /** Files rendered. */
  rendered: number
  /**
   * The rows the renders read from the index: the headings they opened, and
   * the values those write (EA15b). Null after a full render, which reads every row.
   */
  rows: number | null
  /** What the writes since the last render touched. */
  touched: Touched
  /** The renamed nodes whose holders the files now hold in full, for the landing (`landed`). */
  labels: LabelsWritten
}

export class OrgWriter {
  /** Why the next render takes the whole folder, or null for one by file. */
  private coldReason: string | null
  private anyChange: Statement | null = null
  /** Each live definition's drawer key at the last render: a rename moves its holders' keys. */
  private keys: Map<string, string> | null = null
  /** The files kept between saves, the last written last (EA12b). */
  private readonly held = new Map<string, HeldFile>()
  /** Files the next render takes whatever the writes reached, and whether the trash file renders again (`touch`). */
  private forced: { paths: Set<string>; trash: boolean } | null = null
  /** Each renamed node's catch-up, as far as the steps got (EA15b part 2c). */
  private readonly catching = new Map<string, Catching>()
  /** The nodes the step asked for since the last render finishes. */
  private stepped: LabelsWritten = []
  /**
   * The holders the steps rendered since the last render, by the file their
   * heading is in: a value's label is written in its holder's drawer alone,
   * so that file is all a step renders (EA15b part 2d).
   */
  private relabel = new Map<string, string[]>()
  /**
   * The files a step rendered that no save has taken (EA15b part 2e), each
   * with the kept file that holds its text: ahead of the folder by the
   * holders `relabel` lists for it. Kept until a save takes them (`keep`).
   */
  private unsaved = new Map<string, HeldFile>()
  /**
   * The nodes whose catch-up started since the last render: the trash file
   * hears them, and writes the rows in it that name one (F5, EA15b part 2d).
   */
  private named = new Set<string>()
  /**
   * The copy of a large file a step read, for the next step to cut
   * (EA15b part 2d). A render between the two drops it: its save may have
   * moved the copy.
   */
  private readAhead: { path: string; text: string } | null = null
  /** What the last step read or rendered: the session's log line, with the characters a rendering step rendered. */
  private lastRead: { rows: number; path: string | null; bytes: number; chars: number } = { rows: 0, path: null, bytes: 0, chars: 0 }
  /** The files the catch-up's steps rendered by their pages, and whole (E107): the tests read them. */
  readonly stepsBy = { pages: 0, whole: 0 }
  /**
   * The Library month the catch-up works on (E107): its holders are all
   * rendered, and it lands, before another month's are, and its landing
   * lets it go. So the writer holds one large month ahead at a time.
   */
  private month: string | null = null
  /** Whether the month's holders are all rendered: its landing is owed. */
  private monthDone = false

  /**
   * `whole` renders the folder whole at the first save: after a rebuild,
   * whose load may have written what the files lack. `base` gives the text
   * the last save wrote to a file the writer doesn't hold, when the caller
   * has it (`LastWritten.rendered`): its render takes every heading the
   * writes since didn't reach from there (EA15b). `held` caps the files kept.
   * `steps` sets the catch-up's cost model and the size it reads for a
   * file, in bytes: `STEP_COSTS` and the file's record (the tests).
   */
  constructor(
    private readonly db: Database,
    whole: string | null = null,
    private readonly base: (path: string) => string | null = () => null,
    private readonly heldFiles = HELD_FILES,
    private readonly steps: { costs?: StepCosts; sizeOf?: (path: string) => number } = {},
  ) {
    this.coldReason = whole
  }

  /** Start recording what each write touches. Call once the open is done. */
  install(): void {
    const db = this.db
    for (const table of [CHANGES, PARENTS, MOVED, TRASHED, LINKED] as const) db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY)`)
    db.exec(`CREATE TABLE IF NOT EXISTS ${GLOBALS} (name TEXT PRIMARY KEY)`)
    db.exec(`CREATE TABLE IF NOT EXISTS ${REDATED} (id TEXT PRIMARY KEY, was INTEGER NOT NULL)`)
    const trigger = (table: string, event: (typeof EVENTS)[number], body: string) =>
      db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS org_changes_${quoteIdent(table)}_${event} ` +
          `AFTER ${event.toUpperCase()} ON main.${quoteIdent(table)} ${event === 'update' ? whenChanged(db, table) : ''} BEGIN ${body} END`,
      )
    for (const [table, ids] of WATCHED) {
      for (const [event, rows] of [
        ['insert', ['new']],
        ['update', ['new', 'old']],
        ['delete', ['old']],
      ] as const) {
        const inserts = rows
          .flatMap(r => ids(r))
          // No conflict clause: an upsert's own ON CONFLICT overrides the
          // trigger's, so the trigger checks for the id itself.
          .map(
            ([expr, into]) =>
              `INSERT INTO ${into} (id) SELECT ${expr} WHERE ${expr} IS NOT NULL ` +
              `AND NOT EXISTS (SELECT 1 FROM ${into} WHERE id = ${expr});`,
          )
          .join(' ')
        trigger(table, event, inserts)
      }
    }
    for (const table of READ_WHOLE) {
      for (const event of EVENTS) {
        trigger(table, event, `INSERT INTO ${GLOBALS} (name) SELECT '${table}' WHERE NOT EXISTS (SELECT 1 FROM ${GLOBALS} WHERE name = '${table}');`)
      }
    }
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS org_redated AFTER UPDATE OF created_at ON main.blocks WHEN old.created_at IS NOT new.created_at ` +
        `BEGIN INSERT INTO ${REDATED} (id, was) SELECT old.id, old.created_at WHERE NOT EXISTS (SELECT 1 FROM ${REDATED} WHERE id = old.id); END`,
    )
    // A Library page whose entry goes leaves its month's file, as one whose
    // time moved does: a row an undo takes away for good is gone from the
    // index by the save, so its time is kept here as its entry goes, with
    // the block still there (take-away.ts deletes the places first).
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS org_unfiled AFTER DELETE ON main.placements WHEN old.parent_id = '${LIBRARY_BLOCK_ID}' ` +
        `BEGIN INSERT INTO ${REDATED} (id, was) SELECT b.id, b.created_at FROM main.blocks b WHERE b.id = old.block_id ` +
        `AND NOT EXISTS (SELECT 1 FROM ${REDATED} WHERE id = old.block_id); END`,
    )
    installTextByNames(db)
    this.anyChange = db.prepare(
      `SELECT EXISTS (SELECT 1 FROM ${CHANGES}) OR EXISTS (SELECT 1 FROM ${PARENTS}) OR EXISTS (SELECT 1 FROM ${GLOBALS})`,
    ).pluck()
    this.keys = definitionKeys(db)
  }

  /** Stop recording; the connection may close after. */
  uninstall(): void {
    for (const table of [...WATCHED.map(([t]) => t), ...READ_WHOLE]) {
      for (const event of EVENTS) {
        this.db.exec(`DROP TRIGGER IF EXISTS temp.org_changes_${quoteIdent(table)}_${event}`)
      }
    }
    this.db.exec('DROP TRIGGER IF EXISTS temp.org_redated')
    this.db.exec('DROP TRIGGER IF EXISTS temp.org_unfiled')
    uninstallTextByNames(this.db)
    this.anyChange = null
    for (const table of [CHANGES, PARENTS, GLOBALS, MOVED, TRASHED, LINKED, REDATED] as const) this.db.exec(`DROP TABLE IF EXISTS ${table}`)
    this.reset('the writer stopped')
  }

  /** Whether a write since the last render changed what the files hold. A writer not recording says so, since it can't tell. */
  changed(): boolean {
    return this.forced !== null || this.anyChange === null || this.anyChange.get() === 1
  }

  /**
   * Whether the catch-up's steps rendered holders, or finished a node, that
   * no render has taken (EA15b part 2e): a save has something of theirs to
   * land.
   */
  ahead(): boolean {
    return this.relabel.size > 0 || this.stepped.length > 0
  }

  /** The files the steps rendered that no save has taken, and their texts' length. */
  get aheadOf(): { files: number; chars: number } {
    let chars = 0
    for (const file of this.unsaved.values()) chars += file.length
    return { files: this.unsaved.size, chars }
  }

  /**
   * Whether a renamed node's holders still write its old name somewhere
   * (EA15b part 2c): its typing goes on, or the catch-up hasn't written them
   * all, the ones its steps rendered and no save has landed among them. What
   * reads the folder as a whole waits for it (the idle check, History's next
   * version, a rebuild from the files).
   */
  labelsBehind(): boolean {
    return labelsBehind(this.db) || this.ahead()
  }

  /** The tenure as the writer ended: another computer may write the holders a catch-up rendered, so the next tenure's starts again (#2062). */
  tenureEnded(): void {
    this.catching.clear()
  }

  /** Whether the catch-up has a step to take: a node no typing defers. */
  labelsDue(): boolean {
    return labelsDue(this.db).length > 0
  }

  /**
   * The next step of the catch-up (EA15b part 2d): one node's holders, as
   * many as the cost model fits (`planStep`), rendered into their headings'
   * files as the writer keeps them, with the node's name, and into no file
   * they are only placed in. It writes nothing (EA15b part 2e): the next
   * render takes every file the steps rendered, and the nodes whose last
   * holder a step rendered are that render's `labels`; such a node waits for
   * it, and later steps pass over it. A step that read a part of a node's
   * holders (`'gathered'`), the copy of a large file (`'read'`) or cut it by
   * heading (`'primed'`) renders nothing. Null when no holder is left to
   * render.
   */
  stepLabels(): LabelStep | null {
    const db = this.db
    const due = labelsDue(db)
    if (due.length === 0) return null
    const costs = this.steps.costs ?? STEP_COSTS
    const where = new IndexFiles(db)
    // A file's size is its record's, read once a step; with no record, nothing.
    let records: ReturnType<typeof readOrgFileRecords> | null = null
    const sizeOf = this.steps.sizeOf ?? ((path: string) => (records ??= readOrgFileRecords(db)).get(path)?.size ?? 0)
    const finished: Array<{ id: string; name: string | null; entry: Catching }> = []
    let marked = false as boolean
    let holdersRendered = 0
    let charsRendered = 0
    let landing = false
    const waiting = new Map(this.stepped.map(s => [s.id, s.entry]))
    for (const id of due) {
      const name = writtenName(db, id)
      let entry = this.catching.get(id)
      // Its last holder is rendered: it waits for the save that lands them.
      if (entry?.name === name && waiting.get(id) === entry) continue
      if (entry?.name !== name) {
        entry = { name, holders: null, gathered: [], after: 0, fields: false, resolved: 0, queues: new Map(), sorted: new Set(), steps: 0 }
        this.catching.set(id, entry)
        this.named.add(id)
        // The name this catch-up renders is one a holder's file may hold,
        // whatever render came before it (`labels_behind_names`).
        if (name !== null) statement(db, 'INSERT OR IGNORE INTO labels_behind_names (id, name) VALUES (?, ?)').run(id, name)
      }
      if (entry.holders === null) {
        // A step that marked or finished a node ends before another's read.
        if (marked || finished.length > 0) break
        const rows = gatherHolders(db, id, entry, costs)
        if (entry.holders === null || rows > costs.gatherInline) {
          this.lastRead = { rows, path: null, bytes: 0, chars: 0 }
          return 'gathered'
        }
      }
      const holders: string[] = entry.holders
      // The file each holder's heading is in, found a chunk a step before
      // any is rendered (E107): a month's holders are then rendered together.
      if (entry.resolved < holders.length) {
        if (marked || finished.length > 0) break
        const chunk = holders.slice(entry.resolved, entry.resolved + costs.resolveChunk)
        const files = where.headingFiles(chunk)
        for (let i = 0; i < chunk.length; i++) {
          // A holder no file writes (one in the trash) has nothing to catch up.
          const file = files[i]
          if (file === null || file === undefined) continue
          const queue = entry.queues.get(file)
          if (queue === undefined) entry.queues.set(file, [present(chunk[i])])
          else queue.push(present(chunk[i]))
        }
        entry.resolved += chunk.length
        if (entry.resolved < holders.length || chunk.length > costs.gatherInline) {
          this.lastRead = { rows: chunk.length, path: null, bytes: 0, chars: 0 }
          return 'gathered'
        }
      }
      // A large month: a Library month too large to read, cut and render in one step.
      const large = (path: string) => rendersByPages(path) && tooLargeForAStep(sizeOf(path), costs)
      const unit = this.nextUnit(entry, large)
      // The month in progress, none of whose holders are this node's left: it lands first.
      if (unit === 'land') {
        landing = true
        break
      }
      // A node's first rendering steps read cold: they take fewer holders (EA15b part 2e).
      const now = entry.steps >= 2 ? costs : { ...costs, maxHolders: Math.min(costs.maxHolders, costs.firstHolders << entry.steps) }
      const take = unit === null ? [] : this.takeOf(entry, unit, now)
      const next = () => take.values()
      // A file with no copy to start from renders whole, as if held.
      const whole = new Set<string>()
      // A Library month held with its text renders its holders' pages alone
      // (E107); one with no copy to start from renders whole, as any file.
      const fileOf = (path: string) => ({
        mb: sizeOf(path) / 1_048_576,
        held: this.held.has(path) || whole.has(path),
        byPages: rendersByPages(path) && this.held.get(path)?.empty === false,
      })
      let plan = planStep(next(), fileOf, now)
      while (plan.kind === 'prime') {
        const path = plan.path
        if (this.readAhead?.path === path) {
          const file = new HeldFile(db, path, this.readAhead.text)
          this.keep([file])
          this.lastRead = { rows: 0, path, bytes: sizeOf(path), chars: 0 }
          this.readAhead = null
          return 'primed'
        }
        const text = this.base(path)
        if (text !== null) {
          this.readAhead = { path, text }
          this.lastRead = { rows: 0, path, bytes: sizeOf(path), chars: 0 }
          return 'read'
        }
        whole.add(path)
        plan = planStep(next(), fileOf, now)
      }
      // The holders taken leave their queues, in the order they were offered.
      let left = plan.taken
      for (const path of unit === null ? [] : unit.paths) {
        const queue = present(entry.queues.get(path))
        const n = Math.min(left, queue.length)
        queue.splice(0, n)
        left -= n
      }
      let holdersMarked = 0
      let drawn = 0
      const rendering: HeldFile[] = []
      for (const [path, ids] of plan.byFile) {
        if (ids.length === 0) continue
        holdersMarked += ids.length
        // The file an earlier step rendered, the one the writer holds, or a
        // start from the text its last save wrote.
        const file = this.unsaved.get(path) ?? this.held.get(path) ?? this.start(path, noChanges())
        file.heard({ blocks: new Set(ids), unreached: new Set(), library: false, definitions: false })
        const before = this.relabel.get(path)
        if (before === undefined) this.relabel.set(path, [...ids])
        else before.push(...ids)
        rendering.push(file)
      }
      if (rendering.length > 0) {
        // A Library month renders its holders' pages alone (E107); a file a
        // render alone can't scope: the next render takes the folder whole.
        const rendered = renderSteps(rendering)
        if (rendered === null) this.reset("a file a render alone can't scope")
        else {
          this.stepsBy.pages += rendered.byPages
          this.stepsBy.whole += rendered.whole
          drawn = rendered.chars
          for (const file of rendering) this.unsaved.set(file.path, file)
          this.keep(rendering)
        }
      }
      if (entry.resolved >= holders.length && [...entry.queues.values()].every(queue => queue.length === 0)) finished.push({ id, name, entry })
      // A month whose holders are all rendered lands, and is let go, before another's start.
      if (unit !== null && unit.month !== null && holdersMarked > 0) {
        this.month = unit.month
        this.monthDone = (entry.queues.get(unit.month)?.length ?? 0) === 0
      }
      // A step renders one node's holders.
      if (holdersMarked > 0) {
        marked = true
        holdersRendered = holdersMarked
        charsRendered = drawn
        entry.steps++
        break
      }
    }
    this.stepped = [...this.stepped, ...finished]
    if (!marked && finished.length === 0) return landing ? 'landing' : null
    this.lastRead = { rows: holdersRendered, path: null, bytes: 0, chars: charsRendered }
    return 'rendered'
  }

  /**
   * The files a step takes `entry`'s holders from next (E107): the large
   * month in progress while it has any; else the small files, several a
   * step as the plan takes them; else the next large month. 'land' while
   * the month in progress has none of them and waits for its landing; null
   * with no holder left. 'land' too while files are ahead and a large month is next.
   */
  private nextUnit(entry: Catching, large: (path: string) => boolean): { paths: string[]; month: string | null } | 'land' | null {
    if (this.month !== null) {
      if ((entry.queues.get(this.month)?.length ?? 0) > 0) return { paths: [this.month], month: this.month }
      if (this.unsaved.has(this.month)) return 'land'
      this.month = null
      this.monthDone = false
    }
    const small = [...entry.queues].filter(([path, queue]) => queue.length > 0 && !large(path)).map(([path]) => path)
    if (small.length > 0) return { paths: small, month: null }
    // The small files ahead land before a large month starts (E107): they keep the second's cadence, and the month lands alone.
    if (this.unsaved.size > 0 && [...entry.queues.values()].some(queue => queue.length > 0)) return 'land'
    for (const [path, queue] of entry.queues) if (queue.length > 0) return { paths: [path], month: path }
    return null
  }

  /**
   * The holders a step offers the plan from `unit` (E107). A Library month
   * held with its text offers them by page, the pages first ordered by
   * their place in the month: one page's holders share a step, and the
   * pages offered stop before their characters pass `stepChars`, one page
   * at least.
   */
  private takeOf(entry: Catching, unit: { paths: string[]; month: string | null }, costs: StepCosts): Array<{ holder: string; file: string }> {
    const take: Array<{ holder: string; file: string }> = []
    const month = unit.month
    const file = month === null ? undefined : (this.unsaved.get(month) ?? this.held.get(month))
    if (month === null || file === undefined || file.empty || !file.byPages) {
      for (const path of unit.paths) {
        for (const holder of present(entry.queues.get(path))) {
          if (take.length >= costs.maxHolders) return take
          take.push({ holder, file: path })
        }
      }
      return take
    }
    const queue = present(entry.queues.get(month))
    if (!entry.sorted.has(month)) {
      const order = new Map(queue.map(holder => [holder, Math.min(...file.pagesOf(holder).map(p => p.at), Infinity)]))
      queue.sort((a, b) => present(order.get(a)) - present(order.get(b)))
      entry.sorted.add(month)
    }
    const pages = new Set<number>()
    let chars = 0
    for (const holder of queue) {
      if (take.length >= costs.maxHolders) break
      const fresh = file.pagesOf(holder).filter(p => !pages.has(p.at))
      const more = fresh.reduce((n, p) => n + p.chars, 0)
      if (pages.size > 0 && fresh.length > 0 && chars + more > costs.stepChars) break
      for (const p of fresh) pages.add(p.at)
      chars += more
      take.push({ holder, file: month })
    }
    return take
  }

  /**
   * Whether what the steps rendered lands now, whatever the cadence (E107):
   * the month in progress has all its holders rendered, or the pages kept
   * ahead pass `landChars`.
   */
  landOwed(): boolean {
    if (this.month === null || !this.unsaved.has(this.month)) return false
    if (this.monthDone) return true
    let chars = 0
    for (const file of this.unsaved.values()) chars += file.pagesAhead
    return chars > (this.steps.costs ?? STEP_COSTS).landChars
  }

  /**
   * Whether what the steps rendered lands now (`landNow`): a large month the
   * steps work on at their end or past `landChars` alone (E107); anything
   * else `waitedMs` after the first step that rendered since the last
   * landing, at eight files ahead, or when `landOwed` says so.
   */
  landDue(waitedMs: number): boolean {
    const month = this.month !== null && this.unsaved.has(this.month)
    return landNow({ files: this.unsaved.size, month, owed: this.landOwed() }, waitedMs)
  }

  /** The files the writer holds now, the ones the steps rendered among them: the tests read them. */
  get holding(): string[] {
    return [...this.held.keys()]
  }

  /** What the last step read or rendered: holders' rows, or a file and its bytes; a rendering step's characters rendered. */
  get stepRead(): { rows: number; path: string | null; bytes: number; chars: number } {
    return this.lastRead
  }

  /**
   * A render landed in the files: the nodes it wrote every holder of leave
   * `labels_behind`, unless their name moved since, or a typing defers it.
   */
  landed(labels: LabelsWritten): void {
    const db = this.db
    for (const { id, name, entry } of labels) {
      if (entry !== null && this.catching.get(id) !== entry) continue
      if (deferredLabelsFrom(db, id) !== undefined || writtenName(db, id) !== name) continue
      // Its names go with it (EA15b part 2d).
      clearBehind(db, id)
      this.catching.delete(id)
    }
  }

  /**
   * The next render takes `paths` too, and the trash file whole: the files a
   * computer held back while another wrote them (EA13b,
   * docs/plans/ea13-devices-in-sync.md, §6), written once it holds the role.
   * Without `trash`, the files alone.
   */
  touch(paths: Iterable<string>, trash = true): void {
    this.forced = { paths: new Set([...(this.forced?.paths ?? []), ...paths]), trash: trash || this.forced?.trash === true }
  }

  /**
   * Hold each of `paths` from the text its last save wrote, before a reload
   * moves its copy to the file as found (EA15b part 4, E50): the save after
   * the reload renders the headings it wrote and takes the rest from that
   * text, where a file with no copy to start from renders whole. `baseOf`
   * gives the text, null for a file with none. A file the writer holds, or
   * one a step rendered, is the newer; with a whole render owed, nothing is
   * held.
   */
  prime(paths: Iterable<string>, baseOf: (path: string) => string | null = this.base): void {
    if (this.coldReason !== null) return
    for (const path of paths) {
      if (this.held.has(path) || this.unsaved.has(path)) continue
      const base = baseOf(path)
      if (base !== null) this.held.set(path, new HeldFile(this.db, path, base))
    }
  }

  /**
   * The files the writes since the last render reach (`touchedFiles`), read
   * without taking them, with the files the next render is asked to take;
   * null when that render takes the whole folder. A reload reads the other
   * files as Aleph last wrote them: an unsaved edit counts only where it
   * reaches (EA15b part 4, E52).
   */
  reaching(): Set<string> | null {
    if (this.coldReason !== null) return null
    const recorded = this.peek()
    if (recorded.changed.length > FULL_RENDER_FLOOR) return null
    const reached = touchedFiles(this.db, recorded, this.keys)
    return new Set([...reached.paths, ...(this.forced?.paths ?? [])])
  }

  /** The next render takes the whole folder: after a write that failed, or a check that found the files and the index apart. */
  reset(reason: string): void {
    this.coldReason = reason
    this.readAhead = null
    this.month = null
    this.monthDone = false
    // What the steps rendered is rendered again with everything else.
    this.unsaved.clear()
  }

  /**
   * The texts of the files the writes since the last render reached. With
   * `bounds` (EA15b part 3), a render that would reach more files than they
   * allow renders nothing: the writer takes back what it drained
   * (`giveBack`) and answers null, for the save to render in the jobs process.
   * `keepMonth`, for a save nothing waits for: a large month the steps work on stays ahead, unless its landing is owed or the writes reach its file (E107).
   */
  render(bounds: SaveBounds, keepMonth?: boolean): RenderedOrg | null
  render(bounds?: undefined, keepMonth?: boolean): RenderedOrg
  render(bounds?: SaveBounds, keepMonth = false): RenderedOrg | null {
    const db = this.db
    const recorded = this.drain()
    // The name each listed node's holders take from this render on is one
    // their files may hold (EA15b part 2d, `labels_behind_names`).
    recordWrittenNames(db)
    const forced = this.forced
    this.forced = null
    // A copy read ahead is from before this save.
    this.readAhead = null
    // A catch-up whose node's name moved starts again: the holders written
    // so far took the name before (EA15b part 2c).
    for (const [id, entry] of this.catching) if (writtenName(db, id) !== entry.name) this.catching.delete(id)
    const stepped = this.stepped
    this.stepped = []
    // What the catch-up's steps rendered: each holder's heading file is this
    // save's, as the step left it, having heard its own holders alone. Their
    // place didn't change, so they join what the writes touched and stay out
    // of what the files are asked about.
    const relabel = this.relabel
    this.relabel = new Map()
    const named = this.named
    this.named = new Set()
    // A save nothing waits for leaves the large month the steps work on ahead, its landing not owed (E107).
    let kept = keepMonth && this.coldReason === null && this.month !== null && !this.landOwed() ? (this.unsaved.get(this.month) ?? null) : null
    const unsaved = this.unsaved
    this.unsaved = new Map()
    const relabelled = [...relabel.values()].flat()
    const touched: Touched = {
      blocks: relabelled.length === 0 && named.size === 0 ? recorded.changed : [...recorded.changed, ...relabelled, ...named],
      parents: recorded.parents,
      globals: recorded.globals || forced?.trash === true,
    }
    const counts = { read: recorded.changed.length + relabelled.length, lists: recorded.parents.length }
    if (
      this.coldReason === null &&
      recorded.changed.length > FULL_RENDER_FLOOR &&
      recorded.changed.length > (statement(db, 'SELECT COUNT(*) FROM blocks', { pluck: true }).get() as number) * FULL_RENDER_SHARE
    ) {
      this.coldReason = `${recorded.changed.length} blocks changed`
    }
    if (this.coldReason === null) {
      const reached = touchedFiles(db, recorded, this.keys)
      const paths = forced === null ? reached.paths : new Set([...reached.paths, ...forced.paths])
      // Unless the writes reach the month: their save writes it, with its pages.
      if (kept !== null && paths.has(kept.path)) kept = null
      for (const path of relabel.keys()) if (path !== kept?.path) paths.add(path)
      // Past what one save renders here: everything this render took goes
      // back as it was, for the save's ask (`away`).
      if (bounds !== undefined && pastBounds(db, paths, bounds)) {
        this.forced = forced
        this.stepped = stepped
        this.relabel = relabel
        this.named = named
        this.unsaved = unsaved
        this.giveBack({ recorded, keys: null, forced: [], deferred: [] })
        return null
      }
      this.keys = reached.keys
      // Every kept file hears what the writes named, reached or not: what
      // it read from the index may have changed all the same.
      for (const file of this.held.values()) file.heard(reached.changes)
      // A file a step rendered is the one the writer holds (`keep`).
      const rendering = [...paths].map(path => unsaved.get(path) ?? this.held.get(path) ?? this.start(path, reached.changes))
      // Nothing was written since the steps rendered: their texts stand.
      const pure =
        forced === null &&
        !recorded.globals &&
        recorded.changed.length + recorded.parents.length + recorded.moved.length + recorded.trashed.length + recorded.linked.length + recorded.redated.length === 0
      const stands = new Set<HeldFile>()
      if (pure) for (const file of rendering) if (unsaved.get(file.path) === file) stands.add(file)
      // Otherwise each is rendered again by heading with what it heard, as any kept file is.
      const again = renderHeld(rendering.filter(file => !stands.has(file)))
      let files: Map<string, OrgText | null> | null =
        again === null ? null : new Map(rendering.map(file => [file.path, stands.has(file) ? file.taken() : (again.get(file.path) ?? null)]))
      // A month's file that went or came may take its year's with it.
      if (files !== null) {
        const more = yearsOf(files, readOrgFileRecords(db))
          .filter(path => !present(files).has(path))
          .map(path => this.held.get(path) ?? this.start(path, reached.changes))
        const yearsRendered = more.length === 0 ? new Map() : renderHeld(more)
        if (yearsRendered === null) files = null
        else {
          for (const [path, text] of yearsRendered) files.set(path, text)
          rendering.push(...more)
        }
      }
      if (files !== null) {
        if (kept !== null) this.holdBack(kept, relabel.get(kept.path) ?? [], stepped)
        this.keep(rendering)
        const cuts = new Map(rendering.filter(file => !file.empty).map(file => [file.path, file] as const))
        // The month whose holders are all rendered has landed: it is let go,
        // and the next month starts (E107).
        if (this.month !== null && this.monthDone && unsaved.has(this.month)) {
          this.held.delete(this.month)
          this.month = null
          this.monthDone = false
        }
        return {
          files,
          whole: false,
          carries: new FilesCarry(db, files, cuts),
          asked: reached.asked,
          moved: reached.moved,
          full: null,
          ...counts,
          rendered: files.size,
          rows: rendering.reduce((n, file) => n + file.read.rows, 0),
          touched,
          labels: kept === null ? stepped : [],
        }
      }
      this.coldReason = 'a file a render alone can\'t scope'
    }
    const full = this.coldReason
    this.coldReason = null
    this.held.clear()
    this.unsaved.clear()
    this.month = null
    this.monthDone = false
    this.keys = definitionKeys(db)
    // Every holder is written: each node no typing defers is caught up.
    this.catching.clear()
    const labels = labelsDue(db).map(id => ({ id, name: writtenName(db, id), entry: null }))
    const rendered = renderFolder(db)
    return {
      files: rendered.files,
      whole: true,
      carries: rendered.written,
      asked: null,
      moved: [],
      full,
      ...counts,
      rendered: rendered.files.size,
      rows: null,
      // Whatever reads this writer's renders reads everything again too.
      touched: { ...touched, globals: true },
      labels,
    }
  }

  /**
   * A file the writer doesn't hold, from the text its last save wrote when
   * there is one, hearing what this save's writes named: that text is from
   * before them.
   */
  private start(path: string, changes: WalkChanges): HeldFile {
    const file = new HeldFile(this.db, path, this.base(path))
    file.heard(changes)
    return file
  }

  /**
   * Keep the files just rendered, the last written last, within the bounds:
   * `heldFiles` files, and `HELD_TEXT` of text among the ones written before
   * this save (EA15b part 2c). A file let go starts again from the text its
   * save wrote: what the writes since named, which it hadn't rendered, its
   * text didn't need.
   *
   * `heldFiles` counts the files no step holds (EA15b part 2e): every file a
   * step rendered stays until a save takes it, whatever the bound. Counted
   * with them, four files ahead filled it, and a large file a step had just
   * cut (`'primed'`) was the one let go: the next step read and cut it
   * again, without end. After a save no file is ahead, so its keep counts
   * every file, as before.
   */
  private keep(rendered: readonly HeldFile[]): void {
    const now = new Set<string>()
    for (const file of rendered) {
      this.held.delete(file.path)
      this.held.set(file.path, file)
      now.add(file.path)
    }
    let before = 0
    /** The files no step holds: the ones `heldFiles` bounds. */
    let others = 0
    for (const [path, file] of this.held) {
      if (!now.has(path)) before += file.length
      if (this.unsaved.get(path) !== file) others++
    }
    for (const [path, file] of this.held) {
      const last = this.held.size === 1
      const older = !now.has(path)
      // A file a step rendered stays until a save takes it: one let go would
      // start again from its copy, and lose the rows rendered into it.
      if (this.unsaved.get(path) === file) continue
      if (!last && (others > this.heldFiles || file.owed > HELD_OWED || file.empty || (older && before > HELD_TEXT))) {
        this.held.delete(path)
        others--
        if (older) before -= file.length
      }
    }
  }

  /**
   * A large month a save left ahead (`render`'s `keepMonth`, E107): still the
   * steps', with the holders they rendered into it, and the nodes they
   * finished waiting for its landing.
   */
  private holdBack(month: HeldFile, holders: string[], stepped: LabelsWritten): void {
    this.unsaved.set(month.path, month)
    this.relabel.set(month.path, holders)
    this.stepped = stepped
  }

  /**
   * How many blocks and lists the writes since the last render named (EA15b
   * part 3): a save past a bound renders in the jobs process. Counted from
   * the triggers' tables, before any render.
   */
  waiting(): number {
    if (this.anyChange === null) return 0
    return statement(
      this.db,
      `SELECT (SELECT COUNT(*) FROM ${CHANGES}) + (SELECT COUNT(*) FROM ${PARENTS}) + (SELECT COUNT(*) FROM ${MOVED}) + (SELECT COUNT(*) FROM ${TRASHED})`,
      { pluck: true },
    ).get() as number
  }

  /**
   * A large save's ask (EA15b part 3, docs/plans/ea15-the-budgets.md,
   * decisions 22 and 27): what the triggers recorded, for the jobs process
   * to render. The writer lets go of every file it kept, whose texts that
   * save replaces or whose reads it may change, and of what a catch-up's
   * steps rendered: the catch-up starts each listed node again after the
   * landing. Null when the next render takes the folder whole, which stays
   * on the main process.
   */
  away(): SaveAsk | null {
    if (this.coldReason !== null) return null
    const recorded = this.drain()
    // The names the job's render writes for the listed nodes, as a render here records them.
    recordWrittenNames(this.db)
    const forced = this.forced
    this.forced = null
    this.readAhead = null
    this.month = null
    this.monthDone = false
    this.unsaved.clear()
    this.relabel = new Map()
    this.stepped = []
    this.named = new Set()
    this.catching.clear()
    this.held.clear()
    return {
      // The forced files come with the trash file whole, as the tables read whole do.
      recorded: forced?.trash === true ? { ...recorded, globals: true } : recorded,
      keys: this.keys === null ? null : [...this.keys],
      forced: [...(forced?.paths ?? [])],
      deferred: deferredLabels(this.db),
    }
  }

  /** The jobs process rendered a large save, and it landed: the definitions' keys as it read them. */
  tookAway(keys: ReadonlyArray<readonly [string, string]>): void {
    this.keys = new Map(keys)
  }

  /**
   * A large save's ask, back in the triggers' tables: its job was stopped,
   * or failed, or the render that drained it found it past its bounds. The
   * next render reads it with whatever the writes since recorded. A time a
   * block had before the ask replaces a later one: the first is the file it
   * was last written in.
   */
  giveBack(asked: SaveAsk): void {
    const db = this.db
    const { recorded } = asked
    const back = (table: string, ids: readonly string[]) => {
      const insert = statement(db, `INSERT OR IGNORE INTO ${quoteIdent(table)} (id) VALUES (?)`)
      for (const id of ids) insert.run(id)
    }
    back(CHANGES, recorded.changed)
    back(PARENTS, recorded.parents)
    back(MOVED, recorded.moved)
    back(TRASHED, recorded.trashed)
    back(LINKED, recorded.linked)
    const redated = statement(db, `INSERT OR REPLACE INTO ${REDATED} (id, was) VALUES (?, ?)`)
    for (const { id, was } of recorded.redated) redated.run(id, was)
    if (recorded.globals) statement(db, `INSERT OR IGNORE INTO ${GLOBALS} (name) VALUES ('tag_properties')`).run()
    if (asked.forced.length > 0) this.touch(asked.forced)
  }

  /** Read what the triggers recorded, and leave it. */
  private peek(): Recorded {
    const db = this.db
    const ids = (table: string) => statement(db, `SELECT id FROM ${quoteIdent(table)}`, { pluck: true }).all() as string[]
    return {
      changed: ids(CHANGES),
      parents: ids(PARENTS),
      globals: statement(db, `SELECT EXISTS (SELECT 1 FROM ${GLOBALS})`, { pluck: true }).get() === 1,
      moved: ids(MOVED),
      trashed: ids(TRASHED),
      linked: ids(LINKED),
      redated: statement(db, `SELECT id, was FROM ${REDATED}`).all() as Array<{ id: string; was: number }>,
    }
  }

  /** Read and clear what the triggers recorded. */
  private drain(): Recorded {
    const db = this.db
    const recorded = this.peek()
    for (const table of [CHANGES, PARENTS, GLOBALS, MOVED, TRASHED, LINKED, REDATED] as const) statement(db, `DELETE FROM ${table}`).run()
    return recorded
  }
}

/** Whether a render of `paths` passes what one save renders on the main process: more files, or several whose recorded sizes pass the bytes. */
function pastBounds(db: Database, paths: ReadonlySet<string>, bounds: SaveBounds): boolean {
  if (paths.size > bounds.files) return true
  if (paths.size < 2) return false
  const records = readOrgFileRecords(db)
  let bytes = 0
  for (const path of paths) bytes += records.get(path)?.size ?? 0
  return bytes > bounds.bytes
}

/** The nodes in `labels_behind` whose name the files can take now, in the order they were listed: no typing defers it. */
function labelsDue(db: Database): string[] {
  const ids = statement(db, 'SELECT id FROM labels_behind ORDER BY rowid', { pluck: true }).all() as string[]
  return ids.filter(id => deferredLabelsFrom(db, id) === undefined)
}

/** Whether the index lists a renamed node whose holders' files keep its old name (EA15b part 2c). */
export function labelsBehind(db: Database): boolean {
  return statement(db, 'SELECT EXISTS (SELECT 1 FROM labels_behind)', { pluck: true }).get() === 1
}

/**
 * A part of the holders of the values whose label follows `id`, read into
 * `entry` by value rowid: chunks of `gatherChunk` rows, `gatherRows` a call
 * at most. A definition's holders of its field follow, by field rowid: each
 * writes its name as its property heading's title (docs/plans/fields-as-rows.md,
 * decision 7). Once a chunk comes back short the list is whole: `entry.holders`
 * is set, in order of making, then by id, each holder once. A Library
 * page's file is its month of making, so a large file is caught up in one
 * run of steps and stays held. A value added between two calls needs no
 * place in the list: its own write marks its holder, and that save writes
 * the name. Returns the rows read.
 */
function gatherHolders(db: Database, id: string, entry: Catching, costs: StepCosts): number {
  const chunk = statement(
    db,
    'SELECT v.rowid AS r, bp.block_id AS id, COALESCE(b.created_at, 0) AS made ' +
      'FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
      'LEFT JOIN blocks b ON b.id = bp.block_id ' +
      "WHERE v.ref_block_id = ? AND v.value = '' AND v.rowid > ? ORDER BY v.rowid LIMIT ?",
  )
  const fields = statement(
    db,
    'SELECT bp.rowid AS r, bp.block_id AS id, COALESCE(b.created_at, 0) AS made ' +
      'FROM block_properties bp LEFT JOIN blocks b ON b.id = bp.block_id ' +
      'WHERE bp.property_id = ? AND bp.rowid > ? AND EXISTS (SELECT 1 FROM block_property_values v WHERE v.property_id = bp.id) ' +
      'ORDER BY bp.rowid LIMIT ?',
  )
  let read = 0
  let ended = false
  while (read < costs.gatherRows && !ended) {
    const rows = (entry.fields ? fields : chunk).all(id, entry.after, costs.gatherChunk) as Array<{ r: number; id: string; made: number }>
    for (const row of rows) entry.gathered.push({ id: row.id, made: row.made })
    read += rows.length
    if (rows.length > 0) entry.after = present(rows[rows.length - 1]).r
    if (rows.length < costs.gatherChunk) {
      if (!entry.fields && statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true }).get(id) !== undefined) {
        entry.fields = true
        entry.after = 0
      } else ended = true
    }
  }
  if (!ended) return read
  entry.gathered.sort((a, b) => a.made - b.made || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const seen = new Set<string>()
  const holders: string[] = []
  for (const row of entry.gathered) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    holders.push(row.id)
  }
  entry.holders = holders
  entry.gathered = []
  return read
}

/** The files a save renders, the blocks it asks about, and the definitions' keys it compared. */
export interface Reached {
  paths: Set<string>
  /** Every block whose place in the files the writes may have changed. */
  asked: string[]
  /** The blocks whose places or trash entry changed. */
  moved: string[]
  keys: Map<string, string>
  /** What the kept files read again. */
  changes: WalkChanges
}

/**
 * The files the recorded writes reach, as the writer's model found them
 * when it held the workspace (P2's `patch`), each fact read from the index.
 * A block's files are the file its heading is in and the files its places
 * are written in, after the writes; the file a block left is its old
 * parent's, which the triggers record. Beside the blocks the writes named:
 *
 * - what lies under a block whose places changed, placed elsewhere too: its
 *   home may be another place now (a block into the trash, or out of it);
 * - the holders of a value whose facts changed: a value written on its
 *   line reads its row, its places, its children and the links into it;
 * - a date whose links in changed: an empty one is written while linked;
 * - the holders a definition's new drawer key moves;
 * - a tag whose task setting names a changed block: its heading writes the
 *   field's and the options' names;
 * - a Library page's month, after it left the Library or its time changed;
 * - a date's own file, after it moved, and a year's months' files.
 *
 * `org-writer.test.ts`'s walk holds every file, after each save, to a full
 * render: a fact a heading's text reads from another block joins here.
 */
export function touchedFiles(db: Database, recorded: Recorded, keysBefore: Map<string, string> | null): Reached {
  const where = new IndexFiles(db)
  const json = (ids: Iterable<string>) => JSON.stringify([...ids])
  const paths = new Set<string>()
  const add = (path: string | null) => {
    if (path !== null) paths.add(path)
  }
  const blocks = new Set(recorded.changed)
  // A tag's task setting writes its field and its two options as links with
  // their names, on the tag's heading: `:TASK_FIELD:`, `:TASK_DONE:` and
  // `:TASK_TODO:` (F1, EA15b part 2d).
  if (recorded.changed.length > 0) {
    for (const id of statement(db, 'SELECT tag_id FROM tag_tasks WHERE field_id IN (SELECT value FROM json_each(@ids)) ' +
          'OR done_id IN (SELECT value FROM json_each(@ids)) OR todo_id IN (SELECT value FROM json_each(@ids))', { pluck: true })
      .all({ ids: json(recorded.changed) }) as string[]) {
      blocks.add(id)
    }
  }
  // A block's `:TEMPLATE_DELETED:` line reads the text of each Template row
  // it names (docs/plans/template-rows-you-delete.md).
  if (recorded.changed.length > 0) {
    for (const id of statement(db, 'SELECT block_id FROM block_template_declines WHERE source_id IN (SELECT value FROM json_each(?))', { pluck: true })
      .all(json(recorded.changed)) as string[]) {
      blocks.add(id)
    }
  }
  // The lists that changed: the triggers', and those a block into or out of
  // the trash left or joined, its places' parents.
  const lists = new Set(recorded.parents)
  if (recorded.trashed.length > 0) {
    for (const id of statement(db, 'SELECT DISTINCT parent_id FROM placements WHERE block_id IN (SELECT value FROM json_each(?)) AND parent_id IS NOT NULL', { pluck: true })
      .all(json(recorded.trashed)) as string[]) {
      lists.add(id)
    }
  }

  // What lies under a block whose places changed, a value with no row of its own under its holders (#1930):
  // its reach may have changed, and one placed elsewhere too may have its home there now.
  const unreached = new Set([...recorded.moved, ...recorded.trashed])
  if (unreached.size > 0) {
    for (const r of statement(db, `WITH RECURSIVE seed(id) AS (SELECT value FROM json_each(?)), under(id) AS (${rowsBelowArm('seed')} UNION ${ownFieldsBelowArm('seed')} ` +
          `UNION ${rowsBelowArm('under')} UNION ${ownFieldsBelowArm('under')}) ` +
          'SELECT id, (SELECT COUNT(*) FROM placements q WHERE q.block_id = under.id AND q.parent_id IS NOT NULL) AS places FROM under')
      .all(json(unreached)) as Array<{ id: string; places: number }>) {
      unreached.add(r.id)
      if (r.places > 1) blocks.add(r.id)
    }
  }

  // The links a block into or out of the trash makes stop or start counting.
  const linked = new Set(recorded.linked)
  if (recorded.trashed.length > 0) {
    for (const id of statement(db, 'SELECT target FROM block_links WHERE source_id IN (SELECT value FROM json_each(?))', { pluck: true })
      .all(json(recorded.trashed)) as string[]) {
      linked.add(id)
    }
  }

  // A definition whose drawer key changed moves the keys of the holders that
  // name it in `:HIDDEN:` or a view. A renamed one's holders' property
  // headings write its name and catch up by steps, as a value's label does
  // (v44, `gatherHolders`): the heading's link names it by its id
  // throughout, whatever its label says (docs/plans/leaner-files.md). One into or out of the trash leaves its holders'
  // headings as they were (backlog #1366); one gone for good reaches them through its rows (`fieldsOfGoneDefinitions`).
  const keys = keysBefore === null || blocks.size > 0 ? definitionKeys(db) : keysBefore
  let definitions = false
  if (keysBefore !== null && keys !== keysBefore) {
    const moved = [...new Set([...keysBefore.keys(), ...keys.keys()])].filter(id => keysBefore.get(id) !== keys.get(id))
    definitions = moved.length > 0
    if (moved.length > 0) {
      const named = json(moved)
      for (const id of statement(db, 'SELECT block_id FROM block_hidden_fields WHERE property_id IN (SELECT value FROM json_each(@named)) ' +
            'UNION SELECT v.block_id FROM block_views v, json_each(@named) d ' +
            'WHERE v.sort_property_id = d.value OR v.group_property_id = d.value OR instr(v.show_fields, d.value) > 0', { pluck: true })
        .all({ named }) as string[]) {
        blocks.add(id)
      }
    }
  }

  // The holders of a value whose facts changed: only a value with no place
  // is written in full, in its first holder's Properties outline, and one
  // whose places changed may have just lost or gained its last. And the
  // values with no place a changed holder holds, whose heading may move to
  // another holder (docs/plans/fields-as-rows.md). The nodes are picked
  // first, by what depends on them alone, so a node many values name with a
  // place of its own reads none of its holders (EA15b part 9: 10.2 ms
  // against 0.02 at 500k, a node 56,484 values name).
  for (const id of statement(db, 'WITH f(id) AS (SELECT j.value FROM json_each(@facts) j WHERE j.value IN (SELECT value FROM json_each(@moved)) ' +
        'OR NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = j.value AND p.parent_id IS NOT NULL)) ' +
        'SELECT DISTINCT bp.block_id FROM f CROSS JOIN block_property_values v ON v.ref_block_id = f.id ' +
        'JOIN block_properties bp ON bp.id = v.property_id', { pluck: true })
    .all({ facts: json([...blocks, ...linked, ...lists]), moved: json(recorded.moved) }) as string[]) {
    blocks.add(id)
  }
  for (const id of statement(db, 'SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
        'WHERE bp.block_id IN (SELECT value FROM json_each(?)) AND v.ref_block_id IS NOT NULL ' +
        'AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = v.ref_block_id AND p.parent_id IS NOT NULL)', { pluck: true })
    .all(json(recorded.changed)) as string[]) {
    blocks.add(id)
  }

  for (const id of blocks) {
    add(where.headingFile(id))
    for (const path of where.placeFiles(id)) paths.add(path)
  }
  for (const parent of lists) add(parent === ROOT_BLOCK_ID ? HOME_FILE : where.headingFile(parent))
  // An empty date is written while something links to it.
  for (const id of linked) {
    const path = where.headingFile(id)
    if (path?.startsWith('calendar/')) paths.add(path)
  }
  // A page that left the Library, or whose time moved, leaves its month.
  if (lists.has(LIBRARY_BLOCK_ID)) {
    const created = statement(db, 'SELECT id, created_at FROM blocks WHERE id IN (SELECT value FROM json_each(?))').all(json(recorded.changed)) as Array<{
      id: string
      created_at: number
    }>
    for (const r of created) paths.add(libraryFile(r.created_at, readIndexZone(db)))
  }
  for (const r of recorded.redated) paths.add(libraryFile(r.was, readIndexZone(db)))
  // A date that moved leaves the file it started, and a year its months'.
  if (recorded.moved.length > 0) {
    const text = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
    const children = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true })
    for (const id of recorded.moved) {
      const content = (text.get(id) as string | undefined) ?? ''
      const month = readMonthHeading(content)
      if (month !== null) paths.add(monthFile(month.y, month.m))
      const y = readYearHeading(content)
      if (y === null) continue
      paths.add(yearFile(y))
      for (const child of children.all(id) as string[]) {
        const m = readMonthHeading((text.get(child) as string | undefined) ?? '')
        if (m !== null && m.y === y) paths.add(monthFile(y, m.m))
      }
    }
  }
  if (recorded.globals) for (const path of WHOLE_FILES) paths.add(path)

  // The blocks whose place in the files may have changed, with the dates
  // above each: a day emptied may empty its month, and a month its year.
  const asked = new Set([...blocks, ...linked, ...lists, ...recorded.trashed])
  if (asked.size > 0) {
    for (const id of statement(db, 'WITH RECURSIVE up(id, depth) AS (SELECT value, 0 FROM json_each(?) ' +
          'UNION SELECT p.parent_id, up.depth + 1 FROM up JOIN placements p ON p.block_id = up.id WHERE up.depth < 3 AND p.parent_id IS NOT NULL) ' +
          'SELECT id FROM up', { pluck: true })
      .all(json(asked)) as string[]) {
      asked.add(id)
    }
  }
  const changes: WalkChanges = {
    blocks: new Set([...blocks, ...linked, ...lists, ...recorded.trashed, ...recorded.moved]),
    unreached,
    library: lists.has(LIBRARY_BLOCK_ID) || recorded.redated.length > 0,
    definitions,
  }
  return { paths, asked: [...asked], keys, moved: recorded.moved, changes }
}
