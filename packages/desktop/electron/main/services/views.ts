// A list's view (V1, docs/plans/views.md): how a parent or a search node
// shows the rows under it. A sort and a group order the list on screen; the
// file keeps your order, so every edit (Enter, Tab, a paste) still acts in
// it. Hide completed leaves done tasks out of the list. Show puts fields'
// values at each row's end, and a search node's results' paths above them.
// Layout lays the rows out as the outline, a document, tabs or cards
// (docs/plans/document-view.md, docs/plans/page-layouts.md); it orders
// nothing. Cards with no fields chosen show each card's own first fields.

import type { Database } from 'better-sqlite3'
import { buildPropertySlugIndex, propertyDrawerKey } from '@aleph/org'
import { CARD_DEFAULT_FIELDS,
  FIELDS_KIND,
  FILTER_HIDE_DONE,
  FORMULA_KIND,
  LIBRARY_BLOCK_ID,
  OPTIONS_KIND,
  TAGS_BLOCK_ID,
  TEMPLATE_KIND,
  formatCardPicture,
  isCoverPicture,
  formatViewGroup,
  formatViewLayout,
  formatViewNumbered,
  formatViewShow,
  formatViewSort,
  formatViewWhere,
  isNoView,
  parseCardPicture,
  parseViewFilter,
  parseViewGroup,
  parseViewLayout,
  parseViewNumbered,
  parseViewShow,
  parseViewSort,
  parseViewWhere,
  plainInline,
  shownFieldIds,
  withShowSettled,
  type Block,
  type BlockView,
  type CardPicture,
  type BlockWithPlacement,
  type ViewDetail,
  type ViewGroup,
  type ViewPlace,
  type ViewSort,
  type ViewSortKey,
  type DrawerViewLines,
  type LibrarySettings, present, viewLayout, fieldValueLabel, type DateShow,
  now as clockNow } from '@aleph/shared'
