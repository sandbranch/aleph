// A web link's pill selected by a press, the hook a row and a page's title share
// (backlog #75). The harness is an editor holding a web link and a file chip,
// wired as the title wires it: `press` on the mouse down, `handleChipKeyDown`
// on the key down.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { DataVersionProvider } from '../contexts/DataVersion.js'
import { KeepPagePanel, WebLinkOverlays, webLinkOverlaysOpen } from '../components/WebLinkPillSlots.js'
import { useWebLinkPill } from './useWebLinkPill.js'

const { jumpToBlock, keptPagesOf } = vi.hoisted(() => ({
  jumpToBlock: vi.fn(() => Promise.resolve(true)),
  keptPagesOf: vi.fn<(url: string) => Promise<Array<{ id: string; title: string }>>>(() => Promise.resolve([])),
}))

vi.mock('../lib/ipc.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ipc.js')>()),
  keptPagesOf,
  openUrl: vi.fn(() => Promise.resolve()),
}))
vi.mock('../services/local-data-service.js', () => ({
  localDataService: { updateBlock: vi.fn(() => Promise.resolve(null)) },
  rawLocalDataService: {},
}))
vi.mock('../contexts/NavigationContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext.js')>()),
  useNavigationContext: () => ({ jumpToBlock }),
}))

interface Options {
  inPlace?: { shownPage: string | null; toggle: (pageId: string) => void; open: (pageId: string) => void }
  readOnly?: boolean
}

const seen = { pressed: false, open: [] as boolean[] }

function Harness({ inPlace, readOnly = false }: Options) {
  const ref = useRef<HTMLDivElement>(null)
  const pills = useWebLinkPill({
    divRef: ref,
    blockId: 'b1',
    readOnly,
    otherChips: { onRemove: () => {}, onActivate: () => {} },
    inPlace,
  })
  seen.open.push(webLinkOverlaysOpen(pills))
  return (
    <DataVersionProvider>
      <div
        ref={ref}
        className="hoist-title"
        data-block-id="b1"
        data-testid="editor"
        contentEditable
        suppressContentEditableWarning
        onMouseDown={(e) => {
          seen.pressed = pills.press(e)
        }}
        onKeyDown={(e) => {
          pills.handleChipKeyDown(e)
        }}
      />
      <KeepPagePanel pill={pills} />
      {webLinkOverlaysOpen(pills) && <WebLinkOverlays pill={pills} />}
    </DataVersionProvider>
  )
}

/** The editor's DOM: a file chip, a word, the web link, and a word after it. */
function fill(editor: HTMLElement): { pill: HTMLElement; chip: HTMLElement; before: Text; after: Text } {
  const chip = document.createElement('span')
  chip.className = 'file-chip'
  chip.dataset['filePath'] = 'a.pdf'
  chip.contentEditable = 'false'
  chip.textContent = 'a.pdf'
  const pill = document.createElement('span')
  pill.className = 'web-link'
  pill.contentEditable = 'false'
  pill.dataset['href'] = 'https://example.com/k'
  const label = document.createElement('span')
  label.className = 'web-link-label'
  label.textContent = 'the site'
  pill.append(label)
  const before = document.createTextNode('see ')
  const after = document.createTextNode(' now')
  editor.append(chip, before, pill, after)
  return { pill, chip, before, after }
}

function mount(options: Options = {}) {
  const view = render(<Harness {...options} />)
  const editor = screen.getByTestId('editor')
  return { editor, ...fill(editor), ...view }
}

const toolbar = () => screen.queryByRole('toolbar', { name: 'Link' })
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 0)))

beforeEach(() => {
  seen.pressed = false
  seen.open = []
  keptPagesOf.mockReset()
  keptPagesOf.mockResolvedValue([])
  jumpToBlock.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('useWebLinkPill', () => {
  it('a row at rest mounts no overlay, and a press opens the toolbar (#1868)', async () => {
    const { pill } = mount()
    // Every row of a page renders this way: the overlays' component is mounted by none of them.
    expect(seen.open.every((open) => !open)).toBe(true)
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    expect(seen.open.at(-1)).toBe(true)
    expect(toolbar()).not.toBeNull()
  })

  it('a plain press selects the pill, returns true and shows the toolbar', async () => {
    const { pill } = mount()
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    expect(seen.pressed).toBe(true)
    expect(pill.dataset['selected']).toBe('true')
    expect(toolbar()).not.toBeNull()
  })

  it('a press on the text beside the pill takes the selection and the toolbar away', async () => {
    const { pill, before } = mount()
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    fireEvent.mouseDown(before, { button: 0, detail: 1 })
    await settle()
    expect(seen.pressed).toBe(false)
    expect(pill.dataset['selected']).toBeUndefined()
    expect(toolbar()).toBeNull()
  })

  it('a double press opens Edit link', async () => {
    const { pill } = mount()
    fireEvent.mouseDown(pill, { button: 0, detail: 2 })
    await settle()
    expect(screen.queryByPlaceholderText('Link text…')).not.toBeNull()
    expect(toolbar()).toBeNull()
  })

  it('Enter on the selected pill opens Edit link, and Escape clears the selection', async () => {
    const { pill, editor } = mount()
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    fireEvent.keyDown(editor, { key: 'Escape' })
    await settle()
    expect(pill.dataset['selected']).toBeUndefined()
    expect(toolbar()).toBeNull()
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    fireEvent.keyDown(editor, { key: 'Enter' })
    await settle()
    expect(screen.queryByPlaceholderText('Link text…')).not.toBeNull()
  })

  it('with a kept page and no place to show it, the toolbar offers Open page, which jumps there', async () => {
    keptPagesOf.mockResolvedValue([{ id: 'kept-1', title: 'the site' }])
    const { pill } = mount()
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    expect(screen.queryByRole('button', { name: 'Show page' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open page' }))
    expect(jumpToBlock).toHaveBeenCalledWith('kept-1', 'link')
  })

  it('with a place to show it, the toolbar offers Show page, which toggles it', async () => {
    keptPagesOf.mockResolvedValue([{ id: 'kept-1', title: 'the site' }])
    const toggle = vi.fn()
    const { pill } = mount({ inPlace: { shownPage: null, toggle, open: () => {} } })
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    expect(screen.queryByRole('button', { name: 'Open page' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show page' }))
    expect(toggle).toHaveBeenCalledWith('kept-1')
    expect(jumpToBlock).not.toHaveBeenCalled()
  })

  it('ArrowLeft beside a file chip selects it, in a row and in a title alike (#1794)', () => {
    const { editor, chip, before } = mount()
    editor.focus()
    const range = document.createRange()
    range.setStart(before, 0)
    range.collapse(true)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    fireEvent.keyDown(editor, { key: 'ArrowLeft' })
    expect(chip.dataset['selected']).toBe('true')
  })

  it('a press on the pill of a read-only editor is left to the editor', async () => {
    const { pill } = mount({ readOnly: true })
    fireEvent.mouseDown(pill, { button: 0, detail: 1 })
    await settle()
    expect(seen.pressed).toBe(false)
    expect(pill.dataset['selected']).toBeUndefined()
    expect(toolbar()).toBeNull()
  })
})
