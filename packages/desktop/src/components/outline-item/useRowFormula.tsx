// A formula row's look in its content cell (FX2, docs/plans/fx2-formula-rows.md
// 2.6): at rest its name and value (`FormulaRest`) stand where the text would,
// the editable kept in the cell, out of sight and focusable, so a click, an
// arrow or a focus asked for lands in the one editor (rule §10); while the
// caret is in it, the formula with its faint result after it, and each link's
// value faint after the link; and while editing, the formula picker and the
// signature (FX3), which read the editor's store and never draw the row again.
// Any other row draws the popups of a formula in its sentence (FX5).

import { useEffect, type ReactNode, type RefObject } from 'react'
import type { BuiltTextPreview, KeptFormula, RowFacts } from '@aleph/shared'
import { FormulaRest, FormulaResult } from '../FormulaRest.js'
import { FormulaAssistPopups } from '../FormulaPicker.js'
import { useBuiltTextPreview } from '../../hooks/useBuiltTextPreview.js'
import type { FormulaAssistHandle } from '../../hooks/useFormulaAssist.js'
import { useFormulaValue } from '../../hooks/useFormulaValue.js'
import { linkValues } from '../../lib/formula-link-values.js'
import { formulaLook } from '../../lib/formula-look.js'
import { setCursorAtEnd } from '../../lib/editor-dom.js'

interface RowFormulaInput {
  /** The row's block with what its list brought; a page's title has no list, and brings no facts. */
  item: { block: { id: string }; facts?: RowFacts | undefined }
  isFormula: boolean
  /** The caret is in the row's editor. */
  editing: boolean
  readOnly: boolean
  /** The row's text as the index keeps it. */
  content: string
  divRef: RefObject<HTMLDivElement | null>
  /** The editor's picker and signature, null where the formula can't be edited; for a sentence, those of the formulas in it. */
  assist: FormulaAssistHandle | null
}

export function useRowFormula({ item, isFormula, editing, readOnly, content, divRef, assist }: RowFormulaInput) {
  const kept = useFormulaValue(isFormula ? item.block.id : null, item.facts?.formula)
  const look = isFormula ? formulaLook(content, kept) : 'value'
  const preview = useBuiltTextPreview(look === 'builds' && editing ? item.block.id : null, content)
  useLinkValues(divRef, isFormula && editing)
  const popups = assist === null ? null : <FormulaAssistPopups assist={assist} />
  // A row whose sentence holds a formula: the popups of the one open in it (FX5 2.24).
  if (!isFormula) return { cell: popups, rest: false }
  // A property's formula works out a value for each node, and has none of
  // its own (`per-node`): it shows its text at rest, and no result while
  // edited (FX4, docs/plans/fx4-formulas-in-fields.md 2.15). A tag's text
  // formula builds each row's text and has none either (backlog #31, D1): it
  // shows its text at rest, and while edited what it builds for one of the
  // tag's rows (#1748).
  if (look !== 'value') return { cell: editing ? <QuietResult look={look} content={content} preview={preview} popups={popups} /> : null, rest: false }
  const rest = !editing
  const enter = () => {
    focusAtEnd(divRef)
  }
  return {
    cell: rest ? (
      <FormulaRest content={content} kept={kept} onPress={readOnly ? undefined : enter} />
    ) : (
      <>
        <FormulaResult content={content} kept={kept} />
        {popups}
      </>
    ),
    rest,
  }
}

/** While a formula with no value of its own is edited: a tag's text formula's faint result, what it builds; a property's, none. Then the popups. */
function QuietResult({
  look,
  content,
  preview,
  popups,
}: {
  look: 'per-node' | 'builds'
  content: string
  preview: BuiltTextPreview | null | undefined
  popups: ReactNode
}) {
  return (
    <>
      {look === 'builds' && <FormulaResult content={content} kept={keptOfPreview(preview)} />}
      {popups}
    </>
  )
}

/** A press on a formula at rest: the caret at the end of its formula, in the row's one editor. */
function focusAtEnd(divRef: RefObject<HTMLDivElement | null>): void {
  const el = divRef.current
  if (el === null) return
  el.focus({ preventScroll: true })
  setCursorAtEnd(el)
}

/** What a tag's text formula builds, as the faint result after it draws a kept value: `…` until it comes. */
function keptOfPreview(preview: BuiltTextPreview | null | undefined): KeptFormula | undefined {
  if (preview === undefined || preview === null) return undefined
  if ('text' in preview) return { value: { kind: 'text', value: preview.text } }
  return { value: { kind: 'error', code: preview.error, why: preview.why, ...(preview.read === undefined ? {} : { read: preview.read }) } }
}

/** While the caret is in a formula, each link's value faint after it (`lib/formula-link-values.ts`): read as the caret arrives, and again as the typing pauses. */
function useLinkValues(divRef: RefObject<HTMLDivElement | null>, on: boolean): void {
  useEffect(() => {
    const el = divRef.current
    if (!on || el === null) return
    const links = linkValues(el)
    el.addEventListener('input', links.typed)
    return () => {
      el.removeEventListener('input', links.typed)
      links.stop()
    }
  }, [divRef, on])
}
