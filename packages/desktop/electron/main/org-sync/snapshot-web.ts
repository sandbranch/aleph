// What the phone's snapshot carries of the web beside the outline
// (docs/plans/web-link-pill.md, backlog #1772): the sites' icons, which the
// phone draws before their links, and the pages of the cards the Mac shows,
// which it draws under the rows holding their addresses. Both are kept in
// app data for every workspace (`../site-icons.ts`, `../link-previews-kept.ts`)
// and read once a snapshot, by the session. A page goes into this
// snapshot only when one of its rows names its address: a page of another
// workspace, or of a row since deleted, stays out of the folder. A page
// carries its picture's path as it was kept (`../link-pictures.ts`, backlog
// #1788): the build reads no picture file, so a picture this folder misses
// is named still, and the phone draws that card without it until the Mac
// shows the card here and writes it.

import type { GraphSnapshot, SnapshotLinkPreview } from '@aleph/shared'

/** What a snapshot carries of the web; each part left out when it holds none. */
export type SnapshotWeb = Pick<GraphSnapshot, 'siteIcons' | 'linkPreviews'>

/** `snapshot` with the sites' icons, and the cards' pages its rows name. */
export function withWeb(snapshot: GraphSnapshot, web: Readonly<SnapshotWeb>): GraphSnapshot {
  const icons = web.siteIcons ?? {}
  if (Object.keys(icons).length > 0) snapshot.siteIcons = { ...icons }
  const pages = pagesNamed(snapshot, web.linkPreviews ?? {})
  if (pages !== null) snapshot.linkPreviews = pages
  return snapshot
}

/**
 * The kept pages whose addresses the snapshot's `web` runs name, or null for
 * none: one pass over the nodes already built, in memory, and none at all
 * while no page is kept.
 */
function pagesNamed(snapshot: GraphSnapshot, kept: Readonly<Record<string, SnapshotLinkPreview>>): Record<string, SnapshotLinkPreview> | null {
  if (Object.keys(kept).length === 0) return null
  const out: Record<string, SnapshotLinkPreview> = {}
  let named = false
  for (const node of Object.values(snapshot.nodes)) {
    for (const run of node.runs ?? []) {
      if (run.t !== 'web' || !Object.hasOwn(kept, run.href) || Object.hasOwn(out, run.href)) continue
      out[run.href] = { ...kept[run.href] }
      named = true
    }
  }
  return named ? out : null
}
