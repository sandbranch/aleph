import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IdentityView } from '@aleph/shared'

// The identity view in a component (docs/plans/n1-identity.md, 4.6), on a
// fake bridge. No toast announces a computer asking to join
// (docs/plans/n1-review2-fixes.md, DF1): anyone who can write to the
// workspace folder can write a request.

const READY: IdentityView = {
  available: true,
  status: 'ready',
  keyStore: 'system',
  locked: false,
  person: 'a'.repeat(64),
  holdsKey: true,
  holders: 1,
  sheetConfirmed: true,
  canShare: true,
  devices: [],
}

let answer: IdentityView
let changed: Array<() => void>

beforeEach(() => {
  vi.resetModules()
  answer = { available: false }
  changed = []
  vi.stubGlobal('aleph', {
    identityState: () => Promise.resolve(answer),
    onIdentityChanged: (callback: () => void) => {
      changed.push(callback)
      return () => {}
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useIdentity', () => {
  it('gives the view as the main process last told it', async () => {
    // A fresh module registry gives the hook a fresh React, so the renderer comes from the same one.
    const { useIdentity } = await import('./useIdentity.js')
    const { render, act: freshAct } = await import('@testing-library/react')
    const seen: IdentityView[] = []
    function Probe() {
      seen.push(useIdentity())
      return null
    }
    answer = READY
    render(<Probe />)
    await freshAct(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(seen[0]).toEqual({ available: false })
    expect(seen.at(-1)).toEqual(READY)
  })
})
