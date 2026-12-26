// The activity log: what Aleph records as you move through the workspace, in
// `activity.db` beside the index. Nothing here reaches the org file or the
// index; Recent reads it.
//
// The renderer reports views, peeks, the row holding the caret, and undo and
// redo (`report`). The main process adds the writes, after each call returns
// (`beforeCall`, from the IPC dispatcher), the window's focus and idle time
// (`activity-attention.ts`), and the workspace opening and closing. Each event
// carries the page on screen, the node of the last view.

import type { Database } from 'better-sqlite3'
import { ACTIVITY_RETENTION_DAYS, type ActivityEventKind, now as clockNow } from '@aleph/shared'
import { openActivityDb } from '../db/activity/index.js'
import type { PreferenceStore } from '../preferences.js'
import { CHANNELS, type Placed } from './activity-channels.js'
import { visitsOf, type LoggedEvent } from './activity-visits.js'
import type { ActivityPort } from './context.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** The shortest stretch without input recorded as idle. Every rule sits above it. */
export const IDLE_FLOOR_MS = 10_000

/** A repeat of the last action within this long extends it: typing in a row is one event. */
const REPEAT_MS = 30_000

/** The activity log: what a service asks of it is all it has (`ActivityPort`, context.ts). */
export type ActivityLog = ActivityPort

