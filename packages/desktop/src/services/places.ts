// The undo steps of Settings › Places (docs/plans/your-places-once.md): a
// place named where you stand is one step, as the Map's add is, and so is a
// name it gained; removing one is one step too, the places it held and the
// place itself together.

import type { NameChoice, NamedHere, PlaceRemoval } from '@aleph/shared'
import { getPlaceRemoval, namePlaceHere } from '../lib/places-ipc.js'
import { historyStore } from './history/history-store.js'
import { recordDissolveLibraryNode, recordRemovePropertyValue } from './history/record.js'
import { flushTextEdit } from './history/text-edit-coalesce.js'
import { localDataService } from './local-data-service.js'

/** Name where you stand, recording what it changed: the places it made, or the name one of yours gained. */
export async function namePlace(name: string, choice?: NameChoice): Promise<NamedHere> {
  const answer = await namePlaceHere(name, choice)
  if (answer.kind === 'made') {
    const label = 'Name where you are'
    historyStore.record(
      label,
      [
        {
          kind: 'connectionStep',
          step: {
            app: null,
            label,
            undo: [...answer.made].reverse().map((id) => ({ op: 'take-away' as const, id })),
            redo: answer.made.map((id) => ({ op: 'bring-back' as const, id })),
          },
        },
      ],
      null,
    )
  } else if (answer.kind === 'had' && answer.added !== undefined) {
    const { before, after } = answer.added
    historyStore.record('Add another name', [{ kind: 'setOtherNames', blockId: answer.id, before, after, renamed: [] }], answer.id)
  }
  return answer
}

/**
 * Remove a place you named, in one undo step: the places inside it become part
 * of the place above it, then the Library's Delete everywhere takes it, its
 * page included, to the Trash. A place the Library doesn't hold is deleted as
 * any node is. Answers what it did.
 */
export async function removePlace(id: string): Promise<PlaceRemoval> {
  flushTextEdit()
  const plan = await getPlaceRemoval(id)
  await historyStore.batch(
    'remove-place',
    async () => {
      for (const { valueId, field } of plan.inside) {
        await recordRemovePropertyValue(valueId)
        // A place that is part of the one it holds takes none, never itself.
        if (plan.above !== null && plan.above.id !== field.blockId) await localDataService.addPropertyValue(field, plan.above.name, plan.above.id)
      }
      if (plan.filed) await recordDissolveLibraryNode(id)
      else await localDataService.trashBlock(id)
    },
    id,
  )
  return plan
}
