// The formulas in sentences as the phone's snapshot carries them (FX5,
// docs/plans/fx5-formulas-in-a-sentence.md 2.17). The build writes each as a
// `text` run holding an empty `formula`, its `s` the formula as plain text;
// the main process's keeper works the values out, as it does a formula
// node's (`withFormulas`), and the write fills the runs.
//
// The main process reads the sentences in 8 ms slices (`inlineValues`), as it
// reads the properties set by a formula (`snapshot-computed.ts`): 10,000
// sentences read whole held it 92 ms the first time and 31 ms after (step 6),
// past a frame from about 5,000. A write with no time to wait reads for a
// quarter second at most (`inlineValuesNow`).

import type { GraphSnapshot, SnapshotInline, SnapshotRun } from '@aleph/shared'
import type { Ctx } from '../services/context.js'
import { nextTurn } from './snapshot-computed.js'

/** The session's read of the formulas in the named sentences, each node's in its text's order (`SnapshotSession.inline`). */
export type InlineRead = (ctx: Ctx, ids: readonly string[]) => ReadonlyMap<string, readonly SnapshotInline[]>

/** Each formula in the sentences a read gave, by node. */
export type InlineValues = Map<string, readonly SnapshotInline[]>

const SLICE_MS = 8
/**
 * The sentences read between two looks at the clock, each read one or two
 * statements: about 1.2 ms of a keeper's work holding none of their cells
 * (9 µs a sentence of one formula), 4 ms if each held 20.
 */
const BATCH = 128
/** How long a write with no time to wait reads (`inlineValuesNow`); the sentences left carry no value until the next snapshot. */
const NOW_MS = 250

const holdsFormula = (run: SnapshotRun): run is SnapshotRun & { t: 'text' } => run.t === 'text' && run.formula !== undefined

/** The nodes of a snapshot whose text holds a formula, whose values the formulas' keeper answers. */
export function inlineNodesOf(snapshot: GraphSnapshot): string[] {
  return Object.entries(snapshot.nodes).flatMap(([id, node]) => (node.runs?.some(holdsFormula) === true ? [id] : []))
}

/**
 * The formulas in the sentences `ids` names, read `BATCH` at a time, in
 * slices of 8 ms or a little more, each its own turn of the main process's
 * loop. None with no read (no keeper). Null when `stop` says the run is over,
 * or the index closed between two slices.
 */
export async function inlineValues(
  ctx: Ctx,
  ids: readonly string[],
  read: InlineRead | undefined,
  stop: () => boolean = () => false,
): Promise<InlineValues | null> {
  const out: InlineValues = new Map()
  if (read === undefined || ids.length === 0) return out
  // The reads start in a turn of their own: the one that asked may have spent its time.
  await nextTurn()
  let start = performance.now()
  for (let i = 0; i < ids.length; i += BATCH) {
    if (performance.now() - start > SLICE_MS) {
      await nextTurn()
      start = performance.now()
    }
    if (stop() || !ctx.db.open) return null
    for (const [id, formulas] of read(ctx, ids.slice(i, i + BATCH))) out.set(id, formulas)
  }
  return stop() ? null : out
}

/** The same with no waiting, for a write that has no time to wait: read for `ms` at most, the sentences left carrying no value. */
export function inlineValuesNow(ctx: Ctx, ids: readonly string[], read: InlineRead | undefined, ms = NOW_MS): InlineValues {
  const out: InlineValues = new Map()
  if (read === undefined) return out
  const until = performance.now() + ms
  for (let i = 0; i < ids.length && performance.now() < until; i += BATCH) {
    for (const [id, formulas] of read(ctx, ids.slice(i, i + BATCH))) out.set(id, formulas)
  }
  return out
}

/**
 * `snapshot` with each formula run of the nodes `worked` names holding what
 * the keeper worked out, the runs and the formulas taken in the text's
 * order. A run takes a value only while its text is the formula's: a row
 * edited between the build and the write keeps its runs empty from the first
 * that differs, and the snapshot after its save fills them.
 */
export function withInline(snapshot: GraphSnapshot, worked: ReadonlyMap<string, readonly SnapshotInline[]>): GraphSnapshot {
  for (const [id, formulas] of worked) {
    const runs = (Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id]?.runs : undefined) ?? []
    let at = 0
    for (const run of runs) {
      if (!holdsFormula(run)) continue
      const next = formulas[at++]
      if (next?.s !== run.s) break
      const links = run.formula?.links
      run.formula = { ...next.formula, ...(links === undefined ? {} : { links }) }
    }
  }
  return snapshot
}
