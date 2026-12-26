import { present } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'

/**
 * Whether dropping these blocks under `newParentId` would make one its own
 * descendant. It walks the data graph, since a block can have several places
 * (clones): a clone outside the dragged rows still stands for the same block,
 * so dropping into one of its descendants makes a cycle in the graph.
 */
export async function wouldCreateCycle(draggedBlockIds: readonly string[], newParentId: string): Promise<boolean> {
  if (draggedBlockIds.includes(newParentId)) return true
  const visited = new Set<string>()
  const queue: string[] = [...draggedBlockIds]
  while (queue.length > 0) {
    const id = present(queue.shift())
    if (visited.has(id)) continue
    visited.add(id)
    const children = await localDataService.getChildren(id)
    for (const c of children) {
      if (c.block.id === newParentId) return true
      if (!visited.has(c.block.id)) queue.push(c.block.id)
    }
  }
  return false
}
