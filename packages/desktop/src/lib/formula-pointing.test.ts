// Pointing (FX3, docs/plans/fx3-picking-and-pointing.md 2.9): what a press
// points at, when it links and when it stays ordinary, the frame under the
// pointer, and that only a move of the pointer asks what fits; in a
// property's own formula, a property pointed at goes in as `[@…]` (backlog
// #1556). Every example is invented.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FormulaFitAs, FormulaPointFit, FormulaSlotShape } from '@aleph/shared'
import type { FormulaAssistSnapshot } from './formula-assist.js'
import { FormulaPointing, POINTING_TARGET_CLASS, pointedAt, type FormulaPointingCalls } from './formula-pointing.js'

/** The formula's own block, as the page below names it. */
const SELF = 'self-0000'
const NUMBER: FormulaSlotShape = { shape: 'value', takes: 'number' }

/** A page: the formula's row, a number row, a prose row holding a link, a row that is one pill, and the page's title. */
function page(): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = `
    <div class="hoist-title" data-block-id="page-1">Budget</div>
    <div class="outline-item-row" data-row-block-id="self-0000">
      <span class="outline-item-bullet"></span>
      <div class="block-title-cell"><div class="block-editor-input" contenteditable="true" data-block-id="self-0000">=SUM(</div></div>
    </div>
    <div class="outline-item-row" data-row-block-id="n1">
      <span class="outline-item-bullet"><svg><circle></circle></svg></span>
      <div class="block-title-cell"><div class="block-editor-input" contenteditable="true" data-block-id="n1">12.40</div>
        <span class="block-tags-inline"><span class="block-tag">bills</span></span></div>
      <button class="block-reference-count">2</button>
    </div>
    <div class="outline-item-row" data-row-block-id="n2">
      <div class="block-title-cell"><div class="block-editor-input" contenteditable="true" data-block-id="n2">Weekend with <span class="inline-link" data-link-id="n9">Summer trip</span></div></div>
    </div>
    <div class="outline-item-row" data-row-block-id="n3">
      <div class="block-title-cell"><div data-pill-widget="" data-block-id="n3"><span class="clone-pill"><span class="inline-link" data-link-id="n8">Groceries</span></span></div></div>
    </div>`
  document.body.appendChild(root)
  return root
}

const $ = (root: HTMLElement, selector: string): HTMLElement => {
  const el = root.querySelector<HTMLElement>(selector)
  if (el === null) throw new Error(`no ${selector}`)
  return el
}

/** A pointer event as the Mac's mouse sends it; jsdom has no `PointerEvent`. */
function pointer(type: string, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
  Object.defineProperty(e, 'pointerType', { value: 'mouse' })
  return e
}

/** A press on `target` as the browser sends it: pointerdown, mousedown, click. What each listener left. */
function press(target: HTMLElement, init: MouseEventInit = {}) {
  const heard: string[] = []
  const hear = (e: Event) => heard.push(e.type)
  for (const type of ['pointerdown', 'mousedown', 'click']) document.addEventListener(type, hear)
  const down = pointer('pointerdown', init)
  target.dispatchEvent(down)
  const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init })
  target.dispatchEvent(mouse)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
  target.dispatchEvent(click)
  for (const type of ['pointerdown', 'mousedown', 'click']) document.removeEventListener(type, hear)
  return { heard, prevented: [down.defaultPrevented, mouse.defaultPrevented, click.defaultPrevented] }
}

let root: HTMLElement
let editor: HTMLElement
let slot: FormulaSlotShape | null
let listeners: Set<() => void>
let points: Array<{ id: string; label: string; as: FormulaFitAs }>
let asked: string[][]
let answers: Record<string, FormulaPointFit>
let labelled: string[]
let pointing: FormulaPointing

const store = {
  getSnapshot: (): FormulaAssistSnapshot => ({ picker: null, signature: null, slot }),
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  point: (id: string, label: string, as: FormulaFitAs) => {
    points.push({ id, label, as })
  },
}

