import type {
  FilterNode,
  PropertyOp,
  SearchQuery,
  SearchRelation,
  TagOp,
  ShapeFilter,
  KindFilter,
  OriginFilter,
  TaskFilterState,
  TimeField,
  TypedValue,
} from '@aleph/shared'
import { MEANING_DEFAULT_COUNT, PART_OF_DEFAULT_DEPTH, THIS_DAY, tagFilterParts, present, now } from '@aleph/shared'

// ---------------------------------------------------------------------------
// Draft model (UI-flat) ↔ FilterNode (recursive AST)
// ---------------------------------------------------------------------------

export type Combinator = 'all' | 'any'

export type ClauseDraft =
  | { id: string; kind: 'tag'; op: TagOp; tags: string[]; not: boolean }
  | {
      id: string
      kind: 'property'
      propertyId: string
      op: PropertyOp
      values: TypedValue[]
      not: boolean
      /**
       * Set when the stored clause named a property by a key that no
       * definition currently answers to — renamed, trashed, or not yet
       * created. The draft has no id to work with, so it keeps the key
       * verbatim and hands it back on save. See `clauseToFilter`.
       */
      unresolvedKey?: string
    }
  | {
      id: string
      kind: 'relation'
      relation: SearchRelation
      target: string
      /** Part of's levels; 0, an empty field, for the whole chain. */
      depth: number
      not: boolean
    }
  | { id: string; kind: 'text'; text: string; exact: boolean; not: boolean }
  // A meaning clause offers no Not (decided with S4: "far in meaning" has
  // no edge a user could predict), so its draft keeps `not` false.
  | { id: string; kind: 'meaning'; text: string; count: number; not: boolean }
  | { id: string; kind: 'task'; state: TaskFilterState; not: boolean }
  | { id: string; kind: 'shape'; shape: ShapeFilter; not: boolean }
  | { id: string; kind: 'block-kind'; is: KindFilter; not: boolean }
  | { id: string; kind: 'origin'; from: OriginFilter; edited: 'any' | 'yes' | 'no'; not: boolean }
  | {
      id: string
      kind: 'time'
      field: TimeField
      op: 'before' | 'after' | 'on' | 'within'
      date: string
      days: number
      not: boolean
    }

export interface PanelDraft {
  combinator: Combinator
  clauses: ClauseDraft[]
  /** The stored search couldn't be read (#1477): the panel says so until a clause is added. */
  unreadable?: true
}

const BLOCK_KIND = 'block-kind'
let draftIdSeq = 0
export const nextDraftId = () => `c-${now()}-${draftIdSeq++}`

// Stored queries name a property by its key rather than its UUID, so a
// `:QUERY:` line in the org file is readable (decision [130], 2026-08-27).
// The draft keeps working in UUIDs — the definitions list is keyed that way
// and ids are stable across renames — so the conversion happens here, at the
// persistence boundary, and nowhere else.
function clauseToFilter(c: ClauseDraft, keyById: (id: string) => string | undefined): FilterNode | null {
  const inner = clauseInner(c, keyById)
  if (inner === null) return null
  // A meaning clause offers no Not (S4): written as it stands.
  if (c.kind === 'meaning') return inner
  return c.not ? { kind: 'not', child: inner } : inner
}

type DraftOf<K extends ClauseDraft['kind']> = Extract<ClauseDraft, { kind: K }>

/** The filter a clause says, without its Not; null where it says nothing yet. */
function clauseInner(c: ClauseDraft, keyById: (id: string) => string | undefined): FilterNode | null {
  switch (c.kind) {
    case 'tag':
      return tagInner(c)
    case 'relation':
      return relationInner(c)
    case 'text':
      return textInner(c)
    case 'meaning':
      return meaningInner(c)
    case 'task':
      return { kind: 'task', state: c.state }
    case 'shape':
      return { kind: 'shape', shape: c.shape }
    case BLOCK_KIND:
      return { kind: BLOCK_KIND, is: c.is }
    case 'origin':
      return { kind: 'origin', from: c.from, ...(c.edited === 'any' ? {} : { edited: c.edited }) }
    case 'time':
      return timeInner(c)
    case 'property':
      return propertyInner(c, keyById)
  }
}

