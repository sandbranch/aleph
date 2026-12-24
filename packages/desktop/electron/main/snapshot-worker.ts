// The thread that builds and writes the phone's snapshot, off the main
// process (EA12b, docs/plans/ea12-the-folder-of-org-files.md, §3):
// `org-sync/snapshot-builds.ts` starts it, one per open workspace. It reads
// the workspace's index through a read-only connection of its own, builds
// the snapshot from one read, holds it while the main process runs the
// search nodes it names, and writes it into the folder with their results.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { SnapshotBuilder, type SnapshotReply, type SnapshotRequest } from './org-sync/snapshot-builds.js'
import { present } from '@aleph/shared'

const { indexPath, folder, appDataDir } = workerData as { indexPath: string; folder: string; appDataDir: string | null }
const open = () => new Database(indexPath, { readonly: true, fileMustExist: true })
let db = open()
const builder = new SnapshotBuilder(folder, undefined, appDataDir)
const port = present(parentPort)

port.on('message', (message: SnapshotRequest) => {
  const reply = (answer: SnapshotReply) => {
    port.postMessage(answer)
  }
  switch (message.type) {
    case 'build':
      try {
        reply({ id: message.id, built: builder.build(db) })
      } catch (err) {
        // why: the error goes back in the reply, and the main process throws it there.
        reply({ id: message.id, error: err instanceof Error ? err.message : String(err) })
      }
      break
    case 'write':
      try {
        builder.write(new Map(message.results), message.sha, message.web, new Map(message.filters), {
          formulas: new Map(message.formulas),
          inline: new Map(message.inline),
          computed: message.computed,
          lists: new Map(message.lists),
          cards: new Map(message.cards),
        })
        reply({ id: message.id, written: true })
      } catch (err) {
        // why: the error goes back in the reply, and the main process throws it there.
        reply({ id: message.id, error: err instanceof Error ? err.message : String(err) })
      }
      break
    case 'reopen':
      db.close()
      db = open()
      break
  }
})
