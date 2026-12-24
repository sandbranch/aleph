import { useContext, useEffect } from 'react'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { DataVersionContext, useDataVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { historyStore, recordDissolveLibraryNode } from '../services/history/index.js'
import { contentToPlainText } from '../lib/render-links.js'
import { shownText } from '../lib/shown-text.js'
import { onStaysInLibrary, staysInLibraryText } from '../lib/stays-in-library.js'
import { showToast } from '../lib/toast.js'

/**
 * Says in the window's toast when a delete left a node in the Library alone,
 * kept by what names it (2026-11-14), with its page and Delete everywhere a
 * click away: Show opens the page, whose References list what names it;
 * Delete everywhere takes it out of the Library too, its names left as plain
 * text, one undo step.
 */
export function useStaysInLibraryToast(): void {
  const { jumpToBlock } = useNavigationContext()
  const { bump } = useDataVersion()
  const { subscribe } = useContext(DataVersionContext)
  useEffect(() => onStaysInLibrary((stays) => {
    void localDataService.getBlock(stays.blockId).then((block) => {
      const label = shownText(block.id, contentToPlainText(block.content), subscribe, block.content)
      showToast(staysInLibraryText(label, stays), [
        { label: 'Show', run: () => void jumpToBlock(stays.blockId, 'link') },
        {
          label: 'Delete everywhere',
          run: () => void historyStore.batch('delete-block', () => recordDissolveLibraryNode(stays.blockId), stays.blockId).then(() => { bump() }),
        },
      ])
    }, () => {})
  }), [jumpToBlock, bump, subscribe])
}
