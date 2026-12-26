// A file a sync service keeps online only by putting another file in its place (#1363, #1942,
// docs/plans/icloud-placeholders.md, docs/plans/sync-placeholders.md): macOS 13's iCloud removes the file and writes a
// small hidden `.<name>.icloud` beside it; Nextcloud's and ownCloud's suffix mode write `<name>.nextcloud` or
// `<name>.owncloud`, holding one space, with the file's own time, then remove the file. No test can use a sync
// service, and the listing reads names only, so a placeholder on disk is exactly what Aleph meets. `evict` makes one
// for a service (iCloud by default), keeping the file's bytes and times, and `download` brings the file back as the
// service's download does. It is its own module: `unreadable-files.ts` is loaded inside the `node:fs` mock's factory
// and can't import `node:fs`.

import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { SYNC_PLACEHOLDERS, type SyncPlaceholder } from '@aleph/shared'

/** A sync service whose placeholder a test can make. */
export type PlaceholderService = SyncPlaceholder['service']

/** What each evicted file held, by its resolved path, with the service that evicted it, for `download`. */
const evicted = new Map<string, { bytes: Buffer; atime: Date; mtime: Date; service: PlaceholderService }>()

/** Where the service's placeholder of `file` lies: `.<name>.icloud`, `<name>.nextcloud` or `<name>.owncloud` beside it. */
export function placeholderOf(file: string, service: PlaceholderService = 'iCloud'): string {
  const entry = SYNC_PLACEHOLDERS.find((p) => p.service === service)
  if (entry === undefined) throw new Error(`no placeholder is known for ${service}`)
  return join(dirname(file), entry.nameFor(basename(file)))
}

/**
 * `file` as the service leaves a file it keeps online only: the placeholder written first, with the file's times,
 * then the file removed. iCloud's holds a few bytes of its own, Nextcloud's and ownCloud's one space. The file's bytes
 * and times are kept for `download`.
 */
export function evict(file: string, service: PlaceholderService = 'iCloud'): void {
  const stat = statSync(file)
  evicted.set(resolve(file), { bytes: readFileSync(file), atime: stat.atime, mtime: stat.mtime, service })
  const placeholder = placeholderOf(file, service)
  writeFileSync(placeholder, service === 'iCloud' ? 'bplist00 iCloud placeholder (test)' : ' ')
  utimesSync(placeholder, stat.atime, stat.mtime)
  rmSync(file)
}

/** The service's download of an evicted file: its own bytes and times back, or `text` (a version another device wrote) with the time now; then the placeholder removed. */
export function download(file: string, text?: string): void {
  const kept = evicted.get(resolve(file))
  if (kept === undefined) throw new Error(`${file} was never evicted`)
  writeFileSync(file, text ?? kept.bytes)
  if (text === undefined) utimesSync(file, kept.atime, kept.mtime)
  rmSync(placeholderOf(file, kept.service))
  evicted.delete(resolve(file))
}
