// The formula picker's and the signature's state for one formula editor (FX3,
// docs/plans/fx3-picking-and-pointing.md 2.5 to 2.7). A store of its own, read
// by the picker through `useSyncExternalStore` and by the row's keys at once,
// so the row never draws again as the picker changes.
//
// At each input and caret move it reads the editor's canonical text and caret
// (`splitAtCursor`), asks the language for the place under the caret
// (`formulaSlotAt`) and the editor for an `@` (`formulaAtQuery`), and holds
// what the picker lists: the functions and words that fit, from the window's
// own data at once, and the nodes from the main process after a pause. It
// holds the highlight, a highlighted list's sum, and the flag that keeps the
// picker shut after a pick or an Esc until the next input. A pick, and a
// node pointed at (`point`, 2.9, from `lib/formula-pointing.ts`), goes in
// through the editor's insert event (`lib/insert-link.ts`). Offsets in the
// canonical text map to the editor's visible ones from the caret back: a link
// counts as its label, and the zero-width space the editor keeps after a pill
// as the editor holds it.
//
// Inside a field's brackets (`[@`, `[[Invoices]][`, FX4 2.15) the picker
// lists the properties whose name the typed word starts, from the main
// process with no pause: a pick puts in the property's link and the `]`,
// and a `]` typed on a name the list holds exactly picks it. A `[` typed
// where a value is due lists THIS's properties as `[@` does, and the pick
// writes the `@` with the link (backlog #1556). A `]` typed
// before the list has answered for the name is held until it does, then
// picks or goes in as typed; the next key, an input or the list closing
// puts it in as typed first. Where a function takes a property's name
// (`REFS(x; [`, FX6 D11) the brackets list every property (`every`), and a
// pick writes the link with no `@`. The brackets after a list worked out as
// the formula runs (D7: `REFS(x)[`, `FILTER(…)[`, `SIBLINGS[`, `ANCESTORS[`)
// do the same, since its nodes aren't known while it is typed.
//
// In a property's own formula the main process offers the properties the
// formula reads on each node among the nodes, first (`as: 'field'`), and a
// pick of one, or a property pointed at, writes `[@link]`, as `[` does
// (backlog #1556).
//
// A formula in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md
// 2.24) has a store of its own on its open chip's body (`place`): the text
// read is the `=` the body lacks and the body, and the inserts, the focus
// check and the popups' anchors go to the row's editor, `host`, whose visible
// offsets the body's own run inside.

import {
  FORMULA_FUNCTION_WORDS,
  FORMULA_LIST_WORDS,
  FORMULA_SIGNATURES,
  FORMULA_TITLE_THIS_WORDS,
  FORMULA_WORD_WORDS,
  WordMatch,
  fitAs,
  formatOrgLink,
  formulaSlotAt,
  linkSpans,
  searchWords,
  splitFormula,
  signatureParts,
  typedWords,
  wordCandidates,
  wordMatchOf,
  type FormulaCandidate,
  type FormulaCaret,
  type FormulaFieldCandidate,
  type FormulaFitAs,
  type FormulaOptions,
  type FormulaPreview,
  type FormulaSignaturePart,
  type FormulaSlotShape,
  type FormulaWord,
} from '@aleph/shared'
import { getCursorOffset, setCursorAt, splitAtCursor } from './editor-dom.js'
import { formulaCandidates, formulaFields, formulaPreview } from './formula-ipc.js'
import { workspaceFormulaOptions } from './formula-text.js'
import { insertInto } from './insert-link.js'
import { contentToVisibleText } from './render-links.js'
import { formulaAtQuery, type FormulaAtQuery } from './trigger-query.js'

/** How long typing rests before the nodes are asked for, and a highlight before its sum is: as `useSearchBlocks` waits. */
export const FORMULA_ASSIST_PAUSE_MS = 150

/** The keys that act on a row of the list: they are asked of the list for the word under the caret as it now stands. */
const ROW_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Enter', 'Tab', ']'])

const ZWSP = '​'

/** Whose properties a field's brackets read. */
type FieldOf = NonNullable<FormulaCaret['field']>['of']