export interface ActivityLogOptions {
  preferences: PreferenceStore
  now?: () => number
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** Open the workspace's activity log in its index folder `dir`. */
export function openActivityLog(dir: string, opts: ActivityLogOptions): ActivityLog {
  return createActivityLog(openActivityDb(dir), opts)
}

/** The log over an open, migrated activity database: the file, or one in memory under test. */
export function createActivityLog(db: Database, opts: ActivityLogOptions): ActivityLog {
  const now = opts.now ?? clockNow
  const insert = db.prepare('INSERT INTO activity_events (at, kind, block, page, detail) VALUES (?, ?, ?, ?, ?)')
  const extend = db.prepare('UPDATE activity_events SET detail = ? WHERE id = ?')

  db.prepare('DELETE FROM activity_events WHERE at < ?').run(now() - ACTIVITY_RETENTION_DAYS * DAY_MS)
  const readViews = db.prepare(
    "SELECT id, block FROM activity_events WHERE kind = 'view' AND block IS NOT NULL AND id < ? ORDER BY id DESC LIMIT ?",
  )
  const readSpan = db.prepare('SELECT at, kind, block, detail FROM activity_events WHERE at >= ? AND at < ? ORDER BY at, id')

  /** The node of the last view: the page on screen. */
  let page: string | null = null
  /** The last event written, while it is an action a repeat can extend. */
  let lastAction: { id: number | bigint; channel: string; block: string | null; detail: Record<string, unknown>; at: number } | null = null
  /** The undo or redo whose writes are arriving, between its start and its end. */
  let replaying: 'undo' | 'redo' | null = null
  /** When the current idle stretch started, while one is open. */
  let idleSince: number | null = null
  let lastIdle = 0
  let open = true

  const recording = () => open && opts.preferences.get().recordActivity

  function write(at: number, kind: ActivityEventKind, block: string | null, detail: Record<string, unknown> | null): number | bigint | null {
    if (!recording()) return null
    lastAction = null
    try {
      return insert.run(at, kind, block, page, detail === null ? null : JSON.stringify(detail)).lastInsertRowid
    } catch (err) {
      // The log is a convenience: a failed write never fails what you did.
      console.error('[activity] an event was not recorded:', err)
      return null
    }
  }

  function endIdle(at: number): void {
    if (idleSince === null) return
    const since = idleSince
    idleSince = null
    if (at - since >= IDLE_FLOOR_MS) write(since, 'idle', null, { ms: at - since })
  }

  function action(channel: string, block: string | null, detail: Record<string, unknown>): void {
    const at = now()
    const last = lastAction
    // A save that only relabels links folds with its own kind: a rule leaves
    // those out, and an edit folded into one would go with it.
    const sameKind = last !== null && (last.detail['labels'] === true) === (detail['labels'] === true)
    if (last !== null && sameKind && last.channel === channel && last.block === block && at - last.at < REPEAT_MS && recording()) {
      const n = typeof last.detail['n'] === 'number' ? last.detail['n'] : 1
      // The links each save added (`linked`), all of them.
      const linked = [...new Set([...strings(last.detail['linked']), ...strings(detail['linked'])])]
      last.detail = { ...last.detail, n: n + 1, last: at, ...(linked.length > 0 ? { linked } : {}) }
      last.at = at
      try {
        extend.run(JSON.stringify(last.detail), last.id)
      } catch (err) {
        console.error('[activity] an event was not recorded:', err)
      }
      return
    }
    const full = { channel, ...detail, ...(replaying === null ? {} : { step: replaying }) }
    const id = write(at, 'action', block, full)
    if (id !== null) lastAction = { id, channel, block, detail: full, at }
  }

  write(now(), 'open', null, null)

  return {
    report(r) {
      const at = Number.isFinite(r.at) ? r.at : now()
      switch (r.kind) {
        case 'view':
          page = r.block
          write(at, 'view', r.block, {
            via: r.via,
            ...(r.section !== undefined ? { section: r.section } : {}),
            ...(r.stack !== undefined ? { stack: r.stack } : {}),
            ...(r.pathFrom !== undefined ? { pathFrom: r.pathFrom } : {}),
          })
          return
        case 'peek':
          write(at, 'peek', r.block, { host: r.host, open: r.open })
          return
        case 'row':
          write(at, 'row', r.block, { ms: r.ms, placement: r.placement, ...(r.title === true ? { title: true } : {}) })
          return
        case 'history':
          // Nothing folds across either end: the writes between are the step's.
          lastAction = null
          if (r.phase === 'start') {
            replaying = r.step
            return
          }
          replaying = null
          write(at, 'history', null, { step: r.step, ms: r.ms })
          return
      }
    },

    beforeCall(index, channel, args) {
      const use = CHANNELS[channel]
      if (use === undefined || typeof use === 'string' || !recording()) return null
      let compared: Record<string, unknown> | null = null
      try {
        const c = use.compare?.(index, args) ?? null
        if (c === 'same') return null
        compared = c
      } catch (err) {
        console.error(`[activity] ${channel} was not compared:`, err)
      }
      let before: Placed | null = null
      const id = use.placement === undefined ? undefined : args[use.placement]
      if (typeof id === 'string') {
        try {
          const row = index.prepare('SELECT block_id, parent_id FROM placements WHERE id = ?').get(id) as
            | { block_id: string; parent_id: string | null }
            | undefined
          if (row !== undefined) before = { block: row.block_id, parent: row.parent_id }
        } catch (err) {
          console.error(`[activity] ${channel}'s placement was not read:`, err)
        }
      }
      return result => {
        try {
          const t = use.target(args, result, before)
          action(channel, t.block, {
            ...(t.parent != null ? { parent: t.parent } : {}),
            ...(t.made !== undefined && t.made.length > 0 ? { made: t.made } : {}),
            ...t.detail,
            ...compared,
          })
        } catch (err) {
          console.error(`[activity] ${channel} was not recorded:`, err)
        }
      }
    },

    windowFocus(focused) {
      const at = now()
      if (!focused) endIdle(at)
      lastIdle = 0
      write(at, 'window', null, { focused })
    },

    idleSample(seconds) {
      const at = now()
      const ms = Math.max(0, seconds) * 1000
      // Input since the last sample ends the stretch, at the input.
      if (idleSince !== null && ms < lastIdle) endIdle(at - ms)
      if (idleSince === null && ms >= IDLE_FLOOR_MS) idleSince = at - ms
      lastIdle = ms
    },

    system(what) {
      const at = now()
      if (what === 'lock' || what === 'suspend') endIdle(at)
      write(at, 'system', null, { what })
    },

    pageGone(gone) {
      write(now(), 'gone', null, { ...gone })
    },

    isRecording: () => opts.preferences.get().recordActivity,

    setRecording(on) {
      if (on === opts.preferences.get().recordActivity) return
      // The switch is the last event of a recording, or the first.
      if (!on) write(now(), 'system', null, { what: 'recording-off' })
      opts.preferences.set({ recordActivity: on })
      if (on) write(now(), 'system', null, { what: 'recording-on' })
    },

    recentViews(limit, beforeId) {
      if (!open) return []
      return readViews.all(beforeId ?? Number.MAX_SAFE_INTEGER, limit) as Array<{ id: number; block: string }>
    },

    visits(from, to, zone) {
      if (!open) return []
      // A day before: a page left open over midnight starts there.
      const events = readSpan.iterate(from - DAY_MS, to) as IterableIterator<LoggedEvent>
      return visitsOf(events, from, to, now(), zone)
    },

    close() {
      if (!open) return
      const at = now()
      endIdle(at)
      write(at, 'close', null, null)
      open = false
      try {
        db.close()
      } catch (err) {
        console.error('[activity] failed to close the log:', err)
      }
    },
  }
}
