// Every sync service that keeps a file online only by putting another file in
// its place, named in one table (#1942, docs/plans/sync-placeholders.md). The
// folder's listing, the `.aleph/` files, the devices' files and the identity
// folder all read placeholders from here, so a file a service keeps online
// only is never read as a file deleted outside Aleph.

import { CLOUD_ONLY_CODE, NEXTCLOUD_ONLY_CODE, OWNCLOUD_ONLY_CODE } from './types/workspace.js'

/** A sync service that keeps a file online only by putting another file in its place (#1942). */
export interface SyncPlaceholder {
  /** The service's name as the window says it. */
  service: 'iCloud' | 'Nextcloud' | 'ownCloud'
  /** The code a reader gives the file while its placeholder stands (`UnreadFile.code`). */
  code: string
  /** Whether Aleph can ask the service for the file and nothing else (`askCloudForFile`). */
  asks: boolean
  /** The placeholder's name for a file named `name`, in the same folder. */
  nameFor: (name: string) => string
  /** The name of the file the directory entry `entry` stands for; null when it is no placeholder of this service. */
  heldBy: (entry: string) => string | null
}

/** The file name a placeholder's entry holds, by the service's pattern; null for any other entry. */
const held =
  (pattern: RegExp) =>
  (entry: string): string | null =>
    pattern.exec(entry)?.[1] ?? null

export const SYNC_PLACEHOLDERS: readonly SyncPlaceholder[] = [
  // macOS 13's iCloud Drive: a hidden `.<name>.icloud` where the file was (#1363, docs/plans/icloud-placeholders.md).
  { service: 'iCloud', code: CLOUD_ONLY_CODE, asks: true, nameFor: (name) => `.${name}.icloud`, heldBy: held(/^\.(.+)\.icloud$/u) },
  // Nextcloud's suffix mode, on Linux and in the Mac's classic sync: `<name>.nextcloud`, holding one space
  // (nextcloud/desktop, src/libsync/vfs/suffix/vfs_suffix.cpp; the suffix is APPLICATION_VIRTUALFILE_SUFFIX in NEXTCLOUD.cmake).
  { service: 'Nextcloud', code: NEXTCLOUD_ONLY_CODE, asks: false, nameFor: (name) => `${name}.nextcloud`, heldBy: held(/^(.+)\.nextcloud$/u) },
  // ownCloud's client, versions 2 to 6, on Linux and the Mac: `<name>.owncloud`, by the same suffix plugin
  // (owncloud/client, src/plugins/vfs/suffix/; APPLICATION_VIRTUALFILE_SUFFIX in OWNCLOUD.cmake).
  { service: 'ownCloud', code: OWNCLOUD_ONLY_CODE, asks: false, nameFor: (name) => `${name}.owncloud`, heldBy: held(/^(.+)\.owncloud$/u) },
]

/** The file a directory entry stands for, with its service's code; null for an entry that is no placeholder. */
export function placeholderOfEntry(entry: string): { name: string; code: string } | null {
  for (const p of SYNC_PLACEHOLDERS) {
    const name = p.heldBy(entry)
    if (name !== null) return { name, code: p.code }
  }
  return null
}

/** The service whose placeholder `code` names; null for any other code. */
export function placeholderByCode(code: string | undefined): SyncPlaceholder | null {
  return SYNC_PLACEHOLDERS.find((p) => p.code === code) ?? null
}
