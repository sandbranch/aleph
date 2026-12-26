import type { AppView, Section } from '../contexts/NavigationContext.js'
import { isIsoDate } from '@aleph/shared'
import type { HelperTool } from '../contexts/HelperPaneContext.js'
import type { SideTabId, SideViewId } from './side-tabs.js'

// The tabs a window comes back with (backlog #141, your answer of
// 2026-12-02): the window's tabs and the side pane's, kept per workspace on
// this computer, out of the workspace's files, as the collapsed rows and the
// recent searches are. A view is transient view state (CLAUDE.md, Views), so
// the files never hold it. Only the first window keeps them for the next
// launch: another one, File › New Window, opens on Today, as it keeps no size,
// and keeps its tabs for as long as it is open, in its own session storage,
// so a reload of it (its page process ending, backlog #1822) comes back on
// them.
// Everything read back is checked here, shape by shape; a node gone since is
// the navigation's to settle (`settledView`).

/** The window's tabs: the view each showed, in the bar's order, and the one in front. */
export interface KeptTabs {
  views: AppView[]
  active: number
}

/** A side pane tab as kept: a view tab's page now, or a tool's question. */
type KeptSideTab = { kind: 'view'; id: SideViewId; view: AppView } | { kind: 'tool'; id: HelperTool['kind']; tool: HelperTool }

export interface KeptSide {
  tabs: KeptSideTab[]
  activeId: SideTabId | null
  /** The ids by when each was last in front, the most recent last. */
  recent: SideTabId[]
}

const SECTIONS: readonly Section[] = ['home', 'calendar', 'library', 'tags', 'properties', 'graph', 'map', 'trash']
const SIDE_VIEWS: readonly SideViewId[] = ['page', 'map']
const TOOLS: ReadonlyArray<HelperTool['kind']> = ['connect']
/** More than any window shows; a list past it was not written by this file. */
const MOST = 64

const tabsKey = (workspace: string) => `aleph:tabs:${workspace}`
const sideKey = (workspace: string) => `aleph:side-tabs:${workspace}`

/** The window `#window` loads: File › New Window's, which keeps nothing past its close (`loadRenderer`). */
const IN_SECOND_WINDOW = typeof window !== 'undefined' && window.location.hash === '#window'

/** Where this window keeps its tabs: the first window for the next launch, another for its own reloads. */
const keptIn = (): Storage => (IN_SECOND_WINDOW ? sessionStorage : localStorage)

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isText(v: unknown): v is string {
  return typeof v === 'string' && v !== ''
}

/** The weekly review's view for a kept week, or null. */
function readReview(week: unknown): AppView | null {
  return week === null || isIsoDate(week) ? { type: 'review', week } : null
}

/** A view as the navigation holds one, or null. */
export function readView(v: unknown): AppView | null {
  if (!isRecord(v)) return null
  if (v['type'] === 'section') {
    const section = v['section']
    if (typeof section !== 'string' || !(SECTIONS as readonly string[]).includes(section)) return null
    const focus = v['focusBlockId']
    if (focus !== undefined && !isText(focus)) return null
    return focus === undefined ? { type: 'section', section: section as Section } : { type: 'section', section: section as Section, focusBlockId: focus }
  }
  if (v['type'] === 'review') return readReview(v['week'])
  if (v['type'] === 'block') {
    const { rootId, blockId, hoistStack, pathFrom } = v
    if (!isText(rootId) || !isText(blockId) || !Array.isArray(hoistStack) || !hoistStack.every(isText)) return null
    if (typeof pathFrom !== 'number' || !Number.isInteger(pathFrom) || pathFrom < 0 || pathFrom > hoistStack.length) return null
    return { type: 'block', rootId, blockId, hoistStack: [...hoistStack], pathFrom }
  }
  return null
}

/** The window's tabs as `raw` holds them, or null when it holds none that read. */
export function parseKeptTabs(raw: unknown): KeptTabs | null {
  if (!isRecord(raw) || !Array.isArray(raw['views']) || raw['views'].length > MOST) return null
  const views: AppView[] = []
  let active = 0
  const wanted = typeof raw['active'] === 'number' ? raw['active'] : 0
  raw['views'].forEach((v, i) => {
    const view = readView(v)
    if (view === null) return
    if (i === wanted) active = views.length
    views.push(view)
  })
  return views.length === 0 ? null : { views, active }
}

