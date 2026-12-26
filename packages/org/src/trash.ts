// The trash file's own keys, and the graft that reads it with the org file
// (EA4, docs/plans/ea4-trash-from-the-index.md).
//
// `.aleph/trash.org` holds each entry of the Trash as a top-level heading,
// written as the org file writes the block where it stood. `:TRASHED:` says
// when it went; each `:TRASHED_FROM:` line names a place it held: the
// parent, the row before it there, and `reference` when the place was one.
// Before a load, `graftTrash` puts each entry back under its first place
// that the org file still has, after its row, and every other place as a
// placement line, so the load builds the whole outline in one pass. The
// lines' order is the order the index made the places in, which the load
// gives them again (`places`, backlog #1841).

import { DAYS_BLOCK_ID, calendarOrder, dateOfId, datedIdOfHeading, dayBlockId, dayHeading, formatOrgLink, labelOf, monthBlockId, monthHeading, present, unescapeOrgLabel, yearBlockId } from '@aleph/shared'
import { flattenOrgLabel, parsePlacementLine } from './links.js'
import type { TrashUnlinked, TrashValueFrom } from '@aleph/shared'
import { LIBRARY_BLOCK_ID, plainOrgBlock, ROOT_BLOCK_ID, type OrgBlock } from './types.js'

/** A place a trashed block held. */
export interface TrashPlace {
  parentId: string
  /** The row before it there that a load finds again; null when it came first. */
  afterId: string | null
  /** Held by reference (`[[ref:…]]`), as a Fields binding is. */
  reference: boolean
}

/** A place's line in the drawer: the parent's link, the row before it, and `reference` when it was one. */
export function formatTrashPlace(place: TrashPlace, label: (id: string) => string): string {
  let line = formatOrgLink(place.parentId, label(place.parentId))
  if (place.afterId !== null) line += ` after ${formatOrgLink(place.afterId, label(place.afterId))}`
  if (place.reference) line += ' reference'
  return line
}

/**
 * What each `[[id:…]` of `raw` names, in order: the characters up to the next
 * `]`, at least one. Once no `]` is left there is nothing more to find, so a
 * line of openers that never close is read once (#2029).
 */
function linkIds(raw: string): string[] {
  const ids: string[] = []
  let at = raw.indexOf('[[id:')
  while (at >= 0) {
    const close = raw.indexOf(']', at + 5)
    if (close < 0) break
    if (close > at + 5) ids.push(raw.slice(at + 5, close).trim())
    at = raw.indexOf('[[id:', close > at + 5 ? close + 1 : at + 1)
  }
  return ids
}

/** A place as `formatTrashPlace` writes it, or null when it names no parent. */
export function parseTrashPlace(raw: string): TrashPlace | null {
  const ids = linkIds(raw)
  if (ids.length === 0) return null
  return { parentId: present(ids[0]), afterId: ids[1] ?? null, reference: /\sreference$/u.test(raw.trim()) }
}

// What an entry's going changed (docs/plans/restore-puts-links-back.md):
// `:TRASHED_MENTION:` lines, each a row a Delete everywhere made plain text
// and its text before; `:TRASHED_VALUE:` lines, each a value's holder and
// the plain node it gave the value, that link labelled with the value's own
// label when it had one (#1809), so Emacs shows it as the link's text;
// `:TRASHED_FIELD:`, the row and the field a value's node left. The links
// to rows carry no label, so a rename of a row they name renders no trash
// file. The index keeps each record as JSON in a column of the trash table,
// built by one helper each, so a session's and a load's match byte for byte.

const MENTION_LINE = /^\[\[id:([^\]\s]+)\]\] (.*)$/u
const VALUE_LINE = /^\[\[id:([^\]\s]+)\]\] \[\[id:([^\]\s]+)\](?:\[(.*)\])?\]\s*$/u
const FIELD_LINE = /^\[\[id:([^\]\s]+)\]\] (?:\[\[id:([^\]\s]+)\]\]|([^\s:]+))\s*$/u

/** The drawer lines of what a Delete everywhere made plain: mentions first, `+` on the second and later of each key. */
export function formatTrashUnlinked(u: TrashUnlinked): string[] {
  return [
    ...u.mentions.map((m, i) => `:TRASHED_MENTION${i === 0 ? '' : '+'}: [[id:${m.blockId}]] ${m.before}`),
    ...u.values.map(
      (v, i) =>
        `:TRASHED_VALUE${i === 0 ? '' : '+'}: [[id:${v.holderId}]] ${ownLabel(v) !== null ? formatOrgLink(v.plainId, v.label ?? '') : `[[id:${v.plainId}]]`}`,
    ),
  ]
}

