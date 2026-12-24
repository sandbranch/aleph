// Whether a block is a calendar year, month or day, asked once a block
// (backlog #1637). A node on screen twice at once, a pin in the sidebar that
// is also a row of the page a launch reopens, mounts its second row before
// the first row's ask is answered: the second joins it.

import { describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { useIsCalendarBlock } from './useIsCalendarBlock.js'

const { isCalendar } = vi.hoisted(() => ({ isCalendar: vi.fn<(blockId: string) => Promise<boolean>>() }))

vi.mock('../services/local-data-service.js', () => ({
  localDataService: { isCalendarBlock: isCalendar },
}))

/** An answer the test gives by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** `count` rows of one block, each with its own hook, as the sidebar and the page mount them. */
function rowsOf(blockId: string, seen: Map<number, boolean | undefined>) {
  function Row({ n }: { n: number }) {
    seen.set(n, useIsCalendarBlock(blockId))
    return null
  }
  return (count: number) => (
    <>
      {Array.from({ length: count }, (_, i) => (
        <Row key={i} n={i} />
      ))}
    </>
  )
}

describe('useIsCalendarBlock', () => {
  it('asks once for a block whose second row mounts while the first waits for its answer', async () => {
    isCalendar.mockReset()
    const answer = deferred<boolean>()
    isCalendar.mockResolvedValue(true).mockReturnValueOnce(answer.promise)
    const seen = new Map<number, boolean | undefined>()
    const rows = rowsOf('day-1', seen)
    const view = render(rows(1))
    view.rerender(rows(2))
    expect([...seen.values()]).toEqual([undefined, undefined])

    await act(async () => {
      answer.resolve(true)
    })
    await waitFor(() => {
      expect([...seen.values()]).toEqual([true, true])
    })
    expect(isCalendar).toHaveBeenCalledTimes(1)

    // Kept for the session: a third row has it at once.
    view.rerender(rows(3))
    expect(seen.get(2)).toBe(true)
    expect(isCalendar).toHaveBeenCalledTimes(1)
  })

  it('asks again at the next mount after an ask that failed', async () => {
    isCalendar.mockReset()
    const failed = deferred<boolean>()
    isCalendar.mockReturnValueOnce(failed.promise).mockResolvedValueOnce(false)
    const seen = new Map<number, boolean | undefined>()
    const rows = rowsOf('row-1', seen)
    const view = render(rows(1))
    await act(async () => {
      failed.reject(new Error('no answer'))
    })
    view.unmount()

    const again = render(rows(1))
    await waitFor(() => {
      expect(seen.get(0)).toBe(false)
    })
    expect(isCalendar).toHaveBeenCalledTimes(2)
    again.unmount()
  })
})
