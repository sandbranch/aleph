import { GRAPH_NODE_DAY, GRAPH_NODE_OPTION, GRAPH_NODE_TAG } from '@aleph/shared'
import type { GraphShape } from './held-graph.js'

// The Graph's switches: what each hides, and the card's state kept on this
// computer (components/GraphView.tsx, CH3 step 4).

/** A block with no tag: a calendar day too. */
export const isMuted = (shape: GraphShape, i: number): boolean => shape.kind[i] !== GRAPH_NODE_TAG && Number(shape.tag[i]) < 0

/** The node's tag's name: a block's first tag, a tag node's own; null for none. */
export const tagName = (shape: GraphShape, i: number): string | null => (Number(shape.tag[i]) < 0 ? null : (shape.tags[Number(shape.tag[i])] ?? null))

/** What the switches hide. */
/** The card's switches. */
export interface Visibility {
  showTags: boolean
  showOptions: boolean
  showUntagged: boolean
  showDays: boolean
}

export function hiddenBy(shape: GraphShape, i: number, v: Visibility): boolean {
  const kind = shape.kind[i]
  return (
    (!v.showTags && kind === GRAPH_NODE_TAG) ||
    (!v.showOptions && kind === GRAPH_NODE_OPTION) ||
    (!v.showUntagged && isMuted(shape, i)) ||
    (!v.showDays && kind === GRAPH_NODE_DAY)
  )
}

/** The switches that hide node `i`, by their names on the card, in the card's order. */
export function hidingSwitches(shape: GraphShape, i: number, v: Visibility): string[] {
  const kind = shape.kind[i]
  const out: string[] = []
  if (!v.showTags && kind === GRAPH_NODE_TAG) out.push('Show tags')
  if (!v.showOptions && kind === GRAPH_NODE_OPTION) out.push('Show options')
  if (!v.showUntagged && isMuted(shape, i)) out.push('Show untagged')
  if (!v.showDays && kind === GRAPH_NODE_DAY) out.push('Show days')
  return out
}

export const SWITCH_ORDER = ['Show tags', 'Show options', 'Show untagged', 'Show days']

export interface GraphSwitches {
  panelOpen: boolean
  showTags: boolean
  showOptions: boolean
  showUntagged: boolean
  showDays: boolean
  showProperties: boolean
}
export const DEFAULT_SWITCHES: GraphSwitches = {
  panelOpen: true,
  // Off on first load (TASKS.md, 2026-09-30): the graph opens on the nodes
  // and their links, and the tag rings come in when asked for.
  showTags: false,
  // A fixed field's options, off as the tags are (your answer, 2026-11-12,
  // docs/plans/graph-values.md): terminado joins every done row.
  showOptions: false,
  showUntagged: true,
  // The calendar's days, on until you leave them out (your Inbox, 2026-10-28).
  showDays: true,
  // The lines the properties draw; those of links in the text always show (backlog #2093).
  showProperties: true,
}
export const SWITCHES_KEY = 'graph-switches'
export function loadSwitches(): GraphSwitches {
  const switches = { ...DEFAULT_SWITCHES }
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(SWITCHES_KEY) ?? 'null') as Record<string, unknown> | null
    if (raw) {
      for (const key of Object.keys(switches) as Array<keyof GraphSwitches>) {
        const value = raw[key]
        if (typeof value === 'boolean') switches[key] = value
      }
    }
  } catch {
    // why: unreadable or unavailable; the defaults stand.
  }
  return switches
}
