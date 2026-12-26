// What the row-gesture walks paste and copy (outline-edit.test.ts): the rows
// a paste brings, a Duplicate's copy of a row the window holds, and the dated
// tasks the copies' walk adds to its workspace, and the lists a copy makes
// under the values it copies whole. Moved out of the test whole (backlog
// #1885), so the walk of a row made last under a page fits beside it.

import type { Database } from 'better-sqlite3'
import { isNoView, listKey, present, type BlockWithPlacement, type PastedNode, type TaskState } from '@aleph/shared'
import { normalizeNote } from '@aleph/org'
import { ownFieldsBelowArm, rowsBelowArm } from '../electron/main/services/node-places.js'

/**
 * Rows a paste brings: plain ones, a box, a note or a web link on some, rows
 * under some; text from outside marked pasted, a copy of your rows keeping
 * where each came from (F6).
 */
export function pastedNodes(random: () => number, step: number): PastedNode[] {
  // By the step, so the walk's own draws stay as they were.
  const from = [undefined, 'pasted', 'pasted', 'phone, edited'][step % 4]
  const one = (i: string, depth: number): PastedNode => {
    const task = [null, null, 'todo', 'done'][Math.floor(random() * 4)] as TaskState | null
    return {
      ...(from !== undefined ? { origin: from } : {}),
      content: random() < 0.2 ? `pasted [[https://example.com/${i}][site ${i}]]` : `pasted ${step}.${i}`,
      note: random() < 0.25 ? normalizeNote(`a note on ${i}`) : '',
      task,
      closedAt: task === 'done' ? 1_790_000_000_000 + step : null,
      links: {},
      children: depth < 1 && random() < 0.4 ? Array.from({ length: 1 + Math.floor(random() * 2) }, (_, j) => one(`${i}.${j}`, depth + 1)) : [],
    }
  }
  return Array.from({ length: 1 + Math.floor(random() * 3) }, (_, i) => one(String(i), 0))
}

/**
 * A Duplicate's copy of a row, as the window builds it from the rows it
 * holds: null when a row in it is anything a plain copy can't make (a
 * clone, tags, fields, dates, a view, a kind, a template mark, a clipping,
 * a link to a node gone), or its rows aren't all held.
 */
export function copied(row: BlockWithPlacement, lists: Map<string, BlockWithPlacement[]>): PastedNode | null {
  const b = row.block
  const plain =
    (b.kind ?? null) === null &&
    row.isClone !== true &&
    row.placementCount === 1 &&
    (row.tags?.length ?? 0) === 0 &&
    row.facts?.fields === 'none' &&
    row.facts.dated !== true &&
    row.facts.repeats !== true &&
    (b.templateTag ?? null) === null &&
    b.clipPlace === undefined &&
    b.clipDocument === undefined &&
    b.codeHeader === undefined &&
    isNoView(b.view) &&
    Object.values(row.facts.links).every((tags) => tags !== null)
  if (!plain) return null
  const own = lists.get(listKey(b.id)) ?? []
  if (own.length !== present(row.facts).children) return null
  const children: PastedNode[] = []
  for (const r of own) {
    const child = copied(r, lists)
    if (child === null) return null
    children.push(child)
  }
  return {
    content: b.content,
    note: b.note ?? '',
    task: b.task ?? null,
    closedAt: b.closedAt ?? null,
    links: present(row.facts).links,
    children,
    ...(present(row.facts).origin !== undefined ? { origin: present(row.facts).origin } : {}),
  }
}

/**
 * The lists a Duplicate made under the values its copies' fields hold that are new: a value that lives in a field
 * alone is copied whole with the rows under it (backlog #1481), a node the window has never read, whose rows, and
 * theirs, it reads once that value is opened (#1930). `held` is what the copies' fields hold, `before` the lists
 * the window held before the copy.
 */
export function copiedValueLists(db: Database, held: readonly string[], before: ReadonlyMap<string, unknown>): string[] {
  const fresh = held.filter((id) => !before.has(listKey(id)))
  const below = db.prepare(
    `WITH RECURSIVE sub(id) AS (SELECT value FROM json_each(?) UNION ${rowsBelowArm('sub')} UNION ${ownFieldsBelowArm('sub')}) SELECT id FROM sub`,
  )
  return (below.pluck().all(JSON.stringify(fresh)) as string[]).map(listKey).filter((key) => !before.has(key))
}

/** Tasks with dates on their planning line, one repeating, for the copies' walk. */
export const DATED = [
  ['TODO Call the bank', 'SCHEDULED: <2026-11-23 Mon>', 'fd100000-0000-4000-a000-000000000001'],
  ['TODO Water the plants', 'SCHEDULED: <2026-11-23 Mon +1w>', 'fd100000-0000-4000-a000-000000000002'],
  ['Hand in the form', 'DEADLINE: <2026-11-27 Fri>', 'fd100000-0000-4000-a000-000000000003'],
]
  .map(([title, planning, id]) => `*** ${String(title)}\n${String(planning)}\n:PROPERTIES:\n:ID: ${String(id)}\n:CREATED: [2026-09-30 Wed 12:00]\n:END:\n`)
  .join('')
