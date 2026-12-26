// Numbers in formulas and in rows (FX1, docs/plans/fx1-the-formula-language.md
// §4, §5). A row's number is read by the workspace's decimal mark, grouped
// or not; arithmetic and comparison follow LibreOffice's rules for doubles
// (`rtl::math`): two numbers this close are equal, a sum or a difference of
// two such numbers is 0, and a number is written with 15 significant digits.

/** LibreOffice's tolerance: two numbers whose difference is below this share of each are equal. */
const TOLERANCE = 1 / (16777216 * 16777216) // 2^-48

/** Whether two numbers are equal within LibreOffice's tolerance (`rtl::math::approxEqual`). */
export function approxEqual(a: number, b: number): boolean {
  if (a === b) return true
  if (a === 0 || b === 0) return false
  const d = Math.abs(a - b)
  if (!Number.isFinite(d)) return false
  return d < Math.abs(a) * TOLERANCE && d < Math.abs(b) * TOLERANCE
}

/** `a + b`, 0 when the two cancel within the tolerance (`rtl::math::approxAdd`). */
export function approxAdd(a: number, b: number): number {
  if (((a < 0 && b > 0) || (b < 0 && a > 0)) && approxEqual(a, -b)) return 0
  return a + b
}

/** `a - b`, 0 when the two are equal within the tolerance (`rtl::math::approxSub`). */
export function approxSub(a: number, b: number): number {
  if (((a < 0 && b < 0) || (a > 0 && b > 0)) && approxEqual(a, b)) return 0
  return a - b
}

/** Three-way comparison within the tolerance. */
export function compareNumbers(a: number, b: number): -1 | 0 | 1 {
  if (approxEqual(a, b)) return 0
  return a < b ? -1 : 1
}

/** A number as its 15 significant digits say it, so `ROUND(1.005;2)` rounds what the spreadsheets show. */
function decimalDigits(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n)
  return Number(n.toPrecision(15)).toString()
}

/** `n` rounded to `digits` places, half away from zero, as LibreOffice's `ROUND` rounds. */
export function roundHalfAway(n: number, digits: number): number {
  if (!Number.isFinite(n) || n === 0) return n
  const d = Math.trunc(digits)
  const shown = Number(decimalDigits(Math.abs(n)))
  const factor = 10 ** d
  const scaled = Number((shown * factor).toPrecision(15))
  const rounded = Math.floor(scaled + 0.5) / factor
  return Math.sign(n) * Number(rounded.toPrecision(15))
}

/** A number written as the spreadsheets write it: up to 15 significant digits, in the workspace's decimal mark. */
export function formatNumber(n: number, mark: '.' | ','): string {
  if (Object.is(n, -0)) n = 0
  const text = decimalDigits(n).replace('e', 'E')
  return mark === ',' ? text.replace('.', ',') : text
}

const SPACES = '[ \\u00A0\\u202F]'

/** The pattern of a number written in `mark`, made once for each mark: it carries no `g` flag, so `exec` keeps no state between calls. */
function numberPattern(mark: '.' | ','): RegExp {
  const other = mark === ',' ? '\\.' : ','
  const m = mark === ',' ? ',' : '\\.'
  return new RegExp(`^([+-]?)(\\d{1,3}(?:(${other}|${SPACES})\\d{3})(?:\\3\\d{3})*|\\d*)(?:${m}(\\d+))?$`, 'u')
}

const NUMBER_PATTERNS = { '.': numberPattern('.'), ',': numberPattern(',') }

/**
 * A row's text read as a number, by the workspace's decimal mark; null when
 * it isn't one. A sign, digits, the mark and digits. The digits before the
 * mark may be grouped in threes by the other mark or a space: with `,`,
 * `1.234,50` is 1234.5 and `12,40` is 12.4; with `.`, `1,5` is no number.
 */
export function readNumber(text: string, mark: '.' | ','): number | null {
  const t = text.replace(/^[ \u00a0\u202f]+|[ \u00a0\u202f]+$/gu, '')
  const match = NUMBER_PATTERNS[mark].exec(t)
  if (match === null) return null
  const [, sign, whole = '', , frac] = match
  if (whole === '' && frac === undefined) return null
  const digits = whole.replace(/[^0-9]/gu, '')
  const value = Number(`${String(sign)}${digits === '' ? '0' : digits}${frac === undefined ? '' : '.' + frac}`)
  return Number.isFinite(value) ? value : null
}
