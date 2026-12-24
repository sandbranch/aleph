// The three channels Aleph runs in (docs/plans/test-releases.md, The channels).
//
//   release  the signed build a person installs from Aleph.dmg: shown as
//            "Aleph", bundle id com.aleph.desktop, data in Application
//            Support/Aleph, updates itself, owns aleph:// links.
//   server   the builds of the server's work in progress, on the branch
//            `server` (electron-builder.server.yml): shown as "Aleph Server",
//            bundle id com.aleph.desktop.server, data in Application
//            Support/Aleph Server, no updater, no aleph:// links. It opens
//            throwaway workspaces only: never one the other two channels list.
//   dev      every other build (`pnpm dev`, `pnpm package`, the e2e runs): shown
//            as "Aleph Dev", bundle id com.aleph.desktop.dev, data in
//            Application Support/Aleph Dev, no updater, no aleph:// links.
//
// The build files carry the channel: electron-builder.release.yml and
// electron-builder.server.yml write `alephChannel` into the bundle's
// package.json (`extraMetadata`), and anything else carries none. Every
// channel's files are still called Aleph.app and Contents/MacOS/Aleph, so every
// build recipe keeps its paths. No two share a data folder, so one channel's
// copy can't migrate the data another's holds, and all three can run at once.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const RELEASE_NAME = 'Aleph'
export const SERVER_NAME = 'Aleph Server'
export const DEV_NAME = 'Aleph Dev'

/** The bundle's package.json, or null where there is none (an unpackaged run). */
export function readBundleMeta(appPath: string): unknown {
  try {
    return JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8'))
  } catch {
    // why: an unreadable file is a dev build; the channel is another only when the bundle says so.
    return null
  }
}

/** The name Aleph runs under: a packaged build marked release or server takes that channel's, every other build the dev channel's. */
export function appName(packaged: boolean, meta: unknown): string {
  const mark = typeof meta === 'object' && meta !== null ? (meta as { alephChannel?: unknown }).alephChannel : undefined
  if (!packaged) return DEV_NAME
  if (mark === 'release') return RELEASE_NAME
  if (mark === 'server') return SERVER_NAME
  return DEV_NAME
}

/** Whether a name set by `appName` is the release channel's. */
export const isReleaseName = (name: string): boolean => name === RELEASE_NAME

/**
 * The data folders, under the OS's application data folder `appDataRoot`,
 * of the channels whose workspaces a run named `name` never opens. The
 * server channel's builds hold unfinished sync code, so they refuse every
 * workspace the dev and release channels list; the other two refuse none.
 */
export function refusedChannelsData(name: string, appDataRoot: string): string[] {
  return name === SERVER_NAME ? [join(appDataRoot, DEV_NAME), join(appDataRoot, RELEASE_NAME)] : []
}
