import type { Database } from 'better-sqlite3'

// What a computer that doesn't write the files rendered of each file it held
// back (backlog #2007): once the writer's file arrives holding that blob, the
// folder holds the edit and the mark goes, after a relaunch as before one.
// `rendered` says whether the save's render is known, and `rendered_blob` is
// its blob, null for a file the render leaves out. A mark from before this
// version knows no render, and keeps waiting as it did.
export function v68(db: Database): void {
  db.exec(`
    ALTER TABLE org_files_ahead ADD COLUMN rendered INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE org_files_ahead ADD COLUMN rendered_blob TEXT;
  `)
}
