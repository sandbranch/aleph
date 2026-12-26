// A list's view (V1, docs/plans/views.md): how a parent or a search node
// shows the rows under it, sorted, filtered and grouped, and what each row
// shows besides its text. Something the user configures, so it is kept in
// the file, on the block, as `:SORT:`, `:GROUP:`, `:FILTER:`, `:SHOW:`,
// `:LAYOUT:` and `:NUMBERED:`; the file keeps the rows in your order.

import type { AncestorEntry } from './ancestor.js'
import type { SearchQuery } from './search.js'
import type { DateShow } from '../date-value.js'
import { LIBRARY_BLOCK_ID } from '../constants/index.js'
import { present } from '../present'

/** What a list sorts by: the row's text, its times, or a field's value. */
export type ViewSortKey = 'text' | 'created' | 'edited' | 'field'

export const VIEW_SORT_KEYS: readonly ViewSortKey[] = ['text', 'created', 'edited', 'field']

export interface ViewSort {
  by: ViewSortKey
  /** The field, when `by` is `field`: its definition's id. */
  propertyId: string | null
  desc: boolean
}

/**
 * How a list lays its rows out (docs/plans/document-view.md): as the
 * outline, as a document (headings from depth, paragraphs, no bullets), as
 * tabs (#49) or as cards (#1583). One setting, Layout in View…, written as
 * `:LAYOUT:` in the node's drawer; the outline writes nothing.
 */
export type ViewLayout = 'outline' | 'document' | 'tabs' | 'cards'

export const VIEW_LAYOUTS: readonly ViewLayout[] = ['outline', 'document', 'tabs', 'cards']

/** The layouts Aleph draws today, in View…'s order; the rest read as the outline. */
export const BUILT_LAYOUTS: readonly ViewLayout[] = ['outline', 'document', 'tabs', 'cards']

/** How many of its own fields a card shows when the view's Show names none (docs/plans/page-layouts.md). */
export const CARD_DEFAULT_FIELDS = 3

/** A view's layout: the outline when it names none, or one this build doesn't draw. */
export function viewLayout(view: Pick<BlockView, 'layout'> | null | undefined): ViewLayout {
  const layout = view?.layout ?? 'outline'
  return BUILT_LAYOUTS.includes(layout) ? layout : 'outline'
}

/** `:LAYOUT:`'s value read back: a layout's name, any case; null for the outline or a word it doesn't know. */
export function parseViewLayout(text: string | null | undefined): ViewLayout | null {
  const word = (text ?? '').trim().toLowerCase()
  return word !== 'outline' && (VIEW_LAYOUTS as readonly string[]).includes(word) ? (word as ViewLayout) : null
}

/** `:LAYOUT:`'s value: null for the outline, which writes nothing. */
export function formatViewLayout(layout: ViewLayout | null | undefined): string | null {
  return layout == null || layout === 'outline' ? null : layout
}

export interface BlockView {
  sort: ViewSort | null
  /** The field the rows are grouped by: its definition's id. */
  groupPropertyId: string | null
  /** Done tasks are left out (the first filter, "Hide completed"). */
  hideDone: boolean
  /**
   * The fields each row shows at its end, by their definitions' ids, in
   * order. Null for the default: the sort's field, when it sorts by one
   * (`shownFieldIds`). Kept null whenever the list equals the default
   * (`withShowSettled`), as the file writes nothing then.
   */
  showFields: string[] | null
  /** Each of a search node's results shows its path above it. */
  showPath: boolean
  /**
   * The list's filter (docs/plans/view-filter.md): the rows under it a
   * search node's criteria match, each under its parents up to the list.
   * Null for none. Kept in the drawer as `:FILTER_QUERY:`, the query's JSON as a
   * search node's `:QUERY:` holds it.
   */
  where?: SearchQuery | null
  /**
   * How the rows are laid out (`ViewLayout`); absent for the outline. Kept
   * in the drawer as `:LAYOUT:`. A layout this build doesn't draw is kept
   * as written and reads as the outline (`viewLayout`).
   */
  layout?: ViewLayout
  /**
   * Where each card's picture comes from, under Cards
   * (docs/plans/page-icons-and-covers.md); absent for the default, each
   * node's cover, cropped. Kept in the drawer as `:CARD_PICTURE:`, and
   * kept under the other layouts, for a return to Cards.
   */
  cardPicture?: CardPicture
  /**
   * Each row under the list shows its number, and the rows under those carry
   * on from it (docs/plans/numbered-rows.md); absent for off. Kept in the
   * drawer as `:NUMBERED: t`, and kept under Tabs and Cards, which show none.
   * The numbers are worked out in the window and written in no row.
   */
  numbered?: boolean
}

