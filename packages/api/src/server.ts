// One instance, from its database to its port: what `index.ts` runs, and what a test talks to.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { InstanceConfig } from './config.js'
import { openDatabase } from './db/open.js'
import { makeStore } from './db/store.js'
import { makeRequestHandler } from './http/adapter.js'
import { makePages } from './pages/block-page.js'
import { makeHandlers } from './routers/index.js'
import { makeBlockTree } from './services/block-tree.js'
import { makeHandles } from './services/handles.js'
import { makePublishedBlocks } from './services/published-blocks.js'
import { makeSigners } from './services/signers.js'

/** How long a sender has to send the whole of a request. */
const REQUEST_TIMEOUT_MS = 30_000

interface Options {
  config: InstanceConfig
  /** The database file, or `:memory:`. */
  databasePath: string
  /** The time now, in milliseconds. */
  clock: () => number
  log: (line: string) => void
}

/** Where a server listens, as the address a client on this machine reaches it at. */
function originOf(server: Server): string {
  const { address, family, port } = server.address() as AddressInfo
  return `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((done, failed) => {
    server.once('error', failed)
    server.listen(port, host, () => {
      server.off('error', failed)
      done()
    })
  })
}

/** Starts an instance and answers where it listens. `close` ends its connections and closes its database. */
export async function startInstance({ config, databasePath, clock, log }: Options): Promise<{ origin: string; close: () => Promise<void> }> {
  const { settings } = config
  const store = makeStore(openDatabase(databasePath))
  const signers = makeSigners(store, settings.limits)
  const services = {
    signers,
    names: makeHandles(store, signers, settings),
    blocks: makePublishedBlocks(store, signers, settings),
    tree: makeBlockTree(store, signers),
    clock,
  }
  const pages = makePages(services, settings)
  const server = createServer(makeRequestHandler(makeHandlers(services, config), pages.answer, { requestBytes: settings.limits.request_bytes, log }))
  server.requestTimeout = REQUEST_TIMEOUT_MS
  try {
    await listen(server, config.port, config.host)
  } catch (error) {
    store.close()
    throw error
  }
  return {
    origin: originOf(server),
    async close(): Promise<void> {
      const closed = new Promise<void>((done) => {
        server.close(() => {
          done()
        })
      })
      server.closeAllConnections()
      await closed
      store.close()
    },
  }
}
