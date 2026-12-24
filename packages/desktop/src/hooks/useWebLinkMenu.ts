// A web link's own group in the block menu, in a row and in a page's title
// (#1795): one hook builds it, so the two menus cannot drift. Its toolbar
// (`LinkToolbar`) holds the same.
import { useCallback, useState } from 'react'
import type { RefObject } from 'react'
import { present, type KeptPageRef } from '@aleph/shared'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { keptPagesOf, openUrl } from '../lib/ipc.js'
import { showToast } from '../lib/toast.js'
import { removableLink, useRemoveLink } from './useRemoveLink.js'
import type { WebLinkPill } from './useWebLinkPill.js'

const PILL = '.web-link[data-href], .auto-link[data-href]'

interface WebLinkMenuArgs {
  divRef: RefObject<HTMLElement | null>
  /** The address when the whole text is one link: a press anywhere on the line acts on it. */
  soleLink: string | null
  keepLink: WebLinkPill['keepLink']
  editLink: WebLinkPill['setWebLabelAnchor']
  /** The card's switch, where the surface shows cards (a title has none). */
  preview?: { of: (href: string) => 'show' | 'remove' | null; switchOf: (href: string) => void } | undefined
  /** The kept page shown in place, where the surface has a place for it (a title has none). */
  inPlace?: { shownPage: string | null; toggle: (pageId: string) => void } | undefined
}

/**
 * The web link the menu acts on: its address, the pill pressed (null for the
 * line's one link), and its kept pages, the newest first.
 */
interface MenuLink {
  url: string
  pill: HTMLElement | null
  kept: KeptPageRef[]
}

/** One entry of the menu, as `BlockMenu` takes them (`linkItems`). */
const entry = (label: string, onSelect: () => void) => ({ label, onSelect })

/**
 * The group (your Inbox of 2026-11-17), for the pill pressed or the line
 * whose whole text is one link (docs/plans/web-link-pill.md): Open link, in
 * the browser; Keep page…, or once the address has a kept page, Open page and
 * Keep today's version…, which adds a dated one beside it (your answer,
 * 2026-11-17); Show preview, which opens its card, the page read afresh, or
 * Remove preview, which closes it, whatever Settings › Previews says; Show
 * page, once kept, which opens the kept page in place; Edit link…, its label
 * and address in one panel, an empty label going back to the address.
 */
export function useWebLinkMenu({ divRef, soleLink, keepLink, editLink, preview, inPlace }: WebLinkMenuArgs) {
  const [pressed, setPressed] = useState<MenuLink | null>(null)
  const removeLink = useRemoveLink()
  const { jumpToBlock } = useNavigationContext()

  /** Reads the link under the press, its kept pages with it, then opens the menu. */
  const readLink = useCallback(
    (target: EventTarget, openMenu: () => void): void => {
      const under = target instanceof Element ? target.closest<HTMLElement>(PILL) : null
      const pill = under !== null && divRef.current?.contains(under) ? under : null
      const url = pill?.dataset['href'] ?? soleLink
      const open = (kept: KeptPageRef[]) => {
        setPressed(url === null ? null : { url, pill, kept })
        openMenu()
      }
      if (url === null) open([])
      else
        void keptPagesOf(url).then(open, () => {
          open([])
        })
    },
    [divRef, soleLink],
  )

  const link = pressed !== null && (pressed.pill !== null || pressed.url === soleLink) ? pressed : null
  if (link === null) return { readLink, linkItems: [] }

  const { url, kept } = link
  const pillNow = () => link.pill ?? divRef.current?.querySelector<HTMLElement>(PILL) ?? null
  const keep = () => {
    keepLink(url, pillNow())
  }
  // Read only while the menu is open on a web link.
  const unlinkable = pillNow()
  const shown = preview?.of(url) ?? null
  const linkItems = [
    // The page itself, in the browser: a kept page's Archived at too (your Inbox of 2026-11-17).
    entry('Open link', () => void openUrl(url)),
    // The address itself; Copy link, further down, is the node's own aleph:// link.
    entry('Copy address', () => void navigator.clipboard.writeText(url).then(() => showToast('Address copied'))),
  ]
  if (kept.length === 0) linkItems.push(entry('Keep page…', keep))
  else {
    const newest = present(kept[0]).id
    // The kept page, in place under the row, as a link to a node's Alt+click shows it.
    if (inPlace !== undefined) {
      linkItems.push(
        entry(inPlace.shownPage === newest ? 'Hide page' : 'Show page', () => {
          inPlace.toggle(newest)
        }),
      )
    }
    linkItems.push(
      entry('Open page', () => void jumpToBlock(newest, 'link')),
      entry('Keep today’s version…', keep),
    )
  }
  if (shown !== null) linkItems.push(entry(shown === 'show' ? 'Show preview' : 'Remove preview', () => preview?.switchOf(url)))
  linkItems.push(
    entry('Edit link…', () => {
      const pill = pillNow()
      if (pill !== null) editLink(pill)
    }),
  )
  // A link with a label, back to plain text (#113), as the toolbar's Remove link.
  if (removableLink(unlinkable)) linkItems.push(entry('Remove link', () => void removeLink(unlinkable)))
  return { readLink, linkItems }
}