/** The record the lines name, as `OrgBlock` holds them; null when no line reads. */
export function parseTrashUnlinked(mentions: readonly string[], values: readonly string[]): TrashUnlinked | null {
  const u: TrashUnlinked = { mentions: [], values: [] }
  for (const line of mentions) {
    const m = MENTION_LINE.exec(line)
    if (m !== null) u.mentions.push({ blockId: present(m[1]), before: m[2] ?? '' })
  }
  for (const line of values) {
    const m = VALUE_LINE.exec(line)
    if (m === null) continue
    const label = unescapeOrgLabel(m[3] ?? '')
    u.values.push({ holderId: present(m[1]), plainId: present(m[2]), ...(label !== '' ? { label } : {}) })
  }
  return u.mentions.length === 0 && u.values.length === 0 ? null : u
}

/** A recorded value's own label; null when it showed the node's name (none, or a record written before #1809 kept it). */
export function ownLabel(v: TrashUnlinked['values'][number]): string | null {
  return typeof v.label === 'string' && v.label !== '' ? v.label : null
}

/** The `trash.unlinked` column for `u`, its keys in one order; null when it names nothing. */
export function unlinkedColumn(u: TrashUnlinked | null): string | null {
  if (u === null || (u.mentions.length === 0 && u.values.length === 0)) return null
  return JSON.stringify({
    mentions: u.mentions.map(m => ({ blockId: m.blockId, before: m.before })),
    values: u.values.map(v => {
      const label = ownLabel(v)
      return label !== null ? { holderId: v.holderId, plainId: v.plainId, label } : { holderId: v.holderId, plainId: v.plainId }
    }),
  })
}

/** The record a `trash.unlinked` column holds; null for none or a malformed one. */
export function readUnlinked(column: string | null): TrashUnlinked | null {
  if (column === null) return null
  try {
    const u = JSON.parse(column) as TrashUnlinked
    return Array.isArray(u.mentions) && Array.isArray(u.values) ? u : null
  } catch {
    // why: a column no helper wrote reads as no record, and the Restore leaves the text as it is.
    return null
  }
}

/** The `:TRASHED_FIELD:` line: the row's link, then the field's link, or the ad hoc key. */
export function formatTrashField(f: TrashValueFrom): string {
  return `:TRASHED_FIELD: [[id:${f.holderId}]] ${f.fieldId !== null ? `[[id:${f.fieldId}]]` : (f.key ?? '')}`
}

/** The row and the field a `:TRASHED_FIELD:` line names; null for anything else. */
export function parseTrashField(raw: string): TrashValueFrom | null {
  const m = FIELD_LINE.exec(raw)
  if (m === null) return null
  return { holderId: present(m[1]), fieldId: m[2] ?? null, key: m[2] === undefined ? (m[3] ?? null) : null }
}

/** The `trash.value_from` column for `f`, its keys in one order; null for none. */
export function valueFromColumn(f: TrashValueFrom | null): string | null {
  if (f === null) return null
  return f.fieldId !== null ? JSON.stringify({ holderId: f.holderId, fieldId: f.fieldId }) : JSON.stringify({ holderId: f.holderId, key: f.key })
}

/** The row and the field a `trash.value_from` column holds; null for none or a malformed one. */
export function readValueFrom(column: string | null): TrashValueFrom | null {
  if (column === null) return null
  try {
    const v = JSON.parse(column) as { holderId?: unknown; fieldId?: unknown; key?: unknown }
    const fieldId = typeof v.fieldId === 'string' ? v.fieldId : null
    const key = typeof v.key === 'string' ? v.key : null
    if (typeof v.holderId !== 'string' || (fieldId === null && key === null)) return null
    return { holderId: v.holderId, fieldId, key: fieldId === null ? key : null }
  } catch {
    // why: a column no helper wrote reads as no record, and the Trash names the Library as before.
    return null
  }
}

/** The org file's headings with the trash's put back, and what the trash holds. */
export interface GraftedTrash {
  blocks: OrgBlock[]
  /** Each trashed heading's id, and when it went. */
  trashed: Map<string, number>
  /** What a Delete everywhere made plain, by the trashed heading that carries it. */
  unlinked: Map<string, TrashUnlinked>
  /** The row and the field a value's node left, by the trashed heading that carries it. */
  from: Map<string, TrashValueFrom>
  /**
   * The parents of each trashed heading's places outside the trash, in the
   * order its lines name them, an entry's home first: the order the index
   * made them in, which the outline's order can't hold. Only for two or more.
   */
  places: Map<string, string[]>
}

