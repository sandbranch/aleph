// The formula language (FX1, docs/plans/fx1-the-formula-language.md):
// spreadsheet formulas and syntax in a row's text, links for references.
// These types are the contract between the language (`../formula/`) and the
// main process that keeps formulas current (FX2). The phone shows the values
// the Mac works out, from the snapshot, until it edits (M7).

import type { AncestorEntry } from './ancestor.js'

/** The spreadsheets' error tokens. `#ERROR!` is a formula that doesn't parse, as Google Sheets has it. */
export type FormulaErrorCode = '#DIV/0!' | '#VALUE!' | '#NAME?' | '#REF!' | '#NUM!' | '#N/A' | '#ERROR!'

/** Why an error is: the words shown in place are written from it (FX2), never from the code alone. */
export type FormulaWhy =
  | 'parse' // the text doesn't parse
  | 'arguments' // a function given too few or too many arguments
  | 'unknown-name' // a word that is no function, positional word or boolean
  | 'not-a-number' // a value where a number is taken that isn't one
  | 'list-as-value' // a list, or a node that stands for its rows, where one value has to stand
  | 'wrong-type' // a value of a kind the operation can't take (a date multiplied)
  | 'not-a-block' // a web or file link where a block is taken
  | 'trashed' // a link whose node is gone
  | 'cycle' // the formula reads itself, directly or through other formulas
  | 'division-by-zero'
  | 'out-of-range' // a result no number holds (an overflow, a root of a negative)
  | 'lists-differ' // two lists that go together are of different lengths
  | 'field-gone' // a property read whose definition is in the Trash (FX4)
  | 'unknown-field' // a name in a field's brackets that links no property (FX4)
  | 'per-node' // a property's own formula, linked or read for a value: it has a value per node, none of its own (FX4)
  | 'no-ancestor' // PARENT or ANCESTOR(n) past the top (#1576)
  | 'untagged' // ANCESTOR(tag) with no node above carrying it (#1576)
  | 'not-a-level' // ANCESTOR(n) with n below 1 or not whole (#1576)
  | 'bad-count' // a text function's count or position below what it allows (#1695)
  | 'not-found' // FIND or SEARCH with no match (#1695)
  | 'no-match' // REGEX in extract mode with no match (#1695)
  | 'bad-pattern' // a REGEX pattern or flag JavaScript doesn't read (#1695)
  | 'bad-format' // a TEXT format the function doesn't know (#1695)
  | 'not-a-node' // a plain value where a node is taken: a property read on it (FX6)
  | 'not-nodes' // a property read across a list of plain values (FX6)
  | 'bad-order' // SORT's index other than 1, or a sort order other than 1 and -1 (FX6)
  | 'title' // a tag's text formula: it has no value of its own, and reads its own row alone (backlog #31)

/** One value a formula yields or reads. A list of them is a formula's result too (`FormulaResult`, FX6). */
export type FormulaValue =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'boolean'; readonly value: boolean }
  /** A day (`YYYY-MM-DD`), and its minutes after midnight when it has a time. Never a serial number. */
  | { readonly kind: 'date'; readonly day: string; readonly minutes?: number }
  /** `read`: for `title`, a read of a tag's text formula the parse can't see, a property set by something (backlog #31, D2). */
  | { readonly kind: 'error'; readonly code: FormulaErrorCode; readonly why: FormulaWhy; readonly read?: TitleRead }
  | { readonly kind: 'empty' }

/** How many of a list's items its summary holds, and a window shows first (FX6, D20, D25). */
export const LIST_HEAD = 50

/**
 * A list as a formula's result (FX6, docs/plans/fx6-nodes-and-lists.md D1,
 * D20): of nodes or of plain values, never mixed. It is a summary: its length
 * and its first items, never the whole list.
 */