function tagInner(c: DraftOf<'tag'>): FilterNode | null {
  // A list op with no tags yet says nothing; the presence ops need none.
  const takesTags = c.op === 'has-any' || c.op === 'has-all'
  if (takesTags && c.tags.length === 0) return null
  return { kind: 'tag', op: c.op, tags: takesTags ? c.tags : [] }
}

function relationInner(c: DraftOf<'relation'>): FilterNode | null {
  if (!c.target) return null
  return {
    kind: 'relation',
    relation: c.relation,
    target: c.target,
    ...(c.relation === 'part-of' && c.depth >= 1 ? { depth: Math.floor(c.depth) } : {}),
  }
}

function textInner(c: DraftOf<'text'>): FilterNode | null {
  if (c.text.trim() === '') return null
  return { kind: 'text', text: c.text.trim(), ...(c.exact ? { exact: true } : {}) }
}

function meaningInner(c: DraftOf<'meaning'>): FilterNode | null {
  if (c.text.trim() === '') return null
  const count = Number.isFinite(c.count) && c.count >= 1 ? Math.min(Math.floor(c.count), 1000) : MEANING_DEFAULT_COUNT
  // Written out even at the default, so the `:QUERY:` line reads whole.
  return { kind: 'meaning', text: c.text.trim(), count }
}

function timeInner(c: DraftOf<'time'>): FilterNode | null {
  if (c.op === 'within') {
    if (!(c.days > 0)) return null
    return { kind: 'time', field: c.field, op: 'within', days: c.days }
  }
  if (!c.date) return null
  return { kind: 'time', field: c.field, op: c.op, date: c.date }
}

function propertyInner(c: DraftOf<'property'>, keyById: (id: string) => string | undefined): FilterNode | null {
  // exists / not-exists ignore the values list; everything else needs at
  // least one value to be a meaningful filter.
  const valuelessOp = c.op === 'exists' || c.op === 'not-exists'
  if (!valuelessOp && c.values.length === 0) return null
  if (!c.propertyId) {
    // No id, but the stored clause named a key we could not resolve. Write
    // the key straight back rather than returning null: dropping it would
    // silently delete a filter the user can still see on screen, because a
    // definition was renamed. It starts resolving again the moment a
    // property answers to that name.
    if (!c.unresolvedKey) return null
    return { kind: 'property', key: c.unresolvedKey, op: c.op, values: c.values }
  }
  // A definition trashed while the panel was open keeps the key the
  // clause was read with, so the filter survives and matches nothing.
  const key = keyById(c.propertyId) ?? c.unresolvedKey
  if (!key) return null
  return { kind: 'property', key, op: c.op, values: c.values }
}

/** Whether a clause of the draft compares a date with "this day" (#1587). */
export function draftHoldsThisDay(draft: PanelDraft): boolean {
  return draft.clauses.some((c) => (c.kind === 'time' ? c.date === THIS_DAY : c.kind === 'property' && c.values.some((v) => v.dateConstant === THIS_DAY)))
}

export function draftToQuery(d: PanelDraft, keyById: (id: string) => string | undefined): SearchQuery {
  const childFilters = d.clauses.map((c) => clauseToFilter(c, keyById)).filter((f): f is FilterNode => f !== null)
  if (childFilters.length === 0) return { filter: null }
  if (childFilters.length === 1) {
    // Preserve the combinator even with a single clause so the user's
    // intent survives a round-trip — adding a second clause should keep
    // the original `any` they chose.
    return { filter: { kind: d.combinator, children: childFilters } }
  }
  return { filter: { kind: d.combinator, children: childFilters } }
}

function unwrap(node: FilterNode): { not: boolean; inner: FilterNode } {
  if (node.kind === 'not') return { not: true, inner: node.child }
  return { not: false, inner: node }
}

