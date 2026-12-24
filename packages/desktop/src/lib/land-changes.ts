// What a change set lands on what a window shows (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md, The window lands
// change sets): the one map from what the writes changed to the lists the
// window reads again and the topics it notifies. `DataVersion` keeps what is
// on screen and lands what this names, in one commit.
//
// Each rule here is one of the rules `electron/main/change-sets.test.ts`
// holds the main process's change sets to: what a window shows of a block
// changes only where its change set names it, by the kind that lands it.
//
// - A list's rows carry their block, its tags, its counts and marks, and its
//   place in the list's view: a list on screen holding a row whose block is
//   named by any kind that changes those reads that row again, alone where
//   no view orders the list (typing's save reads no list), whole where one
//   does, and a list named is read again where it is on screen.
// - A row's own reads (its counts, its block, whether it can be ticked)
//   follow `block:<id>`; its tags `tags:<id>`; its fields `properties:<id>`,
//   every one of them when a definition or a tag's settings change.
// - Lists of entries (References, a tag's page, inverse relations, the
//   Trash, the pinned rows, Recent, a field's options, a tag's task rows)
//   say which blocks they show and which lists they read (`showBlocks`), and
//   are read again when one is named.
// - A search node's results are read again where the main process names the
//   node (`results`, EA8): its results changed, or hold a block that did.
// - A page's Related is read again where a semantic pass names the page
//   (`related`, EA9), and the index's status at every pass's end (`meaning`).
// - A place whose pin changed (`pins`, docs/plans/map-section.md, part 2)
//   has its Made here read again where a page shows it; the Map takes its
//   pins from the data service's own listener.
// - Whether a row can be ticked depends on where it sits (a day can't be):
//   the rows on screen under a block whose places changed ask again.
// - A formula's value worked out again (`formulas`, FX2): its cell reads it
//   again (`formula:<id>`), and a list on screen holding its row reads that
//   row, so a row it mounts later shows the value its facts carry; so does
//   a formula in a sentence (its key names its row, #1643). A
//   property's computed value is named by its cell's key, the node and the
//   definition (`formula:<node> <definition>`, FX4): the node's row is the
//   one read again. The global `formulas` (every formula worked out again:
//   an open's first build, the numbers settings) reads every list on screen
//   and every value. A rebuild of the keeper (a rollback, a take, the index
//   built again) names only the formulas whose values changed (#1638).
// - A row's links draw the tags of the nodes they link to (`RowFacts.links`):
//   a list on screen, or a list of entries, whose rows link to a node whose
//   tags changed, or one that went to the trash or came back, is read again.
// - A node whose edited time alone moved (`edited`, #1910,
//   docs/plans/field-edit-refresh.md) raises no topic of its row: what shows
//   the time reads it from `lib/edited-times.ts`. A list whose view reads the
//   time (`editedLists`) is read whole where it is on screen, and the entries
//   kept newest first (References, inverse relations, a tag's page, Unlinked
//   mentions) where they show the node.

import { cellKeyParts, inlineKeyParts, type ChangeSet, type ChangeSetGlobal } from '@aleph/shared'

/** Several change sets as one: what they changed, together. */
export interface Changes {
  seqs: number[]
  blocks: Set<string>
  /** Nodes whose edited time alone moved, each with the time named last (#1910). */
  edited: Map<string, number>
  /** Lists whose view reads the edited time of such a node of theirs. */
  editedLists: Set<string>
  /** List keys: a parent's id, 'null' for the roots. */
  lists: Set<string>
  places: Set<string>
  tags: Set<string>
  tagNames: Set<string>
  fields: Set<string>
  refs: Set<string>
  queries: Set<string>
  /** Search nodes whose results changed, or hold a block that did (EA8). */
  results: Set<string>
  /** Pages whose Related a semantic pass could have changed (EA9). */
  related: Set<string>
  /** Places whose pin on the Map changed. */
  pins: Set<string>
  /** Formulas whose value changed (FX2). */
  formulas: Set<string>
  globals: Set<ChangeSetGlobal>
  all: boolean
}

/** A list's topic key: a parent's id, or 'null' for the roots. */
function listKey(parentId: string | null): string {
  return parentId ?? 'null'
}

