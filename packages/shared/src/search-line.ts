// A search node's search in plain words, one sentence: what the phone shows
// under a search node's title, where the Mac shows the search's conditions
// in its panel (backlog #1826). "Lists the nodes tagged #idea." "Lists the
// open tasks tagged #errand and edited in the last 7 days." The words follow
// docs/voice-and-words.md: the family words for where a node sits, dates as
// the Calendar writes them, “ ” round what was typed and round a node's name.

import { calendarLabel, dayHeading } from './calendar-names.js'
import { present } from './present.js'
import {
  THIS_DAY,
  THIS_NODE,
  THIS_PARENT,
  type FilterNode,
  type KindFilter,
  type OriginFilter,
  type PropertyOp,
  type SearchQuery,
  type SearchRelation,
  type TimeField,
  type TypedValue,
} from './types/search.js'

/** What the sentence needs to know of the workspace: a node's name by its id, null when it has none. */
export interface SearchLineNames {
  node: (id: string) => string | null
}

/** A search with no conditions, and one an edit outside Aleph left unreadable. */
export const SEARCH_LINE_EMPTY = 'This search has no filters yet. Add one on the Mac.'
export const SEARCH_LINE_UNREADABLE = 'Aleph can’t read what this search looks for. Set it again on the Mac.'

/** The sentence for `query`; a node with no stored search reads as one with no conditions. */
export function searchLine(query: SearchQuery | null, names: SearchLineNames): string {
  if (query?.unreadable === true) return SEARCH_LINE_UNREADABLE
  const filter = query?.filter ?? null
  if (filter === null || isEmpty(filter)) return SEARCH_LINE_EMPTY
  if (filter.kind === 'any' && filter.children.length > 1) {
    return `Lists the nodes ${joined(
      filter.children.map((c) => phrase(c, names)),
      'or',
    )}.`
  }
  const clauses = flatAll(filter)
  // The first task or kind clause names what is listed ("the open tasks"); the rest qualify it.
  const at = clauses.findIndex((c) => noun(c) !== null)
  const head = at === -1 ? 'nodes' : (noun(present(clauses[at])) ?? 'nodes')
  const rest = clauses.filter((_, i) => i !== at).map((c) => phrase(c, names))
  return rest.length === 0 ? `Lists the ${head}.` : `Lists the ${head} ${joined(rest, 'and')}.`
}

function isEmpty(f: FilterNode): boolean {
  return (f.kind === 'all' || f.kind === 'any') && f.children.every(isEmpty)
}

/** An `all` group's clauses, nested `all`s opened, empty groups left out. */
function flatAll(f: FilterNode): FilterNode[] {
  if (f.kind === 'all') return f.children.flatMap(flatAll)
  if (f.kind === 'any' && f.children.length === 1) return flatAll(present(f.children[0]))
  return isEmpty(f) ? [] : [f]
}

/** "a", "a and b", "a, b and c". */
function joined(parts: string[], word: 'and' | 'or'): string {
  const last = parts.at(-1) ?? ''
  return parts.length <= 1 ? last : `${parts.slice(0, -1).join(', ')} ${word} ${last}`
}

/** "a", "neither a nor b", "neither a, b nor c". */
function neither(parts: string[]): string {
  const last = parts.at(-1) ?? ''
  return parts.length <= 1 ? last : `neither ${parts.slice(0, -1).join(', ')} nor ${last}`
}

const TASK_NOUNS = { todo: 'open tasks', done: 'done tasks', any: 'tasks' } as const

const KIND_NOUNS: Record<KindFilter, string> = {
  search: 'search nodes',
  code: 'code blocks',
  quote: 'quotes',
  trail: 'trails',
  formula: 'formulas',
  link: 'links',
  number: 'numbers',
  date: 'dates',
}

/** What a clause lists, as the sentence's noun: a task or kind clause that isn't negated. */
function noun(f: FilterNode): string | null {
  if (f.kind === 'task') return TASK_NOUNS[f.state]
  if (f.kind === 'block-kind') return KIND_NOUNS[f.is]
  return null
}

