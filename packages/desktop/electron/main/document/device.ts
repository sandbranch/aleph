// This computer, as a device of the workspace (EA13, docs/plans/ea13-devices-in-sync.md,
// §1): an id made at its first open of the workspace and kept in app data
// (`workspaces/<key>/device.json`), with the computer's name as its system
// shows it (on a Mac, System Settings › General › Sharing; elsewhere, the
// host's name). And the Loro peer each process that writes the
// document takes at each start: two writers with one peer corrupt a
// document, and the backlog script runs beside a running Aleph.

import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { computerName, hostName } from '../platform.js'
import { present } from '@aleph/shared'

export interface DeviceIdentity {
  id: string
  name: string
}


/**
 * This device for the workspace whose index lives in `dir`: read, or made
 * at its first open. Its name is read again at each open, so it follows the
 * computer's renames, and a read that fails keeps the last one. The file is
 * written whole, through a staged file renamed into place.
 */
export function deviceIdentity(dir: string): DeviceIdentity {
  const path = join(dir, 'device.json')
  let read: Partial<DeviceIdentity> = {}
  try {
    read = JSON.parse(readFileSync(path, 'utf8')) as Partial<DeviceIdentity>
  } catch (err) {
    // why: at a workspace's first open there is no file yet, and an id is made below; any other failure is printed, since a new id is made then too and the device's logs start under it.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[document] the device file could not be read; a new device id is made:', err)
  }
  const id = typeof read.id === 'string' ? read.id : randomUUID()
  const name = computerName() ?? (typeof read.name === 'string' ? read.name : hostName())
  if (id !== read.id || name !== read.name) {
    // Through a staged file renamed into place: a write cut short leaves the id the file held.
    const staged = `${path}.writing`
    writeFileSync(staged, `${JSON.stringify({ id, name }, null, 2)}\n`)
    renameSync(staged, path)
  }
  return { id, name }
}

/**
 * The id this computer has for the workspace whose index lives in `dir`, as
 * `deviceIdentity` made it, read with nothing made: null before its first
 * open, or where the file won't read.
 */
export function deviceIdIn(dir: string): string | null {
  try {
    const read = JSON.parse(readFileSync(join(dir, 'device.json'), 'utf8')) as Partial<DeviceIdentity>
    return typeof read.id === 'string' ? read.id : null
  } catch {
    // why: no file, or one that won't read, names no id, and no folder can be told this workspace's by it.
    return null
  }
}

// The platform's own word for the computer you're on (EA13c, Platforms), from ../platform.ts.
export { thisComputerWord } from '../platform.js'

/** A peer of this process's own: 64 random bits, never 0. */
export function newPeer(): bigint {
  const [peer] = crypto.getRandomValues(new BigUint64Array(1))
  return peer === 0n ? 1n : present(peer)
}
