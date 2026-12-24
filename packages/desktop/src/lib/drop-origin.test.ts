import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetDropOrigins, recordDropOrigins, shiftDroppedRows } from './drop-origin.js'

// A box of 20 by 20 centred on (x, y).
const box = (x: number, y: number) => ({ left: x - 10, top: y - 10, width: 20, height: 20, right: x + 10, bottom: y + 10, x: x - 10, y: y - 10 }) as DOMRect

/** An `.outline-item` holding a row for `placementId` whose bullet is centred on (x, y). */
function item(placementId: string, x = 0, y = 0): HTMLElement {
  const outer = document.createElement('div')
  outer.className = 'outline-item'
  const row = document.createElement('div')
  row.className = 'outline-item-row'
  row.dataset.placementId = placementId
  const bullet = document.createElement('span')
  bullet.className = 'outline-item-bullet'
  vi.spyOn(bullet, 'getBoundingClientRect').mockReturnValue(box(x, y))
  row.appendChild(bullet)
  outer.appendChild(row)
  return outer
}

/** The drag ghost's dot, centred on (x, y). */
function ghost(x: number, y: number): HTMLElement {
  const dot = document.createElement('span')
  dot.className = 'outliner-dnd-ghost-bullet'
  vi.spyOn(dot, 'getBoundingClientRect').mockReturnValue(box(x, y))
  document.body.appendChild(dot)
  return dot
}

function container(...items: HTMLElement[]): HTMLElement {
  const el = document.createElement('div')
  for (const i of items) el.appendChild(i)
  document.body.appendChild(el)
  return el
}

afterEach(() => {
  forgetDropOrigins()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('drop origins', () => {
  it('stands the dropped row on the ghost: its bullet moves onto the dot', () => {
    ghost(110, 210)
    const row = item('do-a', 10, 60)
    const list = container(row)
    recordDropOrigins(list, ['do-a'], 0)
    expect(shiftDroppedRows(10)).toEqual([row])
    expect(row.style.translate).toBe('100px 150px')
  })

  it('serves one landing alone', () => {
    ghost(110, 210)
    const list = container(item('do-a', 10, 60))
    recordDropOrigins(list, ['do-a'], 0)
    expect(shiftDroppedRows(10)).toHaveLength(1)
    expect(shiftDroppedRows(20)).toEqual([])
  })

  it('lets a record older than a second go', () => {
    ghost(110, 210)
    const row = item('do-a', 10, 60)
    const list = container(row)
    recordDropOrigins(list, ['do-a'], 0)
    expect(shiftDroppedRows(1001)).toEqual([])
    expect(row.style.translate).toBe('')
  })

  it('leaves a row outside the container alone', () => {
    ghost(110, 210)
    const first = item('do-a', 10, 60)
    const elsewhere = item('do-b', 10, 90)
    const list = container(first)
    container(elsewhere)
    recordDropOrigins(list, ['do-a', 'do-b'], 0)
    expect(shiftDroppedRows(10)).toEqual([first])
    expect(elsewhere.style.translate).toBe('')
  })

  it('moves only the outer of two dropped rows, the inner riding on it', () => {
    ghost(110, 210)
    const outer = item('do-a', 10, 60)
    const inner = item('do-b', 30, 90)
    outer.appendChild(inner)
    const list = container(outer)
    recordDropOrigins(list, ['do-a', 'do-b'], 0)
    expect(shiftDroppedRows(10)).toEqual([outer])
    expect(inner.style.translate).toBe('')
  })

  it('shifts nothing once a refused drop forgets its record', () => {
    ghost(110, 210)
    const row = item('do-a', 10, 60)
    const list = container(row)
    recordDropOrigins(list, ['do-a'], 0)
    forgetDropOrigins()
    expect(shiftDroppedRows(10)).toEqual([])
    expect(row.style.translate).toBe('')
  })
})
