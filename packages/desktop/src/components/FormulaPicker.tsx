// The formula picker and the signature on screen (FX3,
// docs/plans/fx3-picking-and-pointing.md 2.5 and 2.6, design-system D150):
// both read the formula editor's store (`hooks/useFormulaAssist.ts`) and draw
// on the typing menus' one surface (`PortaledAutocomplete`), the picker's
// rows as the @ menu's (`PopupRow`, `SuggestionRow`), so no second popup
// primitive (rule §10). The row they belong to never draws again for them.
//
// Each popup reads its own part of the store's snapshot, so a key draws only
// the popup whose part it changed: typing `=SUM(ABOVE)` draws the signature
// at `(` and `)` alone, and the picker at the keys that open, narrow or close
// it. Nothing is drawn while both are shut. A row's text is a memoised
// `SuggestionRow`, so a key that narrows the list or moves the highlight
// draws the rows' buttons and leaves their text as it was.

import { Fragment, memo, useCallback, useMemo, useSyncExternalStore } from 'react'
import { formatPropertyName, formulaOptionsOfNumbers } from '@aleph/shared'
import { PopupRow, PortaledAutocomplete } from './AutocompletePopups.js'
import { SuggestionRow } from './SuggestionRow.js'
import { EmptyState } from './EmptyState.js'
import { useSelectedInView } from '../hooks/useSelectedInView.js'
import type { FormulaAssistHandle } from '../hooks/useFormulaAssist.js'
import type { FormulaAssistPicker } from '../lib/formula-assist.js'
import { getVisibleOffsetRect } from '../lib/editor-dom.js'
import { POPUP_GAP, type PlacedBox } from '../lib/floating.js'
import { NEAR_LABEL } from '../lib/near-rows.js'
import { pickerRowValue } from '../lib/formula-picker-values.js'
import { useWorkspaceSetting } from '../lib/workspace-settings.js'

type Row = FormulaAssistPicker['rows'][number]

/** A row's group, which a label heads: the near rows have their own (S5). */
type Group = 'Functions' | 'Nodes' | 'Tags' | 'Properties' | 'near'

function groupOf(row: Row): Group {
  // A property's own formula offers the properties it reads on each node among the nodes (backlog #1556).
  if (row.kind === 'field' || (row.kind === 'node' && row.candidate.as === 'field')) return 'Properties'
  if (row.kind !== 'node') return 'Functions'
  if (row.candidate.near === true) return 'near'
  return row.candidate.tag === true ? 'Tags' : 'Nodes'
}

/**
 * The label over each row that starts a group, by the row's index: the near
 * rows' always; Functions, Nodes and Tags only when the list holds two
 * groups; Properties always, the brackets' list or a property's own
 * formula's properties above its nodes (FX4 2.15, backlog #1556).
 */
function groupLabels(rows: readonly Row[]): Map<number, string> {
  const groups = rows.map(groupOf)
  const named = new Set(groups.filter((g) => g !== 'near'))
  const labels = new Map<number, string>()
  groups.forEach((group, i) => {
    if (group === groups[i - 1]) return
    if (group === 'near') labels.set(i, NEAR_LABEL)
    else if (group === 'Properties' || named.size > 1) labels.set(i, group)
  })
  return labels
}

/** What the list says when it holds nothing: for an `@`, and inside a field's brackets once answered; where they list every property (FX6, D11), that none is made yet. */
function emptyWords(picker: FormulaAssistPicker): string {
  if (!picker.field) return 'No nodes fit here.'
  if (picker.missing !== null) return picker.missing
  if (picker.query !== '') return `No properties match “${picker.query}”.`
  return picker.every ? 'No properties yet. Add one to a node or a tag, and it appears here.' : 'This node has no properties.'
}

