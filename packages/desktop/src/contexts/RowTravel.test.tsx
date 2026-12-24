// Rows travel within their pane (backlog #1910): a list landed by its own hook
// moves the rows of its pane and draws no row of another, and the window's
// landing of child lists still reaches every pane.

import { describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { DataVersionProvider, ROW_TRAVEL_TOPIC, useDataVersion } from './DataVersion.js'
import { OutlinerProvider } from './OutlinerContext.js'
import { useRowTravel, useTravelLanding } from './RowTravel.js'
import { RowLayoutScope } from '../lib/row-layout-group.js'

type Pane = 'page' | 'side' | 'sidebar'

function mount() {
  const draws: Record<Pane, number> = { page: 0, side: 0, sidebar: 0 }
  const travel: Record<Pane, number> = { page: 0, side: 0, sidebar: 0 }
  const lands: Partial<Record<Pane, (update: () => void) => void>> = {}
  const api: { bump: ReturnType<typeof useDataVersion>['bump'] } = { bump: () => {} }
  /** A row of `pane`, each draw counted, and a list's landing there. */
  function Row({ pane }: { pane: Pane }) {
    draws[pane] += 1
    travel[pane] = useRowTravel()
    lands[pane] = useTravelLanding()
    return null
  }
  function Bump() {
    api.bump = useDataVersion().bump
    return null
  }
  function Sidebar() {
    const ref = useRef<HTMLDivElement>(null)
    return (
      <OutlinerProvider containerRef={ref} sidebar>
        <Row pane="sidebar" />
      </OutlinerProvider>
    )
  }
  render(
    <DataVersionProvider>
      <Bump />
      <Row pane="page" />
      <RowLayoutScope.Provider value={{ id: 'side-pane' }}>
        <Row pane="side" />
      </RowLayoutScope.Provider>
      <Sidebar />
    </DataVersionProvider>,
  )
  const landIn = (pane: Pane) => {
    const land = lands[pane]
    if (land === undefined) throw new Error(`no row in ${pane}`)
    act(() => {
      land(() => {})
    })
  }
  return { draws, travel, api, landIn }
}

describe('a list landed by its own hook', () => {
  it("lets its own pane's rows travel and draws no row of another pane", () => {
    const { draws, travel, landIn } = mount()
    const drawn = { ...draws }
    const was = { ...travel }

    // A search pinned in the sidebar, reordered: its rows travel, the page's and the side pane's don't draw.
    landIn('sidebar')
    expect(travel.sidebar).toBe(was.sidebar + 1)
    expect(draws.sidebar).toBe(drawn.sidebar + 1)
    expect(draws.page).toBe(drawn.page)
    expect(draws.side).toBe(drawn.side)

    // A Properties table on the page: the page's rows travel, alone.
    landIn('page')
    expect(travel.page).toBe(was.page + 1)
    expect(draws.side).toBe(drawn.side)
    expect(draws.sidebar).toBe(drawn.sidebar + 1)

    // In the side pane: its rows alone.
    landIn('side')
    expect(travel.side).toBe(was.side + 1)
    expect(draws.page).toBe(drawn.page + 1)
    expect(draws.sidebar).toBe(drawn.sidebar + 1)
  })

  it("leaves the window's landing of child lists reaching the rows of every pane", () => {
    const { draws, travel, api } = mount()
    const drawn = { ...draws }
    const was = { ...travel }
    act(() => {
      api.bump([ROW_TRAVEL_TOPIC])
    })
    for (const pane of ['page', 'side', 'sidebar'] as const) {
      expect(travel[pane], pane).toBe(was[pane] + 1)
      expect(draws[pane], pane).toBe(drawn[pane] + 1)
    }
  })
})
