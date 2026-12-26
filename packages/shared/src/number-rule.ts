// Which rows of a numbered list show a number (docs/plans/numbered-rows.md):
// one rule for the window, which draws the numbers, and for the export, which
// writes them.

import type { Block } from './types/block.js'
import { viewLayout } from './types/view.js'

/** How a list's rows are numbered. */
export interface NumberRule {
  /** Under a numbered row, they carry on from its number. */
  inherit: boolean
  /** The list's own view numbers it: from 1 where nothing is carried on. */
  own: boolean
  /** The list stands in a document: its headings alone, counted among headings. */
  headings: boolean
}

/**
 * The rule of the list under `block`, or null for a list that shows no
 * number: one laid out as tabs or cards, or a search's results read as a
 * document, each a paragraph. `document` is the document the list's rows
 * stand in, if any. A search node's results are numbered by its own view
 * alone, and start at 1: they stand nowhere under the rows above.
 */
export function numberRule(block: Pick<Block, 'kind' | 'view'> | null | undefined, document: { search: boolean } | null): NumberRule | null {
  const layout = viewLayout(block?.view)
  if (layout === 'tabs' || layout === 'cards' || document?.search === true) return null
  return { inherit: block?.kind !== 'search', own: block?.view?.numbered === true, headings: document !== null }
}
