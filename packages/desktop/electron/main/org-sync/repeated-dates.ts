// A date written twice in the Calendar reads as one node (backlog #1635, docs/plans/repeated-dates.md).
//
// An edit outside Aleph can leave one year, month or day under two headings:
// a 2026 typed in `calendar.org` beside `calendar/2026-05.org`, a month
// copied, a day typed again. Every way to a date looks at the first, so what
// the other holds could not be reached by its date. A load and a reload join
// them here, in the headings as parsed and before anything reads one: the
// first keeps its place, the others' rows go after its rows, and what the
// others hold themselves joins what it holds. The months and days that meet
// so are joined the same way.
//
// A date in the Trash is no second one: it keeps its place among the
// Trash's, with its rows. A row under a year or a month whose heading names
// no date is a row, and stays.
import { ANCHOR_FILE, DAYS_BLOCK_ID, VALUE_HEADING_KIND, graftTrash, normalizeNote, parse, type GraftedTrash, type OrgBlock } from '@aleph/org'
import { dayBlockId, monthBlockId, newBlockId, present, readDayHeading, readMonthHeading, readYearHeading, yearBlockId } from '@aleph/shared'

/** How deep under the Calendar a heading stands: 1 a year, 2 a month, 3 a day. */
export type Depth = 1 | 2 | 3

/** The id Aleph gives the date a heading names at `depth` under the Calendar; null when it names none there. */
export function dateIdAt(depth: Depth, block: OrgBlock): string | null {
  if (block.kind === VALUE_HEADING_KIND) return null
  if (depth === 1) {
    const y = readYearHeading(block.content)
    return y === null ? null : yearBlockId(y)
  }
  if (depth === 2) {
    const month = readMonthHeading(block.content)
    return month === null ? null : monthBlockId(month.y, month.m)
  }
  const day = readDayHeading(block.content)
  return day === null ? null : dayBlockId(day.y, day.m, day.d)
}

export const under = (depth: Depth): Depth | null => (depth === 1 ? 2 : depth === 2 ? 3 : null)

/** A heading with the headings under it, and for a date the headings that were read as it. */
interface Node {
  block: OrgBlock
  /** Added to the level of every heading under it, so rows from a deeper or shallower heading fit. */
  shift: number
  children: Node[]
}

/** A date as the walk meets it: the node that keeps its place, and every heading that names it. */
interface DateMet {
  node: Node
  members: OrgBlock[]
}

/** The Calendar's part of `blocks`: its heading's index, and the index past its last. Null with no Calendar. */
function calendarSpan(blocks: readonly OrgBlock[]): { from: number; to: number } | null {
  const from = blocks.findIndex((b) => b.id === DAYS_BLOCK_ID)
  if (from === -1) return null
  const level = present(blocks[from]).level
  let to = from + 1
  while (to < blocks.length && present(blocks[to]).level > level) to++
  return { from, to }
}

/**
 * Whether the Calendar holds a date twice, or a live date with no id whose
 * date's id an entry of the Trash holds: one walk of its headings, which is
 * all a folder with neither costs.
 */
function needsJoining(blocks: readonly OrgBlock[], span: { from: number; to: number }, trashed: ReadonlyMap<string, unknown>): boolean {
  const seen = new Set<string>()
  /** The dates open above the heading read, by their depth, each by its path of dates; a heading that is no date closes the way down. */
  const open: Array<{ level: number; depth: Depth | null; path: string }> = [{ level: present(blocks[span.from]).level, depth: 1, path: '' }]
  for (let i = span.from + 1; i < span.to; i++) {
    const block = present(blocks[i])
    while (present(open[open.length - 1]).level >= block.level) open.pop()
    const above = present(open[open.length - 1])
    const date = above.depth === null || (block.id !== null && trashed.has(block.id)) ? null : dateIdAt(above.depth, block)
    if (date === null || above.depth === null) {
      open.push({ level: block.level, depth: null, path: '' })
      continue
    }
    const path = `${above.path}/${date}`
    if (seen.has(path)) return true
    seen.add(path)
    if (block.id === null && trashed.size > 0 && blocks.some((b) => b.id === date)) return true
    open.push({ level: block.level, depth: under(above.depth), path })
  }
  return false
}

/** `value` with every id of `moved` in its texts put as the one it moved to. */
function relinked<T>(value: T, ids: RegExp, moved: ReadonlyMap<string, string>): T {
  if (typeof value === 'string') return value.replace(ids, (id) => moved.get(id) ?? id) as T
  if (Array.isArray(value)) return value.map((v: unknown) => relinked(v, ids, moved)) as T
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relinked(v as unknown, ids, moved)])) as T
}

