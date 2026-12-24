// The pages of the cards shown, kept for the phone (backlog #1772,
// docs/plans/web-link-pill.md): a link's card is read in this process when a
// window shows it (`link-preview.ts`), and kept for the session alone. The
// phone draws a card where the Mac does, from the snapshot, which is written
// after a save whatever the windows showed this session; so each card's page
// is kept here too, its title and its site's name, by its address, in app
// data (`link-previews.json`), as the sites' icons are (`site-icons.json`).
// A card taken off its row forgets it. The phone reads nothing from the web,
// so a page's picture comes as a copy the window shrinks on a worker and this
// process writes into the workspace folder (`link-pictures.ts`, backlog
// #1788), which the kept page names once it is written, and which goes with
// the card.
//
// Kept for every workspace at once: the snapshot carries the pages its own
// rows name (`org-sync/snapshot-web.ts`). At most `KEPT_PAGES`, the one kept
// longest ago going first, so the file stays small however long it is used;
// the pictures of the pages that go past it leave the open workspace's folder.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLinkPicturePath, type LinkPreview, type SnapshotLinkPreview } from '@aleph/shared'
import { findLinkPicture, removeLinkPicture, writeLinkPicture } from './link-pictures.js'

const FILE = 'link-previews.json'
/** The most pages kept, a few hundred KB at most. */
export const KEPT_PAGES = 5_000
/** A title and a site's name are cut to these, as no card shows more. */
const TITLE_LIMIT = 300
const SITE_LIMIT = 100

let keptDir: string | null = null
/** The pages by address, the one kept longest ago first. */
let kept: Map<string, SnapshotLinkPreview> | null = null
/** `kept` as the snapshot takes it, made again after a change. */
let asRecord: Record<string, SnapshotLinkPreview> | null = null

function load(appDataDir: string): Map<string, SnapshotLinkPreview> {
  if (kept !== null && keptDir === appDataDir) return kept
  keptDir = appDataDir
  asRecord = null
  kept = new Map()
  try {
    const path = join(appDataDir, FILE)
    const raw: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    if (Array.isArray(raw)) for (const entry of raw as unknown[]) keepEntry(kept, entry)
  } catch {
    // why: a kept file that can't be read starts empty; each card's page is kept again as it shows.
  }
  return kept
}

/** One entry of the file, `[address, page]`, kept when it is one. */
function keepEntry(into: Map<string, SnapshotLinkPreview>, entry: unknown): void {
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') return
  const page = entry[1] as Partial<Record<string, unknown>> | null
  if (page === null || typeof page !== 'object') return
  const kept = cut(typeof page['title'] === 'string' ? page['title'] : null, typeof page['siteName'] === 'string' ? page['siteName'] : null)
  if (isLinkPicturePath(page['picture'])) kept.picture = page['picture']
  into.set(entry[0], kept)
}

function save(appDataDir: string, all: Map<string, SnapshotLinkPreview>): void {
  asRecord = null
  const path = join(appDataDir, FILE)
  try {
    writeFileSync(`${path}.tmp`, JSON.stringify([...all]))
    renameSync(`${path}.tmp`, path)
  } catch {
    // why: the pages stay kept for the session, and are kept again as their cards show.
  }
}

/** A card's page as the phone draws it: its title and its site's name, each when there and cut to what a card shows. */
function cut(title: string | null, siteName: string | null): SnapshotLinkPreview {
  const page: SnapshotLinkPreview = {}
  const t = title?.replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT)
  const s = siteName?.replace(/\s+/g, ' ').trim().slice(0, SITE_LIMIT)
  if (t) page.title = t
  if (s) page.siteName = s
  return page
}

const sameCard = (a: SnapshotLinkPreview, b: SnapshotLinkPreview): boolean => a.title === b.title && a.siteName === b.siteName && a.picture === b.picture

/**
 * Keeps the page of a card shown, and gives the preview back. A video's
 * player is no card, and a page kept as it reads now writes nothing. The
 * page keeps naming its picture while it has one (the window makes the copy,
 * `linkPictureWanted`); a page that has no picture now loses its file in the
 * open workspace's `folder`.
 */
export function keepLinkPreview(appDataDir: string, preview: LinkPreview | null, folder: string | null = null): LinkPreview | null {
  if (preview?.player !== null) return preview
  const all = load(appDataDir)
  const page = cut(preview.title, preview.siteName)
  const was = all.get(preview.url)
  // The picture's file stays named while the page has a picture: it is looked for when the window asks (`linkPictureWanted`).
  if (preview.image !== null && was?.picture !== undefined) page.picture = was.picture
  if (was === undefined || !sameCard(was, page)) {
    keepLast(all, preview.url, page, folder)
    save(appDataDir, all)
  }
  if (folder !== null && preview.image === null && was?.picture !== undefined) void removeLinkPicture(folder, preview.url)
  return preview
}

/** Kept again, a page goes last: the one kept longest ago goes first past the limit, with its picture in `folder`. */
function keepLast(all: Map<string, SnapshotLinkPreview>, url: string, page: SnapshotLinkPreview, folder: string | null): void {
  all.delete(url)
  all.set(url, page)
  for (const [address, gone] of all) {
    if (all.size <= KEPT_PAGES) break
    all.delete(address)
    if (gone.picture !== undefined && folder !== null) void removeLinkPicture(folder, address)
  }
}

/** The page of `url` names its picture at `path`; false when the page is no longer kept. */
function namePicture(appDataDir: string, url: string, path: string): boolean {
  const all = load(appDataDir)
  const page = all.get(url)
  if (page === undefined) return false
  // In its place: a picture written is no page kept again.
  if (page.picture !== path) {
    all.set(url, { ...page, picture: path })
    save(appDataDir, all)
  }
  return true
}

/**
 * Whether the open workspace's `folder` lacks the picture of the kept card
 * page of `url`, which the window then makes (`src/lib/link-pictures.ts`). A
 * picture already there is named by the page, and none is wanted; none is for
 * a page not kept, or with no workspace open.
 */
export async function linkPictureWanted(appDataDir: string, folder: string | null, url: string): Promise<boolean> {
  const page = folder === null ? undefined : load(appDataDir).get(url)
  if (folder === null || page === undefined) return false
  const found = await findLinkPicture(folder, url, page.picture ?? null)
  if (found === null) return true
  namePicture(appDataDir, url, found)
  return false
}

/**
 * Writes the window's copy of the picture of the kept card page of `url`
 * into the open workspace's `folder`, and the page names it. False when it
 * was refused (no workspace, a page not kept, bytes that are no JPEG or PNG)
 * or the page was forgotten meanwhile, whose removal follows the write.
 */
export async function keepLinkPictureBytes(appDataDir: string, folder: string | null, url: string, bytes: Uint8Array): Promise<boolean> {
  if (folder === null || !load(appDataDir).has(url)) return false
  const path = await writeLinkPicture(folder, url, bytes)
  return path !== null && namePicture(appDataDir, url, path)
}

/** Forgets the page of `url`, and its picture in the open workspace's `folder`: its card was taken off its row, or is read afresh. */
export function forgetKeptLinkPreview(appDataDir: string, url: string, folder: string | null = null): void {
  const all = load(appDataDir)
  if (all.delete(url)) save(appDataDir, all)
  if (folder !== null) void removeLinkPicture(folder, url)
}

/** The pages kept, by address: the phone's snapshot carries those its rows name. */
export function keptLinkPreviews(appDataDir: string): Readonly<Record<string, SnapshotLinkPreview>> {
  const all = load(appDataDir)
  asRecord ??= Object.fromEntries(all)
  return asRecord
}