/** A row of the picker: a function, a word, a node or tag, or a property. `key` names it for the list and its ARIA ids. */
type FormulaAssistRow =
  | { readonly kind: 'function'; readonly key: string; readonly name: string; readonly signature: string; readonly description: string }
  | { readonly kind: 'word'; readonly key: string; readonly name: string; readonly description: string }
  | { readonly kind: 'node'; readonly key: string; readonly candidate: FormulaCandidate }
  | { readonly kind: 'field'; readonly key: string; readonly candidate: FormulaFieldCandidate }

export interface FormulaAssistPicker {
  /** Opened by an `@`: nodes alone. */
  readonly at: boolean
  /** Opened inside a field's brackets: properties alone (FX4). */
  readonly field: boolean
  /** Those brackets read no node known while typing (a property's name, FX6 D11; a list worked out as the formula runs, D7), so they list every property: the empty list says so. */
  readonly every: boolean
  /** What is typed after the `@` or inside the brackets, trimmed: the empty states name it. */
  readonly query: string
  /** Where the word or the `@` starts in the editor's visible text: the popup's anchor. */
  readonly anchor: number
  /** Functions and words first, then nodes, then tags (`candidate.tag`; ahead of the nodes when ranked first), then the near rows (`candidate.near`); or properties alone. */
  readonly rows: readonly FormulaAssistRow[]
  /** How many of `rows` are functions and words. */
  readonly words: number
  readonly highlight: number
  /** Whether the main process has answered for what is typed: with `@` and no row, the empty state shows once it has. */
  readonly answered: boolean
  /** Inside a field's brackets that read a node above that isn't there (#1576): why, for the empty list. */
  readonly missing: string | null
  /** A list's sum, by its row's key, once highlighted and worked out. */
  readonly previews: ReadonlyMap<string, FormulaPreview>
}

export interface FormulaAssistSnapshot {
  /** The picker; null while shut, and while nothing fits a word typed. */
  readonly picker: FormulaAssistPicker | null
  /** The signature of the function the caret is in; `anchor` is where its name starts in the visible text. */
  readonly signature: { readonly parts: readonly FormulaSignaturePart[]; readonly anchor: number } | null
  /** The place under the caret (at the `@` while one is typed), for pointing; null where nothing can go. */
  readonly slot: FormulaSlotShape | null
}

/** The main process's two calls the store makes; tests give their own. */
export interface FormulaAssistCalls {
  readonly candidates: typeof formulaCandidates
  readonly fields: typeof formulaFields
  readonly preview: typeof formulaPreview
}

const CALLS: FormulaAssistCalls = { candidates: formulaCandidates, fields: formulaFields, preview: formulaPreview }

/** What is open at the caret: the word or the `@query` a pick replaces, in canonical offsets, at a place or inside a field's brackets. */
type Open = { readonly at: boolean; readonly from: number; readonly caret: number; readonly end: number; readonly query: string } &
  /** `tags`: opened by a `#`, the tags alone (#1576). */
  (| { readonly slot: FormulaSlotShape; readonly field: null; readonly tags?: true }
    /** `lead`: the `@` a pick writes before the link, in brackets that read one node's own opened by a `[` alone; `own`, whether they do (#1576). */
    | { readonly slot: null; readonly field: FieldOf; readonly own: boolean; readonly lead: '' | '@' }
  )

const CLOSED: FormulaAssistSnapshot = { picker: null, signature: null, slot: null }

/**
 * Where a store reads and writes: its editor alone by default; a sentence's
 * open formula reads its body and writes into the row's editor, `host`, with
 * `lead` (`=`) before the body's text. `title`: the formula is a tag's text
 * formula (backlog #31, D2), whose words leave out what it refuses.
 */
export interface FormulaAssistPlace {
  readonly host?: HTMLElement
  readonly lead?: string
  readonly title?: boolean
}

