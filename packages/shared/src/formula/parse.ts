// A formula row's text, parsed (FX1, docs/plans/fx1-the-formula-language.md §3).
//
// The text is `Name =body`, or `=body` with no name: the first `=` outside a
// link starts the formula, as a cell's does, so `Over =[[a]]>[[b]]` names a
// test and `=[[a]]=[[b]]` compares. Precedence, lowest first, as LibreOffice
// parses it: comparison; `&`; `+ -`; `* /`; `^`; `%` after a value; `- +`
// before one (so `-2^2` is 4). Every operator groups to the left.
//
// `LET(name; value; …; calculation)` is syntax (FX6,
// docs/plans/fx6-nodes-and-lists.md D8): the parser knows each name from the
// pair after its own on, so `r[Hours]` reads a property of what `r` names
// while a word no LET binds keeps its error before a `[` (#1563).

import { linkSpans } from '../link-spans.js'
import { ZWSP_RE } from '../org-code.js'
import type {
  FormulaBinaryOp,
  FormulaNode,
  FormulaOptions,
  FormulaOwnerNode,
  FormulaSignature,
  FormulaWord,
  FormulaWordNode,
  ParsedFormula,
} from '../types/formula.js'
import { argumentAt, FORMULA_SIGNATURE_OF } from './functions.js'
import { FormulaSyntaxError, lexFormula, readFormulaLink, type Token } from './lex.js'
import { present } from '../present'

const BINARY: Readonly<Record<string, number>> = {
  '=': 10,
  '<>': 10,
  '<': 10,
  '>': 10,
  '<=': 10,
  '>=': 10,
  '&': 20,
  '+': 30,
  '-': 30,
  '*': 40,
  '/': 40,
  '^': 50,
}
const PERCENT = 60
const PREFIX = 70

export const FORMULA_WORDS: ReadonlySet<FormulaWord> = new Set(['THIS', 'CHILDREN', 'ABOVE', 'PARENT', 'SIBLINGS', 'ANCESTORS'])

/** The words that name a list (FX6, D9): a property after one is read across it, and none is one node's own. */
export const LIST_WORDS: ReadonlySet<FormulaWord> = new Set(['CHILDREN', 'ABOVE', 'SIBLINGS', 'ANCESTORS'])

/** The call that names a node above THIS (#1576): parsed as a reference, so a field's brackets may follow it. */
export const ANCESTOR = 'ANCESTOR'

/** The call that names values (FX6, D8): parsed to its own node, its names known from then on. */
export const LET = 'LET'

/** A name LET may bind: letters, digits and `_`, a letter first. */
const LET_NAME = /^\p{L}[\p{L}\p{N}_]*$/u

/** Whether a word, in capitals, is one the language reads: a function, ANCESTOR, LET, a positional word or a boolean. It is written in capitals, and LET binds no such name. */
export function isReservedWord(upper: string): boolean {
  return FORMULA_SIGNATURE_OF.has(upper) || FORMULA_WORDS.has(upper as FormulaWord) || upper === 'TRUE' || upper === 'FALSE'
}

/** Whether LET may bind `name`. */
export function isLetName(name: string): boolean {
  return LET_NAME.test(name) && !isReservedWord(name.toUpperCase())
}

/** Where the formula starts in a row's text: its name and the offset after its `=`; null when the text holds none. */
export function splitFormula(text: string): { readonly name: string | null; readonly bodyFrom: number } | null {
  const spans = linkSpans(text)
  let s = 0
  for (let i = 0; i < text.length; i++) {
    while (s < spans.length && present(spans[s])[1] <= i) s++
    const span = spans[s]
    if (span !== undefined && span[0] <= i && i < span[1]) {
      i = span[1] - 1
      continue
    }
    if (text[i] === '=') {
      // The stored form's escapes (`stored.ts`) are no part of a name.
      const name = text.slice(0, i).replace(ZWSP_RE, '').trim()
      return { name: name === '' ? null : name, bodyFrom: i + 1 }
    }
  }
  return null
}

/** The ids of the block links in `text` from `from`, once each, in order; read even when the formula doesn't parse. */
function linksIn(text: string, from: number): string[] {
  const ids: string[] = []
  let i = text.indexOf('[[', from)
  while (i >= 0) {
    const read = readFormulaLink(text, i)
    if (read === null) {
      i = text.indexOf('[[', i + 1)
      continue
    }
    if (read.link !== null && !ids.includes(read.link.id)) ids.push(read.link.id)
    i = text.indexOf('[[', read.end)
  }
  return ids
}

