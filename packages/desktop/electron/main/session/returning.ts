// A version of a file Aleph wrote that comes back (backlog #2019, docs/plans/returning-files.md, part two): a sync
// service's late copy, or a copy restored from a backup. The reload would take it as another Aleph's write, by its
// mark or a writer's tenure; first, the rows it holds that the index holds in no live place come back. A Trash entry
// it tops comes back through Restore, so the rows added under it and its last move stay. A row deleted for good comes
// back from the file's text: its headings are grafted into the index's render of the file, which the reload by heading
// then reads through its merge branch, so the text typed since and the rows added since stay.
import { present } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { restoreBlocks } from '../services/trash.js'
import { notifyGraphChanged } from '../ipc/graph-changed.js'
import { returningRows, liveIn } from '../org-sync/returning.js'
import { withReturning } from '@aleph/org'
import { type SessionOpen, type Found, Stale } from './context.js'

export function installReturning(s: SessionOpen): void {
  /**
   * The rows each file of `changed` that `takes` names brings back: a Trash
   * entry it tops is restored here, and the rows deleted for good are
   * returned by path, for the reload by heading to graft. `Stale`, from a
   * file the jobs process read that is another by now, goes up to the caller.
   */
  s.bringBack = (changed: ReadonlyMap<string, Found | null>, takes: (path: string, blob: string) => boolean): Map<string, ReadonlySet<string>> => {
    const back = new Map<string, ReadonlySet<string>>()
    for (const [path, file] of changed) {
      if (file === null || !takes(path, file.record.blob)) continue
      const rows = returningRows(s.db, file.text(), s.last.read(path))
      if (rows.restore.length > 0) {
        restoreBlocks(s.current?.ctx ?? { db: s.db, requestOrgSync: s.requestOrgSync }, rows.restore)
        notifyGraphChanged()
        console.log(`[org] ${path} came back as a version Aleph wrote: ${rowsCount(rows.restore.length)} back from the Trash`)
      }
      if (rows.graft.size > 0) {
        back.set(path, rows.graft)
        console.log(`[org] ${path} came back as a version Aleph wrote: ${rowsCount(rows.graft.size)} back that Aleph no longer held`)
      }
    }
    return back
  }

  /** Whether `file` would bring a row back; true when it is another by now, so it is read again. */
  s.bringsBackHere = (path: string, file: Found): boolean => {
    try {
      const rows = returningRows(s.db, file.text(), s.last.read(path))
      return rows.restore.length > 0 || rows.graft.size > 0
    } catch (err) {
      if (err instanceof Stale) return true
      throw err
    }
  }
}

/**
 * `theirs` with each file of `back` grafted with the rows it brings back:
 * the index's render of the file (`own`), and the file's headings for those
 * rows at their place in it. The merge then reads it as the files' side.
 */
export function withBack(
  db: Database,
  theirs: ReadonlyMap<string, string>,
  own: ReadonlyMap<string, string>,
  back: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, string> {
  const out = new Map(theirs)
  if (back.size === 0) return out
  const live = liveIn(db)
  for (const [path, ids] of back) {
    if (!out.has(path)) continue
    out.set(path, withReturning(own.get(path) ?? '', present(out.get(path)), ids, live))
  }
  return out
}

/** `n` rows, in words: "1 row", "3 rows". */
const rowsCount = (n: number): string => `${n} ${n === 1 ? 'row' : 'rows'}`

/** The reload's log fragment for the rows the versions in `back` bring back, or nothing when they bring none. */
export function rowsBackNote(back: ReadonlyMap<string, ReadonlySet<string>>): string {
  const n = [...back.values()].reduce((sum, ids) => sum + ids.size, 0)
  return n === 0 ? '' : `, ${rowsCount(n)} back from a version Aleph wrote`
}
