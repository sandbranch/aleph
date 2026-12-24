// A Cards list's cards as the phone's snapshot carries them (backlog #1773,
// docs/plans/page-layouts.md): each card's picture, and the fields it shows,
// as the Mac works them out for a list on screen (`viewExtras`, which
// `placeInView` reads). The phone draws the Mac's answer, so no copy of its
// rules can drift from them.
//
// The build, on the snapshot's thread, names the lists laid out as Cards and
// their rows (`cardListsOf`); a search node's cards are its results, which the
// main process runs. The main process works the cards out after the searches,
// since the thread has no formulas' keeper and a field a formula sets would
// show nothing there: 500 cards in each turn of its loop (`cardsOf`), or, for
// a write with no time to wait, for a quarter second at most (`cardsNow`).
// The write sets them on their lists (`withCards`), keyed by the rows or the
// results each list holds, each card naming the fields the snapshot lists.
//
// A slice reads its cards' texts, the fields the view shows and the pictures
// in a few statements whatever its size: as many at 50 cards as at 500.

import { cardPictureOf, viewLayout, type BlockView, type GraphSnapshot, type SnapshotCards } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from '../services/context.js'
import { getBlockView, viewExtras } from '../services/views.js'
import { nextTurn } from './snapshot-computed.js'

/** A list laid out as Cards: its node, and the ids of its rows; none on a search node, whose cards are its results. */
export interface CardList {
  node: string
  rows?: string[]
}

/** Each Cards list's cards, by its node. */
export type CardsWorked = ReadonlyMap<string, SnapshotCards>

/** The cards worked out in one turn of the main process's loop. */
const SLICE = 500
/** How long a write with no time to wait works cards out (`cardsNow`); the cards left carry nothing until the next snapshot. */
const NOW_MS = 250

const TEXTS = 'SELECT id, content FROM blocks WHERE id IN (SELECT value FROM json_each(?))'

/** The lists a snapshot lays out as Cards, which the main process works the cards of out. */
export function cardListsOf(snapshot: GraphSnapshot): CardList[] {
  return Object.entries(snapshot.nodes).flatMap(([node, n]) => {
    if (n.layout !== 'cards') return []
    return [n.kind === 'search' ? { node } : { node, rows: (n.rows ?? []).map((r) => r.id) }]
  })
}

/** A list's view as it stands, and its cards' ids; null when it is no longer laid out as Cards, or holds no card. */
function listed(ctx: Ctx, list: CardList, results: ReadonlyMap<string, readonly string[]>): { view: BlockView; ids: readonly string[] } | null {
  const ids = list.rows ?? results.get(list.node) ?? []
  if (ids.length === 0) return null
  const view = getBlockView(ctx.db, list.node)
  return view !== null && viewLayout(view) === 'cards' ? { view, ids } : null
}

/** What every card of a list shares: whether its pictures show whole, as the Mac's list reads it (`ListLayoutContext`). */
const listCards = (view: BlockView): SnapshotCards => (cardPictureOf(view).fit ? { fit: true } : {})

/** One slice of a list's cards worked out as the Mac reads them for a list on screen (`viewExtras`), set on `cards` in the slice's order. */
function sliceOnto(ctx: Ctx, view: BlockView, ids: readonly string[], cards: SnapshotCards): void {
  const texts = new Map(statement(ctx.db, TEXTS, { raw: true }).all(JSON.stringify(ids)) as Array<[string, string]>)
  const rows = ids.flatMap((id) => {
    const content = texts.get(id)
    return content === undefined ? [] : [{ block: { id, content } }]
  })
  const extras = viewExtras(ctx, view, rows)
  if (extras === null) return
  for (const { block } of rows) {
    const { details, picture } = extras(block.id)
    if (picture !== undefined) (cards.pictures ??= {})[block.id] = picture
    if (details !== undefined && details.length > 0) (cards.fields ??= {})[block.id] = details.map((d) => d.propertyId)
  }
}

/**
 * The cards of `lists`, a search node's from its `results`, `SLICE` cards in
 * each turn of the main process's loop, each list's view read in the turn of
 * its first slice. Null when `stop` says the run is over, or the index closed
 * between two slices.
 */
export async function cardsOf(
  ctx: Ctx,
  lists: readonly CardList[],
  results: ReadonlyMap<string, readonly string[]>,
  stop: () => boolean = () => false,
): Promise<CardsWorked | null> {
  const out = new Map<string, SnapshotCards>()
  const over = (): boolean => stop() || !ctx.db.open
  for (const list of lists) {
    await nextTurn()
    if (over()) return null
    const found = listed(ctx, list, results)
    if (found === null) continue
    const cards = listCards(found.view)
    for (let i = 0; i < found.ids.length; i += SLICE) {
      if (i > 0) {
        await nextTurn()
        if (over()) return null
      }
      sliceOnto(ctx, found.view, found.ids.slice(i, i + SLICE), cards)
    }
    out.set(list.node, cards)
  }
  return stop() ? null : out
}

/** The same with no waiting, for a write that has no time to wait: worked out for `ms` at most, the cards left carrying nothing. */
export function cardsNow(ctx: Ctx, lists: readonly CardList[], results: ReadonlyMap<string, readonly string[]>, ms = NOW_MS): CardsWorked {
  const out = new Map<string, SnapshotCards>()
  const until = performance.now() + ms
  for (const list of lists) {
    if (performance.now() >= until) break
    const found = listed(ctx, list, results)
    if (found === null) continue
    const cards = listCards(found.view)
    for (let i = 0; i < found.ids.length && performance.now() < until; i += SLICE) sliceOnto(ctx, found.view, found.ids.slice(i, i + SLICE), cards)
    out.set(list.node, cards)
  }
  return out
}

/**
 * `snapshot` with each list `worked` names carrying its cards, while it is
 * still laid out as Cards: a card only by a row the list holds (its
 * `results` on a search node), and a field only when the snapshot lists it.
 * A list whose cards show nothing carries none.
 */
export function withCards(snapshot: GraphSnapshot, worked: CardsWorked): GraphSnapshot {
  for (const [id, cards] of worked) {
    const node = Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id] : undefined
    if (node?.layout !== 'cards') continue
    const held = new Set(node.kind === 'search' ? node.results : node.rows?.map((r) => r.id))
    const out: SnapshotCards = cards.fit === true ? { fit: true } : {}
    const pictures = Object.entries(cards.pictures ?? {}).filter(([card]) => held.has(card))
    if (pictures.length > 0) out.pictures = Object.fromEntries(pictures)
    const fields = Object.entries(cards.fields ?? {}).flatMap(([card, ids]) => {
      const named = ids.filter((f) => Object.hasOwn(snapshot.fields, f))
      return held.has(card) && named.length > 0 ? [[card, named] as const] : []
    })
    if (fields.length > 0) out.fields = Object.fromEntries(fields)
    if (Object.keys(out).length > 0) node.cards = out
  }
  return snapshot
}