export interface FormulaListValue {
  readonly kind: 'list'
  readonly of: 'nodes' | 'values'
  readonly length: number
  /** The first LIST_HEAD items' values. */
  readonly head: readonly FormulaValue[]
  /** The first LIST_HEAD items' ids, for a list of nodes. */
  readonly nodes?: readonly string[]
  /** Raised at each evaluation: two results are never the same. */
  readonly rev: number
}

/** What a formula's own result is: one value, or a list. */
export type FormulaResult = FormulaValue | FormulaListValue

/** A list inside a formula, and a formula's items when its result is one. */
export interface FormulaList {
  readonly length: number
  value(i: number): FormulaValue
  /** The node item i is; null for a plain value. */
  node(i: number): string | null
  /** The kept list its nodes are rows of (null: the rows above the formula), and which rows, in order (null: all); null for plain values. */
  readonly rows: { readonly key: string | null; readonly picks: readonly number[] | null } | null
}

/**
 * A list a formula reads from the graph (FX6, D13, D14): the nodes that link
 * to `of` or name it in a property (`refs`, in one property with `field`),
 * the nodes it links to, the nodes it is placed under, every node under it,
 * and every node above it. `formula/sources.ts` gives each its key.
 */
export type FormulaSource =
  | { readonly kind: 'refs'; readonly of: string; readonly field?: string }
  | { readonly kind: 'links' | 'places' | 'descendants' | 'ancestors'; readonly of: string }

/**
 * A list formula's items as a window reads them a page at a time (FX6, D20,
 * `read_formula_items`): the nodes' ids or the plain values of the items
 * asked for, with how many the list holds; pending while it is worked out.
 */
export type FormulaItems =
  | { readonly of: 'nodes'; readonly total: number; readonly ids: readonly string[] }
  | { readonly of: 'values'; readonly total: number; readonly values: readonly FormulaValue[] }
  | { readonly pending: true }

/**
 * The positional words: the formula's own node, its rows, the rows before it,
 * and the node it sits under (#1576); the rows beside it and every node above
 * it (FX6, D9).
 */
export type FormulaWord = 'THIS' | 'CHILDREN' | 'ABOVE' | 'PARENT' | 'SIBLINGS' | 'ANCESTORS'

/**
 * A read a tag's text formula refuses (backlog #31, docs/plans/built-text.md
 * D2), for its words (`formulaErrorWords`, reason `title`): a word that names
 * another node or a list, a function that reads the graph or the clock, a link
 * to another node, another node's property, or a property set by something
 * (`by`, as its Set by names it), which the world finds as it reads one.
 */
export type TitleRead =
  | { readonly kind: 'word'; readonly word: Exclude<FormulaWord, 'THIS'> }
  | { readonly kind: 'function'; readonly name: string }
  | { readonly kind: 'link' }
  | { readonly kind: 'property' }
  | { readonly kind: 'set-by'; readonly by: string }

export type FormulaBinaryOp = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>='

/** A comparison operator of the formula language, as a criterion, the evaluator and a column's `compare` read it. */
export type ComparisonOp = '=' | '<>' | '<' | '>' | '<=' | '>='

/** A link to a block: its id, and its label as the text holds it, unescaped. */
export interface FormulaLink {
  readonly id: string
  readonly label: string
}

/** Where a node of the tree sits in the row's text: `[from, to)`. */
interface Span {
  readonly from: number
  readonly to: number
}

