// The rows the trash holds (EA4, docs/plans/ea4-trash-from-the-index.md).
//
// An entry of the trash is a trashed block: a row in `trash` with no
// `root_id`. Every row that hangs only under an entry is the trash's too,
// and has a row of its own naming the entry it went with (`root_id`), so
// every statement that leaves the trash out (`NOT IN trash`, about 200 of
// them) leaves it out too: References, reference counts, inverse relations,
// the Graph, as the outline already did. A row with a place outside the
// trash lives on, and so does everything under it.
//
// A value of an entry's fields is held as its rows are
// (docs/plans/values-as-places.md): a node that lives in a field of a
// trashed node, with the rows under it, goes with that node and comes back
// with it. A value a live node holds too, or one with a row outside the
// trash, lives on.
//
// The held rows are derived: `settleTrashHeld` brings them to what the
// entries hold now, from the placements and the fields' values, after
// anything that can change it (a trash or a restore, the session's writes
// that touch the trash, an open, a load). A held row's time is its entry's.

import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { liveAmong, reconcileSubtree } from './library-filing.js'
import type { Ctx } from './context.js'
import { present } from '@aleph/shared'
import { unlinkedColumn, valueFromColumn, type GraftedTrash } from '@aleph/org'
import { quoteIdent } from '../db/sql.js'

/** An entry's records as a graft of the trash file reads them (docs/plans/restore-puts-links-back.md). */
export type TrashRecords = Pick<GraftedTrash, 'unlinked' | 'from'>

/**
 * A seed of entries' trash rows from the trash file: each its time and its
 * records, the columns built by the helpers a session's writers use, so the
 * two match byte for byte. `replace`, for a reload, seeds over the index's.
 */
export function trashSeed(db: Database, records: TrashRecords, replace = false): (id: string, at: number) => void {
  const seed = statement(db, `INSERT ${replace ? 'OR REPLACE ' : ''}INTO trash (block_id, trashed_at, unlinked, value_from) VALUES (?, ?, ?, ?)`)
  return (id, at) => {
    seed.run(id, at, unlinkedColumn(records.unlinked.get(id) ?? null), valueFromColumn(records.from.get(id) ?? null))
  }
}

/** Whether two reads of the trash file give `id` different records. */
export function recordsDiffer(a: TrashRecords, b: TrashRecords, id: string): boolean {
  return (
    unlinkedColumn(a.unlinked.get(id) ?? null) !== unlinkedColumn(b.unlinked.get(id) ?? null) ||
    valueFromColumn(a.from.get(id) ?? null) !== valueFromColumn(b.from.get(id) ?? null)
  )
}

/** Each connection's watch, told when a settle has run, so the session's doesn't run it again. */
const watches = new WeakMap<Database, TrashHeldWatch>()

/**
 * Bring the held rows to what the entries hold: walked down from each entry
 * through its rows and its fields' values, a block no live block reaches,
 * and what is under it. A block two entries hold goes with the one the walk
 * meets first: rows before values, and a value by its holder's id.
 */
