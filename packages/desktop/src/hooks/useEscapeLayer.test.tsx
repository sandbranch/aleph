// Escape closes the topmost overlay alone (backlog #1864): the pane under a
// dialog or a popover stays, and takes the next Escape.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { useEscapeLayer } from './useEscapeLayer.js'
import { useDismiss } from './useDismiss.js'

function Layer({ onEscape }: { onEscape: () => void }) {
  useEscapeLayer(onEscape)
  return null
}

function Popover({ onDismiss }: { onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, onDismiss)
  return <div ref={ref} />
}

afterEach(cleanup)

describe('Escape through the overlay stack', () => {
  it('goes to a dialog over a pane first, then to the pane', () => {
    const pane = vi.fn()
    const dialog = vi.fn()
    render(<Layer onEscape={pane} />)
    const over = render(<Layer onEscape={dialog} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(dialog).toHaveBeenCalledTimes(1)
    expect(pane).not.toHaveBeenCalled()
    over.unmount()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(pane).toHaveBeenCalledTimes(1)
  })

  it('goes to a popover over a pane first, then to the pane', () => {
    const pane = vi.fn()
    const dismiss = vi.fn()
    render(<Layer onEscape={pane} />)
    const over = render(<Popover onDismiss={dismiss} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(pane).not.toHaveBeenCalled()
    over.unmount()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(pane).toHaveBeenCalledTimes(1)
  })

  it('keeps its place when its handler changes between renders', () => {
    const first = vi.fn()
    const second = vi.fn()
    const below = vi.fn()
    render(<Layer onEscape={below} />)
    const top = render(<Layer onEscape={first} />)
    top.rerender(<Layer onEscape={second} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(below).not.toHaveBeenCalled()
  })
})