/** Where a card's picture comes from: the node's cover, a field holding an image, or nowhere. */
export type CardPictureSource = 'cover' | 'field' | 'none'

export interface CardPicture {
  source: CardPictureSource
  /** The field holding the picture, when `source` is `field`: its definition's id. */
  propertyId: string | null
  /** Shown whole in its band, rather than cropped at its centre. */
  fit: boolean
}

/** The default: each node's cover, cropped. */
export const COVER_PICTURE: CardPicture = { source: 'cover', propertyId: null, fit: false }

/** A view's card picture: the default when it names none. */
export function cardPictureOf(view: Pick<BlockView, 'cardPicture'> | null | undefined): CardPicture {
  return view?.cardPicture ?? COVER_PICTURE
}

/** Whether a card picture is the default, the cover cropped, which the file writes nothing for. */
export function isCoverPicture(picture: CardPicture | null | undefined): boolean {
  return picture == null || (picture.source === 'cover' && !picture.fit)
}

/** `:CARD_PICTURE:`'s word for a picture shown whole. */
const PICTURE_FIT = 'fit'

/**
 * `:CARD_PICTURE:`'s value: `none`, `cover` or `field <key>`, then `fit`
 * when the picture shows whole. A field is named as `:SORT:` names one, so
 * a field called Cover is no cover. Null for the default, which writes
 * nothing, and for a field `fieldKey` can't name. The index keeps the same
 * words with the field's id for its key.
 */
export function formatCardPicture(picture: CardPicture | null | undefined, fieldKey: string | null): string | null {
  if (picture == null || isCoverPicture(picture)) return null
  if (picture.source === 'field' && fieldKey === null) return null
  const head = picture.source === 'field' ? `field ${present(fieldKey)}` : picture.source
  return picture.fit && picture.source !== 'none' ? `${head} ${PICTURE_FIT}` : head
}

/** `:CARD_PICTURE:` read back: its source, the field's key, and whether it fits; null for text it doesn't know. */
export function parseCardPicture(text: string | null | undefined): { source: CardPictureSource; fieldKey: string | null; fit: boolean } | null {
  const words = (text ?? '').trim().split(/\s+/).filter(w => w !== '')
  const fit = words[words.length - 1]?.toLowerCase() === PICTURE_FIT
  if (fit) words.pop()
  const head = words[0]?.toLowerCase()
  if (head === 'field') return words.length === 2 ? { source: 'field', fieldKey: present(words[1]), fit } : null
  if ((head === 'cover' || head === 'none') && words.length === 1) return { source: head, fieldKey: null, fit }
  return null
}

/** The default: your order, every row, no groups, nothing shown. */
export const NO_VIEW: BlockView = { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, where: null }

/** The fields a list's rows show: the view's own, or the sort's field. */
export function shownFieldIds(view: Pick<BlockView, 'sort' | 'showFields'>): string[] {
  if (view.showFields !== null) return view.showFields
  return view.sort?.by === 'field' && view.sort.propertyId !== null ? [view.sort.propertyId] : []
}

/**
 * `view` with a shown list equal to the default kept as the default. Cards
 * keep any list (docs/plans/page-layouts.md): with none chosen each card
 * shows its own first fields, so an empty list, which shows none, differs.
 */
export function withShowSettled<T extends Pick<BlockView, 'sort' | 'showFields' | 'layout'>>(view: T): T {
  if (view.showFields === null || view.layout === 'cards') return view
  const fallback = shownFieldIds({ sort: view.sort, showFields: null })
  const shown = view.showFields
  const same = fallback.length === shown.length && fallback.every((id, i) => shown[i] === id)
  return same ? { ...view, showFields: null } : view
}

export function isNoView(view: BlockView | null | undefined): boolean {
  return (
    view == null ||
    (view.sort === null &&
      view.groupPropertyId === null &&
      !view.hideDone &&
      !view.showPath &&
      view.where == null &&
      formatViewLayout(view.layout) === null &&
      isCoverPicture(view.cardPicture) &&
      view.numbered !== true &&
      (view.showFields === null || view.showFields.length === 0))
  )
}

