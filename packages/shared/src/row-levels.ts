// A row's text read level by level: the text itself, then the label of each
// link in it, and of each link in that. A level is a stretch of the one text,
// read as if it stood alone, and the levels wait their turn on a list, so no
// depth of them runs the engine's stack out, and each place of the text is
// read at one level only (#2023). What `linkPieces` and the other readers of
// `row-text.ts` are made of.

import { codeTitle } from './code-block.js'
import { withoutEscapes } from './formula/stored.js'
import { formulaBodyParts, formulaSpansIn, formulaWalks } from './link-spans.js'
import { ZWSP } from './org-code.js'
import { styledStretch, type StyledPiece } from './org-inline.js'
import { readWebLinkAt, webLinkBounds } from './org-web-link.js'
import { present } from './present'
import { LinkScan } from './text-scan.js'

/**
 * How long the copies of formula bodies made to take their escapes out may
 * be, all of them together, in lengths of the text they come from. Each copy
 * costs the body's length, and a body can hold a link whose label holds a
 * formula of its own, so bodies nested in bodies, copied each time, would cost
 * their depth times the text. Eight lengths hold every text a person writes,
 * since each copy is shorter than the text and few nest even twice.
 */
const COPY_LENGTHS = 8

/** A text being read, with what its levels look ahead to, each found once. */
export class Source {
  readonly scan: LinkScan
  private walks: ((end: number) => (from: number) => number) | null = null

  /** How much may still be copied, shared by the text and every copy made from it. */
  readonly copiable: { left: number }

  constructor(
    readonly text: string,
    copiable?: { left: number },
  ) {
    this.scan = new LinkScan(text)
    this.copiable = copiable ?? { left: COPY_LENGTHS * text.length }
  }

  /** The formulas of the stretch from `from` to `to`, `[start, end)` each, as `inlineFormulaSpans` finds them. */
  formulaSpans(from: number, to: number): Array<[number, number]> {
    const first = this.scan.next('{=', from)
    if (first < 0 || first >= to) return []
    this.walks ??= formulaWalks(this.text, this.scan)
    return formulaSpansIn(this.text, from, to, this.scan, this.walks)
  }
}

/** A stretch of a source's text that reads as a text of its own. */
export interface Level {
  source: Source
  from: number
  to: number
}

/** An id or a file link: its address ends at `addressEnd`, and its label lies from two past it to `labelEnd`. */
interface LabelledAtom {
  kind: 'id' | 'file'
  start: number
  end: number
  addressEnd: number
  labelEnd: number
}

/** What a level keeps whole, by its places in the source's text. */
export type LevelAtom = { kind: 'formula'; start: number; end: number } | { kind: 'web'; start: number; end: number } | LabelledAtom

/** A level as read: its atoms, and its pieces around them. */
export interface ReadLevel {
  atoms: LevelAtom[]
  pieces: StyledPiece[]
}

/** The id or file link that starts at `i` with a label of its own; null when none does, or its label never closes in the level. */
function labelledLinkAt({ source, to }: Level, i: number): LabelledAtom | null {
  const { text, scan } = source
  const isId = text.startsWith('[[id:', i)
  if (!isId && !text.startsWith('[[file:', i)) return null
  // Find end of the target — the first single `]` after the scheme.
  // Neither a UUID nor an assets path contains `]`, so this is unambiguous.
  const addressEnd = scan.bracket(i + (isId ? 5 : 7))
  if (addressEnd < 0 || addressEnd + 1 >= to || text[addressEnd + 1] !== '[') return null
  // Walk the label, counting nested links, so the closing `]]` taken is
  // the outer link's. Unbalanced, the text from `i` is plain text.
  const labelEnd = scan.labelClose(addressEnd + 2)
  if (labelEnd < 0 || labelEnd + 2 > to) return null
  return { kind: isId ? 'id' : 'file', start: i, end: labelEnd + 2, addressEnd, labelEnd }
}

/** What starts at `i` and is kept whole: a formula in a sentence, a web link, an id or file link; null when none does. */
function atomAt(level: Level, i: number, formulas: ReadonlyMap<number, number>): LevelAtom | null {
  const formulaEnd = formulas.get(i)
  if (formulaEnd !== undefined) return { kind: 'formula', start: i, end: formulaEnd }
  const { text, scan } = level.source
  if (text[i] !== '[' || text[i + 1] !== '[') return null
  const web = text.startsWith('[[http', i) ? webLinkBounds(text, i, scan) : null
  if (web !== null && web.end <= level.to) return { kind: 'web', start: i, end: web.end }
  return labelledLinkAt(level, i)
}

/** The level's atoms, in order. */
function atomsIn(level: Level, formulas: boolean): LevelAtom[] {
  const spans = new Map(formulas ? level.source.formulaSpans(level.from, level.to) : [])
  const atoms: LevelAtom[] = []
  for (let i = level.from; i < level.to; ) {
    const atom = atomAt(level, i, spans)
    if (atom !== null) atoms.push(atom)
    i = atom === null ? i + 1 : atom.end
  }
  return atoms
}

