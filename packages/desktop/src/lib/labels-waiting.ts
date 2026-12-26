// The nodes whose labels an undo left waiting (backlog #1854): it undid an
// edit made while a rename was still typed (Enter's split), and the main
// process defers their labels again from the name before the typing. No
// editor's typing saves know of it, so the next end of an edit, in any row,
// settles them (`useDeferredLabels`): the undone row's own as the caret
// leaves it, or the row the undo took away as it goes.

const waiting = new Set<string>()

/** An undo gave the labels of `blockId` back to its typing. */
export function labelsWaitAgain(blockId: string): void {
  waiting.add(blockId)
}

/** Every node whose labels an undo left waiting, taken once. */
export function takeWaitingLabels(): string[] {
  const ids = [...waiting]
  waiting.clear()
  return ids
}
