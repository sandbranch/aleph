import { useEffect } from 'react'
import { CLOUD_ONLY_CODE, ONLINE_ONLY_CODE, type NodeVersion, type ReloadPlace, type UnreadFile, type WorkspaceReload, present } from '@aleph/shared'
import { useHistory } from '../contexts/HistoryContext.js'
import { localDataService } from '../services/local-data-service.js'
import { showToast, type ToastAction } from '../lib/toast.js'

/** The toast's words for a reload from the file (LR1, docs/plans/live-reload.md). */
export function reloadToastText(reload: WorkspaceReload): string {
  const { headings, conflicts } = reload
  const updated = headings === 0 ? 'Updated from the file' : `Updated from the file: ${headings} heading${headings === 1 ? '' : 's'}`
  return conflicts === 0 ? updated : `${updated}, ${conflicts} kept beside yours`
}

/** The toast's words for files in the folder the load leaves out (EA12a): each named, up to three. */
export function leftOutToastText(files: readonly string[]): string {
  const named = files.length <= 3 ? files.join(', ') : `${files.slice(0, 2).join(', ')} and ${files.length - 2} more`
  return `Left out of the workspace: ${named}`
}

/** What the person sees in Finder of an unread entry: its path, or the folder it names. */
const unreadName = (path: string): string =>
  path === '' ? 'the workspace folder' : path === 'calendar' ? 'the Calendar folder' : path === 'library' ? 'the Library folder' : path

/** The reason a toast gives when every file failed for one cause it knows (#1362, #1363, #1399); none for a mix. */
function unreadReason(files: readonly UnreadFile[]): string {
  const one = files.length === 1
  const all = (code: string): boolean => files.every(file => file.code === code)
  if (all('EACCES')) return ` It has no permission to open ${one ? 'it' : 'them'}.`
  if (all(CLOUD_ONLY_CODE)) return ` iCloud keeps ${one ? 'it' : 'them'} online only.`
  if (all(ONLINE_ONLY_CODE)) return one ? ' Its sync service keeps it online only.' : ' Their sync service keeps them online only.'
  return ''
}

/**
 * The toast's words for files and folders the session couldn't read (#1362): each named, up to three, with the
 * reason when every one was refused by permission, every one is a file iCloud keeps online only (#1363), or every
 * one is a file whose bytes a sync service keeps online only, which names no service (#1399). The nodes they hold
 * stay, and Aleph tries again by itself.
 */
export function unreadToastText(files: readonly UnreadFile[]): string {
  const names = files.map(file => unreadName(file.path))
  const named = names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${String(names.length - 2)} more`
  const one = files.length === 1
  return `Aleph couldn’t read ${named}.${unreadReason(files)} ${one ? 'Its' : 'Their'} nodes stay as they were, and Aleph tries again by itself.`
}

/** How far before the reload its History version may be dated: it is committed as the reload starts. */
const VERSION_SLACK_MS = 60_000

/**
 * The version that shows what a reload changed under a place: the oldest
 * since the reload that changed its rows. The reload's own, when the rows
 * it brought carry ids (the backlog's script writes them); Aleph's save
 * right after it otherwise, which gives a heading typed in Emacs its id,
 * since History tells rows apart by id. The reload's own version when
 * neither marks a row; the newest when none is found.
 */
export function reloadVersion(versions: readonly NodeVersion[], at: number): number {
  let reload = -1
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = present(versions[i])
    if (v.at < at - VERSION_SLACK_MS) continue
    if (v.writer === 'outside' && reload === -1) reload = i
    if (reload !== -1 && v.changed > 0) return i
  }
  return reload === -1 ? 0 : reload
}

/**
 * The toast's "Show what changed" (your answer of 2026-11-13): one place
 * opens in History at the reload's version, its rows marked; several open a
 * list of them, each with how many of its rows changed, each opening the
 * same way. None for a reload History has no version of (another computer
 * writes the files), or that names no place.
 */
export function reloadToastActions(reload: WorkspaceReload, open: (place: ReloadPlace) => void): ToastAction[] {
  if (!reload.versioned || reload.places.length === 0) return []
  const label = 'Show what changed'
  if (reload.places.length === 1) return [{ label, run: () => { open(present(reload.places[0])) } }]
  return [{
    label,
    run: () => {},
    menu: reload.places.map(place => ({
      key: place.blockId,
      title: place.label,
      ancestors: place.ancestors,
      aside: `${place.rows} ${place.rows === 1 ? 'row' : 'rows'}`,
      run: () => { open(place) },
    })),
  }]
}

/**
 * Says each reload from the file in the window's toast as soon as the reload's
 * message arrives, with what it changed a click away. The window's rows land
 * through the graph's change sets, one read later, so the toast can show up to
 * about a tenth of a second before them (#1934). It also says each file the load
 * leaves out, once a session; and each file or folder it can't read, once a
 * session, as a failure.
 */
export function useWorkspaceReloadToast(): void {
  const { openHistory } = useHistory()
  useEffect(() => localDataService.onWorkspaceReloaded(reload => {
    const open = (place: ReloadPlace) => void openHistory(place.blockId, versions => reloadVersion(versions, reload.at))
    showToast(reloadToastText(reload), reloadToastActions(reload, open))
  }), [openHistory])
  useEffect(() => localDataService.onWorkspaceLeftOut(files => showToast(leftOutToastText(files))), [])
  useEffect(() => localDataService.onWorkspaceUnread(files => showToast(unreadToastText(files), [], { failed: true })), [])
}