import { updateWorkspaceSettings } from '../workspace-settings.js'
import { AppError, type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { stripOrgLinks } from './org-links.js'
import { shownLabel } from './value-labels.js'
import { deferredLabelsFrom } from './labels.js'
import { computedShown, formulaValueShown } from './view-formulas.js'
import { cardPictures } from './card-pictures.js'

/** A row of `block_views`, as the views and the writer read it. */
export interface ViewRow {
  block_id: string
  sort_by: string | null
  sort_property_id: string | null
  sort_desc: number
  group_property_id: string | null
  hide_done: number
  show_fields: string | null
  show_path: number
  where_query: string | null
  layout: string | null
  /** Where a card's picture comes from: `none`, `cover` or `field`, then `fit`; null for the cover, cropped. */
  card_picture: string | null
  /** The field a card's picture comes from, when `card_picture` names one. */
  card_picture_property_id: string | null
  /** The list's rows show their numbers. */
  numbered: number
}

/** `show_fields` read back: a list of ids, or null for the default. */
export function readShowFields(json: string | null): string[] | null {
  if (json === null) return null
  try {
    const ids: unknown = JSON.parse(json)
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : null
  } catch {
    // why: a column that isn't JSON reads as the default.
    return null
  }
}

function toView(r: ViewRow): BlockView | null {
  const by = r.sort_by as ViewSortKey | null
  const sortable = by !== null && (by !== 'field' || r.sort_property_id !== null)
  const view: BlockView = {
    sort: sortable ? { by: present(by), propertyId: by === 'field' ? r.sort_property_id : null, desc: r.sort_desc === 1 } : null,
    groupPropertyId: r.group_property_id,
    hideDone: r.hide_done === 1,
    showFields: readShowFields(r.show_fields),
    showPath: r.show_path === 1,
    ...(r.where_query === null ? {} : { where: parseViewWhere(r.where_query) }),
    ...layoutOf(r.layout),
    ...storedCardPicture(r.card_picture, r.card_picture_property_id),
    ...(r.numbered === 1 ? { numbered: true } : {}),
  }
  return isNoView(view) ? null : view
}

/** A stored or written layout as the view's field: none for the outline. */
function layoutOf(text: string | null | undefined): Pick<BlockView, 'layout'> {
  const layout = parseViewLayout(text)
  return layout === null ? {} : { layout }
}

/**
 * A card's picture read back, from the drawer (a field by its key) or the
 * index (by its id): none for the default, for words it doesn't know, and
 * for a field `resolve` can't name, whose cards fall back to their covers.
 */
function readCardPicture(text: string | null | undefined, resolve: (key: string) => string | null): Pick<BlockView, 'cardPicture'> {
  const read = parseCardPicture(text)
  if (read === null) return {}
  const propertyId = read.fieldKey === null ? null : resolve(read.fieldKey)
  if (read.source === 'field' && propertyId === null) return {}
  const picture: CardPicture = { source: read.source, propertyId, fit: read.fit }
  return formatCardPicture(picture, propertyId) === null ? {} : { cardPicture: picture }
}

/**
 * A card's picture as the index keeps it (`card_picture` and
 * `card_picture_property_id`): none for the default, and for a field
 * source that names no field.
 */
export function storedCardPicture(words: string | null, propertyId: string | null): Pick<BlockView, 'cardPicture'> {
  const parts = (words ?? '').split(' ')
  const fit = parts[1] === 'fit'
  const source = parts[0]
  if (source === 'field') return propertyId === null ? {} : { cardPicture: { source, propertyId, fit } }
  if (source !== 'cover' && source !== 'none') return {}
  const picture: CardPicture = { source, propertyId: null, fit }
  return isCoverPicture(picture) ? {} : { cardPicture: picture }
}

/** A view's card picture as the index keeps it: its source and fit, and its field's id. */
function pictureColumns(picture: CardPicture | undefined): { words: string | null; propertyId: string | null } {
  if (picture === undefined || isCoverPicture(picture) || (picture.source === 'field' && picture.propertyId === null)) return { words: null, propertyId: null }
  return { words: `${picture.source}${picture.fit ? ' fit' : ''}`, propertyId: picture.source === 'field' ? picture.propertyId : null }
}

const VIEW_COLUMNS =
  'block_id, sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, where_query, layout, card_picture, card_picture_property_id, numbered'

/** A view's row in `block_views`, its shown list settled; null when nothing is left. */
function viewRowValues(view: BlockView): {
  sortBy: string | null
  sortPropertyId: string | null
  sortDesc: number
  groupPropertyId: string | null
  hideDone: number
  showFields: string | null
  showPath: number
  where: string | null
  layout: string | null
  cardPicture: string | null
  cardPicturePropertyId: string | null
  numbered: number
} | null {
  const settled = withShowSettled(view)
  if (isNoView(settled)) return null
  return {
    sortBy: settled.sort?.by ?? null,
    sortPropertyId: settled.sort?.by === 'field' ? settled.sort.propertyId : null,
    sortDesc: settled.sort?.desc === true ? 1 : 0,
    groupPropertyId: settled.groupPropertyId,
    hideDone: settled.hideDone ? 1 : 0,
    showFields: settled.showFields === null ? null : JSON.stringify(settled.showFields),
    showPath: settled.showPath ? 1 : 0,
    where: formatViewWhere(settled.where),
    layout: formatViewLayout(settled.layout),
    cardPicture: pictureColumns(settled.cardPicture).words,
    cardPicturePropertyId: pictureColumns(settled.cardPicture).propertyId,
    numbered: settled.numbered === true ? 1 : 0,
  }
}

const INSERT_VIEW =
  'INSERT OR REPLACE INTO block_views (block_id, sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, where_query, layout, card_picture, card_picture_property_id, numbered, updated_at) ' +
  'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'

/** Writes a block's view row, or takes it away when the view holds nothing. */
export function writeViewRow(db: Database, blockId: string, view: BlockView | null, now: number): void {
  const row = view === null ? null : viewRowValues(view)
  if (row === null) {
    statement(db, 'DELETE FROM block_views WHERE block_id = ?').run(blockId)
    return
  }
  statement(db, INSERT_VIEW).run(
    blockId, row.sortBy, row.sortPropertyId, row.sortDesc, row.groupPropertyId, row.hideDone, row.showFields, row.showPath, row.where, row.layout, row.cardPicture, row.cardPicturePropertyId, row.numbered, now,
  )
}

/**
 * A tag, a field's definition, and the containers under them (Fields,
 * Template, Options) list in the schema's order: they take no view, and one
 * already in the file is left out (2026-10-11). True when the block `id`
 * names is one.
 */
export const schemaList = (id: string) => `EXISTS (SELECT 1 FROM blocks sb WHERE sb.id = ${id} AND (
  sb.kind IN ('${FIELDS_KIND}', '${TEMPLATE_KIND}', '${OPTIONS_KIND}')
  OR EXISTS (SELECT 1 FROM property_definitions sd WHERE sd.id = sb.id)
  OR EXISTS (SELECT 1 FROM placements sp WHERE sp.block_id = sb.id AND sp.parent_id = '${TAGS_BLOCK_ID}')))`

export function getBlockView(db: Database, blockId: string): BlockView | null {
  const row = statement(db, `SELECT ${VIEW_COLUMNS} FROM block_views WHERE block_id = ? AND NOT ${schemaList('block_id')}`).get(
    blockId,
  ) as ViewRow | undefined
  return row === undefined ? null : toView(row)
}

/** Every listed block's view, in one read, onto its `view`. */
export function attachViews(db: Database, blocks: Array<Pick<Block, 'id' | 'view'>>): void {
  if (blocks.length === 0) return
  const byId = new Map(blocks.map(b => [b.id, b]))
  const rows = db
    .prepare(`SELECT ${VIEW_COLUMNS} FROM block_views WHERE block_id IN (SELECT value FROM json_each(?)) AND NOT ${schemaList('block_id')}`)
    .all(JSON.stringify([...byId.keys()])) as ViewRow[]
  for (const r of rows) {
    const view = toView(r)
    const block = byId.get(r.block_id)
    if (block !== undefined && view !== null) block.view = view
  }
}

/** Sets a block's view; `null`, or a view with nothing in it, clears it. */
export function setBlockView(ctx: Ctx, blockId: string, view: BlockView | null): void {
  const db = ctx.db
  if (statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(blockId) === undefined) throw AppError.notFound(blockId)
  if (view !== null && !isNoView(view) && statement(db, `SELECT 1 WHERE ${schemaList('?')}`).get(blockId) !== undefined) {
    throw AppError.invalidInput('a tag, a field and their containers take no view')
  }
  checkViewFields(db, view)
  const now = clockNow()
  const shown = view?.showFields == null ? view : { ...view, showFields: [...new Set(view.showFields)] }
  writeViewRow(db, blockId, shown, now)
  // The Library's view is the folder's settings', and no file's (EA12c).
  if (blockId === LIBRARY_BLOCK_ID) {
    if (ctx.folder !== undefined) writeLibraryView(ctx.folder, db, shown)
    return
  }
  // A view is something the user made: the block's time moves, as a search
  // node's does when its query changes.
  statement(db, 'UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, blockId)
  ctx.requestOrgSync()
}

/** The fields a view names (sort, group, shown) are fields that exist. */
function checkViewFields(db: Database, view: BlockView | null): void {
  const field = (id: string | null) =>
    id === null || statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?').get(id) !== undefined
  if (view !== null && !field(view.sort?.propertyId ?? null)) throw AppError.invalidInput('no such field to sort by')
  if (view !== null && !field(view.groupPropertyId)) throw AppError.invalidInput('no such field to group by')
  if (view?.sort?.by === 'field' && view.sort.propertyId === null) throw AppError.invalidInput('a field sort names a field')
  if (view?.showFields != null && !view.showFields.every(field)) throw AppError.invalidInput('no such field to show')
  const picture = view?.cardPicture
  if (picture?.source === 'field' && (picture.propertyId === null || !field(picture.propertyId))) throw AppError.invalidInput('no such field to take pictures from')
}

/** The Library's view into the folder's settings. */
function writeLibraryView(folder: NonNullable<Ctx['folder']>, db: Database, shown: BlockView | null): void {
  const row = shown === null ? null : viewRowValues(shown)
  const keys = drawerKeys(db)
  const lines = row === null ? null : viewDrawerValues(
    { ...row, sortDesc: row.sortDesc === 1, hideDone: row.hideDone === 1, showFields: shown?.showFields ?? null, showPath: row.showPath === 1, cardPicture: null, numbered: false },
    id => keys.get(id) ?? null,
  )
  updateWorkspaceSettings(folder, () => ({ library: { view: lines } }))
}

/** Each live field's drawer key, by its definition's id: what a drawer names it by. */
function drawerKeys(db: Database): Map<string, string> {
  const defs = statement(
    db,
    'SELECT d.id AS id, b.content AS name FROM property_definitions d JOIN blocks b ON b.id = d.id WHERE d.id NOT IN (SELECT block_id FROM trash)',
  ).all() as Array<{ id: string; name: string }>
  const slugIndex = buildPropertySlugIndex(defs)
  return new Map(defs.map(d => [d.id, propertyDrawerKey(d.id, d.name, slugIndex)]))
}

/**
 * The Library's view as the folder's settings hold it (EA12c), brought into
 * the index: at every open, since no load reads it from a file. True when
 * the index's changed.
 */
export function applyLibraryView(db: Database, settings: LibrarySettings, now: number): boolean {
  const byKey = new Map([...drawerKeys(db)].map(([id, key]) => [key, id]))
  const lines: DrawerViewLines | null = settings.view
  const view =
    lines === null
      ? null
      : readDrawerView(
          { viewSort: lines.sort, viewGroup: lines.group, viewFilter: lines.filter, viewWhere: lines.where, viewShow: lines.show },
          key => byKey.get(key) ?? null,
        )
  const before = JSON.stringify(getBlockView(db, LIBRARY_BLOCK_ID))
  if (JSON.stringify(view) === before) return false
  writeViewRow(db, LIBRARY_BLOCK_ID, view, now)
  return true
}

// --- the file ----------------------------------------------------------------

/** A block's view as the load reads it from the drawer; a field `resolve` can't name is dropped. */
export function readDrawerView(
  block: {
    viewSort: string | null
    viewGroup: string | null
    viewFilter: string | null
    viewWhere?: string | null
    viewShow: string | null
    viewLayout?: string | null
    viewPicture?: string | null
    viewNumbered?: string | null
  },
  resolve: (key: string) => string | null,
): BlockView | null {
  const sort = block.viewSort === null ? null : parseViewSort(block.viewSort)
  const sortField = sort?.fieldKey != null ? resolve(sort.fieldKey) : null
  const groupKey = block.viewGroup === null ? null : parseViewGroup(block.viewGroup)
  // `:SHOW:` holds the whole list once it is written; absent, the default.
  const show = block.viewShow === null ? null : parseViewShow(block.viewShow)
  const view: BlockView = withShowSettled({
    sort:
      sort === null || (sort.by === 'field' && sortField === null)
        ? null
        : { by: sort.by, propertyId: sort.by === 'field' ? sortField : null, desc: sort.desc },
    groupPropertyId: groupKey === null ? null : resolve(groupKey),
    hideDone: block.viewFilter !== null && parseViewFilter(block.viewFilter),
    showFields:
      show === null ? null : [...new Set(show.fieldKeys.map(resolve).filter((id): id is string => id !== null))],
    showPath: show?.path === true,
    ...(block.viewWhere == null ? {} : { where: parseViewWhere(block.viewWhere) }),
    ...layoutOf(block.viewLayout),
    ...readCardPicture(block.viewPicture, resolve),
    ...(parseViewNumbered(block.viewNumbered) ? { numbered: true } : {}),
  })
  return isNoView(view) ? null : view
}

/** A view's drawer lines' values, its fields named by `key`; null when nothing is left to write. */
export function viewDrawerValues(
  view: {
    sortBy: string | null
    sortPropertyId: string | null
    sortDesc: boolean
    groupPropertyId: string | null
    hideDone: boolean
    showFields: string[] | null
    showPath: boolean
    where?: string | null
    layout?: string | null
    cardPicture?: CardPicture | null
    numbered?: boolean
  },
  key: (propertyId: string) => string | null,
): { sort: string | null; group: string | null; filter: string | null; where: string | null; show: string | null; layout: string | null; picture?: string; numbered?: string } | null {
  const by = view.sortBy as ViewSortKey | null
  const sortKey = by === 'field' && view.sortPropertyId !== null ? key(view.sortPropertyId) : null
  const sort = by === null ? null : formatViewSort({ by, propertyId: view.sortPropertyId, desc: view.sortDesc }, sortKey)
  const groupKey = view.groupPropertyId === null ? null : key(view.groupPropertyId)
  const group = groupKey === null ? null : formatViewGroup(groupKey)
  const filter = view.hideDone ? FILTER_HIDE_DONE : null
  // `:SHOW:` against the default of the sort the file keeps: a field the
  // file leaves out names nothing, in the list or as the sort's.
  const written: ViewSort | null = sort === null || by === null ? null : { by, propertyId: view.sortPropertyId, desc: view.sortDesc }
  const fieldKeys = shownFieldIds({ sort: written, showFields: view.showFields }).flatMap(id => {
    const k = key(id)
    return k === null ? [] : [k]
  })
  const fallback = shownFieldIds({ sort: written, showFields: null }).flatMap(id => {
    const k = key(id)
    return k === null ? [] : [k]
  })
  // Cards with no field chosen show each card's own, so any list they keep is written (docs/plans/page-layouts.md).
  const cards = parseViewLayout(view.layout) === 'cards'
  const isDefault =
    !view.showPath && (cards ? view.showFields === null : fieldKeys.length === fallback.length && fieldKeys.every((k, i) => k === fallback[i]))
  const show = isDefault ? null : formatViewShow(view.showPath, fieldKeys)
  const where = view.where ?? null
  const lines = { sort, group, filter, where, show, layout: formatViewLayout(parseViewLayout(view.layout)) }
  const picture = pictureLine(view.cardPicture, key)
  const numbered = formatViewNumbered(view.numbered)
  const all = { ...lines, ...(picture === null ? {} : { picture }), ...(numbered === null ? {} : { numbered }) }
  return Object.values(all).every(line => line === null) ? null : all
}

/** `:CARD_PICTURE:`'s value, its field by `key`: one gone for good names nothing, and the cards take their covers. */
function pictureLine(picture: CardPicture | null | undefined, key: (propertyId: string) => string | null): string | null {
  return formatCardPicture(picture, picture?.propertyId == null ? null : key(picture.propertyId))
}

// --- a list in its view --------------------------------------------------------

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** A row's text as it reads: links as their labels, no markers. */
function rowText(content: string): string {
  return plainInline(stripOrgLinks(content)).trim()
}

interface FieldValue {
  value: string
  refId: string | null
  /**
   * The node the value is, when it is one: an option, a mentioned node. A
   * value block of the row's own (every value the app makes has one) is
   * none: it reads as its text, so equal values group as one.
   */
  nodeId: string | null
}

interface FieldFacts {
  name: string
  type: string
  dateShow: DateShow
  /** An option's place among its field's options. */
  optionRank: Map<string, number>
  /** Each row's first value. */
  first: Map<string, FieldValue>
}

function fieldFacts(db: Database, propertyId: string, rowIds: readonly string[]): FieldFacts | null {
  const def = statement(db, 'SELECT b.content AS name, pd.type AS type, pd.date_show AS dateShow FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id WHERE pd.id = ?').get(
    propertyId,
  ) as { name: string; type: string; dateShow: string } | undefined
  if (def === undefined) return null
  const options = statement(
    db,
    'SELECT p.block_id AS id FROM placements p WHERE p.parent_id = (' +
      '  SELECT c.id FROM placements cp JOIN blocks c ON c.id = cp.block_id ' +
      '  WHERE cp.parent_id = ? AND c.kind = ? AND c.id NOT IN (SELECT block_id FROM trash) ' +
      '  ORDER BY cp.position LIMIT 1) ' +
      'AND p.block_id NOT IN (SELECT block_id FROM trash) ORDER BY p.position ASC',
    { pluck: true },
  ).all(propertyId, OPTIONS_KIND) as string[]
  const first = new Map<string, FieldValue>()
  for (const r of statement(
    db,
    'SELECT bp.block_id AS block_id, v.value AS value, v.ref_block_id AS ref, ' +
      "CASE WHEN v.value = '' THEN vb.content END AS content, vb.kind AS kind FROM block_properties bp " +
      'JOIN block_property_values v ON v.property_id = bp.id LEFT JOIN blocks vb ON vb.id = v.ref_block_id ' +
      'WHERE bp.property_id = ? AND bp.block_id IN (SELECT value FROM json_each(?)) ' +
      'ORDER BY bp.block_id, v.position ASC, v.rowid ASC',
  ).all(propertyId, JSON.stringify(rowIds)) as Array<{ block_id: string; value: string; ref: string | null; content: string | null; kind: string | null }>) {
    // A label that follows its node sorts and groups by the node's name as
    // the files write it: the one from before a rename's typing until its
    // edit ends, so a list doesn't move under it (EA15b part 2).
    if (!first.has(r.block_id)) {
      const content = r.ref !== null && r.content !== null ? (deferredLabelsFrom(db, r.ref) ?? r.content) : r.content
      first.set(r.block_id, { value: shownLabel(r.value, r.ref, content, r.kind), refId: r.ref, nodeId: null })
    }
  }
  // A value is a node when its block has a place, or another value holds it
  // too; a value block of the row's own has neither.
  const refs = [...new Set([...first.values()].flatMap(v => (v.refId === null ? [] : [v.refId])))]
  const nodes = new Set(
    statement(
      db,
      'SELECT r.value FROM json_each(?) r WHERE EXISTS (SELECT 1 FROM placements p WHERE p.block_id = r.value) ' +
        'OR (SELECT COUNT(*) FROM block_property_values w WHERE w.ref_block_id = r.value) > 1',
      { pluck: true },
    ).all(JSON.stringify(refs)) as string[],
  )
  for (const v of first.values()) if (v.refId !== null && nodes.has(v.refId)) v.nodeId = v.refId
  return { name: rowText(def.name), type: def.type, dateShow: def.dateShow === 'day' || def.dateShow === 'time' ? def.dateShow : 'both', optionRank: new Map(options.map((id, i) => [id, i])), first }
}

/** Compares two values of one field: an option by its place, a number as one, the rest as text. */
function compareValues(f: FieldFacts, a: FieldValue, b: FieldValue): number {
  const ra = a.refId !== null ? f.optionRank.get(a.refId) : undefined
  const rb = b.refId !== null ? f.optionRank.get(b.refId) : undefined
  if (ra !== undefined && rb !== undefined) return ra - rb
  if (f.type === 'number') {
    const na = parseFloat(a.value)
    const nb = parseFloat(b.value)
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
  }
  return collator.compare(rowText(a.value), rowText(b.value))
}

/**
 * The list in its view: done tasks left out when it hides them, and each row
 * given its place and its group. The rows keep the order they came in (your
 * order, for a parent's children), so a caller that walks them still walks
 * the file. Rows with no value of the sort's or the group's field come last,
 * whichever way the sort runs; a row with several values goes by its first.
 */
export function placeInView<T extends BlockWithPlacement>(ctx: Ctx, view: BlockView | null, rows: T[]): T[] {
  if (view === null || isNoView(view)) return rows
  const listed = view.hideDone ? rows.filter(r => r.block.task !== 'done') : rows
  const extras = viewExtras(ctx, view, listed)
  if (view.sort === null && view.groupPropertyId === null && extras === null) return listed

  const order = viewOrder(ctx.db, view, listed)
  // Your order breaks a tie: the rows come in it, so their index is it.
  const entries = listed.map((row, index) => order.keyOf(row, [row.placement.position, index]))
  entries.sort(order.compare)
  let groupStart = 0
  entries.forEach((e, rank) => {
    // The first row of a group: its head comes before it, wherever a window starts.
    const headed = e.group !== null && (rank === 0 || present(entries[rank - 1]).group?.key !== e.group.key)
    if (headed) groupStart = rank
    // A numbered list counts each group from 1, a window into it too (docs/plans/numbered-rows.md).
    const groupAt = view.numbered === true && e.group !== null ? { groupAt: rank - groupStart } : {}
    e.row.view = { rank, group: e.group, sorted: view.sort !== null, ...(headed ? { headed: true as const } : {}), ...groupAt, ...extras?.(e.row.block.id) }
  })
  return listed
}

/** What a view orders a row by: its block's text and times. */
export interface Orderable {
  block: Pick<Block, 'id' | 'content' | 'createdAt' | 'updatedAt'>
}

/** A row as a view orders it: its group and the group's value, its sort key, and its place in your order. */
export interface ViewKey<T> {
  row: T
  /** Your order: the row's position, and what breaks a tie of positions (an index, a rowid). */
  tie: readonly [position: string, then: number]
  group: ViewGroup | null
  groupValue: FieldValue | undefined
  key: number | string | FieldValue | null
}

/** Rows in their group field's value order, those with none last; 0 when the groups tie. */
function compareGroups<T>(groupField: FieldFacts | null, a: ViewKey<T>, b: ViewKey<T>): number {
  if (groupField === null) return 0
  // Groups in their value's order; the rows with none last.
  const ga = a.groupValue
  const gb = b.groupValue
  if (ga === undefined || gb === undefined) return ga !== gb ? (ga === undefined ? 1 : -1) : 0
  const g = compareValues(groupField, ga, gb)
  if (g !== 0) return g
  // Values the comparison calls equal ("Lisboa", "lisboa") but that
  // head groups of their own still keep each group's rows together.
  const ka = a.group?.key ?? ''
  const kb = b.group?.key ?? ''
  return ka !== kb ? (ka < kb ? -1 : 1) : 0
}

/** Rows by their sort keys, the rows with none last whichever way the sort runs; 0 when the keys tie. */
function compareSortKeys<T>(sortField: FieldFacts | null, dir: number, a: ViewKey<T>, b: ViewKey<T>): number {
  if (a.key === null || b.key === null) return a.key !== b.key ? (a.key === null ? 1 : -1) : 0
  const c =
    typeof a.key === 'number' && typeof b.key === 'number'
      ? a.key - b.key
      : typeof a.key === 'string' && typeof b.key === 'string'
        ? collator.compare(a.key, b.key)
        : sortField !== null && typeof a.key === 'object' && typeof b.key === 'object'
          ? compareValues(sortField, a.key, b.key)
          : 0
  return c * dir
}

/**
 * A view's order (`placeInView`) as a key for each row and one comparison,
 * so a list kept in its view places a changed row where a sort would (EA10,
 * docs/plans/ea10-long-lists-by-window.md, Decide first 1). The fields'
 * values are read for `rows`; the comparison reads only the fields' kinds
 * and options, so keys read for other rows compare with these.
 */
export function viewOrder<T extends Orderable>(
  db: Database,
  view: BlockView,
  rows: readonly T[],
): { keyOf: (row: T, tie: readonly [string, number]) => ViewKey<T>; compare: (a: ViewKey<T>, b: ViewKey<T>) => number } {
  const ids = rows.map(r => r.block.id)
  const sortField = view.sort?.by === 'field' && view.sort.propertyId !== null ? fieldFacts(db, view.sort.propertyId, ids) : null
  const groupField = view.groupPropertyId !== null ? fieldFacts(db, view.groupPropertyId, ids) : null

  const groupOf = (r: T): ViewGroup | null => {
    if (groupField === null) return null
    const v = groupField.first.get(r.block.id)
    if (v === undefined) return { key: '', label: `No ${groupField.name || 'value'}`, nodeId: null }
    // A date reads by its field's Show setting and a yes/no as Yes or No (#1793).
    const label = v.nodeId === null ? fieldValueLabel(groupField.type, rowText(v.value), groupField.dateShow) : rowText(v.value)
    return { key: v.nodeId ?? `text:${label}`, label, nodeId: v.nodeId }
  }

  const sortValue = (r: T): number | string | FieldValue | null => {
    switch (view.sort?.by) {
      case 'text': {
        const t = rowText(r.block.content)
        return t === '' ? null : t
      }
      case 'created':
        return r.block.createdAt
      case 'edited':
        return r.block.updatedAt
      case 'field':
        return sortField?.first.get(r.block.id) ?? null
      default:
        return null
    }
  }

  const keyOf = (row: T, tie: readonly [string, number]): ViewKey<T> => ({
    row,
    tie,
    group: groupOf(row),
    groupValue: groupField?.first.get(row.block.id),
    key: sortValue(row),
  })
  const dir = view.sort?.desc === true ? -1 : 1
  const compare = (a: ViewKey<T>, b: ViewKey<T>): number => {
    const byGroup = compareGroups(groupField, a, b)
    if (byGroup !== 0) return byGroup
    if (view.sort !== null) {
      const bySort = compareSortKeys(sortField, dir, a, b)
      if (bySort !== 0) return bySort
    }
    if (a.tie[0] !== b.tie[0]) return a.tie[0] < b.tie[0] ? -1 : 1
    return a.tie[1] - b.tie[1]
  }
  return { keyOf, compare }
}

/**
 * A window of a list whose view keeps your order (no sort, no group), as
 * `placeInView` gives it the window's rows (EA10,
 * docs/plans/ea10-long-lists-by-window.md, §2): each rank from `start`,
 * with the fields the view shows. Done tasks a view hides are left out by
 * the window's read.
 */
export function placeWindowInView<T extends BlockWithPlacement>(ctx: Ctx, view: BlockView | null, rows: T[], start: number): T[] {
  if (view === null || isNoView(view)) return rows
  if (view.sort !== null || view.groupPropertyId !== null) throw new Error('placeWindowInView: a view that sorts or groups orders the whole list')
  const extras = viewExtras(ctx, view, rows)
  if (extras === null) return rows
  rows.forEach((row, i) => {
    row.view = { rank: start + i, group: null, sorted: false, ...extras(row.block.id) }
  })
  return rows
}

/**
 * What a view adds to each of `rows` besides its place: the values of the
 * fields it shows and, under Cards, its picture (`cardPictures`), each read
 * for the whole list at once. Null when it adds nothing.
 */
export function viewExtras(
  ctx: Ctx,
  view: BlockView,
  rows: ReadonlyArray<{ block: Pick<Block, 'id' | 'content'> }>,
): ((blockId: string) => Pick<ViewPlace, 'details' | 'picture'>) | null {
  const details = viewDetails(ctx, view, rows.map(r => r.block.id))
  const pictures = cardPictures(ctx, view, rows)
  if (details === null && pictures === null) return null
  return blockId => {
    const own = details?.get(blockId)
    const picture = pictures?.get(blockId)
    return { ...(own !== undefined ? { details: own } : {}), ...(picture !== undefined ? { picture } : {}) }
  }
}

/**
 * The values each of `rowIds` shows in the fields `view` shows; null when it
 * shows none. Cards with no fields chosen show each card's own first fields
 * (docs/plans/page-layouts.md).
 */
function viewDetails(ctx: Ctx, view: BlockView, rowIds: string[]): Map<string, ViewDetail[]> | null {
  if (view.showFields === null && viewLayout(view) === 'cards') return cardDetails(ctx, rowIds)
  const shown = shownFieldIds(view)
  return shown.length === 0 ? null : shownDetails(ctx, shown, rowIds)
}

/**
 * Each card's own first fields that hold a value, `CARD_DEFAULT_FIELDS` at
 * most, in the order they were added to it: what a card shows when its
 * view's Show names no field.
 */
function cardDetails(ctx: Ctx, rowIds: string[]): Map<string, ViewDetail[]> {
  const own = new Map<string, string[]>()
  for (const r of statement(ctx.db, 'SELECT block_id, property_id FROM block_properties ' +
        "WHERE block_id IN (SELECT value FROM json_each(?)) AND property_id IS NOT NULL AND source <> 'trashed' ORDER BY created_at, rowid")
    .all(JSON.stringify(rowIds)) as Array<{ block_id: string; property_id: string }>) {
    const list = own.get(r.block_id)
    if (list) list.push(r.property_id)
    else own.set(r.block_id, [r.property_id])
  }
  const fieldIds = [...new Set([...own.values()].flat())]
  const all = fieldIds.length === 0 ? new Map<string, ViewDetail[]>() : shownDetails(ctx, fieldIds, rowIds)
  const out = new Map<string, ViewDetail[]>()
  for (const [rowId, ids] of own) {
    const held = all.get(rowId) ?? []
    const picked = ids.flatMap(id => held.filter(d => d.propertyId === id)).slice(0, CARD_DEFAULT_FIELDS)
    if (picked.length > 0) out.set(rowId, picked)
  }
  return out
}

/**
 * Each row's values in the fields its list shows, in the list's order, a
 * field the row holds no value in left out. A date as its value string, a
 * value that is a block as that block's text, so a renamed option reads as
 * it is now. A field in the trash shows nothing, as the file names nothing.
 */
function shownDetails(ctx: Ctx, propertyIds: string[], rowIds: string[]): Map<string, ViewDetail[]> {
  const out = new Map<string, ViewDetail[]>()
  for (const propertyId of propertyIds) {
    const def = statement(
      ctx.db,
      'SELECT b.content AS name, pd.type AS type, pd.set_by AS setBy, pd.date_show AS dateShow FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
        'WHERE pd.id = ? AND pd.id NOT IN (SELECT block_id FROM trash)',
    ).get(propertyId) as { name: string; type: string; setBy: string | null; dateShow: string } | undefined
    if (def === undefined) continue
    // A property set by a formula shows its value worked out for each row (FX4 2.16).
    const values = def.setBy === 'formula' ? computedShown(ctx, propertyId, rowIds) : shownValues(ctx, propertyId, def.type, rowIds)
    const name = rowText(def.name)
    for (const [rowId, list] of values) {
      const detail: ViewDetail = { propertyId, name, type: def.type, values: list, ...(def.dateShow === 'day' || def.dateShow === 'time' ? { dateShow: def.dateShow } : {}) }
      const row = out.get(rowId)
      if (row) row.push(detail)
      else out.set(rowId, [detail])
    }
  }
  return out
}

/** One field's non-blank values for each of `rowIds`, a date as its string, a block as its text, a formula value as its result. */
function shownValues(ctx: Ctx, propertyId: string, type: string, rowIds: string[]): Map<string, string[]> {
  const values = new Map<string, string[]>()
  for (const r of statement(ctx.db, 'SELECT bp.block_id AS block_id, v.value AS value, v.ref_block_id AS ref, rb.content AS ref_text, rb.kind AS ref_kind ' +
        'FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id LEFT JOIN blocks rb ON rb.id = v.ref_block_id ' +
        'WHERE bp.property_id = ? AND bp.block_id IN (SELECT value FROM json_each(?)) ' +
        'ORDER BY bp.block_id, v.position ASC, v.rowid ASC')
    .all(propertyId, JSON.stringify(rowIds)) as Array<{ block_id: string; value: string; ref: string | null; ref_text: string | null; ref_kind: string | null }>) {
    const text = type === 'date' ? r.value : r.ref_kind === FORMULA_KIND && r.ref !== null ? formulaValueShown(ctx, r.ref) : (r.ref_text ?? r.value)
    if (text.trim() === '') continue
    const list = values.get(r.block_id)
    if (list) list.push(text)
    else values.set(r.block_id, [text])
  }
  return values
}