/** One heading set under a parent: an entry's rows, or a placement line. */
interface Item {
  /** The block placed: what a later item's `after` names. */
  id: string
  afterId: string | null
  blocks: OrgBlock[]
}

/**
 * The org file's headings `main` with the trash file's `trash` put back.
 * An entry whose id the org file holds again (put back in Emacs) is dropped,
 * as is a heading inside one: the org file wins. A place whose row before it
 * is gone goes last under its parent; an entry with no parent left goes to
 * the Library, as Restore files an orphan.
 */
export function graftTrash(files: readonly OrgBlock[], trash: readonly OrgBlock[]): GraftedTrash {
  const trashed = new Map<string, number>()
  const unlinked = new Map<string, TrashUnlinked>()
  const from = new Map<string, TrashValueFrom>()
  const places = new Map<string, string[]>()
  if (trash.length === 0) return { blocks: [...files], trashed, unlinked, from, places }
  const main = withCalendarPlaces(files, trash)

  // Where each heading's subtree ends, and each id's heading.
  const end = subtreeEnds(main)
  const at = new Map<string, number>()
  main.forEach((b, i) => {
    if (b.id !== null && !at.has(b.id)) at.set(b.id, i)
  })

  const g: Graft = { main, at, byParent: new Map<number, Item[]>(), trashed, unlinked, from, places }
  for (const entry of entries(trash)) placeEntry(g, entry)
  return { blocks: withInserts(main, insertsOf(main, end, g.byParent)), trashed, unlinked, from, places }
}

/** What `graftTrash` collects while it places the trash's entries. */
interface Graft {
  readonly main: readonly OrgBlock[]
  /** Each id's heading in `main`. */
  readonly at: ReadonlyMap<string, number>
  /** The items to set under each parent. */
  readonly byParent: Map<number, Item[]>
  readonly trashed: Map<string, number>
  readonly unlinked: Map<string, TrashUnlinked>
  readonly from: Map<string, TrashValueFrom>
  readonly places: Map<string, string[]>
}

function place(g: Graft, parent: number, item: Item): void {
  const list = g.byParent.get(parent)
  if (list) list.push(item)
  else g.byParent.set(parent, [item])
}

function linkLine(b: OrgBlock, p: { reference: boolean; level: number }): OrgBlock {
  const label = labelOf(b.content, b.kind, flattenOrgLabel)
  return plainOrgBlock(formatOrgLink(present(b.id, 'a block id'), label, p.reference ? 'ref' : 'id'), p.level)
}

function resolved(g: Graft, raw: readonly string[]): TrashPlace[] {
  return raw.map(parseTrashPlace).filter((p): p is TrashPlace => p !== null && g.at.has(p.parentId))
}

/** A placement line for `b` under the heading `under`, at `p`'s place. */
function placeLink(g: Graft, b: OrgBlock, id: string, p: TrashPlace): void {
  const under = present(g.at.get(p.parentId))
  place(g, under, { id, afterId: p.afterId, blocks: [linkLine(b, { reference: p.reference, level: present(g.main[under]).level + 1 })] })
}

/** One trash entry: its rows at its first place, a link line at each other, and a link line outside it for a block trashed inside it. */
function placeEntry(g: Graft, entry: OrgBlock[]): void {
  const root = present(entry[0])
  if (root.id === null || root.trashedAt === null || g.at.has(root.id)) return
  const rows = withoutHeld(entry, g.at)
  const places = resolved(g, root.trashedFrom)
  const home = places[0] ?? orphanPlace(g.at)
  if (home === null) return
  const parent = present(g.at.get(home.parentId))
  const shift = present(g.main[parent]).level
  place(g, parent, { id: root.id, afterId: home.afterId, blocks: rows.map(b => ({ ...b, level: b.level + shift })) })
  for (const p of places.slice(1)) placeLink(g, root, root.id, p)
  keepOrder(g, root.id, places)
  for (const b of rows) {
    if (b.id === null || b.trashedAt === null) continue
    g.trashed.set(b.id, b.trashedAt)
    keepRecords(g, b.id, b)
    // A block trashed inside the entry: its places outside it.
    if (b === root) continue
    const outside = resolved(g, b.trashedFrom)
    for (const p of outside) placeLink(g, b, b.id, p)
    keepOrder(g, b.id, outside)
  }
}