/** The tree a formula's text parses to. */
export type FormulaNode =
  | (Span & { readonly kind: 'number'; readonly value: number })
  | (Span & { readonly kind: 'text'; readonly value: string })
  | (Span & { readonly kind: 'boolean'; readonly value: boolean })
  | (Span & { readonly kind: 'link'; readonly link: FormulaLink })
  /** A web or file link, which names no block. */
  | (Span & { readonly kind: 'other-link' })
  | (Span & { readonly kind: 'word'; readonly word: FormulaWord })
  /** `of[field]`, or `of[@field]` for one node's own (`own`); `[@field]` is `THIS[@field]` written short. */
  | (Span & {
      readonly kind: 'field'
      readonly of: FormulaOwnerNode
      readonly field: FormulaLink
      readonly own?: true
    })
  /** `of[Name]` or `[@Name]` typed with no link: the name as typed, trimmed (FX4). It links no property. */
  | (Span & {
      readonly kind: 'field-name'
      readonly of: FormulaOwnerNode
      readonly name: string
      readonly own?: true
    })
  /** `ANCESTOR(levels or tag)`: the node that many levels above THIS, or the nearest carrying the tag (#1576). It stands where a link stands. */
  | (Span & { readonly kind: 'ancestor'; readonly args: readonly FormulaNode[] })
  /** `[field]` alone, where a function takes a property's name: `REFS(x; [Attendees])` (FX6, D11). */
  | (Span & { readonly kind: 'field-ref'; readonly field: FormulaLink })
  | (Span & { readonly kind: 'call'; readonly name: string; readonly args: readonly FormulaNode[] })
  /** `LET(name; value; …; calculation)` (FX6, D8): each name stands for its value from the next pair on, the calculation included. */
  | (Span & {
      readonly kind: 'let'
      readonly names: readonly string[]
      readonly values: readonly FormulaNode[]
      readonly body: FormulaNode
    })
  /** A name LET binds, where it is read, as typed. */
  | (Span & { readonly kind: 'local'; readonly name: string })
  /** An argument left empty: `ROUND(2.5;)`. */
  | (Span & { readonly kind: 'missing' })
  /** A bare word that is no function, positional word or boolean. */
  | (Span & { readonly kind: 'name'; readonly name: string })
  | (Span & { readonly kind: 'unary'; readonly op: '-' | '+'; readonly arg: FormulaNode })
  | (Span & { readonly kind: 'percent'; readonly arg: FormulaNode })
  | (Span & {
      readonly kind: 'binary'
      readonly op: FormulaBinaryOp
      readonly left: FormulaNode
      readonly right: FormulaNode
    })

export type FormulaLinkNode = Extract<FormulaNode, { kind: 'link' }>
export type FormulaWordNode = Extract<FormulaNode, { kind: 'word' }>
export type FormulaAncestorNode = Extract<FormulaNode, { kind: 'ancestor' }>
/** What a field's brackets may follow: a link, a positional word, ANCESTOR(…), any call, or a name LET binds (FX6, D7). */
export type FormulaOwnerNode =
  | FormulaLinkNode
  | FormulaWordNode
  | FormulaAncestorNode
  | Extract<FormulaNode, { kind: 'call' }>
  | Extract<FormulaNode, { kind: 'local' }>

/** A formula row's text, parsed. */
export interface ParsedFormula {
  /** The text before the first `=`, trimmed; null when there is none. */
  readonly name: string | null
  /** Where the body starts in the text, just after the `=`. */
  readonly bodyFrom: number
  /** The tree, or null when the body doesn't parse. */
  readonly body: FormulaNode | null
  /** Where the text stops parsing, when it does; `unlinked`, the bare word before a `[` there, which names no link. */
  readonly error: { readonly at: number; readonly unlinked?: string } | null
  /** Every block the formula links, nodes and fields, once each. */
  readonly links: readonly string[]
}

/** How the workspace writes numbers. `;` always separates arguments; `,` does too where the mark is `.`. */
export interface FormulaOptions {
  readonly decimalMark: '.' | ','
  /** The separator shown and typed; the file always writes `;`. */
  readonly separator: ';' | ','
}

/**
 * A row a world lists: its node's id, or a number of the world's own for a
 * row whose id it doesn't keep. FX2's keeper names a number row by its place
 * in its list, so a list of a million rows holds no id strings (2.4, as built).
 * The evaluator only hands a row back to the world that listed it.
 */
export type FormulaRow = string | number

/**
 * The evaluator's one door to blocks. FX2 implements it over the index,
 * the phone over its store, and the tests over a map. Every id is a node's
 * (a clone is its node).
 */
