// A row's formula gestures (FX2, docs/plans/fx2-formula-rows.md 2.5;
// docs/plans/formula-typed-name.md): `=` typed at the end of a plain row,
// alone or after a name (`Rent=`), makes it a formula, the `=` kept as typed,
// and Backspace on that `=` a plain row again without it. Each lands at the key from the row its list
// brought (`formulaEdit`, `unformulaEdit`), and goes the main process's way
// when the rule can't make it. A formula's text is shown at the workspace's
// marks and kept in its stored form.
//
// A formula right under a property's definition is the property's own (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.5): Set by · Formula made it, and
// it stays a formula whatever its text. Backspace on its `=` alone rings
// and changes nothing, and its row emptied takes its `=` back when the
// caret leaves (`useRowPointer.tsx`; backlog #1555).

import { useEffect, useRef } from 'react'
import {
  formulaEdit,
  formulaOptionsOfNumbers,
  formulaShownText,
  formulaStoredText,
  FORMULA_KIND,
  unformulaEdit,
  type BlockWithPlacement,
  type KeyEdit,
  type Placement,
  now,
} from '@aleph/shared'
import { getCursorOffset, serializeEditorDOM, setCursorAt, setEditorContent } from '../lib/editor-dom.js'
import { useWorkspaceSetting } from '../lib/workspace-settings.js'
import { keptFormula, workspaceFormulaOptions } from '../lib/formula-text.js'
import { formulaFromTyped, MAKE_FORMULA, MAKE_PLAIN_TEXT, unmakeFormula } from '../services/formula-row.js'
import { editAtKey } from '../services/outline-edit.js'

interface FormulaRowInput {
  item: Omit<BlockWithPlacement, 'placement'> & { placement: Placement | null }
  /** The row's list is the window's (`atKeyRow`) and no live read stands in for its block: a gesture may land at the key. */
  atKey: boolean
  /** A plain row with no box, in the tree, that typing `=` may make a formula. */
  canBecome: boolean
  /** And a name typed before `=` too (#1511): a row of the tree, never a property's value. */
  canName: boolean
  /** The row sits right under a property's definition: a formula there keeps its kind. */
  keepsKind: boolean
  /** The bell, for a gesture that changes nothing. */
  ring: () => void
  divRef: React.RefObject<HTMLDivElement | null>
  /** Draws the row again once a main-process write has landed. */
  bump: () => void
}

export function useFormulaRow({ item, atKey, canBecome, canName, keepsKind, ring, divRef, bump }: FormulaRowInput) {
  const isFormula = (item.block.kind ?? null) === FORMULA_KIND
  useShownAtTheMarks(isFormula, divRef)
  const placement = item.placement
  const gesture = (label: string, rule: (row: BlockWithPlacement) => KeyEdit | null, mainWay: () => Promise<void>, caretBefore?: number) => {
    const made = atKey && placement !== null ? rule({ ...item, placement }) : null
    if (made !== null && editAtKey({ label, ...made, primaryBlockId: item.block.id, ...(caretBefore !== undefined ? { caretBefore } : {}) })) return
    void mainWay().then(bump)
  }
  return {
    isFormula,
    formulaTyped: canBecome
      ? {
          names: canName,
          make: (typed: string) => {
            gesture(
              MAKE_FORMULA,
              (row) => formulaEdit(row, typed, workspaceFormulaOptions(), now()),
              () => formulaFromTyped(item.block.id, typed, keptFormula(typed)),
            )
          },
        }
      : undefined,
    formula: isFormula
      ? {
          kept: keptFormula,
          onUnmake: (shown: string) => {
            if (keepsKind) {
              ring()
              return
            }
            const plain = shown.slice(0, -1)
            const el = divRef.current
            if (el) {
              setEditorContent(el, plain)
              setCursorAt(el, plain.length)
            }
            gesture(
              MAKE_PLAIN_TEXT,
              (row) => unformulaEdit(row, shown, workspaceFormulaOptions(), now()),
              () => unmakeFormula(item.block.id, { before: keptFormula(shown), after: plain }, shown.length),
              shown.length,
            )
          },
        }
      : undefined,
  }
}

/**
 * A formula's editor (its row's, its hoisted title's) follows a change of the
 * workspace's marks (Settings › Numbers): its text, read in the marks it was
 * shown in, is shown again in the new ones, its caret kept at its offset. The
 * index keeps one form, so nothing is written.
 */
export function useShownAtTheMarks(isFormula: boolean, divRef: React.RefObject<HTMLDivElement | null>): void {
  const numbers = useWorkspaceSetting('numbers')
  const shownIn = useRef(numbers)
  useEffect(() => {
    const before = shownIn.current
    shownIn.current = numbers
    const el = divRef.current
    if (!isFormula || el === null || before === numbers) return
    const dom = serializeEditorDOM(el)
    const next = formulaShownText(formulaStoredText(dom, formulaOptionsOfNumbers(before)), formulaOptionsOfNumbers(numbers))
    if (next === dom) return
    const focused = document.activeElement === el
    const offset = focused ? getCursorOffset(el) : 0
    setEditorContent(el, next)
    if (focused) setCursorAt(el, Math.min(offset, el.textContent.length))
  }, [isFormula, numbers, divRef])
}
