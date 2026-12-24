import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { formatPropertyName, isBareKeyId, type PropertyDefinition, type TagOp } from '@aleph/shared'
import { useTagSchemas } from './useTagSchemas.js'
import { localDataService } from '../services/local-data-service.js'
import { allowedPropertiesFor, positiveTagsOf, type ClauseDraft, type Combinator, type PanelDraft } from '../lib/search-draft.js'

/**
 * What the tags and properties already chosen leave open to the search
 * panel's other clauses: the property picker's list, the tags a property
 * clause allows, and the checks that refuse an edit or a switch of the
 * combinator that would strand a property clause.
 */
export function useSearchConstraints(draft: PanelDraft, setDraft: Dispatch<SetStateAction<PanelDraft>>, definitions: PropertyDefinition[]) {
  const [combinatorError, setCombinatorError] = useState<string | null>(null)

  // Drop the combinator error as soon as the draft changes — once the user
  // edits anything (e.g. removes the offending property clause), the stale
  // refusal message stops being relevant.
  useEffect(() => {
    setCombinatorError(null)
  }, [draft.clauses])

  const propertyById = useMemo(() => {
    const map = new Map<string, PropertyDefinition>()
    for (const d of definitions) map.set(d.id, d)
    return map
  }, [definitions])

  // Tags from positive (non-negated, non-empty) tag clauses. These are the
  // ones that constrain which properties can possibly co-occur on a block
  // matching the filter (only relevant in `all` mode).
  const positiveTags = useMemo(() => {
    const out: string[] = []
    for (const c of draft.clauses) out.push(...positiveTagsOf(c))
    return Array.from(new Set(out))
  }, [draft.clauses])
  // A block with a tag has the fields the tag inherits too (T7): a search
  // on #backlog offers #tarefa's fields.
  const { schemas: tagSchemas } = useTagSchemas(positiveTags, true)

  const allowedTags = useAllowedTags(draft.clauses, draft.combinator)

  // Properties a match can carry given the positive tag clauses, or null
  // when no constraint applies (any-mode or no positive tags).
  const allowedPropertyIds: Set<string> | null = useMemo(() => {
    if (draft.combinator !== 'all') return null
    return allowedPropertiesFor(draft.clauses, (tag) => tagSchemas.get(tag))
  }, [draft.combinator, draft.clauses, tagSchemas])

  // Definitions to show in the property picker. When constrained, also keep
  // any propertyId that an existing clause currently references — so a
  // momentary mismatch (e.g. mid-fetch schema) never strands a clause.
  const effectiveDefinitions = useMemo(() => {
    if (allowedPropertyIds === null) return definitions
    const inUse = new Set<string>()
    for (const c of draft.clauses) {
      if (c.kind === 'property' && c.propertyId) inUse.add(c.propertyId)
    }
    return definitions.filter((d) => allowedPropertyIds.has(d.id) || inUse.has(d.id) || isBareKeyId(d.id))
  }, [definitions, allowedPropertyIds, draft.clauses])

  const firstOrphanedProperty = (clauses: ClauseDraft[]) => firstOrphaned(clauses, tagSchemas, propertyById)

  // Returns null on success, or an error string describing why the change
  // would be invalid (a property clause it would orphan).
  const validateTagChange = async (clauseId: string, op: TagOp, tags: string[]): Promise<string | null> => {
    if (draft.combinator !== 'all') return null
    const next = draft.clauses.map((c) => (c.id === clauseId && c.kind === 'tag' ? { ...c, op, tags, not: false } : c))
    const propName = await firstOrphanedProperty(next)
    if (propName === null) return null
    const added = tags.find((t) => {
      const before = draft.clauses.find((c) => c.id === clauseId)
      return !(before?.kind === 'tag' && before.tags.includes(t))
    })
    return added
      ? `Adding tag "${added}" would invalidate filter on "${propName}". Remove that filter first.`
      : `This would invalidate filter on "${propName}". Remove that filter first.`
  }

  const setCombinator = async (combinator: Combinator) => {
    if (combinator === draft.combinator) return
    if (combinator === 'all') {
      // Verify the existing draft is consistent under all-mode before
      // switching. Computed from scratch since the cached
      // `allowedPropertyIds` was derived against the *current* combinator.
      const propName = await firstOrphanedProperty(draft.clauses)
      if (propName !== null) {
        setCombinatorError(`Cannot switch to "all": filter on "${propName}" is incompatible with the selected tags. Remove that filter first.`)
        return
      }
    }
    setCombinatorError(null)
    setDraft((prev) => ({ ...prev, combinator }))
  }

  return { propertyById, allowedTags, allowedPropertyIds, effectiveDefinitions, validateTagChange, setCombinator, combinatorError }
}

/** The tags a property clause allows: those whose schema holds every positive property chosen, in `all` mode. */
function useAllowedTags(clauses: ClauseDraft[], combinator: Combinator): Set<string> | null {
  // Symmetric direction: positive property clauses constrain which tags are
  // valid (a candidate tag must include every selected property in its
  // schema). Computed via a backend query so we don't have to enumerate
  // every tag's schema client-side.
  const propertyIdsKey = useMemo(() => {
    const out: string[] = []
    for (const c of clauses) {
      if (c.kind === 'property' && !c.not && c.propertyId && !isBareKeyId(c.propertyId)) out.push(c.propertyId)
    }
    return JSON.stringify(Array.from(new Set(out)).sort())
  }, [clauses])
  const [allowedTags, setAllowedTags] = useState<Set<string> | null>(null)
  useEffect(() => {
    const positivePropertyIds = JSON.parse(propertyIdsKey) as string[]
    if (combinator !== 'all' || positivePropertyIds.length === 0) {
      setAllowedTags(null)
      return
    }
    let cancelled = false
    void localDataService.getTagsWithProperties(positivePropertyIds).then((tags) => {
      if (cancelled) return
      setAllowedTags(new Set(tags))
    })
    return () => {
      cancelled = true
    }
  }, [propertyIdsKey, combinator])
  return allowedTags
}

// Every schema the given clauses name, cached ones first, the rest
// fetched — a check that decides whether to refuse an edit can't treat an
// unloaded schema as "no constraint".
async function loadSchemas(clauses: ClauseDraft[], tagSchemas: ReadonlyMap<string, Set<string>>): Promise<Map<string, Set<string>>> {
  const tags = new Set<string>()
  for (const c of clauses) for (const t of positiveTagsOf(c)) tags.add(t)
  const out = new Map<string, Set<string>>()
  await Promise.all(
    [...tags].map(async (tag) => {
      const cached = tagSchemas.get(tag)
      if (cached) {
        out.set(tag, cached)
        return
      }
      out.set(tag, new Set(await localDataService.getTagFieldIds(tag)))
    }),
  )
  return out
}

// The first property clause `clauses` would leave with no possible match,
// as a message, or null when all of them still fit.
async function firstOrphaned(
  clauses: ClauseDraft[],
  tagSchemas: ReadonlyMap<string, Set<string>>,
  propertyById: ReadonlyMap<string, PropertyDefinition>,
): Promise<string | null> {
  const schemas = await loadSchemas(clauses, tagSchemas)
  const allowed = allowedPropertiesFor(clauses, (tag) => schemas.get(tag))
  if (allowed === null) return null
  for (const c of clauses) {
    if (c.kind !== 'property' || !c.propertyId || isBareKeyId(c.propertyId)) continue
    if (allowed.has(c.propertyId)) continue
    const def = propertyById.get(c.propertyId)
    return def ? formatPropertyName(def.name) : 'property'
  }
  return null
}