export interface FormulaWorld {
  /** The node the formula belongs to: the row, or the block whose field holds it. */
  readonly self: string
  /** What a link to the node yields as a value: a number row's number, a formula's result (a list's summary for one whose result is a list, FX6 D15), a day's date, plain text's text; an error for a node gone (`trashed`) or a cycle. */
  value(node: FormulaRow): FormulaResult
  /**
   * The items of the formula `id`, whose result is a list (FX6, D15, D20):
   * worked out again, since a result keeps its summary alone. Its `rows` name
   * rows as this world's lists hold them for the formula asking, its own node
   * left out as every list leaves it out. Null when they can't be read: a
   * cycle, or a read still out, which the world says in its own way.
   */
  items(id: string): FormulaList | null
  /** Whether the node is a formula, whose result stands for it even when it is text. */
  isFormula(node: FormulaRow): boolean
  /** Its rows in order: a node's rows, a search node's results, a tag's blocks; a list read from the graph, by its source's key (FX6, D13). Null for a node gone. */
  rows(node: string): readonly FormulaRow[] | null
  /** The rows before the node, in its first place. */
  above(node: string): readonly FormulaRow[]
  /** The value of a node's field, by the field's definition id (FX4); a built-in column's, by its reserved id (FX6, D16: `@day`, the Calendar day the node sits in, as a date, empty under none). */
  field(node: FormulaRow, field: string): FormulaValue
  /**
   * A list's rows read at once (FX4): `of`'s rows, or with null the rows
   * above `self`, the formula's own node left out as `rows` leaves it out;
   * each row's value of `field`, or with null its own value. Null for a node
   * gone. A world without it is read a row at a time, through `rows`, `above`,
   * `value` and `field`.
   */
  across?(of: string | null, field: string | null): FormulaColumn | null
  /**
   * Where `self` stands among the items `across` gives of `of`, for a world
   * whose lists keep it when it is no formula's row (the keeper's: a
   * sentence's row, a cell's node). A list that leaves THIS out whatever it is
   * (FX6: SIBLINGS, D9; a list read from the graph, D14) leaves these out.
   */
  selfRows?(of: string): readonly number[]
  /** The node above `node` that `by` names, each step its first place (#1576): `levels` up, or the nearest carrying the tag block `tag`'s tag or one below it by Extends. */
  ancestor(node: string, by: FormulaAncestorBy): FormulaAncestor
  /** Today, in the workspace's zone (`YYYY-MM-DD`). */
  readonly today: string
  /**
   * THIS's typed text as plain text (links by their labels, markup gone),
   * for a tag's text formula (backlog #31, D2): THIS where a value or a list
   * is taken reads it, always as text. Only the world that builds a row's
   * text has it; in every other world THIS there is `#REF!`.
   */
  readonly typedText?: string
}

/** How ANCESTOR finds its node: a count of levels up, or a tag's block. */
export type FormulaAncestorBy = { readonly levels: number } | { readonly tag: string }

/** The node ANCESTOR found, or why none: the top reached, no carrier of the tag above, a link that is no tag's block, the tag gone. */
export type FormulaAncestor = { readonly node: string } | { readonly none: 'top' | 'untagged' | 'not-a-tag' | 'gone' }

/** A list's rows, or a field across them, as `FormulaWorld.across` gives them: an item a row, and its numbers at once. */
export interface FormulaColumn {
  readonly length: number
  /** Item `i`'s value, `i` from 0. */
  at(i: number): FormulaValue
  /** What SUM, AVERAGE, COUNT, COUNTA, MIN and MAX read of it with no item a row; null when an item is anything but a number, text or empty. */
  numbers(): FormulaNumbers | null
  /** Whether each item compares so with `value`, 1 or 0, with no item made; null when an item needs its own reading (backlog #1713). */
  compare?(op: ComparisonOp, value: FormulaValue): Uint8Array | null
}