/**
 * Whether a change of a list's view lets its rows travel on the row spring
 * (design-system motion rule 2): a new order or grouping moves the rows the
 * list keeps, as an edit does. A change of which rows show (the filter,
 * Completed) puts the rows in place, and so does every other setting, since
 * it moves no row (D125, D134).
 */
export function viewChangeTravels(before: BlockView | null | undefined, after: BlockView | null | undefined): boolean {
  const was = before ?? NO_VIEW
  const now = after ?? NO_VIEW
  if (formatViewWhere(was.where) !== formatViewWhere(now.where) || was.hideDone !== now.hideDone) return false
  const sameSort = was.sort === null || now.sort === null
    ? was.sort === now.sort
    : was.sort.by === now.sort.by && was.sort.propertyId === now.sort.propertyId && was.sort.desc === now.sort.desc
  return !sameSort || was.groupPropertyId !== now.groupPropertyId
}

/**
 * The Library's view at rest: Created, newest first, which a load gives it
 * (EA12c). Its View button shows no dot on it, and Clear brings it back
 * (your answer of 2026-11-13).
 */
const RESTING_SORT: NonNullable<BlockView['sort']> = { by: 'created', propertyId: null, desc: true }
export const LIBRARY_RESTING_VIEW: BlockView = { ...NO_VIEW, sort: RESTING_SORT }

/** The view a list rests on: the Library's own, no view anywhere else. */
export function restingView(blockId: string): BlockView {
  return blockId === LIBRARY_BLOCK_ID ? LIBRARY_RESTING_VIEW : NO_VIEW
}

/** Whether a list's view is the one it rests on: its View button shows no dot, and Clear has nothing to clear. */
export function isRestingView(blockId: string, view: BlockView | null | undefined): boolean {
  if (blockId !== LIBRARY_BLOCK_ID) return isNoView(view)
  if (view == null) return false
  return (
    view.sort !== null &&
    view.sort.by === RESTING_SORT.by &&
    view.sort.desc === RESTING_SORT.desc &&
    isNoView({ ...view, sort: null })
  )
}

/**
 * The group a row falls in: a value that is a node heads it as that node's
 * row; any other value as a label. `key` is empty for the rows with no
 * value, which come last.
 */
export interface ViewGroup {
  key: string
  label: string
  nodeId: string | null
}

export interface HeadingPlace {
  /**
   * In a numbered document read by window, how many headings stand before this
   * row, in its group where the list groups (docs/plans/numbered-rows.md).
   * Beside `ViewPlace`, which a list in your order gives no row.
   */
  headingAt?: number
}

/** Where a row shows in its list's view: its place, and its group. */
export interface ViewPlace {
  rank: number
  group: ViewGroup | null
  /**
   * The first row of its group, which the group's head comes before: a
   * window of a long list that starts inside a group draws no head there
   * (EA10, docs/plans/ea10-long-lists-by-window.md).
   */
  headed?: true
  /** The list is sorted: a row moved by hand can't show where it went. */
  sorted: boolean
  /**
   * The row's place in its group, from 0, in a numbered list that groups
   * (docs/plans/numbered-rows.md): a window of a long list that starts inside
   * a group counts from it. Absent elsewhere.
   */
  groupAt?: number
  /** The values of the fields the list shows, drawn at the row's end. */
  details?: ViewDetail[]
  /** The row's path, drawn above it: a search node's results, with paths on. */
  path?: AncestorEntry[]
  /**
   * A card's picture, its file's path in the folder (`assets/NAME`): the
   * node's cover or the first image in the field its view names
   * (docs/plans/page-icons-and-covers.md). Absent for none.
   */
  picture?: string
}

/**
 * A shown field's values on one row, as stored: a date's value string
 * (`2026-10-08`), the text of a value that is a block. The renderer shows
 * them as their cells do.
 */
export interface ViewDetail {
  propertyId: string
  name: string
  type: string
  values: string[]
  /** What a Date field shows of a value, when not both (docs/plans/date-display.md). */
  dateShow?: DateShow
}

// --- the drawer's words ------------------------------------------------------

/** `:NUMBERED:`'s value: `t`, or null for off, which writes nothing. */
export function formatViewNumbered(numbered: boolean | null | undefined): string | null {
  return numbered === true ? 't' : null
}

