// A search as a connection writes it and reads it (docs/plans/mcp-guide.md,
// step 3). An app writes a search node's search in Aleph's own `:QUERY:`
// shape, the shared `FilterNode`, with a few leniencies: a tag with its `#`
// or its capitals, a property by its name in any case, a value as text, a
// number or `{"node": id}`, a task state `open`. Each value takes its type
// from the property's definition, since the app can't know it. A search that
// names a property, a tag or a node the workspace lacks is refused whole,
// every problem named by its path, before anything is written.

import { canonicalTagName,
  holdsMeaningClause,
  isThisNode,
  KIND_FILTERS,
  ORIGIN_FILTERS,
  bareKeyDefinition,
  THIS_NODE,
  THIS_DAY,
  THIS_NODE_LABELS,
  THIS_PARENT,
  type FilterNode,
  type PropertyDefinition,
  type PropertyOp,
  type SearchRelation,
  type TagOp,
  type TypedValue, present,
  nowDate } from '@aleph/shared'
import { flattenOrgLabel } from '@aleph/org'
import type { Ctx } from './context.js'
import { AppError } from './context.js'
import { getOptionsContainer, getPropertyDefinitions } from './property-definitions.js'
import { bareKeys } from './adhoc-properties.js'
import { liveTagIdOf } from './tag-lineage.js'

type Db = Ctx['db']

const KINDS = ['all', 'any', 'not', 'tag', 'property', 'relation', 'text', 'meaning', 'task', 'time', 'shape', 'block-kind', 'origin'] as const
type Kind = (typeof KINDS)[number]
const TAG_OPS: readonly TagOp[] = ['has-any', 'has-all', 'exists', 'not-exists']
const PROPERTY_OPS: readonly PropertyOp[] = ['eq', 'neq', 'has-any', 'has-all', 'exists', 'not-exists', 'lt', 'lte', 'gt', 'gte']
const RELATIONS: readonly SearchRelation[] = ['child-of', 'parent-of', 'descendant-of', 'ancestor-of', 'links-to', 'linked-from', 'references', 'part-of', 'made-at']
const TASK_STATES = ['open', 'done', 'any'] as const
const TIME_FIELDS = ['created', 'edited', 'done'] as const
const TIME_OPS = ['on', 'before', 'after', 'within'] as const
const SHAPES = ['children', 'multi-placed'] as const
const EDITED = ['yes', 'no'] as const
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A day the app names, by 'today' or its date; null when the ref names no day. */
export function dayRef(ref: string): { y: number; m: number; d: number; iso: string } | null {
  if (ref === 'today') {
    const now = nowDate()
    const [y, m, d] = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    return { y, m, d, iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
  }
  const match = DATE.exec(ref)
  if (match === null) return null
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) throw AppError.invalidInput(`“${ref}” is no date in the Calendar: write YYYY-MM-DD.`)
  return { y, m, d, iso: ref }
}

/** A node's id from what an app gives: the id, or its first 8 characters or more. A string is the problem. */
export function idFromApp(db: Db, ref: string): { id: string } | { problem: string } {
  if (ref.length < 8) return { problem: `“${ref}” is too short for an id: give 8 characters or more.` }
  const ids = db.prepare("SELECT id FROM blocks WHERE id LIKE ? ESCAPE '\\' LIMIT 2").pluck().all(`${ref.replace(/[\\%_]/g, '\\$&')}%`) as string[]
  if (ids.length === 0) return { problem: `no node has an id starting “${ref}”.` }
  if (ids.length > 1) return { problem: `more than one node has an id starting “${ref}”: give more of it.` }
  return { id: present(ids[0]) }
}

