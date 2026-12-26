// What one bucket holds, read as plain values (`DocumentSide` in `applier.ts`; backlog #1378, `rejoin.ts`): a block's
// record, a parent's child list, an owner's settings rows; and whether two such values are the same.

import { present, type DocumentEntry, type DocumentField } from '@aleph/shared'
import { release, type Loro } from './loro.js'
import type { BlockRecord, OwnValue, SettingsRow, SettingsTable } from './reader.js'

/** Whether two values a bucket holds are the same, whatever their keys' order. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]))
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** Whether two records read the same. */
export function sameRecord(a: BlockRecord | null, b: BlockRecord | null): boolean {
  if (a === null || b === null) return a === b
  return same(a.own, b.own) && same(a.tags, b.tags) && same(Object.fromEntries(a.fields), Object.fromEntries(b.fields))
}

/** A list's entries as the index keeps them: the block and its reference mark. */
export function sameEntries(a: readonly DocumentEntry[], b: readonly DocumentEntry[]): boolean {
  return a.length === b.length && a.every((e, i) => e.b === present(b[i]).b && (e.r ?? 0) === (present(b[i]).r ?? 0))
}

/** A block's record in `doc`, or null when it holds none. */
export function recordIn(doc: Loro.LoroDoc, id: string): BlockRecord | null {
  const blocks = doc.getMap('blocks')
  let json: Record<string, unknown>
  try {
    const m = blocks.get(id) as Loro.LoroMap | undefined
    if (m === undefined) return null
    json = m.toJSON() as Record<string, unknown>
    release(m)
  } finally {
    blocks.free()
  }
  const { tags, fields, ...own } = json
  return {
    own: own as Record<string, OwnValue>,
    tags: Object.keys((tags as object | undefined) ?? {}).sort(),
    fields: new Map(Object.entries((fields as Record<string, DocumentField> | undefined) ?? {})),
  }
}

/** A parent's child list in `doc`, in order. */
export function listIn(doc: Loro.LoroDoc, parent: string): DocumentEntry[] {
  const lists = doc.getMap('lists')
  try {
    const l = lists.get(parent) as Loro.LoroMovableList | undefined
    if (l === undefined) return []
    const out = l.toArray() as unknown as DocumentEntry[]
    release(l)
    return out
  } finally {
    lists.free()
  }
}

/** The rows of `table` in `doc` that belong to `owner`, by their key. */
export function rowsIn(doc: Loro.LoroDoc, table: SettingsTable, owner: string): SettingsRow[] {
  const map = doc.getMap(table.table)
  try {
    const mine = (k: string) => (table.key.length === 1 || table.owner === null ? k === owner : k.startsWith(`${owner}/`))
    const out: SettingsRow[] = []
    for (const k of map.keys() as string[]) if (mine(k)) out.push({ key: k, value: map.get(k) as Record<string, string | number> })
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  } finally {
    map.free()
  }
}
