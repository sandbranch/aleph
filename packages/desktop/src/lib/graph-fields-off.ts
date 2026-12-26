// The properties unticked on the Graph's card (docs/plans/graph-line-names.md),
// by id, so one made later shows. Kept per workspace on this computer, as the
// recent searches are, out of the workspace's files: what a window leaves out
// is a look, not something the graph holds.

const keyOf = (workspace: string) => `aleph:graph-properties-off:${workspace}`

/** The ids of the properties unticked in the workspace; none when storage is out of reach. */
export function readFieldsOff(workspace: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(keyOf(workspace)) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    // why: unreadable storage leaves every property ticked.
    return new Set()
  }
}

/** Keep `off` as the workspace's unticked properties. */
export function keepFieldsOff(workspace: string, off: ReadonlySet<string>): void {
  try {
    localStorage.setItem(keyOf(workspace), JSON.stringify([...off]))
  } catch {
    // why: nowhere to keep them; the session still has them.
  }
}
