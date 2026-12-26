import { useCallback, useMemo, useRef } from 'react'
import type { ChangeSet } from '@aleph/shared'
import { setHistoryScope } from '../lib/history-scope.js'
import type { HeldList } from '../lib/held-list.js'

/**
 * A refresh of everything that switches the version in view (backlog #1831,
 * docs/plans/history-first-frame.md): the lists are read in `scope` while the
 * page on screen stays, and `land` is then handed what lands them, to call
 * in the commit that shows that scope.
 */
export interface ScopeSwitch {
  scope: string | null
  /** The page the switch opens: its list is read with the others, on screen or not. */
  page?: string
  land: (lists: () => void) => void
}

/** What a switch asks of the window's lists (`DataVersionProvider`). */
interface Lists {
  /** The lists on screen. */
  mounted: () => Iterable<string>
  read: (keys: string[], scope: string | null, page?: string) => Promise<ReadonlyArray<{ keys: readonly string[]; lists: HeldList[] }>>
  /** Hands lists read in `scope` to their hooks, with every topic. */
  land: (keys: string[], lists: HeldList[], scope: string | null) => void
  /** The lists couldn't be read: their hooks fetch for themselves. */
  failed: () => void
  /** The switch landed, with the change sets heard while it read. */
  landed: (heard: ChangeSet[]) => void
}

/**
 * `start` reads every list on screen in `to.scope` while the page stays, then
 * hands them to `to.land`. `miss` keeps a change set heard while a switch
 * back to today reads, which today's lists may have been read without; with
 * no such read out it drops it, since closing the version reads everything.
 */
export function useScopeSwitch(): { start: (to: ScopeSwitch, on: Lists) => void; miss: (changes: ChangeSet) => void } {
  const missed = useRef<ChangeSet[] | null>(null)
  const miss = useCallback((changes: ChangeSet) => {
    missed.current?.push(changes)
  }, [])
  const start = useCallback((to: ScopeSwitch, on: Lists) => {
    if (to.scope === null) missed.current = []
    const landAs = (lists: () => void) => {
      to.land(() => {
        setHistoryScope(to.scope)
        lists()
        const heard = missed.current ?? []
        missed.current = null
        on.landed(heard)
      })
    }
    const keys = [...new Set([...on.mounted(), ...(to.page === undefined ? [] : [to.page])])]
    const read = keys.length === 0 ? Promise.resolve([]) : on.read(keys, to.scope, to.page)
    void read.then(
      (batches) => {
        landAs(() => {
          on.land(
            batches.flatMap((b) => b.keys),
            batches.flatMap((b) => b.lists),
            to.scope,
          )
        })
      },
      (err: unknown) => {
        // The hooks fetch for themselves, in the scope switched to.
        console.error('children refresh failed', err)
        landAs(on.failed)
      },
    )
  }, [])
  return useMemo(() => ({ start, miss }), [start, miss])
}