const VIEW = ['viewSort', 'viewGroup', 'viewFilter', 'viewWhere', 'viewShow', 'viewLayout', 'viewPicture'] as const

/** Every value of both lists once, the first's before the later's. */
const both = <T>(first: readonly T[], later: readonly T[]): T[] => {
  const held = new Set(first.map((v) => JSON.stringify(v)))
  return [...first, ...later.filter((v) => !held.has(JSON.stringify(v)))]
}

/** The parts of a later heading that have one place on a date, which the first's holds already: kept as words in the note, as written. */
function leftToTheNote(first: OrgBlock, later: OrgBlock): string[] {
  const out: string[] = []
  // A date keeps no other names.
  if (later.aliases.length > 0) out.push(later.aliases.join(', '))
  const taken = (key: 'cover' | 'task' | 'planning') => first[key] !== null && later[key] !== null && later[key] !== first[key]
  if (taken('cover')) out.push(String(later.cover))
  if (taken('task')) out.push(`${String(later.task).toUpperCase()} ${later.content}`)
  if (taken('planning')) out.push(String(later.planning))
  return out
}

/** What a date holds one of, the first's where it has it: its task with when it was done, its view and its question each whole. */
function oneOfEach(first: OrgBlock, later: OrgBlock): Partial<OrgBlock> {
  const task = first.task === null ? later : first
  const planned = first.planning === null ? later : first
  const viewed = VIEW.every((key) => first[key] === null) ? later : first
  const asked = first.kind === null ? later : first
  const out: Partial<OrgBlock> = {
    task: task.task,
    closedAt: task.closedAt,
    planning: planned.planning,
    lastRepeat: planned.lastRepeat,
    kind: asked.kind,
    queryJson: asked.queryJson,
    trailFrom: asked.trailFrom,
    trailTo: asked.trailTo,
    hiddenKeys: first.hiddenKeys.length === 0 ? later.hiddenKeys : first.hiddenKeys,
  }
  for (const key of VIEW) out[key] = viewed[key]
  for (const key of ['icon', 'cover', 'origin', 'changedBy', 'madeAt', 'clipPlace', 'clipDocument'] as const) out[key] = first[key] ?? later[key]
  return out
}

/** The first heading of a date with what a later one holds. */
function joinedWith(first: OrgBlock, later: OrgBlock): OrgBlock {
  const bare = both(first.bareValueIds ?? [], later.bareValueIds ?? [])
  const updated = Math.max(first.updatedAt ?? 0, later.updatedAt ?? 0)
  return {
    ...first,
    ...oneOfEach(first, later),
    note: normalizeNote([first.note, later.note, ...leftToTheNote(first, later)].filter((part) => part !== '').join('\n\n')),
    tags: both(first.tags, later.tags),
    templateDeleted: both(first.templateDeleted, later.templateDeleted),
    properties: both(first.properties, later.properties),
    ...(bare.length > 0 ? { bareValueIds: bare } : {}),
    createdAt: first.createdAt ?? later.createdAt,
    updatedAt: updated === 0 ? null : updated,
  }
}

/** The headings of `blocks` from `from` to `to` as a tree. */
function nodesOf(blocks: readonly OrgBlock[], from: number, to: number): Node[] {
  const top: Node[] = []
  const open: Node[] = []
  for (let i = from; i < to; i++) {
    const node: Node = { block: present(blocks[i]), shift: 0, children: [] }
    while (open.length > 0 && present(open[open.length - 1]).block.level >= node.block.level) open.pop()
    ;(open.length === 0 ? top : present(open[open.length - 1]).children).push(node)
    open.push(node)
  }
  return top
}

function flattened(nodes: readonly Node[], shift: number, out: OrgBlock[]): void {
  for (const node of nodes) {
    const by = shift + node.shift
    out.push(by === 0 ? node.block : { ...node.block, level: node.block.level + by })
    flattened(node.children, by, out)
  }
}

/** The files' headings with the Trash's, each date of the Calendar once, and how many headings were read as another. */
interface JoinedDates {
  grafted: GraftedTrash
  joined: number
}

