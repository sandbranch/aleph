// A large take's import and a rejoin's, run here as the session runs them in
// the jobs process (`session/devices.ts`): the document parked while another
// connection writes its store, whose reads then go to the table (#1984).

import { runRejoinImport } from '../electron/main/document/rejoin.js'
import { runTakeImport } from '../electron/main/document/take-import.js'
import { present } from '@aleph/shared'
import type { Device } from './devices.js'

/** `d`'s import of what waits, or with `rejoin` of the base of that version; whether it left anything to land. */
export function importAsJob({ doc, dir }: Pick<Device, 'doc' | 'dir'>, rejoin?: string): boolean {
  const { deviceId, waiting } = doc.takeImportAsk()
  const job = { kind: 'take' as const, dir: present(dir), folder: doc.folder.folder, deviceId }
  doc.park()
  try {
    return rejoin === undefined ? runTakeImport({ ...job, waiting }, () => {}).imported : runRejoinImport({ ...job, waiting: [], rejoin }, () => {}).imported
  } finally {
    doc.unpark()
  }
}