/** `:NUMBERED:` read back: on for `t`, any case, and nothing else. */
export function parseViewNumbered(text: string | null | undefined): boolean {
  return (text ?? '').trim().toLowerCase() === 't'
}

/**
 * `:SORT:`'s value: `text`, `created` or `edited`, or `field <key>`, then
 * `desc` when it runs high to low. A field is named by its drawer key, as
 * `:HIDDEN:` names one; the caller turns the key into a definition.
 */
export function formatViewSort(sort: ViewSort, fieldKey: string | null): string | null {
  if (sort.by === 'field') {
    if (fieldKey === null) return null
    return `field ${fieldKey}${sort.desc ? ' desc' : ''}`
  }
  return `${sort.by}${sort.desc ? ' desc' : ''}`
}

/** `:SORT:` read back: the key, the field's drawer key, the direction. */
export function parseViewSort(text: string): { by: ViewSortKey; fieldKey: string | null; desc: boolean } | null {
  const words = text.trim().split(/\s+/).filter(w => w !== '')
  const desc = words[words.length - 1]?.toLowerCase() === 'desc'
  if (desc) words.pop()
  else if (words[words.length - 1]?.toLowerCase() === 'asc') words.pop()
  const by = words[0]?.toLowerCase()
  if (by === 'field') return words.length === 2 ? { by: 'field', fieldKey: present(words[1]), desc } : null
  if ((by === 'text' || by === 'created' || by === 'edited') && words.length === 1) return { by, fieldKey: null, desc }
  return null
}

/** `:GROUP:`'s value: `field <key>`. */
export function formatViewGroup(fieldKey: string): string {
  return `field ${fieldKey}`
}

export function parseViewGroup(text: string): string | null {
  const words = text.trim().split(/\s+/)
  return words.length === 2 && present(words[0]).toLowerCase() === 'field' ? present(words[1]) : null
}

/** `:FILTER:`'s value. One filter so far. */
export const FILTER_HIDE_DONE = 'hide-done'

export function parseViewFilter(text: string): boolean {
  return text.trim().toLowerCase().split(/\s+/).includes(FILTER_HIDE_DONE)
}

/**
 * `:FILTER_QUERY:`'s value: the filter's query as JSON, or null for one that holds
 * no criterion (an empty group filters nothing).
 */
export function formatViewWhere(query: SearchQuery | null | undefined): string | null {
  if (query == null || query.filter === null) return null
  const f = query.filter
  if ((f.kind === 'all' || f.kind === 'any') && f.children.length === 0) return null
  return JSON.stringify(query)
}

/** A `:FILTER_QUERY:` value read back; null for none or for text that isn't a query. */
export function parseViewWhere(text: string | null | undefined): SearchQuery | null {
  if (text == null || text.trim() === '') return null
  try {
    const query = JSON.parse(text) as SearchQuery | null
    return typeof query === 'object' && query !== null && 'filter' in query ? query : null
  } catch {
    // why: text that isn't JSON isn't a query, which the null says.
    return null
  }
}

/** `:SHOW:`'s word for each row's path. */
export const SHOW_PATH = 'path'

/** `:SHOW:`'s word for a list that shows nothing. */
export const SHOW_NONE = 'none'

/**
 * `:SHOW:`'s value, the whole list: `path`, then `field <key>` for each
 * field, comma-separated; `none` when it is empty.
 */
export function formatViewShow(path: boolean, fieldKeys: readonly string[]): string {
  const items = [...(path ? [SHOW_PATH] : []), ...fieldKeys.map(k => `field ${k}`)]
  return items.length === 0 ? SHOW_NONE : items.join(', ')
}

/** `:SHOW:` read back: the path, and the fields' drawer keys in order. */
export function parseViewShow(text: string): { path: boolean; fieldKeys: string[] } {
  let path = false
  const fieldKeys: string[] = []
  for (const item of text.split(',')) {
    const words = item.trim().split(/\s+/).filter(w => w !== '')
    const head = words[0]?.toLowerCase()
    if (head === SHOW_PATH && words.length === 1) path = true
    else if (head === 'field' && words.length === 2 && !fieldKeys.includes(present(words[1]))) fieldKeys.push(present(words[1]))
  }
  return { path, fieldKeys }
}