class Parser {
  private pos = 0
  /** The names the LETs around this place bind, in capitals, the innermost last. */
  private readonly bound: string[] = []

  constructor(private readonly tokens: readonly Token[]) {}

  peek(): Token {
    return present(this.tokens[this.pos])
  }

  private next(): Token {
    const token = present(this.tokens[this.pos])
    if (token.t !== 'end') this.pos++
    return token
  }

  expr(min: number): FormulaNode {
    let left = this.prefix()
    for (;;) {
      const token = this.peek()
      if (token.t !== 'op') break
      if (token.op === '%') {
        if (PERCENT < min) break
        this.next()
        left = { kind: 'percent', arg: left, from: left.from, to: token.to }
        continue
      }
      const power = BINARY[token.op]
      if (power === undefined || power < min) break
      this.next()
      const right = this.expr(power + 1)
      left = { kind: 'binary', op: token.op as FormulaBinaryOp, left, right, from: left.from, to: right.to }
    }
    return left
  }

  /** `[@[link]]` or `[@Name]` after its opening: the field of this row that the link or the name names, `THIS[@…]` written short. */
  private thisField(from: number): FormulaNode {
    const of: FormulaWordNode = { kind: 'word', word: 'THIS', from, to: from }
    return this.fieldIn(of, from, true)
  }

  /** A field's brackets after their opening: a link, or a name typed with no link (FX4), then `]`; `own` after `[@`. */
  private fieldIn(of: FormulaOwnerNode, from: number, own: boolean): FormulaNode {
    const inner = this.next()
    if (inner.t !== 'link' && (inner.t !== 'field-name' || inner.name === '')) throw new FormulaSyntaxError(inner.from)
    const close = this.next()
    if (close.t !== ']') throw new FormulaSyntaxError(close.from)
    const mark = own ? { own: true as const } : {}
    if (inner.t === 'field-name') return { kind: 'field-name', of, name: inner.name, from, to: close.to, ...mark }
    return { kind: 'field', of, field: inner.link, from, to: close.to, ...mark }
  }

  private prefix(): FormulaNode {
    const token = this.next()
    const { from, to } = token
    switch (token.t) {
      case 'op': {
        if (token.op !== '-' && token.op !== '+') throw new FormulaSyntaxError(from)
        const arg = this.expr(PREFIX)
        return { kind: 'unary', op: token.op, arg, from, to: arg.to }
      }
      case 'num':
        return { kind: 'number', value: token.value, from, to }
      case 'str':
        return { kind: 'text', value: token.value, from, to }
      case 'link':
        return this.fieldAfter({ kind: 'link', link: token.link, from, to })
      case 'other-link':
        return { kind: 'other-link', from, to }
      case '[@':
        return this.thisField(from)
      case 'ident':
        return this.peek().t === '(' ? this.call(token.name, from) : this.word(token.name, from, to)
      case '(': {
        const inner = this.expr(0)
        const close = this.next()
        if (close.t !== ')') throw new FormulaSyntaxError(close.from)
        return inner
      }
      default:
        throw new FormulaSyntaxError(from)
    }
  }

  /** A word no `(` follows: TRUE or FALSE, a positional word, a name LET binds (FX6, D8), or a name nothing knows. */
  private word(name: string, from: number, to: number): FormulaNode {
    const upper = name.toUpperCase()
    if (upper === 'TRUE' || upper === 'FALSE') return { kind: 'boolean', value: upper === 'TRUE', from, to }
    if (FORMULA_WORDS.has(upper as FormulaWord)) return this.fieldAfter({ kind: 'word', word: upper as FormulaWord, from, to })
    if (this.bound.includes(upper)) return this.fieldAfter({ kind: 'local', name, from, to })
    // `invoice[Total]` with `invoice` typed: a list is a link, so the word names none (backlog #1563).
    if (this.peek().t === '[') throw new FormulaSyntaxError(this.peek().from, name)
    return { kind: 'name', name, from, to }
  }

  /** `of[field link]` or `of[Name]`, when a `[` follows; `of[@…]`, one node's own, after an owner that may name one node (#1576): any but a word that names a list. */
  private fieldAfter(of: FormulaOwnerNode): FormulaNode {
    const open = this.peek().t
    const one = of.kind !== 'word' || !LIST_WORDS.has(of.word)
    if (open !== '[' && (open !== '[@' || !one)) return of
    this.next()
    return this.fieldIn(of, of.from, open === '[@')
  }

