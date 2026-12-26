// Which look a formula takes from its kept value (FX2,
// docs/plans/fx2-formula-rows.md 2.6), for its row, its page's title and the
// tooltip of a link to it.

import { titleRowBuilds, type KeptFormula } from '@aleph/shared'

/**
 * A property's own formula (`per-node`), and a tag's text formula that reads
 * its row alone (`builds`), have no value of their own; any other shows its
 * value, or its error and words, a text formula reading beyond its row among
 * them.
 */
export function formulaLook(content: string, kept: KeptFormula | undefined): 'per-node' | 'builds' | 'value' {
  if (kept === undefined || 'pending' in kept) return 'value'
  if (kept.value.kind === 'error' && kept.value.why === 'per-node') return 'per-node'
  return titleRowBuilds(content, kept.value) ? 'builds' : 'value'
}
