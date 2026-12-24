// An opening body grows once what it reveals has loaded (RevealGate). A row
// reads its own rows outside its body, so the body takes that read as
// `waiting` from its host: without it, a first open after a launch grew an
// empty body and showed its rows in one frame (backlog #1523).

import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useRevealGate } from './RevealGate.js'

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
