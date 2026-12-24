// What a row made under the caret's row, or beside it, takes is read as the
// caret settles (P4, src/lib/child-tags.ts). A tag change forgets every read
// and reads again at once the caret's row and the block it is under, then the
// latest others, sixteen blocks in all (backlog #86). Before, it read the
// latest sixteen alone, so once the caret had settled in sixteen other rows
// of a page, an Enter right after a row took a tag went the main process's way.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { ChangeSetGlobal } from '@aleph/shared'
import { forgetMadeUnder, madeUnderKnown } from '../lib/child-tags.js'
import { useReadAhead } from './useReadAhead.js'

const { madeUnder } = vi.hoisted(() => ({
  madeUnder: vi.fn((ids: string[]) => Promise.resolve(Object.fromEntries(ids.map((id) => [id, null])))),
}))

vi.mock('../services/local-data-service.js', () => ({ localDataService: { madeUnder } }))

function Probe() {
  useReadAhead()
  return null
}

/** A row under `parent` takes the focus, as the outline's editors do. */
function focusRow(parent: string, id: string): void {
  const row = document.createElement('div')
  row.dataset.placementId = `p-${id}`
  row.dataset.parentBlockId = parent
  row.dataset.rowBlockId = id
  const editor = document.createElement('div')
  row.append(editor)
  document.body.append(row)
  editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  row.remove()
}

/** A landing's changes with a tag added. */
const TAG_ADDED = {
  all: false,
  tags: new Set(['idea']),
  tagNames: new Set<string>(),
  globals: new Set<ChangeSetGlobal>(),
  lists: new Set<string>(),
  blocks: new Set<string>(),
  fields: new Set<string>(),
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  madeUnder.mockClear()
})

describe('the read ahead of what a row made at the caret takes', () => {
  it('reads the caret’s row and the block it is under once the caret settles, 60 ms after the focus', async () => {
    const view = render(<Probe />)
    focusRow('page-1', 'row-1')
    expect(madeUnder).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60)
    expect(madeUnder).toHaveBeenCalledWith(['page-1', 'row-1'])
    await vi.waitFor(() => {
      expect(madeUnderKnown('page-1')).toBeNull()
    })
    view.unmount()
  })

  it('reads the caret’s row and the block it is under again first when a tag change forgets the reads', async () => {
    const view = render(<Probe />)
    for (let i = 0; i < 18; i++) {
      focusRow('page-2', `row-2-${i}`)
      await vi.advanceTimersByTimeAsync(60)
      await vi.waitFor(() => {
        expect(madeUnderKnown(`row-2-${i}`)).toBeNull()
      })
    }
    madeUnder.mockClear()
    forgetMadeUnder(TAG_ADDED)
    const asked = madeUnder.mock.calls.at(-1)?.[0] ?? []
    expect(asked).toHaveLength(16)
    expect(asked.slice(0, 2)).toEqual(['page-2', 'row-2-17'])
    await vi.waitFor(() => {
      expect(madeUnderKnown('page-2')).toBeNull()
    })
    view.unmount()
  })
})
