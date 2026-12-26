import { useContext, useState } from 'react'
import { motion } from 'motion/react'
import type { PropertyDefinition } from '@aleph/shared'
import { formatPropertyName } from '@aleph/shared'
import { DataVersionContext } from '../contexts/DataVersion.js'
import { primedSearchPanel } from '../hooks/search-panel-read.js'
import { useBlockCollapse } from '../hooks/useBlockCollapse.js'
import { usePropertyDefinitions } from '../hooks/usePropertyDefinitions.js'
import { useSearchFields } from '../hooks/useSearchFields.js'
import { useSemanticStatus } from '../hooks/useSemanticSearch.js'
import { useSearchDraft } from '../hooks/useSearchDraft.js'
import { useSearchConstraints } from '../hooks/useSearchConstraints.js'
import { useClauseDrag } from '../hooks/useClauseDrag.js'
import { useThisDayNote } from '../hooks/useThisDayNote.js'
import { gettingReadyLine } from '../lib/meaning-status.js'
import { SPRING } from '../lib/motion.js'
import { NEW_CLAUSES, draftHoldsThisDay, nextDraftId, type ClauseDraft, type Combinator, type PanelDraft, type QuerySource } from '../lib/search-draft.js'
import { DisclosureToggle } from './DisclosureToggle.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { SearchClauseRow } from './SearchClauseRow.js'
import { DashedAddButton } from './buttons/DashedAddButton.js'
import { EmptyState } from './EmptyState.js'

export interface SearchSetupPanelProps {
  blockId: string
  placementId?: string | undefined
  source?: QuerySource
  /** The criteria alone, with no disclosure: a panel of its own holds them. */
  bare?: boolean
}

export function SearchSetupPanel({ blockId, placementId, source, bare = false }: SearchSetupPanelProps) {
  // `searchpanel:` prefix opts the key into the "default expanded" semantics
  // in CollapseContext — a freshly-created search node lands with its filter
  // UI open without requiring the user to click to reveal it. The level keys
  // never touch it: Cmd+Opt+← closes the search node, and the panel opens
  // as it was when the node opens again (your look of 2026-11-13).
  const collapseKey = placementId
    ? `searchpanel:${blockId}:${placementId}`
    : `searchpanel:${blockId}`
  const { collapsed, toggle } = useBlockCollapse(collapseKey)
  // What the page read ahead of a search node's panel, which it draws from in its first frame.
  // The context itself: reading a version needs no render at every bump.
  const { getVersion } = useContext(DataVersionContext)
  const [readAhead] = useState(() => (source === undefined ? primedSearchPanel(blockId, getVersion) : null))
  const live = usePropertyDefinitions()
  const definitions = useSearchFields(live.definitions, live.loaded, readAhead?.fields)
  const { draft, setDraft, updateClause, reorderClauses, removeClause, addClause } = useSearchDraft(blockId, source, definitions, readAhead)
  const constraints = useSearchConstraints(draft, setDraft, definitions)
  const drag = useClauseDrag(reorderClauses)
  // "This day" is a search node's: a view's filter (`source`) doesn't offer it (#1587, D9).
  const offersThisDay = source === undefined
  const thisDayNote = useThisDayNote(blockId, offersThisDay && draftHoldsThisDay(draft))

  const body = (
    <SearchSetupBody
      draft={draft}
      thisDay={{ offered: offersThisDay, note: thisDayNote }}
      constraints={constraints}
      drag={drag}
      edits={{ updateClause, removeClause, addClause }}
    />
  )
  if (bare) return body
  return (
    <div className="outline-item block-properties-item">
      <DisclosureToggle expanded={!collapsed} onToggle={toggle} label="Search" />
      <CollapsibleBody open={!collapsed} className="outline-item-children outline-item-children--fade">
        {body}
      </CollapsibleBody>
    </div>
  )
}

interface SearchSetupBodyProps {
  draft: PanelDraft
  constraints: ReturnType<typeof useSearchConstraints>
  drag: ReturnType<typeof useClauseDrag>
  /** Whether the clauses offer "This day", and whether the search sits on no day to read it from. */
  thisDay: { offered: boolean; note: boolean }
  edits: {
    updateClause: (id: string, patch: Partial<ClauseDraft>) => void
    removeClause: (id: string) => void
    addClause: (clause: ClauseDraft) => void
  }
}