export function mergeChanges(sets: readonly ChangeSet[]): Changes {
  const c: Changes = {
    seqs: [],
    blocks: new Set(),
    edited: new Map(),
    editedLists: new Set(),
    lists: new Set(),
    places: new Set(),
    tags: new Set(),
    tagNames: new Set(),
    fields: new Set(),
    refs: new Set(),
    queries: new Set(),
    results: new Set(),
    related: new Set(),
    pins: new Set(),
    formulas: new Set(),
    globals: new Set(),
    all: false,
  }
  for (const s of sets) {
    c.seqs.push(s.seq)
    for (const id of s.blocks) c.blocks.add(id)
    mergeEdited(c, s)
    for (const id of s.lists) c.lists.add(listKey(id))
    for (const id of s.places) c.places.add(id)
    for (const id of s.tags) c.tags.add(id)
    for (const name of s.tagNames) c.tagNames.add(name)
    for (const id of s.fields) c.fields.add(id)
    for (const id of s.refs) c.refs.add(id)
    for (const id of s.queries) c.queries.add(id)
    for (const id of s.results) c.results.add(id)
    for (const id of s.related) c.related.add(id)
    for (const id of s.pins ?? []) c.pins.add(id)
    for (const id of s.formulas ?? []) c.formulas.add(id)
    for (const g of s.globals) c.globals.add(g)
    if (s.all === true) c.all = true
  }
  return c
}

/** A change set's edited times into `c`, each node keeping the one named last, and the lists whose view reads them (#1910). */
function mergeEdited(c: Changes, s: ChangeSet): void {
  // The time that arrived last stands, whatever its value: a History restore or a take can carry an older one.
  for (const [id, at] of s.edited ?? []) c.edited.set(id, at)
  for (const id of s.editedLists ?? []) c.editedLists.add(id)
}

/** Whether the change sets name a list: its rows changed, or its view reads a time that moved (#1910). */
export function namesList(c: Pick<Changes, 'lists' | 'editedLists'>, key: string): boolean {
  return c.lists.has(key) || c.editedLists.has(key)
}

/** What a list of entries on screen shows: the blocks of its entries, the lists it read, and the nodes its entries link to. */
export interface ShownEntries {
  blocks: ReadonlySet<string>
  lists: ReadonlySet<string>
  links: ReadonlySet<string>
}

/** What the window shows, as a landing reads it. */
export interface OnScreen {
  /** Each list on screen by its key, with the blocks of its rows. */
  lists: ReadonlyMap<string, ReadonlySet<string>>
  /** Each list on screen by its key, with the nodes its rows link to. */
  links: ReadonlyMap<string, ReadonlySet<string>>
  /**
   * The lists on screen whose rows can be read alone: no view orders them,
   * no block shows twice in them, and none is the Library, whose rows carry
   * a mark only its whole read gives.
   */
  byRow: ReadonlySet<string>
  /** Each topic of entries on screen, with what it shows. */
  entries: ReadonlyMap<string, ShownEntries>
  /** Every topic subscribed now: the kinds read wherever they show. */
  topics: Iterable<string>
}

export interface Landing {
  /** Lists on screen to read again whole, by key. */
  lists: string[]
  /** Lists on screen to read only some rows of again, by key, with those rows' blocks. */
  rows: Array<[string, string[]]>
  /** Topics to notify besides those lists' own. */
  topics: string[]
}

/** Any search node's or trail's question written: the kept trails, which no id names before they are read, read again. */
export const TRAILS_TOPIC = 'trails'

/** The clippings, which end a link to one in a quote mark (`FileNodesProvider`). */
export const CLIPPINGS_TOPIC = 'clippings'

/**
 * The calendar's days (`useCalendarDays`, `useDayYearCss`). They arrive by
 * their own global alone (E110): a day's note, times or mentions change
 * nothing the list shows, and the main process names `days` for a day, month
 * or year that came, went or moved, or a day whose date changed.
 */
export const DAYS_TOPIC = 'days'

/** The semantic index's status: how far a pass has got, at every pass's end (EA9). */
export const SEMANTIC_STATUS_TOPIC = 'semantic-status'

