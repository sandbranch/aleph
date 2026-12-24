// A Cards list's cards in the phone's snapshot (backlog #1773): each card's
// picture, from its cover, a field or none, shown whole with Fit, and the
// fields it shows, Show's or each card's own first three, as the Mac works
// them out for a list on screen (`viewExtras`). The main process works them
// out after the searches, so a field a formula sets shows, and a search
// node's cards are its results. Statements stay flat from 50 cards to 500,
// 500 cards a turn of the main process's loop give what one pass gives, and
// the thread's write, a write with no time to wait and a quit's all carry
// cards that stand to `snapshotProblems`.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  HOME_BLOCK_ID,
  NO_VIEW,
  present,
  ROOT_BLOCK_ID,
  hostTimeZone,
  snapshotProblems,
  type BlockView,
  type CardPicture,
  type GraphSnapshot,
  type SnapshotCards,
} from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { DB_FILENAME } from '../db/index.js'
import type { Ctx } from '../services/context.js'
import { getChildren } from '../services/child-rows.js'
import { FormulaKeeper } from '../services/formula-kept.js'
import { snapshotLists, snapshotListsNow } from '../services/formula-snapshot-reads.js'
import { setBlockView } from '../services/views.js'
import { loadWorkspace } from './load.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot, searchNodesOf, searchResults, SnapshotWriter, withResults } from './snapshot.js'
import { snapshotsHere, startSnapshotThread } from './snapshot-builds.js'
import { cardListsOf, cardsNow, cardsOf, withCards, type CardList } from './snapshot-cards.js'
import { writeFolderText } from './test-support.js'
import { countedAsync } from '../../../test-support/counted.js'
import { heading } from '../../../test-support/org-headings.js'
import { INV1, INV2, INVOICES, LIST, PRICE, TOTAL, id } from '../../../test-support/invoice-workspace.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** `text` as a workspace folder with its index; with `keeper`, a formulas' keeper opened on it and settled. */
async function opened(text: string, keeper = false): Promise<{ folder: string; index: string; db: Database; ctx: Ctx; keeper: FormulaKeeper | null }> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-cards-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, text)
  const open = openWorkspaceIndex(join(root, 'index'), folder, {
    load: (db: Database, content: string, trash: string) => {
      loadWorkspace(db, content, { trash })
    },
    loadVersion: 'b',
    zone: hostTimeZone(),
  })
  if (!open.ok) throw open.error
  const formulas = keeper ? new FormulaKeeper() : null
  const ctx: Ctx = { db: open.db, requestOrgSync: () => {}, ...(formulas === null ? {} : { formulas }) }
  if (formulas !== null) {
    formulas.open(ctx)
    await formulas.settled()
  }
  return { folder, index: join(root, 'index', DB_FILENAME), db: open.db, ctx, keeper: formulas }
}

/** The snapshot of `ctx`'s index with its search results and its cards, as a run writes them. */
async function snapshotOf(ctx: Ctx): Promise<GraphSnapshot> {
  const snapshot = present(buildSnapshot(ctx, loadSerializeData(ctx.db)))
  const results = present(await searchResults(ctx, searchNodesOf(snapshot)))
  return withCards(withResults(snapshot, results, snapshot.orgSha256), present(await cardsOf(ctx, cardListsOf(snapshot), results)))
}

const written = (folder: string) => JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot
const cards = (cardPicture?: CardPicture, showFields: string[] | null = null): BlockView => ({
  ...NO_VIEW,
  layout: 'cards',
  showFields,
  ...(cardPicture ? { cardPicture } : {}),
})

// --- a team, laid out as Cards ------------------------------------------------------