/** The panel's markup: the combinator, the clause rows and the "+" buttons. */
function SearchSetupBody({ draft, constraints, drag, thisDay, edits }: SearchSetupBodyProps) {
  const { propertyById, allowedTags, allowedPropertyIds, effectiveDefinitions, validateTagChange, setCombinator, combinatorError } = constraints
  const { updateClause, removeClause, addClause } = edits
  const noPropertyToAdd = allowedPropertyIds !== null && effectiveDefinitions.length === 0
  return (
          <div
            className="search-setup-panel"
            onDragOver={drag.handlePanelDragOver}
          >
            <CombinatorRow combinator={draft.combinator} setCombinator={setCombinator} />
            {combinatorError && (
              <div className="search-setup-error">{combinatorError}</div>
            )}
            {draft.clauses.length === 0 && draft.unreadable === true && (
              // A stored search an edit outside Aleph broke (#1477). The
              // words follow the phone's line (#1863).
              <div className="search-setup-error">Aleph can’t read what this search looks for. Add a filter to set it again.</div>
            )}
            {draft.clauses.length === 0 && draft.unreadable !== true && (
              <EmptyState size="list" className="search-setup-empty">
                No filters yet. Add one below.
              </EmptyState>
            )}
            {draft.clauses.map((clause, index) => (
              <motion.div
                key={clause.id}
                layout="position"
                transition={SPRING.row}
              >
                <SearchClauseRow
                  index={index}
                  clause={clause}
                  propertyById={propertyById}
                  definitions={effectiveDefinitions}
                  allowedTags={allowedTags}
                  onChange={(patch) => { updateClause(clause.id, patch) }}
                  onRemove={() => { removeClause(clause.id) }}
                  onValidateTags={(op, tags) => validateTagChange(clause.id, op, tags)}
                  formatPropertyName={formatPropertyName}
                  isDragging={drag.draggingId === clause.id}
                  onDragStart={() => { drag.beginDragging(clause.id) }}
                  onDragEnd={drag.endDragging}
                  onDragOverPosition={(position) => { drag.dragOverClause(clause.id, position) }}
                  offersThisDay={thisDay.offered}
                />
              </motion.div>
            ))}
            <div className="dashed-add-row search-setup-actions">
              <DashedAddButton onClick={() => { addClause({ id: nextDraftId(), kind: 'tag', op: 'has-any', tags: [], not: false }) }}>
                + Tag
              </DashedAddButton>
              <DashedAddButton
                onClick={() => { addClause(propertyClause(effectiveDefinitions)) }}
                disabled={noPropertyToAdd}
                title={noPropertyToAdd ? 'No properties shared by the selected tags' : undefined}
              >
                + Property
              </DashedAddButton>
              {NEW_CLAUSES.map((entry) => (
                <DashedAddButton key={entry.label} onClick={() => { addClause(entry.make()) }}>
                  {entry.label}
                </DashedAddButton>
              ))}
            </div>
            {draft.clauses.some((c) => c.kind === 'meaning') && <SemanticIndexNote />}
            {thisDay.note && (
              <EmptyState size="list" className="search-setup-empty search-setup-this-day">
                “This day” reads the date of the day a search sits on. This one sits on no day, so it lists nothing until it, or a copy of it, sits on one.
              </EmptyState>
            )}
          </div>
  )
}

/** A new property clause, on the picker's first property. */
function propertyClause(definitions: PropertyDefinition[]): ClauseDraft {
  return { id: nextDraftId(), kind: 'property', propertyId: definitions[0]?.id ?? '', op: 'has-any', values: [], not: false }
}

function CombinatorRow({ combinator, setCombinator }: { combinator: Combinator; setCombinator: (c: Combinator) => Promise<void> }) {
  return (
    <div className="search-setup-row search-setup-combinator-row">
      <span className="search-setup-label">Match</span>
      {(['all', 'any'] as const).map((c) => (
        <button
          key={c}
          className={`search-setup-combinator${combinator === c ? ' is-active' : ''}`}
          onClick={() => {
            void setCombinator(c)
          }}
        >
          {c}
        </button>
      ))}
      <span className="search-setup-label">of</span>
    </div>
  )
}

/**
 * What the semantic index can answer right now, under a meaning clause:
 * nothing while it is healthy and full, the Cmd+F line while it fills, and
 * the error when the worker is gone.
 */
function SemanticIndexNote() {
  const status = useSemanticStatus()
  if (status === null || status.model === null) return null
  if (status.error !== null) {
    return <div className="search-setup-error">Search by meaning is unavailable: {status.error}</div>
  }
  const filling = status.total === 0 || status.indexed < status.total || status.indexing
  if (!filling) return null
  return (
    <EmptyState size="list" className="search-setup-empty">
      {gettingReadyLine(status)}
    </EmptyState>
  )
}
