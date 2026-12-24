// The removals a check of a signature takes on this computer
// (docs/plans/n1-review2-fixes.md, section 4.2 and DF9). A removal this
// computer has not learned yet may sit behind any number of names someone
// planted in the folder, and a listing can be held back by them. A lookup by
// path can't, so a check asks for its signer's own removal by its path each
// time, beside the removals the computer already knows. Whoever checks a
// signature on the desktop takes its removals from here.

import type { DeviceRemoval, SignerProof } from '@aleph/shared'
import { isPublicKey } from '@aleph/identity'
import { readLocal, type Context } from './context.js'

/** The signer's issuer and device, when a proof that arrived from outside holds two keys there. */
function keysOf(signer: unknown): { issuer: string; device: string } | null {
  if (typeof signer !== 'object' || signer === null || !('device' in signer) || !('statement' in signer)) return null
  const { device, statement } = signer
  if (typeof statement !== 'object' || statement === null || !('issuer' in statement)) return null
  const { issuer } = statement
  return isPublicKey(issuer) && isPublicKey(device) ? { issuer, device } : null
}

/**
 * The removals a check of `signer`'s signature takes on this computer: the ones it knows, and
 * the one the open workspace's folder holds at the signer's own path, looked up now.
 */
export function removalsFor(ctx: Context, signer: SignerProof): DeviceRemoval[] {
  const local = readLocal(ctx.dir)
  const known = local.kind === 'identity' ? local.known.removals : []
  const keys = keysOf(signer)
  if (keys === null) return known
  const found = ctx.carrier()?.removal(keys.issuer, keys.device) ?? null
  if (found === null || known.some((removal) => removal.issuer === found.issuer && removal.subject === found.subject)) return known
  return [...known, found]
}
