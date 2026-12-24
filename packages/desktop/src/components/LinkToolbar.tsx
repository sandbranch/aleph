import { useEffect, useMemo, useState } from 'react'
import type { KeptPageRef } from '@aleph/shared'
import { keptPagesOf, openUrl } from '../lib/ipc.js'
import { AUTO_LINK_HINT } from '../lib/render-links.js'
import { showToast } from '../lib/toast.js'
import { removableLink, useRemoveLink } from '../hooks/useRemoveLink.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { FloatingToolbar, ToolbarButton, type ToolbarAnchor } from './FloatingToolbar.js'

/**
 * A web link's toolbar (docs/plans/web-link-pill.md, design-system D131),
 * over its pill while it is selected: Open link; Copy address, which puts
 * the address on the clipboard ("Copy link" is a node's own aleph:// link,
 * in the row's menu); Keep page, or once the
 * address has a kept page, Show page, which opens it in place under the
 * row, in the portal a link to a node has (docs/plans/keep-page.md, The
 * kept page is its link's), on while it shows, and neither on the page it
 * keeps, whose own Address is a plain link there (your answer, 2026-11-18);
 * the card's switch, Show or Remove preview; Edit link; and on a link with
 * a label, Remove link, which leaves the label as plain text (#113).
 * Icons with their names in the tooltips, as the formatting toolbar's (your
 * answer, 2026-11-17). Each press hands on to what it opens, so the toolbar
 * goes with it (`onDone`), the caret left after the pill.
 *
 * Where no page can show in place (a page's title has no portal under it,
 * backlog #75), `inPlace` is left out and the page button is Open page,
 * which jumps to the newest kept page.
 *
 * It shows once it knows whether the address was kept: one read on a
 * press, a few milliseconds, so nothing is read per row on screen.
 */
export function LinkToolbar({
  pill,
  preview,
  inPlace,
  onKeep,
  onPreview,
  onEdit,
  onDone,
}: {
  pill: HTMLElement
  /** The card's switch: `remove` while it shows, `show` while it doesn't, null where no card belongs. */
  preview: 'show' | 'remove' | null
  /** The kept page shown in place under the row, and its switch; left out where no page can show in place. */
  inPlace?: { shownPage: string | null; toggle: (pageId: string) => void } | undefined
  onKeep: (url: string) => void
  onPreview: () => void
  onEdit: () => void
  onDone: () => void
}) {
  const url = pill.dataset['href'] ?? ''
  const [kept, setKept] = useState<KeptPageRef[] | null>(null)
  useEffect(() => {
    let live = true
    setKept(null)
    void keptPagesOf(url).then(
      (pages) => {
        if (live) setKept(pages)
      },
      () => {
        if (live) setKept([])
      },
    )
    return () => {
      live = false
    }
  }, [url])
  const removeLink = useRemoveLink()
  const { jumpToBlock } = useNavigationContext()
  const anchor = useMemo<ToolbarAnchor>(() => ({ contextElement: pill, getBoundingClientRect: () => pill.getBoundingClientRect() }), [pill])
  if (kept === null || url === '') return null

  const press = (act: () => void) => () => {
    onDone()
    act()
  }
  const newest = kept[0]
  // The page the link sits on: the kept page itself, in its own Address.
  const onPage = pill.closest<HTMLElement>('[data-page-id]')?.dataset['pageId']
  const itsOwnPage = kept.some((p) => p.id === onPage)
  return (
    <FloatingToolbar anchor={anchor} label="Link" onGone={onDone}>
      <ToolbarButton icon="open" name="Open link" keys={AUTO_LINK_HINT.replace(/ to open$/u, '')} action="link.open" onRun={press(() => void openUrl(url))} />
      <ToolbarButton
        icon="copy"
        name="Copy address"
        action="link.copy"
        onRun={press(() => void navigator.clipboard.writeText(url).then(() => showToast('Address copied')))}
      />
      {itsOwnPage ? null : newest === undefined ? (
        <ToolbarButton
          icon="archive"
          name="Keep page"
          action="link.keep"
          onRun={press(() => {
            onKeep(url)
          })}
        />
      ) : inPlace === undefined ? (
        <ToolbarButton icon="document_arrow_right" name="Open page" action="link.open-page" onRun={press(() => void jumpToBlock(newest.id, 'link'))} />
      ) : (
        <ToolbarButton
          icon="document_arrow_right"
          name={inPlace.shownPage === newest.id ? 'Hide page' : 'Show page'}
          pressed={inPlace.shownPage === newest.id}
          action="link.page"
          onRun={press(() => {
            inPlace.toggle(newest.id)
          })}
        />
      )}
      {preview !== null && (
        <ToolbarButton
          icon={preview === 'remove' ? 'eye_off' : 'eye'}
          name={preview === 'remove' ? 'Remove preview' : 'Show preview'}
          action="link.preview"
          onRun={press(onPreview)}
        />
      )}
      <ToolbarButton icon="edit" name="Edit link" keys="↩" action="link.edit" onRun={press(onEdit)} />
      {removableLink(pill) && <ToolbarButton icon="link_dismiss" name="Remove link" action="link.remove" onRun={press(() => void removeLink(pill))} />}
    </FloatingToolbar>
  )
}
