// Every statement the instance runs, prepared once when the store is made. A service calls
// these functions and writes no SQL. A document goes in and comes out as its bytes. The
// store keeps no rule of the instance's: which document may replace which is a service's
// to judge, inside `transaction`.

import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { BlockSummary, DigestHex, PublicKeyHex } from '@aleph/shared'
import { inTransaction } from './transaction.js'

type NameState = 'current' | 'former' | 'released'

interface AuthorRow {
  author: PublicKeyHex
  blocks: number
  bytes: number
  notBefore: string | null
  release: Uint8Array | null
  registeredAt: string
}

interface NameRow {
  name: string
  author: PublicKeyHex
  state: NameState
  claimedAt: string
  document: Uint8Array
  receivedAt: string
}

/** A block to store: the version at an address, or the request that unpublished it, which has no fingerprint. */
interface NewBlock {
  author: PublicKeyHex
  id: string
  state: 'published' | 'unpublished'
  signedAt: string
  fingerprint: DigestHex | null
  signer: PublicKeyHex
  device: PublicKeyHex
  document: Uint8Array
  receivedAt: string
}

/** A stored block, with the length of its document, which the author's counts add up. */
interface BlockRow extends NewBlock {
  bytes: number
}

/** One published block of a list, without its document. */
interface ListedBlock extends Pick<BlockSummary, 'id' | 'fingerprint' | 'signer' | 'device'> {
  signedAt: string
}

/**
 * A statement's rows, typed as nothing, so that the caller names the row its columns make.
 * Each column is aliased to a member of that row, and a STRICT table holds it to its type.
 */
const rowsOf = (statement: StatementSync, ...values: SQLInputValue[]): unknown => statement.all(...values)

function authorStatements(db: DatabaseSync) {
  const read = db.prepare('SELECT author, blocks, bytes, not_before AS notBefore, release, registered_at AS registeredAt FROM authors WHERE author = ?')
  const add = db.prepare('INSERT INTO authors (author, registered_at) VALUES (?, ?)')
  // Everything stored for one key, table by table, a key without an author's row among them.
  const count = db.prepare(
    `SELECT (SELECT count(*) FROM blocks WHERE author = ?1) AS blocks,
       (SELECT coalesce(sum(bytes), 0) FROM blocks WHERE author = ?1)
       + (SELECT coalesce(sum(length(document)), 0) FROM profiles WHERE author = ?1)
       + (SELECT coalesce(sum(length(document)), 0) FROM handles WHERE author = ?1)
       + coalesce((SELECT length(release) FROM authors WHERE author = ?1), 0)
       + (SELECT coalesce(sum(length(statement)), 0) FROM devices WHERE person = ?1) AS bytes`,
  )
  const setCounts = db.prepare('UPDATE authors SET blocks = ?, bytes = ? WHERE author = ?')
  const leave = db.prepare('UPDATE authors SET release = ?, not_before = ? WHERE author = ?')
  return {
    authorRow: (author: string) => read.get(author) as AuthorRow | undefined,
    addAuthor(author: string, at: string): void {
      add.run(author, at)
    },
    /**
     * Works out again what is stored for a key: the addresses it uses, and the bytes of its
     * blocks, card, claims, release and device statements. Writes both on the
     * author's row, when the key has one, and answers them.
     */
    countHeld(key: string): { blocks: number; bytes: number } {
      const held = count.get(key) as { blocks: number; bytes: number }
      setCounts.run(held.blocks, held.bytes, key)
      return held
    },
    /** Stores the request by which the author left, and lets nothing signed at or before it back in. */
    setAuthorRelease(author: string, document: Uint8Array, releasedAt: string): void {
      leave.run(document, releasedAt, author)
    },
  }
}

const NAME_COLUMNS = 'name, author, state, claimed_at AS claimedAt, document, received_at AS receivedAt'

function nameStatements(db: DatabaseSync) {
  const read = db.prepare(`SELECT ${NAME_COLUMNS} FROM handles WHERE name = ?`)
  const readAll = db.prepare(`SELECT ${NAME_COLUMNS} FROM handles WHERE author = ? ORDER BY name`)
  const put = db.prepare(
    `INSERT INTO handles (name, author, state, claimed_at, document, received_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET author = excluded.author, state = excluded.state, claimed_at = excluded.claimed_at,
       document = excluded.document, received_at = excluded.received_at`,
  )
  const setState = db.prepare('UPDATE handles SET state = ? WHERE name = ?')
  const releaseAll = db.prepare("UPDATE handles SET state = 'released' WHERE author = ?")
  return {
    nameRow: (name: string) => read.get(name) as NameRow | undefined,
    namesOf: (author: string) => rowsOf(readAll, author) as NameRow[],
    /** Stores a name's row, over the one the name had. A second `current` name for one author throws. */
    putName(row: NameRow): void {
      put.run(row.name, row.author, row.state, row.claimedAt, row.document, row.receivedAt)
    },
    setNameState(name: string, state: NameState): void {
      setState.run(state, name)
    },
    setAllNamesReleased(author: string): void {
      releaseAll.run(author)
    },
  }
}

