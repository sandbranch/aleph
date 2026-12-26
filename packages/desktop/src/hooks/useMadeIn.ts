import { useEffect, useState } from 'react'
import { useTopicVersions } from '../contexts/DataVersion.js'
import { getMadeIn } from '../lib/ipc.js'

/**
 * The places a node was made in (docs/plans/where-made.md), finest first,
 * read again when the node or the Trash changes; none for a node that recorded none.
 */
export function useMadeIn(blockId: string): Array<{ id: string; name: string }> {
  // The trash too: a place removed is passed over (`placeChain`), and comes back with an undo.
  const version = useTopicVersions([`block:${blockId}`, 'trash'])
  const [places, setPlaces] = useState<Array<{ id: string; name: string }>>([])
  useEffect(() => {
    let live = true
    void getMadeIn(blockId).then(
      (p) => {
        if (live) setPlaces(p)
      },
      () => {
        if (live) setPlaces([])
      },
    )
    return () => {
      live = false
    }
  }, [blockId, version])
  return places
}
