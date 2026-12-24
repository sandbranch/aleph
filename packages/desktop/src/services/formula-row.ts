// Making and unmaking a formula row the main process's way (FX2,
// docs/plans/fx2-formula-rows.md 2.5; docs/plans/formula-typed-name.md), where the window's rule can't make it
// at the key: the row's kind and its text change as one write, one undo step,
// which replays as the same write backwards.

import { FORMULA_KIND, textOpLabels, type BlockKind, now } from '@aleph/shared'
import { historyStore } from './history/index.js'
import { rawLocalDataService } from './local-data-service.js'

/** The undo steps' names, in words (docs/plans/fx2-formula-rows.md 2.7), at the key and the main process's way alike. */
export const MAKE_FORMULA = 'Make formula'
export const MAKE_PLAIN_TEXT = 'Make plain text'

/** The row's kind and its text written together, and the step that writes them back. */
async function kindWithText(
  label: string,
  blockId: string,
  text: { before: string; after: string },
  kind: { before: BlockKind | null; after: BlockKind | null },
  caretBefore?: number,
): Promise<void> {
  const answer = await rawLocalDataService.applyOutlineEdit({
    ops: [{ kind: 'text', blockId, content: text.after, before: text.before, at: now(), rowKind: kind }],
  })
  // What the write's labels changed, in its answer, which its undo puts back (backlog #1730, #1837).
  historyStore.recordStep(
    label,
    [
      {
        kind: 'updateBlock',
        blockId,
        before: text.before,
        after: text.after,
        beforeKind: kind.before,
        afterKind: kind.after,
        labels: textOpLabels(answer.receipts[0]),
      },
    ],
    blockId,
    caretBefore,
  )
}

/** `=` typed at the end of a plain row, alone or after a name: a formula, its text as typed and as stored. Its undo leaves the row plain, holding the text as typed with its `=`. */
export async function formulaFromTyped(blockId: string, typed: string, stored: string): Promise<void> {
  await kindWithText(MAKE_FORMULA, blockId, { before: typed, after: stored }, { before: null, after: FORMULA_KIND })
}

/** Backspace on the `=` that made a formula, alone or after its name: a plain row again, without the `=`. Its undo puts the caret back after the `=`. */
export async function unmakeFormula(blockId: string, text: { before: string; after: string }, caretBefore: number): Promise<void> {
  await kindWithText(MAKE_PLAIN_TEXT, blockId, text, { before: FORMULA_KIND, after: null }, caretBefore)
}
