// A formula evaluated (FX1, docs/plans/fx1-the-formula-language.md §4).
//
// Every argument is evaluated in its slot: one value, a list, or either.
// A link yields its node's value where a value is taken and its rows where
// a list is; where either is, a node that is plain text stands for its rows
// (`SUM([[Expenses]])`) and any other for its value (`SUM([[Rent]])`).
// Every list leaves the formula's own node out, so a formula never sums
// itself. Each evaluation says what it read, for FX2 to run it again when a
// write changes any of it.
//
// A list is a value too (FX6, docs/plans/fx6-nodes-and-lists.md D1 to D5):
// an operator or a function given one where it takes one value runs once per
// item and gives a list of plain values (`spread`, D4), and a formula whose
// body is a list has that list as its result. A function that gives a list
// (`list-functions.ts`) runs once. A name LET binds stands for its value's
// node: it is worked out where the name is read, in the way it is asked
// there, once for each way (D8), so a name bound to a link reads as the link.
//
// A link to a formula whose result is a list is that list wherever it stands
// (D15): where one value is taken, where a list is, and before a property's
// brackets, which then read across its items. The world gives the items
// (`FormulaWorld.items`), since a result keeps its summary alone. `[@` after
// the link still reads the formula's node's own property, and a link where a
// node is taken still names the node.
//
// SIBLINGS, ANCESTORS and the lists read from the graph (REFS, LINKS, PLACES,
// DESCENDANTS: D9, D13, D14) are lists of nodes like any other, read through
// the world by a node's id or a source's key. Each leaves THIS out whatever
// THIS is (`others`).
//
// A built-in column (D16: `@day`, which DAYOF reads) is read as a property
// is, through the world's `field` and `across`, by its reserved id: one
// node's own, or across a list of nodes (`FormulaCall.fieldOf`).
//
// For a tag's text formula (backlog #31, docs/plans/built-text.md D2, D3):
// one node's own property holding several values is the list of them where a
// list or either is taken (its first where one value is), and THIS there is
// the row's typed text when the world has it (`FormulaWorld.typedText`).

import type {
  ComparisonOp,
  FormulaAncestorNode,
  FormulaBinaryOp,
  FormulaLinkNode,
  FormulaList,
  FormulaNode,
  FormulaOptions,
  FormulaReads,
  FormulaResult,
  FormulaRow,
  FormulaValue,
  FormulaWord,
  FormulaWordNode,
  FormulaWorld,
  ParsedFormula,
} from '../types/formula.js'
import type { Arg, FormulaCall, List, Scalar } from './call.js'
import { toNumber } from './coerce.js'
import { arity, FORMULA_FUNCTIONS } from './functions.js'
import { approxAdd, approxSub } from './numbers.js'
import { LIST_WORDS, parseFormula } from './parse.js'
import { isBuiltInField, sourceKey, valuesKey } from './sources.js'
import { asFormulaList, columnList, fromFormulaList, lengthOf, listOf, listSummary, maskList, PerItem, perItem, pick, scalar } from './spread.js'
import { bool, compareValues, dayNumber, EMPTY, ERRORS, fromDayNumber, holds, num, text, toText, turnedRound, type ErrorValue } from './values.js'

type FieldNode = Extract<FormulaNode, { kind: 'field' }>
/** A property read: the property's id, a built-in column's among them (D16), and whether it reads one node's own (`[@`). */
interface FieldRead {
  readonly id: string
  readonly own: boolean
}
type LetNode = Extract<FormulaNode, { kind: 'let' }>
/** A reference: a link, a positional word or ANCESTOR(…). One that names one node is a link, THIS, PARENT or ANCESTOR(…) (#1576); CHILDREN, ABOVE, SIBLINGS and ANCESTORS name a list. */
type OneNode = FormulaLinkNode | FormulaWordNode | FormulaAncestorNode
type BinaryNode = Extract<FormulaNode, { kind: 'binary' }>
const MISSING: FormulaNode = { kind: 'missing', from: 0, to: 0 }

/** The three ways a function asks for an argument, as `FormulaCall` names them: where one value is taken, a list, or either. */
const ASKS = ['spread', 'list', 'either'] as const
/** One of the three ways, by its place in `ASKS`. */
type Ask = 0 | 1 | 2

