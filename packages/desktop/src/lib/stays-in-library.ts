// A node a delete left in the Library alone, kept there because something
// names it (the user's answer of 2026-11-14): a tagged row deleted from the
// only page it stood on goes to the Trash unless a field value or a mention
// names it, and then it stays, and the window's toast says so
// (`useStaysInLibraryToast`), counting what names it by kind, never its
// holders' tags: "Irene Duarte stays in the Library, named by 10 field
// values and 2 mentions · Show · Delete everywhere".

export interface StaysInLibrary {
  blockId: string
  values: number
  mentions: number
}

const listeners = new Set<(stays: StaysInLibrary) => void>()

/** Said by the delete that left the node there (`recordDeleteRendering`). */
export function announceStaysInLibrary(stays: StaysInLibrary): void {
  for (const listener of listeners) listener(stays)
}

export function onStaysInLibrary(listener: (stays: StaysInLibrary) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The toast's words: the node's name, then what names it, a zero left out. */
export function staysInLibraryText(label: string, stays: Pick<StaysInLibrary, 'values' | 'mentions'>): string {
  const by = [
    ...(stays.values > 0 ? [counted(stays.values, 'property value', 'property values')] : []),
    ...(stays.mentions > 0 ? [counted(stays.mentions, 'mention', 'mentions')] : []),
  ].join(' and ')
  return `${label === '' ? 'Untitled' : label} stays in the Library, named by ${by}`
}