export function settleTrashHeld(db: Database): void {
  const entries = new Map(
    (statement(db, 'SELECT block_id, trashed_at FROM trash WHERE root_id IS NULL').all() as Array<{ block_id: string; trashed_at: number }>).map(
      (r) => [r.block_id, r.trashed_at],
    ),
  )
  const held = new Map<string, string>()
  const rowsOf = statement(
    db,
    'SELECT parent_id AS parent, block_id AS id FROM placements WHERE parent_id IN (SELECT value FROM json_each(?)) ORDER BY parent_id, position, rowid',
  )
  // Every value of their fields: the walk's `liveAmong` lets go of one a
  // live node holds, or one with a row outside the trash. In an order a
  // rebuilt index gives too.
  const valuesOf = statement(
    db,
    'SELECT bp.block_id AS parent, v.ref_block_id AS id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
      'WHERE bp.block_id IN (SELECT value FROM json_each(?)) AND v.ref_block_id IS NOT NULL ORDER BY bp.block_id, v.ref_block_id',
  )
  /** The frontier's rows, then the values of its fields. */
  const childrenOf = (parents: string): Array<{ parent: string; id: string }> => [
    ...(rowsOf.all(parents) as Array<{ parent: string; id: string }>),
    ...(valuesOf.all(parents) as Array<{ parent: string; id: string }>),
  ]
  // Each level: the frontier's children, then which of them live on.
  let frontier = new Map([...entries.keys()].map((id) => [id, id]))
  while (frontier.size > 0) {
    const candidates = new Map<string, string>()
    for (const { parent, id } of childrenOf(JSON.stringify([...frontier.keys()]))) {
      if (entries.has(id) || held.has(id) || candidates.has(id)) continue
      candidates.set(id, present(frontier.get(parent)))
    }
    if (candidates.size === 0) break
    const live = liveAmong(db, [...candidates.keys()], 'entries')
    frontier = new Map()
    for (const [id, root] of candidates) {
      if (live.has(id)) continue
      held.set(id, root)
      frontier.set(id, root)
    }
  }

  const current = new Map(
    (statement(db, 'SELECT block_id, trashed_at, root_id FROM trash WHERE root_id IS NOT NULL').all() as Array<{
      block_id: string
      trashed_at: number
      root_id: string
    }>).map((r) => [r.block_id, r]),
  )
  const drop = statement(db, 'DELETE FROM trash WHERE block_id = ?')
  const hold = statement(
    db,
    'INSERT INTO trash (block_id, trashed_at, root_id) VALUES (?, ?, ?) ' +
      'ON CONFLICT(block_id) DO UPDATE SET trashed_at = excluded.trashed_at, root_id = excluded.root_id',
  )
  const write = () => {
    for (const id of current.keys()) if (!held.has(id)) drop.run(id)
    for (const [id, root] of held) {
      const at = present(entries.get(root))
      const was = current.get(id)
      if (was?.root_id !== root || was.trashed_at !== at) hold.run(id, at, root)
    }
  }
  if (db.inTransaction) write()
  else db.transaction(write)()
  // What it wrote holds the entries as they stand: the session's settle
  // before the save has nothing left to do, until a write marks it again.
  watches.get(db)?.settled()
}

/** Whether the trash holds it with an entry above it (`root_id`), where an entry is the block trashed itself. */
export function isHeldInTrash(db: Database, blockId: string): boolean {
  return statement(db, 'SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NOT NULL').get(blockId) !== undefined
}

/**
 * After a pin taken off `blockId` or put back, or another place given to a
 * node the trash holds: a pin is no place, so a node whose rows hang only
 * under deleted rows goes with them once its pin goes, and comes back out
 * once it is pinned again. When that changed, every node under it is filed
 * again, as `trashBlock` and `restoreBlock` file a deleted row's (backlog
 * #1811), so the index holds what a load of the files reads. A node with
 * no row under a deleted row, and none held, asks nothing more.
 */
