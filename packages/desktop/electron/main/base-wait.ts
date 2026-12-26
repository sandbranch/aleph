// A computer new to a workspace waits for the workspace's base on the opening card (backlog #1365, #1378,
// docs/plans/seeded-apart-rejoin.md, step 5): while the base is arriving, or while another computer that runs or holds a
// base says one will, the open holds up to a limit, so the computer joins the workspace's document where it would otherwise seed its
// own. The person can skip the wait; the open then seeds, and joins the base once it is whole (`document/rejoin.ts`).

import type { OpeningProgress } from '@aleph/shared'
import { askAway } from './workspace-folder.js'
import { documentSeeded } from './document/document.js'
import { DocumentFolder } from './document/folder.js'
import { lineageStands } from './document/role.js'
import type { OpenedByJob } from './open-job.js'
import type { JobResult, RunningJob } from './workspace-jobs.js'
import { now as clockNow } from '@aleph/shared/clock'

/** What the folder says of the workspace's base, for a computer about to open it. */
export type BaseComing = { kind: 'whole' } | { kind: 'arriving'; here: number; total: number | null } | { kind: 'devices' } | { kind: 'none' }

/**
 * `none` when this computer's document is seeded; else the base, whole or
 * arriving; else `devices` when another computer's lineage stands, any but
 * `device`'s, this computer's own (`lineageStands`: it runs, or its file names
 * a base; a phone never does); else `none`. Anything unreadable answers `none`.
 */
export function baseComing(dir: string, folder: string, device: string, now = clockNow()): BaseComing {
  try {
    if (documentSeeded(dir)) return { kind: 'none' }
    const probe = new DocumentFolder(folder, device)
    const state = probe.baseState()
    if (state.kind === 'whole') {
      // The logs past the base come with it (#1392).
      const away = probe.logsAwayPast(state.manifest)
      if (away.length === 0) return { kind: 'whole' }
      for (const [file, code] of away) askAway(file, code)
      return { kind: 'arriving', here: state.manifest.packs, total: state.manifest.packs + away.length }
    }
    if (state.kind === 'arriving') {
      // A base a sync service keeps online only, asked for (#1392).
      probe.askForBases(null)
      return { kind: 'arriving', here: state.here, total: state.total }
    }
    return probe.others().some((d) => {
      const f = probe.readDevice(d)
      return f !== null && lineageStands(f, now)
    })
      ? { kind: 'devices' }
      : { kind: 'none' }
  } catch (err) {
    // why: a probe that only decides whether the open waits; anything unreadable opens at once, as before the wait.
    console.error('[startup] the workspace base could not be read; the open goes on:', err)
    return { kind: 'none' }
  }
}

export interface BaseWait {
  run: RunningJob
  /** The person's skip: the wait ends now, and the open goes on. */
  skip(): void
}

/**
 * Reads `baseComing` every `pollMs`, telling `heard` how far a base has
 * arrived. It ends `{ ok: true }` once the base is whole or gone, at
 * `limitMs`, or on `skip()`; `stop()` ends it `{ ok: false, error: 'stopped' }`.
 */
export function startBaseWait(at: {
  dir: string
  folder: string
  device: string
  limitMs: number
  pollMs: number
  heard: (p: OpeningProgress) => void
}): BaseWait {
  const { dir, folder, device, limitMs, pollMs, heard } = at
  const started = performance.now()
  let resolveDone: (result: JobResult) => void = () => {}
  const done = new Promise<JobResult>((resolve) => {
    resolveDone = resolve
  })
  let timer: ReturnType<typeof setTimeout> | null = null
  let ended = false
  const end = (how: string, result: JobResult) => {
    if (ended) return
    ended = true
    if (timer !== null) clearTimeout(timer)
    // A warning's channel, as the lint allows a log: the e2e specs read the line.
    console.warn(`[startup] ${folder}: the wait for the workspace's base ${how} after ${String(Math.round(performance.now() - started))} ms`)
    resolveDone(result)
  }
  const tell = (coming: BaseComing) => {
    if (coming.kind === 'arriving' && coming.total !== null) heard({ phase: 'base', done: coming.here, total: coming.total, unit: 'files' })
    else heard({ phase: 'base' })
  }
  const poll = () => {
    timer = null
    if (ended) return
    const coming = baseComing(dir, folder, device)
    if (coming.kind === 'whole' || coming.kind === 'none') {
      end(coming.kind === 'whole' ? 'arrived' : 'ended: no base is coming', { ok: true })
      return
    }
    if (performance.now() - started >= limitMs) {
      end('ran out', { ok: true })
      return
    }
    tell(coming)
    timer = setTimeout(poll, Math.min(pollMs, Math.max(0, limitMs - (performance.now() - started))))
  }
  const first = baseComing(dir, folder, device)
  console.warn(`[startup] ${folder}: waiting up to ${String(Math.round(limitMs / 1000))} s for the workspace's base (${first.kind})`)
  tell(first)
  timer = setTimeout(poll, Math.min(pollMs, limitMs))
  return {
    run: {
      done,
      stop: () => {
        end('stopped', { ok: false, error: 'stopped' })
      },
    },
    skip: () => {
      end('skipped', { ok: true })
    },
  }
}

/** The wait's limit: `ALEPH_BASE_WAIT_MS` when it reads as a number of 0 or more, else two minutes. */
export function baseWaitLimit(): number {
  const set = process.env.ALEPH_BASE_WAIT_MS ?? ''
  const ms = Number(set)
  return set !== '' && Number.isFinite(ms) && ms >= 0 ? ms : BASE_WAIT_MS
}

/** How long a new computer waits for the workspace's base at most, ms: two minutes. */
const BASE_WAIT_MS = 120_000

/**
 * What the open reads of the jobs process's work, when a job built the index
 * before the wait and another joined the base after it: the build's path,
 * both times, the files either left out, the join's document work, and what
 * the build dropped of what the old index left out of the files (#2016).
 */
export function openedBoth(before: OpenedByJob | null, after: OpenedByJob | null): OpenedByJob | null {
  if (before === null || after === null) return after ?? before
  return {
    path: before.path,
    ms: before.ms + after.ms,
    leftOut: [...new Set([...before.leftOut, ...after.leftOut])],
    heldBack: before.heldBack || after.heldBack,
    documentDone: after.documentDone,
    ...(before.dropped === undefined ? {} : { dropped: before.dropped }),
  }
}