/** A tag's name as an app gives it, made the name a tag keeps: its `#` gone, lowercase. */
export function tagFromApp(raw: string): string {
  return canonicalTagName(raw.trim().replace(/^#+/, ''))
}

/** The definition an app names, by its name, case aside. */
export function propertyNamed(ctx: Ctx, name: string): PropertyDefinition | undefined {
  const defs = getPropertyDefinitions(ctx)
  return defs.find((d) => d.name === name) ?? defs.find((d) => d.name.toLowerCase() === name.trim().toLowerCase())
}

export const noProperty = (name: string) => `no property named “${name}”. tags_and_properties lists the workspace’s properties.`

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const oneOf = <T extends string>(list: readonly T[], x: unknown): x is T => typeof x === 'string' && (list as readonly string[]).includes(x)

class Reader {
  readonly problems: string[] = []
  private defs: PropertyDefinition[] | null = null
  constructor(private readonly ctx: Ctx) {}

  problem(path: string, text: string): null {
    this.problems.push(`${path}: ${text}`)
    return null
  }

  private definitions(): PropertyDefinition[] {
    this.defs ??= getPropertyDefinitions(this.ctx)
    return this.defs
  }

  /** A key nodes hold that no property defines, read as a Text property of its name (docs/plans/ad-hoc-keys.md). */
  private bareKey(key: string): PropertyDefinition | undefined {
    const keys = bareKeys(this.ctx)
    const name = keys.find((k) => k === key) ?? keys.find((k) => k.toLowerCase() === key.trim().toLowerCase())
    return name === undefined ? undefined : bareKeyDefinition(name)
  }

  private choice<T extends string>(path: string, key: string, list: readonly T[], x: unknown): T | null {
    if (x === undefined) return this.problem(path, `${key} is needed.`)
    return oneOf(list, x) ? x : this.problem(path, `${key} takes one of: ${list.join(', ')}.`)
  }

  private text(path: string, key: string, x: unknown): string | null {
    return typeof x === 'string' && x.trim() !== '' ? x : this.problem(path, `${key} is needed.`)
  }

  /** One reader for each kind of condition. */
  private readonly byKind: Record<Kind, (path: string, given: Record<string, unknown>) => FilterNode | null> = {
    all: (path, given) => this.group(path, given, 'all'),
    any: (path, given) => this.group(path, given, 'any'),
    not: (path, given) => this.not(path, given),
    tag: (path, given) => this.tag(path, given),
    property: (path, given) => this.property(path, given),
    relation: (path, given) => this.relation(path, given),
    text: (path, given) => this.textClause(path, given),
    meaning: (path, given) => this.meaning(path, given),
    task: (path, given) => this.task(path, given),
    time: (path, given) => this.time(path, given),
    shape: (path, given) => this.shape(path, given),
    'block-kind': (path, given) => this.blockKind(path, given),
    origin: (path, given) => this.origin(path, given),
  }

  node(path: string, given: unknown): FilterNode | null {
    if (!isObject(given)) return this.problem(path, 'kind is needed.')
    const kind = given['kind']
    if (kind === undefined) return this.problem(path, 'kind is needed.')
    if (!oneOf(KINDS, kind)) return this.problem(path, `“${typeof kind === 'string' ? kind : JSON.stringify(kind)}” is no kind of condition: ${KINDS.join(', ')}.`)
    return this.byKind[kind](path, given)
  }

  private group(path: string, given: Record<string, unknown>, kind: 'all' | 'any'): FilterNode | null {
    const children = given['children']
    if (!Array.isArray(children) || children.length === 0) return this.problem(path, 'children is needed.')
    const read = children.map((c, i) => this.node(`${path}.children[${i}]`, c))
    return read.every((c): c is FilterNode => c !== null) ? { kind, children: read } : null
  }

  private not(path: string, given: Record<string, unknown>): FilterNode | null {
    const child = this.node(`${path}.child`, given['child'])
    if (child === null) return null
    if (holdsMeaningClause(child)) return this.problem(path, 'a meaning condition can’t sit inside not.')
    return { kind: 'not', child }
  }

  private relation(path: string, given: Record<string, unknown>): FilterNode | null {
    const relation = this.choice(path, 'relation', RELATIONS, given['relation'])
    const target = this.target(path, given['target'])
    const depth = given['depth']
    let ok = true
    if (depth !== undefined && (relation !== 'part-of' || typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1)) {
      ok = false
      this.problem(path, 'depth takes a whole number of 1 or more, with part-of alone.')
    }
    if (relation === null || target === null || !ok) return null
    return { kind: 'relation', relation, target, ...(typeof depth === 'number' ? { depth } : {}) }
  }

  private textClause(path: string, given: Record<string, unknown>): FilterNode | null {
    const text = this.text(path, 'text', given['text'])
    const exact = given['exact']
    if (exact !== undefined && typeof exact !== 'boolean') return this.problem(path, 'exact takes one of: true, false.')
    return text === null ? null : { kind: 'text', text, ...(exact === undefined ? {} : { exact }) }
  }

  private meaning(path: string, given: Record<string, unknown>): FilterNode | null {
    const text = this.text(path, 'text', given['text'])
    const count = given['count']
    if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 200)) {
      return this.problem(path, 'count takes a whole number from 1 to 200.')
    }
    return text === null ? null : { kind: 'meaning', text, ...(count === undefined ? {} : { count }) }
  }

  private task(path: string, given: Record<string, unknown>): FilterNode | null {
    const state = this.choice(path, 'state', TASK_STATES, given['state'])
    return state === null ? null : { kind: 'task', state: state === 'open' ? 'todo' : state }
  }

  private shape(path: string, given: Record<string, unknown>): FilterNode | null {
    const shape = this.choice(path, 'shape', SHAPES, given['shape'])
    return shape === null ? null : { kind: 'shape', shape }
  }

  private blockKind(path: string, given: Record<string, unknown>): FilterNode | null {
    const is = this.choice(path, 'is', KIND_FILTERS, given['is'])
    return is === null ? null : { kind: 'block-kind', is }
  }

  private origin(path: string, given: Record<string, unknown>): FilterNode | null {
    const from = this.choice(path, 'from', ORIGIN_FILTERS, given['from'])
    const edited = given['edited'] === undefined ? undefined : this.choice(path, 'edited', EDITED, given['edited'])
    if (from === null || edited === null) return null
    return { kind: 'origin', from, ...(edited === undefined ? {} : { edited }) }
  }

  private tag(path: string, given: Record<string, unknown>): FilterNode | null {
    const op = given['op'] === undefined ? 'has-any' : this.choice(path, 'op', TAG_OPS, given['op'])
    if (op === null) return null
    if (op === 'exists' || op === 'not-exists') return { kind: 'tag', op }
    const raw = given['tags']
    if (!Array.isArray(raw) || raw.length === 0) return this.problem(path, 'tags is needed.')
    const tags: string[] = []
    raw.forEach((t, i) => {
      const name = typeof t === 'string' ? tagFromApp(t) : ''
      if (name === '' || liveTagIdOf(this.ctx.db, name) === null) {
        this.problem(`${path}.tags[${i}]`, `no tag named “${typeof t === 'string' ? t.replace(/^#+/, '') : String(t)}”. tags_and_properties lists the workspace’s tags.`)
      } else tags.push(name)
    })
    return tags.length === raw.length ? { kind: 'tag', op, tags } : null
  }

  private property(path: string, given: Record<string, unknown>): FilterNode | null {
    const key = this.text(path, 'key', given['key'])
    const op = this.choice(path, 'op', PROPERTY_OPS, given['op'])
    if (key === null) return null
    const defs = this.definitions()
    const def = defs.find((d) => d.name === key) ?? defs.find((d) => d.name.toLowerCase() === key.trim().toLowerCase()) ?? this.bareKey(key)
    if (def === undefined) return this.problem(path, noProperty(key))
    if (op === null) return null
    if (op === 'exists' || op === 'not-exists') return { kind: 'property', key: def.name, op, values: [] }
    const raw = given['values']
    const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]
    if (list.length === 0) return this.problem(path, 'values is needed.')
    const values = list.map((v, i) => this.value(`${path}.values[${i}]`, def, v))
    return values.every((v): v is TypedValue => v !== null) ? { kind: 'property', key: def.name, op, values } : null
  }

  private value(path: string, def: PropertyDefinition, given: unknown): TypedValue | null {
    const type = def.type
    if (isObject(given)) return this.nodeValue(path, type, given)
    if (typeof given === 'boolean' && type === 'boolean') return { type, raw: given ? 'true' : 'false' }
    if (typeof given !== 'string' && typeof given !== 'number') return this.problem(path, 'a value is text, a number or {"node": id}.')
    const text = String(given)
    if (type === 'date') return this.dateValue(path, type, text)
    if (type === 'boolean') return this.booleanValue(path, type, text)
    if (def.valuesMode === 'fixed') return this.optionValue(path, def, text)
    return { type, raw: text }
  }

  private nodeValue(path: string, type: PropertyDefinition['type'], given: Record<string, unknown>): TypedValue | null {
    const ref = given['node']
    if (typeof ref !== 'string' || ref === '') return this.problem(path, 'node is needed.')
    if (isThisNode(ref)) return { type, raw: THIS_NODE_LABELS[ref], refBlockId: ref }
    const found = idFromApp(this.ctx.db, ref)
    if ('problem' in found) return this.problem(path, found.problem)
    const content = this.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(found.id) as string
    return { type, raw: flattenOrgLabel(content), refBlockId: found.id }
  }

  private dateValue(path: string, type: PropertyDefinition['type'], text: string): TypedValue | null {
    if (text === 'today' || text === 'now' || text === THIS_DAY) return { type, raw: '', dateConstant: text }
    if (!DAY.test(text) && !MOMENT.test(text)) return this.problem(path, `“${text}” is no date: write YYYY-MM-DD, YYYY-MM-DDTHH:MM, today, now or this-day.`)
    return { type, raw: text }
  }

  private booleanValue(path: string, type: PropertyDefinition['type'], text: string): TypedValue | null {
    const yes = ['true', 'yes'].includes(text.toLowerCase())
    const no = ['false', 'no'].includes(text.toLowerCase())
    if (!yes && !no) return this.problem(path, 'value takes one of: true, false, yes, no.')
    return { type, raw: yes ? 'true' : 'false' }
  }

  private optionValue(path: string, def: PropertyDefinition, text: string): TypedValue | null {
    const options = optionsOf(this.ctx, def.id)
    const option = options.find((o) => o === text) ?? options.find((o) => o.toLowerCase() === text.trim().toLowerCase())
    if (option === undefined) return this.problem(path, `“${text}” is none of ${def.name}’s options: ${options.slice(0, 10).join(', ')}.`)
    return { type: def.type, raw: option }
  }

  private target(path: string, given: unknown): string | null {
    if (typeof given !== 'string' || given === '') return this.problem(path, 'target is needed.')
    if (given === THIS_NODE || given === THIS_PARENT) return given
    const found = idFromApp(this.ctx.db, given)
    return 'problem' in found ? this.problem(path, found.problem) : found.id
  }

  private time(path: string, given: Record<string, unknown>): FilterNode | null {
    const field = this.choice(path, 'field', TIME_FIELDS, given['field'])
    const op = this.choice(path, 'op', TIME_OPS, given['op'])
    if (field === null || op === null) return null
    if (op === 'within') {
      const days = given['days']
      if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) return this.problem(path, 'days is needed.')
      return { kind: 'time', field, op, days }
    }
    const date = given['date']
    if (typeof date !== 'string' || date === '') return this.problem(path, 'date is needed.')
    // "This day", the day the search node sits on (#1587), goes with on, before and after.
    const fits = DAY.test(date) || date === THIS_DAY || (date === 'today' && op === 'on') || (MOMENT.test(date) && op !== 'on')
    if (!fits) return this.problem(path, `“${date}” is no date: write YYYY-MM-DD, YYYY-MM-DDTHH:MM with before and after, today with on, or this-day.`)
    return { kind: 'time', field, op, date }
  }
}

