// The thread that makes the Graph's places' texts, off the main process
// (EA14d, part 5, docs/plans/ea14-the-graph-at-a-million.md):
// `graph-places.ts` starts it, one per open workspace. It reads the
// workspace's index through a read-only connection of its own and answers
// each group's text; the main process checks each against its file and
// writes it.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { renderPlaceGroups, type PlacesReply, type PlacesRequest } from './graph-places.js'
import { present } from '@aleph/shared'

const { indexPath } = workerData as { indexPath: string }
const open = () => new Database(indexPath, { readonly: true, fileMustExist: true })
let db = open()
const port = present(parentPort)

port.on('message', (message: PlacesRequest) => {
  switch (message.type) {
    case 'render':
      try {
        port.postMessage({ id: message.id, texts: renderPlaceGroups(db, message.groups) } satisfies PlacesReply)
      } catch (err) {
        // why: the error goes back to the asker in the reply.
        port.postMessage({ id: message.id, error: err instanceof Error ? err.message : String(err) } satisfies PlacesReply)
      }
      break
    case 'reopen':
      db.close()
      db = open()
      break
  }
})
