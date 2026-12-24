// The tick (docs/plans/n1-identity.md, section 4.4): every 5 seconds and at
// every read of the state, the service looks at the open workspace's folder.
// A computer that waits takes its approval when one is there (`asking.ts`). A
// computer with an identity merges into `known.json` the records, removals
// and holder statements of its person that it lacks and that verify, and
// makes sure the folder holds a valid copy of each one it knows, so a
// workspace opened later receives them too, and a file planted at one of
// their paths is written over. All three are sets that only grow, so the
// merge is a union.
//
// What it reads, in this order (docs/plans/n1-review2-fixes.md, section
// 4.2): the removal and the holder statement of this computer and of each
// device it knows, by their paths, which no number of planted names can hide
// or delay; then the person's records by a listing that goes on where the
// last pass stopped, since a computer approved elsewhere can't be named
// beforehand, with the removal and the holder statement of each device it
// brings, by their paths; then the person's removals by a listing that goes
// on in the same way, so a removal is learned even when its device's record
// never reaches this computer. The cost is two lookups per known device, a
// stat of each file this computer knows (the carrier reads a file again only
// once its stat changes), and one pass's turn at each listing.
//
// The approval a waiting computer reads (docs/plans/n1-review2-fixes.md,
// section 4.3) is kept in the folder by every computer of the person while
// it can still be taken: for a known record with a seal issued less than
// `APPROVAL_WINDOW_MS` ago, while that device's request stands at its word's
// path, its copy is written at `approvals/<device>.json`; past the window, or
// once the device is removed, it is deleted, so a copy a late sync brings
// back doesn't stay and a removed computer is never handed an approval. A
// computer with an identity deletes the approval of its own key at each tick
// too. That is one stat a tick for each computer that was ever approved.
//
// The tries of each request this computer was asked to approve are forgotten
// once the request can no longer be alive, by the time in the tries' key: no
// computer lists the requests (docs/plans/n1-review2-fixes.md, section 4.4).

import { CLOCK_SKEW_MS, REQUEST_LIFE_MS, type DeviceHolder, type DeviceRemoval, type PublicKeyHex } from '@aleph/shared'
import { requestWordOf, timeOf } from '@aleph/identity'
import { APPROVAL_WINDOW_MS, awaitApproval } from './asking.js'
import { isRemoved, readLocal, type Context, type Local } from './context.js'
import type { FolderCarrier } from './folder-carrier.js'
import { writeKnown, type KnownSet } from './store.js'

type Identity = Extract<Local, { kind: 'identity' }>

const subjectOf = (statement: { subject: PublicKeyHex }): PublicKeyHex => statement.subject

/** The documents of `devices` that `have` lacks, looked up by path through `read`. */
function lookUp<T extends { subject: PublicKeyHex }>(devices: Iterable<PublicKeyHex>, have: readonly T[], read: (device: PublicKeyHex) => T | null): T[] {
  const known = new Set(have.map(subjectOf))
  const found: T[] = []
  for (const device of devices) {
    if (known.has(device)) continue
    const document = read(device)
    if (document !== null) found.push(document)
  }
  return found
}

/** Merges the folder's records, removals and holder statements of the person into `known.json`, and makes sure the folder holds each one known. */
function exchange(ctx: Context, carrier: FolderCarrier, local: Identity): void {
  const { person, device: own } = local.state
  const { devices, removals, holders } = local.known
  const removal = (device: PublicKeyHex): DeviceRemoval | null => carrier.removal(person, device)
  const holder = (device: PublicKeyHex): DeviceHolder | null => carrier.holder(person, device)
  // The devices known before this tick, by path.
  const known = new Set([own, ...devices.map((record) => record.statement.subject)])
  const byPath = { removals: lookUp(known, removals, removal), holders: lookUp(known, holders, holder) }
  // Then the listing of records, and the same lookups for the devices it brought.
  const listed = carrier.newRecords(person).filter((record) => !known.has(record.statement.subject))
  const brought = listed.map((record) => record.statement.subject)
  const foundRemovals = [...byPath.removals, ...lookUp(brought, [], removal)]
  // Then the listing of removals, each taken whether or not its device is known.
  const removed = new Set([...removals, ...foundRemovals].map(subjectOf))
  const listedRemovals = carrier.newRemovals(person).filter((statement) => !removed.has(statement.subject))
  const merged: KnownSet = {
    v: 1,
    devices: [...devices, ...listed],
    removals: [...removals, ...foundRemovals, ...listedRemovals],
    holders: [...holders, ...byPath.holders, ...lookUp(brought, [], holder)],
  }
  if (merged.devices.length + merged.removals.length + merged.holders.length > devices.length + removals.length + holders.length) writeKnown(ctx.dir, merged)
  for (const record of devices) carrier.writeRecord(record)
  for (const statement of removals) carrier.writeRemoval(statement)
  for (const statement of holders) carrier.writeHolder(statement)
}

/**
 * Keeps the approval of each sealed record `known` holds in the folder while
 * its computer can still take it, deletes it once the window has passed or
 * the device is removed, and deletes the approval of this computer's own key.
 */
function keepApprovals(carrier: FolderCarrier, known: KnownSet, own: PublicKeyHex, at: number): void {
  for (const record of known.devices) {
    const issued = record.seal === null ? null : timeOf(record.statement.issued_at)
    if (issued === null) continue
    const device = record.statement.subject
    if (at - issued >= APPROVAL_WINDOW_MS || isRemoved(known, device)) carrier.deleteApproval(device)
    else if (carrier.requestAt(requestWordOf(device), at)?.request.device === device) carrier.writeApproval(record)
  }
  carrier.deleteApproval(own)
}

/**
 * Forgets the tries of each request made more than its life and the clock
 * allowance ago (35 minutes), read from the tries' key (`device requested_at`),
 * and of any key whose time doesn't read.
 */
function pruneTries(ctx: Context): void {
  const at = ctx.clock()
  for (const key of ctx.memory.tries.keys()) {
    const made = timeOf(key.split(' ')[1] ?? '')
    if (made === null || at - made > REQUEST_LIFE_MS + CLOCK_SKEW_MS) ctx.memory.tries.delete(key)
  }
}

/** One tick: what the folder holds is taken in, and what this computer knows is written out. */
export async function tick(ctx: Context): Promise<void> {
  pruneTries(ctx)
  if (readLocal(ctx.dir).kind === 'none') await awaitApproval(ctx)
  const carrier = ctx.carrier()
  const local = readLocal(ctx.dir)
  if (carrier === null || local.kind !== 'identity') return
  exchange(ctx, carrier, local)
  keepApprovals(carrier, local.known, local.state.device, ctx.clock())
}
