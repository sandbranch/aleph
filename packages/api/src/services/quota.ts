// How much of an instance one key takes up: the addresses its blocks use, and the bytes of
// everything stored for it (blocks and requests to unpublish, its card, its claims and its
// release, and the statements of its devices). Removals are bounded by their number instead
// (`signers.ts`), so that a full quota never stops someone from reporting a stolen computer.

import type { InstanceLimits, PublicKeyHex } from '@aleph/shared'
import type { Store } from '../db/store.js'

/**
 * Counts what each of `keys` holds before a change, and answers the question to ask once the
 * change is written: whether it leaves one of them with a count that is both over its limit
 * and higher than it was. So a key above a limit the operator lowered can still make what it
 * holds smaller. Both are called inside the change's transaction, so that a refusal undoes it.
 * `exempt` holds, for a key, the bytes the change added that no quota counts.
 */
export function quotaOf(store: Store, limits: InstanceLimits, keys: Iterable<PublicKeyHex>): (exempt?: ReadonlyMap<PublicKeyHex, number>) => boolean {
  // An author's row holds the counts of the last change. A key without a row is counted here.
  const before = [...new Set(keys)].map((key) => {
    const { blocks, bytes } = store.authorRow(key) ?? store.countHeld(key)
    return { key, blocks, bytes }
  })
  const raisedPast = (now: number, was: number, limit: number) => now > limit && now > was
  return (exempt: ReadonlyMap<PublicKeyHex, number> = new Map()) =>
    before
      // Every key is counted again, which also writes its counts on its row, before any is judged.
      .map((was) => ({ was, now: store.countHeld(was.key) }))
      .some(
        ({ was, now }) =>
          raisedPast(now.bytes - (exempt.get(was.key) ?? 0), was.bytes, limits.bytes_per_author) ||
          raisedPast(now.blocks, was.blocks, limits.blocks_per_author),
      )
}
