// What a plain row yields when a formula links it (FX2,
// docs/plans/fx2-formula-rows.md 2.3): the one rule, beside the evaluator,
// that the main process's world reads rows by. A formula, a node gone and a
// row whose whole text is one link are the world's to answer, since they
// need other rows; everything a row's own text says is here.

import { dayString, parseOrgDate } from '../date-value.js'
import { contentToPlainText } from '../row-text.js'
import type { FormulaValue } from '../types/formula.js'
import { readNumber } from './numbers.js'
import { bool, date, EMPTY, num, text } from './values.js'

/** Letters, digits, spaces and punctuation that opens no markup: its own plain text, as `row-value.test.ts` holds against `contentToPlainText`. */
const PLAIN = /^[\p{L}\p{N} .,:;%'"()\-\u00a0\u202f]*$/u

/**
 * The value of a row whose text is `content`, read by the workspace's
 * decimal mark: a date for a calendar day (`day`, its `YYYY-MM-DD`) or for
 * text that is one active stamp, a range by its start; a boolean for TRUE
 * or FALSE in any case; a number; empty for no text; otherwise its text as
 * shown, links as their labels and markup gone.
 */
export function rowValue(content: string, mark: '.' | ',', day?: string): FormulaValue {
  if (day !== undefined) return date(day)
  const stamp = parseOrgDate(content)
  if (stamp !== null) {
    const { start } = stamp.value
    return date(dayString(start), start.time === null ? undefined : start.time.h * 60 + start.time.min)
  }
  const plain = PLAIN.test(content) ? content : contentToPlainText(content)
  const trimmed = plain.trim()
  if (trimmed === '') return EMPTY
  const upper = trimmed.toUpperCase()
  if (upper === 'TRUE' || upper === 'FALSE') return bool(upper === 'TRUE')
  const n = readNumber(trimmed, mark)
  return n === null ? text(plain) : num(n)
}