/** A column's numbers, its empty items left out and its text items counted alone. */
export interface FormulaNumbers {
  readonly count: number
  /** Their sum, added in the column's order as SUM adds them. */
  readonly sum: number
  /** The least and the greatest; 0 when there are none. */
  readonly min: number
  readonly max: number
  /** How many items are text: COUNTA counts them, and no other aggregate reads them, so their text is never asked for. */
  readonly texts: number
}

/** What one evaluation read: FX2 runs the formula again when a write changes any of it. */
export interface FormulaReads {
  /** Nodes whose value was read. */
  readonly values: ReadonlySet<string>
  /** Nodes whose rows were read, with each row's value or, for a field read across them, its fields. */
  readonly rows: ReadonlySet<string>
  /** The rows above the formula's node, with their values. */
  readonly above: boolean
  /** Fields read on every row of the lists read (`rows`, `above`). */
  readonly fieldsAcross: ReadonlySet<string>
  /** Whether it read the clock (`TODAY`): it runs again when the day changes. */
  readonly clock: boolean
}

/**
 * A formula's result as the main process keeps it (FX2,
 * docs/plans/fx2-formula-rows.md 2.4): its value, or pending while the
 * keeper's first build or a long list's read is out. Also what a link to any
 * node yields, for the faint values beside a formula's links.
 */
export type KeptFormula = { readonly value: FormulaResult } | { readonly pending: true }

/** A formula as a link to it reads it on hover (`read_link_formula`): its text as the index keeps it, and its value. */
export interface LinkedFormula {
  readonly content: string
  readonly kept: KeptFormula
}

/**
 * A node whose text holds a formula in its sentence, as a surface naming it
 * reads it (backlog #1641, `read_sentences`): its text as the index keeps it,
 * and the values of its formulas by their cells' keys.
 */
export interface SentenceText {
  readonly text: string
  readonly values: Readonly<Record<string, KeptFormula>>
}

/**
 * What a function's argument takes: one value, a list, or either (a link
 * standing for a value or its rows); a node, named by a link, THIS, PARENT or
 * ANCESTOR(…) (FX6, D10); a property's name, `[field]` (D11).
 */
export type FormulaSlot = 'value' | 'list' | 'either' | 'node' | 'field'

/** What a place must yield (FX3, docs/plans/fx3-picking-and-pointing.md 2.2): a number, a test, or any value; `level`, ANCESTOR's count or tag (#1576). */
export type FormulaTakes = 'number' | 'test' | 'any' | 'level'

/** A function's signature, which the picker and the signature hint read (FX3). */
export interface FormulaSignature {
  readonly name: string
  readonly args: ReadonlyArray<{
    readonly name: string
    readonly slot: FormulaSlot
    /** What the argument must yield, for what fits it in the picker and in pointing. */
    readonly takes: FormulaTakes
    readonly optional?: true
    /** Repeated: alone, or with the repeated arguments beside it, which then repeat together (`SORTBY`'s `by; [order]`, FX6). */
    readonly repeat?: true
  }>
  /** What it gives, for the picker's filter: `list`, a list or what a list function falls back to (FX6). */
  readonly gives: 'number' | 'date' | 'boolean' | 'text' | 'value' | 'list'
}

/** The place under a caret: its shape and what it must yield (FX3 2.1). */
export interface FormulaSlotShape {
  readonly shape: FormulaSlot
  readonly takes: FormulaTakes
}

