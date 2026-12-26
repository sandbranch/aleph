// How far a computer's log holds what it wrote while its document was apart (backlog #1952,
// docs/plans/attachments-cleared-by-lineage.md, part 2): kept in `document.db` from the join itself, and named in its
// `device.json` by the role and the document alike. Its new seed reaches the others before those edits do.

import { NAMED_HEAD, rejoinedIn, type DocumentFolder, type Rejoined } from './folder.js'
import type { BucketStore } from './store.js'

const KEY = 'rejoined'

/** The join taken: its edits from the time apart have still to reach its log. In the transaction that takes the lineage, so no facts name one without the other. */
export function awaitRejoined(store: BucketStore): void {
  store.setMeta(KEY, 'null')
}

/** The mark as `device.json` holds it: null until the log holds the edits, and nothing for a computer that never joined again. */
export function rejoinedMark(store: BucketStore): { rejoined?: Rejoined | null } {
  const mark = store.meta(KEY)
  return mark === null ? {} : rejoinedIn(JSON.parse(mark))
}

/** After the log took what waited for it: the mark set where a join awaits one, or dropped with nothing written apart. Whether it changed. */
export function markRejoined(folder: DocumentFolder, store: BucketStore): boolean {
  if (store.meta(KEY) !== 'null') return false
  const last = folder.logs().at(-1)
  store.setMeta(KEY, last === undefined || last.size <= NAMED_HEAD ? null : JSON.stringify({ day: last.day, end: last.size }))
  return true
}