/** The nodes' icons (docs/plans/page-icons-and-covers.md): one set, changed or taken away, anywhere. */
export const LOOKS_TOPIC = 'looks'

/** A formula's value, read again where a cell shows it (`lib/formula-values.ts`): the topic's prefix, then its id. */
export const FORMULA_PREFIX = 'formula:'

/** Every formula's value, worked out again: an open's first build, the numbers settings. */
export const FORMULAS_TOPIC = 'formulas'

/**
 * The lists of entries kept newest edit first, which a node whose edited time
 * moved may move in (#1910): References and Unlinked mentions, inverse
 * relations, a tag's page.
 */
const NEWEST_FIRST = ['references:', 'inverse:', 'blocks-by-tag:']

/** How far below a block whose places changed its rows ask again whether they can be ticked: a day sits three below the Calendar. */
const TICK_DEPTH = 4

/** A block id: anything else in `refs` is a file link's path. */
const BLOCK_ID = /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/

/**
 * The nodes whose tags a link to them draws, changed: retagged, or gone to
 * the trash or back from it, which the trash names among its blocks.
 */
export function relinkedBy(c: Changes): ReadonlySet<string> {
  return new Set([...c.tags, ...(c.globals.has('trash') ? c.blocks : [])])
}

export function landingFor(c: Changes, screen: OnScreen): Landing {
  const topics = new Set<string>()
  const lists = new Set<string>()
  const definitions = c.globals.has('definitions')
  const tagSettings = c.globals.has('tag-settings')

  // A row shows its block, its tags, its counts and marks, and its own
  // list's count of rows and tasks (`RowFacts`): a block named by any of
  // these changed in every row showing it.
  const rows = new Set<string>([...c.blocks, ...c.tags, ...c.places, ...c.refs, ...c.fields])
  for (const key of c.lists) if (key !== 'null') rows.add(key)
  for (const id of rows) topics.add(`block:${id}`)

  for (const key of c.lists) {
    topics.add(`children:${key}`)
    if (screen.lists.has(key)) lists.add(key)
  }
  landEditedTimes(c, screen, lists, topics)
  const listed = landFormulas(c, screen, rows, lists, topics)
  const byRow = new Map<string, string[]>()
  for (const [key, blocks] of screen.lists) {
    if (lists.has(key)) continue
    const named = listed.size < blocks.size ? [...listed].filter((id) => blocks.has(id)) : [...blocks].filter((id) => listed.has(id))
    if (named.length === 0) continue
    if (screen.byRow.has(key)) byRow.set(key, named)
    else lists.add(key)
  }
  // A row's links draw their nodes' tags: a node retagged, or one in the
  // trash or back from it, is read again in every list whose rows link to it.
  const relinked = relinkedBy(c)
  if (relinked.size > 0) {
    for (const [key, targets] of screen.links) if (!lists.has(key) && anyIn(targets, relinked)) lists.add(key)
  }
  for (const key of lists) {
    topics.add(`children:${key}`)
    byRow.delete(key)
  }
  for (const key of byRow.keys()) topics.add(`children:${key}`)

  for (const id of c.tags) topics.add(`tags:${id}`)
  for (const id of [...c.fields, ...c.tags]) topics.add(`properties:${id}`)
  for (const id of [...c.refs, ...c.places]) topics.add(`references:${id}`)
  for (const key of c.lists) if (key !== 'null') topics.add(`references:${key}`)
  for (const id of c.refs) topics.add(`inverse:${id}`)
  for (const id of c.pins) topics.add(`inverse:${id}`)
  for (const name of c.tagNames) topics.add(`blocks-by-tag:${name}`)
  for (const id of c.queries) topics.add(`search:${id}`)
  // A search node's results, kept as the writes come (EA8): read again where
  // a change set names it, and nowhere else.
  for (const id of c.results) topics.add(`search:${id}`)
  if (c.queries.size > 0) topics.add(TRAILS_TOPIC)
  // A page's Related, named by a semantic pass whose vectors could change it (EA9).
  for (const id of c.related) topics.add(`related:${id}`)

  // A row's place decides whether it can be ticked: the rows on screen
  // under a block that moved, came or went ask again.
  let level = [...c.places]
  for (let depth = 0; depth < TICK_DEPTH && level.length > 0; depth++) {
    const next: string[] = []
    for (const id of level) {
      for (const row of screen.lists.get(id) ?? []) {
        topics.add(`can-tick:${row}`)
        next.push(row)
      }
    }
    level = next
  }

  // What every row reads from the definitions and the tags' settings: its
  // fields, whether it can be ticked, the named sections pointing at it. A
  // field's heading or part-of switch, its own or a tag's, moves its holders
  // between a named section and References: both are read again.
  if (definitions || tagSettings) {
    for (const topic of screen.topics) {
      if (topic.startsWith('properties:') || topic.startsWith('can-tick:')) topics.add(topic)
      if (definitions && (topic.startsWith('inverse:') || topic.startsWith('references:'))) topics.add(topic)
    }
  }

  for (const [topic, shown] of screen.entries) {
    if (anyIn(shown.blocks, rows) || anyIn(shown.lists, c.lists) || anyIn(shown.links, relinked)) topics.add(topic)
  }

  if (c.globals.has('trash')) topics.add('trash')
  if (definitions) topics.add('property-definitions')
  if (tagSettings) topics.add('tag-settings')
  // The whole lists the links draw from: the clippings' quote marks.
  if (c.globals.has('clippings')) topics.add(CLIPPINGS_TOPIC)
  if (c.globals.has('days')) topics.add(DAYS_TOPIC)
  if (c.globals.has('meaning')) topics.add(SEMANTIC_STATUS_TOPIC)
  // A node's icon, drawn wherever its name is (docs/plans/page-icons-and-covers.md).
  if (c.globals.has('looks')) topics.add(LOOKS_TOPIC)
  for (const id of c.refs) {
    if (!BLOCK_ID.test(id)) {
      topics.add('file-links')
      break
    }
  }
  return { lists: [...lists], rows: [...byRow], topics: [...topics] }
}

