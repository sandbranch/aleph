import { useEffect, useState } from 'react'
import type { BlockProperty, FieldAddress } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { historyStore, recordRemovePropertyValue } from '../services/history/index.js'
import { useDataVersion } from '../contexts/DataVersion.js'

// A mention into a field value (FD1, docs/plans/fields.md): on a pill's
// menu, an entry per field of the row that accepts the pill's node. Picking
// one sets the field to the node, the pill staying in the text: a field
// with several values gains it, one with a single value has it replaced.
// One undo step.

export interface FieldMentionEntry {
  label: string
  run: () => void
}

async function setFieldTo(field: BlockProperty, nodeId: string, label: string): Promise<void> {
  const address: FieldAddress = { id: field.id, blockId: field.blockId, propertyId: field.propertyId }
  await historyStore.batch(
    'set-field',
    async () => {
      if (!field.propertyMulti) {
        for (const v of field.values) await recordRemovePropertyValue(v.id)
      }
      await localDataService.addPropertyValue(address, label, nodeId)
    },
    field.blockId,
  )
}

/** The entries for `pill` on `holderId`'s menu while it is open; none otherwise. */
export function useFieldMentionEntries(
  holderId: string,
  pill: HTMLElement | null | undefined,
  open: boolean,
): FieldMentionEntry[] {
  const [entries, setEntries] = useState<FieldMentionEntry[]>([])
  const { bump } = useDataVersion()
  useEffect(() => {
    const nodeId = pill?.dataset['linkId']
    if (!open || pill == null || nodeId === undefined) {
      setEntries([])
      return
    }
    let cancelled = false
    const label = pill.textContent
    void Promise.all([localDataService.fieldsTakingNode(holderId, nodeId), localDataService.getBlockProperties(holderId)])
      .then(([ids, fields]) => {
        if (cancelled) return
        setEntries(
          ids.flatMap((id) => {
            const field = fields.find((f) => f.propertyId === id)
            if (field === undefined) return []
            return [
              {
                label: `Set as ${field.key}`,
                run: () => {
                  void setFieldTo(field, nodeId, label).then(() => { bump() })
                },
              },
            ]
          }),
        )
      })
      .catch(() => {
        if (!cancelled) setEntries([])
      })
    return () => {
      cancelled = true
    }
  }, [open, pill, holderId, bump])
  return entries
}
