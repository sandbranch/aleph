// Remove link on a web link's pill finds the editor of a page's title as well
// as a row's (backlog #75): before, the lookup took `.block-editor-input`
// alone, so the toolbar's Remove link did nothing in a title.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { DataVersionProvider } from '../contexts/DataVersion.js'
import { useRemoveLink } from './useRemoveLink.js'

const { updateBlock } = vi.hoisted(() => ({
  updateBlock: vi.fn((blockId: string, content: string) => Promise.resolve({ id: blockId, content })),
}))

vi.mock('../services/local-data-service.js', () => ({
  localDataService: { updateBlock },
  rawLocalDataService: { updateBlock },
}))

afterEach(() => {
  updateBlock.mockClear()
})

describe('useRemoveLink', () => {
  it('turns a web link in a page title into its label and saves the title', async () => {
    let remove: (pill: HTMLElement) => Promise<void> = () => Promise.resolve()
    function Probe() {
      remove = useRemoveLink()
      return <div className="hoist-title" data-block-id="b1" contentEditable suppressContentEditableWarning />
    }
    const { container } = render(
      <DataVersionProvider>
        <Probe />
      </DataVersionProvider>,
    )
    const title = container.querySelector<HTMLElement>('.hoist-title')
    if (title === null) throw new Error('no title')
    const pill = document.createElement('span')
    pill.className = 'web-link'
    pill.contentEditable = 'false'
    pill.dataset['href'] = 'https://example.com/a'
    const label = document.createElement('span')
    label.className = 'web-link-label'
    label.textContent = 'the site'
    pill.append(label)
    title.append('see ', pill, ' now')
    await act(async () => {
      await remove(pill)
    })
    expect(updateBlock).toHaveBeenCalledTimes(1)
    expect(updateBlock).toHaveBeenCalledWith('b1', expect.stringContaining('the site'), null)
    expect(updateBlock).not.toHaveBeenCalledWith('b1', expect.stringContaining('[['), null)
  })
})
