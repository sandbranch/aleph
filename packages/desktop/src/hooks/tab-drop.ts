import { LAST_POSITION, present } from '@aleph/shared'
import { ROW_WANTED_EVENT } from '../contexts/OutlinerContext.js'
import { TODAY_PAGE } from '../lib/drop-page.js'
import { errorWords } from '../lib/error-words.js'
import { SCROLL_WANTED_EVENT } from '../lib/scroll-wanted.js'
import { showToast } from '../lib/toast.js'
import { flushTextEdit, historyStore, recordMovePlacement } from '../services/history/index.js'
import { localDataService } from '../services/local-data-service.js'
import type { TabTarget } from '../lib/tab-drag.js'
import { wouldCreateCycle } from './drop-cycle.js'

// Rows let go on a tab go to the end of its page
// (docs/plans/drag-to-a-tab.md): a move per row, or with Option a new place
// for its node, as one undo step. The page in the tab may not be loaded, so
// no list of it is read: the main process finds the end (`LAST_POSITION`),
// and whether it holds a node is asked a node at a time. You stay where you
// are, and a toast names the page, with Show.

/** The rows a drag carries, one entry each, in the order dragged. */
export interface DraggedRows {
  draggedBlockIds: string[]
  placementIds: string[]
  startParentBlockIds: string[]
}

interface Row {
  blockId: string
  placementId: string
  parentId: string
}

/** A row that landed: the node, and its place in the tab's page. */
interface Landed {
  blockId: string
  placementId: string
}

export interface TabDropDeps {
  bump: (topics: string[]) => void
  /** Keeps a row that loses its editor as it leaves from being taken for an emptied one. */
  withoutBlur: (write: () => Promise<void>) => Promise<void>
  /** Opens a node where it lives, for Show when its tab is gone or shows another page. */
  openNode: (blockId: string) => void
}

/** A node once, however many of its places were dragged. */
function rowsOf(drag: DraggedRows): Row[] {
  const rows = drag.draggedBlockIds.map((blockId, i) => ({
    blockId,
    placementId: present(drag.placementIds[i]),
    parentId: present(drag.startParentBlockIds[i]),
  }))
  return rows.filter((row, i) => rows.findIndex((r) => r.blockId === row.blockId) === i)
}

/**
 * The rows the page can take: a node holds one place under each parent, so a
 * node the page holds already stays where it is. A row moved within the page
 * goes to its end.
 */
async function newThere(rows: Row[], parentId: string, clone: boolean): Promise<Row[]> {
  const fresh: Row[] = []
  for (const row of rows) {
    const within = !clone && row.parentId === parentId
    if (within || (await localDataService.getChildUnder(parentId, row.blockId)) === null) fresh.push(row)
  }
  return fresh
}

async function land(row: Row, parentId: string, clone: boolean): Promise<Landed | null> {
  if (clone) {
    const made = await localDataService.createPlacement(row.blockId, parentId, LAST_POSITION)
    return { blockId: row.blockId, placementId: made.id }
  }
  const own = await localDataService.getChildUnder(row.parentId, row.blockId)
  if (own === null) return null
  await recordMovePlacement(row.placementId, row.parentId, own.placement.position, parentId, LAST_POSITION)
  return { blockId: row.blockId, placementId: row.placementId }
}

/** The toast after a drop: what landed, and what was there already. */
export function tabDropWords(pageName: string, landed: number, there: number, clone: boolean): string {
  if (landed === 0) return there === 1 ? `${pageName} already has that node.` : `${pageName} already has those nodes.`
  const verb = clone ? 'Placed' : 'Moved'
  const where = `${clone ? 'in' : 'to'} ${pageName}`
  const said = landed === 1 ? `${verb} ${where}` : `${verb} ${landed.toLocaleString('en-GB')} nodes ${where}`
  if (there === 0) return said
  return `${said}. ${there.toLocaleString('en-GB')} ${there === 1 ? 'was' : 'were'} there already.`
}

/** How long Show looks for the row in the page it opened. */
const SHOW_FOR_MS = 3000

/** Brings a landed row into view once its page shows it, mounting it on a windowed page. */
function reveal(row: Landed, until = performance.now() + SHOW_FOR_MS): void {
  const el = [...document.querySelectorAll<HTMLElement>(`.outline-item-row[data-placement-id="${CSS.escape(row.placementId)}"]`)].find(
    (r) => r.getClientRects().length > 0,
  )
  if (el !== undefined) {
    el.dispatchEvent(new CustomEvent(SCROLL_WANTED_EVENT, { bubbles: true }))
    el.scrollIntoView({ block: 'nearest' })
    return
  }
  if (performance.now() > until) return
  for (const page of document.querySelectorAll('[data-page-id]')) {
    page.dispatchEvent(new CustomEvent(SCROLL_WANTED_EVENT, { bubbles: true }))
    page.dispatchEvent(new CustomEvent(ROW_WANTED_EVENT, { detail: { blockId: row.blockId } }))
  }
  requestAnimationFrame(() => {
    reveal(row, until)
  })
}

/** Show: the tab the rows went to, at the first of them; its page opened afresh when the tab no longer shows it. */
function show(target: TabTarget, parentId: string, first: Landed, openNode: (blockId: string) => void): void {
  const tab = document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(target.tabId)}"]`)
  // The tab in front carries no page: pressing it changes nothing.
  const onPage = tab !== null && (tab.dataset.dropPage === target.parentId || tab.getAttribute('aria-selected') === 'true')
  if (onPage) tab.click()
  else openNode(parentId)
  reveal(first)
}

export async function dropOnTab(drag: DraggedRows, target: TabTarget, clone: boolean, deps: TabDropDeps): Promise<void> {
  const parentId = target.parentId === TODAY_PAGE ? (await localDataService.getOrCreateToday()).dayId : target.parentId
  if (await wouldCreateCycle(drag.draggedBlockIds, parentId)) {
    showToast('A node can’t go inside itself.', [], { failed: true })
    return
  }
  const rows = rowsOf(drag)
  const fresh = await newThere(rows, parentId, clone)
  const landed: Landed[] = []
  const refusals: string[] = []
  if (fresh.length > 0) {
    flushTextEdit()
    const write = () =>
      historyStore.batch(
        clone ? 'drop-clones' : 'drop',
        async () => {
          for (const row of fresh) {
            try {
              const done = await land(row, parentId, clone)
              if (done !== null) landed.push(done)
            } catch (err) {
              // Refused there (a cycle, a calendar level): the rest go on, and the toast says why.
              console.error('a row refused at its drop on a tab', err)
              refusals.push(errorWords(err, 'Aleph couldn’t move that node.'))
            }
          }
        },
        drag.draggedBlockIds[0] ?? null,
      )
    await deps.withoutBlur(write)
  }
  if (landed.length > 0) deps.bump([`children:${parentId}`])
  if (refusals[0] !== undefined) {
    showToast(refusals[0], [], { failed: true })
    return
  }
  const first = landed[0]
  const words = tabDropWords(target.pageName, landed.length, rows.length - fresh.length, clone)
  if (first === undefined) showToast(words)
  else
    showToast(words, [
      {
        label: 'Show',
        run: () => {
          show(target, parentId, first, deps.openNode)
        },
      },
    ])
}
