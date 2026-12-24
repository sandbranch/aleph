// A selection says how it ended (design-system D148, U4 item B): the rows'
// toolbar reads `endRef` as it unmounts, to fade out when the selection was
// let go and to go at once when an action on its rows ended it.

import { describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { SelectionProvider, useSelectionContext } from './SelectionContext.js'
import { present } from '@aleph/shared'

function setup() {
  let selection: ReturnType<typeof useSelectionContext> | null = null
  function Reader() {
    selection = useSelectionContext()
    return null
  }
  render(
    <SelectionProvider>
      <Reader />
    </SelectionProvider>,
  )
  return () => present(selection)
}

describe('how a selection ended', () => {
  it('reads dismissed after clear dismissed', () => {
    const now = setup()
    act(() => {
      now().setSelectedIds(new Set(['a', 'b']), 'acted')
    })
    act(() => {
      now().clear('dismissed')
    })
    expect(now().endRef.current).toBe('dismissed')
    expect(now().selectedIds.size).toBe(0)
  })

  it('reads acted after clear acted', () => {
    const now = setup()
    act(() => {
      now().setSelectedIds(new Set(['a', 'b']))
    })
    act(() => {
      now().clear('acted')
    })
    expect(now().endRef.current).toBe('acted')
    expect(now().selectedIds.size).toBe(0)
  })

  it('leaves dismissed after setSelectedIds without a reason', () => {
    const now = setup()
    act(() => {
      now().clear('acted')
    })
    act(() => {
      now().setSelectedIds(new Set(['a']))
    })
    expect(now().endRef.current).toBe('dismissed')
    expect([...now().selectedIds]).toEqual(['a'])
  })

  it('leaves acted after setSelectedIds with acted', () => {
    const now = setup()
    act(() => {
      now().setSelectedIds(new Set(['a', 'b']), 'acted')
    })
    expect(now().endRef.current).toBe('acted')
    expect(now().selectedIds.size).toBe(2)
  })
})