/** The order of a trashed heading's places, when it names two or more. */
function keepOrder(g: Graft, id: string, places: readonly TrashPlace[]): void {
  const parents = [...new Set(places.map(p => p.parentId))]
  if (parents.length > 1) g.places.set(id, parents)
}

/** What a trashed heading's going changed, as its drawer lines name it. */
function keepRecords(g: Graft, id: string, b: OrgBlock): void {
  const record = parseTrashUnlinked(b.trashedMentions, b.trashedValues)
  if (record !== null) g.unlinked.set(id, record)
  const field = b.trashedField === null ? null : parseTrashField(b.trashedField)
  if (field !== null) g.from.set(id, field)
}

/** Where each item goes, in the order the places name. */
function insertsOf(
  main: readonly OrgBlock[],
  end: readonly number[],
  byParent: ReadonlyMap<number, Item[]>,
): Map<number, Array<{ level: number; blocks: OrgBlock[] }>> {
  const inserts = new Map<number, Array<{ level: number; blocks: OrgBlock[] }>>()
  for (const [parent, items] of byParent) {
    const level = present(main[parent]).level
    for (const [index, list] of ordered(main, end, parent, items)) {
      const slot = inserts.get(index) ?? []
      for (const item of list) slot.push({ level, blocks: item.blocks })
      inserts.set(index, slot)
    }
  }
  return inserts
}

/** `main` with each insert put before the heading at its index. */
function withInserts(main: readonly OrgBlock[], inserts: ReadonlyMap<number, Array<{ level: number; blocks: OrgBlock[] }>>): OrgBlock[] {
  const blocks: OrgBlock[] = []
  const emit = (index: number) => {
    // A deeper parent's last rows come before the shallower parent's next.
    const slot = inserts.get(index)
    if (slot === undefined) return
    for (const s of slot.map((s, i) => ({ ...s, i })).sort((a, b) => b.level - a.level || a.i - b.i)) blocks.push(...s.blocks)
  }
  main.forEach((b, i) => {
    emit(i)
    blocks.push(b)
  })
  emit(main.length)
  return blocks
}

/**
 * `main` with a heading for each month and day of the calendar, and the
 * year above it, that a trashed block's place names and the files leave out
 * for holding no rows (EA12c): its id holds its date, so a load makes it
 * where it stood, and the row goes back to it, as the index that wrote the
 * trash file holds it (EA13d).
 */
function withCalendarPlaces(main: readonly OrgBlock[], trash: readonly OrgBlock[]): readonly OrgBlock[] {
  const named = missingCalendarIds(main, trash)
  const calendar = main.findIndex(b => b.id === DAYS_BLOCK_ID)
  if (named.size === 0 || calendar === -1) return main
  const out = [...main]
  for (const id of [...named].sort()) {
    const { y, m, d } = present(dateOfId(id), 'a calendar date')
    const chain: Array<[string, string]> = [[yearBlockId(y), String(y)], [monthBlockId(y, m), monthHeading(y, m)]]
    if (d !== null) chain.push([dayBlockId(y, m, d), dayHeading(y, m, d)])
    let parent = calendar
    for (const [depth, [own, title]] of chain.entries()) parent = settleCalendarHeading(out, parent, depth + 1, own, title)
  }
  return out
}

/** The calendar ids the trash's places name that `main` holds no heading for. */
function missingCalendarIds(main: readonly OrgBlock[], trash: readonly OrgBlock[]): Set<string> {
  const held = new Set(main.map(b => b.id))
  const named = new Set<string>()
  for (const b of trash) {
    for (const raw of b.trashedFrom) {
      const place = parseTrashPlace(raw)
      if (place !== null && !held.has(place.parentId) && dateOfId(place.parentId) !== null) named.add(place.parentId)
    }
  }
  return named
}

/**
 * The heading `own` (`title`, at calendar `depth`) under `parent` in `out`:
 * found, given the id its date gives it when written bare, or made, in date
 * order among its siblings. Its index comes back.
 */