function readSideTab(v: unknown): KeptSideTab | null {
  if (!isRecord(v)) return null
  if (v['kind'] === 'view') {
    const id = v['id']
    const view = readView(v['view'])
    if (typeof id !== 'string' || !(SIDE_VIEWS as readonly string[]).includes(id) || view === null) return null
    return { kind: 'view', id: id as SideViewId, view }
  }
  if (v['kind'] === 'tool' && isRecord(v['tool'])) {
    const { kind, from } = v['tool']
    if (typeof kind !== 'string' || !(TOOLS as readonly string[]).includes(kind) || v['id'] !== kind || !isText(from)) return null
    return { kind: 'tool', id: kind as HelperTool['kind'], tool: { kind: kind as HelperTool['kind'], from } }
  }
  return null
}

/** The side pane's tabs as `raw` holds them, a tab per id, or null when none read. */
export function parseKeptSide(raw: unknown): KeptSide | null {
  if (!isRecord(raw) || !Array.isArray(raw['tabs']) || raw['tabs'].length > MOST) return null
  const tabs: KeptSideTab[] = []
  for (const t of raw['tabs']) {
    const tab = readSideTab(t)
    if (tab !== null && !tabs.some((k) => k.id === tab.id)) tabs.push(tab)
  }
  if (tabs.length === 0) return null
  const ids = new Set<string>(tabs.map((t) => t.id))
  const recent = Array.isArray(raw['recent']) ? raw['recent'].filter((r): r is SideTabId => typeof r === 'string' && ids.has(r)) : []
  const wanted = raw['activeId']
  const activeId = typeof wanted === 'string' && ids.has(wanted) ? (wanted as SideTabId) : (recent[recent.length - 1] ?? tabs[0]?.id ?? null)
  return { tabs, activeId, recent: [...new Set(recent)] }
}

function readStored(key: string): unknown {
  try {
    const raw = keptIn().getItem(key)
    return raw === null ? null : (JSON.parse(raw) as unknown)
  } catch {
    // why: storage out of reach, or a value that doesn't parse: the window opens as it does with nothing kept.
    return null
  }
}

function store(key: string, value: unknown): void {
  try {
    keptIn().setItem(key, JSON.stringify(value))
  } catch {
    // why: out of reach: the next launch opens on Today, as it did before tabs were kept.
  }
}

/** The window's tabs this workspace kept on this computer, or null. */
export function readKeptTabs(workspace: string): KeptTabs | null {
  return parseKeptTabs(readStored(tabsKey(workspace)))
}

export function keepTabs(workspace: string, kept: KeptTabs): void {
  store(tabsKey(workspace), kept)
}

/** The side pane's tabs this workspace kept on this computer, or null. */
export function readKeptSide(workspace: string): KeptSide | null {
  return parseKeptSide(readStored(sideKey(workspace)))
}

/** Keeps the side pane's tabs; none, and the pane opens closed. */
export function keepSide(workspace: string, kept: KeptSide | null): void {
  store(sideKey(workspace), kept ?? { tabs: [] })
}

/**
 * What `storage` kept under `from` now under `to`, once: a key `to` already
 * holds is newer and stays, and `from` is gone either way (#1694, a
 * workspace's folder renamed). Storage out of reach moves nothing.
 */
export function moveStoredKey(storage: Storage, from: string, to: string): void {
  try {
    const kept = storage.getItem(from)
    if (kept === null) return
    if (storage.getItem(to) === null) storage.setItem(to, kept)
    storage.removeItem(from)
  } catch {
    // why: out of reach: the window opens as it does with nothing kept for the new path.
  }
}

/** The window's tabs and the side pane's, kept for the workspace at `from`, move to the workspace's folder at `to` (#1694). */
export function moveKeptTabs(from: string, to: string): void {
  moveStoredKey(keptIn(), tabsKey(from), tabsKey(to))
  moveStoredKey(keptIn(), sideKey(from), sideKey(to))
}