/** What a formula holds at a caret, as the picker, the signature and pointing read it (FX3 2.1). */
export interface FormulaCaret {
  /** What the place under the caret takes; null where an operator or the end is due, inside a string, a link or a field's brackets, or in the name before `=`. */
  readonly slot: FormulaSlotShape | null
  /** The bare word the caret ends, as typed so far: its span in the text up to the caret, `end` where the whole word ends past the caret. */
  readonly word: { readonly from: number; readonly to: number; readonly end: number; readonly text: string } | null
  /** The innermost call around the caret whose name is a function's: where its name starts, where its `(` is, and the argument the caret is in (0-based). */
  readonly call: { readonly name: string; readonly from: number; readonly open: number; readonly arg: number } | null
  /**
   * Set while the caret is inside a property's brackets with no link in them
   * yet (FX4, docs/plans/fx4-formulas-in-fields.md 2.15): whose properties
   * they read (`[@` and `THIS[` are this node's), and the name typed so far,
   * trimmed. `own`: they read one node's own properties (`[@`, `THIS[`, or a
   * node's `[` where one value is taken), so the pick writes the `@` (#1576).
   * An ANCESTOR's owner is null when its argument isn't one literal count or one link.
   * `all`: every property is offered, since the brackets read no node known
   * while the formula is typed. They name a property alone, where a function
   * takes its name (FX6, D11: `REFS(x; [`), or read one across a list worked
   * out as the formula runs (D7: after a call that gives a list, SIBLINGS or
   * ANCESTORS). No pick there writes an `@`.
   */
  readonly field: {
    readonly of: 'this' | { readonly link: string } | 'children' | 'above' | 'parent' | { readonly ancestor: FormulaAncestorBy | null } | 'all'
    readonly word: string
    readonly own: boolean
  } | null
}

/** One piece of a function's signature as the hint writes it, `IF(test; then; [else])` (FX3 2.6). */
export interface FormulaSignaturePart {
  readonly text: string
  /** An argument's name, as written (`number`, `[else]`); absent for the function's name, the parentheses and the separators. */
  readonly arg?: true
  /** The argument the caret is in. */
  readonly current?: true
}

/**
 * How a node fits a place: as a link to it, or summed, `SUM(link)` (FX3 2.2);
 * or, in a property's own formula, a property read on each node, `[@link]`
 * (backlog #1556).
 */
export type FormulaFitAs = 'link' | 'sum' | 'field'

/**
 * How a node pointed at fits (FX3 2.9): for a property read on each node, the
 * property whose link goes in, since the node pointed at may be one node's
 * value of it.
 */
export type FormulaPointFit = { readonly as: 'link' | 'sum' } | { readonly as: 'field'; readonly id: string; readonly name: string }

/** What a node's own cell holds, as the keeper reads it: a link to it yields this (FX3 2.2). `link` is a row that is one link. */
export type FormulaCellKind = 'number' | 'date' | 'boolean' | 'text' | 'empty' | 'formula' | 'link'

/** What the fit rule reads of a node: its cell, how many rows it has (`list_rows`), and whether it is a search node. */
export interface FormulaFitNode {
  readonly cell: FormulaCellKind
  readonly rows: number
  readonly search: boolean
  /** A tag, which stands for the nodes that carry it where a list is taken (FX4 2.13). */
  readonly tag?: true
  /** A property read on each node, `[@link]`, in a property's own formula: `cell` is what its type yields (backlog #1556). */
  readonly field?: true
}

/** A function or a word the picker offers for a place, by name in capitals (FX3 2.2). */
export interface FormulaWordCandidate {
  readonly kind: 'function' | 'word'
  readonly name: string
}

/** A node the formula picker offers, with what it would bring (FX3 2.3). */
export interface FormulaCandidate {
  readonly id: string
  /** As a link to it is labelled (`labelOf`): a formula's name, a row's text. */
  readonly label: string
  readonly as: FormulaFitAs
  readonly ancestors: AncestorEntry[]
  readonly tags: string[]
  /** What a link to it yields, when it is taken as a value. */
  readonly value?: KeptFormula
  /** How many rows it has (`list_rows`), when taken as a list or summed; a search node's results when the kept searches hold them. */
  readonly rows?: number
  /** Found as what the word may have meant (S5's near rows). */
  readonly near?: true
  /** A tag, offered for the nodes that carry it, `rows` its count (FX4 2.15): the picker lists it under Tags. */
  readonly tag?: true
}

/** A formula body worked out for the picker and kept nowhere: its result, or a list too long to read for a preview (FX3 2.3). */
export type FormulaPreview = KeptFormula | { readonly tooLong: true }