/** A fixed property's options, by their text, in their order. */
export function optionsOf(ctx: Ctx, defId: string): string[] {
  const container = getOptionsContainer(ctx, defId)
  if (container === null) return []
  return ctx.db
    .prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position')
    .pluck()
    .all(container) as string[]
}

/** A search as an app writes it, made the filter a search node keeps. Throws AppError.invalidInput naming every problem, by path. Writes nothing. */
export function queryFromApp(ctx: Ctx, given: unknown): FilterNode {
  const reader = new Reader(ctx)
  const filter = reader.node('query', given)
  const n = reader.problems.length
  if (filter === null || n > 0) {
    throw AppError.invalidInput(`The search has ${n} problem${n === 1 ? '' : 's'}:\n${reader.problems.map((p) => `- ${p}`).join('\n')}\nNothing was written.`)
  }
  return filter
}

/** A kept filter as an app reads it: the shape queryFromApp takes. */
export function queryForApp(filter: FilterNode | null): unknown {
  if (filter === null) return null
  switch (filter.kind) {
    case 'all':
    case 'any':
      return { kind: filter.kind, children: filter.children.map(queryForApp) }
    case 'not':
      return { kind: 'not', child: queryForApp(filter.child) }
    case 'task':
      return { kind: 'task', state: filter.state === 'todo' ? 'open' : filter.state }
    case 'property': {
      const { propertyId: _id, values, ...rest } = filter
      return {
        ...rest,
        values: (values ?? []).map((v) =>
          v.refBlockId !== undefined && v.refBlockId !== null ? { node: v.refBlockId } : v.dateConstant !== undefined ? v.dateConstant : v.raw,
        ),
      }
    }
    default:
      return filter
  }
}
