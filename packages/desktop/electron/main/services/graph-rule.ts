// The graph's rule for one block, read by lookups (docs/plans/ea14-the-graph-at-a-million.md,
// §1; docs/plans/graph-line-names.md): whether it can end a link, the rows
// its links are drawn as, and what joins it to each block it links to. The
// kept graph settles by it (`graph-kept.ts`, `Keep`) and a line's names are
// read by it (`graph-lines.ts`), so what joins two nodes is said once for one
// block, here, as `projectGraph` (`graph.ts`) says it for every block at once.
// `graph-kept.test.ts` and `graph-lines.test.ts` hold the two equal.

import type { Database } from 'better-sqlite3'
import { CODE_KIND, FIELDS_KIND, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { DATE_FIELD_SQL } from './date-values.js'
import { dateValueDays, drawnAs, extractInlineLinkTargets, fieldKey, foldedInto, isAnchor, isPureMentionBlock } from './graph.js'
import { fieldHolders, inFieldSql } from './node-places.js'

/** A block's own rows, as the graph's rule reads them; null for no block. */
export interface Facts {
  content: string
  kind: string | null
  trashed: boolean
  /** Its tags, the first-made first: the first decides its node's colour. */
  tags: string[]
  /** It has a place in the outline. */
  placed: boolean
  /** A field's value names it. */
  value: boolean
}

/** A block one of a row's fields names, and the field (`fieldKey`). */
interface FieldValue {
  field: string
  ref: string
}

/** The graph's rule for one block, each block's rows read once. */
export class GraphRule {
  private readonly facts = new Map<string, Facts | null>()
  private readonly holders = new Map<string, string[]>()
  private readonly values = new Map<string, FieldValue[]>()

  constructor(protected readonly db: Database) {}

  factsOf(id: string): Facts | null {
    let f = this.facts.get(id)
    if (f !== undefined) return f
    const row = statement(
      this.db,
      `SELECT content, kind, EXISTS (SELECT 1 FROM trash WHERE block_id = b.id) AS trashed,
              EXISTS (SELECT 1 FROM placements WHERE block_id = b.id) AS placed,
              ${inFieldSql('b.id')} AS value
         FROM blocks b WHERE id = ?`,
    ).get(id) as { content: string; kind: string | null; trashed: number; placed: number; value: number } | undefined
    f =
      row === undefined
        ? null
        : {
            content: row.content,
            kind: row.kind,
            trashed: row.trashed === 1,
            placed: row.placed === 1,
            value: row.value === 1,
            tags: statement(this.db, 'SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag', { pluck: true }).all(id) as string[],
          }
    this.facts.set(id, f)
    return f
  }

  /** Whether a block can end a link the graph keeps: no anchor, in no trash, no fields container, no value drawn as its rows, no mention pill of no tag. */
  ends(id: string): boolean {
    const f = this.factsOf(id)
    if (f === null || f.trashed || isAnchor(id) || f.kind === FIELDS_KIND || this.folded(id)) return false
    return f.kind === CODE_KIND || f.tags.length > 0 || !isPureMentionBlock(f.content)
  }

  /** Whether a block is a value that lives only in its field: no place in the outline, no tag, in no trash. */
  folded(id: string): boolean {
    const f = this.factsOf(id)
    return f !== null && f.value && !f.placed && !f.trashed && f.tags.length === 0
  }

  /** The rows whose fields name a block. */
  protected holdersOf(id: string): string[] {
    let held = this.holders.get(id)
    if (held === undefined) {
      held = fieldHolders(this.db, id)
      this.holders.set(id, held)
    }
    return held
  }

  /** The blocks a row's fields name, each with its field, in the fields' order. */
  private fieldsOf(id: string): FieldValue[] {
    let named = this.values.get(id)
    if (named === undefined) {
      named = (
        statement(
          this.db,
          `SELECT bp.property_id, bp.key, bpv.ref_block_id FROM block_properties bp JOIN block_property_values bpv ON bpv.property_id = bp.id
            WHERE bp.block_id = ? AND bpv.ref_block_id IS NOT NULL ORDER BY bp.created_at, bp.rowid, bpv.position`,
          { raw: true },
        ).all(id) as Array<[string | null, string, string]>
      ).map(([property, key, ref]) => ({ field: fieldKey(property, key), ref }))
      this.values.set(id, named)
    }
    return named
  }

  /** The blocks a row's fields name. */
  protected valuesOf(id: string): string[] {
    return [...new Set(this.fieldsOf(id).map((v) => v.ref))]
  }

  /** The rows a block's links are drawn from and land on, as the index reads now. */
  drawn(id: string): string[] {
    return drawnAs(
      id,
      (v) => this.folded(v),
      (v) => this.holdersOf(v),
    )
  }

  protected ids(sql: string, ...params: unknown[]): string[] {
    return statement(this.db, sql, { pluck: true }).all(...params) as string[]
  }

  /** What a block's own rows link to: its fields' nodes and its Date values' days, each by its field, and its text's links and its reference placements, by none. */
  private links(a: string, link: (target: string, field: string | null) => void): void {
    for (const { field, ref } of this.fieldsOf(a)) link(ref, field)
    const dates = statement(
      this.db,
      `SELECT bp.property_id, bp.key, bpv.value FROM block_property_values bpv JOIN block_properties bp ON bp.id = bpv.property_id
        WHERE ${DATE_FIELD_SQL} AND bpv.value != '' AND bp.block_id = ? ORDER BY bp.created_at, bp.rowid, bpv.position`,
      { raw: true },
    ).all(a) as Array<[string | null, string, string]>
    for (const [property, key, value] of dates) {
      const days = dateValueDays(value)
      if (days.length === 0) continue
      for (const t of this.ids('SELECT id FROM graph_days WHERE day IN (SELECT value FROM json_each(?))', JSON.stringify(days)))
        link(t, fieldKey(property, key))
    }
    const fa = present(this.factsOf(a))
    if (fa.kind !== CODE_KIND) for (const t of extractInlineLinkTargets(fa.content)) link(t, null)
    for (const t of this.ids('SELECT block_id FROM placements WHERE parent_id = ? AND is_reference = 1', a)) link(t, null)
  }

  /**
   * The links drawn from a block that can end one, by the graph's rule: its
   * own rows' (`links`), and those of each value drawn as it, each to the
   * rows its target is drawn as that can end one too. `join` hears each with
   * the field that makes it, null for a link in text or a placement. A
   * value's own links take the field of the block's that holds the value.
   */
  joinsFrom(x: string, join: (target: string, field: string | null) => void): void {
    const from = (a: string, by: ReadonlySet<string> | null) => {
      this.links(a, (target, field) => {
        for (const t of this.drawn(target)) {
          if (t === x || !this.ends(t)) continue
          if (by === null) join(t, field)
          else for (const f of by) join(t, f)
        }
      })
    }
    from(x, null)
    for (const [value, by] of this.valuesDrawnAs(x)) from(value, by)
  }

  /** The values drawn as a block (`foldedInto`), each with the block's fields it is reached through. */
  private valuesDrawnAs(x: string): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>()
    for (const { field, ref } of this.fieldsOf(x)) {
      if (ref === x || !this.folded(ref)) continue
      for (const value of [
        ref,
        ...foldedInto(
          ref,
          (v) => this.folded(v),
          (v) => this.valuesOf(v),
        ),
      ]) {
        if (value === x) continue
        const by = out.get(value)
        if (by === undefined) out.set(value, new Set([field]))
        else by.add(field)
      }
    }
    return out
  }
}
