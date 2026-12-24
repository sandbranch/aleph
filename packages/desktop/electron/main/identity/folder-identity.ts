// What the none page says of the identity the open workspace's folder
// already holds (docs/plans/n1-identity.md, section 4.6), read on a computer
// with no identity. Its listings start over at each pass and keep no place,
// since nothing waits on them (docs/plans/n1-review2-fixes.md, R8): a folder
// too full to read whole in one pass reads as one that holds an identity, and
// names no computer.

import type { DeviceRecord, IdentityView, PublicKeyHex } from '@aleph/shared'
import type { FolderCarrier } from './folder-carrier.js'

const byTime = (a: DeviceRecord, b: DeviceRecord): number => a.statement.issued_at.localeCompare(b.statement.issued_at)

type FolderIdentity = Extract<IdentityView, { status: 'none' }>['folderIdentity']

/** The record of the computer that made `person`'s identity, among its records that verify and were not removed, or null when none stands. */
function madeOn(carrier: FolderCarrier, person: PublicKeyHex): DeviceRecord | null {
  const records = carrier.listRecords(person)
  // A record with no seal is a computer that made the identity or typed its sheet; the first of those made it.
  const inOrder = [...records.filter((record) => record.seal === null).sort(byTime), ...records.filter((record) => record.seal !== null).sort(byTime)]
  return inOrder.find((record) => carrier.listedRemoval(person, record.statement.subject) === null) ?? null
}

/**
 * The identity the folder already holds, and the computer it was made on. A
 * name is shown only when the whole folder was read and one person alone has
 * a record there that stands. When two compete, both fields are null: a record
 * is signed by its own person, so anyone can plant one under a key of their
 * own and backdate it, and no rule among people can pick the real one.
 */
export function folderIdentityOf(carrier: FolderCarrier): FolderIdentity {
  const found: DeviceRecord[] = []
  for (const person of carrier.listPersons()) {
    const made = madeOn(carrier, person)
    if (made !== null) found.push(made)
    if (found.length > 1) break
  }
  const [only] = found
  if (only === undefined) return carrier.complete() ? null : { person: null, madeOn: null }
  return found.length === 1 && carrier.complete() ? { person: only.statement.issuer, madeOn: only.name } : { person: null, madeOn: null }
}