/** A clause as words that follow "nodes". */
function phrase(f: FilterNode, names: SearchLineNames, not = false): string {
  switch (f.kind) {
    case 'all':
    case 'any':
      return groupPhrase(f.kind, f.children, names, not)
    case 'not':
      return phrase(f.child, names, !not)
    case 'tag':
      return tagPhrase(f.op ?? 'has-any', f.tags ?? [], not)
    case 'property':
      return propertyPhrase(f.key ?? '', f.op, f.values, names, not)
    case 'relation':
      return relationPhrase(f.relation, target(f.target, names), f.depth, not)
    case 'time':
      return timePhrase(f.field, f.op, f.date, f.days, not)
    default:
      return simplePhrase(f, not)
  }
}

/** The clauses that take no node, no tag and no value. */
function simplePhrase(f: FilterNode, not: boolean): string {
  const are = not ? 'that aren’t' : 'that are'
  switch (f.kind) {
    case 'text':
      return `${not ? 'not containing' : 'containing'}${f.exact === true ? ' exactly' : ''} ${quoted(f.text)}`
    case 'meaning':
      return `close in meaning to ${quoted(f.text)}`
    case 'task':
      return `${are} ${TASK_NOUNS[f.state]}`
    case 'block-kind':
      return `${are} ${KIND_NOUNS[f.is]}`
    case 'shape':
      if (f.shape === 'children') return not ? 'with no children' : 'with children'
      return not ? 'in one place' : 'in more than one place'
    case 'origin':
      return originPhrase(f.from, f.edited, not)
    default:
      return ''
  }
}

function groupPhrase(kind: 'all' | 'any', children: FilterNode[], names: SearchLineNames, not: boolean): string {
  const parts = children.filter((c) => !isEmpty(c)).map((c) => phrase(c, names))
  const group = parts.length === 1 ? present(parts[0]) : `(${joined(parts, kind === 'all' ? 'and' : 'or')})`
  return not ? `not ${group}` : group
}

function tagPhrase(op: string, tags: string[], not: boolean): string {
  if (op === 'exists' || op === 'not-exists') return (op === 'exists') !== not ? 'with a tag' : 'with no tag'
  if (tags.length === 0) return 'tagged with a tag not picked yet'
  const list = tags.map((t) => `#${t}`)
  if (!not) return `tagged ${joined(list, op === 'has-all' ? 'and' : 'or')}`
  if (list.length === 1) return `not tagged ${present(list[0])}`
  if (op !== 'has-all') return `tagged ${neither(list)}`
  return `not tagged ${list.length === 2 ? 'both' : 'all of'} ${joined(list, 'and')}`
}

/** A property's value in a sentence: a node's name or what was typed in “ ”, a date as the Calendar writes it, a number as it is. */
function value(v: TypedValue, names: SearchLineNames): string {
  if (v.dateConstant === 'today') return 'today'
  if (v.dateConstant === 'now') return 'now'
  if (v.dateConstant === THIS_DAY) return 'this day'
  if (v.refBlockId !== undefined && v.refBlockId !== null && v.refBlockId !== '') return target(v.refBlockId, names)
  if (v.type === 'date') return dateWords(v.raw)
  if (v.type === 'number' || v.type === 'boolean') return v.raw
  return quoted(v.raw)
}

/** The words of a comparison before its value: a date's, then a number's. */
const COMPARED: Partial<Record<PropertyOp, [string, string]>> = {
  lt: ['before', 'less than'],
  lte: ['on or before', 'at most'],
  gt: ['after', 'more than'],
  gte: ['on or after', 'at least'],
}