/**
 * Nodes whose edited time alone moved (#1910): no topic of their rows. A list
 * on screen whose view reads the time is read whole, and a list of entries
 * kept newest edit first that shows one of them is read again.
 */
function landEditedTimes(c: Changes, screen: OnScreen, lists: Set<string>, topics: Set<string>): void {
  for (const key of c.editedLists) if (screen.lists.has(key)) lists.add(key)
  if (c.edited.size === 0) return
  const edited: ReadonlySet<string> = new Set(c.edited.keys())
  for (const [topic, shown] of screen.entries) {
    if (NEWEST_FIRST.some((prefix) => topic.startsWith(prefix)) && anyIn(shown.blocks, edited)) topics.add(topic)
  }
}

/**
 * A formula whose value changed (FX2): its cell reads it again, and its rows
 * on screen are read again with the blocks named, for their facts; a
 * property's value (a cell's key, FX4) reads its node's row; a formula in
 * a sentence (its key, FX5) raises its topic alone. Every formula worked
 * out again: every value, and every list on screen. Returns the blocks whose rows a
 * list on screen reads again.
 */
function landFormulas(c: Changes, screen: OnScreen, rows: ReadonlySet<string>, lists: Set<string>, topics: Set<string>): ReadonlySet<string> {
  for (const id of c.formulas) topics.add(`${FORMULA_PREFIX}${id}`)
  if (c.globals.has('formulas')) {
    topics.add(FORMULAS_TOPIC)
    for (const key of screen.lists.keys()) lists.add(key)
  }
  if (c.formulas.size === 0) return rows
  const listed = new Set(rows)
  // A formula in a sentence draws from its key's topic (FX5 2.15) and its row is read again as well, as a formula row's is, so
  // the facts its list holds stay the value now: a row mounted later (a scroll) and the window's check read them (#1643).
  for (const id of c.formulas) listed.add(inlineKeyParts(id)?.block ?? cellKeyParts(id)?.holder ?? id)
  return listed
}

function anyIn(shown: ReadonlySet<string>, named: ReadonlySet<string>): boolean {
  if (shown.size > named.size) {
    for (const id of named) if (shown.has(id)) return true
    return false
  }
  for (const id of shown) if (named.has(id)) return true
  return false
}