export class FormulaAssist {
  private snapshot: FormulaAssistSnapshot = CLOSED
  private readonly listeners = new Set<() => void>()
  /** After a pick or an Esc, nothing opens until the next input. */
  private shut = false
  private open: Open | null = null
  /** The canonical text and the visible text as last read, and the visible caret. */
  private text = ''
  private shown = ''
  private caretShown = 0
  private nodes: readonly FormulaCandidate[] = []
  private fields: readonly FormulaFieldCandidate[] = []
  /** Why the node the brackets read isn't there (#1576): the empty list's words. */
  private missing: string | null = null
  /** What `nodes` answer, and what was last asked. */
  private answeredFor: string | null = null
  private askedFor: string | null = null
  private sequence = 0
  private highlight = 0
  private previews = new Map<string, FormulaPreview>()
  private nodeTimer: ReturnType<typeof setTimeout> | null = null
  private previewTimer: ReturnType<typeof setTimeout> | null = null
  /** Where a `]` typed before the list answered goes, a visible offset; null with none held. */
  private held: number | null = null
  private reading = false
  /** The editor that takes the inserts and the focus, and whose visible offsets the snapshot gives. */
  private readonly host: HTMLElement
  /** What the text read starts with before the editor's own: a sentence's formula's `=`. */
  private readonly lead: string
  /** A tag's text formula: its words are those it takes. */
  private readonly title: boolean

  constructor(
    private readonly el: HTMLElement,
    private readonly self: string,
    private readonly calls: FormulaAssistCalls = CALLS,
    private readonly options: () => FormulaOptions = workspaceFormulaOptions,
    place: FormulaAssistPlace = {},
  ) {
    this.host = place.host ?? el
    this.lead = place.lead ?? ''
    this.title = place.title === true
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): FormulaAssistSnapshot => this.snapshot

  /**
   * Read the editor after an input (`typed`) or a caret move. Only an input
   * opens the picker; a caret move keeps it while the caret stays in the word
   * or the `@query` it opened on, and closes it otherwise.
   */
  read(typed: boolean): void {
    this.reading = true
    try {
      this.readNow(typed)
    } finally {
      this.reading = false
    }
  }

  private readNow(typed: boolean): void {
    // An input lands after a held `]`, as it was typed after it.
    if (typed) this.releaseBracket(false)
    const { caret, options, place, at, atSlot, open } = this.readEditor()
    if (typed) this.shut = false
    const keep = open !== null && !this.shut && (typed || (this.open !== null && this.open.from === open.from && this.open.at === open.at))
    this.setOpen(keep ? open : null)
    const call = place.call
    const signature = call === null ? undefined : FORMULA_SIGNATURES.find((f) => f.name === call.name)
    this.publish({
      signature:
        signature === undefined || call === null
          ? null
          : { parts: signatureParts(signature, call.arg, options.separator), anchor: this.toShown(call.from, caret) },
      slot: collapsed() ? (at !== null ? atSlot : place.slot) : null,
    })
    // Typing is no rest: a sum still waiting for the highlight to rest waits again from this key.
    const picker = this.snapshot.picker
    if (typed && this.previewTimer !== null && picker !== null) this.askPreview(picker)
  }

  /** ↓ or ↑: the highlight moves, held at the first and the last row. */
  move(by: 1 | -1): void {
    const picker = this.snapshot.picker
    if (picker === null || picker.rows.length === 0) return
    this.setHighlight(Math.min(picker.rows.length - 1, Math.max(0, picker.highlight + by)))
  }

  /** The pointer over a row. */
  hover(index: number): void {
    this.setHighlight(index)
  }

