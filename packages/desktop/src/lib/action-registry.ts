// Who offers which actions (K1, docs/plans/command-palette.md). Each part of
// the app that owns actions offers them while it is mounted; the palette and
// the `/` menu read the list when they open. A module's own list, one per
// window: each window is a renderer of its own.

import { useEffect, useRef } from 'react'
import { isGlobalAction } from '@aleph/shared'
import { ACTION_GROUPS, type PaletteAction } from './actions.js'
import { effectiveKeys, globalHolder } from './keymap.js'

type Provide = () => readonly PaletteAction[]

const providers = new Map<string, { provide: Provide }>()

/**
 * Offer what `provide` returns while the caller is mounted, read when the
 * palette opens, so it costs nothing until then. `key` names the offer:
 * one per caller.
 */
export function useProvideActions(key: string, provide: Provide): void {
  const latest = useRef(provide)
  latest.current = provide
  useEffect(() => {
    const entry = { provide: () => latest.current() }
    providers.set(key, entry)
    return () => {
      if (providers.get(key) === entry) providers.delete(key)
    }
  }, [key])
}

/** The keys that run `a`: none when a global action holds them, which takes the press before any window. */
function keysShown(a: PaletteAction): string | undefined {
  const keys = effectiveKeys(a.id, a.keys)
  return keys !== undefined && !isGlobalAction(a.id) && globalHolder(keys) !== null ? undefined : keys
}

/** The actions on offer now, by group, each id once, with the keys they answer to (K2). */
export function readActions(groups: readonly string[] = ACTION_GROUPS): PaletteAction[] {
  const seen = new Set<string>()
  const all: PaletteAction[] = []
  for (const { provide } of providers.values()) {
    for (const a of provide()) {
      if (seen.has(a.id)) continue
      seen.add(a.id)
      all.push({ ...a, keys: keysShown(a) })
    }
  }
  return ACTION_GROUPS.filter((g) => groups.includes(g)).flatMap((g) => all.filter((a) => a.group === g))
}
