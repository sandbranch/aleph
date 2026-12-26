// The formula language (FX1, docs/plans/fx1-the-formula-language.md): what
// the rest of Aleph uses of it.

export { parseFormula, splitFormula, FORMULA_WORDS, LIST_WORDS as FORMULA_LIST_WORDS } from './parse.js'
export { typedFormula } from './typed.js'
export { ancestorReadsOf, graphReadsOf, titleReadProblem } from './tree.js'
export { evaluateFormula, evaluateText, oneValue } from './evaluate.js'
export { canonicalFormula, displayFormula, formulaOptionsFor, formulaOptionsOfNumbers, FILE_FORMULA_OPTIONS } from './canonical.js'
export { escapeFormulaMarkup, formulaShownText, formulaStoredText, withoutEscapes } from './stored.js'
export { bareInlineBody, escapeInlineFormulas, plainInlineFormula, shownInlineBody, storedInlineBody } from './inline.js'
export { INLINE_FORMULA_MEASURED, inlineFormulaSamples } from './inline-samples.js'
export { rowValue } from './row-value.js'
export { readNumber, formatNumber, approxAdd } from './numbers.js'
export { FORMULA_SIGNATURES } from './functions.js'
export { toText as formulaValueText, ERRORS as FORMULA_ERRORS, dayNumber as formulaDayNumber, fromDayNumber as formulaDateOfDayNumber } from './values.js'
export { compareHeld, heldOperand, holds as comparisonHolds, type HeldItem } from './values.js'
export {
  ancestorMissingWords,
  BUILT_TEXT_STAND_IN,
  errorDetail,
  formulaErrorWords,
  FORMULA_FUNCTION_WORDS,
  FORMULA_TITLE_THIS_WORDS,
  FORMULA_WORD_WORDS,
  titleSetByRead,
  type ErrorDetail,
} from './words.js'
export { formulaShown, groupedNumber, keptShownText, type FormulaShown } from './shown.js'
export { formulaRowShown, titleRowBuilds, type FormulaRowShown } from './row-shown.js'
export { formulaSlotAt } from './slot.js'
export { formulaFieldRefs, type FieldRef, type FieldRefOwner } from './field-refs.js'
export { cellKeyParts, fnv1a32, formulaCellKey, inlineCellKey, inlineKeyParts } from './cell-key.js'
export {
  BUILT_IN_FIELDS as FORMULA_BUILT_IN_FIELDS,
  isBuiltInField as isFormulaBuiltInField,
  isSourceKey as isFormulaSourceKey,
  sourceKey as formulaSourceKey,
  sourceOf as formulaSourceOf,
  valuesKey as formulaValuesKey,
  valuesKeyOf as formulaValuesKeyOf,
} from './sources.js'
export { signatureParts } from './signature-parts.js'
export { fieldCellKind, fitAs, wordCandidates } from './fit.js'
