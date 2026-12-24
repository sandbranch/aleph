import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useTopicVersion } from './DataVersion.js'
import { listNodeIcons } from '../services/node-looks.js'
import { LOOKS_TOPIC } from '../lib/land-changes.js'

// Every node's icon, fetched once for the whole app
// (docs/plans/page-icons-and-covers.md): the emoji drawn before a name
// wherever the name shows, a row, a pill, a crumb, a tab. One map, as the
// tags' colours are (`TagColorsProvider`): a name drawn in a place that holds
// no block (a pill, a crumb) still finds its node's icon, and a row draws
// its icon at its first paint, so the name never moves a round trip later.
// The children render once the first fetch has resolved; a failed fetch
// resolves to no icons, so the app still paints.
//
// Refreshed on `LOOKS_TOPIC`, which a change set lands when a node's icon is
// set, changed or taken away, by any window or computer, or undone.
//
// A name drawn once per row (a row, a crumb, a suggestion) reads its own
// node's icon by id (`useNodeIcon`), from the map the provider last fetched:
// it renders again when that node's icon changes and for no other, and it
// draws the icon's mark itself, so a name with no icon mounts nothing more
// (macedotavares/aleph-backlog#1868). A list that draws many names at once
// reads the whole map from the context (`useNodeIcons`).

const NO_ICONS: ReadonlyMap<string, string> = new Map()

const NodeIconsContext = createContext<ReadonlyMap<string, string>>(NO_ICONS)

const sameIcons = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) => a.size === b.size && [...b].every(([k, v]) => a.get(k) === v)

/** The icons the provider last fetched, read by id; a window mounts one provider. */
let fetched: ReadonlyMap<string, string> = NO_ICONS
const listeners = new Set<() => void>()

/** The icons fetched, kept as the same map while they are the same, told to every name that reads one; the map to hold. */
export function publishNodeIcons(next: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  if (sameIcons(fetched, next)) return fetched
  fetched = next
  for (const listener of listeners) listener()
  return fetched
}

function subscribeNodeIcons(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function NodeIconsProvider({ children }: { children: ReactNode }) {
  const version = useTopicVersion(LOOKS_TOPIC)
  const [icons, setIcons] = useState<ReadonlyMap<string, string> | null>(null)

  useEffect(() => {
    let cancelled = false
    listNodeIcons()
      .then((list) => {
        if (cancelled) return
        // Published before the children's first render, so a row draws its icon at its first paint.
        setIcons(publishNodeIcons(new Map(list.map((r) => [r.id, r.icon]))))
      })
      .catch(() => {
        // The first fetch lets the app paint; a later one keeps the icons it has.
        if (!cancelled) setIcons((prev) => prev ?? NO_ICONS)
      })
    return () => {
      cancelled = true
    }
  }, [version])

  if (icons === null) return null
  return <NodeIconsContext.Provider value={icons}>{children}</NodeIconsContext.Provider>
}

/** The icon of the node `id` names, or undefined for none: the caller renders again when that icon changes, and for no other. */
export function useNodeIcon(id: string | null | undefined): string | undefined {
  return useSyncExternalStore(subscribeNodeIcons, () => (id == null ? undefined : fetched.get(id)))
}

/** Every node's icon, by its id: for a list drawing many names at once. */
export function useNodeIcons(): ReadonlyMap<string, string> {
  return useContext(NodeIconsContext)
}