const calls: FormulaPointingCalls = {
  fits: (args) => {
    asked.push(args.ids)
    const out: Record<string, FormulaPointFit> = {}
    for (const id of args.ids) {
      const as = answers[id]
      if (as !== undefined) out[id] = as
    }
    return Promise.resolve(out)
  },
  label: (id) => {
    labelled.push(id)
    return Promise.resolve(`label of ${id}`)
  },
}

/** The pointer moves onto `el`, and the answer to what fits comes back. */
async function moveOnto(el: HTMLElement): Promise<void> {
  el.dispatchEvent(pointer('pointermove'))
  await vi.waitFor(() => {
    expect(asked.length).toBeGreaterThan(0)
  })
  await Promise.resolve()
}

beforeEach(() => {
  root = page()
  editor = $(root, `[data-block-id="${SELF}"].block-editor-input`)
  editor.focus()
  slot = NUMBER
  listeners = new Set()
  points = []
  asked = []
  answers = { n1: { as: 'link' }, n8: { as: 'sum' }, n9: { as: 'link' }, 'page-1': { as: 'link' } }
  labelled = []
  pointing = new FormulaPointing(editor, SELF, store, calls)
  pointing.attach()
})

afterEach(() => {
  pointing.detach()
  root.remove()
})

describe('what a press points at', () => {
  it('names a row by its text, a link by its node, a pill row by the node it names (framed as a row), a title by its page', () => {
    expect(pointedAt($(root, '[data-block-id="n1"]'), editor)).toMatchObject({ id: 'n1', el: $(root, '[data-row-block-id="n1"] .block-title-cell') })
    expect(pointedAt($(root, '[data-link-id="n9"]'), editor)).toMatchObject({ id: 'n9', el: $(root, '[data-link-id="n9"]') })
    expect(pointedAt($(root, '[data-link-id="n8"]'), editor)).toMatchObject({ id: 'n8', el: $(root, '[data-row-block-id="n3"] .block-title-cell') })
    expect(pointedAt($(root, '.hoist-title'), editor)).toMatchObject({ id: 'page-1' })
  })

  it('names a formula’s page by its title at rest, its name and value standing where the text would (#1493)', () => {
    const run = document.createElement('div')
    run.className = 'hoist-title-run'
    run.innerHTML =
      '<div class="hoist-title" data-block-id="page-2">Total =SUM(ABOVE)</div><span class="formula-rest"><span class="formula-value">43.55</span></span>'
    root.appendChild(run)
    expect(pointedAt($(run, '.formula-value'), editor)).toMatchObject({ id: 'page-2', el: $(run, '.formula-rest') })
  })

  it('leaves the formula’s own row, the controls, the chips and the badge ordinary, and tells a bullet apart', () => {
    expect(pointedAt(editor, editor)).toBeNull()
    expect(pointedAt($(root, '.block-tag'), editor)).toBeNull()
    expect(pointedAt($(root, '.block-reference-count'), editor)).toBeNull()
    expect(pointedAt($(root, '[data-row-block-id="n1"] circle'), editor)).toBe('bullet')
    expect(pointedAt($(root, `[data-row-block-id="${SELF}"] .outline-item-bullet`), editor)).toBe('bullet')
  })
})