function blockStatements(db: DatabaseSync) {
  const columns = 'author, id, state, signed_at AS signedAt, fingerprint, signer, device, bytes, document, received_at AS receivedAt'
  const read = db.prepare(`SELECT ${columns} FROM blocks WHERE author = ? AND id = ?`)
  const readMany = db.prepare(`SELECT ${columns} FROM blocks WHERE author = ? AND id IN (SELECT value FROM json_each(?))`)
  const put = db.prepare(
    `INSERT INTO blocks (author, id, state, signed_at, fingerprint, signer, device, bytes, document, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (author, id) DO UPDATE SET state = excluded.state, signed_at = excluded.signed_at, fingerprint = excluded.fingerprint,
       signer = excluded.signer, device = excluded.device, bytes = excluded.bytes, document = excluded.document,
       received_at = excluded.received_at`,
  )
  const list = db.prepare(
    `SELECT id, fingerprint, signed_at AS signedAt, signer, device FROM blocks
     WHERE author = ? AND id > ? AND state = 'published' AND (? IS NULL OR device = ?) ORDER BY id LIMIT ?`,
  )
  const remove = db.prepare('DELETE FROM blocks WHERE author = ?')
  return {
    blockAt: (author: string, id: string) => read.get(author, id) as BlockRow | undefined,
    /** The rows the author has among `ids`, in no promised order. */
    blocksIn: (author: string, ids: readonly string[]) => rowsOf(readMany, author, JSON.stringify(ids)) as BlockRow[],
    /** Stores what is at an address now, over what was there. */
    putBlock(row: NewBlock): void {
      const { author, id, state, signedAt, fingerprint, signer, device, document, receivedAt } = row
      put.run(author, id, state, signedAt, fingerprint, signer, device, document.byteLength, document, receivedAt)
    },
    /** A page of at most `limit` published blocks whose ids follow `after`, in the order of the ids, from one device when `device` names it. */
    listPublished(author: string, after: string | undefined, limit: number, device: string | undefined): ListedBlock[] {
      // No id is empty, so every id follows the empty text.
      return rowsOf(list, author, after ?? '', device ?? null, device ?? null, limit) as ListedBlock[]
    },
    /** Deletes every row the author has, and answers how many there were. */
    deleteBlocksOf: (author: string) => Number(remove.run(author).changes),
  }
}

function deviceStatements(db: DatabaseSync) {
  const add = db.prepare('INSERT INTO devices (person, device, statement, first_seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (person, device) DO NOTHING')
  const readAll = db.prepare('SELECT statement AS document FROM devices WHERE person = ? ORDER BY first_seen_at, device')
  const known = db.prepare('SELECT 1 FROM authors WHERE author = ? UNION ALL SELECT 1 FROM devices WHERE person = ? LIMIT 1')
  const addRemoval = db.prepare('INSERT INTO removals (person, device, removal, received_at) VALUES (?, ?, ?, ?) ON CONFLICT (person, device) DO NOTHING')
  const readRemovals = db.prepare('SELECT removal AS document FROM removals WHERE person = ? ORDER BY received_at, device')
  const readRemoval = db.prepare('SELECT removal AS document FROM removals WHERE person = ? AND device = ?')
  const documents = (rows: unknown) => (rows as Array<{ document: Uint8Array }>).map((row) => row.document)
  return {
    /** Keeps the first statement seen for a person's device. Answers whether this one was stored. */
    putDevice: (person: string, device: string, statement: Uint8Array, at: string) => Number(add.run(person, device, statement, at).changes) > 0,
    devicesOf: (person: string) => documents(rowsOf(readAll, person)),
    /** Whether the person is an author here, or one of their devices has signed something kept here. */
    personKnown: (person: string) => known.get(person, person) !== undefined,
    /** Keeps the first removal of a device, which is permanent. Answers whether this one was stored. */
    putRemoval: (person: string, device: string, removal: Uint8Array, at: string) => Number(addRemoval.run(person, device, removal, at).changes) > 0,
    removalsOf: (person: string) => documents(rowsOf(readRemovals, person)),
    removalAt: (person: string, device: string) => documents(rowsOf(readRemoval, person, device))[0],
  }
}

/** The author's card as it is kept: the latest one, which the service chooses. */
interface ProfileRow {
  author: PublicKeyHex
  issuedAt: string
  fingerprint: DigestHex
  signer: PublicKeyHex
  device: PublicKeyHex
  document: Uint8Array
  receivedAt: string
}

function profileStatements(db: DatabaseSync) {
  const read = db.prepare(
    'SELECT author, issued_at AS issuedAt, fingerprint, signer, device, document, received_at AS receivedAt FROM profiles WHERE author = ?',
  )
  const put = db.prepare(
    `INSERT INTO profiles (author, issued_at, fingerprint, signer, device, document, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (author) DO UPDATE SET issued_at = excluded.issued_at, fingerprint = excluded.fingerprint, signer = excluded.signer,
       device = excluded.device, document = excluded.document, received_at = excluded.received_at`,
  )
  const remove = db.prepare('DELETE FROM profiles WHERE author = ?')
  return {
    profileOf: (author: string) => read.get(author) as ProfileRow | undefined,
    /** Stores an author's card over the one they had. */
    putProfile(row: ProfileRow): void {
      put.run(row.author, row.issuedAt, row.fingerprint, row.signer, row.device, row.document, row.receivedAt)
    },
    deleteProfile(author: string): void {
      remove.run(author)
    },
  }
}

/** The store over an open database (`open.ts`). */
export function makeStore(db: DatabaseSync) {
  return {
    ...authorStatements(db),
    ...nameStatements(db),
    ...blockStatements(db),
    ...deviceStatements(db),
    ...profileStatements(db),
    /** Runs `run` as one write: kept when its answer's `ok` is true, undone when it is false or `run` throws. */
    transaction<T>(run: () => { ok: boolean } & T): T {
      return inTransaction(db, run, (result) => result.ok)
    },
    close(): void {
      db.close()
    },
  }
}

export type Store = ReturnType<typeof makeStore>