function settleCalendarHeading(out: OrgBlock[], parent: number, depth: number, own: string, title: string): number {
  const end = subtreeEnds(out)
  const order = present(calendarOrder(depth, title), 'a calendar date')
  // In date order among its siblings, as a session places it
  // (`calendarPosition`): before the first that names a later date, or
  // else after the last that names one. A sibling's date is its
  // heading's, whatever its id: a month made before ids held their
  // dates (EA13) has a random one, and by id this one went first.
  let before = -1
  let lastDated = -1
  let found = -1
  for (let j = parent + 1; j < present(end[parent]); j = present(end[j])) {
    // By its id, or by its heading's date: a month or a day written bare
    // has no id in the text (docs/plans/leaner-files.md), and a month
    // made before ids held their dates has a random one.
    if (present(out[j]).id === own || datedIdOfHeading(present(out[j]).content) === own) found = j
    const at = calendarOrder(depth, present(out[j]).content)
    if (at === null) continue
    if (at > order && before === -1) before = j
    lastDated = j
  }
  if (found === -1) {
    const at = before !== -1 ? before : lastDated !== -1 ? present(end[lastDated]) : present(end[parent])
    out.splice(at, 0, { ...plainOrgBlock(title, present(out[parent]).level + 1), id: own })
    return at
  }
  if (present(out[found]).id === null) {
    // Written bare: the id its date gives it, as the load gives it
    // (`datedId`), so the entry finds its place under it.
    out[found] = { ...present(out[found]), id: own }
  }
  return found
}

/** The trash file's entries: each top-level heading with its rows. */
function entries(trash: readonly OrgBlock[]): OrgBlock[][] {
  const out: OrgBlock[][] = []
  for (const b of trash) {
    if (b.level === 1 || out.length === 0) out.push([b])
    else present(out[out.length - 1]).push(b)
  }
  return out.filter(e => present(e[0]).level === 1)
}

/** `entry` without the headings the org file holds, and the rows under them. */
function withoutHeld(entry: OrgBlock[], held: ReadonlyMap<string, number>): OrgBlock[] {
  const out: OrgBlock[] = []
  let skipBelow: number | null = null
  for (const b of entry) {
    if (skipBelow !== null && b.level > skipBelow) continue
    skipBelow = null
    if (b !== entry[0] && b.id !== null && held.has(b.id)) {
      skipBelow = b.level
      continue
    }
    out.push(b)
  }
  return out
}

/** An entry with no place left: the Library, or Root when the file has no Library. */
function orphanPlace(at: ReadonlyMap<string, number>): TrashPlace | null {
  for (const parentId of [LIBRARY_BLOCK_ID, ROOT_BLOCK_ID]) {
    if (at.has(parentId)) return { parentId, afterId: null, reference: false }
  }
  return null
}

/** For each heading, the index its subtree ends before. */
function subtreeEnds(blocks: readonly OrgBlock[]): number[] {
  const end = new Array<number>(blocks.length).fill(blocks.length)
  const open: number[] = []
  blocks.forEach((b, i) => {
    while (open.length > 0 && present(blocks[present(open[open.length - 1])]).level >= b.level) end[present(open.pop())] = i
    open.push(i)
  })
  return end
}

/** The id a child heading places: its own, or the block its placement line names. */
function placedId(b: OrgBlock): string | null {
  return b.id ?? parsePlacementLine(b.content)?.uuid ?? null
}

/**
 * The items under `parent`, by the index each goes before: after the row it
 * names, first, or last when its row is gone; an item after another follows
 * it.
 */
function ordered(main: readonly OrgBlock[], end: readonly number[], parent: number, items: Item[]): Map<number, Item[]> {
  const childEnd = new Map<string, number>()
  for (let j = parent + 1; j < present(end[parent]); j = present(end[j])) {
    const id = placedId(present(main[j]))
    if (id !== null && !childEnd.has(id)) childEnd.set(id, present(end[j]))
  }
  const ids = new Set(items.map(i => i.id))
  const after = new Map<string, Item[]>()
  const anchored: Array<[number, Item]> = []
  for (const item of items) {
    if (item.afterId !== null && !childEnd.has(item.afterId) && ids.has(item.afterId) && item.afterId !== item.id) {
      after.set(item.afterId, [...(after.get(item.afterId) ?? []), item])
      continue
    }
    const index = item.afterId === null ? parent + 1 : (childEnd.get(item.afterId) ?? present(end[parent]))
    anchored.push([index, item])
  }
  const out = new Map<number, Item[]>()
  const seen = new Set<Item>()
  const chain = (item: Item, list: Item[]) => {
    if (seen.has(item)) return
    seen.add(item)
    list.push(item)
    for (const next of after.get(item.id) ?? []) chain(next, list)
  }
  for (const [index, item] of anchored) {
    const list = out.get(index) ?? []
    chain(item, list)
    out.set(index, list)
  }
  // A chain that never reaches an anchor (an edit made a loop): last.
  for (const item of items) {
    if (seen.has(item)) continue
    const list = out.get(present(end[parent])) ?? []
    chain(item, list)
    out.set(present(end[parent]), list)
  }
  return out
}