function propertyPhrase(key: string, op: PropertyOp, values: TypedValue[], names: SearchLineNames, not: boolean): string {
  const whose = `whose ${key.replaceAll('_', ' ')}`
  if (op === 'exists' || op === 'not-exists') return (op === 'exists') !== not ? `${whose} is filled in` : `${whose} is empty`
  const shown = values.map((v) => value(v, names))
  if (shown.length === 0) shown.push('a value not picked yet')
  // `neq` is `eq` said the other way.
  const negated = op === 'neq' ? !not : not
  const is = negated ? 'isn’t' : 'is'
  if (op === 'has-any') return negated && shown.length > 1 ? `${whose} is ${neither(shown)}` : `${whose} ${is} ${joined(shown, 'or')}`
  if (op === 'has-all') return `${whose} ${is} ${joined(shown, 'and')}`
  const compared = COMPARED[op]
  const words = compared === undefined ? '' : `${values[0]?.type === 'date' ? compared[0] : compared[1]} `
  return `${whose} ${is} ${words}${present(shown[0])}`
}

/** A clause's node: "this node", "this node’s parent", or its name in “ ”. */
function target(id: string, names: SearchLineNames): string {
  if (id === THIS_NODE) return 'this node'
  if (id === THIS_PARENT) return 'this node’s parent'
  if (id === '') return 'a node not picked yet'
  const name = names.node(id)
  return name === null ? 'a node that’s gone' : quoted(name)
}

const RELATION_WORDS: Record<SearchRelation, { is: string; not: string }> = {
  'child-of': { is: 'that are children of', not: 'that aren’t children of' },
  'parent-of': { is: 'that are parents of', not: 'that aren’t parents of' },
  'descendant-of': { is: 'that are descendants of', not: 'that aren’t descendants of' },
  'ancestor-of': { is: 'that are ancestors of', not: 'that aren’t ancestors of' },
  'links-to': { is: 'that link to', not: 'that don’t link to' },
  'linked-from': { is: 'linked from', not: 'not linked from' },
  references: { is: 'that reference', not: 'that don’t reference' },
  'part-of': { is: 'part of', not: 'not part of' },
  'made-at': { is: 'made at', not: 'not made at' },
}

function relationPhrase(relation: SearchRelation, node: string, depth: number | undefined, not: boolean): string {
  // The direct parts alone (`depth` 1); a deeper chain reads as part of it.
  const words = relation === 'part-of' && depth === 1 ? { is: 'directly part of', not: 'not directly part of' } : RELATION_WORDS[relation]
  return `${not ? words.not : words.is} ${node}`
}

const ORIGIN_WORDS: Record<OriginFilter, { is: string; not: string }> = {
  elsewhere: { is: 'not typed in Aleph', not: 'typed in Aleph' },
  pasted: { is: 'pasted in', not: 'not pasted in' },
  phone: { is: 'made on the phone', not: 'not made on the phone' },
  app: { is: 'added by an app', not: 'not added by an app' },
}

function originPhrase(from: OriginFilter, edited: 'yes' | 'no' | undefined, not: boolean): string {
  const words = ORIGIN_WORDS[from]
  const since = edited === 'yes' ? ' and edited by you since' : edited === 'no' ? ' and never edited by you' : ''
  return `${not ? words.not : words.is}${since}`
}

const TIME_WORDS: Record<TimeField, string> = { created: 'created', edited: 'edited', done: 'done' }

function timePhrase(field: TimeField, op: 'before' | 'after' | 'on' | 'within', date: string | undefined, days: number | undefined, not: boolean): string {
  const verb = `${not ? 'not ' : ''}${TIME_WORDS[field]}`
  if (op === 'within') {
    const n = days ?? 1
    return `${verb} in the last ${n} ${n === 1 ? 'day' : 'days'}`
  }
  const relative = date === 'today' ? 'today' : date === THIS_DAY ? 'this day' : null
  if (op === 'on' && relative !== null) return `${verb} ${relative}`
  const when = relative ?? (date === undefined || date === '' ? 'a day not picked yet' : dateWords(date))
  return `${verb} ${op} ${when}`
}

/** `2026-10-12` as the Calendar writes it, "Monday, 12 October", and a moment with its time: "Monday, 12 October at 14:00". */
function dateWords(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/u.exec(raw)
  const day = m === null ? null : calendarLabel('day', dayHeading(Number(m[1]), Number(m[2]), Number(m[3])))
  if (m === null || day === null) return quoted(raw)
  return m[4] === undefined ? day : `${day} at ${m[4]}`
}

function quoted(text: string): string {
  return `“${text}”`
}
