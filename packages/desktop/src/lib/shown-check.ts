// The window's check of what it shows (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md, The checks): with the
// e2e harness's ALEPH_VERIFY_CHANGES, once a landing settles, every list and
// row on screen that registered here is read again and compared with what it
// shows. A difference that holds once the window is quiet again names the
// change sets landed before it, and goes to the main process's log, which
// fails the spec (`e2e/workspace.ts`). It holds the map's whole promise
// (`lib/land-changes.ts`): a narrowed landing shows what a refresh of
// everything would.
//
// A read that runs its own search (unlinked mentions, Related) is current
// at every pause until EA9, and registers nothing. A search node's results
// register since EA8, which names the node in the change set that changed
// them.

import { useEffect, useRef } from 'react'
import { callsInFlight, reportChangeMiss, verifiesChanges } from './ipc.js'
import { historyScope } from './history-scope.js'

const ON = verifiesChanges()

/** What the window shows, named; null when it shows nothing to check yet. A function is asked at the check. */
type Label = string | null | (() => string | null)

interface Shown {
  label: Label
  read: () => Promise<unknown>
  shown: unknown
}

const registered = new Set<{ current: Shown }>()

/** How long the window must be quiet after a landing before it reads everything again. */
const QUIET_MS = 300

let seqs: number[] = []
let landings = 0
let timer: ReturnType<typeof setTimeout> | null = null

function schedule(): void {
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void check()
  }, QUIET_MS)
}

/**
 * JSON with every object's keys sorted, so a value built by hand compares with one read. A key named `updatedAt` is
 * left out: a write that moves only a node's edited time names it in `edited` and raises no topic of its row
 * (#1910), so a row read earlier holds the old time. What shows the time checks it where it shows it: the Last
 * edited field its label, a list its order, a view its shown dates.
 */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) return { __map: [...v.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))) }
    if (v instanceof Set) return { __set: [...v].sort() }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => k !== 'updatedAt')
          .sort(([a], [b]) => a.localeCompare(b)),
      )
    }
    return v
  })
}

/** Each registered read whose answer differs from what is shown: its label, and both. */
async function differences(only?: ReadonlySet<string>): Promise<Array<{ label: string; shown: string; fresh: string }>> {
  const entries = [...registered]
    .map((r) => ({ ...r.current, label: typeof r.current.label === 'function' ? r.current.label() : r.current.label }))
    .filter((s): s is Shown & { label: string } => s.label !== null && (only === undefined || only.has(s.label)))
  const fresh = await Promise.all(entries.map((e) => e.read().then((v) => stable(v), () => null)))
  const out: Array<{ label: string; shown: string; fresh: string }> = []
  entries.forEach((e, i) => {
    const read = fresh[i]
    // A read that failed (a block gone as the check ran) proves nothing.
    if (read === null || read === undefined) return
    const shown = stable(e.shown)
    if (shown !== read) out.push({ label: e.label, shown, fresh: read })
  })
  return out
}

/** The two texts around where they first differ, each cut to a readable length. */
function apart(shown: string, fresh: string): [string, string] {
  let at = 0
  while (at < shown.length && at < fresh.length && shown[at] === fresh[at]) at++
  const from = Math.max(0, at - 300)
  const cut = (text: string) => `${from > 0 ? '…' : ''}${text.slice(from, at + 900)}${text.length > at + 900 ? '…' : ''}`
  return [cut(shown), cut(fresh)]
}

async function check(): Promise<void> {
  // A version in History reads from the version; a call still out may be a
  // read a landing set off.
  if (historyScope() !== null) return
  if (callsInFlight() > 0) {
    schedule()
    return
  }
  const at = landings
  const landed = seqs
  const first = await differences()
  if (first.length === 0 || landings !== at) {
    if (landings === at) seqs = seqs.filter((s) => !landed.includes(s))
    return
  }
  // A read set off by the landing may still be on its way: a difference
  // counts once it holds through another quiet moment with nothing landed.
  await new Promise((resolve) => setTimeout(resolve, QUIET_MS))
  if (landings !== at || callsInFlight() > 0) {
    schedule()
    return
  }
  const held = await differences(new Set(first.map((d) => d.label)))
  if (landings !== at) {
    schedule()
    return
  }
  seqs = seqs.filter((s) => !landed.includes(s))
  for (const d of held) {
    const [shown, fresh] = apart(d.shown, d.fresh)
    const text = `${d.label}, after change sets ${landed.join(', ') || '(none)'}:\n  shown ${shown}\n  fresh ${fresh}`
    console.warn(`[changes] the window shows what a fresh read does not: ${text}`)
    reportChangeMiss(text)
  }
}

export const shownCheck = {
  /** A landing notified its topics: once the window is quiet, everything registered is read again. */
  landed(landedSeqs: readonly number[]): void {
    if (!ON) return
    landings++
    seqs.push(...landedSeqs)
    schedule()
  },
}

function useShownCheckOn(label: Label, read: () => Promise<unknown>, shown: unknown): void {
  const ref = useRef<Shown>({ label, read, shown })
  ref.current = { label, read, shown }
  useEffect(() => {
    registered.add(ref)
    return () => { registered.delete(ref) }
  }, [])
}

/**
 * Register what a hook shows, under `label`, with the read that would show
 * it fresh: the window's check compares the two once a landing settles. A
 * no-op unless the e2e harness turned the check on, so the hooks' order holds
 * for the session either way.
 */
export const useShownCheck: (label: Label, read: () => Promise<unknown>, shown: unknown) => void = ON
  ? useShownCheckOn
  : () => {}