/**
 * A name LET binds (D8): its value's node, the names in scope where the pair
 * was written (`up`, the innermost first), and what the value gave by each
 * way it was asked.
 */
interface Binding {
  readonly name: string
  readonly node: FormulaNode
  readonly up: Binding | null
  readonly asked: Array<Arg | undefined>
}

/** An argument where one value has to stand: a list there is `#VALUE!` (D5). */
function oneOnly(arg: Arg): Scalar {
  return arg.kind === 'scalar' ? arg : scalar(ERRORS.listAsValue)
}

/** A list of nodes read at once, as a column: the world that gives it names its rows by no id. */
const NO_ID = (): null => null

/** How many list results were worked out: each takes the next number as its `rev`, so two are never the same (D20, D21). */
let listResults = 0

class Evaluation {
  readonly values = new Set<string>()
  readonly rows = new Set<string>()
  above = false
  readonly fieldsAcross = new Set<string>()
  clock = false
  /** The names in scope where the evaluation stands, the innermost first. */
  private scope: Binding | null = null

  constructor(
    private readonly world: FormulaWorld,
    private readonly options: FormulaOptions,
  ) {}

  /** A node where one value has to stand: a list there is `#VALUE!` (D5). */
  private value(node: FormulaNode): Scalar {
    return oneOnly(this.spread(node))
  }

  /**
   * A node where one value is taken (D4): one value, or a list, which the
   * operator or the function taking it runs over item by item. CHILDREN,
   * ABOVE and a property across them are lists here; a link, PARENT and
   * ANCESTOR(…) yield their node's value, as before.
   */
  spread(node: FormulaNode): Arg {
    switch (node.kind) {
      case 'number':
        return scalar(num(node.value))
      case 'text':
        return scalar(text(node.value))
      case 'boolean':
        return scalar(bool(node.value))
      case 'missing':
        return scalar(EMPTY)
      case 'name':
        return scalar(ERRORS.name)
      case 'other-link':
        return scalar(ERRORS.notBlock)
      case 'link':
        return this.linked(node.link.id)
      case 'word':
        if (node.word === 'PARENT') return this.viaNode(node, (id) => this.linked(id))
        return this.list(node)
      case 'ancestor':
        return this.viaNode(node, (id) => this.linked(id))
      case 'field':
        return this.field(node.of, readOf(node), 0)
      case 'field-name':
        return scalar(ERRORS.unknownField)
      case 'field-ref':
        // A property's name is no value: only a function that takes one reads it (`FormulaCall.fieldRef`).
        return scalar(ERRORS.wrongType)
      case 'call':
        return this.call(node.name, node.args)
      case 'let':
        return this.let(node, 0)
      case 'local':
        return this.local(node.name, 0)
      case 'unary':
        return perItem([this.spread(node.arg)], (a) => this.signed(node.op, a))
      case 'percent':
        return perItem([this.spread(node.arg)], (a) => this.percent(a))
      case 'binary':
        return this.binary(node)
    }
  }

  private signed(op: '-' | '+', a: Scalar): Scalar {
    if (op === '+' || a.v.kind === 'error') return a
    if (a.v.kind === 'date') return scalar(ERRORS.wrongType)
    const n = this.number(a)
    return scalar(typeof n === 'number' ? num(-n) : n)
  }

  private percent(a: Scalar): Scalar {
    if (a.v.kind === 'date') return scalar(ERRORS.wrongType)
    const n = this.number(a)
    return scalar(typeof n === 'number' ? num(n / 100) : n)
  }

  /** A node where a list is taken: a node's rows (a link, PARENT, ANCESTOR), a word that names a list, a field across them; any other a value. */
  list(node: FormulaNode): Arg {
    if (isOneNode(node) && !isThis(node)) return this.viaNode(node, (id) => this.listFormula(id) ?? this.rowsList(id, null))
    if (node.kind === 'word') return node.word === 'THIS' ? this.typed() : this.wordList(node.word, null)
    return this.named(node, 1) ?? this.spread(node)
  }

  /**
   * THIS where a value or a list is taken: the row's typed text, as text,
   * in the world that builds a row's text from a tag's formula (backlog #31,
   * D2); `#REF!` in every other world, a formula reading its own value.
   */
  private typed(): Scalar {
    const typed = this.world.typedText
    return scalar(typed === undefined ? ERRORS.cycle : text(typed))
  }

