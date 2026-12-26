import { useEffect } from 'react'
import { HOME_BLOCK_ID } from '@aleph/shared'
import { useNavigationContext, type AppView } from '../contexts/NavigationContext.js'
import { useProvideActions } from '../lib/action-registry.js'
import { onExportPage } from '../lib/export-bridge.js'
import { runPageExport, type PageExport } from '../lib/print-page.js'

/** The node the page in front shows, which an export writes; null for a view that is no page (the graph, the Map, the Calendar, the weekly review). */
function exportTarget(view: AppView): string | null {
  if (view.type === 'block') return view.blockId
  return view.type === 'section' && view.section === 'home' ? HOME_BLOCK_ID : null
}

const KINDS: readonly PageExport[] = ['print', 'pdf', 'markdown', 'word']
const isPageExport = (kind: string): kind is PageExport => (KINDS as readonly string[]).includes(kind)

/**
 * Print and Export (docs/plans/document-view.md, parts 3 and 4): the File
 * menu's entries reach the window as a message, the palette's run here
 * directly, and each acts on the page in front.
 */
export function useExportPage(): void {
  const { view } = useNavigationContext()
  const target = exportTarget(view)
  useEffect(
    () =>
      onExportPage((kind) => {
        if (isPageExport(kind)) void runPageExport(kind, target)
      }),
    [target],
  )
  useProvideActions('export', () => [
    { id: 'app.print', name: 'Print page…', group: 'App', keys: 'Mod+P', run: () => void runPageExport('print', target) },
    { id: 'app.export-pdf', name: 'Export page as PDF…', group: 'App', run: () => void runPageExport('pdf', target) },
    { id: 'app.export-markdown', name: 'Export page as Markdown…', group: 'App', run: () => void runPageExport('markdown', target) },
    { id: 'app.export-word', name: 'Export page as Word…', group: 'App', run: () => void runPageExport('word', target) },
  ])
}