export function settleHeldNode(ctx: Ctx, blockId: string, wasHeld: boolean): void {
  const nearTrash =
    wasHeld ||
    statement(ctx.db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id IN (SELECT block_id FROM trash) LIMIT 1').get(blockId) !== undefined
  if (!nearTrash) return
  settleTrashHeld(ctx.db)
  if (isHeldInTrash(ctx.db, blockId) !== wasHeld) reconcileSubtree(ctx, blockId)
}

/** The function the triggers call. */
const HEARD = 'aleph_trash_held_stale'

// A value row's conditions, `row` the trigger's `OLD` or `NEW`.
/** The node it names is in the trash. */
const valueNamed = (row: string): string => `${row}.ref_block_id IN (SELECT block_id FROM main.trash)`
/** Its holder is in the trash. */
const valueHeld = (row: string): string =>
  `EXISTS (SELECT 1 FROM main.block_properties bp WHERE bp.id = ${row}.property_id AND bp.block_id IN (SELECT block_id FROM main.trash))`
/** The node it names has a row in the trash. */
const valueRowed = (row: string): string =>
  `EXISTS (SELECT 1 FROM main.placements p WHERE p.block_id = ${row}.ref_block_id AND p.parent_id IN (SELECT block_id FROM main.trash))`
/**
 * The node `node` names has no row of its own, and a field of a node in the
 * trash holds it: the live holder or its last row gone, it goes with that
 * node. The test for a row comes first: the rest reads every value naming
 * the node, and a node many fields name has a row (an option, a picked node).
 */
const leftToTrash = (node: string): string =>
  `(NOT EXISTS (SELECT 1 FROM main.placements o WHERE o.block_id = ${node}) ` +
  'AND EXISTS (SELECT 1 FROM main.block_property_values v JOIN main.block_properties bp ON bp.id = v.property_id ' +
  `WHERE v.ref_block_id = ${node} AND bp.block_id IN (SELECT block_id FROM main.trash)))`
/** The node it names has no row of its own, and a field of a node in the trash holds it too. */
const valueLeftToTrash = (row: string): string => leftToTrash(`${row}.ref_block_id`)

/**
 * The writes after which the held rows may differ: an entry in or out of
 * the trash, and a place added or taken where the trash is, a block in it or
 * a parent in it, or a block with a place in it, and a node's last place
 * taken while a field in the trash holds it. A value is a place: one
 * written or taken where the trash is, a node in it or a holder in it, a
 * node with a row in it, or a node with no row that a field in it holds too.
 * Temporary triggers, as the org writer's
 * (`org-sync/org-writer.ts`); they go with the connection.
 */
const TRIGGERS: ReadonlyArray<readonly [name: string, sql: string]> = [
  ['trash_insert', 'AFTER INSERT ON main.trash WHEN NEW.root_id IS NULL'],
  ['trash_delete', 'AFTER DELETE ON main.trash WHEN OLD.root_id IS NULL'],
  [
    'placement_insert',
    'AFTER INSERT ON main.placements WHEN NEW.block_id IN (SELECT block_id FROM main.trash) ' +
      'OR NEW.parent_id IN (SELECT block_id FROM main.trash)',
  ],
  [
    'placement_delete',
    'AFTER DELETE ON main.placements WHEN OLD.parent_id IN (SELECT block_id FROM main.trash) ' +
      'OR OLD.block_id IN (SELECT block_id FROM main.trash) ' +
      'OR EXISTS (SELECT 1 FROM main.placements p WHERE p.block_id = OLD.block_id AND p.parent_id IN (SELECT block_id FROM main.trash)) ' +
      // Its node's last row, while a field of a node in the trash holds it (#98): a merge's or a reload's delete, which no gesture files in the Library.
      `OR ${leftToTrash('OLD.block_id')}`,
  ],
  [
    'placement_move',
    'AFTER UPDATE OF parent_id ON main.placements WHEN OLD.parent_id IS NOT NEW.parent_id AND (' +
      'OLD.parent_id IN (SELECT block_id FROM main.trash) OR NEW.parent_id IN (SELECT block_id FROM main.trash) ' +
      'OR NEW.block_id IN (SELECT block_id FROM main.trash) ' +
      'OR EXISTS (SELECT 1 FROM main.placements p WHERE p.block_id = NEW.block_id AND p.parent_id IN (SELECT block_id FROM main.trash)))',
  ],
  ['value_insert', `AFTER INSERT ON main.block_property_values WHEN ${valueNamed('NEW')} OR ${valueHeld('NEW')}`],
  [
    'value_delete',
    `AFTER DELETE ON main.block_property_values WHEN ${valueNamed('OLD')} OR ${valueRowed('OLD')} OR ${valueLeftToTrash('OLD')}`,
  ],
  [
    'value_update',
    'AFTER UPDATE OF ref_block_id, property_id ON main.block_property_values WHEN ' +
      `${valueNamed('OLD')} OR ${valueRowed('OLD')} OR ${valueLeftToTrash('OLD')} OR ${valueNamed('NEW')} OR ${valueHeld('NEW')}`,
  ],
]

/**
 * The session's watch on what the trash holds: a write that may change it
 * marks it, and `settle` brings the held rows up to it before the write's
 * save is asked for (`session/save.ts`, `requestOrgSync`).
 */
export class TrashHeldWatch {
  private stale = false

  constructor(private readonly db: Database) {}

  install(): void {
    watches.set(this.db, this)
    this.db.function(HEARD, () => {
      this.stale = true
    })
    for (const [name, when] of TRIGGERS) {
      this.db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${HEARD}_${quoteIdent(name)} ${when} BEGIN SELECT ${HEARD}(); END`)
    }
  }

  uninstall(): void {
    if (watches.get(this.db) === this) watches.delete(this.db)
    if (!this.db.open) return
    for (const [name] of TRIGGERS) this.db.exec(`DROP TRIGGER IF EXISTS temp.${HEARD}_${quoteIdent(name)}`)
  }

  /** A settle ran: the held rows hold what the entries do. */
  settled(): void {
    this.stale = false
  }

  /** Settle the held rows when a write since the last settle may have changed them. */
  settle(): void {
    if (!this.stale || !this.db.open) return
    this.stale = false
    settleTrashHeld(this.db)
  }
}