  /**
   * The list a word names: THIS's rows (CHILDREN), the rows above it (ABOVE),
   * the rows of its parent at its first place with THIS left out (SIBLINGS),
   * every node above it, nearest first (ANCESTORS; D9). Each row's `field`,
   * or with null its own value.
   */
  private wordList(word: FormulaWord, field: string | null): Arg {
    if (word === 'CHILDREN') return this.rowsList(this.world.self, field)
    if (word === 'ANCESTORS') return this.rowsList(sourceKey({ kind: 'ancestors', of: this.world.self }), field)
    if (word !== 'SIBLINGS') return this.rowsList(null, field)
    const parent = this.ancestor({ levels: 1 }) ?? ERRORS.noAncestor
    return typeof parent === 'string' ? this.others(parent, field) : scalar(parent)
  }

  /**
   * `source`'s rows with THIS left out whatever it is (D9, D14). A world read
   * a row at a time names its rows, so THIS is left out as in every list;
   * one read at once says where THIS stands among them (`selfRows`), and the
   * list is the rows beside those: picks of the list, as FILTER's are.
   */
  private others(source: string, field: string | null): Arg {
    const all = this.rowsList(source, field)
    const own = all.kind === 'list' && this.world.across !== undefined ? (this.world.selfRows?.(source) ?? []) : []
    if (all.kind !== 'list' || own.length === 0) return all
    const kept: number[] = []
    for (let i = 0; i < lengthOf(all); i++) if (!own.includes(i)) kept.push(i)
    return pick(all, kept)
  }

  /** A property read, LET or a name it binds, each in the way it is asked; null for any other node. */
  private named(node: FormulaNode, ask: Ask): Arg | null {
    if (node.kind === 'field') return this.field(node.of, readOf(node), ask)
    if (node.kind === 'let') return this.let(node, ask)
    return node.kind === 'local' ? this.local(node.name, ask) : null
  }

  /** LET's calculation, asked as the LET is, with each name bound to its value's node and reading the names before it. */
  private let(node: LetNode, ask: Ask): Arg {
    let scope = this.scope
    node.names.forEach((name, i) => {
      scope = { name: name.toUpperCase(), node: node.values[i] ?? MISSING, up: scope, asked: [] }
    })
    return this.within(scope, () => this[ASKS[ask]](node.body))
  }

  /** A name LET binds, read in the way it is asked: its value worked out among the names its pair could read, once for each way. */
  private local(name: string, ask: Ask): Arg {
    const bound = this.bound(name)
    if (bound === null) return scalar(ERRORS.name)
    return (bound.asked[ask] ??= this.within(bound.up, () => this[ASKS[ask]](bound.node)))
  }

  private bound(name: string): Binding | null {
    const upper = name.toUpperCase()
    let at = this.scope
    while (at !== null && at.name !== upper) at = at.up
    return at
  }

  /** `run` with `scope` as the names in scope, and the names that were in scope after it. */
  private within<T>(scope: Binding | null, run: () => T): T {
    const outer = this.scope
    this.scope = scope
    try {
      return run()
    } finally {
      this.scope = outer
    }
  }

  /**
   * A property read (`read`) on `of`, in the way it is asked. A name LET
   * binds is read as its value's node, so a name bound to a link follows the
   * link's rule. On one node: its own after `[@` and on THIS, every value of
   * a property holding several where a list or either is taken (`ownValues`);
   * else its own where one value is taken, its rows' where a list is; and where either is, its rows'
   * when it stands for them. On a link to a formula whose result is a list:
   * across its items (D15), its node's own after `[@`. On CHILDREN and ABOVE:
   * across them. On anything else, a call among them: on what it gives
   * (`fieldOn`).
   */
  private field(of: FormulaNode, read: FieldRead, ask: Ask): Arg {
    if (of.kind === 'local') {
      const bound = this.bound(of.name)
      if (bound === null) return scalar(ERRORS.name)
      const named = bound.node
      // A name bound to a reference, or to a name, reads as it does; any other by the list it gives, worked out once.
      if (isReference(named) || named.kind === 'local') return this.within(bound.up, () => this.field(named, read, ask))
      return this.fieldOn(this.local(of.name, 1), read)
    }
    if (!isReference(of)) return this.fieldOn(this.list(of), read)
    const field = read.id
    if (of.kind === 'word' && namesList(of)) return read.own ? scalar(ERRORS.listAsValue) : this.wordList(of.word, field)
    const id = this.nodeOf(of)
    if (typeof id !== 'string') return scalar(id)
    if (read.own || isThis(of)) return ask === 0 ? this.ownField(id, field) : this.ownValues(id, field)
    const linked = this.listFormula(id)
    if (linked !== null) return this.fieldOn(linked, read)
    if (ask === 0) return this.ownField(id, field)
    return ask === 1 || this.standsForRows(id) ? this.rowsList(id, field) : this.ownField(id, field)
  }

