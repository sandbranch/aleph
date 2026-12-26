// The blocks a row's text or a saved search names, which the writer collects
// to keep each named block's `:ID:` in the files. Moved out of
// `serialize-data.ts`, which reads everything else the writer needs.

/**
 * Collect every `[[id:…` target in `content`.
 *
 * The scan resumes at the closing bracket rather than past it, so a nested
 * link is found too. Under-collecting is the dangerous direction: a target
 * that loses its `:ID:` leaves every pill pointing at it dangling, and the
 * resurrection pass then rebuilds it as a duplicate Library stub.
 */
export function collectLinkedIds(content: string, into: Set<string>): void {
  const needle = '[[id:'
  let search = content
  for (;;) {
    const start = search.indexOf(needle)
    if (start === -1) break
    const rest = search.slice(start + needle.length)
    const end = rest.indexOf(']')
    if (end === -1) break
    into.add(rest.slice(0, end))
    search = rest.slice(end)
  }
}

/** Every block a saved search's JSON names: relation targets and ref values. */
export function collectQueryTargets(json: string, into: Set<string>): void {
  let query: unknown
  try {
    query = JSON.parse(json)
  } catch {
    // why: a saved search whose JSON won't parse names no block it could find, so it holds no link to keep.
    return
  }
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    const n = node as Record<string, unknown>
    if (n.kind === 'relation' && typeof n.target === 'string') into.add(n.target)
    if (Array.isArray(n.values)) {
      for (const v of n.values) {
        const ref = (v as { refBlockId?: unknown } | null)?.refBlockId
        if (typeof ref === 'string' && ref !== '') into.add(ref)
      }
    }
    if (Array.isArray(n.children)) n.children.forEach(walk)
    if (n.child !== undefined) walk(n.child)
  }
  walk((query as { filter?: unknown } | null)?.filter)
}
