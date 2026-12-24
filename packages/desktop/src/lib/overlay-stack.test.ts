// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openOverlayCount, pushOverlay } from './overlay-stack.js'

const leaves: Array<() => void> = []
const open = (fn: () => void) => {
  const l = pushOverlay(fn)
  leaves.push(l)
  return l
}
const escape = (init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(e)
  return e
}

afterEach(() => {
  for (const l of leaves.splice(0)) l()
})

describe('the overlay stack', () => {
  it('hands Escape to the topmost overlay alone', () => {
    const settings = vi.fn()
    const dialog = vi.fn()
    open(settings)
    open(dialog)
    const e = escape()
    expect(dialog).toHaveBeenCalledTimes(1)
    expect(settings).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(true)
  })

  it('gives the next Escape to the one beneath once the top has left', () => {
    const settings = vi.fn()
    const dialog = vi.fn()
    open(settings)
    const leave = open(dialog)
    escape()
    leave()
    escape()
    expect(dialog).toHaveBeenCalledTimes(1)
    expect(settings).toHaveBeenCalledTimes(1)
  })

  it('lets an overlay below the top leave without disturbing the top', () => {
    const a = vi.fn()
    const b = vi.fn()
    const leaveA = open(a)
    open(b)
    leaveA()
    expect(openOverlayCount()).toBe(1)
    escape()
    expect(b).toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
  })

  it('hears nothing once the stack is empty, and ignores other keys and composition', () => {
    const a = vi.fn()
    const leave = open(a)
    escape({ key: 'Enter' })
    escape({ isComposing: true })
    expect(a).not.toHaveBeenCalled()
    leave()
    expect(openOverlayCount()).toBe(0)
    const e = escape()
    expect(a).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })
})