  /**
   * A property read on what a call or a name's value gave (D7). On a list of
   * nodes it reads across them: the property across the list they are rows
   * of, then the rows the list holds, by its picks. A list's own (`[@`) is
   * `#VALUE!`, a list of plain values holds no node, and one value is no node.
   */
  private fieldOn(owner: Arg, read: FieldRead): Arg {
    if (owner.kind === 'scalar') return scalar(owner.v.kind === 'error' ? owner.v : ERRORS.notANode)
    if (read.own) return scalar(ERRORS.listAsValue)
    const from = owner.from
    if (from === undefined) return scalar(ERRORS.notNodes)
    const all = this.rowsList(from.key, read.id)
    return all.kind === 'scalar' || from.picks === null ? all : pick(all, from.picks)
  }

  /** `source`'s rows, or with null the rows above THIS, a list of nodes; each row's `field`, a list of plain values. */
  private rowsList(source: string | null, field: string | null): Arg {
    if (this.world.across !== undefined) return this.across(source, field)
    const ids = source === null ? this.aboveRows() : this.rowsOf(source)
    if ('code' in ids) return scalar(ids)
    if (field === null) {
      const node = (i: number): string | null => {
        const row = ids[i]
        return typeof row === 'string' ? row : null
      }
      // A row whose formula gives a list is one value here, `#VALUE!`: a list holds no list (D3).
      return listOf(
        ids.map((id) => oneValue(this.world.value(id))),
        { key: source, picks: null, node },
      )
    }
    this.fieldsAcross.add(field)
    return listOf(ids.map((id) => this.world.field(id, field)))
  }

  /** A node where a value or a list is taken: a node standing for its rows when it is plain text, else its value (a link's rule, PARENT's and ANCESTOR's too). */
  either(node: FormulaNode): Arg {
    if (isOneNode(node) && !isThis(node)) return this.viaNode(node, (id) => (this.standsForRows(id) ? this.rowsList(id, null) : this.linked(id)))
    if (node.kind === 'word') return this.list(node)
    return this.named(node, 2) ?? this.spread(node)
  }

  /**
   * The node an owner names, handed to `then`, or the error that says why none
   * is (#1576): a link's own; THIS; PARENT, `ANCESTOR(1)`; ANCESTOR by a tag
   * (a link to a tag's block) or by a count.
   */
  private viaNode<T extends Arg>(of: OneNode, then: (id: string) => T): T | Scalar {
    const id = this.nodeOf(of)
    return typeof id === 'string' ? then(id) : scalar(id)
  }

  private nodeOf(of: OneNode): string | ErrorValue {
    if (of.kind === 'link') return of.link.id
    if (of.kind === 'word') {
      if (of.word === 'THIS') return this.world.self
      return of.word === 'PARENT' ? (this.ancestor({ levels: 1 }) ?? ERRORS.noAncestor) : ERRORS.listAsValue
    }
    return this.ancestorOf(of)
  }

  /**
   * A node where a node is taken (D10): the one a link, THIS, PARENT or
   * ANCESTOR(…) names, or a name LET binds to one. A list there is `#VALUE!`
   * (D5), any other value no node, and an error stays the error it is.
   */
  private nodeArg(node: FormulaNode): string | ErrorValue {
    if (isReference(node)) return this.nodeOf(node)
    if (node.kind === 'local') {
      const bound = this.bound(node.name)
      return bound === null ? ERRORS.name : this.within(bound.up, () => this.nodeArg(bound.node))
    }
    const got = this.spread(node)
    if (got.kind === 'list') return ERRORS.listAsValue
    return got.v.kind === 'error' ? got.v : ERRORS.notANode
  }

