import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { PropertyDefinition } from '@aleph/shared'
import { useDataVersion } from '../contexts/DataVersion.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { localDataService } from '../services/local-data-service.js'
import { draftToQuery, queryToDraft, type ClauseDraft, type PanelDraft, type QuerySource } from '../lib/search-draft.js'
import { dropSearchPanel, readSearchInputs, type SearchInputs } from './search-panel-read.js'

const SAVE_DEBOUNCE_MS = 250

/**
 * The search panel's draft: hydrated from the stored query once, saved after
 * each edit (debounced, and at once on unmount), and edited clause by clause.
 * With the panel's inputs read ahead (`readAhead`), it is hydrated from the
 * first render.
 */
export function useSearchDraft(blockId: string, source: QuerySource | undefined, definitions: PropertyDefinition[], readAhead: SearchInputs | null = null) {
  const sourceRef = useRef(source)
  sourceRef.current = source
  const { bump } = useDataVersion()

  // What was read ahead, as this panel mounts with it.
  const [initial] = useState(() => (readAhead === null ? null : { blockId, ...draftFrom(readAhead) }))
  const [draft, setDraft] = useState<PanelDraft>(() => initial?.draft ?? { combinator: 'all', clauses: [] })
  const { hydrated, hydratedDraft, keyById } = useHydratedDraft(blockId, sourceRef, setDraft, initial)

  // Debounced persist on every draft change after hydration.
  const saveTimer = useRef<number | null>(null)
  // The pending save itself, for the unmount below to run it at once.
  const pendingSave = useRef<(() => void) | null>(null)
  // A pending save goes out on unmount. Leaving the view (the sidebar,
  // Cmd+1/2/3, a collapse) inside the 250 ms debounce cancelled it, and the
  // edit was lost (TASKS.md, 2026-09-30). Declared before the debounce
  // effect, so its cleanup runs first, while the timer is still set.
  useEffect(() => {
    return () => {
      if (saveTimer.current === null) return
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
      pendingSave.current?.()
      pendingSave.current = null
    }
  }, [])
  useEffect(() => {
    if (!hydrated) return
    // Hydration itself changes `draft`, which used to schedule a save — so
    // merely opening a search node rewrote its stored query, with whatever
    // the definitions hook happened to have loaded 250ms later. Nothing is
    // written until the user actually edits something.
    if (draft === hydratedDraft.current) return
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
    }
    const save = () => {
      const query = draftToQuery(draft, (id) => keyById.current.get(id))
      void (sourceRef.current?.save(query) ?? localDataService.setSearchQuery(blockId, query)).then(() => {
        bump(undefined, undefined, { travel: false })
      })
    }
    pendingSave.current = save
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      pendingSave.current = null
      save()
    }, SAVE_DEBOUNCE_MS)
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
    }
  }, [draft, blockId, hydrated, bump, hydratedDraft, keyById])

  // Keep the save-path map current once the hook settles, and after any
  // rename. Only ever grows from the seed hydration laid down, so a hook
  // that has not loaded yet cannot blank it.
  useEffect(() => {
    if (definitions.length === 0) return
    const next = new Map(keyById.current)
    for (const d of definitions) next.set(d.id, d.name)
    keyById.current = next
  }, [definitions, keyById])

  return { draft, setDraft, ...clauseEdits(setDraft) }
}

/** A stored query as the panel edits it, with each property's key by its id. */
function draftFrom({ query, fields }: SearchInputs): { draft: PanelDraft; keys: Map<string, string> } {
  const idByKey = new Map(fields.map((d) => [d.name, d.id]))
  return { draft: queryToDraft(query, (key) => idByKey.get(key)), keys: new Map(fields.map((d) => [d.id, d.name])) }
}

/** A panel's draft as it was read ahead, for the node it was read for. */
type ReadAheadDraft = { blockId: string; draft: PanelDraft; keys: Map<string, string> } | null

