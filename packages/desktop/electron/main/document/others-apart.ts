// Whether another of your computers holds a document apart from this one's (backlog #1952,
// docs/plans/attachments-cleared-by-lineage.md): it may name files in `assets/` that no log this one takes tells of.

import { existsSync } from 'node:fs'
import { LOGS_KEPT_MS, NAMED_HEAD, type DocumentFolder, type Rejoined } from './folder.js'
import { sameSeed } from './lineage.js'
import type { BucketStore } from './store.js'

/** What the check reads of the folder. */
export type OthersFolder = Pick<DocumentFolder, 'others' | 'readDevice' | 'hasFacts' | 'logs' | 'logHead'>

/** How far this computer has heard a device's log of a day. */
export type HeardLogs = Pick<BucketStore, 'heard'>

/**
 * Whether another computer's document is apart from `mine`, this document's seed. Its `device.json` names another seed,
 * or a log of its does: sync can bring either first. A closed computer that wrote no base counts, where `lineageStands`
 * leaves it out, since its edits wait in its app data. Facts that are there and won't read count as apart until they do.
 * A phone, and a file or log that names no seed, count as together. A computer that joined again counts until what it
 * wrote while apart is heard (`rejoined`): its facts can come before its log.
 */
export function othersApart(folder: OthersFolder, store: HeardLogs, at: { mine: string | null; now: number }): boolean {
  const { mine, now } = at
  return folder.others().some((device) => {
    const facts = folder.readDevice(device)
    if (facts === null && folder.hasFacts(device)) return true
    if (facts?.kind === 'phone') return false
    if (facts?.rejoined !== undefined && !heardMark(store, { device, mark: facts.rejoined, now })) return true
    return !sameSeed(facts?.seed ?? null, mine) || folder.logs(device).some((log) => logApart(folder, log, mine))
  })
}

/**
 * Whether this computer has heard a device's log as far as its mark. A day folded since is smaller, and heard whole; the
 * log a join retires is folded and empty, and has nothing of it yet (`retireLogs`). Past LOGS_KEPT_MS the log may be
 * gone, held by the base.
 */
function heardMark(store: HeardLogs, at: { device: string; mark: Rejoined | null; now: number }): boolean {
  const { device, mark, now } = at
  if (mark === null) return false
  if (now - Date.parse(mark.day.replace('/', '-')) > LOGS_KEPT_MS) return true
  const heard = store.heard(device, mark.day)
  return heard !== undefined && (heard.offset >= mark.end || (heard.folded === 1 && heard.offset > NAMED_HEAD))
}

/** Whether a log holds records of another seed. One kept online only isn't opened, which would download it: `inStep` waits for it until it is heard. */
function logApart(folder: OthersFolder, log: { path: string; size: number; away?: string }, mine: string | null): boolean {
  if (log.away !== undefined || log.size <= NAMED_HEAD) return false
  try {
    return !sameSeed(folder.logHead(log.path).seed, mine)
  } catch (err) {
    // why: a log gone since the listing was retired by its computer; one that is there and won't open counts as apart, since what it holds is unknown.
    if (!existsSync(log.path)) return false
    console.error(`[document] the log ${log.path} could not be read:`, err)
    return true
  }
}
