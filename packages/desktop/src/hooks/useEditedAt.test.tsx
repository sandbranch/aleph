// A node's edited time as a row shows it (#1910, `hooks/useEditedAt.ts`): the time the last change set carried when
// there is one, else the row's own.
import { beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { landEdited } from '../lib/edited-times.js'
import { useEditedAt } from './useEditedAt.js'

beforeEach(() => {
  act(() => {
    landEdited({ edited: new Map(), blocks: new Set(), all: true })
  })
})

describe('useEditedAt', () => {
  it('reads the row’s time until a change set names the node, then that time, even an older one', () => {
    const { result } = renderHook(() => useEditedAt('node-a', 3000))
    expect(result.current).toBe(3000)
    act(() => {
      landEdited({ edited: new Map([['node-a', 8000]]), blocks: new Set(), all: false })
    })
    expect(result.current).toBe(8000)
    act(() => {
      landEdited({ edited: new Map([['node-a', 2000]]), blocks: new Set(), all: false })
    })
    expect(result.current).toBe(2000)
  })

  it('goes back to the row’s time once the row is read again', () => {
    const { result, rerender } = renderHook(({ fallback }) => useEditedAt('node-a', fallback), { initialProps: { fallback: 3000 } })
    act(() => {
      landEdited({ edited: new Map([['node-a', 8000]]), blocks: new Set(), all: false })
    })
    expect(result.current).toBe(8000)
    act(() => {
      landEdited({ edited: new Map(), blocks: new Set(['node-a']), all: false })
    })
    // The landing reads the row again, and its next render carries the new time as the fallback.
    rerender({ fallback: 8500 })
    expect(result.current).toBe(8500)
  })

  it('renders nothing again for another node’s time', () => {
    let renders = 0
    renderHook(() => {
      renders++
      return useEditedAt('node-a', 3000)
    })
    const before = renders
    act(() => {
      landEdited({ edited: new Map([['node-b', 9000]]), blocks: new Set(), all: false })
    })
    expect(renders).toBe(before)
  })
})
