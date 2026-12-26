// The formulas' calls to the main process (FX2, docs/plans/fx2-formula-rows.md
// 2.4; FX3, docs/plans/fx3-picking-and-pointing.md 2.3; FX4,
// docs/plans/fx4-formulas-in-fields.md 2.5), beside the bridge's others in
// `ipc.ts`, through its one `invoke`.

import type {
  BlockWithPlacement,
  FormulaCandidate,
  FormulaCaret,
  FormulaFieldAnswer,
  FormulaItems,
  FormulaPointFit,
  FormulaPreview,
  FormulaSlotShape,
  KeptFormula,
  LinkedFormula,
  SentenceText,
} from '@aleph/shared'
import { invoke } from './ipc.js'

/** Each id's value as a link to it yields it: a formula's kept result or pending, any other node's own. */
export async function readFormulaValues(ids: string[]): Promise<Record<string, KeptFormula>> {
  return invoke<Record<string, KeptFormula>>('read_formula_values', { ids })
}

/** The formula a link to `id` names, with its value; null for any other node. */
export async function readLinkFormula(id: string): Promise<LinkedFormula | null> {
  return invoke<LinkedFormula | null>('read_link_formula', { id })
}

/** Items `from` to `from + count` of the list the formula `id` gives (FX6, D20): its nodes' ids or its plain values, with how many it holds; pending while it is worked out. */
export async function readFormulaItems(args: { id: string; from: number; count: number }): Promise<FormulaItems> {
  return invoke<FormulaItems>('read_formula_items', args)
}

/** Each of `ids` whose text holds a formula in its sentence: its text and its formulas' values (#1641). One left out holds none. */
export async function readSentences(ids: string[]): Promise<Record<string, SentenceText>> {
  return invoke<Record<string, SentenceText>>('read_sentences', { ids })
}

/** The nodes that fit `slot` for what is typed (`query`, empty for `@` alone), up to 20, with their values; never `self` or a formula reading it. `tags`: the tags alone, for a `#` (#1576). */
export async function formulaCandidates(args: { self: string; query: string; slot: FormulaSlotShape; tags?: boolean }): Promise<FormulaCandidate[]> {
  return invoke<FormulaCandidate[]>('formula_candidates', args)
}

/** How each of `ids` fits `slot`, by the picker's rule, with the property a node stands for in a property's own formula: an id that doesn't fit, `self` and a formula reading it are left out. Pointing asks it for the node under the pointer. */
export async function formulaFits(args: { self: string; slot: FormulaSlotShape; ids: string[] }): Promise<Record<string, FormulaPointFit>> {
  return invoke<Record<string, FormulaPointFit>>('formula_fits', args)
}

/** `body` worked out as if it were `self`'s formula, kept nowhere: a highlighted list's sum. `inline`: the body of a formula in `self`'s text, the result an open one shows (FX5 2.16). */
export async function formulaPreview(args: { self: string; body: string; inline?: boolean }): Promise<FormulaPreview> {
  return invoke<FormulaPreview>('formula_preview', args)
}

/** The properties a field's brackets offer for what is typed in them, up to 20 (FX4 2.15): THIS's and a single node's with their values; `own`, one node's own (#1576), and why a node above isn't there. */
export async function formulaFields(args: {
  self: string
  of: NonNullable<FormulaCaret['field']>['of']
  own: boolean
  query: string
}): Promise<FormulaFieldAnswer> {
  return invoke<FormulaFieldAnswer>('formula_fields', args)
}

/** The formula of a property set by one, written as `=` last under its definition; null when it has one. */
export async function createFieldFormula(defId: string): Promise<BlockWithPlacement | null> {
  return invoke<BlockWithPlacement | null>('create_field_formula', { defId })
}
