// An overlay leaves as a copy when it unmounts, unless its owner says this
// leave doesn't play (design-system D148: the rows' toolbar after an action).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { useRef } from 'react'
import { leaveAsCopy } from '../lib/overlay-motion.js'
import { useOverlayLeave } from './useOverlayLeave.js'

vi.mock('../lib/overlay-motion.js', () => ({ leaveAsCopy: vi.fn() }))

function Overlay({ plays }: { plays?: () => boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useOverlayLeave(ref, plays)
  return <div ref={ref} data-testid="overlay" />
}

describe('useOverlayLeave', () => {
  beforeEach(() => {
    vi.mocked(leaveAsCopy).mockClear()
  })

  it('leaves as a copy when plays is absent', () => {
    const view = render(<Overlay />)
    const el = view.getByTestId('overlay')
    view.unmount()
    expect(leaveAsCopy).toHaveBeenCalledTimes(1)
    expect(leaveAsCopy).toHaveBeenCalledWith(el)
  })

  it('leaves as a copy when plays returns true', () => {
    const view = render(<Overlay plays={() => true} />)
    view.unmount()
    expect(leaveAsCopy).toHaveBeenCalledTimes(1)
  })

  it('goes at once when plays returns false', () => {
    const view = render(<Overlay plays={() => false} />)
    view.unmount()
    expect(leaveAsCopy).not.toHaveBeenCalled()
  })
})