const at = (n: number) => `ca000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const TEAM = at(1)
const ANA = at(2)
const BO = at(3)
const CY = at(4)
const DEE = at(5)
const SCAN = at(6)
const BO_FILE = at(7)
const PHOTO = at(10)
const NOTES = at(11)
const RATING = at(12)
const MOOD = at(13)

// Ana has a cover, a photo written as a link, notes and a rating; Bo no
// cover, a PDF before his photo, a file node; Cy a cover and no field; Dee
// four fields; an image node's cover, written by hand, draws nowhere.
const TEAM_TEXT =
  heading(1, 'Root', ROOT_BLOCK_ID) +
  heading(2, 'Home', HOME_BLOCK_ID) +
  heading(3, 'Team', TEAM, ':LAYOUT: cards\n') +
  heading(4, 'Ana', ANA, ':COVER: [[file:assets/ana-cover.jpg]]\n:photo: [[file:assets/ana.jpg][ana.jpg]]\n:notes: plain words\n:rating: 4\n') +
  heading(4, 'Bo', BO, `:photo: [[file:assets/bo.pdf][bo.pdf]]\n:photo+: [[id:${BO_FILE}][bo.png]]\n`) +
  heading(4, 'Cy', CY, ':COVER: [[file:assets/cy-cover.png]]\n') +
  heading(4, 'Dee', DEE, ':mood: calm\n:rating: 3\n:notes: four fields\n:photo: [[file:assets/dee.jpg][dee.jpg]]\n') +
  heading(4, '[[file:assets/scan.png][scan.png]]', SCAN, ':COVER: [[file:assets/never.jpg]]\n') +
  heading(3, '[[file:assets/bo.png][bo.png]]', BO_FILE) +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'photo', PHOTO, ':TYPE: free\n:MULTI: true\n') +
  heading(3, 'notes', NOTES, ':TYPE: free\n:MULTI: false\n') +
  heading(3, 'rating', RATING, ':TYPE: number\n:MULTI: false\n') +
  heading(3, 'mood', MOOD, ':TYPE: free\n:MULTI: false\n')

/** The team's cards as a snapshot carries them, with its view set to `view` first. */
async function teamCards(ctx: Ctx, view?: BlockView): Promise<SnapshotCards | undefined> {
  if (view !== undefined) setBlockView(ctx, TEAM, view)
  const snapshot = await snapshotOf(ctx)
  expect(snapshotProblems(snapshot)).toEqual([])
  return present(snapshot.nodes[TEAM]).cards
}

describe("a Cards list's cards in the snapshot", () => {
  it("show each node's cover, the first image in a field, whole with Fit, and none for None", async () => {
    const { db, ctx } = await opened(TEAM_TEXT)
    try {
      // The covers by default; Bo, Dee and the image node have none to show.
      expect((await teamCards(ctx))?.pictures).toEqual({ [ANA]: 'assets/ana-cover.jpg', [CY]: 'assets/cy-cover.png' })
      expect((await teamCards(ctx))?.fit).toBeUndefined()
      // A field's first image, shown whole: Bo's PDF comes first and is no picture.
      const fromField = await teamCards(ctx, cards({ source: 'field', propertyId: PHOTO, fit: true }))
      expect(fromField?.pictures).toEqual({ [ANA]: 'assets/ana.jpg', [BO]: 'assets/bo.png', [DEE]: 'assets/dee.jpg' })
      expect(fromField?.fit).toBe(true)
      // None: no card draws a band.
      expect((await teamCards(ctx, cards({ source: 'none', propertyId: null, fit: false })))?.pictures).toBeUndefined()
      // Another layout: no cards at all, though the view keeps its picture for a return to Cards.
      setBlockView(ctx, TEAM, { ...cards(), layout: 'document' })
      expect(present((await snapshotOf(ctx)).nodes[TEAM]).cards).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it("show Show's fields in its order, or each card's own first three", async () => {
    const { db, ctx } = await opened(TEAM_TEXT)
    try {
      // Show names none: each card's own fields that hold a value, three at most, in the order they were added.
      expect((await teamCards(ctx))?.fields).toEqual({ [ANA]: [PHOTO, NOTES, RATING], [BO]: [PHOTO], [DEE]: [MOOD, RATING, NOTES] })
      // Show's fields, in Show's order, a card holding no value in one leaving it out.
      expect((await teamCards(ctx, cards(undefined, [RATING, NOTES])))?.fields).toEqual({ [ANA]: [RATING, NOTES], [DEE]: [RATING, NOTES] })
      // Show set to none: the cards show their text alone.
      expect((await teamCards(ctx, cards(undefined, [])))?.fields).toBeUndefined()
    } finally {
      db.close()
    }
  })
})

// --- a field a formula sets, and a search node --------------------------------------

const RESULTS = id(25)

describe('a Cards list worked out on the main process', () => {
  /** The invoices with their list and their search node laid out as Cards, showing Total, set by a formula, and Price; Invoice 1 with a cover. */
  async function invoices(keeper = true) {
    const text = INVOICES.replace(`:ID: ${INV1}\n`, `:ID: ${INV1}\n:COVER: [[file:assets/invoice-1.jpg]]\n`)
    const open = await opened(text, keeper)
    for (const list of [LIST, RESULTS]) setBlockView(open.ctx, list, cards(undefined, [TOTAL, PRICE]))
    return open
  }
  const writerOf = ({ folder, db, ctx, keeper }: Awaited<ReturnType<typeof invoices>>, lists = true) =>
    new SnapshotWriter({
      folder,
      ctx: () => ctx,
      builds: () => snapshotsHere(folder, () => db),
      pending: () => false,
      web: () => ({}),
      formulas: (ids) => present(keeper).snapshotOf(ids),
      // A run whose lists never come: a quit's wait runs out first.
      lists: lists ? (c, ids, stop) => snapshotLists(present(keeper), c, ids, stop) : () => new Promise(() => {}),
      listsNow: (c, ids) => snapshotListsNow(present(keeper), c, ids),
    })
  const invoiceCards: SnapshotCards = { pictures: { [INV1]: 'assets/invoice-1.jpg' }, fields: { [INV1]: [TOTAL, PRICE], [INV2]: [TOTAL, PRICE] } }

  it('show a field a formula sets, and a search node’s cards by its results', async () => {
    const open = await invoices()
    const writer = writerOf(open)
    try {
      writer.saved()
      await writer.finish(10_000)
      const snapshot = written(open.folder)
      expect(present(snapshot.nodes[LIST]).cards).toEqual(invoiceCards)
      // The search node's cards are its results', in the same view.
      const results = present(snapshot.nodes[RESULTS]).results
      expect(results).toEqual(expect.arrayContaining([INV1, INV2]))
      expect(present(snapshot.nodes[RESULTS]).cards).toEqual(invoiceCards)
      // The card names Total, and the node carries its value worked out.
      expect(present(snapshot.nodes[INV1]).fields).toContainEqual({ field: TOTAL, values: ['36'] })
      expect(snapshotProblems(snapshot)).toEqual([])
    } finally {
      writer.close()
      open.db.close()
    }
  })

  it('needs the keeper for a field a formula sets, which the snapshot’s thread has none of', async () => {
    const open = await invoices(false)
    try {
      expect(present((await snapshotOf(open.ctx)).nodes[LIST]).cards?.fields).toEqual({ [INV1]: [PRICE], [INV2]: [PRICE] })
    } finally {
      open.db.close()
    }
  })

  it('crosses to the snapshot’s thread, which writes what the main process does', async () => {
    const open = await invoices()
    // The thread's TypeScript runs through tsx, by a shim that registers it.
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../snapshot-worker.ts')
    const thread = startSnapshotThread({
      workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'),
      indexPath: open.index,
      folder: open.folder,
      db: () => open.db,
    })
    const here = snapshotsHere(open.folder, () => open.db)
    const read = () => ({ ...written(open.folder), writtenAt: 0 })
    try {
      const built = present(await thread.build())
      expect(await here.build()).toEqual(built)
      expect(built.cardLists).toEqual([{ node: LIST, rows: [INV1, INV2] }, { node: RESULTS }])
      const results = present(await searchResults(open.ctx, built.searchNodes))
      const worked = { formulas: new Map(), inline: new Map(), computed: [], cards: present(await cardsOf(open.ctx, built.cardLists, results)) }
      await here.write(results, built.orgSha256, {}, new Map(), worked)
      const fromHere = read()
      await thread.write(results, built.orgSha256, {}, new Map(), worked)
      expect(read()).toEqual(fromHere)
      expect([LIST, RESULTS].map((list) => present(fromHere.nodes[list]).cards)).toEqual([invoiceCards, invoiceCards])
      expect(snapshotProblems(fromHere)).toEqual([])
    } finally {
      thread.stop()
      open.db.close()
    }
  })

  it('written with no time to wait, or at a quit whose wait ran out, carries the same cards', async () => {
    const open = await invoices()
    const writer = writerOf(open)
    const late = writerOf(open, false)
    try {
      // A run first, so the search node has results to lay out.
      writer.saved()
      await writer.finish(10_000)
      writer.saved()
      writer.flush()
      const flushed = written(open.folder)
      expect([LIST, RESULTS].map((list) => present(flushed.nodes[list]).cards)).toEqual([invoiceCards, invoiceCards])
      expect(snapshotProblems(flushed)).toEqual([])
      // A quit whose wait runs out reads the cards with no time to wait, by the results it has.
      late.saved()
      await late.finish(300)
      expect(present(written(open.folder).nodes[LIST]).cards).toEqual(invoiceCards)
      expect(snapshotProblems(written(open.folder))).toEqual([])
    } finally {
      writer.close()
      late.close()
      open.db.close()
    }
  })
})

// --- at size --------------------------------------------------------------------------

describe("a Cards list's cards at size", () => {
  const card = (i: number) => `cb000000-0000-4000-a000-${String(i).padStart(12, '0')}`
  /** A list of `n` cards, each with a cover, a photo, notes and a rating. */
  const sized = (n: number) =>
    heading(1, 'Root', ROOT_BLOCK_ID) +
    heading(2, 'Home', HOME_BLOCK_ID) +
    heading(3, 'Team', TEAM, ':LAYOUT: cards\n') +
    Array.from({ length: n }, (_, i) =>
      heading(4, `Person ${i}`, card(i), `:COVER: [[file:assets/c${i}.jpg]]\n:photo: [[file:assets/p${i}.jpg][p${i}.jpg]]\n:notes: note ${i}\n:rating: ${i}\n`),
    ).join('') +
    heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    heading(3, 'photo', PHOTO, ':TYPE: free\n:MULTI: true\n') +
    heading(3, 'notes', NOTES, ':TYPE: free\n:MULTI: false\n') +
    heading(3, 'rating', RATING, ':TYPE: number\n:MULTI: false\n')

  /** The cards a Mac's window draws for the team (`getChildren`, through `placeInView`): each card's picture and the fields its values name. */
  function onScreen(ctx: Ctx): SnapshotCards {
    const pictures: Record<string, string> = {}
    const fields: Record<string, string[]> = {}
    for (const row of getChildren(ctx, TEAM)) {
      if (row.view?.picture !== undefined) pictures[row.block.id] = row.view.picture
      if (row.view?.details !== undefined) fields[row.block.id] = row.view.details.map((d) => d.propertyId)
    }
    return { pictures, fields }
  }

  /** The statements working out `n` cards runs, and the cards' pictures and fields. */
  async function worked(n: number, view: BlockView): Promise<{ runs: number; pictures: number; fields: number }> {
    const { db, ctx } = await opened(sized(n))
    try {
      setBlockView(ctx, TEAM, view)
      const lists = cardListsOf(present(buildSnapshot(ctx, loadSerializeData(db))))
      const { result, runs } = await countedAsync(db, () => cardsOf(ctx, lists, new Map()))
      const out = present(present(result).get(TEAM))
      return { runs, pictures: Object.keys(out.pictures ?? {}).length, fields: Object.keys(out.fields ?? {}).length }
    } finally {
      db.close()
    }
  }

  it('runs as many statements for 500 cards as for 50, from the covers and from a field, by the default fields and by Show', async () => {
    for (const view of [cards(), cards({ source: 'field', propertyId: PHOTO, fit: true }, [RATING, NOTES])]) {
      const small = await worked(50, view)
      const large = await worked(500, view)
      expect([small.pictures, small.fields, large.pictures, large.fields]).toEqual([50, 50, 500, 500])
      expect(small.runs).toBeGreaterThan(0)
      expect(large.runs).toBe(small.runs)
    }
  })

  it('gives in slices of 500, a turn of the loop each, the cards one pass gives, and the window draws', async () => {
    const { db, ctx } = await opened(sized(1200))
    try {
      const lists: CardList[] = cardListsOf(present(buildSnapshot(ctx, loadSerializeData(db))))
      let asked = 0
      const sliced = present(
        await cardsOf(ctx, lists, new Map(), () => {
          asked++
          return false
        }),
      )
      // Asked before each of the three slices, and once at the end.
      expect(asked).toBe(4)
      const once = cardsNow(ctx, lists, new Map(), Infinity)
      expect(sliced).toEqual(once)
      expect(present(sliced.get(TEAM))).toEqual(onScreen(ctx))
      expect(Object.keys(present(sliced.get(TEAM)).pictures ?? {})).toHaveLength(1200)
      // A run over before its first slice works nothing out.
      expect(await cardsOf(ctx, lists, new Map(), () => true)).toBeNull()
    } finally {
      db.close()
    }
  })
})
