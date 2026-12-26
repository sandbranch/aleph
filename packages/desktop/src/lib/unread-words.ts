// The words for a file or folder Aleph couldn't read, shared by the toast (#1362) and the failure card of a refused
// open (#2047): how its path is named, and why it couldn't be read.

import { ONLINE_ONLY_CODE, placeholderByCode, type SyncPlaceholder, type UnreadFile } from '@aleph/shared'

/** What the person sees in Finder of an unread entry: its path, or the folder it names. */
export const unreadName = (path: string): string =>
  path === '' ? 'the workspace folder' : path === 'calendar' ? 'the Calendar folder' : path === 'library' ? 'the Library folder' : path

/**
 * The reason for files one sync service keeps online only (#1942). iCloud's says only that the service keeps them, since
 * Aleph asks iCloud for the file. Nextcloud's and ownCloud's also say that Aleph can't download them, and how to keep the
 * folder on this computer, since neither service offers a call that only downloads.
 */
function serviceReason(service: SyncPlaceholder, one: boolean): string {
  const keeps = one ? 'it' : 'them'
  if (service.asks) return ` ${service.service} keeps ${keeps} online only.`
  return ` ${service.service} keeps ${keeps} online only, and Aleph can’t download ${keeps} itself. In ${service.service}, choose “Make always available locally” for the workspace folder.`
}

/** The reason given when every file failed for one cause it knows (#1362, #1363, #1399, #1942); none for a mix. */
export function unreadReason(files: readonly UnreadFile[]): string {
  const one = files.length === 1
  const all = (code: string): boolean => files.every((file) => file.code === code)
  if (all('EACCES')) return ` It has no permission to open ${one ? 'it' : 'them'}.`
  const service = placeholderByCode(files[0]?.code)
  if (service !== null && all(service.code)) return serviceReason(service, one)
  if (all(ONLINE_ONLY_CODE)) return one ? ' Its sync service keeps it online only.' : ' Their sync service keeps them online only.'
  return ''
}
