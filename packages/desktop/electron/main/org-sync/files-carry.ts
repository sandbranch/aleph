// What the files carry after a save (EA12b; moved from `./file-scope.ts`
// with E107, docs/engine.md, A rename's catch-up): a full render's `written`
// says it of every block, a save's render of the files it rendered.

import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/org'
import { yearOfId } from '@aleph/shared'
import { IndexFiles } from './file-scope.js'
import { idsIn, type OrgText } from './text-parts.js'
import { statement } from '../db/statements.js'

/** A rendered file that answers whether it carries a block, with no scan of its text: its cut, or a month held with its pages (`HeldFile`). */
export interface Carrier {
  carries(id: string): boolean
}

/**
 * Whether the files carry a block, as a full render's `written` says (EA12b,
 * `./org-writer.ts`): its heading's file holds its id. The files a save
 * rendered are read from their texts, where an empty date the render left
 * out has no line; a block whose heading is in a file the save left alone is
 * carried as the last save left it, which the record of what the files leave
 * out says (`org_unwritten`).
 */
export class FilesCarry {
  private readonly where: IndexFiles
  private readonly ids = new Map<string, ReadonlySet<string>>()
  private left: Set<string> | null = null

  /** `cuts`, by path, answer for the files a save rendered by heading, with no scan of their text. */
  constructor(
    private readonly db: Database,
    private readonly rendered: ReadonlyMap<string, OrgText | null>,
    private readonly cuts: ReadonlyMap<string, Carrier> = new Map(),
  ) {
    this.where = new IndexFiles(db)
  }

  /**
   * A carry whose rendered files answer from the ids given, a null for a
   * file the render writes nothing to (EA15b part 3, `../save-job.ts`): a
   * large save keeps each file's ids and lets its text go.
   */
  static ofIds(db: Database, ids: ReadonlyMap<string, ReadonlySet<string> | null>): FilesCarry {
    const carry = new FilesCarry(db, new Map([...ids.keys()].map((path) => [path, null])))
    for (const [path, held] of ids) carry.ids.set(path, held ?? new Set())
    return carry
  }

  has(id: string): boolean {
    // The Calendar and the Library stand with no file of their own, and a
    // year whose file says nothing while a month of it stands (EA12c).
    if (id === DAYS_BLOCK_ID || id === LIBRARY_BLOCK_ID) return true
    if (yearOfId(id) !== null && !this.inOwnFile(id)) {
      const months = statement(this.db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true }).all(id) as string[]
      return months.some((month) => this.has(month))
    }
    return this.inOwnFile(id)
  }

  /** Whether the file `id`'s heading is in carries it. */
  private inOwnFile(id: string): boolean {
    const path = this.where.headingFile(id)
    if (path === null) return false
    if (!this.rendered.has(path)) {
      this.left ??= new Set(statement(this.db, 'SELECT block_id FROM org_unwritten', { pluck: true }).all() as string[])
      return !this.left.has(id)
    }
    const cut = this.cuts.get(path)
    if (cut !== undefined) return cut.carries(id)
    let ids = this.ids.get(path)
    if (ids === undefined) this.ids.set(path, (ids = idsIn(this.rendered.get(path) ?? '')))
    return ids.has(id)
  }
}
