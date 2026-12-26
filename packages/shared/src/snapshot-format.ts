// The snapshot's and a capture's formats as code (docs/formats/
// snapshot-and-captures.md): what a reader of `.aleph/snapshot.json` may
// count on, and what a phone writes into `captures/<id>.json`. A port to
// another phone, or any other reader, checks a file against these; the
// desktop's tests hold what it writes to them.

import { isLinkPicturePath, isSnapshotSetBy, LINK_PICTURES_DIR, SNAPSHOT_FILE, type GraphSnapshot } from './types/snapshot.js'
import { VIEW_SORT_KEYS, type ViewSortKey } from './types/view.js'
import { DATE_SHOWS, parseDateValue } from './date-value.js'
import { isPhoneCapture } from './types/capture.js'

/** The snapshot's format version, which a change a reader must know of raises. */
export const SNAPSHOT_VERSION = 1
/** A capture's format version. */
export const CAPTURE_VERSION = 1

export { SNAPSHOT_FILE }

const KINDS = new Set(['search', 'code', 'quote', 'trail', 'formula', 'options', 'fields', 'template'])
const TASKS = new Set(['todo', 'done'])
const RUNS = new Set(['text', 'code', 'link', 'web', 'file'])
const TYPES = new Set(['free', 'number', 'date', 'boolean'])

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

type Snapshot = Partial<GraphSnapshot> & Record<string, unknown>
type Known = (id: unknown, where: string) => void
type SnapshotNode = GraphSnapshot['nodes'][string]

/** Pushes `<at> is not a list` unless `v` is one; otherwise visits each item. */
function eachItem(v: unknown, at: string, out: string[], visit: (item: unknown, i: number) => void): void {
  if (!Array.isArray(v)) out.push(`${at} is not a list`)
  else (v as unknown[]).forEach(visit)
}

function rootProblems(s: Snapshot, known: Known, out: string[]): void {
  if (!isObj(s.roots)) {
    out.push('roots is not an object')
    return
  }
  for (const k of ['home', 'library', 'calendar', 'tags'] as const) known(s.roots[k], `roots.${k}`)
  eachItem(s.roots.pinned, 'roots.pinned', out, (id, i) => {
    known(id, `roots.pinned[${i}]`)
  })
}

function daysProblems(s: Snapshot, known: Known, out: string[]): void {
  if (!isObj(s.days)) {
    out.push('days is not an object')
    return
  }
  for (const [day, id] of Object.entries(s.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) out.push(`days has a key that is no date: ${day}`)
    known(id, `days.${day}`)
  }
}

function tagsProblems(s: Snapshot, out: string[]): void {
  if (!isObj(s.tags)) {
    out.push('tags is not an object')
    return
  }
  for (const [name, t] of Object.entries(s.tags)) {
    if (!isObj(t) || typeof t.id !== 'string') out.push(`tags.${name} has no id`)
    else if (t.fields !== undefined) {
      // The fields a node carrying it has (backlog #1774): each a field the snapshot lists.
      eachItem(t.fields, `tags.${name}.fields`, out, (f, i) => {
        if (!isObj(f) || typeof f['field'] !== 'string' || (f['required'] !== undefined && f['required'] !== true))
          out.push(`tags.${name}.fields[${i}] is not a tag's field`)
        else if (isObj(s.fields) && !(f['field'] in s.fields)) out.push(`tags.${name}.fields[${i}] names no field: ${f['field']}`)
      })
    }
  }
}

function siteIconsProblems(s: Snapshot, out: string[]): void {
  if (s.siteIcons === undefined) return
  if (!isObj(s.siteIcons)) {
    out.push('siteIcons is not an object')
    return
  }
  for (const [site, icon] of Object.entries(s.siteIcons)) {
    if (typeof icon !== 'string' || !icon.startsWith('data:image/')) out.push(`siteIcons.${site} is not an image`)
  }
}

const CARD_KEYS = new Set(['title', 'siteName', 'picture'])

/**
 * One card's page: an object whose title and site's name are strings when
 * there, whose picture is a path under `.aleph/link-pictures/` when there
 * (backlog #1788), and which holds nothing else.
 */
function linkPreviewProblems(page: unknown, at: string, out: string[]): void {
  if (!isObj(page)) {
    out.push(`${at} is not an object`)
    return
  }
  for (const [k, v] of Object.entries(page)) {
    if (!CARD_KEYS.has(k)) out.push(`${at} holds ${k}, which a card has not`)
    else if (typeof v !== 'string') out.push(`${at}.${k} is not a string`)
    else if (k === 'picture' && !isLinkPicturePath(v)) out.push(`${at}.picture is not a file in ${LINK_PICTURES_DIR}/`)
  }
}