describe('a press while armed', () => {
  it('links a node that fits: its press, mousedown and click stopped, the focus kept', async () => {
    const number = $(root, '[data-block-id="n1"]')
    await moveOnto(number)
    const { heard, prevented } = press(number)
    expect(heard).toEqual([])
    expect(prevented).toEqual([true, true, true])
    await vi.waitFor(() => {
      expect(points).toEqual([{ id: 'n1', label: 'label of n1', as: 'link' }])
    })
    expect(document.activeElement).toBe(editor)
  })

  it('puts a property in as [@…] where the main process says a node stands for it, named by its answer: one node’s value of it, in a property’s own formula', async () => {
    answers.n1 = { as: 'field', id: 'def-price', name: 'price' }
    const value = $(root, '[data-block-id="n1"]')
    await moveOnto(value)
    expect(press(value).prevented).toEqual([true, true, true])
    await vi.waitFor(() => {
      expect(points).toEqual([{ id: 'def-price', label: 'price', as: 'field' }])
    })
    expect(labelled).toEqual([])
  })

  it('puts a list in as its sum where the place takes a number', async () => {
    const pill = $(root, '[data-link-id="n8"]')
    await moveOnto(pill)
    press(pill)
    await vi.waitFor(() => {
      expect(points).toEqual([{ id: 'n8', label: 'label of n8', as: 'sum' }])
    })
  })

  it('leaves a press ordinary on a node that doesn’t fit, one not answered yet, with a modifier, or with nothing to fill', async () => {
    const prose = $(root, '[data-block-id="n2"]')
    await moveOnto(prose)
    expect(press(prose).heard).toEqual(['pointerdown', 'mousedown', 'click'])
    // Not passed over first: no answer, an ordinary press.
    const title = $(root, '.hoist-title')
    expect(press(title).prevented).toEqual([false, false, false])
    const number = $(root, '[data-block-id="n1"]')
    await moveOnto(number)
    expect(press(number, { metaKey: true }).prevented).toEqual([false, false, false])
    expect(press(number, { shiftKey: true }).prevented).toEqual([false, false, false])
    slot = null
    expect(press(number).prevented).toEqual([false, false, false])
    await Promise.resolve()
    expect(points).toEqual([])
  })

  it('lets a bullet fold as ever, its mousedown’s default alone prevented so the focus stays', () => {
    const bullet = $(root, '[data-row-block-id="n1"] .outline-item-bullet')
    const { heard, prevented } = press(bullet)
    expect(heard).toEqual(['pointerdown', 'mousedown', 'click'])
    expect(prevented).toEqual([false, true, false])
  })
})

describe('the frame under the pointer', () => {
  it('frames a node that fits, none that doesn’t, and drops the frame when the place changes', async () => {
    const number = $(root, '[data-block-id="n1"]')
    const cell = $(root, '[data-row-block-id="n1"] .block-title-cell')
    await moveOnto(number)
    expect(cell.classList.contains(POINTING_TARGET_CLASS)).toBe(true)
    $(root, '[data-block-id="n2"]').dispatchEvent(pointer('pointermove'))
    await Promise.resolve()
    expect(cell.classList.contains(POINTING_TARGET_CLASS)).toBe(false)
    expect(root.querySelectorAll(`.${POINTING_TARGET_CLASS}`)).toHaveLength(0)
    await moveOnto(number)
    expect(cell.classList.contains(POINTING_TARGET_CLASS)).toBe(true)
    slot = null
    for (const listener of listeners) listener()
    expect(cell.classList.contains(POINTING_TARGET_CLASS)).toBe(false)
  })

  it('asks what fits on a move of the pointer alone, once a node for each place', async () => {
    const number = $(root, '[data-block-id="n1"]')
    await moveOnto(number)
    number.dispatchEvent(pointer('pointermove'))
    expect(asked).toEqual([['n1']])
    // The place changes as the formula is typed, the pointer at rest: nothing is asked.
    slot = { shape: 'value', takes: 'any' }
    for (const listener of listeners) listener()
    for (const listener of listeners) listener()
    expect(asked).toEqual([['n1']])
    number.dispatchEvent(pointer('pointermove'))
    expect(asked).toEqual([['n1'], ['n1']])
  })

  it('takes its listeners and its frame away with the focus', async () => {
    const number = $(root, '[data-block-id="n1"]')
    await moveOnto(number)
    pointing.detach()
    expect(root.querySelectorAll(`.${POINTING_TARGET_CLASS}`)).toHaveLength(0)
    expect(press(number).prevented).toEqual([false, false, false])
  })
})