  /**
   * The picker's keys (2.7): true when the picker took the key. ↓ and ↑ move
   * the highlight; Enter and Tab put the highlighted row in; Esc closes it
   * and keeps the word. Every other key, and every key with the picker shut,
   * is the row's.
   */
  key(key: string, shift: boolean): boolean {
    this.releaseBracket(false)
    if (this.snapshot.picker !== null && ROW_KEYS.has(key)) this.followCaret()
    const picker = this.snapshot.picker
    if (picker === null) return false
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      this.move(key === 'ArrowDown' ? 1 : -1)
      return true
    }
    if (key === 'Escape') {
      this.dismiss()
      return true
    }
    if ((key === 'Enter' || (key === 'Tab' && !shift)) && picker.rows.length > 0) return this.pick(picker.highlight)
    if (key === ']' && picker.field) {
      if (!picker.answered && picker.query !== '') {
        this.held = this.caretShown
        return true
      }
      const exact = exactField(picker.rows, picker.query)
      return exact >= 0 && this.pick(exact)
    }
    return false
  }

  /**
   * Read the caret before a key acts on the list: `selectionchange` is a task
   * of its own, so a key pressed right after an arrow can arrive first
   * (backlog #1995). A caret gone from the editor's text has no word to list.
   */
  private followCaret(): void {
    const at = window.getSelection()?.anchorNode
    if (at != null && this.el.contains(at)) {
      this.read(false)
      return
    }
    this.setOpen(null)
    this.publish({})
  }

  /**
   * A held `]` goes in: with `pick`, once the list has answered, as a pick of
   * the property it names exactly when it names one; otherwise as typed, where
   * it was typed. An editor that lost the focus drops it: putting it in would
   * take the focus back.
   */
  private releaseBracket(pick: boolean, reread = true): void {
    const at = this.held
    if (at === null) return
    this.held = null
    const picker = this.snapshot.picker
    const exact = pick && picker?.field === true ? exactField(picker.rows, picker.query) : -1
    if (exact >= 0 && this.pick(exact)) return
    if (document.activeElement !== this.host) return
    insertInto(this.host, { content: ']', from: at, to: at })
    // Read as it stands now, the brackets closed, unless a read is under way.
    if (reread && !this.reading) this.read(false)
  }

  /** Put row `index` in, over the word or the `@query`; the picker shuts until the next input. */
  pick(index: number): boolean {
    const row = this.snapshot.picker?.rows[index]
    const open = this.open
    if (row === undefined || open === null) return false
    const from = this.toShown(open.from, open.caret)
    const content = pickContent(row, this.text.slice(open.end), open.field === null ? '' : open.lead)
    // What a pick replaces past the caret goes with it: a word's letters, or the property already in the brackets, its label.
    insertInto(this.host, { content: content.text, from, to: this.caretShown + visibleLength(this.text.slice(open.caret, open.end)) })
    if (content.caret !== undefined) setCursorAt(this.host, from + content.caret)
    this.dismiss()
    return true
  }

  /**
   * Pointing (2.9): a link to `id` at the caret, or its sum, over the word
   * or the `@query` typed there if any, as a pick of that node puts it in.
   * The picker closes; the place is then filled, so the slot goes and
   * pointing disarms.
   */
  point(id: string, label: string, as: FormulaFitAs): void {
    const { caret, open } = this.readEditor()
    insertInto(this.host, { content: nodeContent(id, label, as), from: this.toShown(open?.from ?? caret, caret), to: this.caretShown })
    this.dismiss()
    this.read(false)
  }

  /** Esc: the picker closes, the word stays, and nothing opens until the next input. */
  dismiss(): void {
    this.shut = true
    this.setOpen(null)
    this.publish({})
  }

  /** The editor lost the focus: the picker and the signature go. */
  blur(): void {
    this.setOpen(null)
    this.publish({ signature: null, slot: null })
  }

  /** The editor is gone: no call answers into the store after it. */
  dispose(): void {
    this.setOpen(null)
    this.listeners.clear()
  }

  /** The editor's text and caret as they stand, and what is open at the caret, whether or not the picker shows it. */
  private readEditor() {
    const { head, tail } = splitAtCursor(this.el)
    this.text = this.lead + head + tail
    this.shown = this.host.textContent
    this.caretShown = getCursorOffset(this.host)
    const caret = this.lead.length + head.length
    const options = this.options()
    const place = formulaSlotAt(this.text, caret, options)
    const { at, atSlot } = atQuery(this.text, caret, options)
    const body = splitFormula(this.text)
    // Straight after the formula's `=`, before any letter: the picker lists everything that fits, as a word's first letter narrows it.
    const bare = body !== null && caret >= body.bodyFrom && this.text.slice(body.bodyFrom, caret).trim() === ''
    // A bare caret stands for an empty word there, so the list opens whole.
    const word = place.word ?? (bare ? { from: caret, end: caret, text: '' } : null)
    const open = place.field === null ? openAt(word, place.slot, at, atSlot, caret) : fieldOpen(this.text, place.field, caret)
    return { caret, options, place, at, atSlot, open }
  }

  /** The visible offset of `from`, a canonical offset at or before `caret`, counted back from the visible caret; never into the lead, which the editor doesn't hold. */
  private toShown(from: number, caret: number): number {
    let need = visibleLength(this.text.slice(Math.max(from, this.lead.length), caret))
    let i = this.caretShown
    while (need > 0 && i > 0) {
      i--
      if (this.shown[i] !== ZWSP) need--
    }
    return i
  }

  private setOpen(open: Open | null): void {
    const was = this.open
    // A held `]` goes in as typed as the list closes, read again by the caller.
    if (open === null) this.releaseBracket(false, false)
    this.open = open
    if (open === null) {
      this.stopCalls()
      this.nodes = []
      this.fields = []
      this.missing = null
      this.answeredFor = null
      this.askedFor = null
      this.previews = new Map()
      this.highlight = 0
      return
    }
    const asked = askKey(open)
    // A word typed in another place, or after an `@` alone, shows no node found for the last one.
    if (was === null || placeKey(was) !== placeKey(open) || was.at !== open.at || (was.query === '' && open.query !== '')) {
      this.nodes = []
      this.fields = []
      this.missing = null
      this.answeredFor = null
    }
    if (was?.query !== open.query || was.from !== open.from) this.highlight = 0
    if (this.askedFor !== asked) this.ask(open, asked)
  }

  private ask(open: Open, asked: string): void {
    this.askedFor = asked
    if (this.nodeTimer !== null) clearTimeout(this.nodeTimer)
    this.nodeTimer = null
    const sequence = ++this.sequence
    const answer = (fill: () => void) => {
      // An answer to an older query is dropped.
      if (sequence !== this.sequence) return
      fill()
      this.answeredFor = asked
      this.publish({})
      this.releaseBracket(true)
    }
    const send = () => {
      this.nodeTimer = null
      const call =
        open.field === null
          ? this.calls.candidates({ self: this.self, query: open.query, slot: open.slot, ...(open.tags === true ? { tags: true } : {}) }).then((found) => {
              answer(() => (this.nodes = found))
            })
          : this.calls.fields({ self: this.self, of: open.field, own: open.own, query: open.query }).then((found) => {
              answer(() => {
                this.fields = found.fields
                this.missing = found.missing ?? null
              })
            })
      call.catch(() => {
        // why: the picker keeps the rows it shows; the next key asks again. A held `]` goes in as typed.
        if (sequence === this.sequence) this.releaseBracket(false)
      })
    }
    // A node's properties are a few reads: asked at once, so a `]` typed on a name finds it.
    if ((open.at && open.query === '') || open.field !== null) send()
    else this.nodeTimer = setTimeout(send, FORMULA_ASSIST_PAUSE_MS)
  }

  private stopCalls(): void {
    this.sequence++
    if (this.nodeTimer !== null) clearTimeout(this.nodeTimer)
    if (this.previewTimer !== null) clearTimeout(this.previewTimer)
    this.nodeTimer = null
    this.previewTimer = null
  }

  private setHighlight(index: number): void {
    const picker = this.snapshot.picker
    if (picker === null || index === picker.highlight || index < 0 || index >= picker.rows.length) return
    this.highlight = index
    this.publish({})
  }

  /** The highlighted row's sum, after the highlight rests. */
  private askPreview(picker: FormulaAssistPicker): void {
    if (this.previewTimer !== null) clearTimeout(this.previewTimer)
    this.previewTimer = null
    const row = picker.rows[picker.highlight]
    const open = this.open
    const body = row === undefined || open?.slot == null ? null : previewBody(row, open.slot)
    if (row === undefined || body === null || this.previews.has(row.key)) return
    const sequence = this.sequence
    const previews = this.previews
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null
      this.calls
        .preview({ self: this.self, body })
        .then((preview) => {
          if (sequence !== this.sequence || previews !== this.previews) return
          previews.set(row.key, preview)
          this.publish({})
        })
        .catch(() => {
          // why: the row shows its count alone.
        })
    }, FORMULA_ASSIST_PAUSE_MS)
  }

  private publish(change: Partial<Pick<FormulaAssistSnapshot, 'signature' | 'slot'>>): void {
    const was = this.snapshot
    const picker = this.pickerNow(was.picker)
    const signature = 'signature' in change ? sameSignature(was.signature, change.signature ?? null) : was.signature
    const slot = 'slot' in change ? sameSlot(was.slot, change.slot ?? null) : was.slot
    if (picker === was.picker && signature === was.signature && slot === was.slot) return
    this.snapshot = { picker, signature, slot }
    if (picker !== null && (picker.highlight !== was.picker?.highlight || picker.rows !== was.picker.rows)) this.askPreview(picker)
    for (const listener of this.listeners) listener()
  }

  /** The picker as the state holds it, `was` itself when nothing it shows changed. */
  private pickerNow(was: FormulaAssistPicker | null): FormulaAssistPicker | null {
    const open = this.open
    if (open === null) return null
    const words = open.at || open.slot === null ? [] : wordRows(open.query, open.slot, this.options().separator, this.title)
    const nodes = open.field === null ? inGroups(this.nodes).map(nodeRow) : this.fields.map(fieldRow)
    const rows = [...words, ...nodes]
    const field = open.field !== null
    if (rows.length === 0 && !open.at && !field) return null
    const now: FormulaAssistPicker = {
      at: open.at,
      field,
      every: open.field === 'all',
      query: open.query.trim(),
      anchor: this.toShown(open.from, open.caret),
      rows: sameRows(was?.rows ?? [], rows) ? (was?.rows ?? rows) : rows,
      words: words.length,
      highlight: Math.min(this.highlight, Math.max(0, rows.length - 1)),
      answered: this.answeredFor === this.askedFor,
      missing: field ? this.missing : null,
      previews: this.previews,
    }
    return was !== null && samePicker(was, now) ? was : { ...now, previews: new Map(this.previews) }
  }
}