/** The cards' pages (docs/plans/web-link-pill.md), each by a web address. */
function linkPreviewsProblems(s: Snapshot, out: string[]): void {
  if (s.linkPreviews === undefined) return
  if (!isObj(s.linkPreviews)) {
    out.push('linkPreviews is not an object')
    return
  }
  for (const [address, page] of Object.entries(s.linkPreviews)) {
    const at = `linkPreviews[${address}]`
    if (!/^https?:\/\//i.test(address)) out.push(`${at} is not a web address`)
    linkPreviewProblems(page, at, out)
  }
}

function fieldsProblems(s: Snapshot, out: string[]): void {
  if (!isObj(s.fields)) {
    out.push('fields is not an object')
    return
  }
  for (const [id, f] of Object.entries(s.fields)) {
    if (!isObj(f) || typeof f.name !== 'string' || typeof f.multi !== 'boolean' || !TYPES.has(f.type)) out.push(`fields.${id} is not a field`)
    else if (f.dateShow !== undefined && !DATE_SHOWS.includes(f.dateShow)) out.push(`fields.${id}.dateShow is not day, time or both`)
    else if (f.setBy !== undefined && (f.type !== 'date' || !isSnapshotSetBy(f.setBy)))
      out.push(`fields.${id}.setBy is not created, edited or done on a Date field`)
  }
}

function filterProblems(n: SnapshotNode, at: string, known: Known, out: string[]): void {
  const f = n.filter
  if (!isObj(f) || typeof f.matched !== 'number' || typeof f.total !== 'number' || !isObj(f.shown)) {
    out.push(`${at}.filter is not a filter`)
    return
  }
  for (const [parent, ids] of Object.entries(f.shown)) {
    known(parent, `${at}.filter.shown`)
    eachItem(ids, `${at}.filter.shown[${parent}]`, out, (r, i) => {
      known(r, `${at}.filter.shown[${parent}][${i}]`)
    })
  }
}

/** A run's `formula` (a formula in a sentence): on a `text` run alone, a value or an error or neither, never both. */
function runFormulaProblems(r: Record<string, unknown>, at: string, out: string[]): void {
  const f = r['formula']
  if (f === undefined) return
  if (r['t'] !== 'text') {
    out.push(`${at} holds a formula and is no text`)
    return
  }
  if (!isObj(f)) {
    out.push(`${at}.formula is not an object`)
    return
  }
  if (f['value'] !== undefined && typeof f['value'] !== 'string') out.push(`${at}.formula.value is not a string`)
  const e = f['error']
  if (e !== undefined && (!isObj(e) || typeof e['token'] !== 'string' || typeof e['words'] !== 'string')) {
    out.push(`${at}.formula.error has no token and words`)
  }
  if (f['value'] !== undefined && e !== undefined) out.push(`${at}.formula has both a value and an error`)
  linksProblems(f, `${at}.formula`, out)
}

function nodeListsProblems(n: SnapshotNode, at: string, known: Known, out: string[]): void {
  if (n.runs !== undefined) {
    eachItem(n.runs, `${at}.runs`, out, (r, i) => {
      if (!isObj(r) || typeof r['s'] !== 'string' || !RUNS.has(String(r['t']))) out.push(`${at}.runs[${i}] is not a run`)
      else {
        if (r['t'] === 'link') known(r['id'], `${at}.runs[${i}]`)
        runFormulaProblems(r, `${at}.runs[${i}]`, out)
      }
    })
  }
  if (n.rows !== undefined)
    eachItem(n.rows, `${at}.rows`, out, (r, i) => {
      known(isObj(r) ? r['id'] : undefined, `${at}.rows[${i}]`)
    })
  if (n.hiddenRows !== undefined)
    eachItem(n.hiddenRows, `${at}.hiddenRows`, out, (id, i) => {
      known(id, `${at}.hiddenRows[${i}]`)
    })
  if (n.results !== undefined)
    eachItem(n.results, `${at}.results`, out, (r, i) => {
      known(r, `${at}.results[${i}]`)
    })
  if (n.filter !== undefined) filterProblems(n, at, known, out)
}

function formulaProblems(f: unknown, at: string, out: string[]): void {
  if (!isObj(f)) {
    out.push(`${at} is not an object`)
    return
  }
  if (f['name'] !== undefined && typeof f['name'] !== 'string') out.push(`${at}.name is not a string`)
  if (f['value'] !== undefined && typeof f['value'] !== 'string') out.push(`${at}.value is not a string`)
  const e = f['error']
  if (e !== undefined && (!isObj(e) || typeof e['token'] !== 'string' || typeof e['words'] !== 'string')) {
    out.push(`${at}.error has no token and words`)
  }
  if (f['value'] !== undefined && e !== undefined) out.push(`${at} has both a value and an error`)
  if (f['value'] === undefined && e === undefined) out.push(`${at} has neither a value nor an error`)
  listProblems(f, at, out)
}

/** A formula's list (FX6): `items` a list of texts, `more` a count above zero, and neither beside an error. */
function listProblems(f: Record<string, unknown>, at: string, out: string[]): void {
  const { items, more } = f
  if (items !== undefined && !(Array.isArray(items) && items.every((item) => typeof item === 'string'))) out.push(`${at}.items is not a list of texts`)
  if (more !== undefined && !(typeof more === 'number' && Number.isInteger(more) && more > 0)) out.push(`${at}.more is not a count above zero`)
  if ((items !== undefined || more !== undefined) && f['error'] !== undefined) out.push(`${at} has both a list and an error`)
  linksProblems(f, at, out)
}

/** The nodes a formula's text links to (backlog #1838): ids, each once. */
function linksProblems(f: Record<string, unknown>, at: string, out: string[]): void {
  const { links } = f
  if (links !== undefined && !(Array.isArray(links) && links.every((id) => typeof id === 'string') && new Set(links).size === links.length)) {
    out.push(`${at}.links is not a list of ids, each once`)
  }
}

/** A node's icon and cover, each a string when there (docs/plans/page-icons-and-covers.md). */
function lookProblems(n: SnapshotNode, at: string, out: string[]): void {
  for (const k of ['icon', 'cover'] as const) if (n[k] !== undefined && typeof n[k] !== 'string') out.push(`${at}.${k} is not a string`)
}

/**
 * A list's view (backlog #1778, #1803 for a plain list): on any node, each
 * field it names one the snapshot lists, and a flag `true` when there.
 */
function viewProblems(n: SnapshotNode, at: string, s: Snapshot, out: string[]): void {
  const v: unknown = n.view
  if (!isObj(v)) {
    out.push(`${at}.view is not an object`)
    return
  }
  const field = (id: unknown, where: string) => {
    if (typeof id !== 'string') out.push(`${where} is not a field's id`)
    else if (isObj(s.fields) && !(id in s.fields)) out.push(`${where} names no field: ${id}`)
  }
  const sort = v['sort']
  if (sort !== undefined) {
    if (!isObj(sort) || !VIEW_SORT_KEYS.includes(sort['by'] as ViewSortKey) || (sort['desc'] !== undefined && sort['desc'] !== true))
      out.push(`${at}.view.sort is not a sort`)
    else if (sort['field'] !== undefined) field(sort['field'], `${at}.view.sort.field`)
  }
  if (v['group'] !== undefined) field(v['group'], `${at}.view.group`)
  if (v['show'] !== undefined)
    eachItem(v['show'], `${at}.view.show`, out, (id, i) => {
      field(id, `${at}.view.show[${i}]`)
    })
  for (const k of ['hideDone', 'paths', 'numbered']) if (v[k] !== undefined && v[k] !== true) out.push(`${at}.view.${k} is not true`)
}

/**
 * A Cards list's cards (backlog #1773): on a node laid out as `cards` alone,
 * `fit` true when there, each picture a path and each field list's ids of
 * fields the snapshot lists, all keyed by an id the node holds in its `rows`
 * or, on a search node, its `results`.
 */
function cardsProblems(n: SnapshotNode, at: string, s: Snapshot, out: string[]): void {
  const c: unknown = n.cards
  if (!isObj(c)) {
    out.push(`${at}.cards is not an object`)
    return
  }
  if (n.layout !== 'cards') out.push(`${at}.cards is on a node that is not laid out as cards`)
  if (c['fit'] !== undefined && c['fit'] !== true) out.push(`${at}.cards.fit is not true`)
  const listed = n.kind === 'search' ? n.results : n.rows?.map((r) => r.id)
  const held = new Set<unknown>(Array.isArray(listed) ? (listed as unknown[]) : [])
  cardPicturesProblems(c['pictures'], held, at, out)
  cardFieldsProblems(c['fields'], held, at, s, out)
}

function cardPicturesProblems(pictures: unknown, held: ReadonlySet<unknown>, at: string, out: string[]): void {
  if (pictures === undefined) return
  if (!isObj(pictures)) {
    out.push(`${at}.cards.pictures is not an object`)
    return
  }
  for (const [id, path] of Object.entries(pictures)) {
    if (!held.has(id)) out.push(`${at}.cards.pictures is no row of the node: ${id}`)
    if (typeof path !== 'string' || path === '') out.push(`${at}.cards.pictures[${id}] is not a path`)
  }
}

function cardFieldsProblems(fields: unknown, held: ReadonlySet<unknown>, at: string, s: Snapshot, out: string[]): void {
  if (fields === undefined) return
  if (!isObj(fields)) {
    out.push(`${at}.cards.fields is not an object`)
    return
  }
  for (const [id, ids] of Object.entries(fields)) {
    if (!held.has(id)) out.push(`${at}.cards.fields is no row of the node: ${id}`)
    eachItem(ids, `${at}.cards.fields[${id}]`, out, (f, i) => {
      const where = `${at}.cards.fields[${id}][${i}]`
      if (typeof f !== 'string') out.push(`${where} is not a field's id`)
      else if (!f.startsWith('key:') && isObj(s.fields) && !(f in s.fields)) out.push(`${where} names no field: ${f}`)
    })
  }
}

/** A node's tags a Calendar level gives it and the fields × took off it, each a list of names (backlog #1774). */
function namesProblems(n: SnapshotNode, at: string, out: string[]): void {
  for (const k of ['implied', 'hidden'] as const) {
    if (n[k] === undefined) continue
    eachItem(n[k], `${at}.${k}`, out, (x, i) => {
      if (typeof x !== 'string') out.push(`${at}.${k}[${i}] is not a string`)
    })
  }
}

/** A copy's Template row and the Template rows a node keeps out (backlog #1586), each a node the snapshot holds. */
function templateProblems(n: SnapshotNode, at: string, known: Known, out: string[]): void {
  if (n.templateSource !== undefined) known(n.templateSource, `${at}.templateSource`)
  if (n.templateDeleted !== undefined)
    eachItem(n.templateDeleted, `${at}.templateDeleted`, out, (id, i) => {
      known(id, `${at}.templateDeleted[${i}]`)
    })
}

const LEVELS = new Set(['year', 'month', 'day'])

/** The tag each Calendar level gives (backlog #1586): a level's name to a tag the snapshot lists, and nothing else. */
function calendarTagsProblems(s: Snapshot, out: string[]): void {
  if (s.calendarTags === undefined) return
  if (!isObj(s.calendarTags)) {
    out.push('calendarTags is not an object')
    return
  }
  for (const [level, tag] of Object.entries(s.calendarTags)) {
    if (!LEVELS.has(level)) out.push(`calendarTags holds ${level}, which is no Calendar level`)
    else if (typeof tag !== 'string') out.push(`calendarTags.${level} is not a tag's name`)
    else if (isObj(s.tags) && !Object.hasOwn(s.tags, tag)) out.push(`calendarTags.${level} names no tag: ${tag}`)
  }
}

/** A node's view and its cards, each when there. */
function layoutProblems(n: SnapshotNode, at: string, s: Snapshot, out: string[]): void {
  if (n.view !== undefined) viewProblems(n, at, s, out)
  if (n.cards !== undefined) cardsProblems(n, at, s, out)
}

/** A search node's sentence (backlog #1826): words, on a search node alone. */
function searchLineProblems(n: SnapshotNode, at: string, out: string[]): void {
  if (n.searchLine === undefined) return
  if (typeof n.searchLine !== 'string' || n.searchLine === '' || n.kind !== 'search') out.push(`${at}.searchLine is not a search node's sentence`)
}

function nodeProblems(n: SnapshotNode, at: string, s: Snapshot, known: Known, out: string[]): void {
  if (typeof n.title !== 'string') out.push(`${at}.title is not a string`)
  lookProblems(n, at, out)
  if (typeof n.created !== 'number' || typeof n.updated !== 'number') out.push(`${at} has no times`)
  if (n.kind !== undefined && !KINDS.has(n.kind)) out.push(`${at}.kind is ${n.kind}`)
  if (n.codeLanguage !== undefined && (typeof n.codeLanguage !== 'string' || n.codeLanguage === '')) out.push(`${at}.codeLanguage is not a language id`)
  searchLineProblems(n, at, out)
  if (n.date !== undefined && (typeof n.date !== 'string' || parseDateValue(n.date) === null)) out.push(`${at}.date is not a date value`)
  if (n.formula !== undefined) formulaProblems(n.formula, `${at}.formula`, out)
  // A list is of nodes or of plain values, never both (FX6).
  if (n.results !== undefined && isObj(n.formula) && n.formula.items !== undefined) out.push(`${at} lists both results and formula.items`)
  if (n.task !== undefined && !TASKS.has(n.task)) out.push(`${at}.task is ${n.task}`)
  nodeListsProblems(n, at, known, out)
  namesProblems(n, at, out)
  templateProblems(n, at, known, out)
  layoutProblems(n, at, s, out)
  placesProblems(n, at, known, out)
  if (n.fields === undefined) return
  eachItem(n.fields, `${at}.fields`, out, (f, i) => {
    if (!isObj(f) || typeof f['field'] !== 'string' || !Array.isArray(f['values'])) out.push(`${at}.fields[${i}] is not a field's values`)
    else if (!f['field'].startsWith('key:') && isObj(s.fields) && !(f['field'] in s.fields)) out.push(`${at}.fields[${i}] names no field: ${f['field']}`)
    else if (f['section'] !== undefined && (typeof f['section'] !== 'string' || f['section'] === '')) out.push(`${at}.fields[${i}].section is not a heading`)
  })
}

/**
 * A node's places (backlog #1801): two or more, each a node the snapshot holds, since a list's `rows` or
 * `hiddenRows` name a node's one place (backlog #1819); and a place's coordinates.
 */
function placesProblems(n: SnapshotNode, at: string, known: Known, out: string[]): void {
  if (n.coordinates !== undefined) coordinatesProblems(n.coordinates, `${at}.coordinates`, out)
  if (n.places === undefined) return
  eachItem(n.places, `${at}.places`, out, (id, i) => {
    known(id, `${at}.places[${i}]`)
  })
  if (Array.isArray(n.places) && n.places.length === 0) out.push(`${at}.places holds none`)
  else if (Array.isArray(n.places) && n.places.length === 1) out.push(`${at}.places holds one place, which its list names`)
}

/** Two finite numbers, a latitude from -90 to 90 and a longitude from -180 to 180. */
function coordinatesProblems(c: unknown, at: string, out: string[]): void {
  const [lat, lon] = Array.isArray(c) && c.length === 2 ? (c as unknown[]) : []
  const within = (x: unknown, limit: number) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= limit
  if (!within(lat, 90) || !within(lon, 180)) out.push(`${at} is not a latitude and a longitude`)
}

/**
 * What is wrong with `v` as a snapshot, each a sentence naming its place
 * (`nodes.<id>.rows[2]`); empty when it is one. Every id it names is a node
 * it holds.
 */
export function snapshotProblems(v: unknown): string[] {
  const out: string[] = []
  if (!isObj(v)) return ['the snapshot is not an object']
  const s = v as Snapshot
  if (s.version !== SNAPSHOT_VERSION) out.push(`version is ${String(s.version)}, not ${SNAPSHOT_VERSION}`)
  for (const k of ['writtenAt'] as const) if (typeof s[k] !== 'number') out.push(`${k} is not a number`)
  for (const k of ['orgSha256', 'resultsSha256'] as const) if (typeof s[k] !== 'string') out.push(`${k} is not a string`)
  if (!isObj(s.nodes)) return [...out, 'nodes is not an object']
  const nodes = s.nodes
  const known: Known = (id, where) => {
    if (typeof id !== 'string' || !(id in nodes)) out.push(`${where} names no node: ${String(id)}`)
  }
  rootProblems(s, known, out)
  daysProblems(s, known, out)
  tagsProblems(s, out)
  calendarTagsProblems(s, out)
  siteIconsProblems(s, out)
  linkPreviewsProblems(s, out)
  fieldsProblems(s, out)
  for (const [id, n] of Object.entries(nodes)) {
    const at = `nodes.${id}`
    if (!isObj(n)) out.push(`${at} is not an object`)
    else nodeProblems(n, at, s, known, out)
  }
  return out
}

/** What is wrong with `v` as a phone's capture; empty when it is one. */
export function captureProblems(v: unknown): string[] {
  if (isPhoneCapture(v)) return []
  return ['not a capture: { version: 1, day: "YYYY-MM-DD", draft: { id (a UUID), content, note, tags, task, createdAt } }']
}