  private ancestorOf(node: FormulaAncestorNode): string | ErrorValue {
    if (node.args.length !== 1) return ERRORS.arguments
    const arg = node.args[0] ?? MISSING
    if (arg.kind === 'link') {
      const found = this.ancestor({ tag: arg.link.id })
      if (found !== null) return found
    }
    const count = this.value(arg)
    const n = this.number(count)
    if (typeof n !== 'number') return n
    if (!Number.isInteger(n) || n < 1) return ERRORS.notALevel
    return this.ancestor({ levels: n }) ?? ERRORS.noAncestor
  }

  /** The world's ancestor, or its error; null for a tag's link that names no tag, read then as a count. */
  private ancestor(by: { readonly levels: number } | { readonly tag: string }): string | ErrorValue | null {
    const found = this.world.ancestor(this.world.self, by)
    if ('node' in found) return found.node
    switch (found.none) {
      case 'top':
        return ERRORS.noAncestor
      case 'untagged':
        return ERRORS.untagged
      case 'gone':
        return ERRORS.trashed
      default:
        return null
    }
  }

  /**
   * A function called. Each argument is evaluated once, when the function
   * first asks for it in a slot, so `IF` reads only the branch it takes. Given
   * a list where it takes one value, the function runs once per item and
   * gives a list of plain values (D4). A function that gives a list runs
   * once, and a list where it takes one value is `#VALUE!` (D5).
   */
  private call(name: string, args: readonly FormulaNode[]): Arg {
    const f = FORMULA_FUNCTIONS.get(name.toUpperCase())
    if (f === undefined) return scalar(ERRORS.name)
    const [min, max] = arity(f)
    if (args.length < min || args.length > max) return scalar(ERRORS.arguments)
    const arg = (i: number): FormulaNode => args[i] ?? MISSING
    // Each argument's answer by the way it was asked, three places an argument.
    const asked: Array<Arg | undefined> = []
    const once = (ask: 0 | 1 | 2, i: number): Arg => (asked[i * 3 + ask] ??= this[ASKS[ask]](arg(i)))
    const runs = new PerItem()
    const whole = 'list' in f
    const call: FormulaCall = {
      count: args.length,
      missing: (i) => arg(i).kind === 'missing',
      value: (i) => (whole ? oneOnly(once(0, i)) : runs.item(once(0, i))),
      list: (i) => once(1, i),
      either: (i) => once(2, i),
      node: (i) => this.nodeArg(arg(i)),
      fieldRef: (i) => {
        const named = arg(i)
        return named.kind === 'field-ref' ? named.field.id : null
      },
      source: (source) => this.others(sourceKey(source), null),
      fieldOf: (i, field) => this.field(arg(i), { id: field, own: false }, 0),
      today: () => {
        this.clock = true
        return this.world.today
      },
      options: this.options,
    }
    return 'list' in f ? f.list(call) : runs.all(() => scalar(f.run(call)))
  }

  /** What a link to `id` yields where one value is taken: its node's value, or the list a formula's result is (D15). */
  private linked(id: string): Arg {
    this.values.add(id)
    const v = this.world.value(id)
    return v.kind === 'list' ? this.itemsOf(id) : { kind: 'scalar', v, direct: false, from: id }
  }

  /**
   * The list a link to `id` stands for where a list is taken and before a
   * property's brackets (D15): the items of a formula whose result is a list;
   * null for any other node. A formula that reads this one back is a cycle
   * here too, since whether its result is a list is read from its value.
   */
  private listFormula(id: string): Arg | null {
    if (!this.world.isFormula(id)) return null
    this.values.add(id)
    const v = this.world.value(id)
    if (v.kind === 'error' && v.why === 'cycle') return scalar(v)
    return v.kind === 'list' ? this.itemsOf(id) : null
  }

  /** The items of the list formula `id`, as the world works them out again; `#REF!` when reading them is a cycle. */
  private itemsOf(id: string): Arg {
    const items = this.world.items(id)
    return items === null ? scalar(ERRORS.cycle) : fromFormulaList(items)
  }

