// The map's pieces (docs/plans/map-section.md, The drawing): every tile, label
// font and icon the window's map asks for, by `aleph-map:`. Answered from the
// built-in world first, then from the pieces kept on this computer, then from the
// web, only after a yes (Settings › Places › Map). The window reaches no web
// address of its own, and its security policy gains none.
//
// What the web serves is kept in app data (`map-pieces.db`, never in the
// workspace folder, which syncs), so an area seen once draws again with no
// request and no network. The store holds 500 MB at most; past that the
// pieces unused longest go. A piece older than 30 days is asked again when
// the map draws it, the kept one answering meanwhile.
//
// No Electron here, so the tests drive it with a stand-in for the web.

import Database from 'better-sqlite3'
import type { Database as Db, Statement } from 'better-sqlite3'
import { gunzip, gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { MAP_BUILT_IN_MAX_ZOOM, MAP_WEB_MAX_ZOOM, type MapDetail, type MapKept, present, now } from '@aleph/shared'
import { prepareArchive, type ArchivedPiece } from './map-archive.js'
import { MAX_REQUESTS, SPRITE_PATH, TILE_INDEX_PATH, fontUrl, tileUrl } from './openfreemap.js'
import { ancestor } from './tile-cut.js'
import type { CutPiece } from './tile-cuts.js'

const gunzipAsync = promisify(gunzip)
const gzipAsync = promisify(gzip)

/** The store's cap, and the share of it a prune leaves. */
const KEPT_CAP_BYTES = 500 * 1024 * 1024
const PRUNE_TO = 0.9
/** A kept piece this old is asked again when drawn. */
export const STALE_MS = 30 * 24 * 60 * 60 * 1000
/** The tiles' index names the week's build; asked again after a day. */
const INDEX_MS = 24 * 60 * 60 * 1000
/** When a piece was last drawn is written in batches, this often. */
const USED_FLUSH_MS = 5_000

/** What the web answered: its status, and its bytes when it has some. */
export interface WebAnswer {
  status: number
  body: Buffer | null
}

export type FetchWeb = (url: string, headers: Record<string, string>) => Promise<WebAnswer>

/** The web out of reach: no network, or none to OpenFreeMap. */
class NetworkDown extends Error {}

export interface MapPiecesOptions {
  /** The built-in world, read only; null when the build has none. */
  worldPath: string | null
  /** The kept pieces, in app data. */
  keptPath: string
  /** Whether the map may ask the web: only on 'web'. */
  detail: () => MapDetail
  fetchWeb: FetchWeb
  /** OpenFreeMap's address. */
  base: string
  /** The User-Agent the requests carry: the app's name and version. */
  userAgent: string
  now?: () => number
  capBytes?: number
  /**
   * Cuts a piece past the built-in world's zooms from the built-in piece
   * above it (part 5), for an area never seen while the web is out of reach.
   */
  cut?: CutPiece
  /** The web went out of reach, or came back: the map says Offline by its credit. */
  onOffline?: (offline: boolean) => void
}

/** A piece the map asked for: a tile by its place, or a file (a font, the icons) by its path. */
export type PieceKey = { kind: 'tile'; z: number; x: number; y: number } | { kind: 'file'; path: string }

/** A piece as the window takes it. An empty tile is zero bytes. */
export interface Piece {
  data: Buffer
  type: string
  /** Cut from the built-in piece above it, the web out of reach: asked again soon. */
  coarse?: true
}

/** Where `aleph-map://…` points: a tile, a font, the icons; null for anything else. */
export function pieceOf(url: string): PieceKey | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    // why: an address that won't parse is none of the map's pieces.
    return null
  }
  const path = decodeURIComponent(parsed.pathname).replace(/^\//, '')
  if (parsed.host === 'tiles') {
    const m = /^(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(path)
    if (m === null) return null
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (z > MAP_WEB_MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return null
    return { kind: 'tile', z, x, y }
  }
  if (parsed.host === 'fonts') {
    const m = /^([^/]+)\/(\d+-\d+)\.pbf$/.exec(path)
    return m === null ? null : { kind: 'file', path: `fonts/${String(m[1])}/${String(m[2])}.pbf` }
  }
  if (parsed.host === 'sprites') {
    return /^ofm(@2x)?\.(json|png)$/.test(path) ? { kind: 'file', path: `sprites/${path}` } : null
  }
  return null
}

function typeOf(key: PieceKey): string {
  if (key.kind === 'tile') return 'application/x-protobuf'
  if (key.path.endsWith('.png')) return 'image/png'
  if (key.path.endsWith('.json')) return 'application/json'
  return 'application/x-protobuf'
}

function keyName(key: PieceKey): string {
  return key.kind === 'tile' ? `t/${key.z}/${key.x}/${key.y}` : `f/${key.path}`
}

export class MapPieces {
  private readonly world: Archive | null
  private readonly kept: Db
  private readonly keptArchive: Archive
  private readonly now: () => number
  private readonly cap: number
  private keptBytes: number
  private keptCount: number
  /** Pieces drawn since the last flush, by key, with when. */
  private used = new Map<string, { key: PieceKey; at: number }>()
  private usedTimer: ReturnType<typeof setTimeout> | null = null
  /** One request per piece at a time: a second ask waits on the first. */
  private inFlight = new Map<string, Promise<Buffer | null>>()
  private queue: Array<() => void> = []
  private running = 0
  private index: { template: string; at: number } | null = null
  private offline = false

  constructor(private readonly options: MapPiecesOptions) {
    this.now = options.now ?? now
    this.cap = options.capBytes ?? KEPT_CAP_BYTES
    const world = options.worldPath === null ? null : openWorld(options.worldPath)
    this.world = world === null ? null : new Archive(world)
    this.kept = new Database(options.keptPath)
    this.kept.pragma('journal_mode = WAL')
    prepareArchive(this.kept)
    this.keptArchive = new Archive(this.kept)
    const sums = this.kept
      .prepare('SELECT (SELECT COUNT(*) FROM tiles) + (SELECT COUNT(*) FROM files) AS n, COALESCE((SELECT SUM(LENGTH(data)) FROM tiles), 0) + COALESCE((SELECT SUM(LENGTH(data)) FROM files), 0) AS bytes')
      .get() as { n: number; bytes: number }
    this.keptCount = sums.n
    this.keptBytes = sums.bytes
  }

  /** The piece, from the world, the store or the web; null when none of them has it. */
  async piece(key: PieceKey): Promise<Piece | null> {
    const fromWorld = this.world?.read(key) ?? null
    if (fromWorld !== null) return { data: await unpack(fromWorld), type: typeOf(key) }
    // Past the built-in world's zooms, or a font range it doesn't hold.
    const fromKept = this.keptArchive.read(key)
    if (fromKept !== null) {
      this.markUsed(key)
      if (this.now() - fromKept.fetchedAt > STALE_MS && this.options.detail() === 'web') {
        void this.fromWeb(key).catch(() => {
          // why: a refresh that fails leaves the kept piece, refreshed again the next time it's read.
        })
      }
      return { data: await unpack(fromKept), type: typeOf(key) }
    }
    if (this.options.detail() !== 'web') return null
    try {
      const fetched = await this.fromWeb(key)
      this.setOffline(false)
      return fetched === null ? null : { data: fetched, type: typeOf(key) }
    } catch (err) {
      if (err instanceof NetworkDown) this.setOffline(true)
      else console.warn('[map] a piece could not be fetched:', keyName(key), err instanceof Error ? err.message : err)
      const coarse =
        key.kind === 'tile'
          ? await this.coarse(key).catch((cut: unknown) => {
              console.warn('[map] a coarser piece could not be cut:', keyName(key), cut instanceof Error ? cut.message : cut)
              return null
            })
          : null
      return coarse === null ? null : { data: coarse, type: typeOf(key), coarse: true }
    }
  }

  /** A piece past the built-in world's zooms, cut from the built-in piece above it; null where there's none. */
  private async coarse(key: Extract<PieceKey, { kind: 'tile' }>): Promise<Buffer | null> {
    if (key.z <= MAP_BUILT_IN_MAX_ZOOM || this.world === null || this.options.cut === undefined) return null
    const parent = ancestor(key.z, key.x, key.y, MAP_BUILT_IN_MAX_ZOOM)
    const piece = this.world.read({ kind: 'tile', ...parent })
    if (piece === null) return null
    if (piece.data.length === 0) return Buffer.alloc(0)
    return this.options.cut(piece.data, parent.z, parent.x, parent.y, key.z, key.x, key.y)
  }

  private setOffline(offline: boolean): void {
    if (offline === this.offline) return
    this.offline = offline
    this.options.onOffline?.(offline)
  }

  /** Whether the web was out of reach at the last ask. */
  isOffline(): boolean {
    return this.offline
  }

  /** The web, a failure to reach it told apart from an answer. */
  private async web(url: string): Promise<WebAnswer> {
    try {
      return await this.options.fetchWeb(url, { 'User-Agent': this.options.userAgent })
    } catch (err) {
      throw new NetworkDown(err instanceof Error ? err.message : String(err))
    }
  }

  /** What this computer keeps. */
  keptSummary(): MapKept {
    return { pieces: this.keptCount, bytes: this.keptBytes }
  }

  /** Clears what this computer keeps; the built-in world stays. */
  clear(): MapKept {
    this.used.clear()
    this.kept.exec('DELETE FROM tiles; DELETE FROM files;')
    this.kept.exec('VACUUM')
    this.keptCount = 0
    this.keptBytes = 0
    return this.keptSummary()
  }

  close(): void {
    this.flushUsed()
    this.world?.db.close()
    this.kept.close()
  }

  /** Fetches a piece, keeps it, and answers its bytes unzipped; null when the web has none. */
  private fromWeb(key: PieceKey): Promise<Buffer | null> {
    const name = keyName(key)
    const flying = this.inFlight.get(name)
    if (flying !== undefined) return flying
    const run = this.limited(async () => {
      const url = await this.urlOf(key)
      const answer = await this.web(url)
      const empty = answer.status === 204 || answer.status === 404
      if (!empty && (answer.status < 200 || answer.status >= 300)) throw new Error(`OpenFreeMap answered ${answer.status}`)
      // A font range or an icon the web lacks is an error; a tile it lacks is open sea.
      if (empty && key.kind === 'file') return null
      const body = empty ? Buffer.alloc(0) : (answer.body ?? Buffer.alloc(0))
      const gzipped = body.length === 0 || key.kind === 'file' && key.path.endsWith('.png') ? body : await gzipAsync(body)
      this.keep(key, gzipped, body.length > 0 && gzipped !== body)
      return body
    })
    this.inFlight.set(name, run)
    void run
      .finally(() => this.inFlight.delete(name))
      .catch(() => {
        // why: whoever awaits `run` has its rejection; this copy of it only clears the entry.
      })
    return run
  }

  /** The web's address for a piece: a tile's by the week's index, which is asked once a day. */
  private async urlOf(key: PieceKey): Promise<string> {
    const base = this.options.base
    if (key.kind === 'file') {
      if (key.path.startsWith('sprites/')) return `${base}${SPRITE_PATH.replace(/ofm$/, '')}${key.path.slice('sprites/'.length)}`
      const m = present(/^fonts\/(.+)\/(\d+-\d+)\.pbf$/.exec(key.path))
      return fontUrl(base, present(m[1]), present(m[2]))
    }
    if (this.index === null || this.now() - this.index.at > INDEX_MS) {
      const answer = await this.web(`${base}${TILE_INDEX_PATH}`)
      if (answer.status !== 200 || answer.body === null) throw new Error(`the tiles' index answered ${answer.status}`)
      const template = (JSON.parse(answer.body.toString('utf8')) as { tiles?: string[] }).tiles?.[0]
      if (template === undefined) throw new Error('the tiles\' index names no tiles')
      this.index = { template, at: this.now() }
    }
    return tileUrl(this.index.template, key.z, key.x, key.y)
  }

  /** Runs a request once fewer than MAX_REQUESTS are out. */
  private limited<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++
        job().then(resolve, reject).finally(() => {
          this.running--
          this.queue.shift()?.()
        })
      }
      if (this.running < MAX_REQUESTS) start()
      else this.queue.push(start)
    })
  }

  private keep(key: PieceKey, data: Buffer, gzipped: boolean): void {
    const at = this.now()
    const old = this.keptArchive.read(key)
    this.keptArchive.write(key, data, gzipped, at)
    this.keptBytes += data.length - (old?.data.length ?? 0)
    if (old === null) this.keptCount++
    if (this.keptBytes > this.cap) this.prune()
  }

  /** Lets the pieces unused longest go, down to 90% of the cap. */
  private prune(): void {
    this.flushUsed()
    const goal = this.cap * PRUNE_TO
    const oldest = this.kept.prepare(
      `SELECT 'tile' AS kind, z, x, y, NULL AS path, LENGTH(data) AS size, used_at FROM tiles
       UNION ALL SELECT 'file', NULL, NULL, NULL, path, LENGTH(data), used_at FROM files
       ORDER BY used_at`,
    )
    const dropTile = this.kept.prepare('DELETE FROM tiles WHERE z = ? AND x = ? AND y = ?')
    const dropFile = this.kept.prepare('DELETE FROM files WHERE path = ?')
    const doomed: Array<{ kind: string; z: number; x: number; y: number; path: string; size: number }> = []
    let bytes = this.keptBytes
    for (const row of oldest.iterate() as Iterable<{ kind: string; z: number; x: number; y: number; path: string; size: number }>) {
      if (bytes <= goal) break
      doomed.push(row)
      bytes -= row.size
    }
    this.kept.transaction(() => {
      for (const row of doomed) {
        if (row.kind === 'tile') dropTile.run(row.z, row.x, row.y)
        else dropFile.run(row.path)
      }
    })()
    this.keptBytes = bytes
    this.keptCount -= doomed.length
  }

  private markUsed(key: PieceKey): void {
    this.used.set(keyName(key), { key, at: this.now() })
    this.usedTimer ??= setTimeout(() => { this.flushUsed() }, USED_FLUSH_MS)
  }

  private flushUsed(): void {
    if (this.usedTimer !== null) clearTimeout(this.usedTimer)
    this.usedTimer = null
    if (this.used.size === 0) return
    const tile = this.kept.prepare('UPDATE tiles SET used_at = ? WHERE z = ? AND x = ? AND y = ?')
    const file = this.kept.prepare('UPDATE files SET used_at = ? WHERE path = ?')
    const used = [...this.used.values()]
    this.used.clear()
    this.kept.transaction(() => {
      for (const { key, at } of used) {
        if (key.kind === 'tile') tile.run(at, key.z, key.x, key.y)
        else file.run(at, key.path)
      }
    })()
  }
}

