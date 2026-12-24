import { historyStore, recordRebindPropertyValueRef } from '../services/history/index.js'

// A value's cell left holding one link to another node (`PropertyValueOutlineItem`'s
// blur): the value takes that node, as a pick binds it, in one step with the typing
// since the cell was entered (backlog #1928).

/** What a value's cell held when it was entered, with the node it held then. */
export interface EnteredCell {
  blockId: string
  content: string
}

/** What the cell held when it was entered, while it holds that node: a pick or a typed link lists the node in the Trash with it. */
export const enteredOn = (entered: EnteredCell | null, blockId: string): string | null => (entered?.blockId === blockId ? entered.content : null)

/**
 * Bind the value to the node its text links to, as a pick binds it: the node it
 * held goes to the Trash's list as the cell held it when it was entered (#70).
 * The typing since then joins the rebind's step, so one undo puts the value back
 * as it was entered, and the next takes back what came before. Before, the
 * rebind was a step of its own after the typing's, and the second undo took
 * back typing that changed nothing you could see. Rejects when the main process
 * refuses the rebind, and the typing stays a step of its own.
 */
export async function rebindTypedLink(valueId: string, nodeId: string, link: { id: string; label: string }, entered: EnteredCell | null): Promise<void> {
  const text = enteredOn(entered, nodeId)
  await recordRebindPropertyValueRef(valueId, nodeId, '', link.id, link.label, text)
  historyStore.joinTyping(nodeId, text)
}
