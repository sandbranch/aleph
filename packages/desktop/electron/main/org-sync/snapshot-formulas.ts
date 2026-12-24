// The formula nodes' part of the phone's snapshot: which nodes hold a formula,
// and the result and list the formulas' keeper answers for each, set onto
// the snapshot (FX2, FX6). Moved out of `snapshot.ts`, which is at its line cap.

import { FORMULA_KIND, type GraphSnapshot, type SnapshotFormula, type SnapshotList, type SnapshotNode } from '@aleph/shared'

/** The formula nodes a snapshot holds, whose results the formulas' keeper answers (FX2, 2.10). */
export function formulaNodesOf(snapshot: GraphSnapshot): string[] {
  return Object.entries(snapshot.nodes).flatMap(([id, node]) => (node.kind === FORMULA_KIND ? [id] : []))
}

/** `snapshot` with each formula node `formulas` names holding its result, as the keeper holds it (FX2, 2.10). */
export function withFormulas(snapshot: GraphSnapshot, formulas: ReadonlyMap<string, SnapshotFormula>): GraphSnapshot {
  for (const [id, formula] of formulas) {
    const node = Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id] : undefined
    if (node?.kind === FORMULA_KIND) node.formula = { ...formula }
  }
  return snapshot
}

/**
 * `snapshot` with each formula node `lists` names carrying its list's first
 * items (FX6, docs/plans/fx6-nodes-and-lists.md D30): the nodes the snapshot
 * holds as its `results`, the plain values as its formula's `items`, and
 * how many items it leaves out as its formula's `more`. Only a formula
 * holding a value takes one, so call it after `withFormulas`.
 */
export function withLists(snapshot: GraphSnapshot, lists: ReadonlyMap<string, SnapshotList>): GraphSnapshot {
  for (const [id, list] of lists) {
    const node = Object.hasOwn(snapshot.nodes, id) ? snapshot.nodes[id] : undefined
    if (node?.kind !== FORMULA_KIND || node.formula?.value === undefined) continue
    const more = list.more + listOnto(snapshot, node, node.formula, list)
    if (more > 0) node.formula.more = more
  }
  return snapshot
}

/** One formula's list set on its node; the count of its nodes the snapshot doesn't hold. */
function listOnto(snapshot: GraphSnapshot, node: SnapshotNode, formula: SnapshotFormula, list: SnapshotList): number {
  if (list.of === 'values') {
    if (list.items.length > 0) formula.items = [...list.items]
    return 0
  }
  const held = list.ids.filter((item) => Object.hasOwn(snapshot.nodes, item))
  if (held.length > 0) node.results = held
  return list.ids.length - held.length
}
