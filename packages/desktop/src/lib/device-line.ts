// What Settings › Workspace says of each device that shares the workspace
// (EA13c, docs/plans/ea13-devices-in-sync.md, What you see): this computer
// by the platform's word, another by whether it's open or when it was last
// heard from, a day's silence as since when, named as the Calendar names a
// day, and the one that writes the folder's files marked so.

import { DAY_NAMES, MONTH_NAMES, type WorkspaceDevice } from '@aleph/shared'

const DAY_MS = 24 * 3600 * 1000
// Made once, as lib/block-times.ts's.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** A day as the Calendar names it (`formatDayLabel`): "Wednesday, 4 November", the year only outside `now`'s. */
export function dayName(at: Date, now: Date): string {
  const name = `${String(DAY_NAMES[at.getDay()])}, ${at.getDate()} ${String(MONTH_NAMES[at.getMonth()])}`
  return at.getFullYear() === now.getFullYear() ? name : `${name} ${at.getFullYear()}`
}

/** When another device was last heard from, in words. */
function heard(d: WorkspaceDevice, now: number): string {
  if (d.open) return 'Open now'
  if (d.heardAt === null) return 'Not heard from yet'
  const at = new Date(d.heardAt)
  const today = new Date(now)
  if (now - d.heardAt >= DAY_MS) {
    return `Not heard from since ${dayName(at, today)}`
  }
  return `Last heard from ${at.getDate() === today.getDate() ? 'at' : 'yesterday at'} ${clock.format(at)}`
}

/** The line under a device's name. */
export function deviceLine(d: WorkspaceDevice, thisComputer: string, now: number): string {
  const parts = [d.self ? thisComputer : d.kind === 'phone' ? `A phone. ${heard(d, now)}` : heard(d, now)]
  if (d.writes) parts.push('Writes the workspace’s files')
  return parts.map(p => `${p}.`).join(' ')
}
