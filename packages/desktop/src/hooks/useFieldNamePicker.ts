// The property picker on a row in a tag's `Fields`.
//
// docs/plans/fields-property-picker.md. A decoration of the row primitive:
// `OutlineItem` turns it on for any row whose parent is a Fields container,
// so it appears wherever such a row renders, with no surface opting in.
// The state and keys are the value cell's saved-value suggestions
// (`PropertyValueOutlineItem`), lifted into a hook so the primitive gains a
// few lines and not a second copy.
//
// Decisions P1–P4 (2026-09-24):
//   P1  Enter claims nothing until the user has moved into the list with an
//       arrow key. Before that it commits the typed name, as it always has.
//   P2  A pick opens a new empty row below — the caller's `onPick` does it.
//       Revised 2026-11-13, at Miguel's word: a pick opens no row, and the
//       caret rests on the list's + Add property, which takes typing.
//   P3  The list shows on an empty row, ranked by use on the tag's blocks.
//       (2026-10-20: the row a pick opened showed none until typed in; with
//       no such row since 2026-11-13, that went too.)
//   P4  Definitions the tag already binds are shown greyed and skipped.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FieldCandidate, FieldCandidates } from '@aleph/shared'
import { useTopicVersions } from '../contexts/DataVersion.js'
import { PROPERTY_DEFINITIONS_TOPIC, TAG_SETTINGS_TOPIC } from '../services/data-version-bridge.js'
import { parseSoleLink } from '../lib/render-links.js'
import type { RowContext } from '../lib/row-gestures.js'
import { localDataService } from '../services/local-data-service.js'
import { present } from '@aleph/shared'

/**
 * An entry in the list, in display order. Everything but a `bound`
 * definition can be picked.
 *
 * Order: definitions the tag's blocks use, then ad-hoc keys they use (S5:
 * picking one turns it into a property and binds it), then the other
 * definitions, then the bound ones greyed, then Create.
 */
export type FieldEntry =
  | { kind: 'definition'; candidate: FieldCandidate }
  | { kind: 'adhoc'; key: string; usageCount: number }
  | { kind: 'create' }

/** What `onPick` receives. */
export type FieldChoice = { defId: string } | { adhocKey: string } | null

export function entryKey(entry: FieldEntry): string {
  return entry.kind === 'definition'
    ? entry.candidate.definition.id
    : entry.kind === 'adhoc'
      ? `adhoc:${entry.key}`
      : 'create'
}

export interface FieldNamePicker {
  onFocus: () => void
  onBlur: () => void
  /** The editor's live text, after each input. */
  onInput: (text: string) => void
  /**
   * Close the list until the next keystroke. Escape does this whichever
   * popup it closed: the # popup giving way must not reveal this one.
   */
  dismiss: () => void
  /** True when the key was the picker's. Runs after the @ and # popups. */
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, row: RowContext) => boolean
  /** Whether the list is showing for this row state. */
  isOpen: (row: RowContext) => boolean
  query: string
  entries: FieldEntry[]
  /** Index into `selectable`, or -1 while the user has not moved into the list. */
  selectedIndex: number
  selectable: FieldEntry[]
  pick: (entry: FieldEntry) => void
}

const EMPTY: FieldCandidates = { candidates: [], adhocKeys: [], exactMatch: false }