/** Reads the stored query into the draft once, and holds what saving needs from that read. */
function useHydratedDraft(
  blockId: string,
  sourceRef: MutableRefObject<QuerySource | undefined>,
  setDraft: Dispatch<SetStateAction<PanelDraft>>,
  initial: ReadAheadDraft,
) {
  const [hydrated, setHydrated] = useState(initial !== null)
  // A row opening around the panel grows once its query is here, as it does
  // once the row's children and fields are: it measured the panel with no
  // clauses, and the rest landed when its tween ended, the rows below moving
  // twice (your recording, 2026-10-26).
  useHoldReveal(!hydrated)
  // The exact draft object hydration produced. Compared by identity, so any
  // user edit — which always builds a new object — is distinguishable from
  // the state change that merely loaded the query. See the save effect.
  const hydratedDraft = useRef<PanelDraft | null>(initial?.draft ?? null)
  // id → key for the save path. Saving resolves against this rather than
  // `propertyById`, for the same reason hydration fetches its own
  // definitions: the hook's list starts empty and fills asynchronously, and
  // a save that loses the race would drop every property clause. Seeded by
  // the hydrate fetch and kept current by the effect below.
  const keyById = useRef(initial?.keys ?? new Map<string, string>())

  // Hydrate from persisted query once on mount (and refetch if blockId
  // changes). Definitions are fetched here rather than read from
  // `usePropertyDefinitions`: stored queries name properties by key, and the
  // hook's list starts empty and fills asynchronously, so resolving against
  // it would race and silently blank every property clause. Re-hydrating
  // once the hook settled would instead clobber edits made in between, so
  // hydration owns its own fetch and stays order-independent.
  useEffect(() => {
    // Read ahead or not, nothing is held for a later mount to read over an edit.
    dropSearchPanel(blockId)
    if (initial?.blockId === blockId) return
    let cancelled = false
    void readSearchInputs(sourceRef.current?.load() ?? localDataService.getSearchQuery(blockId)).then((inputs) => {
      if (cancelled) return
      const next = draftFrom(inputs)
      keyById.current = next.keys
      hydratedDraft.current = next.draft
      setDraft(next.draft)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [blockId, sourceRef, setDraft, initial])
  return { hydrated, hydratedDraft, keyById }
}

/** The edits a clause takes: change, move, remove, add. */
function clauseEdits(setDraft: Dispatch<SetStateAction<PanelDraft>>) {
  const updateClause = (id: string, patch: Partial<ClauseDraft>) => {
    setDraft((prev) => ({
      ...prev,
      clauses: prev.clauses.map((c) => (c.id === id ? ({ ...c, ...patch } as ClauseDraft) : c)),
    }))
  }

  const reorderClauses = (sourceId: string, targetId: string, position: 'above' | 'below') => {
    setDraft((prev) => {
      const fromIndex = prev.clauses.findIndex((c) => c.id === sourceId)
      if (fromIndex === -1) return prev
      const toIndex = prev.clauses.findIndex((c) => c.id === targetId)
      if (toIndex === -1) return prev
      const insertIndex = position === 'above' ? toIndex : toIndex + 1
      if (insertIndex === fromIndex || insertIndex === fromIndex + 1) return prev
      const next = [...prev.clauses]
      const [moved] = next.splice(fromIndex, 1)
      if (!moved) return prev
      const adjustedInsert = fromIndex < insertIndex ? insertIndex - 1 : insertIndex
      next.splice(adjustedInsert, 0, moved)
      return { ...prev, clauses: next }
    })
  }

  const removeClause = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      clauses: prev.clauses.filter((c) => c.id !== id),
    }))
  }

  const addClause = (clause: ClauseDraft) => {
    setDraft((prev) => ({ ...prev, clauses: [...prev.clauses, clause] }))
  }
  return { updateClause, reorderClauses, removeClause, addClause }
}