export function queryToDraft(q: SearchQuery | null, idByKey: (key: string) => string | undefined): PanelDraft {
  if (q?.unreadable === true) return { combinator: 'all', clauses: [], unreadable: true }
  if (!q?.filter) return { combinator: 'all', clauses: [] }
  const f = q.filter
  if (f.kind === 'all' || f.kind === 'any') {
    const clauses: ClauseDraft[] = []
    for (const child of f.children) {
      const c = filterToClause(child, idByKey)
      if (c) clauses.push(c)
    }
    return { combinator: f.kind, clauses }
  }
  // Single non-group filter at the root → wrap into AND group with one clause.
  const c = filterToClause(f, idByKey)
  return { combinator: 'all', clauses: c ? [c] : [] }
}

function filterToClause(node: FilterNode, idByKey: (key: string) => string | undefined): ClauseDraft | null {
  const { not, inner } = unwrap(node)
  switch (inner.kind) {
    case 'tag': {
      const { op, tags } = tagFilterParts(inner)
      return { id: nextDraftId(), kind: 'tag', op, tags, not }
    }
    case 'relation': {
      // A stored Part of with no depth goes through the whole chain; another
      // relation keeps the default, for a switch to Part of.
      const depth = inner.relation === 'part-of' ? (inner.depth ?? 0) : PART_OF_DEFAULT_DEPTH
      return { id: nextDraftId(), kind: 'relation', relation: inner.relation, target: inner.target, depth, not }
    }
    case 'text':
      return { id: nextDraftId(), kind: 'text', text: inner.text, exact: inner.exact ?? false, not }
    case 'meaning':
      // A Not around it (only an edit outside Aleph writes one) matches
      // nothing until saved again; the draft shows the clause itself.
      return { id: nextDraftId(), kind: 'meaning', text: inner.text, count: inner.count ?? MEANING_DEFAULT_COUNT, not: false }
    case 'task':
      return { id: nextDraftId(), kind: 'task', state: inner.state, not }
    case 'shape':
      return { id: nextDraftId(), kind: 'shape', shape: inner.shape, not }
    case BLOCK_KIND:
      return { id: nextDraftId(), kind: BLOCK_KIND, is: inner.is, not }
    case 'origin':
      return { id: nextDraftId(), kind: 'origin', from: inner.from, edited: inner.edited ?? 'any', not }
    case 'time':
      return {
        id: nextDraftId(),
        kind: 'time',
        field: inner.field,
        op: inner.op,
        date: inner.date ?? '',
        days: inner.days ?? 7,
        not,
      }
    case 'property':
      return propertyClause(inner, not, idByKey)
    default:
      // Nested groups aren't represented in the flat MVP UI — drop them.
      return null
  }
}

function propertyClause(inner: Extract<FilterNode, { kind: 'property' }>, not: boolean, idByKey: (key: string) => string | undefined): ClauseDraft {
  // An unresolvable key yields an empty id, which renders as an unset
  // property picker rather than a silently wrong one, but the key itself
  // is kept so the next save can hand it back intact.
  const resolved = inner.key !== undefined ? idByKey(inner.key) : undefined
  const propertyId = resolved ?? ''
  // A stored clause may lack either: the file is read from outside.
  const stored: Partial<Pick<typeof inner, 'op' | 'values'>> = inner
  return {
    id: nextDraftId(),
    kind: 'property',
    propertyId,
    op: stored.op ?? 'has-any',
    values: stored.values ?? [],
    not,
    ...(inner.key !== undefined && resolved === undefined ? { unresolvedKey: inner.key } : {}),
  }
}

// ---------------------------------------------------------------------------
// Tag ⇄ property constraints (`all` mode only)
// ---------------------------------------------------------------------------

/** Tags a clause names positively, i.e. that a match must carry some of. */
export function positiveTagsOf(c: ClauseDraft): string[] {
  if (c.kind !== 'tag' || c.not) return []
  if (c.op !== 'has-any' && c.op !== 'has-all') return []
  return c.tags
}