function openWorld(path: string): Db | null {
  try {
    return new Database(path, { readonly: true, fileMustExist: true })
  } catch (err) {
    console.warn('[map] no built-in world at', path, err instanceof Error ? err.message : err)
    return null
  }
}

/** An archive's reads and writes, each statement prepared once. */
class Archive {
  private readonly tile
  private readonly file
  private writeTile: Statement | null = null
  private writeFile: Statement | null = null

  constructor(readonly db: Db) {
    this.tile = db.prepare('SELECT data, fetched_at FROM tiles WHERE z = ? AND x = ? AND y = ?')
    this.file = db.prepare('SELECT data, gzipped, fetched_at FROM files WHERE path = ?')
  }

  /** A piece, or null. A tile with data is gzipped; an empty one is open sea. */
  read(key: PieceKey): ArchivedPiece | null {
    if (key.kind === 'tile') {
      const row = this.tile.get(key.z, key.x, key.y) as { data: Buffer; fetched_at: number } | undefined
      return row === undefined ? null : { data: row.data, gzipped: row.data.length > 0, fetchedAt: row.fetched_at }
    }
    const row = this.file.get(key.path) as { data: Buffer; gzipped: number; fetched_at: number } | undefined
    return row === undefined ? null : { data: row.data, gzipped: row.gzipped === 1, fetchedAt: row.fetched_at }
  }

  write(key: PieceKey, data: Buffer, gzipped: boolean, at: number): void {
    if (key.kind === 'tile') {
      this.writeTile ??= this.db.prepare('INSERT OR REPLACE INTO tiles (z, x, y, data, fetched_at, used_at) VALUES (?, ?, ?, ?, ?, ?)')
      this.writeTile.run(key.z, key.x, key.y, data, at, at)
    } else {
      this.writeFile ??= this.db.prepare('INSERT OR REPLACE INTO files (path, data, gzipped, fetched_at, used_at) VALUES (?, ?, ?, ?, ?)')
      this.writeFile.run(key.path, data, gzipped ? 1 : 0, at, at)
    }
  }
}

/** A kept piece as the window takes it: unzipped off the main thread. */
async function unpack(piece: ArchivedPiece): Promise<Buffer> {
  return piece.gzipped ? await gunzipAsync(piece.data) : piece.data
}