/** Whether a picker shows what `now` does: its rows, its place, its highlight and its sums as many. */
function samePicker(was: FormulaAssistPicker, now: FormulaAssistPicker): boolean {
  return (
    was.at === now.at &&
    was.field === now.field &&
    was.every === now.every &&
    was.query === now.query &&
    was.anchor === now.anchor &&
    was.highlight === now.highlight &&
    was.answered === now.answered &&
    was.missing === now.missing &&
    was.previews.size === now.previews.size &&
    was.rows === now.rows
  )
}

/** A tag as the fit rule reads it: where a tag fits, a `#` opens the tags (#1576). */
const TAG_FIT = { cell: 'text', rows: 0, search: false, tag: true } as const

/**
 * The `@` or the `#` the caret is typing after, whichever is nearer, with
 * the place it stands at: a `#` only where a tag fits, such as ANCESTOR's
 * argument or a list's place (#1576); elsewhere it is a character.
 */
function atQuery(text: string, caret: number, options: FormulaOptions): { at: FormulaAtQuery | null; atSlot: FormulaSlotShape | null } {
  const mention = formulaAtQuery(text, caret, options.separator)
  const hash = formulaAtQuery(text, caret, options.separator, '#')
  const hashSlot = hash === null ? null : formulaSlotAt(text, hash.index, options).slot
  if (hash !== null && hashSlot !== null && fitAs(TAG_FIT, hashSlot) !== null && (mention === null || hash.index > mention.index)) {
    return { at: hash, atSlot: hashSlot }
  }
  return { at: mention, atSlot: mention === null ? null : formulaSlotAt(text, mention.index, options).slot }
}