/** The level's atoms and the pieces around them; `formulas` off reads a `{=…}` as text (FX5 2.7). */
export function readLevel(level: Level, formulas: boolean): ReadLevel {
  const atoms = atomsIn(level, formulas)
  const places = atoms.map((atom, index) => ({ start: atom.start, end: atom.end, index }))
  return { atoms, pieces: styledStretch(level.source.text, places, level.from, level.to) }
}

/**
 * Text put together from parts, whose labels unescape as they close
 * (`unescapeOrgLabel`). The zero-width spaces are held apart, as runs by
 * their place in the rest, so that unescaping a label reads its runs and not
 * its whole text, which a label inside labels would read once a level.
 */
class Flattened {
  private readonly parts: string[] = []
  private length = 0
  private readonly runs: Array<{ at: number; count: number }> = []

  push(text: string): void {
    if (!text.includes(ZWSP)) {
      this.parts.push(text)
      this.length += text.length
      return
    }
    // Text and runs take turns, starting with text.
    text.split(/(\u200b+)/u).forEach((part, k) => {
      if (k % 2 === 1) this.runs.push({ at: this.length, count: part.length })
      else this.push(part)
    })
  }

  /** The place `unescape` starts from: what is pushed after it. */
  mark(): number {
    return this.runs.length
  }

  /** Each pair of zero-width spaces pushed since `mark` becomes one, and one alone goes. */
  unescape(mark: number): void {
    if (this.runs.length === mark) return
    // Runs with nothing between them are one run.
    const joined: Array<{ at: number; count: number }> = []
    for (const run of this.runs.splice(mark)) {
      const last = joined[joined.length - 1]
      if (last?.at === run.at) last.count += run.count
      else joined.push(run)
    }
    for (const { at, count } of joined) if (count > 1) this.runs.push({ at, count: Math.floor(count / 2) })
  }

  toString(): string {
    const text = this.parts.join('')
    let out = ''
    let from = 0
    for (const { at, count } of this.runs) {
      out += text.slice(from, at) + ZWSP.repeat(count)
      from = at
    }
    return out + text.slice(from)
  }
}

/** What is left to put out: text as it is, a level or a formula's body to read, and a label's unescaping around what it holds. */
type Reading = Level & { kind: 'level' | 'body' }
type Step = string | Reading | { kind: 'mark' } | { kind: 'unescape' }

/** A level as text (`flattenLabel`): one with a line break is a code block's and goes by its first line, any other by its pieces. */
function levelSteps({ source, from, to }: Level): Step[] {
  const newline = source.scan.newline(from)
  if (newline >= 0 && newline < to) return [codeTitle(source.text.slice(from, to))]
  const { atoms, pieces } = readLevel({ source, from, to }, true)
  const { text, scan } = source
  const steps: Step[] = []
  for (const piece of pieces) {
    if (piece.kind !== 'atom') {
      steps.push(piece.text)
      continue
    }
    const atom = present(atoms[piece.index])
    if (atom.kind === 'formula') steps.push('{=', { kind: 'body', source, from: atom.start + 2, to: atom.end - 1 }, '}')
    else if (atom.kind === 'web') {
      const web = present(readWebLinkAt(text, atom.start, scan))
      steps.push(web.label ?? web.href)
    } else steps.push({ kind: 'mark' }, { kind: 'level', source, from: atom.addressEnd + 2, to: atom.labelEnd }, { kind: 'unescape' })
  }
  return steps
}

/** A formula's body as text (`plainInlineFormula`): its escapes gone, and each link in it as `flattenLabel` gives it. */
function bodySteps(body: Level): Step[] {
  let { source, from, to } = body
  const escape = source.scan.next(ZWSP, from)
  if (escape >= 0 && escape < to && source.copiable.left >= to - from) {
    // Taking an escape out can make a link of what was none, so the body is read as the text it leaves.
    // Once `COPY_LENGTHS` is spent it is read where it lies: the escapes still go from its text, and make no link.
    source.copiable.left -= to - from
    source = new Source(withoutEscapes(source.text.slice(from, to)), source.copiable)
    from = 0
    to = source.text.length
  }
  return formulaBodyParts(source.text, from, to, source.scan).map((part) =>
    typeof part === 'string' ? part : { kind: 'level', source, from: part[0], to: part[1] },
  )
}

/** The level as plain text: a link by its label, a formula in a sentence as its text. */
export function flattenLevel(level: Level): string {
  const out = new Flattened()
  const marks: number[] = []
  // The next step is the last of the list, so each level's steps go on it back to front.
  const steps: Step[] = [{ kind: 'level', ...level }]
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if (typeof step === 'string') out.push(step)
    else if (step.kind === 'mark') marks.push(out.mark())
    else if (step.kind === 'unescape') out.unescape(present(marks.pop()))
    else {
      const next = step.kind === 'level' ? levelSteps(step) : bodySteps(step)
      for (let k = next.length - 1; k >= 0; k--) steps.push(present(next[k]))
    }
  }
  return out.toString()
}
