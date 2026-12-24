// What a selected web link's pill shows, in a row and in a page's title
// (backlog #75): its toolbar, Edit link's panel and Keep page's panel, drawn
// from the state `useWebLinkPill` holds.
import { normalizeAutoLinkUrl } from '../lib/render-links.js'
import type { WebLinkPill } from '../hooks/useWebLinkPill.js'
import { useEditLinkLabel } from '../hooks/useEditLinkLabel.js'
import { KeepPage } from './WebEmbed.js'
import { LinkToolbar } from './LinkToolbar.js'
import { LinkLabelEditor } from './LinkLabelEditor.js'

/**
 * Whether the toolbar or Edit link shows. A row at rest shows neither, and
 * its caller mounts `WebLinkOverlays` only while this holds, so a page of rows
 * renders no overlay component at all (macedotavares/aleph-backlog#1868).
 */
export function webLinkOverlaysOpen(pill: WebLinkPill): boolean {
  return pill.toolbarPill !== null || pill.webLabelAnchor !== null
}

/**
 * The toolbar over the selected pill, and the Edit link panel: mounted only
 * while `webLinkOverlaysOpen`, so the label editor's hook runs only while a
 * pill is selected or being edited.
 */
export function WebLinkOverlays({
  pill,
  preview,
}: {
  pill: WebLinkPill
  preview?: { of: (href: string) => 'show' | 'remove' | null; switchOf: (href: string) => void } | undefined
}) {
  const { toolbarPill, webLabelAnchor } = pill
  const editLinkLabel = useEditLinkLabel(pill.divRef, pill.blockId)
  return (
    <>
      {toolbarPill && (
        <LinkToolbar
          pill={toolbarPill}
          preview={preview?.of(toolbarPill.dataset['href'] ?? '') ?? null}
          inPlace={pill.inPlace}
          onKeep={(url) => {
            pill.keepLink(url, toolbarPill)
          }}
          onPreview={() => {
            preview?.switchOf(toolbarPill.dataset['href'] ?? '')
          }}
          onEdit={() => {
            pill.setWebLabelAnchor(toolbarPill)
          }}
          onDone={pill.clearChipSelection}
        />
      )}
      {webLabelAnchor && (
        <LinkLabelEditor
          pill={webLabelAnchor}
          placeholder="Link text…"
          href={webLabelAnchor.dataset['href'] ?? normalizeAutoLinkUrl(webLabelAnchor.textContent)}
          onSave={(label, opts) => void editLinkLabel(webLabelAnchor, label, opts)}
          onClose={pill.closeLabel}
        />
      )}
    </>
  )
}

/** Keep page's panel; the page it makes shows through its link (docs/plans/keep-page.md). Null while closed. */
export function KeepPagePanel({ pill }: { pill: WebLinkPill }) {
  const { keeping } = pill
  if (keeping === null) return null
  return (
    <div className="web-embed" contentEditable={false}>
      <KeepPage key={keeping.ask} url={keeping.url} title={keeping.title} onCancel={pill.closeKeep} onKept={pill.kept} />
    </div>
  )
}