/** A row's title and what it shows beside it. */
function RowText({ row, value }: { row: Row; value: { text?: string; name?: string } }) {
  if (row.kind === 'field') return <SuggestionRow title={formatPropertyName(row.candidate.name)} value={value.text} valueName={value.name} />
  if (row.kind !== 'node') {
    return <SuggestionRow title={row.name} aside={row.kind === 'function' ? row.signature : undefined} detail={row.description} value={value.text} />
  }
  const c = row.candidate
  if (c.as === 'field') return <SuggestionRow title={formatPropertyName(c.label)} />
  const title = c.tag === true ? `#${c.label}` : c.as === 'sum' ? `SUM(${c.label})` : c.label
  return <SuggestionRow title={title} tags={c.tags} ancestors={c.ancestors} value={value.text} valueName={value.name} />
}

/** The picker under the word and the signature above the caret's line, for one formula editor. */
export const FormulaAssistPopups = memo(function FormulaAssistPopups({ assist }: { assist: FormulaAssistHandle }) {
  return (
    <>
      <FormulaSignature assist={assist} />
      <FormulaPicker assist={assist} />
    </>
  )
})

/** The signature (2.6): above the line, or below it near the top of the view, where the picker then opens under it. */
function FormulaSignature({ assist }: { assist: FormulaAssistHandle }) {
  const signature = useSyncExternalStore(assist.subscribe, assist.getSignature)
  const el = signature === null ? null : assist.editor()
  const anchor = signature?.anchor
  const onPlaced = useCallback(
    (box: PlacedBox) => {
      const line = el === null || anchor === undefined ? null : getVisibleOffsetRect(el, anchor)
      const below = line !== null && box.top >= line.bottom - 0.5
      assist.setPickerGap(below ? POPUP_GAP + box.height + POPUP_GAP : undefined)
    },
    [assist, el, anchor],
  )
  if (signature === null || el === null) return null
  return (
    <PortaledAutocomplete className="formula-signature" caretIn={el} anchorOffset={signature.anchor} placement="top-start" onPlaced={onPlaced}>
      <span role="tooltip" id={assist.ids.signature}>
        {signature.parts.map((part, i) => (
          <span key={i} className={part.arg === undefined ? undefined : `formula-signature-arg${part.current === true ? ' is-current' : ''}`}>
            {part.text}
          </span>
        ))}
      </span>
    </PortaledAutocomplete>
  )
}

/** The list (2.5): functions and words, then nodes, then tags, then the near rows; or a node's properties (FX4 2.15). */
function FormulaPicker({ assist }: { assist: FormulaAssistHandle }) {
  const picker = useSyncExternalStore(assist.subscribe, assist.getPicker)
  const gap = useSyncExternalStore(assist.subscribe, assist.getPickerGap)
  const numbers = useWorkspaceSetting('numbers')
  const options = useMemo(() => formulaOptionsOfNumbers(numbers), [numbers])
  const { itemRefs } = useSelectedInView(picker?.highlight ?? 0)
  const el = picker === null ? null : assist.editor()
  if (picker === null || el === null || (picker.rows.length === 0 && !picker.answered)) return null
  const labels = groupLabels(picker.rows)
  return (
    <PortaledAutocomplete className="mention-autocomplete formula-picker" caretIn={el} anchorOffset={picker.anchor} gap={gap}>
      <div role="listbox" id={assist.ids.listbox} aria-label="Formula suggestions">
        {(picker.at || picker.field) && picker.rows.length === 0 && (
          <EmptyState size="list" className="mention-autocomplete-empty">
            {emptyWords(picker)}
          </EmptyState>
        )}
        {picker.rows.map((row, i) => {
          const label = labels.get(i)
          const value = pickerRowValue(row, picker.previews.get(row.key), options)
          return (
            <Fragment key={row.key}>
              {label !== undefined && (
                <div className={`global-search-group-label ${label === NEAR_LABEL ? 'mention-near-label' : 'formula-picker-label'}`} role="presentation">
                  {label}
                </div>
              )}
              <PopupRow
                selected={i === picker.highlight}
                rowRef={(r) => {
                  itemRefs.current[i] = r
                }}
                optionId={assist.ids.option(row.key)}
                onPick={() => {
                  assist.assist()?.pick(i)
                }}
                onHover={() => {
                  assist.assist()?.hover(i)
                }}
              >
                <RowText row={row} value={value} />
              </PopupRow>
            </Fragment>
          )
        })}
      </div>
    </PortaledAutocomplete>
  )
}