  /** Whether a link where either is taken stands for its node's rows: the node is plain text, not a formula. */
  private standsForRows(id: string): boolean {
    this.values.add(id)
    const v = this.world.value(id)
    return (v.kind === 'text' || v.kind === 'empty') && !this.world.isFormula(id)
  }

  private ownField(owner: string, field: string): Scalar {
    return scalar(this.world.field(owner, field), false)
  }

  /**
   * One node's own property where a list or either is taken (backlog #31):
   * every value of a property holding several, in order, a list of plain
   * values the world gives by the values key; its one value otherwise, as
   * where one value is taken. A built-in column, a property with one value or
   * none, one set by something, and a world read a row at a time give the one.
   */
  private ownValues(owner: string, field: string): Arg {
    const column = isBuiltInField(field) ? null : (this.world.across?.(valuesKey(owner, field), null) ?? null)
    if (column === null || column.length < 2) return this.ownField(owner, field)
    return columnList(column, null)
  }

  /** A list's rows read at once, as the world gives them (FX4): `source`'s, or with null those above; each row's `field`, or with null its own value. */
  private across(source: string | null, field: string | null): Arg {
    const column = this.world.across?.(source, field) ?? null
    if (column === null) return scalar(ERRORS.trashed)
    if (source === null) this.above = true
    else this.rows.add(source)
    if (field !== null) this.fieldsAcross.add(field)
    return columnList(column, field === null ? { key: source, picks: null, node: NO_ID } : null)
  }

  private rowsOf(id: string): readonly FormulaRow[] | ErrorValue {
    const ids = this.world.rows(id)
    if (ids === null) return ERRORS.trashed
    this.rows.add(id)
    return ids.filter((row) => row !== this.world.self)
  }

  private aboveRows(): readonly FormulaRow[] {
    this.above = true
    return this.world.above(this.world.self).filter((row) => row !== this.world.self)
  }

  /** A value read as a number; text from a node standing for its rows says a list was given. */
  private number(s: Scalar): number | ErrorValue {
    const n = toNumber(s.v, this.options.decimalMark)
    if (typeof n === 'number') return n
    if (n.why === 'not-a-number' && s.from !== undefined && (this.world.rows(s.from)?.length ?? 0) > 0) {
      return ERRORS.listAsValue
    }
    return n
  }

  /** An operator over its two sides, item by item when either is a list (D4). An error on the left stops it: the right is never read. */
  private binary(node: BinaryNode): Arg {
    const a = this.spread(node.left)
    if (a.kind === 'scalar' && a.v.kind === 'error') return scalar(a.v)
    const b = this.spread(node.right)
    return compared(node.op, a, b) ?? perItem([a, b], (x, y) => scalar(this.binaryOf(node.op, x, y)))
  }

  private binaryOf(op: FormulaBinaryOp, a: Scalar, b: Scalar): FormulaValue {
    if (a.v.kind === 'error') return a.v
    if (b.v.kind === 'error') return b.v
    if (op === '&') return text(toText(a.v, this.options.decimalMark) + toText(b.v, this.options.decimalMark))
    if (isComparison(op)) {
      const c = compareValues(a.v, b.v)
      return typeof c === 'number' ? bool(holds(op, c)) : c
    }
    if (a.v.kind === 'date' || b.v.kind === 'date') return this.dateArithmetic(op, a, b)
    const x = this.number(a)
    if (typeof x !== 'number') return x
    const y = this.number(b)
    if (typeof y !== 'number') return y
    switch (op) {
      case '+':
        return num(approxAdd(x, y))
      case '-':
        return num(approxSub(x, y))
      case '*':
        return num(x * y)
      case '/':
        return y === 0 ? ERRORS.divZero : num(x / y)
      default:
        return num(x ** y)
    }
  }

