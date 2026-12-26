// Pointing (FX3, docs/plans/fx3-picking-and-pointing.md 2.9, design-system
// D150): while the caret is in a formula at a place that takes a value, a
// press on another row on screen puts a link to that row's node at the caret,
// and the caret stays in the formula. Once the place is filled, a press is an
// ordinary press again.
//
// It has no state of its own about the formula: it reads the place under the
// caret from the formula editor's store (`lib/formula-assist.ts`, the
// snapshot's `slot`), and puts the node in through the store's `point`. Its
// listeners sit on `window` in the capture phase while the editor has the
// focus (`hooks/useFormulaAssist.ts` attaches and detaches it), so a press
// that links is stopped before any row, the selection, the marquee or the
// drag sees it. What fits is the main process's one rule (`formula_fits`),
// asked for the node under the pointer as the pointer moves onto it, and kept
// for the place's shape and takes. Only a move of the pointer asks: typing
// with the pointer at rest makes no call, whatever moves under it. The node that fits under the pointer is framed
// (`.is-pointing-target`), set on the element: no React state.
//
// In a property's own formula a press on a property's row, or on one node's
// value of it, puts in the property read on each node, `[@link]`, named by
// the main process's answer (backlog #1556).

import { flattenOrgLabel } from '@aleph/org'
import { labelOf, type FormulaPointFit, type FormulaSlotShape } from '@aleph/shared'
import type { FormulaAssist } from './formula-assist.js'
import { formulaFits } from './formula-ipc.js'
import { getBlock } from './ipc.js'

/** The frame and the cursor a node that fits takes under the pointer. */
export const POINTING_TARGET_CLASS = 'is-pointing-target'

/** What a press keeps as its own, pointing or not: controls, chips, the task box, the References badge, every overlay and toolbar. */
const ORDINARY =
  'button, input, textarea, select, label, [role="button"], [role="checkbox"], .block-tag, .block-tags-inline, .task-checkbox, .block-reference-count, .attachment-image-thumb, .overlay-surface'

/** A node a press would link, and the element that shows it. */
export interface PointedNode {
  readonly el: HTMLElement
  readonly id: string
}

/**
 * What a press on `target` points at, the formula being edited in `editor`
 * (2.9's table): any row's bullet, which folds as ever with the caret kept;
 * a node, by its link, its row's pill, its row's text or its page's title;
 * or nothing, for every other press and for the formula's own row.
 */
export function pointedAt(target: EventTarget | null, editor: HTMLElement): PointedNode | 'bullet' | null {
  if (!(target instanceof Element)) return null
  if (target.closest('.outline-item-bullet') !== null) return 'bullet'
  if (target.closest(ORDINARY) !== null) return null
  const title = pageTitleAt(target)
  if (title !== null) return title.page.contains(editor) ? null : node(title.shown, title.page.dataset.blockId)
  const row = target.closest<HTMLElement>('.outline-item-row[data-row-block-id]')
  if (row === null || row.contains(editor)) return null
  const pill = target.closest<HTMLElement>('[data-pill-widget]')
  // A row that is one pill is framed as a row is, by its text cell.
  if (pill !== null && row.contains(pill)) {
    return node(
      pill.closest<HTMLElement>('.block-title-cell') ?? pill,
      pill.querySelector<HTMLElement>('[data-link-id]')?.dataset.linkId ?? row.dataset.rowBlockId,
    )
  }
  const link = target.closest<HTMLElement>('.inline-link[data-link-id]')
  if (link !== null && row.contains(link)) return node(link, link.dataset.linkId)
  const cell = target.closest<HTMLElement>('.block-title-cell')
  return cell !== null && row.contains(cell) ? node(cell, row.dataset.rowBlockId) : null
}

/**
 * The page title `target` is in: the element naming the page, and the one that
 * shows it, which for a formula's page at rest is its name and value (#1493).
 */
function pageTitleAt(target: Element): { page: HTMLElement; shown: HTMLElement } | null {
  const atRest = target.closest<HTMLElement>('.hoist-title-run > .formula-rest')
  const page =
    atRest === null
      ? target.closest<HTMLElement>('.hoist-title[data-block-id]')
      : (atRest.parentElement?.querySelector<HTMLElement>(':scope > .hoist-title[data-block-id]') ?? null)
  return page === null ? null : { page, shown: atRest ?? page }
}

function node(el: HTMLElement, id: string | undefined): PointedNode | null {
  return id === undefined || id === '' ? null : { el, id }
}

/** A primary press with the mouse and no modifier: any other is ordinary, the way to click as usual without leaving the formula. */
function plain(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (!('pointerType' in e) || e.pointerType === 'mouse')
}

/** The calls pointing makes; tests give their own. */
export interface FormulaPointingCalls {
  readonly fits: typeof formulaFits
  /** The label a link to `id` takes, as the picker's candidates are labelled (`labelOf`). */
  readonly label: (id: string) => Promise<string>
}

const CALLS: FormulaPointingCalls = {
  fits: formulaFits,
  label: async (id) => {
    const block = await getBlock(id)
    return labelOf(block.content, block.kind, flattenOrgLabel)
  },
}