/** What is open at the caret: an `@query` at an open place, else a word typed at one. */
function openAt(
  word: { readonly from: number; readonly end: number; readonly text: string } | null,
  slot: FormulaSlotShape | null,
  at: FormulaAtQuery | null,
  atSlot: FormulaSlotShape | null,
  caret: number,
): Open | null {
  if (at !== null) {
    if (atSlot === null) return null
    return { at: true, from: at.index, caret, end: caret, query: at.query, slot: atSlot, field: null, ...(at.tags === true ? { tags: true as const } : {}) }
  }
  if (word === null || slot === null) return null
  return { at: false, from: word.from, caret, end: word.end, query: word.text, slot, field: null }
}

/**
 * Inside a field's brackets: the name typed since `[` or `[@`, past any
 * spaces, which a pick replaces, with the property's link the brackets
 * already hold after the caret, as a reference's chip opened in place holds
 * it (backlog #1640).
 */
function fieldOpen(text: string, field: NonNullable<FormulaCaret['field']>, caret: number): Open {
  let from = text.lastIndexOf('[', caret - 1) + 1
  const marked = text[from] === '@'
  if (marked) from++
  while (from < caret && /\s/u.test(text[from] ?? '')) from++
  const held = linkSpans(text).find(([start]) => start === caret)
  return {
    at: false,
    from,
    caret,
    end: held !== undefined && text[held[1]] === ']' ? held[1] : caret,
    query: field.word,
    slot: null,
    field: field.of,
    own: field.own,
    // One node's own is written `[@…]` whatever opened the brackets, so the stored text says which (#1576, D10).
    lead: field.own && !marked ? '@' : '',
  }
}