  /** A date minus a date is days; a date plus or minus a number is a date; nothing else takes a date. */
  private dateArithmetic(op: string, a: Scalar, b: Scalar): FormulaValue {
    if (a.v.kind === 'date' && b.v.kind === 'date') {
      return op === '-' ? num(approxSub(dayNumber(a.v), dayNumber(b.v))) : ERRORS.wrongType
    }
    if (a.v.kind === 'date' && (op === '+' || op === '-')) {
      const n = this.number(b)
      if (typeof n !== 'number') return n
      return fromDayNumber(dayNumber(a.v) + (op === '+' ? n : -n), a.v.minutes !== undefined)
    }
    if (b.v.kind === 'date' && op === '+') {
      const n = this.number(a)
      if (typeof n !== 'number') return n
      return fromDayNumber(dayNumber(b.v) + n, b.v.minutes !== undefined)
    }
    return ERRORS.wrongType
  }
}

/** Whether an operator compares its two sides. */
function isComparison(op: FormulaBinaryOp): op is ComparisonOp {
  return op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>='
}

/**
 * A comparison of a list with one value that is no error, read at once from
 * the list's column (backlog #1713): its truths with no item made, the
 * operator turned round when the value stands on the left. Null when it is
 * no such comparison, or the column needs an item read on its own.
 */
function compared(op: FormulaBinaryOp, a: Arg, b: Arg): Arg | null {
  if (!isComparison(op)) return null
  if (a.kind === 'list' && b.kind === 'scalar') return maskOf(a, op, b.v)
  if (a.kind === 'scalar' && b.kind === 'list') return maskOf(b, turnedRound(op), a.v)
  return null
}

/** `list op value` as a mask list, when the list's column can answer it. */
function maskOf(list: List, op: ComparisonOp, value: FormulaValue): Arg | null {
  if (value.kind === 'error') return null
  const mask = list.column?.compare?.(op, value) ?? null
  return mask === null ? null : maskList(mask)
}

/** What a property's brackets read: the property they link, and whether one node's own. */
function readOf(node: FieldNode): FieldRead {
  return { id: node.field.id, own: node.own === true }
}

/** Whether a node is a reference: a link, a positional word or ANCESTOR(…). */
function isReference(node: FormulaNode): node is OneNode {
  return node.kind === 'link' || node.kind === 'ancestor' || node.kind === 'word'
}

/** Whether a node names one node: a link, THIS, PARENT or ANCESTOR(…). */
function isOneNode(node: FormulaNode): node is OneNode {
  return isReference(node) && !namesList(node)
}

/** Whether a reference names a list: CHILDREN, ABOVE, SIBLINGS or ANCESTORS. */
function namesList(node: OneNode): boolean {
  return node.kind === 'word' && LIST_WORDS.has(node.word)
}

function isThis(node: FormulaNode): boolean {
  return node.kind === 'word' && node.word === 'THIS'
}

/** What an evaluation gives: the formula's result, what it read, and its items when the result is a list. */
export interface FormulaEvaluated {
  /** One value, or a list's summary (D20). */
  readonly value: FormulaResult
  readonly reads: FormulaReads
  /** The whole list behind a list result, for as long as the world it read stands; null for one value. */
  readonly list: FormulaList | null
}

/** A formula's result where one value has to stand: a list there is `#VALUE!` (D5). */
export function oneValue(result: FormulaResult): FormulaValue {
  return result.kind === 'list' ? ERRORS.listAsValue : result
}

/** A parsed formula evaluated against a world: its result, one value or a list (D2), and what it read. */
export function evaluateFormula(parsed: ParsedFormula, world: FormulaWorld, options: FormulaOptions): FormulaEvaluated {
  const ev = new Evaluation(world, options)
  let value: FormulaResult = ERRORS.parse
  let list: FormulaList | null = null
  if (parsed.body !== null) {
    const got = ev.spread(parsed.body)
    if (got.kind === 'list') {
      list = asFormulaList(got)
      value = listSummary(list, ++listResults)
    } else value = got.v.kind === 'empty' ? num(0) : got.v
  }
  return {
    value,
    reads: {
      values: ev.values,
      rows: ev.rows,
      above: ev.above,
      fieldsAcross: ev.fieldsAcross,
      clock: ev.clock,
    },
    list,
  }
}

/** A row's text parsed and evaluated; null when it holds no formula. */
export function evaluateText(text: string, world: FormulaWorld, options: FormulaOptions): FormulaEvaluated | null {
  const parsed = parseFormula(text, options)
  return parsed === null ? null : evaluateFormula(parsed, world, options)
}
