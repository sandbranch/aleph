// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { forgetPointer, pointerMoved } from './pointer-moved.js'

const at = (clientX: number, clientY: number) => ({ clientX, clientY })

function move(x: number, y: number): boolean {
  // The row's handler asks first, then the window's listener records.
  const moved = pointerMoved(at(x, y))
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }))
  return moved
}

describe('pointerMoved', () => {
  beforeEach(forgetPointer)

  it('lets the first move of a pointer never seen count', () => {
    expect(pointerMoved(at(5, 5))).toBe(true)
  })

  it('does not count a move that repeats the last coordinates', () => {
    move(10, 20)
    expect(move(10, 20)).toBe(false)
  })

  it('counts a move to new coordinates, and then a repeat of them is still', () => {
    move(10, 20)
    expect(move(11, 20)).toBe(true)
    expect(move(11, 20)).toBe(false)
    expect(move(11, 21)).toBe(true)
  })

  it('compares a list with where the pointer rested before the list opened', () => {
    move(40, 40)
    // A list opens under it: the synthetic move repeats 40,40.
    expect(pointerMoved(at(40, 40))).toBe(false)
  })
})