const slotKey = (slot: FormulaSlotShape): string => `${slot.shape}:${slot.takes}`

/** Pointing for one formula editor, while it has the focus. */
export class FormulaPointing {
  /** How each node asked fits the place `fitsFor` names; null when it doesn't. */
  private readonly fits = new Map<string, FormulaPointFit | null>()
  private readonly asking = new Set<string>()
  private fitsFor: string | null = null
  /** The node under the pointer, and the element framed. */
  private over: PointedNode | null = null
  private framed: HTMLElement | null = null
  /** This press linked: its mousedown and its click are stopped too. */
  private pressed = false
  private stopStore: (() => void) | null = null

  constructor(
    private readonly editor: HTMLElement,
    private readonly self: string,
    private readonly assist: Pick<FormulaAssist, 'getSnapshot' | 'subscribe' | 'point'>,
    private readonly calls: FormulaPointingCalls = CALLS,
  ) {}

  /** The editor took the focus. */
  attach(): void {
    if (this.stopStore !== null) return
    window.addEventListener('pointermove', this.onMove, true)
    window.addEventListener('pointerdown', this.onPointerDown, true)
    window.addEventListener('mousedown', this.onMouseDown, true)
    window.addEventListener('click', this.onClick, true)
    this.stopStore = this.assist.subscribe(this.refresh)
  }

  /** The editor lost the focus, or is gone. */
  detach(): void {
    window.removeEventListener('pointermove', this.onMove, true)
    window.removeEventListener('pointerdown', this.onPointerDown, true)
    window.removeEventListener('mousedown', this.onMouseDown, true)
    window.removeEventListener('click', this.onClick, true)
    this.stopStore?.()
    this.stopStore = null
    this.over = null
    this.pressed = false
    this.frame(null)
  }

  /** How `id` fits the place under the caret: undefined while not answered (asked when `ask`), null when it doesn't or nothing can go there. */
  private fitOf(id: string, ask = false): FormulaPointFit | null | undefined {
    const slot = this.assist.getSnapshot().slot
    if (slot === null) return null
    const key = slotKey(slot)
    if (key !== this.fitsFor) {
      this.fits.clear()
      this.asking.clear()
      this.fitsFor = key
    }
    if (ask && !this.fits.has(id) && !this.asking.has(id)) this.ask(id, slot, key)
    return this.fits.get(id)
  }

  private ask(id: string, slot: FormulaSlotShape, key: string): void {
    this.asking.add(id)
    this.calls
      .fits({ self: this.self, slot, ids: [id] })
      .then((answer) => {
        if (key !== this.fitsFor) return
        this.asking.delete(id)
        this.fits.set(id, answer[id] ?? null)
        this.refresh()
      })
      .catch(() => {
        // why: a press on it stays ordinary; the next pass over it asks again.
        if (key === this.fitsFor) this.asking.delete(id)
      })
  }

  /** Frame the node under the pointer when it fits the place under the caret, as far as the answers held tell: at each move, each answer and each change of the place. */
  private readonly refresh = (ask = false): void => {
    const over = this.over
    const fits = over !== null && over.el.isConnected && this.fitOf(over.id, ask) != null
    this.frame(fits ? over.el : null)
  }

  private frame(el: HTMLElement | null): void {
    if (el === this.framed) return
    this.framed?.classList.remove(POINTING_TARGET_CLASS)
    el?.classList.add(POINTING_TARGET_CLASS)
    this.framed = el
  }

  private readonly onMove = (e: PointerEvent): void => {
    const at = e.pointerType === 'mouse' ? pointedAt(e.target, this.editor) : null
    this.over = at === 'bullet' ? null : at
    this.refresh(true)
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.pressed = false
    if (!plain(e)) return
    const at = pointedAt(e.target, this.editor)
    if (at === null || at === 'bullet') return
    const fit = this.fitOf(at.id)
    // A node whose answer hasn't come is pressed as ever.
    if (fit == null) return
    e.preventDefault()
    e.stopPropagation()
    this.pressed = true
    void this.link(at.id, fit)
  }

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (this.pressed) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    // A bullet folds as ever, and the focus stays in the formula.
    if (plain(e) && this.assist.getSnapshot().slot !== null && pointedAt(e.target, this.editor) === 'bullet') e.preventDefault()
  }

  private readonly onClick = (e: MouseEvent): void => {
    if (!this.pressed) return
    this.pressed = false
    e.preventDefault()
    e.stopPropagation()
  }

  private async link(id: string, fit: FormulaPointFit): Promise<void> {
    // A property goes in by its own link, named by the answer: the node pressed may be one node's value of it.
    if (fit.as === 'field') {
      this.assist.point(fit.id, fit.name, 'field')
      return
    }
    const label = await this.calls.label(id).catch(() => {
      // why: a node that can't be read is linked by nothing; the press is spent.
      return null
    })
    // The focus left while the label was read: the press is spent.
    if (label === null || this.stopStore === null || document.activeElement !== this.editor) return
    this.assist.point(id, label, fit.as)
  }
}