function collapsed(): boolean {
  return window.getSelection()?.isCollapsed ?? true
}

/** How many characters of the editor's visible text `text` takes: a link its label's. */
function visibleLength(text: string): number {
  let length = text.length
  for (const [start, end] of linkSpans(text)) length += contentToVisibleText(text.slice(start, end)).length - (end - start)
  return length
}

function slotKey(slot: FormulaSlotShape): string {
  return `${slot.shape}:${slot.takes}`
}

/** The place a word is typed at: a slot's shape, or whose properties the brackets read. */
function placeKey(open: Open): string {
  if (open.field === null) return slotKey(open.slot)
  return `field:${open.own ? '@' : ''}${typeof open.field === 'string' ? open.field : JSON.stringify(open.field)}`
}

function askKey(open: Open): string {
  return `${open.at ? '@' : ''}${open.field === null && open.tags === true ? '#' : ''}${placeKey(open)}:${open.query}`
}

function wordRows(word: string, slot: FormulaSlotShape, separator: ';' | ',', title: boolean): FormulaAssistRow[] {
  return wordCandidates(word, slot, title).map((c): FormulaAssistRow => {
    if (c.kind === 'word') {
      const description = title && c.name === 'THIS' ? FORMULA_TITLE_THIS_WORDS : FORMULA_WORD_WORDS[c.name as keyof typeof FORMULA_WORD_WORDS]
      return { kind: 'word', key: `w:${c.name}`, name: c.name, description }
    }
    const signature = FORMULA_SIGNATURES.find((f) => f.name === c.name)
    return {
      kind: 'function',
      key: `f:${c.name}`,
      name: c.name,
      signature:
        signature === undefined
          ? c.name
          : signatureParts(signature, -1, separator)
              .map((p) => p.text)
              .join(''),
      description: FORMULA_FUNCTION_WORDS[c.name] ?? '',
    }
  })
}

function nodeRow(candidate: FormulaCandidate): FormulaAssistRow {
  return { kind: 'node', key: `n:${candidate.as}:${candidate.id}`, candidate }
}

function fieldRow(candidate: FormulaFieldCandidate): FormulaAssistRow {
  return { kind: 'field', key: `p:${candidate.id}`, candidate }
}

/** A node row's group, in the list's order: a property's own formula's properties, nodes, then tags, then the near rows. */
function nodeGroup(c: FormulaCandidate): number {
  if (c.as === 'field') return -1
  return c.near === true ? 2 : c.tag === true ? 1 : 0
}

/**
 * The main process's candidates in their groups, each group in its order;
 * the tags ahead of the nodes when it ranked a tag first, its own block named
 * by what is typed (backlog #1567), so the row a person means is highlighted.
 */
function inGroups(nodes: readonly FormulaCandidate[]): FormulaCandidate[] {
  const tagFirst = nodes.find((c) => c.as !== 'field')?.tag === true
  const group = (c: FormulaCandidate) => (tagFirst && nodeGroup(c) === 1 ? -0.5 : nodeGroup(c))
  return [...nodes].sort((a, b) => group(a) - group(b))
}

