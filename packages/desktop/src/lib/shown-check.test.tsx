// The window's check of what it shows (EA6, `lib/shown-check.ts`): once a
// landing settles, what a hook shows is read again; a difference that holds
// through a second quiet moment is reported, one that heals is not.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { present } from '@aleph/shared'

const report = vi.fn<(text: string) => Promise<void>>(async () => {})

beforeEach(() => {
  vi.resetModules()
  report.mockClear()
  ;(window as unknown as { aleph: unknown }).aleph = { verifyChanges: true, reportChangeMiss: report }
  // A clock the cases move, running on beside them, so each wait is the quiet it names on any machine; on the real
  // clock the report came about 600 ms after a landing, the case gave it 800, and a late report passed a check that
  // none came (RB5, docs/test-audit.md).
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
  delete (window as unknown as { aleph?: unknown }).aleph
})

/** The window's quiet before it reads again (`QUIET_MS` in shown-check.ts). */
const QUIET = 300
/** Past `quiets` of them, and the reads they set off. */
const wait = (quiets: number) => vi.advanceTimersByTimeAsync(quiets * QUIET + 1)

describe("the window's check", () => {
  it('reports what a hook shows unlike a fresh read, once it holds', async () => {
    const { shownCheck, useShownCheck } = await import('./shown-check.js')
    function Shows({ value, fresh }: { value: number; fresh: number }) {
      useShownCheck('the count', () => Promise.resolve(fresh), value)
      return null
    }
    render(<Shows value={1} fresh={2} />)
    shownCheck.landed([7])
    // One quiet finds the difference, and it holds through a second.
    await wait(1)
    expect(report).not.toHaveBeenCalled()
    await wait(1)
    expect(report).toHaveBeenCalledOnce()
    expect(present(report.mock.calls[0])[0]).toContain('the count, after change sets 7')
  })

  it('reports nothing for what matches, or for a read that catches up', async () => {
    const { shownCheck, useShownCheck } = await import('./shown-check.js')
    let fresh = 2
    function Shows({ value }: { value: number }) {
      useShownCheck('the count', () => Promise.resolve(fresh), value)
      return null
    }
    const view = render(<Shows value={2} />)
    shownCheck.landed([1])
    // Well past the two quiets a report would take, so a late one shows.
    await wait(10)
    expect(report).not.toHaveBeenCalled()

    // Shown behind, then caught up before the second read.
    fresh = 3
    shownCheck.landed([2])
    await wait(1)
    view.rerender(<Shows value={3} />)
    await wait(10)
    expect(report).not.toHaveBeenCalled()
  })

  // A write that moves only a block's edited time raises no topic of its row (#1910): what shows the time reads it
  // from lib/edited-times.ts and checks its own label.
  it('counts two reads that differ only in `updatedAt` as the same', async () => {
    const { shownCheck, useShownCheck } = await import('./shown-check.js')
    function Shows() {
      useShownCheck('the block', () => Promise.resolve({ id: 'a', content: 'x', updatedAt: 9000 }), { id: 'a', content: 'x', updatedAt: 1000 })
      return null
    }
    render(<Shows />)
    shownCheck.landed([1])
    await wait(10)
    expect(report).not.toHaveBeenCalled()
  })

  it('still reports a difference in another key, `updatedAt` alike or not', async () => {
    const { shownCheck, useShownCheck } = await import('./shown-check.js')
    function Shows() {
      useShownCheck('the block', () => Promise.resolve({ id: 'a', content: 'y', updatedAt: 9000 }), { id: 'a', content: 'x', updatedAt: 1000 })
      return null
    }
    render(<Shows />)
    shownCheck.landed([1])
    await wait(2)
    expect(report).toHaveBeenCalledOnce()
  })

  it('is off without the switch', async () => {
    ;(window as unknown as { aleph: unknown }).aleph = { reportChangeMiss: report }
    const { shownCheck, useShownCheck } = await import('./shown-check.js')
    function Shows() {
      useShownCheck('the count', () => Promise.resolve(2), 1)
      return null
    }
    render(<Shows />)
    shownCheck.landed([1])
    await wait(10)
    expect(report).not.toHaveBeenCalled()
  })
})
