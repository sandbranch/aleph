// The tooltip of a link to a formula (FX2, docs/plans/fx2-formula-rows.md 2.6;
// backlog #1493): "Value: 965", the value as the formula's row shows it. The
// app's tooltip (`TooltipLayer`) asks as it would show one, so no link reads
// anything as it mounts or as the pointer passes over it.

import { formulaOptionsOfNumbers, formulaRowShown, type KeptFormula } from '@aleph/shared'
import { readLinkFormula } from './formula-ipc.js'
import { formulaLook } from './formula-look.js'
import { workspaceSettings } from './workspace-settings.js'

/** A link to a node: what the tooltip asks about. */
export const ASKED_LINK = '.inline-link[data-link-id]'

/** What `link` says on hover; null where its node is no formula, or a formula with no value of its own. */
export async function formulaLinkTip(link: HTMLElement): Promise<string | null> {
  const id = link.dataset['linkId'] ?? ''
  if (id === '') return null
  const formula = await readLinkFormula(id).catch(() => {
    // why: a read that fails leaves the link with no tooltip; the next rest on it asks again.
    return null
  })
  if (formula === null || formulaLook(formula.content, formula.kept) !== 'value') return null
  const value = valueShown(formula.content, formula.kept)
  return value === '' ? null : `Value: ${value}`
}

/** A formula's value as its row shows it: `…` while pending, an error's token and words. */
function valueShown(content: string, kept: KeptFormula): string {
  if ('pending' in kept) return '…'
  const { shown } = formulaRowShown(content, kept.value, formulaOptionsOfNumbers(workspaceSettings().numbers))
  return shown.error === undefined ? shown.text : `${shown.error.code} ${shown.error.words}`
}