/** The property row whose name is exactly what is typed, case and accents aside; -1 with none. */
function exactField(rows: readonly FormulaAssistRow[], query: string): number {
  const typed = typedWords(query)
  return rows.findIndex((row) => row.kind === 'field' && wordMatchOf(searchWords(row.candidate.name), typed) === WordMatch.Exactly)
}

function sameRows(a: readonly FormulaAssistRow[], b: readonly FormulaAssistRow[]): boolean {
  if (a.length !== b.length) return false
  return a.every((row, i) => {
    const other = b[i]
    if (other?.key !== row.key) return false
    if (row.kind === 'node') return other.kind === 'node' && row.candidate === other.candidate
    return row.kind !== 'field' || (other.kind === 'field' && row.candidate === other.candidate)
  })
}

function sameSignature(was: FormulaAssistSnapshot['signature'], now: FormulaAssistSnapshot['signature']): FormulaAssistSnapshot['signature'] {
  if (was === null || now === null) return now
  const text = (s: NonNullable<FormulaAssistSnapshot['signature']>) =>
    `${String(s.anchor)}|${s.parts.map((p) => (p.current === true ? `*${p.text}` : p.text)).join('')}`
  return text(was) === text(now) ? was : now
}

function sameSlot(was: FormulaSlotShape | null, now: FormulaSlotShape | null): FormulaSlotShape | null {
  return was !== null && now !== null && slotKey(was) === slotKey(now) ? was : now
}

/** A row's link: a node's, its label escaped as the file writes it. */
function linkOf(candidate: FormulaCandidate): string {
  return formatOrgLink(candidate.id, candidate.label)
}

/** What a node puts in, picked or pointed at: its link, the sum of it, or, a property, its value on each node. */
function nodeContent(id: string, label: string, as: FormulaFitAs): string {
  const link = formatOrgLink(id, label)
  if (as === 'field') return `[@${link}]`
  return as === 'sum' ? `SUM(${link})` : link
}

/**
 * What a pick of `row` puts in (2.7), and where the caret goes in it when not
 * at its end: a function's name and `(`, or its name alone before a `(`
 * already there, the caret after that `(`; a word in capitals; a link; a sum
 * of a link; a property's link and `]`, or its link alone before a `]`
 * already there, the caret after that `]` (a visible offset: the link
 * counts as its label), with `lead`, the `@` its brackets lack, before it.
 */
function pickContent(row: FormulaAssistRow, after: string, lead: '' | '@'): { text: string; caret?: number } {
  if (row.kind === 'function') return after.startsWith('(') ? { text: row.name, caret: row.name.length + 1 } : { text: `${row.name}(` }
  if (row.kind === 'word') return { text: row.name }
  if (row.kind === 'field') {
    // A property's link and the `]` that closes its brackets, or the caret past the one already there.
    const link = lead + formatOrgLink(row.candidate.id, row.candidate.name)
    return after.trimStart().startsWith(']') ? { text: link, caret: visibleLength(link) + 1 + after.length - after.trimStart().length } : { text: `${link}]` }
  }
  return { text: nodeContent(row.candidate.id, row.candidate.label, row.candidate.as) }
}

/**
 * The formula whose value is a row's sum, when the row is a list (2.3): a
 * word that stands for one (SIBLINGS and ANCESTORS among them, FX6), a node
 * summed or taken as its rows. Null for a row taken as a value, and for one
 * taken as a node (D10), which is read for no value.
 */
function previewBody(row: FormulaAssistRow, slot: FormulaSlotShape): string | null {
  if (row.kind === 'word') return FORMULA_LIST_WORDS.has(row.name as FormulaWord) ? `SUM(${row.name})` : null
  if (row.kind === 'function' || row.kind === 'field') return null
  const c = row.candidate
  if (c.as === 'field') return null
  return c.as === 'sum' || (c.value === undefined && slot.shape !== 'value' && slot.shape !== 'node') ? `SUM(${linkOf(c)})` : null
}