export function useFieldNamePicker({
  enabled,
  tag,
  initialText,
  onPick,
  rowEl,
}: {
  enabled: boolean
  tag: string | null
  initialText: string
  /** Bind a definition, turn an ad-hoc key into one and bind it, or create by the typed name (null). */
  onPick: (choice: FieldChoice) => void | Promise<void>
  /** The row the picker belongs to: a press inside it keeps the list. */
  rowEl: () => Element | null
}): FieldNamePicker {
  const [focused, setFocused] = useState(false)
  const [query, setQuery] = useState(initialText)
  const [dismissed, setDismissed] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [data, setData] = useState<FieldCandidates>(EMPTY)
  const version = useTopicVersions(PICKER_TOPICS)

  const active = enabled && focused && tag !== null && parseSoleLink(query) === null
  useEffect(() => {
    if (!active) {
      setData(EMPTY)
      return
    }
    let cancelled = false
    localDataService
      .searchFieldCandidates(present(tag), query)
      .then((result) => { if (!cancelled) setData(result) })
      .catch(() => { if (!cancelled) setData(EMPTY) })
    return () => { cancelled = true }
  }, [active, tag, query, version])

  // A press outside the row and its list closes the list until the next
  // keystroke, as Escape does. Focus alone can't tell: a click on another
  // row's bullet (to expand a field beside this one) keeps the caret here,
  // since bullets hold their mousedown, and the list stayed open under it.
  const rowElRef = useRef(rowEl)
  rowElRef.current = rowEl
  useEffect(() => {
    if (!active || dismissed) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (!target) return
      if (target.closest('.mention-autocomplete')) return
      if (rowElRef.current()?.contains(target)) return
      setDismissed(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [active, dismissed])

  const showCreate = query.trim() !== '' && !data.exactMatch
  const entries = useMemo<FieldEntry[]>(() => {
    const def = (candidate: FieldCandidate): FieldEntry => ({ kind: 'definition', candidate })
    return [
      ...data.candidates.filter(c => !c.bound && c.usageCount > 0).map(def),
      ...data.adhocKeys.map((k): FieldEntry => ({ kind: 'adhoc', key: k.key, usageCount: k.usageCount })),
      ...data.candidates.filter(c => !c.bound && c.usageCount === 0).map(def),
      ...data.candidates.filter(c => c.bound).map(def),
      ...(showCreate ? [{ kind: 'create' } as const] : []),
    ]
  }, [data, showCreate])
  const selectable = useMemo(
    () => entries.filter(e => e.kind !== 'definition' || !e.candidate.bound),
    [entries],
  )
  // Navigation resets when the user TYPES, so Enter goes back to meaning
  // "commit what I typed" (P1). Resetting when results arrive instead lost
  // an arrow press made while the query was still in flight. A result set
  // that shrinks keeps the index in range.
  useEffect(() => {
    setSelectedIndex(i => (i >= selectable.length ? selectable.length - 1 : i))
  }, [selectable])

  const isOpen = useCallback(
    (row: RowContext) =>
      active && !dismissed && !row.mentionActive && !row.tagActive &&
      entries.length > 0,
    [active, dismissed, entries],
  )

  const pick = useCallback((entry: FieldEntry) => {
    if (entry.kind === 'definition') {
      if (!entry.candidate.bound) void onPick({ defId: entry.candidate.definition.id })
    } else if (entry.kind === 'adhoc') {
      void onPick({ adhocKey: entry.key })
    } else {
      void onPick(null)
    }
  }, [onPick])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, row: RowContext): boolean => {
      if (!isOpen(row) || selectable.length === 0) return false
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex(i => (i < 0 ? 0 : Math.min(i + 1, selectable.length - 1)))
        return true
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex(i => (i < 0 ? selectable.length - 1 : Math.max(i - 1, 0)))
        return true
      }
      if (e.key === 'Enter' && selectedIndex >= 0 && !e.shiftKey) {
        const entry = selectable[selectedIndex]
        if (entry !== undefined) {
          e.preventDefault()
          pick(entry)
          return true
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissed(true)
        return true
      }
      return false
    },
    [isOpen, selectable, selectedIndex, pick],
  )

  return {
    onFocus: useCallback(() => { setFocused(true); setDismissed(false) }, []),
    onBlur: useCallback(() => { setFocused(false) }, []),
    onInput: useCallback((text: string) => {
      setQuery(text)
      setDismissed(false)
      setSelectedIndex(-1)
    }, []),
    dismiss: useCallback(() => { setDismissed(true) }, []),
    onKeyDown,
    isOpen,
    query,
    entries,
    selectedIndex,
    selectable,
    pick,
  }
}

/** The candidates are the definitions and the tag's fields: a change to either reads them again (EA6). */
const PICKER_TOPICS = [PROPERTY_DEFINITIONS_TOPIC, TAG_SETTINGS_TOPIC]
