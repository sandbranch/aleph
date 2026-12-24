// What the phone needs to list a node's fields as the Mac's Properties table
// does (backlog #1774): the fields each tag gives the nodes carrying it, in the
// order a node lists them, each with the Required its nearest binding sets;
// the tags a Calendar level gives a node, which no line of any file holds; and
// the fields × took off a node. With each field's `setBy` (`./snapshot-dates.ts`)
// and the node's own times, the phone shows the fields Aleph fills in, and
// "Required" on an empty field a tag requires, where the Mac shows them.
//
// Read once a build: a few statements a tag, through the lineage the services
// read (`../services/tag-lineage.ts`), and one statement each for the tags a
// Calendar level gives and the fields taken off. Nothing is read a node at a
// time.

import type { Database } from 'better-sqlite3'
import type { PropertyDef } from '@aleph/org'
import type { GraphSnapshot, SnapshotTagField } from '@aleph/shared'
import { fieldSetBy } from '../services/property-definitions.js'
import { effectiveFieldIds, inheritedTagFields } from '../services/tag-lineage.js'

/** The bindings a tag marks Required itself, each as its tag and its definition. */
const OWN_REQUIRED = 'SELECT tag, property_id FROM tag_properties WHERE required != 0'
/** The tags a Calendar level gives its nodes (migration v53), in the order each node got them. */
const IMPLIED = 'SELECT block_id, tag FROM block_tags WHERE implied = 1 ORDER BY block_id, created_at, rowid'
/** The fields × took off a node (P3). */
const HIDDEN = 'SELECT block_id, property_id FROM block_hidden_fields ORDER BY block_id, created_at'

/**
 * `snapshot` with each tag's `fields`, and each node's `implied` tags and
 * `hidden` fields, read from `db`, which the build reads in one transaction.
 * A field a variable or a formula fills in (`defs`' `setBy`) is never
 * Required, as on the Mac.
 */
export function withFieldTables(db: Database, defs: readonly PropertyDef[], snapshot: GraphSnapshot): GraphSnapshot {
  const live = new Set(defs.map((d) => d.id))
  const filledIn = new Set(defs.filter((d) => fieldSetBy(d.setBy, snapshot.fields[d.id]?.type ?? 'free') !== null).map((d) => d.id))
  const ownRequired = new Set((db.prepare(OWN_REQUIRED).raw().all() as Array<[string, string]>).map(([tag, field]) => `${tag}\n${field}`))
  for (const [name, tag] of Object.entries(snapshot.tags)) {
    const inherited = new Map(inheritedTagFields(db, name).map((f) => [f.propertyId, f.required]))
    const fields = effectiveFieldIds(db, name).flatMap((field): SnapshotTagField[] => {
      if (!live.has(field)) return []
      // A field the tag binds itself is never among its inherited ones: its own flag decides.
      const required = (inherited.get(field) ?? ownRequired.has(`${name}\n${field}`)) && !filledIn.has(field)
      return [{ field, ...(required ? { required: true as const } : {}) }]
    })
    if (fields.length > 0) tag.fields = fields
  }
  for (const [id, tag] of db.prepare(IMPLIED).raw().all() as Array<[string, string]>) {
    const node = Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id] : undefined
    if (node !== undefined) node.implied = [...(node.implied ?? []), tag]
  }
  for (const [id, field] of db.prepare(HIDDEN).raw().all() as Array<[string, string]>) {
    const node = Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id] : undefined
    if (node !== undefined && live.has(field)) node.hidden = [...(node.hidden ?? []), field]
  }
  return snapshot
}