/**
 * Which properties a block matching every clause can carry, as far as the
 * positive tag clauses say: an `is all of` clause gives the intersection of
 * its tags' schemas, an `is one of` clause the union, since a match carries
 * at least one of them. Null when no clause constrains.
 *
 * `schemaOf` returning undefined means "not loaded yet", read as no
 * constraint from that tag, so the property picker never empties on first
 * paint.
 */
export function allowedPropertiesFor(clauses: ClauseDraft[], schemaOf: (tag: string) => Set<string> | undefined): Set<string> | null {
  let out: Set<string> | null = null
  for (const c of clauses) {
    const tags = positiveTagsOf(c)
    if (c.kind !== 'tag' || tags.length === 0) continue
    const clauseSet = clauseProperties(c.op, tags.map(schemaOf))
    if (clauseSet === null) continue
    if (out === null) out = clauseSet
    else keepOnly(out, clauseSet)
  }
  return out
}

/** The properties one tag clause allows, from its tags' schemas; null when they constrain nothing yet. */
function clauseProperties(op: TagOp, schemas: Array<Set<string> | undefined>): Set<string> | null {
  if (op === 'has-all') return intersectionOf(schemas)
  if (schemas.some((ids) => ids === undefined)) return null
  const union = new Set<string>()
  for (const ids of schemas) for (const v of present(ids)) union.add(v)
  return union
}

/** What every loaded schema holds; null when none is loaded. */
function intersectionOf(schemas: Array<Set<string> | undefined>): Set<string> | null {
  let clauseSet: Set<string> | null = null
  for (const ids of schemas) {
    if (!ids) continue
    if (clauseSet === null) clauseSet = new Set(ids)
    else keepOnly(clauseSet, ids)
  }
  return clauseSet
}

/** `set` without what `keep` lacks. */
function keepOnly(set: Set<string>, keep: ReadonlySet<string>): void {
  for (const v of set) if (!keep.has(v)) set.delete(v)
}

/**
 * Where the panel's query lives: a search node's own (the default), or a
 * list's filter, which the View panel keeps in the list's view
 * (docs/plans/view-filter.md). The same editor either way (rule §10).
 */
export interface QuerySource {
  load: () => Promise<SearchQuery | null>
  save: (query: SearchQuery) => Promise<void>
}

/** The clause each "+" button of the panel adds, in the buttons' order after Tag and Property. */
export const NEW_CLAUSES: Array<{ label: string; make: () => ClauseDraft }> = [
  { label: '+ Node', make: () => ({ id: nextDraftId(), kind: 'relation', relation: 'child-of', target: '', depth: PART_OF_DEFAULT_DEPTH, not: false }) },
  { label: '+ Text', make: () => ({ id: nextDraftId(), kind: 'text', text: '', exact: false, not: false }) },
  { label: '+ Meaning', make: () => ({ id: nextDraftId(), kind: 'meaning', text: '', count: MEANING_DEFAULT_COUNT, not: false }) },
  { label: '+ Date', make: () => ({ id: nextDraftId(), kind: 'time', field: 'created', op: 'within', date: 'today', days: 7, not: false }) },
  { label: '+ Task', make: () => ({ id: nextDraftId(), kind: 'task', state: 'todo', not: false }) },
  { label: '+ Shape', make: () => ({ id: nextDraftId(), kind: 'shape', shape: 'children', not: false }) },
  { label: '+ Kind', make: () => ({ id: nextDraftId(), kind: BLOCK_KIND, is: 'search', not: false }) },
  { label: '+ Place', make: () => ({ id: nextDraftId(), kind: 'relation', relation: 'made-at', target: '', depth: 0, not: false }) },
  { label: '+ Origin', make: () => ({ id: nextDraftId(), kind: 'origin', from: 'elsewhere', edited: 'any', not: false }) },
]
