import { useEffect, useState } from 'react'
import { localDataService } from '../services/local-data-service.js'
import { sharedRead, type SharedReads } from '../lib/shared-read.js'

// Whether a block is a calendar year, month or day. The answer never changes
// for a block (the calendar generates its own blocks, and they do not move),
// so it is kept for the session and every later rendering has it at once.
const known = new Map<string, boolean>()
// The asks still waiting for their answers: a second row of the same block,
// mounted meanwhile, joins the first one's ask (backlog #1637).
const asking: SharedReads<boolean> = new Map()

/** `undefined` until the main process has answered for `blockId`. */
export function useIsCalendarBlock(blockId: string | null): boolean | undefined {
  const [, setAnswered] = useState(0)
  useEffect(() => {
    if (blockId === null || known.has(blockId)) return
    let cancelled = false
    sharedRead(asking, blockId, () => localDataService.isCalendarBlock(blockId)).then((value) => {
      known.set(blockId, value)
      if (!cancelled) setAnswered((n) => n + 1)
    }).catch(() => { /* why: no answer is kept, so the next mount asks again. */ })
    return () => { cancelled = true }
  }, [blockId])
  return blockId === null ? undefined : known.get(blockId)
}
