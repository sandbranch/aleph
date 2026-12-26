// The rows of each parent a save renders again, planned from the text the
// last save wrote (#1977, docs/plans/save-long-lists.md): `planRows` reads
// the parent's list from the text's cut, and the index is asked only where
// each row the writes named now stands.

import type { Database } from 'better-sqlite3'
import { planRows, type HeadingCut, type HeldRows, type NamedRow, type RowPlan } from '@aleph/org'
import { statement } from '../db/statements.js'

/** What a walk plans from: the text's cut, the blocks the writes named, and the level where its rows become ordinary. */
export interface RowsView {
  cut: HeadingCut
  changed: ReadonlySet<string>
  minLevel: number
}

/** A live place of a named block, as the index orders it. */
interface NamedPlace {
  parent: string
  id: string
  position: string
  row: number
}

/** The live places of the named blocks, by parent, in order. */
const NAMED_PLACES =
  'SELECT p.parent_id AS parent, p.block_id AS id, p.position AS position, p.rowid AS row ' +
  'FROM json_each(?) j CROSS JOIN placements p ON p.block_id = j.value ' +
  'WHERE p.parent_id IS NOT NULL AND p.block_id NOT IN (SELECT block_id FROM trash) ' +
  'ORDER BY p.parent_id, p.position, p.rowid'

/** The live row the index orders right before a place. */
const ROW_BEFORE =
  'SELECT block_id FROM placements ' +
  'WHERE parent_id = @parent AND position <= @position AND (position < @position OR rowid < @row) ' +
  'AND block_id NOT IN (SELECT block_id FROM trash) ' +
  'ORDER BY position DESC, rowid DESC LIMIT 1'

/** The plans of one walk, each parent's made once (`RowPlan`). */
export class RowPlans {
  private readonly plans = new Map<string, RowPlan | null>()
  private named: Map<string, NamedPlace[]> | null = null

  constructor(
    private readonly db: Database,
    private readonly view: RowsView,
  ) {}

  /** `parent`'s plan, made once a walk; null when its list is read from the index. */
  of(parent: string): RowPlan | null {
    const known = this.plans.get(parent)
    if (known !== undefined) return known
    const plan = planRows(this.view.cut, parent, this.view.changed, this.view.minLevel, () => this.namedRows(parent))
    this.plans.set(parent, plan)
    return plan
  }

  /** The plans made, by parent: what the serializer writes. */
  rows(): Map<string, HeldRows> {
    const out = new Map<string, HeldRows>()
    for (const [parent, plan] of this.plans) if (plan !== null) out.set(parent, plan.rows)
    return out
  }

  /** Each planned parent's list, for the model. */
  lists(): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const [parent, plan] of this.plans) if (plan !== null) out.set(parent, plan.list)
    return out
  }

  /** `parent`'s live rows the writes named, in order, each with the live row before it. */
  private namedRows(parent: string): NamedRow[] {
    const places = this.namedPlaces().get(parent) ?? []
    if (places.length === 0) return []
    const before = statement(this.db, ROW_BEFORE, { pluck: true })
    return places.map((p) => ({ id: p.id, before: (before.get({ parent, position: p.position, row: p.row }) as string | undefined) ?? null }))
  }

  /** The named blocks' live places, read once a walk; none when the writes named nothing. */
  private namedPlaces(): Map<string, NamedPlace[]> {
    if (this.named !== null) return this.named
    const named = new Map<string, NamedPlace[]>()
    this.named = named
    if (this.view.changed.size === 0) return named
    for (const p of statement(this.db, NAMED_PLACES).all(JSON.stringify([...this.view.changed])) as NamedPlace[]) {
      const list = named.get(p.parent)
      if (list === undefined) named.set(p.parent, [p])
      else list.push(p)
    }
    return named
  }
}
