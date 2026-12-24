import { useCallback } from 'react'
import { useDataVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { flushTextEdit } from '../services/history/index.js'
import { serializeEditorDOM, unlinkSelection } from '../lib/editor-dom.js'
import { splitUrlSegments } from '../lib/render-links.js'
import { ringRowBell } from '../lib/row-bell.js'

/**
 * Remove link on a web link's pill (#113), from its toolbar or the row's
 * menu: the pill becomes its label as plain text, its styles kept, the way
 * the selection's Remove link turns it (`unlinkSelection`), the caret after
 * it. One undoable edit of the block whose editor holds it, as Edit link is
 * (`useEditLinkLabel`).
 */
export function useRemoveLink(): (pill: HTMLElement) => Promise<void> {
  const { bump } = useDataVersion()
  return useCallback(
    async (pill: HTMLElement) => {
      // A row's editor or a page's title, the pair show-outside-text.ts uses.
      const editor = pill.closest<HTMLElement>('.block-editor-input[data-block-id], .hoist-title[data-block-id]')
      const blockId = editor?.dataset['blockId']
      if (editor === null || blockId === undefined) return
      // Typing still being coalesced is its own undo step, not part of this.
      flushTextEdit()
      editor.focus()
      const range = document.createRange()
      range.selectNode(pill)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      if (unlinkSelection(editor) === 'refused') {
        ringRowBell(editor)
        return
      }
      selection?.collapseToEnd()
      await localDataService.updateBlock(blockId, serializeEditorDOM(editor), null)
      bump()
    },
    [bump],
  )
}

/**
 * Whether `pill` is a web link with a label, which Remove link turns to text.
 * An address is a link again as soon as it is text, so an address written
 * bare has none, and neither has a link whose label is itself an address: the
 * press seemed to do nothing (#1517).
 */
export function removableLink(pill: HTMLElement | null): pill is HTMLElement {
  if (pill?.classList.contains('web-link') !== true) return false
  const segments = splitUrlSegments(pill.textContent.trim())
  return !(segments.length === 1 && segments[0]?.kind === 'url')
}