  /** A call after its name: ANCESTOR a reference, LET its own node, any other a call, which a field's brackets may follow (FX6, D7). */
  private call(name: string, from: number): FormulaNode {
    this.next() // (
    const upper = name.toUpperCase()
    if (upper === LET) return this.let(from)
    const { args, to } = this.args(FORMULA_SIGNATURE_OF.get(upper))
    return this.fieldAfter(upper === ANCESTOR ? { kind: 'ancestor', args, from, to } : { kind: 'call', name, args, from, to })
  }

  /** `LET(name; value; …; calculation)` after its `(`: one pair at least, each name read by what follows its pair, and by nothing after the `)`. */
  private let(from: number): FormulaNode {
    const names: string[] = []
    const values: FormulaNode[] = []
    const outer = this.bound.length
    try {
      for (let name = this.letName(names); name !== null; name = this.letName(names)) {
        values.push(this.expr(0))
        const after = this.next()
        if (after.t !== 'sep') throw new FormulaSyntaxError(after.from)
        names.push(name)
        this.bound.push(name.toUpperCase())
      }
      if (names.length === 0) throw new FormulaSyntaxError(this.peek().from)
      const body = this.expr(0)
      const close = this.next()
      if (close.t !== ')') throw new FormulaSyntaxError(close.from)
      return { kind: 'let', names, values, body, from, to: close.to }
    } finally {
      this.bound.length = outer
    }
  }

  /**
   * The name a pair of LET starts with, read with its separator; null where
   * the calculation starts, which is anything but a word followed by a
   * separator. A name is letters, digits and `_`, a letter first, no word the
   * language reads, and bound once in its LET: any other stops the parse.
   */
  private letName(taken: readonly string[]): string | null {
    const token = this.peek()
    if (token.t !== 'ident' || this.tokens[this.pos + 1]?.t !== 'sep') return null
    const upper = token.name.toUpperCase()
    const free = isLetName(token.name) && !taken.some((name) => name.toUpperCase() === upper)
    if (!free) throw new FormulaSyntaxError(token.from)
    this.pos += 2
    return token.name
  }

  /**
   * A property named alone, `[link]`, where the function `f` takes one as
   * argument `i` (FX6, D11: `REFS(x; [Attendees])`); a name typed there with
   * no link names no property, as `[@Name]` does. Null anywhere else, where a
   * bare `[` stays the error it is.
   */
  private fieldRef(f: FormulaSignature | undefined, i: number): FormulaNode | null {
    const open = this.peek()
    if (open.t !== '[' || f?.args[argumentAt(f, i)]?.slot !== 'field') return null
    this.next()
    const named = this.fieldIn({ kind: 'word', word: 'THIS', from: open.from, to: open.from }, open.from, false)
    return named.kind === 'field' ? { kind: 'field-ref', field: named.field, from: named.from, to: named.to } : named
  }

  /** A call's arguments after its `(`, and where its `)` ends; `f`, the function called, when the name is one's. */
  private args(f: FormulaSignature | undefined): { args: FormulaNode[]; to: number } {
    const args: FormulaNode[] = []
    if (this.peek().t === ')') return { args, to: this.next().to }
    for (;;) {
      const at = this.peek()
      args.push(at.t === 'sep' || at.t === ')' ? { kind: 'missing', from: at.from, to: at.from } : (this.fieldRef(f, args.length) ?? this.expr(0)))
      const after = this.next()
      if (after.t === ')') return { args, to: after.to }
      if (after.t !== 'sep') throw new FormulaSyntaxError(after.from)
    }
  }
}

/** A formula row's text parsed; null when it holds no `=`. */
export function parseFormula(text: string, options: FormulaOptions): ParsedFormula | null {
  const split = splitFormula(text)
  if (split === null) return null
  const links = linksIn(text, split.bodyFrom)
  const base = { name: split.name, bodyFrom: split.bodyFrom, links }
  try {
    const tokens = lexFormula(text, split.bodyFrom, options)
    const parser = new Parser(tokens)
    if (parser.peek().t === 'end') return { ...base, body: null, error: { at: text.length } }
    const body = parser.expr(0)
    const rest = parser.peek()
    if (rest.t !== 'end') return { ...base, body: null, error: { at: rest.from } }
    return { ...base, body, error: null }
  } catch (e) {
    if (e instanceof FormulaSyntaxError) return { ...base, body: null, error: e.unlinked === undefined ? { at: e.at } : { at: e.at, unlinked: e.unlinked } }
    throw e
  }
}