/** `grafted` with each year, month and day of the Calendar read as one heading. */
export function joinRepeatedDates(grafted: GraftedTrash, now: number): JoinedDates {
  const { blocks, trashed } = grafted
  const span = calendarSpan(blocks)
  if (span === null || !needsJoining(blocks, span, trashed)) return { grafted, joined: 0 }

  /** How many headings carry each id, the Trash's among them. */
  const carried = new Map<string, number>()
  for (const b of blocks) if (b.id !== null) carried.set(b.id, (carried.get(b.id) ?? 0) + 1)
  const moved = new Map<string, string>()
  let joined = 0

  /** One date's headings as one: the id that stays, and what they hold together. */
  const oneOf = (members: readonly OrgBlock[], dateId: string): OrgBlock => {
    const elsewhere = (id: string) => (carried.get(id) ?? 0) - members.filter((m) => m.id === id).length > 0
    const keeper = members.find((m) => m.id === dateId) ?? present(members[0])
    // Its own id, unless another heading carries it (a day copied and given
    // another date): that id, and the links to it, are the other's.
    const own = keeper.id !== null && !elsewhere(keeper.id) ? keeper.id : null
    // With none, the tree pass gives it its date's, unless that one is taken.
    const id = own ?? (elsewhere(dateId) ? newBlockId(keeper.createdAt ?? now) : null)
    for (const m of members) if (m.id !== null && m.id !== (id ?? dateId) && !elsewhere(m.id)) moved.set(m.id, id ?? dateId)
    const [first, ...later] = members
    return { ...later.reduce(joinedWith, present(first)), id }
  }

  /** The nodes with each date's later headings taken into its first, and the dates among them. */
  const met = (nodes: readonly Node[], depth: Depth): { out: Node[]; dates: Map<string, DateMet> } => {
    const out: Node[] = []
    const dates = new Map<string, DateMet>()
    for (const node of nodes) {
      const { block } = node
      const date = block.id !== null && trashed.has(block.id) ? null : dateIdAt(depth, block)
      const first = date === null ? undefined : dates.get(date)
      if (first === undefined) {
        out.push(node)
        if (date !== null) dates.set(date, { node, members: [block] })
        continue
      }
      joined++
      first.members.push(block)
      const by = first.node.block.level - block.level
      first.node.children.push(...node.children.map((child) => ({ ...child, shift: child.shift + by })))
    }
    return { out, dates }
  }

  const join = (nodes: readonly Node[], depth: Depth): Node[] => {
    const { out, dates } = met(nodes, depth)
    const next = under(depth)
    for (const [date, { node, members }] of dates) {
      if (members.length > 1 || (node.block.id === null && (carried.get(date) ?? 0) > 0)) node.block = { ...oneOf(members, date), level: node.block.level }
      if (next !== null) node.children = join(node.children, next)
    }
    return out
  }

  const calendar: OrgBlock[] = []
  flattened(join(nodesOf(blocks, span.from + 1, span.to), 1), 0, calendar)
  const all = [...blocks.slice(0, span.from + 1), ...calendar, ...blocks.slice(span.to)]
  if (moved.size === 0) return { grafted: { ...grafted, blocks: all }, joined }

  // Every link to a heading read as another goes to the one that stays: no
  // file holds its id once saved. Code is what its author typed.
  const ids = new RegExp([...moved.keys()].map((id) => id.replace(/[^\w-]/gu, '\\$&')).join('|'), 'gu')
  const relink = (b: OrgBlock): OrgBlock => ({ ...relinked(b, ids, moved), id: b.id, ...(b.kind === 'code' ? { content: b.content } : {}) })
  const records = <T>(map: ReadonlyMap<string, T>) => new Map([...map].map(([id, record]) => [id, relinked(record, ids, moved)]))
  return {
    grafted: { ...grafted, blocks: all.map(relink), unlinked: records(grafted.unlinked), from: records(grafted.from), places: records(grafted.places) },
    joined,
  }
}

/** The headings of the files and of the Trash's file as a load reads them, each date of the Calendar once (backlog #1635). */
export function readHeadings(content: string, trash: string | undefined, zone: string, now: number): GraftedTrash {
  const { grafted, joined } = joinRepeatedDates(graftTrash(parse(content, zone), trash === undefined ? [] : parse(trash, zone)), now)
  if (joined > 0) console.log(`[org] joined ${joined} ${joined === 1 ? 'heading' : 'headings'} to the date written before it`)
  return grafted
}

/**
 * Of files changed outside Aleph, the ones above the Calendar's months: a
 * month or a day typed there is written in a file of its own, so the save
 * after writes the one it was typed in again too. Left there, the next load
 * would meet the date twice.
 */
export function aboveTheMonths(paths: readonly string[]): string[] {
  return paths.filter((path) => path === ANCHOR_FILE.get(DAYS_BLOCK_ID) || /^calendar\/\d{4}\.org$/u.test(path))
}
