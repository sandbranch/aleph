import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { reportActivity } from '../services/activity.js'
import { useRememberedState } from '../hooks/useRememberedState.js'
import { now } from '@aleph/shared/clock'

// Portal view: an in-place editable peek into a block referenced by a link
// pill. Keyed by *host placement id* (not block id) so the same canonical
// block rendered in multiple positions can host independent portals.
//
// State is intentionally ephemeral (no localStorage). Reloads close all
// portals — they are a transient interaction, not a persistent layout.
interface PortalContextValue {
  // Returns the link block id currently shown by the portal under this host
  // placement, or null if none is open.
  portalLinkIdFor(hostPlacementId: string): string | null

  // Open a portal under `hostPlacementId` showing `linkBlockId`. Overwrites
  // any portal already open under the same host placement (one-per-host).
  openPortal(hostPlacementId: string, linkBlockId: string): void

  // Close the portal under `hostPlacementId` (no-op if none open). Pass an
  // expected link id to make close idempotent across stale callers (only
  // closes if the open portal still matches that id).
  closePortal(hostPlacementId: string, expectedLinkId?: string): void

  // Open `linkBlockId` under `hostPlacementId`, OR close the portal if the
  // exact same link is already open under that host. Used by the alt-click
  // handler so a second alt-click on the same pill dismisses the portal.
  togglePortal(hostPlacementId: string, linkBlockId: string): void
}

const PortalContext = createContext<PortalContextValue | null>(null)

/**
 * True inside a portal's view (`PortalView`). A References or Relations
 * group there starts closed, its heading and count alone, until a click
 * opens it: nothing a peek shows grows on its own (2026-11-19).
 */
export const InsidePortal = createContext(false)

// Kept for the session per outline, as a row's References are
// (`ReferencesContext`): a page that mounts again shows its portals open.
export function PortalProvider({ children, rememberAs = null }: { children: ReactNode; rememberAs?: string | null }) {
  const [portals, setPortals] = useRememberedState<ReadonlyMap<string, string>>(rememberAs === null ? null : `portals:${rememberAs}`, () => new Map())

  const openPortal = useCallback((hostPlacementId: string, linkBlockId: string) => {
    setPortals((prev) => {
      if (prev.get(hostPlacementId) === linkBlockId) return prev
      const next = new Map(prev)
      next.set(hostPlacementId, linkBlockId)
      return next
    })
  }, [setPortals])

  const closePortal = useCallback((hostPlacementId: string, expectedLinkId?: string) => {
    setPortals((prev) => {
      const current = prev.get(hostPlacementId)
      if (current === undefined) return prev
      if (expectedLinkId !== undefined && current !== expectedLinkId) return prev
      const next = new Map(prev)
      next.delete(hostPlacementId)
      return next
    })
  }, [setPortals])

  // Single-call toggle keeps the alt-click handler stable: it doesn't have
  // to read state to decide whether to open or close, which would force
  // the callback to re-create on every state change.
  const togglePortal = useCallback((hostPlacementId: string, linkBlockId: string) => {
    setPortals((prev) => {
      const current = prev.get(hostPlacementId)
      const next = new Map(prev)
      if (current === linkBlockId) {
        next.delete(hostPlacementId)
      } else {
        next.set(hostPlacementId, linkBlockId)
      }
      return next
    })
  }, [setPortals])

  // Each peek opened and closed, for the activity log. Leaving the view
  // closes what is open.
  const reportedRef = useRef<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    const before = reportedRef.current
    const at = now()
    for (const [host, block] of before) {
      if (portals.get(host) !== block) reportActivity({ kind: 'peek', at, block, host, open: false })
    }
    for (const [host, block] of portals) {
      if (before.get(host) !== block) reportActivity({ kind: 'peek', at, block, host, open: true })
    }
    reportedRef.current = portals
  }, [portals])
  useEffect(() => () => {
    const at = now()
    for (const [host, block] of reportedRef.current) reportActivity({ kind: 'peek', at, block, host, open: false })
    reportedRef.current = new Map()
  }, [])

  const portalLinkIdFor = useCallback(
    (hostPlacementId: string) => portals.get(hostPlacementId) ?? null,
    [portals],
  )

  const value = useMemo<PortalContextValue>(
    () => ({ portalLinkIdFor, openPortal, closePortal, togglePortal }),
    [portalLinkIdFor, openPortal, closePortal, togglePortal],
  )

  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>
}

export function usePortalContext(): PortalContextValue {
  const ctx = useContext(PortalContext)
  if (!ctx) {
    // Outside a provider: act as a no-op so components that aren't wrapped
    // (tests, isolated rendering paths) can still mount without crashing.
    return {
      portalLinkIdFor: () => null,
      openPortal: () => {},
      closePortal: () => {},
      togglePortal: () => {},
    }
  }
  return ctx
}
