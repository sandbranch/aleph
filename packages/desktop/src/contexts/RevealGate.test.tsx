// An opening body grows once what it reveals has loaded (RevealGate). A row
// reads its own rows outside its body, so the body takes that read as
// `waiting` from its host: without it, a first open after a launch grew an
// empty body and showed its rows in one frame (backlog #1523).

import { describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { RevealGateProvider, createViewGate, useHoldReveal, useRevealGate } from './RevealGate.js'

/** Lets the gate's queued release run. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('useRevealGate', () => {
  it('opens at once when nothing holds it', () => {
    const { result } = renderHook(() => useRevealGate(true))
    expect(result.current.ready).toBe(true)
  })

  it('waits while its host still reads, and opens once the read is in', async () => {
    const { result, rerender } = renderHook(({ waiting }) => useRevealGate(true, waiting), { initialProps: { waiting: true } })
    expect(result.current.ready).toBe(false)
    rerender({ waiting: false })
    await settle()
    expect(result.current.ready).toBe(true)
  })

  it('a body mounted with its host is at rest, whatever its host reads', () => {
    const { result } = renderHook(() => useRevealGate(false, true))
    expect(result.current.ready).toBe(true)
  })
})

describe('a hold with a limit', () => {
  it('lets the view switch go once the limit passes, with its read still out', async () => {
    vi.useFakeTimers()
    try {
      const view = createViewGate()
      let gone = false
      void view.arm().then(() => {
        gone = true
      })
      const wrapper = ({ children }: { children: ReactNode }) => createElement(RevealGateProvider, { value: view.gate }, children)
      renderHook(
        () => {
          useHoldReveal(true, 100)
        },
        { wrapper },
      )
      view.settle()
      await act(() => vi.advanceTimersByTimeAsync(99))
      expect(gone).toBe(false)
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(gone).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
